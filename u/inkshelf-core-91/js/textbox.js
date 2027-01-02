// Typing into a text box on the page, or into the place beside a picture.
import { h, clamp } from "./util.js";
import { NOTE_FONT, LINE, boxHeight, boxPoint, frameOf } from "./objects.js";
import { inkOn } from "./inks.js";
import { kit } from "./kit.js";
import { RichEditor } from "./editor.js";
import { needsRich, layoutBox, boxLine, baseOfBox } from "./rich.js";
import { fromPlain, tidy, plain, textOf, clean, boldIn } from "./blocks.js";
import { FIRST, ready, baseline } from "./type.js";

export const EDGE = 8, SMALLEST = 5; // text beside a picture: its distance from the frame, and the smallest letters
const FORMS = ["ff", "rt", "st", "rl", "ht"]; // what only text with formatting has

export class BoxEditor {
  kind = "box";
  // at: its place beside a picture, see placeFor(). There it can only be as high as this place, then the letters get smaller. null: it is as high as the text
  constructor(pen, page, o, at) {
    Object.assign(this, { pen, view: pen.view, page, o: { ...o }, at, room: at?.ht || 0, want: o.fw || o.fs });
    if (at) seat(this.o, at); else delete this.o.lp;
    this.rich = new RichEditor(o.rt || fromPlain(o.t), this.#base(), { "aria-label": "Text box" });
    this.rich.el.classList.add("boxed");
    this.el = h(".editor", this.rich.el);
    this.rich.on("input", () => { this.place(); pen.emit("typing"); });
    this.rich.on("state", () => pen.emit("typing"));
    this.rich.on("escape", () => pen.endText());
    this.rich.on("blur", () => setTimeout(() => { if (pen.editor === this && !this.rich.focused && document.hasFocus() && !document.activeElement?.closest?.(".menu,.dock,dialog")) pen.endText(); }, 150));
    this.view.sheet.append(this.el);
    this.place();
  }
  #base() { return baseOfBox(this.o); }
  place() {
    const { el, o, page, view, room, rich, at } = this;
    el.style.width = `${o.wd}px`;
    if (room) for (o.fs = this.want; ; o.fs = Math.max(SMALLEST, o.fs - 0.5)) { seat(o, at); rich.base = this.#base(); rich.dress(); if (rich.el.offsetHeight <= room + 1 || o.fs <= SMALLEST) break; }
    const S = view.S, [x, y] = view.toSheet(page, o.x, o.y), turn = (o.r + page.rot) % 360;
    Object.assign(el.style, { left: `${x}px`, top: `${y}px`, background: o.bg || "", height: room ? `${at.step ? room - 6 : room}px` : "", transform: `${turn ? `rotate(${turn}deg) ` : ""}scale(${S})` });
    el.style.setProperty("--s", S);
  }
  // From the toolbar: for the words that are chosen, else for the whole box
  look(props) {
    const { rich, o, room } = this;
    if (rich.state().any && !("bg" in props) && !(room && "fs" in props)) return rich.look(props);
    rich.step();
    const now = rich.now(), bl = now.blocks.map(b => ({ ...b, r: b.r.map(([t, st]) => { const n = { ...st }; for (const k in props) delete n[k]; return [t, n]; }) }));
    Object.assign(o, props);
    if ("c" in props || "bg" in props) o.c = inkOn(o.bg ? null : this.page, o.c);
    if (props.fs) this.want = props.fs;
    rich.base = this.#base();
    rich.dress();
    rich.show(bl, now.from, now.to);
    rich.focus();
    this.pen.used({ ff: o.ff || FIRST, fs: this.want, c: inkOn(null, o.c), bg: o.bg || "" });
    this.place();
    this.pen.emit("typing");
  }
  get format() { // how the text at the cursor looks, see kit.js
    const { o, at } = this, x = this.rich.state();
    return { ff: x.ff, fs: Math.abs(x.fs - o.fs) < 0.2 ? this.want : x.fs, c: inkOn(null, x.c || o.c), bg: o.bg || (at && kit.text?.bg), b: x.b, i: x.i, u: x.u, s: x.s, a: x.a, sp: at ? kit.text?.sp : x.sp }; // beside a picture there is no background and no line spacing
  }
  para(change) { // the paragraphs that are chosen, else all of them
    const { rich } = this;
    if (rich.state().any) return rich.para(change);
    rich.edit(bl => ({ blocks: bl.map((b, i) => clean({ ...b, ...(typeof change === "function" ? change(b, i) : change) })) }));
  }
  undo(again) { const { rich } = this; if (!(again ? rich.canRedo : rich.canUndo)) return false; rich.undo(again); return true; }
  get canUndo() { return this.rich.canUndo; }
  get canRedo() { return this.rich.canRedo; }
  tap() {}
  reveal() { // above the keyboard on the screen
    const c = this.rich.caret, sc = this.view.scroll, r = sc.getBoundingClientRect(), vv = window.visualViewport, low = Math.min(r.bottom, vv ? vv.offsetTop + vv.height : Infinity) - 24;
    if (c && c.bottom > low) sc.scrollTop += c.bottom - low + 20;
  }
  end() { // -> the finished text, { ..., t: "" } when there is none
    const { rich, o, want, room, page, view, at } = this;
    let blocks = rich.blocks;
    while (blocks.length > 1 && !textOf(blocks.at(-1)).trim()) blocks = blocks.slice(0, -1);
    rich.close();
    this.el.remove();
    delete o.fw;
    if (o.tx !== undefined) view.typed(page);
    if (!plain(blocks).trim()) return { ...o, t: "" };
    return room ? settle({ ...o, fw: want, rt: blocks }, at) : finish({ ...o, rt: blocks });
  }
}

// ---------- text beside a picture ----------
// The place: a frame on the page, turned by r like the text in it. step: how far apart the lines of the paper are, 0 without lines
export const placeFor = ({ rect, step }, r) => { const f = frameOf(rect, r), on = r % 180 ? 0 : step; return { r: f.r, wd: f.wd - 2 * EDGE, ht: on ? f.ht : f.ht - 2 * EDGE, step: on, corner: (y = EDGE) => boxPoint(f, EDGE, y) }; };
// On ruled paper the letters stand on the lines. Two lines of small letters fit between two lines of the paper, and large letters take two of them. The smallest ones run on by themselves.
// The height of a line is always a whole number, because Safari knows no other.
function seat(o, at) { // sets the height of its lines (lp) and where it begins (x, y)
  let y;
  if (at.step) {
    const r = o.fs * boxLine(o.ff) * 0.95 / at.step, high = r > 1 ? at.step * Math.ceil(r) : r > 0.5 ? at.step : r > 0.34 ? at.step / 2 : Math.floor(at.step / 3);
    o.lp = high;
    y = high - clamp(high * 0.15, 1, 3) - baseline([o.ff || FIRST, o.fs, "", ""], high);
  } else delete o.lp;
  [o.x, o.y] = at.corner(y).map(v => Math.round(v * 100) / 100);
  return o;
}
export function settle(o, at) { // in its size (fw), or as small as it has to be to fit
  const want = o.fw || o.fs, rt = o.rt || fromPlain(o.t), fit = fs => finish(seat({ ...o, fs, rt, r: at.r, wd: at.wd }, at));
  let n = fit(want);
  while (n.fs > SMALLEST && boxHeight(n) > at.ht + 1) n = fit(Math.max(SMALLEST, n.fs - 0.5));
  return { ...n, fw: want > n.fs ? want : undefined };
}
// The lines of a text box, as this browser breaks them
export function finish(o) {
  const blocks = tidy(o.rt || fromPlain(o.t)), n = { ...o };
  if (needsRich(o, blocks)) return { ...n, rt: blocks, ...layoutBox({ ...o, rt: blocks }) };
  for (const k of FORMS) n[k] = undefined;
  n.t = plain(blocks).replace(/\s+$/, "");
  n.ln = wrap(n.t, n.wd, n.fs);
  return n;
}
// A font that is used for the first time may still be on its way. Resolves when the lines of this box can be trusted.
export const fontsOf = o => ready([[o.ff || FIRST, 12, "", ""], ...(o.rt || []).flatMap(b => b.r.map(([, st]) => [st.ff || o.ff || FIRST, 12, "", `${boldIn(b, st) ? "b" : ""}${st.i ? "i" : ""}`]))]);

// Where the browser breaks the lines (it knows Thai word boundaries). Stored with the text, so every device shows the same.
export function wrap(text, wd, fs) {
  const K = 4, box = h("div", { style: { position: "fixed", left: "-9999px", top: "0", visibility: "hidden", width: `${wd * K}px`, font: `${fs * K}px ${NOTE_FONT}`, lineHeight: String(LINE), whiteSpace: "pre-wrap", overflowWrap: "anywhere" } });
  document.body.append(box);
  const out = [], range = document.createRange();
  for (const para of text.split("\n")) {
    box.textContent = para;
    const node = box.firstChild;
    if (!node) { out.push(""); continue; }
    let from = 0, top = null;
    for (let i = 0; i < para.length; i++) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = [...range.getClientRects()].findLast(q => q.width > 0); // Safari also reports an empty box at the end of the line before
      if (!r) continue;
      if (top !== null && r.top > top + fs * K * 0.5) { out.push(para.slice(from, i).trimEnd()); from = i; }
      if (top === null || r.top > top + fs * K * 0.5) top = r.top;
    }
    out.push(para.slice(from));
  }
  box.remove();
  return out;
}
