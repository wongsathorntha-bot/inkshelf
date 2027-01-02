// Shows the pages: layout, zoom, scrolling, drawing PDF pages and the annotations on top of them.
// Pages run either in one long column ("y") or sideways, one at a time ("x"). Sideways every page has a slot at least as
// wide as the screen, and the screen always comes to rest inside one slot. There every page has a size of its own (s): it fills the screen
// in its width or its height, as it was chosen (fits), and that is the size it returns to. A pinch may go a little smaller. S is the size of the page that is on the screen.
// In a column the pages join into one long sheet: no gap, only a thin line where the next page begins, and what is written runs on over it.
// Several pages can be seen at once: two beside each other (1 x 2), or four (2 x 2). Then a column has rows of two pages, and a slot
// holds two or four. Such a group of pages shares its place along the way (slot, span).
import { Wet } from "./wet.js?91";
import { Emitter, h, s, clamp, debounce, idle, ink, meter, isTouch, isIOS, isWebKit, fastScreen, noteBeat, paintSlice } from "./util.js";
import { paint, svgD, drawOn, boxHeight, boxInner, bounds, hit, stacked, NOTE_FONT, LINE, BASE } from "./objects.js?91";
import { paper, boxes, notes, ruled, isDark, toneOf } from "./paper.js";
import { icon } from "./ui.js";
import { pageList } from "./model.js";
import { TextGeo } from "./text.js";
import { svgRich } from "./rich.js";
import { cssFont, family } from "./type.js";
import { isEmpty } from "./flow.js";
import { ocrBack, RenderingCancelledException } from "./pdfdoc.js";

const GAP = 14, PAD = 12, TAIL = 62; // GAP between pages seen at once, when they fit the screen; the tail leaves room for the button that adds a page
const LEAST = 0.12, MOST = 8, SEEN = 6; // the smallest and the largest zoom. In a column at least so many pages, one below the other, can be seen at once
const LEAVE = 0.12, PUSH = 0.3; // how far fingers go on (as a logarithm: 13 and 35 percent) until the zoom leaves page width
export const PULL = 88; // this far past the last page, letting go adds a page
const MAXPX = isTouch ? 5.6e6 : 15e6; // picture size limit per page: iPads run out of canvas memory beyond this
const SMALL = 2e5, SMALLS = isIOS ? 28 : 40; // the small pictures of pages already seen: how large, how many
export const MATRIX = (rot, w, ht) => (rot === 90 ? [0, 1, -1, 0, ht, 0] : rot === 180 ? [-1, 0, 0, -1, w, ht] : rot === 270 ? [0, -1, 1, 0, 0, w] : [1, 0, 0, 1, 0, 0]);

export const GRID = { 1: [1, 1], 2: [1, 2], 3: [2, 1], 4: [2, 2] }; // settings.up: [rows, columns] of pages seen at once
export class Viewer extends Emitter {
  pages = [];
  S = 1;            // screen pixels per page point
  infos = [];       // size of every original page
  hits = new Map(); // page key -> search hits { quads:[...], now:index }
  pinching = null;
  flow = "y";
  up = 1;           // how many pages are seen at once, see GRID
  full = false;     // in a column one page is as wide as the screen, also on a large one
  lock = false;     // in a column zooming stops at page width before it goes on
  fits = "page";    // sideways a "page" fits as a whole, or it is as "wide" or as "high" as the screen
  over = 0;         // pixels pulled past the last page (or, negative, the first)
  slack = 0;        // the same on the screen, where it follows less and less
  nap = null;       // while another PDF is in front: where this one was
  #carry = 0;
  #hold = null;     // a drag in progress: { x, y, page, way }
  #base = null;     // sideways: the page that S belongs to
  #bent = false;    // sideways: not all pages lie at the same height, see #meet
  #frame = 0;       // the animation after letting go
  #jobs = 0;
  #held = [];       // pages half drawn, waiting until somebody has finished writing
  #speed = 0;       // how fast the pages go by, in pixels per millisecond
  #seenAt = { t: 0, v: 0 };
  #geo = new Map();
  #typed = new WeakMap(); // the same for pages to type on
  #small = new Map(); // page key -> a small picture of a page seen before, shown until the page is drawn again
  #live = new Set(); // pages that are on the screen: scrolling must not look at the rest of the book
  #byKey = new Map(); // page key -> page, so a stroke does not search the whole book
  #origin = null; // where the page area sits on the screen. Measuring it forces a layout, so a stroke reuses it
  #loose = null; // page numbers whose pictures can be dropped once nothing shows them
  #dropAt = 0;

  constructor(host, { pdf, model, picture, text, flow = "y", up = 1, full = false, lock = false, fits = "page" }) {
    super();
    Object.assign(this, { host, pdf, model, picture, text, flow, up, full, lock, fits });
    this.sheet = h(".sheet", (this.leaves = h(".leaves"))); // the pages, in their order, below everything that belongs to a selection
    this.corner = h("i.corner"); // holds the scroll range open while the sheet is stretched: else the browser would move the pages
    this.scroll = h(".scroll", { tabIndex: 0 }, this.sheet, this.corner);
    this.live = h("canvas.live");
    this.tip = h("canvas.tip"); // the stroke while zoomed: only as large as the screen, never the whole page
    host.replaceChildren(this.scroll, this.live, this.tip);
    this.ctx = this.live.getContext("2d");
    this.wet = new Wet(this);
    this.scroll.addEventListener("scroll", () => this.#onScroll(), { passive: true });
    this.scroll.addEventListener("scrollend", () => this.#snap()); // after dragging the scroll bar
    this.host.classList.toggle("across", flow === "x");
    this.settle = debounce(() => { this.#speed = 0; if (!("onscrollend" in window)) this.#snap(); this.#release(); this.#peek(); this.sharpenSoon(); }, 170);
    this.sharpenSoon = debounce(() => { if (!this.#rushed()) this.#sharpen(); }, 220);
    this.ro = new ResizeObserver(() => this.#resized());
    this.ro.observe(host);
    this.#watch();
    this.off = model.on("change", ({ ids }) => this.changed(ids));
  }
  async init({ page = 0, spot } = {}) {
    const n = this.pdf.count, here = clamp(page, 0, Math.max(0, n - 1)), known = new Set();
    const take = async i => {
      if (i < 0 || i >= n || known.has(i) || this.closed) return false;
      let info;
      try { info = await this.pdf.info(i); } catch { return false; }
      if (this.closed) return false;
      const was = this.infos[i];
      this.infos[i] = info;
      known.add(i);
      return !was || was.w !== info.w || was.h !== info.h || was.rot !== info.rot;
    };
    const first = await this.pdf.info(here); // the page being opened, not every page in the book
    this.infos = Array(n).fill(first);
    known.add(here);
    const around = [];
    for (let d = 1; d <= 2; d++) { if (here - d >= 0) around.push(here - d); if (here + d < n) around.push(here + d); }
    await Promise.all(around.map(take));
    this.#measure();
    this.relist();
    this.fit();
    this.goTo(clamp(page, 0, this.pages.length - 1));
    if (spot) this.#spotTo(spot);
    this.#sizes(here, take);
  }
  // The other pages take the size of the one that is open until their own size arrives. Same-size pages never move.
  #sizes(here, take) {
    const n = this.pdf.count;
    (async () => {
      let changed = 0;
      for (let d = 3; d < n && !this.closed; d++) {
        if (this.writing || this.pinching || this.#hold) await new Promise(r => setTimeout(r, 280));
        for (const i of [here - d, here + d]) if (await take(i)) changed++;
        if (changed && !this.#rushed() && !this.nap && (d % 16 === 15 || d + 1 >= n)) { changed = 0; this.relist(); }
        if (d % 8 === 7) await new Promise(r => setTimeout(r, 0));
      }
      if (changed && !this.closed && !this.nap) this.relist();
    })().catch(() => {});
  }
  // Another PDF comes to the front: the pages leave the screen, and their pictures give the memory back. wake() puts everything where it was.
  get spot() { return this.nap || { at: this.rest || this.#anchor(), S: this.S, fitted: this.fitted, flow: this.flow, up: this.up }; }
  sleep() {
    this.finish();
    this.settle.cancel();
    this.sharpenSoon?.cancel();
    this.#peek.cancel();
    this.wet.dry();
    this.#resume();
    this.nap = this.spot;
    for (const p of this.pages) this.#unmount(p);
    this.#forget(4); // the last ones are there at once when it comes back
    this.wet.close();
    this.live.width = this.live.height = 0;
    this.tip.width = this.tip.height = 0;
  }
  wake(how) { // how: { flow, up, full, lock, fits } as they are set now
    const spot = this.nap;
    this.nap = null;
    if (!spot || this.closed) return;
    Object.assign(this, how);
    const { flow } = this;
    this.host.classList.toggle("across", flow === "x");
    this.#measure();
    this.#spotTo(spot);
    this.emit("zoom");
  }
  #spotTo({ at, S, fitted, flow, up = 1 }) {
    const p = at && this.#byKey.get(at.key);
    const same = flow === this.flow && up === this.up, i = p ? p.i : -1;
    this.#base = this.pages[i] || null;
    this.S = !same ? this.#fitScale() : fitted ? this.#sized(fitted) : clamp(S, this.least, MOST);
    this.layout();
    if (i < 0) this.goTo(clamp(this.current, 0, this.pages.length - 1)); else if (same) { this.#restore(at); this.#visible(); } else this.goTo(i);
  }
  close() {
    this.closed = true;
    clearTimeout(this.#calm);
    clearTimeout(this.#dropAt);
    this.wet.close();
    this.#peek.cancel();
    this.halt();
    cancelAnimationFrame(this.#flight);
    this.pinching = null;
    this.off();
    this.ro.disconnect();
    if (this.screen) this.screen.onchange = null;
    for (const p of this.pages) this.#unmount(p);
    this.#forget(0);
    this.live.width = this.live.height = 0;
    this.tip.width = this.tip.height = 0;
  }

  // ---------- layout ----------
  relist() {
    this.land();
    const old = new Map(this.pages.map(p => [p.key, p])), keep = this.#anchor(), across = this.flow === "x", held = across && !!keep && this.fitted, at = this.#here?.key;
    this.pages = pageList(this.model, this.pdf.count).map(p => {
      const i = p.src >= 0 ? this.infos[p.src] : { w: p.w, h: p.h, rot: 0 }, rot = (i.rot + p.turn) % 360, side = rot % 180 !== 0;
      const n = { ...p, w: i.w, h: i.h, rot, dw: side ? i.h : i.w, dh: side ? i.w : i.h, M: MATRIX(rot, i.w, i.h) };
      const o = old.get(p.key);
      if (o && o.rot === rot && o.w === n.w && o.h === n.h && o.tpl === n.tpl && o.pp === n.pp && o.pc === n.pc && o.fl === n.fl && o.src === n.src) { old.delete(p.key); return Object.assign(o, n); }
      return n;
    });
    for (const p of old.values()) { this.#unmount(p); this.#forget(0, p.key); }
    this.pages.forEach((p, i) => { p.i = i; });
    this.#byKey = new Map(this.pages.map(p => [p.key, p]));
    this.widest = Math.max(...this.pages.map(p => p.dw));
    this.tallest = Math.max(...this.pages.map(p => p.dh));
    this.#base = this.#byKey.get(at) || null;
    if (across) this.S = held ? this.#fitScale() : Math.max(this.S, this.#fitScale());
    this.layout();
    if (keep) this.#restore(keep);
    this.emit("pages");
  }
  get rows() { return GRID[this.up][0]; }
  get cols() { return GRID[this.up][1]; }
  get many() { return this.rows * this.cols; } // pages on the screen
  get group() { return this.flow === "x" ? this.many : this.cols; } // so many pages have the same place along the way
  first(i) { return i - (i % this.group); } // the first page of the group of page i
  next(i) { return this.first(i) + this.group; } // and of the one after it
  get joined() { return this.flow === "y" && this.cols === 1; } // one long sheet
  get pad() { return this.joined && this.vw < 1000 ? 0 : PAD; } // above the first page. On a small screen a long sheet begins at its edge
  get side() { return this.joined ? 0 : PAD; } // left and right of the pages. A long sheet can be as wide as the screen
  layout() {
    // The gaps grow and shrink with the pages. So zooming is one plain stretch, and nothing shifts when it is over.
    this.wet.dry();
    const S = this.S, across = this.flow === "x", { cols, group: n, pages } = this, u = 1 / Math.max(0.05, this.#usual()), joined = this.joined, gap = joined ? 0 : GAP * u, groups = [];
    const more = across ? S / this.#fitScale() : 1; // sideways: how much larger than the screen the pages are
    let way = across ? 0 : this.pad * u; // along the way: in points in a column, in pixels sideways
    for (let i = 0; i < pages.length; i += n) {
      const all = pages.slice(i, i + n), lines = all.length > 1 || cols > 1 ? Array.from({ length: Math.ceil(all.length / cols) }, (_, k) => all.slice(k * cols, (k + 1) * cols)) : [all];
      const wide = Math.max(...all.map(p => p.dw)), hs = lines.map(l => Math.max(...l.map(p => p.dh))), full = n / cols;
      while (hs.length < full) hs.push(hs[0]); // the last one may be half empty: its pages stay at the top
      const fit = across ? this.#fill(wide, hs) : 0, between = across ? GAP / fit : gap;
      const high = hs.reduce((a, b) => a + b, between * (full - 1)), g = { all, high, wide: cols > 1 ? 2 * wide + between : wide, s: across ? fit * more : S }; // in points, and the size
      let y = across ? -high / 2 : way;
      lines.forEach((l, k) => { l.forEach((p, c) => { p.x0 = cols === 1 ? -p.dw / 2 : c ? between / 2 : -between / 2 - p.dw; p.y0 = y + (hs[k] - p.dh) / 2; }); y += hs[k] + between; }); // from the middle line
      if (!across) { g.from = way; way = y; }
      groups.push(g);
    }
    this.broad = cols > 1 ? 2 * this.widest + gap : this.widest;
    this.gap = gap * S;
    this.#bent = false;
    if (across) { const tall = groups.reduce((a, g) => Math.max(a, g.high * g.s), this.vh); this.tall = tall * 3 - this.vh * 2; } // above and below the highest page there is room to move the others up and down, see #meet
    else {
      this.wide = this.#width(S);
      this.end = way - gap;
      this.tall = Math.round(this.end * S) + TAIL;
    }
    for (const g of groups) {
      const { s } = g, slot = across ? way : this.#whole(g.from * S), span = across ? Math.max(this.vw, this.#whole(g.wide * s)) : this.#whole((g.from + g.high + gap) * S) - slot;
      for (const p of g.all) {
        Object.assign(p, { slot, span, s, broad: g.wide, high: g.high, mid: across ? this.tall / 2 : 0 });
        p.left = this.#whole((across ? slot + span / 2 : this.wide / 2) + p.x0 * s);
        p.top = this.#whole(p.mid + p.y0 * s);
        p.wd = this.#whole(p.dw * s);
        p.ht = joined ? span : this.#whole(p.wd * p.dh / p.dw); // height follows the width, so 125% and 150% on Windows do not stretch the page
        if (p.el) this.#place(p);
      }
      if (across) way += span + GAP; // the desk shows between two pages as they go by
    }
    if (across) this.wide = way - GAP;
    this.host.classList.toggle("joined", joined);
    this.sheet.style.width = `${this.wide}px`;
    this.sheet.style.height = `${this.tall}px`;
    this.corner.style.transform = `translate(${this.wide - 1}px,${this.tall - 1}px)`;
    this.emit("layout");
  }
  #width(S) { return Math.max(this.vw, Math.ceil(this.broad * S - 0.01) + this.side * 2); }
  get lastBox() { // the last page, or the last few of them that belong together: [left, top, right, bottom] on the sheet
    const all = this.pages.slice(this.first(this.pages.length - 1));
    return [Math.min(...all.map(p => p.left)), Math.min(...all.map(p => p.top)), Math.max(...all.map(p => p.left + p.dw * p.s)), Math.max(...all.map(p => p.top + p.dh * p.s))];
  }
  #place(p) { p.el.classList.toggle("first", !p.i); Object.assign(p.el.style, { top: `${p.top}px`, left: `${p.left}px`, width: `${p.wd}px`, height: `${p.ht}px` }); }
  // Windows often shows everything 125 or 150 percent large. Then a pixel of the page is no whole number of pixels on the screen, and a page
  // that begins between two of them is blurred. So pages begin and end at whole pixels of the screen, and their pictures have just that size.
  #whole(v) { return Math.round(v * this.px) / this.px; }
  #watch() { // the window came to another screen
    this.screen = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    this.screen.onchange = () => { this.#watch(); for (const p of this.pages) p.drawn = 0; this.#resized(); };
  }
  #measure() {
    const r = this.host.getBoundingClientRect(), real = window.devicePixelRatio || 1;
    this.dpr = Math.min(real, 3);
    this.#origin = null;
    this.px = Number.isInteger(real) ? 1 : real;
    this.vw = this.scroll.clientWidth || r.width;
    this.vh = this.scroll.clientHeight || r.height;
    const k = Math.min(this.dpr || 1, 2);
    this.#glass = [Math.round(r.width * k), Math.round(r.height * k)];
    if (this.live.width) this.live.width = this.live.height = 0;
    this.liveK = k;
  }
  #resized() {
    if (!this.pages.length || this.closed || this.nap) return;
    this.land();
    const { slid = 0 } = this;
    this.slid = 0;
    const keep = this.rest || this.#anchor(), across = this.flow === "x", keys = across && document.documentElement.classList.contains("overkeys"), fitted = !keys && this.fitted; // where it was before: the browser may already have moved the pages. A keyboard on the screen does not make them smaller
    this.halt();
    if (across) this.#own(keep && this.#byKey.get(keep.key));
    this.#measure();
    if (fitted) this.S = this.#sized(fitted); else if (across) this.S = Math.max(this.S, this.least);
    this.layout();
    this.#restore(keep);
    if (slid && !across && this.scroll.scrollTop > 1) this.scroll.scrollTop += slid;
    this.#visible();
  }
  slide(d) { this.slid = (this.slid || 0) + d; } // a row of the toolbar has come or gone above, so high. With the next change of the size the page goes back to where it was on the screen
  // The size that pages have when a PDF is opened
  #fitScale() { return this.flow === "x" ? this.#fitOf(this.#here) : this.full && this.up === 1 ? this.#pageWide() : this.#usual(); }
  #usual() { // in a column one page is as wide as the screen, but on a large one not larger than is good to read, and without a narrow strip beside it. Several pages at once fit on it as a whole
    const { cols: c, rows: r } = this, wide = (this.vw - this.side * 2 - GAP * (c - 1)) / (c * (this.widest || 600)), high = (this.vh - PAD * 2 - GAP * (r - 1)) / (r * (this.tallest || 800));
    const fit = this.up > 1 ? Math.min(wide, high, 1.45) : wide < 1.57 ? wide : 1.45;
    // A short wide screen, a phone on its side or a low window, would show only a band of a portrait page. Show the whole page.
    if (this.up === 1 && this.vh > 0 && fit * (this.tallest || 800) > this.vh / 0.42) return Math.max(0.02, Math.min(fit, high));
    return fit;
  }
  // Sideways: the size at which pages fill the screen. wide: the widest one, hs: the height of each row, in points
  #fill(wide, hs) {
    const { cols: c, rows: r } = this, a = (this.vw - GAP * (c - 1)) / (c * wide), b = (this.vh - GAP * (r - 1)) / hs.reduce((x, y) => x + y, 0);
    return clamp(this.fits === "wide" ? a : this.fits === "high" ? b : Math.min(a, b), 0.02, MOST);
  }
  #fitOf(p) { // the same for one page, together with those that are seen beside it
    if (!p) return 1;
    const c = this.cols, i = this.first(p.i), all = this.pages.slice(i, i + this.many), hs = Array.from({ length: this.rows }, (_, k) => Math.max(0, ...all.slice(k * c, (k + 1) * c).map(q => q.dh)));
    return this.#fill(Math.max(...all.map(q => q.dw)), hs.map(x => x || hs[0]));
  }
  get #here() { return this.#base || this.pages[this.current]; } // sideways: S is the size of this page
  #own(p) { if (this.flow === "x" && p?.s) { this.#base = p; this.S = p.s; } }
  setFits(v) { // sideways: what fills the screen from now on
    this.land();
    const keep = this.#anchor();
    this.fits = v;
    if (this.flow !== "x" || !keep || this.nap) return;
    this.layout();
    this.#restore(keep);
    this.fitSoft();
  }
  #pageWide() { // the size at which a page, or two beside each other, is as wide as the screen
    const w = this.widest || 600;
    return Math.min((this.vw - this.side * 2) / (this.cols > 1 ? 2 * w + GAP / Math.max(0.05, this.#usual()) : w), MOST);
  }
  #sized(how) { return how === "wide" ? this.#pageWide() : this.#fitScale(); }
  setFlow(flow, up = this.up) {
    if (flow === this.flow && up === this.up) return;
    this.land();
    const i = this.current;
    this.halt();
    this.up = up;
    this.flow = flow;
    this.host.classList.toggle("across", flow === "x");
    this.#dropDetail();
    this.#measure();
    this.#base = this.pages[i];
    this.S = this.#fitScale();
    this.layout();
    this.goTo(i);
    this.emit("zoom");
  }
  fit(how = "fit") { this.land(); const k = this.#anchor(); this.S = this.#sized(how); this.layout(); if (k) this.#restore(k); this.#visible(); this.emit("zoom"); }
  // "fit": the size at the beginning, "wide": page width where that is another one, "": any other size. The first two are kept when the window changes
  get fitted() { return Math.abs(this.S - this.#fitScale()) < 0.002 ? "fit" : this.isWide ? "wide" : ""; }
  get isWide() { return this.flow === "y" && Math.abs(this.S / this.#pageWide() - 1) < 0.002; }
  get widens() { return this.flow === "y" && this.#pageWide() > this.#usual() * 1.02; } // page width is more than the usual size
  // What stays in place when the layout changes: the top of the screen in a column, its middle when pages are side by side
  #anchor() {
    if (!this.pages[0]?.span) return null;
    const x = this.flow === "x", { scrollLeft, scrollTop } = this.scroll, p = this.pages[x ? this.current : this.indexAt(scrollTop + 1)];
    return { key: p.key, y: (scrollTop + (x ? this.vh / 2 : 0) - p.top) / p.s, x: (scrollLeft + this.vw / 2 - p.left) / p.s };
  }
  #restore({ key, x, y }) {
    const p = this.#byKey.get(key);
    if (!p) return;
    this.scroll.scrollTop = this.flow === "x" ? clamp(p.top + y * p.s - this.vh / 2, ...this.rise(p)) : p.top + y * p.s;
    this.scroll.scrollLeft = this.#inside(p, p.left + x * p.s - this.vw / 2);
  }
  #inside(p, x) { return this.flow === "x" ? clamp(x, p.slot, p.slot + p.span - this.vw) : x; }
  // Sideways a page that is higher than the screen moves up and down between these two scroll positions. Any other has one place, in the middle
  rise(p) { const half = Math.max(this.vh, p.high * p.s - 0.5) / 2; return [p.mid - half, p.mid + half - this.vh]; }
  climb(d) { // moves it. False when it ends there
    const { scroll } = this, to = clamp(scroll.scrollTop + d, ...this.rise(this.pages[this.current]));
    if (Math.abs(to - scroll.scrollTop) < 1) return false;
    scroll.scrollTop = to;
    return true;
  }
  // Pages of different height, or read from top to bottom: before one comes in from the side, it is moved up or down to where it will rest.
  // So turning a page is a plain slide. how: "start" shows its upper end, else it keeps to the height of the page that is there now
  #meet(i, how) {
    const all = this.pages.slice(Math.max(0, i), Math.max(0, i + this.group)), p = all[0];
    if (!p) return;
    const now = this.scroll.scrollTop, half = p.high * p.s / 2, { vh } = this;
    this.#lift(all, half * 2 <= vh + 0.5 ? now + vh / 2 : how === "start" ? now + half : clamp((this.#hold?.page || this.pages[this.current]).mid, now + vh - half, now + half));
  }
  #lift(all, mid) {
    const { px } = this, line = this.tall / 2, to = line + Math.round((mid - line) * px) / px;
    for (const p of all) if (p.mid !== to) { p.mid = to; p.top = this.#whole(to + p.y0 * p.s); this.#bent = true; if (p.el) this.#place(p); }
  }
  #level() { // all of them at the same height again. Nobody sees it: what is on the screen moves together with the screen
    if (!this.#bent || this.flow !== "x") return;
    const line = this.tall / 2, d = line - this.pages[this.current].mid;
    this.#lift(this.pages, line);
    this.#bent = false;
    if (d) this.scroll.scrollTop += d;
  }
  get along() { return this.flow === "x" ? this.scroll.scrollLeft : this.scroll.scrollTop; }
  get room() { return this.flow === "x" ? this.vw : this.vh; }
  indexAt(v) { // the (first) page at this place along the way
    const n = this.group;
    let a = 0, b = Math.ceil(this.pages.length / n) - 1;
    while (a < b) { const m = (a + b + 1) >> 1; if (this.pages[m * n].slot <= v) a = m; else b = m - 1; }
    return Math.max(0, a * n);
  }
  #most() { // the (first) page that fills most of the screen
    const a = this.along, b = a + this.room, gap = this.flow === "x" ? 0 : this.gap, n = this.group;
    if (this.flow === "y" && this.#far > 4 && a >= this.#far - 3) return this.first(this.pages.length - 1); // several small pages fit on the screen, and this is the end
    let best = 0, most = -1;
    for (let i = this.indexAt(a); i < this.pages.length && this.pages[i].slot < b; i += n) { const p = this.pages[i], v = Math.min(b, p.slot + p.span - gap) - Math.max(a, p.slot); if (v > most) { most = v; best = i; } }
    return best;
  }
  get current() { // of several pages seen at once, the one that was used last. Also a low one (a wide picture) that lies above the next page
    const i = this.#most(), f = this.focus;
    return f && this.pages[f.i] === f && ((f.i >= i && f.i < i + this.many) || (this.up === 1 && f.slot >= this.along - 1 && f.slot + f.span <= this.along + this.room + 1)) ? f.i : i;
  }
  look(p) { this.focus = p; const now = this.current; if (now !== this.shown) { this.shown = now; this.emit("page", now); } } // somebody works on this page
  get seen() { // first and last page on the screen
    const i = this.#most();
    if (this.flow === "x" || this.rows === 1) return [i, Math.min(this.pages.length, i + this.many) - 1];
    const a = this.along, b = a + this.room, on = []; // rows that pass by: those of which more than half is to be seen
    for (let k = this.indexAt(a); k < this.pages.length && this.pages[k].slot < b; k++) { const p = this.pages[k]; if (Math.min(b, p.slot + p.span) - Math.max(a, p.slot) > p.span / 2) on.push(k); }
    return on.length ? [on[0], on.at(-1)] : [i, i];
  }
  goTo(i, { x, y = 0, smooth = false, low = false } = {}) { // x, y: a place on the page that should be in sight
    i = clamp(i, 0, this.pages.length - 1);
    const p = this.pages[i];
    if (!p) return;
    this.land();
    this.halt();
    if (this.#carry) { this.flow === "x" ? (this.scroll.scrollLeft += this.#carry) : (this.scroll.scrollTop += this.#carry); this.#carry = 0; } // on from where the finger let go
    const from = this.current, wider = this.wide > this.vw;
    this.focus = p;
    if (this.flow === "x") {
      const a = this.first(from), b = this.first(i), slide = smooth && Math.abs(b - a) <= 2 * this.group;
      if (slide) this.#level();
      const [lo, hi] = this.rise(p), top = y ? clamp(p.top + y * p.s - this.vh * 0.3, lo, hi) : low ? hi : lo, side = this.#inside(p, x === undefined ? p.left : p.left + x * p.s - this.vw / 2);
      if (slide && a !== b) {
        for (let k = a + Math.sign(b - a) * this.group; k !== b; k += Math.sign(b - a) * this.group) this.#meet(k, "start"); // those that are passed on the way
        this.#lift(this.pages.slice(b, b + this.group), p.mid + this.scroll.scrollTop - top);
        this.#glide(side);
      } else if (slide) this.#glide(side, top); else this.scroll.scrollTo({ left: side, top, behavior: "instant" });
    } else this.scroll.scrollTo({ ...(wider && (x !== undefined || this.up > 1) && { left: x === undefined ? p.left - PAD : p.left + x * this.S - this.vw / 2 }), top: y ? p.top + y * this.S - this.vh * 0.3 : p.slot - (this.joined ? 0 : 8), behavior: smooth && Math.abs(p.top - this.scroll.scrollTop) < this.vh * 3 ? "smooth" : "instant" });
    this.#visible();
  }
  step(d) { // on or back by what fits on the screen
    if (this.flow === "x") return this.turn(d);
    const n = this.rows > 1 && this.pages[0].high * this.S * this.rows <= this.vh + 1 ? this.many : this.group;
    this.goTo(clamp(this.first(this.current) + d * n, 0, this.first(this.pages.length - 1)));
  }
  turn(d, low) { // one page (or one group of them) on or back, sliding
    const i = this.first(clamp(this.#bound ?? this.current, 0, this.pages.length - 1)) + d * this.group;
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
    this.#level();
    this.#hold = { x: this.scroll.scrollLeft, y: this.scroll.scrollTop, page: this.pages[this.current] };
    this.#beside();
  }
  #beside() { // the pages that may come in now
    if (this.flow !== "x") return;
    const i = this.first(this.#hold.page.i), how = this.fitted ? "start" : "";
    for (const d of [-1, 1]) if (i + d * this.group >= 0) this.#meet(i + d * this.group, how);
  }
  drag(dx, dy) { // the pages follow the finger; past the first and last one they follow less and less
    const q = this.#hold, across = this.flow === "x", left = Math.max(0, this.wide - this.vw);
    if (!q) return;
    const [lo, top] = across ? this.rise(q.page) : [0, Math.max(0, this.tall - this.vh)];
    if (across) q.way ||= q.page.span > this.vw + 1 || top - lo < 1 ? "free" : Math.abs(dx) > Math.abs(dy) ? "x" : "y"; // as wide as the screen and higher: a finger either turns pages or moves up and down
    if (q.way !== "y") q.x += dx;
    if (q.way !== "x") q.y += dy;
    if (across) q.y = clamp(q.y, lo, top); else q.x = clamp(q.x, 0, left);
    let x = q.x;
    if (across && q.page.span > this.vw) { const a = q.page.slot, b = a + q.page.span - this.vw; x = q.x < a ? a - (a - q.x) * 0.55 : q.x > b ? b + (q.x - b) * 0.55 : q.x; } // zoomed in: leaving the page needs a longer drag
    this.scroll.scrollLeft = clamp(x, 0, left);
    this.scroll.scrollTop = clamp(q.y, lo, top);
    if (across && top - lo > 1) this.#beside();
    this.#stretch(across ? q.x - clamp(q.x, 0, left) : q.y - clamp(q.y, 0, top));
  }
  drop(vx = 0, vy = 0, meant = true) { // let go, with the speed of the finger in pixels per millisecond
    const q = this.#hold, over = this.over;
    this.#hold = null;
    if (!q) return;
    if (q.way === "x") vy = 0; else if (q.way === "y") vx = 0;
    if (over) {
      if (meant && over >= PULL) { this.#carry = this.slack; this.emit("pulled"); this.#carry = 0; }
      if (this.over) this.#relax();
      return;
    }
    if (this.flow === "x") {
      const p = q.page, a = p.slot, b = a + p.span - this.vw, out = q.x > b + 1 ? q.x - b : q.x < a - 1 ? q.x - a : 0;
      if (out) {
        const on = Math.abs(out) > Math.min(this.vw * 0.25, 120) || (Math.abs(vx) > 0.3 && Math.sign(-vx) === Math.sign(out)), here = this.pages[p.i] === p ? p.i : this.pages.indexOf(p), i = this.first(here) + Math.sign(out) * this.group, n = on ? this.pages[i] : null;
        this.#glide(n ? (out > 0 ? n.slot : n.slot + n.span - this.vw) : out > 0 ? b : a);
        if (n && this.#frame) this.#bound = i;
        return;
      }
    }
    if (Math.hypot(vx, vy) < 0.05) return;
    let last = performance.now(), { x, y } = q;
    const [a, b] = this.flow === "x" ? [q.page.slot, q.page.slot + q.page.span - this.vw] : [0, this.wide - this.vw], [c, d] = this.flow === "x" ? this.rise(q.page) : [0, Math.max(0, this.tall - this.vh)];
    const step = now => {
      const dt = Math.min(40, now - last), f = Math.exp(-dt / 500); // rolls out like everything else on an iPad
      last = now;
      this.scroll.scrollLeft = x = clamp(x - vx * dt, a, b);
      this.scroll.scrollTop = y = clamp(y - vy * dt, c, d);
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
    const p = this.pages[this.current], { scrollLeft: x, scrollTop: y } = this.scroll, to = this.#inside(p, x), top = clamp(y, ...this.rise(p));
    if (Math.abs(to - x) > 1.5 || Math.abs(top - y) > 1.5) this.#glide(to, top);
  }

  // ---------- zoom ----------
  // While fingers, a trackpad or an animation zoom, the graphics chip only stretches the sheet, and always to where the pages will
  // lie afterwards: inside their edges, in the middle when they are narrower than the screen. So nothing jumps at the end. Then the
  // pages are laid out in their new size once, at the same place, and drawn again.
  #flight = 0; // the animation of a zoom
  #goal = 0;   // the size it is heading for
  #still = 0;  // until then the wheel does not zoom: it has just reached page width
  #look = 0;
  get least() { return this.flow === "x" ? this.#fitScale() : Math.max(LEAST, Math.min(this.#usual() / 4, this.vh / SEEN / (this.tallest || 800))); } // sideways this is the size a pinch returns to
  get stop() { return this.lock && this.flow === "y" ? this.#pageWide() : 0; } // zooming halts at this size
  zoomTo(S, cx = this.vw / 2, cy = this.vh / 2) { this.land(); this.pinchStart(cx, cy); this.#stretchTo(cx, cy, this.#near(S)); this.#commit(); }
  // One step larger or smaller, seen moving. Several quick ones add up. A step that would pass page width ends there, and a wheel that still turns (wheel) goes on after a moment.
  zoomBy(f, cx = this.vw / 2, cy = this.vh / 2, wheel = false) {
    const now = this.#goal || this.S * (this.pinching?.k || 1), { stop } = this, t = performance.now();
    let to = now * f;
    if (wheel && t < this.#still) return;
    if (stop && Math.abs(now / stop - 1) > 0.002 && ((now < stop) === (to >= stop) || this.#near(to) === stop)) { to = stop; this.#still = t + 380; this.emit("stop", true); }
    this.zoomSoft(to, cx, cy);
  }
  zoomSoft(S, cx = this.vw / 2, cy = this.vh / 2) {
    if (!this.pages.length || !this.vh || this.nap) return;
    this.pinchStart(cx, cy);
    this.#fly(this.#near(S), cx, cy);
  }
  fitSoft(how = "fit") { this.zoomSoft(this.#sized(how), this.vw / 2, 0); } // the line at the top of the screen stays there
  #near(S) { // almost page width is page width, and almost the usual size is the usual size
    const fit = this.#fitScale(), { stop } = this, to = clamp(S, this.least, MOST);
    return stop && Math.abs(to / stop - 1) < 0.045 ? stop : Math.abs(to / fit - 1) < 0.03 ? fit : to;
  }
  // Zooming with fingers or a trackpad stays at page width until they have gone on for a while. Then it follows them again from there, without a jump.
  // raw: the size that they ask for. In q: side of page width where the zoom is (0: on it), off: how far the fingers are ahead of it, at: where they reached page width, came: in which direction
  #stay(raw) {
    const q = this.pinching, { stop } = this;
    if (!stop) return raw;
    const x = Math.log(raw / stop);
    if (q.side === undefined) { const now = Math.log(this.S * q.from / stop), here = Math.abs(now) < 0.004; Object.assign(q, { side: here ? 0 : Math.sign(now), off: 0, at: here ? now : 0, came: 0 }); }
    for (let i = 0; i < 2; i++) {
      if (q.side) {
        const y = x - q.off;
        if (y * q.side > 0) return stop * Math.exp(y);
        Object.assign(q, { side: 0, at: q.off, came: -q.side });
        this.emit("stop", true);
      }
      const d = x - q.at, need = q.came && Math.sign(d) === q.came ? PUSH : LEAVE;
      if (Math.abs(d) <= need) { if (!q.came && Math.abs(d) > need / 2) this.emit("stop", true); return stop; } // from rest: say why nothing moves
      Object.assign(q, { side: Math.sign(d), off: q.at + Math.sign(d) * need });
      this.emit("stop", false);
    }
    return stop;
  }
  #soft(S) { // past the ends it follows less and less. Sideways, below the fit only a little, and letting go returns there
    const a = this.least, give = (r, room = 0.16, knee = 0.32) => Math.exp(room * (1 - Math.exp(-r / knee)));
    return S > MOST ? MOST * give(Math.log(S / MOST)) : S < a ? a / give(Math.log(a / S), ...(this.flow === "x" ? [0.26, 0.4] : [])) : S;
  }
  pinchStart(cx, cy) { // also in the middle of an animation: it goes on from there
    ink.calm(700);
    cancelAnimationFrame(this.#flight);
    this.#flight = this.#goal = 0;
    this.#hold = null;
    if (!this.pinching) {
      this.halt();
      const { scrollLeft: sl, scrollTop: st } = this.scroll, p = this.pages[this.indexAt(this.flow === "x" ? sl + cx : st + cy)];
      this.scroll.scrollTo({ left: sl, top: st, behavior: "instant" }); // ends scrolling by itself
      this.#own(p);
      this.pinching = { p, k: 1, l0: p.left, t0: p.top, x: p.left - sl, y: p.top - st }; // the page, how much larger, where it lies in the sheet and on the screen
      this.sheet.style.willChange = "transform";
      this.host.classList.add("zooming");
      fastScreen(true);
      for (const n of this.#mates(p)) n.el?.classList.add("held");
      if (isWebKit) for (const n of this.pages) { n.task?.cancel(); n.dtask?.cancel(); } // there one and the same thread draws the pages and moves them
    }
    const q = this.pinching, S = this.S * q.k;
    Object.assign(q, { cx, cy, px: (cx - q.x) / S, py: (cy - q.y) / S, from: q.k, side: undefined }); // the place on the page under the fingers
  }
  pinchMove(cx, cy, k) { if (this.pinching && !this.#flight) this.#stretchTo(cx, cy, this.#soft(this.#stay(this.S * this.pinching.from * k))); } // k: against the size at pinchStart
  pinchEnd() { // the fingers have left
    const q = this.pinching;
    if (!q || this.#flight) return;
    const S = this.S * q.k, to = q.k === 1 ? S : this.#near(S);
    if (Math.abs(to / S - 1) > 0.001) this.#fly(to, q.cx, q.cy); else this.#commit();
  }
  pinchCancel() { // a pencil landed: the pinch was a palm, so the page goes back to where it was
    if (!this.pinching && !this.#flight) return;
    cancelAnimationFrame(this.#flight);
    cancelAnimationFrame(this.#look);
    this.#flight = this.#goal = this.#look = 0;
    this.pinching = null;
    this.sheet.style.transform = this.sheet.style.willChange = "";
    this.host.classList.remove("zooming");
    fastScreen(false);
    for (const n of this.pages) if (n.el) n.el.classList.remove("held");
    this.#visible();
  }
  land() { // whatever comes next needs the pages at rest
    const q = this.pinching;
    if (!q) return;
    const S = this.S * q.k, to = this.#goal || (q.k === 1 ? S : this.#near(S));
    if (to !== S) this.#stretchTo(q.cx, q.cy, to);
    this.#commit();
  }
  #stretchTo(cx, cy, S) {
    const q = this.pinching, p = q.p, { scrollLeft, scrollTop } = this.scroll;
    if (this.flow === "x") {
      const span = Math.max(this.vw, p.broad * S), half = Math.max(this.vh, p.high * S) / 2, left = span / 2 + p.x0 * S, top = p.y0 * S; // top: from the middle line
      q.x = left - clamp(left + q.px * S - cx, 0, span - this.vw);
      q.y = top - clamp(top + q.py * S - cy, -half, half - this.vh);
    } else {
      const wide = this.#width(S), left = wide / 2 + p.x0 * S, top = p.y0 * S;
      q.x = left - clamp(left + q.px * S - cx, 0, wide - this.vw);
      q.y = top - clamp(top + q.py * S - cy, 0, Math.max(0, this.end * S + TAIL - this.vh));
    }
    Object.assign(q, { cx, cy, px: (cx - q.x) / S, py: (cy - q.y) / S, k: S / this.S }); // at an edge the page stays, and the fingers slide over it
    this.sheet.style.transform = `translate3d(${q.x + scrollLeft - q.l0 * q.k}px,${q.y + scrollTop - q.t0 * q.k}px,0) scale(${q.k})`;
    this.#lookSoon();
  }
  #lookSoon() { this.#look ||= requestAnimationFrame(() => { this.#look = 0; if (this.pinching && !this.closed) this.#reach(); }); }
  #fly(to, cx, cy) { // the rest of the way by itself
    const q = this.pinching, from = Math.log(this.S * q.k), way = Math.log(to) - from, t0 = performance.now(), ms = clamp(Math.abs(way) * 260, 70, 140);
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
    fastScreen(false);
    for (const n of this.pages) if (n.el) n.el.classList.remove("held");
    if (!same) { this.S *= q.k; for (const n of [this.#fitScale(), this.stop]) if (Math.abs(this.S / n - 1) < 1e-6) this.S = n; this.layout(); }
    this.scroll.scrollLeft = q.p.left - q.x;
    this.scroll.scrollTop = q.p.top - q.y;
    this.#visible();
    this.sharpenSoon();
    this.emit("zoom");
  }
  #reach() { // zooming out brings more pages into sight
    const q = this.pinching;
    if (this.flow === "x" || q.k > 1) return;
    const a = q.t0 - q.y / q.k, b = a + this.vh / q.k;
    let n = 0;
    for (let i = this.indexAt(a); i < this.pages.length && this.pages[i].slot < b && n < 1; i++) if (!this.pages[i].el) { this.#mount(this.pages[i]); n++; }
    if (n) this.#queue();
    if (n) this.#lookSoon(); // one page a frame, so the pinch itself stays smooth
  }

  // ---------- coordinates ----------
  // Where the scroll area sits. A stroke keeps the last answer: the area does not move while the pencil is down.
  #where() {
    const o = this.#origin;
    if (o && (this.writing || performance.now() - o.at < 50)) return o;
    const hr = this.host.getBoundingClientRect(), r = this.scroll.getBoundingClientRect();
    return (this.#origin = { left: r.left, top: r.top, right: r.right, bottom: r.bottom, hx: hr.left, hy: hr.top, hw: hr.width, hh: hr.height, at: performance.now() });
  }
  origin() { return this.#where(); }
  at(clientX, clientY, within) { // -> { page, x, y } in page points; `within` keeps a stroke on the page where it began
    const g = this.#where(), sx = clientX - g.left + this.scroll.scrollLeft, sy = clientY - g.top + this.scroll.scrollTop;
    let p = within;
    if (!p) {
      let i = this.indexAt(this.flow === "x" ? sx : sy);
      const g = this.pages[i], next = this.pages[this.next(i)], end = g.slot + g.span - this.gap;
      if (this.flow === "y" && next && sy > end && next.slot - sy < sy - end) i = this.next(i); // between two rows: the nearer one
      const off = n => Math.max(n.left - sx, 0, sx - n.left - n.dw * n.s) + Math.max(n.top - sy, 0, sy - n.top - n.dh * n.s);
      p = this.#mates(this.pages[i]).reduce((a, b) => (off(b) < off(a) ? b : a));
    }
    const dx = (sx - p.left) / p.s, dy = (sy - p.top) / p.s, inside = dx >= 0 && dy >= 0 && dx <= p.dw && dy <= p.dh;
    const [x, y] = this.fromDisplay(p, dx, dy);
    return { page: p, x, y, dx, dy, inside };
  }
  lens(p) { // the same for many points of one page at once: (clientX, clientY) -> [x, y]
    const g = this.#where(), x0 = g.left - this.scroll.scrollLeft + p.left, y0 = g.top - this.scroll.scrollTop + p.top;
    const sx = p.wd / p.dw, sy = p.ht / p.dh; // the page ends at whole pixels: so the ink lies right under the tip
    return (x, y) => this.fromDisplay(p, (x - x0) / sx, (y - y0) / sy);
  }
  ground(p) { // where somebody can write who began on page p, on the sheet. In one long sheet also on the pages before and after
    const a = (this.joined && this.pages[p.i - 1]) || p, b = (this.joined && this.pages[p.i + 1]) || p;
    return [p.left, a.top, p.left + p.dw * p.s, b.top + b.dh * b.s];
  }
  #mates(p) { const i = this.pages[p.i] === p ? this.first(p.i) : this.pages.indexOf(p); return i < 0 ? [p] : this.pages.slice(i, i + this.group); } // the pages that belong together with p
  fromDisplay(p, dx, dy) { return p.rot === 90 ? [dy, p.h - dx] : p.rot === 180 ? [p.w - dx, p.h - dy] : p.rot === 270 ? [p.w - dy, dx] : [dx, dy]; }
  toDisplay(p, x, y) { const [a, b, c, d, e, f] = p.M; return [a * x + c * y + e, b * x + d * y + f]; }
  toSheet(p, x, y) { const [dx, dy] = this.toDisplay(p, x, y); return [p.left + dx * p.s, p.top + dy * p.s]; }
  // In one long sheet a line may run on over the edge of its page. Then every page gets its part of it: [{ page, o }]
  across(page, o) {
    const b = bounds(o), [ax, ay] = this.toDisplay(page, b[0], b[1]), [bx, by] = this.toDisplay(page, b[2], b[3]), top = Math.min(ay, by), low = Math.max(ay, by);
    if (!this.joined || Math.max(ax, bx) < 0 || (top >= -0.3 && low <= page.dh + 0.3)) return [{ page, o }];
    const out = [], st = o.k === "pen" ? 3 : 2;
    let i = page.i;
    while (i > 0 && this.pages[i].y0 > page.y0 + top) i--;
    for (; i < this.pages.length && this.pages[i].y0 < page.y0 + low; i++) {
      const n = this.pages[i], sx = page.x0 - n.x0, sy = page.y0 - n.y0, to = (x, y) => { const [dx, dy] = this.toDisplay(page, x, y); return this.fromDisplay(n, dx + sx, dy + sy); }, all = p => { const r = []; for (let k = 0; k < p.length; k += 2) r.push(...to(p[k], p[k + 1])); return r; };
      if (o.k === "shape") { out.push({ page: n, o: { ...o, p: n.key, pts: all(o.pts) } }); continue; }
      if (o.q) { out.push({ page: n, o: { ...o, p: n.key, q: o.q.map(all) } }); continue; }
      const pts = o.pts, len = pts.length / st, m = (o.w || 1) + 1, y = Array.from({ length: len }, (_, k) => this.toDisplay(page, pts[k * st], pts[k * st + 1])[1] + sy);
      let from = -1, till = -1; // the first and the last piece of the line that touches this page
      for (let k = 0; k < Math.max(1, len - 1); k++) { const a = y[k], b = y[Math.min(k + 1, len - 1)]; if (Math.max(a, b) >= -m && Math.min(a, b) <= n.dh + m) { if (from < 0) from = k; till = Math.min(k + 1, len - 1); } }
      if (from < 0) continue;
      const mine = [];
      for (let k = Math.max(0, from - 3); k <= Math.min(len - 1, till + 3); k++) { mine.push(...to(pts[k * st], pts[k * st + 1])); if (st === 3) mine.push(pts[k * 3 + 2]); } // a little more than needed: so the curve has the same shape on both sides
      out.push({ page: n, o: { ...o, p: n.key, pts: mine } });
    }
    return out.length ? out : [{ page, o }];
  }
  // Box in page points -> box in sheet pixels [left, top, right, bottom]
  boxOnSheet(p, b) { const [ax, ay] = this.toSheet(p, b[0], b[1]), [bx, by] = this.toSheet(p, b[2], b[3]); return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)]; }

  // ---------- which pages exist on screen ----------
  #ticking = false;
  #onScroll() {
    if (this.#ticking) return;
    this.#ticking = true;
    requestAnimationFrame(now => {
      ink.calm(420);
      const v = this.along, q = this.#seenAt, dt = now - q.t;
      if (q.t) noteBeat(dt);
      this.#speed = dt > 0 && dt < 120 ? this.#speed * 0.6 + (v - q.v) / dt * 0.4 : 0;
      this.#seenAt = { t: now, v };
      this.#ticking = false;
      if (!this.closed && !this.pinching) this.#visible();
      if (!this.#rushed()) this.#release();
      this.emit("scroll");
    });
  }
  #visible() {
    if (!this.pages.length || !this.vh || this.nap || this.pinching) return;
    // The next pages are drawn before they are needed: about a screen ahead, further where the pages are going
    const a = this.along, room = this.room, b = a + room, long = this.flow === "y", go = clamp(this.#speed / 1.5, -1, 1), zoomed = this.S > 2.2;
    const over = room * (zoomed ? 0.35 : long ? 1 - Math.max(0, go) * 0.7 - Math.min(0, go) * 0.8 : 0.6), under = room * (zoomed ? 0.45 : long ? 1 + Math.max(0, go) * 0.8 + Math.min(0, go) * 0.7 : 0.6), far = room * (zoomed ? 0.75 : long ? 2.4 : 1.5);
    const from = this.indexAt(a - over), want = new Set();
    for (let i = from; i < this.pages.length && this.pages[i].slot < b + under; i++) want.add(this.pages[i]);
    for (const p of this.#live) if (!want.has(p) && (p.slot > b + far || p.slot + p.span < a - far)) this.#unmount(p);
    for (const p of want) if (!p.el) this.#mount(p);
    this.#queue();
    this.settle();
    const now = this.current;
    this.#own(this.pages[now]);
    if (now !== this.shown) { this.shown = now; this.emit("page", now); }
    this.rest = this.#anchor();
  }
  #mount(p) {
    const layer = c => { const g = s("g", { transform: `matrix(${p.M.join(" ")})` }), el = s("svg", { class: `lay ${c}`, viewBox: `0 0 ${p.dw} ${p.dh}`, preserveAspectRatio: "none" }); el.append(g); return { el, g }; };
    p.L = { paper: layer("paper"), under: layer("under"), img: layer("img"), hl: layer("hl"), ink: layer("ink"), find: layer("find") }; // shown when there is something in them, see lit()
    p.nodes = new Map();
    p.el = h(".page", { dataset: { key: p.key } }, [p.L.paper, p.L.under, p.L.img].map(l => l.el), h("i.seam"), [p.L.hl, p.L.ink, p.L.find].map(l => l.el)); // the line lies on the paper, below everything that is written
    if (isDark(p.pc)) p.el.classList.add("dusk");
    if (p.tpl) for (const l of paper(p.tpl, p.w, p.h, p.pc)) p.L.paper.g.append(s("path", l.fill ? { d: svgD(l.path), fill: l.fill } : { d: svgD(l.path), stroke: l.color, "stroke-width": l.width, fill: "none", ...(l.dash && { "stroke-linecap": "round", "stroke-dasharray": `0 ${l.dash}` }), ...(l.round && { "stroke-linecap": "round", "stroke-linejoin": "round" }) }));
    if (this.pinching && this.pinching.p.slot === p.slot) p.el.classList.add("held");
    p.stand = this.#small.get(p.key) || null;
    if (p.stand) p.el.prepend(p.stand);
    this.#place(p);
    this.#live.add(p);
    let after = null;
    for (let i = p.i + 1; i < this.pages.length && !after; i++) after = this.pages[i].el || null;
    this.leaves.insertBefore(p.el, after); // a later page lies on the edge of the one before it
    if (p.tpl || p.pp) p.el.style.setProperty("--leaf", toneOf(p.pc).bg || "#fff");
    const objs = this.model.onPage(p.key), heavy = objs.filter(o => this.#flatKind(o));
    if (heavy.length >= 16) { this.#bake(p, heavy); for (const o of objs) if (!p.flatIds.has(o.id)) this.#draw(p, o); }
    else for (const o of objs) this.#draw(p, o);
    this.#drawHits(p);
    this.#hint(p);
    lit(p);
    this.#slots(p);
    this.emit("mount", p);
  }
  // ---------- pages to type on, see flow.js ----------
  hide(id) { // while somebody types, the editor shows this text
    this.hidden = id;
    for (const p of this.pages) if (p.el && p.fl) { for (const el of p.nodes.values()) if (el.dataset.fl) el.classList.toggle("ghost", el.dataset.fl === id); this.#hint(p); lit(p); }
  }
  #hint(p) { // an empty text says what to do
    p.hint?.remove();
    p.hint = null;
    const flow = p.fl && this.model.get(p.fl);
    if (!flow || flow.id === this.hidden || !isEmpty(flow) || this.pages.find(q => q.fl === p.fl) !== p) return;
    p.hint = s("text", { x: flow.pg.ml, y: flow.pg.mt + flow.fs * 1.15, "font-size": flow.fs, "font-family": family(flow.ff), fill: toneOf(p.pc).text });
    p.hint.textContent = isTouch ? "Tap the page and type" : "Click the page and type";
    p.L.paper.g.append(p.hint);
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
  // The places for text beside the pictures: the same, o is what was typed there, step how far apart the lines of the paper are (0: there are none)
  notes(p) {
    const list = notes(p.tpl || p.pp, p.w, p.h), step = ruled(p.tpl || p.pp, p.w, p.h);
    if (!list.length) return [];
    const has = new Map(this.model.onPage(p.key).filter(o => o.tx !== undefined).map(o => [o.tx, o]));
    return list.map((rect, i) => ({ i, rect, o: has.get(i) || null, step }));
  }
  noteAt(p, x, y) { return this.notes(p).find(({ rect: [a, b, c, d] }) => x >= a && x <= c && y >= b && y <= d); }
  typed(p, i) { // somebody types beside picture i (none: no longer): no "Add text" behind the letters
    this.typing = i === undefined ? null : { key: p.key, i };
    if (p.el && this.pages.includes(p)) this.#slots(p);
  }
  #slots(p) { // a button in every place where nothing is yet
    p.slots?.remove();
    p.slots = null;
    const pics = this.boxes(p), all = [...pics, ...this.notes(p).map(n => ({ ...n, note: true }))];
    if (!all.some(b => !b.o)) return;
    const drawn = this.model.onPage(p.key).filter(o => o.bx === undefined && !o.fx).map(bounds), used = ([a, b, c, d]) => drawn.some(r => { const x = (r[0] + r[2]) / 2, y = (r[1] + r[3]) / 2, m = (a + c) / 2, n = (b + d) / 2; return (x > a && x < c && y > b && y < d) || (r[0] < m && r[2] > m && r[1] < n && r[3] > n); }); // somebody wrote there by hand, or over the middle of it
    const pc = (v, all) => `${v / all * 100}%`;
    p.slots = h(".slots", all.filter(b => !b.o && !(b.note && (used(b.rect) || (this.typing?.key === p.key && this.typing.i === b.i)))).map(({ i, note, step, rect: [a, b, c, d] }) => {
      const [ax, ay] = this.toDisplay(p, a, b), [bx, by] = this.toDisplay(p, c, d), x = Math.min(ax, bx), y = Math.min(ay, by);
      return h(`.slot${step ? ".lined" : ""}`, { style: { left: pc(x, p.dw), top: pc(y, p.dh), width: pc(Math.abs(bx - ax), p.dw), height: pc(Math.abs(by - ay), p.dh) } },
        h("button.slotbtn", { type: "button", dataset: note ? { note: i } : { i }, "aria-label": note ? `Add text ${i < pics.length ? "beside" : "under"} picture ${(i % pics.length) + 1}` : `Add a picture to box ${i + 1}`, onclick: e => { if (!e.detail) this.emit(note ? "note" : "slot", { page: p, i }); } }, icon(note ? "text" : "camera", 26), h("span", note ? "Add text" : "Add a picture")));
    }));
    p.el.append(p.slots);
  }
  reframe(id, cr) { // while a picture is moved inside its box
    for (const p of this.pages) { const im = p.nodes?.get(id)?.querySelector("image"); if (im) ["x", "y", "width", "height"].forEach((k, i) => im.setAttribute(k, cr[i])); }
  }
  #unmount(p) {
    this.#live.delete(p);
    if (p.el) this.wet.dry();
    p.task?.cancel();
    p.dtask?.cancel();
    this.#clearFlat(p);
    for (const c of [p.canvas, p.detail]) if (c) c.width = c.height = 0;
    p.el?.remove();
    p.el = p.canvas = p.detail = p.stand = p.task = p.dtask = p.nodes = p.L = p.slots = p.hint = null;
    p.drawn = p.limit = 0;
    p.failed = false;
    const src = p.src;
    if (src >= 0) { (this.#loose ||= new Set()).add(src); if (!this.#dropAt) this.#dropAt = setTimeout(() => { this.#dropAt = 0; const on = new Set(); for (const q of this.#live) if (q.src >= 0) on.add(q.src); for (const s of this.#loose || []) if (!on.has(s)) this.pdf.release?.(s); this.#loose = null; }, 1200); }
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
  get #pic() { return Math.min(this.dpr, 2); } // the whole page stays at 2×. A sharp tile covers what is on screen once everything is still.
  #scaleFor(p) {
    const pic = this.#pic, want = p.s * (this.pinching?.k || 1) * pic, fit = Math.sqrt(MAXPX / (p.dw * p.dh));
    const viewPx = Math.max(1, this.vw * this.vh) * pic * pic, shown = p.dw * p.s * p.dh * p.s;
    const soft = shown > viewPx * 1.25 ? Math.sqrt(viewPx * 1.35 / (p.dw * p.dh)) : want; // zoomed: the whole page stays a picture of the screen, and the sharp patch covers what is visible
    return Math.min(want, soft, fit, p.limit || 1e9);
  }
  #rushed() { return !!(this.writing || this.pinching || this.#frame || this.#hold || Math.abs(this.#speed) > 0.75); }
  #queue() {
    if (this.closed || this.#bound !== null || this.#rushed()) return; // while a page slides, somebody writes, or the pages are still flying, nothing else needs the processor
    const zoom = this.pinching;
    const mid = zoom ? zoom.t0 + (this.vh / 2 - zoom.y) / zoom.k : this.along + this.room / 2 + clamp(this.#speed * 260, -this.room, this.room), off = p => Math.abs(p.slot + p.span / 2 - mid), other = (p, scale) => Math.abs(this.#scaleFor(p) / (scale || 1e-6) - 1) > 0.02;
    const list = [...this.#live];
    for (const p of list) if (p.task && (!p.el || (!zoom && (p.drawn || p.stand) && p.task.scale && other(p, p.task.scale)))) p.task.cancel(); // gone, or zoomed meanwhile
    const jobs = list.filter(p => p.el && p.src >= 0 && !p.task && !p.failed && (zoom ? !p.drawn && !p.stand : other(p, p.drawn))).sort((a, b) => off(a) - off(b));
    while (this.#jobs < (isIOS ? 1 : 2) && jobs.length) this.#render(jobs.shift());
  }
  async #render(p) {
    this.#jobs++;
    const scale = this.#scaleFor(p), canvas = h("canvas.pdf");
    let cancelled = false;
    p.task = { scale, cancel: () => { cancelled = true; } };
    try {
      const page = await this.pdf.page(p.src);
      if (cancelled || !p.el) return;
      const pic = this.#pic, viewport = page.getViewport({ scale, rotation: p.rot }), just = !this.pinching && Math.abs(scale / (p.s * pic) - 1) < 0.02; // as many pixels as the page has on the screen, and never finer than 2×
      canvas.width = Math.round(just ? p.wd * pic : p.dw * scale);
      canvas.height = Math.round(just ? p.ht * pic : p.dh * scale);
      const task = this.#gently(this.pdf.render(page, canvas, viewport, just ? [canvas.width / viewport.width, 0, 0, canvas.height / viewport.height, 0, 0] : undefined));
      p.task = { scale, cancel: () => { cancelled = true; task.cancel(); } };
      await task.promise;
      if (cancelled || !p.el) return;
      const old = [p.stand, p.canvas].filter(Boolean);
      old.length ? old.at(-1).after(canvas) : p.el.prepend(canvas);
      p.canvas = canvas;
      p.stand = null;
      p.drawn = scale;
      this.#drop(old);
      if (p.detail && p.s * this.dpr <= scale * 1.08) this.#dropDetail(p);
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
  // Safari draws the pages with the same processor thread that moves them and that follows the pencil: there drawing gives way
  #gently(task) {
    if (isWebKit) task.onContinue = go => { if (this.#rushed()) return this.#held.push(go); self.inkshelfSlice = paintSlice(); go(); };
    return task;
  }
  #calm = 0;
  #since = 0;
  pause(on) { // somebody writes, or has finished. Between two letters nothing else begins
    clearTimeout(this.#calm);
    const now = performance.now();
    ink.down = on;
    meter.on?.writes(on);
    ink.at = now;
    if (on) { this.#since ||= now; this.writing = true; this.host.classList.add("inking"); fastScreen(true); for (const p of this.#live) { p.dtask?.cancel(); p.task?.cancel(); } } // a page still being drawn would take the same thread as the pencil
    else { fastScreen(false); this.#calm = setTimeout(() => { this.writing = false; this.#since = 0; this.host.classList.remove("inking"); this.#release(); }, 320); } // the next stroke often starts at once: do not draw a page in between
  }
  #release() { // go on with a page that was left half drawn, but not while the pencil or a flick still needs the thread
    if (this.#rushed()) return;
    const all = this.#held;
    this.#held = [];
    for (const go of all) go();
    this.#queue();
  }
  #resume() {
    clearTimeout(this.#calm);
    this.writing = false;
    this.#since = 0;
    this.host.classList.remove("inking");
    const all = this.#held;
    this.#held = [];
    for (const go of all) go();
    this.#queue();
  }
  // While nobody does anything: small pictures of the pages around, so that no page is empty when they go by fast
  #peek = debounce(async () => {
    const n = this.pages.length, i = this.current, ahead = isIOS ? 10 : 14, still = () => !this.closed && !this.nap && !this.#rushed() && !this.#jobs && this.current === i && performance.now() - this.#seenAt.t > 280;
    for (let k = 1; k <= ahead; k++) for (const p of [this.pages[i + k], k <= ahead / 2 && this.pages[i - k]]) {
      if (!p || p.src < 0 || p.failed || this.#small.has(p.key) || p.canvas) continue;
      await idle();
      if (!still()) return;
      const scale = Math.sqrt(SMALL * 0.7 / (p.dw * p.dh)), c = h("canvas.pdf", { width: Math.round(p.dw * scale), height: Math.round(p.dh * scale) });
      this.#jobs++;
      try {
        const page = await this.pdf.page(p.src);
        await this.#gently(this.pdf.render(page, c, page.getViewport({ scale, rotation: p.rot }))).promise;
        if (this.#small.has(p.key) || this.closed || this.nap || n !== this.pages.length) c.width = c.height = 0;
        else { this.#small.set(p.key, c); this.#forget(SMALLS); if (p.el && !p.canvas && !p.stand) p.el.prepend((p.stand = c)); }
      } catch (e) { c.width = c.height = 0; console.warn("small picture", e); return; } finally { this.#jobs--; this.#queue(); }
    }
  }, 400);
  // Pictures that were replaced: they stay below the new one until that is surely on the screen. Else the page would blink.
  #drop(old) {
    const small = new Set(this.#small.values());
    requestAnimationFrame(() => requestAnimationFrame(() => { for (const c of old) if (!this.pages.some(p => p.stand === c)) { c.remove(); if (!small.has(c)) c.width = c.height = 0; } }));
  }
  // Everything rests: pictures that are only a little too large or too small are drawn again in their exact size. And when the pages are larger
  // than the picture of a whole page may be, the visible part is drawn alone at full sharpness.
  async #sharpen() {
    if (this.closed || this.pinching || this.nap) return;
    const a = this.scroll.scrollTop, l = this.scroll.scrollLeft, k = this.dpr, pic = this.#pic;
    for (const p of this.#live) if (p.canvas && p.drawn && !p.task && k === window.devicePixelRatio && this.#scaleFor(p) === p.s * pic && (p.canvas.width !== Math.round(p.wd * pic) || p.canvas.height !== Math.round(p.ht * pic))) p.drawn = 0;
    this.#queue();
    const focus = this.pages[this.current], cap = Math.max(2.4e6, this.vw * this.vh * k * k * 1.2);
    for (const p of this.#live) {
      if (p !== focus) { if (p.detail || p.dtask) this.#dropDetail(p); continue; } // one sharp tile: the page on the screen
      if (!p.el || p.src < 0 || p.failed) continue;
      const full = p.s * k, w = Math.round(p.wd * k), ht = Math.round(p.ht * k), x0 = Math.max(0, Math.floor((l - p.left) * k)), y0 = Math.max(0, Math.floor((a - p.top) * k)), x1 = Math.min(w, Math.ceil((l + this.vw - p.left) * k)), y1 = Math.min(ht, Math.ceil((a + this.vh - p.top) * k)); // in whole pixels of the screen
      if (full <= this.#scaleFor(p) * 1.08 || x1 <= x0 || y1 <= y0 || (x1 - x0) * (y1 - y0) > cap) { p.dtask?.cancel(); if (p.detail && !p.task) this.#dropDetail(p); continue; } // a second picture larger than the screen is not drawn
      const box = [x0, y0, x1, y1, full].join();
      if (p.detail?.box === box || p.dtask?.box === box) continue;
      p.dtask?.cancel();
      const canvas = h("canvas.detail", { style: { left: `${x0 / w * 100}%`, top: `${y0 / ht * 100}%`, width: `${(x1 - x0) / w * 100}%`, height: `${(y1 - y0) / ht * 100}%` } });
      canvas.box = box;
      canvas.width = x1 - x0;
      canvas.height = y1 - y0;
      let mine = null;
      try {
        const page = await this.pdf.page(p.src);
        if (!p.el) return;
        const task = this.#gently(this.pdf.render(page, canvas, page.getViewport({ scale: full, rotation: p.rot }), [w / (p.dw * full), 0, 0, ht / (p.dh * full), -x0, -y0]));
        mine = p.dtask = { box, cancel: () => task.cancel() };
        await task.promise;
        if (!p.el || p.dtask !== mine || p.s * this.dpr !== full) { canvas.width = 0; continue; }
        const old = p.detail; // the one before stays until now, stretched with its page
        old ? old.after(canvas) : p.canvas ? p.canvas.after(canvas) : p.stand ? p.stand.after(canvas) : p.el.prepend(canvas);
        p.detail = canvas;
        if (old) this.#drop([old]);
      } catch (e) { canvas.width = 0; if (!(e instanceof RenderingCancelledException)) console.warn(e); } finally { if (p.dtask === mine) p.dtask = null; }
    }
  }
  #dropDetail(only) { for (const p of only ? [only] : this.pages) { p.dtask?.cancel(); p.dtask = null; if (p.detail) { p.detail.remove(); p.detail.width = p.detail.height = 0; p.detail = null; } } }

  // ---------- annotations ----------
  #fresh = null;
  fresh(add) { // whatever add() puts on the page is drawn already, by this.wet. -> the ids
    const ids = (this.#fresh = []);
    try { add(); } finally { this.#fresh = null; }
    return ids;
  }
  settled(ids) { // ink that is dry now. The picture of the older lines stays: only the new line is added to it
    const t0 = meter.on ? performance.now() : 0;
    const on = new Set();
    for (const id of ids) {
      const o = this.model.get(id), p = o && this.#byKey.get(o.p);
      if (!p?.el || o.gone || p.nodes.has(id)) continue;
      if (p.flatIds && this.#flatKind(o) && this.#stamp(p, o)) { (p.recentIds ||= new Set()).add(id); if (p.recentIds.size >= 48) this.#mergeRecent(p); }
      else this.#draw(p, o);
      on.add(p);
    }
    for (const p of on) { lit(p); if (p.tpl || p.pp) this.#slots(p); }
    if (meter.on) meter.on.settled(performance.now() - t0);
  }
  changed(ids) {
    if (this.closed) return;
    if (this.wet.kept.length && !this.#fresh && ids.some(id => this.wet.has(id))) this.wet.dry();
    let structure = false;
    const boxed = new Set(), later = new Set(), drop = new Map();
    for (const id of ids) {
      const o = this.model.objs.get(id);
      if (!o || o.k === "flow" || id.startsWith("fl:") || id.startsWith("pg:") || (this.#fresh && o.k === "pen")) continue;
      let recent = false;
      for (const p of this.#live) if (p.recentIds?.has(id)) recent = true;
      if (recent) continue;
      for (const p of this.#live) if (p.flatIds?.has(id)) { const list = drop.get(p) || []; list.push(id); drop.set(p, list); }
    }
    for (const [p, list] of drop) this.#unflat(p, list);
    for (const id of ids) {
      const o = this.model.objs.get(id);
      if (!o) continue;
      if (o.k === "flow" || id.startsWith("fl:")) { for (const p of this.#live) if (p.fl === id) this.#hint(p); continue; }
      if (id.startsWith("pg:")) { structure = true; continue; }
      if (this.#fresh && o.k === "pen") { // it stays wet for a moment
        this.#fresh.push(id);
        const p = this.#byKey.get(o.p);
        if (p?.slots) this.#slots(p); // the button in a place for text goes when somebody writes there
        continue;
      }
      if (o.p) boxed.add(o.p);
      let recent = false;
      for (const p of this.#live) if (p.recentIds?.has(id)) { p.recentIds.delete(id); later.add(p); recent = true; }
      for (const p of this.#live) if (p.nodes?.has(id)) { p.nodes.get(id).remove(); p.nodes.delete(id); }
      if (o.gone || !o.p) continue;
      const p = this.#byKey.get(o.p);
      if (!p?.el) continue;
      if (p.flatIds && this.#flatKind(o)) { (p.recentIds ||= new Set()).add(o.id); if (!later.has(p) && !this.#stamp(p, o)) { p.recentIds.delete(o.id); this.#draw(p, o); } }
      else this.#draw(p, o);
    }
    for (const p of later) this.#restamp(p);
    if (structure) { this.relist(); this.#visible(); }
    for (const p of this.#live) if ((p.tpl || p.pp) && boxed.has(p.key)) { lit(p); this.#slots(p); } else lit(p);
    this.emit("ink", ids);
  }
  // Many settled strokes are one picture, so a long page does not carry hundreds of shapes while it scrolls.
  // Erasing or selecting lifts only the strokes that are touched. The rest of the picture stays.
  promote(p) { this.#promote(p); }
  #promoteIds(ids) { this.#raise(ids); }
  #flatKind(o) { return o.k === "pen" || o.k === "hl" || o.k === "mark"; }
  #asHighlight(o) { return (o.k === "hl" || o.k === "mark" && o.m === "hl") && o.b !== "n"; }
  #clearFlat(p) {
    for (const c of [...(p.flats || []), p.recentPen, p.recentHigh]) if (c) { c.remove(); c.width = c.height = 0; }
    p.flats = p.flat = p.flatIds = p.flatBox = p.recentIds = p.recentPen = p.recentHigh = null;
    p.flatScale = 0;
  }
  #promote(p) {
    if (!p?.flatIds && !p.recentIds?.size) return;
    const ids = new Set([...(p.flatIds || []), ...(p.recentIds || [])]);
    this.#clearFlat(p);
    if (!p.el) return;
    for (const o of this.model.onPage(p.key)) if (ids.has(o.id) && !o.gone && !p.nodes.has(o.id)) this.#draw(p, o);
    lit(p);
  }
  #bake(p, list) {
    this.#clearFlat(p);
    if (!p.el || !list.length) return;
    const edge = Math.max(p.dw, p.dh, 1), scale = Math.min(2, Math.max(p.s || 1, 0.75), 1600 / edge);
    if (p.dw * p.dh * scale * scale > 3.2e6) return; // bigger than this and the device closes the page
    p.flatScale = scale;
    const highs = [], pens = [];
    for (const o of list) (this.#asHighlight(o) ? highs : pens).push(o);
    const sheet = (items, high) => {
      if (!items.length) return null;
      const c = h(high ? "canvas.inkflat.high" : "canvas.inkflat");
      c.width = Math.max(1, Math.round(p.dw * scale));
      c.height = Math.max(1, Math.round(p.dh * scale));
      const ctx = c.getContext("2d"), [a, b, c0, d, e, f] = p.M;
      ctx.setTransform(a * scale, b * scale, c0 * scale, d * scale, e * scale, f * scale);
      for (const o of [...items].sort((x, y) => (x.z || 0) - (y.z || 0))) drawOn(ctx, o, high);
      return c;
    };
    const made = [sheet(highs, true), sheet(pens, false)].filter(Boolean);
    for (const c of made) p.L.ink.el.before(c); // text in the ink layer stays above the picture
    p.flats = made;
    p.flat = made[0] || null;
    p.flatIds = new Set(list.map(o => o.id));
    p.flatBox = new Map(list.map(o => [o.id, bounds(o)]));
  }
  // Take these strokes out of the picture and leave a hole only where they were. The other strokes stay painted.
  #unflat(p, ids) {
    if (!p?.flatIds) return;
    const rects = [];
    for (const id of ids) {
      if (!p.flatIds.has(id)) continue;
      p.flatIds.delete(id);
      const b = p.flatBox?.get(id);
      p.flatBox?.delete(id);
      if (b) rects.push(b);
    }
    if (rects.length) this.#patch(p, rects);
  }
  // One stroke becomes a shape again, so it can be hidden or moved. The page does not.
  #raise(ids) {
    for (const p of this.pages) {
      if (!p.el) continue;
      const flat = [], recent = [];
      for (const id of ids) { if (p.flatIds?.has(id)) flat.push(id); else if (p.recentIds?.has(id)) recent.push(id); }
      if (recent.length) {
        for (const id of recent) p.recentIds.delete(id);
        this.#restamp(p);
        for (const id of recent) { const o = this.model.get(id); if (o && !o.gone && !p.nodes.has(id)) this.#draw(p, o); }
      }
      if (flat.length) {
        this.#unflat(p, flat);
        for (const id of flat) { const o = this.model.get(id); if (o && !o.gone && !p.nodes.has(id)) this.#draw(p, o); }
      }
      if (flat.length || recent.length) lit(p);
    }
  }
  // Repaint only the rectangles a removed stroke occupied.
  #patch(p, rects) {
    if (!p.flatScale || !p.el) return;
    const scale = p.flatScale, [a, b, c0, d, e, f] = p.M, pad = 3;
    const dev = r => {
      const cs = [[r[0], r[1]], [r[2], r[1]], [r[0], r[3]], [r[2], r[3]]].map(([x, y]) => [(a * x + c0 * y + e) * scale, (b * x + d * y + f) * scale]);
      return [Math.floor(Math.min(...cs.map(q => q[0]))) - pad, Math.floor(Math.min(...cs.map(q => q[1]))) - pad, Math.ceil(Math.max(...cs.map(q => q[0]))) + pad, Math.ceil(Math.max(...cs.map(q => q[1]))) + pad];
    };
    const boxes = rects.map(dev), miss = (u, v) => u[2] < v[0] || u[0] > v[2] || u[3] < v[1] || u[1] > v[3];
    const paint = (canvas, high) => {
      if (!canvas) return;
      const items = [];
      for (const id of p.flatIds) {
        const o = this.model.get(id);
        if (!o || o.gone || this.#asHighlight(o) !== high) continue;
        const r = dev(p.flatBox?.get(id) || bounds(o));
        if (boxes.some(box => !miss(r, box))) items.push(o);
      }
      const ctx = canvas.getContext("2d");
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.beginPath();
      for (const [x0, y0, x1, y1] of boxes) ctx.rect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
      ctx.clip();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(a * scale, b * scale, c0 * scale, d * scale, e * scale, f * scale);
      items.sort((x, y) => (x.z || 0) - (y.z || 0));
      for (const o of items) drawOn(ctx, o, high);
      ctx.restore();
    };
    paint((p.flats || []).find(c => !c.classList.contains("high")), false);
    paint((p.flats || []).find(c => c.classList.contains("high")), true);
  }
  #flatCanvas(p, high) {
    const c = h(high ? "canvas.inkflat.high" : "canvas.inkflat"), scale = p.flatScale;
    c.width = Math.max(1, Math.round(p.dw * scale));
    c.height = Math.max(1, Math.round(p.dh * scale));
    p.L.ink.el.before(c);
    return c;
  }
  // The new line joins the picture of the recent lines. The older picture is not drawn again.
  #stamp(p, o) {
    if (!p.flatScale || !p.el) return false;
    const high = this.#asHighlight(o), key = high ? "recentHigh" : "recentPen";
    let c = p[key];
    if (!c) {
      c = p[key] = this.#flatCanvas(p, high);
      if (high && p.recentPen) p.recentPen.before(c); // a highlight stays under the pen lines
    }
    const ctx = c.getContext("2d"), scale = p.flatScale, [a, b, c0, d, e, f] = p.M;
    ctx.save();
    ctx.setTransform(a * scale, b * scale, c0 * scale, d * scale, e * scale, f * scale);
    drawOn(ctx, o, high);
    ctx.restore();
    return true;
  }
  #restamp(p) { // one of the recent lines was undone: draw those few again, not the whole page
    for (const c of [p.recentPen, p.recentHigh]) if (c) { const x = c.getContext("2d"); x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, c.width, c.height); }
    if (!p.recentIds?.size || !p.flatScale) return;
    const list = [];
    for (const id of p.recentIds) { const o = this.model.get(id); if (o && !o.gone) list.push(o); }
    list.sort((x, y) => (x.z || 0) - (y.z || 0));
    for (const o of list) this.#stamp(p, o);
  }
  #mergeRecent(p) { // recent pen lines join the older pen picture. Highlights stay above the pens, so they are not moved under them
    if (!p.recentIds?.size || !p.recentPen) return;
    const ids = [];
    for (const id of p.recentIds) { const o = this.model.get(id); if (o && !o.gone && !this.#asHighlight(o)) ids.push(id); }
    if (ids.length < 48) return;
    let dst = (p.flats || []).find(c => !c.classList.contains("high"));
    if (!dst) {
      dst = this.#flatCanvas(p, false);
      const top = p.recentHigh || p.recentPen;
      if (top) top.before(dst);
      p.flats = [...(p.flats || []), dst];
      if (!p.flat) p.flat = dst;
    }
    const ctx = dst.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(p.recentPen, 0, 0);
    const x = p.recentPen.getContext("2d");
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, p.recentPen.width, p.recentPen.height);
    for (const id of ids) { p.recentIds.delete(id); p.flatIds.add(id); const o = this.model.get(id); if (o) (p.flatBox ||= new Map()).set(id, bounds(o)); }
  }
  #draw(p, o) {
    const el = this.node(o);
    if (!el) return;
    const under = o.k === "img" ? (o.bl && o.fx && !isDark(p.pc) ? "under" : "img") : o.fl ? "img" : (o.k === "hl" || o.k === "mark" && o.m === "hl") && o.b !== "n" ? "hl" : "ink", g = p.L[under].g;
    el._z = o.b === "n" || o.fx ? o.z - 1e13 : o.fl ? o.z - 5e12 : o.z; // highlights on dark pages lie below the handwriting, merged pictures and then the text of the page below other pictures
    if (o.fl) { el.dataset.fl = o.fl; el.classList.toggle("ghost", o.fl === this.hidden); }
    let next = null;
    for (let c = g.lastElementChild; c && c._z > el._z; c = c.previousElementSibling) next = c;
    g.insertBefore(el, next);
    p.nodes.set(o.id, el);
  }
  node(o) {
    if (o.k === "text") {
      const g = s("g", { transform: `translate(${o.x} ${o.y}) rotate(${o.r || 0})`, class: "text" });
      if (o.bg) g.append(s("rect", { width: o.wd, height: boxHeight(o), fill: o.bg }));
      if (o.rl) { svgRich(o, g); return g; }
      const t = s("text", { "font-size": o.fs, fill: o.c, "font-family": NOTE_FONT });
      (o.ln || [o.t]).forEach((line, i) => { const l = s("tspan", { x: 0, y: o.fs * (BASE + i * LINE) }); l.textContent = line || " "; t.append(l); });
      g.append(t);
      return g;
    }
    if (o.k === "img") {
      const [x, y, width, height] = o.cr || [0, 0, o.wd, o.ht], im = s("image", { x, y, width, height, preserveAspectRatio: "none" }), g = s("g", { transform: `translate(${o.x} ${o.y}) rotate(${o.r || 0})` });
      this.picture(o.a).then(b => { if (b) { im.setAttribute("href", this.url(o.a, b)); this.#tone(o.a, b); } }).catch(() => {});
      if (o.cr) { const frame = s("svg", { width: o.wd, height: o.ht }); frame.append(im); g.append(frame); } else g.append(im); // the inner svg cuts off what lies outside the box
      return g;
    }
    let p = null;
    try { p = paint(o); } catch { return null; }
    return p && s("path", { d: svgD(p.path), fill: p.fill || "none", "fill-opacity": p.fillAlpha, stroke: p.stroke, "stroke-width": p.width, "stroke-linecap": p.cap, "stroke-linejoin": "round", opacity: p.alpha });
  }
  static urls = new Map();
  url(id, blob) { if (!Viewer.urls.has(id)) Viewer.urls.set(id, URL.createObjectURL(blob)); return Viewer.urls.get(id); }
  pictureArrived(id) { this.changed([...this.model.objs.values()].filter(o => o.a === id && !o.gone).map(o => o.id)); }
  ghost(ids, on) { this.wet.dry(); this.#promoteIds(ids); for (const p of this.pages) if (p.nodes) for (const id of ids) p.nodes.get(id)?.classList.toggle("ghost", on); }
  nudge(ids, transform) { this.wet.dry(); this.#promoteIds(ids); for (const p of this.pages) if (p.nodes) for (const id of ids) { const el = p.nodes.get(id); if (!el) continue; el._t ??= el.getAttribute("transform") || ""; if (transform === null) { el._t ? el.setAttribute("transform", el._t) : el.removeAttribute("transform"); el._t = undefined; } else el.setAttribute("transform", `${transform} ${el._t}`); } }

  // How bright a picture is, coarsely: id -> { w, h, v }. An X-ray needs other highlights than a table.
  static tones = new Map();
  async #tone(id, blob) {
    if (Viewer.tones.has(id)) return;
    Viewer.tones.set(id, null);
    try {
      await idle();
      const bmp = await createImageBitmap(blob), w = 48, ht = clamp(Math.round(48 * bmp.height / bmp.width), 1, 200), c = h("canvas", { width: w, height: ht }), ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0, w, ht);
      bmp.close();
      const px = ctx.getImageData(0, 0, w, ht).data;
      Viewer.tones.set(id, { w, h: ht, v: Uint8Array.from({ length: w * ht }, (_, i) => px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11) });
    } catch { Viewer.tones.delete(id); }
  }
  // Average brightness of the page under some points: highlights on dark slides need another look
  dark(p, pts) {
    const pics = stacked(this.model.onPage(p.key).filter(o => o.k === "img" && Viewer.tones.get(o.a))).reverse(), paperDark = isDark(p.pc);
    if (!p.canvas && !pics.length) return paperDark;
    const ctx = p.canvas?.getContext("2d");
    let sum = 0, n = 0;
    for (const [x, y] of pts) {
      const o = pics.find(o => hit(o, x, y, 0)), t = o && Viewer.tones.get(o.a);
      if (t) {
        const [u, v] = boxInner(o, x, y), [l, tp, w, ht] = o.cr || [0, 0, o.wd, o.ht], i = Math.floor((u - l) / w * t.w), j = Math.floor((v - tp) / ht * t.h);
        if (i >= 0 && j >= 0 && i < t.w && j < t.h) { sum += t.v[j * t.w + i]; n++; continue; }
      }
      if (!ctx) { sum += paperDark ? 30 : 245; n++; continue; }
      const [dx, dy] = this.toDisplay(p, x, y), px = Math.round(dx * p.drawn), py = Math.round(dy * p.drawn);
      if (px < 0 || py < 0 || px >= p.canvas.width || py >= p.canvas.height) continue;
      const d = ctx.getImageData(px, py, 1, 1).data;
      sum += d[0] * 0.3 + d[1] * 0.59 + d[2] * 0.11; n++;
    }
    return n > 0 && sum / n < 95;
  }

  // ---------- drawing in progress, on the transparent layer above everything ----------
  #dirty = null;
  #glass = [1, 1];
  sketch(p, draw, blend, more) { // more: added to what is there
    const { ctx, liveK: k } = this;
    if (!more) this.clearLive();
    if (!this.live.width) [this.live.width, this.live.height] = this.#glass; // as large as the screen: only when something needs it
    this.live.style.mixBlendMode = blend || "normal";
    this.live.classList.toggle("dusk", isDark(p.pc));
    const r = this.scroll.getBoundingClientRect(), hr = this.host.getBoundingClientRect(), S = p.s * k, [a, b, c, d, e, f] = p.M;
    const ox = (r.left - hr.left + p.left - this.scroll.scrollLeft) * k, oy = (r.top - hr.top + p.top - this.scroll.scrollTop) * k;
    ctx.save();
    ctx.beginPath();
    if (this.joined) { const i = p.i, over = (this.pages[i - 1]?.dh || 0) * S, under = (this.pages[i + 1]?.dh || 0) * S; ctx.rect(ox, oy - over, p.dw * S, over + p.dh * S + under); } else ctx.rect(ox, oy, p.dw * S, p.dh * S);
    ctx.clip();
    const sx = p.wd / p.dw * k, sy = p.ht / p.dh * k; // as the page itself is drawn, see wet.js
    ctx.transform(a * sx, b * sy, c * sx, d * sy, e * sx + ox, f * sy + oy);
    draw(ctx, drawOn);
    ctx.restore();
    this.#dirty = true;
  }
  clearLive() { if (this.#dirty) { this.ctx.clearRect(0, 0, this.live.width, this.live.height); this.#dirty = null; } }

  // ---------- text on a page ----------
  geo(p) {
    if (p.fl) { // typed here
      const o = this.model.get(`ft:${p.key}`);
      if (o && !this.#typed.has(o)) this.#typed.set(o, TextGeo.fromLines(o, st => cssFont([st[0], 50, "", st[3]])));
      return Promise.resolve(o ? this.#typed.get(o) : new TextGeo("", []));
    }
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
