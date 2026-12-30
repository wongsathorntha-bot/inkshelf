// Geometry of annotation objects: how they are drawn, touched, moved, erased and written into a PDF.
import { getStroke } from "../vendor/freehand.js";

export const NOTE_FONT = '"InkNote", "Sarabun", "Thonburi", "Leelawadee UI", sans-serif';
export const LINE = 1.32, BASE = 1.078; // text boxes: line height and first baseline, in font sizes (matches the browser's own layout)
const r2 = v => Math.round(v * 100) / 100;

// ---------- paths: a flat list [op, numbers..., op, ...]  0 move 1 line 2 quadratic 4 close ----------
const LEN = [2, 2, 4, 6, 0];
function eachOp(path, fn) { for (let i = 0; i < path.length; i += 1 + LEN[path[i]]) fn(path[i], i + 1); }
export function svgD(path) {
  let d = "";
  eachOp(path, (op, i) => {
    d += "MLQCZ"[op];
    for (let k = 0; k < LEN[op]; k++) d += (k ? " " : "") + r2(path[i + k]);
  });
  return d;
}
function trace(ctx, path) {
  ctx.beginPath();
  eachOp(path, (op, i) => {
    if (op === 0) ctx.moveTo(path[i], path[i + 1]);
    else if (op === 1) ctx.lineTo(path[i], path[i + 1]);
    else if (op === 2) ctx.quadraticCurveTo(path[i], path[i + 1], path[i + 2], path[i + 3]);
    else if (op === 3) ctx.bezierCurveTo(path[i], path[i + 1], path[i + 2], path[i + 3], path[i + 4], path[i + 5]);
    else ctx.closePath();
  });
}
// PDF has no quadratic curves, so they become cubic ones. (x,y) go through `map` into PDF space.
export function pdfPath(path, map) {
  let out = "", cx = 0, cy = 0;
  const f = (x, y) => { const [X, Y] = map(x, y); return `${r2(X)} ${r2(Y)}`; };
  eachOp(path, (op, i) => {
    const p = path;
    if (op === 0) out += `${f(p[i], p[i + 1])} m\n`;
    else if (op === 1) out += `${f(p[i], p[i + 1])} l\n`;
    else if (op === 2) out += `${f(cx + 2 / 3 * (p[i] - cx), cy + 2 / 3 * (p[i + 1] - cy))} ${f(p[i + 2] + 2 / 3 * (p[i] - p[i + 2]), p[i + 3] + 2 / 3 * (p[i + 1] - p[i + 3]))} ${f(p[i + 2], p[i + 3])} c\n`;
    else if (op === 3) out += `${f(p[i], p[i + 1])} ${f(p[i + 2], p[i + 3])} ${f(p[i + 4], p[i + 5])} c\n`;
    else out += "h\n";
    if (op !== 4) { cx = p[i + LEN[op] - 2]; cy = p[i + LEN[op] - 1]; }
  });
  return out;
}

function smooth(pts, st) {
  const n = pts.length / st;
  if (!n) return [];
  const x = i => pts[i * st], y = i => pts[i * st + 1];
  const out = [0, x(0), y(0)];
  if (n === 1) out.push(1, x(0) + 0.01, y(0));
  else if (n === 2) out.push(1, x(1), y(1));
  else {
    for (let i = 1; i < n - 1; i++) out.push(2, x(i), y(i), (x(i) + x(i + 1)) / 2, (y(i) + y(i + 1)) / 2);
    out.push(1, x(n - 1), y(n - 1));
  }
  return out;
}
function fountain(o) {
  const input = [];
  for (let i = 0; i < o.pts.length; i += 3) input.push([o.pts[i], o.pts[i + 1], o.pts[i + 2]]);
  const poly = getStroke(input, { size: o.w * 1.7, thinning: 0.62, smoothing: 0.55, streamline: 0.32, simulatePressure: !!o.np, last: true });
  const n = poly.length;
  if (n < 3) return smooth(o.pts, 3);
  const out = [0, (poly[n - 1][0] + poly[0][0]) / 2, (poly[n - 1][1] + poly[0][1]) / 2];
  for (let i = 0; i < n; i++) { const a = poly[i], b = poly[(i + 1) % n]; out.push(2, a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); }
  out.push(4);
  return out;
}
const K = 0.5522847498;
function shapePath(o) {
  const p = o.pts;
  if (o.s === "line") return [0, p[0], p[1], 1, p[2], p[3]];
  if (o.s === "arrow") {
    const a = Math.atan2(p[3] - p[1], p[2] - p[0]), len = Math.hypot(p[2] - p[0], p[3] - p[1]);
    const size = Math.min(len * 0.6, 5 + o.w * 3.2);
    const wing = t => [p[2] - size * Math.cos(a + t), p[3] - size * Math.sin(a + t)];
    const [ax, ay] = wing(0.46), [bx, by] = wing(-0.46);
    return [0, p[0], p[1], 1, p[2], p[3], 0, ax, ay, 1, p[2], p[3], 1, bx, by];
  }
  if (o.s === "rect") return [0, p[0], p[1], 1, p[2], p[1], 1, p[2], p[3], 1, p[0], p[3], 4];
  if (o.s === "oval") {
    const cx = (p[0] + p[2]) / 2, cy = (p[1] + p[3]) / 2, rx = Math.abs(p[2] - p[0]) / 2, ry = Math.abs(p[3] - p[1]) / 2;
    return [0, cx + rx, cy, 3, cx + rx, cy + ry * K, cx + rx * K, cy + ry, cx, cy + ry, 3, cx - rx * K, cy + ry, cx - rx, cy + ry * K, cx - rx, cy, 3, cx - rx, cy - ry * K, cx - rx * K, cy - ry, cx, cy - ry, 3, cx + rx * K, cy - ry, cx + rx, cy - ry * K, cx + rx, cy, 4];
  }
  const out = [0, p[0], p[1]];
  for (let i = 2; i < p.length; i += 2) out.push(1, p[i], p[i + 1]);
  out.push(4);
  return out;
}
function markPath(o) {
  const out = [];
  for (const q of o.q) {
    if (o.m === "hl") out.push(0, q[0], q[1], 1, q[2], q[3], 1, q[4], q[5], 1, q[6], q[7], 4);
    else { // a line along the bottom, or through the middle
      const t = o.m === "ul" ? 0.96 : 0.56;
      out.push(0, q[0] + (q[6] - q[0]) * t, q[1] + (q[7] - q[1]) * t, 1, q[2] + (q[4] - q[2]) * t, q[3] + (q[5] - q[3]) * t);
    }
  }
  return out;
}

// What to paint for an object: { path, fill, stroke, width, cap, alpha, blend }
export function paint(o) {
  switch (o.k) {
    case "pen": return o.s === "fountain" ? { path: fountain(o), fill: o.c } : { path: smooth(o.pts, 3), stroke: o.c, width: o.w, cap: "round" };
    case "hl": return { path: smooth(o.pts, 2), stroke: o.c, width: o.w, cap: "butt", ...(o.b === "n" ? { alpha: 0.42 } : { blend: "multiply" }) };
    case "mark": {
      if (o.m === "hl") return { path: markPath(o), fill: o.c, ...(o.b === "n" ? { alpha: 0.42 } : { blend: "multiply" }) };
      const q = o.q[0];
      return { path: markPath(o), stroke: o.c, width: Math.max(0.7, Math.hypot(q[6] - q[0], q[7] - q[1]) * 0.07), cap: "butt" };
    }
    case "shape": return { path: shapePath(o), stroke: o.c, width: o.w, cap: "round", ...(o.f && { fill: o.f, fillAlpha: 0.22 }) };
  }
  return null;
}
export function drawOn(ctx, o) {
  const p = paint(o);
  if (!p) return;
  ctx.save();
  trace(ctx, p.path);
  ctx.globalAlpha = p.alpha ?? 1;
  if (p.blend) ctx.globalCompositeOperation = p.blend;
  if (p.fill) { ctx.globalAlpha = p.fillAlpha ?? p.alpha ?? 1; ctx.fillStyle = p.fill; ctx.fill(); ctx.globalAlpha = p.alpha ?? 1; }
  if (p.stroke) { ctx.strokeStyle = p.stroke; ctx.lineWidth = p.width; ctx.lineCap = p.cap; ctx.lineJoin = "round"; ctx.stroke(); }
  ctx.restore();
}

// ---------- measuring ----------
export const textHeight = o => (o.ln?.length || 1) * o.fs * LINE;
export const boxHeight = o => (o.k === "text" ? textHeight(o) : o.ht);
// Text boxes and pictures have their own orientation r (0, 90, 180, 270), so they stand upright on a rotated page.
export function boxPoint(o, u, v) {
  const c = o.r === 180 ? -1 : o.r ? 0 : 1, n = o.r === 90 ? 1 : o.r === 270 ? -1 : 0;
  return [o.x + u * c - v * n, o.y + u * n + v * c];
}
export function bounds(o) {
  if (o.k === "text" || o.k === "img") {
    const [ax, ay] = boxPoint(o, 0, 0), [bx, by] = boxPoint(o, o.wd, boxHeight(o));
    return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
  }
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  const eat = (x, y) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
  if (o.k === "mark") for (const q of o.q) for (let i = 0; i < 8; i += 2) eat(q[i], q[i + 1]);
  else { const st = o.k === "pen" ? 3 : 2; for (let i = 0; i < o.pts.length; i += st) eat(o.pts[i], o.pts[i + 1]); }
  const m = o.k === "mark" ? 0.8 : (o.w || 1) * (o.s === "fountain" ? 1.1 : 0.6) + (o.s === "arrow" ? 3 + o.w * 1.6 : 0) + 0.5;
  return [x0 - m, y0 - m, x1 + m, y1 + m];
}
export const union = list => list.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
const inPoly = (x, y, p) => {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if (p[i + 1] > y !== p[j + 1] > y && x < ((p[j] - p[i]) * (y - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) inside = !inside;
  return inside;
};
function outlinePts(o) { // points of the drawn line, for hit tests
  if (o.k === "pen") { const out = []; for (let i = 0; i < o.pts.length; i += 3) out.push(o.pts[i], o.pts[i + 1]); return out; }
  if (o.k === "hl") return o.pts;
  const p = o.pts;
  if (o.s === "rect") return [p[0], p[1], p[2], p[1], p[2], p[3], p[0], p[3], p[0], p[1]];
  if (o.s === "oval") { const out = []; const cx = (p[0] + p[2]) / 2, cy = (p[1] + p[3]) / 2; for (let a = 0; a <= 32; a++) out.push(cx + (p[2] - p[0]) / 2 * Math.cos(a * Math.PI / 16), cy + (p[3] - p[1]) / 2 * Math.sin(a * Math.PI / 16)); return out; }
  if (o.s === "poly") return [...p, p[0], p[1]];
  return p;
}
export function hit(o, x, y, r) {
  const b = bounds(o);
  if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) return false;
  if (o.k === "text" || o.k === "img") return true;
  if (o.k === "mark") return o.q.some(q => inPoly(x, y, q) || [0, 2, 4, 6].some(i => segDist(x, y, q[i], q[i + 1], q[(i + 2) % 8], q[(i + 3) % 8]) < r));
  const p = outlinePts(o), near = r + (o.w || 1) / 2;
  if (p.length === 2) return Math.hypot(x - p[0], y - p[1]) < near;
  for (let i = 0; i + 3 < p.length; i += 2) if (segDist(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) < near) return true;
  return !!(o.k === "shape" && o.f && inPoly(x, y, p));
}
export function inLasso(o, poly) {
  const b = bounds(o);
  if (o.k === "text" || o.k === "img") return inPoly((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, poly);
  const pts = o.k === "mark" ? o.q.map(q => [(q[0] + q[4]) / 2, (q[1] + q[5]) / 2]).flat() : outlinePts(o);
  let n = 0;
  for (let i = 0; i < pts.length; i += 2) if (inPoly(pts[i], pts[i + 1], poly)) n++;
  return n / (pts.length / 2) >= 0.6;
}

// ---------- moving and scaling: scale by k around (ox,oy), then shift ----------
export function moved(o, dx, dy, k = 1, ox = 0, oy = 0) {
  const X = x => ox + (x - ox) * k + dx, Y = y => oy + (y - oy) * k + dy;
  const n = { ...o };
  if (o.pts) { const st = o.k === "pen" ? 3 : 2; n.pts = o.pts.map((v, i) => (i % st === 0 ? X(v) : i % st === 1 ? Y(v) : v)); n.w = o.w * k; }
  if (o.q) n.q = o.q.map(q => q.map((v, i) => (i % 2 ? Y(v) : X(v))));
  if (o.k === "text") Object.assign(n, { x: X(o.x), y: Y(o.y), wd: o.wd * k, fs: o.fs * k });
  if (o.k === "img") Object.assign(n, { x: X(o.x), y: Y(o.y), wd: o.wd * k, ht: o.ht * k, ...(o.cr && { cr: o.cr.map(v => v * k) }) });
  return n;
}

// ---------- erasing part of a stroke: returns null (untouched) or the pieces that remain ----------
export function eraseAt(o, ax, ay, bx, by, r) {
  if (o.k !== "pen" && o.k !== "hl") return null;
  const st = o.k === "pen" ? 3 : 2, p = o.pts, near = r + o.w / 2;
  const pieces = [];
  let cur = [], cut = false;
  const eat = (x, y, pr) => {
    if (segDist(x, y, ax, ay, bx, by) < near) { cut = true; if (cur.length > st) pieces.push(cur); cur = []; }
    else st === 3 ? cur.push(x, y, pr) : cur.push(x, y);
  };
  eat(p[0], p[1], p[2]);
  for (let i = st; i < p.length; i += st) {
    const x0 = p[i - st], y0 = p[i - st + 1], x1 = p[i], y1 = p[i + 1];
    const steps = Math.min(64, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / Math.max(0.6, r / 3)));
    for (let t = 1; t <= steps; t++) eat(x0 + (x1 - x0) * t / steps, y0 + (y1 - y0) * t / steps, st === 3 ? p[i - 1] + (p[i + 2] - p[i - 1]) * t / steps : 0);
  }
  if (cur.length > st) pieces.push(cur);
  return cut ? pieces.map(q => simplify(q, st, 0.05)) : null;
}

// ---------- fewer points, same line (Ramer-Douglas-Peucker) ----------
export function simplify(p, st, tol) {
  const n = p.length / st;
  if (n < 4) return p;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let best = tol, at = -1;
    for (let i = a + 1; i < b; i++) {
      let d = segDist(p[i * st], p[i * st + 1], p[a * st], p[a * st + 1], p[b * st], p[b * st + 1]);
      if (st === 3) d = Math.max(d, Math.abs(p[i * 3 + 2] - (p[a * 3 + 2] + (p[b * 3 + 2] - p[a * 3 + 2]) * (i - a) / (b - a))) * tol * 14); // keep pressure changes
      if (d > best) { best = d; at = i; }
    }
    if (at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) for (let k = 0; k < st; k++) out.push(p[i * st + k]);
  return out;
}

// ---------- hold the pen still at the end of a stroke: turn it into a clean shape ----------
export function recognize(pts) { // pts: [x,y,...]
  const n = pts.length / 2;
  if (n < 6) return null;
  let len = 0;
  for (let i = 1; i < n; i++) len += Math.hypot(pts[i * 2] - pts[i * 2 - 2], pts[i * 2 + 1] - pts[i * 2 - 1]);
  if (len < 14) return null;
  const [x0, y0] = pts, x1 = pts[n * 2 - 2], y1 = pts[n * 2 - 1], gap = Math.hypot(x1 - x0, y1 - y0);
  let off = 0;
  for (let i = 0; i < n; i++) off = Math.max(off, segDist(pts[i * 2], pts[i * 2 + 1], x0, y0, x1, y1));
  if (off < gap * 0.07 + 1) return { s: "line", pts: straight(x0, y0, x1, y1) };
  if (gap > len * 0.22) return null;
  let bx0 = 1e9, by0 = 1e9, bx1 = -1e9, by1 = -1e9, area = 0;
  for (let i = 0; i < n; i++) {
    const x = pts[i * 2], y = pts[i * 2 + 1], j = (i + 1) % n;
    bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); by0 = Math.min(by0, y); by1 = Math.max(by1, y);
    area += x * pts[j * 2 + 1] - pts[j * 2] * y;
  }
  area = Math.abs(area) / 2;
  const w = bx1 - bx0, ht = by1 - by0, box = w * ht;
  const flat = [...pts, x0, y0];
  const corners = simplify(flat, 2, Math.max(w, ht) * 0.09).slice(0, -2);
  const c = corners.length / 2;
  if (area / box > 0.87) return { s: "rect", pts: [bx0, by0, bx1, by1] };
  if (c === 3 && area / box < 0.62) return { s: "poly", pts: corners };
  if (area / box > 0.66 && area / box < 0.87) {
    let err = 0;
    for (let i = 0; i < n; i++) err += Math.abs(Math.hypot((pts[i * 2] - (bx0 + bx1) / 2) / (w / 2), (pts[i * 2 + 1] - (by0 + by1) / 2) / (ht / 2)) - 1);
    if (err / n < 0.13) { if (Math.abs(w - ht) < 0.14 * Math.max(w, ht)) { const r = (w + ht) / 4, cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2; return { s: "oval", pts: [cx - r, cy - r, cx + r, cy + r] }; } return { s: "oval", pts: [bx0, by0, bx1, by1] }; }
  }
  return c >= 3 && c <= 6 ? { s: "poly", pts: corners } : null;
}
export function straight(x0, y0, x1, y1) { // snap nearly horizontal / vertical / 45 degree lines
  const a = Math.atan2(y1 - y0, x1 - x0), step = Math.PI / 4, near = Math.round(a / step) * step, len = Math.hypot(x1 - x0, y1 - y0);
  return Math.abs(a - near) < 0.07 ? [x0, y0, x0 + len * Math.cos(near), y0 + len * Math.sin(near)] : [x0, y0, x1, y1];
}

// ---------- pages with picture boxes ----------
export const BOXES = { box12: "2 picture boxes, 1 × 2", box12t: "2 picture boxes with text, 1 × 2", box22: "4 picture boxes, 2 × 2", box23: "6 picture boxes, 2 × 3" }; // offered for new pages
const GRID = { box12: [1, 2], box12t: [1, 2], box22: [2, 2], box23: [2, 3], box13: [1, 3], box14: [1, 4] }; // columns and rows of an upright page. The last two are not offered any more, pages made with them stay as they are
const TEXT = 0.3; // beside a picture: this much of the width is for text
function cells(tpl, w, ht) { // [left, top, right, bottom] of each. On a wide page there are as many columns as there were rows, except with text
  const grid = GRID[tpl], [cols, rows] = !grid || ht >= w || tpl === "box12t" ? grid || [0, 0] : [grid[1], grid[0]], m = Math.min(28, Math.min(w, ht) * 0.05), g = m * 0.72;
  const bw = (w - 2 * m - g * (cols - 1)) / cols, bh = (ht - 2 * m - g * (rows - 1)) / rows;
  return Array.from({ length: cols * rows }, (_, i) => { const x = m + (i % cols) * (bw + g), y = m + Math.floor(i / cols) * (bh + g); return [x, y, x + bw, y + bh, g]; });
}
export const boxes = (tpl, w, ht) => cells(tpl, w, ht).map(([a, b, c, d, g]) => [a, b, tpl === "box12t" ? a + (c - a) * (1 - TEXT) - g / 2 : c, d].map(r2)); // for the pictures
export const notes = (tpl, w, ht) => (tpl === "box12t" ? cells(tpl, w, ht).map(([a, b, c, d, g]) => [a + (c - a) * (1 - TEXT) + g / 2, b, c, d].map(r2)) : []); // for the text beside them
// The same rectangle as a picture's own frame, for a picture turned by r
export function frameOf([x0, y0, x1, y1], r) {
  const side = r % 180 !== 0;
  return { x: r === 90 || r === 180 ? x1 : x0, y: r === 180 || r === 270 ? y1 : y0, r, wd: side ? y1 - y0 : x1 - x0, ht: side ? x1 - x0 : y1 - y0 };
}
// Where a picture (ar = width / height) lies in its box: [left, top, width, height]. "w" and "h" use the full width or height of
// the box, "all" shows the whole picture, "fill" leaves no gap.
export function fitIn(wd, ht, ar, mode) {
  const wide = [wd, wd / ar], high = [ht * ar, ht], whole = wd / ar <= ht ? wide : high;
  const [w, h] = mode === "w" ? wide : mode === "h" ? high : mode === "all" ? whole : whole === wide ? high : wide;
  return [(wd - w) / 2, (ht - h) / 2, w, h].map(r2);
}
export const fillMode = (wd, ht, ar) => (wd / ar >= ht ? "w" : "h"); // the one of the two that leaves no gap

// ---------- note paper ----------
export const PAPERS = { blank: "Blank", lined: "Lined", grid: "Grid", dots: "Dotted" };
export function paper(tpl, w, ht) { // list of { path, color, width, dash }
  const out = [];
  if (GRID[tpl]) out.push({ path: [...boxes(tpl, w, ht), ...notes(tpl, w, ht)].flatMap(([a, b, c, d]) => [0, a, b, 1, c, b, 1, c, d, 1, a, d, 4]), color: "#B9C6DC", width: 0.8 });
  else if (tpl === "lined") {
    const rows = [];
    for (let y = 72; y < ht - 30; y += 22.7) rows.push(0, 0, y, 1, w, y);
    out.push({ path: rows, color: "#B9CBE8", width: 0.6 }, { path: [0, 56, 0, 1, 56, ht], color: "#E9A3A6", width: 0.7 });
  } else if (tpl === "grid") {
    const g = [], st = 14.17;
    for (let x = st; x < w; x += st) g.push(0, x, 0, 1, x, ht);
    for (let y = st; y < ht; y += st) g.push(0, 0, y, 1, w, y);
    out.push({ path: g, color: "#D5DFF0", width: 0.4 });
  } else if (tpl === "dots") {
    const g = [], st = 14.17;
    for (let y = st; y < ht; y += st) g.push(0, st, y, 1, w - st / 2, y);
    out.push({ path: g, color: "#A9B4C6", width: 1.1, dash: st });
  }
  return out;
}
