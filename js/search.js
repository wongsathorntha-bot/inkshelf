// The text of every PDF, and searching all of it.
import { db, settings } from "./db.js";
import { lib, byName } from "./lib.js";
import { tags } from "./tags.js";
import { sync } from "./sync.js";
import { auth } from "./auth.js";
import { openPdf, split, baseId } from "./pdfdoc.js";
import { files, first, packed, unpacked } from "./files.js";
import { drive } from "./drive.js";
import { parseQuery, matches, nameHits, pageHits, snippet } from "./text.js";
import { idle, isIOS, toDataUrl, cleanName, Emitter, ink } from "./util.js";

export const needsOcr = t => !t || t.replace(/\s/g, "").length < 12;

// Reads the text layer of an open PDF, page by page, without getting in the way.
export async function readText(doc, pdf, signal) {
  const have = await lib.text(doc);
  if (have?.p && have.id === doc.base.id && have.p.length === pdf.count) return have;
  const p = [];
  for (let i = 0; i < pdf.count; i++) {
    if (signal?.aborted) return null;
    const c = await (await pdf.page(i)).getTextContent();
    let s = "";
    for (const it of c.items) { if (it.str) s += it.str; if (it.hasEOL) s += "\n"; }
    p.push(s);
    if (i % 2 === 1) { await idle(); if (!ink.rests(300)) await ink.pause(8000); }
  }
  // Pages without text are only worth recognizing when they show pictures: an empty notebook is not a scan
  let scan = false;
  for (const i of p.map((s, i) => (needsOcr(s) ? i : -1)).filter(i => i >= 0).slice(0, 4)) if (!scan && !signal?.aborted) scan = await pdf.hasPictures(i).catch(() => true);
  await lib.saveText(doc, t => ({ ...t, id: doc.base.id, p, scan, o: t.id === doc.base.id ? t.o || {} : {} }));
  if (doc.pages !== pdf.count) await lib.save(doc, { pages: pdf.count });
  return lib.text(doc);
}

// The first page as a small picture. first: the page to show as the reader knows it, draw(canvas, scale): what lies on it
export async function drawCover(pdf, first, draw) {
  const c = document.createElement("canvas"), page = first && first.src < 0 ? null : await pdf.page(first?.src ?? 0), v1 = page?.getViewport({ scale: 1, ...(first && { rotation: first.rot }) }) || { width: first.dw, height: first.dh }, k = 360 / Math.max(v1.width, v1.height * 0.72);
  c.width = Math.round(v1.width * k);
  c.height = Math.round(v1.height * k);
  if (page) await pdf.render(page, c, page.getViewport({ scale: k, ...(first && { rotation: first.rot }) })).promise;
  else { const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); }
  await draw?.(c, k);
  return new Promise(ok => c.toBlob(ok, "image/jpeg", 0.72));
}
// The cover of a library PDF, kept with its text so that other devices get it without downloading the PDF
// A picture that is there already is right, for example the cover of a new notebook with its title. It only has to go with the text
export async function ensureCover(doc, pdf) {
  const has = await db.get("thumbs", doc.id);
  if (!has) return makeCover(doc, pdf);
  if (!(await db.get("text", doc.id))?.c) await keepCover(doc, unpacked(has));
}
export async function makeCover(doc, pdf, first, draw) { return keepCover(doc, await drawCover(pdf, first, draw)); }
export async function keepCover(doc, blob) {
  await db.put("thumbs", doc.id, await packed(blob));
  const small = await toDataUrl(blob);
  await db.update("text", doc.id, t => (t ? { ...t, c: small } : undefined));
  await lib.save(doc, { coverAt: Date.now() });
}

// ---------- background reading of PDFs nobody has opened yet ----------
class Indexer extends Emitter {
  busy = null;
  #stop = null;
  failed = new Set();
  todo() {
    const old = d => d.has && d.txt && d.txt !== d.base.id;
    return [...lib.docs.values()].filter(d => (old(d) || (!d.txt && !(d.driveId && sync.sides[`${d.driveId}.text`]))) && !d.trash && !lib.archived(d) && !this.failed.has(d.id) && (d.has || (d.driveId && auth.connected && navigator.onLine)) && (d.size || 0) < (isIOS ? 60e6 : 400e6));
  }
  // PDFs that would have to be downloaded for reading, when that is so much that the person should decide
  get waiting() {
    if (settings.readAll || !settings.autoIndex) return null;
    const far = this.todo().filter(d => !d.has), bytes = far.reduce((n, d) => n + (d.size || 0), 0);
    return bytes > (isIOS ? 0 : 400e6) ? { n: far.length, bytes } : null;
  }
  // On a phone or tablet only already downloaded PDFs are read; a computer reads the whole library for all devices.
  async run() {
    if (this.busy || !settings.autoIndex || sync.fronts.size || sync.progress.size || document.hidden) return;
    const all = this.todo(), list = this.waiting ? all.filter(d => d.has) : all;
    if (!list.length) return;
    this.#stop = new AbortController();
    this.busy = { done: 0, total: list.length };
    this.emit("change");
    let again = false;
    for (const d of list) {
      if (this.#stop.signal.aborted || sync.fronts.size) break;
      if (!ink.rests()) { again = true; break; }
      this.busy.name = d.name;
      this.emit("change");
      let pdf = null, temp = "";
      try {
        let base = d.has ? files.open(d.base) : null;
        if (!base) { // read it without keeping it
          const { signal } = this.#stop, src = await drive.open(d.driveId, d.size, signal), { size, id } = await split(src);
          if (src.far) temp = await files.save(src, { size, signal });
          base = temp ? files.open({ key: temp, size }) : first(src, size);
          const known = d.base ? "" : id || (await baseId(base));
          if (!d.base) await lib.save(d, { base: { id: known, size } }); // it may have been opened meanwhile
        }
        pdf = await openPdf(base);
        await readText(d, pdf, this.#stop.signal);
        await ensureCover(d, pdf);
      } catch (e) { if (e.name !== "AbortError") { this.failed.add(d.id); console.warn("could not read", d.name, e.message); } }
      pdf?.close();
      files.remove(temp).catch(() => {});
      this.busy.done++;
      await idle();
    }
    this.busy = null;
    this.emit("change");
    if (again && !this.#stop.signal.aborted) setTimeout(() => this.run(), 800);
    else sync.kick();
  }
  stop() { this.#stop?.abort(); }
}
export const indexer = new Indexer();

// ---------- searching ----------
// PDFs and folders by their names: [{ doc | folder, name, at: [[from, to] ...] }], names that begin with the words first
export function searchNames(q) {
  const query = parseQuery(q), list = [];
  if (!query.terms.length) return list;
  for (const doc of lib.docs.values()) if (!doc.trash && !lib.archived(doc)) { const name = cleanName(doc.name), at = nameHits(name, query); if (at) list.push({ doc, name, at }); }
  for (const tag of tags.list) { const at = nameHits(tag.name, query); if (at) list.push({ tag, name: tag.name, at }); }
  for (const folder of lib.folders.values()) if (folder.id !== lib.root && !lib.inArchive(folder.id)) { const at = nameHits(folder.name, query); if (at) list.push({ folder, name: folder.name, at }); }
  return list.sort((a, b) => (a.at[0][0] > 0) - (b.at[0][0] > 0) || (b.doc?.opened || 0) - (a.doc?.opened || 0) || byName(a, b));
}
// The words inside. Calls onResult({ doc, hits:[{ page, n, before, hit, after }], total }) as PDFs are found; only the first three hits
// carry their words, see hitWords for the others. Returns how many PDFs were searched and how many could not be.
export async function searchAll(q, onResult, signal, onProgress) {
  const query = parseQuery(q);
  if (!query.terms.length) return { searched: 0, missing: 0 };
  let searched = 0, missing = 0;
  const docs = [...lib.docs.values()].filter(d => !d.trash && !lib.archived(d)).sort((a, b) => (b.opened || 0) - (a.opened || 0));
  const ahead = []; // texts are loaded a few in advance
  for (const [at, doc] of docs.entries()) {
    if (signal?.aborted) return null;
    for (let k = at; k < Math.min(docs.length, at + 6); k++) { ahead[k] ||= db.get("text", docs[k].id); ahead[k].catch(() => {}); }
    const t = await ahead[at].catch(() => null);
    ahead[at] = null;
    if (at % 20 === 19) onProgress?.(at + 1, docs.length);
    const hits = [];
    let total = 0, scans = 0;
    if (t?.p) {
      searched++;
      for (let i = 0; i < t.p.length; i++) {
        const n = t.f?.[i] !== undefined && !(t.o?.[i] && query.loose) ? pageHits(t.f[i], query, 200).length : matches(t.p[i] || "", query, { folded: t.f?.[i], ocr: !!t.o?.[i] }).length;
        if (!n) { if (needsOcr(t.p[i])) scans++; continue; }
        total += n;
        hits.push({ page: i, n });
      }
    } else missing++;
    const notes = [];
    for (const [key, text, typed] of doc.notes || []) {
      const h = matches(text, query);
      if (h.length) { total += h.length; notes.push({ key, n: h.length, note: true, typed, ...snippet(text, h[0]) }); }
    }
    const all = [...notes, ...hits];
    for (const x of all.slice(0, 3)) if (!x.note) Object.assign(x, words(t, x.page, query));
    if (all.length) onResult({ doc, hits: all, total });
    if (t?.scan !== false && scans > (t?.p?.length || 0) / 2) missing++;
  }
  return { searched, missing };
}
function words(t, page, query) {
  const text = t.p[page] || "", h = matches(text, query, { folded: t.f?.[page], ocr: !!t.o?.[page], max: 1 });
  return h.length ? snippet(text, h[0]) : { before: "", hit: "", after: "" };
}
export async function hitWords(doc, hits, q) {
  const t = await db.get("text", doc.id), query = parseQuery(q);
  return hits.map(x => (x.note ? x : { ...x, ...words(t, x.page, query) }));
}
