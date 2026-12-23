// Voltline server: static files + WebSocket rooms for collapse mode.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const Shared = require('./public/shared.js');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');
const TICK_HZ = 15;
const MAX_PLAYERS = 8;
const COUNTDOWN_MS = 3500;
const COLORS = ['#00f0ff', '#ff2bd6', '#b6ff00', '#ffb000', '#8a7dff', '#ff5a5a', '#00ff9c', '#ffffff'];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
  let p = decodeURIComponent(url.pathname);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 4096 });
const rooms = new Map();
let nextId = 1;

function makeCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (;;) {
    let c = ''; for (let i = 0; i < 4; i++) c += A[Math.floor(Math.random() * A.length)];
    if (!rooms.has(c)) return c;
  }
}
function cleanName(n) {
  n = String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16);
  return n || 'Rider';
}
function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(room, msg) { const s = JSON.stringify(msg); for (const p of room.players.values()) if (p.ws.readyState === 1) p.ws.send(s); }

function roomInfo(room) {
  return {
    t: 'room', code: room.code, host: room.host, phase: room.phase, seed: room.seed, round: room.round,
    players: [...room.players.values()].map((p) => ({ id: p.id, name: p.name, color: p.color, racing: p.racing, alive: p.alive, wins: p.wins })),
  };
}
function sendRoom(room) { broadcast(room, roomInfo(room)); }

function pickColor(room) {
  const used = new Set([...room.players.values()].map((p) => p.color));
  return COLORS.find((c) => !used.has(c)) || COLORS[Math.floor(Math.random() * COLORS.length)];
}

function raceTime(room) { return (Date.now() - room.goAt) / 1000; }

function startRound(room) {
  room.round++;
  room.seed = Math.floor(Math.random() * 2 ** 31);
  room.phase = 'countdown';
  room.goAt = Date.now() + COUNTDOWN_MS;
  room.outOrder = [];
  room.results = null;
  room.winner = null;
  for (const p of room.players.values()) {
    Object.assign(p, { racing: true, alive: true, x: Shared.SPAWN_X, pose: null, score: 0, dist: 0, flips: 0, lastSeen: Date.now(), reason: null });
  }
  room.starters = room.players.size;
  sendRoom(room);
  broadcast(room, { t: 'start', seed: room.seed, round: room.round, inMs: COUNTDOWN_MS });
  setTimeout(() => { if (room.phase === 'countdown') { room.phase = 'racing'; sendRoom(room); } }, COUNTDOWN_MS);
}

function eliminate(room, p, reason) {
  if (!p.racing || !p.alive) return;
  p.alive = false; p.reason = reason;
  const aliveCount = [...room.players.values()].filter((q) => q.racing && q.alive).length;
  p.place = aliveCount + 1;
  room.outOrder.push(p.id);
  broadcast(room, { t: 'out', id: p.id, reason, place: p.place, score: p.score, dist: p.dist });
  checkEnd(room);
}

function checkEnd(room) {
  if (room.phase !== 'racing' && room.phase !== 'countdown') return;
  const racers = [...room.players.values()].filter((p) => p.racing);
  const alive = racers.filter((p) => p.alive);
  const solo = room.starters <= 1;
  // The last rider standing has won, but keeps riding until their own run ends.
  if (!solo && alive.length === 1 && room.winner === null) {
    const w = alive[0];
    room.winner = w.id; w.wins++;
    broadcast(room, { t: 'winner', id: w.id });
    sendRoom(room);
  }
  if (alive.length === 0) {
    room.phase = 'results';
    const ranking = racers.slice().sort((a, b) => a.place - b.place || b.score - a.score)
      .map((p) => ({ id: p.id, name: p.name, color: p.color, place: p.place, score: p.score, dist: p.dist, flips: p.flips, reason: p.reason, wins: p.wins }));
    room.results = ranking;
    broadcast(room, { t: 'results', ranking, solo });
    sendRoom(room);
  }
}

function tick(room) {
  if (room.phase !== 'racing') return;
  const t = raceTime(room);
  const cx = Shared.collapseX(t);
  const now = Date.now();
  for (const p of room.players.values()) {
    if (!p.racing || !p.alive) continue;
    if (p.x < cx - 60) eliminate(room, p, 'Swallowed by the collapse');
    else if (now - p.lastSeen > 5000) eliminate(room, p, 'Lost connection');
  }
  if (room.phase !== 'racing') return;
  if (t > 600) { for (const p of room.players.values()) if (p.alive) eliminate(room, p, 'Time limit'); return; }
  const players = [];
  for (const p of room.players.values()) {
    if (!p.racing || !p.pose) continue;
    players.push({ id: p.id, p: p.pose, a: p.alive, s: p.score, d: p.dist });
  }
  broadcast(room, { t: 'snap', time: t, players });
}

setInterval(() => { for (const room of rooms.values()) tick(room); }, 1000 / TICK_HZ);

function num(v, lo, hi) { v = Number(v); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0; }

function leave(p) {
  const room = p.room; if (!room) return;
  room.players.delete(p.id); p.room = null;
  if (room.players.size === 0) { rooms.delete(room.code); return; }
  if (room.host === p.id) room.host = room.players.keys().next().value;
  broadcast(room, { t: 'left', id: p.id });
  if (p.racing && p.alive && (room.phase === 'racing' || room.phase === 'countdown')) {
    p.alive = false;
    checkEnd(room);
  }
  sendRoom(room);
}

function join(p, room) {
  if (room.players.size >= MAX_PLAYERS) return send(p.ws, { t: 'error', msg: 'That room is full (8 riders).' });
  p.room = room; p.color = pickColor(room);
  Object.assign(p, { racing: false, alive: false, wins: 0, x: 0, pose: null, score: 0, dist: 0, flips: 0 });
  room.players.set(p.id, p);
  send(p.ws, { t: 'welcome', id: p.id, code: room.code });
  if (room.phase === 'countdown' || room.phase === 'racing') {
    send(p.ws, { t: 'spectate', seed: room.seed, round: room.round, time: raceTime(room) });
  }
  if (room.phase === 'results' && room.results) send(p.ws, { t: 'results', ranking: room.results, solo: room.starters <= 1 });
  if (room.phase === 'racing' && room.winner !== null) send(p.ws, { t: 'winner', id: room.winner });
  sendRoom(room);
}

wss.on('connection', (ws) => {
  const p = { id: nextId++, ws, name: 'Rider', room: null };
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    const room = p.room;
    switch (m.t) {
      case 'create': {
        if (room) leave(p);
        p.name = cleanName(m.name);
        const r = { code: makeCode(), players: new Map(), host: p.id, phase: 'lobby', seed: 0, round: 0, goAt: 0, outOrder: [], starters: 0, results: null, winner: null };
        rooms.set(r.code, r);
        join(p, r);
        break;
      }
      case 'join': {
        const code = String(m.code || '').toUpperCase().trim();
        const r = rooms.get(code);
        if (!r) return send(ws, { t: 'error', msg: 'No room with code ' + code.slice(0, 6) + '.' });
        if (room) leave(p);
        p.name = cleanName(m.name);
        join(p, r);
        break;
      }
      case 'start': {
        if (!room || room.host !== p.id) return;
        if (room.phase === 'lobby' || room.phase === 'results') startRound(room);
        break;
      }
      case 'state': {
        if (!room || !p.racing || !p.alive || room.phase === 'lobby') return;
        if (!Array.isArray(m.p) || m.p.length !== 7) return;
        p.pose = m.p.map((v) => Math.round(num(v, -1e6, 1e6) * 10) / 10);
        p.x = num(m.x, -1e6, 1e7);
        p.score = Math.floor(num(m.s, 0, 1e9));
        p.dist = Math.floor(num(m.d, 0, 1e7));
        p.flips = Math.floor(num(m.f, 0, 1e5));
        p.lastSeen = Date.now();
        break;
      }
      case 'crash': {
        if (!room || !p.racing || !p.alive) return;
        p.score = Math.floor(num(m.s, 0, 1e9)); p.dist = Math.floor(num(m.d, 0, 1e7)); p.flips = Math.floor(num(m.f, 0, 1e5));
        const reasons = ['Wiped out', 'Fell into a gap', 'Swallowed by the collapse'];
        eliminate(room, p, reasons.includes(m.reason) ? m.reason : 'Wiped out');
        break;
      }
      case 'leave': leave(p); send(ws, { t: 'left-room' }); break;
      case 'ping': send(ws, { t: 'pong', c: m.c }); break;
    }
  });
  ws.on('close', () => leave(p));
});

setInterval(() => {
  for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); }
}, 20000);

server.listen(PORT, () => console.log('Voltline listening on :' + PORT));
module.exports = { server, rooms };
