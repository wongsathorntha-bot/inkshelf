// Shows the pages: layout, zoom, scrolling, drawing PDF pages and the annotations on top of them.
// Pages run either in one long column ("y") or side by side, one at a time ("x"). Sideways every page has a slot at least as
// wide as the screen, and the screen always comes to rest inside one slot.
import { Emitter, h, s, clamp, debounce, isTouch } from "./util.js";
import { paint, svgD, drawOn, boxHeight, paper, boxes, NOTE_FONT, LINE, BASE } from "./objects.js";
import { icon } from "./ui.js";
import { pageList } from "./model.js";
import { TextGeo } from "./text.js";
import { ocrBack, RenderingCancelledException } from "./pdfdoc.js";

const GAP = 14, PAD = 12, TAIL = 62; // the tail leaves room for the button that adds a page
export const PULL = 88; // this far past the last page, letting go adds a page
const MAXPX = isTouch ? 5.6e6 : 15e6; // picture size limit per page: iPads run out of canvas memory beyond this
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

  constructor(host, { pdf, model, picture, text, flow = "y" }) {
    super();
    Object.assign(this, { host, pdf, model, picture, text, flow });
    this.sheet = h(".sheet");
    this.scroll = h(".scroll", { tabIndex: 0 }, this.sheet);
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
    this.halt();
    this.settle.cancel();
    if (this.pinching) this.pinchEnd();
    this.nap = this.spot;
    for (const p of this.pages) this.#unmount(p);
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
    this.off();
    this.ro.disconnect();
    for (const p of this.pages) this.#unmount(p);
    this.live.width = this.live.height = 0;
  }

  // ---------- layout ----------
  relist() {
    const old = new Map(this.pages.map(p => [p.key, p])), keep = this.#anchor();
    this.pages = pageList(this.model, this.pdf.count).map(p => {
      const i = p.src >= 0 ? this.infos[p.src] : { w: p.w, h: p.h, rot: 0 }, rot = (i.rot + p.turn) % 360, side = rot % 180 !== 0;
      const n = { ...p, w: i.w, h: i.h, rot, dw: side ? i.h : i.w, dh: side ? i.w : i.h, M: MATRIX(rot, i.w, i.h) };
      const o = old.get(p.key);
      if (o && o.rot === rot && o.w === n.w && o.h === n.h && o.tpl === n.tpl && o.pp === n.pp) { old.delete(p.key); return Object.assign(o, n); }
      return n;
    });
    for (const p of old.values()) this.#unmount(p);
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
      let y = PAD;
      this.wide = Math.max(this.vw, Math.ceil(this.widest * this.S) + PAD * 2);
      for (const p of this.pages) {
        p.slot = p.top = y;
        p.span = Math.round(p.dh * this.S) + GAP;
        p.left = Math.round((this.wide - p.dw * this.S) / 2);
        y += p.span;
        if (p.el) this.#place(p);
      }
      this.tall = y - GAP + TAIL;
    }
    this.sheet.style.width = `${this.wide}px`;
    this.sheet.style.height = `${this.tall}px`;
    this.emit("layout");
  }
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
  fit() { const k = this.#anchor(); this.S = this.#fitScale(); this.layout(); if (k) this.#restore(k); this.#visible(); this.emit("zoom"); }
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
    const a = this.along, b = a + this.room, gap = this.flow === "x" ? 0 : GAP;
    if (gap && this.#far > 4 && a >= this.#far - 3) return this.pages.length - 1; // several small pages fit on the screen, and this is the end
    let best = 0, most = -1;
    for (let i = this.indexAt(a); i < this.pages.length && this.pages[i].slot < b; i++) { const p = this.pages[i], v = Math.min(b, p.slot + p.span - gap) - Math.max(a, p.slot); if (v > most) { most = v; best = i; } }
    return best;
  }
  goTo(i, { x, y = 0, smooth = false, low = false } = {}) { // x, y: a place on the page that should be in sight
    i = clamp(i, 0, this.pages.length - 1);
    const p = this.pages[i];
    if (!p) return;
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
  finish() { const i = this.#bound; this.halt(); if (i !== null) this.goTo(i); } // somebody starts to write while the page still slides in
  halt() { cancelAnimationFrame(this.#frame); this.#frame = 0; this.#bound = null; if (this.over && !this.#hold) this.#stretch(0); }
  grab() {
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
    this.slack = this.pinching ? over : px; // how far the pages are off their place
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
  zoomTo(S, cx = this.vw / 2, cy = this.vh / 2) { this.pinchStart(cx, cy); this.pinchMove(cx, cy, S / this.S); this.pinchEnd(); }
  pinchStart(cx, cy) {
    this.halt();
    this.#hold = null;
    const x = this.scroll.scrollLeft + cx, y = this.scroll.scrollTop + cy, i = this.indexAt(this.flow === "x" ? x : y), p = this.pages[i];
    this.pinching = { x, y, p, px: (x - p.left) / this.S, py: (y - p.top) / this.S, cx, cy, k: 1 };
  }
  pinchMove(cx, cy, k) {
    const q = this.pinching;
    q.k = clamp(this.S * k, 0.18, 8) / this.S;
    q.cx = cx; q.cy = cy;
    this.sheet.style.transform = `translate(${this.scroll.scrollLeft + cx - q.x * q.k}px,${this.scroll.scrollTop + cy - q.y * q.k}px) scale(${q.k})`;
    const past = (this.flow === "x" ? q.x - cx : q.y - cy) - Math.max(0, this.#far); // two fingers can pull past the last page too
    this.#stretch(Math.abs(q.k - 1) < 0.12 && past > 24 ? past : 0);
  }
  pinchEnd() {
    const q = this.pinching;
    this.pinching = null;
    this.sheet.style.transform = "";
    if (!q) return;
    const pulled = this.over >= PULL;
    if (this.over) this.#stretch(0);
    this.S *= q.k;
    if (Math.abs(this.S / this.#fitScale() - 1) < 0.03) this.S = this.#fitScale();
    this.#dropDetail();
    this.layout();
    const x = q.p.left + q.px * this.S - q.cx, y = q.p.top + q.py * this.S - q.cy;
    this.scroll.scrollLeft = x;
    this.scroll.scrollTop = y;
    this.#visible();
    this.emit("zoom");
    if (pulled) this.emit("pulled");
    else if (this.flow === "x") { this.#hold = { x: clamp(x, 0, Math.max(0, this.#far)), y, page: q.p }; this.drop(); }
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
    if (!this.pages.length || !this.vh || this.nap) return;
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
    p.L = { img: layer("img"), hl: layer("hl"), ink: layer("ink"), find: layer("find") };
    p.nodes = new Map();
    p.el = h(".page", { dataset: { key: p.key } }, p.L.img.el, p.L.hl.el, p.L.ink.el, p.L.find.el);
    if (p.tpl) for (const l of paper(p.tpl, p.w, p.h)) p.L.img.g.append(s("path", { d: svgD(l.path), stroke: l.color, "stroke-width": l.width, fill: "none", ...(l.dash && { "stroke-linecap": "round", "stroke-dasharray": `0 ${l.dash}` }) }));
    this.#place(p);
    this.sheet.append(p.el);
    for (const o of this.model.onPage(p.key)) this.#draw(p, o);
    this.#drawHits(p);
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
  #slots(p) { // a button in every empty box
    p.slots?.remove();
    p.slots = null;
    const free = this.boxes(p).filter(b => !b.o);
    if (!free.length) return;
    const pc = (v, all) => `${v / all * 100}%`;
    p.slots = h(".slots", free.map(({ i, rect: [a, b, c, d] }) => {
      const [ax, ay] = this.toDisplay(p, a, b), [bx, by] = this.toDisplay(p, c, d), x = Math.min(ax, bx), y = Math.min(ay, by);
      return h(".slot", { style: { left: pc(x, p.dw), top: pc(y, p.dh), width: pc(Math.abs(bx - ax), p.dw), height: pc(Math.abs(by - ay), p.dh) } },
        h("button.slotbtn", { type: "button", dataset: { i }, "aria-label": `Add a picture to box ${i + 1}`, onclick: e => { if (!e.detail) this.emit("slot", { page: p, i }); } }, icon("camera", 26), h("span", "Add a picture")));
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
    p.el = p.canvas = p.detail = p.task = p.dtask = p.nodes = p.L = p.slots = null;
    p.drawn = 0;
  }

  // ---------- drawing the PDF itself ----------
  #scaleFor(p) { return Math.min(this.S * this.dpr, Math.sqrt(MAXPX / (p.dw * p.dh))); }
  #queue() {
    if (this.closed || this.#bound !== null) return; // while a page slides in, nothing else needs the processor
    const mid = this.along + this.room / 2, off = p => Math.abs(p.slot + p.span / 2 - mid);
    const jobs = this.pages.filter(p => p.el && p.src >= 0 && !p.task && Math.abs(this.#scaleFor(p) / (p.drawn || 1e-6) - 1) > 0.02 && !p.failed).sort((a, b) => off(a) - off(b));
    for (const p of this.pages) if (p.task && !p.el) p.task.cancel();
    while (this.#jobs < 2 && jobs.length) this.#render(jobs.shift());
  }
  async #render(p) {
    this.#jobs++;
    const scale = this.#scaleFor(p), canvas = h("canvas.pdf");
    let cancelled = false;
    p.task = { cancel: () => { cancelled = true; } };
    try {
      const page = await this.pdf.page(p.src);
      if (cancelled || !p.el) return;
      const viewport = page.getViewport({ scale, rotation: p.rot });
      canvas.width = Math.round(p.dw * scale);
      canvas.height = Math.round(p.dh * scale);
      const task = this.pdf.render(page, canvas, viewport);
      p.task = { cancel: () => { cancelled = true; task.cancel(); } };
      await task.promise;
      if (cancelled || !p.el) return;
      if (p.canvas) { p.canvas.replaceWith(canvas); p.canvas.width = p.canvas.height = 0; } else p.el.prepend(canvas);
      p.canvas = canvas;
      p.drawn = scale;
      p.el.classList.add("ready");
      this.emit("drawn", p);
    } catch (e) {
      if (!(e instanceof RenderingCancelledException) && !cancelled) { console.warn(`page ${p.src + 1}`, e); p.failed = true; p.el?.classList.add("broken"); }
    } finally {
      if (canvas !== p.canvas) canvas.width = canvas.height = 0;
      p.task = null;
      this.#jobs--;
      this.#queue();
    }
  }
  // Zoomed in further than a whole-page picture allows: draw just the visible part at full sharpness.
  async #sharpen() {
    if (this.closed || this.pinching) return;
    const a = this.scroll.scrollTop, l = this.scroll.scrollLeft, full = this.S * this.dpr;
    for (const p of this.pages) {
      if (!p.el || p.src < 0 || p.failed) continue;
      const x0 = Math.max(0, l - p.left) / this.S, y0 = Math.max(0, a - p.top) / this.S, x1 = Math.min(p.dw, (l + this.vw - p.left) / this.S), y1 = Math.min(p.dh, (a + this.vh - p.top) / this.S);
      if (full <= this.#scaleFor(p) * 1.08 || x1 <= x0 || y1 <= y0) { if (p.detail) this.#dropDetail(p); continue; }
      const box = [x0, y0, x1, y1].map(v => Math.round(v * 4) / 4).join();
      if (p.detail?.box === box + full) continue;
      p.dtask?.cancel();
      const canvas = h("canvas.detail", { style: { left: `${x0 / p.dw * 100}%`, top: `${y0 / p.dh * 100}%`, width: `${(x1 - x0) / p.dw * 100}%`, height: `${(y1 - y0) / p.dh * 100}%` } });
      canvas.box = box + full;
      canvas.width = Math.round((x1 - x0) * full);
      canvas.height = Math.round((y1 - y0) * full);
      try {
        const page = await this.pdf.page(p.src);
        if (!p.el) return;
        const task = (p.dtask = this.pdf.render(page, canvas, page.getViewport({ scale: full, rotation: p.rot }), [1, 0, 0, 1, -x0 * full, -y0 * full]));
        await task.promise;
        if (!p.el || p.dtask !== task || this.S * this.dpr !== full) { canvas.width = 0; continue; }
        const old = p.detail;
        p.canvas ? p.canvas.after(canvas) : p.el.prepend(canvas);
        p.detail = canvas;
        if (old) { old.remove(); old.width = old.height = 0; }
      } catch (e) { canvas.width = 0; if (!(e instanceof RenderingCancelledException)) console.warn(e); }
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
      if (o.p && (o.gone || o.k === "img")) boxed.add(o.p);
      for (const p of this.pages) if (p.nodes?.has(id)) { p.nodes.get(id).remove(); p.nodes.delete(id); }
      if (o.gone || !o.p) continue;
      const p = this.pages.find(q => q.key === o.p);
      if (p?.el) this.#draw(p, o);
    }
    if (structure) { this.relist(); this.#visible(); }
    for (const p of this.pages) if (p.el && (p.tpl || p.pp) && boxed.has(p.key)) this.#slots(p);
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
  }
  pick(page, quads) { const old = this.picked?.page; this.picked = quads?.length ? { page, quads } : null; for (const p of new Set([old, page])) if (p?.el) this.#drawHits(p); }
}
const quadPoints = q => `${q[0]},${q[1]} ${q[2]},${q[3]} ${q[4]},${q[5]} ${q[6]},${q[7]}`;
