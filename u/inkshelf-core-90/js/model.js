// The annotations of one PDF.
// Every object (stroke, highlight, text box, page setting...) carries the time it was last changed. Two devices are
// merged object by object, newest wins, deletions are remembered. So writing on the iPad and the PC at the same time
// never produces a "conflicted copy".
//
// Object: { id, k:kind, p:pageKey, u:changed, gone:1 if deleted, ... }   coordinates: points, from the page's top left
//   pen   { c, w, s:"ball"|"fountain", pts:[x,y,pressure, ...] }      hl   { c, w, b:"n" on dark pages, pts:[x,y, ...] }
//   mark  { m:"hl"|"ul"|"st", c, q:[[8 numbers]...], t:text }         shape{ s:"line"|"arrow"|"rect"|"oval"|"poly", c, w, f, pts }, or a stamp: s:"star"|"check"|"cross", r
//   text  { x, y, r, wd, fs, c, bg, t, ln:[lines] }                   img  { x, y, r, wd, ht, a:assetId }
//         beside a picture: tx: which place, fw: the size it would have with more room, lp: height of a line on ruled paper
//         with formatting also: ff: font, rt: blocks, and as it was measured: st: styles, rl: runs, ht: height (see rich.js)
//   flow  { pg, ff, fs, sp, num, gap, b: blocks }  a text that runs over pages (fl on a page says to which one it belongs, see flow.js).
//         What stands on each page is a text object with the same fl. vv: which device changed it how often, re: its lines are out of date
//         img may be cut: cr:[x,y,w,h] = where the whole picture lies, seen from its frame. fx:1 = merged with the page (not to be moved),
//         bl:"m" = the paper shows through it
//   img in a picture box: { ..., bx:box, ar:width/height, fit:"w"|"h"|"all"|"", cr }
//   Parts of one line that runs over the edge of a page have the same g.
//   base  { b: id of an original }  another program has saved this original with annotations of ours in it, see settle.js
//   pg    page setting: { pos, rot, del, tpl, pc, fl, wd, ht, at } at = it is this page of the original now; tpl = template of a note page, pc = its colour (see paper.js),
//         pp = template an original page was made with (a notebook), np = another one it shows instead
//   bm    bookmark: { t }
//   toc   the contents made here, only one: { auto, items:[[depth, page key, x, y, title], ...] }
import { uid, hash, Emitter } from "./util.js";
import { mergeBlocks } from "./blocks.js";

const device = (() => {
  try {
    let d = localStorage.getItem("inkshelf.device");
    if (!d) localStorage.setItem("inkshelf.device", (d = uid(4)));
    return d;
  } catch { return uid(4); }
})();

const XY = 20; // stored in 1/20 point = 0.018 mm
const packPts = (p, stride) => {
  const out = new Array(p.length);
  const last = [0, 0, 0];
  for (let i = 0; i < p.length; i++) {
    const a = i % stride;
    const v = Math.round(p[i] * (a === 2 ? 100 : XY));
    out[i] = v - last[a];
    last[a] = v;
  }
  return out;
};
const unpackPts = (p, stride) => {
  const out = new Array(p.length);
  const acc = [0, 0, 0];
  for (let i = 0; i < p.length; i++) {
    const a = i % stride;
    acc[a] += p[i];
    out[i] = acc[a] / (a === 2 ? 100 : XY);
  }
  return out;
};
const strideOf = o => (o.k === "pen" ? 3 : 2);
const packed = new WeakMap(); // objects never change, they are replaced: so each is packed once
const pack = o => {
  if (!o.pts) return o;
  let p = packed.get(o);
  if (!p) packed.set(o, (p = { ...o, pts: packPts(o.pts, strideOf(o)) }));
  return p;
};
const unpack = o => (o.pts ? { ...o, pts: unpackPts(o.pts, strideOf(o)) } : o);
export const newer = (a, b) => a.u > b.u || (a.u === b.u && (a.by || "") > (b.by || ""));
// Text over several pages is worth more than "newest wins": when two devices changed it without knowing of each other, both are kept.
const knows = (a, b) => Object.keys(b.vv || {}).every(d => (a.vv?.[d] || 0) >= b.vv[d]); // was a made from b?
const most = (a = {}, b = {}) => { const n = { ...a }; for (const d in b) n[d] = Math.max(n[d] || 0, b[d]); return n; };

export class Model extends Emitter {
  objs = new Map();
  pages = new Map(); // pageKey -> Set of ids of drawable, living objects
  #clock = 0;
  #undo = [];
  #redo = [];
  rev = 0; // grows with every change, local or merged

  constructor(json) {
    super();
    for (const o of json?.objs || []) this.#set(unpack(o));
  }
  toJSON() { return { v: 1, objs: [...this.objs.values()].map(pack) }; }
  raw(id) { const o = this.objs.get(id); return o && pack(o); } // one object as it is stored

  #set(o) {
    const old = this.objs.get(o.id);
    if (old && old.p) this.pages.get(old.p)?.delete(old.id);
    this.objs.set(o.id, o);
    if (!o.gone && o.p && o.k !== "pg" && o.k !== "bm") {
      if (!this.pages.has(o.p)) this.pages.set(o.p, new Set());
      this.pages.get(o.p).add(o.id);
    }
    if (o.u > this.#clock) this.#clock = o.u;
  }
  get clock() { return this.#clock; } // the time of the last change that is known here
  #tick() { return (this.#clock = Math.max(Date.now(), this.#clock + 1)); }

  get(id) { const o = this.objs.get(id); return o && !o.gone ? o : null; }
  onPage(key) { return [...(this.pages.get(key) || [])].map(id => this.objs.get(id)).sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1)); }
  living(kind) { return [...this.objs.values()].filter(o => !o.gone && o.k === kind); }
  get empty() { for (const o of this.objs.values()) if (!o.gone) return false; return true; }

  // changes: [{ id, to: object | null }]. Returns what undoes it.
  #write(changes) {
    const back = [];
    for (let { id, to } of changes) {
      const old = this.get(id);
      back.push({ id, to: old });
      const prev = this.objs.get(id);
      if (to?.k === "flow") { const vv = most(prev?.vv, to.vv); to = { ...to, vv: { ...vv, [device]: (vv[device] || 0) + 1 } }; }
      this.#set(to ? { ...to, id, u: this.#tick(), by: device, gone: undefined } : { id, k: prev?.k, p: prev?.p, gone: 1, u: this.#tick(), by: device });
    }
    this.rev++;
    return back.reverse();
  }
  apply(changes, { undo = true, join } = {}) { // join: changes with the same name are undone together
    if (!changes.length) return;
    const back = this.#write(changes), last = this.#undo.at(-1);
    if (undo) {
      if (join && last?.join === join) { const has = new Set(last.map(x => x.id)); last.unshift(...back.filter(x => !has.has(x.id))); }
      else { back.join = join; this.#undo.push(back); if (this.#undo.length > 300) this.#undo.shift(); }
      this.#redo.length = 0;
    }
    this.emit("change", { ids: changes.map(c => c.id), local: true });
  }
  // z keeps the stacking order: later drawings lie on top, and stay there when they are edited
  add(...objs) { this.apply(objs.map((o, i) => ({ id: (o.id ||= uid()), to: { z: Date.now() + i / 100, ...o } }))); return this.get(objs[0].id); }
  update(id, props, opt) { const o = this.get(id); if (o) this.apply([{ id, to: { ...o, ...props } }], opt); }
  remove(...ids) { this.apply(ids.map(id => ({ id, to: null }))); }
  // Settings kept as objects too (page order, bookmarks): created on first use.
  put(id, kind, props, opt) { this.apply([{ id, to: { k: kind, ...(this.get(id) || {}), ...props } }], opt); }

  forgetUndo() { this.#undo.length = this.#redo.length = 0; }
  get canUndo() { return this.#undo.length > 0; }
  get canRedo() { return this.#redo.length > 0; }
  #step(from, to) {
    const changes = from.pop();
    if (!changes) return null;
    to.push(this.#write(changes));
    const ids = changes.map(c => c.id);
    this.emit("change", { ids, local: true });
    return ids;
  }
  undo() { return this.#step(this.#undo, this.#redo); }
  redo() { return this.#step(this.#redo, this.#undo); }

  // Merge another device's version. Returns { got: ids that changed here, give: true if we know something it doesn't }.
  merge(json) {
    const got = [];
    const theirs = new Map((json?.objs || []).map(o => [o.id, o]));
    for (const raw of theirs.values()) {
      const mine = this.objs.get(raw.id);
      if (mine?.k === "flow" && raw.k === "flow" && !mine.gone && !raw.gone && !knows(raw, mine) && !knows(mine, raw)) { this.#both(mine, raw); got.push(raw.id); continue; }
      if (!mine || newer(raw, mine)) { this.#set(unpack(raw)); got.push(raw.id); }
    }
    if (got.length) this.#follow(got);
    let give = false;
    for (const o of this.objs.values()) {
      const t = theirs.get(o.id);
      if (!t || newer(o, t)) { give = true; break; }
    }
    if (got.length) { this.rev++; this.emit("change", { ids: got, local: false }); }
    return { got, give };
  }

  // A page that was put in here has become a page of the file on another device (see settle.js): what was written on it goes there too
  #follow(got) {
    const at = new Map(this.living("pg").filter(s => s.at).map(s => [s.p, s.at]));
    for (const [key, to] of at) for (const o of this.onPage(key)) if (!o.fl) { this.#set({ ...o, p: to, u: this.#tick(), by: device }); got.push(o.id); }
  }
  #both(a, b) {
    const [old, now] = newer(a, b) ? [b, a] : [a, b], vv = most(a.vv, b.vv), blocks = mergeBlocks(old.b, now.b);
    if (JSON.stringify(old.b) === JSON.stringify(now.b)) this.#set({ ...now, vv }); // the other device has joined them already
    else this.#set({ ...now, b: blocks, vv: { ...vv, [device]: (vv[device] || 0) + 1 }, re: 1, u: this.#tick(), by: device });
  }

  // Same fingerprint = same visible annotations, whatever the device.
  fingerprint() {
    const live = [];
    for (const o of this.objs.values()) if (!o.gone) live.push(o.id + o.u);
    return live.length ? hash(live.sort().join()) : "";
  }
  // Deletions only need to be remembered until every device has seen them. Returns the ids that were forgotten.
  prune(days = 120) {
    const limit = Date.now() - days * 864e5, old = [];
    if (this.get("base")) return old; // what was erased here is still in the original, and must stay hidden
    for (const [id, o] of this.objs) if (o.gone && o.u < limit) { this.objs.delete(id); old.push(id); }
    return old;
  }
}

// ---------- pages: original ones (b0, b1...) plus inserted note pages (n...) ----------
export function pageList(model, count, size) {
  const list = [];
  for (let i = 0; i < count; i++) {
    const s = model.get(`pg:b${i}`);
    if (s?.del) continue;
    list.push(s?.np ? { key: `b${i}`, src: -1, pos: s.pos ?? i, turn: 0, tpl: s.np, pc: s.pc, fl: s.fl, w: s.wd, h: s.ht } : { key: `b${i}`, src: i, pos: s?.pos ?? i, turn: s?.rot || 0, pp: s?.pp, pc: s?.pc, fl: s?.fl });
  }
  for (const s of model.living("pg")) {
    if (!s.tpl || s.del) continue;
    list.push({ key: s.p, src: -1, pos: s.pos, turn: 0, tpl: s.tpl, pc: s.pc, fl: s.fl, w: s.wd, h: s.ht });
  }
  list.sort((a, b) => a.pos - b.pos || (a.key < b.key ? -1 : 1));
  return list;
}
export function posAfter(list, index) {
  const a = index >= 0 ? list[index].pos : -1;
  const b = index + 1 < list.length ? list[index + 1].pos : a + 2;
  return a + Math.min(0.001, (b - a) / 2);
}
export function spotsAfter(list, index, n) { // the same for several pages, one after the other
  const a = index >= 0 ? list[index].pos : -1, b = index + 1 < list.length ? list[index + 1].pos : a + 2, step = Math.min(0.001, (b - a) / (n + 1));
  return Array.from({ length: n }, (_, i) => a + step * (i + 1));
}
export const structureChanged = (list, count) => list.length !== count || list.some((p, i) => p.src !== i || p.turn);
