// Pages to type on, like those of a word processor: the text runs on from page to page, and pages come and go with it.
//
// The text is one object among the annotations, "fl:...": { k: "flow", pg: the paper, ff, fs, sp, num, b: blocks (see rich.js) }.
// Its pages have the template "doc" and say in `fl` which text they belong to. What stands on each of them is a text object of its own,
// "ft:<page key>", with every line where it was measured (st, rl). Those are what is shown, searched and written into the PDF.
//
// The browser breaks the lines and the pages: beside the text lies a stack of floats, without any width as high as the free part of a
// page, and as wide as the text between two pages. So a line that does not fit any more goes on after the gap.
import { h, uid, clamp, debounce } from "./util.js";
import { html, measure, asLines, asText, asPlainLines } from "./rich.js";
import { RichEditor, lineOf } from "./editor.js";
import { sizeOf, textOf, isHead, restyle, stylesIn, erase, plain, boldIn, mergeBlocks } from "./blocks.js";
import { FACES, FIRST, family, ready, widthOf } from "./type.js";
import { isDark } from "./paper.js";
import { settings } from "./db.js";

export const CM = 72 / 2.54;
export const PAPERS = { a4: ["A4", 595, 842], letter: ["Letter", 612, 792], legal: ["Legal", 612, 1008], b5: ["B5", 516, 729], a5: ["A5", 420, 595] };
const cm = (t, r, b, l) => [t, r, b, l].map(v => Math.round(v * CM * 10) / 10);
export const MARGINS = { normal: ["Normal", cm(2.54, 2.54, 2.54, 2.54)], narrow: ["Narrow", cm(1.27, 1.27, 1.27, 1.27)], moderate: ["Moderate", cm(2.54, 1.91, 2.54, 1.91)], wide: ["Wide", cm(2.54, 5.08, 2.54, 5.08)], thai: ["Thai letter", cm(2.5, 2, 2, 3)] };
export const SETUP = { pg: { w: 595, h: 842, mt: MARGINS.normal[1][0], mr: MARGINS.normal[1][1], mb: MARGINS.normal[1][2], ml: MARGINS.normal[1][3] }, ff: FIRST, fs: 12, sp: 1.15 };
const SPARE = 2, FOOT = 9, BLACK = "#000000", WHITE = "#F3F5F9";
export const autoInk = pc => (isDark(pc) ? WHITE : BLACK); // text without a colour of its own

export function newFlow(w, ht) { // an empty text on this paper, set up like the last one
  const was = settings.doc || {}, { pg, ...rest } = { ...SETUP, ...was, pg: { ...SETUP.pg, ...was.pg } }, most = Math.min(w, ht) * 0.4;
  return { id: `fl:${uid(8)}`, k: "flow", ...rest, pg: { w, h: ht, ...Object.fromEntries(["mt", "mr", "mb", "ml"].map(k => [k, Math.min(pg[k], most)])) }, b: [{ r: [] }] };
}
export const pagesOf = (view, id) => view.pages.filter(p => p.fl === id);
export const baseOf = (flow, pc) => ({ ff: FACES[flow.ff] ? flow.ff : FIRST, fs: flow.fs || SETUP.fs, c: autoInk(pc), lh: (FACES[flow.ff] || FACES[FIRST]).lh, sp: flow.sp || 1 });
// Colours are stored as they are on white paper. `ink` turns them into what can be read on the paper of the page, and back
const inked = (blocks, ink) => blocks.map(b => ({ ...b, r: b.r.map(([t, st]) => [t, st.c ? { ...st, c: ink(st.c) } : st]) }));

// ---------- the text beside its stack of floats ----------
class Sheet {
  tops = [0]; // where the text of each page begins, in points, against the first one
  constructor(flow, inner) {
    const { pg } = flow;
    this.inner = inner;
    this.bands = h(".bands");
    this.el = h(".flow", this.bands, inner);
    this.size(pg);
  }
  remember() { // while somebody types: what has not changed is not measured again
    const watch = new MutationObserver(list => forget(list)), forget = list => { for (const { target } of list) { let e = target; while (e && e.parentNode !== this.inner) e = e.parentNode; if (e) this.known.map.delete(e); } };
    watch.observe(this.inner, { subtree: true, childList: true, characterData: true, attributes: true });
    this.known = { map: new WeakMap(), whole: (a, b) => this.page(a + 0.5) === this.page(b - 0.5) && b <= this.top(this.page(a + 0.5)) + this.H + 0.5, now: () => forget(watch.takeRecords()), stop: () => watch.disconnect() };
  }
  size(pg) { Object.assign(this, { W: pg.w - pg.ml - pg.mr, H: pg.h - pg.mt - pg.mb, next: pg.h, n: 0 }); this.el.style.width = `${this.W}px`; }
  lay(tops) {
    if (this.n && tops.length === this.tops.length && tops.every((t, i) => Math.abs(t - this.tops[i]) < 0.01)) return false;
    this.tops = tops;
    this.#stack(Math.max(this.n, tops.length + SPARE));
    return true;
  }
  top(k) { const n = this.tops.length; return k < n ? this.tops[k] : this.tops[n - 1] + (k - n + 1) * this.next; } // pages that are not there yet follow the last one
  page(y) { let a = 0, b = this.n; while (a < b) { const m = (a + b + 1) >> 1; if (this.top(m) <= y) a = m; else b = m - 1; } return a; } // on which page is this height?
  #stack(n) {
    this.n = n;
    const all = [];
    for (let k = 0; k < n; k++) all.push(h("i", { style: { height: `${this.H}px` } }), h("i.gap", { style: { height: `${this.top(k + 1) - this.top(k) - this.H}px` } }));
    this.bands.replaceChildren(...all);
  }
  #at(el, S, o = this.inner.getBoundingClientRect()) { const r = el.getBoundingClientRect(); return [(r.top - o.top) / S, (r.bottom - o.top) / S]; }
  // Breaks chosen by somebody, and headings that would stay alone at the end of a page. Then: how many pages the text fills
  flow(S) {
    const { inner } = this;
    for (const el of inner.querySelectorAll("[data-push]")) { el.style.marginTop = ""; delete el.dataset.push; }
    for (let go = 0; go < 60; go++) {
      for (const el of inner.querySelectorAll("[data-pb],h1,h2,h3,h4")) {
        if (!el.dataset.push && (el.dataset.pb || this.#alone(el, S))) this.#push(el, S);
      }
      const last = inner.lastElementChild, k = last ? this.page(this.#at(last, S)[1] - 1) + 1 : 1;
      if (k < this.n) return k;
      this.#stack(k + SPARE + 3); // longer than thought: with more pages the text gets longer again
      for (const el of inner.querySelectorAll("[data-push]")) { el.style.marginTop = ""; delete el.dataset.push; }
    }
    return this.n;
  }
  #first(el, S) { // the first line of a paragraph
    const o = this.inner.getBoundingClientRect(), w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), r = document.createRange();
    let n;
    while ((n = w.nextNode())) if (n.data.length) { r.setStart(n, 0); r.setEnd(n, 1); const q = [...r.getClientRects()].at(-1); if (q) return (q.top - o.top) / S; }
    const b = el.querySelector("br")?.getBoundingClientRect();
    return b?.height ? (b.top - o.top) / S : this.#at(el, S, o)[0];
  }
  #alone(el, S) { // a heading on this page, and what it belongs to on the next one
    const next = el.nextElementSibling;
    if (!next || next.dataset.pb) return false;
    const a = this.page(this.#at(el, S)[1] - 1);
    return this.page(this.#first(next, S) + 1) > a && this.#first(el, S) - this.top(a) > 2;
  }
  #push(el, S) { // to the start of the next page
    el.dataset.push = 1;
    const top = () => this.#at(el, S)[0], was = top(), to = this.top(this.page(was - 0.5) + 1);
    let m = (parseFloat(getComputedStyle(el).marginTop) || 0) + to - was;
    el.style.marginTop = `${m}px`;
    const off = to - top(); // the space after the paragraph before it counts only once
    if (Math.abs(off) > 0.1) el.style.marginTop = `${m + off}px`;
  }
  // What stands on each page: [{ st, rl, t, ln, n: how many letters of the whole text }]
  cut(base, S, n) {
    const { st, runs } = measure(this.inner, base, S, this.known), out = Array.from({ length: n }, () => []), parts = [];
    let k = 0;
    for (const r of runs) { if (r.t) k = clamp(this.page((r.top + r.bottom) / 2), 0, n - 1); out[k].push(r); }
    for (const [i, all] of out.entries()) {
      const used = [], index = new Map(), lines = asLines(all, 0, this.top(i)), t = asText(all);
      for (const l of lines) { if (!index.has(l[3])) { index.set(l[3], used.length); used.push(st[l[3]]); } l[3] = index.get(l[3]); }
      parts.push({ st: used, rl: lines, t: t.trimEnd(), ln: asPlainLines(all), n: t.length });
    }
    return parts;
  }
}

// ---------- without anybody typing ----------
const usedIn = (blocks, base) => [[base.ff, 12, "", ""], ...blocks.flatMap(b => b.r.map(([, st]) => [st.ff || base.ff, 12, "", `${boldIn(b, st) ? "b" : ""}${st.i ? "i" : ""}`]))];
export async function layOut(flow, tops, pc, ink) { // -> { n: pages needed, parts }
  const base = baseOf(flow, pc), blocks = inked(flow.b, c => ink(pc, c)), inner = h(".rich", { style: { fontFamily: family(base.ff), fontSize: `${base.fs}px`, lineHeight: String(lineOf(base)), color: base.c, "--gap": gapOf(flow) }, html: html(blocks, base) }), sheet = new Sheet(flow, inner), off = h(".offstage", { "aria-hidden": "true" }, sheet.el);
  await ready(usedIn(blocks, base));
  document.body.append(off);
  try {
    sheet.lay(tops);
    const n = sheet.flow(1);
    return { n, parts: sheet.cut(base, 1, n) };
  } finally { off.remove(); }
}
const gapOf = flow => `${flow.gap ?? 0.45}em`;

// The changes that bring the pages of a text up to date: [{ id, to }]. pages: those it has now, n: those it needs, at: like posAfter()
export function dressPages(model, flow, pages, { n, parts }, posAfter) {
  const changes = [], { pg } = flow, tail = [];
  for (let k = pages.length; k < n; k++) { const key = `n${uid(8)}`, last = pages[pages.length - 1]; tail.push({ key, fl: flow.id, pc: last?.pc }); }
  if (tail.length) {
    const pos = posAfter(tail.length);
    tail.forEach((p, i) => changes.push({ id: `pg:${p.key}`, to: { k: "pg", p: p.key, tpl: "doc", fl: flow.id, ...(p.pc && { pc: p.pc }), wd: pg.w, ht: pg.h, pos: pos[i] } }));
  }
  const all = [...pages, ...tail], base = baseOf(flow, all[0]?.pc);
  all.forEach((p, i) => {
    const part = parts[i], id = `ft:${p.key}`, old = model.get(id), foot = flow.num ? footer(flow, i, base) : null;
    if (!part?.rl.length && !foot) { if (old) changes.push({ id, to: null }); return; }
    const x = part || { st: [], rl: [], t: "", ln: [], n: 0 }, st = foot ? [...x.st, foot.st] : x.st, rl = foot ? [...x.rl, [foot.y, foot.x, foot.w, x.st.length, foot.t, 2]] : x.rl;
    const to = { k: "text", p: p.key, fl: flow.id, z: old?.z || Date.now(), x: pg.ml, y: pg.mt, r: 0, wd: round(pg.w - pg.ml - pg.mr), ht: round(pg.h - pg.mt - pg.mb), fs: base.fs, c: base.c, bg: "", t: x.t, ln: x.ln, st, rl, n: x.n };
    if (!old || Object.keys(to).some(k => k !== "z" && JSON.stringify(to[k]) !== JSON.stringify(old[k]))) changes.push({ id, to });
  });
  // Pages at the end that the text does not reach any more, unless something else is on them
  for (let i = pages.length - 1; i >= Math.max(1, n); i--) {
    const { key } = pages[i];
    if (key[0] !== "n" || model.get(`bm:${key}`) || model.onPage(key).some(o => o.fl !== flow.id)) break;
    changes.push({ id: `pg:${key}`, to: null }, ...(model.get(`ft:${key}`) ? [{ id: `ft:${key}`, to: null }] : []));
  }
  return changes;
}
const round = v => Math.round(v * 100) / 100;
function footer(flow, i, base) { // the number of the page, in the middle of the lower margin
  const { pg } = flow, st = [base.ff, FOOT, base.c, "", ""], t = String(i + 1), w = widthOf(t, st);
  return { st, t, w: round(w), x: round((pg.w - pg.ml - pg.mr - w) / 2), y: round(pg.h - pg.mt - Math.max(18, pg.mb * 0.5)) };
}
export const lettersBefore = (model, pages, i) => pages.slice(0, i).reduce((n, p) => n + (model.get(`ft:${p.key}`)?.n || 0), 0); // where the text of a page begins in the whole text
export const placesFor = (blocks, a, b) => { // characters of the whole text -> places in it
  const out = [];
  for (const v of [a, b]) { let at = v, k = 0; while (k < blocks.length - 1 && at > sizeOf(blocks[k])) at -= sizeOf(blocks[k++]) + 1; out.push([k, clamp(at, 0, sizeOf(blocks[k]))]); }
  return out;
};
export function markIn(blocks, from, to, m, c) { // highlighting a part of it, or taking that away again
  const how = m === "hl" ? "h" : m === "ul" ? "u" : "s", want = m === "hl" ? c : 1, on = !stylesIn(blocks, from, to).every(([st, , t]) => st[how] === want || !t.trim());
  return restyle(blocks, from, to, st => ({ ...st, [how]: on ? want : undefined }));
}
export const without = (blocks, a, b) => { const [from, to] = placesFor(blocks, a, b); return erase(blocks, from, to); };
export const isEmpty = flow => !flow || (flow.b.length < 2 && !plain(flow.b));

// The headings of typed text, in the order of the pages, as entries of the contents: [depth, page key, x, y, title]
export function headings(model, pages) {
  const out = [];
  for (const id of new Set(pages.map(p => p.fl).filter(Boolean))) {
    const flow = model.get(id), heads = flow?.b.filter(b => isHead(b) && textOf(b).trim()) || [];
    if (!heads.length) continue;
    const mine = pages.filter(p => p.fl === id), top = Math.min(...heads.map(b => +b.k[1]));
    let at = 0, k = 0, start = 0;
    for (const b of flow.b) {
      const of = i => model.get(`ft:${mine[i]?.key}`);
      while (k + 1 < mine.length && at >= start + (of(k)?.n || 0)) start += of(k++)?.n || 0; // the page on which this paragraph begins
      const f = of(k), t = textOf(b);
      if (f && isHead(b) && t.trim()) {
        let i = 0;
        const run = f.rl.find(([, , , , w, mark]) => { if (mark) return false; const n = f.t.indexOf(w, i); if (n >= 0) i = n + w.length; return i > at - start; });
        if (run) out.push([+b.k[1] - top, mine[k].key, Math.round(f.x), Math.max(0, Math.round(f.y + run[0] - f.st[run[3]][1])), t.trim().replace(/\s+/g, " ").slice(0, 200)]);
      }
      at += t.length + 1;
    }
  }
  const no = new Map(pages.map((p, i) => [p.key, i]));
  return out.sort((a, b) => no.get(a[1]) - no.get(b[1]) || a[3] - b[3]);
}
export function among(items, typed, pages) { // both lists in one: [{ e: entry, n: its number in items, or -1 }]
  const no = new Map(pages.map((p, i) => [p.key, i])), out = items.map((e, n) => ({ e, n }));
  for (const e of typed) { const i = no.get(e[1]); let k = out.findIndex(x => { const j = no.get(x.e[1]) ?? -1; return j > i || (j === i && x.e[3] > e[3]); }); if (k < 0) k = out.length; out.splice(k, 0, { e, n: -1 }); }
  return out;
}

// ---------- while somebody types ----------
export class FlowEditor {
  kind = "flow";
  #tag = uid(6);
  #moved = new WeakMap(); // the blocks of a version -> where the cursor was in it
  #mine = false;
  constructor(pen, flow, page) {
    Object.assign(this, { pen, view: pen.view, model: pen.model, id: flow.id, page, pc: page.pc || "" });
    const ink = c => pen.ink(page, c);
    this.base = baseOf(flow, this.pc);
    this.rich = new RichEditor(inked(flow.b, ink), this.base, { "aria-label": "Text of the page", spellcheck: true });
    this.rich.past = null;
    this.rich.pages = true;
    this.rich.el.style.setProperty("--gap", gapOf(flow));
    this.sheet = new Sheet(flow, this.rich.el);
    this.sheet.remember();
    this.el = h(".editor.typed", this.sheet.el);
    this.view.sheet.append(this.el);
    this.rich.on("step", () => { this.commit(); this.#tag = uid(6); this.#moved.set(this.flow.b, this.#places()); });
    this.rich.on("input", () => { this.dirty = true; this.#soon(); this.save(); });
    this.rich.on("state", () => pen.emit("typing"));
    this.rich.on("undo", again => this.undo(again));
    this.rich.on("escape", () => pen.endText());
    const late = () => { this.sheet.known.map = new WeakMap(); this.dirty = true; this.#soon(); this.save(); }; // a font has arrived: the lines may be others now
    document.fonts.addEventListener("loadingdone", late);
    this.offs = [this.model.on("change", e => this.#changed(e)), () => document.fonts.removeEventListener("loadingdone", late)];
    this.place();
  }
  get flow() { return this.model.get(this.id); }
  get pages() { return pagesOf(this.view, this.id); }
  #places() { const { from, to } = this.rich.now(); return [from, to]; }

  // Over its pages, at their size
  place() {
    const { view, flow } = this, pages = this.pages, first = pages[0];
    if (!first || !flow) return;
    const S = view.S, { pg } = flow;
    Object.assign(this.el.style, { left: `${first.left + pg.ml * S}px`, top: `${first.top + pg.mt * S}px`, transform: `scale(${S})` });
    this.el.style.setProperty("--s", S);
    if (this.sheet.lay(pages.map(p => p.y0 - first.y0))) this.#soon();
  }
  #soon() { this.frame ||= requestAnimationFrame(() => { this.frame = 0; if (!this.closed) this.fit(); }); }
  // Breaks the pages, and adds one as soon as the text needs it
  fit() {
    const n = this.need = this.sheet.flow(this.view.S), have = this.pages.length;
    if (n > have) this.#write(dressPages(this.model, this.flow, this.pages, { n, parts: [] }, k => this.pen.after(this.pages.at(-1), k)).filter(c => c.id.startsWith("pg:")));
    this.reveal();
  }
  #write(changes) { if (!changes.length) return; this.#mine = true; try { this.model.apply(changes, { join: this.#tag }); } finally { this.#mine = false; } }
  save = debounce(() => this.commit(), 650);
  commit() { // what was typed becomes part of the annotations
    this.save.cancel();
    if (!this.dirty || this.closed) return;
    this.dirty = false;
    const { flow, page, pen } = this, S = this.view.S;
    if (!flow) return;
    this.sheet.known.now();
    const n = this.sheet.flow(S), b = inked(this.rich.blocks, c => pen.ink(null, c)), next = { ...flow, b, re: undefined };
    const pages = dressPages(this.model, next, this.pages, { n, parts: this.sheet.cut(this.base, S, n) }, k => pen.after(this.pages.at(-1), k));
    if (pages.length || flow.re || JSON.stringify(b) !== JSON.stringify(flow.b)) this.#write([{ id: this.id, to: next }, ...pages]);
    pen.emit("typing");
  }
  #changed({ ids, local }) { // by undo, by the page setup, or by another device
    if (this.#mine || !ids.includes(this.id)) return;
    const { flow } = this;
    if (!flow || !this.pages.length) return void setTimeout(() => this.pen.endText());
    const typed = !local && this.dirty ? mergeBlocks(this.rich.blocks, flow.b) : null; // nothing gets lost that was typed just now
    this.save.cancel();
    this.reload(this.#moved.get(flow.b), typed);
    this.dirty = !!typed || !!flow.re;
    if (this.dirty) this.save();
  }
  reload(at, blocks) {
    const { flow, rich } = this, was = this.#places();
    this.pc = this.pages[0]?.pc || "";
    this.sheet.known.map = new WeakMap(); // another font, size or colour: everything is measured again
    this.base = rich.base = baseOf(flow, this.pc);
    rich.dress();
    rich.el.style.setProperty("--gap", gapOf(flow));
    this.sheet.size(flow.pg);
    rich.show(blocks || inked(flow.b, c => this.pen.ink({ pc: this.pc }, c)), ...(at || was));
    this.place();
    this.#soon();
    this.pen.emit("typing");
  }
  undo(again) {
    this.commit();
    this.#moved.set(this.flow.b, this.#places());
    this.rich.last = { kind: "", t: 0, n: 0 };
    this.#tag = uid(6);
    again ? this.model.redo() : this.model.undo();
    return true;
  }
  get canUndo() { return this.model.canUndo || this.dirty; }
  get canRedo() { return this.model.canRedo; }

  // The cursor goes where somebody taps, or to the end
  tap(x, y) {
    const pages = this.pages, at = this.view.at(x, y), { pg } = this.flow, S = this.view.S, r = this.rich.el.getBoundingClientRect(), p = pages.includes(at.page) ? at.page : pages.at(-1), box = this.view.scroll.getBoundingClientRect();
    const left = r.left + 3, right = r.right - 3, high = box.top + p.top - this.view.scroll.scrollTop, y0 = high + pg.mt * S + 2, y1 = high + (pg.h - pg.mb) * S - 2, X = clamp(x, left, right), Y = clamp(y, y0, y1);
    this.rich.range = null; // the end
    if (Y > r.bottom) return this.rich.focus();
    const c = document.caretPositionFromPoint?.(X, Y), q = c ? null : document.caretRangeFromPoint?.(X, Y), n = c?.offsetNode || q?.startContainer, o = c ? c.offset : q?.startOffset;
    if (n && this.rich.el.contains(n)) { this.rich.range = document.createRange(); this.rich.range.setStart(n, o); this.rich.range.collapse(true); }
    this.rich.focus();
  }
  reveal(always) { // keeps the cursor in sight, also above a keyboard on the screen
    if (!this.rich.focused && !always) return;
    const c = this.rich.caret, sc = this.view.scroll, r = sc.getBoundingClientRect(), vv = window.visualViewport, low = Math.min(r.bottom, vv ? vv.offsetTop + vv.height : Infinity) - 18, high = r.top + 10;
    if (!c) return;
    if (c.bottom > low) sc.scrollTop += Math.min(c.bottom - low + 14, c.top - high); else if (c.top < high) sc.scrollTop -= high - c.top + 14;
    if (c.left < r.left + 6) sc.scrollLeft -= r.left + 6 - c.left + 20; else if (c.right > r.right - 6) sc.scrollLeft += c.right - r.right + 6 + 20;
  }
  end() {
    this.commit();
    this.closed = true;
    cancelAnimationFrame(this.frame);
    this.offs.forEach(f => f());
    this.sheet.known.stop();
    this.rich.close();
    this.el.remove();
  }
}
