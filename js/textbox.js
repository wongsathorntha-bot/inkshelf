// Typing into a text box on the page, or into the place beside a picture.
import { h } from "./util.js";
import { NOTE_FONT, LINE, boxHeight } from "./objects.js";
import { inkOn } from "./inks.js";
import { RichEditor } from "./editor.js";
import { needsRich, layoutBox, boxLine } from "./rich.js";
import { fromPlain, tidy, plain, textOf, clean, boldIn } from "./blocks.js";
import { FIRST, ready } from "./type.js";

export const EDGE = 8, SMALLEST = 5; // text beside a picture: its distance from the frame, and the smallest letters
const FORMS = ["ff", "rt", "st", "rl", "ht"]; // what only text with formatting has

export class BoxEditor {
  kind = "box";
  // room: how high it may be at most (0: as high as the text), then the letters get smaller
  constructor(pen, page, o, room) {
    Object.assign(this, { pen, view: pen.view, page, o: { ...o }, room, want: o.fw || o.fs });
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
  #base() { const { ff = FIRST, fs, c } = this.o; return { ff, fs, c, lh: boxLine(ff) }; }
  place() {
    const { el, o, page, view, room, rich } = this, S = view.S, [x, y] = view.toSheet(page, o.x, o.y), turn = (o.r + page.rot) % 360;
    Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${o.wd}px`, background: o.bg || "", height: room ? `${room}px` : "", transform: `${turn ? `rotate(${turn}deg) ` : ""}scale(${S})` });
    el.style.setProperty("--s", S);
    if (room) for (o.fs = this.want; ; o.fs = Math.max(SMALLEST, o.fs - 0.5)) { rich.base = this.#base(); rich.dress(); if (rich.el.offsetHeight <= room + 1 || o.fs <= SMALLEST) break; }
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
    Object.assign(this.pen.opts.text, { ff: o.ff || FIRST, fs: this.want, c: inkOn(null, o.c), bg: o.bg || "" });
    this.place();
    this.pen.emit("typing");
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
    const { rich, o, want, room, page, view } = this;
    let blocks = rich.blocks;
    while (blocks.length > 1 && !textOf(blocks.at(-1)).trim()) blocks = blocks.slice(0, -1);
    rich.close();
    this.el.remove();
    o.fw = room && want > o.fs ? want : undefined; // the size it would have with more room
    if (o.tx !== undefined) view.typed(page);
    if (!plain(blocks).trim()) return { ...o, t: "" };
    let n = finish({ ...o, rt: blocks });
    while (room && n.fs > SMALLEST && boxHeight(n) > room + 1) n = finish({ ...n, fs: n.fs - 0.5, fw: want, rt: blocks });
    return n;
  }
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
