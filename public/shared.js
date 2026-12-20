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

  const WHEEL_R = 14;
  const WHEELBASE = 54;
  const HEAD_UP = 46;
  const GRAVITY = 1300;
  const ACCEL = 3000;
  const VMAX = 820;
  const LEAN_AIR = 1700;     // lean strength in the air (lower = gentler)
  const LEAN_GROUND = 1100;  // lean strength with a wheel on the ground
  const LANDING_KEEP = 1.0;  // on touchdown, forward speed is capped to horizontal speed before it
  const OVERSPEED_DRAG = 2.5; // how hard speed above VMAX bleeds off on the ground
  const SPIN_MAX = 8;        // top spin speed in the air (rad/s, ~460 deg/s)

  const COLLAPSE = { start: -500, delay: 3, v0: 200, a: 8, vmax: 900 };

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
      ramp(r(230, 290), r(110, 135));
      pit(r(140, 220 + 120 * d));
      y += r(60, 120);
      landing(r(480, 620), r(200, 280));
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
      const depth = r(110, 170);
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
        platform(px, samples, 'deck');
        if (stop >= deckEnd) break;
        holeAt.splice(holeAt.indexOf(holeAt.find((hx) => snap(hx) === stop)), 1);
        px = snap(stop + r(80, 120 + 40 * d));
        py += r(-10, 20);
      }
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
      crashed: null, trick: 0, flips: 0, startX: x, maxX: x, spin: 0, speed: 0, lean: 0,
      events: [],
    };
  }

  function satisfy(a, b, rest) {
    const dx = b.x - a.x, dy = b.y - a.y; const d = Math.hypot(dx, dy) || 1e-6;
    const k = (d - rest) / d * 0.5;
    a.x += dx * k; a.y += dy * k; b.x -= dx * k; b.y -= dy * k;
  }

  // Push a circle out of the ground and any platform it landed on. Returns the
  // contact normal or null.
  function collidePoint(p, r, track) {
    let hit = null;
    const g = track.groundY(p.x);
    if (!Number.isNaN(g)) {
      const s = track.slopeAt(p.x); const inv = 1 / Math.hypot(s, 1);
      const nx = s * inv, ny = -inv;               // outward (up) normal
      const h = (g - p.y) * inv;                    // height above ground along normal
      if (h < r) { const pen = r - h; p.x += nx * pen; p.y += ny * pen; hit = { nx, ny }; }
    } else {
      // In a pit: collide with lip corners.
      const i = Math.floor(p.x / STEP);
      for (const dir of [-1, 1]) {
        let j = i; let steps = 0;
        while (steps < 4 && Number.isNaN(track.sample(j))) { j += dir; steps++; }
        const yj = track.sample(j);
        if (Number.isNaN(yj)) continue;
        const dx = p.x - j * STEP, dy = p.y - yj; const d = Math.hypot(dx, dy);
        if (d < r && d > 1e-6) {
          const nx = dx / d, ny = dy / d; const pen = r - d;
          p.x += nx * pen; p.y += ny * pen; hit = { nx, ny };
        }
      }
    }
    // One-way platforms: only solid if the point was on or above them last step.
    for (const pl of track.platsAt(p.x)) {
      const gy = track.platY(pl, p.x);
      if (Number.isNaN(gy)) continue;
      const s = track.platSlope(pl, p.x); const inv = 1 / Math.hypot(s, 1);
      const h = (gy - p.y) * inv;
      if (h >= r) continue;
      let gp = track.platY(pl, p.px); if (Number.isNaN(gp)) gp = gy;
      if ((gp - p.py) * inv < r - 4) continue;
      const nx = s * inv, ny = -inv; const pen = r - h;
      p.x += nx * pen; p.y += ny * pen; hit = { nx, ny };
    }
    return hit;
  }

  // Distance from a point down to the surface it would touch (ground, or a
  // platform it is above). Infinity over a pit with nothing below.
  // ref: point used to decide if we're riding on top of a platform (defaults to p).
  // For the rider's body we pass the wheels' midpoint, so riding underneath a deck
  // never counts as hitting it.
  function heightAbove(p, track, ref) {
    ref = ref || p;
    const refOff = ref === p ? 0 : WHEEL_R - 6;
    let best = Infinity;
    const g = track.groundY(p.x);
    if (!Number.isNaN(g)) best = (g - p.y) / Math.hypot(track.slopeAt(p.x), 1);
    for (const pl of track.platsAt(p.x)) {
      const gy = track.platY(pl, p.x);
      if (Number.isNaN(gy)) continue;
      const inv = 1 / Math.hypot(track.platSlope(pl, p.x), 1);
      let gp = track.platY(pl, ref.px); if (Number.isNaN(gp)) gp = track.platY(pl, ref.x);
      if (Number.isNaN(gp) || (gp - ref.py) * inv < refOff - 2) continue; // underneath: passes through
      best = Math.min(best, (gy - p.y) * inv);
    }
    return best;
  }

  function normAngle(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }

  function stepBike(b, track, input, dt) {
    const [R, F, H] = b.pts;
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
      const k = (grounded ? LEAN_GROUND : LEAN_AIR) * lean; // +1 = forward (front down)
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
    const rearTouch = b.gR || heightAbove(R, track) < WHEEL_R + 3;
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
      satisfy(R, F, b.rest[0]); satisfy(R, H, b.rest[1]); satisfy(F, H, b.rest[2]);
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
      p.px = p.x - tx * vt; p.py = p.y - ty * vt;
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
      if (heightAbove(H, track, W) < 9 || heightAbove(T, track, W) < 7) crash(b, 'Wiped out');
      for (const p of b.pts) if (p.y > track.fallY(p.x)) { crash(b, 'Fell into a gap'); break; }
    }

    // Flip tracking
    const ang = Math.atan2(F.y - R.y, F.x - R.x);
    if (!nowGrounded) {
      b.air += dt;
      b.rot += normAngle(ang - b.lastAng);
    } else {
      if (b.air > 0.25 && !b.crashed) {
        const nFlips = Math.floor((Math.abs(b.rot) + 0.9) / (2 * Math.PI));
        let pts = 0; let label = '';
        if (nFlips > 0) {
          pts += 500 * nFlips + 300 * nFlips * (nFlips - 1);
          b.flips += nFlips;
          label = (b.rot < 0 ? 'BACKFLIP' : 'FRONTFLIP') + (nFlips > 1 ? ' x' + nFlips : '');
        }
        if (b.air > 1.1) { const ap = Math.round(b.air * 40); pts += ap; if (!label) label = 'BIG AIR'; }
        if (pts > 0) { b.trick += pts; b.events.push({ label, pts }); }
      }
      b.air = 0; b.rot = 0;
    }
    b.lastAng = ang;

    const cx = (R.x + F.x) / 2;
    if (!b.crashed && cx > b.maxX) b.maxX = cx;
  }

  function crash(b, reason) { if (!b.crashed) { b.crashed = reason; } }

  function bikeX(b) { return (b.pts[0].x + b.pts[1].x) / 2; }
  function distanceM(b) { return Math.max(0, Math.floor((b.maxX - b.startX) / PX_PER_M)); }
  function score(b) { return distanceM(b) + b.trick; }

  return {
    STEP, TRACK_LEN, SPAWN_X, PX_PER_M, WHEEL_R, WHEELBASE, COLLAPSE,
    mulberry32, buildTrack, collapseX, collapseSpeed,
    createBike, stepBike, crash, bikeX, distanceM, score,
  };
});
