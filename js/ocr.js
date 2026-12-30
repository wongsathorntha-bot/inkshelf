// Reading text from scans. Two engines:
//   device  Tesseract, runs on this device, works offline, knows where every word is
//   drive   Google Drive's own OCR, noticeably better for Thai, needs a connection, gives text per page only
import Tesseract from "../vendor/ocr/tesseract.esm.min.js";
import { settings } from "./db.js";
import { drive } from "./drive.js";
import { lib } from "./lib.js";
import { isIOS } from "./util.js";

const HERE = new URL("../vendor/ocr/", import.meta.url).href;
const thai = c => c >= 0x0e01 && c <= 0x0e5b;
let workers = null, langs = "", rest = 0;

async function pool(lang) {
  if (workers && langs === lang) return workers;
  await shutdown();
  langs = lang;
  const n = !isIOS && navigator.hardwareConcurrency >= 8 ? 2 : 1;
  workers = await Promise.all(Array.from({ length: n }, () => Tesseract.createWorker(lang.split("+"), 1, {
    workerPath: HERE + "worker.min.js", corePath: HERE + "tesseract-core-simd-lstm.wasm.js", langPath: HERE.replace(/\/$/, ""), workerBlobURL: false, cacheMethod: "none", gzip: true, errorHandler: e => console.warn("ocr", e),
  })));
  return workers;
}
export async function shutdown() {
  const w = workers;
  workers = null;
  if (w) await Promise.all(w.map(x => x.terminate().catch(() => {})));
}

// One page as an upright grey picture, dark slides turned light
async function picture(pdf, src, turn) {
  const page = await pdf.page(src), rotation = (page.rotate + turn) % 360, base = page.getViewport({ scale: 1, rotation });
  const scale = Math.min(3.2, Math.sqrt((isIOS ? 4.2e6 : 6e6) / (base.width * base.height))), viewport = page.getViewport({ scale, rotation });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  await pdf.render(page, canvas, viewport).promise;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const small = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let sum = 0, n = 0;
  for (let i = 0; i < small.length; i += 4 * 97) { sum += small[i] * 0.3 + small[i + 1] * 0.59 + small[i + 2] * 0.11; n++; }
  if (sum / n < 105) { ctx.globalCompositeOperation = "difference"; ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.globalCompositeOperation = "source-over"; }
  return { canvas, scale: scale * 1, rotation };
}

// Tesseract's words -> one text with positions, in page points:
//   words [x0, y0, x1, y1, start, length]      lines [first word, baseline left, baseline right, letter size]
function layout(data, scale) {
  let t = "";
  const words = [], lines = [], pt = v => Math.round(v / scale * 10) / 10;
  for (const block of data.blocks || []) for (const par of block.paragraphs) {
    for (const line of par.lines) {
      const row = line.rowAttributes?.rowHeight || (line.bbox.y1 - line.bbox.y0) * 0.8, base = line.baseline || { x0: 0, y0: line.bbox.y1 - row * 0.25, x1: 1, y1: line.bbox.y1 - row * 0.25 }, slope = (base.y1 - base.y0) / (base.x1 - base.x0 || 1);
      let prev = null, first = words.length;
      for (const w of line.words) {
        const str = w.text.trim();
        if (!str || w.confidence < 20 || (w.confidence < 45 && !/[\p{L}\p{N}]/u.test(str))) continue;
        const b = w.bbox;
        if (prev) { // Thai has no spaces between words, but Tesseract reports single letters: only a real gap is a space
          const joined = thai(t.charCodeAt(t.length - 1)) && thai(str.charCodeAt(0)) && b.x0 - prev.x1 < row * 0.36;
          if (!joined) t += " ";
        }
        words.push([pt(b.x0), pt(b.y0), pt(b.x1), pt(b.y1), t.length, str.length]);
        t += str;
        prev = b;
      }
      if (!prev) continue;
      const at = x => base.y0 + (x * scale - base.x0) * slope;
      lines.push([first, pt(at(words[first][0])), pt(at(words.at(-1)[2])), pt(row * 0.92)]);
      t += "\n";
    }
    if (t && !t.endsWith("\n\n")) t += "\n";
  }
  return { t: t.trim(), words, lines };
}

// One page, on this device and without storing it: for the title of a scan. sure: 0 to 100
export async function readOne(pdf, src) {
  clearTimeout(rest);
  try {
    const [w] = await pool(settings.ocrLang), pic = await picture(pdf, src, 0), { data } = await w.recognize(pic.canvas, {}, { blocks: true, text: false }), { t, words, lines } = layout(data, pic.scale);
    pic.canvas.width = pic.canvas.height = 0;
    return { t, words, lines, rot: pic.rotation, sure: data.confidence };
  } finally { rest = setTimeout(shutdown, 60000); }
}
// Recognizes pages (original page numbers) and stores the result after each one, so stopping loses nothing.
export async function recognize(doc, pdf, pages, { turn = () => 0, engine = settings.ocrEngine, lang = settings.ocrLang, onProgress, signal } = {}) {
  clearTimeout(rest);
  let done = 0, failed = null;
  const queue = pages.slice();
  onProgress?.(0, pages.length);
  const store = (src, r, rot) => lib.saveText(doc, t => {
    const n = { ...t, id: doc.base.id, p: (t.p || []).slice(), o: { ...t.o } };
    for (let i = 0; i < pdf.count; i++) n.p[i] ??= "";
    n.p[src] = r.t;
    n.o[src] = { rot, words: r.words, lines: r.lines, by: engine };
    return n;
  });
  const work = async read => {
    while (queue.length && !signal?.aborted && !failed) {
      const src = queue.shift();
      const pic = await picture(pdf, src, turn(src));
      const r = await read(pic);
      pic.canvas.width = pic.canvas.height = 0;
      if (signal?.aborted) return;
      await store(src, r, pic.rotation);
      onProgress?.(++done, pages.length, src);
    }
  };
  try {
    if (engine === "drive") {
      await work(async ({ canvas }) => {
        let blob, q = 0.85; // Google reads pictures of up to 2 MB
        do { blob = await new Promise(ok => canvas.toBlob(ok, "image/jpeg", q)); q -= 0.15; } while (blob.size > 1.9e6 && q > 0.2);
        const jpeg = new Uint8Array(await blob.arrayBuffer());
        return { t: await drive.ocr(jpeg, lang.startsWith("tha") ? "th" : "en", lib.data), words: [] };
      });
    } else {
      const ws = await pool(lang);
      await Promise.all(ws.map(w => work(async ({ canvas, scale }) => layout((await w.recognize(canvas, {}, { blocks: true, text: false })).data, scale))));
    }
  } catch (e) { failed = e; } finally { rest = setTimeout(shutdown, 60000); } // free the memory after a minute
  if (failed) throw failed;
  return done;
}
