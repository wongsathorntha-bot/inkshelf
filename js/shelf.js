// The library, the Drive browser, search and settings.
import { h, fill, fmtBytes, fmtAgo, cleanName, debounce, canPair, isIOS, isWebKit, isStandalone, inApp, isTouch, PREVIEW } from "./util.js";
import { btn, icon, pdfSign, toast, menu, dialog, ask, askText, chooseFiles, fileRow } from "./ui.js";
import { db, settings } from "./db.js";
import { unpacked } from "./files.js";
import { lib, byName } from "./lib.js";
import { sync, APP_FOLDER, FULL, TINTS, PAINTS } from "./sync.js";
import { auth } from "./auth.js";
import { lock, WHEN } from "./lock.js";
import { LIMITS } from "./tabs.js?89";
import { drive, FOLDER, SHORTCUT, PDF } from "./drive.js";
import { peek, kept } from "./peek.js";
import { indexer, searchAll, searchNames, hitWords } from "./search.js";
import { exportDoc, canShare } from "./reader.js?89";
import { showWays, waysHint } from "./ways.js";
import { setupView, connectDevice, siteBox, friendsDialog, whoDialog, ownerDialog, wrongAccount, outsideDialog } from "./setup.js";
import { newNotebook, choosePaper } from "./notebook.js";
import { newFolders } from "./folders.js";
import { backup, OFTEN } from "./backup.js";
import { backupRows, backupLine } from "./backupview.js";
import { renameOne, renameMany, nameAll, wantsName } from "./naming.js";
import { shrinker, chooseSize, askSmaller } from "./shrink.js";
import { showProps } from "./props.js";
import { hasBoxes } from "./paper.js";
import { tags } from "./tags.js";
import { kit } from "./kit.js";
import { enter, dress, asked } from "./motion.js";
import { drawn, inWords, says } from "./signs.js";
import { FACES, family } from "./type.js";
import { flag, editTag, tagPdfs, choosePdfs } from "./tagging.js";

export const VERSION = "6.0.3", NAME = "";
export const HOME = "OVRA Drive"; // the library, with its folders
const LOOSE = "Not in a folder"; // with all folders at the left: the PDFs beside the folders
const narrow = () => innerWidth <= 700; // a phone: no sidebar
const SHOWN = 200; // search results on one screen
const urls = new Map(); // cover pictures
const near = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { near.unobserve(e.target); coverSoon(e.target); } }, { rootMargin: "500px" });
const coverQ = [];
let coverBusy = 0;
function coverSoon(el) { // a few covers at a time: a library of thousands must not decode them all at once
  if (!el.load) return;
  coverQ.push(el);
  coverPump();
}
function coverPump() {
  while (coverBusy < 3 && coverQ.length) {
    const el = coverQ.shift(), run = el.load;
    if (!run) continue;
    el.load = null;
    coverBusy++;
    Promise.resolve(run()).finally(() => { coverBusy--; coverPump(); });
  }
}

let refused = 0; // how often Drive's own preview pictures did not load here
const picture = src => new Promise(ok => { // resolves with the loaded picture, or null
  const url = typeof src === "string" ? src : URL.createObjectURL(src), im = h("img", { alt: "", decoding: "async", referrerPolicy: "no-referrer" }), late = setTimeout(() => end(null), 9000);
  const end = r => { clearTimeout(late); if (url !== src) setTimeout(() => URL.revokeObjectURL(url), 5000); ok(r); };
  im.draggable = false;
  im.onload = () => end(im);
  im.onerror = () => end(null);
  im.src = url;
});
const sample = t => { document.fonts.load(`12px ${family(t.ff)}`, "A").catch(() => {}); return h("span.sample", { style: { fontFamily: family(t.ff), fontSize: `${Math.min(22, Math.max(12, t.fs))}px`, color: t.c, background: t.bg || "#fff", fontWeight: t.b ? 700 : 400, fontStyle: t.i ? "italic" : "", textDecoration: `${t.u ? "underline " : ""}${t.s ? "line-through" : ""}` } }, `${FACES[t.ff].name} ${t.fs}`); }; // how new text boxes begin
const visible = el => { const r = el.isConnected && el.getBoundingClientRect(); return !!r && r.bottom > -700 && r.top < innerHeight + 700; };

const dyed = (el, c) => { if (c) { el.classList.add("dyed"); el.style.setProperty("--tint", c); } return el; }, dye = (el, id) => dyed(el, id && lib.folders.has(id) && (lib.folders.get(id).color || PAINTS[0])); // a folder in its colour. Without one of its own it is light blue

export class Shelf {
  came = ""; // the view before this one
  view = "all"; // all (InkShelf Drive) | f:<folder id> | t:<tag> | device | drive | search | settings | s:<a page of the settings> | setup
  here = ""; // the folder looked at last ("" is the top): PDFs that are added go there
  open = new Set([""]); // folders unfolded in the sidebar
  folded = new Set(); // with all folders at the left: those that are folded up
  picked = null; // while selecting: PDF ids and "f:" + folder ids
  dragging = null; // the same, while they are dragged
  constructor(host, pdfs) {
    this.host = host;
    this.pdfs = pdfs; // the open PDFs and their tabs
    this.openDoc = (doc, at) => pdfs.open(doc, at);
    this.main = h("main.main", { id: "main" });
    const slot = h(".tabslot");
    this.rail = h("nav.rail", { "aria-label": "Library" });
    this.tabs = h("nav.tabbar", { "aria-label": "Sections" });
    const grip = h(".railgrip", { role: "separator", tabIndex: 0, "aria-orientation": "vertical", "aria-label": "Width of the left side", title: "Drag to make the left side wider. Double click: as before", onpointerdown: e => this.#widen(e), ondblclick: () => this.#wide(0, true), onkeydown: e => { const d = { ArrowLeft: -16, ArrowRight: 16 }[e.key]; if (d) { e.preventDefault(); this.#wide(this.rail.offsetWidth + d, true); } } });
    fill(host, h(".shelf", h(".openrow", h("span", "Open PDFs"), slot), this.rail, this.main, this.tabs, grip));
    if (settings.rail === false) this.rail.parentNode.classList.add("norail");
    this.#wide(settings.sideWide);
    matchMedia("(max-width: 700px)").addEventListener("change", () => { this.#drawer(false); this.#refresh(); });
    pdfs.place(slot);
    // A tap goes to what is below the finger when it comes down and still there when it leaves. So nothing is exchanged in between, however much is syncing
    let press = 0, due = false; // until when
    host.addEventListener("pointerdown", () => { press = performance.now() + 1500; }, true);
    for (const [t, ms] of [["pointerup", 400], ["pointercancel", 60]]) addEventListener(t, () => { press &&= performance.now() + ms; }, true); // the click comes after it, on an iPhone sometimes a little later
    host.addEventListener("click", () => { press = 0; }, true);
    const calm = f => { if (performance.now() < press || this.dragging) setTimeout(calm, 40, f); else f(); };
    let timer = 0, pause = 120; // redraw soon after a change, but never spend more than a fraction of the time on it
    const draw = () => { const t = performance.now(); timer = 0; this.#refresh(); pause = Math.max(120, (performance.now() - t) * 8); };
    const soon = () => { if (this.dragging) return; timer ||= setTimeout(calm, pause, draw); };
    lib.on("change", soon); lib.on("text", soon); tags.on("change", soon);
    const side = () => { if (due) return; due = true; calm(() => { due = false; this.#rail(); this.#chip(); }); };
    sync.on("status", side); indexer.on("change", side);
    for (const x of [backup, lock, kit]) x.on("change", () => { side(); if (this.#inSet) soon(); });
    let warned = 0; // a backup that runs by itself and fails must not fail quietly
    for (const x of [backup, lock]) x.on("change", () => { if (!backup.error || !backup.alone || backup.busy || lock.locked || Date.now() - warned < 20 * 36e5) return; warned = Date.now(); seen(() => { if (backup.error && !this.#inSet) toast(`Backup: ${backup.error}`, { kind: "bad", ms: 20000, action: "Settings", run: () => this.pdfs.library("s:backup") }); }); });
    sync.on("progress", id => this.#tileStatus(id));
    sync.on("notice", t => toast(t, { ms: 9000 }));
    const seen = f => { if (!document.hidden) return f(); const on = () => { if (document.hidden) return; document.removeEventListener("visibilitychange", on); f(); }; document.addEventListener("visibilitychange", on); }; // a message waits until somebody looks
    sync.on("arrived", docs => this.#arrived(docs, seen));
    sync.on("nearby", files => seen(() => this.#nearby(files)));
    sync.on("folder", ({ old, id }) => { // it is in Drive now and got its lasting id
      if (this.view === `f:${old}`) this.view = `f:${id}`;
      if (this.here === old) this.here = id;
      if (this.open.delete(old)) this.open.add(id);
      if (this.picked?.delete(`f:${old}`)) this.picked.add(`f:${id}`);
    });
    let told = 0;
    lib.on("trouble", e => { if (Date.now() - told < 20000) return; told = Date.now(); toast(e.name === "QuotaExceededError" ? "This device is out of space, so your latest writing is not stored yet. Free some space: it is tried again every few seconds." : "Your latest writing could not be stored on this device. Trying again.", { kind: "bad", ms: 12000 }); });
    let held = 0; // while something is dragged, the browser reports it all the time. When it stops and the mouse moves freely, the end got lost.
    addEventListener("dragstart", () => { held = performance.now(); }, true);
    addEventListener("dragover", () => { held = performance.now(); }, true);
    addEventListener("pointermove", e => { if (this.dragging && !e.buttons && performance.now() - held > 1200) this.#dropped(); });
    document.addEventListener("keydown", e => { if (e.key === "Escape" && this.picked && !document.querySelector("dialog, .menu")) { this.picked = null; this.#library(true); } });
    let on = auth.connected;
    auth.on("change", () => { if (on !== auth.connected) { on = auth.connected; this.show(this.view === "setup" ? "all" : this.view); } }); // not when the sign-in is only renewed
  }
  show(view = this.view, extra, back) {
    if (view === "archive" && lib.archive) view = `f:${lib.archive.id}`;
    if (view.startsWith("f:")) view = `f:${sync.now(view.slice(2))}`;
    if ((view.startsWith("f:") && !lib.place(view.slice(2))) || (view.startsWith("t:") && !tags.get(view.slice(2)))) view = "all";
    const same = view === this.view, was = this.view;
    if (!same) { this.picked = null; if (!back) history.pushState({ view }, ""); } // so that going back leads to the folder before
    this.view = view;
    if (!same) { this.came = was; if (!(back && isWebKit) || this.own) enter(this.main, this.#way(was, view)); this.own = false; } // when somebody swipes back, Safari moves the page itself
    if (view === "all" || view === "loose" || view.startsWith("f:")) { this.here = view.startsWith("f:") && !lib.inArchive(view.slice(2)) ? view.slice(2) : ""; for (const f of lib.path(this.here)) { this.open.add(f.id); if (f.id !== this.here) this.folded.delete(f.id); } }
    this.#drawer(false);
    this.#rail();
    if (PREVIEW && (view === "drive" || view === "setup")) this.#noDrive();
    else if (view === "drive") this.#drive(extra);
    else if (view === "search") this.#search(extra);
    else if (this.#inSet) return this.#settings();
    else if (view === "setup") this.#setup(extra?.friend || auth.apart || auth.fresh);
    else return this.#library(same);
    this.main.scrollTop = 0;
  }
  #way(a, b) { // further in, back out, or somewhere else
    const deep = v => (v === "settings" ? [1, 0] : v.startsWith("s:") || v === "setup" ? [1, 1] : v === "all" ? [2, 0] : v.startsWith("f:") ? [2, lib.path(v.slice(2)).length] : [0, 0]), [p, m] = deep(a), [q, n] = deep(b);
    return p === q ? Math.sign(n - m) : 0;
  }
  #up() { if ((this.came === "settings" || (this.view === "setup" && this.came.startsWith("s:"))) && history.state?.view === this.view) { this.own = true; history.back(); } else this.show("settings"); }
  spot(id) { // where the cover of a PDF is on the screen, for the movement when it is opened or closed
    const el = this.main.querySelector(`[data-id="${CSS.escape(id)}"] .cover`), pic = el?.querySelector("img"), r = (pic || el)?.getBoundingClientRect(), m = this.main.getBoundingClientRect();
    return r && r.width > 8 && r.height > 8 && r.bottom > m.top + 20 && r.top < m.bottom - 20 ? { rect: r, src: pic?.currentSrc || pic?.src || "" } : null;
  }
  back(view) { if (view !== this.view) this.show(view, undefined, true); }
  reveal(d) { // the folder a PDF is in, scrolled to it
    const place = lib.place(d.parent);
    this.show(place ? `f:${place}` : "all");
    const el = this.main.querySelector(`[data-id="${CSS.escape(d.id)}"]`);
    if (el) el.scrollIntoView({ block: "center" });
    else if (this._at?.has(d.id) && this._box) { this.main.scrollTop = Math.max(0, this._box.offsetTop + Math.floor(this._at.get(d.id) / this._cols) * this._row - this.main.clientHeight / 3); this._win?.(); }
  }
  async #setup(friend) {
    fill(this.main, this.#top(friend ? "Your own Google Drive" : "One-time setup"), setupView(() => this.show(auth.connected ? "all" : "setup"), friend));
    if (!auth.configured && !auth.asks && (await auth.look()) && this.view === "setup") { this.show("all"); toast("This copy is registered now. Sign in with Google to start."); }
  }
  #noDrive() {
    fill(this.main, this.#top("Google Drive"), h(".welcome", h("h2", "Sign in with a Google code"), h("p", "This copy does not send you to the GitHub website. Press Continue, enter the code on Google, and press Allow."), h(".actions", h("button.primary", { type: "button", onclick: () => this.signIn() }, "Continue with Google"), this.#fileLabel("Open a PDF from this device"))));
  }
  get #inArch() { return this.view === "archive" || (this.view.startsWith("f:") && lib.inArchive(this.view.slice(2))); }
  get #inLib() { return ["all", "device", "loose", "recent", "archive"].includes(this.view) || /^[ft]:/.test(this.view); }
  #refresh() { // while a PDF is open the library is covered. Building it then is what makes the pencil wait
    if (this.pdfs?.front) return;
    this.#rail(); if (this.#inLib) this.#library(true); if (this.#inSet && !document.activeElement?.matches("select")) this.#settings();
  }

  // ---------- navigation ----------
  #rail() {
    if (this.dragging) return;
    const now = this.#inSet || this.view === "setup" ? "settings" : this.#inArch ? "archive" : this.view;
    const item = (id, ic, label, n) => h(`button.nav${now === id ? ".on" : ""}`, { type: "button", "aria-current": now === id ? "page" : null, onclick: () => this.show(id) }, icon(ic, 20), h("span", label), n > 0 && h("em", String(n)));
    const local = [...lib.docs.values()].filter(d => d.local && !d.trash).length, tree = lib.tree(), { kids, total } = tree, b = indexer.busy, { side } = settings;
    const branch = (place, name, depth) => { // a folder, and the folders in it when it is unfolded
      const list = kids.get(place), open = this.#isOpen(place), nav = item(place ? `f:${place}` : "all", place ? "folder" : "shelf", name, total.get(place));
      nav.style.setProperty("--deep", depth);
      dye(nav, place);
      nav.title = name;
      this.#target(nav, place);
      if (place) this.#grip(nav, `f:${place}`);
      const twist = list.length > 0 && h(`button.twist${open ? ".open" : ""}`, { type: "button", style: { "--deep": depth }, "aria-label": `${open ? "Hide" : "Show"} the folders in ${name}`, "aria-expanded": String(open), onclick: () => this.#fold(place, open) }, icon("down", 14));
      const options = side && place && btn("more", `Options for the folder ${name}`, e => this.#folderMenu(e.currentTarget, lib.folders.get(place)), { className: "ib tm" });
      if (options) nav.oncontextmenu = e => { e.preventDefault(); this.#folderMenu(options, lib.folders.get(place)); };
      const row = h(".branch", nav, twist, options);
      // The arrow sits on the left when every folder is listed there, and it is easy to miss: that tap then opens the folder instead of hiding what is inside
      if (twist) row.addEventListener("click", e => {
        const x = e.clientX - row.getBoundingClientRect().left;
        const edge = side ? x < 48 + Math.min(depth, 7) * 17 : x > row.clientWidth - 46;
        if (!edge) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        this.#fold(place, this.#isOpen(place));
      }, true);
      return [row, ...(open ? list.flatMap(f => branch(f.id, f.name, Math.min(depth + 1, 7))) : [])];
    };
    const at = this.rail.scrollTop;
    const recent = item("recent", "clock", "Recently used"), brand = h(".brand", btn("close", narrow() ? "Hide the folders" : "Hide the left side", () => this.#left(false), { className: "ib railhide" }), h("img", { src: "icons/icon-192.png", alt: "", width: 30, height: 30 }), h("b", "OVRA"), lock.set && this.#lockBtn()), device = local > 0 && item("device", "device", "Only on this device", local), stored = item("archive", "archive", "Archive", lib.archive ? total.get(lib.archive.id) : 0), others = [item("drive", "drive", "Open from Google Drive"), stored, item("search", "search", "Search all PDFs")];
    this.#onArchive(stored);
    const top = side && kids.get("").length > 0 && item("all", "shelf", HOME, total.get("")), loose = tree.docs.get("").length;
    if (top) this.#target(top, "");
    this.rail.classList.toggle("tree", !!top);
    fill(this.rail, brand, recent, ...(top ? [top, loose > 0 && item("loose", "file", LOOSE, loose), device, ...others, this.#folderHead(kids), ...kids.get("").flatMap(f => branch(f.id, f.name, 0))] : [...branch("", HOME, 0), device, ...others]), ...this.#tagList(item), h(".grow"), h(".railfoot", b ? h(".jobline", h("span", `Reading text: ${b.done + 1} of ${b.total}`), h(".bar", h("i", { style: { width: `${(b.done / b.total) * 100}%` } }))) : "", backupLine(), this.#state(), item("settings", "settings", "Settings")));
    this.rail.scrollTop = at;
    const tab = (id, ic, label, on) => h(`button${on ? ".on" : ""}`, { type: "button", "aria-current": on ? "page" : null, onclick: () => this.show(id) }, icon(ic, 24), h("span", label));
    fill(this.tabs, tab("all", "shelf", HOME, this.#inLib && this.view !== "recent"), tab("recent", "clock", "Recent", this.view === "recent"), tab("drive", "drive", "Google Drive", this.view === "drive"), tab("search", "search", "Search", this.view === "search"), tab("settings", "settings", "Settings", now === "settings"));
  }
  // ---------- all folders at the left, and only PDFs in the middle ----------
  // There everything is unfolded until somebody folds it, and that is remembered. Without this view only what was opened is unfolded
  #isOpen(place) { return settings.side ? !this.folded.has(place) : this.open.has(place); }
  #fold(place, up) {
    if (settings.side) { up ? this.folded.add(place) : this.folded.delete(place); this.#keepFolds(); } else up ? this.open.delete(place) : this.open.add(place);
    this.#rail();
  }
  async loadFolds() { const l = await db.get("kv", "folded").catch(() => null); if (l) { this.folded = new Set(l); this.known = true; } }
  #keepFolds() { this.known = true; db.put("kv", "folded", [...this.folded].filter(id => lib.folders.has(id))).catch(() => {}); }
  #folderHead(kids) {
    const nests = [...kids].filter(([id, list]) => id && list.length).map(x => x[0]), wide = !nests.some(id => this.folded.has(id)); // nothing is folded
    return h(".rhead", h("span", "Folders"), nests.length > 0 && btn(wide ? "foldup" : "unfold", wide ? "Fold all folders" : "Unfold all folders", () => { this.folded = new Set(wide ? nests : []); this.#keepFolds(); this.#rail(); }), btn("plus", "New folder", () => this.#newFolder("")));
  }
  async #aside(on) {
    if (on && !this.known && lib.folders.size > 60) this.folded = new Set([...lib.tree().kids].filter(([id, list]) => id && list.length).map(x => x[0])); // so many that it is easier to unfold what one needs
    await settings.set("side", on); this.show(!on && this.view === "loose" ? "all" : this.view); }
  #sideBtn() { // hides the left side, or brings it back. On a phone the folders come in from the left and this same tap puts them away
    const phone = narrow(), box = this.rail.parentNode;
    const open = phone ? box.classList.contains("drawn") : !box.classList.contains("norail");
    if (phone && !settings.side && !open) return null;
    return btn("side", open ? (phone ? "Hide the folders" : "Hide the left side") : (phone ? "Folders" : "Show the left side"), () => {
      const now = narrow() ? this.rail.parentNode.classList.contains("drawn") : !this.rail.parentNode.classList.contains("norail");
      this.#left(!now);
    }, { className: "ib sidebtn", "aria-pressed": String(open) });
  }
  #left(show) { // the left side, as a column on a larger screen or as a drawer on a phone
    if (narrow()) { this.#drawer(!!show); return; }
    this.rail.parentNode.classList.toggle("norail", !show);
    settings.set("rail", !!show);
    this.#paintSide();
    const s = this.#spot(); this._win?.(true); this.#back(s); this._win?.();
  }
  #paintSide() {
    const b = this.main.querySelector(".topbar .sidebtn");
    if (!b) return;
    const next = this.#sideBtn();
    if (next) b.replaceWith(next); else b.remove();
  }
  #wide(w, keep) { // 0: as it comes. Dragged almost shut: hide it, the same as the button
    const box = this.rail.parentNode, { style } = box;
    if (keep && w > 0 && w < 120 && !narrow()) { settings.sideWide = 0; this.#left(false); return; }
    if (w) { w = Math.round(Math.min(Math.max(190, w), innerWidth * 0.5)); style.setProperty("--rail", `${w}px`); } else style.removeProperty("--rail");
    if (keep) settings.set("sideWide", w);
    const s = this.#spot(); this._win?.(true); this.#back(s); this._win?.();
  }
  #widen(e) {
    if (e.button) return;
    e.preventDefault();
    const el = e.currentTarget, from = e.clientX - this.rail.offsetWidth, x0 = e.clientX;
    let w = 0, frame = 0;
    const move = m => { if (!w && Math.abs(m.clientX - x0) < 3) return; w = m.clientX - from; frame ||= requestAnimationFrame(() => { frame = 0; this.#wide(w); }); };
    const end = () => { cancelAnimationFrame(frame); for (const [t, f] of [["pointermove", move], ["pointerup", end], ["pointercancel", end]]) el.removeEventListener(t, f); el.classList.remove("on"); if (w) this.#wide(w, true); };
    el.setPointerCapture(e.pointerId);
    el.classList.add("on");
    for (const [t, f] of [["pointermove", move], ["pointerup", end], ["pointercancel", end]]) el.addEventListener(t, f);
  }
  #drawer(on) {
    const box = this.rail.parentNode;
    box.classList.toggle("drawn", on);
    this.veil?.remove();
    this.veil = null;
    if (on) { box.append((this.veil = h(".railveil", { onclick: () => this.#drawer(false) }))); this.rail.querySelector(".nav.on")?.scrollIntoView({ block: "nearest" }); }
    this.#paintSide();
  }
  #tagList(item) { // in the sidebar
    if (!lib.docs.size && !tags.list.length) return [];
    const n = tags.count();
    return [h(".rhead", h("span", "Tags"), btn("plus", "New tag", () => this.#newTag())), ...tags.list.map(t => {
      const nav = dyed(item(`t:${t.id}`, "tag", t.name, n.get(t.id)), t.c);
      nav.title = t.name;
      nav.oncontextmenu = e => { e.preventDefault(); this.#tagMenu(nav, t); };
      this.#onTag(nav, t);
      return nav;
    })];
  }
  #state() {
    const s = sync.status, left = sync.pending(), map = { off: ["cloudoff", "Not signed in"], auth: ["warn", "Sign in again"], offline: ["cloudoff", left ? `Offline, ${left} to upload` : "Offline"], busy: ["sync", s.text || "Syncing"], ok: left ? ["cloudup", `${left} to upload`] : ["cloudok", "In sync with Drive"], warn: ["warn", [...lib.docs.values()].some(d => d.err === FULL) ? FULL : "Some PDFs did not sync"], error: ["warn", "Sync problem"] }, [ic, label] = map[s.state] || map.off;
    return h(`button.state.${s.state}`, { type: "button", title: s.text || (s.last ? `Last synced ${fmtAgo(s.last)}` : ""), onclick: () => { if (s.state === "off" || s.state === "auth") this.signIn(); else { sync.kick(); this.show("s:drive"); } } }, icon(ic, 18), h("span", label));
  }
  #chip() { const c = this.main.querySelector(".topbar .state"); if (c) c.replaceWith(this.#state()); }
  blocked() { if (auth.fresh) ownerDialog(() => this.show("setup", { friend: true })); else if (auth.apart) wrongAccount(); } // came back from Google's page Access blocked
  signIn() { if (inApp) return outsideDialog(); if (auth.asks) return whoDialog(); if (auth.configured) auth.signIn().catch(e => toast(e.message, { kind: "bad" })); else this.show("setup"); }
  #codeSign() {
    let stop = false, busy = false;
    const id = h("input", { type: "text", placeholder: "123456-abc.apps.googleusercontent.com", autocomplete: "off", autocapitalize: "off", spellcheck: false, value: auth.device?.id || "" });
    const secret = h("input", { type: "password", placeholder: "GOCSPX-...", autocomplete: "off", value: auth.device?.secret || "" });
    const code = h("b", { style: { display: "block", margin: "8px 0", padding: "14px 8px", fontSize: "34px", letterSpacing: ".16em", textAlign: "center", background: "rgba(255,255,255,.72)", borderRadius: "16px" } }, "No code yet");
    const copy = h("button.plain", { type: "button", hidden: true, onclick: async () => { try { await navigator.clipboard.writeText(code.textContent); wait.textContent = "Code copied. Open Safari, go to google.com/device, paste the code, then press Continue. Do not open Google inside this preview."; } catch { wait.textContent = "Select the code above and copy it by hand."; } } }, "Copy the code");
    const link = h("button.plain", { type: "button", hidden: true, onclick: async () => { try { await navigator.clipboard.writeText("https://www.google.com/device"); wait.textContent = "Link copied. Paste it in Safari. Opening it here closes the app."; } catch { wait.textContent = "In Safari, open https://www.google.com/device"; } } }, "Copy the Google link");
    const wait = h("p", "The code is not on Google. It appears in this box after you press Show the code.");
    const signal = { get aborted() { return stop; } };
    const go = async () => {
      if (busy) return;
      busy = true;
      try {
        if (!auth.hasDevice || id.value.trim() !== auth.device?.id || secret.value.trim() !== auth.device?.secret) await auth.saveDevice(id.value, secret.value);
        wait.textContent = "Asking Google for a code…";
        await auth.signInWithCode({
          signal, onCode: ({ userCode }) => { code.textContent = userCode; link.hidden = false; copy.hidden = false; wait.textContent = "Copy this code. Open Safari and go to google.com/device. Do not open Google inside this preview, or the app closes."; },
        });
        stop = true;
        d.close();
        const { user } = await drive.about();
        await auth.remember(user.emailAddress);
        toast(`Signed in as ${user.emailAddress}`);
        sync.kick();
        this.show("all");
      } catch (e) { if (!signal.aborted) { wait.textContent = e.message; toast(e.message, { kind: "bad", ms: 10000 }); } }
      busy = false;
    };
    const d = dialog({
      title: "Sign in with Google", wide: true, onclose: () => { stop = true; },
      body: h("div",
        h("p", "Press Show the code. A short code then appears in the box below. Google’s page does not make the code."),
        code, copy, h("p", { style: { textAlign: "center" } }, link), wait,
        h("label.field", h("span", "Client ID"), id),
        h("label.field", h("span", "Client secret"), secret),
        h("p.fine", "The client must be of the type TVs and Limited Input devices. A website client never produces a code.")),
      actions: [{ label: "Cancel", run: () => { stop = true; } }, { label: "Show the code", kind: "primary", run: () => { go(); return false; } }],
    });
  }
  #lockBtn() { return btn("lock", "Lock InkShelf", () => lock.now(), { className: "ib lockbtn" }); }
  #top(title, ...right) { return h("header.topbar", (this.#inLib || this.rail.parentNode.classList.contains("norail")) && this.#sideBtn(), (this.view.startsWith("s:") || (this.view === "setup" && this.came.startsWith("s:"))) && btn("back", "Back to the settings", () => this.#up(), { className: "ib upbtn" }), h("h1", title, title === "Settings" && h("b.ver", `v${VERSION}`)), h(".grow"), this.#state(), lock.set && this.#lockBtn(), ...right); }

  // ---------- InkShelf Drive: folders, and the PDFs in them ----------
  #sorted(docs) {
    const by = { opened: (a, b) => Math.max(b.opened || 0, b.added || 0) - Math.max(a.opened || 0, a.added || 0), name: byName, added: (a, b) => (b.added || 0) - (a.added || 0), size: (a, b) => (b.size || 0) - (a.size || 0) };
    return docs.sort(by[settings.sort] || by.opened);
  }
  #library(keep) {
    const spot = keep ? this.#spot() : null, top = keep ? this.main.scrollTop : 0, place = this.view.startsWith("f:") ? this.view.slice(2) : "", folder = lib.folders.get(place), tag = this.view.startsWith("t:") ? tags.get(this.view.slice(2)) : null, recent = this.view === "recent", device = this.view === "device" || !!tag || recent; // device: PDFs from all folders in one list
    if ((place && !lib.place(place)) || (this.view.startsWith("t:") && !tag) || (this.view === "loose" && !settings.side)) return this.show("all");
    const arch = this.#inArch, put = lib.archive, tree = lib.tree(), { kids, total } = tree, side = settings.side && !device && !arch && (kids.get("").length > 0 || narrow()), loose = this.view === "loose", bare = side && !!place && !tree.docs.get(place).length && total.get(place) > 0; // bare: it has only folders in it
    const deep = !device && !loose && !arch && (settings.flat || bare || (side && !place));
    const docs = tag ? tags.docs(tag.id) : recent ? lib.recent(20) : device ? [...lib.docs.values()].filter(d => d.local && !d.trash) : deep ? [...lib.inside(place, tree)].flatMap(id => tree.docs.get(id)) : this.view === "archive" ? [] : tree.docs.get(place);
    if (!recent) this.#sorted(docs); // those opened last come first
    this.far = deep || device; // the PDFs are from several folders: say which
    for (const k of this.picked || []) if (!(k.startsWith("f:") ? lib.place(k.slice(2)) : lib.docs.has(k) && !lib.docs.get(k).trash)) this.picked.delete(k); // gone in the meantime
    this.shown = [...(device || side || this.view === "archive" ? [] : kids.get(place).map(f => `f:${f.id}`)), ...docs.map(d => d.id)]; // for Select all
    const parts = [this.picked ? this.#picking() : this.#top(arch && (!place || folder === put) ? "Archive" : folder && place ? folder.name : tag ? [flag(tag), tag.name] : recent ? "Recently used" : device ? "Only on this device" : loose ? LOOSE : HOME,
      btn(settings.view === "grid" ? "list" : "grid", settings.view === "grid" ? "Show as a list" : "Show covers", () => this.#look("view", settings.view === "grid" ? "list" : "grid"), { className: "ib roomy" }),
      btn("sort", "Sort and view", e => this.#sortMenu(e.currentTarget, device)),
      this.shown.length > 0 && btn("select", "Select several", () => this.#pick(), { className: "ib selects" }),
      tag && btn("more", `Options for the tag ${tag.name}`, e => this.#tagMenu(e.currentTarget, tag)),
      arch && this.shown.length > 0 && h("button.plain.emptyit", { type: "button", title: "Delete everything in the archive", "aria-label": "Delete everything in the archive", onclick: () => this.#remove([...this.shown]) }, icon("trash", 20), h("span", "Delete all")),
      !device && !arch && lib.docs.size + lib.folders.size > 0 && h("button.plain.newfold", { type: "button", title: "New folder", "aria-label": "New folder", onclick: () => this.#newFolder(place) }, icon("folderadd", 20), h("span", "New folder")),
      tag ? h("button.primary.add", { type: "button", title: "Choose the PDFs with this tag", "aria-label": "Choose the PDFs with this tag", onclick: () => choosePdfs(tag.id, HOME) }, icon("plus", 20), h("span", "Choose PDFs")) : !arch && h("button.primary.add", { type: "button", title: "Add PDF", "aria-label": "Add PDF", onclick: e => this.add(e.currentTarget) }, icon("plus", 20), h("span", "Add PDF")))];
    if (arch ? place && folder !== put : (place || tag) && (!side || narrow())) parts.push(this.#crumbs(place));
    if (arch) parts.push(h(".banner.quiet", icon("archive", 24), h("p", "PDFs here are kept only in Google Drive, not on this device, and search leaves them out. Opening one downloads it until you close it.")));
    if (this.view === "all" && tags.list.length) parts.push(this.#tagBar());
    if (!auth.connected && lib.docs.size && !PREVIEW) parts.push(h(".banner", icon("cloud", 24), h("p", auth.who ? "Google Drive is signed out. You can keep reading and writing, everything syncs after you sign in." : "Sign in to open PDFs from Google Drive and keep every device in sync."), h("button.primary.small", { type: "button", onclick: () => this.signIn() }, "Sign in with Google")));
    if (device && !tag && !recent && docs.length && !this.picked && !PREVIEW) parts.push(h(".banner", icon("device", 24), h("p", docs.length === 1 ? "No other device has this PDF. It syncs once it is in Google Drive." : "No other device has these PDFs. They sync once they are in Google Drive."), auth.connected && h("button.primary.small", { type: "button", onclick: () => this.#uploadAll([...docs]) }, docs.length === 1 ? "Upload" : "Upload all")));
    if (bare && !settings.flat) parts.push(h("p.fine.bare", "All PDFs from the folders inside:"));
    const cards = device || side || this.view === "archive" ? [] : [...kids.get(place), ...(this.view === "all" && narrow() && put && total.get(put.id) ? [put] : [])];
    if (cards.length) parts.push(h(".folders", cards.map(f => this.#card(f, total.get(f.id), kids.get(f.id).length))));
    this._win = null;
    if (docs.length) parts.push(docs.length > 60 ? this.#window(docs) : (settings.view === "grid" ? h(`.covers${this.picked ? ".picking" : ""}`, docs.map(d => this.#same(d, this.#tile))) : h(`.rows${this.picked ? ".picking" : ""}`, docs.map(d => this.#same(d, this.#row)))));
    else if (tag) parts.push(h(".welcome", h("h2", "No PDF has this tag yet"), h("p", `Choose them here, from all your folders. Or choose Tags in the menu of a PDF or a folder${isTouch ? "" : ", or drag PDFs onto the tag at the left"}.`), h(".actions", h("button.primary", { type: "button", onclick: () => choosePdfs(tag.id, HOME) }, "Choose PDFs"))));
    else if (arch) { if (!cards.length) parts.push(h(".welcome", h("h2", "The archive is empty"), h("p", `Put PDFs and folders here that you no longer need and may delete later: choose Archive in the menu of a PDF or a folder${isTouch ? "" : ", or drag it onto Archive at the left"}.`))); }
    else if (recent) parts.push(h(".welcome", h("h2", "Nothing opened yet"), h("p", "The last 20 PDFs that you open are shown here, whatever folder they are in.")));
    else if (device || loose || !kids.get(place).length) parts.push(this.#empty(place));
    else parts.push(h("p.empty", total.get(place) ? "The PDFs are in the folders above." : "No PDFs here yet."));
    fill(this.main, ...parts);
    if (!this._scroll) {
      this._scroll = true;
      this.main.addEventListener("scroll", () => this._win?.(), { passive: true });
      addEventListener("resize", () => { const s = this.#spot(); this._win?.(true); this.#back(s); this._win?.(); });
    }
    if (this._win) { this._win(true); this.#back(spot, top); this._win(); }
    else this.main.scrollTop = top;
  }
  // Which PDF is at the top of the window, and how far into its row the scroll sits
  #spot() {
    const docs = this._docs, box = this._box;
    if (!docs?.length || !box?.isConnected) return null;
    const y = this.main.scrollTop - box.offsetTop, cols = this._cols || 1, row = this._row || 1;
    const i = Math.max(0, Math.min(docs.length - 1, Math.floor(Math.max(0, y) / row) * cols));
    return { id: docs[i].id, off: y - Math.floor(i / cols) * row };
  }
  #back(spot, fallback = 0) {
    if (spot && this._at?.has(spot.id) && this._box) this.main.scrollTop = Math.max(0, this._box.offsetTop + Math.floor(this._at.get(spot.id) / this._cols) * this._row + spot.off);
    else this.main.scrollTop = fallback;
  }
  // A long library keeps only the rows on screen, plus a few just outside it. The rest are not built.
  #window(docs) {
    const grid = settings.view === "grid", box = h(`${grid ? ".covers" : ".rows"}${this.picked ? ".picking" : ""}`);
    box.style.position = "relative";
    const at = new Map(docs.map((d, i) => [d.id, i]));
    let cols = 1, row = grid ? 320 : 64, wide = 0;
    const paint = (prep) => {
      if (!box.isConnected) return;
      const w = box.clientWidth || this.main.clientWidth;
      const next = grid ? (narrow() ? 2 : Math.max(1, Math.floor(w / 158))) : 1;
      if (next !== cols || Math.abs(w - wide) > 8 || !box.firstChild) {
        cols = next; wide = w;
        const probe = this.#same(docs[0], grid ? this.#tile : this.#row);
        probe.style.cssText = `position:absolute;visibility:hidden;left:0;top:0;width:${grid ? Math.floor(w / cols) : w}px`;
        box.append(probe);
        if (grid) { const name = probe.querySelector(".name"), was = name.textContent; name.textContent = "A long title that takes the second line"; row = probe.offsetHeight + 20; name.textContent = was; }
        else row = probe.offsetHeight || 64;
        if (!row) row = grid ? 320 : 64;
        probe.style.cssText = "";
      }
      const n = docs.length, rows = Math.ceil(n / cols);
      box.style.height = `${rows * row - (grid ? 20 : 0)}px`;
      this._at = at; this._box = box; this._cols = cols; this._row = row; this._docs = docs;
      if (prep) return;
      const viewTop = box.offsetTop, top = this.main.scrollTop, hgt = this.main.clientHeight || 700;
      const a = Math.max(0, Math.floor((top - viewTop) / row) - 3) * cols;
      const b = Math.min(n, Math.ceil((top - viewTop + hgt) / row + 3) * cols);
      const keep = new Set();
      for (let i = a; i < b; i++) {
        const el = this.#same(docs[i], grid ? this.#tile : this.#row), c = i % cols, r = Math.floor(i / cols);
        const topPx = `${r * row}px`, left = grid ? `${c / cols * 100}%` : "0", width = grid ? `${100 / cols}%` : "100%";
        if (el.style.position !== "absolute") el.style.position = "absolute";
        if (el.style.top !== topPx) el.style.top = topPx;
        if (el.style.left !== left) el.style.left = left;
        if (el.style.width !== width) el.style.width = width;
        keep.add(el);
        if (el.parentNode !== box) box.append(el);
      }
      for (const c of [...box.children]) if (!keep.has(c)) c.remove();
    };
    this._win = paint;
    return box;
  }
  async #look(key, value) { await settings.set(key, value); this.#library(true); }
  #sortMenu(a, device) {
    menu(a, [
      ...[["opened", "clock", "Last opened"], ["name", "text", "Name"], ["added", "plus", "Date added"], ["size", "weight", "Size, largest first"]].map(([k, ic, label]) => ({ icon: ic, label, on: settings.sort === k, run: () => this.#look("sort", k) })),
      "-",
      { icon: "grid", label: "Covers", on: settings.view === "grid", run: () => this.#look("view", "grid") }, { icon: "list", label: "List", on: settings.view === "list", run: () => this.#look("view", "list") },
      ...(innerWidth <= 700 && this.shown.length ? ["-", { icon: "select", label: "Select several", run: () => this.#pick() }] : []),
      "-", { icon: "side", label: "Folders at the left", hint: narrow() ? "A button at the top opens them" : "And only PDFs in the middle", on: !!settings.side, run: () => this.#aside(!settings.side) },
      ...(device ? [] : [{ icon: "folder", label: "Show PDFs of subfolders too", hint: "All in one list, whatever folder they are in", on: !!settings.flat, run: () => this.#look("flat", !settings.flat) }]),
    ], { title: "Sort and view" });
  }
  #crumbs(place) { // the way back up; PDFs can be dropped here too
    const step = (id, name) => { const b = h("button", { type: "button", onclick: () => this.show(id ? `f:${id}` : "all") }, name); this.#target(b, id); return b; };
    return h("nav.crumbs.way", { "aria-label": "Folders" }, icon("back", 16), !this.#inArch && step("", HOME), ...lib.path(place).slice(0, -1).flatMap((f, i) => [(i > 0 || !this.#inArch) && h("i", "/"), step(f.id, f.name)]));
  }
  // ---------- tags: PDFs that belong together, from any folder ----------
  #tagBar() { // on a phone, where there is no sidebar
    const n = tags.count();
    return h(".tagbar", { role: "navigation", "aria-label": "Tags" }, tags.list.map(t => h("button.chosenby", { type: "button", onclick: () => this.show(`t:${t.id}`) }, flag(t), h("span", t.name), h("em", String(n.get(t.id) || 0)))), btn("plus", "New tag", () => this.#newTag()));
  }
  async #newTag() { const id = await editTag(); if (id) this.show(`t:${id}`); }
  #tagMenu(a, t) {
    menu(a, [
      { icon: "tag", label: "Show its PDFs", run: () => this.show(`t:${t.id}`) },
      { icon: "select", label: "Choose PDFs", hint: "From all your folders", run: () => choosePdfs(t.id, HOME) },
      { icon: "rename", label: "Name and colour", hint: "Or delete the tag", run: () => editTag(t.id) },
      tags.docs(t.id).length > 0 && { icon: "file", label: "Open all in tabs", off: tags.docs(t.id).length > 30, run: () => this.pdfs.openAll(this.#sorted(tags.docs(t.id))) },
    ].filter(Boolean), { title: t.name });
  }
  #pdfs(keys) { // the PDFs among these, and those in the folders among them
    const all = new Set(keys.filter(k => k.startsWith("f:")).flatMap(k => [...lib.inside(k.slice(2))]));
    return [...lib.docs.values()].filter(d => !d.trash && (keys.includes(d.id) || all.has(d.parent)));
  }
  async #tag(keys) { await tagPdfs(this.#pdfs(keys)); if (this.picked) { this.picked = null; this.#library(true); } }
  #onTag(el, t) { // PDFs and folders can be dropped on a tag
    const ok = () => !!this.dragging && this.#pdfs(this.dragging).some(d => !tags.has(d, t.id));
    const over = e => { if (!ok()) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "move"; el.classList.add("over"); };
    el.addEventListener("dragenter", over);
    el.addEventListener("dragover", over);
    el.addEventListener("dragleave", e => { if (!el.contains(e.relatedTarget)) el.classList.remove("over"); });
    el.addEventListener("drop", async e => {
      if (!ok()) return;
      e.preventDefault(); e.stopPropagation(); el.classList.remove("over");
      const keys = this.dragging, docs = await tags.put(this.#pdfs(keys), t.id), n = docs.length;
      this.dragging = null;
      this.picked = null;
      this.#refresh();
      toast(`${n === 1 ? `"${cleanName(docs[0].name)}" has` : `${n} PDFs have`} the tag ${t.name} now`, { action: "Undo", ms: 7000, run: () => tags.put(docs, t.id, false) });
    });
  }
  #count(n, dirs, and = ", ") { return [dirs > 0 && `${dirs} ${dirs === 1 ? "folder" : "folders"}`, n > 0 && `${n} ${n === 1 ? "PDF" : "PDFs"}`].filter(Boolean).join(and) || "Empty"; }
  #card(f, n, dirs) {
    const key = `f:${f.id}`, on = this.picked?.has(key);
    const el = h(`.fold${on ? ".chosen" : ""}`, { dataset: { f: f.id }, oncontextmenu: e => { e.preventDefault(); if (!this.picked) this.#folderMenu(el.lastChild, f); } },
      h("button.fopen", { type: "button", "aria-pressed": this.picked ? String(!!on) : null, onclick: e => this.#tap(e, key, () => this.show(key)) }, icon("folder", 28), h("span", h("b", f.name), h("small", this.#count(n, dirs)))),
      this.picked ? h("i.tick", on && icon("check", 16)) : btn("more", `Options for the folder ${f.name}`, e => this.#folderMenu(e.currentTarget, f), { className: "ib tm" }));
    dye(el, f.id);
    this.#grip(el, key);
    this.#target(el, f.id);
    return el;
  }

  // ---------- selecting several ----------
  #pick(key) { this.picked = new Set(key ? [key] : []); this.#library(true); }
  #tap(e, key, open) {
    if (!this.picked) { if (e.metaKey || (e.ctrlKey && !/Mac/.test(navigator.platform))) this.#pick(key); else open(); return; }
    if (!this.picked.delete(key)) this.picked.add(key);
    this.#library(true);
  }
  #picking() {
    const keys = [...this.picked], n = keys.length, all = n > 0 && this.shown.every(k => this.picked.has(k)), docs = this.shown.filter(k => this.picked.has(k)).map(k => lib.docs.get(k)).filter(Boolean);
    const act = (ic, label, title, run, off, cls = "") => h(`button.plain.small${cls}`, { type: "button", title, "aria-label": title, disabled: off, onclick: run }, icon(ic, 18), h("span", label)), local = auth.connected ? this.#local(keys) : [];
    return h("header.topbar.picks", btn("close", "Done", () => { this.picked = null; this.#library(true); }), h("h1", n ? `${n} selected` : settings.side ? "Select PDFs" : "Select PDFs or folders"), h(".grow"),
      h("button.plain.small", { type: "button", onclick: () => { this.picked = new Set(all ? [] : this.shown); this.#library(true); } }, all ? "Select none" : "Select all"),
      h(".acts",
        act("file", "Open", "Open in tabs", () => { this.picked = null; this.#library(true); this.pdfs.openAll(docs); }, !docs.length || docs.length > 30),
        docs.length === 2 && n === 2 && canPair() && act("split", "Side by side", "Open side by side", () => { this.picked = null; this.pdfs.both(...docs); }),
        act("folder", "Move", "Move to folder", () => this.#moveTo(keys), !n),
        !this.#inArch && act("tag", "Tag", "Tags", () => this.#tag(keys), !this.#pdfs(keys).length),
        this.#inArch ? act("archive", "Take out", "Take out of the archive", () => this.#unarchive(keys), !n) : act("archive", "Archive", "Archive", () => this.#archive(keys), !n),
        act("titled", "Rename", "Rename by title", () => this.#rename(docs), !docs.length),
        local.length > 0 && act("cloudup", "Upload", "Upload to Google Drive", () => this.upload(local)),
        act("trash", "Delete", "Delete", () => this.#remove(keys), !n, ".bad")));
  }

  async #rename(docs) { if (await renameMany(docs.slice(0, 300)) && this.picked) { this.picked = null; this.#library(true); } }
  #local(keys) { // the PDFs among these, and in these folders, that are only on this device
    const all = new Set(keys.filter(k => k.startsWith("f:")).flatMap(k => [...lib.inside(k.slice(2))]));
    return [...lib.docs.values()].filter(d => d.local && !d.up && !d.trash && (keys.includes(d.id) || all.has(d.parent)));
  }
  async upload(docs) { // from now on they are in Google Drive too
    if (!docs.length || !auth.connected) return;
    const shrink = await chooseSize(docs.length === 1 ? cleanName(docs[0].name) : `The largest of these ${docs.length} PDFs`, docs.reduce((n, d) => Math.max(n, d.size || 0), 0));
    await sync.toDrive(docs, shrink);
    if (this.picked) { this.picked = null; this.#library(true); }
    toast(docs.length === 1 ? `Uploading ${cleanName(docs[0].name)}` : `Uploading ${docs.length} PDFs`);
    if (shrink) shrinker.run();
  }

  // ---------- moving ----------
  #what(keys) { // "Braunwald chapter", "3 PDFs", "2 folders and 1 PDF"
    if (keys.length === 1) { const k = keys[0]; return `"${k.startsWith("f:") ? lib.folders.get(k.slice(2))?.name : cleanName(lib.docs.get(k)?.name)}"`; }
    const dirs = keys.filter(k => k.startsWith("f:")).length, n = keys.length - dirs;
    return [dirs && `${dirs} ${dirs === 1 ? "folder" : "folders"}`, n && `${n} ${n === 1 ? "PDF" : "PDFs"}`].filter(Boolean).join(" and ");
  }
  #fits(key, place) {
    if (!key.startsWith("f:")) { const d = lib.docs.get(key); return !!d && lib.place(d.parent) !== place; }
    const id = key.slice(2), f = lib.folders.get(id);
    return !!f && lib.place(f.parent) !== place && !lib.inside(id).has(place);
  }
  async #put(keys, place, undo = true) {
    keys = keys.filter(k => this.#fits(k, place));
    if (!keys.length) return;
    const was = new Map(keys.map(k => [k, lib.place((k.startsWith("f:") ? lib.folders.get(k.slice(2)) : lib.docs.get(k)).parent)]));
    this.picked = null;
    await sync.move(keys.map(k => lib.docs.get(k)).filter(Boolean), place);
    for (const k of keys) if (k.startsWith("f:")) await sync.moveFolder(k.slice(2), place);
    this.#refresh();
    if (undo) toast(`${this.#what(keys)} moved to ${lib.folders.get(lib.place(place))?.name || HOME}`, { action: "Undo", ms: 7000, run: async () => { for (const from of new Set(was.values())) await this.#put(keys.filter(k => was.get(k) === from).map(k => (k.startsWith("f:") ? `f:${sync.now(k.slice(2))}` : k)), sync.now(from), false); } });
  }
  // ---------- the archive: PDFs that are not needed any more, only in Google Drive ----------
  async #archive(keys) {
    keys = keys.filter(k => !lib.inArchive(k.startsWith("f:") ? k.slice(2) : lib.docs.get(k)?.parent));
    if (!keys.length) return;
    const docs = this.#pdfs(keys), place = await sync.archive(), alone = docs.filter(d => d.local && !d.up), t = Date.now();
    for (const d of docs) sync.parked.set(d.id, t);
    await this.#put(keys, place);
    if (alone.length && auth.connected) await sync.toDrive(alone, "");
    if (alone.length && !auth.connected) toast(alone.length === 1 ? "One PDF is only on this device. It stays here until you sign in to Google Drive." : `${alone.length} PDFs are only on this device. They stay here until you sign in to Google Drive.`, { ms: 9000 });
  }
  async #unarchive(keys) { const place = await this.pickPlace(`Take ${this.#what(keys)} out of the archive`, "Move here"); if (place !== null) this.#put(keys, place); }
  #onArchive(el) { // PDFs and folders can be dropped on it
    const ok = () => !!this.dragging?.some(k => !lib.inArchive(k.startsWith("f:") ? k.slice(2) : lib.docs.get(k)?.parent));
    const over = e => { if (!ok()) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "move"; el.classList.add("over"); };
    el.addEventListener("dragenter", over);
    el.addEventListener("dragover", over);
    el.addEventListener("dragleave", e => { if (!el.contains(e.relatedTarget)) el.classList.remove("over"); });
    el.addEventListener("drop", e => { if (!ok()) return; e.preventDefault(); e.stopPropagation(); el.classList.remove("over"); const keys = this.dragging; this.dragging = null; this.#archive(keys); });
  }
  async #moveTo(keys) {
    const not = new Set(keys.filter(k => k.startsWith("f:")).flatMap(k => [...lib.inside(k.slice(2))]));
    const place = await this.pickPlace(`Move ${this.#what(keys)}`, "Move here", { not, at: this.view.startsWith("f:") ? this.view.slice(2) : "" });
    if (place !== null) this.#put(keys, place);
  }
  // Choosing a folder. Resolves with its id, "" for the top, or null.
  pickPlace(title, yes, { not = new Set(), at = "" } = {}) {
    return new Promise(done => {
      const list = h(".dlist.places2", { role: "listbox", "aria-label": "Folders" });
      const label = h("span");
      let sel = not.has(at) ? "" : at, out = null;
      const draw = show => {
        const { kids, total } = lib.tree();
        const row = (id, name, depth) => dye(h(`button.drow${id === sel ? ".on" : ""}`, { type: "button", role: "option", "aria-selected": String(id === sel), style: { paddingInlineStart: `${8 + Math.min(depth, 8) * 20}px` }, onclick: () => { sel = id; draw(); } }, icon(id ? "folder" : "shelf", 20), h("span.name", name), h("small", total.get(id) || "")), id);
        const walk = (id, depth) => kids.get(id).filter(f => !not.has(f.id)).flatMap(f => [row(f.id, f.name, depth), ...walk(f.id, depth + 1)]);
        sel = lib.place(sync.now(sel));
        const top = list.scrollTop;
        fill(list, row("", HOME, 0), ...walk("", 1));
        list.scrollTop = top;
        label.textContent = `New folder in ${lib.folders.get(sel)?.name || HOME}`;
        if (show) list.querySelector(".on")?.scrollIntoView({ block: "center" });
      };
      const stop = sync.on("folder", () => draw());
      dialog({ title, body: h("div", list, h("button.linky.infold", { type: "button", onclick: async () => { const ids = await this.#newFolder(sel); if (ids) { if (ids.length === 1) sel = ids[0]; draw(true); } } }, icon("folderadd", 18), label)), actions: [{ label: "Cancel" }, { label: yes, kind: "primary", run: () => { out = lib.place(sync.now(sel)); } }], onclose: () => { stop(); done(out); } });
      draw(true);
    });
  }
  // Dragging with the mouse, or on an iPad with the finger held down
  #grip(el, key) {
    el.draggable = true;
    el.addEventListener("dragstart", e => {
      e.stopPropagation();
      const keys = this.picked?.has(key) ? [...this.picked] : [key], what = this.#what(keys).replace(/^"|"$/g, "");
      this.dragging = keys;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", what);
      const chip = document.body.appendChild(h(".chipdrag", icon(keys.length === 1 && !key.startsWith("f:") ? "file" : "folder", 18), h("span", what)));
      e.dataTransfer.setDragImage(chip, 18, 20);
      setTimeout(() => chip.remove());
      document.body.classList.add("moving");
    });
    el.addEventListener("dragend", () => this.#dropped());
  }
  #dropped() {
    this.dragging = null;
    document.body.classList.remove("moving");
    document.querySelectorAll(".over").forEach(x => x.classList.remove("over"));
    this.#refresh();
  }
  #target(el, place) {
    const ok = () => !!this.dragging?.some(k => this.#fits(k, place));
    const over = e => { if (!ok()) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "move"; el.classList.add("over"); };
    el.addEventListener("dragenter", over);
    el.addEventListener("dragover", over);
    el.addEventListener("dragleave", e => { if (!el.contains(e.relatedTarget)) el.classList.remove("over"); });
    el.addEventListener("drop", e => { if (!ok()) return; e.preventDefault(); e.stopPropagation(); el.classList.remove("over"); const keys = this.dragging; this.dragging = null; this.#put(keys, place); });
  }

  // ---------- folders ----------
  // One folder or several, see folders.js. Resolves with the ids of those that are here now, or null
  async #newFolder(place = "") {
    const ids = await newFolders(place, HOME);
    if (ids?.length) { this.open.add(lib.place(sync.now(place))); this.#rail(); }
    return ids?.length ? ids : null;
  }
  #folderMenu(a, f) {
    const key = `f:${f.id}`, local = this.#local([key]), docs = lib.tree().docs.get(f.id) || [];
    menu(a, [
      { icon: "folder", label: "Open", run: () => this.show(key) },
      { icon: "folderadd", label: "New folder inside", run: async () => { if (await this.#newFolder(f.id)) this.show(key); } },
      { icon: "rename", label: "Rename", run: async () => { const v = await askText("Rename folder", { value: f.name, yes: "Rename" }); if (v?.trim()) sync.renameFolder(sync.now(f.id), v.trim()); } },
      { icon: "palette", label: "Colour", hint: "The same as in Google Drive", run: () => this.#colour(f) },
      !lib.inArchive(f.id) && { icon: "move", label: "Move to folder", run: () => this.#moveTo([key]) },
      f !== lib.archive && (lib.inArchive(f.id) ? { icon: "archive", label: "Take out of the archive", run: () => this.#unarchive([key]) } : { icon: "archive", label: "Archive", hint: "Only in Google Drive, not searched", run: () => this.#archive([key]) }),
      this.#pdfs([key]).length > 0 && { icon: "tag", label: "Tag its PDFs", run: () => this.#tag([key]) },
      { icon: "select", label: "Select several", run: () => this.#pick(key) },
      docs.length > 0 && { icon: "titled", label: "Rename its PDFs by title", run: () => this.#rename(this.#sorted(docs)) },
      auth.connected && local.length > 0 && { icon: "cloudup", label: "Upload to Google Drive", hint: local.length === 1 ? "One PDF in it is only on this device" : `${local.length} PDFs in it are only on this device`, run: () => this.upload(local) },
      !f.up && auth.connected && { icon: "drive", label: "Show in Google Drive", run: () => open(`https://drive.google.com/drive/folders/${f.id}`, "_blank", "noopener") },
      "-",
      f !== lib.archive && { icon: "trash", label: "Delete", danger: true, run: () => this.#remove([key]) },
    ], { title: f.name });
  }
  #colour(f) { // Drive's own folder colours, so it looks the same there
    const now = lib.folders.get(sync.now(f.id))?.color || PAINTS[0], set = c => { d.close(""); sync.paintFolder(sync.now(f.id), c); };
    const one = (c, i) => h(`button.paint${c === now ? ".on" : ""}`, { type: "button", "aria-label": c ? `Colour ${i + 1}` : "No colour", "aria-pressed": c === now, title: c ? null : "No colour", style: c ? { "--tint": c } : null, onclick: () => set(c) }, c === now && icon("check", 20));
    const d = dialog({ title: `Colour of "${f.name}"`, body: h(".paints", TINTS.map(one)) });
  }
  async #remove(keys) { // PDFs and folders, one or many
    const dirs = keys.filter(k => k.startsWith("f:")).map(k => k.slice(2)), all = new Set(dirs.flatMap(id => [...lib.inside(id)]));
    const inIt = [...lib.docs.values()].filter(d => !d.trash && all.has(d.parent)), single = keys.map(k => lib.docs.get(k)).filter(d => d && !all.has(d.parent)), docs = [...inIt, ...single];
    const only = docs.filter(d => !d.driveId).length, n = docs.length, more = all.size - dirs.length, one = docs[0];
    const text = !dirs.length && n === 1 ? (only ? `"${cleanName(one.name)}" exists only on this device. Deleting it cannot be undone.` : `"${cleanName(one.name)}" and its annotations move to Google Drive's trash. You can restore them there for 30 days. The original you copied it from is not affected.`)
      : [dirs.length === 1 && keys.length === 1 && `"${lib.folders.get(dirs[0]).name}" ${n || more ? `contains ${this.#count(n, more, " and ")}.` : "is empty."}`, dirs.length && keys.length > 1 && `${n || more ? `They contain ${this.#count(n, more, " and ")} in all.` : "They are empty."}`,
        n > only && "Everything moves to Google Drive's trash, where you can restore it for 30 days. The originals you copied from are not affected.", only > 0 && `${only} ${only === 1 ? "PDF exists" : "PDFs exist"} only on this device and cannot be restored.`].filter(Boolean).join(" ");
    if (!(await ask(`Delete ${dirs.length === 1 && keys.length === 1 ? "this folder" : keys.length === 1 ? "this PDF" : this.#what(keys)}?`, text, "Delete", { danger: true }))) return;
    this.picked = null;
    try {
      for (const d of single) await sync.remove(d);
      for (const id of dirs) if (lib.folders.has(sync.now(id))) await sync.removeFolder(sync.now(id));
    } catch (e) { toast(e.name === "Offline" || e.name === "AuthNeeded" ? "Folders can be deleted when this device is online and signed in to Google Drive." : `Not deleted: ${e.message}`, { kind: "bad", ms: 7000 }); }
    this.#refresh();
  }

  #empty(folder) { // the id of the folder, "" at the top
    if (PREVIEW) return h(".welcome", h("h2", "Try writing on a PDF"), h("p", "Open one from this device, or start with an empty notebook. To use Google Drive from here, sign in with a code. It does not use the GitHub website."), h(".actions", h("button.primary", { type: "button", onclick: () => this.signIn() }, "Continue with Google"), this.#fileLabel("Open a PDF from this device"), h("button.plain", { type: "button", onclick: () => this.#notebook("My first notebook", { tpl: "lined" }) }, "Start an empty notebook")));
    if (!auth.connected && this.view === "all") return h(".welcome",
      h(".sheetpic", { html: `<svg viewBox="0 0 300 190" role="img" aria-label="A page with a highlighted line and handwriting"><rect x="42" y="8" width="150" height="182" fill="#fff" stroke="#C9D3E6"/><g stroke="#C9D3E6" stroke-width="6"><path d="M60 34h84M60 52h112M60 88h112M60 106h96M60 142h112M60 160h70"/></g><path d="M58 70h104" stroke="#FFE552" stroke-width="15"/><path d="M60 70h100" stroke="#17233B" stroke-width="5"/><path d="M206 62c14-18 26-20 28-8s-16 22-14 34 20-4 26-14 14-14 14-2-10 16-6 22 14-4 20-12" fill="none" stroke="#1F49C7" stroke-width="3.500" stroke-linecap="round"/><path d="M206 128l70 0" stroke="#D8343B" stroke-width="3" stroke-linecap="round"/><path d="M170 70c16 0 20-4 30-8" fill="none" stroke="#1F49C7" stroke-width="2" stroke-linecap="round"/></svg>` }),
      h("h2", "Connect Google Drive"),
      h("p", "Sign in with Google and press Allow. That is the only step. OVRA can then open your PDFs and keep your notes in your Drive."),
      h(".actions", h("button.primary", { type: "button", onclick: () => this.signIn() }, "Continue with Google"), h("button.plain", { type: "button", onclick: () => this.pick() }, "Open a PDF from this device")),
      isIOS && !isStandalone ? h("p.fine", "On iPhone and iPad, add InkShelf to the Home Screen first (Share, then Add to Home Screen) and sign in there. The app on the Home Screen keeps its own sign-in.") : "",
      auth.configured || auth.asks ? h("button.linky", { type: "button", onclick: () => connectDevice.choose(() => this.show("all")) }, "Use a code from another device") : "");
    return h(".welcome", h("h2", folder ? "This folder is empty" : "No PDFs here yet"), h("p", folder ? "Add a PDF here, or move one here: drag it onto this folder, or choose Move to folder in its menu." : "Open a PDF from Google Drive or from this device to start."), h(".actions", h("button.primary", { type: "button", onclick: () => this.show("drive") }, "Open from Google Drive"), h("button.plain", { type: "button", onclick: () => this.pick() }, "Open from this device")));
  }
  #cover(d) {
    const box = h(".cover"), at = d.coverAt || 0;
    let asked = false;
    const show = (src, plan) => { const im = h("img", { alt: "", decoding: "async", referrerPolicy: "no-referrer" }); im.draggable = false; im.onload = () => fill(box, im); im.onerror = () => plan?.(); im.src = src; };
    // The cover stored here; else Drive's own preview picture, whose address expires after some hours
    const stored = async () => {
      const b = await db.get("thumbs", d.id).catch(() => null);
      if (!b) return preview();
      const old = urls.get(d.id), url = URL.createObjectURL(unpacked(b));
      if (old) setTimeout(() => URL.revokeObjectURL(old.url), 5000);
      urls.set(d.id, { url, at });
      show(url);
    };
    const preview = () => { if (d.thumb) show(d.thumb, fresh); else fresh(); };
    const fresh = async () => { if (asked || !d.driveId || !auth.connected || navigator.onLine === false) return; asked = true; const f = await drive.get(d.driveId).catch(() => null); if (f?.thumbnailLink) show((d.thumb = f.thumbnailLink), first); else first(); };
    const first = async () => { if (d.has || !d.driveId) return; const b = (await kept(d.driveId, d.md5)) || (await peek({ id: d.driveId, size: d.size, mark: d.md5 }, () => visible(box)).catch(() => null)), im = b && (await picture(b)); if (im) fill(box, im); };
    fill(box, h(".blank", h("span", cleanName(d.name))));
    if (urls.get(d.id)?.at === at) show(urls.get(d.id).url, stored);
    else { box.load = stored; near.observe(box); }
    return box;
  }
  #status(d) { // the two signs, see signs.js. A tap says what they mean. While PDFs are chosen they are only a picture
    return this.picked ? h("span.st", drawn(d)) : h("button.st", { type: "button", "aria-label": inWords(d), onclick: e => menu(e.currentTarget, [says(d), "-", ...this.#storing(d)], { title: cleanName(d.name) }) }, drawn(d));
  }
  #brief(d) { return settings.sort === "size" && d.size ? fmtBytes(d.size) : d.pages && d.opened ? `${(d.last || 0) + 1} / ${d.pages}` : d.pages ? `${d.pages} pages` : fmtBytes(d.size); } // below a cover there is little room
  #meta(d) { return d.err ? "Not uploaded" : settings.sort === "size" && d.size ? `${fmtBytes(d.size)}${d.pages ? `, ${d.pages} pages` : ""}` : d.pages && d.opened ? `Page ${(d.last || 0) + 1} of ${d.pages}` : d.pages ? `${d.pages} pages` : fmtBytes(d.size); }
  #where(d) { return this.far ? lib.folders.get(lib.place(d.parent))?.name || HOME : ""; }
  #kept = new Map(); // id -> tile or row, so that redrawing a big library is quick
  #same(d, make) {
    const p = sync.progress.get(d.id), look = [settings.view, settings.sort === "size", d.name, this.#meta(d), d.coverAt, d.err, d.note, d.local, d.up, d.edited, d.small, d.stale, auth.connected, navigator.onLine, (d.inkRev || 0) === (d.inkPushed || 0), d.has, d.pin, p?.kind, settings.publish, settings.view === "list" && fmtAgo(d.opened || d.mtime), this.#where(d), tags.of(d).map(t => t.c + t.name).join(), this.picked ? this.picked.has(d.id) : ""].join("\n"), old = this.#kept.get(d.id);
    if (old?.look === look) { old.el.style.cssText = ""; return old.el; }
    const el = make.call(this, d);
    this.#kept.set(d.id, { look, el });
    if (this.#kept.size > 240) for (const [id, v] of this.#kept) { if (this.#kept.size <= 180) break; if (!v.el.isConnected) this.#kept.delete(id); }
    return el;
  }
  #tile(d) {
    const name = cleanName(d.name), on = this.picked?.has(d.id), go = e => this.#tap(e, d.id, () => this.openDoc(d)), where = this.#where(d);
    const el = h(`.tile${on ? ".chosen" : ""}`, { dataset: { id: d.id }, ...this.#middle(d), oncontextmenu: e => { e.preventDefault(); if (!this.picked) this.docMenu(e.currentTarget.querySelector(".tm"), d); } },
      h("button.stand", { type: "button", "aria-label": this.picked ? `Select ${name}` : `Open ${name}`, "aria-pressed": this.picked ? String(!!on) : null, onclick: go }, this.#cover(d), this.#flags(d), this.picked && h("i.tick", on && icon("check", 16))),
      h(".cap", h("button.name", { type: "button", tabIndex: -1, title: name, onclick: go }, name), where && h("small.where", { title: lib.path(d.parent).map(f => f.name).join(" / ") }, icon("folder", 14), h("span", where)), h(".sub", h("span", { title: this.#meta(d) }, this.#brief(d)), this.#status(d), !this.picked && btn("more", `Options for ${name}`, e => this.docMenu(e.currentTarget, d), { className: "ib tm" }))));
    this.#grip(el, d.id);
    return el;
  }
  #flags(d, names) { // its tags: like the paper flags that people stick to a page
    const all = tags.of(d);
    return all.length > 0 && h(`span.flags${names ? ".named2" : ""}`, { title: all.map(t => t.name).join(", ") }, all.slice(0, 5).map(t => (names ? h("span", flag(t), t.name) : flag(t))));
  }
  #row(d) {
    const name = cleanName(d.name), on = this.picked?.has(d.id), where = this.#where(d);
    const el = h(`.line${on ? ".chosen" : ""}`, { dataset: { id: d.id }, ...this.#middle(d), oncontextmenu: e => { e.preventDefault(); if (!this.picked) this.docMenu(e.currentTarget.lastChild, d); } }, this.picked && h("i.tick", on && icon("check", 16)),
      h("button.lopen", { type: "button", "aria-pressed": this.picked ? String(!!on) : null, onclick: e => this.#tap(e, d.id, () => this.openDoc(d)) }, this.#cover(d), h("span.name", name, this.#flags(d, true)), h("small", where ? `${this.#meta(d)}, in ${where}` : this.#meta(d)), h("small.when", fmtAgo(d.opened || d.mtime))), this.#status(d), !this.picked && btn("more", `Options for ${name}`, e => this.docMenu(e.currentTarget, d)));
    this.#grip(el, d.id);
    return el;
  }
  #middle(d) { return { onmousedown: e => { if (e.button === 1) e.preventDefault(); }, onauxclick: e => { if (e.button === 1 && !this.picked) this.pdfs.add(d); } }; } // the middle mouse button: a tab in the background, as in a browser
  #tileStatus(id) { const d = lib.docs.get(id); if (d) for (const el of this.main.querySelectorAll(`[data-id="${CSS.escape(id)}"] .st`)) { fill(el, drawn(d)); if (el.matches("button")) el.setAttribute("aria-label", inWords(d)); } }

  // ---------- adding ----------
  add(anchor) {
    menu(anchor, [
      { icon: "drive", label: "From Google Drive", hint: "My Drive, shared folders, shortcuts", run: () => this.show("drive") },
      fileRow({ icon: "device", label: "From this device", hint: settings.newIn === "drive" ? "Also uploaded to Google Drive" : "Stays only on this device", accept: "application/pdf,.pdf", multiple: true, onfiles: files => this.importFiles(files) }),
      !isIOS && "webkitdirectory" in HTMLInputElement.prototype && { icon: "folder", label: "Folder from this device", hint: "With its subfolders", run: () => this.pick(true) },
      !PREVIEW && { icon: "share", label: "From another app", hint: isIOS ? "With its Share button" : "Drag it here, paste it, or Open with", run: () => this.#ways() },
      { icon: "link", label: "From a Drive link", hint: "Paste the link of a shared PDF", off: !auth.connected, run: () => this.fromLink() },
      "-",
      { icon: "page", label: "New text document", hint: "To type on, like in Word", run: async () => { const name = `Text ${new Date().toLocaleDateString("en-CA")}`, got = (await askText("New text document", { value: name, label: "Name", yes: "Create" }))?.trim(), { w = 595, h: ht = 842 } = settings.doc?.pg || {}; if (got) this.#notebook(got, { tpl: "doc", w, h: ht, unnamed: got === name && settings.autoName !== "off" }, sync.now(this.here)); } },
      { icon: "note", label: "New notebook", hint: "With or without a cover, on ruled, dotted and other paper", run: async () => { const got = await choosePaper({ title: "New notebook", name: `Notes ${new Date().toLocaleDateString("en-CA")}`, now: { tpl: settings.paper, pc: settings.paperTone } }); if (got) this.#notebook(got.name, got, sync.now(this.here)); } },
      { icon: "folderadd", label: "New folder", run: () => this.#newFolder(this.here).then(() => { if (this.view === "device") this.show(this.here ? `f:${this.here}` : "all"); }) },
    ].filter(Boolean));
  }
  async #notebook(name, paper, parent) { const doc = paper.tpl === "doc", made = await newNotebook(name, paper, parent); this.#stays(made); this.openDoc(made, { tool: doc || hasBoxes(paper.tpl) ? "read" : "pen", type: doc, ...(paper.cover && { page: 1 }) }); } // with a cover: the first page to write on
  async pick(folder, open) { const files = await chooseFiles(folder ? { webkitdirectory: true } : { accept: "application/pdf,.pdf", multiple: true }); if (files.length) this.importFiles(files, open); }
  // The tap has to land on the file input itself. A button that only calls click() does nothing on iPhone inside a preview.
  #fileLabel(label, open) {
    return h("label.primary", { style: { position: "relative" } }, label, h("input", {
      type: "file", accept: "application/pdf,.pdf", multiple: true,
      style: { position: "absolute", inset: "0", width: "100%", height: "100%", opacity: "0", fontSize: "16px" },
      onchange: e => { const files = [...(e.target.files || [])]; e.target.value = ""; if (files.length) this.importFiles(files, open); },
    }));
  }
  // Files from this device. Those from a folder say where they were (webkitRelativePath, or the path a dropped folder gave them): the same folders are made here.
  // open: they are wanted now, each in its tab. Else several PDFs are only added.
  async importFiles(files, open) {
    const isPdf = f => f.type === "application/pdf" || /\.pdf$/i.test(f.name), pdfs = files.filter(isPdf), base = sync.now(this.here);
    if (!pdfs.length) return toast(files.some(f => f.webkitRelativePath || f.path) ? "There are no PDFs in this folder." : "Only PDF files can be added.", { kind: "bad" });
    const toDrive = settings.newIn === "drive" && !PREVIEW, big = pdfs.reduce((n, f) => Math.max(n, f.size), 0), shrink = toDrive ? await chooseSize(pdfs.length === 1 ? cleanName(pdfs[0].name) : `The largest of these ${pdfs.length} PDFs`, big) : "";
    const made = new Map([["", base]]); // folder path -> folder here
    const folderFor = async path => {
      if (!made.has(path)) {
        const cut = path.lastIndexOf("/"), up = sync.now(await folderFor(cut < 0 ? "" : path.slice(0, cut))), name = path.slice(cut + 1), twin = lib.tree().kids.get(lib.place(up)).find(f => f.name === name);
        made.set(path, twin ? twin.id : await sync.newFolder(name, up, !toDrive));
      }
      return made.get(path);
    };
    const note = pdfs.length > 5 && toast(`Adding ${pdfs.length} PDFs`, { ms: 3600000 });
    const docs = [];
    for (const f of pdfs) {
      const path = (f.webkitRelativePath || f.path || "").split("/").slice(0, -1).join("/");
      try { const parent = sync.now(await folderFor(path)); docs.push(await lib.importFile(f, { toDrive, parent: lib.place(parent) || lib.root, shrink: f.size > 1e6 && shrink, unnamed: wantsName(f.name) })); } catch (e) { toast(`${f.name}: ${e.message}`, { kind: "bad" }); }
      note?.text?.(`Adding ${Math.min(docs.length + 1, pdfs.length)} of ${pdfs.length} PDFs`);
    }
    note?.close?.();
    const last = docs.at(-1), n = docs.length, few = n <= 30 && made.size === 1; // a whole folder is not opened
    if (!last) return;
    this.#stays(last);
    if (pdfs.length === 1) this.openDoc(last);
    else if (open && few) this.pdfs.openAll(docs);
    else { toast(`${n} PDFs added${made.size > 1 ? `, with ${made.size - 1} ${made.size === 2 ? "folder" : "folders"}` : ""}`, few ? { action: "Open them", ms: 7000, run: () => this.pdfs.openAll(docs) } : {}); shrinker.run(); }
    if (docs.some(d => d.unnamed) && n > 1) nameAll(docs);
  }
  // Something new was stored here: the browser is asked not to clear it away. In Safari, a website that is not used for a week may lose it anyway
  async #stays(doc) {
    navigator.storage?.persist?.();
    if (!doc.local || PREVIEW || !isWebKit || isStandalone || Date.now() - ((await db.get("kv", "warned")) || 0) < 864e5) return; // told once a day
    await db.put("kv", "warned", Date.now());
    toast(`This exists only here, and Safari may delete what a website stores after 7 days without use. Add InkShelf to the ${isIOS ? "Home Screen" : "Dock"}, or upload it to Google Drive.`, { ms: 14000 });
  }
  #ways() { showWays(lib.folders.get(lib.root)?.name || APP_FOLDER); }
  // PDFs that came into the app's folder from outside: from the Share menu of another app, or put there in Google Drive
  async #arrived(docs, seen) {
    const n = docs.length;
    if (!n) return;
    const odd = n <= 5 ? docs.filter(d => !d.readOnly && wantsName(d.name)) : []; // not a whole folder that somebody keeps in order in Drive
    for (const d of odd) d.unnamed = true;
    if (odd.length) await lib.saveMany(odd);
    seen(() => {
      toast(n === 1 ? `New from Google Drive: ${cleanName(docs[0].name)}` : `${n} new PDFs from Google Drive`, { ms: 14000, ...(n === 1 ? { action: "Open", run: () => this.openDoc(docs[0]) } : n <= 5 ? { action: "Open them", run: () => this.pdfs.openAll(docs) } : { action: "Show", run: async () => { await this.pdfs.leave(); this.reveal(docs[0]); } }) });
      if (odd.length) setTimeout(() => nameAll(odd), 7000); // they are downloaded meanwhile
    });
  }
  // Saved to the top of My Drive a moment ago, most likely because the Share menu asked for no folder
  #nearby(files) {
    const n = files.length;
    toast(n === 1 ? `${cleanName(files[0].name)} was just saved to My Drive.` : `${n} PDFs were just saved to My Drive.`, { ms: 16000, action: "Move to InkShelf", run: async () => {
      try {
        const docs = [];
        for (const f of files) { const doc = await sync.takeIn(f, this.here); if (wantsName(doc.name)) await lib.save(doc, { unnamed: true }); docs.push(doc); }
        if (n === 1) this.openDoc(docs[0]); else this.pdfs.openAll(docs);
      } catch (e) { toast(`Not moved: ${e.message}`, { kind: "bad", ms: 8000 }); }
    } });
  }
  async fromLink(text) {
    text ||= await askText("Open a Drive link", { label: "Google Drive link", hint: "In Google Drive: Share, Copy link", yes: "Open" });
    if (!text) return;
    const id = /(?:\/d\/|[?&]id=|\/folders\/)([\w-]{20,})/.exec(text)?.[1] || (/^[\w-]{25,}$/.test(text.trim()) && text.trim());
    if (!id) return toast("That does not look like a Google Drive link.", { kind: "bad" });
    this.fromDrive(id);
  }
  // Opens a Drive file by id (link, "Open with" in Drive): copies it into the app folder first
  async fromDrive(idOrFile) {
    const t = toast("Opening from Google Drive", { ms: 60000 });
    try {
      const f = typeof idOrFile === "string" ? await drive.get(idOrFile) : idOrFile;
      if (f.mimeType === FOLDER) { t.close(); return this.show("drive", { folder: f }); }
      if (f.mimeType !== "application/pdf" && f.mimeType !== SHORTCUT) throw new Error("this file is not a PDF");
      t.text(`Copying to ${lib.folders.get(lib.place(sync.now(this.here)))?.name || HOME}`);
      const { doc, copied } = await sync.adopt(f, this.here), into = lib.folders.get(lib.place(doc.parent))?.name;
      t.close();
      if (copied) { const shrink = await chooseSize(cleanName(doc.name), doc.size); await lib.save(doc, { shrink: shrink || undefined, unnamed: wantsName(doc.name) || undefined }); }
      if (copied) toast(`Copied to ${into ? `the folder ${into}` : HOME}. The original stays as it is.`);
      this.openDoc(doc);
    } catch (e) { t.close(); toast(`Could not open it: ${e.message}`, { kind: "bad", ms: 8000 }); }
  }

  #mate(d) { const { last, list } = this.pdfs; return canPair() && last && last !== d.id && list.includes(last) ? lib.docs.get(last) : null; } // the PDF that was in front last
  // ---------- menus ----------
  #storing(d) { // where a PDF is kept
    const waiting = d.up || d.edited || d.small || (d.inkRev || 0) !== (d.inkPushed || 0);
    return [
      d.local ? { icon: "cloudup", label: "Upload to Google Drive", hint: d.up ? "Waiting to upload" : auth.connected ? "Then it syncs with your other devices" : "Sign in to Google Drive first", off: !!d.up || !auth.connected, run: () => this.upload([d]) } : { icon: "cloudup", label: "Update the PDF in Drive now", hint: d.err || (d.edited ? "Has annotations that are not in the Drive PDF yet" : "Up to date"), off: !auth.connected || d.readOnly, run: () => { sync.publishSoon(d); toast("Uploading"); } },
      !d.local && !lib.archived(d) && { icon: "pin", label: "Keep on this device", hint: d.has ? "" : `Downloads it now, ${fmtBytes(d.size)}`, on: !!d.pin, run: async () => { await lib.save(d, { pin: !d.pin, err: undefined }); if (d.pin && !d.has) sync.download(d).catch(e => toast(`Not downloaded: ${e.message}`, { kind: "bad" })); } },
      !d.local && d.has && { icon: "clouddown", label: "Remove download", hint: waiting ? "Wait until it is uploaded" : `Frees ${fmtBytes(d.base?.size)}, stays in Drive`, off: waiting, run: () => lib.dropFile(d) },
    ];
  }
  docMenu(a, d) {
    const [up, ...keep] = this.#storing(d);
    menu(a, [
      { icon: "file", label: "Open", run: () => this.openDoc(d) },
      this.#mate(d) && { icon: "split", label: "Open side by side", hint: `Beside ${cleanName(this.#mate(d).name)}`, run: () => this.pdfs.join(d) },
      { icon: "rename", label: "Rename", hint: "Also by its title", run: () => renameOne(d) },
      lib.archived(d) ? { icon: "archive", label: "Take out of the archive", run: () => this.#unarchive([d.id]) } : { icon: "archive", label: "Archive", hint: "Only in Google Drive, not searched", run: () => this.#archive([d.id]) },
      !lib.archived(d) && { icon: "move", label: "Move to folder", hint: `Now in ${lib.folders.get(lib.place(d.parent))?.name || HOME}`, run: () => this.#moveTo([d.id]) },
      { icon: "tag", label: "Tags", hint: tags.of(d).map(t => t.name).join(", ") || "Colours and names for PDFs that belong together", run: () => tagPdfs([d]) },
      { icon: "select", label: "Select several", run: () => this.#pick(d.id) },
      ...(isTouch || !canShare() ? [{ icon: "share", label: "Share or save a copy", off: !d.has && !auth.connected, run: () => exportDoc(d) }] : [
        { icon: "share", label: "Share", hint: /Mac/.test(navigator.platform) ? "AirDrop, Mail, Messages and other apps" : "Mail and other apps", off: !d.has && !auth.connected, run: () => exportDoc(d, false, "share") },
        { icon: "save", label: "Save a copy", off: !d.has && !auth.connected, run: () => exportDoc(d, false, "save") }]),
      "-",
      up,
      !d.readOnly && { icon: "smaller", label: "Make smaller", hint: d.shrink ? "Waiting to be made smaller" : `Now ${fmtBytes(d.size)}`, off: !!d.shrink || PREVIEW, run: () => askSmaller(d) },
      ...keep,
      { icon: "info", label: "Properties", hint: [d.pages && `${d.pages} ${d.pages === 1 ? "page" : "pages"}`, fmtBytes(d.size)].filter(Boolean).join(", "), run: () => showProps(d) },
      "-",
      { icon: "trash", label: "Delete", danger: true, run: () => this.#remove([d.id]) },
    ], { title: cleanName(d.name) });
  }

  // ---------- Google Drive browser ----------
  #drive(extra = {}) {
    if (!auth.connected) {
      fill(this.main, this.#top("Google Drive"), h(".welcome", h("h2", "Connect Google Drive"), h("p", "Sign in with Google and press Allow. Then you can open PDFs from My Drive."), h(".actions", h("button.primary", { type: "button", onclick: () => this.signIn() }, "Continue with Google"))));
      return;
    }
    const st = (this.dv ||= { place: "mine", path: [] });
    if (extra.folder) { st.place = "mine"; st.path = [{ id: extra.folder.id, name: extra.folder.name }]; st.q = ""; }
    if (extra.q !== undefined) st.q = extra.q;
    const places = [["mine", "drive", "My Drive"], ["shared", "people", "Shared with me"], ["recent", "clock", "Recent"], ["starred", "star", "Starred"], ["drives", "folder", "Shared drives"]];
    const input = h("input", { type: "search", placeholder: "Search Google Drive", "aria-label": "Search Google Drive", value: st.q || "", oninput: debounce(() => { st.q = input.value.trim(); load(); }, 450) });
    const crumbs = h(".crumbs"), list = h(".dlist"), more = h("button.plain.more", { type: "button", hidden: true, onclick: () => load(true) }, "Show more");
    const go = f => { st.path.push({ id: f.id, name: f.name }); st.q = input.value = ""; load(); };
    const into = h(".goes"), whole = h("button.plain.small", { type: "button", hidden: true, onclick: () => this.#copyFolder(st.path.at(-1)) }, icon("folderadd", 18), h("span", "Copy this folder with its subfolders"));
    const goes = () => { const way = lib.path(sync.now(this.here)).map(f => f.name); fill(into, h("span", "New copies go to"), h("button.linky", { type: "button", onclick: async () => { const place = await this.pickPlace("Where should new copies go?", "Use this folder", { at: sync.now(this.here) }); if (place !== null) { this.here = place; goes(); } } }, [HOME, ...way].join(" / "))); };
    goes();
    let token = null, turn = 0, shown = []; // shown: what was loaded so far
    const entry = f => { // a folder or a PDF, maybe through a shortcut
      const link = f.mimeType === SHORTCUT, kind = link ? f.shortcutDetails?.targetMimeType : f.mimeType, dir = kind === FOLDER, id = link ? f.shortcutDetails?.targetId : f.id;
      if (!dir && kind !== PDF) return null;
      const mine = (!dir && (lib.byDrive(id) || [...lib.docs.values()].find(d => d.src === id && !d.trash))) || null;
      return { f, id, dir, link, mine, name: dir ? f.name : cleanName(f.name), size: dir ? "" : fmtBytes(+f.size), when: f.modifiedTime ? fmtAgo(Date.parse(f.modifiedTime)) : "", run: () => (dir ? go({ id, name: f.name }) : mine ? this.openDoc(mine) : this.fromDrive(f)) };
    };
    const row = e => h("button.drow", { type: "button", onclick: e.run }, e.dir ? icon("folder", 24) : pdfSign(26), h("span.name", e.name), e.mine && h("span.tag", `In ${APP_FOLDER}`), h("small", e.size), h("small.when", e.when));
    const card = e => h(".fold", h("button.fopen", { type: "button", onclick: e.run }, icon("folder", 28), h("span", h("b", e.name), h("small", e.when || "Shared drive"))));
    const tile = e => h(".tile.far", h("button.stand", { type: "button", "aria-label": `Open ${e.name}`, onclick: e.run }, this.#face(e)), h(".cap", h("button.name", { type: "button", tabIndex: -1, title: e.name, onclick: e.run }, e.name), h(".sub", pdfSign(20), h("span.facts", [e.size, e.when].filter(Boolean).join(", ")), e.mine && h("span.st", { title: `In ${APP_FOLDER}` }, icon("shelf", 18)))));
    const draw = more => {
      if (settings.driveView !== "grid") return list.append(...more.map(row));
      const into = (cls, add, make) => { if (!add.length) return; let box = list.querySelector(cls); if (!box) list[cls === ".folders" ? "prepend" : "append"]((box = h(cls))); box.append(...add.map(make)); };
      into(".folders", more.filter(e => e.dir), card);
      into(".covers", more.filter(e => !e.dir), tile);
    };
    const eye = h("span.eye"), look = () => { const grid = settings.driveView === "grid"; fill(eye, btn(grid ? "list" : "grid", grid ? "Show as a list" : "Show covers", async () => { await settings.set("driveView", grid ? "list" : "grid"); look(); if (shown.length) { fill(list); draw(shown); } })); };
    look();
    const load = async next => {
      const my = ++turn;
      fill(crumbs, ...(st.path.length && !st.q ? [h("button", { type: "button", onclick: () => { st.path = []; load(); } }, places.find(p => p[0] === st.place)[2]), ...st.path.flatMap((p, i) => [icon("back", 14), h("button", { type: "button", onclick: () => { st.path.length = i + 1; load(); } }, p.name)])] : []));
      for (const b of bar.children) b.classList.toggle("on", b.dataset.p === st.place && !st.q);
      whole.hidden = !st.path.length || !!st.q || lib.folders.has(st.path.at(-1).id) || (st.place === "drives" && st.path.length < 2);
      if (!next) { token = null; shown = []; fill(list, h("p.empty", "Loading")); }
      try {
        if (st.place === "drives" && !st.path.length && !st.q) {
          const ds = await drive.sharedDrives();
          if (my !== turn) return;
          more.hidden = true;
          shown = ds.map(d => entry({ ...d, mimeType: FOLDER }));
          fill(list, !ds.length && h("p.empty", "You have no shared drives."));
          draw(shown);
          return;
        }
        const cur = st.path.at(-1), q = st.q ? drive.searchQuery(st.q) : cur ? drive.folderQuery(cur.id) : st.place === "shared" ? drive.sharedQuery() : st.place === "recent" ? drive.recentQuery() : st.place === "starred" ? drive.starredQuery() : drive.folderQuery("root");
        const r = await drive.page(q, token);
        if (my !== turn) return;
        const rows = r.files.map(entry).filter(Boolean);
        if (!next) fill(list);
        shown.push(...rows);
        draw(rows);
        token = r.nextPageToken;
        more.hidden = !token;
        if (!list.children.length) fill(list, h("p.empty", st.q ? `No PDF in Google Drive matches "${st.q}".` : "No PDFs or folders here."));
      } catch (e) { if (my === turn) fill(list, h("p.empty", e.name === "Offline" ? "You are offline. PDFs already in your library still open." : e.message), h("button.plain", { type: "button", onclick: () => load() }, "Try again")); }
    };
    const bar = h(".places", places.map(([k, ic, label]) => h("button", { type: "button", dataset: { p: k }, onclick: () => { Object.assign(st, { place: k, path: [], q: "" }); input.value = ""; load(); } }, icon(ic, 18), h("span", label))));
    fill(this.main, this.#top("Google Drive", eye, btn("link", "Open a Drive link", () => this.fromLink())), h(".searchbox", icon("search", 20), input), into, bar, h(".crumbrow", crumbs, whole), list, more);
    load();
  }

  // The first page of a PDF in Drive: the cover of its copy in the library, the picture kept from the last time, Drive's own one, or read from the PDF
  #face({ f, id, link, mine }) {
    if (mine) return this.#cover(mine);
    const box = h(".cover", h(".blank.sign", pdfSign(46)));
    box.load = async () => {
      const file = link ? await drive.get(id).catch(() => null) : f, mark = file?.md5Checksum || file?.modifiedTime, thumb = file?.thumbnailLink;
      if (!file) return;
      const put = im => { if (im) fill(box, im); return !!im; }, b = await kept(id, mark);
      if (b && put(await picture(b))) return;
      if (thumb && refused < 5) {
        if (put((await picture(thumb.replace(/=s\d+$/, "=s440"))) || (await picture(thumb)))) { refused = -Infinity; return; }
        refused++;
      }
      try { put(await picture(await peek({ id, size: file.size, mark }, () => visible(box)))); } catch (e) { if (e.name === "AbortError" && box.isConnected) { box.load = again; near.observe(box); } } // it was scrolled away: when it comes back
    };
    const again = box.load;
    near.observe(box);
    return box;
  }

  // A folder somewhere in Drive, with everything in it, comes to where new copies go
  async #copyFolder({ id, name }) {
    const stop = new AbortController(), signal = stop.signal, say = toast(`Looking into ${name}`, { action: "Stop", run: () => stop.abort(), ms: 3600000 });
    try {
      const plan = await sync.survey(id, name, { signal, onProgress: n => say.text(`Looking into ${name}: ${n} files and folders so far`) });
      say.close();
      if (!plan) return;
      const { files, dirs, bytes, more } = plan, inner = dirs.filter((d, i) => i && d.n).length;
      if (more) return toast(`"${name}" holds more than 3000 PDFs. Copy its subfolders one by one.`, { kind: "bad", ms: 9000 });
      if (!files.length) return toast(`There are no PDFs in "${name}".`);
      const known = new Set([...lib.docs.values()].filter(d => !d.trash).flatMap(d => [d.src, d.driveId])), fresh = files.filter(f => !known.has(f.id)).length;
      const place = sync.now(this.here), into = [HOME, ...lib.path(place).map(f => f.name)].join(" / ");
      if (!(await ask(`Copy "${name}"?`, `${files.length} ${files.length === 1 ? "PDF" : "PDFs"}${inner ? ` in ${inner + 1} folders` : ""}, ${fmtBytes(bytes) || "size unknown"}, ${files.length === 1 ? "is" : "are"} copied to ${into}.${fresh < files.length ? ` ${files.length - fresh} of them ${files.length - fresh === 1 ? "is" : "are"} already in InkShelf and stay where they are.` : ""} The originals do not change. The copies take up the same space again in your Google Drive.`, "Copy"))) return;
      const go = new AbortController(), run = toast(`Copying 0 of ${files.length}`, { action: "Stop", run: () => go.abort(), ms: 3600000 });
      let r;
      try { r = await sync.copyFolder(plan, place, { signal: go.signal, onProgress: n => run.text(`Copying ${n} of ${files.length}`) }); } finally { run.close(); }
      if (r.ended) toast(`Stopped after ${r.copied} PDFs: ${r.ended.name === "Offline" ? "no connection" : r.ended.message}. Copy the folder again to add the rest.`, { kind: "bad", ms: 12000 });
      else if (r.bad.length) toast(`${r.copied} copied. ${r.bad.length} could not be copied, such as "${r.bad[0].name}": ${r.bad[0].why}`, { kind: "bad", ms: 15000 });
      else toast(go.signal.aborted ? `Stopped after ${r.copied} PDFs. Copy the folder again to add the rest.` : `${r.copied} ${r.copied === 1 ? "PDF" : "PDFs"} copied.`, { ms: 7000 });
      if (r.folder && this.view === "drive") this.show(place ? `f:${place}` : "all"); // where the new folder is now, so that the next one lands beside it
      const odd = r.docs.filter(d => wantsName(d.name));
      for (const d of odd) d.unnamed = true;
      if (odd.length) { await lib.saveMany(odd); nameAll(); }
    } catch (e) { say.close(); if (e.name !== "AbortError") toast(`The folder was not copied: ${e.message}`, { kind: "bad", ms: 9000 }); }
  }

  // ---------- search everything: names, and the words inside, each in its own list ----------
  #search(q = this.q || "") {
    const names = h("section.found"), list = h("section.found"), note = h("p.note", { "aria-live": "polite" }), kinds = h(".places");
    const input = h("input", { type: "search", placeholder: "Search every PDF, also in Thai", "aria-label": "Search every PDF", value: q, autocomplete: "off", autocapitalize: "off", spellcheck: false, oninput: debounce(() => run(), 280), onkeydown: e => { if (e.key === "Enter") run(); } });
    const tabs = () => fill(kinds, [["all", "search", "All"], ["names", "file", "Names"], ["text", "text", "Text inside"]].map(([k, ic, label]) => h(`button${settings.searchIn === k ? ".on" : ""}`, { type: "button", "aria-pressed": String(settings.searchIn === k), onclick: async () => { await settings.set("searchIn", k); tabs(); run(); } }, icon(ic, 18), h("span", label))));
    let stop = null;
    const run = async () => {
      stop?.abort();
      const my = (stop = new AbortController()), text = (this.q = input.value.trim()), what = settings.searchIn;
      fill(names);
      fill(list);
      if (text.length < 2) { note.textContent = what === "names" ? "Finds PDFs and folders by their names." : `Finds ${what === "all" ? "names, and " : ""}words inside PDFs, recognized scans and your typed notes. Put a phrase in quotes for an exact match.`; return; }
      const named = what === "text" ? [] : searchNames(text), some = what === "all" ? 6 : SHOWN, rows = h(".rows", named.slice(0, some).map(x => this.#named(x)));
      if (named.length) fill(names, h("h2", "Names", h("em", String(named.length))), rows, named.length > some && h("button.linky", { type: "button", onclick: e => { e.currentTarget.remove(); rows.append(...named.slice(some, SHOWN).map(x => this.#named(x))); } }, `Show ${Math.min(named.length, SHOWN) - some} more names`));
      const rest = auth.connected && h("button.linky", { type: "button", onclick: () => this.show("drive", { q: text }) }, "Search the rest of Google Drive");
      if (what === "names") return void fill(note, named.length ? "" : "No PDF, folder or tag has this name.", " ", rest);
      note.textContent = "Searching inside the PDFs";
      const head = h("em"), box = h(".results");
      let found = 0;
      const r = await searchAll(text, x => { if (my.signal.aborted) return; if (!found++) fill(list, h("h2", "Text inside", head), box); head.textContent = String(found); if (found <= SHOWN) box.append(this.#result(x, text)); }, my.signal, (n, all) => { if (!my.signal.aborted && all > 100) note.textContent = `Searching, ${n} of ${all}`; });
      if (my.signal.aborted || !r) return;
      fill(note, found ? `Found in the text of ${found} ${found === 1 ? "PDF" : "PDFs"}${found > SHOWN ? `, the first ${SHOWN} are shown` : ""}.` : `Not found in the text of ${r.searched} PDFs.`, r.missing ? ` ${r.missing} ${r.missing === 1 ? "PDF is" : "PDFs are"} not searchable yet: not read, or a scan.` : "", lib.archive && lib.tree().total.get(lib.archive.id) ? " The archive is not searched." : "", " ", rest);
      const w = !isIOS && indexer.waiting;
      if (w) note.append(h("span.more", `${w.n} PDFs (${fmtBytes(w.bytes)}) are not read yet, because that downloads each of them once. `, h("button.linky", { type: "button", onclick: async () => { await settings.set("readAll", true); indexer.run(); toast("Reading them in the background. You can keep working."); run(); } }, "Read them now")));
    };
    tabs();
    fill(this.main, this.#top("Search all PDFs"), h(".searchbox.big", icon("search", 22), input), kinds, note, names, list);
    run();
    if (!isTouch || !q) input.focus();
  }
  #named({ doc, folder, tag, name, at }) { // one name that fits, with the words marked in it
    let from = 0;
    const words = at.flatMap(([a, b]) => { if (a < from) return []; const out = [name.slice(from, a), h("mark", name.slice(a, b))]; from = b; return out; });
    if (tag) return h("button.named", { type: "button", onclick: () => this.show(`t:${tag.id}`) }, dyed(h("i.dir", icon("tag", 26)), tag.c), h("span", h("b", words, name.slice(from)), h("small", `Tag, ${tags.docs(tag.id).length ? this.#count(tags.docs(tag.id).length) : "no PDFs yet"}`)));
    const { total, kids } = folder ? lib.tree() : {}, place = lib.path((doc || folder).parent).map(f => f.name).join(" / ");
    return h("button.named", { type: "button", onclick: () => (doc ? this.openDoc(doc) : this.show(`f:${folder.id}`)) }, doc ? this.#cover(doc) : dye(h("i.dir", icon("folder", 26)), folder.id), h("span", h("b", words, name.slice(from)), h("small", [folder && `Folder, ${this.#count(total.get(folder.id), kids.get(folder.id).length)}`, place && `in ${place}`, doc && !place && this.#meta(doc)].filter(Boolean).join(", "))));
  }
  #result({ doc, hits, total }, q) {
    const row = x => h("button.hit", { type: "button", onclick: () => this.openDoc(doc, { page: x.page, key: x.key, query: q }) }, h("b", x.typed ? "Typed text" : x.note ? "Note" : `Page ${x.page + 1}`), h("span", x.before, h("mark", x.hit), x.after));
    const box = h(".hits", hits.slice(0, 3).map(row)), rest = hits.slice(3, 60);
    return h("section.res", h("button.rhead2", { type: "button", onclick: () => this.openDoc(doc) }, this.#cover(doc), h("span", h("b", cleanName(doc.name)), h("small", [`${total} ${total === 1 ? "match" : "matches"} on ${hits.length} ${hits.length === 1 ? "page" : "pages"}`, lib.place(doc.parent) && `in ${lib.path(doc.parent).map(f => f.name).join(" / ")}`].filter(Boolean).join(", ")))), box, rest.length > 0 && h("button.linky", { type: "button", onclick: async e => { e.currentTarget.remove(); box.append(...(await hitWords(doc, rest, q)).map(row)); } }, `Show ${rest.length} more`));
  }

  // ---------- settings: a short list, and a page for each entry ----------
  get #inSet() { return this.view === "settings" || this.view.startsWith("s:"); }
  #parts() { // [id, sign, title, what is in it or how it stands]. An empty one begins the next group
    const on = auth.connected, s = sync.status, bad = s.state === "error" || s.state === "warn", often = OFTEN.find(x => x[0] === backup.conf?.how)?.[1];
    return [
      ["drive", "drive", "Google Drive", !on ? "Not signed in" : bad ? s.text || "Some PDFs could not be uploaded" : !auth.stays && !auth.guest ? "Google ends this sign-in every hour" : `Signed in, last synced ${fmtAgo(s.last)}`, !on || bad || (!auth.stays && !auth.guest)],
      on && ["devices", "device", "Your other devices", "How to sign in there"],
      on && !PREVIEW && ["backup", "duplicate", "Backup", backup.busy ? "Running now" : backup.error || (backup.conf ? often : "Not set up"), !!backup.error && !backup.busy],
      [],
      ["new", "pageadd", "New files", "Where they are kept, and their names"],
      ["saving", "cloudup", "Saving", "Updating the PDF in Drive, its size"],
      ["storage", "clouddown", "Storage and offline", "What is stored on this device"],
      [],
      ["reading", "book", "Reading", "Scrolling, page size, tabs, contents"],
      ["writing", "pen", "Writing", "Finger and pencil, new text boxes"],
      ["text", "ocr", "Text recognition and search", "Language and method for scans"],
      [],
      ["look", "palette", "Look", "Theme, colour of the tabs, animations"],
      ["lock", "lock", "Lock", lock.set ? "On, with a passcode" : "Off"],
      ["update", "sync", "Updates", `You have v${VERSION}`],
      !isStandalone && !PREVIEW && ["install", "grid", "Install", "Use OVRA like an app"],
    ].filter(Boolean);
  }
  #settings() {
    const parts = this.#parts(), id = this.view.slice(2), part = parts.find(x => x[0] === id), shown = this.main.querySelector(".settings")?.dataset.of;
    if (this.view !== "settings" && !part) return this.show("settings"); // signed out, for one
    if (["", "backup"].includes(part?.[0] || "") && (shown !== (part ? id : "") || Date.now() - backup.asked > 30e3)) backup.refresh().catch(() => {}); // how it went on another device
    const top = shown === (part ? id : "") ? this.main.scrollTop : part ? 0 : this.setTop || 0; // the list is where it was
    if (part) fill(this.main, this.#top(part[2]), h(".settings", { dataset: { of: id } }, h("section", ...this.#rows(id))));
    else {
      const groups = [[]];
      for (const x of parts) x.length ? groups.at(-1).push(x) : groups.push([]);
      fill(this.main, this.#top("Settings"), h(".settings", { dataset: { of: "" } }, groups.map(g => h(".setlist", g.map(([k, ic, label, hint, warn]) => h("button.setrow", { type: "button", onclick: () => { this.setTop = this.main.scrollTop; this.show(`s:${k}`); } }, icon(ic, 22), h("span", h("b", label), h(`small${warn ? ".bad" : ""}`, hint)), icon("down", 16))))),
        h("p.fine", { onclick: e => { const p = e.currentTarget; p.taps = e.timeStamp - p.at < 900 ? p.taps + 1 : 1; p.at = e.timeStamp; if (p.taps === 7) { p.taps = 0; import("./inkmeter.js").then(m => toast(m.measure() ? "The pen is measured now. Write something." : "The pen is not measured any more.")); } } }, `OVRA v${VERSION}${NAME && ` ${NAME}`}. Built with PDF.js, Tesseract.js, HarfBuzz and free fonts, among them Bai Jamjuree and Sarabun.`),
        h("p.updatebtn", h("button.plain", { type: "button", onclick: e => this.#checkUpdate(e.currentTarget) }, "Check for updates"))));
    }
    this.main.scrollTop = top;
  }
  #rows(id) { // what one page of the settings shows
    const pick = (key, label, list, hint, after) => h("label.set", h("span", h("b", label), hint && h("small", hint)), h("select", { "aria-label": label, onchange: async e => { await settings.set(key, list[e.target.selectedIndex][0]); if (key === "theme") applyTheme(); after?.(); } }, list.map(([v, t]) => h("option", { value: v, selected: settings[key] === v }, t))));
    const flip = (key, label, hint, after) => h("label.set", h("span", h("b", label), hint && h("small", hint)), h("input", { type: "checkbox", className: "switch", checked: settings[key], onchange: async e => { await settings.set(key, e.target.checked); after?.(); } }));
    const act = (label, hint, text, run, kind = "plain") => h(".set", h("span", h("b", label), hint && h("small", hint)), h(`button.${kind}.small`, { type: "button", onclick: run }, text));
    const on = auth.connected;
    if (id === "drive") {
      const s = sync.status, folder = lib.folders.get(lib.root)?.name || APP_FOLDER, who = h("small", "");
      if (on && navigator.onLine !== false) drive.about().then(a => { who.textContent = `${a.user.emailAddress}${a.storageQuota?.limit ? `, ${fmtBytes(+a.storageQuota.limit - +a.storageQuota.usage)} free` : ""}`; }).catch(() => {});
      return [
        on ? h(".set", h("span", h("b", "Signed in"), who, h("small", s.state === "error" || s.state === "warn" ? s.text || "Some PDFs could not be uploaded" : `Last synced ${fmtAgo(s.last)}`)), h("button.plain.small", { type: "button", onclick: () => { sync.everything(); toast("Checking everything again"); } }, "Sync now")) : act("Not signed in", "Your PDFs stay on this device until you sign in", "Sign in with Google", () => this.signIn(), "primary"),
        on && !auth.stays && !auth.guest && h("p.warnline", icon("warn", 18), "Google ends this sign-in every hour. Add the client secret once and all your devices stay signed in.", h("button.linky", { type: "button", onclick: () => this.show("setup") }, "Add it")),
        on && act("App folder", `PDFs you open are copied into "${folder}"`, "Change", () => this.#pickFolder()),
        on && act("Sign out", "PDFs already on this device stay here", "Sign out", async () => { if (await ask("Sign out of Google Drive?", "What you write after this stays on this device until you sign in again.", "Sign out")) { await sync.disconnect(); await backup.forget(); this.show("s:drive"); } }),
        on && !auth.guest && !auth.apart && !PREVIEW && act("Let friends sign in", self.INKSHELF_CONFIG?.friendsId ? "With their own Google Drive. Add new friends on Google's page first" : "With their own Google Drive. Send them an address", "Show", friendsDialog),
        auth.guest && act("Stay signed in", "Google asks again from time to time. With a registration of your own it does not", "Show how", () => this.show("setup")),
        !PREVIEW && !auth.guest && act("App registration", auth.apart ? "Your own, for your Google Drive" : auth.fresh ? "Not your copy? Register it for your own Google Drive" : auth.configured ? "The Google client this copy uses" : "Needed once before anyone can sign in", auth.configured && !auth.fresh ? "Edit" : "Set up", () => this.show("setup"))];
    }
    if (id === "devices") return [
        auth.apart ? h("p.setp", "Open the same address there. On the start page choose ", h("b", "Use a code from another device"), ", and show the code here.") : auth.inSite ? h("p.setp", "Open the same address there and sign in with the same Google account: ", h("b", auth.redirectUri.replace("https://", ""))) : siteBox(),
        auth.stays && act(auth.apart ? "Code for another device" : "Sign-in does not work there?", auth.apart ? "Whoever has it can open your Drive, so show it only to your own devices" : "Connect that device with a code instead", "Show code", () => connectDevice.show())];
    if (id === "backup") return backupRows();
    if (id === "new") {
      const only = [...lib.docs.values()].filter(d => d.local && !d.up && !d.trash);
      return [
        !PREVIEW && flip("keepNew", "Keep new PDFs on this device", "They open at once, also without internet, and sync with Google Drive as usual. This is also for new PDFs from your other devices.", () => sync.kick()),
        !PREVIEW && pick("newIn", "What I add on this device", [["drive", "Sync with Drive"], ["device", "Only on this device"]], "New notebooks, text documents and PDFs", () => { if (settings.newIn === "drive" && on && only.length) this.#uploadAll(only); this.#settings(); }),
        only.length > 0 && act("Only on this device", `${only.length} ${only.length === 1 ? "PDF" : "PDFs"}, ${fmtBytes(only.reduce((n, d) => n + (d.size || 0), 0))}. Your other devices do not have ${only.length === 1 ? "it" : "them"}`, on ? "Upload all" : "Show", () => (on ? this.#uploadAll(only) : this.show("device"))),
        !PREVIEW && act("From other apps", waysHint, "Show how", () => this.#ways()),
        pick("autoName", "Name them by their title", [["code", "Only unclear names"], ["all", "Always"], ["off", "Never"]], "ehab368.pdf becomes 2021 ESC Guidelines for heart failure. For PDFs you have already: Select several, then Rename.")];
    }
    if (id === "saving") return [
        pick("syncWhen", "Sync my notes", [["leave", "When I leave the PDF"], ["write", "Also while it is open"]], "They are saved on this device at once. Leaving is: back to the library, another tab, closing the PDF, or another app. With the second choice your other devices show them within seconds, but writing may be less smooth.", () => sync.kick()),
        pick("publish", "When I leave a PDF", [["close", "Update it in Drive"], ["manual", "Only when I say so"]], "This is about the PDF file itself, for other programs. InkShelf on your other devices gets your notes either way."),
        pick("fit", "PDF size when saving to Drive", [["ask", "Ask for large PDFs"], ["keep", "Keep as it is"], ["small", "Smaller"], ["mid", "Much smaller"], ["tiny", "Smallest"]], "Stores the pictures in a PDF with less detail. Text stays sharp, and the original outside the app folder stays as it is.")];
    if (id === "storage") {
      const say = u => (this.usage = `${fmtBytes(u.files) || "Nothing"} of PDFs stored${u.quota ? `, ${fmtBytes(u.quota - u.used)} available` : ""}`), used = h("span", this.usage || "Counting");
      lib.usage().then(u => { used.textContent = say(u); }, () => {});
      return [
        flip("offlineAll", "Keep every PDF offline", "Downloads the whole library, also the PDFs that were there before", () => sync.kick()),
        act("Storage", used, "Remove downloads", async () => { const list = [...lib.docs.values()].filter(d => d.has && d.driveId && !d.edited && (d.inkRev || 0) === (d.inkPushed || 0)); if (list.length && await ask("Remove downloaded PDFs?", `${list.length} PDFs are removed from this device. They stay in Google Drive and download again when you open them.`, "Remove")) { for (const d of list) await lib.dropFile(d); toast("Removed"); this.#settings(); } })];
    }
    if (id === "reading") return [pick("flow", "Scroll pages", [["y", "Up and down"], ["x", "Sideways, page by page"]], "Drag past the last page and let go to add a page"),
        pick("up", "Pages at once", [[1, "One page"], [2, "1 × 2, two side by side"], [3, "2 × 1, one above the other"], [4, "2 × 2, four pages"]]),
        pick("fits", "Page size when you scroll sideways", [["page", "Whole page"], ["wide", "Fit to width"], ["high", "Fit to height"]], "A pinch can go a little smaller than this. Letting go returns to it"),
        flip("wide", "Fit to width", "When you scroll up and down, a page is as wide as the screen"),
        flip("stopWide", "Lock at page width", "Zooming in or out stops there first. Zoom further to go on"),
        pick("tabs", "Tabs at the top", LIMITS, "With a limit, the PDFs you used last have a tab. The others stay open: the button at the end of the row lists them", () => this.pdfs.limit(settings.tabs)),
        flip("autoToc", "Make contents by itself", "For every PDF you open that has no table of contents, from its headings or slide titles")];
    if (id === "writing") return [pick("finger", "Draw with finger", [["auto", "Until I use a pencil"], ["both", "Also with a pencil"], ["off", "Never"]], "When it does not draw, your finger moves the page"),
        kit.text ? act("New text boxes", ["They all begin like this", h("br"), sample(kit.text)], "Remove", () => { const was = kit.text; kit.put("text", null); toast("New text boxes look like the one you used last", { action: "Undo", run: () => kit.put("text", was) }); }) : h(".set", h("span", h("b", "New text boxes"), h("small", "They look like the one you used last. To have them always begin the same way, tap Set as default in the bar for text")))];
    if (id === "text") return [
        pick("ocrLang", "Language of scans", [["tha+eng", "Thai and English"], ["eng", "English only"]]),
        pick("ocrEngine", "Method", [["device", "On this device"], ["drive", "Google Drive OCR"]], "Drive is better for Thai but needs internet and only finds the page"),
        flip("ocrInPdf", "Put recognized text into the PDF", "So Drive and other apps can search the scan too"),
        flip("autoIndex", "Read PDFs in the background", isIOS ? "Reads downloaded PDFs so search finds them" : "Reads every library PDF so search finds them, on your other devices too", () => indexer.run()),
        indexer.failed.size > 0 && act(`${indexer.failed.size} PDFs could not be read`, "Damaged, locked, or the connection dropped", "Try again", () => { indexer.failed.clear(); indexer.run(); })];
    if (id === "lock") return [...(lock.set
        ? [h("label.set", h("span", h("b", "Lock by itself"), h("small", "The app also asks when it is opened again after more than a minute")), h("select", { "aria-label": "Lock by itself", onchange: e => lock.when(WHEN[e.target.selectedIndex][0]) }, WHEN.map(([v, t]) => h("option", { value: v, selected: lock.cfg.idle === v }, t)))),
          act("Passcode", "For this device only. Your other devices have their own", "Change", async () => { if (await lock.prove("Change the passcode")) await lock.choose(); }),
          act("Turn off the passcode", "Then the app opens without asking", "Turn off", async () => { if (await lock.prove("Turn off the passcode")) { await lock.off(); toast("The passcode is turned off"); } }),
          act("Lock now", isTouch ? "There is also a lock at the top of the library" : "There is also a lock at the top of the sidebar", "Lock", () => lock.now())]
        : [act("Passcode", "Asks for it when the app was not used for a while, or when you lock it", "Set a passcode", () => lock.choose())]),
        h("p.setp", "This keeps other people out of the app on this device. It does not encrypt the PDFs that are stored here.")];
    if (id === "update") return [
      h(".set", h("span", h("b", `OVRA v${VERSION}`), h("small", "This is the copy on this device. The ink follows the frames this screen is actually showing.")), h("button.primary.small", { type: "button", onclick: e => this.#checkUpdate(e.currentTarget) }, "Check for updates"))];
    if (id === "look") return [flip("side", "Folders at the left", "All folders and subfolders are at the left, and only PDFs in the middle", () => this.#rail()), flip("motion", "Animations", asked() ? "This device is set to less motion, so there are none now" : "Folders, windows, settings and PDFs open with a movement", dress), pick("pace", "How the movement feels", [["smooth", "Smooth"], ["slow", "Slow, like the new iOS"]], "Slow takes longer, the way the new iOS does. It applies when animations are on.", dress), h(".set.barset", h("span", h("b", "Colour of the tabs"), h("small", "The bar at the top with the open PDFs")), h(".barhues", { role: "group", "aria-label": "Colour of the tabs" }, BARS.map(([v, label, c]) => h(`button.hue${settings.bar === v ? ".on" : ""}`, { type: "button", title: label, "aria-label": label, "aria-pressed": String(settings.bar === v), style: { "--tint": c }, onclick: async () => { await settings.set("bar", v); applyTheme(); this.#settings(); } })))), pick("theme", "Theme", [["auto", "Like the device"], ["light", "Light"], ["dark", "Dark"]]), flip("night", "Dark pages while reading", "Inverts the colours of PDF pages")];
    return [h(".set", h("span", h("b", "Use it like an app"), h("small", isIOS ? "In Safari: Share, then Add to Home Screen. Then open InkShelf from the Home Screen. Safari may delete the data of websites you have not used for 7 days, but not of apps on the Home Screen." : /Mac/.test(navigator.platform) ? "In Safari: File, Add to Dock. In Chrome or Edge: the install button in the address bar." : "In Edge or Chrome: the install button in the address bar.")))];
  }
  async #checkUpdate(btn) {
    if (btn) btn.disabled = true;
    const note = toast("Looking for a new version…", { ms: 30000 });
    const take = w => { w?.postMessage?.("now"); note.text("Installing the new version…"); setTimeout(() => location.reload(), 800); };
    try {
      if (!navigator.serviceWorker || self.INKSHELF_CONFIG?.noServiceWorker) { note.text(`This copy is OVRA v${VERSION}.`); return; }
      const reg = await navigator.serviceWorker.getRegistration() || await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
      if (reg.waiting) { take(reg.waiting); return; }
      let saw = false;
      const ready = new Promise(ok => {
        const giveUp = setTimeout(() => { if (!saw) ok(false); }, 6000);
        reg.addEventListener("updatefound", () => {
          saw = true; clearTimeout(giveUp);
          note.text("Downloading the new version…");
          const w = reg.installing, slow = setTimeout(() => ok(true), 90000);
          w?.addEventListener("statechange", () => { if (w.state === "installed" || w.state === "activated") { clearTimeout(slow); ok(true); } });
        });
      });
      await reg.update().catch(() => {});
      if (reg.waiting) { take(reg.waiting); return; }
      if (await ready) take(reg.waiting || reg.installing || reg.active);
      else note.text(`OVRA v${VERSION} is the latest version.`);
    } catch { note.text("Could not check. Try again when you are online."); }
    finally { if (btn) btn.disabled = false; }
  }
  async #uploadAll(docs) {
    if (!(await ask(`Upload ${docs.length === 1 ? "1 PDF" : `${docs.length} PDFs`} to Google Drive?`, `${docs.length === 1 ? `"${cleanName(docs[0].name)}" is` : "They are"} only on this device now. In Google Drive ${docs.length === 1 ? "it takes" : "they take"} ${fmtBytes(docs.reduce((n, d) => n + (d.size || 0), 0))}, and your other devices get ${docs.length === 1 ? "it" : "them"} too.`, "Upload"))) return;
    await this.upload(docs);
    if (this.#inSet) this.#settings();
  }
  async #pickFolder() {
    const list = h(".dlist.tall"), path = [{ id: "root", name: "My Drive" }], title = h("p.crumbline");
    let d = null;
    const load = async () => {
      const cur = path.at(-1);
      title.textContent = path.map(p => p.name).join(" / ");
      fill(list, h("p.empty", "Loading"));
      try {
        const r = await drive.page({ q: `'${cur.id}' in parents and trashed=false and mimeType='${FOLDER}'`, orderBy: "name_natural" });
        fill(list, path.length > 1 ? h("button.drow", { type: "button", onclick: () => { path.pop(); load(); } }, icon("back", 20), h("span.name", "Back")) : "", ...r.files.map(f => h("button.drow", { type: "button", onclick: () => { path.push({ id: f.id, name: f.name }); load(); } }, icon("folder", 20), h("span.name", f.name))));
      } catch (e) { fill(list, h("p.empty", e.message)); }
    };
    d = dialog({ title: "Choose the app folder", body: h("div", h("p", "Every PDF in this folder and its subfolders becomes your library, on all your devices. What you write is saved in these PDFs themselves. PDFs you open from elsewhere are copied here. PDFs in the folder used until now stay where they are."), title, list), actions: [{ label: "Cancel" }, { label: "Use this folder", kind: "primary", run: async () => { const cur = path.at(-1); if (cur.id === "root") { toast("Pick or create a folder inside My Drive.", { kind: "bad" }); return false; } try { const old = lib.root; await sync.useFolder(cur.id); await drive.patch(cur.id, { appProperties: { inkshelf: "root" } }); if (old && old !== cur.id) await drive.patch(old, { appProperties: { inkshelf: null } }).catch(() => {}); toast(`Your library is now "${cur.name}".`); sync.everything(); } catch (e) { toast(e.message, { kind: "bad" }); return false; } } }] });
    load();
    void d;
  }
}
// The bar with the open PDFs: a soft tone of one colour, and the PDF in front on white
export const BARS = [["sky", "Sky", "#4f8df5"], ["lilac", "Lilac", "#8b7cf0"], ["mint", "Mint", "#22b08f"], ["rose", "Rose", "#ea6a93"], ["sand", "Sand", "#d99a3d"], ["stone", "Stone", "#7c8798"], ["navy", "Navy", "#17233b"]];
export function applyTheme() {
  document.documentElement.dataset.bar = BARS.some(x => x[0] === settings.bar) ? settings.bar : "sky";
  dress();
  const t = settings.theme;
  if (t === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  const dark = t === "dark" || (t === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  const probe = document.body?.appendChild(h("i", { style: { position: "fixed", visibility: "hidden", background: "var(--bar)" } })), c = probe && getComputedStyle(probe).backgroundColor; // the frame of the window goes with the bar
  probe?.remove();
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", c && /^(rgb|color)/.test(c) ? c : dark ? "#1B1E24" : "#FFFFFF");
}
