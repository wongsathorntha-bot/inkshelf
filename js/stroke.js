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

// The positions come in whole pixels, which makes steps in a slow line, and a hand trembles. Every point moves to the average of what lies
// right before and after it on the line. Both ends stay where they are, so the line still ends at the tip. px: the size of a pixel
export function soften(pts, st, px) {
  const n = pts.length / st;
  if (n < 4) return pts;
  const s = new Float64Array(n), out = pts.slice();
  for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(pts[i * st] - pts[(i - 1) * st], pts[i * st + 1] - pts[(i - 1) * st + 1]);
  const end = s[n - 1];
  for (let i = 1; i < n - 1; i++) {
    const a = Math.max(0, i - 2), b = Math.min(n - 1, i + 2), g = Math.min(7 * px, Math.max(2 * px, 0.9 * (s[b] - s[a]) / (b - a)), s[i] / 2.5, (end - s[i]) / 2.5);
    if (g < 0.05 * px) continue;
    let sum = 0, x = 0, y = 0, p = 0;
    const eat = j => {
      const d = (s[j] - s[i]) / g, w = Math.exp(-d * d / 2) * (s[Math.min(n - 1, j + 1)] - s[Math.max(0, j - 1)]);
      sum += w; x += w * pts[j * st]; y += w * pts[j * st + 1]; if (st === 3) p += w * pts[j * st + 2];
    };
    for (let j = i; j >= 0 && s[i] - s[j] < 2.5 * g; j--) eat(j);
    for (let j = i + 1; j < n && s[j] - s[i] < 2.5 * g; j++) eat(j);
    if (sum > 0) { out[i * st] = x / sum; out[i * st + 1] = y / sum; if (st === 3) out[i * st + 2] = p / sum; }
  }
  return out;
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
export function even(pts, st, w) {
  pts = mended(pts, st, w);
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

// A line whose width follows the pressure. The widths follow perfect-freehand, (c) Stephen Ruiz, MIT licence. The outline is built here: the
// line is cut into pieces wherever one side of it would run backwards, each with round ends. All pieces go around the same way, so they add up where
// they lie on each other. One outline for everything has holes there
export function brush(pts, w, { size = w * 1.7, thin = 0.62, even: simulate = false } = {}) {
  pts = mended(pts, 3, w);
  const n = pts.length / 3, X = i => pts[i * 3], Y = i => pts[i * 3 + 1], R = new Float64Array(n), radius = p => Math.max(0.02, size * (0.5 - thin * (0.5 - p)));
  if (!n) return [];
  const far = i => (i ? Math.hypot(X(i) - X(i - 1), Y(i) - Y(i - 1)) : 0), slower = (p, d) => { const sp = Math.min(1, d / size); return Math.min(1, p + (Math.min(1, 1 - sp) - p) * sp * 0.275); }; // without pressure, a fast line is thin
  if (simulate) { let p = pts[2]; for (let i = 0; i < Math.min(10, n); i++) p = (p + slower(p, far(i))) / 2; for (let i = 0; i < n; i++) R[i] = radius(p = slower(p, far(i))); } else for (let i = 0; i < n; i++) R[i] = radius(pts[i * 3 + 2]);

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
