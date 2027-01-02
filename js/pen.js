// Everything the pencil, fingers and mouse do on the page.
import { Emitter, h, uid, clamp, isTouch, isIOS, isWebKit, meter, frameGap } from "./util.js";
import { db, settings } from "./db.js";
import { packed, unpacked } from "./files.js";
import { STAMPS, paint, bounds, union, hit, inLasso, moved, eraseAt, simplify, recognize, straight, stacked, frameOf, boxPoint, fitIn, fillMode } from "./objects.js?86";
import { heal, soften, Line } from "./stroke.js?86";
import { PENS, MARKERS, inkOn } from "./inks.js";
import { kit, PLAIN, tidy, alike } from "./kit.js";
import { posAfter, spotsAfter } from "./model.js";
import { whole } from "./paper.js";
import { Crop } from "./crop.js";
import { BoxEditor, finish, settle, placeFor, fontsOf } from "./textbox.js";
import { FlowEditor, pagesOf, layOut, dressPages, lettersBefore, placesFor, markIn } from "./flow.js";
import { FIRST } from "./type.js";
import { clean } from "./blocks.js";
import { icon } from "./ui.js";

const DEFAULT = {
  tool: "read",
  pen: { s: "ball", c: PENS[0], w: 1.4 },
  hl: { mode: "text", c: MARKERS[0], line: PENS[2] }, // along the text. mode: text | ul | st
  free: { s: "hand", c: MARKERS[0], w: 12 }, // anywhere. s: hand | line | box
  erase: { part: false, r: 9, only: false },
  shape: { s: "rect", c: PENS[2], w: 1.6, f: false },
  stamp: { s: "star", z: 28, star: "#F2A900", check: "#17803D", cross: "#D8343B" }, // z: how large. Each has a colour of its own
  text: { c: PENS[0], fs: 13, bg: "", ff: FIRST },
  colors: [], // of text, mixed by oneself. Those of the pens and highlighters are in kit.js
};
let clipboard = null, latest = false, wiped = false; // what was copied here. latest: since then nobody was in another app, so nothing newer can have been copied there. wiped: the clipboard of the device held no picture any more after it
addEventListener("blur", () => { latest = false; });
// Strokes near a box, without looking at every stroke on the page. A line that covers the page is kept aside.
export function near(list, cell = 64) {
  const g = new Map(), big = [];
  for (let i = 0; i < list.length; i++) {
    const b = list[i][1], x0 = Math.floor(b[0] / cell), x1 = Math.floor(b[2] / cell), y0 = Math.floor(b[1] / cell), y1 = Math.floor(b[3] / cell);
    if (!Number.isFinite(x0) || x1 - x0 > 48 || y1 - y0 > 48) { big.push(i); continue; }
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const k = x + ":" + y, a = g.get(k); if (a) a.push(i); else g.set(k, [i]); }
  }
  return box => {
    const x0 = Math.floor(box[0] / cell), x1 = Math.floor(box[2] / cell), y0 = Math.floor(box[1] / cell), y1 = Math.floor(box[3] / cell);
    const seen = new Set(big), out = big.map(i => list[i]);
    if (!Number.isFinite(x0)) return list;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const a = g.get(x + ":" + y); if (a) for (const i of a) if (!seen.has(i)) { seen.add(i); out.push(list[i]); } }
    return out;
  };
}
document.addEventListener("visibilitychange", () => { if (document.hidden) latest = false; });
// Shared by all open PDFs, two of them may be side by side: colours and widths, and that there is a pencil. Only the tool is each one's own
const common = structuredClone(DEFAULT);
// A tool only has colours that are in the pencil case. When its colour is gone, it takes the one that has the same place now
const USERS = { pens: () => [[common.pen, "c"], [common.shape, "c"], [common.hl, "line"]], marks: () => [[common.hl, "c"], [common.free, "c"]] };
function suit(kind, was = []) { const list = kit[kind]; for (const [o, k] of USERS[kind]()) if (!list.includes(o[k])) o[k] = list[clamp(was.indexOf(o[k]), 0, list.length - 1)]; }
kit.on("change", ({ kind, was }) => { if (USERS[kind]) suit(kind, was); });
let pencil = false, pencilAt = -1e9; // was one used on this device, and when did its tip last touch? Hovering does not count: the hand must still be able to move the page
export const palmed = () => performance.now() - pencilAt < 450; // the tip was just down: a tap now may be the hand, not a choice
// The line is painted in this turn, not on the next refresh: that wait is what makes it trail the pencil.
// On iPad the pencil reports far more often than the screen can show, and each paint has to finish before the next one starts.
// Painting once straight away, then at most once a frame, keeps the ink on the tip instead of a queue of pictures behind it.
function follow(draw) {
  let frame = 0, busy = false, wait = false, last = 0, timed = false;
  const stop = () => { if (timed) clearTimeout(frame); else cancelAnimationFrame(frame); frame = 0; };
  const run = () => { frame = 0; if (wait) { wait = false; soon(); } };
  const soon = () => {
    if (isIOS) {
      const now = performance.now(), gap = frameGap();
      if (busy || now - last < gap) { wait = true; if (!frame) { timed = true; frame = setTimeout(run, busy ? gap : Math.max(0, gap - (now - last))); } return; }
      last = now;
    }
    if (busy) { wait = true; if (!frame) { timed = false; frame = requestAnimationFrame(run); } return; }
    busy = true;
    try { draw(); } finally { busy = false; }
    if (wait && !frame) { wait = false; timed = isIOS; frame = isIOS ? setTimeout(run, frameGap()) : requestAnimationFrame(run); }
  };
  soon.cancel = () => { stop(); wait = false; };
  return soon;
}

export class Pen extends Emitter {
  sel = null;   // { page, ids }
  textSel = null; // { page, a, b, quads, geo }
  act = null;
  deaf = 0;
  #touches = 0;
  #fingers = new Set(); // what touches the glass right now, without the pencil
  #rests = new Set();   // those of them that are a hand resting on it, and only while the pencil is down
  #heldHand = new Set(); // a touch that began while the pencil was down: the browser will not scroll it, so this app does once the pencil lifts
  #pinched = false;
  #palm = new Set();
  #over = 0;
  #spin = { at: 0, last: 0, sum: 0, low: 0, turned: 0 }; // the mouse wheel, when it turns pages

  constructor(view, model) {
    super();
    Object.assign(this, { view, model, el: view.host, opts: { ...common, tool: DEFAULT.tool } });
    const on = (t, f, o) => this.el.addEventListener(t, f.bind(this), o);
    on("pointerdown", this.#down); on("pointermove", this.#move); on("pointerrawupdate", this.#move); on("pointerup", this.#up); on("pointercancel", this.#cancel); on("pointerleave", () => this.#nib(null));
    this.nib = h("i.nib");
    document.body.append(this.nib);
    for (const t of ["touchstart", "touchmove", "touchend", "touchcancel"]) on(t, this.#touch, { passive: false });
    on("wheel", this.#wheel, { passive: false });
    for (const t of ["gesturestart", "gesturechange", "gestureend"]) on(t, this.#gesture, { passive: false });
    on("contextmenu", e => { // the right mouse button: what can be put there
      if (e.target.closest?.(".editor")) return;
      e.preventDefault();
      const at = view.at(e.clientX, e.clientY);
      if ((e.pointerType || (isTouch ? "touch" : "mouse")) === "mouse" && at.inside && !this.editor && !this.crop && !e.target.closest?.(".sel,.slotbtn,.adder")) this.emit("held", { at, x: e.clientX, y: e.clientY });
    });
    on("dblclick", e => { if (this.reads && !e.target.closest(".sel,.editor")) this.#pickWord(e.clientX, e.clientY); });
    on("click", e => { if (e.detail === 3 && this.reads && !e.target.closest(".sel,.editor")) this.#pickWord(e.clientX, e.clientY, true); });
    view.on("layout", () => { this.#placeSel(); this.editor?.place(); this.crop?.place(); });
    view.on("ink", ids => {
      if (this.crop && ids.includes(this.crop.o.id)) this.model.get(this.crop.o.id) ? view.ghost([this.crop.o.id], true) : this.endCrop(false);
      if (this.sel && ids.some(i => this.sel.ids.includes(i))) { const ids2 = this.sel.ids.filter(i => this.model.get(i)); ids2.length ? this.#placeSel() : this.select(null); } });
    view.on("drawn", p => { if (this.reads || this.opts.tool === "hl") view.geo(p).then(g => { p.g = g; }, () => {}); });
    view.on("mount", p => { if (p.fl) view.geo(p).then(g => { p.g = g; }); });
    view.on("ink", ids => { for (const id of ids) if (id.startsWith("ft:")) { const p = view.pages.find(q => q.key === id.slice(3)); if (p) view.geo(p).then(g => { p.g = g; }); } });
  }
  get reads() { return this.opts.tool === "read" || this.opts.tool === "cursor"; } // the hand and the text cursor: they leave nothing on the page
  get penSeen() { return pencil; }
  set penSeen(v) { pencil = v; }
  refresh(kind) { if (kind === "text" && !this.editor) this.#fresh(); this.mode(); this.emit("opts"); } // something may have been changed on the other PDF beside this one, or on another device
  async load() {
    this.opts.tool = "read";
    const saved = await db.get("kv", "pen");
    if (saved?.hl?.mode === "free") { saved.free ??= { c: saved.hl.c, w: saved.hl.w }; saved.hl.mode = "text"; } // it was a mode of the other highlighter once
    if (saved) { for (const k in DEFAULT) if (saved[k] && typeof DEFAULT[k] === "object") { if (Array.isArray(DEFAULT[k])) common[k].splice(0, Infinity, ...saved[k]); else Object.assign(common[k], DEFAULT[k], saved[k]); } this.penSeen = !!saved.penSeen; }
    suit("pens");
    suit("marks");
    if (settings.glide === false) settings.set("glide", true); // an older build turned this off after one stroke, and then a hand could not move the page
    this.#fresh();
    this.mode();
  }
  save() { db.put("kv", "pen", { ...this.opts, penSeen: this.penSeen }); }
  set(key, props) { const o = this.opts[key]; if (Array.isArray(o)) o.splice(0, Infinity, ...props); else if (typeof o === "object") Object.assign(o, props); else this.opts[key] = props; this.mode(); this.save(); this.emit("opts"); }
  setTool(t) {
    if (this.editor || this.crop) this.endText();
    if (t !== this.opts.tool) { this.last = this.opts.tool; this.select(null); this.clearText(); if (t === "text") this.#fresh(); }
    this.opts.tool = t;
    if (t === "pen" || t === "free") this.view.wet.warm(); else this.view.wet.dry();
    this.mode();
    if (t === "hl" || this.reads) for (const p of this.view.pages) if (p.el && !p.g) this.view.geo(p).then(g => { p.g = g; }, () => {});
    this.save();
    this.emit("opts");
  }
  get fingerDraws() { return settings.finger === "both" || (settings.finger !== "off" && !this.penSeen); } // else it moves the page
  // An Apple Pencil (or another pen) is in use. Hovering over the page is enough to know that, but only the tip touching counts as writing: otherwise the hand can never move the page.
  #pencil(down) {
    if (down) pencilAt = performance.now();
    if (this.penSeen) return;
    this.penSeen = true;
    this.mode();
    this.save();
    this.emit("opts");
    this.emit("pencil");
  }
  // On an iPad the system itself scrolls under a finger, in a drawing tool as well as with the hand: nothing is smoother.
  // The pencil, and a hand that rests while the pencil is down, are kept from it in #touch. If a stroke is taken away all the same, #cancel puts the page back.
  get glides() { return isIOS && this.view.flow === "y" && settings.glide !== false && !["read", "text"].includes(this.opts.tool) && !this.fingerDraws; }
  mode() {
    const t = this.opts.tool, el = this.el;
    el.classList.toggle("reading", t === "read");
    el.classList.toggle("glide", this.glides);
    el.dataset.tool = t;
    const r = Math.round(this.opts.erase.r);
    el.style.setProperty("--cur", t === "erase" ? `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='${2 * r + 2}' height='${2 * r + 2}'><circle cx='${r + 1}' cy='${r + 1}' r='${r}' fill='rgba(255,255,255,.5)' stroke='#17233B'/></svg>`)}") ${r + 1} ${r + 1}, cell` : t === "text" || t === "cursor" || t === "hl" ? "text" : t === "read" ? "grab" : "crosshair");
  }
  // The mouse points at links
  #hover({ clientX: x, clientY: y }) {
    const { view } = this;
    if (!this.reads || !view.pages.length) return;
    this.#over ||= requestAnimationFrame(() => {
      this.#over = 0;
      if (this.act || !this.reads || view.closed || view.nap) return;
      const at = view.at(x, y), { page: p } = at;
      if (at.inside && p.src >= 0 && !p.links && !p.asked) { p.asked = true; this.#links(p).then(l => { p.links = l; }, () => {}); }
      this.el.style.setProperty("--cur", at.inside && this.#link(at) ? "pointer" : this.opts.tool === "cursor" ? "text" : "grab");
    });
  }
  #link({ page, x, y }) { return page.links?.find(({ box: [a, b, c, d] }) => x >= a - 2 && x <= c + 2 && y >= b - 2 && y <= d + 2); }

  // ---------- pointers ----------
  mute(ms) { this.deaf = performance.now() + ms; } // the second click of a double click on something that has just closed is not meant for the page
  #down(e) {
    if (e.target.closest?.(".sel,.editor,.grab") || !this.view.pages.length) return;
    const type = e.pointerType, now = performance.now();
    if (now < this.deaf) return e.preventDefault();
    this.byMouse = type === "mouse";
    if (type === "pen") {
      this.#nib(null);
      this.#pencil(true);
      this.#endTwo(false, true); // the palm landed first and looked like two fingers: that pinch is thrown away
      for (const id of this.#fingers) { this.#rests.add(id); this.#heldHand.add(id); } // already on the glass: a resting hand, until the pencil lifts
      this.view.pinchCancel();
    }
    if (type === "touch" && (this.#pinched || this.act?.pen)) { this.#palm.add(e.pointerId); return; } // a hand resting while the pencil is actually down
    if (this.act) { if (!(type === "pen" && !this.act.pen)) return; this.#abort(); } // the pencil always wins over a finger
    if (this.editor?.kind === "flow" && e.button === 0 && !e.target.closest?.(".adder") && this.view.at(e.clientX, e.clientY).page.fl === this.editor.id) { // beside the text: a tap puts the cursor there, a drag moves the pages
      const ed = this.editor;
      this.act = Object.assign(this.#pan(e, null, () => { this.hush = true; if (this.editor === ed) ed.tap(e.clientX, e.clientY); }), { id: e.pointerId, pen: type === "pen", finger: type === "touch", since: now, top: this.view.scroll.scrollTop, left: this.view.scroll.scrollLeft });
      try { this.el.setPointerCapture(e.pointerId); } catch {}
      return e.preventDefault();
    }
    if (this.editor) { this.endText(); e.preventDefault(); return; }
    let act = null;
    const slot = e.target.closest?.(".slotbtn"), here = this.view.at(e.clientX, e.clientY);
    if (here.inside) this.view.look(here.page);
    const { page } = here, fill = slot && (() => (slot.dataset.note ? this.editNote(page, +slot.dataset.note) : this.#openBox(page, +slot.dataset.i)));
    if (this.crop) act = e.button === 0 ? this.#pan(e, null, () => this.endCrop()) : null; // a tap beside the picture is "done", a drag moves the page
    else if (slot && (this.reads || this.opts.tool === "text" || (type === "touch" && !this.fingerDraws))) { if (e.button === 0) act = this.#pan(e, null, fill); }
    else if (e.target.closest?.(".adder")) { if (e.button === 0) act = this.#pan(e, null, () => this.emit("add")); } // a tap adds a page, a drag still moves the pages
    else if (e.button === 1 || (this.space && e.button === 0)) act = this.#pan(e);
    else if (e.button === 0 || e.button === 5) {
      const tool = e.button === 5 || e.buttons & 32 ? "erase" : this.opts.tool; // the eraser end of a Windows pen
      const had = this.sel || this.textSel;
      if (tool !== "pen") this.view.wet.dry();
      if (tool !== "read" && tool !== "text" && !(type === "touch" && !this.fingerDraws)) this.view.finish();
      if (had && tool !== "lasso") { this.select(null); this.clearText(); }
      if (tool === "read") act = this.#read(e, had);
      else if (type === "touch" && !this.fingerDraws) act = this.glides ? this.#read(e, had, tool === "cursor") : this.#pan(e, had);
      else if (tool === "cursor") act = this.#choose(e, had);
      else act = { pen: this.#ink, hl: this.#marker, free: this.#freely, erase: this.#erase, lasso: this.#lasso, shape: this.#shape, stamp: this.#stamp, text: this.#pan }[tool].call(this, e);
      if (slot && ["pen", "hl", "free", "shape"].includes(tool)) this.#orTap(act, e, fill);
      if (act && !["read", "cursor", "text"].includes(tool) && (type !== "touch" || this.fingerDraws)) { act.writes = true; this.view.pause(true); }
    }
    if (!act) return;
    Object.assign(act, { id: e.pointerId, pen: type === "pen", finger: type === "touch", since: now, top: this.view.scroll.scrollTop, left: this.view.scroll.scrollLeft });
    this.act = act;
    if (!act.native) { try { this.el.setPointerCapture(e.pointerId); } catch {} e.preventDefault(); }
  }
  // The button in an empty picture box, touched with a drawing tool: a short tap opens the box, everything else is written
  #orTap(act, e, tap) {
    const { move, up } = act, t = performance.now();
    let moved = false;
    act.move = (all, m) => { moved ||= Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > 5; move?.(all, m); };
    act.up = u => { if (moved || performance.now() - t > 500) return up?.(u); act.cancel?.(); this.view.clearLive(); tap(); };
  }
  #move(e) {
    if (e.pointerType === "pen") this.#pencil(e.buttons > 0);
    const a = this.act;
    if (!a && e.pointerType === "pen" && !e.buttons) this.#nib(e);
    else if (e.pointerType === "pen") this.#nib(null);
    else if (!a && e.pointerType === "mouse") this.#hover(e);
    if (!a || a.id !== e.pointerId) return;
    const news = this.#news(a, e);
    if (!news.length) return; // pointerrawupdate already painted these points. Doing it again is what makes the pencil trail on iPad
    a.move?.(news, e);
  }
  // The points since the last event. Safari on an iPad gives some of the pencil a second time, and not always in order: only newer ones count
  #news(a, e) {
    const all = e.getCoalescedEvents?.();
    if (!all?.length) return [e];
    const out = [...all].sort((p, q) => p.timeStamp - q.timeStamp).filter(({ timeStamp: t, clientX: x, clientY: y }) => {
      if (t < a.seen || (t === a.seen && x === a.sx && y === a.sy)) return false;
      Object.assign(a, { seen: t, sx: x, sy: y });
      return true;
    });
    const news = out.length || !(e.timeStamp > a.seen) ? out : [e];
    meter.on?.news(e, all, news);
    return news;
  }
  #up(e) {
    this.#palm.delete(e.pointerId);
    const a = this.act;
    if (!a || a.id !== e.pointerId) return;
    this.act = null;
    a.up?.(e);
    if (a.writes) this.view.pause(false);
    if (a.pen) this.#handFree();
  }
  #cancel(e) {
    this.#palm.delete(e.pointerId);
    const a = this.act;
    if (a?.id !== e.pointerId) return;
    if (a.pen && a.keep) {
      this.act = null;
      a.up(e);
      if (a.writes) this.view.pause(false);
      const sc = this.view.scroll;
      if (Math.abs(sc.scrollTop - a.top) > 2 || Math.abs(sc.scrollLeft - a.left) > 2) sc.scrollTo(a.left, a.top); // the system moved the page under the pencil: put it back where the stroke began
    } else this.#abort(); // the system interrupted the pencil: what was written stays when the stroke asked to be kept
    if (a.pen) this.#handFree();
  }
  #abort() { const a = this.act; this.act = null; a?.cancel?.(); this.view.clearLive(); if (a?.writes) this.view.pause(false); }
  #nib(e) {
    const el = this.nib;
    if (!el) return;
    if (!e) { el.classList.remove("on"); return; }
    el.classList.add("on");
    el.style.left = `${e.clientX}px`;
    el.style.top = `${e.clientY}px`;
  }
  #handFree() { this.#rests.clear(); this.#palm.clear(); } // the pencil is up: the hand still on the page may move it and pinch

  // A picture under the fingers may be exchanged for a sharper one, and its page may leave. The browser goes on telling that old
  // picture alone what the fingers do, so it passes this on. Otherwise zooming would stop halfway and stay stuck.
  #follow(q) { for (const t of LATER) q.addEventListener(t, this.#lost, { passive: false }); }
  #lost = e => {
    const q = e.currentTarget, trackpad = e.type.startsWith("gesture");
    if (!q.isConnected) trackpad ? this.#gesture(e) : this.#touch(e);
    if (trackpad ? e.type === "gestureend" : e.type !== "touchmove" && !e.targetTouches?.length) for (const t of LATER) q.removeEventListener(t, this.#lost);
  };
  // The side of a hand, and only while the pencil is down. A finger put down to move the page, however wide, is not this.
  #broad(x) { return !!this.act?.pen && this.penSeen && !this.fingerDraws && Math.max(x.radiusX || 0, x.radiusY || 0) > 36; }
  // A hand that was already down while the pencil wrote: the browser refused to scroll it, so drag it here once the pencil is up.
  #dragHand(e, t) {
    if (this.fingerDraws || this.act?.pen || this.two || ["read", "text", "cursor"].includes(this.opts.tool)) return false;
    if (this.act?.hand != null) {
      if (t.length !== 1) return false; // a second finger is a pinch, not this drag
      const x = t.find(q => q.identifier === this.act.hand);
      if (!x) return false;
      this.act.move(null, { clientX: x.clientX, clientY: x.clientY });
      return true;
    }
    if (this.act || e.type !== "touchmove" || t.length !== 1 || !this.#heldHand.has(t[0].identifier)) return false;
    const x = t[0], pan = this.#pan({ clientX: x.clientX, clientY: x.clientY, pointerType: "touch" }, null);
    this.act = Object.assign(pan, { hand: x.identifier, finger: true, since: performance.now(), top: this.view.scroll.scrollTop, left: this.view.scroll.scrollLeft });
    return true;
  }
  // Two fingers: zoom and move, in every tool
  #touch(e) {
    if (e.type === "touchstart") this.#follow(e.target);
    if (e.type === "touchstart") this.hush = false;
    else if (e.type === "touchend" && this.hush && e.cancelable) e.preventDefault(); // the tap opened a menu or began typing: no click may follow, it would end that again
    const all = [...e.touches].filter(x => x.touchType !== "stylus"), draws = !["read", "text", "cursor"].includes(this.opts.tool);
    const writes = this.act?.pen || [...e.changedTouches].some(x => x.touchType === "stylus");
    if (e.type === "touchstart" && draws && writes) for (const x of e.changedTouches) if (x.touchType !== "stylus") this.#heldHand.add(x.identifier);
    if (e.type === "touchstart") for (const x of e.changedTouches) if (draws && x.touchType !== "stylus" && this.#broad(x)) this.#rests.add(x.identifier);
    this.#fingers = new Set(all.map(x => x.identifier));
    for (const id of this.#rests) if (!this.#fingers.has(id)) this.#rests.delete(id);
    for (const id of this.#heldHand) if (!this.#fingers.has(id)) this.#heldHand.delete(id);
    if ((e.type === "touchend" || e.type === "touchcancel") && this.act?.hand != null && [...e.changedTouches].some(x => x.identifier === this.act.hand)) {
      const a = this.act;
      this.act = null;
      e.type === "touchend" ? a.up?.() : a.cancel?.();
    }
    const t = this.act?.pen ? all.filter(x => !this.#rests.has(x.identifier)) : all; // pencil up: the resting hand counts, so it can move and zoom
    if (draws && all.length && !t.length && this.act?.pen && e.type !== "touchend") { // only the hand, and the pencil is still down: nothing may move under it
      if (e.cancelable) e.preventDefault();
      if (this.act?.finger) this.#abort();
      this.#touches = 0;
      return;
    }
    this.#touches = t.length;
    const free = this.opts.tool === "read" || (this.glides && !writes); // a finger may scroll, in the hand and in a drawing tool, as soon as the pencil is up
    if (((e.type === "touchstart" && !free) || (e.type === "touchmove" && writes && this.glides)) && e.cancelable && !e.target.closest?.(".editor,.sel")) e.preventDefault();
    if (this.#zoomByTouch(e, t)) return;
    if (this.act?.holding && e.cancelable) e.preventDefault();
    if (this.#dragHand(e, t)) { if (e.cancelable) e.preventDefault(); return; }
    if (t.length === 1 && !this.act) this.#nativePull(e, t[0]);
    else if (this.pulling) this.#nativePull(e, null);
    if (t.length >= 2 && !this.act?.pen) { // two fingers zoom and move in every tool, also just after a stroke. A still hand does nothing, see #twoFingers
      if (e.cancelable) e.preventDefault();
      this.#twoFingers(t[0], t[1]);
    } else this.#endTwo(e.type === "touchend");
    if (t.length) return;
    this.#pinched = false;
    const a = this.act;
    if (a?.finger) setTimeout(() => { if (this.act === a) this.#abort(); }, 300); // all fingers are up, but nobody said so: do not wait for ever
  }
  // First they only move the page. It is zoomed as soon as they clearly spread or close: scrolling with two fingers never changes the size.
  #twoFingers(a, b) {
    const v = this.view, r = v.scroll.getBoundingClientRect(), X = (a.clientX + b.clientX) / 2, Y = (a.clientY + b.clientY) / 2, d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), id = `${a.identifier} ${b.identifier}`;
    if (this.two && this.two.id !== id) this.#endTwo(false); // a third finger, or another one stayed
    if (!this.two) { this.#abort(); this.#pinched = true; this.two = { id, X, Y, d, how: "", at: performance.now() }; return; }
    const two = this.two, spread = Math.abs(d - two.d), moved = Math.hypot(X - two.X, Y - two.Y);
    if (two.how !== "zoom" && spread > 4 && (two.how !== "move" || spread > moved * 0.7)) { // a pinch wins as soon as the fingers clearly spread, even if they also slide
      two.pan = null;
      Object.assign(two, { how: "zoom", d });
      v.pinchStart(X - r.left, Y - r.top);
    } else if (two.how === "zoom") v.pinchMove(X - r.left, Y - r.top, d / two.d);
    else if (two.how === "move") two.pan.move(null, { clientX: X, clientY: Y });
    else if (Math.hypot(X - two.X, Y - two.Y) > 6) { // a still hand changes nothing
      two.how = "move";
      two.pan = this.#pan({ clientX: two.X, clientY: two.Y, pointerType: "touch" }, null, () => {});
      two.pan.move(null, { clientX: X, clientY: Y });
    }
  }
  #endTwo(meant, drop) {
    const two = this.two;
    this.two = null;
    if (two && !two.how && meant && performance.now() - two.at < 280) this.emit("undo"); // two fingers, and they did not slide: undo, as in GoodNotes
    if (two?.how === "zoom") drop ? this.view.pinchCancel() : this.view.pinchEnd();
    if (two?.pan) meant ? two.pan.up() : two.pan.cancel();
  }
  // The browser is scrolling, reaches the end, and the finger goes on: that is a pull too
  #nativePull(e, t) {
    const v = this.view;
    if (e.type !== "touchmove" || !t) { if (this.pulling) { this.pulling = null; v.drop(0, 0, e.type === "touchend"); } return; }
    if (v.flow === "x" || !(this.opts.tool === "read" || this.glides)) return;
    if (!this.pulling) { if (v.atEnd) { this.pulling = { y: t.clientY }; v.grab(); } return; }
    if (!v.atEnd) { this.pulling = null; v.drop(0, 0, false); return; }
    v.drag(0, this.pulling.y - t.clientY);
    this.pulling.y = t.clientY;
  }
  // Pages side by side: the wheel turns pages, except where the page itself is larger than the screen
  #turnByWheel(e) {
    e.preventDefault();
    const v = this.view, sc = v.scroll, k = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 400 : 1, dx = (e.shiftKey ? e.deltaX || e.deltaY : e.deltaX) * k, dy = e.shiftKey ? 0 : e.deltaY * k, now = e.timeStamp, w = this.#spin;
    const quiet = now - w.at, side = Math.abs(dx) > Math.abs(dy), d = side ? dx : dy, size = Math.abs(d), p = v.pages[v.current];
    w.at = now;
    if (quiet > 160) { w.sum = 0; w.low = Infinity; w.free = true; }
    const from = side ? sc.scrollLeft : sc.scrollTop, to = side ? clamp(from + d, p.slot, p.slot + p.span - v.vw) : clamp(from + d, ...v.rise(p));
    if (Math.abs(to - from) > 0.5 && now - w.turned > 400) { if (side) sc.scrollLeft = to; else sc.scrollTop = to; w.free = false; w.low = size; w.sum = 0; w.inside = now; return; }
    // One flick of a trackpad goes on for a second with ever smaller steps: it turns one page. A stronger step is a new flick.
    const notch = size >= 90 && quiet > 24, fresh = w.free || notch || size > w.low * 1.5 + 10;
    w.low = Math.min(w.low, size);
    if (!fresh || now - w.turned < (notch ? 170 : 300) || (!notch && now - (w.inside || 0) < 250)) return;
    w.sum += d;
    if (Math.abs(w.sum) < (notch ? 1 : 36)) { w.free = true; return; }
    Object.assign(w, { sum: 0, free: false, turned: now, low: size });
    v.turn(Math.sign(d), d < 0 && !side); // going back up leads to the lower end of the page before
  }
  #wheel(e) {
    if ((e.ctrlKey || e.metaKey) && e.target.closest?.(".inbox")) { // over a picture in its box
      e.preventDefault();
      this.#zoomTo(Math.exp(-clamp(e.deltaY * (e.deltaMode ? 20 : 1), -60, 60) * 0.0085), this.view.at(e.clientX, e.clientY, this.sel.page));
      clearTimeout(this.wt);
      this.wt = setTimeout(() => this.#keepFrame(), 250);
      return;
    }
    const v = this.view, r = v.scroll.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, d = e.deltaY * (e.deltaMode ? 20 : 1);
    if (!e.ctrlKey && !e.metaKey) { if (v.pinching) e.preventDefault(); else if (v.flow === "x") this.#turnByWheel(e); return; }
    e.preventDefault();
    clearTimeout(this.wt);
    if (Math.abs(d) >= 50) { this.wk = 0; v.zoomBy(1.2 ** clamp(-d / 100, -2, 2), x, y, true); return; } // the notches of a mouse wheel: one step each
    if (!this.wk || !v.pinching) { this.wk = 1; v.pinchStart(x, y); }
    this.wk *= Math.exp(-clamp(d, -60, 60) * 0.0085);
    v.pinchMove(x, y, this.wk);
    this.wt = setTimeout(() => { this.wk = 0; v.pinchEnd(); }, 140);
  }
  #gesture(e) { // trackpad pinch in Safari on the Mac
    e.preventDefault();
    if (isTouch) return;
    const r = this.view.scroll.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (e.type === "gesturestart") { this.#follow(e.target); this.view.pinchStart(x, y); }
    else if (this.view.pinching) e.type === "gesturechange" ? this.view.pinchMove(x, y, e.scale) : this.view.pinchEnd();
  }

  #pan(e, had, tap) {
    const v = this.view, x0 = e.clientX, y0 = e.clientY;
    let x = x0, y = y0, vx = 0, vy = 0, t = performance.now(), go = false;
    v.grab();
    return {
      move: (_, m) => {
        const now = performance.now(), dt = Math.max(1, now - t), dx = m.clientX - x, dy = m.clientY - y;
        if (!go && Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return;
        if (!go && e.pointerType === "mouse") this.el.style.setProperty("--cur", "grabbing");
        go = true; x = m.clientX; y = m.clientY; t = now;
        v.drag(-dx, -dy);
        const k = Math.min(1, dt / 40);
        vx += (dx / dt - vx) * k; vy += (dy / dt - vy) * k;
      },
      up: m => {
        const still = !go || performance.now() - t > 70 || (e.pointerType === "mouse" && v.flow !== "x"); // after a stop, or with the mouse, nothing rolls on
        still ? v.drop() : v.drop(vx, vy);
        if (go) this.mode();
        if (!go) tap ? tap() : this.#tap(m, had);
      },
      cancel: () => { v.drop(0, 0, false); this.mode(); },
    };
  }

  // ---------- reading: scroll, select text, follow links ----------
  #read(e, had, words = true) { // words: holding still selects one
    const v = this.view, at = v.at(e.clientX, e.clientY);
    if (e.pointerType === "mouse") return this.#pan(e, had);
    // finger or pencil: the browser scrolls (sideways and at the end this app does); holding still selects a word, then dragging extends it
    const x0 = e.clientX, y0 = e.clientY, pan = v.flow === "x" || v.atEnd ? this.#pan(e, had) : null;
    let word = null, off = false;
    const act = {
      native: true, holding: !!pan,
      move: (_, m) => {
        if (pan && !word) pan.move(_, m);
        if (word) { const q = v.at(m.clientX, m.clientY, at.page), p = at.page.g.at(q.x, q.y); this.#pickText(at.page, at.page.g, p < word[0] ? word[1] : word[0], p < word[0] ? p : Math.max(p, word[1])); }
        else if (Math.hypot(m.clientX - x0, m.clientY - y0) > 9) { off = true; clearTimeout(timer); }
      },
      up: m => { clearTimeout(timer); if (word) { pan?.cancel(); this.#offerText(); } else if (pan) pan.up(m); else if (!off) this.#tap(m, had); },
      cancel: () => { clearTimeout(timer); pan?.cancel(); if (word) this.#offerText(); },
    };
    let timer = words && setTimeout(async () => {
      const geo = await v.geo(at.page).catch(() => null);
      if (this.act !== act) return;
      if (geo) at.page.g = geo;
      const pos = geo ? geo.at(at.x, at.y, 12) : -1;
      if (pos < 0) { // nothing there: held a little longer it offers to paste. Not at the edge, where a thumb holds the iPad
        if (at.inside && !had && !off && x0 > 56 && x0 < innerWidth - 56) timer = setTimeout(() => { if (this.act !== act || off) return; off = act.holding = true; this.emit("held", { at, x: x0, y: y0 }); }, 280);
        return;
      }
      word = geo.word(pos);
      act.holding = true;
      this.#pickText(at.page, geo, ...word);
    }, 420);
    return act;
  }
  // The text cursor: a drag selects from the letter where it begins to the one where it is now. A finger has to begin on the text, beside it
  // the finger moves the page. Near the upper or lower edge of the screen the page moves by itself, so a selection can be longer than the screen
  #choose(e, had) {
    const v = this.view, at = v.at(e.clientX, e.clientY), { page } = at, touch = e.pointerType === "touch", more = e.shiftKey && had?.geo && had.page === page ? had : null;
    if (!at.inside || (touch && !(page.g?.at(at.x, at.y, 20 / v.S) >= 0))) return this.#pan(e, had);
    let from = more && page.g ? (page.g.at(at.x, at.y) < more.a ? more.b : more.a) : -1, now = e, far = !!more, roll = 0;
    const pick = () => {
      const g = page.g;
      if (!g || !far) return;
      if (from < 0) from = g.at(at.x, at.y);
      const q = v.at(now.clientX, now.clientY, page), to = g.at(q.x, q.y);
      if (from >= 0 && to >= 0) this.#pickText(page, g, from, to);
    };
    const edge = () => {
      const r = v.scroll.getBoundingClientRect(), d = v.flow === "x" ? 0 : Math.min(0, now.clientY - r.top - 34) || Math.max(0, now.clientY - r.bottom + 34);
      roll = d && this.act === act ? requestAnimationFrame(edge) : 0;
      if (d) { v.scroll.scrollTop += clamp(d * 0.4, -16, 16); pick(); }
    };
    const stop = () => { cancelAnimationFrame(roll); roll = 0; };
    const act = {
      move: (_, m) => {
        now = m;
        far ||= Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) > (touch ? 7 : 3);
        pick();
        if (far) roll ||= requestAnimationFrame(edge);
      },
      up: async m => {
        stop();
        if (!far) return this.#tap(m, had);
        now = m;
        if (!page.g) page.g = await v.geo(page).catch(() => null); // its text is not read yet
        pick();
        if (this.textSel) this.#offerText(); else if (!page.g?.runs.length) this.emit("notext", page);
      },
      cancel: () => { stop(); this.clearText(); },
    };
    if (!page.g) v.geo(page).then(g => { page.g = g; if (this.act === act) pick(); }, () => {});
    if (more) pick();
    return act;
  }
  #pickText(page, geo, a, b) {
    if (a > b) [a, b] = [b, a];
    [a, b] = geo.trim(a, b);
    const quads = geo.quads(a, b);
    this.textSel = quads.length ? { page, geo, a, b, quads } : null;
    this.view.pick(page, quads);
  }
  async #pickWord(x, y, line) { // or all of its line
    const at = this.view.at(x, y), g = at.inside && (await this.view.geo(at.page).catch(() => null)), pos = g ? g.at(at.x, at.y, 5) : -1;
    if (pos < 0 || this.editor) return;
    this.#pickText(at.page, g, ...(line ? g.line(pos) : g.word(pos)));
    this.#offerText();
  }
  #offerText() { if (this.textSel) this.emit("text", this.textSel); }
  clearText() { if (!this.textSel) return; this.textSel = null; this.view.pick(null); this.emit("text", null); }
  extendText(end, x, y) { // dragging a selection handle
    const t = this.textSel;
    if (!t) return;
    const q = this.view.at(x, y, t.page), p = t.geo.at(q.x, q.y);
    if (end ? p > t.a : p < t.b) this.#pickText(t.page, t.geo, end ? t.a : p, end ? p : t.b);
  }
  // Selected text -> highlight, underline or strike-through
  markText(m, c) {
    const t = this.textSel;
    if (!t) return;
    if (t.page.fl) this.#markText(t.page, t.a, t.b, m, c); else this.model.add({ k: "mark", p: t.page.key, m, c, q: t.quads, t: t.geo.slice(t.a, t.b), ...(m === "hl" && this.#onDark(t.page, t.quads) && { b: "n" }) });
    this.clearText();
  }
  #onDark(page, quads) { return this.view.dark(page, quads.flatMap(q => [[q[0], q[1]], [q[2], q[3]], [q[4], q[5]], [q[6], q[7]]])); }

  async #tap(e, had) {
    const v = this.view, at = v.at(e.clientX, e.clientY), tool = this.opts.tool;
    if (had) return;
    const objs = at.inside ? stacked(this.model.onPage(at.page.key).filter(o => !o.fl)).reverse() : [], r = (e.pointerType === "mouse" ? 4 : 9) / v.S;
    const box = at.inside ? v.boxAt(at.page, at.x, at.y) : null, empty = box && !box.o, note = at.inside ? v.noteAt(at.page, at.x, at.y) : null, type = () => this.editNote(at.page, note.i);
    if (tool === "text") { const o = objs.find(x => x.k === "text" && hit(x, at.x, at.y, r)); if (note && (!o || o.tx !== undefined)) return type(); if (at.inside && !o && at.page.fl) return this.editFlow(at.page, e.clientX, e.clientY); if (at.inside) this.editText(at.page, o, at.x, at.y); return; }
    if (tool === "lasso") { const o = objs.find(x => hit(x, at.x, at.y, r)); if (note && (!o || o.tx !== undefined)) return type(); if (!o && empty) return this.#openBox(at.page, box.i); this.select(o ? { page: at.page, ids: [o.id] } : null); return; }
    if (!this.reads) { // the finger does not draw: its taps still reach the picture boxes
      if (e.pointerType !== "touch" || this.fingerDraws) return;
      if (this.opts.tool === "stamp" && at.inside) return this.model.add(this.#stamped(at)); // the pencil draws, a finger moves the page: a tap is meant for the stamp all the same
      if (note) type(); else if (box) empty ? this.#openBox(at.page, box.i) : this.select({ page: at.page, ids: [box.o.id] });
      return;
    }
    const o = objs.find(x => (x.k === "text" || x.k === "mark" || x.k === "hl" || x.bx !== undefined) && hit(x, at.x, at.y, 1));
    if (o?.k === "img") return this.select({ page: at.page, ids: [o.id] });
    if (note && (!o || o.tx !== undefined)) return type();
    if (o?.k === "text" && tool === "cursor") return this.editText(at.page, o); // there the browser selects
    if (o) return this.emit("object", { page: at.page, o });
    if (empty) return this.#openBox(at.page, box.i);
    if (at.inside && at.page.fl) return this.editFlow(at.page, e.clientX, e.clientY);
    if (at.inside && at.page.src >= 0) {
      at.page.links ||= await this.#links(at.page);
      const l = this.#link(at);
      if (l) return this.emit("link", l);
    }
    this.emit("tap");
  }
  #openBox(page, i) { this.hush = true; this.emit("box", { page, i }); }
  async #links(p) {
    const { view: [x0, , , y1], unit: u } = this.view.infos[p.src];
    return (await (await this.view.pdf.page(p.src)).getAnnotations()).filter(a => a.subtype === "Link" && (a.url || a.dest || a.action)).map(a => ({ url: a.url, dest: a.dest, action: a.action, box: [(a.rect[0] - x0) * u, (y1 - a.rect[3]) * u, (a.rect[2] - x0) * u, (y1 - a.rect[1]) * u] }));
  }

  // ---------- pen ----------
  // What was drawn goes to its page. In one long sheet a line may run on over the edge: then every page gets its part, and the parts stay together
  #add(page, o) {
    const parts = this.view.across(page, o), g = parts.length > 1 ? uid(6) : "";
    this.model.add(...parts.map(({ page: n, o }) => ({ ...o, ...(g && { g }), ...(n !== page && ["pen", "shape"].includes(o.k) && { c: inkOn(n, o.c), ...(o.f && { f: inkOn(n, o.f) }) }) })));
  }
  kin(o) { // the parts of the same line
    if (!o?.g) return o ? [o] : [];
    const { pages } = this.view, i = pages.findIndex(p => p.key === o.p);
    return pages.slice(Math.max(0, i - 4), i + 5).flatMap(p => this.model.onPage(p.key)).filter(x => x.g === o.g);
  }
  #ink(e) {
    const v = this.view, start = v.at(e.clientX, e.clientY), page = start.page, o = this.opts.pen;
    if (!start.inside) return this.#pan(e);
    const pen = e.pointerType === "pen", px = 1 / page.s, line = new Line(o.w, px), c = inkOn(page, o.c), obj = { k: "pen", p: page.key, s: o.s, c, w: o.w };
    const live = v.wet.start(page, { s: o.s, c, w: o.w }, line);
    let shape = null, hold = 0, hx = e.clientX, hy = e.clientY, last = null, done = false;
    const draw = () => { if (shape) return v.sketch(page, (ctx, on) => on(ctx, shape)); const t0 = meter.on && performance.now(), m = last, more = pen && m && !isWebKit ? this.#expected(line, m, v.lens(page), act) : []; live.draw(more); if (more.length) this.#still(() => last === m && !done && !shape, () => live.draw()); if (t0) meter.on?.drawn(line, more, t0, more.theirs); };
    const soon = follow(draw);
    const wait = () => { clearTimeout(hold); hold = setTimeout(() => { const r = recognize(flat(heal(line.raw, 3, o.w))); if (r) { shape = { k: "shape", p: page.key, c, w: o.w, ...r }; live.hide(); draw(); navigator.vibrate?.(8); } }, 560); };
    const act = {
      keep: true,
      move: (all, m) => {
        const at = v.lens(page);
        if (shape) { if (shape.s === "line") { shape.pts = straight(shape.pts[0], shape.pts[1], ...at(m.clientX, m.clientY)); soon(); } return; }
        for (const ev of all) this.#put(line, ev, at, pen);
        last = m;
        if (Math.hypot(m.clientX - hx, m.clientY - hy) > 3) { hx = m.clientX; hy = m.clientY; wait(); }
        soon();
      },
      up: m => {
        clearTimeout(hold); soon.cancel();
        if (done) return;
        done = true;
        if (shape) { this.#add(page, shape); v.clearLive(); return; }
        this.#end(line, m, v.lens(page));
        last = null;
        live.end();
        const ready = { ...obj, pts: tidyUp(line) }, ids = v.fresh(() => this.#add(page, ready));
        v.wet.keep(live, ids, paint(ready).path);
      },
      cancel: () => { clearTimeout(hold); soon.cancel(); live.hide(); },
    };
    this.#put(line, e, v.lens(page), pen); soon(); wait(); // the first dot is there at once
    return act;
  }
  #put(line, ev, at, pen) {
    const { clientX: x, clientY: y, pressure: p } = ev;
    if (x % 1 || y % 1) line.fine = true;
    line.add(...at(x, y), pen && p > 0 ? Math.min(1, Math.max(0.04, p) ** 0.62) : null, ev.timeStamp);
  }
  // Where the pencil will be when the picture is seen. The browser may say it. It is believed when that fits how the line goes, else the line itself tells
  #expected(line, m, at, act, ms = 18) {
    const own = line.ahead(ms), k = line.n * 3 - 3, T = line.t.at(-1), X = line.raw[k], Y = line.raw[k + 1], theirs = [];
    for (const ev of m.getPredictedEvents?.() || []) if (ev.timeStamp > T && ev.timeStamp > (act.seen ?? 0) && ev.timeStamp < T + ms + 6) theirs.push(...at(ev.clientX, ev.clientY), line.raw[k + 2]);
    if (!theirs.length || !own.length) return own;
    const a = theirs.at(-3) - X, b = theirs.at(-2) - Y, c = own.at(-3) - X, d = own.at(-2) - Y, l = Math.hypot(a, b), n = Math.hypot(c, d);
    return l < 2 * n + 2 * line.px && a * c + b * d > 0.5 * l * n ? Object.assign(theirs, { theirs: true }) : own;
  }
  // One point, a little ahead, and only along the stroke. A step off to the side becomes a fringe on a highlight.
  #lead(line, m, at) {
    if (line.n < 2) return [];
    const k = line.n * 3 - 3, X = line.raw[k], Y = line.raw[k + 1], T = line.t.at(-1);
    const ux = X - line.raw[k - 3], uy = Y - line.raw[k - 2], ul = Math.hypot(ux, uy) || 1;
    const take = (x, y) => {
      const dx = x - X, dy = y - Y, l = Math.hypot(dx, dy), a = Math.max(0, line.n - 4);
      const speed = (line.s.at(-1) - line.s[a]) / Math.max(1, T - line.t[a]), most = Math.max(line.px * 2, speed * 18);
      if (l < line.px * 0.4 || l > most) return [];
      if ((dx * ux + dy * uy) / (l * ul) < 0.82) return [];
      return [x, y, line.raw[k + 2]];
    };
    for (const ev of [...(m.getPredictedEvents?.() || [])].reverse()) {
      if (ev.timeStamp <= T || ev.timeStamp > T + 18) continue;
      const got = take(...at(ev.clientX, ev.clientY));
      if (got.length) return got;
    }
    const own = line.ahead(16);
    return own.length >= 3 ? take(own.at(-3), own.at(-2)) : [];
  }
  #still(rests, back) { let n = 2; const look = () => { if (rests()) --n ? requestAnimationFrame(look) : back(); }; requestAnimationFrame(look); } // no news for two pictures: the pencil stands still, and what was expected goes
  // The place where the pencil left the glass is often in no event before. Without it quick lines end too early
  #end(line, m, at) {
    if (m?.type !== "pointerup" || !line.n) return;
    const [x, y] = at(m.clientX, m.clientY), { raw, t, s, n } = line, k = n * 3 - 3, d = Math.hypot(x - raw[k], y - raw[k + 1]), a = Math.max(0, n - 5), speed = n > 1 ? (s[n - 1] - s[a]) / Math.max(1, t[n - 1] - t[a]) : 0;
    if (d < 3 * line.px + speed * Math.min(25, Math.max(4, m.timeStamp - t[n - 1])) * 1.5) line.add(x, y, n > 1 ? raw[k + 2] : null, Math.max(t[n - 1] + 1, m.timeStamp));
  }

  // ---------- highlighters: along the text, and freely ----------
  #marker(e) {
    const v = this.view, at = v.at(e.clientX, e.clientY), page = at.page, o = this.opts.hl;
    if (!at.inside) return this.#pan(e);
    const g = page.g, a = g ? g.at(at.x, at.y, 9) : -1;
    if (a >= 0) {
      const m = o.mode === "text" ? "hl" : o.mode, c = m === "hl" ? o.c : inkOn(page, o.line);
      let b = a, quads = [], dark = null;
      const draw = () => { v.sketch(page, (ctx, on) => quads.length && on(ctx, { k: "mark", m, c, q: quads, b: dark ? "n" : "" }), dark ? "" : "multiply"); };
      const soon = follow(draw);
      return {
        move: (_, ev) => {
          const q = v.at(ev.clientX, ev.clientY, page);
          b = g.at(q.x, q.y);
          quads = g.quads(Math.min(a, b), Math.max(a, b));
          dark ??= quads.length ? this.#onDark(page, quads) : null;
          soon();
        },
        up: () => {
          soon.cancel();
          const [from, to] = g.trim(Math.min(a, b), Math.max(a, b)), q = g.quads(from, to);
          if (q.length && page.fl) this.#markText(page, from, to, m, c); else if (q.length) this.model.add({ k: "mark", p: page.key, m, c, q, t: g.slice(from, to), ...(dark && m === "hl" && { b: "n" }) });
          v.clearLive();
        },
        cancel: () => soon.cancel(),
      };
    }
    const thin = o.mode === "ul" || o.mode === "st"; // no text here
    return this.#brush(at, e, { s: "hand", c: thin ? inkOn(page, o.line) : o.c, w: thin ? 1.4 : this.opts.free.w });
  }
  // The free highlighter: on pictures, scans, margins, anywhere. s: "hand", "line" or "box"
  #freely(e) {
    const at = this.view.at(e.clientX, e.clientY);
    return at.inside ? this.#brush(at, e, this.opts.free) : this.#pan(e);
  }
  #brush(at, e, { s, c, w }) {
    const v = this.view, { page } = at, dark = v.dark(page, [[at.x, at.y], [at.x + 9, at.y], [at.x - 9, at.y], [at.x, at.y + 9]]), night = dark && { b: "n" };
    const obj = { k: "hl", p: page.key, c, w, ...night }, px = 1 / page.s, stroke = new Line(w, px), look = { s: "hl", c, w, ...(dark ? { alpha: 0.42 } : { blend: "multiply" }) }, flatten = a => a.filter((_, i) => i % 3 < 2);
    let live = null, seen = null, hold = 0, held = false, line = s === "line", hx = e.clientX, hy = e.clientY, last = at;
    const now = () => {
      if (s === "box") {
        const [x0, x1] = [at.dx, last.dx].map(x => clamp(x, 0, page.dw)).sort((a, b) => a - b), [y0, y1] = [at.dy, last.dy].map(y => (v.joined ? y : clamp(y, 0, page.dh))).sort((a, b) => a - b);
        return { k: "mark", p: page.key, m: "hl", c, q: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]].flatMap(q => v.fromDisplay(page, ...q))], ...night };
      }
      return { ...obj, pts: line ? straight(at.x, at.y, last.x, last.y) : flatten(tidyUp(stroke)) };
    };
    const draw = () => {
      if (s === "box" || line) { live?.hide(); live = null; return v.sketch(page, (ctx, on) => on(ctx, now()), dark ? "" : "multiply"); }
      v.clearLive();
      const m = seen, more = m && !line && !held && !isWebKit ? this.#lead(stroke, m, v.lens(page)) : [], mine = (live ||= v.wet.start(page, look, stroke));
      mine.draw(more);
      if (more.length) this.#still(() => seen === m && mine === live && !held && !line, () => mine.draw());
    };
    const soon = follow(draw);
    const wait = () => { clearTimeout(hold); if (s === "hand" && !held) hold = setTimeout(() => { if (stroke.n > 3) { held = line = true; draw(); navigator.vibrate?.(8); } }, 560); }; // held still at the end: a straight line, as with the pen
    const act = {
      keep: true,
      move: (all, m) => {
        const to = v.lens(page);
        for (const ev of all) this.#put(stroke, ev, to, false);
        last = v.at(m.clientX, m.clientY, page);
        seen = m;
        line = s === "line" || held || (s === "hand" && m.shiftKey);
        if (Math.hypot(m.clientX - hx, m.clientY - hy) > 3) { hx = m.clientX; hy = m.clientY; wait(); }
        soon();
      },
      up: () => {
        clearTimeout(hold); soon.cancel();
        const o = now(), pts = s === "hand" && !line ? o.pts : [], n = pts.length, far = Math.hypot(last.x - at.x, last.y - at.y) * v.S;
        if (s === "box") { if (Math.min(Math.abs(last.dx - at.dx), Math.abs(last.dy - at.dy)) * v.S > 4) this.#add(page, o); }
        else if (line) { if (far > 4) this.#add(page, o); }
        else if (n >= 4) {
          let off = 0;
          for (let i = 0; i < n; i += 2) off = Math.max(off, Math.abs(pts[i + 1] - (pts[1] + (pts[n - 1] - pts[1]) * (pts[i] - pts[0]) / ((pts[n - 2] - pts[0]) || 1e-6))));
          const wide = Math.abs(pts[n - 2] - pts[0]); // almost straight is meant to be straight
          this.#add(page, wide > 24 && off < Math.max(5, wide * 0.045) ? { ...o, pts: straight(pts[0], pts[1], pts[n - 2], pts[n - 1]) } : o);
        }
        live?.hide();
        v.clearLive();
      },
      cancel: () => { clearTimeout(hold); soon.cancel(); live?.hide(); },
    };
    this.#put(stroke, e, v.lens(page), false);
    soon();
    return act;
  }

  // ---------- eraser ----------
  #erase(e) {
    const v = this.view, first = v.at(e.clientX, e.clientY).page, o = this.opts.erase, r = o.r / v.S;
    const can = x => (o.only ? x.k === "hl" || x.k === "mark" : x.k === "pen" || x.k === "hl" || x.k === "shape" || x.k === "mark");
    const left = new Map(), all = new Map(); // id -> pieces that remain ([] = gone); page -> what is on it
    let X = e.clientX, Y = e.clientY, frame = 0;
    const draw = () => { frame = 0; const parts = [...left.values()].flat(); v.clearLive(); for (const page of all.keys()) { const mine = parts.filter(q => q.p === page.key); if (mine.length) v.sketch(page, (ctx, on) => mine.forEach(q => on(ctx, q)), "multiply", true); } };
    const rub = (page, { x: px, y: py }, { x, y }) => {
      if (!all.has(page)) all.set(page, near(this.model.onPage(page.key).filter(can).map(obj => [obj, bounds(obj)])));
      for (const [obj, box] of all.get(page)([Math.min(px, x) - r, Math.min(py, y) - r, Math.max(px, x) + r, Math.max(py, y) + r])) {
        if (Math.max(px, x) + r < box[0] || Math.min(px, x) - r > box[2] || Math.max(py, y) + r < box[1] || Math.min(py, y) - r > box[3]) continue;
        const now = left.get(obj.id);
        if (now && !now.length) continue;
        if (o.part && (obj.k === "pen" || obj.k === "hl")) {
          let cut = false;
          const far = b => Math.max(px, x) + r < b[0] || Math.min(px, x) - r > b[2] || Math.max(py, y) + r < b[1] || Math.min(py, y) - r > b[3];
          const next = (now || [obj]).flatMap(q => { if (now && far(bounds(q))) return [q]; const p = eraseAt(q, px, py, x, y, r); if (!p) return [q]; cut = true; return p.map(pts => ({ ...q, pts })); });
          if (cut) { if (!now) v.ghost([obj.id], true); left.set(obj.id, next); }
        } else {
          const steps = Math.max(1, Math.ceil(Math.hypot(x - px, y - py) / Math.max(1, r)));
          for (let i = 0; i <= steps; i++) if (hit(obj, px + (x - px) * i / steps, py + (y - py) * i / steps, r)) { for (const k of this.kin(obj)) { v.ghost([k.id], true); left.set(k.id, []); } break; } // with its parts on other pages
        }
      }
    };
    const go = (x, y) => { // over one page, or from one to the next
      for (const page of v.joined ? new Set([v.at(X, Y).page, v.at(x, y).page]) : [first]) rub(page, v.at(X, Y, page), v.at(x, y, page));
      X = x; Y = y;
    };
    go(X, Y);
    return {
      move: evs => { for (const ev of evs) go(ev.clientX, ev.clientY); frame ||= requestAnimationFrame(draw); },
      up: () => {
        cancelAnimationFrame(frame);
        const t0 = performance.now(), changes = [];
        for (const [id, parts] of left) { changes.push({ id, to: null }); for (const { g, ...q } of parts) changes.push({ id: uid(), to: q }); }
        this.model.apply(changes);
        meter.on?.rubbed?.(performance.now() - t0);
        v.clearLive();
      },
      cancel: () => { cancelAnimationFrame(frame); v.ghost([...left.keys()], false); },
    };
  }

  // ---------- shapes ----------
  #shape(e) {
    const v = this.view, at = v.at(e.clientX, e.clientY), page = at.page, o = this.opts.shape;
    if (!at.inside) return this.#pan(e);
    const c = inkOn(page, o.c), obj = { k: "shape", p: page.key, s: o.s, c, w: o.w, ...(o.f && (o.s === "rect" || o.s === "oval") && { f: c }), pts: [at.x, at.y, at.x, at.y] };
    let frame = 0;
    return {
      move: (_, m) => {
        const q = v.at(m.clientX, m.clientY, page);
        if (o.s === "line" || o.s === "arrow") obj.pts = straight(at.x, at.y, q.x, q.y);
        else { let w = q.x - at.x, ht = q.y - at.y; const a = Math.abs(w), b = Math.abs(ht); if (m.shiftKey || Math.abs(a - b) < 0.06 * Math.max(a, b)) { const d = Math.max(a, b); w = Math.sign(w) * d; ht = Math.sign(ht) * d; } obj.pts = [at.x, at.y, at.x + w, at.y + ht]; }
        frame ||= requestAnimationFrame(() => { frame = 0; v.sketch(page, (ctx, on) => on(ctx, obj)); });
      },
      up: () => { cancelAnimationFrame(frame); const p = obj.pts; if (Math.hypot(p[2] - p[0], p[3] - p[1]) * v.S > 5) this.#add(page, obj); v.clearLive(); },
      cancel: () => cancelAnimationFrame(frame),
    };
  }

  // ---------- stamps ----------
  // One tap puts it there, and as long as the finger or the pencil stays down it can be moved
  #stamped({ page, x, y }) { const { s, z, [s]: c } = this.opts.stamp, d = z / 2; return { k: "shape", p: page.key, s, c: inkOn(page, c), w: Math.round(z * STAMPS[s] * 100) / 100, r: (360 - page.rot) % 360, pts: [x - d, y - d, x + d, y + d].map(v => Math.round(v * 100) / 100) }; }
  #stamp(e) {
    const v = this.view, at = v.at(e.clientX, e.clientY), page = at.page;
    if (!at.inside) return this.#pan(e);
    let obj = this.#stamped(at), frame = 0;
    const draw = () => { frame = 0; v.sketch(page, (ctx, on) => on(ctx, obj)); };
    draw();
    return {
      move: (_, m) => { obj = this.#stamped({ ...v.at(m.clientX, m.clientY, page), page }); frame ||= requestAnimationFrame(draw); },
      up: () => { cancelAnimationFrame(frame); this.model.add(obj); v.clearLive(); },
      cancel: () => cancelAnimationFrame(frame),
    };
  }

  // ---------- lasso and selection ----------
  #lasso(e) {
    const v = this.view, at = v.at(e.clientX, e.clientY), page = at.page, had = this.sel, pts = [at.x, at.y];
    this.select(null);
    let frame = 0, far = 0;
    return {
      move: all => {
        for (const ev of all) { const q = v.at(ev.clientX, ev.clientY, page); far = Math.max(far, Math.hypot(q.x - at.x, q.y - at.y) * v.S); pts.push(q.x, q.y); }
        frame ||= requestAnimationFrame(() => { frame = 0; v.sketch(page, ctx => { ctx.beginPath(); for (let i = 0; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]); ctx.setLineDash([5 / v.S, 4 / v.S]); ctx.lineWidth = 1.5 / v.S; ctx.strokeStyle = "#1F49C7"; ctx.fillStyle = "rgba(31,73,199,.08)"; ctx.fill(); ctx.stroke(); }); });
      },
      up: ev => {
        cancelAnimationFrame(frame);
        v.clearLive();
        if (far < 8) return this.#tap(ev, had);
        const ids = this.model.onPage(page.key).filter(o => o.bx === undefined && o.tx === undefined && !o.fx && !o.fl && inLasso(o, pts)).map(o => o.id); // pictures and text stay in their boxes, merged pictures on their page
        this.select(ids.length ? { page, ids } : null);
      },
      cancel: () => cancelAnimationFrame(frame),
    };
  }
  select(sel) {
    if (!sel && !this.sel) return;
    this.sel = sel;
    this.box?.remove();
    this.box = null;
    const one = sel?.ids.length === 1 ? this.model.get(sel.ids[0]) : null;
    if (one?.fx) { // merged with the page: it can be seen what it is, but not moved
      this.box = h(".sel.locked", icon("lock", 18));
      this.view.sheet.append(this.box);
      this.#placeSel();
    } else if (one?.bx !== undefined && one) {
      this.box = h(".sel.inbox", { onpointerdown: e => this.#slide(e) });
      this.view.sheet.append(this.box);
      this.#placeSel();
    } else if (sel) {
      this.box = h(".sel", { onpointerdown: e => this.#drag(e) }, h(".grip", { dataset: { grip: "scale" } }), sel.ids.length === 1 && this.model.get(sel.ids[0])?.k === "text" && h(".grip.wider", { dataset: { grip: "width" } }));
      this.view.sheet.append(this.box);
      this.#placeSel();
    }
    this.emit("select", sel);
  }
  selBox() { return union(this.sel.ids.map(i => this.model.get(i)).filter(Boolean).map(bounds)); }
  #placeSel(b) {
    if (!this.sel) return;
    const live = this.view.pages.find(p => p.key === this.sel.page.key);
    if (!live) return this.select(null);
    this.sel.page = live;
    const r = this.view.boxOnSheet(live, b || this.selBox()), m = this.box.matches(".inbox,.locked") ? 0 : 6;
    Object.assign(this.box.style, { left: `${r[0] - m}px`, top: `${r[1] - m}px`, width: `${r[2] - r[0] + 2 * m}px`, height: `${r[3] - r[1] + 2 * m}px` });
    this.emit("moved");
  }
  #drag(e) {
    e.preventDefault(); e.stopPropagation();
    const v = this.view, { page, ids } = this.sel, from = v.at(e.clientX, e.clientY, page), b = this.selBox(), grip = e.target.dataset.grip, one = this.model.get(ids[0]), objs = ids.map(i => this.model.get(i));
    let dx = 0, dy = 0, k = 1, wd = one.wd;
    const [ox, oy] = v.fromDisplay(page, ...(() => { const [ax, ay] = v.toDisplay(page, b[0], b[1]), [bx, by] = v.toDisplay(page, b[2], b[3]); return [Math.min(ax, bx), Math.min(ay, by)]; })()); // top left as seen
    const move = m => {
      if (m.pointerId !== e.pointerId) return;
      const q = v.at(m.clientX, m.clientY, page);
      if (grip === "scale") { const d0 = Math.hypot(from.x - ox, from.y - oy), d1 = Math.hypot(q.x - ox, q.y - oy); k = clamp(d1 / d0, 0.1, 12); v.nudge(ids, `translate(${ox} ${oy}) scale(${k}) translate(${-ox} ${-oy})`); this.#placeSel([ox + (b[0] - ox) * k, oy + (b[1] - oy) * k, ox + (b[2] - ox) * k, oy + (b[3] - oy) * k]); }
      else if (grip === "width") { wd = Math.max(24, one.wd + (q.dx - from.dx)); this.#placeSel(bounds({ ...one, wd })); }
      else { dx = q.x - from.x; dy = q.y - from.y; v.nudge(ids, `translate(${dx} ${dy})`); this.#placeSel([b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy]); }
    };
    const up = m => {
      if (m.pointerId !== e.pointerId) return;
      for (const [t, f] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) this.box?.removeEventListener(t, f);
      v.nudge(ids, null);
      if (grip === "width") { if (wd !== one.wd) this.model.update(one.id, finish({ ...one, wd })); return; }
      if (Math.hypot(dx, dy) * v.S < 2 && k === 1) { this.#placeSel(); if (ids.length === 1 && one.k === "text" && m.type === "pointerup") { this.select(null); this.editText(page, one); } return; }
      // dropped on another page?
      const end = v.at(m.clientX, m.clientY), over = end.inside && end.page !== page && grip === undefined ? end.page : null;
      let shift = [dx, dy];
      if (over) shift = [end.x - from.x, end.y - from.y];
      this.model.apply(objs.map(o => ({ id: o.id, to: { ...moved(o, ...shift, k, ox, oy), g: undefined, ...(over && { p: over.key }) } })));
      if (over) this.select({ page: over, ids });
      else this.#placeSel();
    };
    try { this.box.setPointerCapture(e.pointerId); } catch {}
    for (const [t, f] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) this.box.addEventListener(t, f);
  }
  get #chosen() { return [...new Set(this.sel.ids.flatMap(id => this.kin(this.model.get(id)).map(o => o.id)))]; } // with their parts on other pages
  deleteSel() { if (this.sel) this.model.remove(...this.#chosen); }
  recolor(c) {
    if (!this.sel) return;
    c = inkOn(this.sel.page, c);
    this.model.apply(this.#chosen.map(id => { const o = this.model.get(id); return { id, to: { ...o, ...(o.c && { c }), ...(o.f && { f: c }) } }; }).filter(x => x.to.c));
  }
  get #taken() { return structuredClone(this.sel.ids.map(i => this.model.get(i)).filter(Boolean)); }
  copySel() {
    if (!this.sel) return;
    clipboard = this.#taken; latest = true; wiped = false;
    // Other apps get the words of text boxes. And with a picture copied earlier out of the way, one that is there later is newer than this (a screenshot, for one)
    if (clipboard.length === 1 && clipboard[0].k === "img" && navigator.clipboard?.write && self.ClipboardItem) return void navigator.clipboard.write([new ClipboardItem({ "image/png": this.#seen(clipboard[0]) })]).catch(e => console.info("copy", e.name));
    navigator.clipboard?.writeText?.(clipboard.filter(o => o.k === "text").map(o => o.t).join("\n") || " ").then(() => { wiped = true; }, () => {});
  }
  async #seen(o) { // a picture as it is seen on the page, for other apps
    const bmp = await createImageBitmap(await this.view.picture(o.a)), [x, y, w, ht] = o.cr || [0, 0, o.wd, o.ht], [a, b] = [Math.max(0, x), Math.max(0, y)], [c, d] = [Math.min(o.wd, x + w), Math.min(o.ht, y + ht)], k = bmp.width / w, r = (o.r || 0) % 360, W = Math.max(1, Math.round((c - a) * k)), H = Math.max(1, Math.round((d - b) * k)), side = r % 180 !== 0;
    const cv = document.createElement("canvas"), ctx = cv.getContext("2d");
    cv.width = side ? H : W; cv.height = side ? W : H;
    ctx.translate(cv.width / 2, cv.height / 2); ctx.rotate(r * Math.PI / 180);
    ctx.drawImage(bmp, (a - x) * k, (b - y) * k, W, H, -W / 2, -H / 2, W, H);
    bmp.close();
    return new Promise(ok => cv.toBlob(ok, "image/png"));
  }
  cutSel() { if (!this.sel || this.picture?.fx) return false; this.copySel(); this.deleteSel(); return true; }
  get canPaste() { return !!clipboard; }
  get copiedHere() { return latest && !!clipboard; }
  get wiped() { return wiped; }
  get hasPicture() { return !!clipboard?.some(o => o.k === "img"); }
  async copiedPictures() { // as files, for a picture box
    const all = await Promise.all((clipboard || []).filter(o => o.k === "img").map(o => db.get("assets", o.a)));
    return all.filter(Boolean).map(a => new File([unpacked(a)], "Picture", { type: a.type || "image/jpeg" }));
  }
  async paste(at, list = clipboard) {
    if (!list?.length) return;
    const v = this.view, r = v.scroll.getBoundingClientRect();
    at ||= v.at(r.left + r.width / 2, r.top + r.height / 2);
    const b = union(list.map(bounds)), dx = clamp(at.x - (b[0] + b[2]) / 2, -b[0] + 4, at.page.w - b[2] - 4), dy = clamp(at.y - (b[1] + b[3]) / 2, -b[1] + 4, at.page.h - b[3] - 4);
    const now = Date.now(), objs = [];
    for (const [i, o] of list.entries()) {
      const n = { ...moved(o, dx, dy), id: uid(), p: at.page.key, z: now + i / 100 };
      delete n.bx; // a copy is a picture of its own, cut out as it was
      delete n.of;
      delete n.tx;
      delete n.fx;
      delete n.bl;
      delete n.g;
      if (n.k === "img") { const a = await db.get("assets", n.a); if (!a) continue; n.a = uid(12); await db.put("assets", n.a, { ...a, id: n.a, up: false }); }
      objs.push(n);
    }
    if (!objs.length) return;
    this.model.add(...objs);
    if (this.opts.tool !== "lasso") this.setTool("lasso");
    this.select({ page: at.page, ids: objs.map(o => o.id) });
  }
  duplicate() { if (!this.sel) return; const b = this.selBox(), { page } = this.sel; this.paste({ page, x: (b[0] + b[2]) / 2 + 14, y: (b[1] + b[3]) / 2 + 14 }, this.#taken); } // what was copied stays

  // ---------- a picture in its box: move and zoom it there ----------
  get boxed() { const o = this.sel?.ids.length === 1 ? this.model.get(this.sel.ids[0]) : null; return o?.bx !== undefined ? o : null; }
  #frameTo(o, x, y, w, ht) { // the picture stays in its box: no gap where it is larger, not outside where it is smaller
    const at = (v, size, room) => clamp(v, Math.min(0, room - size), Math.max(0, room - size));
    this.live = { id: o.id, cr: [at(x, w, o.wd), at(y, ht, o.ht), w, ht], fit: this.live?.fit ?? o.fit };
    this.view.reframe(o.id, this.live.cr);
  }
  #keepFrame() { const l = this.live, o = l && this.model.get(l.id); this.live = null; if (o && l.cr.some((v, i) => Math.abs(v - o.cr[i]) > 0.05)) this.model.update(l.id, { cr: l.cr, fit: l.fit }); }
  #slide(e) {
    e.preventDefault(); e.stopPropagation();
    const o = this.boxed, v = this.view, { page } = this.sel;
    if (!o || this.sliding) return;
    let last = v.at(e.clientX, e.clientY, page);
    this.sliding = true;
    const move = m => {
      if (m.pointerId !== e.pointerId) return;
      const now = this.boxed, q = v.at(m.clientX, m.clientY, page); // changed by two fingers meanwhile?
      if (now && !this.zoom2) { const [x, y, w, ht] = this.live?.cr || now.cr; this.#frameTo(now, x + q.dx - last.dx, y + q.dy - last.dy, w, ht); }
      last = q;
    };
    const up = m => {
      if (m.pointerId !== e.pointerId) return;
      this.sliding = false;
      for (const [t, f] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) el.removeEventListener(t, f);
      if (!this.zoom2) this.#keepFrame();
    };
    const el = this.box;
    try { el.setPointerCapture(e.pointerId); } catch {}
    for (const [t, f] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) el.addEventListener(t, f);
  }
  #zoomTo(k, at, shift = [0, 0]) { // around a point of the page (or the middle of the box)
    const o = this.boxed;
    if (!o) return;
    const [x, y, w, ht] = this.live?.cr || o.cr, whole = fitIn(o.wd, o.ht, o.ar, "all")[2], w2 = clamp(w * k, whole, whole * 12), z = w2 / w;
    let cx = o.wd / 2, cy = o.ht / 2;
    if (at) { const v = this.view, p = this.sel.page, b = bounds(o), a = v.toDisplay(p, b[0], b[1]), c = v.toDisplay(p, b[2], b[3]); cx = at.dx - Math.min(a[0], c[0]); cy = at.dy - Math.min(a[1], c[1]); }
    if (Math.abs(z - 1) > 1e-4) this.live = { ...(this.live || { id: o.id, cr: o.cr }), fit: "" };
    this.#frameTo(o, cx - (cx - x) * z + shift[0], cy - (cy - y) * z + shift[1], w2, ht * z);
  }
  #zoomByTouch(e, t) { // two fingers on the chosen picture
    if (!this.boxed) { this.zoom2 = null; return false; }
    if (t.length < 2 || !this.zoom2 && !(e.type === "touchstart" && t.every(x => x.target === this.box))) { if (this.zoom2) { this.zoom2 = null; this.#keepFrame(); } return false; }
    if (e.cancelable) e.preventDefault();
    const [a, b] = t, d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), at = this.view.at((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2, this.sel.page), was = this.zoom2;
    if (was) this.#zoomTo(d / was.d, was.at, [at.dx - was.at.dx, at.dy - was.at.dy]);
    this.zoom2 = { d, at };
    return true;
  }
  zoomPicture(k) { this.#zoomTo(k); this.#keepFrame(); }
  fitPicture(mode) { const o = this.boxed; if (o) this.model.update(o.id, { fit: mode, cr: fitIn(o.wd, o.ht, o.ar, mode) }); }
  async turnPicture(doc) { // a quarter turn to the right
    const o = this.boxed, src = o && (await this.view.picture(o.a)), all = o?.of && (await this.view.picture(o.of.a).catch(() => null));
    if (!src) return;
    const turn = async blob => {
      const bmp = await createImageBitmap(blob), c = document.createElement("canvas"), ctx = c.getContext("2d");
      c.width = bmp.height; c.height = bmp.width;
      ctx.translate(c.width, 0); ctx.rotate(Math.PI / 2); ctx.drawImage(bmp, 0, 0);
      bmp.close();
      return this.#store(c, doc, 0.92);
    };
    const { a, ar } = await turn(src), fit = o.fit === "all" ? "all" : fillMode(o.wd, o.ht, ar);
    let of;
    if (all) { const t = await turn(all), [l, tp, r, b] = o.of.k; of = { a: t.a, ar: t.ar, k: [1 - b, l, 1 - tp, r] }; }
    this.model.update(o.id, { a, ar, of, fit, cr: fitIn(o.wd, o.ht, ar, fit) });
  }
  // Cropped in its box: what is left is a picture of its own there, so that it fits, moves and zooms like any other. "of" is the whole one, to crop it differently later
  async #cropBoxed(c) {
    const { id, whole: w, doc } = c, part = c.part, all = part.every((v, i) => Math.abs(v - (i < 2 ? 0 : 1)) < 0.004), o = this.model.get(id);
    let got = { a: w.a, ar: w.ar };
    if (!all) {
      const bmp = await createImageBitmap(c.blob), [l, t, r, b] = part, cv = document.createElement("canvas"), x = Math.round(l * bmp.width), y = Math.round(t * bmp.height), W = Math.max(1, Math.round((r - l) * bmp.width)), H = Math.max(1, Math.round((b - t) * bmp.height));
      cv.width = W; cv.height = H;
      cv.getContext("2d").drawImage(bmp, x, y, W, H, 0, 0, W, H);
      bmp.close();
      got = await this.#store(cv, doc, 0.92);
    }
    const near = Math.abs(Math.log(got.ar / (o.wd / o.ht))) < 0.05, fit = near ? fillMode(o.wd, o.ht, got.ar) : "all"; // all that was left of it is seen, but no narrow gap
    if (this.model.get(id)) this.model.update(id, { a: got.a, ar: got.ar, of: all ? undefined : { a: w.a, ar: w.ar, k: part }, fit, cr: fitIn(o.wd, o.ht, got.ar, fit) });
  }
  async #store(c, doc, quality) {
    const blob = await new Promise(ok => c.toBlob(ok, "image/jpeg", quality)), a = uid(12), size = { ar: c.width / c.height, w: c.width, ht: c.height };
    await db.put("assets", a, { id: a, doc: doc.id, ...(await packed(blob)), up: false });
    c.width = c.height = 0;
    return { a, ...size };
  }
  async #load(file, doc, most = 1800) { // any picture the browser can read, upright, at most so many pixels long
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" }), k = Math.min(1, most / Math.max(bmp.width, bmp.height)), c = document.createElement("canvas"), ctx = c.getContext("2d");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return this.#store(c, doc, 0.86);
  }
  // Puts pictures into boxes, starting with box i, then the empty ones after it. more() makes another page of the same kind.
  // Returns how many could not be read.
  async fillBoxes(files, doc, page, i, more) {
    let bad = 0, first = null;
    const list = [];
    for (const file of files) {
      let got;
      try { got = await this.#load(file, doc); } catch (e) { console.warn(file.name, e); bad++; continue; }
      const free = () => this.view.boxes(page).filter(b => (b.i === i && !list.some(o => o.p === page.key && o.bx === i)) || (!b.o && !list.some(o => o.p === page.key && o.bx === b.i)));
      let slot = free().find(b => b.i === i) || free().find(b => b.i > i) || free()[0];
      if (!slot) { page = more(page); i = 0; slot = this.view.boxes(page)[0]; }
      const f = frameOf(slot.rect, (360 - page.rot) % 360), fit = whole(page.tpl || page.pp) ? "all" : fillMode(f.wd, f.ht, got.ar), old = slot.o;
      list.push({ id: old?.id || uid(), z: old?.z || Date.now() + list.length / 100, k: "img", p: page.key, ...f, bx: slot.i, a: got.a, ar: got.ar, fit, cr: fitIn(f.wd, f.ht, got.ar, fit) });
      first ||= { page, id: list[0].id };
    }
    if (list.length) this.model.apply(list.map(({ id, ...o }) => ({ id, to: o })));
    if (list.length === 1) this.select({ page: first.page, ids: [first.id] });
    return bad;
  }

  // ---------- pictures ----------
  get picture() { const o = this.sel?.ids.length === 1 ? this.model.get(this.sel.ids[0]) : null; return o?.k === "img" && o.bx === undefined ? o : null; } // the chosen one, when it is not in a box
  async startCrop(doc) {
    const o = this.picture || this.boxed, { page } = this.sel || {}, boxed = o?.bx !== undefined;
    let w = boxed && o.of, b = w && (await this.view.picture(w.a).catch(() => null)); // the whole one, if it was cropped before
    if (o && !b) { w = { a: o.a, ar: o.ar, k: [0, 0, 1, 1] }; b = await this.view.picture(o.a); }
    if (!b || (this.picture || this.boxed)?.id !== o.id) return;
    this.select(null);
    if (boxed) {
      const cr = fitIn(o.wd, o.ht, w.ar, "all"), [x, y, wd, ht] = cr;
      this.crop = new Crop(this.view, page, { ...o, cr }, this.view.url(w.a, b), () => this.emit("moved"), w.k.map((v, i) => (i % 2 ? y + v * ht : x + v * wd)));
      Object.assign(this.crop, { boxed, id: o.id, whole: w, blob: b, doc });
    } else this.crop = new Crop(this.view, page, o, this.view.url(o.a, b), () => this.emit("moved"));
    this.view.ghost([o.id], true);
    this.emit("select", null);
  }
  endCrop(keep = true, choose = true) {
    const c = this.crop;
    if (!c) return;
    this.crop = null;
    if (c.boxed && keep && c.changed && this.model.get(c.id)) {
      this.emit("select", null);
      this.#cropBoxed(c).catch(e => console.warn("crop", e)).finally(() => { c.close(); this.view.ghost([c.id], false); if (choose && this.model.get(c.id) && !this.sel && !this.crop) this.select({ page: c.page, ids: [c.id] }); });
      return;
    }
    c.close();
    this.view.ghost([c.o.id], false);
    const now = this.model.get(c.o.id);
    if (keep && now && c.changed) this.model.update(now.id, c.result);
    if (now && choose) this.select({ page: c.page, ids: [now.id] }); else this.emit("select", null);
  }
  growPicture() { // as large as the page allows, in its middle
    const o = this.picture, { page } = this.sel, f = frameOf([0, 0, page.w, page.h], o.r || 0), [l, t, wd, ht] = fitIn(f.wd, f.ht, o.wd / o.ht, "all"), [x, y] = boxPoint(f, l, t);
    this.model.update(o.id, { x, y, wd, ht, ...(o.cr && { cr: o.cr.map(v => v * wd / o.wd) }) });
  }
  turnFree() { // a quarter turn to the right, around its middle
    const o = this.picture, n = { ...o, r: ((o.r || 0) + 90) % 360 }, mid = [o.wd / 2, o.ht / 2], [cx, cy] = boxPoint(o, ...mid), [mx, my] = boxPoint({ ...n, x: 0, y: 0 }, ...mid);
    this.model.update(o.id, { r: n.r, x: cx - mx, y: cy - my });
  }
  // Merged with the page a picture is like its paper: it cannot be moved, and everything is written on top of it
  // ----- pictures as pages. They are merged with their page, so that writing on them works at once -----
  #sheet(at, ar, pos, img) { // a page for a picture: as wide as the page beside it, and as high as the picture needs
    const wd = Math.round(at.dw), ht = clamp(Math.round(wd / ar), Math.round(wd / 4), wd * 3), p = `n${uid(8)}`, [l, t, w, h] = fitIn(wd, ht, ar, "all"), f = frameOf([l, t, l + w, t + h], img.r || 0);
    return [{ id: `pg:${p}`, to: { k: "pg", p, tpl: "blank", wd, ht, pos } }, { id: uid(), to: { ...img, k: "img", p, ...f, ...(img.cr && { cr: img.cr.map(v => v * f.wd / img.wd) }), fx: 1 } }];
  }
  async picturePages(files, doc, key, before) { // after the page with this key. Resolves with { ids, n: pages made, at: the first of them, bad }
    const got = [], { view } = this;
    let bad = 0;
    for (const file of files) try { got.push(await this.#load(file, doc, 2400)); } catch (e) { console.warn(file.name, e); bad++; }
    const { pages } = view, i = pages.findIndex(p => p.key === key), at = i < 0 ? pages.length - 1 : before ? i - 1 : i, spots = spotsAfter(pages, at, got.length), z = Date.now();
    const list = got.flatMap(({ a, ar }, n) => this.#sheet(pages[Math.max(0, at)], ar, spots[n], { a, z: z + n / 100 }));
    if (list.length) this.model.apply(list);
    return { ids: list.map(x => x.id), n: got.length, at: at + 1, bad };
  }
  ownPage() { // the chosen picture gets a page of its own, after this one
    const o = this.picture, { page } = this.sel, { pages } = this.view, at = pages.indexOf(page), r = ((o.r || 0) + page.rot) % 360, side = r % 180 !== 0, { id, x, y, ...img } = o;
    this.select(null);
    this.model.apply([{ id, to: null }, ...this.#sheet(page, side ? o.ht / o.wd : o.wd / o.ht, posAfter(pages, at), { ...img, r, z: Date.now() })]);
    this.setTool(this.last && this.last !== "lasso" ? this.last : "pen");
    return at + 1;
  }
  merge() {
    const o = this.picture;
    this.model.update(o.id, { fx: 1 });
    this.setTool(this.last && this.last !== "lasso" ? this.last : "pen");
    this.select(null);
    return o.id;
  }
  release(page, ids) {
    this.model.apply(ids.map(id => { const { fx, bl, ...o } = this.model.get(id); return { id, to: o }; }));
    this.setTool("lasso");
    this.select({ page, ids });
  }
  async addPicture(file, doc, at, n = 0) { // at: where on a page, see view.at(). Else in the middle of the screen. n: the next of several lies a little beside the one before
    const { a, w: pw, ht: ph } = await this.#load(file, doc), v = this.view, r = v.scroll.getBoundingClientRect();
    at ||= v.at(r.left + r.width / 2, r.top + r.height / 2);
    const p = at.page, turn = (360 - p.rot) % 360;
    const wd = Math.min(p.dw * 0.5, pw / 2), ht = wd * ph / pw, dx = clamp(at.dx - wd / 2 + n * 18, 8, p.dw - wd - 8), dy = clamp(at.dy - ht / 2 + n * 18, 8, Math.max(8, p.dh - ht - 8)), [x, y] = v.fromDisplay(p, dx, dy);
    const o = this.model.add({ k: "img", p: p.key, x, y, r: turn, wd, ht, a });
    this.setTool("lasso");
    this.select({ page: p, ids: [o.id] });
  }

  // ---------- typing: into boxes, and on pages made for typing ----------
  ink(page, c) { return inkOn(page, c); }
  after(page, n) { const { pages } = this.view, i = pages.findIndex(p => p.key === page?.key); return spotsAfter(pages, i < 0 ? pages.length - 1 : i, n); } // places for n new pages behind this one
  // Somebody has chosen how text boxes look: then every new one begins like this. What is changed in one of them, or for the next one, is not for those after it
  #fresh() { if (kit.text) { const t = this.opts.text; for (const k in t) delete t[k]; Object.assign(t, PLAIN, kit.text); } }
  used(look) { if (!kit.text) Object.assign(this.opts.text, look); } // else the next one looks like the last one
  // How the text looks that is being typed, or the next one
  get textLook() { return tidy(this.editor?.kind === "box" ? this.editor.format : this.opts.text); }
  get isStandard() { return !!kit.text && alike(this.textLook, kit.text); }
  #begun(o, t) { return { ...o, ...(t.ff && t.ff !== FIRST && { ff: t.ff }), ...((t.a || t.sp) && { rt: [clean({ a: t.a, s: o.tx === undefined ? t.sp : undefined, r: [] })] }) }; }
  // Typing in the place beside a picture: as wide as this place, and as small as it has to be to fit
  editNote(page, i) {
    const n = this.view.notes(page)[i], t = this.opts.text;
    if (!n) return;
    if (n.o) return this.editText(page, n.o);
    const { r, wd, corner } = placeFor(n, (360 - page.rot) % 360), [x, y] = corner();
    this.editText(page, this.#begun({ k: "text", p: page.key, x, y, r, wd, fs: t.fs, c: inkOn(page, t.c), bg: "", t: "", tx: i }, t));
  }
  placeOf(page, o) { const n = o.tx === undefined ? null : this.view.notes(page)[o.tx]; return n && placeFor(n, o.r); } // where this text beside a picture is, or null
  editText(page, o, x, y) {
    const v = this.view, t = this.opts.text, turn = (360 - page.rot) % 360;
    this.select(null);
    if (!o) {
      const [dx, dy] = v.toDisplay(page, x, y), left = clamp(dx, 6, page.dw - 60), top = clamp(dy - t.fs * 0.8, 4, page.dh - t.fs * 1.5), [px, py] = v.fromDisplay(page, left, top);
      o = this.#begun({ k: "text", p: page.key, x: px, y: py, r: turn, wd: Math.min(300, page.dw - left - 8), fs: t.fs, c: t.bg ? t.c : inkOn(page, t.c), bg: t.bg, t: "" }, t);
    } else this.used({ fs: o.fw || o.fs, c: inkOn(null, o.c), bg: o.bg || "", ff: o.ff || FIRST });
    this.editor = new BoxEditor(this, page, o, this.placeOf(page, o));
    if (o.id) v.ghost([o.id], true);
    if (o.tx !== undefined) v.typed(page, o.tx);
    this.#typing();
    if (!o.id) for (const k of "bius") if (t[k]) this.editor.rich.toggle(k); // as it was chosen before in the toolbar
  }
  // A page made for typing. x, y: where on the screen the cursor shall go, else to the end of the text
  editFlow(page, x, y) {
    const v = this.view, flow = this.model.get(page.fl);
    if (!flow) return;
    this.endText();
    this.select(null);
    this.clearText();
    const at = x === undefined ? null : v.at(x, y, page), was = { flow: v.flow, up: v.up, fitted: v.fitted }, { pg } = flow, W = pg.w - pg.ml - pg.mr;
    if (!v.joined || v.up !== 1) { v.setFlow("y", 1); this.mode(); } // the text runs down one long sheet, large enough to read it
    if (v.vw < 600 && v.S * W < v.vw - 20) { v.zoomTo((v.vw - 14) / W); v.scroll.scrollLeft = page.left + pg.ml * v.S - 7; was.zoomed = true; } // on a phone the text is as wide as the screen
    v.hide(flow.id);
    const ed = (this.editor = new FlowEditor(this, flow, page));
    ed.was = was;
    this.#typing(() => {
      if (!at) return ed.rich.focus();
      const sc = v.scroll, r = sc.getBoundingClientRect(), [sx, sy] = v.toSheet(page, at.x, at.y), Y = sy - sc.scrollTop;
      if (Y < 20 || Y > r.height - 20) sc.scrollTop = sy - r.height * 0.35;
      ed.tap(r.left + sx - sc.scrollLeft, r.top + sy - sc.scrollTop);
    });
  }
  #typing(focus) {
    const ed = this.editor;
    this.hush = true; // the click that follows a tap would take the cursor away again
    this.el.classList.toggle("typing", ed.kind === "flow");
    focus ? focus() : ed.rich.focus();
    this.emit("opts");
    setTimeout(() => { if (this.editor === ed) ed.reveal(); }, 350); // the keyboard on the screen has come up by then
  }
  look(props) { // font, size, colour...: while typing for what is typed, else for the chosen boxes and for the next one
    const ed = this.editor;
    if (ed?.kind === "flow") { ed.rich.look(props); return; }
    if (ed) ed.look(props);
    else {
      Object.assign(this.opts.text, props);
      if (this.sel) this.model.apply(this.sel.ids.map(i => this.model.get(i)).filter(o => o.k === "text").map(o => ({ id: o.id, to: finish({ ...o, ...props, ...(("fs" in props || "ff" in props) && { lp: undefined }), ...("c" in props && { c: inkOn(o.bg ? null : this.sel.page, props.c) }), rt: o.rt?.map(b => ({ ...b, r: b.r.map(([t, st]) => { const n = { ...st }; for (const k in props) delete n[k]; return [t, n]; }) })) }) })));
    }
    this.save();
    this.emit("opts");
  }
  endText() { // whatever is being typed or cut is finished
    if (this.crop) this.endCrop(true, false);
    const ed = this.editor, v = this.view;
    if (!ed) return;
    this.editor = null;
    this.el.classList.remove("typing");
    const n = ed.end();
    if (ed.kind === "box") this.#fresh();
    if (ed.kind === "flow") {
      v.hide(null);
      if (ed.was.flow !== v.flow || ed.was.up !== v.up) { v.setFlow(ed.was.flow, ed.was.up); this.mode(); } else if (ed.was.zoomed && ed.was.fitted) v.fit(ed.was.fitted);
      return this.emit("opts");
    }
    const old = n.id && this.model.get(n.id);
    if (n.id) v.ghost([n.id], false);
    if (!n.t) { if (n.id) this.model.remove(n.id); }
    else {
      if (!n.id) n.id = this.model.add(n).id; else if (!old || ["t", "fs", "c", "bg", "wd", "ff", "rt"].some(k => JSON.stringify(old[k] || "") !== JSON.stringify(n[k] || ""))) this.model.apply([{ id: n.id, to: n }]);
      if (n.rl) fontsOf(n).then(() => { const now = this.model.get(n.id), at = now && this.placeOf(ed.page, now), m = now?.rt === n.rt && (at ? settle(now, at) : finish(now)); if (m && JSON.stringify([m.y, m.rl]) !== JSON.stringify([now.y, now.rl])) this.model.apply([{ id: n.id, to: m }], { undo: false }); }); // its font has only just arrived
    }
    this.emit("opts");
  }
  // A text over pages was changed without typing: its lines are made new. changes: what else belongs to it
  async reflow(next, { undo = true, changes = [], pages } = {}) {
    const page = pages?.[0] || pagesOf(this.view, next.id)[0], got = await layOut(next, [0], page?.pc, (pc, c) => inkOn({ pc }, c));
    if (this.view.closed) return;
    pages = pages?.filter(p => p.fresh || this.view.pages.includes(p)) || pagesOf(this.view, next.id);
    this.model.apply([{ id: next.id, to: { ...next, re: undefined } }, ...changes, ...dressPages(this.model, next, pages, got, k => this.after(pages.at(-1), k))], { undo });
  }
  mend() { // two devices changed the same text: it was put together, but not set yet
    if (this.view.nap || this.view.closed) return;
    for (const f of this.model.living("flow")) if (f.re && this.editor?.id !== f.id && pagesOf(this.view, f.id).length) this.reflow(f, { undo: false }).catch(e => console.warn("text", e));
  }
  #markText(page, a, b, m, c) { // the words of a typed page carry their marks themselves: so these stay with them
    const flow = this.model.get(page.fl), pages = pagesOf(this.view, page.fl), o = lettersBefore(this.model, pages, pages.indexOf(page));
    if (flow) this.reflow({ ...flow, b: markIn(flow.b, ...placesFor(flow.b, o + a, o + b), m, c) });
  }
}
const LATER = ["touchmove", "touchend", "touchcancel", "gesturechange", "gestureend"];
// A finished line, with as few points as it needs
const tidyUp = line => {
  const tol = (line.fine ? 0.1 : 0.15) * line.px, clean = heal(line.raw, 3, line.w);
  if (clean !== line.raw) return simplify(soften(clean, 3, line.px, line.fine), 3, tol); // the browser gave points twice and did not say when
  const n = line.smooth();
  return simplify(line.out.slice(0, n * 3), 3, tol);
};
const flat = p => { const o = []; for (let i = 0; i < p.length; i += 3) o.push(p[i], p[i + 1]); return o; };
