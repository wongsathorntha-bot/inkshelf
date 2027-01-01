// The ink that is still wet: what somebody writes right now, and what was written a moment ago.
// The browser hands a whole canvas over to the screen for every picture, so here are many small ones, and only those with something new on them
// are touched. They lie in the sheet with the pages and move with it. A finished line stays here until the pencil rests. Then it gets its place
// on the page with all the others: adding it there makes the browser paint a part of the page again, and that must not happen between two letters.
import { h } from "./util.js";
import { isDark } from "./paper.js";
import { trace } from "./objects.js";
import { brush, even } from "./stroke.js";

const T = 256;      // the side of a tile
const REST = 600;   // so long after the last line the ink dries, in milliseconds
const SPARE = 8;    // tiles that are kept for the next time
const join = (a, b) => (!a ? b : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
const meet = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

export class Wet {
  kept = [];      // finished lines: { ids, page, box, look, path }
  live = null;    // the one that is being written
  tiles = new Map();
  #spare = [];
  #timer = 0;
  static whole = false; // one canvas as large as the screen instead, as before 2.9: to compare the two, see inkmeter.js
  constructor(view) { this.view = view; this.el = h(".wet"); view.sheet.append(this.el); }

  // look: { s: "ball" | "fountain" | "hl", c, w, blend, alpha }
  start(page, look, line) {
    clearTimeout(this.#timer);
    const dusk = isDark(page.pc), blend = look.blend || "";
    if (this.kept.length && (blend || this.blend || this.dusk !== dusk)) this.dry(); // these would mix in another way
    if (this.blend !== blend) this.el.style.mixBlendMode = (this.blend = blend) || "normal";
    if (this.dusk !== dusk) this.el.classList.toggle("dusk", (this.dusk = dusk));
    return (this.live = new Live(this, page, look, line));
  }
  // A line is finished. ids: the objects that it has become
  keep(live, ids, path) {
    if (this.live === live) this.live = null;
    const P = new Path2D();
    trace(P, path);
    this.kept.push({ ids, page: live.page, look: live.look, box: join(live.whole, live.last), path: P });
    this.paint(live.page, join(live.whole, live.last)); // as it will stay: nothing changes when it dries
    this.rest();
  }
  drop(live) { if (this.live !== live) return; this.live = null; if (this.kept.length) { this.paint(live.page, join(live.whole, live.last)); this.rest(); } else this.clear(); }
  rest() { clearTimeout(this.#timer); this.#timer = setTimeout(() => this.dry(), REST); }
  has(id) { return this.kept.some(k => k.ids.includes(id)); }
  dry() { // everything gets its place on the page, and the tiles leave in the same moment
    clearTimeout(this.#timer);
    const all = this.kept;
    if (!all.length) return;
    this.kept = [];
    this.view.settled(all.flatMap(k => k.ids));
    this.clear();
    if (this.live) this.paint(this.live.page, join(this.live.whole, this.live.last));
  }
  clear() {
    if (Wet.whole) this.view.clearLive();
    for (const t of this.tiles.values()) {
      t.el.remove();
      if (this.#spare.length < SPARE && t.el.width === t.el.height) { t.ctx.setTransform(1, 0, 0, 1, 0, 0); t.ctx.clearRect(0, 0, t.el.width, t.el.height); this.#spare.push(t); } else t.el.width = t.el.height = 0;
    }
    this.tiles.clear();
  }
  close() { clearTimeout(this.#timer); this.kept = []; this.live = null; this.clear(); for (const t of this.#spare) t.el.width = t.el.height = 0; this.#spare = []; }
  warm() { const px = Math.round(T * this.k); while (this.#spare.length < 4) { const t = this.#make(px, px); t.ctx.fillRect(0, 0, 1, 1); t.ctx.clearRect(0, 0, 1, 1); this.#spare.push(t); } } // the first touch should not have to wait for them
  get k() { return Math.min(window.devicePixelRatio || 1, 3); }
  #make(w, ht) { const el = h("canvas", { width: w, height: ht }); return { el, ctx: el.getContext("2d") }; }
  #tile(i, j) {
    const key = `${i},${j}`, { k, view } = this;
    let t = this.tiles.get(key);
    if (t) return t;
    const w = Math.min(T, Math.ceil(view.wide - i * T)), ht = Math.min(T, Math.ceil(view.tall - j * T)); // none sticks out of the sheet: it would grow
    if (w <= 0 || ht <= 0) return null;
    const W = Math.round(w * k), H = Math.round(ht * k), at = this.#spare.findIndex(s => s.el.width === W && s.el.height === H);
    t = at < 0 ? this.#make(W, H) : this.#spare.splice(at, 1)[0];
    t.el.style.cssText = `left:${i * T}px;top:${j * T}px;width:${W / k}px;height:${H / k}px`;
    this.tiles.set(key, t);
    this.el.append(t.el);
    return t;
  }
  // Draws one part again, in points of the page: the finished lines there and the one that is being written
  paint(page, box) {
    if (!box) return;
    if (Wet.whole) return this.#screen();
    const { view, k } = this, [l, t, r, b] = view.boxOnSheet(page, box), all = this.kept.filter(x => x.page !== page || meet(x.box, box));
    for (let i = Math.max(0, Math.floor((l - 1) / T)); i * T < r + 1; i++) for (let j = Math.max(0, Math.floor((t - 1) / T)); j * T < b + 1; j++) {
      const tile = this.#tile(i, j);
      if (!tile) continue;
      const { ctx, el } = tile, x0 = Math.max(0, Math.floor((l - i * T) * k) - 1), y0 = Math.max(0, Math.floor((t - j * T) * k) - 1), x1 = Math.min(el.width, Math.ceil((r - i * T) * k) + 1), y1 = Math.min(el.height, Math.ceil((b - j * T) * k) + 1);
      if (x1 <= x0 || y1 <= y0) continue;
      const part = [l, t, r, b];
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, y0, x1 - x0, y1 - y0);
      ctx.clip();
      ctx.clearRect(x0, y0, x1 - x0, y1 - y0);
      for (const o of all) this.#ink(ctx, o.page, o.look, i, j, part, o.path);
      if (this.live) this.#ink(ctx, this.live.page, this.live.look, i, j, part, null, this.live.near(page === this.live.page ? box : null));
      ctx.restore();
    }
  }
  #screen() {
    const { view, live } = this, all = [...this.kept, ...(live ? [live] : [])];
    view.clearLive();
    for (const o of all) view.sketch(o.page, ctx => { if (!o.path || o === live) { ctx.beginPath(); for (const q of live.near(null)) trace(ctx, q); } this.#color(ctx, o.look, o === live ? null : o.path); }, this.blend, true);
  }
  #color(ctx, look, path) {
    ctx.globalAlpha = look.alpha ?? 1;
    if (look.s === "fountain") { ctx.fillStyle = look.c; path ? ctx.fill(path) : ctx.fill(); }
    else { ctx.strokeStyle = look.c; ctx.lineWidth = look.w; ctx.lineCap = look.s === "hl" ? "butt" : "round"; ctx.lineJoin = "round"; path ? ctx.stroke(path) : ctx.stroke(); }
  }
  #ink(ctx, p, look, i, j, [l, t, r, b], path, parts) {
    const { k, view } = this, sx = p.wd / p.dw * k, sy = p.ht / p.dh * k, [a, bb, c, d, e, f] = p.M, // as its page is drawn: that ends at whole pixels
      [pl, pt, pr, pb] = view.ground(p);
    ctx.save();
    if (l < pl || t < pt || r > pr || b > pb) { ctx.setTransform(k, 0, 0, k, -i * T * k, -j * T * k); ctx.beginPath(); ctx.rect(pl, pt, pr - pl, pb - pt); ctx.clip(); } // not beside the page
    ctx.setTransform(a * sx, bb * sy, c * sx, d * sy, (p.left - i * T) * k + e * sx, (p.top - j * T) * k + f * sy);
    if (!path) { ctx.beginPath(); for (const q of parts) trace(ctx, q); }
    this.#color(ctx, look, path);
    ctx.restore();
  }
}

const PIECE = 16; // points of the line in one piece
class Live {
  pieces = [];  // what does not change any more: { path, box }
  from = 0;     // where the part begins that still does
  path = [];    // its path
  last = null;  // and where it lies
  whole = null; // where the pieces lie
  constructor(wet, page, look, line) { Object.assign(this, { wet, page, look, line }); }
  #cut(a, b) { return this.line.out.slice(Math.max(0, a - 1) * 3, b * 3); }
  #shape(pts) { return this.look.s === "fountain" ? brush(pts, this.look.w, { whole: false }) : even(pts, 3, this.look.w, false); }
  #box(pts) {
    const m = this.look.w * (this.look.s === "fountain" ? 1.4 : 0.72) + this.line.px;
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (let i = 0; i < pts.length; i += 3) { const x = pts[i], y = pts[i + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    return [x0 - m, y0 - m, x1 + m, y1 + m];
  }
  draw(more) {
    if (this.wet.live !== this) return;
    const n = this.line.smooth(more);
    let part = this.last;
    while (this.line.done - this.from >= PIECE + 2) { // one point more on both sides: so the pieces lie on each other a little
      const to = this.from + PIECE, pts = this.#cut(this.from, to + 2), box = this.#box(pts);
      this.pieces.push({ path: this.#shape(pts), box });
      this.whole = join(this.whole, box);
      part = join(part, box);
      this.from = to;
    }
    const pts = this.#cut(this.from, n);
    this.path = this.#shape(pts);
    this.last = this.#box(pts);
    this.wet.paint(this.page, join(part, this.last));
  }
  end() { const n = this.line.smooth(); this.last = join(this.last, this.#box(this.#cut(this.from, n))); } // the last points; what was only expected goes
  near(box) { const out = []; for (const p of this.pieces) if (!box || meet(p.box, box)) out.push(p.path); out.push(this.path); return out; }
  hide() { this.wet.drop(this); } // it has become a clean shape
}
