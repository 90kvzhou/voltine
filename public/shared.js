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
  function buildTrack(seed) {
    const rnd = mulberry32(seed >>> 0);
    const r = (a, b) => a + (b - a) * rnd();
    const ys = [];
    let y = 0;
    const n = (len) => Math.max(1, Math.round(len / STEP));
    const x = () => ys.length * STEP;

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
    function kicker(rampLen, h, gap, drop, landLen, D) {
      h = Math.min(h, rampLen * 0.45);
      D = Math.min(D, landLen * 0.45);
      const k = n(rampLen);
      for (let i = 1; i <= k; i++) { const t = i / k; ys.push(y - h * t * t); }
      const top = y - h;
      for (let i = 0; i < n(gap) && gap > 0; i++) ys.push(NaN);
      const ly = top + drop;
      const m = n(landLen);
      for (let i = 1; i <= m; i++) { const t = i / m; ys.push(ly + D * (1 - (1 - t) * (1 - t))); }
      y = ly + D;
      flat(120);
    }
    const bias = () => -y * 0.35;

    flat(1100);
    hills(500, 25, 1);
    flat(200);
    while (x() < TRACK_LEN) {
      const d = Math.min(1, x() / 40000);
      const p = rnd();
      if (p < 0.24) hills(r(400, 900), r(30, 70 + 110 * d), 1 + Math.floor(r(0, 3)));
      else if (p < 0.42) slope(r(300, 700), r(-140, 140) + bias());
      else if (p < 0.70) {
        const hasGap = rnd() < 0.45 + 0.35 * d;
        kicker(r(130, 210), r(40, 75 + 45 * d), hasGap ? r(50, 90 + 190 * d) : 0, r(0, 50), r(260, 420), r(70, 160));
      } else if (p < 0.80) { const len = r(400, 800); hills(len, r(6, 12 + 8 * d), Math.max(2, Math.round(len / 170))); }
      else if (p < 0.90) slope(r(350, 600), r(140, 260));
      else flat(r(150, 400));
      if (y < -900) slope(500, 300);
      if (y > 900) slope(500, -300);
    }

    // For gap samples: the lower (bigger y) of the two edges, used for "fell in" checks.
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
    return { seed, ys, step: STEP, length: ys.length * STEP, groundY, slopeAt, fallY, sample };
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

  // Push a circle out of the ground. Returns contact normal or null.
  function collidePoint(p, r, track) {
    const g = track.groundY(p.x);
    if (!Number.isNaN(g)) {
      const s = track.slopeAt(p.x); const inv = 1 / Math.hypot(s, 1);
      const nx = s * inv, ny = -inv;               // outward (up) normal
      const h = (g - p.y) * inv;                    // height above ground along normal
      if (h < r) { const pen = r - h; p.x += nx * pen; p.y += ny * pen; return { nx, ny }; }
      return null;
    }
    // In a gap: collide with lip corners.
    const i = Math.floor(p.x / STEP);
    let best = null;
    for (const dir of [-1, 1]) {
      let j = i; let steps = 0;
      while (steps < 4 && Number.isNaN(track.sample(j))) { j += dir; steps++; }
      const yj = track.sample(j);
      if (Number.isNaN(yj)) continue;
      const cx = j * STEP, cy = yj;
      const dx = p.x - cx, dy = p.y - cy; const d = Math.hypot(dx, dy);
      if (d < r && d > 1e-6) {
        const nx = dx / d, ny = dy / d; const pen = r - d;
        p.x += nx * pen; p.y += ny * pen; best = { nx, ny };
      }
    }
    return best;
  }

  function heightAbove(p, track) {
    const g = track.groundY(p.x);
    if (Number.isNaN(g)) return Infinity;
    return (g - p.y) / Math.hypot(track.slopeAt(p.x), 1);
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
    // Velocity response at contacts: kill inward motion and most outward pop.
    for (const [p, c, fr] of [[R, cR, 0.9985], [F, cF, 0.9985], [H, cH, 0.9]]) {
      if (!c) continue;
      let vx2 = p.x - p.px, vy2 = p.y - p.py;
      const vn = vx2 * c.nx + vy2 * c.ny;
      if (vn < 0) { vx2 -= c.nx * vn; vy2 -= c.ny * vn; }
      else { vx2 -= c.nx * vn * 0.6; vy2 -= c.ny * vn * 0.6; }
      const tx = -c.ny, ty = c.nx; const vt = vx2 * tx + vy2 * ty;
      vx2 -= tx * vt * (1 - fr); vy2 -= ty * vt * (1 - fr);
      p.px = p.x - vx2; p.py = p.y - vy2;
    }
    b.gR = !!cR; b.gF = !!cF;
    const nowGrounded = b.gR || b.gF;

    b.spin += (along * dt) / WHEEL_R;

    if (!b.crashed) {
      // Body contact = crash
      const mx = (R.x + F.x) / 2, my = (R.y + F.y) / 2;
      const T = { x: (H.x + mx) / 2, y: (H.y + my) / 2 };
      if (heightAbove(H, track) < 9 || heightAbove(T, track) < 7) crash(b, 'Wiped out');
      for (const p of b.pts) if (p.y > track.fallY(p.x)) { crash(b, 'Fell into a gap'); break; }
    }

    // Flip tracking
    const ang = Math.atan2(F.y - R.y, F.x - R.x);
    if (!nowGrounded) {
      b.air += dt;
      b.rot += normAngle(ang - b.lastAng);
    } else {
      if (b.air > 0.25 && !b.crashed) {
        const nFlips = Math.floor((Math.abs(b.rot) + 0.8) / (2 * Math.PI));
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
