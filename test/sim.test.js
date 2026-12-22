const S = require('../public/shared.js');
const assert = require('assert');
const dt = 1 / 120;
function run(seed, secs, ctrl) {
  const tr = S.buildTrack(seed); const b = S.createBike(tr);
  let t = 0;
  for (; t < secs && !b.crashed; t += dt) S.stepBike(b, tr, ctrl(b, tr, t), dt);
  return { b, t, tr };
}
// Same seed builds the same track
assert.deepStrictEqual(S.buildTrack(42).ys.slice(0, 2000), S.buildTrack(42).ys.slice(0, 2000));
// Idle bike stays upright on the start pad
let r = run(1, 5, () => ({}));
assert(!r.b.crashed, 'idle crashed: ' + r.b.crashed);
// Throttle moves forward
r = run(1, 4, () => ({ throttle: 1 }));
console.log('throttle 4s: dist', S.distanceM(r.b), 'm crashed', r.b.crashed, 'speed', r.b.speed.toFixed(0));
assert(S.distanceM(r.b) > 60);
// Simple bot: throttle, keep frame parallel to ground; in air aim for level
function bot(b, tr) {
  const [R, F] = b.pts; const ang = Math.atan2(F.y - R.y, F.x - R.x);
  const pang = Math.atan2(F.py - R.py, F.px - R.px);
  const w = (ang - pang) * 120;
  const x = (R.x + F.x) / 2;
  const y = (R.y + F.y) / 2;
  const look = (dx) => { const sb = tr.surfaceBelow(x + dx, y - 30); return sb ? sb.slope : NaN; };
  let s = look(b.air > 0 ? 80 : 40); if (!Number.isFinite(s)) s = look(200);
  const target = Math.atan(Number.isFinite(s) ? s : 0);
  const err = ang - target;
  return { throttle: b.speed > 600 ? 0 : 1, lean: Math.max(-1, Math.min(1, -err * 4 - w * 0.5)) };
}
let tot = 0;
for (let s = 1; s <= 10; s++) {
  r = run(s, 60, bot);
  const cx = S.collapseX(r.t);
  console.log('seed', s, 'bot survived', r.t.toFixed(1) + 's', 'dist', S.distanceM(r.b) + 'm', 'flips', r.b.flips, r.b.crashed || 'ok', 'collapse at', Math.round(cx / 10) + 'm');
  tot += r.t;
}
// Flips are landable: ride at each big ramp, lean back through ~300 degrees, then level out
let flipsLanded = 0, flipTries = 0;
for (let s = 1; s <= 6; s++) {
  const tr = S.buildTrack(s); const ys = tr.ys;
  for (let i = 40; i < ys.length - 1; i++) {
    if (Number.isNaN(ys[i]) || !Number.isNaN(ys[i + 1]) || !(ys[i - 30] - ys[i] > 125)) continue;
    const lipX = i * S.STEP; const b = S.createBike(tr, lipX - 900);
    for (let t = 0; t < 5 && !b.crashed; t += dt) {
      const o = bot(b, tr); o.throttle = b.speed < 650 ? 1 : 0;
      if (S.bikeX(b) > lipX - 60 && b.air > 0.05 && b.rot > -5.2) o.lean = -1;
      const a0 = b.air; S.stepBike(b, tr, o, dt);
      if (a0 > 0.3 && b.air === 0) break;
    }
    flipTries++; flipsLanded += b.flips;
  }
}
console.log('flips landed off big ramps:', flipsLanded, '/', flipTries);
assert(flipsLanded > 0, 'no flip could be landed');
// Hitting the underside of an upper deck from the lower road is a wipeout
{
  const tr = S.buildTrack(2); const pl = tr.plats.find((q) => q.kind === 'deck' && q.ys.length > 40);
  const x = pl.x0 + 150; const b = S.createBike(tr, x);
  for (const p of b.pts) { p.py = p.y + 9; } // launch straight up at ~1000 px/s
  for (let t = 0; t < 1 && !b.crashed; t += dt) S.stepBike(b, tr, {}, dt);
  assert.strictEqual(b.crashed, 'Wiped out', 'deck underside should wipe you out');
  console.log('deck underside hit -> wipeout ok');
}
// Rolling off a deck entry slowly drops you to the lower road safely
{
  let crashes = 0, tries = 0;
  for (let seed = 1; seed <= 4; seed++) {
    const tr = S.buildTrack(seed);
    for (const pl of tr.plats.filter((q) => q.kind === 'deck')) {
      let lip = -1, best = 1e9;
      for (let x = pl.x0 - 400; x < pl.x0; x += 10) { const g = tr.groundY(x); if (!Number.isNaN(g) && g < best) { best = g; lip = x; } }
      const b = S.createBike(tr, lip - 400);
      for (let t = 0; t < 8 && !b.crashed && S.bikeX(b) < lip + 700; t += dt) {
        const o = bot(b, tr); o.throttle = b.speed < 150 ? 1 : (b.speed > 210 ? -1 : 0);
        S.stepBike(b, tr, o, dt);
      }
      tries++; if (b.crashed) crashes++;
    }
  }
  console.log('slow drops to the lower road:', tries - crashes, '/', tries, 'survived');
  assert(crashes <= tries * 0.1, 'slow deck drops should be survivable');
}
// Distance tiers: 1, then 2, then 3 points per metre
assert.deepStrictEqual([0, 999, 1000, 1500, 2000, 3000].map(S.distancePts), [0, 999, 1000, 2000, 3000, 6000]);
// Combo: drive real landings by handing the bike a finished flip just before it settles
{
  const tr = S.buildTrack(1);
  const play = (jumps) => { // jumps: [seconds, flips]
    const b = S.createBike(tr); const got = [];
    for (const [at, n] of jumps) {
      while (b.time < at) S.stepBike(b, tr, {}, dt);
      b.air = 1; b.ang0 = 0; b.rot = -2 * Math.PI * n; b.groundT = 0;
      while (b.air > 0) S.stepBike(b, tr, {}, dt);
      const c = b.events.filter((e) => e.kind === 'combo'); b.events.length = 0;
      got.push(c.length ? c[0].pts : 0);
    }
    return { got, b };
  };
  assert.deepStrictEqual(play([[1, 1], [3, 1], [5, 1], [7, 1]]).got, [0, 0, 400, 900]);
  assert.deepStrictEqual(play([[1, 1], [6, 1], [11, 1], [16, 1]]).got, [0, 0, 0, 0], 'slow flips earn no combo');
  assert.deepStrictEqual(play([[1, 1], [3, 2]]).got, [0, 400], 'a double counts as two');
  assert.deepStrictEqual(play([[1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [6, 1], [7, 1]]).got, [0, 0, 400, 900, 1600, 2500, 2500]);
  const { b } = play([[1, 1], [2, 1], [3, 1]]);
  assert.strictEqual(S.score(b), S.distancePts(S.distanceM(b)) + 3 * 500 + 400);
  while (b.time < 12) S.stepBike(b, tr, {}, dt);
  assert.strictEqual(S.comboState(b).count, 0, 'the combo runs out');
  console.log('combo and distance scoring ok');
}
console.log('avg bot survival', (tot / 10).toFixed(1));
console.log('sim tests passed');
