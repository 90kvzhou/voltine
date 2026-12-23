// Voltline client: lobby, networking, physics loop and neon renderer.
(function () {
  'use strict';
  const S = window.Shared;
  const $ = (id) => document.getElementById(id);
  const canvas = $('game');
  const ctx = canvas.getContext('2d');
  const DT = 1 / 120;
  const SEND_MS = 1000 / 15;
  const INTERP_MS = 120;

  // ---------- state ----------
  let ws = null, myId = null, room = null;
  let track = null, bike = null, round = 0;
  let goLocal = 0;           // performance.now() at which the race clock is 0
  let raceOn = false;        // a round is running (countdown or racing)
  let crashedAt = 0, crashSent = false, lastSend = 0;
  let results = null;
  let winnerId = null;       // last rider standing; they keep riding until their own run ends
  let watchId = null, watchLost = 0; // out (or joined late): the rider the camera follows, and when they went out
  const ghosts = new Map();  // id -> { buf: [{at, p}], alive, s, d }
  const cam = { x: 0, y: 0, zoom: 1, init: false };
  let lastView = null;
  const sparks = [];
  const keys = { gas: false, brake: false, back: false, fwd: false };
  let W = 0, H = 0, DPR = 1;

  // ---------- helpers ----------
  function raceTime() { return (performance.now() - goLocal) / 1000; }
  function me() { return room && room.players.find((p) => p.id === myId); }
  function playerById(id) { return room && room.players.find((p) => p.id === id); }
  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
  function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }

  function resize() {
    DPR = Math.min(2, window.devicePixelRatio || 1);
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = Math.floor(W * DPR); canvas.height = Math.floor(H * DPR);
  }
  window.addEventListener('resize', resize); resize();

  // ---------- UI ----------
  const nameIn = $('in-name'), codeIn = $('in-code');
  nameIn.value = localStorage.getItem('voltline-name') || '';
  const urlCode = new URLSearchParams(location.search).get('room');
  if (urlCode) codeIn.value = urlCode.toUpperCase().slice(0, 4);
  function myName() { const n = nameIn.value.trim() || 'Rider'; localStorage.setItem('voltline-name', n); return n; }
  function showErr(msg) { $('err').textContent = msg || ''; }

  function showPanel(which) {
    for (const id of ['s-home', 's-lobby', 's-results']) $(id).classList.toggle('hidden', id !== which);
    $('menu').classList.toggle('hidden', !which);
    $('menu').classList.toggle('clear', which === 's-results');
  }

  $('btn-create').addEventListener('click', () => { showErr(''); connect(() => send({ t: 'create', name: myName() })); });
  $('btn-join').addEventListener('click', joinClick);
  codeIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') joinClick(); });
  function joinClick() {
    const code = codeIn.value.trim().toUpperCase();
    if (code.length !== 4) return showErr('Room codes are 4 letters.');
    showErr(''); connect(() => send({ t: 'join', code, name: myName() }));
  }
  $('btn-start').addEventListener('click', () => send({ t: 'start' }));
  $('btn-again').addEventListener('click', () => send({ t: 'start' }));
  for (const id of ['btn-leave', 'btn-leave2']) $(id).addEventListener('click', () => { send({ t: 'leave' }); resetToHome(); });
  $('btn-copy').addEventListener('click', () => {
    const link = location.origin + location.pathname + '?room=' + room.code;
    const done = () => { $('btn-copy').textContent = 'Link copied'; setTimeout(() => ($('btn-copy').textContent = 'Copy invite link'), 1500); };
    if (navigator.clipboard) navigator.clipboard.writeText(link).then(done, () => prompt('Invite link', link)); else prompt('Invite link', link);
  });

  function resetToHome() {
    Sound.engine(false, 0, 0); Sound.rumble(0);
    room = null; raceOn = false; bike = null; track = null; results = null; ghosts.clear();
    $('hud').classList.add('hidden'); $('banner').classList.add('hidden'); $('countdown').classList.add('hidden'); note(''); stopWatching();
    history.replaceState(null, '', location.pathname);
    showPanel('s-home');
  }

  function renderLobby() {
    if (!room) return;
    $('room-code').textContent = room.code;
    const ul = $('lobby-players'); ul.innerHTML = '';
    for (const p of room.players) {
      const li = document.createElement('li');
      const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = p.color; dot.style.boxShadow = '0 0 8px ' + p.color;
      const nm = document.createElement('span'); nm.textContent = p.name + (p.id === myId ? ' (you)' : '');
      const tag = document.createElement('span'); tag.className = 'tag';
      tag.textContent = (p.id === room.host ? 'HOST' : '') + (p.wins ? (p.id === room.host ? ' · ' : '') + p.wins + ' WIN' + (p.wins > 1 ? 'S' : '') : '');
      li.append(dot, nm, tag); ul.appendChild(li);
    }
    const host = room.host === myId;
    $('btn-start').classList.toggle('hidden', !host);
    $('lobby-wait').classList.toggle('hidden', host);
    $('btn-again').classList.toggle('hidden', !host);
    $('res-wait').classList.toggle('hidden', host);
  }

  function renderResults() {
    if (!results) return;
    const r1 = results.ranking[0];
    $('res-title').textContent = results.solo ? 'RUN OVER' : (r1 ? (r1.id === myId ? 'YOU WIN!' : r1.name.toUpperCase() + ' WINS') : 'RESULTS');
    const tb = $('res-table').querySelector('tbody'); tb.innerHTML = '';
    for (const r of results.ranking) {
      const tr = document.createElement('tr'); if (r.id === myId) tr.className = 'me';
      const cells = [r.place, r.name, r.dist + ' m', r.flips, r.score, r.wins];
      cells.forEach((v, i) => {
        const td = document.createElement('td'); td.textContent = v; if (i >= 2) td.className = 'num';
        if (i === 1) { td.style.color = r.color; td.title = r.reason || ''; }
        tr.appendChild(td);
      });
      tb.appendChild(tr);
    }
    renderLobby();
  }

  function popup(label, pts, kind) {
    const d = document.createElement('div'); d.className = 'popup' + (kind ? ' ' + kind : '');
    d.textContent = label;
    if (pts) { const sm = document.createElement('small'); sm.textContent = '+' + pts; d.appendChild(sm); }
    $('popups').appendChild(d); setTimeout(() => d.remove(), 1300);
  }
  function banner(title, sub) {
    const b = $('banner'); b.textContent = title;
    if (sub) { const s = document.createElement('small'); s.textContent = sub; b.appendChild(s); }
    b.classList.remove('hidden');
  }

  // Small line under the top bar, for news that must not cover the track.
  let noteTimer = 0;
  function note(text, ms) {
    clearTimeout(noteTimer);
    $('note').textContent = text; $('note').classList.toggle('hidden', !text);
    if (text && ms) noteTimer = setTimeout(() => note(''), ms);
  }

  // ---------- sound (synthesised with Web Audio; no files) ----------
  const Sound = (() => {
    let ac = null, master = null, eng = null, rumble = null, noiseBuf = null;
    let muted = localStorage.getItem('voltline-muted') === '1';
    function init() {
      if (ac) { if (ac.state === 'suspended') ac.resume(); return; }
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      ac = new AC();
      master = ac.createGain(); master.gain.value = muted ? 0 : 0.6; master.connect(ac.destination);
      noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
      const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      // engine: saw + sub square through a lowpass
      const g = ac.createGain(); g.gain.value = 0;
      const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 500; lp.Q.value = 4;
      const o1 = ac.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = 60;
      const o2 = ac.createOscillator(); o2.type = 'square'; o2.frequency.value = 30;
      const g2 = ac.createGain(); g2.gain.value = 0.5;
      o1.connect(lp); o2.connect(g2); g2.connect(lp); lp.connect(g); g.connect(master); o1.start(); o2.start();
      eng = { g, lp, o1, o2 };
      // collapse rumble: looped low noise
      const src = ac.createBufferSource(); src.buffer = noiseBuf; src.loop = true;
      const rl = ac.createBiquadFilter(); rl.type = 'lowpass'; rl.frequency.value = 160;
      const rg = ac.createGain(); rg.gain.value = 0;
      src.connect(rl); rl.connect(rg); rg.connect(master); src.start();
      rumble = { g: rg };
    }
    function noise(dur, freq, vol, type) {
      if (!ac) return; const t = ac.currentTime;
      const src = ac.createBufferSource(); src.buffer = noiseBuf;
      const f = ac.createBiquadFilter(); f.type = type || 'lowpass'; f.frequency.value = freq;
      const g = ac.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      src.connect(f); f.connect(g); g.connect(master); src.start(t); src.stop(t + dur + 0.05);
    }
    function tone(freq, dur, vol, type, when, slideTo) {
      if (!ac) return; const t = ac.currentTime + (when || 0);
      const o = ac.createOscillator(); o.type = type || 'square'; o.frequency.setValueAtTime(freq, t);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
      const g = ac.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.05);
    }
    return {
      init,
      engine(on, speed, throttle) {
        if (!eng) return; const t = ac.currentTime;
        const f = 48 + Math.min(1, Math.abs(speed) / 960) * 95 + (throttle > 0 ? 12 : 0);
        eng.o1.frequency.setTargetAtTime(f, t, 0.06); eng.o2.frequency.setTargetAtTime(f / 2, t, 0.06);
        eng.lp.frequency.setTargetAtTime(250 + f * 3 + (throttle > 0 ? 500 : 0), t, 0.06);
        eng.g.gain.setTargetAtTime(on ? (throttle > 0 ? 0.07 : 0.035) : 0, t, 0.1);
      },
      rumble(level) { if (rumble) rumble.g.gain.setTargetAtTime(Math.max(0, Math.min(1, level)) * 0.6, ac.currentTime, 0.15); },
      land(impact) { const v = Math.min(1, impact); noise(0.16, 260 + 300 * v, 0.2 + 0.4 * v); tone(90, 0.12, 0.15 + 0.2 * v, 'sine', 0, 45); },
      trick(front, n) {
        const base = front ? [587, 740, 880, 1175] : [523, 659, 784, 1047];
        const notes = n > 1 ? base.concat(base.map((x) => x * 2)) : base;
        notes.forEach((f, i) => tone(f, 0.12, 0.12, 'triangle', i * 0.06));
      },
      combo(n) { // climbs higher the longer the combo
        const up = Math.pow(2, Math.min(n - 3, 5) / 12);
        [784, 988, 1175, 1568].forEach((f, i) => tone(f * up, 0.16, 0.13, 'square', 0.3 + i * 0.07));
      },
      crash() { noise(0.7, 1200, 0.55); tone(320, 0.55, 0.2, 'sawtooth', 0, 55); },
      beep(go) { tone(go ? 880 : 440, go ? 0.4 : 0.15, 0.18, 'square'); },
      win() { [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, 0.25, 0.14, 'triangle', i * 0.09)); },
      toggle() { muted = !muted; localStorage.setItem('voltline-muted', muted ? '1' : '0'); if (master) master.gain.value = muted ? 0 : 0.6; return muted; },
      get muted() { return muted; },
    };
  })();
  const muteBtn = $('btn-mute');
  function showMute() { muteBtn.textContent = Sound.muted ? 'SOUND OFF (M)' : 'SOUND ON (M)'; muteBtn.classList.toggle('off', Sound.muted); }
  muteBtn.addEventListener('click', () => { Sound.init(); Sound.toggle(); showMute(); muteBtn.blur(); });
  showMute();
  for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, () => Sound.init(), { capture: true });

  // ---------- network ----------
  let pendingOpen = null;
  function connect(onOpen) {
    if (ws && ws.readyState === 1) return onOpen();
    pendingOpen = onOpen;
    if (ws && ws.readyState === 0) return;
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
    ws.onopen = () => { const f = pendingOpen; pendingOpen = null; if (f) f(); };
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } onMsg(m); };
    ws.onclose = () => { ws = null; if (room) { resetToHome(); showErr('Disconnected from the server. Join again with your room code.'); } };
    ws.onerror = () => showErr('Could not reach the server.');
  }

  function onMsg(m) {
    switch (m.t) {
      case 'welcome':
        myId = m.id;
        history.replaceState(null, '', location.pathname + '?room=' + m.code);
        break;
      case 'room': {
        const prevPhase = room && room.phase;
        room = m;
        if (m.phase === 'lobby') showPanel('s-lobby');
        if (m.phase === 'results' && prevPhase !== 'results' && !results) showPanel('s-results');
        renderLobby();
        break;
      }
      case 'start': startRound(m.seed, m.round, m.inMs, true); break;
      case 'spectate': startRound(m.seed, m.round, -m.time * 1000, false); break;
      case 'snap': {
        if (!raceOn) break;
        const drift = m.time - raceTime();
        if (Math.abs(drift) > 0.25) goLocal -= drift * 1000; else goLocal -= drift * 100;
        const at = performance.now();
        for (const g of m.players) {
          if (g.id === myId) continue;
          let gh = ghosts.get(g.id);
          if (!gh) { gh = { buf: [] }; ghosts.set(g.id, gh); }
          gh.buf.push({ at, p: g.p }); if (gh.buf.length > 12) gh.buf.shift();
          gh.alive = g.a; gh.s = g.s; gh.d = g.d;
        }
        break;
      }
      case 'out': {
        const p = playerById(m.id); if (p) p.alive = false;
        const gh = ghosts.get(m.id); if (gh) gh.alive = false;
        if (m.id === myId && bike && !bike.crashed) { S.crash(bike, m.reason); onMyCrash(true); }
        break;
      }
      case 'winner': // decided, but the winner rides on until they crash
        winnerId = m.id;
        if (m.id === myId) { Sound.win(); note('YOU WIN! KEEP RIDING', 3500); }
        break;
      case 'results':
        results = m;
        if (!m.solo && winnerId === null && m.ranking[0] && m.ranking[0].id === myId) Sound.win();
        // Never cover a rider who is still going; onMyCrash shows the results instead.
        if (!(raceOn && bike && !bike.crashed)) finishRound();
        break;
      case 'left': ghosts.delete(m.id); break;
      case 'left-room': resetToHome(); break;
      case 'error': showErr(m.msg); if (!room) showPanel('s-home'); break;
    }
  }

  function finishRound() {
    const shown = results;
    Sound.engine(false, 0, 0); Sound.rumble(0);
    raceOn = raceOn && !!bike; // keep animating your crash for a moment
    setTimeout(() => {
      if (results !== shown) return;
      $('banner').classList.add('hidden'); $('hud').classList.add('hidden'); note('');
      document.body.classList.remove('watching');
      showPanel('s-results'); renderResults();
    }, 1600);
  }

  function startRound(seed, r, inMs, racing) {
    round = r;
    track = S.buildTrack(seed);
    bike = racing ? S.createBike(track) : null;
    goLocal = performance.now() + inMs;
    raceOn = true; crashSent = false; crashedAt = 0; results = null; winnerId = null; stopWatching(); note('');
    ghosts.clear(); sparks.length = 0; cam.init = false; cam.zf = null; cam.spd = null; cam.hMax = 0;
    $('popups').innerHTML = '';
    $('banner').classList.add('hidden');
    if (!racing) banner('SPECTATING', 'You will ride from the next round');
    showPanel(null);
    $('hud').classList.remove('hidden');
  }

  function onMyCrash(fromServer) {
    crashedAt = performance.now();
    $('popups').innerHTML = ''; // keep the wipeout banner readable
    Sound.crash(); Sound.engine(false, 0, 0);
    if (!fromServer && !crashSent) {
      crashSent = true;
      send({ t: 'crash', reason: bike.crashed, s: S.score(bike), d: S.distanceM(bike), f: bike.flips });
    }
    crashSent = true;
    banner(bike.crashed === 'Swallowed by the collapse' ? 'COLLAPSED' : 'WIPEOUT', bike.crashed + ' · ' + S.distanceM(bike) + ' m · ' + S.score(bike) + ' pts');
    burst(S.bikeX(bike), bike.pts[2].y, '#ff2bd6', 40);
    note('');
    if (results) finishRound();
  }

  // ---------- input ----------
  const KEYMAP = { ArrowUp: 'gas', KeyW: 'gas', ArrowDown: 'brake', KeyS: 'brake', ArrowLeft: 'back', KeyA: 'back', ArrowRight: 'fwd', KeyD: 'fwd' };
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (e.code === 'KeyM' && !e.repeat) { Sound.toggle(); showMute(); return; }
    const k = KEYMAP[e.code];
    if (watchId !== null && !e.repeat && (k === 'back' || k === 'fwd')) stepWatch(k === 'fwd' ? 1 : -1);
    if (k) { keys[k] = true; e.preventDefault(); }
  });
  window.addEventListener('keyup', (e) => { const k = KEYMAP[e.code]; if (k) keys[k] = false; });
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
  if (matchMedia('(pointer: coarse)').matches) {
    $('touch').classList.remove('hidden');
    for (const b of $('touch').querySelectorAll('button')) {
      const k = b.dataset.k;
      const on = (e) => { e.preventDefault(); keys[k] = true; b.classList.add('on'); };
      const off = (e) => { e.preventDefault(); keys[k] = false; b.classList.remove('on'); };
      b.addEventListener('pointerdown', on); b.addEventListener('pointerup', off);
      b.addEventListener('pointercancel', off); b.addEventListener('pointerleave', off);
    }
  }
  function input() {
    return { throttle: keys.gas ? 1 : keys.brake ? -1 : 0, lean: (keys.fwd ? 1 : 0) - (keys.back ? 1 : 0) };
  }

  // ---------- simulation ----------
  let acc = 0, last = performance.now(), lastCount = '', airborne = 0;
  function update(now) {
    let frame = Math.min(0.1, (now - last) / 1000); last = now;
    if (!raceOn || !track) return;
    const t = raceTime();
    const cd = $('countdown');
    const label = t < 0 ? String(Math.ceil(-t)) : t < 0.8 ? 'GO!' : '';
    if (label !== lastCount) { if (label && Number(label) <= 3) Sound.beep(false); if (label === 'GO!') Sound.beep(true); lastCount = label; }
    if (label) { cd.classList.remove('hidden'); cd.textContent = label; } else cd.classList.add('hidden');

    if (bike) {
      acc += frame;
      const inp = t >= 0 ? input() : { throttle: 0, lean: 0 };
      while (acc >= DT) {
        S.stepBike(bike, track, inp, DT);
        acc -= DT;
      }
      if (!bike.crashed && t >= 0 && S.bikeX(bike) < S.collapseX(t)) S.crash(bike, 'Swallowed by the collapse');
      if (bike.crashed && !crashedAt) onMyCrash(false);
      while (bike.events.length) {
        const e = bike.events.shift(); popup(e.label, e.pts, e.kind);
        if (e.kind !== 'distance') burst(S.bikeX(bike), bike.pts[1].y, e.kind === 'combo' ? '#ffb000' : '#b6ff00', 24);
        if (e.kind === 'combo') Sound.combo(e.n);
        if (e.kind === 'flip') Sound.trick(/FRONT/.test(e.label), Number((e.label.match(/x(\d+)/) || [0, 1])[1]));
      }
      // engine and landing sounds
      const grounded = bike.gR || bike.gF;
      Sound.engine(!bike.crashed && t >= 0, bike.speed, inp.throttle);
      if (!grounded && bike.air > 0.25) airborne = Math.max(airborne, bike.air);
      if (grounded && airborne > 0) { if (!bike.crashed) Sound.land(airborne / 1.2); airborne = 0; }
      if (!bike.crashed && now - lastSend > SEND_MS) {
        lastSend = now;
        const [R, F, Hd] = bike.pts;
        const r1 = (v) => Math.round(v * 10) / 10;
        send({ t: 'state', p: [r1(R.x), r1(R.y), r1(F.x), r1(F.y), r1(Hd.x), r1(Hd.y), r1(bike.spin % 100)], x: Math.round(S.bikeX(bike)), s: S.score(bike), d: S.distanceM(bike), f: bike.flips });
      }
    }
    if (!bike) Sound.engine(false, 0, 0);
    // sparks
    const cx = S.collapseX(Math.max(0, t));
    const refX = bike && !bike.crashed ? S.bikeX(bike) : leaderX();
    Sound.rumble(t > S.COLLAPSE.delay ? 0.15 + 0.85 * Math.max(0, 1 - (refX - cx) / 700) : 0);
    if (t > S.COLLAPSE.delay && Math.random() < 0.9) {
      const gy = track.groundY(cx);
      if (!Number.isNaN(gy)) sparks.push({ x: cx + Math.random() * 10, y: gy, vx: -60 - Math.random() * 160, vy: -Math.random() * 260, life: 0.6 + Math.random() * 0.6, c: Math.random() < 0.5 ? '#ff2bd6' : '#ff5a5a' });
    }
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i]; s.life -= frame; s.vy += 600 * frame; s.x += s.vx * frame; s.y += s.vy * frame;
      if (s.life <= 0) sparks.splice(i, 1);
    }
    updateWatch(now);
    updateHud(t);
  }
  function burst(x, y, c, n) {
    for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, v = 80 + Math.random() * 320; sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 100, life: 0.5 + Math.random() * 0.7, c }); }
  }

  // ---------- ghosts ----------
  function ghostPose(gh, now) {
    const b = gh.buf; if (!b.length) return null;
    const rt = now - INTERP_MS;
    if (rt <= b[0].at || b.length === 1) return b[0].p;
    for (let i = b.length - 1; i > 0; i--) {
      if (b[i - 1].at <= rt) {
        const a = b[i - 1], c = b[i];
        if (rt >= c.at) return c.p;
        const k = (rt - a.at) / (c.at - a.at || 1);
        return a.p.map((v, j) => (j === 6 ? c.p[6] : v + (c.p[j] - v) * k));
      }
    }
    return b[b.length - 1].p;
  }

  // ---------- HUD ----------
  let hudT = 0, edgeTop = 0; // edgeTop: first free y under the leaderboard
  function updateHud(t) {
    const now = performance.now(); if (now - hudT < 100) return; hudT = now;
    const cx = S.collapseX(Math.max(0, t));
    if (bike) {
      $('h-dist').textContent = S.distanceM(bike) + ' m';
      $('h-score').textContent = S.score(bike);
      $('h-flips').textContent = bike.flips;
      $('h-rate').textContent = 'x' + S.distanceRate(S.distanceM(bike));
    }
    const combo = bike && !bike.crashed ? S.comboState(bike) : { count: 0 };
    $('combo').classList.toggle('hidden', !combo.count);
    if (combo.count) {
      $('combo-text').textContent = combo.count + (combo.count > 1 ? ' FLIPS' : ' FLIP') + (combo.next ? ' · NEXT +' + combo.next : '');
      $('combo-fill').style.width = (100 * combo.left / S.COMBO_WINDOW) + '%';
      $('combo').classList.toggle('hot', combo.count >= 3);
    }
    const refX = bike && !bike.crashed ? S.bikeX(bike) : leaderX();
    const gap = Math.max(0, (refX - cx) / S.PX_PER_M);
    const danger = gap < 30;
    $('collapse-fill').style.width = Math.max(0, Math.min(100, 100 - gap)) + '%';
    const txt = $('collapse-text');
    txt.textContent = t < S.COLLAPSE.delay ? 'COLLAPSE IN ' + Math.max(0, Math.ceil(S.COLLAPSE.delay - t)) + 's' : 'COLLAPSE ' + Math.round(gap) + ' m BEHIND · ' + Math.round(S.collapseSpeed(t) / S.PX_PER_M * 3.6) + ' km/h';
    txt.classList.toggle('danger', danger && t > S.COLLAPSE.delay);
    if (!room) return;
    updateStrip(cx, now);
    updateWatchBar();
    const racers = room.players.filter((p) => p.racing);
    const rows = racers.map((p) => {
      const gh = ghosts.get(p.id);
      const isMe = p.id === myId;
      const d = isMe && bike ? S.distanceM(bike) : gh ? gh.d || 0 : 0;
      const alive = isMe && bike ? !bike.crashed : gh ? gh.alive !== false && p.alive !== false : p.alive;
      return { p, d, alive, isMe };
    }).sort((a, b) => (b.alive - a.alive) || b.d - a.d);
    $('h-alive').textContent = rows.filter((r) => r.alive).length + ' / ' + racers.length + ' ALIVE';
    const ol = $('h-board'); ol.innerHTML = '';
    // phones: only the top 3 and you, so the list doesn't cover the track
    const shown = H < 480 && watchId === null ? rows.filter((r, i) => i < 3 || r.isMe) : rows;
    for (const r of shown) {
      const li = document.createElement('li'); li.dataset.id = r.p.id; li.className = !r.alive ? 'out' : r.p.id === watchId ? 'watched' : '';
      const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = r.p.color;
      li.append(sw, document.createTextNode((r.p.id === winnerId ? '★ ' : '') + (r.isMe ? 'You' : r.p.name) + '  ' + r.d + ' m'));
      ol.appendChild(li);
    }
    edgeTop = ol.getBoundingClientRect().bottom + 8;
  }
  // The living rider (other than you) who is farthest ahead.
  function leader() {
    let best = null; const now = performance.now();
    for (const [id, gh] of ghosts) { if (gh.alive === false) continue; const p = ghostPose(gh, now); if (p && (!best || p[0] > best.p[0])) best = { id, p }; }
    return best;
  }
  function leaderX() {
    const p = watchPose(performance.now()) || (leader() || {}).p;
    if (p) return (p[0] + p[2]) / 2;
    if (bike) return S.bikeX(bike);
    return 0;
  }

  // ---------- watching others once you're out ----------
  const WATCH_AFTER_MS = 1800, WATCH_LINGER_MS = 1300; // see your own crash first; see theirs before moving on
  function watchPose(now) { const gh = watchId !== null && ghosts.get(watchId); return gh ? ghostPose(gh, now) : null; }
  function watchable() { // room order, so stepping through riders is predictable
    return room ? room.players.filter((p) => { const gh = ghosts.get(p.id); return gh && gh.alive !== false && gh.buf.length; }) : [];
  }
  function watch(id) {
    const from = watchPose(performance.now());
    if (watchId === null) { // clear the middle of the screen; late joiners get a moment to read the banner
      const r = round;
      if (bike) $('banner').classList.add('hidden');
      else setTimeout(() => { if (round === r && !bike) $('banner').classList.add('hidden'); }, 2500);
    }
    watchId = id; watchLost = 0;
    const to = watchPose(performance.now());
    if (!from || !to || Math.abs(from[0] - to[0]) > W) cam.init = false; // far away: cut instead of sweeping across the track
    document.body.classList.add('watching');
    hudT = 0;
  }
  function stopWatching() { watchId = null; watchLost = 0; document.body.classList.remove('watching'); }
  function stepWatch(dir) {
    const list = watchable(); if (watchId === null || results || !list.length) return;
    const i = list.findIndex((p) => p.id === watchId);
    const next = i < 0 ? list[0] : list[(i + dir + list.length) % list.length];
    if (next.id !== watchId) watch(next.id);
  }
  function updateWatch(now) {
    if (results || (bike && !(bike.crashed && now - crashedAt > WATCH_AFTER_MS))) return;
    const gh = watchId !== null && ghosts.get(watchId);
    if (gh && gh.alive !== false) return;
    if (gh && !watchLost) watchLost = now;
    if (gh && now - watchLost < WATCH_LINGER_MS) return;
    const l = leader(); if (l) watch(l.id);
  }
  function updateWatchBar() {
    if (watchId === null) return;
    const p = playerById(watchId), gh = ghosts.get(watchId); if (!p) return;
    $('watch-name').textContent = p.name; $('watch-name').style.color = p.color;
    $('watch-label').textContent = gh && gh.alive === false ? 'OUT' : winnerId === watchId ? 'WINNER, STILL RIDING' : 'WATCHING';
    const choice = watchable().some((q) => q.id !== watchId);
    for (const id of ['watch-prev', 'watch-next']) $(id).classList.toggle('off', !choice);
  }
  for (const [id, dir] of [['watch-prev', -1], ['watch-next', 1]]) $(id).addEventListener('click', () => { stepWatch(dir); $(id).blur(); });
  $('h-board').addEventListener('pointerdown', (e) => { // tap a name in the leaderboard to follow them
    const li = e.target.closest('li'); if (!li || watchId === null || results) return;
    const p = watchable().find((q) => String(q.id) === li.dataset.id); if (p) watch(p.id);
  });

  // Race strip: everyone still riding, between the collapse (left end) and the leader (right end).
  let stripSpan = 0;
  const stripDots = new Map(); // id -> element
  function updateStrip(cx, now) {
    const multi = room.players.filter((p) => p.racing).length > 1;
    $('strip').classList.toggle('hidden', !multi); $('collapse-meter').classList.toggle('hidden', multi);
    const at = new Map();
    if (multi) {
      for (const [id, gh] of ghosts) { const p = gh.alive === false ? null : ghostPose(gh, now); if (p) at.set(id, (p[0] + p[2]) / 2); }
      if (bike && !bike.crashed) at.set(myId, S.bikeX(bike));
    }
    for (const [id, el] of stripDots) if (!at.has(id)) { el.remove(); stripDots.delete(id); }
    if (!at.size) { stripSpan = 0; return; }
    // at least 100 m wide, and rescaled slowly so the dots don't jump about
    const want = Math.max(100 * S.PX_PER_M, Math.max(...at.values()) - cx) * 1.06;
    stripSpan = stripSpan ? Math.max(want / 1.06, stripSpan + (want - stripSpan) * 0.1) : want;
    for (const [id, x] of at) {
      let el = stripDots.get(id);
      if (!el) {
        const p = playerById(id); if (!p) continue;
        el = document.createElement('span'); el.style.background = p.color; el.style.color = p.color;
        $('strip').appendChild(el); stripDots.set(id, el);
      }
      el.classList.toggle('me', id === (watchId === null ? myId : watchId));
      el.style.left = (100 * Math.max(0, Math.min(1, (x - cx) / stripSpan))).toFixed(1) + '%';
    }
  }

  // ---------- rendering ----------
  function glowStroke(color, width, alpha) {
    ctx.globalAlpha = 0.12 * alpha; ctx.lineWidth = width * 5; ctx.strokeStyle = color; ctx.stroke();
    ctx.globalAlpha = 0.28 * alpha; ctx.lineWidth = width * 2.4; ctx.stroke();
    ctx.globalAlpha = alpha; ctx.lineWidth = width; ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function cameraTarget(now) {
    if (bike && watchId === null) {
      const [R, F, Hd] = bike.pts; const fx = (R.x + F.x + Hd.x) / 3, fy = (R.y + F.y + Hd.y) / 3;
      return { x: fx + Math.max(-50, Math.min(260, bike.speed * 0.28)), y: (R.y + F.y) / 2, focus: { x: fx, y: fy }, speed: bike.speed };
    }
    const p = watchPose(now) || (leader() || {}).p;
    if (p) { const fx = (p[0] + p[2]) / 2, fy = (p[1] + p[3]) / 2; return { x: fx + 120, y: fy, focus: { x: fx, y: fy }, speed: 600 }; }
    if (bike) { const [R, F] = bike.pts; return { x: (R.x + F.x) / 2, y: (R.y + F.y) / 2 }; }
    return { x: S.SPAWN_X, y: 0 };
  }

  function render(now) {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    // background
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#07041a'); bg.addColorStop(0.6, '#0d0526'); bg.addColorStop(1, '#1a0630');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

    const t = raceOn ? raceTime() : 0;
    const baseZoom = Math.max(0.55, Math.min(1.25, H / 760));
    const target = track ? cameraTarget(now) : { x: performance.now() * 0.15, y: 0 };
    // Zoom out with speed and with height above the track, so big air stays in frame
    // Calm zoom: driven by speed and air height averaged over a few seconds, so it
    // doesn't pump in and out on every bump. Keeping the rider in frame is the
    // position clamp's job below, not the zoom's.
    let zf = 1;
    if (track && target.focus) {
      const sb = track.surfaceBelow(target.focus.x, target.focus.y);
      const h = sb ? Math.max(0, sb.y - target.focus.y - 60) : 200;
      cam.spd = cam.spd == null ? Math.abs(target.speed || 0) : cam.spd + (Math.abs(target.speed || 0) - cam.spd) * 0.01;
      cam.hMax = Math.max(h, (cam.hMax || 0) * 0.995); // remembers recent big air, fades over ~3 s
      const fast = Math.max(0, cam.spd - 450) / 2000;
      const high = Math.max(0, cam.hMax - 120) / 1500;
      zf = Math.max(0.75, 1 - fast - high);
    }
    if (cam.zf == null) cam.zf = zf;
    if (Math.abs(zf - cam.zf) > 0.03) cam.zf += (zf - cam.zf) * (zf < cam.zf ? 0.012 : 0.005);
    const zoom = baseZoom * cam.zf;
    if (!cam.init) { cam.x = target.x; cam.y = target.y; cam.init = true; }
    cam.x += (target.x - cam.x) * 0.12; cam.y += (target.y - cam.y) * 0.1;
    // Hard limits: the rider never leaves the middle 70% of the screen
    if (target.focus) {
      const sy = H * 0.58 + (target.focus.y - cam.y) * zoom;
      if (sy < H * 0.15) cam.y = target.focus.y - (H * 0.15 - H * 0.58) / zoom;
      if (sy > H * 0.85) cam.y = target.focus.y - (H * 0.85 - H * 0.58) / zoom;
      const sx = W * 0.38 + (target.focus.x - cam.x) * zoom;
      if (sx < W * 0.12) cam.x = target.focus.x - (W * 0.12 - W * 0.38) / zoom;
      if (sx > W * 0.8) cam.x = target.focus.x - (W * 0.8 - W * 0.38) / zoom;
    }
    const ox = W * 0.38 - cam.x * zoom, oy = H * 0.58 - cam.y * zoom;
    if (bike) { const [R, F] = bike.pts; lastView = { sx: ox + (R.x + F.x) / 2 * zoom, sy: oy + (R.y + F.y) / 2 * zoom, zoom, W, H }; }

    drawBackdrop(cam.x, zoom, now);

    if (!track) { drawIdleTrack(now); return; }

    ctx.setTransform(DPR * zoom, 0, 0, DPR * zoom, DPR * ox, DPR * oy);
    const viewL = -ox / zoom - 60, viewR = (W - ox) / zoom + 60, viewB = (H - oy) / zoom + 40;
    const cx = S.collapseX(Math.max(0, t));
    drawTrack(viewL, viewR, viewB, cx, t);
    drawCollapseFront(cx, (-oy) / zoom, viewB, now);

    // ghosts: clearly visible, but faded where they overlap you so your own bike stays readable
    const riders = [];
    const mine = bike && !bike.crashed ? { x: S.bikeX(bike), y: (bike.pts[0].y + bike.pts[1].y) / 2 } : null;
    for (const [id, gh] of ghosts) {
      const p = ghostPose(gh, now); if (!p) continue;
      const pl = playerById(id); const color = pl ? pl.color : '#888';
      const x = (p[0] + p[2]) / 2, y = (p[1] + p[3]) / 2;
      const near = mine ? Math.max(0, Math.min(1, (Math.hypot(x - mine.x, y - mine.y) - 30) / 110)) : 1;
      if (x > viewL - 60 && x < viewR + 60) drawBike(p, p[6], color, gh.alive === false ? 0.18 : 0.4 + 0.45 * near, 0);
      if (gh.alive !== false && pl) riders.push({ id, name: pl.name, color, x, sx: ox + x * zoom, sy: oy + Math.min(p[5], y) * zoom, low: oy + y * zoom });
    }
    // me
    if (bike) {
      const [R, F, Hd] = bike.pts; const pl = me();
      drawBike([R.x, R.y, F.x, F.y, Hd.x, Hd.y], bike.spin, pl ? pl.color : '#00f0ff', 1, bike.crashed ? 0 : bike.lean);
    }
    // sparks
    ctx.globalCompositeOperation = 'lighter';
    for (const s of sparks) { ctx.globalAlpha = Math.max(0, Math.min(1, s.life * 1.6)); ctx.fillStyle = s.c; ctx.fillRect(s.x - 1.5, s.y - 1.5, 3, 3); }
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';

    // danger vignette
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    if (bike && !bike.crashed && t > S.COLLAPSE.delay) {
      const gap = S.bikeX(bike) - cx;
      if (gap < 400) {
        const a = (1 - gap / 400) * (0.45 + 0.15 * Math.sin(now / 90));
        const g = ctx.createLinearGradient(0, 0, W * 0.45, 0);
        g.addColorStop(0, 'rgba(255,30,90,' + a.toFixed(3) + ')'); g.addColorStop(1, 'rgba(255,30,90,0)');
        ctx.fillStyle = g; ctx.fillRect(0, 0, W * 0.45, H);
      }
    }
    if (raceOn) drawRiderMarkers(riders, mine ? mine.x : target.focus ? target.focus.x : target.x);
  }

  // Name tags over riders in view, and arrows with name and distance at the edge for riders out of view.
  function drawRiderMarkers(riders, refX) {
    const fs = Math.max(14, Math.min(22, H / 48)), line = fs + 5;
    ctx.font = '700 ' + fs + 'px system-ui, sans-serif'; ctx.lineJoin = 'round';
    const text = (s, x, y, color) => {
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(5,3,13,.85)'; ctx.strokeText(s, x, y);
      ctx.fillStyle = color; ctx.fillText(s, x, y);
    };
    const tri = (x, y, dx, dy, color) => {
      const r = fs * 0.55; ctx.beginPath();
      ctx.moveTo(x + dx * r, y + dy * r); ctx.lineTo(x - dx * r - dy * r, y - dy * r - dx * r); ctx.lineTo(x - dx * r + dy * r, y - dy * r + dx * r);
      ctx.closePath(); ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(5,3,13,.85)'; ctx.stroke(); ctx.fillStyle = color; ctx.fill();
    };
    const left = [], right = [], tags = [];
    for (const r of riders.sort((a, b) => a.id - b.id)) {
      if (r.sx < 0) { left.push(r); continue; }
      if (r.sx > W) { right.push(r); continue; }
      const w = ctx.measureText(r.name).width, x = Math.max(w / 2 + 8, Math.min(W - w / 2 - 8, r.sx));
      const above = r.low < 0, below = r.sy > H;
      let y = above ? 118 : below ? H - 34 : Math.max(line, r.sy - 20);
      for (let again = true; again;) { // stack tags that would overlap
        again = false;
        for (const o of tags) if (Math.abs(o.x - x) < (o.w + w) / 2 + 6 && Math.abs(o.y - y) < line) { y = above ? o.y + line : o.y - line; again = true; }
      }
      tags.push({ x, y, w });
      ctx.textAlign = 'center'; text(r.name, x, y, r.color);
      if (above) tri(x, y - line, 0, -1, r.color); else if (below) tri(x, H - 16, 0, 1, r.color);
    }
    const edge = (list, dir) => {
      if (!list.length) return;
      list.sort((a, b) => dir * (a.x - b.x)); // nearest first
      const y0 = Math.max(H * 0.3, dir > 0 ? edgeTop : 0) + line / 2;
      const room4 = Math.max(1, Math.min(4, Math.floor((H - 115 - y0) / line)));
      const show = list.length > room4 ? Math.max(1, room4 - 1) : list.length;
      const bx = dir > 0 ? W - 18 : 18, tx = bx - dir * (fs * 0.55 + 8);
      ctx.textAlign = dir > 0 ? 'right' : 'left'; ctx.textBaseline = 'middle';
      for (let i = 0; i < show; i++) {
        const r = list[i], y = y0 + i * line;
        tri(bx, y, dir, 0, r.color);
        text(r.name + '  ' + Math.round(Math.abs(r.x - refX) / S.PX_PER_M) + ' m', tx, y, r.color);
      }
      if (show < list.length && room4 > 1) text('+' + (list.length - show) + ' more', tx, y0 + show * line, '#b9c6e0');
      ctx.textBaseline = 'alphabetic';
    };
    edge(left, -1); edge(right, 1);
  }

  function drawBackdrop(camX, zoom, now) {
    // stars
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 90; i++) {
      const sx = ((i * 9301 + 49297) % 233280) / 233280, sy = ((i * 4096 + 150889) % 714025) / 714025;
      const x = ((sx * W * 3 - camX * 0.03) % W + W) % W;
      ctx.globalAlpha = 0.25 + 0.5 * ((i * 7) % 10) / 10 * (0.7 + 0.3 * Math.sin(now / 700 + i));
      ctx.fillRect(x, sy * H * 0.6, 1.5, 1.5);
    }
    ctx.globalAlpha = 1;
    // sun
    const sunX = W * 0.72, sunY = H * 0.5, sr = Math.min(W, H) * 0.17;
    const sg = ctx.createLinearGradient(0, sunY - sr, 0, sunY + sr);
    sg.addColorStop(0, 'rgba(255,190,0,.38)'); sg.addColorStop(1, 'rgba(255,43,214,.22)');
    ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(sunX, sunY, sr, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#0d0526';
    for (let k = 0; k < 6; k++) ctx.fillRect(sunX - sr, sunY + k * sr * 0.17, sr * 2, 2 + k * 1.3);
    // far mountains
    for (const [par, base, amp, col, a] of [[0.08, 0.62, 0.14, '#8a7dff', 0.22], [0.18, 0.7, 0.1, '#ff2bd6', 0.26]]) {
      ctx.beginPath();
      for (let x = -10; x <= W + 10; x += 12) {
        const wx = x + camX * par;
        const y = H * base - H * amp * (0.5 + 0.3 * Math.sin(wx / 230) + 0.2 * Math.sin(wx / 97 + 1.3) + 0.12 * Math.sin(wx / 41));
        x === -10 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.lineTo(W + 10, H); ctx.lineTo(-10, H); ctx.closePath();
      ctx.fillStyle = 'rgba(8,4,24,.85)'; ctx.fill();
      glowStroke(col, 1.4, a);
    }
    // perspective grid floor
    ctx.strokeStyle = '#ff2bd6'; ctx.lineWidth = 1;
    const hz = H * 0.78;
    ctx.globalAlpha = 0.09;
    ctx.beginPath();
    for (let i = -20; i <= 20; i++) { const off = ((camX * 0.35) % 80 + 80) % 80; const x0 = W / 2 + (i * 80 - off) * 0.25, x1 = W / 2 + (i * 80 - off) * 3; ctx.moveTo(x0, hz); ctx.lineTo(x1, H); }
    for (let j = 0; j < 8; j++) { const y = hz + (H - hz) * Math.pow(j / 8, 1.8); ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.stroke(); ctx.globalAlpha = 1;
  }

  function drawIdleTrack(now) {
    ctx.beginPath();
    for (let x = 0; x <= W; x += 10) { const y = H * 0.8 + Math.sin((x + now * 0.2) / 140) * 26; x ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    glowStroke('#00f0ff', 2.5, 0.8);
  }

  function hash(i) { const s = Math.sin(i * 127.1) * 43758.5453; return s - Math.floor(s); }

  function drawTrack(viewL, viewR, viewB, cx, t) {
    const step = track.step;
    const i0 = Math.max(0, Math.floor(Math.max(viewL, cx) / step)), i1 = Math.ceil(viewR / step);
    // fill under intact track
    ctx.beginPath(); let open = false, startX = 0;
    const flush = (endX) => {
      if (!open) return; ctx.lineTo(endX, viewB); ctx.lineTo(startX, viewB); ctx.closePath(); open = false;
    };
    for (let i = i0; i <= i1; i++) {
      const y = track.sample(i); const x = i * step;
      if (Number.isNaN(y)) { flush((i - 1) * step); continue; }
      if (!open) { ctx.moveTo(x, viewB); ctx.lineTo(x, y); open = true; startX = x; } else ctx.lineTo(x, y);
    }
    flush(i1 * step);
    const fg = ctx.createLinearGradient(0, cam.y - 100, 0, cam.y + 500);
    fg.addColorStop(0, 'rgba(0,240,255,.13)'); fg.addColorStop(1, 'rgba(0,240,255,0)');
    ctx.fillStyle = fg; ctx.fill();

    // line
    ctx.beginPath(); let pen = false;
    for (let i = i0; i <= i1; i++) {
      const y = track.sample(i);
      if (Number.isNaN(y)) { pen = false; continue; }
      pen ? ctx.lineTo(i * step, y) : ctx.moveTo(i * step, y); pen = true;
    }
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    glowStroke('#00f0ff', 3, 1);

    // platforms: upper decks and floating stones
    for (const pl of track.plats) {
      if (pl.x1 < viewL || pl.x0 > viewR) continue;
      drawPlatform(pl, viewL, viewR, viewB, cx, t);
    }

    // distance markers every 100 m
    ctx.font = '600 12px system-ui, sans-serif'; ctx.textAlign = 'center';
    const mStep = 100 * S.PX_PER_M;
    for (let mx = Math.ceil(Math.max(viewL, cx) / mStep) * mStep; mx < viewR; mx += mStep) {
      const gy = track.groundY(mx); if (Number.isNaN(gy)) continue;
      ctx.fillStyle = 'rgba(182,255,0,.7)'; ctx.fillRect(mx - 1, gy - 40, 2, 30);
      ctx.fillText(Math.round((mx - S.SPAWN_X) / S.PX_PER_M) + ' m', mx, gy - 48);
    }

    // crumbling pieces behind the collapse line
    if (t <= S.COLLAPSE.delay - 0.5) return;
    const c0 = Math.max(0, Math.floor(Math.max(viewL, cx - 1600) / step));
    const c1 = Math.min(Math.floor(cx / step), i1);
    for (let i = c0; i < c1; i++) crumblePiece(i * step, track.sample(i), track.sample(i + 1), i, cx);
  }

  function crumblePiece(x, ya, yb, seed, cx) {
    if (Number.isNaN(ya) || Number.isNaN(yb)) return;
    const step = track.step; const behind = cx - x;
    const fall = Math.pow(behind / 220, 2) * 90 * (0.6 + hash(seed) * 0.8);
    const rot = (hash(seed + 7) - 0.5) * behind / 180;
    const a = Math.max(0, 1 - behind / 1600);
    ctx.save(); ctx.translate(x + step / 2, (ya + yb) / 2 + fall); ctx.rotate(rot);
    ctx.beginPath(); ctx.moveTo(-step / 2, (ya - yb) / 2); ctx.lineTo(step / 2, (yb - ya) / 2);
    glowStroke(behind < 90 ? '#ff2bd6' : '#ff5a5a', 2.5, a);
    ctx.restore();
  }

  const PLAT_COLOR = { deck: '#3dff9a', stone: '#ffb000' };
  function drawPlatform(pl, viewL, viewR, viewB, cx, t) {
    const step = track.step; const n = pl.ys.length;
    const crumbling = t > S.COLLAPSE.delay - 0.5;
    const iStart = Math.max(0, Math.ceil((Math.max(viewL, crumbling ? cx : -Infinity) - pl.x0) / step));
    const iEnd = Math.min(n - 1, Math.floor((viewR - pl.x0) / step));
    const color = PLAT_COLOR[pl.kind] || '#a78bff';
    if (iEnd > iStart) {
      // supports / underside
      ctx.beginPath();
      if (pl.kind === 'deck') {
        for (let i = iStart; i <= iEnd; i++) {
          const x = pl.x0 + i * step, y = pl.ys[i];
          i === iStart ? ctx.moveTo(x, y + 8) : ctx.lineTo(x, y + 8);
        }
        for (let i = iStart; i <= iEnd; i++) {
          const x = pl.x0 + i * step;
          if (Math.round(x) % 140 !== 0) continue;
          const g = track.groundY(x);
          ctx.moveTo(x, pl.ys[i] + 8); ctx.lineTo(x, Number.isNaN(g) ? viewB : g);
        }
        glowStroke(color, 1.4, 0.5);
        // solid slab so the deck reads as a separate layer
        ctx.beginPath();
        for (let i = iStart; i <= iEnd; i++) { const x = pl.x0 + i * step; i === iStart ? ctx.moveTo(x, pl.ys[i]) : ctx.lineTo(x, pl.ys[i]); }
        for (let i = iEnd; i >= iStart; i--) ctx.lineTo(pl.x0 + i * step, pl.ys[i] + 8);
        ctx.closePath(); ctx.fillStyle = 'rgba(61,255,154,.22)'; ctx.fill();
      } else {
        const x0 = pl.x0 + iStart * step, x1 = pl.x0 + iEnd * step;
        const yb = pl.ys[iStart];
        ctx.moveTo(x0, yb); ctx.lineTo(x0 + (x1 - x0) * 0.3, yb + 26); ctx.lineTo(x0 + (x1 - x0) * 0.7, yb + 22); ctx.lineTo(x1, pl.ys[iEnd]);
        ctx.fillStyle = 'rgba(255,176,0,.07)'; ctx.fill();
        glowStroke(color, 1.2, 0.4);
      }
      // riding surface
      ctx.beginPath();
      for (let i = iStart; i <= iEnd; i++) { const x = pl.x0 + i * step; i === iStart ? ctx.moveTo(x, pl.ys[i]) : ctx.lineTo(x, pl.ys[i]); }
      glowStroke(color, 3.5, 1);
    }
    if (crumbling && pl.x0 < cx) {
      const a0 = Math.max(0, Math.floor((Math.max(viewL, cx - 1600) - pl.x0) / step));
      const a1 = Math.min(n - 1, Math.floor((cx - pl.x0) / step));
      for (let i = a0; i < a1; i++) crumblePiece(pl.x0 + i * step, pl.ys[i], pl.ys[i + 1], i + pl.x0, cx);
    }
  }

  function drawCollapseFront(cx, top, bottom, now) {
    if (raceTime() <= S.COLLAPSE.delay - 0.5) {
      // show where it will start
      ctx.setLineDash([8, 10]); ctx.beginPath(); ctx.moveTo(cx, top); ctx.lineTo(cx, bottom);
      glowStroke('#ff2bd6', 1.5, 0.5); ctx.setLineDash([]); return;
    }
    ctx.beginPath();
    for (let y = top; y <= bottom; y += 24) {
      const jx = cx + (Math.sin(y * 0.07 + now * 0.02) + (Math.random() - 0.5)) * 8;
      y === top ? ctx.moveTo(jx, y) : ctx.lineTo(jx, y);
    }
    glowStroke('#ff2bd6', 2, 0.9);
    const g = ctx.createLinearGradient(cx - 260, 0, cx, 0);
    g.addColorStop(0, 'rgba(255,43,214,0)'); g.addColorStop(1, 'rgba(255,43,214,.18)');
    ctx.fillStyle = g; ctx.fillRect(cx - 260, top, 260, bottom - top);
  }

  function drawBike(p, spin, color, alpha, lean) {
    const Rx = p[0], Ry = p[1], Fx = p[2], Fy = p[3], Hx = p[4], Hy = p[5];
    let dx = Fx - Rx, dy = Fy - Ry; const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
    const ux = dy, uy = -dx; // up
    const Mx = (Rx + Fx) / 2, My = (Ry + Fy) / 2;
    const P = (a, b) => [Mx + dx * a + ux * b, My + dy * a + uy * b];
    const seat = P(-8, 22), bar = [Fx - dx * 8 + ux * 32, Fy - dy * 8 + uy * 32], pedal = P(0, 6), fork = [Fx - dx * 4 + ux * 22, Fy - dy * 4 + uy * 22];
    const r = S.WHEEL_R;

    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    // wheels
    for (const [wx, wy] of [[Rx, Ry], [Fx, Fy]]) {
      ctx.beginPath(); ctx.arc(wx, wy, r, 0, Math.PI * 2); glowStroke(color, 2.4, alpha);
      ctx.beginPath();
      for (let k = 0; k < 3; k++) { const a = spin + k * Math.PI * 2 / 3; ctx.moveTo(wx, wy); ctx.lineTo(wx + Math.cos(a) * r * 0.85, wy + Math.sin(a) * r * 0.85); }
      glowStroke(color, 1, alpha * 0.7);
    }
    // frame
    ctx.beginPath();
    ctx.moveTo(Rx, Ry); ctx.lineTo(seat[0], seat[1]); ctx.lineTo(fork[0], fork[1]); ctx.lineTo(Fx, Fy);
    ctx.moveTo(Rx, Ry); ctx.lineTo(pedal[0], pedal[1]); ctx.lineTo(fork[0], fork[1]);
    ctx.moveTo(fork[0], fork[1]); ctx.lineTo(bar[0], bar[1]);
    glowStroke(color, 2.2, alpha);

    // rider
    const lx = lean * 7;
    const hip = [seat[0] + dx * lx * 0.4 + ux * 4, seat[1] + dy * lx * 0.4 + uy * 4];
    const head = [Hx + dx * lx, Hy + dy * lx];
    const sh = [hip[0] + (head[0] - hip[0]) * 0.72, hip[1] + (head[1] - hip[1]) * 0.72];
    const knee = [(hip[0] + pedal[0]) / 2 + dx * 11, (hip[1] + pedal[1]) / 2 + dy * 11];
    const elbow = [(sh[0] + bar[0]) / 2 - ux * 6, (sh[1] + bar[1]) / 2 - uy * 6];
    ctx.beginPath();
    ctx.moveTo(pedal[0], pedal[1]); ctx.lineTo(knee[0], knee[1]); ctx.lineTo(hip[0], hip[1]); ctx.lineTo(sh[0], sh[1]);
    ctx.lineTo(elbow[0], elbow[1]); ctx.lineTo(bar[0], bar[1]);
    glowStroke('#ffffff', 2.4, alpha * 0.95);
    ctx.beginPath(); ctx.arc(head[0], head[1], 8, 0, Math.PI * 2);
    glowStroke('#ffffff', 2.2, alpha);
    // visor
    ctx.beginPath(); ctx.moveTo(head[0] + dx * 2 + ux * 1, head[1] + dy * 2 + uy * 1); ctx.lineTo(head[0] + dx * 8, head[1] + dy * 8);
    glowStroke(color, 2, alpha);
  }

  // ---------- main loop ----------
  function frame(now) {
    update(now);
    render(now);
    requestAnimationFrame(frame);
  }
  showPanel('s-home');
  requestAnimationFrame(frame);

  // test hook
  window.__voltline = { get view() { return lastView; }, get bike() { return bike; }, get track() { return track; }, get room() { return room; }, get ghosts() { return ghosts; }, keys };
})();
