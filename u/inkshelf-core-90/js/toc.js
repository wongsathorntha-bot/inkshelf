// Contents for PDFs that have none. Three ways, the first that works: a printed table of contents, the titles of slides,
// or the headings, told from the other text by size, weight, numbers and the space around them.
// Result: [{ d: depth, src: page, x, y: place on it in page points, t: title }]
import { fold } from "./text.js";

const turnTo = (rot, w, h) => (rot === 90 ? (x, y) => [h - y, x] : rot === 180 ? (x, y) => [w - x, h - y] : rot === 270 ? (x, y) => [y, w - x] : (x, y) => [x, y]); // page points -> as seen
const turnBack = (rot, w, h) => (rot === 90 ? (x, y) => [y, h - x] : rot === 180 ? (x, y) => [w - x, h - y] : rot === 270 ? (x, y) => [w - y, x] : (x, y) => [x, y]);
const thai = c => c >= "\u0e01" && c <= "\u0e5b";
const BOLD = /bold|black|heavy|semibold|demi|[-,_ ](b|bd|bi|sb)$|cmbx|cmssbx|sfbx|ecbx|lmroman\d*-bold|medi(?:um)?(?:ital|obl|$)/i, ITALIC = /italic|oblique|[-,_ ](it|i|bi)$|cmti|cmsl/i;
export const letters = t => (t.match(/[\p{L}]/gu) || []).length;
const digits = t => t.replace(/[๐-๙]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x0e50 + 48));
const median = a => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0);
export const clean = t => t.replace(/[\u00ad\u200b-\u200f\ufeff]/g, "").replace(/[\s\u0000-\u001f]+/g, " ").trim();
const NUMBER = /^(\d{1,2}(?:\.\d{1,3}){0,4})[.):]?\s+(?=\S)/, LETTERED = /^(?:[IVXLC]{1,5}|[A-Z])[.):]\s+(?=\S)/;
const PART = /^(?:(?:chapter|part|unit|lecture|module|appendix)\s+(?:[\divxlc]+|[a-z])\b|(?:บทที่|ตอนที่|ส่วนที่|ภาคที่|หมวดที่|หมวด|หน่วยที่|ภาคผนวก)\s*[\d๐-๙ก-ฮ]*)/i;
const CAPTION = /^(?:fig(?:ure)?s?\.?|tables?|box|panel|scheme|algorithm|listing|equation|รูป(?:ที่|ภาพ)?|ภาพ(?:ที่)?|ตาราง(?:ที่)?|แผนภูมิ(?:ที่)?|แผนภาพ(?:ที่)?)\s*\.?\s*(?:[\d๐-๙]+|[A-Z]\d*\b|[IVX]+\b)/i;
const COMMON = new RegExp(`^(?:${"abstract|introduction|background|aims?|objectives?|(?:materials? and |patients and |subjects and )?methods?|methodology|results?(?: and discussion)?|findings|discussions?|conclusions?(?: and .{3,30})?|summary|references|bibliography|acknowledge?ments?|limitations|related work|future work|evaluation|appendix|appendices|preface|foreword|contents|glossary|index|abbreviations(?: and .{3,20})?|executive summary|recommendations?|case (?:report|presentation)|funding|conflicts? of interests?|disclosures?|supplementary .{3,20}|บทคัดย่อ|บทนำ|คำนำ|ความเป็นมา.{0,20}|วัตถุประสงค์.{0,20}|วิธี(?:การ)?(?:ศึกษา|วิจัย|ดำเนินการ).{0,12}|ผล(?:การ)?(?:ศึกษา|วิจัย)|อภิปราย(?:ผล)?.{0,12}|บทสรุป|สรุป(?:ผล)?.{0,14}|ข้อเสนอแนะ|เอกสารอ้างอิง|บรรณานุกรม|กิตติกรรมประกาศ|คำย่อ|นิยาม(?:ศัพท์)?"})\\s*:?$`, "i");

// ---------- lines ----------
// How the page has to be turned so that most of its text can be read. Usually as it is shown, but a page may lie on its side.
function upright(content, rot) {
  const n = { 0: 0, 90: 0, 180: 0, 270: 0 };
  for (const it of content.items) if (it.str?.trim() && it.width > 0) { const [a, b] = it.transform; n[Math.abs(a) >= Math.abs(b) ? (a > 0 ? 0 : 180) : b > 0 ? 90 : 270] += it.str.length; }
  const best = Object.keys(n).sort((a, b) => n[b] - n[a])[0];
  return n[best] > n[rot] * 1.5 ? +best : rot;
}
// { t, x0, x1, y: baseline, size, b: share of bold letters, i: share of italic ones, n: letters } as seen on the upright page
function linesOf(content, { view, unit, w, h, rot }) {
  const seen = turnTo(rot, w, h), [ox, oy] = seen(0, 0), out = [];
  let l = null;
  const end = () => { if (l) { l.t = clean(l.t); if (l.t && l.n) { const size = caps(l.t) ? Math.max(...l.sizes.keys()) : [...l.sizes].sort((a, b) => b[1] - a[1])[0][0]; out.push({ t: l.t, x0: l.x0, x1: l.x1, y: l.y, size, b: l.b / l.n, i: l.i / l.n, n: l.n }); } l = null; } }; // small capitals are as large as their first letter
  for (const it of content.items) {
    if (it.str === undefined) continue;
    const text = it.str.trim();
    if (!text) { if (l && it.str) l.space = true; continue; }
    const [a, b, c, d, e, f] = it.transform, n = Math.hypot(a, b) || 1, [px, py] = [(e - view[0]) * unit, (view[3] - f) * unit], [x, y] = seen(px, py), [ex, ey] = seen(a / n, -b / n), size = (Math.hypot(c, d) || n) * unit, width = it.width * unit;
    if (ex - ox < 0.98 || Math.abs(ey - oy) > 0.1 || !(width > 0)) { end(); continue; } // not level
    const name = content.styles[it.fontName]?.name || "", chars = text.replace(/\s/g, "").length;
    if (l) {
      const same = Math.abs(y - l.y) < 0.35 * Math.max(size, l.top), high = size < 0.82 * l.top && Math.abs(y - l.y) < 0.65 * l.top, gap = x - l.x1; // high: a raised number
      if (!(same || high) || gap < -0.8 * Math.max(size, l.top) || gap > 2.2 * Math.max(size, l.top)) end();
      else if ((l.space || gap > 0.16 * Math.min(size, l.top)) && !(thai(l.t.at(-1)) && thai(text[0]) && gap < 0.2 * size)) l.t += " "; // Thai has no spaces between words
    }
    if (!l) l = { t: "", x0: x, x1: x, y, top: size, sizes: new Map(), b: 0, i: 0, n: 0 };
    if (size > l.top) { l.top = size; l.y = y; }
    l.t += it.str;
    l.space = false;
    l.x1 = Math.max(l.x1, x + width);
    l.n += chars;
    if (BOLD.test(name)) l.b += chars;
    if (ITALIC.test(name)) l.i += chars;
    const s2 = Math.round(size * 5) / 5;
    l.sizes.set(s2, (l.sizes.get(s2) || 0) + chars);
  }
  end();
  return out;
}
// The same from recognized text: the engine knows how large letters are, but not whether they are bold
function linesOfScan(t, o) {
  if (!o.lines?.length) return clean(t || "") ? t.split("\n").map(clean).filter(Boolean).map((s, i) => ({ t: s, x0: 0, x1: 0, y: 0, size: 0, b: 0, i: 0, n: letters(s), row: i })) : []; // Google Drive's text has no places
  return o.lines.map(([first, yl, yr, size], n) => {
    const words = o.words.slice(first, o.lines[n + 1]?.[0]), a = words[0], z = words.at(-1);
    return a && { t: clean(t.slice(a[4], z[4] + z[5])), x0: a[0], x1: z[2], y: (yl + yr) / 2, size, b: 0, i: 0, n: letters(t.slice(a[4], z[4] + z[5])) };
  }).filter(l => l?.t);
}

// ---------- reading everything ----------
// One page: { i, w, h, rot, wide, high, scan, lines, chars }. text: the record with recognized pages (see lib.js)
export async function readPage(pdf, i, text) {
  const info = await pdf.info(i), o = text?.o?.[i], page = { i, ...info };
  if (o) Object.assign(page, { rot: o.rot || 0, scan: true, lines: linesOfScan(text.p[i], o) });
  else { const content = await (await pdf.page(i)).getTextContent(); page.rot = upright(content, info.rot); page.lines = linesOf(content, page); }
  page.wide = page.rot % 180 ? info.h : info.w;
  page.high = page.rot % 180 ? info.w : info.h;
  page.chars = page.lines.reduce((n, l) => n + l.n, 0);
  for (const l of page.lines) l.p = page;
  return page;
}
export async function findContents(pdf, { text, signal, onProgress, pause = async () => {} } = {}) {
  const pages = [];
  for (let i = 0; i < pdf.count; i++) {
    if (signal?.aborted) return null;
    pages.push(await readPage(pdf, i, text));
    onProgress?.(i + 1, pdf.count);
    if (i % 4 === 3) await pause();
  }
  const links = async i => (pages[i].scan ? [] : (await (await pdf.page(i)).getAnnotations()).filter(a => a.subtype === "Link" && a.dest));
  const found = (await printed(pages, links, d => pdf.place?.(d))) || slides(pages) || headings(pages);
  return found.slice(0, 1500).map(({ d, l, p, t }) => {
    const [x, y] = l?.size ? turnBack(p.rot, p.w, p.h)(Math.max(0, l.x0), Math.max(0, l.y - l.size)) : turnBack(p.rot, p.w, p.h)(0, 0);
    return { d, src: p.i, x: Math.round(x), y: Math.round(y), t: t.length > 200 ? `${t.slice(0, 199)}…` : t };
  });
}
// No step may lead down more than one level
function level(list) { let last = -1; for (const e of list) last = e.d = Math.max(0, Math.min(e.d, last + 1)); return list; }

// Lines that come back on page after page: running heads, feet and page numbers
function running(pages) {
  const at = new Map(), key = l => `${digits(l.t).toLowerCase().replace(/\d+/g, "#")}|${Math.round(l.size)}`;
  for (const p of pages) for (const l of p.lines) { const k = key(l); if (!at.has(k)) at.set(k, []); at.get(k).push(l); }
  const out = new Set(), bands = [];
  for (const list of at.values()) {
    const many = new Set(list.map(l => l.p.i)).size;
    if (many < 3 || many < Math.min(6, pages.length * 0.08)) continue;
    for (const l of list) {
      const near = list.filter(m => Math.abs(m.y - l.y) < 4).length;
      if (near < 3) continue;
      out.add(l);
      if (l.y < l.p.high * 0.12 || l.y > l.p.high * 0.9) { const b = bands.find(q => Math.abs(q.y - l.y) < 3 && Math.abs(q.size - l.size) < 0.4); b ? b.n++ : bands.push({ y: l.y, size: l.size, n: 1 }); }
    }
  }
  const strong = bands.filter(b => b.n >= Math.max(3, pages.length * 0.25)); // a chapter of two pages has its running head there too
  for (const p of pages) for (const l of p.lines) if (strong.some(b => Math.abs(b.y - l.y) < 3 && Math.abs(b.size - l.size) < 0.4) || /^[-–—\s]*(?:page\s*)?[\divxlc๐-๙]{1,5}(?:\s*(?:\/|of)\s*\d+)?[-–—\s]*$/i.test(l.t) && (l.y < p.high * 0.1 || l.y > p.high * 0.9)) out.add(l);
  return out;
}

// ---------- slides ----------
function slides(pages) {
  const full = pages.filter(p => p.lines.length);
  if (pages.length < 3 || pages.filter(p => p.wide > p.high * 1.15).length < pages.length * 0.7 || median(full.map(p => p.chars)) > 1100) return null;
  const same = new Map(), place = l => `${l.t.toLowerCase()} ${Math.round(l.y / 12)}`;
  for (const p of full) for (const t of new Set(p.lines.map(place))) same.set(t, (same.get(t) || 0) + 1);
  const out = [];
  let last = "";
  for (const p of full) {
    const own = p.lines.filter(l => !(full.length > 5 && same.get(place(l)) > full.length * 0.4) && letters(l.t) >= 2 && !/^(?:https?:|www\.|©|copyright)/i.test(l.t) && l.y > p.high * 0.01 && (l.y < p.high * 0.93 || !l.size));
    if (!own.length) continue;
    const plain = !own.some(l => l.size), big = Math.max(...own.map(l => l.size)), body = median(own.map(l => l.size));
    const upper = own.filter(l => l.y < p.high * 0.42 && l.size > big * 0.6), top = plain ? own[0] : null;
    let first = top;
    if (!first) {
      const largest = own.filter(l => l.size > big * 0.93).sort((a, b) => a.y - b.y || a.x0 - b.x0)[0], head = upper.sort((a, b) => b.size - a.size || a.y - b.y)[0];
      first = head && (head.size > body * 1.08 || head.b > 0.6 || own.length < 4 || head === own.reduce((a, b) => (b.y < a.y ? b : a))) ? head : largest;
      if (letters(first.t) < 3 && head) first = head;
    }
    const t = [first.t];
    let l = first;
    for (const m of plain ? [] : own.filter(m => m !== first && Math.abs(m.size - first.size) < first.size * 0.06 && m.y > first.y - first.size * 0.4).sort((a, b) => a.y - b.y || a.x0 - b.x0)) { // a title of several lines
      if (m.y - l.y > first.size * 1.75 || t.length > 3 || Math.abs(m.b - first.b) > 0.5) break;
      t.push(m.t);
      l = m;
    }
    const title = join(t), k = fold(title.replace(/\(?\b(?:cont(?:inued|['’.]?d)?\.?|ต่อ)\)?\s*$/i, "").replace(/\s*[([]?\d+\s*(?:\/|of)\s*\d+[)\]]?\s*$/i, "")).s;
    if (!k || k === last || title.length > 220) continue;
    last = k;
    const words = own.reduce((n, m) => n + m.t.split(/\s+/).length, 0);
    out.push({ d: 1, l: first, p, t: title, part: !plain && words < 14 && own.length <= t.length + 2 && first.size >= big * 0.93 && first.y > p.high * 0.25 });
  }
  if (out.length < 2) return null;
  const parts = out.filter((e, i) => e.part && i > 0).length; // slides with a title only, between others: they begin a part
  for (const e of out) e.d = parts >= 2 && parts < out.length * 0.35 && !(e.part && e !== out[0]) && e !== out[0] ? 1 : 0;
  return level(out);
}
export const join = list => list.reduce((a, b) => (/[a-z]-$/.test(a) && /^[a-z]/.test(b) ? a.slice(0, -1) + b : /\p{L}-$/u.test(a) ? a + b : thai(a.at(-1)) && thai(b[0]) ? a + b : `${a} ${b}`));

// ---------- a printed table of contents ----------
async function printed(pages, links, place) {
  const roman = /^[ivxlc]{1,6}$/i, ENTRY = /^(.*?[\p{L}\p{M})\]?!%”"'’])\s*(?:[.·•…_‥\s]*)\s(\d{1,4}|[ivxlc]{1,6})$/u, list = [];
  let began = -1;
  for (const p of pages.slice(0, Math.max(14, Math.min(50, pages.length * 0.2)))) {
    if (began >= 0 && p.i > began + 1) break;
    // The number of the page stands far to the right of the title, the number of the chapter to the left of it
    let rows = [];
    for (const l of [...p.lines].sort((a, b) => (Math.abs(a.y - b.y) < 0.35 * Math.min(a.size, b.size) ? a.x0 - b.x0 : a.y - b.y))) {
      const r = rows.at(-1);
      if (r && l.size && Math.abs(r.y - l.y) < 0.35 * l.size && l.x0 > r.x1 - l.size && (/^[.·•…_‥\s]*(?:[\d๐-๙]{1,4}|[ivxlc]{1,6})?$/i.test(l.t) || /^(?:[\d.๐-๙]+|[A-Z]\.?|บทที่\s*[\d๐-๙]+)$/.test(r.t)) && !/(?:[.·•…_‥]\s*){3,}\d{1,4}$/.test(digits(r.t))) { r.t += ` ${l.t}`; r.x1 = Math.max(r.x1, l.x1); } else rows.push({ ...l, l });
    }
    const half = p.wide / 2, two = rows.filter(r => r.x0 > half - 10).length > 5 && rows.filter(r => r.x1 < half + 10).length > 5;
    if (two) rows = [...rows.filter(r => r.x0 <= half - 10), ...rows.filter(r => r.x0 > half - 10)];
    const hits = rows.map(r => { const t = digits(r.t).replace(/(?:[.·•…_‥]\s*){3,}/g, " … "), m = ENTRY.exec(t); return m && letters(m[1]) > 2 ? { r, t: clean(m[1].replace(/[\s.…·•_‥]+$/, "")), no: m[2], dots: / … /.test(t) } : null; });
    const good = hits.filter(Boolean), side = r => (two && r.x0 > half - 10 ? 1 : 0), ends = [0, 1].map(k => median(good.filter(x => side(x.r) === k).map(x => x.r.x1))), right = good.filter(x => x.dots || Math.abs(x.r.x1 - ends[side(x.r)]) < 6);
    const named = p.lines.some(l => /^(?:table of )?contents$|^สารบัญ/i.test(l.t) && l.t.length < 24);
    if (right.length < (named || began >= 0 ? 3 : 6) || right.length < rows.length * (named ? 0.3 : 0.5) || !(named || right.filter(x => x.dots).length > right.length * 0.5 || began >= 0)) continue;
    began = p.i;
    const made = await links(p.i).catch(() => []);
    let open = null; // a title that goes on in the next row
    rows.forEach((r, i) => {
      const x = hits[i];
      if (!x || !right.includes(x)) { open = !x && letters(r.t) > 3 && !/contents$|^สารบัญ/i.test(r.t) && r.t.length > 25 ? r : null; return; }
      let t = x.t, at = r;
      if (open && r.y - open.y < r.size * 2 && !NUMBER.test(t) && !PART.test(t)) { t = `${open.t} ${t}`; at = open; }
      open = null;
      if (CAPTION.test(t)) return;
      const y = p.h - (r.y - r.size * 0.3), link = p.rot === 0 && made.find(a => { const b = a.rect.map((v, k) => (v - p.view[k % 2]) * p.unit); return y > Math.min(b[1], b[3]) - 2 && y < Math.max(b[1], b[3]) + 2; });
      list.push({ t: clean(t), no: roman.test(x.no) ? null : +x.no, x: at.x0, side: side(r), size: at.size, dest: link?.dest });
    });
  }
  if (list.length < 4) return null;
  // Which page of the file is "page 12"? The shift for which most titles stand on their page.
  const body = pages.map(p => (p.i > began ? p.lines.map(l => [fold(l.t).s, l]) : [])), votes = new Map(), bare = t => fold(t.replace(NUMBER, "").replace(/^[A-Z][.:]?\s+(?=\p{Lu}[\p{Ll}\s])/u, "")).s;
  for (const e of list) {
    e.k = bare(e.t);
    if (e.no === null || e.k.length < 4) continue;
    for (const p of pages) if (p.i > began && body[p.i].some(([s]) => s.includes(e.k) || (s.length > 11 && e.k.startsWith(s.replace(/^[\d.]+\s*/, ""))))) votes.set(p.i - e.no, (votes.get(p.i - e.no) || 0) + 1);
  }
  const [shift, n] = [...votes].sort((a, b) => b[1] - a[1])[0] || [0, 0], linked = list.filter(e => e.dest).length;
  if (linked < list.length * 0.6 && (n < 3 || n < list.filter(e => e.no !== null).length * 0.4)) return null;
  const out = [], lefts = [];
  for (const k of [0, 1]) { const own = list.filter(e => e.side === k), min = Math.min(...own.map(e => e.x)); for (const e of own) e.x -= min; }
  for (const e of list) {
    let p = null, y = 0;
    if (e.dest) { const at = await Promise.resolve(place(e.dest)).catch(() => null); if (at) { p = pages[at.src]; y = at.y || 0; } }
    if (!p && e.no !== null) p = pages[e.no + shift];
    if (!p || !e.t) continue;
    const fits = s => { const t = s.replace(/^[\d.]+\s*/, ""); return s.length < 4 ? 0 : s === e.k || t === e.k ? 3 : s.includes(e.k) && s.length < e.k.length + 14 ? 2 : t && e.k.startsWith(t) && t.length > e.k.length * 0.45 ? 1 : 0; };
    const spots = body[p.i].map(([s, l]) => [fits(s), l]).filter(([f]) => f).sort(([f, a], [g, b]) => g - f || b.size - a.size || b.b - a.b || a.y - b.y).map(([, l]) => l);
    const num = NUMBER.exec(e.t);
    if (!num && !lefts.some(v => Math.abs(v - e.x) < 5)) lefts.push(e.x);
    out.push({ ...e, p, l: spots[0] || (y ? { x0: 0, y, size: 0.1 } : null), depth: num ? num[1].replace(/\.0$/, "").split(".").length - 1 : -1 });
  }
  if (out.length < 4) return null;
  lefts.sort((a, b) => a - b);
  const numbered = out.filter(e => e.depth >= 0), base = numbered.length ? Math.min(...numbered.map(e => e.x)) : 0, chapters = out.some(e => PART.test(e.t)) && numbered.some(e => e.depth === 0 && e.x > lefts[0] + 5);
  for (const e of out) e.d = Math.min(4, e.depth >= 0 ? e.depth + (chapters ? 1 : 0) : numbered.length > out.length / 2 ? (e.x > base + 8 ? 1 : 0) : lefts.findIndex(v => Math.abs(v - e.x) < 5));
  return level(out);
}

// ---------- headings in running text ----------
function headings(pages) {
  const skip = running(pages), all = pages.flatMap(p => p.lines.filter(l => !skip.has(l) && l.size)), count = pages.length;
  if (!all.length) return numberedOnly(pages);
  // The usual text: the size most letters have
  const sizes = new Map();
  for (const l of all) { const k = Math.round(l.size * 2) / 2; sizes.set(k, (sizes.get(k) || 0) + (l.n > 14 ? l.n : l.n / 4)); }
  const body = [...sizes].sort((a, b) => b[1] - a[1])[0][0], usual = all.filter(l => Math.abs(l.size - body) <= 0.75), heavy = usual.reduce((n, l) => n + l.b * l.n, 0) / (usual.reduce((n, l) => n + l.n, 0) || 1) > 0.5; // everything is bold: then bold says nothing
  const scan = pages.filter(p => p.scan).length > count / 2, tol = scan ? 0.12 : 0.04;

  // What lies above and below each line in its column
  const airs = [];
  for (const p of pages) {
    const ls = p.lines.filter(l => !skip.has(l) && l.size).sort((a, b) => a.y - b.y), mid = p.wide / 2;
    p.two = ls.filter(l => l.n > 20 && l.x1 < mid + 10).length > 7 && ls.filter(l => l.n > 20 && l.x0 > mid - 10).length > 7;
    for (const [i, l] of ls.entries()) {
      l.up = l.dn = null; l.side = [];
      for (let k = i - 1; k >= 0; k--) { const m = ls[k]; if (Math.abs(m.y - l.y) < 0.35 * Math.max(l.size, m.size)) { l.side.push(m); m.side.push(l); continue; } if (Math.min(l.x1, m.x1) - Math.max(l.x0, m.x0) > 0.3 * Math.min(l.x1 - l.x0, m.x1 - m.x0)) { l.up = m; m.dn ||= l; break; } }
      l.air = l.up ? l.y - 0.78 * l.size - (l.up.y + 0.22 * l.up.size) : 99;
      if (l.up && Math.abs(l.size - body) <= 0.75 && Math.abs(l.up.size - body) <= 0.75 && l.n > 25 && l.up.n > 25) airs.push(l.air);
    }
  }
  const airy = median(airs), lefts = new Map(), left = l => Math.round(l.x0 / 4);
  for (const l of usual) if (l.n > 25) lefts.set(left(l), (lefts.get(left(l)) || 0) + 1);
  const edge = l => [-1, 0, 1].some(k => (lefts.get(left(l) + k) || 0) >= Math.max(3, usual.length * 0.02));

  // Lines that look different from the usual text and stand alone; those that belong together become one heading
  const bold = l => !heavy && l.b > 0.9, larger = l => l.size > body * (scan ? 1.22 : 1.07), odd = l => larger(l) || (l.size > body * 0.93 && (bold(l) || caps(l.t) || NUMBER.test(digits(l.t)) || PART.test(l.t) || COMMON.test(l.t) || (l.i > 0.7 && LETTERED.test(l.t)))), like = (a, b) => Math.abs(a.size - b.size) < a.size * tol + 0.15 && bold(a) === bold(b) && caps(a.t) === caps(b.t);
  const units = [], used = new Set();
  for (const p of pages) for (const l of p.lines) {
    if (skip.has(l) || !l.size || used.has(l) || !odd(l) || !letters(l.t)) continue;
    const u = { l, p, lines: [l], size: l.size, bold: bold(l), caps: caps(l.t), slant: l.i > 0.7 };
    used.add(l);
    for (let m = l.dn, a = l; m && m.up === a && !used.has(m) && like(l, m) && m.air < Math.max(airy * 1.7, 0.62 * l.size) && !startsNew(m.t) && !/[.!?]$/.test(a.t) && u.lines.length < 5; a = m, m = m.dn) { u.lines.push(m); used.add(m); }
    u.t = clean(join(u.lines.map(x => x.t)));
    units.push(u);
  }

  const out = [];
  for (const u of units) {
    const { l, t } = u, last = u.lines.at(-1), n = letters(t), num = NUMBER.exec(digits(t)), part = PART.test(t), known = COMMON.test(t.replace(NUMBER, "").replace(LETTERED, "")), ratio = l.size / body;
    if (n < 3 || CAPTION.test(t) || t.length > 180 || /^[^\p{L}\d(“"'‘[]/u.test(t) || /(?:@|https?:|www\.|doi[:.])/i.test(t)) continue;
    if (/\.{4,}|…{2,}|(?:\. ){4,}/.test(t)) continue; // a row of a table of contents
    let s = Math.min(3, Math.max(0, (ratio - 1) * 6)) * (scan ? 0.8 : 1);
    if (u.bold) s += 1.2;
    if (u.caps && n > 3) s += 0.7;
    if (num) s += +num[1].split(".")[0] < 40 && /^[\p{Lu}\p{Lo}"“(]/u.test(t.slice(num[0].length)) ? (num[1].includes(".") ? 1.3 : 0.9) : -0.6;
    else if (LETTERED.test(t)) s += u.slant ? 1 : 0.5;
    if (part) s += 1.6;
    if (known) s += 1.3;
    s += l.air > Math.max(airy * 1.6, airy + 2.5) ? 0.6 : l.up && l.air < airy * 1.15 + 0.5 ? -0.7 : 0;
    if (last.dn && last.dn.air > Math.max(airy * 1.3, airy + 1.5)) s += 0.15;
    const mid = Math.abs((l.x0 + l.x1) / 2 - u.p.wide / 2) < 6;
    s += edge(l) || mid ? 0.2 : num || part || known ? 0 : -0.8;
    if (/^\p{Ll}/u.test(t)) s -= 1.4;
    if (/[,;]$/.test(t)) s -= 1.2; else if (/\.$/.test(t) && t.length > 40) s -= 1.2;
    if (t.length > 110) s -= 1;
    if (u.lines.length > 3) s -= 1;
    if (/^[\d\s.,%±×<>=()/–-]+\p{L}{0,4}$/u.test(t)) s -= 2; // values
    if ((t.match(/\d/g) || []).length > t.length * 0.3 && !num) s -= 1;
    const half = u.p.wide / 2, beside = l.side.filter(m => !u.lines.includes(m) && !(u.p.two && (l.x1 < half + 10 ? m.x0 > half - 10 : l.x0 > half - 10 && m.x1 < half + 10))); // in the same column: a table, a figure
    const twins = beside.length === 1 && ratio > 1.25 && Math.abs(beside[0].size - l.size) < 1 && Math.abs(beside[0].x0 - l.x0) > u.p.wide * 0.3; // two slides on one page
    if (beside.length && !twins) s -= (num && !beside.some(m => m.x0 > l.x1)) || known ? 0.8 : 2;
    if (last.dn && (last.dn.t.match(/[\d%]/g) || []).length > last.dn.t.length * 0.45) s -= 1.2; // over a table
    if (num && !u.bold && !u.caps && !u.slant && !larger(l)) s -= 0.45; // looks like the text around it
    if (!last.dn && !u.p.scan && u.p.i < count - 1 && l.y > u.p.high * 0.85 && !num) s -= 0.6; // nothing follows it
    if (s < 1.35) continue;
    out.push({ ...u, s, num: num?.[1].replace(/\.0$/, ""), part, known });
  }

  // Headings of one kind look the same. What occurs only once and is not sure of itself goes.
  const kinds = [];
  for (const u of [...out].sort((a, b) => b.size - a.size)) {
    const k = kinds.find(q => Math.abs(q.size - u.size) <= q.size * tol + 0.15 && q.bold === u.bold && q.caps === u.caps && q.slant === u.slant);
    if (k) k.list.push(u); else kinds.push({ size: u.size, bold: u.bold, caps: u.caps, slant: u.slant, list: [u] });
  }
  // Above the abstract or the first numbered heading stand the title and the authors: those looks do not come back later
  const start = out.find(u => u.p.i < 2 && (u.known || (u.num && +u.num.split(".")[0] < 2))), before = u => !u.num && !u.known && !u.part && (u.p.i < start.p.i || (u.p === start.p && u.l.y < start.l.y));
  if (start && count > 1) for (const k of kinds) if (!k.list.some(u => !before(u) && !u.known)) k.list = k.list.filter(u => !before(u));
  let good = kinds.filter(k => k.list.length).filter(k => k.list.length > 1 && k.list.reduce((n, u) => n + u.s, 0) / k.list.length > 1.6 || k.list.some(u => u.s > 2.4 || u.num || u.known || u.part));
  // The title of the whole document is on its first page and there is only one of its kind
  if (good.length > 1 && count > 1 && good[0].list.length === 1 && good[0].list[0].p.i === 0 && !good[0].list[0].num && !good[0].list[0].known && good.slice(1).reduce((n, k) => n + k.list.length, 0) > 2) good = good.slice(1);
  if (count > 3) good = good.filter(k => k.list.some(u => u.p.i > 0 || u.num || u.known)); // decoration of the cover
  good.sort((a, b) => (Math.abs(b.size - a.size) > 0.3 ? b.size - a.size : b.caps - a.caps || b.bold - a.bold || a.slant - b.slant));

  // Depth: the numbers know it best, then the looks
  const nums = good.flatMap(k => k.list).filter(u => u.num), deep = u => u.num.split(".").length - 1, byNumber = nums.length >= 4 && nums.length >= good.reduce((n, k) => n + k.list.length, 0) * 0.3;
  for (const [i, k] of good.entries()) { const own = k.list.filter(u => u.num); k.d = i; k.own = byNumber && own.length >= k.list.length * 0.4 ? median(own.map(deep)) : -1; }
  for (const k of good) k.list = k.list.filter(u => !/^(?:table of )?contents$|^สารบัญ(?:ตาราง|ภาพ|รูป)?$/i.test(u.t));
  if (byNumber) {
    const above = good.findIndex(k => k.own >= 0), plus = above > 0 && good.slice(0, above).reduce((n, k) => n + k.list.length, 0) > 1 ? 1 : 0;
    for (const [i, k] of good.entries()) {
      if (k.own >= 0) k.d = k.own + plus;
      else if (i < above) k.d = 0;
      else { const twin = good.slice(0, i).reverse().find(q => q.own >= 0); k.d = (twin ? twin.d : 0) + (twin && Math.abs(twin.size - k.size) < 0.3 && twin.bold === k.bold ? 0 : 1); }
    }
    for (const k of good) for (const u of k.list) u.d = u.num ? deep(u) + plus : u.known && k.own >= 0 ? plus : u.part ? 0 : k.d;
  } else for (const k of good) for (const u of k.list) u.d = u.part && !k.list.every(x => x.part) ? 0 : k.d;

  // Several slides on every page: headings stand side by side, and the pages are read row by row
  const every = good.flatMap(k => k.list), pairs = every.filter(u => every.some(v => v !== u && v.p === u.p && Math.abs(v.l.y - u.l.y) < 3 && Math.abs(v.l.x0 - u.l.x0) > u.p.wide * 0.25)).length, grid = pairs > 3 && pairs > every.length * 0.4;
  for (const p of pages) p.grid = grid;
  let list = good.flatMap(k => k.list).sort((a, b) => a.p.i - b.p.i || order(a, b));
  list = list.filter((u, i) => !(i && list[i - 1].t === u.t && u.p.i - list[i - 1].p.i < 2)); // "(continued)"
  const most = Math.max(70, count * 5);
  for (let d = 9; d > 0 && list.length > most; d--) if (list.some(u => u.d < d)) list = list.filter(u => u.d < d);
  const kept = [...new Set(list.map(u => u.d))].sort((a, b) => a - b);
  for (const u of list) u.d = Math.min(4, kept.indexOf(u.d));
  return list.length > 1 ? level(list) : list.length && list[0].s > 2.4 ? level(list) : [];
}
// In two columns the left one comes first
function order(a, b) {
  const mid = a.p.wide / 2, half = u => (u.l.x1 < mid + 8 ? 0 : u.l.x0 > mid - 8 ? 1 : -1), x = half(a), y = half(b), split = a.p.lines.filter(l => l.x0 > mid - 8 && l.n > 14).length > 4;
  if (split && !a.p.grid && x >= 0 && y >= 0 && x !== y) return x - y;
  return Math.abs(a.l.y - b.l.y) > (a.p.grid ? a.p.high * 0.09 : 3) ? a.l.y - b.l.y : a.l.x0 - b.l.x0;
}
const startsNew = t => NUMBER.test(digits(t)) || PART.test(t) || LETTERED.test(t) || COMMON.test(t);
const caps = t => letters(t) > 3 && !/\p{Ll}/u.test(t) && /\p{Lu}{2}/u.test(t);
// Text without places (recognized by Google Drive): only what names itself as a heading
function numberedOnly(pages) {
  const out = [];
  for (const p of pages) for (const l of p.lines) {
    const t = l.t, num = NUMBER.exec(digits(t));
    if (t.length > 90 || /[,;.]$/.test(t) || CAPTION.test(t) || letters(t) < 3) continue;
    if (PART.test(t) || COMMON.test(t.replace(NUMBER, "")) || (num && /^[\p{Lu}\p{Lo}]/u.test(t.slice(num[0].length)) && +num[1].split(".")[0] < 40 && num[1].includes("."))) out.push({ d: num ? num[1].split(".").length - 1 : 0, l, p, t });
  }
  return out.length > 1 ? level(out) : [];
}
