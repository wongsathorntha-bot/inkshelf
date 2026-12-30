// Typed text as real text in a PDF: sharp at any size, to be searched and copied in every program.
// The lines were measured when they were typed. Here HarfBuzz turns their letters into glyphs, as the browser did (Thai vowels and tone
// marks have to be put in their places), and the glyphs that are used go into the PDF with their fonts.
import { FACES, FIRST } from "./type.js";
import { FILES } from "./typefaces.js";
import { painted } from "./rich.js";
import { inflate } from "./util.js";

const TYPE = new URL("../vendor/type/", import.meta.url).href;
const n2 = v => Math.round(v * 100) / 100, n4 = v => Math.round(v * 1e4) / 1e4;
const rgb = hex => [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) / 255 * 1000) / 1000).join(" ");
const hex4 = n => n.toString(16).padStart(4, "0"), utf16 = t => { let s = ""; for (let i = 0; i < t.length; i++) s += hex4(t.charCodeAt(i)); return s; };
const isThai = c => c >= 0x0e00 && c <= 0x0e7f;

// ---------- font files ----------
let shaping = null;
const shaper = () => (shaping ||= import("../vendor/shape.js").catch(e => { shaping = null; throw e; }));
const opened = new Map(); // file name -> the font, read once
async function open(file) {
  if (!opened.has(file)) opened.set(file, load(file).catch(e => { opened.delete(file); throw e; }));
  return opened.get(file);
}
async function load(file) {
  const [hb, res] = await Promise.all([shaper(), fetch(`${TYPE}${file}.woff`)]);
  if (!res.ok) throw new Error(`The font ${file} could not be loaded.`);
  const u8 = new Uint8Array(await res.arrayBuffer()), dv = new DataView(u8.buffer), tables = new Map();
  for (let i = 0, n = dv.getUint16(12); i < n; i++) {
    const p = 44 + i * 20, tag = String.fromCharCode(...u8.subarray(p, p + 4)), at = dv.getUint32(p + 4), packed = dv.getUint32(p + 8), size = dv.getUint32(p + 12), data = u8.slice(at, at + packed);
    tables.set(tag, packed < size ? await inflate(data) : data);
  }
  const view = t => { const d = tables.get(t); return new DataView(d.buffer, d.byteOffset, d.byteLength); }, head = view("head"), units = head.getUint16(18), count = view("maxp").getUint16(4), metrics = view("hhea").getUint16(34), hmtx = view("hmtx"), long = head.getInt16(50), loca = view("loca");
  const face = new hb.Face(new hb.Blob(sfnt(tables).buffer)), font = new hb.Font(face);
  return {
    hb, font, tables, units, count, names: letters(view("cmap")),
    width: g => hmtx.getUint16(4 * Math.min(g, metrics - 1)) / units * 1000,
    glyph: g => (long ? [loca.getUint32(4 * g), loca.getUint32(4 * g + 4)] : [2 * loca.getUint16(2 * g), 2 * loca.getUint16(2 * g + 2)]),
  };
}
function letters(dv) { // glyph -> its letter
  const out = new Map();
  for (let i = 0, n = dv.getUint16(2); i < n; i++) {
    const at = dv.getUint32(8 + i * 8), kind = dv.getUint16(at);
    if (kind === 12) for (let k = 0, m = dv.getUint32(at + 12); k < m; k++) { const p = at + 16 + k * 12, a = dv.getUint32(p), b = dv.getUint32(p + 4), g = dv.getUint32(p + 8); for (let c = a; c <= b; c++) if (!out.has(g + c - a)) out.set(g + c - a, c); }
    if (kind !== 4) continue;
    const m = dv.getUint16(at + 6) / 2, ends = at + 14, starts = ends + 2 * m + 2, deltas = starts + 2 * m, offs = deltas + 2 * m;
    for (let k = 0; k < m; k++) for (let c = dv.getUint16(starts + 2 * k), e = dv.getUint16(ends + 2 * k); c <= e && c < 0xffff; c++) {
      const o = dv.getUint16(offs + 2 * k), g = o ? dv.getUint16(offs + 2 * k + o + 2 * (c - dv.getUint16(starts + 2 * k))) : c;
      const id = o && !g ? 0 : (g + dv.getUint16(deltas + 2 * k)) & 0xffff;
      if (id && !out.has(id)) out.set(id, c);
    }
  }
  return out;
}
// Tables -> a TrueType font file
function sfnt(tables) {
  const list = [...tables].sort(([a], [b]) => (a < b ? -1 : 1)), n = list.length, pow = 2 ** Math.floor(Math.log2(n)), pad = v => (v + 3) & ~3;
  const out = new Uint8Array(list.reduce((s, [, d]) => s + pad(d.length), 12 + 16 * n)), dv = new DataView(out.buffer), sum = (a, b) => { let s = 0; for (let i = a; i < b; i += 4) s = (s + dv.getUint32(i)) >>> 0; return s; };
  dv.setUint32(0, 0x10000); dv.setUint16(4, n); dv.setUint16(6, pow * 16); dv.setUint16(8, Math.log2(pow)); dv.setUint16(10, n * 16 - pow * 16);
  let at = 12 + 16 * n, head = 0;
  list.forEach(([tag, d], i) => {
    const p = 12 + 16 * i;
    out.set(d, at);
    if (tag === "head") { head = at; dv.setUint32(at + 8, 0); }
    for (let k = 0; k < 4; k++) out[p + k] = tag.charCodeAt(k);
    dv.setUint32(p + 4, sum(at, at + pad(d.length))); dv.setUint32(p + 8, at); dv.setUint32(p + 12, d.length);
    at += pad(d.length);
  });
  if (head) dv.setUint32(head + 8, (0xb1b0afba - sum(0, out.length)) >>> 0);
  return out;
}
function subset({ tables, glyph, count }, used) { // only the shapes of these glyphs. They keep their numbers
  const glyf = tables.get("glyf"), dv = new DataView(glyf.buffer, glyf.byteOffset, glyf.byteLength), want = new Set([0, ...used]);
  for (const g of want) { // a letter with an accent is made of two others
    const [a, b] = glyph(g);
    if (b - a < 10 || dv.getInt16(a) >= 0) continue;
    for (let p = a + 10, more = true; more; ) { const flags = dv.getUint16(p); want.add(dv.getUint16(p + 2)); p += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 64 ? 4 : flags & 128 ? 8 : 0); more = !!(flags & 32); }
  }
  const pad = v => (v + 3) & ~3, all = [...want].sort((a, b) => a - b), size = all.reduce((s, g) => { const [a, b] = glyph(g); return s + pad(b - a); }, 0), shapes = new Uint8Array(size), loca = new DataView(new ArrayBuffer(4 * (count + 1)));
  let at = 0;
  for (let g = 0; g < count; g++) { loca.setUint32(4 * g, at); if (want.has(g)) { const [a, b] = glyph(g); shapes.set(glyf.subarray(a, b), at); at += pad(b - a); } }
  loca.setUint32(4 * count, at);
  const head = tables.get("head").slice();
  new DataView(head.buffer).setInt16(50, 1);
  const out = new Map([["glyf", shapes], ["loca", new Uint8Array(loca.buffer)], ["head", head]]);
  for (const t of ["hhea", "hmtx", "maxp", "cvt ", "fpgm", "prep"]) if (tables.has(t)) out.set(t, tables.get(t));
  return sfnt(out);
}

// ---------- the text of one PDF ----------
const filesOf = st => { const f = FACES[st[0]] || FACES[FIRST]; return f.faces[`${st[3].includes("b") ? 700 : 400}${st[3].includes("i") ? "i" : ""}`]; };
const fileFor = (faces, c) => (faces.slice(1).find(([, ranges]) => ranges.some(([a, b]) => c >= a && c <= b)) || faces[0])[0];
export class PdfType {
  #fonts = new Map(); // file -> { ..., used: Map glyph -> letters }
  // Loads what these text objects need. Afterwards everything goes without waiting
  async prepare(objs) {
    const want = new Set();
    for (const o of objs) for (const r of o.rl) for (const ch of r[4]) want.add(fileFor(filesOf(o.st[r[3]]), ch.codePointAt(0)));
    await Promise.all([...want].map(async f => { if (!this.#fonts.has(f)) this.#fonts.set(f, { ...(await open(f)), used: new Map() }); }));
  }
  // What draws a text object. The origin is its top left corner, y goes up. use(name, key) puts a font into the resources of the page.
  ops(o, use) {
    const { back, text, line } = painted(o), box = ([x, y, w, ht, c]) => `${rgb(c)} rg ${n2(x)} ${n2(-y - ht)} ${n2(w)} ${n2(ht)} re f\n`;
    let out = back.map(box).join(""), ink = "";
    for (const [x, y, t, st, w] of text) {
      const parts = this.#parts(t, st), all = parts.reduce((s, p) => s + p.wide, 0) * st[1] / 1000, k = w > 0 && all > 0 ? w / all : 1; // the browser and HarfBuzz agree, up to a rounding
      let at = x;
      out += "BT\n";
      if (ink !== st[2]) out += `${rgb((ink = st[2]))} rg\n`;
      if (Math.abs(k - 1) > 2e-4) out += `${n4(k * 100)} Tz\n`;
      for (const p of parts) {
        const thai = isThai(p.text.codePointAt(0)), body = `/${use(p.file)} ${n4(st[1])} Tf 1 0 0 1 ${n2(at)} ${n2(-y)} Tm ${p.show}\n`;
        out += thai ? `/Span <</ActualText <feff${utf16(p.text)}>>> BDC\n${body}EMC\n` : body;
        at += p.wide * st[1] / 1000 * k;
      }
      if (Math.abs(k - 1) > 2e-4) out += "100 Tz\n";
      out += "ET\n";
    }
    return out + line.map(box).join("");
  }
  #parts(t, st) { // pieces of one font and one script: [{ file, text, wide, show }], wide in thousandths of the font size
    const faces = filesOf(st), out = [];
    let cur = null;
    for (const ch of t) {
      const c = ch.codePointAt(0), file = fileFor(faces, c), thai = isThai(c);
      if (!cur || cur.file !== file || cur.thai !== thai) out.push((cur = { file, text: "", thai }));
      cur.text += ch;
    }
    return out.map(p => ({ ...p, ...this.#shape(this.#fonts.get(p.file), p.text, st[1]) }));
  }
  #shape(f, t, fs) {
    const buf = new f.hb.Buffer();
    buf.addText(t);
    buf.guessSegmentProperties();
    f.hb.shape(f.font, buf);
    const infos = buf.getGlyphInfos(), pos = buf.getGlyphPositions(), k = 1000 / f.units, starts = [...new Set(infos.map(g => g.cluster))].sort((a, b) => a - b);
    let show = "", list = "", glyphs = "", want = 0, now = 0, rise = 0;
    const flush = () => { if (glyphs) list += `<${glyphs}>`; glyphs = ""; }, end = () => { flush(); if (list) show += `[${list}] TJ `; list = ""; };
    infos.forEach((g, i) => {
      const id = g.codepoint, p = pos[i], x = want + p.xOffset * k, y = p.yOffset * k;
      if (!f.used.has(id)) { // what is copied out of the PDF for this glyph
        const a = g.cluster, b = starts.find(s => s > a) ?? t.length, mine = infos.filter(q => q.cluster === a), own = f.names.get(id), word = t.slice(a, b);
        f.used.set(id, mine.length === 1 ? word : own ? String.fromCodePoint(own) : [...word][mine.indexOf(g)] || "");
      }
      if (Math.abs(y - rise) > 0.5) { end(); rise = y; show += `${n2(rise * fs / 1000)} Ts `; }
      if (Math.abs(x - now) > 0.4) { flush(); list += n2(now - x); now = x; }
      glyphs += hex4(id);
      now += f.width(id);
      want += p.xAdvance * k;
    });
    end();
    if (rise) show += "0 Ts";
    return { wide: want, show: show.trim() };
  }
  // The fonts, for the resources: { key: font }, see tail() in pdfdoc.js
  get shared() {
    const out = {};
    for (const [file, f] of this.#fonts) if (f.used.size) out[keyOf(file)] = fontObject(file, f);
    return out;
  }
}
export const keyOf = file => `type:${file}`;

function fontObject(file, f) {
  const m = FILES[file], ids = [...f.used.keys()].sort((a, b) => a - b), data = subset(f, ids), tag = [...file].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0) + ids.length) >>> 0, 7), name = `${Array.from({ length: 6 }, (_, i) => String.fromCharCode(65 + Math.floor(tag / 26 ** i) % 26)).join("")}+${m.ps}`;
  const widths = [], uni = ids.filter(g => f.used.get(g));
  for (let i = 0; i < ids.length; ) { let j = i; while (j + 1 < ids.length && ids[j + 1] === ids[j] + 1) j++; widths.push(ids[i], ids.slice(i, j + 1).map(g => n2(f.width(g)))); i = j + 1; }
  let map = "";
  for (let i = 0; i < uni.length; i += 100) { const part = uni.slice(i, i + 100); map += `${part.length} beginbfchar\n${part.map(g => `<${hex4(g)}> <${utf16(f.used.get(g))}>`).join("\n")}\nendbfchar\n`; }
  return { i: {
    Type: { n: "Font" }, Subtype: { n: "Type0" }, BaseFont: { n: name }, Encoding: { n: "Identity-H" },
    DescendantFonts: [{ i: {
      Type: { n: "Font" }, Subtype: { n: "CIDFontType2" }, BaseFont: { n: name }, CIDToGIDMap: { n: "Identity" }, DW: 1000, W: widths, CIDSystemInfo: { d: { Registry: "Adobe", Ordering: "Identity", Supplement: 0 } },
      FontDescriptor: { i: { Type: { n: "FontDescriptor" }, FontName: { n: name }, Flags: 4 + (m.fixed ? 1 : 0) + (m.angle ? 64 : 0), FontBBox: m.box, Ascent: m.asc, Descent: -m.desc, CapHeight: m.cap, ItalicAngle: m.angle, StemV: /700/.test(file) ? 140 : 80, FontFile2: { s: data, d: { Length1: data.length } } } },
    } }],
    ToUnicode: { s: `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${map}endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n` },
  } };
}
