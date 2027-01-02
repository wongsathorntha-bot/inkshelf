// The toolbar for text: the same for text boxes and for pages to type on. It stays the same while the cursor moves, only its state changes.
import { h, fill } from "./util.js";
import { btn, icon, menu } from "./ui.js";
import { HEADS } from "./rich.js";
import { FACES, FIRST, family } from "./type.js";
import { PENS, BACKS, inkOn } from "./inks.js";
import { kit } from "./kit.js";

const SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 36, 48, 60, 72], SPACES = [[1, "Single"], [1.15, "1.15"], [1.5, "1.5 lines"], [2, "Double"]];
const SIDES = [["", "left", "Left"], ["c", "center", "Centre"], ["r", "right", "Right"], ["j", "justify", "Both edges"]];
const next = (fs, d) => (d > 0 ? SIZES.find(v => v > fs + 0.01) || Math.min(144, fs + 12) : SIZES.findLast(v => v < fs - 0.01) || Math.max(5, fs - 1)); // the usual sizes, one after the other

export class TextBar {
  // act: { look, para, colours, addColour, standard, done, setup }. kind: "" (nobody types: the next text box), "box" or "flow"
  constructor(act) {
    this.act = act;
    const b = (name, label, run, props) => btn(name, label, run, { ...still, ...props });
    this.head = h("button.combo.style", { type: "button", title: "Style", ...still, onclick: e => this.#styles(e.currentTarget) }, h("span"), icon("down", 14));
    this.face = h("button.combo.face", { type: "button", title: "Font", ...still, onclick: e => this.#fonts(e.currentTarget) }, h("span"), icon("down", 14));
    this.size = h("button.num", { type: "button", title: "Size", ...still, onclick: e => this.#sizes(e.currentTarget) });
    this.step = h(".step", b("minus", "Smaller", () => act.look({ fs: next(this.now.fs, -1) })), this.size, b("plus", "Larger", () => act.look({ fs: next(this.now.fs, 1) })));
    this.how = Object.fromEntries([["b", "bold", "Bold (Ctrl+B)"], ["i", "italic", "Italic (Ctrl+I)"], ["u", "underline", "Underline (Ctrl+U)"], ["s", "strike", "Strike through"]].map(([k, ic, label]) => [k, b(ic, label, () => { const r = act.rich(); r ? r.toggle(k) : act.look({ [k]: this.now[k] ? undefined : 1 }); }, { className: k === "s" ? "ib" : "ib soon" })]));
    this.ink = b("letter", "Colour of the text", e => this.#colours(e.currentTarget, "c"), { className: "ib tinted soon" });
    this.back = b("marker", "Highlight the text", e => this.#colours(e.currentTarget, "h"), { className: "ib tinted soon" });
    this.side = b("left", "Alignment", e => menu(e.currentTarget, SIDES.map(([v, ic, label]) => ({ icon: ic, label, on: this.now.a === v, run: () => act.para({ a: v || undefined }) })), { still: true }));
    this.lists = { b: b("bullets", "Bullets", () => act.rich()?.list("b")), n: b("numbers", "Numbers", () => act.rich()?.list("n")) };
    this.out = b("outdent", "Move out", () => act.rich()?.indent(-1));
    this.in = b("indent", "Move in", () => act.rich()?.indent(1));
    this.gaps = b("spacing", "Line spacing", e => menu(e.currentTarget, SPACES.map(([v, label]) => ({ icon: "spacing", label, on: Math.abs(this.now.sp - v) < 0.02, run: () => act.para({ s: v === this.now.own ? undefined : v }) })), { still: true })); // own: the line spacing of the whole text
    this.more = b("more", "More", e => this.#more(e.currentTarget));
    this.backing = b("backing", "Background", e => this.#backs(e.currentTarget), { className: "ib tinted" });
    this.std = h("button.std", { type: "button", ...still, onclick: () => act.standard() }, icon("pin", 18), h("span"));
    this.done = h("button.primary.small.donebtn", { type: "button", ...still, onclick: () => act.done() }, "Done");
    this.hint = h("span.hint", "Tap the page to type");
    this.el = h(".textbar", { onmousedown: e => { if (!e.target.closest("input,label")) e.preventDefault(); } });
  }
  // now: what the text at the cursor looks like, see state() in editor.js
  show(kind, now, page) {
    const { how, lists } = this;
    this.now = now;
    this.page = page;
    if (this.kind !== kind) {
      this.kind = kind;
      const line = () => h("i.sep");
      if (kind === "flow") fill(this.el, this.head, this.face, this.step, line(), ...Object.values(how), this.ink, this.back, line(), this.side, lists.b, lists.n, this.out, this.in, this.gaps);
      else if (kind === "box") fill(this.el, this.face, this.step, line(), ...Object.values(how), this.ink, this.back, line(), this.side, lists.b, lists.n, this.backing, this.std);
      else fill(this.el, this.face, this.step, line(), how.b, how.i, how.u, this.ink, this.backing, this.std, this.hint); // what is chosen here holds for the next text box
    }
    const set = (el, on) => { if (el.classList.contains("on") !== !!on) { el.classList.toggle("on", !!on); el.setAttribute("aria-pressed", String(!!on)); } }, say = (el, t) => { if (el.textContent !== t) el.textContent = t; };
    for (const k in how) set(how[k], now[k]);
    set(lists.b, now.l === "b"); set(lists.n, now.l === "n");
    say(this.head.firstChild, now.k ? HEADS[now.k].name : "Text");
    const f = FACES[now.ff] || FACES[FIRST];
    say(this.face.firstChild, f.shown || f.name);
    this.face.firstChild.style.fontFamily = family(now.ff);
    say(this.size, String(Math.round(now.fs * 10) / 10));
    this.ink.style.setProperty("--tip", now.c || now.auto || "transparent");
    this.back.style.setProperty("--tip", now.h || "transparent");
    if (this.shown !== now.a) { this.shown = now.a; this.side.replaceChildren(icon(SIDES.find(x => x[0] === now.a)[1])); }
    this.out.disabled = !now.lv && !now.l;
    this.backing.style.setProperty("--tip", now.bg || "transparent");
    set(this.std, now.std);
    say(this.std.lastChild, now.std ? "Default" : "Set as default");
    this.std.title = now.std ? "New text boxes look like this. Tap to take that back" : "Let new text boxes look like this one";
  }
  #styles(a) { menu(a, [["", "Text", 1], ...Object.entries(HEADS).map(([k, x]) => [k, x.name, x.z])].map(([k, label, z]) => ({ icon: k ? "heading" : "text", label, look: { fontSize: `${Math.min(22, 13.5 * z)}px`, fontWeight: k ? 700 : 400 }, on: this.now.k === k, run: () => this.act.rich()?.kind(k) })), { still: true }); }
  #fonts(a) { menu(a, Object.entries(FACES).map(([k, f]) => ({ icon: "letter", label: f.shown || f.name, hint: f.like, look: { fontFamily: family(k), fontSize: "17px" }, on: this.now.ff === k, run: () => this.act.look({ ff: k }) })), { still: true }); }
  #sizes(a) { menu(a, SIZES.map(v => ({ icon: "letter", label: String(v), on: Math.abs(this.now.fs - v) < 0.05, run: () => this.act.look({ fs: v }) })), { still: true }); }
  #colours(a, what) {
    const { act, page } = this, ink = c => (what === "c" ? inkOn(page, c) : c), base = what === "c" ? [...(this.kind === "flow" ? [""] : []), PENS[0], ...kit.pens, ...act.colours()] : ["", ...kit.marks], auto = this.now.auto || "#000000", now = this.now[what];
    const pick = c => { m.close(); what === "c" ? act.look({ c: c ? ink(c) : "" }) : act.rich()?.look({ h: c }); };
    const m = menu(a, [h(".palette", [...new Set(base)].map(c => h(`button.dot${(c ? ink(c) : what === "c" ? auto : "") === now ? ".on" : ""}${c || what === "c" ? "" : ".none"}`, { type: "button", ...still, title: c || (what === "c" ? "Automatic" : "None"), "aria-label": c ? `Colour ${c}` : what === "c" ? "Automatic" : "No highlight", style: { "--c": c ? ink(c) : auto }, onclick: () => pick(c) })),
      h("label.mix", { title: "Another colour" }, h("input", { type: "color", "aria-label": "Another colour", onchange: e => { const c = e.target.value.toUpperCase(); if (what === "c") act.addColour(c); pick(c); } })))], { title: what === "c" ? "Colour of the text" : "Highlight", still: true });
  }
  #backs(a) { // behind all of the text box
    const now = this.now.bg || "", pick = c => { m.close(); this.act.look({ bg: c }); };
    const m = menu(a, [h(".palette", ["", ...BACKS, ...(now && !BACKS.includes(now) ? [now] : [])].map(c => h(`button.dot${c === now ? ".on" : ""}${c ? "" : ".none"}`, { type: "button", ...still, title: c || "None", "aria-label": c ? `Background ${c}` : "No background", style: { "--c": c }, onclick: () => pick(c) })),
      h("label.mix", { title: "Another colour" }, h("input", { type: "color", "aria-label": "Another colour", value: now || "#FFFFFF", onchange: e => pick(e.target.value.toUpperCase()) })))], { title: "Background", still: true });
  }
  #more(a) {
    const { act, now, kind } = this, r = act.rich();
    if (!r) return;
    menu(a, [
      { icon: "sup", label: "Raised", hint: "10³", on: now.v > 0, run: () => r.raise(1) },
      { icon: "sub", label: "Lowered", hint: "H₂O", on: now.v < 0, run: () => r.raise(-1) },
      kind === "box" && { icon: "spacing", label: "Line spacing", items: SPACES.map(([v, label]) => ({ icon: "spacing", label, on: Math.abs(now.sp - v) < 0.02, run: () => act.para({ s: v === 1 ? undefined : v }) })) },
      { icon: "clear", label: "Remove the formatting", run: () => r.unlook() },
      kind === "box" && { icon: "pin", label: "Set as default", hint: now.std ? "New text boxes look like this" : "For all new text boxes", on: !!now.std, run: () => act.standard() },
      kind === "flow" && "-",
      kind === "flow" && { icon: "pagebreak", label: "Go on with a new page", hint: "Ctrl+Enter", run: () => r.newPage() },
      kind === "flow" && { icon: "page", label: "Page setup", hint: "Paper, margins, spacing", run: () => act.setup() },
    ].filter(Boolean), { still: true });
  }
}
const still = { onpointerdown: e => e.preventDefault() }; // the keyboard stays where it is
