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
  let s = tr.slopeAt(x + (b.air > 0 ? 80 : 40)); if (!Number.isFinite(s)) s = tr.slopeAt(x + 200);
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
// Flips are landable: lean back for ~280 degrees of rotation, then level out with the bot
let flipsLanded = 0;
for (let s = 1; s <= 20; s++) {
  r = run(s, 40, (b, tr) => { const o = bot(b, tr); if (b.air > 0.15 && b.rot > -4.9) o.lean = -1; return o; });
  flipsLanded += r.b.flips;
}
console.log('flips landed by scripted rider over 20 tracks:', flipsLanded);
assert(flipsLanded > 0, 'no flip could be landed');
console.log('avg bot survival', (tot / 10).toFixed(1));
console.log('sim tests passed');
