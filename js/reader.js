// The reading and writing screen of one PDF. It lives in a tab (see tabs.js): it can rest while another PDF is in front.
import { h, fill, clamp, debounce, fmtBytes, cleanName, latin, canPair, isPhone, isTouch, isIOS, sleep, ink, PREVIEW } from "./util.js";
import { btn, icon, toast, menu, dialog, ask, askText, chooseFiles } from "./ui.js";
import { takePhoto } from "./camera.js";
import { db, settings } from "./db.js";
import { lib } from "./lib.js";
import { sync } from "./sync.js";
import { auth } from "./auth.js";
import { openPdf } from "./pdfdoc.js";
import { showProps } from "./props.js";
import { files, toFile } from "./files.js";
import { Viewer, PULL } from "./view.js?87";
import { Pen } from "./pen.js?87";
import { inkOn } from "./inks.js";
import { kit } from "./kit.js";
import { colourCase } from "./palette.js";
import { posAfter } from "./model.js";
import { choosePaper } from "./notebook.js";
import { askCover, titleBox, titleOf } from "./covers.js";
import { isCover } from "./cover.js";
import { shrinker } from "./shrink.js";
import { frameOf, fitIn, svgD, drawOn, bounds, boxHeight, boxPoint, stacked, NOTE_FONT, LINE, BASE } from "./objects.js?87";
import { TextBar } from "./textbar.js";
import { canvasRich } from "./rich.js";
import { ready, FIRST } from "./type.js";
import { newFlow, pagesOf, lettersBefore, without, autoInk } from "./flow.js";
import { askSetup } from "./pagesetup.js";
import { NAMES, NEWER, paper, hasBoxes, isDark, whole } from "./paper.js";
import { parseQuery, matches } from "./text.js";
import { readText, makeCover, ensureCover, needsOcr } from "./search.js";
import { Contents } from "./contents.js";
import { settle, placeFor } from "./textbox.js";
import { tags } from "./tags.js";
import { lock } from "./lock.js";
import { tagPdfs } from "./tagging.js";
import { nameByItself, tell } from "./naming.js";
import { says } from "./signs.js";
import { copied, nothing } from "./clip.js";
import { uid } from "./util.js";

const WORK = { pen: "pen", shape: "pen", hl: "marker", mark: "marker", text: "text", img: "image" }; // what was added to a page, and its sign in the tab Annotated
const UPS = [[1, "One page"], [2, "1 × 2", "Two pages side by side"], [3, "2 × 1", "Two pages, one above the other"], [4, "2 × 2", "Four pages"]]; // seen at once, see GRID in view.js
const TOOLS = [["read", "hand", "Hand: move the page (V)"], ["cursor", "cursor", "Select text (I)"], ["pen", "pen", "Pen (P)"], ["hl", "marker", "Highlight text (H)"], ["free", "freehl", "Highlight freely, anywhere on the page (F)"], ["erase", "eraser", "Eraser (E)"], ["lasso", "lasso", "Select drawings (L)"], ["shape", "shape", "Shapes (S)"], ["stamp", "stamp", "Stamps: star, check mark, cross (M)"], ["text", "text", "Text box (T)"]];

const looks = () => ({ flow: settings.flow, up: settings.up, full: settings.wide, lock: settings.stopWide, fits: settings.fits }); // how pages are shown, see Viewer
const SEALS = ["#D8343B", "#F2A900", "#17803D", "#1F49C7", "#17233B"]; // the colours of stamps
// What "Remove everything" in the eraser takes away, in groups
const WIPES = [["ink", "Handwriting, shapes and stamps", o => o.k === "pen" || o.k === "shape"], ["marks", "Highlights and underlines", o => o.k === "hl" || o.k === "mark"], ["text", "Text boxes", o => o.k === "text" && !o.fl], ["img", "Pictures", o => o.k === "img" && !o.fx]];
const FITS = [["page", "whole", "Whole page", "It fits the width or the height"], ["wide", "fit", "Fit to width", "As wide as the screen, move up and down"], ["high", "fithigh", "Fit to height", "As high as the screen"]]; // scrolling sideways

export class Reader {
  ready = false;   // the PDF is open and shown
  resting = false; // another PDF or the library is in front
  closed = false;
  busy = false;    // recognizing text: its PDF is needed until that is done
  #notes = new Set(); // messages that make no sense without this PDF on the screen
  #cards = new Map(); // the pages as small pictures in the side panel: page key -> { el, look, ... }
  #stale = new Set(); // pages that have changed since their small picture was drawn
  constructor(host, tabs, doc) {
    Object.assign(this, { tabs, doc });
    this.stop = new AbortController();
    lib.held.add(doc.id);
    this.contents = new Contents(this);
    this.host = host.appendChild(h(".rhost.on", { onpointerdown: e => this.tabs.focus(doc.id, e) }));
    this.#frame();
  }
  close() { return this.tabs.close(this.doc.id); }
  focus(on) { // with two PDFs side by side: this one is used now, or the other one
    this.host.classList.toggle("focus", on);
    if (!this.ready || this.heard === on) return;
    this.#listen(on);
    if (on) this.pen.refresh();
  }

  // ---------- open ----------
  async open({ page, query, tool, spot, type } = {}) { // type: begin to type on the first page
    const { doc } = this;
    try {
      const online = auth.connected && navigator.onLine !== false;
      let source = null;
      if (!doc.has) {
        if (!doc.driveId) throw new Error("This PDF is no longer on this device.");
        if (!online) throw new Error("This PDF is not stored on this device yet. Connect to the internet once to download it.");
        const off = sync.on("progress", id => { const p = sync.progress.get(doc.id); if (id === doc.id && p) this.wait.querySelector("i").style.width = `${p.part * 100}%`; });
        this.wait.querySelector("p").textContent = "Opening";
        try { source = this.bytes = (await sync.openFast(doc)).src; } catch (e) { if (!doc.has) throw e; } finally { off(); }
      } else if (doc.stale && online) sync.download(doc).then(() => { if (!this.closed && doc.has && !doc.stale) this.say("A newer copy has arrived.", { action: "Load it", ms: 60000, run: () => this.#reload() }); }).catch(() => {});
      if (doc.shrink && !doc.readOnly) await this.#smallerFirst();
      if (this.closed) return;
      this.wait.querySelector("p").textContent = "Opening";
      const model = await lib.model(doc), opened = source?.key || doc.base?.key;
      const gone = () => { if (!doc.base?.key || doc.base.key === opened) lib.save(doc, { has: false }); };
      this.pdf = await openPdf(source || files.open(doc.base), { onlost: () => { if (doc.has && doc.base?.key && doc.base.key !== opened) { this.say("A newer copy has arrived.", { action: "Load it", ms: 60000, run: () => this.#reload() }); return; } gone(); this.say("The copy of this PDF on this device was removed by the system.", { action: "Download again", ms: 60000, run: () => this.#reload() }); }, askPassword: wrong => askText("This PDF is locked", { type: "password", label: wrong ? "That password was not right. Try again." : "Password", yes: "Open" }) }).catch(e => { if (e.name === "MissingFile" && doc.driveId) gone(); throw e; });
      if (this.closed) return this.pdf.close();
      this.fileKey = opened;
      files.hold(this.fileKey);
      this.model = model;
      this.key = doc.base.key; // which file this is: a newer version has another one
      sync.fronts.set(doc.id, this.pdf);
      sync.open.set(doc.id, this.pdf);
      if (!doc.pubFp && !model.empty) await this.pdf.adopt(model, doc.base.id).catch(e => console.warn("the saved PDF", e));
      else if (model.get("base")?.b === doc.base.id) this.pdf.know(model);
      this.view = new Viewer(this.stage, { pdf: this.pdf, model, ...looks(), picture: id => sync.picture(doc, id), text: () => lib.text(doc) });
      this.pen = new Pen(this.view, model);
      await this.pen.load();
      this.#wire();
      await this.view.init({ page: page ?? doc.last ?? 0, spot: page === undefined ? spot : null });
      if (this.closed) return;
      this.wait.remove();
      this.ready = true;
      this.#bars();
      if (tool) this.pen.setTool(tool);
      await lib.save(doc, { opened: Date.now(), pages: this.pdf.count, note: undefined });
      if (query) this.find(query, page);
      this.pen.mend();
      sync.kick(); // is there something new from another device?
      if (type && this.view.pages[0].fl) this.pen.editFlow(this.view.pages[0]);
      this.#prepare();
    } catch (e) {
      if (this.closed) return;
      console.warn(e);
      fill(this.wait, h("p", e.message || "This PDF could not be opened."), h(".actions", h("button.primary", { type: "button", onclick: () => this.#reload() }, e.needsPassword ? "Enter the password" : "Try again"), h("button.plain", { type: "button", onclick: () => this.close() }, "Close")));
    }
  }
  go({ page, query, tool } = {}) { // it is in front already, or again
    if (tool) this.pen.setTool(tool);
    if (page !== undefined) this.view.goTo(page);
    if (query) this.find(query, page);
  }
  // A smaller copy was chosen for Drive: make it before the first look, or later when somebody is in a hurry
  async #smallerFirst() {
    const { doc, wait } = this, stop = new AbortController(), bar = wait.querySelector("i"), later = h("button.plain.small", { type: "button", onclick: () => stop.abort() }, "Open now, do this later");
    this.stop.signal.addEventListener("abort", () => stop.abort());
    wait.querySelector("p").textContent = "Making it smaller for Drive";
    bar.style.width = "0";
    wait.append(later);
    const r = await shrinker.one(doc, { signal: stop.signal, onProgress: x => { bar.style.width = `${x * 100}%`; } }).catch(e => { console.warn("smaller", e); return null; });
    later.remove();
    if (r?.after && !this.closed) { this.say(`Smaller now: ${fmtBytes(r.before)} before, ${fmtBytes(r.after)} now.`, { ms: 7000 }); sync.kick(); }
  }
  // After the first page is on screen: read the text, make a cover, offer OCR for scans
  async #prepare() {
    this.quiet?.abort();
    const { doc, pdf } = this, { signal } = (this.quiet = new AbortController());
    await sleep(900);
    if (signal.aborted) return;
    if (!ink.rests(300)) await ink.pause(12000);
    if (signal.aborted) return;
    if (doc.unnamed) tell([await nameByItself(doc, pdf)]);
    const t = await readText(doc, pdf, signal).catch(e => console.warn("text", e));
    if (signal.aborted || !t) return;
    await ensureCover(doc, pdf).catch(() => {});
    if (signal.aborted) return;
    this.view.textChanged();
    const scans = t.p.map((x, i) => (needsOcr(x) && !t.o?.[i] ? i : -1)).filter(i => i >= 0);
    this.scans = scans;
    if (t.scan !== false && scans.length > pdf.count * 0.5 && !doc.ocrAsked) {
      doc.ocrAsked = true;
      this.scanNote = this.say("This PDF is a scan, so its text cannot be searched yet.", { action: "Recognize text", run: () => this.ocr(), ms: 9000 });
    }
    await this.contents.auto();
    if (doc.unnamed && !signal.aborted && !this.busy) tell([await nameByItself(doc, pdf, true)]); // a scan: its first page is read for that
  }

  // ---------- resting, waking up, ending ----------
  get spot() { return this.view.spot; }
  // Another PDF comes to the front, or the library (done: then the PDF in Drive is brought up to date right away)
  rest(done) {
    if (this.closed || this.resting) return;
    const { doc, view, pen } = this;
    this.resting = true;
    this.quiet?.abort();
    pen.endText();
    pen.select(null);
    pen.clearText();
    this.#hidePop();
    for (const t of this.#notes) t.close();
    this.#notes.clear();
    this.#listen(false);
    this.savePos.cancel();
    const last = view.current;
    view.sleep();
    this.host.classList.remove("on");
    if (sync.fronts.get(doc.id) === this.pdf) sync.fronts.delete(doc.id);
    lib.save(doc, { last });
    this.tidy = (async () => {
      await lib.flush(doc);
      sync.kick(); // what was written goes to Drive now
      if (doc.unnamed) tell([await nameByItself(doc, this.pdf)]); // a text that was typed: now it has a first line
      if (!done) await sleep(1500); // first the PDF that is wanted now
      if (!this.resting && !this.closed) return;
      if (doc.edited || !(await db.get("thumbs", doc.id))) await this.#cover();
      if (done) await this.#send();
    })().catch(e => console.warn("resting", e)).finally(() => sync.kick());
  }
  async wake(at = {}) {
    if (this.closed || !this.resting) return;
    const { doc, view, pen } = this, tool = at.tool || pen.opts.tool, my = (this.woken = {});
    this.resting = false;
    this.host.classList.add("on");
    this.root.classList.remove("bare");
    this.root.classList.toggle("night", settings.night);
    sync.fronts.set(doc.id, this.pdf);
    view.wake(looks());
    this.#listen(this.tabs.front === doc.id);
    this.#upBtn();
    lib.save(doc, { opened: Date.now() });
    await pen.load(); // colours may have been changed in another PDF
    if (this.closed || this.resting || my !== this.woken) return;
    this.go({ ...at, tool });
    this.#pageNo();
    this.#status();
    this.#prepare();
    sync.kick();
  }
  // Writes the annotations into the PDF in Drive, while it is still open here (so it is not opened twice)
  async #send() {
    const { doc } = this;
    if (doc.driveId && doc.edited && settings.publish === "close" && auth.connected && navigator.onLine !== false && !doc.readOnly) await sync.publish(doc).catch(e => console.warn("will upload later:", e.message));
  }
  // The end. keep: the tab stays, only its memory is given back, and it is opened again when it is tapped
  end({ keep = false } = {}) {
    if (this.closed) return;
    if (this.resting) { if (!keep) this.tidy = this.tidy.then(() => this.#send()); } else if (this.ready) this.rest(!keep);
    this.closed = true;
    this.stop.abort();
    this.quiet?.abort();
    this.watch?.disconnect();
    for (const off of this.offs || []) off();
    this.#listen(false);
    this.view?.close();
    this.bytes?.close?.();
    this.bytes = null;
    lib.held.delete(this.doc.id);
    this.host.remove();
    this.tabs.ended(this);
    if (!this.pdf) return;
    if (sync.fronts.get(this.doc.id) === this.pdf) sync.fronts.delete(this.doc.id);
    this.#away();
  }
  async #away() { // nobody waits for this
    const { doc, pdf } = this;
    await this.tidy;
    await sync.still(doc);
    if (sync.open.get(doc.id) === pdf) sync.open.delete(doc.id);
    pdf.close();
    await files.release(this.fileKey);
    lib.release(doc);
    sync.kick();
  }
  #cover() { // the first page with its ink
    const p = this.view.pages[0];
    return makeCover(this.doc, this.pdf, p, (c, k) => this.#paintOn(c, p, k));
  }
  async #paintOn(c, p, k) { // paper, ink and pictures of a page, on top of what the PDF itself shows
    const ctx = c.getContext("2d");
    ctx.setTransform(k, 0, 0, k, 0, 0);
    if (p.tpl) for (const l of paper(p.tpl, p.w, p.h, p.pc)) { if (l.fill) { ctx.fillStyle = l.fill; ctx.fill(new Path2D(svgD(l.path))); continue; } ctx.strokeStyle = l.color; ctx.lineWidth = Math.max(l.width, 0.5 / k); ctx.lineCap = l.dash || l.round ? "round" : "butt"; ctx.lineJoin = l.round ? "round" : "miter"; ctx.setLineDash(l.dash ? [0, l.dash] : []); ctx.stroke(new Path2D(svgD(l.path))); }
    ctx.setLineDash([]);
    ctx.transform(...p.M);
    await paintPage(ctx, this.model.onPage(p.key), id => sync.picture(this.doc, id));
  }

  // ---------- the frame around the page ----------
  #frame() {
    const { doc } = this;
    this.title = h("button.rtitle", { type: "button", title: "Rename", onclick: e => (this.tabs.pair ? this.tabs.other(e.currentTarget, doc.id) : this.tabs.rename(doc)) }, cleanName(doc.name)); // on a phone, as long as there are no other tabs, and above each of two PDFs side by side
    this.slot = h(".tabslot");
    this.chip = h("button.chip", { type: "button", onclick: e => this.#syncMenu(e.currentTarget) });
    this.pageNo = h("button.pageno", { type: "button", title: "Go to page", onclick: () => this.#goto() });
    this.head = h("header.rbar", h(".rtop", btn("back", "Library", () => this.tabs.leave()), this.title, h(".grow"), ...(this.steps = [btn("undo", "Undo", () => this.#undo(false), { className: "ib stepbtn", onpointerdown: e => e.preventDefault() }), btn("redo", "Redo", () => this.#undo(true), { className: "ib stepbtn", onpointerdown: e => e.preventDefault() })]), this.chip, this.pageNo, btn("search", "Find in this PDF (Ctrl+F)", () => this.find()), (this.viewBtn = btn(`up${settings.up}`, "View: pages at once, fit to width", e => menu(e.currentTarget, this.#viewItems(), { title: "View" }), { className: "ib roomy" })), (this.flowBtn = btn(settings.flow === "x" ? "sideways" : "updown", "Scroll: up and down, or sideways", e => menu(e.currentTarget, this.#flowItems(), { title: "Scroll" }), { className: "ib roomy" })), !isPhone && btn("split", "Two PDFs side by side", e => this.tabs.beside(e.currentTarget), { className: "ib splitbtn" }), (this.panelBtn = btn("panel", "Pages, contents, bookmarks", () => this.panel())), btn("more", "More", e => this.#more(e.currentTarget)), btn("close", "Close this side", () => this.tabs.single(this.tabs.pair?.find(x => x !== doc.id)), { className: "ib leaveside" })), this.slot);
    this.toolRow = h(".tools", { role: "toolbar", "aria-label": "Tools" });
    this.optRow = h(".opts");
    this.doneSlot = h(".donecell");
    this.dock = h(".dock.quiet", this.toolRow, this.optRow, this.doneSlot);
    this.stage = h(".viewer");
    this.pop = h(".pop", { hidden: true });
    this.side = h("aside.side", { hidden: true });
    this.finder = h(".finder", { hidden: true });
    this.wait = h(".wait", h("p", "Opening"), h(".bar", h("i")));
    this.halt = h(".halt", { "aria-hidden": "true" }, icon("lock", 15), h("span", "Page width")); // zooming has stopped there
    fill(this.host, h(`.reader${settings.night ? ".night" : ""}`, this.head, this.dock, this.finder, h(".desk", this.side, h(".mat", this.stage, this.pop, this.halt, this.wait))));
    this.root = this.host.firstChild;
    this.#status();
  }
  #wire() {
    const { view, pen, model, doc } = this;
    this.offs = [
      pen.on("opts", () => this.#bars()), pen.on("typing", () => this.#typing()), model.on("change", ({ ids, local }) => { if (!local && ids.some(i => i.startsWith("fl:"))) pen.mend(); }), pen.on("select", () => this.#popup()), pen.on("text", () => this.#popup()), pen.on("moved", () => this.#placePop()),
      pen.on("object", x => this.#objectMenu(x)), pen.on("link", l => this.#follow(l)), pen.on("tap", () => { if (isTouch && this.host.clientWidth < 1100) this.root.classList.toggle("bare"); }),
      kit.on("change", ({ kind }) => { pen.refresh(kind); if (!this.pop.hidden) this.#popup(); }),
      pen.on("notext", p => this.#noText(p)),
      pen.on("held", x => this.#held(x)),
      pen.on("undo", () => this.#undo(false)),
      pen.on("pencil", () => { if (isTouch && !pen.fingerDraws) this.fingerNote = this.say("Pencil found. Your finger now moves the page.", { action: "Let it draw", run: () => this.#finger(), ms: 7000 }); }),
      pen.on("box", b => this.#boxMenu(b)), view.on("slot", b => this.#boxMenu(b)), view.on("note", n => pen.editNote(n.page, n.i)),
      pen.on("add", () => this.#chooseLast()), view.on("pulled", () => this.#addLast()), view.on("zoom", () => this.#upBtn()), ...["pull", "scroll", "layout", "zoom"].map(k => view.on(k, () => this.#placeAdder())),
      view.on("page", () => { this.#pageNo(); this.savePos(); this.#light(); }), view.on("scroll", () => { if (this.tab === "outline" && !this.side.hidden) this.contents.here(); }), view.on("pages", () => { this.#pageNo(); this.#panelSoon(); this.#light(); }), view.on("scroll", () => this.#placePop()), view.on("zoom", () => this.#placePop()), view.on("stop", on => this.#halted(on)), view.on("ink", ids => { this.#undoState(); this.#inked(ids); if (this.tab !== "outline") this.#panelSoon(); else if (!this.side.hidden) { if (ids.includes("toc")) this.contents.refresh(); else if (ids.some(i => i.startsWith("fl:"))) this.#tocSoon(); } if (pen.boxed && pen.boxed.fit !== this.popFit) this.#popup(); }),
      model.on("change", ({ local }) => { if (local) doc.touched = Date.now(); this.#undoState(); }),
      sync.on("status", () => this.#status()), sync.on("progress", id => id === doc.id && this.#status()), lib.on("change", id => { if (id !== doc.id) return; this.#status(); const name = cleanName(doc.name); if (this.title.textContent !== name) this.title.textContent = name; }),
      lib.on("picture", id => view.pictureArrived(id)), lib.on("text", id => { if (id === doc.id) { this.text = null; view.textChanged(); for (const p of view.pages) if (p.el) view.geo(p).then(g => { p.g = g; }, () => {}); } }),
      sync.on("replaced", d => { if (d === doc) this.say("This PDF was changed in Google Drive by another program.", { action: "Load it", ms: 60000, run: () => this.#reload() }); }),
    ];
    this.keys = e => this.#key(e);
    this.keyup = e => { if (e.key === " ") { pen.space = false; view.host.classList.remove("hand"); } };
    this.#listen(this.tabs.front === doc.id);
    this.host.addEventListener("paste", e => this.paste(e));
    this.adder = h("button.adder", { type: "button", hidden: true, onclick: () => this.#chooseLast() }, h("span.halo", { html: '<svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15.5"/><circle class="part" cx="18" cy="18" r="15.500" pathLength="100"/><path d="M18 11.500v13M11.500 18h13"/></svg>' }), h("span.txt", "Add a page"));
    view.host.append(this.adder);
  }
  // Zooming stays at page width for a while. A short note says so
  #halted(on) {
    const el = this.halt, new_ = on && !el.classList.contains("on");
    clearTimeout(this.haltAt);
    el.classList.toggle("on", on);
    if (new_) navigator.vibrate?.(8);
    if (on) this.haltAt = setTimeout(() => el.classList.remove("on"), 900);
  }
  // What the text at the cursor looks like goes to the toolbar
  #typing() {
    const { pen } = this, ed = pen.editor;
    if (!ed || this.closed) return;
    const now = ed.rich.state();
    this.bar.show(ed.kind, ed.kind === "flow" ? { ...now, own: ed.flow?.sp || 1, auto: autoInk(ed.pc), c: now.c === autoInk(ed.pc) ? "" : now.c } : { ...now, bg: ed.o.bg, std: pen.isStandard }, ed.page);
    this.#undoState();
  }
  #noText(p) { // somebody wanted to select text where there is none
    this.pickNote?.close();
    this.pickNote = this.scans?.includes(p.src) ? this.say("This page is a picture, so it has no text to select yet.", { action: "Recognize text", run: () => this.ocr(), ms: 8000 }) : this.say("There is no text to select on this page. For handwriting, use the lasso.");
  }
  // The look of this text box is the one that all new ones begin with, or not any more
  #standard() {
    const was = kit.text, on = this.pen.isStandard, put = v => { kit.put("text", v); this.pen.editor?.rich.focus(); }; // and typing goes on
    put(on ? null : this.pen.textLook);
    this.lookNote?.close();
    this.lookNote = toast(on ? "New text boxes look like the one you used last" : "New text boxes look like this from now on", { action: "Undo", run: () => put(was) });
  }
  #listen(on) { this.heard = on; for (const [t, f] of [["keydown", this.keys], ["keyup", this.keyup]]) if (f) document[on ? "addEventListener" : "removeEventListener"](t, f, true); }
  // The button after the last page. Pulling past the end fills its ring, and letting go then adds a page.
  #placeAdder() {
    const v = this.view, p = v.pages.at(-1), el = this.adder;
    if (!p || !el || this.closed) return;
    const b = v.lastBox, w = b[2] - b[0], left = b[0] - v.scroll.scrollLeft, bottom = b[3] - v.scroll.scrollTop, pull = Math.max(0, v.over), slack = pull ? v.slack : 0;
    let x = clamp(v.up > 1 ? v.wide / 2 - v.scroll.scrollLeft : left + w / 2, 80, v.vw - 80), y = bottom + 31 - slack, side = false, small = false, show = y < v.vh + 30;
    if (v.flow === "x") {
      const right = v.vw - left - w, under = v.vh - bottom;
      side = right >= 84 || under < 58;
      small = side && right < 84 && !pull; // the page fills the screen: only a small round button at its edge
      x = right >= 84 ? left + w + Math.min(right / 2, 74) - slack : under >= 58 ? v.vw / 2 : v.vw - (small ? 24 : Math.max(44, slack / 2));
      y = side ? v.vh / 2 : bottom + Math.min(under / 2, 40);
      show = left + w <= v.vw + 1;
    }
    el.hidden = !show;
    if (!show) return;
    const ready = pull >= PULL;
    if (ready && !el.classList.contains("armed")) navigator.vibrate?.(12);
    el.className = `adder${side ? " edge" : ""}${small ? " mini" : ""}${pull ? " pulled" : ""}${ready ? " armed" : ""}`;
    el.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px) translate(-50%,-50%)`;
    el.style.setProperty("--part", String(Math.min(100, (pull / PULL) * 100)));
    const t = ready ? "Release to add a page" : pull > 5 ? "Pull to add a page" : "Add a page", label = el.lastChild;
    if (label.textContent !== t) label.textContent = t;
  }
  #addLast() { // pulled past the end and let go: another page like the last one
    if (Date.now() - (this.added || 0) < 500) return;
    this.added = Date.now();
    const n = this.view.pages.length, { tpl, pp, pc, fl } = this.view.pages[n - 1], like = isCover(tpl || pp) ? "" : tpl || pp; // after a cover comes a page to write on
    if (fl) return void this.#longer(fl, n + 1);
    this.#added(this.addPage(like ? { tpl: NEWER[like] || like, pc } : { tpl: NEWER[settings.paper] || (NAMES[settings.paper] ? settings.paper : "blank"), pc: settings.paperTone }, n - 1, false), n + 1);
  }
  #added(key, n) {
    this.addedNote?.close();
    this.addedNote = this.say(`Page ${n} added`, { action: "Undo", run: () => this.model.remove(`pg:${key}`) });
  }
  async #chooseLast() { // tapped: choose what the new page looks like
    if (this.choosing || Date.now() - (this.added || 0) < 500) return; // a tap also arrives as a click
    const n = this.view.pages.length, got = await this.#choose(n - 1, { title: "Add a page", pictures: true });
    this.added = Date.now();
    if (got?.files) this.picturePages(got.files, n - 1);
    else if (got?.tpl === "doc" && this.view.pages[n - 1].fl) this.#longer(this.view.pages[n - 1].fl, n + 1);
    else if (got) this.#added(this.addPage(got, n - 1, false), n + 1);
  }
  // Another page for a typed text: it goes on there, as after a page break
  async #longer(id, n) {
    const { pen, model, view } = this, last = pagesOf(view, id).at(-1);
    pen.endText();
    await pen.reflow({ ...model.get(id), b: [...model.get(id).b, { pb: 1, r: [] }] });
    if (this.closed) return;
    const rev = model.rev;
    view.goTo(last.i + 1, { smooth: true });
    this.addedNote?.close();
    this.addedNote = this.say(`Page ${n} added`, { action: "Undo", run: () => { if (model.rev === rev) model.undo(); else toast("The page has changed since. Use Undo in the toolbar."); } });
  }
  async #choose(at, opt) {
    const p = this.view.pages[at], like = isCover(p.tpl || p.pp) ? "" : p.tpl || p.pp;
    this.choosing = true;
    this.pen.endText();
    this.pen.mute(Infinity);
    const got = await choosePaper({ now: like ? { tpl: like, pc: p.pc } : { tpl: settings.paper, pc: settings.paperTone }, size: [Math.round(p.dw), Math.round(p.dh)], ...opt }).finally(() => { this.choosing = false; this.pen.mute(400); });
    return this.closed ? null : got;
  }
  say(text, opt) { const t = toast(text, opt); this.#notes.add(t); return t; }
  savePos = debounce(() => { if (!this.closed && this.view) lib.save(this.doc, { last: this.view.current }); }, 1500);
  #reload() { this.tabs.reload(this.doc.id); }

  #status() {
    if (!this.chip) return;
    const d = this.doc, p = sync.progress.get(d.id), s = sync.status.state;
    let ic = "cloudok", t = "Saved to Drive", c = "";
    if (PREVIEW || (!d.driveId && !d.up)) { ic = "cloudoff"; t = "On this device only"; }
    else if (p?.kind === "up") { ic = "cloudup"; t = `Uploading ${Math.round(p.part * 100)}%`; c = "busy"; }
    else if (d.err) { ic = "warn"; t = "Not uploaded"; c = "bad"; }
    else if (s === "auth" || s === "off") { ic = "warn"; t = "Connect Drive"; c = "bad"; }
    else if (s === "offline") { ic = "cloudoff"; t = "Offline, saved here"; }
    else if (s === "error") { ic = "warn"; t = "Sync problem"; c = "bad"; }
    else if (sync.kept(d)) { if (d.up || (d.inkRev || 0) !== (d.inkPushed || 0)) { ic = "cloudup"; t = "Syncs when you leave"; } }
    else if (d.up || (d.inkRev || 0) !== (d.inkPushed || 0) || this.model?.saver?.pending()) { ic = "sync"; t = "Syncing"; c = "busy"; }
    const here = !d.has ? "Not stored on this device" : ic === "cloudoff" && !d.driveId ? "Stored on this device" : "Also stored on this device", now = `${t}, ${here}`; // the same two signs as in the library
    if (this.chip.dataset.t === now) return;
    Object.assign(this.chip.dataset, { t: now, says: t });
    this.chip.className = `chip ${c}`;
    fill(this.chip, icon(ic, 18), h(`i.sign.here${d.has ? "" : ".away"}`, { title: here }, icon(d.has ? "deviceok" : "device", 17)), h("span", t));
    this.chip.title = `${d.err || t}. ${here}`;
  }
  #syncMenu(a) {
    const d = this.doc;
    if (d.local && !d.up) return menu(a, [says(d), "-",
      { icon: "cloudup", label: "Upload to Google Drive", hint: auth.connected ? "Then it syncs with your other devices" : "Sign in to Google Drive first", off: !auth.connected, run: () => this.tabs.shelf.upload([d]) },
      { icon: "save", label: "Save a copy", hint: "As a PDF with everything you wrote", run: () => this.export() },
      !PREVIEW && { icon: "settings", label: "Where new files are kept", hint: settings.newIn === "drive" ? "Now also in Google Drive" : "Now only on this device", run: () => this.tabs.library("s:new") },
    ]);
    menu(a, [says(d, false), "-",
      sync.status.state === "auth" && { icon: "cloud", label: "Sign in to Google Drive", run: () => this.tabs.library("s:drive") },
      { icon: "sync", label: "Sync now", hint: d.err || (settings.syncWhen === "write" ? "Annotations sync by themselves within seconds" : "It also happens when you leave this PDF"), run: () => sync.atOnce() },
      { icon: "cloudup", label: "Update the PDF in Drive now", hint: d.edited ? "Your latest annotations are not inside the PDF yet" : "The PDF in Drive has all your annotations", off: d.readOnly, run: () => this.#publish() },
      !lib.archived(d) && { icon: "pin", label: "Keep on this device", hint: d.pin ? "Always available offline" : "May be removed when you free up space", on: !!d.pin, run: () => lib.save(d, { pin: !d.pin }) },
    ], { title: this.chip.dataset.says });
  }
  async #publish() {
    if (!auth.connected) return toast("Sign in to Google Drive first.");
    this.pen.endText();
    const t = toast("Updating the PDF in Google Drive", { ms: 120000 });
    try { this.doc.pubFp = "?"; await sync.publish(this.doc); t.close(); toast("The PDF in Google Drive is up to date."); } catch (e) { t.close(); toast(`Not uploaded: ${e.message}`, { kind: "bad" }); }
  }

  // ---------- tools ----------
  #light() { if (this.dusk !== isDark(this.view.pages[this.view.current]?.pc)) this.#bars(); } // from white to dark paper, or back: the pens have other colours there
  #steady(change) { const top = () => this.stage.getBoundingClientRect().top, was = top(); change(); this.view.slide(top() - was); } // held upright, the toolbar has one row or two
  #bars() { this.#steady(() => this.#draw()); }
  #draw() {
    const { pen } = this, o = pen.opts, tool = pen.editor ? "text" : o.tool, ed = pen.editor;
    if (!this.toolRow.firstChild) {
      this.toolRow.append(...TOOLS.map(([id, ic, label]) => btn(ic, label, () => { if (id !== "read" && pen.opts.tool === id) this.#steady(() => this.dock.classList.toggle("shut")); else { this.#steady(() => this.dock.classList.remove("shut")); pen.setTool(id); } }, { dataset: { tool: id } })),
        btn("image", "Insert a picture", e => this.#picture(e.currentTarget)), h("i.sep"), (this.undoBtn = btn("undo", "Undo (Ctrl+Z)", () => this.#undo(false), { className: "ib keep", onpointerdown: e => e.preventDefault() })), (this.redoBtn = btn("redo", "Redo (Ctrl+Y)", () => this.#undo(true), { className: "ib keep", onpointerdown: e => e.preventDefault() })), isTouch && (this.fingerBtn = btn("finger", "", () => this.#finger(), { className: "ib roomy fingers" })) || "");
    }
    if (this.fingerBtn) { // what a finger does in this tool: draw, or move the page while the pencil draws
      const draws = pen.fingerDraws, what = tool === "cursor" ? ["selects text", "select text"] : ["draws", "draw"], t = draws ? `Your finger ${what[0]}. Tap to let it move the page` : `Your finger moves the page. Tap to let it ${what[1]}`;
      if (this.fingerBtn.title !== t) { this.fingerBtn.replaceChildren(icon(draws ? "finger" : "fingeroff")); this.fingerBtn.title = t; this.fingerBtn.setAttribute("aria-label", t); }
      this.fingerBtn.hidden = tool === "read" || tool === "text";
    }
    for (const b of this.toolRow.querySelectorAll("[data-tool]")) { const on = b.dataset.tool === tool; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); }
    const page = this.view?.pages[this.view.current], ink = c => inkOn(page, c); // on dark paper the pens are lighter
    this.dusk = isDark(page?.pc);
    for (const [t, c] of [["pen", ink(o.pen.c)], ["hl", o.hl.mode === "text" ? o.hl.c : ink(o.hl.line)], ["free", o.free.c]]) this.toolRow.querySelector(`[data-tool="${t}"]`).style.setProperty("--tip", c);
    this.#undoState();

    const seg = (list, now, pick) => h(".seg", { role: "group" }, list.map(([v, ic, label]) => h(`button${v === now ? ".on" : ""}`, { type: "button", title: label, "aria-label": label, "aria-pressed": v === now, onpointerdown: e => e.preventDefault(), onclick: () => pick(v) }, icon(ic, 20), h("span", label))));
    const dots = (list, now, pick, c) => h(".dots", list.map(([w, label]) => h(`button${Math.abs(w - now) < 0.05 ? ".on" : ""}`, { type: "button", title: label, "aria-label": label, onclick: () => pick(w) }, h("i", { style: { width: `${clamp(w * 3.2, 4, 20)}px`, height: `${clamp(w * 3.2, 4, 20)}px`, background: c } }))));
    const bars = (list, now, pick, c) => h(".dots.bars", list.map(([w, label]) => h(`button${w === now ? ".on" : ""}`, { type: "button", title: label, "aria-label": label, onclick: () => pick(w) }, h("i", { style: { height: `${clamp(w * 0.62, 5, 20)}px`, background: c } }))));
    // The five of the pens or of the highlighters. A second tap on the one in use changes it
    const colours = (kind, now, pick) => {
      const shown = kind === "pens" ? ink : c => c, open = (e, at) => { e.preventDefault(); colourCase(e.currentTarget, kind, { at, use: pick, shown }); };
      return h(".swatches", kit[kind].map((c, i) => h(`button${c === now ? ".on" : ""}`, { type: "button", title: c === now ? "Tap again to change this colour" : `Colour ${c}`, "aria-label": `Colour ${c}`, "aria-pressed": String(c === now), style: { "--c": shown(c) }, onpointerdown: e => e.preventDefault(), onclick: e => (c === now ? open(e, i) : pick(c)), oncontextmenu: e => open(e, i) })), h("button.mix", { type: "button", title: "Change the colours", "aria-label": "Change the colours", onclick: e => open(e) }));
    };
    let row = [];
    if (tool === "pen") row = [seg([["ball", "ball", "Ballpoint"], ["fountain", "fountain", "Fountain"]], o.pen.s, s => pen.set("pen", { s })), dots([[0.8, "Fine"], [1.4, "Medium"], [2.4, "Bold"], [4, "Extra bold"]], o.pen.w, w => pen.set("pen", { w }), o.pen.c), colours("pens", o.pen.c, c => pen.set("pen", { c }))];
    if (tool === "hl") row = [seg([["text", "marker", "Highlight"], ["ul", "underline", "Underline"], ["st", "strike", "Strike"]], o.hl.mode, mode => pen.set("hl", { mode })), o.hl.mode === "text" ? colours("marks", o.hl.c, c => pen.set("hl", { c })) : colours("pens", o.hl.line, c => pen.set("hl", { line: c }))];
    if (tool === "free") row = [seg([["hand", "free", "Freehand"], ["line", "line", "Straight"], ["box", "rect", "Box"]], o.free.s, s => pen.set("free", { s })), o.free.s !== "box" && bars([[8, "Narrow"], [12, "Medium"], [20, "Wide"], [32, "Extra wide"]], o.free.w, w => pen.set("free", { w }), o.free.c), colours("marks", o.free.c, c => pen.set("free", { c }))];
    if (tool === "erase") row = [seg([["whole", "eraser", "Whole stroke"], ["part", "free", "Only where I rub"]], o.erase.part ? "part" : "whole", v => pen.set("erase", { part: v === "part" })), dots([[5, "Small"], [9, "Medium"], [18, "Large"]], o.erase.r, r => pen.set("erase", { r }), "currentColor"), h("button.plain.small.wipeall", { type: "button", title: "Remove everything that was written and added", onclick: () => this.#wipe() }, icon("wipe", 18), h("span", "Remove all")), this.#check("Highlighter only", o.erase.only, v => pen.set("erase", { only: v }))];
    if (tool === "shape") row = [seg([["rect", "rect", "Box"], ["oval", "oval", "Circle"], ["line", "line", "Line"], ["arrow", "arrow", "Arrow"]], o.shape.s, s => pen.set("shape", { s })), dots([[0.8, "Fine"], [1.6, "Medium"], [3, "Bold"]], o.shape.w, w => pen.set("shape", { w }), o.shape.c), colours("pens", o.shape.c, c => pen.set("shape", { c })), (o.shape.s === "rect" || o.shape.s === "oval") && this.#check("Fill", o.shape.f, f => pen.set("shape", { f }))];
    if (tool === "stamp") { const { s, z, [s]: c } = o.stamp; row = [seg([["star", "star", "Star"], ["check", "check", "Check mark"], ["cross", "close", "Cross"]], s, v => pen.set("stamp", { s: v })), dots([[18, "Small"], [28, "Medium"], [44, "Large"]].map(([v, l]) => [v / 7, l]), z / 7, w => pen.set("stamp", { z: Math.round(w * 7) }), ink(c)), h(".swatches", SEALS.map(x => h(`button${x === c ? ".on" : ""}`, { type: "button", title: `Colour ${x}`, "aria-label": `Colour ${x}`, "aria-pressed": String(x === c), style: { "--c": ink(x) }, onpointerdown: e => e.preventDefault(), onclick: () => pen.set("stamp", { [s]: x }) })))]; }
    if (tool === "text") {
      this.bar ||= new TextBar({
        rich: () => pen.editor?.rich, look: x => pen.look(x), para: x => (pen.editor?.para ? pen.editor.para(x) : pen.editor?.rich.para(x)), done: () => pen.endText(), setup: () => this.pageSetup(this.view.pages.indexOf(pen.editor?.page)),
        colours: () => o.colors, addColour: c => { if (!o.colors.includes(c) && !kit.pens.includes(c)) pen.set("colors", [...o.colors, c].slice(-4)); },
        standard: () => this.#standard(),
      });
      if (!ed) this.bar.show("", { b: o.text.b, i: o.text.i, u: o.text.u, ff: o.text.ff || FIRST, fs: o.text.fs, c: o.text.bg ? o.text.c : ink(o.text.c), bg: o.text.bg, a: "", std: pen.isStandard }, page);
      if (this.optRow.firstChild !== this.bar.el) fill(this.optRow, this.bar.el); // else its place stays as it is
    }
    this.dock.classList.toggle("typing", !!ed);
    this.root.classList.toggle("typingnow", !!ed);
    fill(this.doneSlot, ed && [this.bar.more, this.bar.done]);
    if (ed) this.#typing();
    if (tool === "text") { this.dock.classList.remove("quiet"); this.root.dataset.tool = tool; return; }
    if (tool === "cursor") row = [h("span.hint", "Drag over the words you want to select")];
    if (tool === "lasso") row = [h("span.hint", "Circle drawings to move, resize, recolour or copy them"), h("button.plain.small", { type: "button", onclick: () => this.pasteHere() }, "Paste")];
    fill(this.optRow, ...row.filter(Boolean));
    this.dock.classList.toggle("quiet", !row.length);
    this.root.dataset.tool = tool;
  }
  async #finger() {
    const { pen } = this;
    await settings.set("finger", pen.fingerDraws ? "off" : pen.penSeen ? "both" : "auto"); // without a pencil it draws until there is one
    pen.mode();
    this.#bars();
    this.fingerNote?.close();
    this.fingerNote = this.say(pen.fingerDraws ? "Your finger draws. Two fingers move the page." : pen.penSeen ? "Your finger moves the page. The pencil draws." : "Your finger moves the page. A pencil draws.");
  }
  #check(label, on, set) { return h("label.check", h("input", { type: "checkbox", checked: on, onchange: e => set(e.target.checked) }), h("span", label)); }
  #undoState() { if (!this.undoBtn) return; const ed = this.pen.editor; this.undoBtn.disabled = this.steps[0].disabled = !(this.model.canUndo || ed?.canUndo); this.redoBtn.disabled = this.steps[1].disabled = !(ed ? ed.canRedo : this.model.canRedo); }
  #undo(redo) {
    if (this.pen.editor?.undo(redo)) return this.#undoState(); // step by step while somebody types
    this.pen.endText();
    const ids = redo ? this.model.redo() : this.model.undo();
    const o = ids && this.model.objs.get(ids[0]), i = o?.p ? this.view.pages.findIndex(p => p.key === o.p) : -1;
    if (i >= 0 && !this.view.pages[i].el) this.view.goTo(i); // show what changed
  }
  // Everything that was written and added: on this page or in the whole PDF. One step back brings it all back
  #wipe() {
    const { view, model, pen } = this, here = view.pages[view.current], many = view.pages.length > 1, keys = new Set(view.pages.map(p => p.key));
    const found = all => WIPES.map(([k, label, is]) => [k, label, (all ? [...model.objs.values()].filter(o => !o.gone && keys.has(o.p)) : model.onPage(here.key)).filter(is)]), skip = new Set();
    let all = many; // the whole PDF is what the button says
    if (found(true).every(x => !x[2].length)) return this.say("Nothing was written or added in this PDF yet.");
    const box = h(".wipebox"), chosen = () => found(all).filter(([k]) => !skip.has(k)).flatMap(x => x[2]);
    const draw = () => {
      const rows = found(all).filter(x => x[2].length), where = (on, label) => h("label.check", h("input", { type: "radio", name: "wipewhere", checked: all === on, onchange: () => { all = on; draw(); } }), h("span", label));
      fill(box, many && h(".wipewhere", where(true, `On all ${view.pages.length} pages`), found(false).some(x => x[2].length) && where(false, `Only on page ${view.current + 1}`)),
        h(".wipewhat", ...rows.map(([k, label, list]) => h("label.check", h("input", { type: "checkbox", checked: !skip.has(k), onchange: e => { e.target.checked ? skip.delete(k) : skip.add(k); ready(); } }), h("span", label), h("em", String(list.length)))), !rows.length && h("p.fine", "There is nothing on this page.")),
        h("p.fine", "The PDF itself stays as it is. Undo brings everything back."));
      ready();
    };
    const d = dialog({ title: "Remove what was added?", body: box, actions: [{ label: "Cancel" }, { label: "Remove", kind: "danger", run: () => {
      const gone = chosen();
      if (!gone.length) return false;
      pen.select(null);
      pen.endText();
      model.apply(gone.map(o => ({ id: o.id, to: null })));
      const rev = model.rev;
      this.say(`${gone.length} ${gone.length === 1 ? "thing" : "things"} removed`, { action: "Undo", ms: 12000, run: () => { if (model.rev === rev) this.#undo(false); else toast("Use the Undo button: something was added since."); } });
    } }] }), yes = d.querySelector("footer .danger"), ready = () => { if (yes) yes.disabled = !chosen().length; };
    draw();
  }
  #picture(a) {
    const { view } = this, at = view.current, boxed = view.boxes(view.pages[at]).some(b => !b.o);
    menu(a, [
      { icon: "paste", label: "Paste the copied picture", hint: boxed ? "Into the free picture box" : "Onto this page", run: () => this.pasteHere() },
      { icon: "image", label: "On this page", hint: boxed ? "Into the free picture boxes" : "Then move, crop or merge it", run: async () => { const files = await chooseFiles({ accept: "image/*", multiple: boxed }); if (files.length && !this.closed) this.#put(files); } },
      { icon: "imagepage", label: "As the next page", hint: "Every picture becomes a page to write on", run: () => this.picturePages(chooseFiles({ accept: "image/*", multiple: true }), at) },
      { icon: "camera", label: "Photo as the next page", run: () => this.picturePages(takePhoto(), at) },
      { icon: "paste", label: "Paste as the next page", hint: "The picture you copied becomes a page", run: () => this.picturePages(this.#pasted(() => this.picturePages(chooseFiles({ accept: "image/*", multiple: true }), at)), at) },
    ], { title: "Insert a picture" });
  }
  // Pictures that become pages of their own. files: a promise, because choosing them has to start with the tap itself
  async picturePages(files, at = this.view.current, where = "after") {
    const { view, pen, model, doc } = this, { key } = where === "end" ? view.pages.at(-1) : view.pages[at], list = await files;
    if (!list.length || this.closed) return;
    const t = list.length > 2 ? toast(`Adding ${list.length} pictures`, { ms: 60000 }) : null, r = await pen.picturePages(list, doc, key, where === "before").finally(() => t?.close());
    if (r.bad) toast(r.bad === 1 ? "One picture could not be read." : `${r.bad} pictures could not be read.`, { kind: "bad" });
    if (!r.n || this.closed) return;
    view.goTo(r.at, { smooth: true });
    this.addedNote?.close();
    this.addedNote = this.say(r.n === 1 ? `Page ${r.at + 1} added` : `${r.n} pages added`, { action: "Undo", run: () => model.remove(...r.ids) });
  }
  // Pictures from the button, the clipboard or another window: into the empty boxes of this page, else freely onto it
  async #put(files, at) { // at: where it is wanted, else in the middle of the screen
    const { view } = this, p = at?.page || view.pages[view.current], free = !at && view.boxes(p).find(b => !b.o);
    if (free) return this.#fill(files, p, free.i);
    for (const [n, f] of files.entries()) try { await this.pen.addPicture(f, this.doc, at, n); } catch { toast("That picture could not be read.", { kind: "bad" }); }
  }
  // ---------- pasting with a button ----------
  // What was copied last: in this app, or a picture from any other one. It has to begin with the tap itself, so nothing is waited for before
  async #pasted(choose) { // choose: what to do when nothing arrives, with pictures from the photo library
    const { pen } = this;
    if (pen.copiedHere && pen.hasPicture) return pen.copiedPictures();
    const { files, why } = await copied();
    if (!files.length && why !== "no" && pen.hasPicture) return pen.copiedPictures();
    if (!files.length) nothing(why, choose);
    return files;
  }
  async pasteHere(at) {
    const { pen } = this;
    pen.endText();
    if (pen.copiedHere) return pen.paste(at);
    const { files, why } = await copied();
    if (this.closed) return;
    if (files.length) return this.#put(files, at);
    if (why !== "no" && pen.canPaste) return pen.paste(at);
    nothing(why, async () => { const files = await chooseFiles({ accept: "image/*", multiple: true }); if (files.length && !this.closed) this.#put(files, at); });
  }
  #held({ at, x, y }) { // held still on an empty place, or the right mouse button
    menu({ left: x, right: x, top: y - 4, bottom: y + 4 }, [
      { icon: "paste", label: "Paste here", hint: "A copied picture or drawing", run: () => this.pasteHere(at) },
      { icon: "image", label: "Add a picture here", run: async () => { const files = await chooseFiles({ accept: "image/*", multiple: true }); if (files.length && !this.closed) this.#put(files, at); } },
      { icon: "text", label: "Type here", run: () => { const { pen } = this; if (at.page.fl) return pen.editFlow(at.page, x, y); pen.setTool("text"); pen.editText(at.page, null, at.x, at.y); } },
    ]);
  }
  dropped(files, x, y) {
    const pics = files.filter(f => f.type.startsWith("image/"));
    if (!pics.length || !this.ready) return;
    const at = this.view.at(x, y), b = at.inside && this.view.boxAt(at.page, at.x, at.y);
    b ? this.#fill(pics, at.page, b.i) : this.#put(pics);
  }
  #boxMenu({ page, i }) { // a picture box was tapped
    const b = this.view.boxes(page)[i], sc = this.view.scroll;
    if (!b) return;
    const r = this.view.boxOnSheet(page, b.rect), o = sc.getBoundingClientRect(), x = clamp((r[0] + r[2]) / 2 - sc.scrollLeft, 0, sc.clientWidth) + o.left, y = clamp((r[1] + r[3]) / 2 - sc.scrollTop, 0, sc.clientHeight) + o.top;
    const choose = async () => this.#fill(await chooseFiles({ accept: "image/*", multiple: true }), page, i);
    menu({ left: x - 110, right: x + 110, top: y - 24, bottom: y + 30 }, [
      { icon: "camera", label: "Take a photo", run: async () => this.#fill(await takePhoto(), page, i) },
      { icon: "image", label: "Choose pictures", hint: "Several at once also fill the next boxes", run: choose },
      { icon: "paste", label: "Paste the copied picture", run: async () => this.#fill(await this.#pasted(choose), page, i) },
    ], { title: b.o ? "Another picture" : "Picture box" });
  }
  async #fill(files, page, i) {
    if (!files.length || this.closed) return;
    const t = files.length > 2 ? toast(`Adding ${files.length} pictures`, { ms: 60000 }) : null, { view } = this;
    const bad = await this.pen.fillBoxes(files, this.doc, page, i, p => { const n = view.pages.indexOf(p), like = p.tpl || p.pp; this.addPage({ tpl: NEWER[like] || like, pc: p.pc }, n, false); return view.pages[n + 1]; }).finally(() => t?.close());
    if (bad) toast(bad === 1 ? "One picture could not be read." : `${bad} pictures could not be read.`, { kind: "bad" });
  }
  paste(e) { // called for a paste into this PDF, and for one that Safari sends to the page as a whole (see main.js)
    if (e.defaultPrevented || e.target.closest?.("textarea,input")) return;
    const all = [...(e.clipboardData?.files || [])], pdfs = all.filter(x => x.type === "application/pdf" || /\.pdf$/i.test(x.name)), f = all.find(x => x.type.startsWith("image/"));
    if (pdfs.length) { e.preventDefault(); this.pen.endText(); this.tabs.shelf.importFiles(pdfs, true); return; } // a tab of its own
    if (f && !(this.pen.copiedHere && !this.pen.wiped)) { e.preventDefault(); this.pen.endText(); this.#put(all.filter(x => x.type.startsWith("image/"))); } else if (this.pen.canPaste && !this.pen.editor) this.pen.paste();
  }

  // ---------- small menus next to a selection ----------
  #popup() {
    const { pen, pop } = this, act = (name, label, run) => btn(name, label, run, { onpointerdown: e => e.preventDefault() });
    const say = this.#say, sw = (list, run) => list.map(c => h("button.dot", { type: "button", "aria-label": `Colour ${c}`, style: { "--c": inkOn(pen.sel?.page, c) }, onclick: () => run(c) }));
    if (pen.textSel) {
      const t = pen.textSel;
      fill(pop, ...sw(kit.marks, c => pen.markText("hl", c)), h("i.sep"), act("underline", "Underline", () => pen.markText("ul", pen.opts.hl.line)), act("strike", "Strike through", () => pen.markText("st", pen.opts.hl.line)), act("copy", "Copy", () => { this.#copy(t.geo.slice(t.a, t.b)); pen.clearText(); }), act("search", "Search all PDFs for this", () => { const q = t.geo.slice(t.a, t.b); pen.clearText(); this.tabs.library("search", q); }));
      this.popAt = () => { const b = t.quads.map(q => this.view.boxOnSheet(t.page, [Math.min(q[0], q[6], q[2], q[4]), Math.min(q[1], q[3], q[5], q[7]), Math.max(q[0], q[2], q[4], q[6]), Math.max(q[1], q[3], q[5], q[7])])); return b.reduce((a, c) => [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[2], c[2]), Math.max(a[3], c[3])]); };
      this.#grabs(t);
    } else if (pen.crop) {
      fill(pop, h("button.plain.small", { type: "button", onclick: () => pen.crop.reset() }, "Whole picture"), h("i.sep"), h("button.plain.small", { type: "button", onclick: () => pen.endCrop(false) }, "Cancel"), h("button.primary.small", { type: "button", onclick: () => pen.endCrop() }, "Done"));
      this.popAt = () => pen.crop?.box;
      this.#grabs(null);
    } else if (pen.picture) this.#pictureMenu(pen.picture);
    else if (pen.boxed) {
      const o = pen.boxed;
      this.popFit = o.fit;
      const fit = (mode, label) => h(`button${o.fit === mode ? ".on" : ""}`, { type: "button", "aria-pressed": o.fit === mode, onpointerdown: e => e.preventDefault(), onclick: () => pen.fitPicture(mode) }, label);
      fill(pop, h(".poprow", h(".seg", { role: "group", "aria-label": "How the picture fits its box" }, fit("w", "Fit width"), fit("h", "Fit height"), fit("all", "Whole picture"))),
        h(".poprow.tools", say("crop", "Crop", () => pen.startCrop(this.doc)), say("rotate", "Rotate", () => pen.turnPicture(this.doc)), say("copy", "Copy", () => this.#copied()), say("cut", "Cut", () => this.#copied(true)), say("trash", "Delete", () => pen.deleteSel())),
        h(".poprow", act("zoomout", "Smaller", () => pen.zoomPicture(1 / 1.15)), act("zoomin", "Larger", () => pen.zoomPicture(1.15)), act("swap", "Another picture", () => this.#boxMenu({ page: pen.sel.page, i: o.bx })), act("check", "Done", () => pen.select(null))));
      this.popAt = () => { const s = pen.box?.style; return s ? [parseFloat(s.left), parseFloat(s.top), parseFloat(s.left) + parseFloat(s.width), parseFloat(s.top) + parseFloat(s.height)] : null; };
      this.#grabs(null);
    } else if (pen.sel) {
      const objs = pen.sel.ids.map(i => this.model.get(i)), hl = objs.every(o => o.k === "hl" || (o.k === "mark" && o.m === "hl"));
      fill(pop, ...(objs.some(o => o.c) ? [...sw(hl ? kit.marks : kit.pens, c => pen.recolor(c)), h("i.sep")] : []), act("duplicate", "Duplicate", () => pen.duplicate()), act("copy", "Copy", () => this.#copied()), act("cut", "Cut", () => this.#copied(true)), act("trash", "Delete", () => pen.deleteSel()));
      this.popAt = () => { const s = pen.box?.style; return s ? [parseFloat(s.left), parseFloat(s.top), parseFloat(s.left) + parseFloat(s.width), parseFloat(s.top) + parseFloat(s.height)] : null; };
      this.#grabs(null);
    } else { this.popAt = null; this.#grabs(null); }
    pop.hidden = !this.popAt;
    pop.classList.toggle("rows", !!(pen.boxed || pen.picture) && !pen.textSel);
    this.#placePop();
  }
  #say = (name, label, run) => h("button.say", { type: "button", title: label, onpointerdown: e => e.preventDefault(), onclick: run }, icon(name, 20), h("span", label)); // a button of the small bar, with its name
  #copied(cut) {
    const { pen } = this;
    if (cut ? !pen.cutSel() : !pen.sel || pen.copySel()) return;
    toast(cut ? "Cut. Paste it on any page, in a picture box or in another PDF." : "Copied. Paste it on any page, in a picture box or in another PDF.");
    this.#bars();
  }
  #pictureMenu(o) { // a picture that lies freely on the page, or is merged with it
    const { pen, pop, model } = this, { page } = pen.sel, act = (name, label, run) => btn(name, label, run, { onpointerdown: e => e.preventDefault() }), say = this.#say;
    if (o.fx) fill(pop, h(".poprow", say("unlock", "Release it from the page", () => pen.release(page, [o.id])), act("trash", "Remove", () => pen.deleteSel())), !isDark(page.pc) && h(".poprow.left", this.#check("The page shows through", !!o.bl, v => model.update(o.id, { bl: v ? "m" : undefined }))));
    else fill(pop, h(".poprow", say("crop", "Crop", () => pen.startCrop()), say("whole", "Fit to page", () => pen.growPicture()), say("merge", "Merge with page", () => { const id = pen.merge(); this.mergedNote?.close(); this.mergedNote = this.say("Merged with the page. To change it, tap it with the lasso.", { action: "Undo", run: () => pen.release(page, [id]) }); })),
      h(".poprow", act("rotate", "Rotate", () => pen.turnFree()), act("imagepage", "Make it the next page", () => this.#ownPage()), act("duplicate", "Duplicate", () => pen.duplicate()), act("copy", "Copy", () => this.#copied()), act("cut", "Cut", () => this.#copied(true)), act("trash", "Delete", () => pen.deleteSel()), act("check", "Done", () => pen.select(null))));
    this.popAt = () => { const s = pen.box?.style; return s ? [parseFloat(s.left), parseFloat(s.top), parseFloat(s.left) + parseFloat(s.width), parseFloat(s.top) + parseFloat(s.height)] : null; };
    this.#grabs(null);
  }
  #ownPage() {
    const { model, view, pen } = this, i = pen.ownPage(), { rev } = model;
    view.goTo(i, { smooth: true });
    this.addedNote?.close();
    this.addedNote = this.say(`Page ${i + 1} added`, { action: "Undo", run: () => { if (model.rev === rev) model.undo(); else toast("The page has changed since. Use Undo in the toolbar."); } });
  }
  #placePop() {
    if (!this.popAt || this.pop.hidden) return;
    const b = this.popAt();
    if (!b) return;
    const sc = this.view.scroll, w = this.pop.offsetWidth, ht = this.pop.offsetHeight, top = b[1] - sc.scrollTop, bottom = b[3] - sc.scrollTop;
    this.pop.style.visibility = bottom < 0 || top > sc.clientHeight ? "hidden" : ""; // scrolled away
    this.pop.style.left = `${clamp((b[0] + b[2]) / 2 - sc.scrollLeft - w / 2, 8, sc.clientWidth - w - 8)}px`;
    this.pop.style.top = `${top - ht - 14 > 6 ? top - ht - 14 : clamp(bottom + 16, 6, sc.clientHeight - ht - 8)}px`;
    if (this.pen.textSel) this.#grabs(this.pen.textSel);
  }
  #grabs(t) { // the two handles of a text selection
    this.ends ||= [0, 1].map(end => h("i.grab", { onpointerdown: e => {
      e.preventDefault(); e.stopPropagation();
      const el = e.currentTarget, off = 18, mv = m => { this.pen.extendText(end, m.clientX, m.clientY - off); this.#popup(); }, up = () => { el.removeEventListener("pointermove", mv); el.removeEventListener("pointerup", up); };
      el.setPointerCapture(e.pointerId); el.addEventListener("pointermove", mv); el.addEventListener("pointerup", up);
    } }));
    if (!t || this.pen.byMouse) { this.ends.forEach(x => x.remove()); return; }
    const q0 = t.quads[0], q1 = t.quads.at(-1), pts = [this.view.toSheet(t.page, q0[6], q0[7]), this.view.toSheet(t.page, q1[4], q1[5])];
    this.ends.forEach((x, i) => { x.style.left = `${pts[i][0]}px`; x.style.top = `${pts[i][1]}px`; if (!x.isConnected) this.view.sheet.append(x); });
  }
  #objectMenu({ page, o }) {
    const { pen, pop } = this, act = (name, label, run) => btn(name, label, () => { this.#hidePop(); run(); });
    if (o.k === "text") { pen.setTool("lasso"); pen.select({ page, ids: [o.id] }); return; }
    fill(pop, ...(o.m === "hl" || (o.k === "hl" && o.w > 3) ? kit.marks : kit.pens).map(c => h("button.dot", { type: "button", "aria-label": `Colour ${c}`, style: { "--c": inkOn(page, c) }, onclick: () => { this.#hidePop(); this.model.apply(pen.kin(o).map(x => ({ id: x.id, to: { ...x, c: inkOn(page, c) } }))); } })), h("i.sep"), o.t && act("copy", "Copy text", () => this.#copy(o.t)), act("trash", "Remove", () => this.model.remove(...pen.kin(o).map(x => x.id))));
    this.popAt = () => this.view.boxOnSheet(page, bounds(o));
    pop.hidden = false;
    this.#placePop();
    const away = e => { if (pop.contains(e.target)) return; this.#hidePop(); };
    setTimeout(() => this.stage.addEventListener("pointerdown", away, { once: true }));
  }
  #hidePop() { this.pop.hidden = true; this.popAt = null; }
  async #copy(text) { try { await navigator.clipboard.writeText(text); toast("Copied"); } catch { toast("Copying is blocked by the browser.", { kind: "bad" }); } }

  async #follow(l) {
    if (l.url) { if (/^(https?|mailto):/i.test(l.url)) window.open(l.url, "_blank", "noopener"); return; }
    if (l.dest) return this.dest(l.dest);
    const i = this.view.current;
    if (l.action === "NextPage") this.view.goTo(i + 1); else if (l.action === "PrevPage") this.view.goTo(i - 1); else if (l.action === "FirstPage") this.view.goTo(0); else if (l.action === "LastPage") this.view.goTo(1e9);
  }
  async dest(d) {
    try {
      const at = await this.pdf.place(d), i = at ? this.view.pages.findIndex(p => p.src === at.src) : -1;
      if (i >= 0) this.view.goTo(i, { y: at.y, smooth: true });
    } catch (e) { console.warn("link", e); }
  }

  // ---------- pages ----------
  #pageNo() {
    const i = this.view.current, n = this.view.pages.length, [a, b] = this.view.seen;
    this.pageNo.textContent = `${b > a ? `${a + 1}–${b + 1}` : i + 1} / ${n}`;
    this.side.querySelector(".thumb.on")?.classList.remove("on");
    this.side.querySelector(`.thumb[data-i="${i}"]`)?.classList.add("on");
  }
  async #goto() {
    const v = await askText("Go to page", { type: "number", value: String(this.view.current + 1), label: `1 to ${this.view.pages.length}`, yes: "Go" });
    if (v) this.view.goTo(clamp(parseInt(v, 10) - 1 || 0, 0, this.view.pages.length - 1));
  }
  addPage(paper, at = this.view.current, write = true) { // after page `at` (-1: before the first). paper: a template, or { tpl, pc, w, h }
    const { tpl, pc, w, h: ht } = typeof paper === "string" ? { tpl: paper } : paper, { pages } = this.view, p = pages[Math.max(0, at)], key = `n${uid(8)}`, wd = w || Math.round(p.dw), high = ht || Math.round(p.dh), text = tpl === "doc" ? newFlow(wd, high) : null;
    this.model.apply([...(text ? [{ id: text.id, to: text }] : []), { id: `pg:${key}`, to: { k: "pg", p: key, tpl, ...(pc && { pc }), ...(text && { fl: text.id }), wd, ht: high, pos: posAfter(pages, at) } }]);
    this.view.goTo(at + 1, { smooth: true });
    if (text) { if (write && !isTouch) this.pen.editFlow(this.view.pages[at + 1]); return key; }
    if (write && this.pen.reads) this.pen.setTool("pen");
    return key;
  }
  async #askPaper(at) {
    const got = await this.#choose(at, { title: "Add a page", where: "after", pictures: true });
    if (!got) return;
    if (got.files) return this.picturePages(got.files, at, got.where);
    const to = got.where === "before" ? at - 1 : got.where === "end" ? this.view.pages.length - 1 : at, { pages } = this.view, same = got.tpl === "doc" && pages[to]?.fl;
    if (same && pagesOf(this.view, same).at(-1) === pages[to]) return this.#longer(same, to + 2);
    this.addPage(got, to, !hasBoxes(got.tpl));
  }
  async #askRepaper(at) { const got = await this.#choose(at, { title: "Change the paper", shape: false }); if (got) this.#repaper(at, got); }
  #repaper(at, { tpl, pc }) { // pictures move to the new boxes, text beside them to its new place. Without such a place they stay where they are
    const p = this.view.pages[at], id = `pg:${p.key}`, now = this.view.boxes({ ...p, tpl }), was = this.view.notes(p), after = this.view.notes({ ...p, tpl }), old = this.view.boxes(p).length, beside = old === now.length ? after : after.slice(0, Math.min(old, now.length)), first = p.key[0] === "b", text = tpl === "doc" ? newFlow(Math.round(p.dw), Math.round(p.dh)) : null; // first: a page of the notebook as it was made
    const inked = o => ({ ...o, ...(o.c && { c: inkOn(o.bg ? null : { pc }, o.c) }), ...(o.f && { f: inkOn({ pc }, o.f) }) }); // dark ink becomes light on dark paper, and dark again on white
    // Where the text beside and below the pictures goes. From a paper with both to one with text only below them: what is below stays there, and what was beside a picture takes its place when that is free
    const typed = new Set(this.model.onPage(p.key).map(o => o.tx).filter(n => n !== undefined)), fewer = was.length === 2 * old && after.length === old && old === now.length, goes = n => (!fewer ? n : n >= old ? n - old : typed.has(n + old) ? -1 : n);
    const spot = n => n && JSON.stringify([n.rect, n.step]), moves = o => o.bx !== undefined || (o.tx !== undefined && (goes(o.tx) !== o.tx || spot(beside[o.tx]) !== spot(was[o.tx])));
    this.pen.select(null);
    this.model.apply([...(text ? [{ id: text.id, to: text }] : []), { id, to: { k: "pg", p: p.key, ...this.model.get(id), ...(text && { fl: text.id }), ...(first ? { np: tpl, wd: Math.round(p.w), ht: Math.round(p.h) } : { tpl }), pc: pc || undefined } }, ...this.model.onPage(p.key).filter(o => !moves(o)).map(o => [o, inked(o)]).filter(([o, n]) => n.c !== o.c || n.f !== o.f).map(([o, n]) => ({ id: o.id, to: n })), ...this.model.onPage(p.key).filter(moves).map(o => {
      const { bx, tx, ...free } = o, b = now[bx], to = tx === undefined ? undefined : goes(tx);
      if (beside[to]) return { id: o.id, to: inked(settle({ ...o, tx: to }, placeFor(beside[to], o.r))) };
      if (!b) return { id: o.id, to: inked(free) };
      const f = frameOf(b.rect, o.r), fit = whole(tpl) ? "all" : o.fit || "all";
      return { id: o.id, to: { ...o, ...f, fit, cr: fitIn(f.wd, f.ht, o.ar, fit) } };
    })]);
  }
  // The cover: added in front of the first page, or the first page looks different
  async #askCover() {
    const { view, model, pen } = this, p = view.pages[0], tpl = p.tpl || p.pp, now = isCover(tpl) ? { cover: tpl, dye: p.pc } : null, old = now && titleOf(model, p.key), size = [Math.round(p.dw), Math.round(p.dh)];
    pen.endText();
    const got = await askCover({ now, title: old ? old.t.replace(/\s+/g, " ").trim() : cleanName(this.doc.name), size });
    if (!got || this.closed) return;
    if (!got.cover) { if (now) this.deletePage(0); return; }
    const key = now ? p.key : `n${uid(8)}`, box = got.title ? await titleBox(got.title, key, got, ...size) : null, id = old?.id || uid(), rev = model.rev;
    if (this.closed) return;
    const pg = { k: "pg", p: key, ...model.get(`pg:${key}`), pc: got.dye, ...(!now ? { tpl: got.cover, wd: size[0], ht: size[1], pos: posAfter(view.pages, -1) } : key[0] === "b" ? { np: got.cover, wd: Math.round(p.w), ht: Math.round(p.h) } : { tpl: got.cover }) };
    model.apply([{ id: `pg:${key}`, to: pg }, ...(box ? [{ id, to: { ...box, z: old?.z || Date.now() } }] : old ? [{ id, to: null }] : [])]);
    view.goTo(0, { smooth: true });
    if (!now) this.say("Cover added", { action: "Undo", run: () => { if (model.rev === rev + 1) model.undo(); else this.deletePage(0); } });
  }
  turnPage(at = this.view.current) {
    const p = this.view.pages[at], { fitted } = this.view;
    if (p.fl) return this.pageSetup(at);
    if (p.src < 0) return toast("Note pages cannot be turned.");
    this.model.put(`pg:${p.key}`, "pg", { p: p.key, rot: (p.turn + 90) % 360 });
    if (fitted) this.view.fit(fitted);
  }
  deletePage(at = this.view.current) {
    const { pages } = this.view, p = pages[at];
    if (pages.length < 2) return toast("A PDF needs at least one page.");
    if (p.fl) return this.#deleteTyped(at);
    const id = `pg:${p.key}`, before = this.model.get(id);
    if (p.key[0] === "n") this.model.remove(id); else this.model.put(id, "pg", { p: p.key, del: 1 });
    this.say(`Page ${at + 1} removed`, { action: "Undo", run: () => this.model.apply([{ id, to: before }]) });
  }
  async #deleteTyped(at) { // a page with typed text goes together with what stands on it
    const { model, view, pen } = this, p = view.pages[at], all = pagesOf(view, p.fl), i = all.indexOf(p), flow = model.get(p.fl), id = `pg:${p.key}`, ft = model.get(`ft:${p.key}`);
    pen.endText();
    const gone = [{ id, to: p.key[0] === "n" ? null : { ...model.get(id), p: p.key, del: 1 } }, ...(ft ? [{ id: ft.id, to: null }] : [])];
    if (all.length < 2) model.apply([...gone, { id: p.fl, to: null }]);
    else { const a = lettersBefore(model, all, i); await pen.reflow({ ...flow, b: without(flow.b, a, a + (ft?.n || 0)) }, { changes: gone, pages: all.filter(q => q !== p) }); }
    const rev = model.rev;
    this.say(`Page ${at + 1} removed`, { action: "Undo", run: () => { if (model.rev === rev) model.undo(); else toast("The text has changed since. Use Undo in the toolbar."); } });
  }
  // Paper, margins and spacing of a typed text: for all its pages
  async pageSetup(at = this.view.current) {
    const { model, view, pen } = this, id = view.pages[at]?.fl;
    if (!id) return;
    pen.editor?.commit?.();
    const flow = model.get(id), got = await askSetup({ pg: flow.pg, sp: flow.sp || 1, gap: flow.gap ?? 0.45, num: flow.num, pc: view.pages[at].pc || "" });
    if (!got || this.closed || !model.get(id)) return;
    pen.editor?.commit?.();
    const { pc, ...set } = got, next = { ...model.get(id), ...set }, { w, h: ht } = set.pg, all = pagesOf(view, id), changes = all.filter(p => p.w !== w || p.h !== ht || (p.pc || "") !== pc).map(p => ({ id: `pg:${p.key}`, to: { ...model.get(`pg:${p.key}`), k: "pg", p: p.key, ...(p.key[0] === "b" ? { np: "doc" } : { tpl: "doc" }), wd: w, ht, pc: pc || undefined } }));
    settings.set("doc", { pg: next.pg, ff: next.ff, fs: next.fs, sp: next.sp, gap: next.gap, num: next.num });
    await pen.reflow(next, { changes, pages: all.map(p => ({ ...p, pc, fresh: true })) });
    if (!this.closed && !pen.editor) view.fit();
  }
  mark(at = this.view.current, quiet) { // quiet: the sign on the page shows it
    const p = this.view.pages[at], id = `bm:${p.key}`, on = !this.model.get(id);
    if (on) this.model.put(id, "bm", { p: p.key, t: "" }); else this.model.remove(id);
    if (!quiet) toast(on ? `Page ${at + 1} bookmarked` : "Bookmark removed");
  }
  #pageItems(at) {
    const p = this.view.pages[at], merged = this.model.onPage(p.key).filter(o => o.fx), this_ = this.view.up > 1 ? `page ${at + 1}` : "this page"; // several on the screen: say which one
    return [
      { icon: "pageadd", label: this.view.up > 1 ? `Add a page after ${at + 1}` : "Add a page", hint: "Ruled, dotted, planners, pictures", run: () => this.#askPaper(at) },
      { icon: "imagepage", label: this.view.up > 1 ? `Add pictures as pages after ${at + 1}` : "Add pictures as pages", hint: "Every picture becomes a page", run: () => this.picturePages(chooseFiles({ accept: "image/*", multiple: true }), at) },
      p.fl && { icon: "page", label: "Page setup", hint: "Paper, margins, line spacing", run: () => this.pageSetup(at) },
      !p.fl && (p.src < 0 || (p.pp && !p.turn)) && { icon: "note", label: this.view.up > 1 ? `Change the paper of page ${at + 1}` : "Change the paper", run: () => this.#askRepaper(at) },
      at === 0 && { icon: "book", label: isCover(p.tpl || p.pp) ? "Change the cover" : "Add a cover", hint: "Design, colour and title", run: () => this.#askCover() },
      merged.length > 0 && { icon: "unlock", label: merged.length === 1 ? "Release the merged picture" : `Release ${merged.length} merged pictures`, hint: "Then they can be moved again", run: () => { this.view.goTo(at); this.pen.release(this.view.pages[at], merged.map(o => o.id)); } },
      { icon: "bookmark", label: this.model.get(`bm:${p.key}`) ? "Remove bookmark" : `Bookmark ${this_}`, run: () => this.mark(at) },
      !p.fl && { icon: "rotate", label: `Turn ${this_}`, off: p.src < 0, run: () => this.turnPage(at) },
      { icon: "trash", label: `Remove ${this_}`, danger: true, run: () => this.deletePage(at) },
    ];
  }

  #more(a) {
    const d = this.doc, { view } = this; // two PDFs side by side can be shown in different ways
    menu(a, [
      !document.querySelector(".strip .lately")?.offsetWidth && { icon: "clock", label: "Recently used", hint: "The last 20 PDFs you opened", run: () => this.tabs.library("recent") }, // a phone with one open PDF has no row of tabs
      ...this.#pageItems(this.view.current), "-",
      { icon: "list", label: "Contents", hint: "Made from the headings when the PDF has none", run: () => this.panel("outline") },
      { icon: "ocr", label: "Recognize text (OCR)", hint: "Makes scans searchable, Thai and English", run: () => this.ocr() },
      { icon: "tag", label: "Tags", hint: tags.of(d).map(t => t.name).join(", ") || undefined, run: () => { this.pen.endText(); tagPdfs([d]); } },
      { icon: "share", label: "Share or save a copy", run: () => this.export() },
      d.local && !d.up ? { icon: "cloudup", label: "Upload to Google Drive", off: !auth.connected, run: () => this.tabs.shelf.upload([d]) } : { icon: "cloudup", label: "Update the PDF in Drive now", off: d.readOnly || !auth.connected, run: () => this.#publish() },
      { icon: "moon", label: "Dark pages", on: settings.night, run: async () => { await settings.set("night", !settings.night); for (const r of this.tabs.awake) r.root.classList.toggle("night", settings.night); } },
      isTouch && { icon: "finger", label: "Draw with finger", hint: this.pen.fingerDraws ? "Two fingers move the page" : "Your finger moves the page", on: this.pen.fingerDraws, run: () => this.#finger() },
      { icon: view.flow === "x" ? "sideways" : "updown", label: "Scroll", hint: view.flow === "x" ? "Sideways, page by page" : "Up and down", items: this.#flowItems() },
      { icon: `up${view.up}`, label: "View", hint: `${UPS.find(x => x[0] === view.up)?.[1]}, ${view.flow === "y" ? "fit to width" : FITS.find(x => x[0] === view.fits)[2].toLowerCase()}`, items: this.#viewItems() },
      view.flow === "y" && (view.up === 1 ? this.#wideItem() : { icon: "fit", label: "Fit whole pages", run: () => view.fitSoft() }),
      canPair() && (this.tabs.pair ? { icon: "whole", label: "Only this PDF", hint: "The other one keeps its tab", run: () => this.tabs.single(d.id) } : { icon: "split", label: "Two PDFs side by side", run: () => this.tabs.beside(a) }),
      { icon: "info", label: "Properties", hint: "Dates, size, pages and more", run: () => { this.pen.endText(); showProps(d, this.pdf); } },
      lock.set && { icon: "lock", label: "Lock InkShelf", run: () => lock.now() },
    ]);
  }
  // Up and down: pages as wide as the screen, kept for all PDFs. Chosen again, they go back to the usual size where that is another one
  #wideItem() {
    const { view } = this, on = !(view.isWide && view.widens);
    return { icon: "fit", label: "Fit to width", hint: "The page is as wide as the screen", on: view.isWide, run: () => { if (view.up === 1) { view.full = on; settings.set("wide", on); } view.fitSoft(on ? "wide" : "fit"); } };
  }
  #viewItems() {
    if (this.view.flow === "x") return [...this.#upItems(), "-", ...FITS.map(([v, ic, label, hint]) => ({ icon: ic, label: v === "page" && this.view.up > 1 ? "Whole pages" : label, hint, on: this.view.fits === v, run: () => { settings.set("fits", v); this.view.setFits(v); } }))];
    return [...this.#upItems(), ...(this.view.flow === "y" ? ["-", this.#wideItem(),
      { icon: "lock", label: "Lock at page width", hint: "Zooming stops there first", on: settings.stopWide, run: () => { const on = !settings.stopWide; settings.set("stopWide", on); this.view.lock = on; toast(on ? "Zooming stops at page width. Zoom further to go on." : "Zooming no longer stops at page width."); } }] : [])];
  }
  #upItems() { return UPS.map(([n, label, hint]) => ({ icon: `up${n}`, label, hint, on: this.view.up === n, run: () => { settings.set("up", n); this.view.setFlow(this.view.flow, n); this.#pageNo(); this.#upBtn(); } })); }
  #flowItems() { return [["y", "updown", "Up and down", "One long sheet"], ["x", "sideways", "Sideways", "Page by page"]].map(([v, ic, label, hint]) => ({ icon: ic, label, hint, on: this.view.flow === v, run: () => { settings.set("flow", v); this.view.setFlow(v); this.pen.mode(); this.#upBtn(); } })); }
  #upBtn() { // the two buttons show how it is now
    for (const [b, ic] of [[this.viewBtn, `up${this.view.up}`], [this.flowBtn, this.view.flow === "x" ? "sideways" : "updown"]]) if (b.dataset.now !== ic) { b.dataset.now = ic; b.replaceChildren(icon(ic)); }
  }

  // ---------- side panel ----------
  #tocSoon = debounce(() => { if (!this.side.hidden && this.tab === "outline" && !this.closed) this.contents.refresh(); }, 400);
  #panelSoon = debounce(() => { if (this.side.hidden || this.closed) return; if (this.tab === "pages" || this.tab === "inked") this.#thumbs(); else this.panel(this.tab); }, 500);
  panel(tab) {
    if (!tab && !this.side.hidden) { this.#many(false); this.side.hidden = true; this.panelBtn.classList.remove("on"); return; }
    const keep = !this.side.hidden && tab === this.tab ? this.list?.scrollTop : 0; // the same list, drawn again
    this.tab = tab ||= this.tab || "pages";
    this.side.hidden = false;
    this.panelBtn.classList.add("on");
    const tabs = [["pages", "Pages"], ["outline", "Contents"], ["marks", "Bookmarks"], ["inked", "Annotated"]];
    this.list = h(".slist");
    fill(this.side, h("nav.stabs", { role: "tablist" }, tabs.map(([k, l]) => h(`button${k === tab ? ".on" : ""}`, { type: "button", role: "tab", "aria-selected": k === tab, onclick: () => this.panel(k) }, l)), btn("close", "Close", () => (this.large ? this.#many(false) : this.panel()))), (tab === "pages" || tab === "inked") && this.#overview(), this.list);
    if (tab !== "pages" && tab !== "inked") this.#many(false);
    const go = i => { this.view.goTo(i); if (this.host.clientWidth < 760) this.panel(); };
    if (tab === "pages" || tab === "inked") this.#thumbs(true);
    if (tab === "outline") this.contents.show(this.list, keep);
    if (tab === "marks") {
      const items = this.view.pages.map((p, i) => [p, i]).filter(([p]) => this.model.get(`bm:${p.key}`));
      fill(this.list, ...items.map(([, i]) => h("button.row", { type: "button", onclick: () => go(i) }, icon("bookmark", 18), h("span", `Page ${i + 1}`))), !items.length && h("p.empty", "No bookmarks yet. Tap the bookmark on a page in the tab Pages."));
    }
  }
  // Highlighted text and typed notes, in the order of the pages: [object, page]
  #quotes() {
    const at = ([o]) => (o.k === "text" ? o.y : o.q[0][1]);
    return this.view.pages.flatMap((p, i) => this.model.onPage(p.key).filter(o => (o.k === "mark" && o.t) || (o.k === "text" && !o.fl && o.t)).map(o => [o, i])).sort((a, b) => a[1] - b[1] || at(a) - at(b));
  }
  #quotesText(rows) {
    let out = `${cleanName(this.doc.name)}\n`, page = -1;
    for (const [o, i] of rows) { if (i !== page) { out += `\nPage ${i + 1}\n`; page = i; } out += `- ${o.t.replace(/\s*\n\s*/g, " ")}\n`; }
    return out;
  }
  // The pages as small pictures: all of them, or in the tab Annotated only those that somebody has written on, highlighted or added something to.
  // Afterwards only what has changed is exchanged, so the list stays where it is. fresh: the tab was just opened
  #thumbs(fresh) {
    const { view, model } = this, some = this.tab === "inked", cur = view.current, work = new Map(), cards = new Map();
    if (fresh) this.#gallery();
    if (some) for (const o of model.objs.values()) if (!o.gone && WORK[o.k] && !o.fx && (o.k !== "text" || o.t?.trim())) work.has(o.p) ? work.get(o.p).add(WORK[o.k]) : work.set(o.p, new Set([WORK[o.k]])); // not a picture that was made the page itself
    let before = null;
    view.pages.forEach((p, i) => {
      const signs = work.get(p.key), look = [p.src, p.dw, p.dh, p.rot, p.tpl, p.pp, p.pc].join();
      if (some && !signs) return;
      let c = this.#cards.get(p.key);
      if (c?.look !== look) { c = this.#card(p, look); this.watch.observe(c.el); } else if (this.#stale.has(p.key)) { c.drawn = false; this.watch.unobserve(c.el); this.watch.observe(c.el); } // drawn again as soon as it is in sight
      const { el } = c, now = some ? ["pen", "marker", "text", "image"].filter(k => signs.has(k)).join() : "";
      el.dataset.i = i;
      el.classList.toggle("on", i === cur);
      if (c.no.textContent !== `${i + 1}`) { c.no.textContent = i + 1; el.firstChild.setAttribute("aria-label", `Page ${i + 1}`); }
      if (c.now !== now) { c.now = now; fill(c.signs, now && now.split(",").map(k => icon(k, 15))); }
      if (el.parentNode !== this.grid || el.previousElementSibling !== before) before ? before.after(el) : this.grid.prepend(el);
      before = el;
      cards.set(p.key, c);
    });
    for (const [k, c] of this.#cards) if (cards.get(k) !== c) { this.watch.unobserve(c.el); c.el.remove(); }
    this.#cards = cards;
    this.#stale.clear();
    this.#bookmarks();
    this.nothing.hidden = cards.size > 0;
    if (fresh) this.list.querySelector(".on")?.scrollIntoView({ block: "center" });
    if (this.large) this.#seen();
  }
  // ----- many pages at once: the panel takes all the room. A tap goes to the page, and everything is as before -----
  #overview() {
    const sizes = h(".sizes", { role: "group", "aria-label": "Size of the pages" }, btn("minus", "Smaller, more pages at once", () => this.#larger(-1)), btn("plus", "Larger", () => this.#larger(1)));
    this.slide = h("input.pageslide", { type: "range", min: 1, max: 1, value: 1, "aria-label": "Move through the pages", oninput: () => { const el = this.grid.children[this.slide.value - 1]; if (el) { this.held = performance.now(); this.list.scrollTop = el.offsetTop - 8; this.#seen(el); } } });
    this.slideNo = h("output.slideno");
    this.manyBtn = h("button.plain.small.many", { type: "button", onclick: () => this.#many(!this.large) }, icon("many", 18), h("span"));
    this.side.classList.toggle("large", !!this.large);
    this.side.style.setProperty("--tw", `${[88, 138, 210][settings.thumbs] || 138}px`);
    const bar = h(".overbar", this.manyBtn, this.slide, this.slideNo, sizes);
    this.#manySays();
    let frame = 0;
    this.list.addEventListener("scroll", () => { if (this.large) frame ||= requestAnimationFrame(() => { frame = 0; if (performance.now() - (this.held || 0) > 250) this.#seen(); }); }, { passive: true });
    return bar;
  }
  #manySays() { const t = this.large ? "Fewer pages" : "Many pages at once"; this.manyBtn.title = t; this.manyBtn.lastChild.textContent = t; this.manyBtn.setAttribute("aria-pressed", String(!!this.large)); }
  #many(on) {
    if (!!this.large === on || !this.grid) return;
    const mid = this.#first(this.list.scrollTop + this.list.clientHeight / 3), at = on ? null : mid;
    this.large = on;
    this.side.classList.toggle("large", on);
    this.#manySays();
    this.side.style.setProperty("--tw", `${[88, 138, 210][settings.thumbs] || 138}px`);
    for (const c of this.#cards.values()) { c.drawn = false; this.watch.unobserve(c.el); this.watch.observe(c.el); } // in the new size
    (at || this.grid.querySelector(".on") || mid)?.scrollIntoView({ block: "center" });
    if (on) { this.#seen(); this.list.focus({ preventScroll: true }); }
  }
  async #larger(by) {
    const v = clamp((settings.thumbs ?? 1) + by, 0, 2);
    if (v === settings.thumbs) return;
    const el = this.#first(this.list.scrollTop + 8);
    await settings.set("thumbs", v);
    this.side.style.setProperty("--tw", `${[88, 138, 210][v]}px`);
    for (const c of this.#cards.values()) { c.drawn = false; this.watch.unobserve(c.el); this.watch.observe(c.el); }
    el?.scrollIntoView({ block: "start" });
    this.#seen();
  }
  #first(y) { // the first page that ends below this height of the list
    const all = this.grid.children;
    let a = 0, b = all.length - 1;
    while (a < b) { const m = (a + b) >> 1; if (all[m].offsetTop + all[m].offsetHeight > y) b = m; else a = m + 1; }
    return all[a];
  }
  #seen(el = this.#first(this.list.scrollTop + 8)) { // what the slider says
    const all = this.grid.children, n = all.length, last = this.#first(this.list.scrollTop + this.list.clientHeight - 20);
    this.slide.max = Math.max(1, n);
    if (!el) return;
    this.slide.value = [...all].indexOf(el) + 1;
    const a = +el.dataset.i + 1, b = Math.max(a, +(last?.dataset.i ?? 0) + 1);
    this.slideNo.textContent = a === b ? `${a} / ${this.view.pages.length}` : `${a}–${b} / ${this.view.pages.length}`;
  }
  #gallery() { // an empty one. Pictures are drawn one after the other, those in sight first. Of a long PDF only the last ones are kept: a tablet has little memory for them
    const queue = new Set(), near = new Set(), drawn = new Set(), most = isTouch ? 150 : 400;
    const keep = el => { drawn.delete(el); drawn.add(el); if (drawn.size > most) for (const x of drawn) { if (drawn.size <= most) break; if (near.has(x)) continue; drawn.delete(x); const c = this.#cards.get(x.dataset.key); if (c?.el === x) c.drawn = false; fill(x.firstChild); } };
    let busy = false;
    const next = async () => {
      if (busy || this.closed) return;
      const el = queue.values().next().value;
      if (!el) return;
      queue.delete(el);
      const c = this.#cards.get(el.dataset.key);
      if (c?.el !== el) return next(); // another one has taken its place
      busy = true;
      c.drawn = true;
      try { await this.#thumb(el, this.view.pages.find(p => p.key === el.dataset.key)); keep(el); }
      catch (e) { // its picture may still be on the way, or the page was just being drawn in another size: once more in a moment
        if (!this.closed) { c.drawn = false; c.tries = (c.tries || 0) + 1; if (c.tries < 5) setTimeout(() => { if (near.has(el) && !c.drawn) { queue.add(el); next(); } }, 300 * c.tries); else console.warn("a small page", e); }
      }
      busy = false;
      next();
    };
    this.watch?.disconnect();
    this.watch = new IntersectionObserver(es => { for (const { target: el, isIntersecting: on } of es) { if (on) near.add(el); else near.delete(el); on && !this.#cards.get(el.dataset.key)?.drawn ? queue.add(el) : queue.delete(el); } next(); }, { root: this.list, rootMargin: "300px" });
    this.#cards = new Map();
    this.#stale.clear();
    fill(this.list, (this.grid = h(".thumbs")), (this.nothing = h("p.empty", "Pages that you write on, highlight or add something to are shown here.")));
  }
  #card(p, look) {
    const at = () => this.view.pages.findIndex(q => q.key === p.key), no = h("span"), signs = h("span.signs"), sign = h("button.bmk", { type: "button", onclick: () => this.mark(at(), true) }, icon("bookmark", 22));
    return { look, no, signs, sign, now: "", el: h(".thumb", { dataset: { key: p.key } }, h("button.tp", { type: "button", style: { aspectRatio: `${p.dw} / ${p.dh}` }, onclick: () => { this.view.goTo(at()); if (this.host.clientWidth < 760) this.panel(); else this.#many(false); } }), sign, h("div", no, signs, btn("more", "Page options", e => menu(e.currentTarget, this.#pageItems(at()))))) };
  }
  #bookmarks() { // the sign on each page
    for (const [k, c] of this.#cards) {
      const on = !!this.model.get(`bm:${k}`), t = on ? "Remove the bookmark" : "Bookmark this page";
      if (c.sign.title === t) continue;
      c.sign.classList.toggle("on", on);
      c.sign.title = t;
      c.sign.setAttribute("aria-label", t);
      c.sign.setAttribute("aria-pressed", String(on));
    }
  }
  #inked(ids) { // something was written or taken away
    let signs = false;
    for (const id of ids) { const o = this.model.objs.get(id); if (o?.k === "bm" || id.startsWith("bm:")) signs = true; else if (o?.p) this.#stale.add(o.p); }
    if (signs && !this.side.hidden) this.#bookmarks();
  }
  async #thumb(el, p) {
    if (!p) return;
    const box = el.firstChild, w = Math.max(100, box.clientWidth) * Math.min(2, devicePixelRatio), k = w / p.dw, c = h("canvas");
    c.width = Math.round(p.dw * k); c.height = Math.round(p.dh * k);
    if (p.src >= 0) { const page = await this.pdf.page(p.src); await this.pdf.render(page, c, page.getViewport({ scale: k, rotation: p.rot })).promise; }
    if (p.src < 0) { const ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); }
    await this.#paintOn(c, p, k);
    fill(box, c);
  }

  // ---------- find in this PDF ----------
  find(q, from) {
    if (q === undefined && !this.finder.hidden) { this.finder.querySelector("input").select(); return; }
    this.finder.hidden = false;
    const input = h("input", { type: "search", placeholder: "Find in this PDF", "aria-label": "Find in this PDF", value: q || "", autocapitalize: "off", autocomplete: "off", spellcheck: false, oninput: debounce(() => this.#search(input.value), 260), onkeydown: e => { e.stopPropagation(); if (e.key === "Enter") { e.preventDefault(); this.#step(e.shiftKey ? -1 : 1); } if (e.key === "Escape") this.#endFind(); } });
    this.count = h("span.count", { "aria-live": "polite" });
    fill(this.finder, icon("search", 20), input, this.count, btn("up", "Previous", () => this.#step(-1)), btn("down", "Next", () => this.#step(1)), btn("close", "Close", () => this.#endFind()));
    if (q) this.#search(q, from); else input.focus();
  }
  #endFind() { this.view.scroll.focus({ preventScroll: true }); this.finder.hidden = true; this.found = null; this.view.setHits(new Map()); }
  async #search(q, from) {
    const run = (this.searching = {}), query = parseQuery(q || "");
    this.found = null;
    if (!query.terms.length) { this.count.textContent = ""; return this.view.setHits(new Map()); }
    this.count.textContent = "Searching";
    let t = this.text ||= await lib.text(this.doc);
    if (!t?.p || t.id !== this.doc.base.id) t = this.text = await readText(this.doc, this.pdf, this.stop.signal);
    if (run !== this.searching || !t) return;
    const list = [];
    this.view.pages.forEach((p, i) => {
      if (p.fl) { const o = this.model.get(`ft:${p.key}`); if (o) for (const hit of matches(o.t, query, { max: 500 })) list.push({ i, key: p.key, hit }); }
      else if (p.src >= 0) for (const hit of matches(t.p[p.src] || "", query, { folded: t.f?.[p.src], ocr: !!t.o?.[p.src], max: 500 })) list.push({ i, key: p.key, src: p.src, hit });
      for (const o of this.model.onPage(p.key)) if (o.k === "text" && !o.fl && matches(o.t, query).length) list.push({ i, key: p.key, o });
    });
    if (!list.length) { const none = (this.scans || []).length > this.pdf.count / 2; this.count.textContent = none ? "Not found. This is a scan: recognize its text first" : "Not found"; return this.view.setHits(new Map()); }
    this.found = { list, now: 0, t };
    const start = from ?? this.view.current;
    this.found.now = Math.max(0, list.findIndex(x => x.i >= start));
    await this.#show(true);
  }
  #step(d) { if (!this.found) return; const n = this.found.list.length; this.found.now = (this.found.now + d + n) % n; this.#show(true); }
  async #show(move) {
    const f = this.found, cur = f.list[f.now], map = new Map(), near = new Set(f.list.slice(Math.max(0, f.now - 60), f.now + 60).map(x => x.key));
    this.count.textContent = `${f.now + 1} of ${f.list.length}`;
    const quads = async x => {
      if (x.o) { const a = boxPoint(x.o, 0, 0), b = boxPoint(x.o, x.o.wd, 0), c = boxPoint(x.o, x.o.wd, boxHeight(x.o)), d = boxPoint(x.o, 0, boxHeight(x.o)); return [[...a, ...b, ...c, ...d]]; }
      const page = this.view.pages[x.i], g = await this.view.geo(page).catch(() => null);
      if (!g) return [];
      return g.quads(...x.hit);
    };
    for (const x of f.list) if (near.has(x.key)) { if (!map.has(x.key)) map.set(x.key, { quads: [], now: -1 }); const e = map.get(x.key); if (x === cur) e.now = e.quads.length; e.quads.push(await quads(x)); }
    if (this.found !== f) return;
    this.view.setHits(map);
    if (move) { const e = map.get(cur.key), q = e?.quads[e.now]?.[0], page = this.view.pages[cur.i], at = q && this.view.toDisplay(page, (q[0] + q[4]) / 2, q[1]); this.view.goTo(cur.i, at ? { x: at[0], y: Math.max(1, at[1]) } : {}); }
  }

  // ---------- OCR ----------
  async ocr({ then } = {}) { // then: what this is needed for
    const t = await lib.text(this.doc), { pages } = this.view, here = pages[this.view.current].src, n = this.pdf.count;
    const scans = Array.from({ length: n }, (_, i) => i).filter(i => needsOcr(t?.p?.[i]) && !t?.o?.[i]);
    const choice = { which: scans.length ? "scans" : n > 1 ? "page" : "all" };
    const radio = (name, list, now, set) => h("fieldset", h("legend", name), list.map(([v, label, hint, off]) => h("label.pick", h("input", { type: "radio", name, checked: v === now, disabled: off, onchange: () => set(v) }), h("span", label, hint && h("small", hint)))));
    const go = async () => { const list = choice.which === "scans" ? scans : choice.which === "page" ? [here] : Array.from({ length: n }, (_, i) => i); if (list.length && list[0] >= 0) this.#recognize(list, then); };
    dialog({
      title: "Recognize text",
      body: [
        radio("Pages", [["scans", `Pages without text (${scans.length})`, null, !scans.length], ...(n > 1 ? [["page", `Only page ${this.view.current + 1}`, null, here < 0]] : []), ["all", n > 1 ? `All ${n} pages` : "The page, whatever it has", "Replaces the text this PDF already has"]], choice.which, v => (choice.which = v)),
        radio("Language", [["tha+eng", "Thai and English"], ["eng", "English only", "Faster"]], settings.ocrLang, v => settings.set("ocrLang", v)),
        radio("Method", [["device", "On this device", "Works offline. Shows exactly where each word is"], ["drive", "Google Drive OCR", "Better for Thai. Sends page images to your own Drive, finds the page but not the exact spot", !auth.connected]], settings.ocrEngine === "drive" && auth.connected ? "drive" : "device", v => settings.set("ocrEngine", v)),
      ],
      actions: [{ label: "Cancel" }, { label: "Recognize", kind: "primary", run: go }],
    });
  }
  async #recognize(list, then) {
    this.scanNote?.close();
    const { recognize } = await import("./ocr.js"), stop = new AbortController(), bar = h("i"), text = h("span", `Reading page 1 of ${list.length}`);
    const box = h(".job", h("div", text, h(".bar", bar)), h("button.plain.small", { type: "button", onclick: () => stop.abort() }, "Stop"));
    this.stop.signal.addEventListener("abort", () => stop.abort());
    this.stage.parentNode.append(box);
    this.busy = true;
    const say = (t, opt) => toast(this.resting ? `${cleanName(this.doc.name)}: ${t}` : t, opt);
    try {
      const turn = src => this.view.pages.find(p => p.src === src)?.turn || 0;
      const n = await recognize(this.doc, this.pdf, list, { turn, signal: stop.signal, onProgress: (d, all) => { bar.style.width = `${(d / all) * 100}%`; text.textContent = d < all ? `Reading page ${d + 1} of ${all}` : "Finishing"; } });
      this.scans = (this.scans || []).filter(i => !list.includes(i));
      if (settings.ocrInPdf) await lib.save(this.doc, { edited: true });
      const t = await lib.text(this.doc), found = list.slice(0, n).filter(i => t?.p?.[i]?.trim()).length, more = found < n ? ` No text was found on ${n - found === 1 ? "1 page" : `${n - found} pages`}.` : "";
      say(!found && n ? (n === 1 ? "No text was found on this page." : `No text was found on these ${n} pages.`) : (stop.signal.aborted ? "Stopped. " : "") + (n === 1 && list.length === 1 ? "The text on this page is searchable now." : `${found} ${found === 1 ? "page is" : "pages are"} searchable now.${more}`));
      sync.kick();
      if (found && !this.closed) setTimeout(() => then?.());
    } catch (e) { console.warn(e); if (!this.closed) say(`Text recognition stopped: ${e.message || e}`, { kind: "bad", ms: 8000 }); } finally { box.remove(); this.busy = false; }
  }

  // ---------- out of the app ----------
  async export() {
    this.pen.endText();
    const plain = { v: false }, quotes = this.#quotes();
    dialog({
      title: "Share or save a copy",
      body: h("div", h("label.pick", h("input", { type: "radio", name: "what", checked: true, onchange: () => (plain.v = false) }), h("span", "With my annotations", h("small", "Every PDF program shows them"))), h("label.pick", h("input", { type: "radio", name: "what", onchange: () => (plain.v = true) }), h("span", "Original, without annotations")), quotes.length > 0 && h("button.linky", { type: "button", onclick: () => this.#copy(this.#quotesText(quotes)) }, icon("copy", 18), "Copy the text I highlighted and typed")),
      actions: [{ label: "Cancel" }, !isTouch && canShare() && { label: "Share", run: () => { exportDoc(this.doc, plain.v, "share"); } }, { label: isIOS ? "Share" : "Save", kind: "primary", run: () => { exportDoc(this.doc, plain.v); } }].filter(Boolean),
    });
  }

  // ---------- keyboard ----------
  #key(e) {
    if (e.target.closest?.("input,textarea,select,dialog,.menu") || document.querySelector("dialog[open]")) return;
    const mod = e.ctrlKey || e.metaKey, k = latin(e);
    if (e.target.closest?.(".editor") && !(mod && /^[sf]$/.test(k))) return; // somebody types
    const { pen, view } = this, sc = view.scroll;
    const did = () => { e.preventDefault(); e.stopPropagation(); };
    if (mod) {
      if (k === "z") { did(); this.#undo(e.shiftKey); } else if (k === "y") { did(); this.#undo(true); }
      else if (k === "f") { did(); this.find(); } else if (k === "s") { did(); this.doc.local ? this.export() : this.#publish(); }
      else if (k === "=" || k === "+") { did(); view.zoomBy(1.2); } else if (k === "-") { did(); view.zoomBy(1 / 1.2); } else if (k === "0") { did(); view.fitSoft(); }
      else if (k === "c" && (pen.textSel || pen.sel)) { did(); if (pen.textSel) this.#copy(pen.textSel.geo.slice(pen.textSel.a, pen.textSel.b)); else { pen.copySel(); toast("Copied"); } }
      else if (k === "x" && pen.sel) { did(); if (pen.cutSel()) toast("Cut"); }
      else if (k === "d" && pen.sel) { did(); pen.duplicate(); }
      return;
    }
    const tool = { v: "read", i: "cursor", p: "pen", h: "hl", f: "free", e: "erase", l: "lasso", s: "shape", m: "stamp", t: "text" }[k];
    if (tool && !e.altKey) { did(); pen.setTool(tool); }
    else if (e.key === "Escape") { did(); if (this.large) this.#many(false); else if (!this.finder.hidden) this.#endFind(); else if (pen.crop) pen.endCrop(false); else if (pen.sel || pen.textSel) { pen.select(null); pen.clearText(); } else if (!this.pop.hidden) this.#hidePop(); else if (pen.opts.tool !== "read") pen.setTool("read"); }
    else if (e.key === "Enter" && pen.crop) { did(); pen.endCrop(); }
    else if ((e.key === "Delete" || e.key === "Backspace") && pen.sel) { did(); if (!pen.picture?.fx) pen.deleteSel(); }
    else if (e.key === " ") { did(); pen.space = true; view.host.classList.add("hand"); }
    else if (view.flow === "x" && /^(PageDown|PageUp|ArrowDown|ArrowUp)$/.test(e.key)) { did(); const d = e.key.endsWith("Down") ? 1 : -1; if (!view.climb(d * (e.key[0] === "P" ? view.vh * 0.9 : 80))) view.turn(d, d < 0); } // inside a page that is higher than the screen first
    else if (e.key === "PageDown" || e.key === "ArrowRight") { did(); view.step(1); } else if (e.key === "PageUp" || e.key === "ArrowLeft") { did(); view.step(-1); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") { did(); sc.scrollBy(0, e.key === "ArrowDown" ? 80 : -80); }
    else if (e.key === "Home") { did(); view.goTo(0); } else if (e.key === "End") { did(); view.goTo(1e9); if (view.flow === "y") sc.scrollTop = 1e9; } // to the very end of the last page
  }
}

// Annotations of one page onto a canvas (covers and thumbnails)
async function paintPage(ctx, objs, picture) {
  for (const o of stacked(objs)) {
    if (o.k !== "text" && o.k !== "img") { drawOn(ctx, o); continue; }
    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.rotate((o.r || 0) * Math.PI / 180);
    if (o.k === "img") { const b = await picture(o.a).catch(() => null); if (b) { const bmp = await createImageBitmap(b); if (o.fx && o.bl) ctx.globalCompositeOperation = "multiply"; if (o.cr) { ctx.beginPath(); ctx.rect(0, 0, o.wd, o.ht); ctx.clip(); } ctx.drawImage(bmp, ...(o.cr || [0, 0, o.wd, o.ht])); bmp.close(); } }
    else if (o.rl) { await ready(o.st); if (o.bg) { ctx.fillStyle = o.bg; ctx.fillRect(0, 0, o.wd, boxHeight(o)); } canvasRich(ctx, o); }
    else { if (o.bg) { ctx.fillStyle = o.bg; ctx.fillRect(0, 0, o.wd, boxHeight(o)); } ctx.fillStyle = o.c; ctx.font = `${o.fs}px ${NOTE_FONT}`; (o.ln || [o.t]).forEach((l, i) => ctx.fillText(l, 0, o.fs * (BASE + i * LINE))); }
    ctx.restore();
  }
}

let shares;
export const canShare = () => { try { return (shares ??= !!navigator.canShare?.({ files: [new File(["%PDF-"], "a.pdf", { type: "application/pdf" })] })); } catch { return (shares = false); } }; // does the system's share window take PDFs?
// how: "share" opens the system's share window (AirDrop, Mail, other apps), "save" stores a file
export async function exportDoc(doc, plain, how = isTouch ? "share" : "save") {
  if (PREVIEW) return toast("Saving a copy works in your own copy of the app, not in this preview.");
  const t = toast("Preparing the PDF", { ms: 60000 });
  try {
    const src = plain && doc.has ? files.open(doc.base) : await sync.build(doc), file = await toFile(src, doc.name);
    t.close();
    if (how === "share" && navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === "AbortError") return; if (e.name === "NotAllowedError") { toast("The PDF is ready.", { action: "Share", ms: 20000, run: () => navigator.share({ files: [file] }).catch(() => {}) }); return; } } }
    if (self.showSaveFilePicker) {
      try { const f = await showSaveFilePicker({ suggestedName: doc.name, types: [{ description: "PDF", accept: { "application/pdf": [".pdf"] } }] }), w = await f.createWritable(); await w.write(file); await w.close(); toast("Saved"); return; } catch (e) { if (e.name === "AbortError") return; }
    }
    const url = URL.createObjectURL(file), a = h("a", { href: url, download: doc.name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { t.close(); toast(`The copy could not be made: ${e.message}`, { kind: "bad" }); }
}
