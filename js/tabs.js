// The PDFs that are open. Each one has a tab, and one of them is in front, or the library is. Two of them can be seen side by side:
// then the one used last is in front, and the other one is awake beside it.
// The others keep their place, their zoom and what can be undone. Those used last also keep their PDF in memory and are
// back at once. The rest only keep the tab and are opened again when it is tapped, so that many tabs fit into an iPad.
import { h, clamp, debounce, cleanName, fmtAgo, canPair, isIOS, isWebKit } from "./util.js";
import { btn, icon, menu, toast, fileRow } from "./ui.js";
import { db, settings } from "./db.js";
import { appear, fly } from "./motion.js";
import { palmed } from "./pen.js?87";
import { lib } from "./lib.js";
import { sync } from "./sync.js";
import { auth } from "./auth.js";
import { pageList } from "./model.js";
import { Reader } from "./reader.js?87";
import { renameOne } from "./naming.js";

export const LIMITS = [[0, "All open PDFs"], [10, "The 10 used last"], [8, "The 8 used last"], [6, "The 6 used last"], [5, "The 5 used last"], [4, "The 4 used last"], [3, "The 3 used last"]]; // tabs that are seen
const AWAKE = isIOS ? 3 : 6, ROOM = isIOS ? 250e6 : 1500e6; // PDFs kept in memory: how many, and how large all together

export class Tabs {
  list = [];  // ids of the open PDFs, in the order of their tabs
  used = [];  // the same, the one used last at the beginning
  front = ""; // the one on the screen, "" while the library is shown
  waiting = ""; // the PDF that gets another one beside it, as soon as one is opened in the library
  pair = null; // two PDFs side by side: [left (or above), right (or below)]. It stays until one of them is closed, also while the library is shown
  #readers = new Map(); // id -> Reader, the one used last at the end
  #spots = new Map();   // id -> { at, S, fitted }: where it was, for those that are opened again
  #els = new Map();     // id -> its tab
  #turn = 0;     // only the latest wish counts
  #back = null;  // going back one step in the browser's history takes a moment
  #keep = false; // this window remembers the tabs for the next start

  constructor({ host, shelfHost, onopen, onshelf }) {
    Object.assign(this, { host, shelfHost, onopen, onshelf }); // onopen: a PDF comes to the front;  onshelf: the library does
    this.row = h(".tabs", { role: "tablist", "aria-label": "Open PDFs" });
    this.every = h("button.ib.every", { type: "button", title: "All open PDFs", "aria-label": "All open PDFs", onclick: e => this.#all(e.currentTarget) }, (this.more = h("span")), icon("down"));
    this.strip = h(".strip", btn("clock", "Recently used", e => this.#recent(e.currentTarget), { className: "ib lately" }), this.row, this.every, btn("plus", "Open another PDF", e => this.#another(e.currentTarget), { className: "ib plus" }));
    this.row.addEventListener("wheel", e => { if (!e.deltaX && e.deltaY && !e.ctrlKey) { e.preventDefault(); this.row.scrollLeft += e.deltaY; } }, { passive: false });
    this.row.addEventListener("scroll", () => this.#fits(), { passive: true });
    new ResizeObserver(() => { this.#fits(); this.#sight(); }).observe(this.row);
    // Above two PDFs: the way back, the tabs of both, and how they stand
    this.bar = h("header.splitbar", btn("back", "Library", () => this.leave()), (this.barSlot = h(".tabslot")), h(".grow"), btn("swap", "Change sides", () => this.#swap()), (this.turner = btn("stack", "", () => this.#turnPair())));
    this.divider = h(".divider", { role: "separator", tabIndex: 0, "aria-label": "Between the two PDFs", onpointerdown: e => this.#divide(e), ondblclick: () => this.#share(0.5, true), onkeydown: e => { const d = { ArrowLeft: -0.05, ArrowUp: -0.05, ArrowRight: 0.05, ArrowDown: 0.05 }[e.key]; if (d) { e.preventDefault(); e.stopPropagation(); this.#share(settings.share + d, true); } } }, h("i"));
    addEventListener("resize", () => { if (this.pair && !canPair()) this.single(); else this.#lay(); });
    // Zooming beside the page, on the toolbar for example, would make the browser enlarge the whole app
    for (const t of ["gesturestart", "gesturechange"]) host.addEventListener(t, e => e.preventDefault(), { passive: false });
    host.addEventListener("wheel", e => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
    sync.tabbed = id => this.list.includes(id);
    sync.waits = id => !!this.front && this.list.includes(id); // also one that is just being opened. While the library is shown nobody writes on them
    lib.on("change", id => this.#changed(id));
    addEventListener("keydown", e => { // in a browser window these keys belong to the browser, in the installed app they arrive here
      if (e.key !== "Tab" || !e.ctrlKey || !this.list.length || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      const all = this.#shown(), i = all.indexOf(this.front), n = all.length; // those that are seen: then they stay the same
      this.show(all[i < 0 ? 0 : (i + (e.shiftKey ? n - 1 : 1)) % n], { tool: this.#tool() });
    }, true);
    document.addEventListener("visibilitychange", () => { if (document.hidden && this.front) { for (const r of this.awake) if (r.ready) this.#spots.set(r.doc.id, r.spot); this.#store(); this.#store.flush(); } }); // the phone may stop the app at any moment
  }
  get reader() { return this.#readers.get(this.front) || null; }
  get awake() { return [...this.#readers.values()].filter(r => !r.resting && !r.closed); } // on the screen: none, one or two
  #seen(id) { return !!this.front && (id === this.front || !!this.pair?.includes(id)); }
  #tool() { return this.reader?.ready ? this.reader.pen.opts.tool : undefined; } // the pen stays in the hand from one PDF to the next

  // ---------- opening and changing ----------
  open(doc, at) {
    if (this.waiting && this.waiting !== doc.id && canPair()) return this.join(doc, this.waiting);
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
    const doc = lib.docs.get(id), was = this.#readers.get(id);
    if (!doc) return this.#forget(id);
    if (was && this.#seen(id) && !was.closed && !was.resting) { this.focus(id); return was.ready && was.go(await this.#place(doc, at)); } // it is on the screen already
    const my = ++this.#turn, spot = this.front ? null : this.shelf?.spot(id), fresh = !this.front || !this.pair; // spot: its cover on the shelf
    if (this.pair && !this.pair.includes(id)) { // it takes the place of the one used last
      const out = [this.front, this.last].find(x => this.pair.includes(x)) || this.pair[1];
      this.pair = this.pair.map(x => (x === out ? id : x));
    }
    this.waiting = "";
    this.asks?.close();
    const both = this.pair || [id];
    for (const r of this.awake) if (!both.includes(r.doc.id)) this.#rest(r);
    if (this.#back) { await this.#back; if (my !== this.#turn) return; }
    this.front = id;
    this.#use(id);
    this.onopen(doc);
    document.body.classList.add("reading");
    if (fresh) this.#come = { id, first: !this.shelfHost.inert };
    fly(spot, true);
    this.shelfHost.inert = true;
    if (!history.state?.reader) history.pushState({ reader: true }, "");
    const other = both.find(x => x !== id);
    await Promise.all([this.#bring(id, at, my), other && lib.docs.has(other) && this.#bring(other, {}, my)]);
    if (this.front === id) this.focus(id);
    this.#store();
  }
  #come = null; // the PDF that is just being opened: it fades in
  #arrive(r) { const c = this.#come; if (c?.id !== r.doc.id) return; this.#come = null; appear(r.host, c.first ? 160 : 130); }
  async #bring(id, at, my) { // on the screen
    const doc = lib.docs.get(id);
    let r = this.#readers.get(id);
    if (r && !r.resting && !r.closed) { this.#lay(); this.#draw(); return; }
    if (r && (r.key !== doc.base?.key || doc.stale)) { r.end({ keep: true }); r = null; } // there is a newer version
    const known = !!r;
    r ||= new Reader(this.host, this, doc);
    this.#readers.delete(id);
    this.#readers.set(id, r);
    this.#thin();
    this.#lay();
    this.#draw();
    this.#arrive(r);
    if (at.key || at.page !== undefined) { at = await this.#place(doc, at); if (r.closed || (my !== this.#turn && !this.#seen(id))) return; }
    await (known ? r.wake(at) : r.open({ spot: this.#spots.get(id), ...at }));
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
    const all = () => [...this.#readers.values()], old = all().filter(r => !this.#seen(r.doc.id) && !r.busy);
    while (old.length && (this.#readers.size > AWAKE || all().reduce((n, r) => n + (r.doc.base?.size || r.doc.size || 0), 0) > ROOM)) old.shift().end({ keep: true });
  }
  // Back to the library. The PDFs stay open.
  async leave(byHistory, going) { // going: another place than the shelf is shown next
    if (!this.front) return;
    this.#turn++;
    this.last = this.front;
    for (const r of this.awake) this.#rest(r, true);
    this.front = "";
    this.#lay();
    document.body.classList.remove("reading");
    this.shelfHost.inert = false;
    if (!byHistory && history.state?.reader) {
      this.#back = new Promise(ok => { addEventListener("popstate", ok, { once: true }); setTimeout(ok, 600); }).then(() => { this.#back = null; });
      history.back();
    }
    this.#draw();
    this.onshelf();
    if (!going && !(byHistory && isWebKit)) { fly(this.shelf.spot(this.last), false); appear(this.shelf.main); } // Safari moves the page itself when somebody swipes
    this.#store();
    await this.#back;
  }
  async library(view, q) { await this.leave(false, !!view); this.shelf.show(view, q); }
  forward() { if (!this.front && this.list.includes(this.last)) this.show(this.last); } // the browser's Forward, after Back led to the library
  async close(...ids) { // the PDF beside the one in front takes its place
    const old = this.list, i = old.indexOf(this.front), hit = i >= 0 && ids.includes(this.front), stays = x => !ids.includes(x), ends = ids.map(x => this.#readers.get(x)).filter(Boolean);
    const next = hit && (this.pair?.find(stays) || (settings.tabs && this.used.find(x => old.includes(x) && stays(x))) || old.slice(i + 1).find(stays) || old.slice(0, i).reverse().find(stays)); // of two side by side the other one stays. With a limit it is the one used before
    if (this.pair && !this.pair.every(stays)) this.pair = null;
    this.list = old.filter(stays);
    const done = next ? this.show(next, this.#readers.get(next)?.resting === false ? {} : { tool: this.#tool() }) : hit ? this.leave() : void (this.#lay(), this.#draw());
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
    await this.#bring(id, {}, this.#turn);
  }

  // ---------- two PDFs side by side ----------
  // The other one: chosen from those that are open, those read last, or the library
  beside(a) {
    const row = d => ({ icon: "file", label: cleanName(d.name), run: () => this.join(d) }), open = this.list.filter(x => x !== this.front).map(x => lib.docs.get(x)).filter(Boolean), last = this.#lately(6);
    menu(a, [...open.map(row), open.length > 0 && last.length > 0 && "-", ...last.map(row), (open.length > 0 || last.length > 0) && "-",
      { icon: "shelf", label: "Choose from the library", run: () => { this.waiting = this.front; this.leave(); this.asks = toast("Open the PDF that you want beside this one.", { ms: 9000 }); } }], { title: "Open beside this PDF" });
  }
  other(a, id) { // of two side by side: another PDF on this side
    this.focus(id);
    const row = d => ({ icon: "file", label: cleanName(d.name), run: () => this.open(d) }), open = this.list.filter(x => !this.#seen(x)).map(x => lib.docs.get(x)).filter(Boolean), last = this.#lately(6);
    menu(a, [{ icon: "rename", label: "Rename", run: () => this.rename(lib.docs.get(id)) }, "-", ...open.map(row), open.length > 0 && last.length > 0 && "-", ...last.map(row), (open.length > 0 || last.length > 0) && "-", { icon: "shelf", label: "Choose from the library", run: () => this.leave() }], { title: "Open on this side" });
  }
  under(x, y) { // the PDF at this place on the screen is the one that is meant
    const r = this.awake.find(r => { const q = r.host.getBoundingClientRect(); return x >= q.left && x < q.right && y >= q.top && y < q.bottom; });
    if (r) this.focus(r.doc.id);
    return r || this.reader;
  }
  async join(doc, front = this.front || this.last) { // doc beside the one in front
    if (!canPair() || !front || !this.list.includes(front) || front === doc.id) return this.open(doc);
    if (!this.list.includes(doc.id)) this.list.push(doc.id);
    this.pair = [front, doc.id];
    this.#lay();
    await this.show(doc.id);
  }
  both(a, b) { this.add(a); return this.join(b, a.id); } // from the library
  single(id = this.front) { // only this one, the tab of the other one stays
    if (!this.pair) return;
    const other = this.pair.find(x => x !== id), r = this.#readers.get(other);
    if (this.front) this.focus(id);
    this.pair = null;
    if (this.front && r && !r.resting && !r.closed) this.#rest(r);
    this.#lay();
    this.#draw();
    this.#store();
  }
  focus(id, e) { // the one that is used now. A hand that rests on the other one while writing does not count
    if (!this.#seen(id) || (e?.pointerType === "touch" && palmed())) return;
    if (id !== this.front) { this.front = id; this.#use(id); this.#draw(); this.#store(); }
    for (const r of this.awake) r.focus(r.doc.id === id);
  }
  #lately(n) { return [...lib.docs.values()].filter(d => d.opened && !d.trash && !lib.archived(d) && !this.list.includes(d.id)).sort((x, y) => y.opened - x.opened).slice(0, n); }
  #swap() { this.pair?.reverse(); settings.set("share", 1 - settings.share); this.#lay(); this.#store(); }
  get stacked() { return settings.stack === "auto" ? innerHeight > innerWidth : settings.stack === "yes"; } // one above the other: on an iPad held upright, or as it was chosen
  #turnPair() { const to = !this.stacked; settings.set("stack", to === innerHeight > innerWidth ? "auto" : to ? "yes" : "no"); this.#lay(); }
  #lay() { // where everything is
    const { host, pair, bar, divider } = this, two = !!pair && !!this.front, stack = two && this.stacked;
    document.body.classList.toggle("paired", two);
    host.classList.toggle("stacked", stack);
    if (two && bar.parentNode !== host) host.append(bar, divider);
    if (!two) { bar.remove(); divider.remove(); }
    for (const r of this.#readers.values()) { r.host.classList.toggle("one", two && r.doc.id === pair[0]); r.host.classList.toggle("two", two && r.doc.id === pair[1]); }
    if (!two) return;
    const t = stack ? "Side by side" : "One above the other";
    if (this.turner.title !== t) { this.turner.replaceChildren(icon(stack ? "split" : "stack")); this.turner.title = t; this.turner.setAttribute("aria-label", t); }
    divider.setAttribute("aria-orientation", stack ? "horizontal" : "vertical");
    this.#share(settings.share);
  }
  #share(v, keep) { // how much of the room the first one has
    v = clamp(v, 0.25, 0.75);
    if (Math.abs(v - 0.5) < 0.02) v = 0.5;
    this.host.style.setProperty("--one", `${v}fr`);
    this.host.style.setProperty("--other", `${1 - v}fr`);
    this.divider.setAttribute("aria-valuenow", Math.round(v * 100));
    if (keep) settings.set("share", v);
  }
  #divide(e) {
    if (e.button) return;
    e.preventDefault();
    const { host, divider } = this, r = host.getBoundingClientRect(), stack = this.stacked, top = this.bar.offsetHeight, at = m => (stack ? (m.clientY - r.top - top) / (r.height - top) : (m.clientX - r.left) / r.width);
    let v = settings.share, frame = 0;
    const move = m => { v = at(m); frame ||= requestAnimationFrame(() => { frame = 0; this.#share(v); host.classList.toggle("closing", v < 0.14 || v > 0.86); }); };
    const end = m => {
      cancelAnimationFrame(frame);
      for (const [t, f] of [["pointermove", move], ["pointerup", end], ["pointercancel", end]]) divider.removeEventListener(t, f);
      host.classList.remove("closing", "dividing");
      if (m.type === "pointerup" && (v < 0.14 || v > 0.86)) { this.#share(0.5, true); return this.single(this.pair[v < 0.14 ? 1 : 0]); } // pushed to the edge: only one is left
      this.#share(v, true);
    };
    divider.setPointerCapture(e.pointerId);
    host.classList.add("dividing");
    for (const [t, f] of [["pointermove", move], ["pointerup", end], ["pointercancel", end]]) divider.addEventListener(t, f);
  }
  ended(r) { if (this.#readers.get(r.doc.id) === r) this.#readers.delete(r.doc.id); }
  #forget(id) { // it is not in the library any more
    const r = this.#readers.get(id);
    this.list = this.list.filter(x => x !== id);
    this.#spots.delete(id);
    r?.end({ keep: true });
    if (this.pair?.includes(id)) { this.pair = null; this.#lay(); }
    this.#draw();
    this.#store();
  }
  #changed(id) {
    let names = false;
    for (const i of id ? [id] : [...this.list]) {
      if (!this.list.includes(i)) continue;
      const d = lib.docs.get(i), r = this.#readers.get(i);
      names = true;
      if (this.#seen(i)) continue;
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
    this.used = [...new Set([...this.used, ...(was.used || [])])].filter(id => this.list.includes(id));
    for (const [id, spot] of was.spots || []) if (there(id)) this.#spots.set(id, spot);
    if (canPair() && was.pair?.length === 2 && was.pair.every(id => this.list.includes(id))) this.pair = was.pair;
    this.#draw();
    // Not when opening it ended the app the last time
    return !was.trying && was.front && this.list.includes(was.front) && lib.docs.get(was.front).has ? was.front : "";
  }
  async again(id) { // opens it like that
    await db.update("kv", "tabs", t => ({ ...t, trying: true }));
    await this.show(id);
  }
  #store = debounce(() => { if (this.#keep) db.put("kv", "tabs", { list: this.list, used: this.used, front: this.front, pair: this.pair, spots: [...this.#spots] }).catch(() => {}); }, 120);

  // ---------- the strip ----------
  #use(id) { this.used = [id, ...this.used.filter(x => x !== id && this.list.includes(x))]; }
  // The tabs that are seen: all, or with a limit those used last, in the order in which they always stand. The ones on the screen are among them
  #shown() {
    const { list } = this, most = settings.tabs;
    if (!most || list.length <= most) return list;
    const few = [...new Set([...(this.front && this.pair ? this.pair : []), this.front, ...this.used, ...[...list].reverse()])].filter(id => list.includes(id)).slice(0, most);
    return list.filter(id => few.includes(id));
  }
  async limit(n) { await settings.set("tabs", n); this.#draw(); }
  place(slot) { this.slot = slot; this.#draw(); } // where it is while the library is shown
  #draw() {
    const { row, strip, front } = this, list = this.#shown(), rest = this.list.length - list.length, slot = this.pair && front ? this.barSlot : this.reader?.slot || this.slot, was = row.scrollLeft;
    if (slot && strip.parentNode !== slot) { slot.append(strip); row.scrollLeft = was; }
    this.more.textContent = rest ? `+${rest}` : "";
    strip.classList.toggle("fewer", rest > 0);
    document.body.classList.toggle("tabbed", list.length > 0);
    document.body.classList.toggle("many", list.length > 1);
    document.body.classList.toggle("several", list.length > 2);
    for (const [id, el] of this.#els) if (!list.includes(id)) { el.remove(); if (!this.list.includes(id)) this.#els.delete(id); }
    let before = null;
    for (const id of list) {
      let el = this.#els.get(id);
      const name = cleanName(lib.docs.get(id)?.name), on = id === front;
      if (!el) this.#els.set(id, (el = this.#tab(id)));
      const [label, x] = el.children;
      if (label.textContent !== name) { label.textContent = label.title = name; x.title = "Close"; x.setAttribute("aria-label", `Close ${name}`); }
      el.classList.toggle("on", on);
      el.classList.toggle("beside", !on && this.#seen(id));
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
  rename(d) { return renameOne(d); }
  #menu(a, id) {
    const d = lib.docs.get(id), rest = this.list.filter(x => x !== id), two = this.pair && this.#seen(id), dir = lib.folders.get(lib.place(d.parent))?.name;
    menu(a, [
      { icon: "rename", label: "Rename", run: () => this.rename(d) },
      { icon: "folder", label: "Show in the library", hint: dir && `In the folder ${dir}`, run: async () => { await this.leave(); this.shelf.reveal(d); } },
      two ? { icon: "whole", label: "Only this PDF", hint: "The other one keeps its tab", run: () => this.single(id) } : canPair() && this.front && (id === this.front ? { icon: "split", label: "Open another PDF beside it", run: () => this.beside(a) } : { icon: "split", label: "Open beside", hint: `Beside ${cleanName(lib.docs.get(this.front)?.name)}`, run: () => this.join(d) }),
      "-",
      { icon: "close", label: "Close", run: () => this.close(id) },
      rest.length > 0 && { icon: "close", label: rest.length === 1 ? "Close the other PDF" : `Close the other ${rest.length} PDFs`, run: () => this.close(...rest) },
      rest.length > 0 && { icon: "close", label: "Close all", run: () => this.close(...this.list) },
      rest.length > 1 && "-", rest.length > 1 && this.#limits(),
    ], { title: cleanName(d.name) });
  }
  #limits() { return { icon: "tabs", label: "Tabs shown", hint: settings.tabs ? `The ${settings.tabs} used last` : "All open PDFs", items: LIMITS.map(([n, label]) => ({ icon: "tabs", label, on: settings.tabs === n, run: () => this.limit(n) })) }; }
  #all(a) { // first those without a tab, the one used last at the top
    const row = id => ({ icon: "file", label: cleanName(lib.docs.get(id)?.name), on: id === this.front, run: () => this.show(id, { tool: this.#tool() }) }), seen = this.#shown(), rest = this.list.filter(id => !seen.includes(id)), at = id => (this.used.indexOf(id) + 1 || 1e6);
    menu(a, [
      ...rest.sort((x, y) => at(x) - at(y)).map(row), rest.length > 0 && "-", ...seen.map(row),
      "-", this.#limits(),
      rest.length > 0 && { icon: "close", label: rest.length === 1 ? "Close the one without a tab" : `Close the ${rest.length} without a tab`, run: () => this.close(...rest) },
      { icon: "close", label: "Close all", run: () => this.close(...this.list) },
    ], { title: `${this.list.length} open PDFs` });
  }
  #recent(a) { // the last 20, also those that are open now
    const now = new Set(this.list), list = lib.recent(20);
    menu(a, [
      ...list.map(d => ({ icon: now.has(d.id) ? "tabs" : "file", label: cleanName(d.name), hint: `${now.has(d.id) ? "Open, " : ""}${fmtAgo(d.opened)}`, on: d.id === this.front, run: () => (now.has(d.id) ? this.show(d.id, { tool: this.#tool() }) : this.open(d)) })),
      !list.length && h("p.empty", "PDFs that you open are listed here."), list.length > 0 && "-",
      { icon: "clock", label: "Show them in the library", run: () => this.library("recent") },
    ].filter(Boolean), { title: "Recently used" });
  }
  #another(a) {
    const last = this.#lately(6);
    menu(a, [
      ...last.map(d => ({ icon: "file", label: cleanName(d.name), run: () => this.open(d) })), last.length > 0 && "-",
      { icon: "shelf", label: "Choose from the library", run: () => this.leave() },
      { icon: "drive", label: "Open from Google Drive", run: () => this.library("drive") },
      fileRow({ icon: "device", label: "Open from this device", accept: "application/pdf,.pdf", multiple: true, onfiles: files => this.shelf.importFiles(files, true) }),
    ], { title: "Open another PDF" });
  }
}
