// A PDF gets its title as its name: "2021 ESC Guidelines for heart failure" in place of "ehab368". What a title is, see title.js.
// By itself when it is added (settings.autoName, doc.unnamed), for several from the library, or as a proposal when somebody renames one.
import { h, fill, cleanName, debounce, idle, pool } from "./util.js";
import { dialog, toast, icon } from "./ui.js";
import { settings } from "./db.js";
import { lib } from "./lib.js";
import { sync } from "./sync.js";
import { auth } from "./auth.js";
import { drive } from "./drive.js";
import { files, first } from "./files.js";
import { openPdf, split } from "./pdfdoc.js";
import { letters } from "./toc.js";
import { titleOfPdf, typedTitle, nameOf, saysNothing, isGood } from "./title.js";

// Resolves with a name, "" when nothing looks like a title, or undefined when there is nothing to read yet.
// pdf: when it is open already.  sure: a scan may be read too (which takes some seconds), and how sure that has to be, up to 100
async function titleOf(doc, { pdf, signal, sure } = {}) {
  let own = null;
  try {
    const typed = typedTitle(await lib.model(doc));
    if (typed) return nameOf(typed);
    pdf ||= sync.open.get(doc.id);
    if (!pdf) {
      let base = doc.has ? files.open(doc.base) : null;
      if (!base) { const src = await drive.open(doc.driveId, doc.size, signal), { size } = await split(src); base = first(src, size); } // read without keeping it
      pdf = own = await openPdf(base);
    }
    const text = await lib.text(doc);
    let t = await titleOfPdf(pdf, text?.id === doc.base?.id ? text : null);
    if (t === undefined && sure && !signal?.aborted && (await pdf.hasPictures(0))) {
      const { readOne } = await import("./ocr.js"), { t: read, sure: is, ...o } = await readOne(pdf, 0);
      if (is >= sure) t = await titleOfPdf(pdf, { p: [read], o: { 0: o } });
    }
    return t && nameOf(t);
  } finally { own?.close(); lib.release(doc); }
}
const withNumber = (was, title) => { const n = /^\d{1,3}(?:\.\d{1,2})?[.)]\s+/.exec(was)?.[0]; return n && title && !title.startsWith(n.trim()) ? n + title : title; }; // "3. abc" becomes "3. Its title": the order in a folder stays
function free(name, doc) { // not the same name twice in one folder
  const taken = new Set([...lib.docs.values()].filter(d => d !== doc && !d.trash && lib.place(d.parent) === lib.place(doc.parent)).map(d => cleanName(d.name).toLowerCase()));
  let n = name;
  for (let k = 2; taken.has(n.toLowerCase()); k++) n = `${name} (${k})`;
  return n;
}

// ---------- by itself ----------
export const wantsName = name => settings.autoName === "all" || (settings.autoName === "code" && saysNothing(cleanName(name)));
const reading = new Set(); // PDFs whose title is being looked for
export async function nameByItself(doc, pdf, scan) { // resolves with [doc, old name, new name], or null
  if (!doc.unnamed || doc.trash || doc.readOnly || reading.has(doc.id)) return null;
  reading.add(doc.id);
  try {
    const was = cleanName(doc.name), to = withNumber(was, await titleOf(doc, { pdf, sure: scan && 70 }));
    if (to === undefined || !doc.unnamed || cleanName(doc.name) !== was) return null; // a scan gets its name later, when its text was recognized
    const typed = !!typedTitle(await lib.model(doc));
    if (typed ? letters(to) < 3 : !isGood(to, was) || to === was) { if (!typed) await lib.save(doc, { unnamed: undefined }); return null; }
    const name = free(to, doc);
    await sync.rename(doc, name);
    return [doc, was, name];
  } catch (e) { console.warn("title of", doc.name, e.message); return null; } finally { reading.delete(doc.id); }
}
export function tell(list) { // what was renamed, with a way back
  list = list.filter(Boolean);
  if (list.length) toast(list.length === 1 ? `Named by its title: ${list[0][2]}` : `${list.length} PDFs named by their titles`, { action: "Undo", ms: 9000, run: async () => { for (const [doc, was] of list) if (lib.docs.has(doc.id)) await sync.rename(doc, was); } });
}
// Several PDFs. docs: these, now. Else whatever still waits for its name, as long as no PDF is open
let busy = Promise.resolve();
const tried = new Set();
export function nameAll(docs) {
  return (busy = busy.then(async () => {
    const online = auth.connected && navigator.onLine !== false, all = (docs || [...lib.docs.values()]).filter(d => d.unnamed && !tried.has(d.id));
    for (const scans of [false, true]) { // those that have to be recognized come last
      const done = [];
      for (const d of all) {
        if (!docs && (sync.fronts.size || document.hidden)) break;
        if (!d.unnamed || d.gone || !(d.has || (online && d.driveId)) || (scans && !d.has)) continue;
        if (scans) tried.add(d.id);
        done.push(await nameByItself(d, null, scans));
        await idle();
      }
      tell(done);
    }
  }).catch(e => console.warn("titles", e)));
}
const recognized = debounce(async () => { // the first page of a scan can be read now
  for (const id of heard.splice(0)) { const d = lib.docs.get(id); if (d?.unnamed && (await lib.text(d))?.o?.[0]) tell([await nameByItself(d)]); }
}, 1200), heard = [];
lib.on("text", id => { if (lib.docs.get(id)?.unnamed) { heard.push(id); recognized(); } });

// ---------- windows ----------
export function renameOne(doc) { // resolves when it is over
  return new Promise(done => {
    const stop = new AbortController(), hint = h(".usetitle"), input = h("input", { type: "text", value: cleanName(doc.name), "aria-label": "Name", autocomplete: "off", autocapitalize: "off", spellcheck: false });
    dialog({ title: "Rename PDF", body: h("div", h("label.field", input), hint), actions: [{ label: "Cancel" }, { label: "Rename", kind: "primary", run: () => { const v = input.value.trim(); if (v && v !== cleanName(doc.name)) return sync.rename(doc, v); } }], onclose: () => { stop.abort(); done(); } });
    input.focus();
    input.select();
    const slow = setTimeout(() => fill(hint, h("p", "Looking for its title")), 1200);
    titleOf(doc, { signal: stop.signal, sure: 50 }).finally(() => { clearTimeout(slow); fill(hint); }).then(found => {
      const t = withNumber(cleanName(doc.name), found);
      if (stop.signal.aborted || !t || t === input.value.trim()) return;
      fill(hint, h("button", { type: "button", onclick: () => { input.value = t; fill(hint); input.focus(); } }, icon("titled", 20), h("span", h("small", "Use its title"), h("b", t))));
    }, e => console.warn("title of", doc.name, e.message));
  });
}
export async function renameMany(docs) { // resolves with how many were renamed
  const stop = new AbortController(), number = h("input", { type: "checkbox", onchange: () => count() }), say = h("small", { "aria-live": "polite" }, "Reading the titles");
  const rows = docs.map(doc => {
    const was = cleanName(doc.name), r = { doc, was, own: false, title: "", pick: undefined }; // own: its name was typed. pick: its box was tapped
    r.on = h("input", { type: "checkbox", "aria-label": `Rename ${was}`, onchange: () => { r.pick = r.on.checked; if (r.pick && !r.input.value.trim()) r.input.value = was; count(); } });
    r.input = h("input", { type: "text", "aria-label": `New name of ${was}`, autocomplete: "off", autocapitalize: "off", spellcheck: false, placeholder: "Waiting", oninput: () => { r.own = true; r.pick = !!r.input.value.trim(); count(); } });
    r.el = h(".rename", r.on, h("div", r.input, h("small", was)));
    return r;
  });
  const chosen = () => rows.filter(r => r.on.checked && r.input.value.trim() && r.input.value.trim() !== r.was);
  const count = () => {
    let k = 0;
    for (const r of rows) {
      const name = withNumber(r.was, r.title);
      r.on.checked = r.pick ?? (!!r.title && (number.checked || name !== r.was));
      if (r.on.checked) k++;
      if (r.title && !r.own) r.input.value = number.checked && r.on.checked ? `${k}. ${r.title}` : name;
    }
    const n = chosen().length; go.textContent = n ? `Rename ${n} ${n === 1 ? "PDF" : "PDFs"}` : "Rename"; go.disabled = !n;
  };
  let picked = [], over = null, n = 0;
  const closed = new Promise(ok => { over = ok; });
  const d = dialog({ title: "Rename by title", wide: true, body: h("div", h(".renametop", h("label.check", number, h("span", "Number them 1. 2. 3.")), say), h(".renames", rows.map(r => r.el))), actions: [{ label: "Cancel" }, { label: "Rename", kind: "primary", run: () => { picked = chosen().map(r => [r.doc, r.was, r.input.value.trim()]); } }], onclose: () => { stop.abort(); over(); } }), go = d.querySelector("footer .primary");
  count();
  pool(rows, 2, async r => {
    if (stop.signal.aborted) return;
    r.input.placeholder = "Reading";
    const slow = setTimeout(() => { r.input.placeholder = "Reading the scan"; }, 2500), t = await titleOf(r.doc, { signal: stop.signal, sure: 50 }).finally(() => clearTimeout(slow)).catch(e => { console.warn("title of", r.was, e.message); return null; });
    if (stop.signal.aborted) return;
    say.textContent = ++n < rows.length ? `Read ${n} of ${rows.length}` : "";
    r.title = t || "";
    r.input.placeholder = t === null ? "Could not be read" : "No title found";
    count();
  });
  await closed;
  for (const x of picked) await sync.rename(x[0], (x[2] = free(x[2], x[0])));
  if (picked.length) toast(picked.length === 1 ? "1 PDF renamed" : `${picked.length} PDFs renamed`, { action: "Undo", ms: 9000, run: async () => { for (const [doc, was] of picked) if (lib.docs.has(doc.id)) await sync.rename(doc, was); } });
  return picked.length;
}
