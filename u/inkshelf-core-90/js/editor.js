// Typing formatted text. The browser types the letters into one editable element; everything that changes the structure of the text
// (paragraphs, lists, looks, pasting) is done here, on the blocks, and then shown again. So it is the same in every browser.
import { Emitter, h, clamp, latin } from "./util.js";
import { read, pieces, html, placeAt, pointAt, hex, HEADS } from "./rich.js";
import { HOLD, tidy, sizeOf, order, endOf, textOf, plain, fromPlain, isHead, boldIn, styleAt, stylesIn, restyle, reblock, take, erase, insert, split, back } from "./blocks.js";
import { FACES, FIRST, family, named } from "./type.js";

let asked = false; // the fonts are kept on the device from the first time somebody types
const HOLDS = "p,h1,h2,h3,h4,li", DEEPEST = 5, MAC = /Mac|iP(hone|ad|od)/.test(navigator.platform);
const natural = base => base.lh || (FACES[base.ff] || FACES[FIRST]).lh; // the height of a line that the font needs
export const lineOf = base => Math.round(natural(base) * (base.sp || 1) * 1000) / 1000; // and with the line spacing of the whole text

export class RichEditor extends Emitter {
  range = null;    // where the cursor is, also while the keyboard is somewhere else
  last = { kind: "", t: 0, n: 0 };
  past = [];       // what undoes the changes: [{ blocks, from, to }]. null: somebody else takes care of it, see the events "step" and "undo"
  future = [];

  // base: { ff, fs, c, lh, sp } how text looks when nothing else is chosen
  constructor(blocks, base, props = {}) {
    super();
    if (!asked) { asked = true; navigator.serviceWorker?.controller?.postMessage("type"); }
    this.base = base;
    this.el = h(".rich", { contentEditable: "true", autocapitalize: "sentences", role: "textbox", "aria-multiline": "true", "aria-label": "Text", ...props });
    const on = (t, f) => this.el.addEventListener(t, f.bind(this));
    on("beforeinput", this.#before); on("input", this.#typed); on("keydown", this.#key); on("paste", this.#paste); on("copy", this.#copy); on("cut", this.#copy);
    on("compositionstart", () => { this.composing = true; }); on("compositionend", () => { this.composing = false; });
    on("dragstart", e => e.preventDefault()); on("drop", e => { if (!e.dataTransfer?.files.length) e.preventDefault(); });
    on("focus", () => this.emit("focus")); on("blur", () => this.emit("blur"));
    this.watch = () => { if (this.#look()) this.#tell(); };
    document.addEventListener("selectionchange", this.watch);
    this.dress();
    this.el.innerHTML = html(blocks, base);
  }
  close() { document.removeEventListener("selectionchange", this.watch); cancelAnimationFrame(this.soon); this.el.remove(); }
  dress() { const { base: b } = this; Object.assign(this.el.style, { fontFamily: family(b.ff), fontSize: `${b.fs}px`, lineHeight: b.rule ? `${b.rule}px` : String(lineOf(b)), color: b.c }); }
  #look() { // the browser tells about a moved cursor a little late: so this asks
    const s = getSelection();
    if (!s.rangeCount || !this.el.contains(s.anchorNode) || !this.el.contains(s.focusNode)) return false;
    this.range = s.getRangeAt(0).cloneRange();
    return true;
  }
  #tell() { this.soon ||= requestAnimationFrame(() => { this.soon = 0; this.emit("state"); }); }

  // ---------- what is there ----------
  get blocks() { return tidy(read(this.el, { base: this.base })); }
  get empty() { return !this.el.textContent.replaceAll(HOLD, "").trim(); }
  get focused() { return document.activeElement === this.el; }
  now() { // with the letters that hold a place: { blocks, from, to }
    if (this.focused) this.#look();
    const spots = [], blocks = read(this.el, { base: this.base, spots }), r = this.range, there = r && this.el.contains(r.startContainer) && this.el.contains(r.endContainer);
    const from = there ? placeAt(spots, r.startContainer, r.startOffset) : endOf(blocks);
    let to = there && !r.collapsed ? placeAt(spots, r.endContainer, r.endOffset) : from;
    if (to[0] > from[0] && !to[1] && !(to[0] === from[0] + 1 && from[1] === sizeOf(blocks[from[0]]))) to = [to[0] - 1, sizeOf(blocks[to[0] - 1])]; // chosen up to the start of the next paragraph: that one does not count
    return { blocks, from, to: order(from, to) > 0 ? from : to };
  }
  // Shows other blocks. Paragraphs that stay the same are left alone (was: what is there now)
  show(blocks, from, to = from, was) {
    const all = pieces(blocks, this.base), old = was && pieces(was, this.base), { el } = this, kids = el.children;
    let a = 0, z = 0;
    if (old?.length === kids.length && kids.length === el.childNodes.length) {
      const n = Math.min(old.length, all.length);
      while (a < n && old[a] === all[a]) a++;
      while (z < n - a && old[old.length - 1 - z] === all[all.length - 1 - z]) z++;
    }
    const t = document.createElement("template"), end = kids.length - z;
    t.innerHTML = all.slice(a, all.length - z).join("");
    if (!a && !z) el.replaceChildren(t.content);
    else { const next = kids[end] || null; [...kids].slice(a, end).forEach(k => k.remove()); el.insertBefore(t.content, next); }
    if (from) this.select(from, to);
  }
  select(from, to = from) {
    const spots = [], blocks = read(this.el, { base: this.base, spots }), fix = ([b, i]) => { b = clamp(b, 0, blocks.length - 1); return [b, clamp(i, 0, sizeOf(blocks[b]))]; }, a = pointAt(spots, fix(from)), b = order(from, to) ? pointAt(spots, fix(to)) : a;
    this.range = document.createRange();
    this.range.setStart(...a);
    this.range.setEnd(...b);
    if (this.focused) this.#mark();
    this.#tell();
  }
  #mark() { const s = getSelection(), r = this.range; if (r) s.setBaseAndExtent(r.startContainer, r.startOffset, r.endContainer, r.endOffset); }
  focus() {
    if (!this.focused) this.el.focus({ preventScroll: true });
    if (this.range && this.el.contains(this.range.startContainer)) this.#mark(); else this.select(endOf(read(this.el, { base: this.base })));
  }
  get caret() { // where the cursor is on the screen
    const r = this.range;
    if (!r || !this.el.contains(r.endContainer)) return null;
    const q = document.createRange();
    q.setStart(r.endContainer, r.endOffset);
    let b = [...q.getClientRects()].at(-1);
    if (!b?.height) { let n = r.endContainer; if (n.nodeType === 1) n = n.childNodes[r.endOffset] || n.lastChild || n; if (n.nodeType === 3 && n.data.length) { const k = Math.max(0, Math.min(r.endOffset, n.data.length) - 1); q.setStart(n, k); q.setEnd(n, k + 1); b = q.getBoundingClientRect(); } else b = (n.nodeType === 1 ? n : n.parentNode).getBoundingClientRect(); }
    return b;
  }

  // What the text at the cursor looks like, for the toolbar
  state() {
    if (this.focused) this.#look();
    const r = this.range;
    let n = r && this.el.contains(r.startContainer) ? r.startContainer : this.el.lastElementChild || this.el, o = r ? r.startOffset : 0;
    if (r && !r.collapsed && n.nodeType === 3 && o >= n.data.length) { const w = document.createTreeWalker(this.el, NodeFilter.SHOW_TEXT); w.currentNode = n; n = w.nextNode() || n; }
    if (n.nodeType === 1) n = n.childNodes[o] || n.lastChild || n;
    const el = n.nodeType === 1 && n.tagName !== "BR" ? n : n.parentNode, look = this.el.contains(el) ? el : this.el, c = getComputedStyle(look), p = look.closest(HOLDS) || this.el, q = getComputedStyle(p), off = look.closest("sup,sub");
    let u = false, s = false, back = "";
    for (let e = look; e && e !== p.parentNode; e = e.parentNode) { const x = getComputedStyle(e); u ||= /underline/.test(x.textDecorationLine); s ||= /line-through/.test(x.textDecorationLine); if (e !== p) back ||= hex(x.backgroundColor); }
    let deep = 0;
    for (let e = p; e !== this.el; e = e.parentNode) if (/^[UO]L$/.test(e.tagName)) deep++;
    const size = parseFloat(getComputedStyle(off ? off.parentNode : look).fontSize);
    return {
      b: +c.fontWeight >= 600, i: c.fontStyle !== "normal", u, s, v: off ? (off.tagName === "SUP" ? 1 : -1) : 0, ff: named(c.fontFamily) || this.base.ff, fs: Math.round(size * 10) / 10, c: hex(c.color), h: back,
      k: HEADS[p.tagName.toLowerCase()] ? p.tagName.toLowerCase() : "", a: { center: "c", right: "r", end: "r", justify: "j" }[q.textAlign] || "", l: p.tagName === "LI" ? (p.parentNode.tagName === "OL" ? "n" : "b") : "", lv: p.tagName === "LI" ? deep : Math.round((parseFloat(q.marginLeft) || 0) / 36), sp: Math.round(parseFloat(p.style.lineHeight || lineOf(this.base)) / natural(this.base) * 100) / 100, any: !!r && !r.collapsed,
    };
  }

  // ---------- undo ----------
  step(kind = "") { // before a change. What is typed without a pause is undone together
    const t = performance.now(), l = this.last, on = kind && kind === l.kind && t - l.t < 1600 && l.n < 90;
    this.last = { kind, t, n: on ? l.n + 1 : 0 };
    if (on) return;
    if (this.past) { this.past.push(this.now()); if (this.past.length > 200) this.past.shift(); this.future.length = 0; }
    this.emit("step");
  }
  get canUndo() { return !!this.past?.length; }
  get canRedo() { return !!this.future.length; }
  undo(again) {
    this.last = { kind: "", t: 0, n: 0 };
    if (!this.past) return this.emit("undo", !!again);
    const [from, to] = again ? [this.future, this.past] : [this.past, this.future], x = from.pop();
    if (!x) return;
    const now = this.now();
    to.push(now);
    this.show(x.blocks, x.from, x.to, now.blocks);
    this.#said();
  }

  // ---------- changes ----------
  // fn(blocks, from, to) -> { blocks, at } or { blocks, from, to }, or nothing
  edit(fn, kind = "") {
    const now = this.now(), r = fn(now.blocks, now.from, now.to);
    if (!r) return false;
    this.step(kind);
    this.show(r.blocks, r.at || r.from || now.from, r.at || r.to || now.to, now.blocks);
    this.focus(); // typing goes on
    this.#said();
    return true;
  }
  #said() { this.emit("input"); this.#tell(); }
  #paint(change) { // change(style, block) -> style: for what is chosen, or for what will be typed here
    return this.edit((bl, from, to) => {
      if (order(from, to)) return { blocks: restyle(bl, from, to, change) };
      const [b, i] = from, t = bl[b], held = textOf(t)[i - 1] === HOLD;
      if (held) return { blocks: restyle(bl, [b, i - 1], from, change) };
      return insert(bl, from, [{ ...t, r: [[HOLD, change({ ...styleAt(bl, from) }, t)]] }]); // an empty line stays centred, or a heading
    });
  }
  toggle(k) { // b, i, u or s
    const { blocks, from, to } = this.now(), any = order(from, to), all = any ? stylesIn(blocks, from, to) : [[styleAt(blocks, from), blocks[from[0]]]], on = !all.length || !all.every(([st, b]) => (k === "b" ? boldIn(b, st) : st[k]));
    return this.#paint((st, b) => ({ ...st, [k]: k === "b" && isHead(b) ? (on ? undefined : 0) : on ? 1 : undefined }));
  }
  raise(v) { const now = this.state().v; return this.#paint(st => ({ ...st, v: now === v ? undefined : v })); }
  look(props) { return this.#paint((st, b) => { const n = { ...st, ...props }; for (const k in props) if (props[k] === "" || (props[k] === this.base[k] && !(k === "fs" && isHead(b)))) n[k] = undefined; return n; }); } // ff, fs, c (colour), h (behind the letters)
  unlook() { return this.edit((bl, from, to) => (order(from, to) ? { blocks: restyle(bl, from, to, () => ({})) } : { blocks: reblock(bl, from[0], from[0], b => ({ ...b, k: undefined, a: undefined, s: undefined, r: b.r.map(r => [r[0], {}]) })) })); }
  para(change) { return this.edit((bl, from, to) => ({ blocks: reblock(bl, from[0], to[0], typeof change === "function" ? change : b => ({ ...b, ...change })) })); } // whole paragraphs
  kind(k) { return this.para(b => ({ ...b, k: k || undefined, ...(k && { l: undefined, v: undefined, n: undefined, r: b.r.map(([t, st]) => [t, { ...st, fs: undefined, b: undefined }]) }) })); } // a heading looks like a heading
  list(l) { const { blocks, from, to } = this.now(), on = !blocks.slice(from[0], to[0] + 1).every(b => b.l === l); return this.para(b => ({ ...b, l: on ? l : undefined, v: on && b.l ? b.v : undefined, k: on ? undefined : b.k, n: undefined })); }
  indent(d) { return this.para(b => { const v = clamp((b.v || 0) + d, 0, DEEPEST), out = d < 0 && b.l && !b.v; return { ...b, v: v || undefined, ...(out && { l: undefined, n: undefined }) }; }); }
  newPage() { return this.edit((bl, from, to) => { const r = split(erase(bl, from, to), from), b = r.at[0]; return { blocks: reblock(r.blocks, b, b, x => ({ ...x, pb: 1 })), at: r.at }; }); }
  put(more) { return this.edit((bl, from, to) => insert(erase(bl, from, to), from, more)); }
  write(text, kind) { return this.edit((bl, from, to) => insert(erase(bl, from, to), from, [{ r: [[text, order(from, to) ? stylesIn(bl, from, to)[0]?.[0] || {} : styleAt(bl, from)]] }]), kind); }
  remove() { return this.edit((bl, from, to) => order(from, to) && { blocks: erase(bl, from, to), at: from }); }

  // ---------- the keyboard ----------
  #block(n) { return (n.nodeType === 1 ? n : n.parentNode)?.closest(HOLDS); }
  #edge(end) { // is the cursor at the very start or end of its paragraph?
    const r = this.range, b = r && this.#block(r.startContainer);
    if (!b || !this.el.contains(b)) return false;
    const { blocks, from } = this.now(), t = textOf(blocks[from[0]]);
    return !(end ? t.slice(from[1]) : t.slice(0, from[1])).replaceAll(HOLD, "");
  }
  #before(e) {
    const t = e.inputType, r = getSelection().rangeCount ? getSelection().getRangeAt(0) : this.range, own = f => { e.preventDefault(); f(); }, any = r && !r.collapsed, far = any && this.#block(r.startContainer) !== this.#block(r.endContainer);
    if (this.el.contains(r?.startContainer)) this.range = r.cloneRange();
    if (/^history/.test(t)) return own(() => this.undo(t === "historyRedo"));
    const how = { formatBold: "b", formatItalic: "i", formatUnderline: "u", formatStrikeThrough: "s" }[t];
    if (how) return own(() => this.toggle(how));
    if (/^format|List$|^insertFromDrop|^insertHorizontalRule|^insertLink/.test(t)) return e.preventDefault();
    if (t === "insertParagraph") return own(() => this.enter());
    if (t === "insertLineBreak") return own(() => this.write("\n"));
    if (this.composing || /Composition/.test(t)) { if (!this.composed) this.step("type"); return; }
    if (/^delete/.test(t)) {
      if (far) return own(() => this.remove());
      const word = /Word|Line/.test(t);
      if (!any && /Backward$/.test(t) && this.#edge()) return own(() => this.#back());
      if (!any && /Forward$/.test(t) && this.#edge(true)) return own(() => this.edit((bl, at) => at[0] + 1 < bl.length && { blocks: erase(bl, at, [at[0] + 1, 0]), at }));
      return this.step(any || word ? "" : "delete");
    }
    const text = e.data ?? e.dataTransfer?.getData("text/plain");
    if (far && text) return own(() => this.write(text, "type"));
    this.step(any || (e.data?.length || 0) > 20 ? "" : "type");
  }
  #back() { this.edit((bl, at) => { const r = back(bl, at[0]); return r && { blocks: r.blocks, at: r.at }; }); }
  enter() { this.edit((bl, from, to) => split(erase(bl, from, to), from)); }
  #typed(e) {
    const { el } = this, ok = el.firstChild && [...el.childNodes].every(n => n.nodeType === 1 && /^(P|H[1-4]|UL|OL)$/.test(n.tagName));
    if (!this.composing) {
      if (!ok) { const now = this.now(); this.show(now.blocks, now.from, now.to); } // the browser left something without a paragraph
      if (e.inputType === "insertText" && e.data === " ") this.#listSoon();
    }
    this.#said();
  }
  #listSoon() { // "- " or "1. " at the start of a line begins a list
    const b = this.range && this.#block(this.range.startContainer);
    if (!b || !/^(P|LI)$/.test(b.tagName) || !/^\s*([-*•]|\d{1,3}[.)])\s/.test(b.textContent)) return;
    if (b.tagName === "LI") { // the number or the bullet is there already
      const { parentNode: list } = b, n = `${[...list.children].indexOf(b) + (+list.dataset.n || 1)}`;
      return void this.edit((bl, [b, i]) => { const m = /^(?:[-*•]|(\d{1,3})[.)])\s$/.exec(textOf(bl[b]).slice(0, i)); return m && (list.tagName === "OL" ? m[1] === n : !m[1]) && { blocks: erase(bl, [b, 0], [b, i]), at: [b, 0] }; });
    }
    this.edit((bl, [b, i]) => {
      const m = /^\s*(?:([-*•])|(\d{1,3})[.)])\s$/.exec(textOf(bl[b]).slice(0, i));
      if (!m) return null;
      const n = +m[2] > 1 ? +m[2] : undefined, on = n && b && bl[b - 1].l === "n"; // the list before this line goes on
      return { blocks: reblock(erase(bl, [b, 0], [b, i]), b, b, x => ({ ...x, l: m[1] ? "b" : "n", v: undefined, n: on ? undefined : n })), at: [b, 0] };
    });
  }
  #key(e) {
    const mod = MAC ? e.metaKey : e.ctrlKey, k = latin(e), did = f => { e.preventDefault(); f?.(); };
    if (this.composing) return e.stopPropagation();
    if (mod && !e.altKey) {
      const run = { b: () => this.toggle("b"), i: () => this.toggle("i"), u: () => this.toggle("u"), z: () => this.undo(e.shiftKey), y: () => this.undo(true), e: () => this.para({ a: "c" }), j: () => this.para({ a: "j" }), l: () => this.para({ a: undefined }), r: () => this.para({ a: "r" }), ...(e.shiftKey && { x: () => this.toggle("s"), 7: () => this.list("n"), "&": () => this.list("n"), 8: () => this.list("b"), "*": () => this.list("b") }) }[k];
      if (run && (!e.shiftKey || "zx78&*".includes(k))) { e.stopPropagation(); return did(run); }
      if (k === "enter") { e.stopPropagation(); return did(() => (this.pages ? this.newPage() : this.enter())); }
      if (!/^[sfp]$/.test(k)) e.stopPropagation(); // saving, finding and printing are for the whole app
      return;
    }
    e.stopPropagation();
    if (k === "escape") return did(() => this.emit("escape"));
    if (k === "tab" || e.code === "Tab") return did(() => { const s = this.state(); s.l ? this.indent(e.shiftKey ? -1 : 1) : e.shiftKey ? s.lv && this.indent(-1) : this.write("\t", "type"); });
  }

  // ---------- copying and pasting ----------
  #copy(e) {
    const { blocks, from, to } = this.now();
    if (!order(from, to)) return;
    e.preventDefault();
    const part = tidy(take(blocks, from, to)), { ff, fs } = this.base;
    let n = 0;
    e.clipboardData.setData("text/plain", part.map(b => { n = b.l === "n" && !b.v ? n + 1 : b.l ? n : 0; return (part.length > 1 && b.l ? `${"  ".repeat(b.v || 0)}${b.l === "n" && !b.v ? `${n}. ` : "- "}` : "") + textOf(b); }).join("\n"));
    e.clipboardData.setData("text/html", `<div data-ink="${part.length}" style="font-family:${FACES[ff].shown || FACES[ff].name};font-size:${fs}pt">${html(part, this.base)}</div>`);
    if (e.type === "cut") this.remove();
  }
  #paste(e) {
    const c = e.clipboardData, code = c.getData("text/html"), text = c.getData("text/plain");
    if (!code && !text) return; // a picture: that is for the page
    e.preventDefault();
    e.stopPropagation();
    let more = null;
    if (code) {
      const { body } = new DOMParser().parseFromString(code, "text/html"), own = body.querySelector("[data-ink]");
      more = read(own || body, { foreign: !own, base: own ? this.base : {} });
      while (more.length > 1 && !more.at(-1).r.length) more.pop();
      while (more.length > 1 && !more[0].r.length) more.shift();
      if (!plain(more).trim() && text) more = null;
      else if (more.length === 1 && !(own && +own.dataset.ink > 1) && !more[0].l) more = [{ r: more[0].r }]; // some words, not a paragraph
    }
    more ||= fromPlain(text.replace(/\n$/, ""));
    this.put(tidy(more).map(b => ({ ...b, pb: undefined })));
    this.emit("pasted");
  }
}
