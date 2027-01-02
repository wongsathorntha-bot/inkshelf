// The window Properties: what is known about a PDF. Dates, size, pages, where it is kept, what was added to it, and what it says about itself.
// A PDF that is not on this device is not downloaded for that: the few parts that are needed are read from Google Drive.
import { h, fill, cleanName, fmtBytes, fmtAgo } from "./util.js";
import { dialog } from "./ui.js";
import { lib } from "./lib.js";
import { auth } from "./auth.js";
import { drive } from "./drive.js";
import { files } from "./files.js";
import { openPdf } from "./pdfdoc.js";
import { pageList } from "./model.js";
import { needsOcr } from "./search.js";
import { signsOf } from "./signs.js";
import { tags } from "./tags.js";

const MOST = 8e6; // so much is read from Drive at most
const ADDED = [["stroke", "strokes", o => o.k === "pen"], ["shape or stamp", "shapes and stamps", o => o.k === "shape"], ["highlight", "highlights", o => o.k === "hl" || o.k === "mark"], ["text box", "text boxes", o => o.k === "text" && !o.fl && o.t?.trim()], ["picture", "pictures", o => o.k === "img"]];
const PAPERS = [["A3", 297, 420], ["A4", 210, 297], ["A5", 148, 210], ["B5", 176, 250], ["Letter", 216, 279], ["Legal", 216, 356]];

const when = t => (t ? `${new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}${Date.now() - t < 86400e3 * 7 ? ` (${fmtAgo(t)})` : ""}` : "");
const exact = n => (n ? `${fmtBytes(n)} (${n.toLocaleString()} bytes)` : "");
const some = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
function sheet(w, h) { // in points
  const mm = v => Math.round((v / 72) * 25.4), a = mm(w), b = mm(h), is = PAPERS.find(([, x, y]) => Math.abs(Math.min(a, b) - x) < 3 && Math.abs(Math.max(a, b) - y) < 3), r = w / h;
  const name = is ? `${is[0]}${a > b ? " wide" : ""}` : Math.abs(r - 16 / 9) < 0.01 ? "16:9" : Math.abs(r - 4 / 3) < 0.01 ? "4:3" : "";
  return `${name ? `${name}, ` : ""}${a} × ${b} mm`;
}

// What the PDF says about itself: { count, sheets, ...about }. Throws when it cannot be read now
async function inside(doc, open, signal) {
  let pdf = open, sum = 0;
  try {
    if (!pdf && doc.has) pdf = await openPdf(files.open(doc.base), { signal });
    if (!pdf) {
      if (!doc.driveId || !auth.connected) throw new Error("Shown as soon as you are signed in to Google Drive.");
      const src = await drive.open(doc.driveId, doc.size, signal, 3e5);
      pdf = await new Promise((ok, no) => {
        const pieces = { size: src.size, far: src.far, read: (a, z) => { if ((sum += z - a) > MOST) { no(new Error("Shown after this PDF was opened once.")); throw new Error("too large"); } return src.read(a, z); } };
        openPdf(pieces, { lean: true, signal, onlost: () => no(new Error("Google Drive cannot be reached.")) }).then(ok, no);
      });
    }
    const few = Math.min(pdf.count, doc.has || open ? 40 : 1), sheets = new Map();
    for (let i = 0; i < few; i++) { const { w, h: high, rot } = await pdf.info(i), s = rot % 180 ? sheet(high, w) : sheet(w, high); sheets.set(s, (sheets.get(s) || 0) + 1); }
    return { count: pdf.count, sheets: [...sheets].sort((a, b) => b[1] - a[1]).map(x => x[0]), ...(await pdf.about()) };
  } finally { if (pdf && pdf !== open) pdf.close(); }
}

// pdf: when it is open already
export function showProps(doc, pdf) {
  const stop = new AbortController(), row = (label, value) => value && [h("dt", label), h("dd", value)], part = (title, rows) => { rows = rows.filter(Boolean); return rows.length > 0 && h("section", h("h3", title), h("dl", rows)); };
  const box = h(".props"), known = { model: null, text: undefined, pdf: null, sorry: "" };
  const draw = () => {
    const { model, text, pdf: p, sorry } = known, wait = "Reading", objs = model ? [...model.objs.values()].filter(o => !o.gone) : [];
    const list = model && p ? pageList(model, p.count) : null, pages = list?.length || p?.count || doc.pages, extra = list ? list.filter(x => x.src < 0).length : 0;
    const mine = ADDED.map(([one, many, is]) => [objs.filter(is), one, many]).filter(x => x[0].length), latest = Math.max(0, ...mine.flatMap(x => x[0].map(o => o.u || 0))), on = new Set(mine.flatMap(x => x[0].map(o => o.p))).size;
    const read = text?.p && doc.base && text.id === doc.base.id, ocr = read ? Object.keys(text.o || {}).length : 0, empty = read ? text.p.filter(needsOcr).length : 0;
    const searchable = lib.archived(doc) ? "No, the archive is not searched" : !read ? "Not read yet" : ocr ? `Yes, recognized on ${some(ocr, "page", "pages")}` : text.scan && empty > text.p.length / 2 ? "No, it is a scan. Recognize text (OCR) makes it searchable" : empty === text.p.length ? "It has no text" : "Yes";
    const [inDrive, here] = signsOf(doc), path = ["InkShelf Drive", ...lib.path(doc.parent).map(f => f.name)].join(" / ");
    fill(box,
      h("p.propname", cleanName(doc.name)),
      part("File", [
        row("Size", exact(doc.size || doc.base?.size)),
        row("Pages", pages ? `${pages.toLocaleString()}${extra ? `, ${extra} of them added here` : ""}` : sorry ? "" : wait),
        row("Page size", p ? `${p.sheets[0]}${p.sheets.length > 1 ? " (some pages have another size)" : ""}` : sorry ? "" : wait),
        row("Folder", path),
        row("Tags", tags.of(doc).map(t => t.name).join(", ")),
      ]),
      part("Dates", [
        row("Created", p ? when(p.created) || "The PDF does not say" : sorry || wait),
        row("Last modified", when(Math.max(doc.mtime || 0, latest, p && !doc.mtime ? p.changed : 0))),
        row("Last annotated", when(latest)),
        row("Added", when(doc.added)),
        row("Last opened", when(doc.opened)),
      ]),
      part("Your annotations", [
        row("Pages", on > 0 && some(on, "page", "pages")),
        row("What", mine.map(([l, one, many]) => some(l.length, one, many)).join(", ") || (model ? "None yet" : wait)),
      ]),
      part("Where it is kept", [
        row("Google Drive", inDrive[1].replace(/ (with|to) Google Drive/, "")),
        row("This device", doc.has ? `Stored, ${fmtBytes(doc.base?.size)}` : here[1].replace(/ (on|to) this device/, "")),
        row("Searchable text", searchable),
      ]),
      p && part("About this PDF", [
        row("Title", p.title), row("Author", p.author), row("Subject", p.subject), row("Keywords", p.keywords),
        row("Made with", p.creator), row("PDF producer", p.producer !== p.creator && p.producer), row("PDF version", p.version),
        row("Protection", p.guarded ? "Yes, changing or printing it may be restricted" : "None"),
      ]));
  };
  draw();
  const d = dialog({ title: "Properties", body: box, actions: [{ label: "Done", kind: "primary" }], onclose: () => stop.abort() });
  d.classList.add("tall"); // Done stays in sight
  d.querySelector("header button").focus({ preventScroll: true }); // and it begins at its top, also while the rows come in
  d.scrollTop = 0;
  const got = (k, v) => { known[k] = v; if (!stop.signal.aborted) draw(); };
  lib.model(doc).then(m => got("model", m), () => {});
  lib.text(doc).then(t => got("text", t), () => {});
  const had = doc.has;
  inside(doc, pdf, stop.signal).catch(e => { if (had || !doc.has || stop.signal.aborted) throw e; return inside(doc, null, stop.signal); }).then( // it was stored here in the meantime
    p => got("pdf", p), e => { if (!stop.signal.aborted) got("sorry", e.needsPassword ? "This PDF is locked with a password." : /^(Shown|Google|This PDF)/.test(e.message) ? e.message : navigator.onLine === false ? "Shown when there is internet." : "It could not be read now."); });
}
