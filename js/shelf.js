// The library, the Drive browser, search and settings.
import { h, fill, fmtBytes, fmtAgo, cleanName, debounce, isIOS, isWebKit, isStandalone, isTouch, PREVIEW } from "./util.js";
import { btn, icon, toast, menu, dialog, ask, askText, chooseFiles } from "./ui.js";
import { db, settings } from "./db.js";
import { unpacked } from "./files.js";
import { lib } from "./lib.js";
import { sync, APP_FOLDER, FULL } from "./sync.js";
import { auth } from "./auth.js";
import { drive, FOLDER, SHORTCUT } from "./drive.js";
import { indexer, searchAll, hitWords } from "./search.js";
import { exportDoc } from "./reader.js";
import { setupView, connectDevice, siteBox } from "./setup.js";
import { newNotebook, papers } from "./notebook.js";
import { shrinker, chooseSize, askSmaller } from "./shrink.js";
import { BOXES } from "./objects.js";

export const VERSION = "1.0";
const SHOWN = 200; // search results on one screen
const urls = new Map(); // cover pictures
const near = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { near.unobserve(e.target); e.target.load?.(); e.target.load = null; } }, { rootMargin: "500px" });

export class Shelf {
  view = "all"; // all | device | f:<folder id> | drive | search | settings | setup
  constructor(host, open) {
    this.host = host;
    this.openDoc = open;
    this.main = h("main.main", { id: "main" });
    this.rail = h("nav.rail", { "aria-label": "Library" });
    this.tabs = h("nav.tabbar", { "aria-label": "Sections" });
    fill(host, h(".shelf", this.rail, this.main, this.tabs));
    let timer = 0, pause = 120; // redraw soon after a change, but never spend more than a fraction of the time on it
    const soon = () => { timer ||= setTimeout(() => { const t = performance.now(); timer = 0; this.#refresh(); pause = Math.max(120, (performance.now() - t) * 8); }, pause); };
    lib.on("change", soon); lib.on("text", soon);
    sync.on("status", () => { this.#rail(); this.#chip(); });
    sync.on("progress", id => this.#tileStatus(id));
    sync.on("notice", t => toast(t, { ms: 9000 }));
    let told = 0;
    lib.on("trouble", e => { if (Date.now() - told < 20000) return; told = Date.now(); toast(e.name === "QuotaExceededError" ? "This device is out of space, so your latest writing is not stored yet. Free some space: it is tried again every few seconds." : "Your latest writing could not be stored on this device. Trying again.", { kind: "bad", ms: 12000 }); });
    indexer.on("change", () => this.#rail());
    let on = auth.connected;
    auth.on("change", () => { if (on !== auth.connected) { on = auth.connected; this.show(this.view === "setup" ? "all" : this.view); } }); // not when the sign-in is only renewed
  }
  show(view = this.view, extra) {
    this.view = view;
    this.#rail();
    if (PREVIEW && (view === "drive" || view === "setup")) this.#noDrive();
    else if (view === "drive") this.#drive(extra);
    else if (view === "search") this.#search(extra);
    else if (view === "settings") this.#settings();
    else if (view === "setup") this.#setup();
    else this.#library();
    this.main.scrollTop = 0;
  }
  async #setup() {
    fill(this.main, this.#top("One-time setup"), setupView(() => this.show(auth.connected ? "all" : "setup")));
    if (!auth.configured && (await auth.look()) && this.view === "setup") { this.show("all"); toast("This copy is registered now. Sign in with Google to start."); }
  }
  #noDrive() {
    fill(this.main, this.#top("Google Drive"), h(".welcome", h("h2", "Google Drive works in your own copy"), h("p", "This is a preview to try reading, writing, text recognition and search. PDFs you open here stay in this browser. To open PDFs from Drive and sync your devices, put the app online with the guide that came with it."), h(".actions", h("button.primary", { type: "button", onclick: () => this.pick() }, "Open a PDF from this device"))));
  }
  #refresh() { this.#rail(); if (this.view === "all" || this.view === "device" || this.view.startsWith("f:")) this.#library(true); if (this.view === "settings") this.#settings(); }

  // ---------- navigation ----------
  #rail() {
    const item = (id, ic, label, n) => h(`button.nav${this.view === id ? ".on" : ""}`, { type: "button", "aria-current": this.view === id ? "page" : null, onclick: () => this.show(id) }, icon(ic, 20), h("span", label), n > 0 && h("em", String(n)));
    const docs = [...lib.docs.values()].filter(d => !d.trash), local = docs.filter(d => d.local).length;
    const count = new Map(), path = new Set(); // PDFs per folder; the folders that lead to the open one
    for (const d of docs) count.set(d.parent, (count.get(d.parent) || 0) + 1);
    if (this.view.startsWith("f:")) for (let f = lib.folders.get(this.view.slice(2)); f && !path.has(f.id); f = lib.folders.get(f.parent)) path.add(f.id);
    const under = new Map();
    for (const f of lib.folders.values()) under.set(f.parent, [...(under.get(f.parent) || []), f]);
    const tree = (parent, depth) => (under.get(parent) || []).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).flatMap(f => { const b = item(`f:${f.id}`, "folder", f.name, count.get(f.id)); b.style.paddingInlineStart = `${14 + depth * 14}px`; return [b, ...(depth < 6 && path.has(f.id) ? tree(f.id, depth + 1) : [])]; });
    const folders = lib.root ? tree(lib.root, 0) : [];
    const b = indexer.busy;
    fill(this.rail, h(".brand", h("img", { src: "icons/icon.svg", alt: "", width: 30, height: 30 }), h("b", "InkShelf")), item("all", "grid", "All PDFs", docs.length), local > 0 && item("device", "device", "Only on this device", local), item("drive", "drive", "Open from Google Drive"), item("search", "search", "Search all PDFs"), ...(folders.length ? [h("p.rhead", "Folders"), ...folders] : []), h(".grow"), b ? h(".jobline", h("span", `Reading text: ${b.done + 1} of ${b.total}`), h(".bar", h("i", { style: { width: `${(b.done / b.total) * 100}%` } }))) : "", this.#state(), item("settings", "settings", "Settings"));
    const tab = (id, ic, label, on) => h(`button${on ? ".on" : ""}`, { type: "button", "aria-current": on ? "page" : null, onclick: () => this.show(id) }, icon(ic, 24), h("span", label));
    const inLib = this.view === "all" || this.view === "device" || this.view.startsWith("f:");
    fill(this.tabs, tab("all", "grid", "Library", inLib), tab("drive", "drive", "Drive", this.view === "drive"), tab("search", "search", "Search", this.view === "search"), tab("settings", "settings", "Settings", this.view === "settings" || this.view === "setup"));
  }
  #state() {
    const s = sync.status, left = sync.pending(), map = { off: ["cloudoff", "Not signed in"], auth: ["warn", "Sign in again"], offline: ["cloudoff", left ? `Offline, ${left} to upload` : "Offline"], busy: ["sync", s.text || "Syncing"], ok: left ? ["cloudup", `${left} to upload`] : ["cloudok", "In sync with Drive"], warn: ["warn", [...lib.docs.values()].some(d => d.err === FULL) ? FULL : "Some PDFs did not sync"], error: ["warn", "Sync problem"] }, [ic, label] = map[s.state] || map.off;
    return h(`button.state.${s.state}`, { type: "button", title: s.text || (s.last ? `Last synced ${fmtAgo(s.last)}` : ""), onclick: () => { if (s.state === "off" || s.state === "auth") this.signIn(); else { sync.kick(); this.show("settings"); } } }, icon(ic, 18), h("span", label));
  }
  #chip() { const c = this.main.querySelector(".topbar .state"); if (c) c.replaceWith(this.#state()); }
  signIn() { if (auth.configured && !PREVIEW) auth.signIn().catch(e => toast(e.message, { kind: "bad" })); else this.show("setup"); }
  #top(title, ...right) { return h("header.topbar", h("h1", title), h(".grow"), this.#state(), ...right); }

  // ---------- library ----------
  #library(keep) {
    const top = keep ? this.main.scrollTop : 0, folder = this.view.startsWith("f:") ? lib.folders.get(this.view.slice(2)) : null;
    if (this.view.startsWith("f:") && !folder) return this.show("all");
    let docs = [...lib.docs.values()].filter(d => !d.trash && (this.view === "device" ? d.local : folder ? d.parent === folder.id : true));
    const by = { opened: (a, b) => Math.max(b.opened || 0, b.added || 0) - Math.max(a.opened || 0, a.added || 0), name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }), added: (a, b) => (b.added || 0) - (a.added || 0) };
    docs.sort(by[settings.sort] || by.opened);
    const title = folder ? folder.name : this.view === "device" ? "Only on this device" : "All PDFs";
    const kids = folder || this.view === "all" ? [...lib.folders.values()].filter(f => f.parent === (folder?.id || lib.root) && lib.root).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) : [];
    const parts = [this.#top(title, btn(settings.view === "grid" ? "list" : "grid", settings.view === "grid" ? "Show as a list" : "Show covers", async () => { await settings.set("view", settings.view === "grid" ? "list" : "grid"); this.#library(true); }), btn("sort", "Sort", e => menu(e.currentTarget, [["opened", "Last opened"], ["name", "Name"], ["added", "Date added"]].map(([k, label]) => ({ icon: { opened: "clock", name: "text", added: "plus" }[k], label, on: settings.sort === k, run: async () => { await settings.set("sort", k); this.#library(true); } })), { title: "Sort by" })), h("button.primary.add", { type: "button", onclick: e => this.add(e.currentTarget) }, icon("plus", 20), h("span", "Add PDF")))];
    if (!auth.connected && lib.docs.size && !PREVIEW) parts.push(h(".banner", icon("cloud", 24), h("p", auth.who ? "Google Drive is signed out. You can keep reading and writing, everything syncs after you sign in." : "Sign in to open PDFs from Google Drive and keep every device in sync."), h("button.primary.small", { type: "button", onclick: () => this.signIn() }, "Sign in with Google")));
    if (kids.length || folder) parts.push(h(".folders", folder && h("button.fold", { type: "button", onclick: () => this.show(folder.parent && folder.parent !== lib.root ? `f:${folder.parent}` : "all") }, icon("back", 18), h("span", "Back")), ...kids.map(f => h("button.fold", { type: "button", onclick: () => this.show(`f:${f.id}`), oncontextmenu: e => { e.preventDefault(); this.#folderMenu(e.currentTarget, f); } }, icon("folder", 20), h("span", f.name)))));
    if (docs.length) parts.push(settings.view === "grid" ? h(".covers", docs.map(d => this.#same(d, this.#tile))) : h(".rows", docs.map(d => this.#same(d, this.#row))));
    else parts.push(this.#empty(folder));
    fill(this.main, ...parts);
    this.main.scrollTop = top;
  }
  #empty(folder) {
    if (PREVIEW) return h(".welcome", h("h2", "Try writing on a PDF"), h("p", "Open one from this device, or start with an empty notebook. Drag past the last page to add another one. This preview has no Google Drive."), h(".actions", h("button.primary", { type: "button", onclick: () => this.pick() }, "Open a PDF from this device"), h("button.plain", { type: "button", onclick: () => this.#notebook("My first notebook", "lined") }, "Start an empty notebook"), h("button.plain", { type: "button", onclick: () => this.#notebook("Picture boxes", "box22") }, "Try picture boxes")));
    if (!auth.connected && this.view === "all") return h(".welcome",
      h(".sheetpic", { html: `<svg viewBox="0 0 300 190" role="img" aria-label="A page with a highlighted line and handwriting"><rect x="42" y="8" width="150" height="182" fill="#fff" stroke="#C9D3E6"/><g stroke="#C9D3E6" stroke-width="6"><path d="M60 34h84M60 52h112M60 88h112M60 106h96M60 142h112M60 160h70"/></g><path d="M58 70h104" stroke="#FFE552" stroke-width="15"/><path d="M60 70h100" stroke="#17233B" stroke-width="5"/><path d="M206 62c14-18 26-20 28-8s-16 22-14 34 20-4 26-14 14-14 14-2-10 16-6 22 14-4 20-12" fill="none" stroke="#1F49C7" stroke-width="3.500" stroke-linecap="round"/><path d="M206 128l70 0" stroke="#D8343B" stroke-width="3" stroke-linecap="round"/><path d="M170 70c16 0 20-4 30-8" fill="none" stroke="#1F49C7" stroke-width="2" stroke-linecap="round"/></svg>` }),
      h("h2", "Read, write on and search your Drive PDFs"),
      h("p", `Open any PDF in Google Drive. InkShelf copies it into its own ${APP_FOLDER} folder, so your original stays as it is, and keeps your handwriting in sync on every device.`),
      h(".actions", h("button.primary", { type: "button", onclick: () => this.signIn() }, "Sign in with Google"), h("button.plain", { type: "button", onclick: () => this.pick() }, "Open a PDF from this device")),
      isIOS && !isStandalone ? h("p.fine", "On iPhone and iPad, add InkShelf to the Home Screen first (Share, then Add to Home Screen) and sign in there. The app on the Home Screen keeps its own sign-in.") : "",
      auth.configured ? h("button.linky", { type: "button", onclick: () => connectDevice.choose(() => this.show("all")) }, "Use a code from another device") : "");
    return h(".welcome", h("h2", folder ? "This folder is empty" : "No PDFs here yet"), h("p", folder ? "Add a PDF here, or move one from the library." : "Open a PDF from Google Drive or from this device to start."), h(".actions", h("button.primary", { type: "button", onclick: () => this.show("drive") }, "Open from Google Drive"), h("button.plain", { type: "button", onclick: () => this.pick() }, "Open from this device")));
  }
  #cover(d) {
    const box = h(".cover"), at = d.coverAt || 0;
    let asked = false;
    const show = (src, plan) => { const im = h("img", { alt: "", decoding: "async", referrerPolicy: "no-referrer" }); im.onload = () => fill(box, im); im.onerror = () => plan?.(); im.src = src; };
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
    const fresh = async () => { if (asked || !d.driveId || !auth.connected || navigator.onLine === false) return; asked = true; const f = await drive.get(d.driveId).catch(() => null); if (f?.thumbnailLink) show((d.thumb = f.thumbnailLink)); };
    fill(box, h(".blank", h("span", cleanName(d.name))));
    if (urls.get(d.id)?.at === at) show(urls.get(d.id).url, stored);
    else { box.load = stored; near.observe(box); }
    return box;
  }
  #badge(d) {
    const p = sync.progress.get(d.id);
    if (p) return h("i.ring", { title: { up: "Uploading", down: "Downloading", fit: "Making it smaller" }[p.kind], style: { "--p": p.part } });
    if (d.err || d.note) return h("i.badge.bad", { title: d.err || d.note }, icon("warn", 17));
    if (d.local) return h("i.badge", { title: "Only on this device" }, icon("device", 17));
    if (d.up || d.small || (d.inkRev || 0) !== (d.inkPushed || 0) || (d.edited && settings.publish === "close")) return h("i.badge", { title: "Waiting to upload" }, icon("cloudup", 17));
    if (!d.has) return h("i.badge.dim", { title: "In Google Drive, not on this device" }, icon("cloud", 17));
    return d.pin ? h("i.badge", { title: "Kept on this device" }, icon("pin", 17)) : "";
  }
  #meta(d) { return d.err ? "Not uploaded" : d.pages && d.opened ? `Page ${(d.last || 0) + 1} of ${d.pages}` : d.pages ? `${d.pages} pages` : fmtBytes(d.size); }
  #kept = new Map(); // id -> tile or row, so that redrawing a big library is quick
  #same(d, make) {
    const p = sync.progress.get(d.id), look = [settings.view, d.name, this.#meta(d), d.coverAt, d.err, d.note, d.local, d.up, d.edited, (d.inkRev || 0) === (d.inkPushed || 0), d.has, d.pin, p?.kind, settings.publish, settings.view === "list" && fmtAgo(d.opened || d.mtime)].join("\n"), old = this.#kept.get(d.id);
    if (old?.look === look) return old.el;
    const el = make.call(this, d);
    this.#kept.set(d.id, { look, el });
    return el;
  }
  #tile(d) {
    return h(".tile", { dataset: { id: d.id }, oncontextmenu: e => { e.preventDefault(); this.docMenu(e.currentTarget.querySelector(".tm"), d); } },
      h("button.stand", { type: "button", "aria-label": `Open ${cleanName(d.name)}`, onclick: () => this.openDoc(d) }, this.#cover(d)),
      h(".cap", h("button.name", { type: "button", tabIndex: -1, title: cleanName(d.name), onclick: () => this.openDoc(d) }, cleanName(d.name)), h(".sub", h("span", this.#meta(d)), h("span.st", this.#badge(d)), btn("more", `Options for ${cleanName(d.name)}`, e => this.docMenu(e.currentTarget, d), { className: "ib tm" }))));
  }
  #row(d) {
    return h(".line", { dataset: { id: d.id } }, h("button.lopen", { type: "button", onclick: () => this.openDoc(d) }, this.#cover(d), h("span.name", cleanName(d.name)), h("small", this.#meta(d)), h("small.when", fmtAgo(d.opened || d.mtime))), h("span.st", this.#badge(d)), btn("more", `Options for ${cleanName(d.name)}`, e => this.docMenu(e.currentTarget, d)));
  }
  #tileStatus(id) { const d = lib.docs.get(id); if (d) for (const el of this.main.querySelectorAll(`[data-id="${CSS.escape(id)}"] .st`)) fill(el, this.#badge(d)); }

  // ---------- adding ----------
  add(anchor) {
    const here = this.view.startsWith("f:") ? this.view.slice(2) : "";
    menu(anchor, [
      { icon: "drive", label: "From Google Drive", hint: "My Drive, shared folders, shortcuts", run: () => this.show("drive") },
      { icon: "device", label: "From this device", hint: settings.importTo === "drive" ? "Also uploaded to Drive" : "Stays on this device", run: () => this.pick() },
      { icon: "link", label: "From a Drive link", hint: "Paste the link of a shared PDF", off: !auth.connected, run: () => this.fromLink() },
      "-",
      { icon: "note", label: "New notebook", hint: "Lined, dotted, or with boxes for pictures", items: papers(async k => { const name = await askText("New notebook", { value: `Notes ${new Date().toLocaleDateString("en-CA")}`, yes: "Create" }); if (name) this.#notebook(name, k, here); }) },
      { icon: "folderadd", label: "New folder", off: !auth.connected, run: async () => { const name = await askText("New folder", { yes: "Create" }); if (name?.trim()) try { this.show(`f:${await sync.newFolder(name.trim(), here || lib.root)}`); } catch (e) { toast(`The folder was not created: ${e.message}`, { kind: "bad" }); } } },
    ]);
  }
  async #notebook(name, tpl, parent) { this.openDoc(await newNotebook(name, tpl, parent), { tool: BOXES[tpl] ? "read" : "pen" }); }
  async pick() { const files = await chooseFiles({ accept: "application/pdf,.pdf", multiple: true }); if (files.length) this.importFiles(files); }
  async importFiles(files) {
    const parent = this.view.startsWith("f:") ? this.view.slice(2) : undefined, pdfs = files.filter(f => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
    if (!pdfs.length) return toast("Only PDF files can be added.", { kind: "bad" });
    let last = null;
    const big = pdfs.reduce((n, f) => Math.max(n, f.size), 0), shrink = settings.importTo === "drive" && !PREVIEW ? await chooseSize(pdfs.length === 1 ? cleanName(pdfs[0].name) : `The largest of these ${pdfs.length} PDFs`, big) : "";
    for (const f of pdfs) try { last = await lib.importFile(f, { parent, shrink: f.size > 1e6 && shrink }); } catch (e) { toast(`${f.name}: ${e.message}`, { kind: "bad" }); }
    navigator.storage?.persist?.();
    if (last?.local && isWebKit && !isStandalone && !PREVIEW) toast(isIOS ? "This PDF exists only here. Add InkShelf to the Home Screen: Safari may delete website data after 7 days without use." : "This PDF exists only here. Add InkShelf to the Dock: Safari may delete website data after 7 days without use.", { ms: 12000 });
    if (last && pdfs.length === 1) this.openDoc(last); else if (last) { toast(`${pdfs.length} PDFs added`); shrinker.run(); }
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
      t.text(`Copying to ${APP_FOLDER}`);
      const { doc, copied } = await sync.adopt(f, this.view.startsWith("f:") ? this.view.slice(2) : "");
      t.close();
      if (copied) { const shrink = await chooseSize(cleanName(doc.name), doc.size); if (shrink) await lib.save(doc, { shrink }); }
      if (copied) toast(`Copied to your ${APP_FOLDER} folder. The original stays as it is.`);
      this.openDoc(doc);
    } catch (e) { t.close(); toast(`Could not open it: ${e.message}`, { kind: "bad", ms: 8000 }); }
  }

  // ---------- menus ----------
  docMenu(a, d) {
    const waiting = d.up || d.edited || d.small || (d.inkRev || 0) !== (d.inkPushed || 0);
    menu(a, [
      { icon: "file", label: "Open", run: () => this.openDoc(d) },
      { icon: "rename", label: "Rename", run: async () => { const v = await askText("Rename PDF", { value: cleanName(d.name), yes: "Rename" }); if (v?.trim()) sync.rename(d, v.trim()); } },
      lib.folders.size > 1 && { icon: "folder", label: "Move to folder", items: [...lib.folders.values()].filter(f => f.id !== d.parent).map(f => ({ icon: "folder", label: f.id === lib.root ? `${f.name} (top)` : f.name, run: () => sync.move(d, f.id).catch(e => toast(`Not moved: ${e.message}`, { kind: "bad" })) })) },
      { icon: "share", label: "Share or save a copy", off: !d.has && !auth.connected, run: () => exportDoc(d) },
      "-",
      d.local ? { icon: "cloudup", label: "Upload to Google Drive", hint: "Then it syncs with your other devices", off: !auth.connected, run: () => sync.toDrive(d) } : { icon: "cloudup", label: "Update the PDF in Drive now", hint: d.err || (d.edited ? "Has annotations that are not in the Drive PDF yet" : "Up to date"), off: !auth.connected || d.readOnly, run: () => { sync.publishSoon(d); toast("Uploading"); } },
      !d.readOnly && { icon: "smaller", label: "Make smaller", hint: d.shrink ? "Waiting to be made smaller" : `Now ${fmtBytes(d.size)}`, off: !!d.shrink || PREVIEW, run: () => askSmaller(d) },
      !d.local && { icon: "pin", label: "Keep on this device", on: !!d.pin, run: async () => { await lib.save(d, { pin: !d.pin, err: undefined }); if (d.pin && !d.has) sync.download(d).catch(e => toast(`Not downloaded: ${e.message}`, { kind: "bad" })); } },
      !d.local && d.has && { icon: "clouddown", label: "Remove download", hint: waiting ? "Wait until it is uploaded" : `Frees ${fmtBytes(d.base?.size)}, stays in Drive`, off: waiting, run: () => lib.dropFile(d) },
      "-",
      { icon: "trash", label: "Delete", danger: true, run: async () => { if (await ask("Delete this PDF?", d.local ? `"${cleanName(d.name)}" exists only on this device. Deleting it cannot be undone.` : `"${cleanName(d.name)}" and its annotations move to Google Drive's trash. You can restore them there for 30 days. The original you copied it from is not affected.`, "Delete", { danger: true })) sync.remove(d); } },
    ], { title: cleanName(d.name) });
  }
  #folderMenu(a, f) {
    menu(a, [{ icon: "folder", label: "Open", run: () => this.show(`f:${f.id}`) }, { icon: "rename", label: "Rename", run: async () => { const v = await askText("Rename folder", { value: f.name, yes: "Rename" }); if (v?.trim()) { try { await drive.patch(f.id, { name: v.trim() }); f.name = v.trim(); lib.saveFolders(); } catch (e) { toast(e.message, { kind: "bad" }); } } } }], { title: f.name });
  }

  // ---------- Google Drive browser ----------
  #drive(extra = {}) {
    if (!auth.connected) {
      fill(this.main, this.#top("Google Drive"), h(".welcome", h("h2", "Sign in to see your Drive"), h("p", "Then you can open PDFs from My Drive, shared folders and shortcuts here."), h(".actions", h("button.primary", { type: "button", onclick: () => this.signIn() }, "Sign in with Google"))));
      return;
    }
    const st = (this.dv ||= { place: "mine", path: [] });
    if (extra.folder) { st.place = "mine"; st.path = [{ id: extra.folder.id, name: extra.folder.name }]; st.q = ""; }
    if (extra.q !== undefined) st.q = extra.q;
    const places = [["mine", "drive", "My Drive"], ["shared", "people", "Shared with me"], ["recent", "clock", "Recent"], ["starred", "star", "Starred"], ["drives", "folder", "Shared drives"]];
    const input = h("input", { type: "search", placeholder: "Search Google Drive", "aria-label": "Search Google Drive", value: st.q || "", oninput: debounce(() => { st.q = input.value.trim(); load(); }, 450) });
    const crumbs = h(".crumbs"), list = h(".dlist"), more = h("button.plain.more", { type: "button", hidden: true, onclick: () => load(true) }, "Show more");
    const go = f => { st.path.push({ id: f.id, name: f.name }); st.q = input.value = ""; load(); };
    let token = null, turn = 0;
    const rowOf = f => {
      const target = f.mimeType === SHORTCUT ? f.shortcutDetails?.targetMimeType : f.mimeType, dir = target === FOLDER, id = f.mimeType === SHORTCUT ? f.shortcutDetails?.targetId : f.id;
      if (!dir && target !== "application/pdf") return null;
      const mine = !dir && (lib.byDrive(id) || [...lib.docs.values()].find(d => d.src === id && !d.trash));
      return h("button.drow", { type: "button", onclick: () => (dir ? go({ id, name: f.name }) : mine ? this.openDoc(mine) : this.fromDrive(f)) }, icon(dir ? "folder" : "file", 22), h("span.name", dir ? f.name : cleanName(f.name)), mine && h("span.tag", `In ${APP_FOLDER}`), h("small", dir ? "" : fmtBytes(+f.size)), h("small.when", fmtAgo(Date.parse(f.modifiedTime))));
    };
    const load = async next => {
      const my = ++turn;
      fill(crumbs, ...(st.path.length && !st.q ? [h("button", { type: "button", onclick: () => { st.path = []; load(); } }, places.find(p => p[0] === st.place)[2]), ...st.path.flatMap((p, i) => [icon("back", 14), h("button", { type: "button", onclick: () => { st.path.length = i + 1; load(); } }, p.name)])] : []));
      for (const b of bar.children) b.classList.toggle("on", b.dataset.p === st.place && !st.q);
      if (!next) { token = null; fill(list, h("p.empty", "Loading")); }
      try {
        if (st.place === "drives" && !st.path.length && !st.q) {
          const ds = await drive.sharedDrives();
          if (my !== turn) return;
          fill(list, ...ds.map(d => h("button.drow", { type: "button", onclick: () => go(d) }, icon("folder", 22), h("span.name", d.name))), !ds.length ? h("p.empty", "You have no shared drives.") : "");
          more.hidden = true;
          return;
        }
        const cur = st.path.at(-1), q = st.q ? drive.searchQuery(st.q) : cur ? drive.folderQuery(cur.id) : st.place === "shared" ? drive.sharedQuery() : st.place === "recent" ? drive.recentQuery() : st.place === "starred" ? drive.starredQuery() : drive.folderQuery("root");
        const r = await drive.page(q, token);
        if (my !== turn) return;
        const rows = r.files.map(rowOf).filter(Boolean);
        if (!next) fill(list);
        list.append(...rows);
        token = r.nextPageToken;
        more.hidden = !token;
        if (!list.children.length) fill(list, h("p.empty", st.q ? `No PDF in Google Drive matches "${st.q}".` : "No PDFs or folders here."));
      } catch (e) { if (my === turn) fill(list, h("p.empty", e.name === "Offline" ? "You are offline. PDFs already in your library still open." : e.message), h("button.plain", { type: "button", onclick: () => load() }, "Try again")); }
    };
    const bar = h(".places", places.map(([k, ic, label]) => h("button", { type: "button", dataset: { p: k }, onclick: () => { Object.assign(st, { place: k, path: [], q: "" }); input.value = ""; load(); } }, icon(ic, 18), h("span", label))));
    fill(this.main, this.#top("Google Drive", btn("link", "Open a Drive link", () => this.fromLink())), h(".searchbox", icon("search", 20), input), bar, crumbs, list, more);
    load();
  }

  // ---------- search everything ----------
  #search(q = this.q || "") {
    const list = h(".results"), note = h("p.note", { "aria-live": "polite" });
    const input = h("input", { type: "search", placeholder: "Search every PDF, also in Thai", "aria-label": "Search every PDF", value: q, autocomplete: "off", autocapitalize: "off", spellcheck: false, oninput: debounce(() => run(), 280), onkeydown: e => { if (e.key === "Enter") run(); } });
    let stop = null;
    const run = async () => {
      stop?.abort();
      const my = (stop = new AbortController()), text = (this.q = input.value.trim());
      fill(list);
      if (text.length < 2) { note.textContent = "Finds words inside PDFs, recognized scans, your typed notes and file names. Put a phrase in quotes for an exact match."; return; }
      note.textContent = "Searching";
      let found = 0;
      const r = await searchAll(text, x => { found++; if (!my.signal.aborted && found <= SHOWN) list.append(this.#result(x, text)); }, my.signal, (n, all) => { if (!my.signal.aborted && all > 100) note.textContent = `Searching, ${n} of ${all}`; });
      if (my.signal.aborted || !r) return;
      fill(note, found ? `${found} ${found === 1 ? "PDF" : "PDFs"} found${found > SHOWN ? `, the first ${SHOWN} are shown` : ""}.` : `Nothing found in ${r.searched} PDFs.`, r.missing ? ` ${r.missing} ${r.missing === 1 ? "PDF is" : "PDFs are"} not searchable yet: not read, or a scan.` : "", " ", auth.connected && h("button.linky", { type: "button", onclick: () => this.show("drive", { q: text }) }, "Search the rest of Google Drive"));
      const w = !isIOS && indexer.waiting;
      if (w) note.append(h("span.more", `${w.n} PDFs (${fmtBytes(w.bytes)}) are not read yet, because that downloads each of them once. `, h("button.linky", { type: "button", onclick: async () => { await settings.set("readAll", true); indexer.run(); toast("Reading them in the background. You can keep working."); run(); } }, "Read them now")));
    };
    fill(this.main, this.#top("Search all PDFs"), h(".searchbox.big", icon("search", 22), input), note, list);
    run();
    if (!isTouch || !q) input.focus();
  }
  #result({ doc, hits, total, title }, q) {
    const row = x => h("button.hit", { type: "button", onclick: () => this.openDoc(doc, { page: x.page, key: x.key, query: q }) }, h("b", x.note ? "Note" : `Page ${x.page + 1}`), h("span", x.before, h("mark", x.hit), x.after));
    const box = h(".hits", hits.slice(0, 3).map(row)), rest = hits.slice(3, 60);
    return h("section.res", h("button.rhead2", { type: "button", onclick: () => this.openDoc(doc) }, this.#cover(doc), h("span", h("b", cleanName(doc.name)), h("small", hits.length ? `${total} ${total === 1 ? "match" : "matches"} on ${hits.length} ${hits.length === 1 ? "page" : "pages"}` : title ? "Name matches" : ""))), box, rest.length > 0 && h("button.linky", { type: "button", onclick: async e => { e.currentTarget.remove(); box.append(...(await hitWords(doc, rest, q)).map(row)); } }, `Show ${rest.length} more`));
  }

  // ---------- settings ----------
  async #settings() {
    const top = this.main.querySelector(".settings") ? this.main.scrollTop : 0;
    const pick = (key, label, list, hint) => h("label.set", h("span", h("b", label), hint && h("small", hint)), h("select", { "aria-label": label, onchange: async e => { await settings.set(key, e.target.value); if (key === "theme") applyTheme(); } }, list.map(([v, t]) => h("option", { value: v, selected: settings[key] === v }, t))));
    const flip = (key, label, hint, after) => h("label.set", h("span", h("b", label), hint && h("small", hint)), h("input", { type: "checkbox", className: "switch", checked: settings[key], onchange: async e => { await settings.set(key, e.target.checked); after?.(); } }));
    const act = (label, hint, text, run, kind = "plain") => h(".set", h("span", h("b", label), hint && h("small", hint)), h(`button.${kind}.small`, { type: "button", onclick: run }, text));
    const u = await lib.usage(), s = sync.status, on = auth.connected, folder = lib.folders.get(lib.root)?.name || APP_FOLDER;
    const who = h("small", "");
    if (on && navigator.onLine !== false) drive.about().then(a => { who.textContent = `${a.user.emailAddress}${a.storageQuota?.limit ? `, ${fmtBytes(+a.storageQuota.limit - +a.storageQuota.usage)} free` : ""}`; }).catch(() => {});
    const sec = (title, ...rows) => h("section", h("h2", title), ...rows);
    fill(this.main, this.#top("Settings"), h(".settings",
      sec("Google Drive",
        on ? h(".set", h("span", h("b", "Signed in"), who, h("small", s.state === "error" || s.state === "warn" ? s.text || "Some PDFs could not be uploaded" : `Last synced ${fmtAgo(s.last)}`)), h("button.plain.small", { type: "button", onclick: () => { sync.everything(); toast("Checking everything again"); } }, "Sync now")) : act("Not signed in", "Your PDFs stay on this device until you sign in", "Sign in with Google", () => this.signIn(), "primary"),
        on && !auth.stays && h("p.warnline", icon("warn", 18), "Google ends this sign-in every hour. Add the client secret once and all your devices stay signed in.", h("button.linky", { type: "button", onclick: () => this.show("setup") }, "Add it")),
        on && act("App folder", `PDFs you open are copied into "${folder}"`, "Change", () => this.#pickFolder()),
        on && act("Sign out", "PDFs already on this device stay here", "Sign out", async () => { if (await ask("Sign out of Google Drive?", "What you write after this stays on this device until you sign in again.", "Sign out")) { await sync.disconnect(); this.show("settings"); } }),
        !PREVIEW && act("App registration", auth.configured ? "The Google client this copy uses" : "Needed once before anyone can sign in", auth.configured ? "Edit" : "Set up", () => this.show("setup"))),
      on && sec("Your other devices",
        auth.inSite ? h("p.setp", "Open the same address there and sign in with the same Google account: ", h("b", auth.redirectUri.replace("https://", ""))) : siteBox(),
        auth.stays && act("Sign-in does not work there?", "Connect that device with a code instead", "Show code", () => connectDevice.show())),
      sec("Saving",
        pick("publish", "When I close a PDF", [["close", "Update it in Drive"], ["manual", "Only when I say so"]], "Handwriting syncs between your devices within seconds either way. This is about the PDF file itself."),
        pick("fit", "PDF size when saving to Drive", [["ask", "Ask for large PDFs"], ["keep", "Keep as it is"], ["small", "Smaller"], ["tiny", "Smallest"]], "Stores the pictures in a PDF with less detail. Text stays sharp, and the original outside the app folder stays as it is."),
        pick("importTo", "PDFs I open from this device", [["drive", "Upload to Drive"], ["device", "Keep on this device"]])),
      sec("On this device",
        flip("offlineAll", "Keep every PDF offline", "Downloads the whole library", () => sync.kick()),
        act("Storage", `${fmtBytes(u.files) || "Nothing"} of PDFs stored${u.quota ? `, ${fmtBytes(u.quota - u.used)} available` : ""}`, "Remove downloads", async () => { const list = [...lib.docs.values()].filter(d => d.has && d.driveId && !d.edited && (d.inkRev || 0) === (d.inkPushed || 0)); if (list.length && await ask("Remove downloaded PDFs?", `${list.length} PDFs are removed from this device. They stay in Google Drive and download again when you open them.`, "Remove")) { for (const d of list) await lib.dropFile(d); toast("Removed"); this.#settings(); } })),
      sec("Reading", pick("flow", "Scroll pages", [["y", "Up and down"], ["x", "Sideways, page by page"]], "Drag past the last page and let go to add a page")),
      sec("Writing", pick("finger", "Draw with finger", [["auto", "Until I use a pencil"], ["on", "Always"], ["off", "Never"]], "With a pencil in use, fingers scroll and zoom")),
      sec("Text recognition and search",
        pick("ocrLang", "Language of scans", [["tha+eng", "Thai and English"], ["eng", "English only"]]),
        pick("ocrEngine", "Method", [["device", "On this device"], ["drive", "Google Drive OCR"]], "Drive is better for Thai but needs internet and only finds the page"),
        flip("ocrInPdf", "Put recognized text into the PDF", "So Drive and other apps can search the scan too"),
        flip("autoIndex", "Read PDFs in the background", isIOS ? "Reads downloaded PDFs so search finds them" : "Reads every library PDF so search finds them, on your other devices too", () => indexer.run()),
        indexer.failed.size > 0 && act(`${indexer.failed.size} PDFs could not be read`, "Damaged, locked, or the connection dropped", "Try again", () => { indexer.failed.clear(); indexer.run(); })),
      sec("Look", pick("theme", "Theme", [["auto", "Like the device"], ["light", "Light"], ["dark", "Dark"]]), flip("night", "Dark pages while reading", "Inverts the colours of PDF pages")),
      !isStandalone && !PREVIEW && sec("Install", h(".set", h("span", h("b", "Use it like an app"), h("small", isIOS ? "In Safari: Share, then Add to Home Screen. Then open InkShelf from the Home Screen. Safari may delete the data of websites you have not used for 7 days, but not of apps on the Home Screen." : /Mac/.test(navigator.platform) ? "In Safari: File, Add to Dock. In Chrome or Edge: the install button in the address bar." : "In Edge or Chrome: the install button in the address bar.")))),
      h("p.fine", `InkShelf ${VERSION}. Built with PDF.js, Tesseract.js, perfect-freehand and the Bai Jamjuree and Sarabun fonts.`)));
    this.main.scrollTop = top;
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
    d = dialog({ title: "Choose the app folder", body: h("div", h("p", "Every PDF in this folder and its subfolders becomes your library, on all your devices. PDFs you open from elsewhere are copied here. PDFs in the folder used until now stay where they are."), title, list), actions: [{ label: "Cancel" }, { label: "Use this folder", kind: "primary", run: async () => { const cur = path.at(-1); if (cur.id === "root") { toast("Pick or create a folder inside My Drive.", { kind: "bad" }); return false; } try { const old = lib.root; await sync.useFolder(cur.id); await drive.patch(cur.id, { appProperties: { inkshelf: "root" } }); if (old && old !== cur.id) await drive.patch(old, { appProperties: { inkshelf: null } }).catch(() => {}); toast(`Your library is now "${cur.name}".`); sync.everything(); } catch (e) { toast(e.message, { kind: "bad" }); return false; } } }] });
    load();
    void d;
  }
}
export function applyTheme() {
  const t = settings.theme;
  if (t === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  const dark = t === "dark" || (t === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#1B1E24" : "#FFFFFF");
}
