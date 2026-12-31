// Cutting a picture. The whole picture is shown, what will be cut off is dimmed, and a frame with handles says what stays.
// Nothing is lost by it: the picture itself is kept whole, so it can be cut differently at any time.
import { h, clamp } from "./util.js";
import { boxPoint, boxInner } from "./objects.js";

export class Crop {
  constructor(view, page, o, url, onmove, keep) { // keep: what was left of it the last time
    const [x, y, w, ht] = (this.all = o.cr || [0, 0, o.wd, o.ht]); // where the whole picture lies, seen from the frame it has now
    this.first = this.keep = [Math.max(0, x), Math.max(0, y), Math.min(o.wd, x + w), Math.min(o.ht, y + ht)]; // left, top, right, bottom
    if (keep) this.first = this.keep = keep;
    Object.assign(this, { view, page, o, onmove });
    this.hole = h("i");
    this.frame = h(".cropframe", { dataset: { d: "move" } }, ["nw", "n", "ne", "e", "se", "s", "sw", "w"].map(d => h("i", { dataset: { d } })));
    this.el = h(".crop", { onpointerdown: e => this.#down(e) }, h("img", { src: url, alt: "", draggable: false }), h(".cropshade", this.hole), this.frame);
    view.sheet.append(this.el);
    this.place();
  }
  close() { this.el.remove(); }
  get changed() { return this.keep.some((v, i) => Math.abs(v - this.first[i]) > 0.05); }
  get result() {
    const { o, all: [x, y, w, ht], keep: [a, b, c, d] } = this, [nx, ny] = boxPoint(o, a, b), whole = Math.max(Math.abs(a - x), Math.abs(b - y), Math.abs(c - x - w), Math.abs(d - y - ht)) < 0.3;
    return { x: nx, y: ny, wd: c - a, ht: d - b, cr: whole ? undefined : [x - a, y - b, w, ht] };
  }
  get part() { const { all: [x, y, w, ht], keep: [a, b, c, d] } = this; return [(a - x) / w, (b - y) / ht, (c - x) / w, (d - y) / ht].map(v => clamp(v, 0, 1)); } // the same, as parts of the whole picture
  reset() { const [x, y, w, ht] = this.all; this.keep = [x, y, x + w, y + ht]; this.place(); }
  place() {
    const v = this.view, page = (this.page = v.pages.find(p => p.key === this.page.key) || this.page), { o, all: [x, y, w, ht], keep: [a, b, c, d] } = this, turn = ((o.r || 0) + page.rot) % 360, [left, top] = v.toSheet(page, ...boxPoint(o, x, y)), px = n => `${n * v.S}px`;
    Object.assign(this.el.style, { left: `${left}px`, top: `${top}px`, width: px(w), height: px(ht), transform: turn ? `rotate(${turn}deg)` : "" });
    for (const el of [this.hole, this.frame]) Object.assign(el.style, { left: px(a - x), top: px(b - y), width: px(c - a), height: px(d - b) });
    this.onmove?.();
  }
  get box() { // the frame on the sheet: [left, top, right, bottom]
    const { o, keep: [a, b, c, d] } = this, p = this.view.toSheet(this.page, ...boxPoint(o, a, b)), q = this.view.toSheet(this.page, ...boxPoint(o, c, d));
    return [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])];
  }
  #down(e) {
    e.preventDefault(); e.stopPropagation();
    const what = e.target.dataset.d, v = this.view, at = ev => { const q = v.at(ev.clientX, ev.clientY, this.page); return boxInner(this.o, q.x, q.y); };
    if (!what || this.moving) return; // beside the frame, or a second finger
    const [x, y, w, ht] = this.all, R = x + w, B = y + ht, from = at(e), [a0, b0, c0, d0] = this.keep, least = Math.min(w / 2, ht / 2, Math.max(8, 26 / v.S)), el = this.el;
    this.moving = true;
    const move = m => {
      if (m.pointerId !== e.pointerId || v.pinching) return;
      const q = at(m), dx = q[0] - from[0], dy = q[1] - from[1];
      let [a, b, c, d] = [a0, b0, c0, d0];
      if (what === "move") { const sx = clamp(dx, x - a, R - c), sy = clamp(dy, y - b, B - d); a += sx; c += sx; b += sy; d += sy; }
      else {
        if (what.includes("w")) a = clamp(a + dx, x, c - least);
        if (what.includes("e")) c = clamp(c + dx, a + least, R);
        if (what.includes("n")) b = clamp(b + dy, y, d - least);
        if (what.includes("s")) d = clamp(d + dy, b + least, B);
      }
      this.keep = [a, b, c, d];
      this.place();
    };
    const up = m => {
      if (m.pointerId !== e.pointerId) return;
      this.moving = false;
      for (const [t, f] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) el.removeEventListener(t, f);
    };
    try { el.setPointerCapture(e.pointerId); } catch {}
    for (const [t, f] of [["pointermove", move], ["pointerup", up], ["pointercancel", up]]) el.addEventListener(t, f);
  }
}
