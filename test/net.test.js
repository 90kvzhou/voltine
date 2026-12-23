// Two clients: create, join, race, one crashes -> other wins and rides on until their own run ends.
process.env.PORT = 0;
const assert = require('assert');
const WebSocket = require('ws');
const { server } = require('../server.js');
function client(port) {
  const ws = new WebSocket('ws://127.0.0.1:' + port);
  const msgs = [];
  const waiters = [];
  ws.on('message', (d) => { const m = JSON.parse(d); msgs.push(m); for (const w of waiters.slice()) if (w.f(m)) { waiters.splice(waiters.indexOf(w), 1); w.res(m); } });
  const c = {
    ws, msgs,
    send: (m) => ws.send(JSON.stringify(m)),
    wait: (f, ms = 8000) => new Promise((res, rej) => { const hit = msgs.find(f); if (hit) return res(hit); waiters.push({ f, res }); setTimeout(() => rej(new Error('timeout')), ms); }),
    open: () => new Promise((r) => ws.on('open', r)),
  };
  return c;
}
server.on('listening', async () => {
  const port = server.address().port;
  try {
    const a = client(port), b = client(port);
    await Promise.all([a.open(), b.open()]);
    a.send({ t: 'create', name: 'Alice<script>' });
    const wa = await a.wait((m) => m.t === 'welcome');
    b.send({ t: 'join', code: wa.code.toLowerCase(), name: 'Bob' });
    await b.wait((m) => m.t === 'welcome');
    const r = await a.wait((m) => m.t === 'room' && m.players.length === 2);
    assert(!r.players[0].name.includes('<'), 'name not sanitized');
    b.send({ t: 'start' }); // not host: ignored
    a.send({ t: 'start' });
    const sa = await a.wait((m) => m.t === 'start'); const sb = await b.wait((m) => m.t === 'start');
    assert.strictEqual(sa.seed, sb.seed);
    await new Promise((r) => setTimeout(r, sa.inMs + 300));
    const pose = [260, -15, 314, -15, 281, -60, 0];
    for (let i = 0; i < 10; i++) { a.send({ t: 'state', p: pose, x: 3000 + i, s: 10, d: 10, f: 0 }); b.send({ t: 'state', p: pose, x: 3000, s: 5, d: 5, f: 0 }); await new Promise((r) => setTimeout(r, 70)); }
    const snap = await b.wait((m) => m.t === 'snap' && m.players.length === 2);
    assert(snap.time > 0);
    b.send({ t: 'crash', reason: 'Wiped out', s: 42, d: 30, f: 1 });
    const out = await a.wait((m) => m.t === 'out');
    assert.strictEqual(out.place, 2);
    // The winner is announced, but the round goes on until the winner's own run ends
    const win = await a.wait((m) => m.t === 'winner');
    assert.strictEqual(win.id, wa.id);
    for (let i = 0; i < 8; i++) { a.send({ t: 'state', p: pose, x: 3100 + i, s: 90, d: 77, f: 2 }); await new Promise((r) => setTimeout(r, 70)); }
    assert(!a.msgs.some((m) => m.t === 'results'), 'results shown while the winner is still riding');
    a.send({ t: 'crash', reason: 'Wiped out', s: 99, d: 80, f: 2 });
    const res = await a.wait((m) => m.t === 'results');
    assert.strictEqual(res.ranking[0].dist, 80);
    assert.strictEqual(res.ranking[0].name, 'Alicescript');
    assert.strictEqual(res.ranking[0].wins, 1);
    assert.strictEqual(res.ranking[1].flips, 1);
    // Rematch, then collapse-catch elimination via server check
    a.send({ t: 'start' });
    const s2 = await b.wait((m) => m.t === 'start' && m.round === 2);
    await new Promise((r) => setTimeout(r, s2.inMs + 200));
    // b reports a position far behind the collapse
    b.send({ t: 'state', p: pose, x: -5000, s: 0, d: 0, f: 0 });
    a.send({ t: 'state', p: pose, x: 3000, s: 0, d: 0, f: 0 });
    const out2 = await a.wait((m) => m.t === 'out' && m.reason === 'Swallowed by the collapse');
    assert.strictEqual(out2.place, 2);
    a.send({ t: 'crash', reason: 'Wiped out', s: 1, d: 1, f: 0 });
    await a.wait((m) => m.t === 'results' && m.ranking[0].wins === 2);
    // Leaving empties the room
    a.ws.close(); b.ws.close();
    await new Promise((r) => setTimeout(r, 200));
    assert.strictEqual(require('../server.js').rooms.size, 0);
    console.log('net tests passed');
    process.exit(0);
  } catch (e) { console.error(e); process.exit(1); }
});
