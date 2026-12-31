// Text matching that works for Thai as well as English, and the geometry of text on a page
// (used for selecting, highlighting and showing search hits - for real text and for OCR alike).

// ---------- folding: make text comparable ----------
// Old Thai PDFs store shifted vowels and tone marks in private-use codes. Without this table they are unsearchable.
const PUA = new Map();
[[0xf700, 0x0e10], [0xf70f, 0x0e0d], [0xf710, 0x0e31], [0xf711, 0x0e4d], [0xf712, 0x0e47], [0xf718, 0x0e38], [0xf719, 0x0e39], [0xf71a, 0x0e3a]].forEach(([a, b]) => PUA.set(a, b));
for (let i = 0; i < 4; i++) PUA.set(0xf701 + i, 0x0e34 + i);
for (let i = 0; i < 5; i++) { PUA.set(0xf705 + i, 0x0e48 + i); PUA.set(0xf70a + i, 0x0e48 + i); PUA.set(0xf713 + i, 0x0e48 + i); }
const isThai = c => c >= 0x0e01 && c <= 0x0e5b;
const markRank = c => (c >= 0x0e38 && c <= 0x0e3a ? 1 : c === 0x0e31 || (c >= 0x0e34 && c <= 0x0e37) ? 2 : c === 0x0e47 || c === 0x0e4d ? 3 : c >= 0x0e48 && c <= 0x0e4b ? 4 : c === 0x0e4c || c === 0x0e4e ? 5 : 0);
const HYPHEN = /[-\u2010-\u2015\u2212]/;
const SKIP = /[\u00ad\u200b-\u200f\u2060\ufeff]/;

// Returns { s: folded text, map: for each folded character, where it came from }
export function fold(text) {
  let s = "";
  const map = [];
  let space = -1;
  const put = (ch, i) => {
    if (space >= 0) {
      if (s && !(isThai(s.charCodeAt(s.length - 1)) && isThai(ch.charCodeAt(0)))) { s += " "; map.push(space); }
      space = -1;
    }
    s += ch;
    for (let k = 0; k < ch.length; k++) map.push(i);
  };
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c < 128) {
      if (c <= 32) { if (space < 0) space = i; continue; }
      if (c === 45) { // hyphen: joins a word broken at the end of a line, otherwise counts as a space
        const m = /^-[ \t]*\r?\n\s*(?=[a-z])/.exec(text.slice(i, i + 12));
        if (m) i += m[0].length - 1; else if (space < 0) space = i;
        continue;
      }
      put(c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : text[i], i);
      continue;
    }
    if (PUA.has(c)) c = PUA.get(c);
    if (isThai(c)) {
      if (c >= 0x0e50 && c <= 0x0e59) put(String.fromCharCode(c - 0x0e50 + 48), i);
      else if (c === 0x0e33) { put("\u0e4d", i); put("\u0e32", i); } // sara am
      else put(String.fromCharCode(c), i);
      continue;
    }
    const ch = c >= 0xd800 && c < 0xdc00 && i + 1 < text.length ? text.slice(i, i + 2) : text[i];
    if (SKIP.test(ch)) continue;
    if (HYPHEN.test(ch) || /\s/.test(ch)) { if (space < 0) space = i; continue; }
    for (const d of ch.normalize("NFKD").toLowerCase()) {
      const dc = d.charCodeAt(0);
      if (dc >= 0x300 && dc <= 0x36f) continue;
      if (dc === 32) { if (space < 0) space = i; continue; }
      put(d === "\u2044" ? "/" : d, i);
    }
    if (ch.length === 2) i++;
  }
  // Thai marks in one fixed order (vowel, then tone), however the PDF wrote them
  let chars = null;
  for (let i = 1; i < s.length; i++) {
    if (!markRank(s.charCodeAt(i)) || !markRank(s.charCodeAt(i - 1))) continue;
    chars ||= s.split("");
    for (let j = i; j > 0; j--) {
      const a = markRank(chars[j - 1].charCodeAt(0)), b = markRank(chars[j].charCodeAt(0));
      if (!a || !b || a <= b) break;
      [chars[j - 1], chars[j]] = [chars[j], chars[j - 1]];
      [map[j - 1], map[j]] = [map[j], map[j - 1]];
    }
  }
  return { s: chars ? chars.join("") : s, map };
}

// OCR often gets Thai tone marks wrong. For recognized pages a second, looser comparison leaves them out.
const TONES = /[\u0e47-\u0e4e]/;
function loosen({ s, map }) {
  let out = "";
  const m = [];
  for (let i = 0; i < s.length; i++) if (!TONES.test(s[i])) { out += s[i]; m.push(map[i]); }
  return { s: out, map: m };
}

// ---------- queries ----------
const word = c => c !== undefined && /[\p{L}\p{N}]/u.test(c);
export function parseQuery(q) {
  const phrases = [], rest = q.replace(/["“”]([^"“”]+)["“”]/g, (_, p) => { phrases.push(fold(p)); return " "; });
  const words = rest.split(/\s+/).map(fold), whole = phrases.length ? null : fold(q);
  const make = f => ({ whole: whole ? f(whole) : "", terms: [...phrases, ...words].map(f).filter(Boolean) });
  return { ...make(x => x.s), loose: /[\u0e01-\u0e5b]/.test(q) ? make(x => loosen(x).s) : null };
}
// Short Latin terms (MI, AF, EF...) must be whole words, or every "family" would match "MI".
export function occurrences(s, term, max = 1e9) {
  const out = [], strict = term.length <= 3 && /^[a-z0-9]+$/.test(term);
  for (let at = s.indexOf(term); at >= 0 && out.length < max; at = s.indexOf(term, at + term.length)) {
    if (strict && (word(s[at - 1]) || word(s[at + term.length]))) continue;
    out.push(at);
  }
  return out;
}
// Hits of a query in folded text: [[from, to] ...], or [] unless every term is there
export function pageHits(s, query, max = 1e9) {
  if (!query.terms.length) return [];
  if (query.whole) {
    const w = occurrences(s, query.whole, max);
    if (w.length) return w.map(a => [a, a + query.whole.length]);
  }
  const all = [];
  for (const t of query.terms) {
    const o = occurrences(s, t, max);
    if (!o.length) return [];
    for (const a of o) all.push([a, a + t.length]);
  }
  return all.sort((a, b) => a[0] - b[0]);
}
// The same, but as positions in the text itself. `folded` saves work when it is already known.
export function matches(text, query, { folded, ocr, max = 200 } = {}) {
  let hits = pageHits(folded ?? fold(text).s, query, max), f = null;
  if (hits.length) f = fold(text);
  else if (ocr && query.loose) { f = loosen(fold(text)); hits = pageHits(f.s, query.loose, max); }
  return hits.map(([a, b]) => [f.map[a], f.map[b - 1] + 1]);
}
// Names are often typed only in part: every word of the query has to be in the name, a short one at the start of a word.
export function nameHits(name, query) {
  const { s, map } = fold(name), find = t => {
    const out = [];
    for (let at = s.indexOf(t); at >= 0; at = s.indexOf(t, at + t.length)) if (t.length > 3 || !/^[a-z0-9]/.test(t) || !word(s[at - 1])) out.push([map[at], map[at + t.length - 1] + 1]);
    return out;
  };
  const whole = query.whole ? find(query.whole) : [], each = whole.length ? [whole] : query.terms.map(find);
  return each.length && each.every(x => x.length) ? each.flat().sort((a, b) => a[0] - b[0]) : null;
}
export function snippet(text, [from, to], around = 60) {
  let left = Math.max(0, from - around), right = Math.min(text.length, Math.round(to + around * 1.6));
  const clean = t => t.replace(/([a-z])[-\u00ad]\s*\n\s*([a-z])/g, "$1$2").replace(/\s+/g, " ");
  if (left) { const w = /\s/.exec(text.slice(left, left + 18)); if (w && left + w.index < from) left += w.index + 1; } // whole words
  if (right < text.length) { const w = /\s\S*$/.exec(text.slice(right - 18, right)); if (w && right - 18 + w.index > to) right += w.index - 18; }
  return { before: (left ? "…" : "") + clean(text.slice(left, from)).trimStart(), hit: clean(text.slice(from, to)), after: clean(text.slice(to, right)) + (right < text.length ? "…" : "") };
}

// ---------- geometry ----------
let ctx = null;
const measure = (str, font = "50px Helvetica, Arial, sans-serif") => { ctx ||= document.createElement("canvas").getContext("2d"); ctx.font = font; return ctx.measureText(str).width; };

// A run is a piece of text on one baseline: origin (x,y), direction (ux,uy), up (vx,vy), width, ascent, descent - in page points.
export class TextGeo {
  constructor(text, runs) { this.text = text; this.runs = runs; }

  static fromPdf(content, box, unit) {
    let text = "";
    const runs = [];
    for (const it of content.items) {
      if (it.str === undefined) continue;
      if (it.str) {
        const [a, b, c, d, e, f] = it.transform;
        const n = Math.hypot(a, b) || 1, m = Math.hypot(c, d) || n, st = content.styles[it.fontName] || {};
        if (it.str.trim() && it.width > 0) {
          const asc = Math.min(1.1, Math.max(0.86, st.ascent || 0.86)), desc = Math.min(0.4, Math.max(0.24, Math.abs(st.descent || 0.24)));
          runs.push({ i: text.length, n: it.str.length, x: (e - box[0]) * unit, y: (box[3] - f) * unit, ux: a / n, uy: -b / n, vx: c / m, vy: -d / m, w: it.width * unit, asc: asc * m * unit, desc: desc * m * unit });
        }
        text += it.str;
      }
      if (it.hasEOL) text += "\n";
    }
    return new TextGeo(text, runs);
  }
  // OCR words: [x0, y0, x1, y1, start, length] in the upright page as it was recognized; `back` maps that to page points.
  static fromOcr(ocr, back) {
    const [ox, oy] = back(0, 0), [ax, ay] = back(1, 0), [bx, by] = back(0, 1);
    const ux = ax - ox, uy = ay - oy, vx = ox - bx, vy = oy - by;
    const runs = ocr.words.map(([x0, y0, x1, y1, i, n]) => { const h = y1 - y0, [x, y] = back(x0, y1 - h * 0.2); return { i, n, x, y, ux, uy, vx, vy, w: x1 - x0, asc: h * 0.8, desc: h * 0.2 }; });
    return new TextGeo(ocr.t, runs);
  }

  // A typed page (see flow.js): every piece of its text knows where it stands. fontOf(style) -> the font, 50 pixels high
  static fromLines(o, fontOf) {
    const runs = [];
    let at = 0;
    for (const [y, x, w, i, t, mark] of o.rl) {
      const k = mark ? -1 : o.t.indexOf(t, at), fs = o.st[i][1];
      if (k < 0) continue;
      at = k + t.length;
      runs.push({ i: k, n: t.length, x: o.x + x, y: o.y + y, ux: 1, uy: 0, vx: 0, vy: -1, w, asc: fs * 0.94, desc: fs * 0.28, font: fontOf(o.st[i]) });
    }
    return new TextGeo(o.t, runs);
  }

  edges(r) { // where each character starts, along the run
    if (r.xs) return r.xs;
    const str = this.text.slice(r.i, r.i + r.n), total = measure(str, r.font) || 1;
    r.xs = new Float32Array(r.n + 1);
    for (let k = 1; k < r.n; k++) r.xs[k] = measure(str.slice(0, k), r.font) / total * r.w;
    r.xs[r.n] = r.w;
    return r.xs;
  }
  // Nearest character position to a point. `far` = give up beyond this distance (in points).
  at(x, y, far = Infinity) {
    let best = null, cost = far;
    for (const r of this.runs) {
      const dx = x - r.x, dy = y - r.y, along = dx * r.ux + dy * r.uy, up = dx * r.vx + dy * r.vy;
      const da = along < 0 ? -along : along > r.w ? along - r.w : 0, du = up > r.asc ? up - r.asc : up < -r.desc ? -r.desc - up : 0;
      const c = da + du * 3;
      if (c < cost) { cost = c; best = [r, along]; }
    }
    if (!best) return -1;
    const [r, along] = best, xs = this.edges(r);
    let k = 0;
    while (k < r.n && (xs[k] + xs[k + 1]) / 2 < along) k++;
    return r.i + k;
  }
  line(pos) { const end = this.text.indexOf("\n", pos); return [this.text.lastIndexOf("\n", pos - 1) + 1, end < 0 ? this.text.length : end]; }
  word(pos) {
    const from = Math.max(0, this.text.lastIndexOf("\n", pos - 1) + 1), end = this.text.indexOf("\n", pos), line = this.text.slice(from, end < 0 ? undefined : end);
    if (self.Intl?.Segmenter) {
      for (const g of new Intl.Segmenter("th", { granularity: "word" }).segment(line)) if (from + g.index <= pos && pos < from + g.index + g.segment.length && g.isWordLike) return [from + g.index, from + g.index + g.segment.length];
    }
    let a = pos, b = pos;
    while (a > from && /[\p{L}\p{M}\p{N}]/u.test(this.text[a - 1])) a--;
    while (b < this.text.length && /[\p{L}\p{M}\p{N}]/u.test(this.text[b])) b++;
    return [a, b];
  }
  trim(a, b) { while (b > a && /\s/.test(this.text[b - 1])) b--; while (a < b && /\s/.test(this.text[a])) a++; return [a, b]; }
  // Boxes covering characters a..b, joined along each line: [TLx,TLy, TRx,TRy, BRx,BRy, BLx,BLy]
  quads(a, b) {
    const lines = [];
    for (const r of this.runs) {
      if (r.i >= b || r.i + r.n <= a) continue;
      const xs = this.edges(r), p = xs[Math.max(0, a - r.i)], q = xs[Math.min(r.n, b - r.i)];
      if (q - p < 0.05) continue;
      const l = lines.at(-1);
      if (l && l.r.ux * r.ux + l.r.uy * r.uy > 0.999) {
        const dx = r.x - l.r.x, dy = r.y - l.r.y, along = dx * l.r.ux + dy * l.r.uy, up = dx * l.r.vx + dy * l.r.vy, hgt = Math.max(l.asc, r.asc);
        if (Math.abs(up) < hgt * 0.35 && along + p > l.q - hgt * 0.6 && along + p < l.q + hgt * 1.6) { l.q = Math.max(l.q, along + q); l.asc = Math.max(l.asc, r.asc + up); l.desc = Math.max(l.desc, r.desc - up); continue; }
      }
      lines.push({ r, p, q, asc: r.asc, desc: r.desc });
    }
    return lines.map(({ r, p, q, asc, desc }) => {
      const pt = (t, v) => [r.x + r.ux * t + r.vx * v, r.y + r.uy * t + r.vy * v];
      return [...pt(p, asc), ...pt(q, asc), ...pt(q, -desc), ...pt(p, -desc)].map(v => Math.round(v * 20) / 20);
    });
  }
  slice(a, b) { return this.text.slice(a, b).replace(/-\s*\n\s*(?=[a-z])/g, "").replace(/\s*\n\s*/g, " ").trim(); }
}
