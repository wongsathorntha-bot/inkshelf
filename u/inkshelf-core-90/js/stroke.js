// The line of the pen: from the points that a pencil, a finger or a mouse reports to the shape that is drawn.
// pts is a flat list, st numbers for each point: x, y and with 3 also the pressure. Paths are those of objects.js: 0 move 1 line 2 quadratic 4 close.

export function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

// Safari on an iPad may report points of the pencil a second time: A B A C D C E. For a moment the line runs back over itself and then on
// again. Here every such piece is left out. It lies on what is drawn already, so nothing else changes. w: the width of the line
export function heal(pts, st, w) {
  const n = pts.length / st;
  if (n < 4) return pts;
  const X = i => pts[i * st], Y = i => pts[i * st + 1], keep = [0], tol = Math.max(0.25, w * 0.35), AHEAD = 12;
  const drawn = (x, y) => { for (let k = keep.length - 1, m = Math.max(1, k - 11); k >= m; k--) if (segDist(x, y, X(keep[k - 1]), Y(keep[k - 1]), X(keep[k]), Y(keep[k])) < tol) return true; return false; };
  let cut = false;
  for (let i = 1; i < n; i++) {
    const b = keep.at(-1), bx = X(b), by = Y(b);
    let a = keep.length - 2;
    while (a > 0 && Math.hypot(bx - X(keep[a]), by - Y(keep[a])) < tol) a--;
    if (a >= 0) {
      const ux = bx - X(keep[a]), uy = by - Y(keep[a]), on = j => (X(j) - bx) * ux + (Y(j) - by) * uy; // above 0: further in the direction the line had
      if (on(i) < 0 && drawn(X(i), Y(i))) {
        let j = i + 1;
        while (j < n && j - i < AHEAD && on(j) <= 0 && drawn(X(j), Y(j))) j++;
        if (j < n && on(j) > 0 && segDist(bx, by, X(j - 1), Y(j - 1), X(j), Y(j)) < Math.max(tol, 0.12 * Math.hypot(X(j) - X(j - 1), Y(j) - Y(j - 1)))) { i = j - 1; cut = true; continue; }
      }
    }
    keep.push(i);
  }
  if (!cut) return pts;
  const out = [];
  for (const i of keep) for (let k = 0; k < st; k++) out.push(pts[i * st + k]);
  return out;
}

// A hand trembles, and Safari before 26.2 tells positions in whole pixels only, which makes steps in a slow line. So every point moves to where a
// parabola runs that is fitted to what lies right before and after it on the line. Unlike an average this keeps corners and the size of small letters. It
// looks further where the line is fast, as the points are further apart there. px: the size of a pixel, fine: the positions have decimals
const REACH = 2.5;
function fitAt(src, s, i, n, px, fine, out) { // -> how far it has looked along the line
  const k = i * 3, a = Math.max(0, i - 2), b = Math.min(n - 1, i + 2), gap = (s[b] - s[a]) / (b - a || 1), g = fine ? Math.min(6 * px, Math.max(2 * px, gap)) : Math.min(12 * px, Math.max(2.5 * px, 1.8 * gap)), X = src[k], Y = src[k + 1];
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, x0 = 0, x1 = 0, x2 = 0, y0 = 0, y1 = 0, y2 = 0, p = 0, m = 0;
  for (let way = -1; way <= 1; way += 2) for (let j = way < 0 ? i : i + 1; j >= 0 && j < n; j += way) {
    const u = (s[j] - s[i]) / g;
    if (u > REACH || u < -REACH) break;
    const w = Math.exp(-u * u / 2) * (s[Math.min(n - 1, j + 1)] - s[Math.max(0, j - 1)] || 1e-6), wu = w * u, wuu = wu * u, x = src[j * 3] - X, y = src[j * 3 + 1] - Y;
    m++; s0 += w; s1 += wu; s2 += wuu; s3 += wuu * u; s4 += wuu * u * u; x0 += w * x; x1 += wu * x; x2 += wuu * x; y0 += w * y; y1 += wu * y; y2 += wuu * y; p += w * src[j * 3 + 2];
  }
  const c0 = s2 * s4 - s3 * s3, c1 = s2 * s3 - s1 * s4, c2 = s1 * s3 - s2 * s2, det = s0 * c0 + s1 * c1 + s2 * c2, ok = m >= 5 && det > 1e-9 * s0 * s0 * s0;
  out[k] = ok ? X + (x0 * c0 + x1 * c1 + x2 * c2) / det : X;
  out[k + 1] = ok ? Y + (y0 * c0 + y1 * c1 + y2 * c2) / det : Y;
  out[k + 2] = s0 ? p / s0 : src[k + 2];
  return REACH * g;
}
export function soften(pts, st, px, fine = false) { // a whole line at once
  const n = pts.length / st;
  if (n < 5) return pts;
  const src = st === 3 ? pts : Array.from({ length: n * 3 }, (_, i) => (i % 3 < 2 ? pts[(i / 3 | 0) * 2 + i % 3] : 0.5)), s = [0], out = src.slice();
  for (let i = 1; i < n; i++) s.push(s[i - 1] + Math.hypot(src[i * 3] - src[i * 3 - 3], src[i * 3 + 1] - src[i * 3 - 2]));
  for (let i = 1; i < n - 1; i++) fitAt(src, s, i, n, px, fine, out);
  return st === 3 ? out : out.filter((_, i) => i % 3 < 2);
}

// A line that is being written. raw: as it was reported, out: what is drawn. Both hold x, y and the pressure. Only its last bit still changes: that is why every frame takes the same short time, however long the line gets
export class Line {
  raw = []; out = []; s = []; t = [];
  done = 0;      // so many points of out stay as they are
  fine = false;  // positions with decimals
  #p = 0.5; #force = false;
  constructor(w, px) { this.w = w; this.px = px; this.size = w * 1.7; }
  get n() { return this.t.length; }
  add(x, y, p, t) { // p: 0 to 1, or null when nothing is known about it
    const { raw, n } = this, k = n * 3 - 3, d = n ? Math.hypot(x - raw[k], y - raw[k + 1]) : 0, dt = n ? Math.min(50, Math.max(1, t - this.t[n - 1] || 1)) : 8;
    if (p !== null && !this.#force) { this.#force = true; this.#p = p; for (let i = 2; i < raw.length; i += 3) raw[i] = p; this.done = 0; } // the first ones may come without
    const q = p !== null ? p : this.#force ? this.#p : this.#slower(d * 8 / dt, dt);
    if (n && d < (this.fine ? 0.35 : 0.7) * this.px) { if (n === 1 && p > raw[2]) raw[2] = this.#p = p; return false; }
    if (n >= 2) { // take out the sideways tremble, and keep the whole step forward, so the line is smooth and still under the pencil
      const lx = raw[k], ly = raw[k + 1], vx0 = lx - raw[k - 3], vy0 = ly - raw[k - 2], vl = Math.hypot(vx0, vy0) || 1, vx = vx0 / vl, vy = vy0 / vl;
      const dx = x - lx, dy = y - ly, along = dx * vx + dy * vy, side = dx * vy - dy * vx, keep = Math.abs(side) > Math.abs(along) * 0.75 ? 0.88 : 0.4;
      x = lx + vx * along + vy * side * keep;
      y = ly + vy * along - vx * side * keep;
    }
    this.#p = this.#force ? (n ? this.#p + (q - this.#p) * (1 - Math.exp(-dt / 10)) : q) : q; // the pressure jumps less than it is reported
    raw.push(x, y, this.#p);
    this.s.push(n ? this.s[n - 1] + d : 0);
    this.t.push(t);
    return true;
  }
  #slower(d, dt) { const sp = Math.min(1, d / this.size); return Math.min(1, this.#p + (1 - sp - this.#p) * (1 - (1 - sp * 0.275) ** (dt / 8))); } // without pressure, a fast line is thin
  // more: points that are only expected. -> how many points there are now
  smooth(more = []) {
    const { raw, out, s, px, fine, n } = this;
    for (let i = 0; i < more.length; i += 3) { const k = raw.length; s.push(s[s.length - 1] + Math.hypot(more[i] - raw[k - 3], more[i + 1] - raw[k - 2])); raw.push(more[i], more[i + 1], more[i + 2]); }
    const m = raw.length / 3, end = s[n - 1];
    let still = true;
    out.length = m * 3;
    for (let i = this.done; i < m; i++) {
      if (i === 0 || i === m - 1) { out[i * 3] = raw[i * 3]; out[i * 3 + 1] = raw[i * 3 + 1]; out[i * 3 + 2] = raw[i * 3 + 2]; still &&= i === 0 && n > 3; }
      else { const reach = fitAt(raw, s, i, m, px, fine, out); still &&= i + 3 < n && end - s[i] > reach * 1.05; }
      if (still) this.done = i + 1;
    }
    if (more.length) { raw.length = n * 3; s.length = n; }
    return m;
  }
  // Where the pencil will be in the next milliseconds: the screen shows a picture only some time after the touch. It is drawn until the real points come
  ahead(ms = 16) {
    const { raw, t, s, n } = this;
    if (n < 4) return [];
    const T = t[n - 1], k = n * 3 - 3, X = raw[k], Y = raw[k + 1];
    let a = n - 2;
    while (a > 0 && T - t[a] < 12) a--;
    const speed = (s[n - 1] - s[a]) / Math.max(1, T - t[a]), bent = this.fine || speed > 0.3 * this.px; // slow lines in whole pixels tell nothing about bends
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, x0 = 0, x1 = 0, x2 = 0, y0 = 0, y1 = 0, y2 = 0;
    for (let i = n - 1; i >= 0 && n - i <= 12 && T - t[i] <= 40; i--) {
      const u = (t[i] - T) / 16, w = Math.exp(u), x = raw[i * 3] - X, y = raw[i * 3 + 1] - Y;
      s0 += w; s1 += w * u; s2 += w * u * u; s3 += w * u ** 3; s4 += w * u ** 4; x0 += w * x; x1 += w * u * x; x2 += w * u * u * x; y0 += w * y; y1 += w * u * y; y2 += w * u * u * y;
    }
    let vx, vy, bx = 0, by = 0;
    const c = s0 * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s2 * s3) + s2 * (s1 * s3 - s2 * s2);
    if (bent && c > 1e-7) {
      const row1 = (b0, b1, b2) => (-(s1 * s4 - s2 * s3) * b0 + (s0 * s4 - s2 * s2) * b1 - (s0 * s3 - s1 * s2) * b2) / c, row2 = (b0, b1, b2) => ((s1 * s3 - s2 * s2) * b0 - (s0 * s3 - s1 * s2) * b1 + (s0 * s2 - s1 * s1) * b2) / c;
      vx = row1(x0, x1, x2); vy = row1(y0, y1, y2); bx = row2(x0, x1, x2); by = row2(y0, y1, y2);
    } else { const d = s0 * s2 - s1 * s1; if (d < 1e-9) return []; vx = (s0 * x1 - s1 * x0) / d; vy = (s0 * y1 - s1 * y0) / d; }
    const out = [];
    for (let at = 4; at <= ms; at += 4) { // not all the way: too short is hardly seen, too far is
      const u = at / 16;
      let dx = (vx * u + bx * u * u) * 0.9, dy = (vy * u + by * u * u) * 0.9;
      const d = Math.hypot(dx, dy), most = speed * at * 1.3;
      if (d > most) { dx *= most / d; dy *= most / d; }
      out.push(X + dx, Y + dy, raw[k + 2]);
    }
    return Math.hypot(out.at(-3) - X, out.at(-2) - Y) < 0.5 * this.px ? [] : out;
  }
}

// How the line goes around point i: where the bend begins and ends, as parts of the way to the points beside it, and how much it turns. In
// a soft curve it reaches halfway to the next one. A sharp corner stays a corner, also between two long straight lines
function bend(pts, st, i, c) {
  const k = i * st, ax = pts[k] - pts[k - st], ay = pts[k + 1] - pts[k - st + 1], bx = pts[k + st] - pts[k], by = pts[k + st + 1] - pts[k + 1], la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
  const turn = la && lb ? Math.atan2(ax * by - ay * bx, ax * bx + ay * by) : 0, sharp = Math.min(1, Math.max(0, (Math.abs(turn) - 0.7) / 0.7));
  const part = l => (l ? (l / 2 * (1 - sharp) + Math.min(l / 2, c) * sharp) / l : 0);
  return { a: part(la), b: part(lb), turn };
}
// Written before this was known: the steps of the whole pixels are in it as well
const mended = (pts, st, w) => { const p = heal(pts, st, w); return p === pts ? p : soften(p, st, 0.3); };
const between = (pts, st, i, j, t, k) => pts[i * st + k] + (pts[j * st + k] - pts[i * st + k]) * t;

// A line of even width
export function even(pts, st, w, whole = true) { // whole: not only a piece of one that is being written
  if (whole) pts = mended(pts, st, w);
  if (pts.length >= st * 3 && w > 1) { // a tiny last step that turns swings the flat end of a wide highlight out into a wedge
    const n = pts.length / st, ax = pts[(n - 2) * st] - pts[(n - 3) * st], ay = pts[(n - 2) * st + 1] - pts[(n - 3) * st + 1], bx = pts[(n - 1) * st] - pts[(n - 2) * st], by = pts[(n - 1) * st + 1] - pts[(n - 2) * st + 1];
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la > 0.01 && lb < Math.max(w * 0.45, 0.8) && ax * bx + ay * by < 0.5 * la * lb) pts = pts.slice(0, (n - 1) * st);
  }
  const n = pts.length / st;
  if (!n) return [];
  const out = [0, pts[0], pts[1]], c = Math.max(0.5, w * 0.6);
  if (n === 1) return [...out, 1, pts[0] + 0.01, pts[1]];
  let half = false; // the bend before ended halfway, right where this one begins
  for (let i = 1; i < n - 1; i++) {
    const { a, b } = bend(pts, st, i, c);
    if (!(half && a === 0.5)) out.push(1, between(pts, st, i, i - 1, a, 0), between(pts, st, i, i - 1, a, 1));
    out.push(2, pts[i * st], pts[i * st + 1], between(pts, st, i, i + 1, b, 0), between(pts, st, i, i + 1, b, 1));
    half = b === 0.5;
  }
  out.push(1, pts[(n - 1) * st], pts[(n - 1) * st + 1]);
  return out;
}

// A highlight of one width, as a filled shape rather than a stroke. Pressure is ignored: a light touch is the same band as a firm one.
// Points that only tremble are left out. A short step that turns is not given its own strip, or the end grows a fringe of lines.
export function ribbon(pts, w, st = 2) {
  const n = pts.length / st, r = Math.max(0.2, w / 2);
  if (!n || !Number.isFinite(r)) return [];
  const X = i => pts[i * st], Y = i => pts[i * st + 1];
  if (n === 1) return disc(X(0), Y(0), r);
  const min = Math.max(0.35, r * 0.3), C = [];
  for (let i = 0; i < n; i++) {
    const x = X(i), y = Y(i);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const p = C.at(-1);
    if (!p) { C.push([x, y]); continue; }
    const dx = x - p[0], dy = y - p[1], l = Math.hypot(dx, dy);
    if (l < min) continue;
    if (C.length >= 2) {
      const a = C.at(-2), ux = p[0] - a[0], uy = p[1] - a[1], ul = Math.hypot(ux, uy);
      if (ul > 1e-6 && (ux * dx + uy * dy) / (ul * l) < 0.2 && l < r * 1.4) continue;
    }
    C.push([x, y]);
    if (C.length > 800) break; // a light, shaky stroke must not build a shape so large that the page cannot open
  }
  if (C.length < 2) return C.length ? disc(C[0][0], C[0][1], r) : [];
  const S = C.map((p, i) => {
    const a = C[Math.max(0, i - 1)], b = C[Math.min(C.length - 1, i + 1)];
    let dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
    if (l < 1e-6) { dx = 1; dy = 0; l = 1; }
    return [p[0], p[1], dx / l, dy / l, r];
  });
  const sides = ([x, y, dx, dy, rad]) => [x + dy * rad, y - dx * rad, x - dy * rad, y + dx * rad];
  const ok = (p, q) => {
    const [a, b, c, d] = sides(p), [e, f, g, h] = sides(q), k = (x0, y0, x1, y1, x2, y2) => (x1 - x0) * (y2 - y1) - (y1 - y0) * (x2 - x1);
    return k(a, b, e, f, g, h) > 0 && k(e, f, g, h, c, d) > 0 && k(g, h, c, d, a, b) > 0 && k(c, d, a, b, e, f) > 0;
  };
  const out = [];
  let run = [S[0]];
  for (let i = 1; i < S.length; i++) {
    const q = S[i];
    if (ok(run.at(-1), q)) { run.push(q); continue; }
    if (run.length > 1) band(out, run);
    run = [q];
  }
  if (run.length > 1) band(out, run);
  if (!out.length) return C.length ? disc(C[0][0], C[0][1], r) : [];
  out.push(...disc(C[0][0], C[0][1], r), ...disc(C.at(-1)[0], C.at(-1)[1], r)); // round ends, as a marker does, not a cut rectangle
  return out;
}
function band(out, run) {
  const left = [], right = [];
  for (const [x, y, dx, dy, rad] of run) { left.push([x + dy * rad, y - dx * rad]); right.push([x - dy * rad, y + dx * rad]); }
  const ring = [...left, ...right.reverse()];
  out.push(0, ring[0][0], ring[0][1]);
  for (let i = 1; i < ring.length; i++) out.push(1, ring[i][0], ring[i][1]);
  out.push(4);
}

// A line whose width follows the pressure. The widths follow perfect-freehand, (c) Stephen Ruiz, MIT licence. The outline is built here: the
// line is cut into pieces wherever one side of it would run backwards, each with round ends. All pieces go around the same way, so they add up where
// they lie on each other. One outline for everything has holes there
export function brush(pts, w, { size = w * 1.7, thin = 0.62, even: simulate = false, whole = true } = {}) {
  if (whole) pts = mended(pts, 3, w);
  const n = pts.length / 3, X = i => pts[i * 3], Y = i => pts[i * 3 + 1], R = new Float64Array(n), radius = p => Math.max(0.02, size * (0.5 - thin * (0.5 - p)));
  if (!n) return [];
  const far = i => (i ? Math.hypot(X(i) - X(i - 1), Y(i) - Y(i - 1)) : 0), slower = (p, d) => { const sp = Math.min(1, d / size); return Math.min(1, p + (Math.min(1, 1 - sp) - p) * sp * 0.275); }; // without pressure, a fast line is thin
  if (simulate) { let p = pts[2]; for (let i = 0; i < Math.min(10, n); i++) p = (p + slower(p, far(i))) / 2; for (let i = 0; i < n; i++) R[i] = radius(p = slower(p, far(i))); } else for (let i = 0; i < n; i++) R[i] = radius(pts[i * 3 + 2]);
  if (whole && thin > 0 && n > 3) { let acc = 0; const dist = new Float64Array(n); for (let i = 1; i < n; i++) dist[i] = acc += far(i); const tip = Math.max(w * 1.6, Math.min(acc * 0.16, w * 7)) || 1; for (let i = 0; i < n; i++) { const u = Math.min(dist[i], acc - dist[i]); R[i] *= Math.min(1, 0.22 + 0.78 * Math.min(1, u / tip)); } }

  const S = []; // along the middle of the line: x, y, direction, radius
  const put = (x, y, dx, dy, r) => { const l = Math.hypot(dx, dy); if (l > 1e-9) S.push([x, y, dx / l, dy / l, r]); };
  if (n > 1) put(X(0), Y(0), X(1) - X(0), Y(1) - Y(0), R[0]);
  for (let i = 1; i < n - 1; i++) {
    const { a, b, turn } = bend(pts, 3, i, Math.max(0.3, w * 0.3)), ax = between(pts, 3, i, i - 1, a, 0), ay = between(pts, 3, i, i - 1, a, 1), bx = between(pts, 3, i, i + 1, b, 0), by = between(pts, 3, i, i + 1, b, 1), ra = R[i] + (R[i - 1] - R[i]) * a, rb = R[i] + (R[i + 1] - R[i]) * b;
    if (Math.abs(turn) > 2.4) { put(X(i), Y(i), X(i) - X(i - 1), Y(i) - Y(i - 1), R[i]); put(X(i), Y(i), X(i + 1) - X(i), Y(i + 1) - Y(i), R[i]); continue; } // it turns back
    const steps = Math.max(1, Math.ceil(Math.abs(turn) / 0.3));
    for (let k = 0; k < steps; k++) {
      const t = (k + 0.5) / steps, u = 1 - t, q = (p, v, z) => u * u * p + 2 * u * t * v + t * t * z;
      put(q(ax, X(i), bx), q(ay, Y(i), by), u * (X(i) - ax) + t * (bx - X(i)), u * (Y(i) - ay) + t * (by - Y(i)), q(ra, R[i], rb));
    }
  }
  if (n > 1) put(X(n - 1), Y(n - 1), X(n - 1) - X(n - 2), Y(n - 1) - Y(n - 2), R[n - 1]);
  if (!S.length) return disc(X(0), Y(0), R[0]);

  const out = [], sides = ([x, y, dx, dy, r]) => [x + dy * r, y - dx * r, x - dy * r, y + dx * r];
  const ok = (p, q) => { // does the line go on, on both sides?
    const [a, b, c, d] = sides(p), [e, f, g, h] = sides(q), k = (x0, y0, x1, y1, x2, y2) => (x1 - x0) * (y2 - y1) - (y1 - y0) * (x2 - x1);
    return k(a, b, e, f, g, h) > 0 && k(e, f, g, h, c, d) > 0 && k(g, h, c, d, a, b) > 0 && k(c, d, a, b, e, f) > 0;
  };
  let run = [S[0]];
  for (let i = 1; i < S.length; i++) {
    const p = S[i - 1], q = S[i], dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy);
    if (l < 1e-4 && p[2] * q[2] + p[3] * q[3] > 0.999) continue;
    if (ok(run.at(-1), q)) { run.push(q); continue; }
    if (run.length > 1) piece(out, run, sides);
    if (l >= 1e-4) piece(out, [[p[0], p[1], dx / l, dy / l, p[4]], [q[0], q[1], dx / l, dy / l, q[4]]], sides);
    run = [q];
  }
  if (run.length > 1) piece(out, run, sides);
  return out.length ? out : disc(X(0), Y(0), R[0]);
}
function piece(out, run, sides) {
  const left = [], right = [], ring = [];
  for (const s of run) { const [a, b, c, d] = sides(s); left.push([a, b]); right.push([c, d]); }
  const cap = ([x, y, dx, dy, r], from) => { for (let k = 1; k < 7; k++) { const a = Math.atan2(dy, dx) + from + k * Math.PI / 7; ring.push([x + r * Math.cos(a), y + r * Math.sin(a)]); } };
  ring.push(...left); cap(run.at(-1), -Math.PI / 2); ring.push(...right.reverse()); cap(run[0], Math.PI / 2);
  round(out, ring);
}
function round(out, ring) { // a soft line through the middle of every side
  const n = ring.length;
  out.push(0, (ring[n - 1][0] + ring[0][0]) / 2, (ring[n - 1][1] + ring[0][1]) / 2);
  for (let i = 0; i < n; i++) { const a = ring[i], b = ring[(i + 1) % n]; out.push(2, a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); }
  out.push(4);
}
function disc(x, y, r) { const out = []; round(out, Array.from({ length: 14 }, (_, k) => [x + r * Math.cos(k * Math.PI / 7), y + r * Math.sin(k * Math.PI / 7)])); return out; }
