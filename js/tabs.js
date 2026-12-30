// The PDFs that are open. Each one has a tab, and one of them is in front, or the library is.
// The others keep their place, their zoom and what can be undone. Those used last also keep their PDF in memory and are
// back at once. The rest only keep the tab and are opened again when it is tapped, so that many tabs fit into an iPad.
import { h, clamp, debounce, cleanName, isIOS } from "./util.js";
import { btn, menu, askText } from "./ui.js";
import { db } from "./db.js";
import { lib } from "./lib.js";
import { sync } from "./sync.js";
import { auth } from "./auth.js";
import { pageList } from "./model.js";
import { Reader } from "./reader.js";

const AWAKE = isIOS ? 3 : 6, ROOM = isIOS ? 250e6 : 1500e6; // PDFs kept in memory: how many, and how large all together

export class Tabs {
  list = [];  // ids of the open PDFs, in the order of their tabs
  front = ""; // the one on the screen, "" while the library is shown
  #readers = new Map(); // id -> Reader, the one used last at the end
  #spots = new Map();   // id -> { at, S, fitted }: where it was, for those that are opened again
  #els = new Map();     // id -> its tab
  #turn = 0;     // only the latest wish counts
  #back = null;  // going back one step in the browser's history takes a moment
  #keep = false; // this window remembers the tabs for the next start

  constructor({ host, shelfHost, onopen, onshelf }) {
    Object.assign(this, { host, shelfHost, onopen, onshelf }); // onopen: a PDF comes to the front;  onshelf: the library does
    this.row = h(".tabs", { role: "tablist", "aria-label": "Open PDFs" });
    this.strip = h(".strip", this.row, btn("down", "All open PDFs", e => this.#all(e.currentTarget), { className: "ib every" }), btn("plus", "Open another PDF", e => this.#another(e.currentTarget), { className: "ib plus" }));
    this.row.addEventListener("wheel", e => { if (!e.deltaX && e.deltaY && !e.ctrlKey) { e.preventDefault(); this.row.scrollLeft += e.deltaY; } }, { passive: false });
    this.row.addEventListener("scroll", () => this.#fits(), { passive: true });
    new ResizeObserver(() => { this.#fits(); this.#sight(); }).observe(this.row);
    // Zooming beside the page, on the toolbar for example, would make the browser enlarge the whole app
    for (const t of ["gesturestart", "gesturechange"]) host.addEventListener(t, e => e.preventDefault(), { passive: false });
    host.addEventListener("wheel", e => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
    sync.waits = id => !!this.front && id !== this.front && this.list.includes(id); // while the library is shown nobody writes on them
    lib.on("change", id => this.#changed(id));
    addEventListener("keydown", e => { // in a browser window these keys belong to the browser, in the installed app they arrive here
      if (e.key !== "Tab" || !e.ctrlKey || !this.list.length || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      const i = this.list.indexOf(this.front), n = this.list.length;
      this.show(this.list[i < 0 ? 0 : (i + (e.shiftKey ? n - 1 : 1)) % n], { tool: this.#tool() });
    }, true);
    document.addEventListener("visibilitychange", () => { if (document.hidden && this.reader?.ready) { this.#spots.set(this.front, this.reader.spot); this.#store(); this.#store.flush(); } }); // the phone may stop the app at any moment
  }
  get reader() { return this.#readers.get(this.front) || null; }
  #tool() { return this.reader?.ready ? this.reader.pen.opts.tool : undefined; } // the pen stays in the hand from one PDF to the next

  // ---------- opening and changing ----------
  open(doc, at) {
    if (!this.list.includes(doc.id)) this.list.push(doc.id);
    return this.show(doc.id, at);
  }
  add(doc) { if (!this.list.includes(doc.id)) { this.list.push(doc.id); this.#draw(); this.#store(); } } // without looking at it now
  async openAll(docs) { // several at once: the first is shown, the others are fetched meanwhile
    this.list.push(...docs.map(d => d.id).filter(id => !this.list.includes(id)));
    await this.show(docs[0].id);
    for (const d of docs.slice(1)) if (!d.has && d.driveId && this.list.includes(d.id) && auth.connected && navigator.onLine !== false) await sync.download(d).catch(() => {});
  }
  async show(id, at = {}) {
    const doc = lib.docs.get(id), my = ++this.#turn, was = this.reader;
    if (!doc) return this.#forget(id);
    if (was && this.front === id && !was.closed) return was.ready && was.go(await this.#place(doc, at));
    if (was) this.#rest(was);
    if (this.#back) { await this.#back; if (my !== this.#turn) return; }
    this.front = id;
    this.onopen(doc);
    document.body.classList.add("reading");
    this.shelfHost.inert = true;
    if (!history.state?.reader) history.pushState({ reader: true }, "");
    let r = this.#readers.get(id);
    if (r && (r.key !== doc.base?.key || doc.stale)) { r.end({ keep: true }); r = null; } // there is a newer version
    const known = !!r;
    r ||= new Reader(this.host, this, doc);
    this.#readers.delete(id);
    this.#readers.set(id, r);
    this.#thin();
    this.#draw();
    if (at.key || at.page !== undefined) { at = await this.#place(doc, at); if (my !== this.#turn) return; }
    await (known ? r.wake(at) : r.open({ spot: this.#spots.get(id), ...at }));
    this.#store();
  }
  // Search knows the page of the original PDF, or the key of a note page. It may have moved since.
  async #place(doc, at) {
    if (at.key && at.page === undefined) return { ...at, page: Math.max(0, pageList(await lib.model(doc), doc.pages || 1).findIndex(p => p.key === at.key)) };
    if (at.page === undefined) return at;
    const i = pageList(await lib.model(doc), doc.pages || at.page + 1).findIndex(p => p.src === at.page);
    return i < 0 ? at : { ...at, page: i };
  }
  #rest(r, done) {
    if (r.ready) { this.#spots.set(r.doc.id, r.spot); r.rest(done); } else r.end({ keep: true }); // still loading: a download goes on by itself
  }
  #thin() { // the ones not used for the longest time give their memory back
    const all = () => [...this.#readers.values()], old = all().filter(r => r.doc.id !== this.front && !r.busy);
    while (old.length && (this.#readers.size > AWAKE || all().reduce((n, r) => n + (r.doc.base?.size || r.doc.size || 0), 0) > ROOM)) old.shift().end({ keep: true });
  }
  // Back to the library. The PDFs stay open.
  async leave(byHistory) {
    const r = this.reader;
    if (!this.front) return;
    this.#turn++;
    this.last = this.front;
    if (r) this.#rest(r, true);
    this.front = "";
    document.body.classList.remove("reading");
    this.shelfHost.inert = false;
    if (!byHistory && history.state?.reader) {
      this.#back = new Promise(ok => { addEventListener("popstate", ok, { once: true }); setTimeout(ok, 600); }).then(() => { this.#back = null; });
      history.back();
    }
    this.#draw();
    this.onshelf();
    this.#store();
    await this.#back;
  }
  async library(view, q) { await this.leave(); this.shelf.show(view, q); }
  forward() { if (!this.front && this.list.includes(this.last)) this.show(this.last); } // the browser's Forward, after Back led to the library
  async close(...ids) { // the PDF beside the one in front takes its place
    const old = this.list, i = old.indexOf(this.front), hit = i >= 0 && ids.includes(this.front), stays = x => !ids.includes(x), ends = ids.map(x => this.#readers.get(x)).filter(Boolean);
    const next = hit && (old.slice(i + 1).find(stays) || old.slice(0, i).reverse().find(stays));
    this.list = old.filter(stays);
    const done = next ? this.show(next, { tool: this.#tool() }) : hit ? this.leave() : this.#draw();
    for (const r of ends) r.end();
    for (const x of ids) this.#spots.delete(x);
    this.#store();
    sync.kick(); // one that was asleep may still have something for Drive
    await done;
  }
  async reload(id) {
    const r = this.#readers.get(id);
    if (r?.ready) this.#spots.set(id, r.spot);
    r?.end({ keep: true });
    this.front = "";
    await this.show(id);
  }
  ended(r) { if (this.#readers.get(r.doc.id) === r) this.#readers.delete(r.doc.id); }
  #forget(id) { // it is not in the library any more
    const r = this.#readers.get(id);
    this.list = this.list.filter(x => x !== id);
    this.#spots.delete(id);
    r?.end({ keep: true });
    this.#draw();
    this.#store();
  }
  #changed(id) {
    let names = false;
    for (const i of id ? [id] : [...this.list]) {
      if (!this.list.includes(i)) continue;
      const d = lib.docs.get(i), r = this.#readers.get(i);
      names = true;
      if (i === this.front) continue;
      if (!d || d.trash) this.#forget(i);
      else if (r && r.key !== d.base?.key) r.end({ keep: true }); // a newer version has arrived, or the download was removed
    }
    if (names) this.#draw();
  }

  // ---------- the tabs come back after the app was closed ----------
  async load() { // resolves with the PDF that was in front
    // Two windows of the app would overwrite each other's list: only the first one keeps it, and the second one after the first was closed
    let first = true;
    await new Promise(ok => {
      const mine = () => { if (!this.#keep) { this.#keep = true; if (!first) this.#store(); } ok(); };
      if (!navigator.locks) return mine();
      navigator.locks.request("inkshelf-tabs", () => { mine(); return new Promise(() => {}); }).catch(mine);
      setTimeout(() => { if (!this.#keep) first = false; ok(); }, 500);
    });
    const was = first && (await db.get("kv", "tabs"));
    if (!was) return "";
    const there = id => lib.docs.has(id) && !lib.docs.get(id).trash;
    this.list = [...new Set([...was.list.filter(there), ...this.list])];
    for (const [id, spot] of was.spots || []) if (there(id)) this.#spots.set(id, spot);
    this.#draw();
    // Not when opening it ended the app the last time
    return !was.trying && was.front && this.list.includes(was.front) && lib.docs.get(was.front).has ? was.front : "";
  }
  async again(id) { // opens it like that
    await db.update("kv", "tabs", t => ({ ...t, trying: true }));
    await this.show(id);
  }
  #store = debounce(() => { if (this.#keep) db.put("kv", "tabs", { list: this.list, front: this.front, spots: [...this.#spots] }).catch(() => {}); }, 120);

  // ---------- the strip ----------
  place(slot) { this.slot = slot; this.#draw(); } // where it is while the library is shown
  #draw() {
    const { row, strip, list, front } = this, slot = this.reader?.slot || this.slot, was = row.scrollLeft;
    if (slot && strip.parentNode !== slot) { slot.append(strip); row.scrollLeft = was; }
    document.body.classList.toggle("tabbed", list.length > 0);
    document.body.classList.toggle("many", list.length > 1);
    document.body.classList.toggle("several", list.length > 2);
    for (const [id, el] of this.#els) if (!list.includes(id)) { el.remove(); this.#els.delete(id); }
    let before = null;
    for (const id of list) {
      let el = this.#els.get(id);
      const name = cleanName(lib.docs.get(id)?.name), on = id === front;
      if (!el) this.#els.set(id, (el = this.#tab(id)));
      const [label, x] = el.children;
      if (label.textContent !== name) { label.textContent = label.title = name; x.title = "Close"; x.setAttribute("aria-label", `Close ${name}`); }
      el.classList.toggle("on", on);
      label.setAttribute("aria-selected", String(on));
      if (el.parentNode !== row || el.previousElementSibling !== before) before ? before.after(el) : row.prepend(el);
      before = el;
    }
    this.#fits();
    if (this.seen !== front) { this.seen = front; this.since = performance.now(); this.#sight(); }
  }
  #sight() { // the tab in front is not cut off
    const el = this.#els.get(this.front), { row } = this;
    if (el) row.scrollLeft = clamp(row.scrollLeft, el.offsetLeft + el.offsetWidth - row.clientWidth + 26, Math.max(0, el.offsetLeft - 26));
  }
  #fits() { // more tabs than fit: a button with the whole list, and the row fades out where it goes on
    const { row, strip } = this, left = row.scrollLeft, right = row.scrollWidth - row.clientWidth - left;
    strip.classList.toggle("full", row.scrollWidth > row.clientWidth + 2);
    row.style.setProperty("--before", left > 2 ? "22px" : "0px");
    row.style.setProperty("--after", right > 2 ? "22px" : "0px");
  }
  #tab(id) {
    const el = h(".tab", {
      onmousedown: e => { if (e.button === 1) e.preventDefault(); }, onauxclick: e => { if (e.button === 1) this.close(id); }, // the middle button, as in a browser
      oncontextmenu: e => { e.preventDefault(); this.#menu(el, id); },
    },
      h("button.tname", { type: "button", role: "tab", onclick: () => { // the tab in front opens its menu, but not with the second tap of a double tap
        if (id !== this.front) this.show(id, { tool: this.#tool() }); else if (performance.now() - this.since > 500) this.#menu(el, id);
      } }),
      btn("close", "Close", () => this.close(id)));
    return el;
  }
  async rename(d) { const v = await askText("Rename PDF", { value: cleanName(d.name), yes: "Rename" }); if (v?.trim()) await sync.rename(d, v.trim()); }
  #menu(a, id) {
    const d = lib.docs.get(id), rest = this.list.filter(x => x !== id), dir = lib.folders.get(lib.place(d.parent))?.name;
    menu(a, [
      { icon: "rename", label: "Rename", run: () => this.rename(d) },
      { icon: "folder", label: "Show in the library", hint: dir && `In the folder ${dir}`, run: async () => { await this.leave(); this.shelf.reveal(d); } },
      "-",
      { icon: "close", label: "Close", run: () => this.close(id) },
      rest.length > 0 && { icon: "close", label: rest.length === 1 ? "Close the other PDF" : `Close the other ${rest.length} PDFs`, run: () => this.close(...rest) },
      rest.length > 0 && { icon: "close", label: "Close all", run: () => this.close(...this.list) },
    ], { title: cleanName(d.name) });
  }
  #all(a) {
    menu(a, [
      ...this.list.map(id => ({ icon: "file", label: cleanName(lib.docs.get(id)?.name), on: id === this.front, run: () => this.show(id, { tool: this.#tool() }) })),
      "-", { icon: "close", label: "Close all", run: () => this.close(...this.list) },
    ], { title: `${this.list.length} open PDFs` });
  }
  #another(a) {
    const last = [...lib.docs.values()].filter(d => d.opened && !d.trash && !this.list.includes(d.id)).sort((x, y) => y.opened - x.opened).slice(0, 6);
    menu(a, [
      ...last.map(d => ({ icon: "file", label: cleanName(d.name), run: () => this.open(d) })), last.length > 0 && "-",
      { icon: "shelf", label: "Choose from the library", run: () => this.leave() },
      { icon: "drive", label: "Open from Google Drive", run: () => this.library("drive") },
      { icon: "device", label: "Open from this device", run: () => this.shelf.pick(false, true) },
    ], { title: "Open another PDF" });
  }
}
