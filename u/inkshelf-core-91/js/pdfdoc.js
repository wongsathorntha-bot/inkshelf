// Opening PDFs with PDF.js, and writing annotations back into them.
//
// The original PDF is never rewritten. Our additions are appended after its last byte, followed by a note that says
// where the original ended - so the app can always get the untouched original back, and always edits from there.
import * as pdfjs from "../vendor/pdfjs/pdf.min.mjs";
import { b64encode, b64decode, deflate, inflate, hash, sleep, clamp, isWebKit } from "./util.js";
import { heal } from "./stroke.js";
import { paint, pdfPath, bounds, textHeight, boxHeight, boxPoint, simplify, stacked, NOTE_FONT, LINE, BASE } from "./objects.js";
import { paperPdf } from "./paper.js";
import { structureChanged } from "./model.js";
import { readAll } from "./files.js";
import { canvasRich } from "./rich.js";
import { headings, among } from "./flow.js";
import { settle, pagesMark, textMark } from "./settle.js";
import { ready } from "./type.js";

const VENDOR = new URL("../vendor/pdfjs/", import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = VENDOR + "pdf.worker.min.mjs";
pdfjs.GlobalWorkerOptions.rendererSrc = VENDOR + "pdf.renderer.min.mjs";
export const { AnnotationMode, RenderingCancelledException } = pdfjs;

// ---------- packed fonts, character maps and image decoders ----------
const packs = {};
async function fromPack(name, file) {
  packs[name] ||= fetch(VENDOR + name).then(r => { if (!r.ok) throw new Error(name); return r.arrayBuffer(); }).then(buf => {
    const n = new DataView(buf).getUint32(0, true);
    return { buf, base: 4 + n, index: JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))) };
  });
  packs[name].catch(() => delete packs[name]);
  const { buf, base, index } = await packs[name];
  if (!index[file]) throw new Error(`missing ${file}`);
  return new Uint8Array(buf.slice(base + index[file][0], base + index[file][0] + index[file][1]));
}
class PackedData { fetch({ kind, filename }) { return fromPack(kind === "cMapUrl" ? "cmaps.pack" : "fonts.pack", filename); } }

class Pieces extends pdfjs.PDFDataRangeTransport { // reads only the needed parts of big files
  constructor(src, onlost) { super(src.size, null, false); this.src = src; this.onlost = onlost; }
  async requestDataRange(a, b) {
    for (let i = 0; i < 3 && !this.over; i++) try {
      const u8 = await this.src.read(a, b);
      if (!this.over) this.onDataRange(a, u8);
      return;
    } catch (e) { console.warn("reading the PDF", e); await sleep(300 * (i + 1)); }
    if (!this.over) this.onlost?.();
  }
  abort() { this.over = true; }
}

// ---------- the note at the end of a file we wrote ----------
const MARK = /%InkShelf 1 base=(\d+) id=(\w+) fp=(\w*) ocr=(\d+) data=(\d+)\nstartxref\n\d+\n%%EOF\s*$/;
export function readMarker(u8) {
  const m = MARK.exec(new TextDecoder("latin1").decode(u8.subarray(-1200)));
  return m && { base: +m[1], id: m[2], fp: m[3], ocr: +m[4], data: +m[5], back: m[0].length };
}
export async function baseId(src) {
  const latin = new TextDecoder("latin1"), n = Math.min(32768, src.size);
  return hash(src.size + ":" + latin.decode(await src.read(0, n)) + latin.decode(await src.read(src.size - n, src.size)));
}
// Where the original PDF ends in this file (size), and the annotations we stored behind it.
// id is empty when the file was not written by InkShelf: then the whole file is the original, see baseId.
export async function split(src) {
  const m = readMarker(await src.read(Math.max(0, src.size - 1200), src.size));
  if (!m || m.base >= src.size) return { size: src.size, id: "", fp: "", ocr: 0, model: null };
  let model = null;
  if (m.data) {
    try {
      const lines = new TextDecoder("latin1").decode(await src.read(src.size - m.back - m.data, src.size - m.back));
      model = JSON.parse(new TextDecoder().decode(await inflate(b64decode(lines.replace(/%InkShelf-data |\n/g, "")))));
    } catch (e) { console.warn("embedded annotations could not be read", e); }
  }
  return { size: m.base, id: m.id, fp: m.fp, ocr: m.ocr, model };
}

// ---------- an open PDF ----------
// lean: only a page or two are needed, so nothing more than that is read
export async function openPdf(src, { password, askPassword, onlost, lean, signal } = {}) {
  if (!lean && !new TextDecoder("latin1").decode(await src.read(0, Math.min(1024, src.size))).includes("%PDF-")) throw new Error("This file is not a PDF.");
  const big = src.size > 8e6 || !!src.far;
  const task = pdfjs.getDocument({
    ...(big ? { range: new Pieces(src, onlost), rangeChunkSize: lean ? 1 << 16 : 1 << 19, disableAutoFetch: true, disableStream: true } : { data: await readAll(src) }),
    // Drawing pages in a second thread is new in PDF.js and untested in Safari: there the proven way is used
    disableWorkerRendering: isWebKit,
    password, BinaryDataFactory: PackedData, useWorkerFetch: false, cMapUrl: "x/", standardFontDataUrl: "x/", wasmUrl: VENDOR, cMapPacked: true, verbosity: 0,
  });
  signal?.addEventListener("abort", () => task.destroy(), { once: true });
  let locked = false;
  task.onPassword = (give, reason) => {
    locked = true;
    if (!askPassword) return task.destroy();
    askPassword(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD).then(p => (p === null ? task.destroy() : give(p)));
  };
  try {
    return new PdfDoc(await task.promise, task);
  } catch (e) {
    task.destroy();
    if (locked) throw Object.assign(new Error("This PDF is locked with a password."), { needsPassword: true });
    if (e.name === "InvalidPDFException") throw new Error("This PDF is damaged and cannot be opened.");
    throw e;
  }
}

const NAME = "InkShelf:"; // our annotations in a PDF are called like this, and their id
export class PdfDoc {
  #pages = new Map();
  #twins = new Map();
  #ours = null;       // is the annotation with this name on this page one of ours?
  hidden = new Map(); // page index -> ids of our own annotations that another program has made part of the file
  constructor(pdf, task) { this.pdf = pdf; this.task = task; this.count = pdf.numPages; }
  page(i) {
    let p = this.#pages.get(i);
    if (!p) this.#pages.set(i, (p = this.pdf.getPage(i + 1).then(async page => { await this.#hide(i); return page; })));
    return p;
  }
  twins(i) { // the annotations with our names on a page: [{ id, name }]
    let t = this.#twins.get(i);
    if (!t) this.#twins.set(i, (t = this.pdf.getPage(i + 1).then(p => p.getAnnotations()).then(all => all.filter(a => a.nm?.startsWith(NAME)).map(a => ({ id: a.id, name: a.nm.slice(NAME.length) })))));
    return t;
  }
  async tags(i) { return (await (await this.pdf.getPage(i + 1)).getTextContent({ includeMarkedContent: true })).items.map(x => x.tag).filter(Boolean); } // the marked parts of a page
  async #hide(i) {
    if (!this.#ours) return;
    const ids = (await this.twins(i)).filter(t => this.#ours(t.name, i)).map(t => t.id);
    if (!ids.length) return;
    this.hidden.set(i, ids);
    for (const id of ids) this.pdf.annotationStorage.setValue(id, { noView: true, noPrint: true });
  }
  // What the PDF says about itself. Dates in milliseconds, 0 when it has none
  async about() {
    const { info = {} } = await this.pdf.getMetadata(), say = k => (typeof info[k] === "string" ? info[k].trim() : ""), at = k => { const ours = /^D:(1\d{12})$/.exec(info[k] || "")?.[1], t = ours ? +ours : pdfjs.PDFDateString.toDateObject(info[k])?.getTime() || 0; return t > 6e11 ? t : 0; }; // ours: how notebooks were dated up to version 2.8. Nothing is older than PDF itself
    return { title: say("Title"), author: say("Author"), subject: say("Subject"), keywords: say("Keywords"), creator: say("Creator"), producer: say("Producer"), version: say("PDFFormatVersion"), created: at("CreationDate"), changed: at("ModDate"), guarded: !!info.EncryptFilterName };
  }
  // Size and coordinates of a page: w,h in points before rotation
  async info(i) {
    const p = await this.page(i), [x0, y0, x1, y1] = p.view, u = p.userUnit || 1;
    return { w: (x1 - x0) * u, h: (y1 - y0) * u, rot: p.rotate, view: p.view, unit: u };
  }
  // Where a link inside the PDF leads: { src: page, y: points from its top }
  async place(dest) {
    const d = typeof dest === "string" ? await this.pdf.getDestination(dest) : dest;
    if (!d) return null;
    const src = typeof d[0] === "number" ? d[0] : await this.pdf.getPageIndex(d[0]), i = await this.info(src), top = d[1]?.name === "XYZ" ? d[3] : d[1]?.name === "FitH" ? d[2] : null;
    return { src, y: typeof top === "number" ? clamp((i.view[3] - top) * i.unit, 0, i.h) : 0 };
  }
  async hasPictures(i) {
    const { OPS } = pdfjs, { fnArray } = await (await this.page(i)).getOperatorList(), kinds = [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObjectGroup, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat, OPS.paintSolidColorImageMask];
    return fnArray.some(f => kinds.includes(f));
  }
  render(page, canvas, viewport, transform) {
    return page.render({ canvas, viewport, transform, annotationMode: this.hidden.size ? AnnotationMode.ENABLE_STORAGE : AnnotationMode.ENABLE });
  }
  // Another program has saved the PDF: what we wrote is part of the file now. Our own editable copy of ink and text boxes wins:
  // its twin in the file is not shown, and dropped on the next save. For everything else see settle.js.
  // Afterwards the annotations say of which file that is true (base), so that every device looks for these twins: see know()
  async adopt(model, id) {
    const { changes, ours } = await settle(model, this);
    if (changes.length) { model.apply(changes, { undo: false }); model.forgetUndo(); }
    this.know(model);
    await this.hideAll();
    if ((ours || this.hidden.size) && model.get("base")?.b !== id) model.apply([{ id: "base", to: { k: "base", b: id } }], { undo: false });
  }
  know(model) { this.#ours = (name, i) => { const o = model.objs.get(name); return !!o && (!!o.gone || o.p === `b${i}`); }; } // what was erased here stays hidden
  async hideAll() { for (let i = 0; i < this.count; i++) await this.#hide(i); }
  close() { this.#pages.clear(); this.#twins.clear(); return this.task.destroy().catch(() => {}); }
  async release(i) { // drop the decoded pictures of a page that has left the screen. The next visit reads them again
    const p = this.#pages.get(i);
    if (!p) return;
    try { (await p).cleanup?.(); } catch { /* already closed */ }
  }

  // The bytes to append to the original (a source) so that every PDF program shows the annotations.
  async tail({ base, id, model, list, ocr, asset, name }) {
    const job = { size: base.size, last: (await base.read(base.size - 1, base.size))[0], filename: name || "", edits: [], pages: null, shared: { ocrFont: OCR_FONT } };
    const type = await typeFor(list.flatMap(p => model.onPage(p.key)).filter(o => o.rl));
    if (structureChanged(list, this.count)) {
      job.pages = [];
      for (const p of list) {
        if (p.src < 0) job.pages.push({ src: -1, w: p.w, h: p.h, content: paperPdf(p.tpl, p.w, p.h, p.pc) || "\n" });
        else { const { rot } = await this.info(p.src); job.pages.push({ src: p.src, ...(p.turn && { rotate: (rot + p.turn) % 360 }) }); }
      }
    }
    for (let out = 0; out < list.length; out++) {
      const p = list[out], objs = model.onPage(p.key), scan = p.src >= 0 ? ocr?.[p.src] : null, drop = p.src >= 0 ? this.hidden.get(p.src) : null;
      if (!objs.length && !scan?.lines?.length && !drop) continue;
      let map = (x, y) => [x, p.h - y], k = 1, info = null;
      if (p.src >= 0) { info = await this.info(p.src); const [vx, , , vy] = info.view, u = info.unit; map = (x, y) => [vx + x / u, vy - y / u]; k = 1 / u; }
      const annots = [], over = { ops: "", res: {} }, use = (kind, name, v) => { (over.res[kind] ||= {})[name] = v; };
      for (const o of stacked(objs)) {
        if (o.fx) { await placed(o, map, asset, over, use); continue; }
        if (o.fl) { await written(o, map, type, over, use); continue; }
        const spec = await annotation(o, map, k, asset, type);
        if (spec) annots.push(spec);
      }
      if (scan?.lines?.length) { over.ops += ocrOps(scan, info, map, k); use("Font", "InkShelfOCR", { o: "ocrFont" }); }
      job.edits.push({ out, annots, drop, over: over.ops ? over : null });
    }
    if (job.pages) { // in which state the pages are, for the day another program saves this file
      const note = pagesMark(model, this.count);
      for (const out of [0, 1].slice(0, list.length)) { // on two pages: one of them may be removed there
        let e = job.edits.find(x => x.out === out);
        if (!e) job.edits.push((e = { out, annots: [], drop: null, over: null }));
        e.over = { ops: note + (e.over?.ops || ""), res: e.over?.res || {} };
      }
    }
    if (type) Object.assign(job.shared, type.shared);
    const toc = model.get("toc"), typed = headings(model, list), at = new Map(list.map((p, i) => [p.key, i]));
    if (toc || (typed.length && !(await this.pdf.getOutline().catch(() => null))?.length)) { // contents made here, for every program that shows contents
      job.outline = [];
      for (const { e: [d, key, x, y, t] } of among(toc?.items || [], typed, list)) {
        const out = at.get(key), p = list[out];
        if (!p || !t) continue;
        let spot = [null, p.h - y]; // left as it is, and this height at the top
        if (p.src >= 0) { const { view: [vx, , , vy], unit: u, rot } = await this.info(p.src); spot = [(rot + p.turn) % 360 ? n2(vx + x / u) : null, vy - y / u]; }
        job.outline.push({ d, out, at: [spot[0], n2(spot[1])], t: utf16(t) });
      }
      if (!job.outline.length) job.outline = null;
    }
    if (!job.edits.length && !job.pages && !job.outline) return new Uint8Array(0);
    const bytes = await this.pdf._transport.messageHandler.sendWithPromise("InkShelfSave", job);
    return seal(bytes, base.size, id, model, Object.keys(ocr || {}).length);
  }
}

async function seal(bytes, baseSize, id, model, ocr) {
  const at = lastIndexOf(bytes, "startxref");
  const data = b64encode(await deflate(new TextEncoder().encode(JSON.stringify(model))));
  let lines = "";
  for (let i = 0; i < data.length; i += 200) lines += `%InkShelf-data ${data.slice(i, i + 200)}\n`;
  const lead = bytes[at - 1] === 10 ? "" : "\n";
  const note = new TextEncoder().encode(`${lead}${lines}%InkShelf 1 base=${baseSize} id=${id} fp=${model.fingerprint()} ocr=${ocr} data=${lines.length}\n`);
  const out = new Uint8Array(bytes.length + note.length);
  out.set(bytes.subarray(0, at));
  out.set(note, at);
  out.set(bytes.subarray(at), at + note.length);
  return out;
}
function lastIndexOf(u8, str) {
  outer: for (let i = u8.length - str.length; i >= 0; i--) { for (let k = 0; k < str.length; k++) if (u8[i + k] !== str.charCodeAt(k)) continue outer; return i; }
  throw new Error("The PDF could not be prepared for saving.");
}

// ---------- annotation objects -> PDF annotations ----------
const rgb = hex => [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) / 255 * 1000) / 1000);
const n2 = v => Math.round(v * 100) / 100;
const utf16 = t => { let s = "\xfe\xff"; for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); s += String.fromCharCode(c >> 8, c & 255); } return s; };
const date = t => { const d = new Date(t || Date.now()), p = v => String(v).padStart(2, "0"); return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`; };

// The matrix that puts a unit square (a PDF image) onto a part of an object's frame, whatever its orientation
function onto(o, map, [x, y, w, h] = [0, 0, o.wd, boxHeight(o)]) {
  const p0 = map(...boxPoint(o, x, y + h)), p1 = map(...boxPoint(o, x + w, y + h)), p2 = map(...boxPoint(o, x, y));
  return [p1[0] - p0[0], p1[1] - p0[1], p2[0] - p0[0], p2[1] - p0[1], p0[0], p0[1]].map(n2).join(" ");
}
const around = (o, map) => { const b = bounds(o), [ax, ay] = map(b[0], b[3]), [bx, by] = map(b[2], b[1]); return [ax, ay, bx, by].map(n2); };
const cutOut = r => `${r[0]} ${r[1]} ${n2(r[2] - r[0])} ${n2(r[3] - r[1])} re W n `;
async function photo(blob) { // a JPEG as a PDF image
  const size = await imageSize(blob);
  return { s: new Uint8Array(await blob.arrayBuffer()), d: { Type: { n: "XObject" }, Subtype: { n: "Image" }, Width: size.w, Height: size.h, ColorSpace: { n: "DeviceRGB" }, BitsPerComponent: 8, Filter: { n: "DCTDecode" } } };
}
// A picture that was merged with the page: drawn into the page itself, so no other program can move it either
async function placed(o, map, asset, over, use) {
  const blob = await asset?.(o.a);
  if (!blob) return;
  use("XObject", `Ink_${o.id}`, await photo(blob));
  if (o.bl) use("ExtGState", "InkMultiply", { d: { Type: { n: "ExtGState" }, BM: { n: "Multiply" } } });
  over.ops += `/InkShelf_${o.id} <<>> BDC\nq ${o.bl ? "/InkMultiply gs " : ""}${o.cr ? cutOut(around(o, map)) : ""}${onto(o, map, o.cr)} cm /Ink_${o.id} Do Q\nEMC\n`;
}

// ---------- text with formatting ----------
async function typeFor(objs) { // the fonts it needs. Without them (no internet, the first time) the text becomes a picture
  if (!objs.length) return null;
  try {
    const { PdfType } = await import("./pdftext.js"), type = new PdfType();
    await type.prepare(objs);
    return type;
  } catch (e) { console.warn("text as a picture", e); return null; }
}
const corner = (o, map) => { // puts the origin into the top left corner of a box, with one unit to the point and y going up
  const p = map(...boxPoint(o, 0, 0)), a = map(...boxPoint(o, 1, 0)), b = map(...boxPoint(o, 0, -1)), f = v => Math.round(v * 1e5) / 1e5;
  return [a[0] - p[0], a[1] - p[1], b[0] - p[0], b[1] - p[1], p[0], p[1]].map(f).join(" ");
};
const fontName = key => key.replace(/[^\w]/g, "_");
async function richOps(o, map, type, use) { // use(kind, name, value) puts something into the resources
  if (type) return `q ${corner(o, map)} cm\n${type.ops(o, file => { const key = `type:${file}`; use("Font", fontName(key), { o: key }); return fontName(key); })}Q\n`;
  const img = await rasterRich(o), size = { Type: { n: "XObject" }, Subtype: { n: "Image" }, Width: img.w, Height: img.h, BitsPerComponent: 8 }, name = `Ink_${o.id.replace(/\W/g, "_")}`;
  use("XObject", name, { s: img.rgb, d: { ...size, ColorSpace: { n: "DeviceRGB" }, SMask: { s: img.alpha, d: { ...size, ColorSpace: { n: "DeviceGray" } } } } });
  return `q ${onto(o, map)} cm /${name} Do Q\n`;
}
// The text of a page made for typing: a part of that page
async function written(o, map, type, over, use) { over.ops += `/InkShelf_${o.id} <<>> BDC\n${textMark(o)}${await richOps(o, map, type, use)}EMC\n`; }

async function annotation(o, map, k, asset, type) {
  const rect = around(o, map);
  const spec = { Type: { n: "Annot" }, Subtype: null, Rect: rect, NM: `InkShelf:${o.id}`, F: 4, M: date(o.u) };
  const form = (content, res = {}) => ({ d: { N: { s: content, d: { Type: { n: "XObject" }, Subtype: { n: "Form" }, BBox: rect, Resources: { d: res } } } } });
  if (o.c) spec.C = rgb(o.c);

  if (o.k === "text" && o.rl) {
    const res = {}, r = rect, bg = o.bg ? `q ${rgb(o.bg).join(" ")} rg ${n2(r[0])} ${n2(r[1])} ${n2(r[2] - r[0])} ${n2(r[3] - r[1])} re f Q\n` : "", ops = await richOps(o, map, type, (kind, name, v) => { (res[kind] ||= { d: {} }).d[name] = v; });
    return Object.assign(spec, { Subtype: { n: "FreeText" }, Contents: utf16(o.t), DA: `${rgb(o.c).join(" ")} rg /Helv ${n2(o.fs * k)} Tf`, C: o.bg ? rgb(o.bg) : [], BS: { d: { W: 0 } }, AP: form(bg + ops, res) });
  }
  if (o.k === "text") {
    const img = rasterText(o);
    const bg = o.bg ? `q ${rgb(o.bg).join(" ")} rg ${n2(rect[0])} ${n2(rect[1])} ${n2(rect[2] - rect[0])} ${n2(rect[3] - rect[1])} re f Q\n` : "";
    const px = { Type: { n: "XObject" }, Subtype: { n: "Image" }, Width: img.w, Height: img.h };
    return Object.assign(spec, {
      Subtype: { n: "FreeText" }, Contents: utf16(o.t), DA: `${rgb(o.c).join(" ")} rg /Helv ${n2(o.fs * k)} Tf`, C: o.bg ? rgb(o.bg) : [], BS: { d: { W: 0 } },
      AP: form(`${bg}q ${onto(o, map)} cm /T Do Q`, { XObject: { d: { T: { s: new Uint8Array(((img.w + 7) >> 3) * img.h), d: { ...px, BitsPerComponent: 1, ColorSpace: [{ n: "Indexed" }, { n: "DeviceRGB" }, 0, String.fromCharCode(...[1, 3, 5].map(i => parseInt(o.c.slice(i, i + 2), 16)))], SMask: { s: img.alpha, d: { ...px, BitsPerComponent: 8, ColorSpace: { n: "DeviceGray" } } } } } } } }),
    });
  }
  if (o.k === "img") {
    const blob = await asset?.(o.a);
    if (!blob) return null;
    return Object.assign(spec, {
      Subtype: { n: "Stamp" }, Name: { n: "Image" },
      AP: form(`q ${o.cr ? cutOut(rect) : ""}${onto(o, map, o.cr)} cm /I Do Q`, { XObject: { d: { I: await photo(blob) } } }),
    });
  }

  const p = paint(o);
  if (!p) return null;
  const path = pdfPath(p.path, map);
  let ops = "/G gs\n";
  if (p.stroke) ops += `${rgb(p.stroke).join(" ")} RG ${n2(p.width * k)} w ${p.cap === "round" ? 1 : 0} J 1 j\n`;
  if (p.fill && p.stroke) ops += `q /F gs ${rgb(p.fill).join(" ")} rg\n${path}f\nQ\n${path}S\n`;
  else if (p.fill) ops += `${rgb(p.fill).join(" ")} rg\n${path}f\n`;
  else ops += `${path}S\n`;
  const alpha = p.alpha ?? 1;
  const gs = { G: { d: { Type: { n: "ExtGState" }, ca: alpha, CA: alpha, BM: { n: p.blend ? "Multiply" : "Normal" } } } };
  if (p.fill && p.stroke) gs.F = { d: { Type: { n: "ExtGState" }, ca: p.fillAlpha ?? 1 } };
  spec.AP = form(ops, { ExtGState: { d: gs } });
  if (alpha < 1) spec.CA = alpha;
  if (p.width) spec.BS = { d: { W: n2(p.width * k) } };

  const pairs = (arr, st = 2) => { const out = []; for (let i = 0; i < arr.length; i += st) out.push(...map(arr[i], arr[i + 1]).map(n2)); return out; };
  if (o.k === "pen" || o.k === "hl") {
    const st = o.k === "pen" ? 3 : 2;
    spec.Subtype = { n: "Ink" };
    spec.InkList = [pairs(simplify(heal(o.pts, st, o.w), st, 0.3), st)];
    if (o.k === "hl") spec.IT = { n: "InkHighlight" };
  } else if (o.k === "mark") {
    spec.Subtype = { n: { hl: "Highlight", ul: "Underline", st: "StrikeOut" }[o.m] };
    spec.QuadPoints = o.q.flatMap(q => pairs([q[0], q[1], q[2], q[3], q[6], q[7], q[4], q[5]]));
    delete spec.BS;
  } else if (o.s === "line" || o.s === "arrow") {
    spec.Subtype = { n: "Line" };
    spec.L = pairs(o.pts);
    spec.LE = [{ n: "None" }, { n: o.s === "arrow" ? "OpenArrow" : "None" }];
  } else if (o.s === "rect" || o.s === "oval") spec.Subtype = { n: o.s === "rect" ? "Square" : "Circle" };
  else { spec.Subtype = { n: "Polygon" }; spec.Vertices = pairs(o.pts); }
  if (p.fill && p.stroke) spec.IC = rgb(p.fill);
  return spec;
}

// Text boxes are drawn by the browser (which knows how to stack Thai vowels and tone marks) at 288+ dpi.
export function rasterText(o) {
  const ht = textHeight(o), k = Math.min(5, 4000 / Math.max(o.wd, ht)), c = document.createElement("canvas");
  c.width = Math.max(1, Math.ceil(o.wd * k));
  c.height = Math.max(1, Math.ceil(ht * k));
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.setTransform(c.width / o.wd, 0, 0, c.height / ht, 0, 0);
  ctx.font = `${o.fs}px ${NOTE_FONT}`;
  (o.ln || o.t.split("\n")).forEach((line, i) => ctx.fillText(line, 0, o.fs * (BASE + i * LINE)));
  const px = ctx.getImageData(0, 0, c.width, c.height).data, alpha = new Uint8Array(c.width * c.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = px[i * 4 + 3];
  return { w: c.width, h: c.height, alpha };
}
async function rasterRich(o) {
  await ready(o.st);
  const ht = boxHeight(o), k = Math.min(4, 3600 / Math.max(o.wd, ht)), c = document.createElement("canvas"), w = (c.width = Math.max(1, Math.ceil(o.wd * k))), h = (c.height = Math.max(1, Math.ceil(ht * k))), ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.setTransform(w / o.wd, 0, 0, h / ht, 0, 0);
  canvasRich(ctx, o);
  const px = ctx.getImageData(0, 0, w, h).data, rgb = new Uint8Array(w * h * 3), alpha = new Uint8Array(w * h);
  for (let i = 0; i < alpha.length; i++) { alpha[i] = px[i * 4 + 3]; for (let j = 0; j < 3; j++) rgb[i * 3 + j] = px[i * 4 + j]; }
  c.width = c.height = 0;
  return { w, h, rgb, alpha };
}
export async function imageSize(blob) {
  const bmp = await createImageBitmap(blob);
  const r = { w: bmp.width, h: bmp.height };
  bmp.close();
  return r;
}

// ---------- recognized text, written invisibly over the scan so any PDF program can search and copy it ----------
export function ocrBack(rot, w, h) { // from the upright page back to unrotated page points
  return rot === 90 ? (x, y) => [y, h - x] : rot === 180 ? (x, y) => [w - x, h - y] : rot === 270 ? (x, y) => [w - y, x] : (x, y) => [x, y];
}
function ocrOps(scan, info, map, k) {
  const back = ocrBack(scan.rot || 0, info.w, info.h), { words, lines } = scan;
  let out = "BT 3 Tr\n";
  lines.forEach(([first, yl, yr, size], n) => {
    const end = n + 1 < lines.length ? lines[n + 1][0] : words.length, xl = words[first][0], xr = words[end - 1][2], base = x => yl + (yr - yl) * (x - xl) / (xr - xl || 1);
    for (let a = first; a < end; ) { // pieces without a space between them (Thai) become one piece of text
      let b = a;
      while (b + 1 < end && words[b][4] + words[b][5] === words[b + 1][4]) b++;
      const str = scan.t.slice(words[a][4], words[b][4] + words[b][5]), x0 = words[a][0], x1 = words[b][2], s = Math.max(1, size * k);
      const [ax, ay] = map(...back(x0, base(x0))), [bx, by] = map(...back(x1, base(x1))), len = Math.hypot(bx - ax, by - ay) || 1, c = (bx - ax) / len, sn = (by - ay) / len;
      let hex = "";
      for (const ch of [...str + (b + 1 < end ? " " : "")]) for (let j = 0; j < ch.length; j++) hex += ch.charCodeAt(j).toString(16).padStart(4, "0");
      out += `/InkShelfOCR ${n2(s)} Tf ${n2(len / (str.length * 0.5 * s) * 100)} Tz ${[c, sn, -sn, c].map(v => Math.round(v * 1e4) / 1e4).join(" ")} ${n2(ax)} ${n2(ay)} Tm <${hex}> Tj\n`;
      a = b + 1;
    }
  });
  return out + "ET\n";
}
// The invisible font is Tesseract's "GlyphLessFont" (Apache-2.0): one empty glyph, half an em wide, any character.
const GLYPHLESS = "AAEAAAAKAIAAAwAgT1MvMlbeyJQAAAEoAAAAYGNtYXAACgA0AAABkAAAAB5nbHlmFSJBJAAAAbgAAAAYaGVhZAt48WUAAACsAAAANmhoZWEMAgQCAAAA5AAAACRobXR4BAAAAAAAAYgAAAAIbG9jYQAMAAAAAAGwAAAABm1heHAABAAFAAABCAAAACBuYW1l8usW2gAAAdAAAABLcG9zdAABAAEAAAIcAAAAIAABAAAAAQAAsJRxEF8PPPUEBwgAAAAAAM+a/G4AAAAA1MOn8gAAAAAEAAgAAAAAEAACAAAAAAAAAAEAAAgA//8AAAQAAAAAAAQAAAEAAAAAAAAAAAAAAAAAAAACAAEAAAACAAQAAQAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAwAAAZAABQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUAAQABAAAAAAAAAAAAAAAAAAAAAAAAAAAAR09PRwBAAAAAAAAB//8AAAABAAGAAAAAAAAAAAAAAAAAAAABAAAAAAAABAAAAAAAAAIAAQAAAAAAFAADAAAAAAAUAAYACgAAAAAAAAAAAAAAAAAMAAAAAQAAAAAEAAgAAAMAADEhESEEAPwACAAAAAADACoAAAADAAAABQAWAAAAAQAAAAAABQALABYAAwABBAkABQAWAAAAVgBlAHIAcwBpAG8AbgAgADEALgAwVmVyc2lvbiAxLjAAAAEAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAA=";
const OCR_FONT = { i: {
  Type: { n: "Font" }, Subtype: { n: "Type0" }, BaseFont: { n: "GlyphLessFont" }, Encoding: { n: "Identity-H" },
  DescendantFonts: [{ i: {
    Type: { n: "Font" }, Subtype: { n: "CIDFontType2" }, BaseFont: { n: "GlyphLessFont" }, DW: 500, CIDToGIDMap: { get s() { const u = new Uint8Array(131072); for (let i = 1; i < u.length; i += 2) u[i] = 1; return u; } },
    CIDSystemInfo: { d: { Registry: "Adobe", Ordering: "Identity", Supplement: 0 } },
    FontDescriptor: { i: { Type: { n: "FontDescriptor" }, FontName: { n: "GlyphLessFont" }, Flags: 5, FontBBox: [0, 0, 500, 1000], Ascent: 1000, Descent: -1, CapHeight: 1000, ItalicAngle: 0, StemV: 80, FontFile2: { s: b64decode(GLYPHLESS), d: { Length1: 572 } } } },
  } }],
  ToUnicode: { s: "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identify-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfrange\n<0000> <FFFF> <0000>\nendbfrange\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n" },
} };
