// Voltline shared code: seeded track, bike physics, collapse timing.
// Runs in the browser (window.Shared) and in Node (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Shared = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STEP = 10;            // track sample spacing (px)
  const TRACK_LEN = 90000;    // px (~9 km); flat forever after
  const SPAWN_X = 260;
  const PX_PER_M = 10;

  const WHEEL_R = 17;
  const HEAD_R = 8;  // matches the drawn helmet
  const WHEELBASE = 60;
  const HEAD_UP = 46;
  const GRAVITY = 1050; // a little floaty: longer air, softer landings
  const ACCEL = 3300;
  const VMAX = 960;
  const LEAN_AIR = 1890;     // lean strength in the air (lower = gentler); scaled with wheelbase so spin feel is unchanged
  const LEAN_GROUND = 1220;  // lean strength with both wheels on the ground
  const LEAN_PIVOT = 1700;   // lean strength with one wheel down (lets you save a snagged wheel)
  const SUSPENSION = 0.025;   // rider-to-wheel stiffness per solver pass (lower = bouncier, softer)
  const BOUNCE = 0.45;        // share of landing impact bounced back up
  const LANDING_KEEP = 1.0;  // on touchdown, forward speed is capped to horizontal speed before it
  const OVERSPEED_DRAG = 2.5; // how hard speed above VMAX bleeds off on the ground
  const BACKFLIP_PTS = 500;
  const FRONTFLIP_PTS = 750; // front flips are harder to land (blind landing), so they pay 50% more
  // Combo: flips landed within the last COMBO_WINDOW seconds (a double counts as two).
  // Two in a row is common, so the bonus starts at three and climbs steeply.
  const COMBO_WINDOW = 8;
  const COMBO_PTS = [0, 0, 0, 400, 900, 1600, 2500]; // indexed by flips in the window; the last value covers 6+
  // Points per metre rise with distance: 1 for the first 1000 m, then 2, then 3 from 2000 m on.
  const DIST_TIER_M = 1000;
  const DIST_RATES = [1, 2, 3];
  const LAND_SETTLE = 0.08; // seconds on the ground before a jump counts as landed
  const SPIN_MAX = 8;        // top spin speed in the air (rad/s, ~460 deg/s)

  const DECK_HEADROOM = 115; // min gap between the lower road and an upper deck (rider is ~75 tall)

  const COLLAPSE = { start: -500, delay: 3, v0: 230, a: 9.2, vmax: 1050 }; // vmax stays above rider VMAX so every round ends

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------- Track ----------
  // The main ground is one height per STEP (NaN = pit). Platforms are extra
  // one-way surfaces above it (upper decks, stepping stones): you land on them
  // from above and ride underneath them freely.
  function buildTrack(seed) {
    const rnd = mulberry32(seed >>> 0);
    const r = (a, b) => a + (b - a) * rnd();
    const ys = [];
    const plats = [];
    let y = 0;
    const n = (len) => Math.max(1, Math.round(len / STEP));
    const x = () => ys.length * STEP;
    const snap = (v) => Math.round(v / STEP) * STEP;

    function flat(len) { for (let i = 0; i < n(len); i++) ys.push(y); }
    function slope(len, dy) {
      dy = Math.max(-len * 0.55, Math.min(len * 0.55, dy));
      const k = n(len);
      for (let i = 1; i <= k; i++) ys.push(y + dy * (1 - Math.cos(Math.PI * i / k)) / 2);
      y += dy;
    }
    function hills(len, amp, count) {
      amp = Math.min(amp, (0.85 * len) / (Math.PI * count)); // keep max slope under ~0.85
      const k = n(len);
      for (let i = 1; i <= k; i++) { const s = Math.sin(Math.PI * count * i / k); ys.push(y - amp * s * s); }
    }
    function ramp(len, h) { // quadratic kicker, steepest at the lip
      h = Math.min(h, len * 0.48);
      const k = n(len); const y0 = y;
      for (let i = 1; i <= k; i++) { const t = i / k; ys.push(y0 - h * t * t); }
      y = y0 - h;
    }
    function landing(len, D) { // steep at the top, flattening out
      D = Math.min(D, len * 0.5);
      const k = n(len); const y0 = y;
      for (let i = 1; i <= k; i++) { const t = i / k; ys.push(y0 + D * (1 - (1 - t) * (1 - t))); }
      y = y0 + D;
    }
    function pit(len) { for (let i = 0; i < n(len); i++) ys.push(NaN); }
    function platform(x0, samples, kind) {
      plats.push({ x0, x1: x0 + (samples.length - 1) * STEP, ys: samples, kind });
    }

    function kicker(d) {
      const hasGap = rnd() < 0.45 + 0.35 * d;
      ramp(r(130, 210), r(40, 75 + 45 * d));
      if (hasGap) pit(r(50, 90 + 190 * d));
      y += r(0, 50);
      landing(r(260, 420), r(70, 160));
      flat(120);
    }
    function tabletop(d) {
      const h = r(50, 80 + 30 * d);
      ramp(r(150, 210), h);
      flat(r(120, 280));
      landing(r(280, 400), h + r(0, 40));
      flat(100);
    }
    // Big launch with a long landing: the place to throw flips.
    function megaRamp(d) {
      flat(r(200, 320));
      ramp(r(270, 330), r(135, 160));
      pit(r(160, 240 + 120 * d));
      y += r(80, 140);
      landing(r(520, 680), r(220, 300));
      flat(160);
    }
    function dropoff() {
      flat(r(150, 250));
      ramp(80, 14);
      landing(r(380, 480), r(170, 230));
      flat(120);
    }
    // Two layers: a kicker launches fast riders onto an upper deck. Slower riders
    // (or anyone who falls through a hole in the deck) take the lower road.
    function deck(d) {
      const y0 = y;
      const h = r(70, 100);
      ramp(r(160, 210), h);
      const lipX = x(), top = y;
      const depth = r(140, 200);
      const drop = h + depth;
      landing(drop / 0.5, drop);
      const lowLen = r(700, 1200 + 400 * d);
      const v = rnd();
      if (v < 0.4) hills(lowLen, r(10, 18), Math.max(3, Math.round(lowLen / 150)));
      else if (v < 0.75) hills(lowLen, r(25, 45), Math.max(1, Math.round(lowLen / 450)));
      else { flat(lowLen * 0.3); ramp(lowLen * 0.25, 30); landing(lowLen * 0.3, 30); flat(lowLen * 0.15); }
      slope(depth / 0.5, -depth);
      const endX = x();
      flat(r(150, 260));
      landing(r(300, 380), r(60, 110));
      flat(120);

      // Upper deck pieces, with holes that drop you to the lower road
      let px = snap(lipX + r(90, 140));
      const deckEnd = snap(endX + r(60, 200));
      let py = top + r(0, 18);
      const holes = Math.floor(r(0, 1.6 + 1.5 * d));
      const holeAt = [];
      for (let i = 0; i < holes; i++) holeAt.push(px + (deckEnd - px) * (0.3 + 0.5 * (i + rnd() * 0.6) / Math.max(1, holes)));
      while (px < deckEnd) {
        let stop = deckEnd;
        const hx = holeAt.find((hx) => hx > px + 200);
        if (hx != null && hx < deckEnd) stop = snap(hx);
        const k = Math.max(2, Math.round((stop - px) / STEP));
        const samples = [];
        const bump = rnd() < 0.5 ? r(8, 22) : 0;
        const lift = stop < deckEnd && rnd() < 0.6 ? r(12, 26) : 0; // little kicker before a hole
        for (let i = 0; i <= k; i++) {
          const t = i / k;
          let yy = py - bump * Math.sin(Math.PI * t * 2) ** 2;
          const tail = Math.max(0, (t - 0.85) / 0.15);
          yy -= lift * tail * tail;
          samples.push(yy);
        }
        addDeck(px, samples);
        if (stop >= deckEnd) break;
        holeAt.splice(holeAt.indexOf(holeAt.find((hx) => snap(hx) === stop)), 1);
        px = snap(stop + r(80, 120 + 40 * d));
        py += r(5, 25); // next piece a bit lower so you land on it from above
      }
    }
    // Keep only the part of a deck piece with enough headroom over the lower road,
    // since hitting a deck's underside wipes you out.
    function addDeck(x0, samples) {
      let bestA = 0, bestLen = 0, a = -1;
      for (let i = 0; i <= samples.length; i++) {
        let ok = false;
        if (i < samples.length) {
          const gi = Math.round((x0 + i * STEP) / STEP);
          const g = gi < ys.length ? ys[gi] : y;
          ok = Number.isNaN(g) || g - samples[i] >= DECK_HEADROOM;
        }
        if (ok && a < 0) a = i;
        if (!ok && a >= 0) { if (i - a > bestLen) { bestLen = i - a; bestA = a; } a = -1; }
      }
      if (bestLen >= 12) platform(x0 + bestA * STEP, samples.slice(bestA, bestA + bestLen), 'deck');
    }
    // A long pit crossed on floating stones. Falling in ends your run.
    function stones(d) {
      const h = r(50, 80);
      ramp(r(150, 200), h);
      const lipX = x(), top = y;
      const pitLen = r(650, 950 + 400 * d);
      pit(pitLen);
      const farX = x();
      let sx = snap(lipX + r(100, 150));
      let sy = top + r(-10, 30);
      while (farX - sx > 200) {
        const len = Math.min(r(150, 240), farX - sx - 100);
        const k = Math.max(4, Math.round(len / STEP));
        const kick = r(10, 18);
        const samples = [];
        for (let i = 0; i <= k; i++) { const t = Math.max(0, (i / k - 0.75) / 0.25); samples.push(sy - kick * t * t); }
        platform(sx, samples, 'stone');
        sx = snap(sx + k * STEP + r(50, 85 + 30 * d));
        sy += r(15, 40); // each stone sits a bit lower so a rolling jump reaches it
      }
      y = Math.max(sy, top) + r(10, 40);
      landing(r(260, 360), r(60, 120));
      flat(140);
    }
    const bias = () => -y * 0.35;

    flat(1100);
    hills(500, 25, 1);
    flat(200);
    let lastSpecial = 0;
    while (x() < TRACK_LEN) {
      const d = Math.min(1, x() / 40000);
      if (x() > 2500 && x() - lastSpecial > r(1500, 3000)) {
        const q = rnd();
        if (q < 0.30) deck(d);
        else if (q < 0.55) megaRamp(d);
        else if (q < 0.70 && x() > 6000) stones(d);
        else if (q < 0.85) tabletop(d);
        else dropoff();
        lastSpecial = x();
      } else {
        const p = rnd();
        if (p < 0.26) hills(r(400, 900), r(30, 70 + 110 * d), 1 + Math.floor(r(0, 3)));
        else if (p < 0.46) slope(r(300, 700), r(-140, 140) + bias());
        else if (p < 0.70) kicker(d);
        else if (p < 0.82) { const len = r(400, 800); hills(len, r(6, 12 + 8 * d), Math.max(2, Math.round(len / 170))); }
        else if (p < 0.90) slope(r(400, 700), r(-200, -120)); // climbs balance out the drops
        else flat(r(150, 400));
      }
      if (y < -900) slope(500, 300);
      if (y > 900) slope(500, -300);
    }

    // For pit samples: the lower (bigger y) of the two edges, used for "fell in" checks.
    const edge = new Float64Array(ys.length);
    let lastValid = ys[0];
    for (let i = 0; i < ys.length; i++) {
      if (!Number.isNaN(ys[i])) { lastValid = ys[i]; continue; }
      let j = i; while (j < ys.length && Number.isNaN(ys[j])) j++;
      const right = j < ys.length ? ys[j] : lastValid;
      const e = Math.max(lastValid, right);
      for (let k2 = i; k2 < j; k2++) edge[k2] = e;
      i = j - 1;
    }

    const last = ys.length - 1;
    function sample(i) { return i < 0 ? ys[0] : i > last ? ys[last] : ys[i]; }
    function groundY(px) {
      const fi = px / STEP; const i0 = Math.floor(fi);
      const a = sample(i0), b = sample(i0 + 1);
      if (Number.isNaN(a) || Number.isNaN(b)) return NaN;
      return a + (b - a) * (fi - i0);
    }
    function slopeAt(px) {
      const i0 = Math.floor(px / STEP);
      return (sample(i0 + 1) - sample(i0)) / STEP;
    }
    function fallY(px) {
      const i = Math.max(0, Math.min(last, Math.floor(px / STEP)));
      const e = Number.isNaN(ys[i]) ? edge[i] : ys[i];
      return e + 110;
    }

    // Platform lookup
    const BUCKET = 1000; const buckets = new Map(); const NONE = [];
    for (const pl of plats) {
      for (let b = Math.floor(pl.x0 / BUCKET); b <= Math.floor(pl.x1 / BUCKET); b++) {
        if (!buckets.has(b)) buckets.set(b, []);
        buckets.get(b).push(pl);
      }
    }
    function platsAt(px) { return buckets.get(Math.floor(px / BUCKET)) || NONE; }
    function platY(pl, px) {
      if (px < pl.x0 || px > pl.x1) return NaN;
      const fi = (px - pl.x0) / STEP; const i0 = Math.min(pl.ys.length - 2, Math.floor(fi));
      return pl.ys[i0] + (pl.ys[i0 + 1] - pl.ys[i0]) * (fi - i0);
    }
    function platSlope(pl, px) {
      const i0 = Math.max(0, Math.min(pl.ys.length - 2, Math.floor((px - pl.x0) / STEP)));
      return (pl.ys[i0 + 1] - pl.ys[i0]) / STEP;
    }
    // Nearest surface at or below (px, py): { y, slope } or null
    function surfaceBelow(px, py) {
      let best = null;
      const g = groundY(px);
      if (!Number.isNaN(g) && g >= py - 4) best = { y: g, slope: slopeAt(px) };
      for (const pl of platsAt(px)) {
        const gy = platY(pl, px);
        if (Number.isNaN(gy) || gy < py - 4) continue;
        if (!best || gy < best.y) best = { y: gy, slope: platSlope(pl, px) };
      }
      return best;
    }
    return { seed, ys, plats, step: STEP, length: ys.length * STEP, groundY, slopeAt, fallY, sample, platsAt, platY, platSlope, surfaceBelow };
  }

  // ---------- Collapse ----------
  function collapseX(t) {
    const c = COLLAPSE;
    const tt = Math.max(0, t - c.delay);
    const tcap = (c.vmax - c.v0) / c.a;
    if (tt < tcap) return c.start + c.v0 * tt + 0.5 * c.a * tt * tt;
    return c.start + c.v0 * tcap + 0.5 * c.a * tcap * tcap + c.vmax * (tt - tcap);
  }
  function collapseSpeed(t) {
    const c = COLLAPSE; const tt = Math.max(0, t - c.delay);
    return t < c.delay ? 0 : Math.min(c.vmax, c.v0 + c.a * tt);
  }

  // ---------- Bike ----------
  function pt(x, y) { return { x, y, px: x, py: y, ax: 0, ay: 0 }; }
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  function createBike(track, x) {
    x = x == null ? SPAWN_X : x;
    const R = pt(x, track.groundY(x) - WHEEL_R - 1);
    const F = pt(x + WHEELBASE, track.groundY(x + WHEELBASE) - WHEEL_R - 1);
    const H = pt((R.x + F.x) / 2 - 6, (R.y + F.y) / 2 - HEAD_UP);
    return {
      pts: [R, F, H],
      rest: [dist(R, F), dist(R, H), dist(F, H)],
      gR: false, gF: false, air: 0, rot: 0, lastAng: Math.atan2(F.y - R.y, F.x - R.x),
      crashed: null, trick: 0, flips: 0, time: 0, combo: [], bestCombo: 0, startX: x, maxX: x, spin: 0, speed: 0, lean: 0,
      events: [],
    };
  }

  function satisfy(a, b, rest, stiff) {
    const dx = b.x - a.x, dy = b.y - a.y; const d = Math.hypot(dx, dy) || 1e-6;
    const k = (d - rest) / d * 0.5 * stiff;
    a.x += dx * k; a.y += dy * k; b.x -= dx * k; b.y -= dy * k;
  }

  // ---------- Collision ----------
  // Wheels and body points are circles tested against the actual line segments
  // of the ground and platforms (not just the height under their centre), so a
  // wheel rolls over a lip or corner instead of snagging on it.

  // Closest approach of circle (px, py, r) to segment a-b. Returns null if clear,
  // else { nx, ny, pen, side } where side is the centre's signed height above the
  // segment's line.
  // thin: treat the segment as a thin plank (platforms seen by the rider's body),
  // so being underneath it is not the same as being inside it.
  function segHit(px, py, r, ax, ay, bx, by, thin) {
    const ex = bx - ax, ey = by - ay; const L2 = ex * ex + ey * ey; if (L2 < 1e-9) return null;
    const len = Math.sqrt(L2);
    const unx = ey / len, uny = -ex / len;                 // "up" normal of the segment
    const side = (px - ax) * unx + (py - ay) * uny;
    let t = ((px - ax) * ex + (py - ay) * ey) / L2;
    if (!thin && t > 0 && t < 1 && side < 0) return { nx: unx, ny: uny, pen: r - side, side }; // sunk below the surface
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = px - (ax + ex * t), dy = py - (ay + ey * t); const d = Math.hypot(dx, dy);
    if (d >= r) return null;
    if (d < 1e-6) return { nx: unx, ny: uny, pen: r, side };
    return { nx: dx / d, ny: dy / d, pen: r - d, side };
  }

  // Visit ground segments near x (skips pits) and platform segments.
  function forEachSeg(track, x, reach, fn) {
    const i0 = Math.floor((x - reach) / STEP) - 1, i1 = Math.floor((x + reach) / STEP) + 1;
    for (let i = i0; i <= i1; i++) {
      const a = track.sample(i), b = track.sample(i + 1);
      if (Number.isNaN(a) || Number.isNaN(b)) continue;
      fn(i * STEP, a, (i + 1) * STEP, b, null);
    }
    for (const pl of track.platsAt(x)) {
      if (x + reach < pl.x0 || x - reach > pl.x1) continue;
      const j0 = Math.max(0, Math.floor((x - reach - pl.x0) / STEP) - 1);
      const j1 = Math.min(pl.ys.length - 2, Math.floor((x + reach - pl.x0) / STEP) + 1);
      for (let j = j0; j <= j1; j++) fn(pl.x0 + j * STEP, pl.ys[j], pl.x0 + (j + 1) * STEP, pl.ys[j + 1], pl);
    }
  }

  // Is the point considered above this platform segment (so it's solid for it)?
  // Uses where the reference point was last step.
  function onTopOf(ref, refOff, ax, ay, bx, by) {
    const ex = bx - ax, ey = by - ay; const len = Math.hypot(ex, ey) || 1;
    return (ref.px - ax) * (ey / len) + (ref.py - ay) * (-ex / len) >= refOff;
  }

  // Push a circle out of the ground and any platform it is on. Returns the
  // contact normal of the deepest hit, or null.
  function collidePoint(p, r, track) {
    let best = null, bestPen = 0;
    forEachSeg(track, p.x, r, (ax, ay, bx, by, pl) => {
      if (pl && !onTopOf(p, r - 4, ax, ay, bx, by)) return; // one-way: came from below
      const h = segHit(p.x, p.y, r, ax, ay, bx, by);
      if (!h) return;
      p.x += h.nx * h.pen; p.y += h.ny * h.pen;
      if (h.pen > bestPen || !best) { best = { nx: h.nx, ny: h.ny }; bestPen = h.pen; }
    });
    return best;
  }

  // Clearance between a point and the nearest surface (negative = inside it).
  // ref decides whether a platform counts (we must be riding on top of it);
  // for the rider's body we pass the wheels' midpoint, so riding underneath a
  // deck never counts as hitting it.
  function clearance(p, track, ref, reach) {
    ref = ref || p;
    const refOff = ref === p ? -2 : WHEEL_R - 6;
    let best = Infinity;
    forEachSeg(track, p.x, reach, (ax, ay, bx, by, pl) => {
      // Wheels only touch a platform from above. The rider's body also hits one
      // from underneath (smacking a deck's underside from the lower road wipes you
      // out), but not when it's above the deck while the wheels dip below an edge.
      if (pl && !onTopOf(ref, refOff, ax, ay, bx, by)) {
        if (ref === p || onTopOf(p, 0, ax, ay, bx, by)) return;
        if (p.y - p.py > 0.5) return; // falling past a deck's front edge isn't hitting its underside
      }
      const h = segHit(p.x, p.y, reach, ax, ay, bx, by, !!pl && ref !== p);
      if (!h) return;
      const c = reach - h.pen;
      if (c < best) best = c;
    });
    return best;
  }

  function normAngle(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }

  function stepBike(b, track, input, dt) {
    const [R, F, H] = b.pts;
    b.time += dt;
    let dx = F.x - R.x, dy = F.y - R.y; const L = Math.hypot(dx, dy) || 1;
    dx /= L; dy /= L;
    const ux = dy, uy = -dx; // "up" perpendicular to the frame
    for (const p of b.pts) { p.ax = 0; p.ay = GRAVITY; }
    const grounded = b.gR || b.gF;
    const alive = !b.crashed;
    const lean = alive ? Math.max(-1, Math.min(1, input.lean || 0)) : 0;
    const thr = alive ? Math.max(-1, Math.min(1, input.throttle || 0)) : 0;
    b.lean += (lean - b.lean) * Math.min(1, dt * 12);

    // Speed along the frame (from rear wheel)
    const vx = (R.x - R.px) / dt, vy = (R.y - R.py) / dt;
    const along = vx * dx + vy * dy;
    b.speed = along;

    // angular velocity of the frame (rad/s, + = clockwise on screen = front dropping)
    const rvx0 = (F.x - F.px) - (R.x - R.px), rvy0 = (F.y - F.py) - (R.y - R.py);
    const omega = -(rvx0 * ux + rvy0 * uy) / (L * dt);
    if (lean && !(Math.abs(omega) > SPIN_MAX && Math.sign(omega) === Math.sign(lean))) {
      const k = (!grounded ? LEAN_AIR : (b.gR && b.gF) ? LEAN_GROUND : LEAN_PIVOT) * lean; // +1 = forward (front down)
      F.ax -= ux * k; F.ay -= uy * k;
      R.ax += ux * k; R.ay += uy * k;
    }
    if (!grounded) {
      // angular damping in the air: light while leaning, stronger when you let go
      const rvx = (F.x - F.px) - (R.x - R.px), rvy = (F.y - F.py) - (R.y - R.py);
      const w = rvx * ux + rvy * uy;
      const damp = w * (lean ? 0.01 : 0.035);
      F.px += ux * damp * 0.5; F.py += uy * damp * 0.5;
      R.px -= ux * damp * 0.5; R.py -= uy * damp * 0.5;
    }
    const rearTouch = b.gR || clearance(R, track, null, WHEEL_R + 4) < WHEEL_R + 3;
    if (rearTouch && thr) {
      let a = 0;
      if (thr > 0) { if (along < VMAX) a = ACCEL * thr * (1 - 0.8 * Math.max(0, along) / VMAX); }
      else { a = along > 20 ? 0.9 * ACCEL * thr : (along > -160 ? 0.4 * ACCEL * thr : 0); }
      R.ax += dx * a; R.ay += dy * a;
    }

    const dt2 = dt * dt;
    const pre = b.pts.map((p) => ({ x: p.x - p.px, y: p.y - p.py })); // per-step velocity before this step
    const comVx = (pre[0].x + pre[1].x + pre[2].x) / 3;
    for (const p of b.pts) {
      const nvx = (p.x - p.px) * 0.9996, nvy = (p.y - p.py) * 0.9996;
      p.px = p.x; p.py = p.y;
      p.x += nvx + p.ax * dt2; p.y += nvy + p.ay * dt2;
    }

    let cR = null, cF = null, cH = null;
    for (let it = 0; it < 6; it++) {
      satisfy(R, F, b.rest[0], 1); satisfy(R, H, b.rest[1], SUSPENSION); satisfy(F, H, b.rest[2], SUSPENSION);
      cR = collidePoint(R, WHEEL_R, track) || cR;
      cF = collidePoint(F, WHEEL_R, track) || cF;
      if (b.crashed) cH = collidePoint(H, 9, track) || cH;
    }
    // Velocity response at contacts. Kill motion into the ground and the pop from
    // being pushed out of it. On touchdown, don't let falling speed turn into extra
    // forward speed (that felt like a boost on every landing).
    const wasTouching = [b.gR, b.gF, false];
    [[R, cR, 0.9985, pre[0]], [F, cF, 0.9985, pre[1]], [H, cH, 0.9, pre[2]]].forEach(([p, c, fr, v0], idx) => {
      if (!c) return;
      let vx2 = p.x - p.px, vy2 = p.y - p.py;
      const vn = vx2 * c.nx + vy2 * c.ny;
      vx2 -= c.nx * vn; vy2 -= c.ny * vn;
      const tx = -c.ny, ty = c.nx; let vt = vx2 * tx + vy2 * ty;
      vt *= fr;
      if (!wasTouching[idx] && b.air > 0.2) { // a real landing, not a small bounce
        const cap = Math.max(Math.abs(comVx) * LANDING_KEEP, Math.abs(v0.x));
        if (Math.abs(vt) > cap) vt = Math.sign(vt) * cap;
      }
      let vb = 0;
      if (!wasTouching[idx] && vn < -2.5 && idx < 2) vb = -vn * BOUNCE; // bounce on a real impact
      p.px = p.x - tx * vt - c.nx * vb; p.py = p.y - ty * vt - c.ny * vb;
    });
    b.gR = !!cR; b.gF = !!cF;
    // Air resistance beyond top speed so long downhills don't run away
    if (b.gR || b.gF) {
      const sp = ((R.x - R.px) * dx + (R.y - R.py) * dy) / dt;
      if (sp > VMAX) {
        const k = Math.min(1, (sp - VMAX) * OVERSPEED_DRAG * dt / sp);
        for (const p of b.pts) { p.px += (p.x - p.px) * k; p.py += (p.y - p.py) * k; }
      }
    }
    const nowGrounded = b.gR || b.gF;

    b.spin += (along * dt) / WHEEL_R;

    if (!b.crashed) {
      // Body contact = crash
      const mx = (R.x + F.x) / 2, my = (R.y + F.y) / 2;
      const T = { x: (H.x + mx) / 2, y: (H.y + my) / 2, px: (H.px + (R.px + F.px) / 2) / 2, py: (H.py + (R.py + F.py) / 2) / 2 };
      const W = { x: mx, y: my, px: (R.px + F.px) / 2, py: (R.py + F.py) / 2 };
      if (clearance(H, track, W, 20) < HEAD_R || clearance(T, track, W, 20) < 4) crash(b, 'Wiped out');
      for (const p of b.pts) if (p.y > track.fallY(p.x)) { crash(b, 'Fell into a gap'); break; }
    }

    // Flip tracking. A flip counts each time the bike passes upside down and you
    // then land on your wheels, so steep takeoff or landing slopes don't matter.
    // A quick wheel tap mid-air doesn't end the jump; you have to settle first.
    const ang = Math.atan2(F.y - R.y, F.x - R.x);
    if (!nowGrounded) {
      if (b.air === 0) { b.rot = 0; b.ang0 = b.lastAng; }
      b.air += dt; b.groundT = 0;
      b.rot += normAngle(ang - b.lastAng);
    } else if (b.air > 0) {
      b.rot += normAngle(ang - b.lastAng);
      b.groundT = (b.groundT || 0) + dt;
      if (b.groundT >= LAND_SETTLE || b.crashed) landed(b);
    }
    b.lastAng = ang;

    const cx = (R.x + F.x) / 2;
    if (!b.crashed && cx > b.maxX) {
      const before = distanceRate(distanceM(b));
      b.maxX = cx;
      const rate = distanceRate(distanceM(b));
      if (rate > before) b.events.push({ kind: 'distance', label: rate + ' PTS PER METRE', pts: 0 });
    }
  }

  function countInversions(a0, rot) {
    const lo = Math.min(a0, a0 + rot), hi = Math.max(a0, a0 + rot), T = 2 * Math.PI;
    return Math.floor((hi - Math.PI) / T) - Math.floor((lo - Math.PI) / T);
  }

  function landed(b) {
    if (b.air > 0.25 && !b.crashed) {
      const nFlips = countInversions(b.ang0, b.rot);
      let pts = 0; let label = ''; let combo = null;
      if (nFlips > 0) {
        const base = b.rot < 0 ? BACKFLIP_PTS : FRONTFLIP_PTS;
        pts += base * nFlips + (base * 0.6) * nFlips * (nFlips - 1);
        b.flips += nFlips;
        label = (b.rot < 0 ? 'BACKFLIP' : 'FRONTFLIP') + (nFlips > 1 ? ' x' + nFlips : '');
        combo = addCombo(b, nFlips);
      }
      if (b.air > 1.1) { const ap = Math.round(b.air * 40); pts += ap; if (!label) label = 'BIG AIR'; }
      if (pts > 0) { b.trick += pts; b.events.push({ kind: nFlips > 0 ? 'flip' : 'air', label, pts }); }
      if (combo) { b.trick += combo.pts; b.events.push(combo); }
    }
    b.air = 0; b.rot = 0; b.groundT = 0;
  }

  // Record landed flips and return the combo bonus event they earn, if any.
  function addCombo(b, nFlips) {
    for (let i = 0; i < nFlips; i++) b.combo.push(b.time);
    const n = comboState(b).count;
    b.bestCombo = Math.max(b.bestCombo, n);
    const pts = comboPts(n);
    return pts > 0 ? { kind: 'combo', label: 'COMBO x' + n, pts, n } : null;
  }
  function comboPts(n) { return COMBO_PTS[Math.min(n, COMBO_PTS.length - 1)]; }
  // Flips still inside the window, seconds until the oldest drops out, and what one more flip would pay.
  function comboState(b) {
    while (b.combo.length && b.time - b.combo[0] > COMBO_WINDOW) b.combo.shift();
    const count = b.combo.length;
    return { count, left: count ? COMBO_WINDOW - (b.time - b.combo[0]) : 0, next: comboPts(count + 1) };
  }

  function crash(b, reason) { if (!b.crashed) { b.crashed = reason; } }

  function bikeX(b) { return (b.pts[0].x + b.pts[1].x) / 2; }
  function distanceM(b) { return Math.max(0, Math.floor((b.maxX - b.startX) / PX_PER_M)); }
  function distanceRate(m) { return DIST_RATES[Math.min(DIST_RATES.length - 1, Math.floor(m / DIST_TIER_M))]; }
  function distancePts(m) {
    let pts = 0;
    DIST_RATES.forEach((rate, i) => {
      const from = i * DIST_TIER_M, to = i === DIST_RATES.length - 1 ? Infinity : from + DIST_TIER_M;
      pts += Math.max(0, Math.min(m, to) - from) * rate;
    });
    return pts;
  }
  function score(b) { return distancePts(distanceM(b)) + b.trick; }

  return {
    STEP, TRACK_LEN, SPAWN_X, PX_PER_M, WHEEL_R, WHEELBASE, COLLAPSE, COMBO_WINDOW,
    mulberry32, buildTrack, collapseX, collapseSpeed,
    createBike, stepBike, crash, bikeX, distanceM, distanceRate, distancePts, comboState, comboPts, score,
  };
});
