// Covers: what is printed on the first page of a notebook. Everything is in points, as in paper.js, and becomes part of the PDF.
// The title is an ordinary text box, so it can be changed like one.
export const DYES = {
  navy: ["Navy", "#1F2F55"], blue: ["Blue", "#2350C8"], sky: ["Light blue", "#BFE0F7"], teal: ["Teal", "#0E7374"], green: ["Green", "#2C774B"], yellow: ["Yellow", "#FFE06A"],
  orange: ["Orange", "#D9621E"], red: ["Red", "#BF3038"], wine: ["Wine red", "#842B45"], purple: ["Purple", "#5D3A8C"], rose: ["Rose", "#F3C1CC"], black: ["Black", "#23262D"],
};
export const COVERS = { "cv-plain": "Plain", "cv-label": "Label", "cv-band": "Band", "cv-ruled": "Ruled", "cv-rings": "Rings", "cv-waves": "Waves", "cv-stripes": "Stripes", "cv-dots": "Dots", "cv-tiles": "Tiles", "cv-beat": "Heartbeat" };
export const isCover = tpl => !!COVERS[tpl];
const DARK = "#17233B", LIGHT = "#FFFFFF", K = 0.5523;
const three = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
const blend = (a, b, k) => { const p = three(a), q = three(b); return `#${p.map((v, i) => Math.round(v + (q[i] - v) * k).toString(16).padStart(2, "0")).join("").toUpperCase()}`; };
export const isDeep = dye => { const [r, g, b] = three((DYES[dye] || DYES.navy)[1]); return 0.299 * r + 0.587 * g + 0.114 * b < 160; }; // white letters on it
export const dyeOf = dye => (DYES[dye] || DYES.navy)[1];

const circle = (x, y, r) => [0, x + r, y, 3, x + r, y + r * K, x + r * K, y + r, x, y + r, 3, x - r * K, y + r, x - r, y + r * K, x - r, y, 3, x - r, y - r * K, x - r * K, y - r, x, y - r, 3, x + r * K, y - r, x + r, y - r * K, x + r, y, 4];
const rect = (a, b, c, d) => [0, a, b, 1, c, b, 1, c, d, 1, a, d, 4];
const round = (a, b, c, d, r) => { const q = r * (1 - K); return [0, a + r, b, 1, c - r, b, 3, c - q, b, c, b + q, c, b + r, 1, c, d - r, 3, c, d - q, c - q, d, c - r, d, 1, a + r, d, 3, a + q, d, a, d - q, a, d - r, 1, a, b + r, 3, a, b + q, a + q, b, a + r, b, 4]; };
const quarter = (x, y, s, turn) => { // a quarter of a circle in a square. turn: which corner is its middle
  const at = (u, v) => [[u, v], [1 - v, u], [1 - u, 1 - v], [v, 1 - u]][turn].map((n, i) => (i ? y : x) + n * s);
  return [0, ...at(0, 0), 1, ...at(1, 0), 3, ...at(1, K), ...at(K, 1), ...at(0, 1), 4];
};

const field = (tpl, w, ht) => { const u = Math.min(w, ht) / 595; return tpl === "cv-label" ? [w * 0.185, ht * 0.15, w * 0.9, ht * 0.15 + Math.min(ht * 0.25, 215 * u)] : tpl === "cv-band" ? [0, ht * 0.14, w, ht * 0.14 + Math.min(ht * 0.27, 215 * u)] : null; }; // the light area of these two, for the title

// Lists what is printed, as paper() does
export function cover(tpl, w, ht, dye) {
  const bg = dyeOf(dye), deep = isDeep(dye), ink = deep ? LIGHT : DARK, tint = k => blend(bg, ink, k), u = Math.min(w, ht) / 595, spine = 36 * u, out = [];
  const area = (path, fill) => out.push({ path, fill }), line = (path, color, width) => out.push({ path, color, width });
  area(rect(0, 0, w, ht), bg);
  if (tpl === "cv-ruled") {
    const p = [];
    for (let y = 72 * u; y < ht; y += 30 * u) p.push(0, 0, y, 1, w, y);
    line(p, tint(0.2), 1.1 * u);
    line([0, spine + 40 * u, 0, 1, spine + 40 * u, ht], dye === "red" || dye === "wine" || dye === "orange" ? tint(0.55) : "#E4686C", 1.8 * u);
  }
  if (tpl === "cv-rings") { const p = []; for (let r = 44 * u; r < 0.78 * w; r += 44 * u) p.push(...circle(w * 0.86, ht * 0.83, r)); line(p, tint(0.24), 9 * u); }
  if (tpl === "cv-waves") [0.6, 0.69, 0.78, 0.88].forEach((at, i) => {
    const y = ht * at, a = 30 * u, half = w / (2 + (i % 2)), p = [0, 0, y];
    for (let x = 0, up = i % 2 ? 1 : -1; x < w - 1; x += half, up = -up) p.push(3, x + half * 0.36, y + up * a, x + half * 0.64, y + up * a, x + half, y);
    area([...p, 1, w, ht, 1, 0, ht, 4], tint([0.1, 0.2, 0.32, 0.46][i]));
  });
  if (tpl === "cv-stripes") for (let i = 0; i < 9; i++) { const x = w * 0.1 + i * 78 * u; area([0, x, ht, 1, x + 34 * u, ht, 1, w, ht - (w - x - 34 * u), 1, w, ht - (w - x), 4], tint(0.12 + 0.035 * i)); if (x + 34 * u > w) break; }
  if (tpl === "cv-dots") { const st = 47 * u, from = ht * 0.44, p = []; for (let y = from; y < ht + st; y += st) for (let x = spine + st * 0.6; x < w + st / 2; x += st) p.push(...circle(x, y, (1.5 + 12.5 * Math.min(1, (y - from) / (ht - from))) * u)); area(p, tint(0.27)); }
  if (tpl === "cv-tiles") {
    const n = w > ht ? 8 : 5, s = (w - spine) / n;
    for (let j = 0; j < Math.max(2, Math.round((ht * 0.52) / s)); j++) for (let i = 0; i < n; i++) { const y = ht - (j + 1) * s, x = spine + i * s, k = (i * 5 + j * 3) % 4; if (k !== 3) area(rect(x, y, x + s, y + s), tint([0.08, 0.17, 0.05][k])); area(quarter(x, y, s, (i * 3 + j * 7) % 4), tint([0.3, 0.42, 0.22, 0.14][k])); }
  }
  if (tpl === "cv-beat") { // a lead II of a healthy heart
    const y = ht * 0.66, st = 196 * u, v = 1.12 * u, p = [0, 0, y];
    for (let x = spine + 6 * u; x < w; x += st) p.push(1, x + 18 * u, y, 2, x + 31 * u, y - 26 * v, x + 44 * u, y, 1, x + 58 * u, y, 1, x + 65 * u, y + 13 * v, 1, x + 78 * u, y - 142 * v, 1, x + 91 * u, y + 38 * v, 1, x + 99 * u, y, 1, x + 116 * u, y, 2, x + 137 * u, y - 52 * v, x + 158 * u, y, 1, x + st, y);
    out.push({ path: p, color: ink, width: 5.5 * u, round: true });
  }
  const f = field(tpl, w, ht);
  if (tpl === "cv-label") { const [a, b, c, d] = f; area(round(a, b, c, d, 13 * u), LIGHT); line(round(a + 9 * u, b + 9 * u, c - 9 * u, d - 9 * u, 7 * u), blend(LIGHT, deep ? bg : DARK, deep ? 0.75 : 0.5), 1.6 * u); }
  if (tpl === "cv-band") { const [a, b, c, d] = f, g = 8 * u; area(rect(a, b, c, d), LIGHT); line([0, a, b - g, 1, c, b - g, 0, a, d + g, 1, c, d + g], deep ? LIGHT : DARK, 1.6 * u); }
  area(rect(0, 0, spine, ht), blend(bg, "#000000", deep ? 0.24 : 0.1)); // where it is bound
  line([0, spine, 0, 1, spine, ht], blend(bg, "#000000", deep ? 0.4 : 0.2), 0.8 * u);
  return out;
}
// Where the title stands: { x, y, wd, max: height, fs, c: colour, mid: in the middle }
export function titleOn(tpl, w, ht, dye) {
  const u = Math.min(w, ht) / 595, f = field(tpl, w, ht), ink = isDeep(dye) && !f ? LIGHT : DARK, left = tpl === "cv-ruled" ? 100 * u : 72 * u;
  if (tpl === "cv-label") { const m = 24 * u; return { x: f[0] + m, y: f[1] + m, wd: f[2] - f[0] - 2 * m, max: f[3] - f[1] - 2 * m, fs: 36 * u, c: ink, mid: true }; }
  if (f) { const m = 16 * u; return { x: left, y: f[1] + m, wd: w - left - 40 * u, max: f[3] - f[1] - 2 * m, fs: 42 * u, c: ink, mid: true, left: true }; }
  return { x: left, y: ht * 0.105, wd: w - left - 40 * u, max: ht * 0.33, fs: 46 * u, c: ink };
}
