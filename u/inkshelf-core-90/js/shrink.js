// Smaller PDFs for Google Drive. The PDF worker writes a copy in which the pictures changed (tools/worker-shrink.js).
// Before that copy takes the place of the PDF it is opened again and compared with the original, page by page.
import { db, settings } from "./db.js";
import { lib } from "./lib.js";
import { sync } from "./sync.js";
import { auth } from "./auth.js";
import { openPdf, baseId } from "./pdfdoc.js";
import { files } from "./files.js";
import { dialog } from "./ui.js";
import { h, Emitter, fmtBytes, cleanName, isIOS, ink } from "./util.js";

// dpi: on a page as large as A4, whatever size the page says it has (a page made of a photo says it is 1.4 m wide)
const LEVELS = { small: { dpi: 150, quality: 0.72 }, mid: { dpi: 120, quality: 0.56, bare: true }, tiny: { dpi: 100, quality: 0.42, bare: true } };
export const SIZES = [["small", "Smaller", "Pictures stay clear when you zoom in"], ["mid", "Much smaller", "Good for slides and scanned books"], ["tiny", "Smallest", "Easy to read, but fine detail in pictures is lost, as in an ECG or an X-ray"]];
const LIMIT = isIOS ? 170e6 : 800e6; // the memory of a phone or tablet does not allow more

const levels = (now, pick, keep) => h("fieldset", [...(keep ? [["", ...keep]] : []), ...SIZES].map(([v, label, hint]) => h("label.pick", h("input", { type: "radio", name: "size", checked: v === now, onchange: () => pick(v) }), h("span", label, hint && h("small", hint)))));

// A large PDF is on its way to Drive: as it is, or smaller? Resolves with "", "small", "mid" or "tiny".
export function chooseSize(name, bytes) {
  if (settings.fit !== "ask") return Promise.resolve(settings.fit === "keep" || bytes < 1e6 ? "" : settings.fit);
  if (bytes < 8e6) return Promise.resolve("");
  return new Promise(done => {
    let v = "mid", always = false, ok = false;
    dialog({
      title: "Save it smaller in Drive?",
      body: h("div", h("p", `${name} takes ${fmtBytes(bytes)}. The pictures in it can be stored with less detail. Text stays sharp.`), levels(v, x => (v = x), ["Keep it as it is", fmtBytes(bytes)]), h("label.check", h("input", { type: "checkbox", onchange: e => (always = e.target.checked) }), h("span", "Do the same with every PDF from now on"))),
      actions: [{ label: "Continue", kind: "primary", run: () => { ok = true; } }],
      onclose: () => { if (ok && always) settings.set("fit", v || "keep"); done(ok ? v : ""); },
    });
  });
}
// The same for a PDF that is in the library already
export function askSmaller(doc) {
  let v = "mid";
  dialog({
    title: "Make this PDF smaller", body: h("div", h("p", `${cleanName(doc.name)} takes ${fmtBytes(doc.size)}. The pictures in it are stored with less detail, text and your annotations stay as they are.${doc.driveId ? " Google Drive keeps the larger version for 30 days." : ""}`), levels(v, x => (v = x))),
    actions: [{ label: "Cancel" }, { label: "Make smaller", kind: "primary", run: () => { lib.save(doc, { shrink: v }).then(() => shrinker.run(doc)); } }],
  });
}

async function smaller(base, level, { onProgress, signal }) { // -> { key, size, id } or { kept: why }
  if (base.size > LIMIT) return { kept: "it is too large for this device. Do it on a computer" };
  const w = files.writer(), opened = [];
  let good = false;
  const cut = new Promise((_, no) => signal?.addEventListener("abort", () => no(signal.reason), { once: true }));
  cut.catch(() => {});
  const until = p => Promise.race([p, cut]);
  try {
    signal?.throwIfAborted();
    const old = await until(openPdf(files.open(base)));
    opened.push(old);
    const port = old.pdf._transport.messageHandler;
    port.on("InkShelfPiece", ({ i, data }) => w.put(i, data));
    port.on("InkShelfProgress", ({ part }) => onProgress?.(part * 0.95));
    const r = await until(port.sendWithPromise("InkShelfShrink", { ...LEVELS[level], size: base.size }));
    if (r.skip) return { kept: r.skip === "locked" ? "it is protected" : "it is signed, and a signature allows no changes" };
    if (r.size > base.size * 0.95) return { kept: "it is as small as it can be. It holds text and drawings, or pictures with little detail" };
    const made = { key: w.key, size: r.size }, now = await until(openPdf(files.open(made)));
    opened.push(now);
    await until(compare(old, now));
    made.id = await baseId(files.open(made));
    signal?.throwIfAborted();
    good = true;
    return made;
  } finally {
    for (const d of opened) d.close();
    if (!good) files.remove(w.key).catch(() => {});
  }
}
// The average colour of every square of 4 by 4 points. Single points say little: letters in a scan fall a little differently on them when the scan has other pixels
function squares(c) {
  const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data, w = Math.ceil(c.width / 4), sum = new Float32Array(w * Math.ceil(c.height / 4) * 3), n = new Uint8Array(sum.length);
  for (let y = 0, i = 0; y < c.height; y++) for (let x = 0; x < c.width; x++, i += 4) { const k = ((y >> 2) * w + (x >> 2)) * 3; for (let j = 0; j < 3; j++) { sum[k + j] += d[i + j]; n[k + j]++; } }
  return sum.map((v, k) => v / n[k]);
}
// Throws unless the new file shows the same: every page has its size, and a sample of pages has the same text and looks alike
async function compare(a, b) {
  const wrong = what => { throw new Error(`the smaller copy was not right (${what})`); }, n = a.count;
  if (b.count !== n) wrong("pages");
  const step = Math.max(1, Math.floor(n / 400));
  for (let i = 0; i < n; i += step) { const x = await a.info(i), y = await b.info(i); if (["w", "h", "rot", "unit"].some(k => Math.abs(x[k] - y[k]) > 0.02)) wrong(`page ${i + 1}`); }
  const look = async (d, i) => {
    const page = await d.page(i), v = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: 288 / Math.max(v.width, v.height) }), c = document.createElement("canvas");
    c.width = Math.ceil(viewport.width); c.height = Math.ceil(viewport.height);
    await d.render(page, c, viewport).promise;
    return { text: (await page.getTextContent()).items.map(t => t.str).join(""), px: squares(c) };
  };
  for (const i of new Set([0, n - 1, ...Array.from({ length: 10 }, (_, k) => Math.floor((k + 0.5) * n / 10))])) {
    const x = await look(a, i), y = await look(b, i);
    if (x.text !== y.text) wrong(`text on page ${i + 1}`);
    let sum = 0, far = 0;
    for (let k = 0; k < x.px.length; k++) { const d = Math.abs(x.px[k] - y.px[k]); sum += d; if (d > 60) far++; } // sound copies, also of grainy scans in the smallest size: up to 3.5 and no square beyond 32
    if (sum / x.px.length > 7 || far > x.px.length * 0.001) wrong(`picture on page ${i + 1}`);
  }
}

class Shrinker extends Emitter {
  #job = null; // { doc, stop, done, hear }
  #asked = new Set();
  get busy() { return !!this.#job; }
  // Makes one PDF smaller as doc.shrink says. Resolves with { before, after }, { kept: why }, or null when it was stopped.
  async one(doc, { onProgress, signal } = {}) {
    if (this.#job && this.#job.doc !== doc) { this.stop(doc); await this.#job?.done.catch(() => {}); }
    const job = (this.#job ||= this.#start(doc)), end = () => job.stop.abort();
    if (onProgress) job.hear = onProgress;
    signal?.addEventListener("abort", end, { once: true });
    try { return await job.done; } finally { signal?.removeEventListener("abort", end); }
  }
  #start(doc) {
    const stop = new AbortController(), job = { doc, stop, hear: null };
    let told = 0;
    const step = part => { job.hear?.(part); sync.progress.set(doc.id, { kind: "fit", part }); if (Date.now() - told > 200) { told = Date.now(); sync.emit("progress", doc.id); } };
    job.done = this.#work(doc, step, stop.signal).finally(() => { this.#job = null; sync.progress.delete(doc.id); sync.emit("progress", doc.id); });
    return job;
  }
  async #work(doc, onProgress, signal) {
    let r;
    if (!doc.has) await sync.download(doc);
    const before = doc.base;
    onProgress(0);
    try { r = await smaller(before, doc.shrink, { onProgress, signal }); }
    catch (e) {
      if (signal.aborted) return null; // doc.shrink stays: it is done another time
      console.warn("not made smaller:", doc.name, e);
      r = { kept: e.needsPassword ? "it is locked with a password" : e.message };
    }
    await sync.still(doc);
    const same = lib.docs.get(doc.id) === doc && doc.base?.key === before.key && !sync.shows(doc);
    if (!same) { if (r.key) files.remove(r.key).catch(() => {}); return null; } // it was replaced, deleted or opened meanwhile
    if (r.kept) { await lib.save(doc, { shrink: undefined }); return r; }
    await db.update("text", doc.id, t => (t?.id === before.id ? { ...t, id: r.id } : t)); // recognized text and search still belong to it
    await lib.save(doc, {
      shrink: undefined, base: { id: r.id, size: r.size, key: r.key }, orig: doc.orig || before.id, small: doc.driveId ? { id: before.id, size: before.size } : undefined,
      ...(doc.driveId ? {} : { size: r.size }), ...(doc.txt === before.id && { txt: r.id, textRev: (doc.textRev || 0) + 1 }),
    });
    const model = await lib.model(doc);
    if (model.get("base")?.b === before.id) model.put("base", "base", { b: r.id }, { undo: false }); // it holds annotations of ours, see settle.js
    setTimeout(() => files.remove(before.key).catch(() => {}), 15000); // another window may still be reading it
    return { before: before.size, after: r.size };
  }
  stop(except) { if (this.#job && this.#job.doc !== except) this.#job.stop.abort(); }
  // Everything that waits for it, one after the other, never while a PDF is open. `mine`: the one a person just asked for.
  async run(mine) {
    if (mine) this.#asked.add(mine);
    if (this.running || this.#job) return;
    this.running = true;
    try {
      for (const tried = new Set(); !sync.fronts.size && !this.#job && ink.rests(); ) {
        const doc = (mine?.shrink && !tried.has(mine) && mine) || [...lib.docs.values()].find(d => d.shrink && !tried.has(d) && !d.trash && !d.readOnly && !d.stale && (d.has || (auth.connected && navigator.onLine !== false)));
        if (!doc) break;
        tried.add(doc);
        const r = await this.one(doc).catch(e => { console.warn("smaller", e); return null; });
        if (r) this.emit("done", { doc, ...r, asked: this.#asked.delete(doc) });
        if (r?.after) sync.kick();
      }
    } finally { this.running = false; }
    sync.kick();
  }
}
export const shrinker = new Shrinker();
