// The five places for colours of the pens, or of the highlighters: each can be filled, changed and emptied. They are kept in kit.js
import { h, fill } from "./util.js";
import { icon, menu, toast } from "./ui.js";
import { kit, MOST } from "./kit.js";
import { MORE } from "./inks.js";

let note = null; // what was said last, with its Undo
const NAME = { pens: "Colours of the pens", marks: "Colours of the highlighters" };

// at: the place that is meant, else the next free one. use(colour): the tool in hand takes it. shown(colour): how it looks on this paper
export function colourCase(anchor, kind, { at, use, shown = c => c } = {}) {
  const five = h(".five", { role: "group", "aria-label": "The five colours" }), say = h("p.casehint", { role: "status", "aria-live": "polite" }), more = h(".casemore", { role: "group", "aria-label": "Colours to choose from" }), foot = h(".casefoot");
  const free = () => (kit[kind].length < MOST ? kit[kind].length : -1);
  let on = at ?? free();
  const told = (text, was) => { note?.close(); note = toast(text, { action: "Undo", run: () => { kit.put(kind, was); on = -1; draw(); } }); };
  const set = c => {
    const list = [...kit[kind]];
    if (on < 0) return;
    if (list.includes(c)) { if (list[on] !== c) say.textContent = "This one is among your five already."; return; }
    list[on] = c;
    kit.put(kind, list);
    use?.(c);
    draw();
  };
  const remove = () => {
    const was = kit[kind];
    kit.put(kind, was.filter((_, i) => i !== on));
    told("Colour removed", was);
    on = free();
    draw();
  };
  const reset = () => {
    const was = kit[kind];
    kit.reset(kind);
    told("These are the colours InkShelf came with", was);
    on = -1;
    draw();
  };
  function draw() {
    const list = kit[kind], c = list[on], still = on < 0, box = foot.closest(".menu"), keys = box?.contains(document.activeElement);
    fill(five, Array.from({ length: MOST }, (_, i) => {
      const is = i === on, there = i < list.length;
      return h(`button.dot${there ? "" : ".free"}${is ? ".on" : ""}`, { type: "button", "aria-label": there ? `Colour ${list[i]}` : "Free place", "aria-pressed": String(is), ...(there && { style: { "--c": shown(list[i]) } }), onclick: () => { on = there ? i : list.length; draw(); } }, i === list.length && icon("plus", 15));
    }));
    say.textContent = still ? (free() < 0 ? "Five is the most. Tap the one you want to change or remove." : "Tap a place to fill or change it.") : c ? "Choose another colour for it, or remove it." : "Choose a colour to add.";
    const mix = h("input", { type: "color", "aria-label": "Any other colour", value: c || "#3A7BD5", disabled: still, oninput: e => { five.children[on]?.style.setProperty("--c", e.target.value); }, onchange: e => set(e.target.value.toUpperCase()) });
    fill(more, MORE[kind].map(x => h(`button.dot${x === c ? ".on" : ""}`, { type: "button", "aria-label": `Colour ${x}`, disabled: still || (list.includes(x) && x !== c), style: { "--c": shown(x) }, onclick: () => set(x) })), h(`label.mix${still ? ".off" : ""}`, { title: "Any other colour" }, mix));
    fill(foot, c && list.length > 1 && h("button.plain.small", { type: "button", onclick: remove }, icon("trash", 18), "Remove"), kit.isOwn(kind) && h("button.linky", { type: "button", onclick: reset }, "InkShelf's own colours"));
    if (keys && !box.contains(document.activeElement)) five.children[Math.max(on, 0)].focus({ preventScroll: true }); // what was pressed is gone, and the keys have to go on working
  }
  draw();
  menu(anchor, [h(".case", five, say, more, foot)], { title: NAME[kind] });
}
