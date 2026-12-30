// Shows the pages: layout, zoom, scrolling, drawing PDF pages and the annotations on top of them.
// Pages run either in one long column ("y") or side by side, one at a time ("x"). Sideways every page has a slot at least as
// wide as the screen, and the screen always comes to rest inside one slot.
import { Emitter, h, s, clamp, debounce, idle, isTouch, isIOS, isWebKit } from "./util.js";
import { paint, svgD, drawOn, boxHeight, paper, boxes, notes, bounds, NOTE_FONT, LINE, BASE } from "./objects.js";
import { icon } from "./ui.js";
import { pageList } from "./model.js";
import { TextGeo } from "./text.js";
import { ocrBack, RenderingCancelledException } from "./pdfdoc.js";

const GAP = 14, PAD = 12, TAIL = 62; // GAP between pages when they fit the screen; the tail leaves room for the button that adds a page
const LEAST = 0.18, MOST = 8; // the smallest and the largest zoom
export const PULL = 88; // this far past the last page, letting go adds a page
const MAXPX = isTouch ? 5.6e6 : 15e6; // picture size limit per page: iPads run out of canvas memory beyond this
const SMALL = 2e5, SMALLS = isIOS ? 14 : 40; // the small pictures of pages already seen: how large, how many
export const MATRIX = (rot, w, ht) => (rot === 90 ? [0, 1, -1, 0, ht, 0] : rot === 180 ? [-1, 0, 0, -1, w, ht] : rot === 270 ? [0, -1, 1, 0, 0, w] : [1, 0, 0, 1, 0, 0]);

export class Viewer extends Emitter {
  pages = [];
  S = 1;            // screen pixels per page point
  infos = [];       // size of every original page
  hits = new Map(); // page key -> search hits { quads:[...], now:index }
  pinching = null;
  flow = "y";
  over = 0;         // pixels pulled past the last page (or, negative, the first)
  slack = 0;        // the same on the screen, where it follows less and less
  nap = null;       // while another PDF is in front: where this one was
  #carry = 0;
  #hold = null;     // a drag in progress: { x, y, page }
  #frame = 0;       // the animation after letting go
  #jobs = 0;
  #geo = new Map();
  #small = new Map(); // page key -> a small picture of a page seen before, shown until the page is drawn again

  constructor(host, { pdf, model, picture, text, flow = "y" }) {
    super();
    Object.assign(this, { host, pdf, model, picture, text, flow });
    this.sheet = h(".sheet");
    this.corner = h("i.corner"); // holds the scroll range open while the sheet is stretched: else the browser would move the pages
    this.scroll = h(".scroll", { tabIndex: 0 }, this.sheet, this.corner);
    this.live = h("canvas.live");
    host.replaceChildren(this.scroll, this.live);
    this.ctx = this.live.getContext("2d");
    this.scroll.addEventListener("scroll", () => this.#onScroll(), { passive: true });
    this.scroll.addEventListener("scrollend", () => this.#snap()); // after dragging the scroll bar
    this.host.classList.toggle("across", flow === "x");
    this.settle = debounce(() => { if (!("onscrollend" in window)) this.#snap(); this.#sharpen(); }, 170);
    this.ro = new ResizeObserver(() => this.#resized());
    this.ro.observe(host);
    this.off = model.on("change", ({ ids }) => this.changed(ids));
  }
  async init({ page = 0, spot } = {}) {
    const n = this.pdf.count, first = await this.pdf.info(0);
    this.infos = Array(n).fill(first);
    const load = async i => { this.infos[i] = await this.pdf.info(i); };
    if (n <= 300) await Promise.all(Array.from({ length: n }, (_, i) => load(i)));
    else { // big books: first what is needed now, then the rest without holding up the first page
      await Promise.all(Array.from({ length: 40 }, (_, i) => clamp(page - 10 + i, 0, n - 1)).map(load));
      (async () => { for (let i = 0; i < n && !this.closed; i += 50) await Promise.all(Array.from({ length: Math.min(50, n - i) }, (_, k) => load(i + k))); if (!this.closed) this.relist(); })().catch(() => {});
    }
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.#measure();
    this.relist();
    this.fit();
    this.goTo(clamp(page, 0, this.pages.length - 1));
    if (spot) this.#spotTo(spot);
  }
  // Another PDF comes to the front: the pages leave the screen, and their pictures give the memory back. wake() puts everything where it was.
  get spot() { return this.nap || { at: this.rest || this.#anchor(), S: this.S, fitted: this.fitted, flow: this.flow }; }
  sleep() {
    this.finish();
    this.settle.cancel();
    this.nap = this.spot;
    for (const p of this.pages) this.#unmount(p);
    this.#forget(4); // the last ones are there at once when it comes back
    this.live.width = this.live.height = 0;
  }
  wake(flow = this.flow) {
    const spot = this.nap;
    this.nap = null;
    if (!spot || this.closed) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.flow = flow;
    this.host.classList.toggle("across", flow === "x");
    this.#measure();
    this.#spotTo(spot);
    this.emit("zoom");
  }
  #spotTo({ at, S, fitted, flow }) {
    const same = flow === this.flow;
    this.S = fitted || !same ? this.#fitScale() : clamp(S, 0.18, 8);
    this.layout();
    const i = at ? this.pages.findIndex(p => p.key === at.key) : -1;
    if (i < 0) this.goTo(clamp(this.current, 0, this.pages.length - 1)); else if (same) { this.#restore(at); this.#visible(); } else this.goTo(i);
  }
  close() {
    this.closed = true;
    this.halt();
    cancelAnimationFrame(this.#flight);
    this.pinching = null;
    this.off();
    this.ro.disconnect();
    for (const p of this.pages) this.#unmount(p);
    this.#forget(0);
    this.live.width = this.live.height = 0;
  }

  // ---------- layout ----------
  relist() {
    this.land();
    const old = new Map(this.pages.map(p => [p.key, p])), keep = this.#anchor();
    this.pages = pageList(this.model, this.pdf.count).map(p => {
      const i = p.src >= 0 ? this.infos[p.src] : { w: p.w, h: p.h, rot: 0 }, rot = (i.rot + p.turn) % 360, side = rot % 180 !== 0;
      const n = { ...p, w: i.w, h: i.h, rot, dw: side ? i.h : i.w, dh: side ? i.w : i.h, M: MATRIX(rot, i.w, i.h) };
      const o = old.get(p.key);
      if (o && o.rot === rot && o.w === n.w && o.h === n.h && o.tpl === n.tpl && o.pp === n.pp) { old.delete(p.key); return Object.assign(o, n); }
      return n;
    });
    for (const p of old.values()) { this.#unmount(p); this.#forget(0, p.key); }
    this.widest = Math.max(...this.pages.map(p => p.dw));
    this.tallest = Math.max(...this.pages.map(p => p.dh));
    this.layout();
    if (keep) this.#restore(keep);
    this.emit("pages");
  }
  layout() {
    if (this.flow === "x") {
      let x = 0;
      this.tall = Math.max(this.vh, Math.ceil(this.tallest * this.S) + PAD * 2);
      for (const p of this.pages) {
        const w = Math.round(p.dw * this.S);
        p.slot = x;
        p.span = Math.max(this.vw, w + PAD * 2);
        p.left = x + Math.round((p.span - w) / 2);
        p.top = Math.round((this.tall - p.dh * this.S) / 2);
        x += p.span;
        if (p.el) this.#place(p);
      }
      this.wide = x;
    } else {
      // The gaps grow and shrink with the pages. So zooming is one plain stretch, and nothing shifts when it is over.
      const u = 1 / Math.max(0.05, this.#fitScale());
      let y = PAD * u; // in points, like the pages
      this.wide = this.#width(this.S);
      for (const p of this.pages) {
        p.y0 = y;
        y += p.dh + GAP * u;
        p.slot = p.top = Math.round(p.y0 * this.S);
        p.span = Math.round(y * this.S) - p.top;
        p.left = Math.round((this.wide - p.dw * this.S) / 2);
        if (p.el) this.#place(p);
      }
      this.gap = GAP * u * this.S;
      this.end = y - GAP * u;
      this.tall = Math.round(this.end * this.S) + TAIL;
    }
    this.sheet.style.width = `${this.wide}px`;
    this.sheet.style.height = `${this.tall}px`;
    this.corner.style.transform = `translate(${this.wide - 1}px,${this.tall - 1}px)`;
    this.emit("layout");
  }
  #width(S) { return Math.max(this.vw, Math.ceil(this.widest * S) + PAD * 2); }
  #place(p) { Object.assign(p.el.style, { top: `${p.top}px`, left: `${p.left}px`, width: `${Math.round(p.dw * this.S)}px`, height: `${Math.round(p.dh * this.S)}px` }); }
  #measure() {
    const r = this.host.getBoundingClientRect();
    this.vw = this.scroll.clientWidth || r.width;
    this.vh = this.scroll.clientHeight || r.height;
    const k = Math.min(this.dpr || 1, 2);
    this.live.width = Math.round(r.width * k);
    this.live.height = Math.round(r.height * k);
    this.liveK = k;
  }
  #resized() {
    if (!this.pages.length || this.closed || this.nap) return;
    this.land();
    const keep = this.rest || this.#anchor(), fitted = Math.abs(this.S - this.#fitScale()) < 0.002; // where it was before: the browser may already have moved the pages
    this.halt();
    this.#measure();
    if (fitted) this.S = this.#fitScale();
    this.layout();
    this.#restore(keep);
    this.#visible();
  }
  #fitScale() { return this.flow === "x" ? Math.min((this.vw - PAD * 2) / (this.widest || 600), (this.vh - PAD * 2) / (this.tallest || 800), 3) : Math.min((this.vw - PAD * 2) / (this.widest || 600), 1.45); }
  setFlow(flow) {
    if (flow === this.flow) return;
    this.land();
    const i = this.current;
    this.halt();
    this.flow = flow;
    this.host.classList.toggle("across", flow === "x");
    this.#dropDetail();
    this.#measure();
    this.S = this.#fitScale();
    this.layout();
    this.goTo(i);
    this.emit("zoom");
  }
  fit() { this.land(); const k = this.#anchor(); this.S = this.#fitScale(); this.layout(); if (k) this.#restore(k); this.#visible(); this.emit("zoom"); }
  get fitted() { return Math.abs(this.S - this.#fitScale()) < 0.002; }
  // What stays in place when the layout changes: the top of the screen in a column, its middle when pages are side by side
  #anchor() {
    if (!this.pages[0]?.span) return null;
    const x = this.flow === "x", { scrollLeft, scrollTop } = this.scroll, p = this.pages[x ? this.current : this.indexAt(scrollTop + 1)];
    return { key: p.key, y: (scrollTop + (x ? this.vh / 2 : 0) - p.top) / this.S, x: (scrollLeft + this.vw / 2 - p.left) / this.S };
  }
  #restore({ key, x, y }) {
    const p = this.pages.find(q => q.key === key);
    if (!p) return;
    this.scroll.scrollTop = p.top + y * this.S - (this.flow === "x" ? this.vh / 2 : 0);
    this.scroll.scrollLeft = this.#inside(p, p.left + x * this.S - this.vw / 2);
  }
  #inside(p, x) { return this.flow === "x" ? clamp(x, p.slot, p.slot + p.span - this.vw) : x; }
  get along() { return this.flow === "x" ? this.scroll.scrollLeft : this.scroll.scrollTop; }
  get room() { return this.flow === "x" ? this.vw : this.vh; }
  indexAt(v) { // the page at this place along the way
    let a = 0, b = this.pages.length - 1;
    while (a < b) { const m = (a + b + 1) >> 1; if (this.pages[m].slot <= v) a = m; else b = m - 1; }
    return a;
  }
  get current() { // the page that fills most of the screen
    const a = this.along, b = a + this.room, gap = this.flow === "x" ? 0 : this.gap;
    if (gap && this.#far > 4 && a >= this.#far - 3) return this.pages.length - 1; // several small pages fit on the screen, and this is the end
    let best = 0, most = -1;
    for (let i = this.indexAt(a); i < this.pages.length && this.pages[i].slot < b; i++) { const p = this.pages[i], v = Math.min(b, p.slot + p.span - gap) - Math.max(a, p.slot); if (v > most) { most = v; best = i; } }
    return best;
  }
  goTo(i, { x, y = 0, smooth = false, low = false } = {}) { // x, y: a place on the page that should be in sight
    i = clamp(i, 0, this.pages.length - 1);
    const p = this.pages[i];
    if (!p) return;
    this.land();
    this.halt();
    if (this.#carry) { this.flow === "x" ? (this.scroll.scrollLeft += this.#carry) : (this.scroll.scrollTop += this.#carry); this.#carry = 0; } // on from where the finger let go
    if (this.flow === "x") {
      const near = Math.abs(i - this.current) <= 2, ht = p.dh * this.S, top = y ? p.top + y * this.S - this.vh * 0.3 : ht + PAD * 2 <= this.vh ? p.top - (this.vh - ht) / 2 : low ? p.top + ht + PAD - this.vh : p.top - PAD;
      if (smooth && near) this.#glide(p.slot, top); else this.scroll.scrollTo({ left: x === undefined ? p.slot : this.#inside(p, p.left + x * this.S - this.vw / 2), top, behavior: "instant" });
    } else this.scroll.scrollTo({ ...(x !== undefined && this.wide > this.vw && { left: p.left + x * this.S - this.vw / 2 }), top: p.top - (y ? this.vh * 0.3 - y * this.S : 8), behavior: smooth && Math.abs(p.top - this.scroll.scrollTop) < this.vh * 3 ? "smooth" : "instant" });
    this.#visible();
  }
  step(d) { this.flow === "x" ? this.turn(d) : this.goTo(this.current + d); }
  turn(d, low) { // one page on or back, sliding
    const i = clamp(this.#bound ?? this.current, 0, this.pages.length - 1) + d;
    if (i < 0 || i >= this.pages.length) return;
    this.goTo(i, { smooth: true, low });
    if (this.#frame) this.#bound = i;
  }

  // ---------- moving by hand ----------
  #bound = null; // the page an animation is heading for
  get #far() { return this.flow === "x" ? this.wide - this.vw : this.tall - this.vh; } // the last scroll position
  get atEnd() { return this.along >= Math.max(0, this.#far) - 3; }
  finish() { this.land(); const i = this.#bound; this.halt(); if (i !== null) this.goTo(i); } // somebody starts to write while the page still slides in
  halt() { cancelAnimationFrame(this.#frame); this.#frame = 0; this.#bound = null; if (this.over && !this.#hold) this.#stretch(0); }
  grab() {
    this.land();
    this.halt();
    this.#hold = { x: this.scroll.scrollLeft, y: this.scroll.scrollTop, page: this.pages[this.current] };
  }
  drag(dx, dy) { // the pages follow the finger; past the first and last one they follow less and less
    const q = this.#hold, across = this.flow === "x", top = Math.max(0, this.tall - this.vh), left = Math.max(0, this.wide - this.vw);
    if (!q) return;
    q.x += dx; q.y += dy;
    if (across) q.y = clamp(q.y, 0, top); else q.x = clamp(q.x, 0, left);
    let x = q.x;
    if (across && q.page.span > this.vw) { const a = q.page.slot, b = a + q.page.span - this.vw; x = q.x < a ? a - (a - q.x) * 0.55 : q.x > b ? b + (q.x - b) * 0.55 : q.x; } // zoomed in: leaving the page needs a longer drag
    this.scroll.scrollLeft = clamp(x, 0, left);
    this.scroll.scrollTop = clamp(q.y, 0, top);
    this.#stretch(across ? q.x - clamp(q.x, 0, left) : q.y - clamp(q.y, 0, top));
  }
  drop(vx = 0, vy = 0, meant = true) { // let go, with the speed of the finger in pixels per millisecond
    const q = this.#hold, over = this.over;
    this.#hold = null;
    if (!q) return;
    if (over) {
      if (meant && over >= PULL) { this.#carry = this.slack; this.emit("pulled"); this.#carry = 0; }
      if (this.over) this.#relax();
      return;
    }
    if (this.flow === "x") {
      const p = q.page, a = p.slot, b = a + p.span - this.vw, out = q.x > b + 1 ? q.x - b : q.x < a - 1 ? q.x - a : 0;
      if (out) {
        const on = Math.abs(out) > Math.min(this.vw * 0.25, 120) || (Math.abs(vx) > 0.3 && Math.sign(-vx) === Math.sign(out)), i = this.pages.indexOf(p) + Math.sign(out), n = on ? this.pages[i] : null;
        this.#glide(n ? (out > 0 ? n.slot : n.slot + n.span - this.vw) : out > 0 ? b : a);
        if (n && this.#frame) this.#bound = i;
        return;
      }
    }
    if (Math.hypot(vx, vy) < 0.05) return;
    let last = performance.now(), { x, y } = q;
    const [a, b] = this.flow === "x" ? [q.page.slot, q.page.slot + q.page.span - this.vw] : [0, this.wide - this.vw];
    const step = now => {
      const dt = Math.min(40, now - last), f = Math.exp(-dt / 325);
      last = now;
      this.scroll.scrollLeft = x = clamp(x - vx * dt, a, b);
      this.scroll.scrollTop = y = clamp(y - vy * dt, 0, Math.max(0, this.tall - this.vh));
      vx *= f; vy *= f;
      this.#frame = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(step) : 0;
    };
    this.#frame = requestAnimationFrame(step);
  }
  #stretch(over) {
    const px = Math.sign(over) * 130 * (1 - Math.exp(-Math.abs(over) / 170)), was = this.over;
    this.over = over;
    if (!this.pinching) this.sheet.style.transform = over ? `translate${this.flow === "x" ? "X" : "Y"}(${-px}px)` : "";
    this.slack = px; // how far the pages are off their place
    if (over !== was) this.emit("pull", Math.max(0, over));
  }
  #relax() { // back from a pull
    const from = this.over, t0 = performance.now();
    const step = now => { const t = Math.min(1, (now - t0) / 240), left = from * (1 - t) ** 3; this.#stretch(t < 1 && Math.abs(left) > 0.5 ? left : 0); this.#frame = this.over ? requestAnimationFrame(step) : 0; };
    this.#frame = requestAnimationFrame(step);
  }
  #glide(to, top = this.scroll.scrollTop) { // sideways to a page
    const sc = this.scroll, x0 = sc.scrollLeft, y0 = sc.scrollTop, t0 = performance.now(), ms = clamp(Math.abs(to - x0) * 0.45, 160, 300);
    if (Math.abs(to - x0) < 1 && Math.abs(top - y0) < 1) return;
    cancelAnimationFrame(this.#frame);
    const step = now => {
      const t = clamp((now - t0) / ms, 0, 1), k = 1 - (1 - t) ** 3;
      sc.scrollLeft = x0 + (to - x0) * k;
      if (top !== y0) sc.scrollTop = y0 + (top - y0) * k;
      this.#frame = t < 1 ? requestAnimationFrame(step) : 0;
      if (!this.#frame) { this.#bound = null; this.#visible(); }
    };
    this.#frame = requestAnimationFrame(step);
  }
  #snap() { // never rest between two pages
    if (this.flow !== "x" || this.#hold || this.#frame || this.pinching || this.closed || !this.pages.length) return;
    const p = this.pages[this.current], x = this.scroll.scrollLeft, to = this.#inside(p, x);
    if (Math.abs(to - x) > 1.5) this.#glide(to);
  }

  // ---------- zoom ----------
  // While fingers, a trackpad or an animation zoom, the graphics chip only stretches the sheet, and always to where the pages will
  // lie afterwards: inside their edges, in the middle when they are narrower than the screen. So nothing jumps at the end. Then the
  // pages are laid out in their new size once, at the same place, and drawn again.
  #flight = 0; // the animation of a zoom
  #goal = 0;   // the size it is heading for
  #look = 0;
  get least() { const fit = this.#fitScale(); return this.flow === "x" ? fit : Math.max(LEAST, fit / 4); } // sideways there is nothing beside the page to look at
  zoomTo(S, cx = this.vw / 2, cy = this.vh / 2) { this.land(); this.pinchStart(cx, cy); this.#stretchTo(cx, cy, this.#near(S)); this.#commit(); }
  // One step larger or smaller, seen moving. Several quick ones add up.
  zoomBy(f, cx = this.vw / 2, cy = this.vh / 2) { this.zoomSoft((this.#goal || this.S * (this.pinching?.k || 1)) * f, cx, cy); }
  zoomSoft(S, cx = this.vw / 2, cy = this.vh / 2) {
    if (!this.pages.length || !this.vh || this.nap) return;
    this.pinchStart(cx, cy);
    this.#fly(this.#near(S), cx, cy);
  }
  fitSoft() { this.zoomSoft(this.#fitScale()); }
  #near(S) { const fit = this.#fitScale(), to = clamp(S, this.least, MOST); return Math.abs(to / fit - 1) < 0.03 ? fit : to; } // almost the usual size is the usual size
  #soft(S) { // beyond the smallest and the largest size it follows less and less
    const a = this.least, give = r => Math.exp(0.16 * (1 - Math.exp(-r / 0.32)));
    return S > MOST ? MOST * give(Math.log(S / MOST)) : S < a ? a / give(Math.log(a / S)) : S;
  }
  pinchStart(cx, cy) { // also in the middle of an animation: it goes on from there
    cancelAnimationFrame(this.#flight);
    this.#flight = this.#goal = 0;
    this.#hold = null;
    if (!this.pinching) {
      this.halt();
      const { scrollLeft: sl, scrollTop: st } = this.scroll, p = this.pages[this.indexAt(this.flow === "x" ? sl + cx : st + cy)];
      this.scroll.scrollTo({ left: sl, top: st, behavior: "instant" }); // ends scrolling by itself
      this.pinching = { p, k: 1, l0: p.left, t0: p.top, x: p.left - sl, y: p.top - st }; // the page, how much larger, where it lies in the sheet and on the screen
      this.sheet.style.willChange = "transform";
      this.host.classList.add("zooming");
      p.el?.classList.add("held");
      if (isWebKit) for (const n of this.pages) { n.task?.cancel(); n.dtask?.cancel(); } // there one and the same thread draws the pages and moves them
    }
    const q = this.pinching, S = this.S * q.k;
    Object.assign(q, { cx, cy, px: (cx - q.x) / S, py: (cy - q.y) / S, from: q.k }); // the place on the page under the fingers
  }
  pinchMove(cx, cy, k) { if (this.pinching && !this.#flight) this.#stretchTo(cx, cy, this.#soft(this.S * this.pinching.from * k)); } // k: against the size at pinchStart
  pinchEnd() { // the fingers have left
    const q = this.pinching;
    if (!q || this.#flight) return;
    const S = this.S * q.k, to = q.k === 1 ? S : this.#near(S);
    if (Math.abs(to / S - 1) > 0.001) this.#fly(to, q.cx, q.cy); else this.#commit();
  }
  land() { // whatever comes next needs the pages at rest
    const q = this.pinching;
    if (!q) return;
    const S = this.S * q.k, to = this.#goal || (q.k === 1 ? S : this.#near(S));
    if (to !== S) this.#stretchTo(q.cx, q.cy, to);
    this.#commit();
  }
  #stretchTo(cx, cy, S) {
    const q = this.pinching, p = q.p, w = p.dw * S, ht = p.dh * S, { scrollLeft, scrollTop } = this.scroll;
    if (this.flow === "x") {
      const span = Math.max(this.vw, w + PAD * 2), tall = Math.max(this.vh, Math.ceil(this.tallest * S) + PAD * 2), left = (span - w) / 2, top = (tall - ht) / 2;
      q.x = left - clamp(left + q.px * S - cx, 0, span - this.vw);
      q.y = top - clamp(top + q.py * S - cy, 0, tall - this.vh);
    } else {
      const wide = this.#width(S), left = (wide - w) / 2, top = p.y0 * S;
      q.x = left - clamp(left + q.px * S - cx, 0, wide - this.vw);
      q.y = top - clamp(top + q.py * S - cy, 0, Math.max(0, this.end * S + TAIL - this.vh));
    }
    Object.assign(q, { cx, cy, px: (cx - q.x) / S, py: (cy - q.y) / S, k: S / this.S }); // at an edge the page stays, and the fingers slide over it
    this.sheet.style.transform = `translate(${q.x + scrollLeft - q.l0 * q.k}px,${q.y + scrollTop - q.t0 * q.k}px) scale(${q.k})`;
    this.#lookSoon();
  }
  #lookSoon() { this.#look ||= requestAnimationFrame(() => { this.#look = 0; if (this.pinching && !this.closed) this.#reach(); }); }
  #fly(to, cx, cy) { // the rest of the way by itself
    const q = this.pinching, from = Math.log(this.S * q.k), way = Math.log(to) - from, t0 = performance.now(), ms = clamp(Math.abs(way) * 420, 120, 240);
    this.#goal = to;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return this.land();
    const step = now => {
      const t = clamp((now - t0) / ms, 0, 1);
      this.#stretchTo(cx, cy, t < 1 ? Math.exp(from + way * (1 - (1 - t) ** 3)) : to);
      if (t < 1) this.#flight = requestAnimationFrame(step); else this.#commit();
    };
    this.#flight = requestAnimationFrame(step);
  }
  #commit() {
    const q = this.pinching, same = q.k === 1;
    cancelAnimationFrame(this.#flight);
    this.#flight = this.#goal = 0;
    this.pinching = null;
    this.sheet.style.transform = this.sheet.style.willChange = "";
    this.host.classList.remove("zooming");
    q.p.el?.classList.remove("held");
    if (!same) { this.S *= q.k; if (Math.abs(this.S / this.#fitScale() - 1) < 1e-6) this.S = this.#fitScale(); this.layout(); }
    this.scroll.scrollLeft = q.p.left - q.x;
    this.scroll.scrollTop = q.p.top - q.y;
    this.#visible();
    this.#sharpen();
    this.emit("zoom");
  }
  #reach() { // zooming out brings more pages into sight
    const q = this.pinching;
    if (this.flow === "x" || q.k > 1) return;
    const a = q.t0 - q.y / q.k, b = a + this.vh / q.k;
    let n = 0;
    for (let i = this.indexAt(a); i < this.pages.length && this.pages[i].slot < b && n < 3; i++) if (!this.pages[i].el) { this.#mount(this.pages[i]); n++; }
    if (n) this.#queue();
    if (n === 3) this.#lookSoon(); // a few in every frame
  }

  // ---------- coordinates ----------
  at(clientX, clientY, within) { // -> { page, x, y } in page points; `within` keeps a stroke on the page where it began
    const r = this.scroll.getBoundingClientRect(), sx = clientX - r.left + this.scroll.scrollLeft, sy = clientY - r.top + this.scroll.scrollTop;
    let p = within;
    if (!p) { const i = this.indexAt(this.flow === "x" ? sx : sy), next = this.pages[i + 1]; p = this.pages[i]; if (this.flow === "y" && next && sy > p.top + p.dh * this.S && next.top - sy < sy - p.top - p.dh * this.S) p = next; }
    const dx = (sx - p.left) / this.S, dy = (sy - p.top) / this.S, inside = dx >= 0 && dy >= 0 && dx <= p.dw && dy <= p.dh;
    const [x, y] = this.fromDisplay(p, dx, dy);
    return { page: p, x, y, dx, dy, inside };
  }
  fromDisplay(p, dx, dy) { return p.rot === 90 ? [dy, p.h - dx] : p.rot === 180 ? [p.w - dx, p.h - dy] : p.rot === 270 ? [p.w - dy, dx] : [dx, dy]; }
  toDisplay(p, x, y) { const [a, b, c, d, e, f] = p.M; return [a * x + c * y + e, b * x + d * y + f]; }
  toSheet(p, x, y) { const [dx, dy] = this.toDisplay(p, x, y); return [p.left + dx * this.S, p.top + dy * this.S]; }
  // Box in page points -> box in sheet pixels [left, top, right, bottom]
  boxOnSheet(p, b) { const [ax, ay] = this.toSheet(p, b[0], b[1]), [bx, by] = this.toSheet(p, b[2], b[3]); return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)]; }

  // ---------- which pages exist on screen ----------
  #ticking = false;
  #onScroll() {
    if (this.#ticking) return;
    this.#ticking = true;
    requestAnimationFrame(() => { this.#ticking = false; if (!this.closed && !this.pinching) this.#visible(); this.emit("scroll"); });
  }
  #visible() {
    if (!this.pages.length || !this.vh || this.nap || this.pinching) return;
    const a = this.along, room = this.room, b = a + room, margin = room * 0.6;
    const from = this.indexAt(a - margin), want = new Set();
    for (let i = from; i < this.pages.length && this.pages[i].slot < b + margin; i++) want.add(this.pages[i]);
    for (const p of this.pages) if (p.el && !want.has(p) && (p.slot > b + room * 1.5 || p.slot + p.span < a - room * 1.5)) this.#unmount(p);
    for (const p of want) if (!p.el) this.#mount(p);
    this.#queue();
    this.settle();
    const now = this.current;
    if (now !== this.shown) { this.shown = now; this.emit("page", now); }
    this.rest = this.#anchor();
  }
  #mount(p) {
    const layer = c => { const g = s("g", { transform: `matrix(${p.M.join(" ")})` }), el = s("svg", { class: `lay ${c}`, viewBox: `0 0 ${p.dw} ${p.dh}`, preserveAspectRatio: "none" }); el.append(g); return { el, g }; };
    p.L = { img: layer("img"), hl: layer("hl"), ink: layer("ink"), find: layer("find") }; // shown when there is something in them, see lit()
    p.nodes = new Map();
    p.el = h(".page", { dataset: { key: p.key } }, p.L.img.el, p.L.hl.el, p.L.ink.el, p.L.find.el);
    if (p.tpl) for (const l of paper(p.tpl, p.w, p.h)) p.L.img.g.append(s("path", { d: svgD(l.path), stroke: l.color, "stroke-width": l.width, fill: "none", ...(l.dash && { "stroke-linecap": "round", "stroke-dasharray": `0 ${l.dash}` }) }));
    if (this.pinching?.p === p) p.el.classList.add("held");
    p.stand = this.#small.get(p.key) || null;
    if (p.stand) p.el.prepend(p.stand);
    this.#place(p);
    this.sheet.append(p.el);
    for (const o of this.model.onPage(p.key)) this.#draw(p, o);
    this.#drawHits(p);
    lit(p);
    this.#slots(p);
    this.emit("mount", p);
  }
  // ---------- picture boxes ----------
  // The boxes of a page: { i, rect, o } with o the picture in it, if there is one
  boxes(p) {
    const list = boxes(p.tpl || p.pp, p.w, p.h);
    if (!list.length) return [];
    const has = new Map(this.model.onPage(p.key).filter(o => o.bx !== undefined).map(o => [o.bx, o]));
    return list.map((rect, i) => ({ i, rect, o: has.get(i) || null }));
  }
  boxAt(p, x, y) { return this.boxes(p).find(({ rect: [a, b, c, d] }) => x >= a && x <= c && y >= b && y <= d); }
  // The places for text beside the pictures: the same, o is what was typed there
  notes(p) {
    const list = notes(p.tpl || p.pp, p.w, p.h);
    if (!list.length) return [];
    const has = new Map(this.model.onPage(p.key).filter(o => o.tx !== undefined).map(o => [o.tx, o]));
    return list.map((rect, i) => ({ i, rect, o: has.get(i) || null }));
  }
  noteAt(p, x, y) { return this.notes(p).find(({ rect: [a, b, c, d] }) => x >= a && x <= c && y >= b && y <= d); }
  typed(p, i) { // somebody types beside picture i (none: no longer): no "Add text" behind the letters
    this.typing = i === undefined ? null : { key: p.key, i };
    if (p.el && this.pages.includes(p)) this.#slots(p);
  }
  #slots(p) { // a button in every place where nothing is yet
    p.slots?.remove();
    p.slots = null;
    const all = [...this.boxes(p), ...this.notes(p).map(n => ({ ...n, note: true }))];
    if (!all.some(b => !b.o)) return;
    const drawn = this.model.onPage(p.key).filter(o => o.bx === undefined).map(bounds), used = ([a, b, c, d]) => drawn.some(r => { const x = (r[0] + r[2]) / 2, y = (r[1] + r[3]) / 2; return x > a && x < c && y > b && y < d; }); // somebody wrote there by hand
    const pc = (v, all) => `${v / all * 100}%`;
    p.slots = h(".slots", all.filter(b => !b.o && !(b.note && (used(b.rect) || (this.typing?.key === p.key && this.typing.i === b.i)))).map(({ i, note, rect: [a, b, c, d] }) => {
      const [ax, ay] = this.toDisplay(p, a, b), [bx, by] = this.toDisplay(p, c, d), x = Math.min(ax, bx), y = Math.min(ay, by);
      return h(".slot", { style: { left: pc(x, p.dw), top: pc(y, p.dh), width: pc(Math.abs(bx - ax), p.dw), height: pc(Math.abs(by - ay), p.dh) } },
        h("button.slotbtn", { type: "button", dataset: note ? { note: i } : { i }, "aria-label": note ? `Add text beside picture ${i + 1}` : `Add a picture to box ${i + 1}`, onclick: e => { if (!e.detail) this.emit(note ? "note" : "slot", { page: p, i }); } }, icon(note ? "text" : "camera", 26), h("span", note ? "Add text" : "Add a picture")));
    }));
    p.el.append(p.slots);
  }
  reframe(id, cr) { // while a picture is moved inside its box
    for (const p of this.pages) { const im = p.nodes?.get(id)?.querySelector("image"); if (im) ["x", "y", "width", "height"].forEach((k, i) => im.setAttribute(k, cr[i])); }
  }
  #unmount(p) {
    p.task?.cancel();
    p.dtask?.cancel();
    for (const c of [p.canvas, p.detail]) if (c) c.width = c.height = 0;
    p.el?.remove();
    p.el = p.canvas = p.detail = p.stand = p.task = p.dtask = p.nodes = p.L = p.slots = null;
    p.drawn = p.limit = 0;
    p.failed = false;
  }
  // A small copy of the page as it was drawn, for the next time it comes into sight
  async #remember(p) {
    await idle();
    if (!p.canvas || this.closed || this.nap || p.src < 0) return;
    const { width, height } = p.canvas, k = Math.min(1, Math.sqrt(SMALL / (width * height))), c = this.#small.get(p.key) || h("canvas.pdf");
    c.width = Math.round(width * k);
    c.height = Math.round(height * k);
    c.getContext("2d", { alpha: false }).drawImage(p.canvas, 0, 0, c.width, c.height);
    this.#small.delete(p.key);
    this.#small.set(p.key, c);
    this.#forget(SMALLS);
  }
  #forget(keep, key) { // all but the last ones, or the one of this page
    for (const k of key ? [key] : [...this.#small.keys()].slice(0, Math.max(0, this.#small.size - keep))) { const c = this.#small.get(k); if (c && !c.isConnected) { c.width = c.height = 0; this.#small.delete(k); } }
  }

  // ---------- drawing the PDF itself ----------
  #scaleFor(p) { return Math.min(this.S * (this.pinching?.k || 1) * this.dpr, Math.sqrt(MAXPX / (p.dw * p.dh)), p.limit || 1e9); }
  #queue() {
    if (this.closed || this.#bound !== null) return; // while a page slides in, nothing else needs the processor
    const zoom = this.pinching;
    if (zoom && isWebKit) return;
    const mid = zoom ? zoom.t0 + (this.vh / 2 - zoom.y) / zoom.k : this.along + this.room / 2, off = p => Math.abs(p.slot + p.span / 2 - mid), other = (p, scale) => Math.abs(this.#scaleFor(p) / (scale || 1e-6) - 1) > 0.02;
    for (const p of this.pages) if (p.task && (!p.el || (!zoom && (p.drawn || p.stand) && p.task.scale && other(p, p.task.scale)))) p.task.cancel(); // gone, or zoomed meanwhile
    const jobs = this.pages.filter(p => p.el && p.src >= 0 && !p.task && !p.failed && (zoom ? !p.drawn && !p.stand : other(p, p.drawn))).sort((a, b) => off(a) - off(b));
    while (this.#jobs < 2 && jobs.length) this.#render(jobs.shift());
  }
  async #render(p) {
    this.#jobs++;
    const scale = this.#scaleFor(p), canvas = h("canvas.pdf");
    let cancelled = false;
    p.task = { scale, cancel: () => { cancelled = true; } };
    try {
      const page = await this.pdf.page(p.src);
      if (cancelled || !p.el) return;
      const viewport = page.getViewport({ scale, rotation: p.rot });
      canvas.width = Math.round(p.dw * scale);
      canvas.height = Math.round(p.dh * scale);
      const task = this.pdf.render(page, canvas, viewport);
      p.task = { scale, cancel: () => { cancelled = true; task.cancel(); } };
      await task.promise;
      if (cancelled || !p.el) return;
      const old = [p.stand, p.canvas].filter(Boolean);
      old.length ? old.at(-1).after(canvas) : p.el.prepend(canvas);
      p.canvas = canvas;
      p.stand = null;
      p.drawn = scale;
      this.#drop(old);
      if (p.detail && this.S * this.dpr <= scale * 1.08) this.#dropDetail(p);
      p.el.classList.add("ready");
      this.emit("drawn", p);
      this.#remember(p).catch(() => {});
    } catch (e) {
      if (e instanceof RenderingCancelledException || cancelled) return;
      console.warn(`page ${p.src + 1}`, e);
      if (scale > 0.6 && (p.limit || 9e9) > 0.6) p.limit = scale / 2; // out of memory perhaps: once more, with less detail
      else { p.failed = true; p.el?.classList.add("broken"); }
    } finally {
      if (canvas !== p.canvas) canvas.width = canvas.height = 0;
      p.task = null;
      this.#jobs--;
      this.#queue();
    }
  }
  // Pictures that were replaced: they stay below the new one until that is surely on the screen. Else the page would blink.
  #drop(old) {
    const small = new Set(this.#small.values());
    requestAnimationFrame(() => requestAnimationFrame(() => { for (const c of old) if (!this.pages.some(p => p.stand === c)) { c.remove(); if (!small.has(c)) c.width = c.height = 0; } }));
  }
  // Zoomed in further than a whole-page picture allows: draw just the visible part at full sharpness.
  async #sharpen() {
    if (this.closed || this.pinching || this.nap) return;
    const a = this.scroll.scrollTop, l = this.scroll.scrollLeft, full = this.S * this.dpr;
    for (const p of this.pages) {
      if (!p.el || p.src < 0 || p.failed) continue;
      const x0 = Math.max(0, l - p.left) / this.S, y0 = Math.max(0, a - p.top) / this.S, x1 = Math.min(p.dw, (l + this.vw - p.left) / this.S), y1 = Math.min(p.dh, (a + this.vh - p.top) / this.S);
      if (full <= this.#scaleFor(p) * 1.08 || x1 <= x0 || y1 <= y0) { p.dtask?.cancel(); if (p.detail && !p.task) this.#dropDetail(p); continue; }
      const box = [x0, y0, x1, y1].map(v => Math.round(v * 4) / 4).join() + full;
      if (p.detail?.box === box || p.dtask?.box === box) continue;
      p.dtask?.cancel();
      const canvas = h("canvas.detail", { style: { left: `${x0 / p.dw * 100}%`, top: `${y0 / p.dh * 100}%`, width: `${(x1 - x0) / p.dw * 100}%`, height: `${(y1 - y0) / p.dh * 100}%` } });
      canvas.box = box;
      canvas.width = Math.round((x1 - x0) * full);
      canvas.height = Math.round((y1 - y0) * full);
      let mine = null;
      try {
        const page = await this.pdf.page(p.src);
        if (!p.el) return;
        const task = this.pdf.render(page, canvas, page.getViewport({ scale: full, rotation: p.rot }), [1, 0, 0, 1, -x0 * full, -y0 * full]);
        mine = p.dtask = { box, cancel: () => task.cancel() };
        await task.promise;
        if (!p.el || p.dtask !== mine || this.S * this.dpr !== full) { canvas.width = 0; continue; }
        const old = p.detail; // the one before stays until now, stretched with its page
        old ? old.after(canvas) : p.canvas ? p.canvas.after(canvas) : p.stand ? p.stand.after(canvas) : p.el.prepend(canvas);
        p.detail = canvas;
        if (old) this.#drop([old]);
      } catch (e) { canvas.width = 0; if (!(e instanceof RenderingCancelledException)) console.warn(e); } finally { if (p.dtask === mine) p.dtask = null; }
    }
  }
  #dropDetail(only) { for (const p of only ? [only] : this.pages) { p.dtask?.cancel(); p.dtask = null; if (p.detail) { p.detail.remove(); p.detail.width = p.detail.height = 0; p.detail = null; } } }

  // ---------- annotations ----------
  changed(ids) {
    if (this.closed) return;
    let structure = false;
    const boxed = new Set();
    for (const id of ids) {
      const o = this.model.objs.get(id);
      if (!o) continue;
      if (id.startsWith("pg:")) { structure = true; continue; }
      if (o.p) boxed.add(o.p);
      for (const p of this.pages) if (p.nodes?.has(id)) { p.nodes.get(id).remove(); p.nodes.delete(id); }
      if (o.gone || !o.p) continue;
      const p = this.pages.find(q => q.key === o.p);
      if (p?.el) this.#draw(p, o);
    }
    if (structure) { this.relist(); this.#visible(); }
    for (const p of this.pages) if (p.el) { lit(p); if ((p.tpl || p.pp) && boxed.has(p.key)) this.#slots(p); }
    this.emit("ink", ids);
  }
  #draw(p, o) {
    const el = this.node(o);
    if (!el) return;
    const under = o.k === "img" ? "img" : (o.k === "hl" || o.k === "mark" && o.m === "hl") && o.b !== "n" ? "hl" : "ink", g = p.L[under].g;
    el._z = o.b === "n" ? o.z - 1e13 : o.z; // highlights on dark pages lie below the handwriting
    let next = null;
    for (let c = g.lastElementChild; c && c._z > el._z; c = c.previousElementSibling) next = c;
    g.insertBefore(el, next);
    p.nodes.set(o.id, el);
  }
  node(o) {
    if (o.k === "text") {
      const g = s("g", { transform: `translate(${o.x} ${o.y}) rotate(${o.r || 0})`, class: "text" });
      if (o.bg) g.append(s("rect", { width: o.wd, height: boxHeight(o), fill: o.bg }));
      const t = s("text", { "font-size": o.fs, fill: o.c, "font-family": NOTE_FONT });
      (o.ln || [o.t]).forEach((line, i) => { const l = s("tspan", { x: 0, y: o.fs * (BASE + i * LINE) }); l.textContent = line || " "; t.append(l); });
      g.append(t);
      return g;
    }
    if (o.k === "img") {
      const [x, y, width, height] = o.cr || [0, 0, o.wd, o.ht], im = s("image", { x, y, width, height, preserveAspectRatio: "none" }), g = s("g", { transform: `translate(${o.x} ${o.y}) rotate(${o.r || 0})` });
      this.picture(o.a).then(b => { if (b) im.setAttribute("href", this.#url(o.a, b)); }).catch(() => {});
      if (o.cr) { const frame = s("svg", { width: o.wd, height: o.ht }); frame.append(im); g.append(frame); } else g.append(im); // the inner svg cuts off what lies outside the box
      return g;
    }
    const p = paint(o);
    return p && s("path", { d: svgD(p.path), fill: p.fill || "none", "fill-opacity": p.fillAlpha, stroke: p.stroke, "stroke-width": p.width, "stroke-linecap": p.cap, "stroke-linejoin": "round", opacity: p.alpha });
  }
  static urls = new Map();
  #url(id, blob) { if (!Viewer.urls.has(id)) Viewer.urls.set(id, URL.createObjectURL(blob)); return Viewer.urls.get(id); }
  pictureArrived(id) { this.changed([...this.model.objs.values()].filter(o => o.a === id && !o.gone).map(o => o.id)); }
  ghost(ids, on) { for (const p of this.pages) if (p.nodes) for (const id of ids) p.nodes.get(id)?.classList.toggle("ghost", on); }
  nudge(ids, transform) { for (const p of this.pages) if (p.nodes) for (const id of ids) { const el = p.nodes.get(id); if (!el) continue; el._t ??= el.getAttribute("transform") || ""; if (transform === null) { el._t ? el.setAttribute("transform", el._t) : el.removeAttribute("transform"); el._t = undefined; } else el.setAttribute("transform", `${transform} ${el._t}`); } }

  // Average brightness of the page under some points: highlights on dark slides need another look
  dark(p, pts) {
    if (!p.canvas) return false;
    const ctx = p.canvas.getContext("2d");
    let sum = 0, n = 0;
    for (const [x, y] of pts) {
      const [dx, dy] = this.toDisplay(p, x, y), px = Math.round(dx * p.drawn), py = Math.round(dy * p.drawn);
      if (px < 0 || py < 0 || px >= p.canvas.width || py >= p.canvas.height) continue;
      const d = ctx.getImageData(px, py, 1, 1).data;
      sum += d[0] * 0.3 + d[1] * 0.59 + d[2] * 0.11; n++;
    }
    return n > 0 && sum / n < 95;
  }

  // ---------- drawing in progress, on the transparent layer above everything ----------
  #dirty = null;
  sketch(p, draw, blend) {
    const { ctx, liveK: k } = this;
    this.clearLive();
    this.live.style.mixBlendMode = blend || "normal";
    const r = this.scroll.getBoundingClientRect(), hr = this.host.getBoundingClientRect(), S = this.S * k, [a, b, c, d, e, f] = p.M;
    const ox = (r.left - hr.left + p.left - this.scroll.scrollLeft) * k, oy = (r.top - hr.top + p.top - this.scroll.scrollTop) * k;
    ctx.save();
    ctx.beginPath();
    ctx.rect(ox, oy, p.dw * S, p.dh * S);
    ctx.clip();
    ctx.transform(a * S, b * S, c * S, d * S, e * S + ox, f * S + oy);
    draw(ctx, drawOn);
    ctx.restore();
    this.#dirty = true;
  }
  clearLive() { if (this.#dirty) { this.ctx.clearRect(0, 0, this.live.width, this.live.height); this.#dirty = null; } }

  // ---------- text on a page ----------
  geo(p) {
    if (p.src < 0) return Promise.resolve(new TextGeo("", []));
    let g = this.#geo.get(p.src);
    if (!g) {
      g = (async () => {
        const t = await this.text(), info = this.infos[p.src], o = t?.o?.[p.src];
        if (o) return TextGeo.fromOcr({ t: t.p[p.src], words: o.words }, ocrBack(o.rot, info.w, info.h));
        return TextGeo.fromPdf(await (await this.pdf.page(p.src)).getTextContent(), info.view, info.unit);
      })();
      g.catch(() => this.#geo.delete(p.src));
      this.#geo.set(p.src, g);
    }
    return g;
  }
  textChanged() { this.#geo.clear(); }

  // ---------- search hits and selected text ----------
  setHits(map) { this.hits = map; for (const p of this.pages) if (p.el) this.#drawHits(p); }
  #drawHits(p) {
    const f = this.hits.get(p.key), out = [];
    f?.quads.forEach((qs, i) => { for (const q of qs) out.push(s("polygon", { points: quadPoints(q), class: i === f.now ? "now" : "" })); });
    p.L.find.g.replaceChildren(...out, ...(this.picked?.page === p ? this.picked.quads.map(q => s("polygon", { points: quadPoints(q), class: "sel" })) : []));
    lit(p);
  }
  pick(page, quads) { const old = this.picked?.page; this.picked = quads?.length ? { page, quads } : null; for (const p of new Set([old, page])) if (p?.el) this.#drawHits(p); }
}
const lit = p => { for (const { el, g } of Object.values(p.L)) el.classList.toggle("lit", !!g.firstChild); }; // an empty layer as large as the page only costs memory
const quadPoints = q => `${q[0]},${q[1]} ${q[2]},${q[3]} ${q[4]},${q[5]} ${q[6]},${q[7]}`;
