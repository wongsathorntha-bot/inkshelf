// The ink that is still wet: what somebody writes right now, and what was written a moment ago.
// The browser hands a whole canvas over to the screen for every picture, so here are many small ones, and only those with something new on them
// are touched. They lie in the sheet with the pages and move with it. A finished line stays here until the pencil rests. Then it gets its place
// on the page with all the others: adding it there makes the browser paint a part of the page again, and that must not happen between two letters.
import { h, isWebKit } from "./util.js";
import { isDark } from "./paper.js";
import { trace } from "./objects.js?89";
import { brush, ribbon } from "./stroke.js?89";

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
  #ctx = null;
  #screenOn = false;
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
    this.#clearTip();
    this.rest();
  }
  drop(live) { if (this.live !== live) return; this.live = null; if (this.kept.length) { this.paint(live.page, join(live.whole, live.last)); this.rest(); } else this.clear(); this.#clearTip(); }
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
    this.#clearTip();
    if (Wet.whole) this.view.clearLive();
    for (const t of this.tiles.values()) {
      t.el.remove();
      if (this.#spare.length < SPARE && t.w === t.h) { t.ctx.setTransform(1, 0, 0, 1, 0, 0); t.ctx.clearRect(0, 0, t.w, t.h); this.#spare.push(t); } else this.#free(t);
    }
    this.tiles.clear();
  }
  close() { clearTimeout(this.#timer); this.kept = []; this.live = null; this.clear(); for (const t of this.#spare) this.#free(t); this.#spare = []; }
  #free(t) { const c = t.ctx.canvas; try { c.width = c.height = 0; } catch { /* a tile handed to the screen cannot be resized */ } }
  warm() { const px = Math.round(T * this.k); while (this.#spare.length < 4) { const t = this.#make(px, px); t.ctx.fillRect(0, 0, 1, 1); t.ctx.clearRect(0, 0, 1, 1); this.#spare.push(t); } } // the first touch should not have to wait for them
  get k() { return Math.min(window.devicePixelRatio || 1, 3); }
  #make(w, ht) {
    const el = h("canvas", { width: w, height: ht }), fast = !this.blend; // a plain pen can skip the wait to be drawn with the rest of the page. A highlight cannot: it has to mix with the text
    let bitmap = el;
    // On iPhone and iPad a normal canvas is only shown at 60 Hz. Handing the tile to the screen lets a new stroke appear on the very next refresh, up to 120 Hz.
    if (fast && isWebKit && w <= 1024 && ht <= 1024 && el.transferControlToOffscreen) { try { bitmap = el.transferControlToOffscreen(); } catch { bitmap = el; } }
    let ctx = null;
    try { ctx = bitmap.getContext("2d", fast ? { desynchronized: true, alpha: true } : { alpha: true }); } catch { ctx = null; }
    ctx ||= bitmap.getContext("2d");
    return { el, ctx, fast, w, h: ht };
  }
  #tile(i, j) {
    const key = `${i},${j}`, { k, view } = this;
    let t = this.tiles.get(key);
    if (t) return t;
    const w = Math.min(T, Math.ceil(view.wide - i * T)), ht = Math.min(T, Math.ceil(view.tall - j * T)); // none sticks out of the sheet: it would grow
    if (w <= 0 || ht <= 0) return null;
    const fast = !this.blend, W = Math.round(w * k), H = Math.round(ht * k), at = this.#spare.findIndex(s => s.fast === fast && s.w === W && s.h === H);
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
      const { ctx, w: tw, h: th } = tile, x0 = Math.max(0, Math.floor((l - i * T) * k) - 1), y0 = Math.max(0, Math.floor((t - j * T) * k) - 1), x1 = Math.min(tw, Math.ceil((r - i * T) * k) + 1), y1 = Math.min(th, Math.ceil((b - j * T) * k) + 1);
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
    if (look.s === "fountain" || look.s === "hl" || look.s === "ball") { ctx.fillStyle = look.c; path ? ctx.fill(path) : ctx.fill(); }
    else { ctx.strokeStyle = look.c; ctx.lineWidth = look.w; ctx.lineCap = "round"; ctx.lineJoin = "round"; path ? ctx.stroke(path) : ctx.stroke(); }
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
  // The width the pen actually draws, in page points. Matches the finished stroke so it does not jump when the pencil lifts.
  #width(look, p) {
    if (look.s === "fountain") return look.w * 1.7;
    if (look.s === "hl") return look.w;
    const size = look.w * 1.2;
    return 2 * Math.max(0.02, size * (0.5 - 0.34 * (0.5 - (p ?? 0.5))));
  }
  // A zoomed page is larger than the screen. The stroke is drawn on a layer of that size, and only put on the page when the pencil lifts.
  #zoomed(page) { const { view } = this; return !Wet.whole && !!page && page.wd * page.ht > view.vw * view.vh * 1.15; }
  #tipCtx() {
    const v = this.view, c = v.tip;
    if (!c) return null;
    const g = v.origin(), k = this.k, w = Math.max(1, Math.round((g.hw || v.vw) * k)), h = Math.max(1, Math.round((g.hh || v.vh) * k));
    if (c.width !== w || c.height !== h) {
      if (this.live && c.width) return this.#ctx; // the picture stays until the pencil lifts
      c.width = w; c.height = h; this.#ctx = null;
    }
    if (!this.#ctx) { try { this.#ctx = c.getContext("2d", { alpha: true, desynchronized: true }); } catch { this.#ctx = null; } this.#ctx ||= c.getContext("2d"); }
    return this.#ctx;
  }
  #clearTip() { const c = this.view.tip; if (this.#screenOn && c?.width && this.#ctx) this.#ctx.setTransform(1, 0, 0, 1, 0, 0), this.#ctx.clearRect(0, 0, c.width, c.height); this.#screenOn = false; }
  #dashScreen(page, look, pts) {
    const ctx = this.#tipCtx();
    if (!ctx || !pts.length) return false;
    const v = this.view, g = v.origin(), k = this.k, el = v.tip, [a, bb, c, d, e, f] = page.M;
    const sx = page.wd / page.dw * k, sy = page.ht / page.dh * k;
    const ox = (g.left - g.hx + page.left - v.scroll.scrollLeft) * k, oy = (g.top - g.hy + page.top - v.scroll.scrollTop) * k;
    const blend = look.blend || "normal";
    if (el.style.mixBlendMode !== blend) el.style.mixBlendMode = blend;
    el.classList.toggle("dusk", isDark(page.pc));
    ctx.save();
    const [pl, pt, pr, pb] = v.ground(page);
    const x0 = (pl - v.scroll.scrollLeft + g.left - g.hx) * k, y0 = (pt - v.scroll.scrollTop + g.top - g.hy) * k;
    const x1 = (pr - v.scroll.scrollLeft + g.left - g.hx) * k, y1 = (pb - v.scroll.scrollTop + g.top - g.hy) * k;
    const L = Math.max(0, x0), T = Math.max(0, y0), R = Math.min(el.width, x1), B = Math.min(el.height, y1);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.rect(L, T, Math.max(0, R - L), Math.max(0, B - T));
    ctx.clip();
    ctx.setTransform(a * sx, bb * sy, c * sx, d * sy, e * sx + ox, f * sy + oy);
    this.#stroke(ctx, look, pts);
    ctx.restore();
    this.#screenOn = true;
    return true;
  }
  #stroke(ctx, look, pts) {
    const n = pts.length / 3;
    if (!n) return;
    const w = i => this.#width(look, pts[i * 3 + 2]);
    ctx.globalAlpha = look.alpha ?? 1;
    ctx.strokeStyle = look.c;
    ctx.fillStyle = look.c;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (n === 1) { ctx.beginPath(); ctx.arc(pts[0], pts[1], w(0) / 2, 0, Math.PI * 2); ctx.fill(); return; }
    if (look.s === "fountain" || look.s === "hl") {
      ctx.lineWidth = w(0);
      ctx.beginPath();
      ctx.moveTo(pts[0], pts[1]);
      for (let i = 1; i < n; i++) ctx.lineTo(pts[i * 3], pts[i * 3 + 1]);
      ctx.stroke();
      return;
    }
    let i = 1; // one stroke for a run of the same width. A stroke per sample is what the pencil waits on, most of all when the page is large
    while (i < n) {
      const width = (w(i - 1) + w(i)) / 2;
      let j = i + 1;
      while (j < n && Math.abs((w(j - 1) + w(j)) / 2 - width) < 0.12) j++;
      ctx.beginPath();
      ctx.lineWidth = width;
      ctx.moveTo(pts[(i - 1) * 3], pts[(i - 1) * 3 + 1]);
      for (let q = i; q < j; q++) ctx.lineTo(pts[q * 3], pts[q * 3 + 1]);
      ctx.stroke();
      i = j;
    }
  }
  // Add ink. Nothing already on the tile is cleared: that is what keeps the pencil from waiting.
  dash(page, look, pts) {
    const n = pts.length / 3;
    if (!n) return;
    if (this.#zoomed(page) && this.#dashScreen(page, look, pts)) return;
    const w = i => this.#width(look, pts[i * 3 + 2]);
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, maxR = 0;
    for (let i = 0; i < n; i++) {
      const x = pts[i * 3], y = pts[i * 3 + 1], r = w(i) / 2;
      if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; if (r > maxR) maxR = r;
    }
    this.#mark(page, [x0 - maxR - 1, y0 - maxR - 1, x1 + maxR + 1, y1 + maxR + 1], ctx => this.#stroke(ctx, look, pts));
  }
  // Take back only the bit that was drawn ahead of the pencil.
  undoTip(page, look, raw, sent, box) {
    if (this.#zoomed(page)) { this.#clearTip(); if (sent >= 1) this.#dashScreen(page, look, raw.slice(0, sent * 3)); return; }
    const { view, k } = this, [l, t, r, b] = view.boxOnSheet(page, box), part = [l, t, r, b];
    const all = this.kept.filter(x => x.page !== page || meet(x.box, box));
    for (let i = Math.max(0, Math.floor((l - 1) / T)); i * T < r + 1; i++) for (let j = Math.max(0, Math.floor((t - 1) / T)); j * T < b + 1; j++) {
      const tile = this.#tile(i, j);
      if (!tile) continue;
      const { ctx, w: tw, h: th } = tile, x0 = Math.max(0, Math.floor((l - i * T) * k) - 1), y0 = Math.max(0, Math.floor((t - j * T) * k) - 1), x1 = Math.min(tw, Math.ceil((r - i * T) * k) + 1), y1 = Math.min(th, Math.ceil((b - j * T) * k) + 1);
      if (x1 <= x0 || y1 <= y0) continue;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(x0, y0, x1 - x0, y1 - y0);
      for (const o of all) this.#ink(ctx, o.page, o.look, i, j, part, o.path);
    }
    if (sent < 1) return;
    const pad = (look.w || 1) + 2, hit = i => { const x = raw[i * 3], y = raw[i * 3 + 1]; return x >= box[0] - pad && x <= box[2] + pad && y >= box[1] - pad && y <= box[3] + pad; };
    let start = sent;
    for (let i = 0; i < sent; i++) if (hit(i)) start = Math.min(start, Math.max(0, i - 1));
    if (start >= sent) start = Math.max(0, sent - 2);
    this.dash(page, look, raw.slice(start * 3, sent * 3));
  }
  #mark(page, box, draw) {
    const { view, k } = this, [l, t, r, b] = view.boxOnSheet(page, box), [pl, pt, pr, pb] = view.ground(page);
    const sx = page.wd / page.dw * k, sy = page.ht / page.dh * k, [a, bb, c, d, e, f] = page.M;
    const edge = l < pl - 1 || t < pt - 1 || r > pr + 1 || b > pb + 1;
    for (let i = Math.max(0, Math.floor((l - 1) / T)); i * T < r + 1; i++) for (let j = Math.max(0, Math.floor((t - 1) / T)); j * T < b + 1; j++) {
      const tile = this.#tile(i, j);
      if (!tile) continue;
      const { ctx } = tile;
      ctx.save();
      if (edge) { // only the page, and only this tile. A clip as large as the zoomed page is what made the pencil wait
        const x0 = Math.max(0, (pl - i * T) * k), y0 = Math.max(0, (pt - j * T) * k), x1 = Math.min(tile.w, (pr - i * T) * k), y1 = Math.min(tile.h, (pb - j * T) * k);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.beginPath();
        ctx.rect(x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
        ctx.clip();
      }
      ctx.setTransform(a * sx, bb * sy, c * sx, d * sy, (page.left - i * T) * k + e * sx, (page.top - j * T) * k + f * sy);
      draw(ctx);
      ctx.restore();
    }
  }
}

const PIECE = 16; // points of the line in one piece
class Live {
  pieces = [];  // what does not change any more: { path, box }
  from = 0;     // where the part begins that still does
  path = [];    // its path
  last = null;  // and where it lies
  whole = null; // where the pieces lie
  sent = 0;     // how many real points are already on the tile
  ghost = null; // where the predicted tip was drawn, so only that can be taken back
  constructor(wet, page, look, line) { Object.assign(this, { wet, page, look, line }); }
  #cut(a, b) { return this.line.out.slice(Math.max(0, a - 1) * 3, b * 3); }
  #shape(pts) { return this.look.s === "fountain" ? brush(pts, this.look.w, { thin: 0, even: false, whole: false }) : this.look.s === "hl" ? ribbon(pts, this.look.w, 3) : brush(pts, this.look.w, { size: this.look.w * 1.2, thin: 0.34, whole: false }); }
  #box(pts) {
    const m = this.look.w * (this.look.s === "fountain" ? 1.4 : 0.9) + this.line.px;
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (let i = 0; i < pts.length; i += 3) { const x = pts[i], y = pts[i + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    return [x0 - m, y0 - m, x1 + m, y1 + m];
  }
  draw(more) {
    if (this.wet.live !== this) return;
    const raw = this.line.raw, n = raw.length / 3;
    if (this.ghost) { this.wet.undoTip(this.page, this.look, raw, this.sent, this.ghost); this.ghost = null; }
    if (n > this.sent) {
      const from = Math.max(0, this.sent - 1), pts = raw.slice(from * 3, n * 3);
      this.wet.dash(this.page, this.look, pts);
      this.whole = join(this.whole, this.#box(pts));
      this.sent = n;
    }
    if (more?.length >= 3 && n >= 1) {
      const tip = raw.slice((n - 1) * 3).concat(more);
      this.ghost = this.#box(tip);
      this.wet.dash(this.page, this.look, tip);
    }
    this.last = this.ghost || this.whole;
    this.seen = join(this.seen, this.whole);
  }
  end() {
    const n = this.line.smooth();
    this.last = join(join(this.seen, this.#box(this.#cut(0, n))), this.ghost);
  }
  near(box) { const out = []; for (const p of this.pieces) if (!box || meet(p.box, box)) out.push(p.path); out.push(this.path); return out; }
  hide() { this.wet.drop(this); } // it has become a clean shape
}
