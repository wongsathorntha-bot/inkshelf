// The window New folder: one folder, or several at once, also with folders in them.
import { h, fill } from "./util.js";
import { icon, dialog, toast } from "./ui.js";
import { lib } from "./lib.js";
import { sync, PAINTS } from "./sync.js";

const MOST = 300, STEP = "    ", low = s => s.toLowerCase();

// One name per line. A line that starts further to the right is inside the one above it, and so is what follows a "/".
// Resolves to [{ name, up }], up is the number of the folder it is in, or -1
export function plan(text) {
  const out = [], steps = [];
  for (const line of text.split(/\r?\n/)) {
    const [, room, words] = /^([\s\u00a0]*)(?:[-*•‣◦–]\s+)?(.*?)\s*$/.exec(line);
    if (!words) continue;
    const deep = [...room].reduce((n, c) => n + (c === "\t" ? 4 : 1), 0);
    while (steps.length && steps.at(-1)[0] >= deep) steps.pop();
    let up = steps.at(-1)?.[1] ?? -1;
    for (const name of words.split("/").map(x => x.trim()).filter(Boolean)) {
      const twin = out.findIndex(r => r.up === up && low(r.name) === low(name));
      up = twin >= 0 ? twin : out.push({ name, up }) - 1;
    }
    steps.push([deep, up]);
  }
  return out;
}
// Which of them are there already? Adds deep, and id for those that are
function compare(rows, place) {
  const { kids } = lib.tree(), out = [];
  for (const r of rows) {
    const up = r.up < 0 ? place : out[r.up].id, twin = up !== undefined && kids.get(up)?.find(f => low(f.name) === low(r.name));
    out.push({ ...r, deep: r.up < 0 ? 0 : out[r.up].deep + 1, id: twin ? twin.id : undefined });
  }
  return out;
}

// Resolves with the ids of the folders at this place, or null
export function newFolders(place = "", home = "") {
  return new Promise(done => {
    const here = () => lib.place(sync.now(place)), title = `New folder${here() ? ` in ${lib.folders.get(here())?.name || home}` : ""}`;
    let many = false, out = null, paint = sync.paintFor(here());
    const paints = h(".paints.few", { role: "group", "aria-label": "Colour of the folder" }), colour = () => fill(paints, [...new Set([paint, ...PAINTS])].sort((a, b) => PAINTS.indexOf(a) - PAINTS.indexOf(b)).map((c, i) => h(`button.paint${c === paint ? ".on" : ""}`, { type: "button", "aria-label": `Colour ${i + 1}`, "aria-pressed": String(c === paint), style: { "--tint": c }, onmousedown: e => e.preventDefault(), onclick: () => { paint = c; colour(); } }, c === paint && icon("check", 18))));
    const props = { autocomplete: "off", autocapitalize: "off", spellcheck: false };
    const one = h("input", { type: "text", "aria-label": "Name of the folder", ...props });
    const text = h("textarea", { rows: 7, "aria-label": "Names of the folders, one per line", placeholder: "Cardiology\n    ECG\n    Echo\nNephrology", oninput: () => draw(), ...props });
    const list = h(".dlist.newones", { "aria-label": "What will be created" }), count = h("p.fine", { role: "status" }), box = h("div");
    const rows = () => compare(plan(text.value), here());
    const draw = () => {
      const all = rows(), fresh = all.filter(r => r.id === undefined).length;
      count.textContent = !all.length ? "Paste or type a list. The folders appear here before they are created." : all.length > MOST ? `That is ${all.length} folders, and ${MOST} at once are possible.` : [fresh ? `${fresh} new ${fresh === 1 ? "folder" : "folders"}` : "Nothing new", all.length > fresh && `${all.length - fresh} ${all.length - fresh === 1 ? "is" : "are"} there already`].filter(Boolean).join(", ");
      list.hidden = !all.length;
      fill(list, all.slice(0, MOST).map(r => h(`.drow${r.id === undefined ? "" : ".there"}`, { style: { paddingInlineStart: `${8 + Math.min(r.deep, 8) * 20}px` } }, icon("folder", 19), h("span.name", r.name), r.id !== undefined && h("small", "there already"))));
      yes.textContent = fresh > 1 ? `Create ${fresh} folders` : "Create";
      yes.disabled = !fresh || all.length > MOST;
    };
    // The lines that are marked, one step to the right or to the left
    const shift = by => {
      const { value: v, selectionStart: a, selectionEnd: z } = text, from = v.lastIndexOf("\n", a - 1) + 1, to = (v.indexOf("\n", z) + v.length + 1) % (v.length + 1) || v.length;
      const next = v.slice(from, to).split("\n").map(l => (by > 0 ? STEP + l : l.replace(/^(\t| {1,4})/, ""))).join("\n");
      text.setRangeText(next, from, to, "preserve");
      const move = next.length - (to - from);
      text.setSelectionRange(a === z ? Math.max(from, a + move) : from, z + move);
      text.focus();
      draw();
    };
    text.addEventListener("keydown", e => {
      const v = text.value, from = v.lastIndexOf("\n", text.selectionStart - 1) + 1;
      if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey && (e.shiftKey ? /^[\t ]/.test(v.slice(from)) : from > 0)) { e.preventDefault(); shift(e.shiftKey ? -1 : 1); } // else Tab goes on to the buttons
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!yes.disabled) yes.click(); }
      else if (e.key === "Enter" && !e.isComposing) { // the next line starts where this one does
        const room = /^[\t ]*/.exec(v.slice(from, text.selectionStart))[0];
        if (room) { e.preventDefault(); text.setRangeText(`\n${room}`, text.selectionStart, text.selectionEnd, "end"); draw(); }
      }
    });
    const set = on => {
      many = on;
      if (on && one.value.trim()) text.value = `${one.value.trim()}\n`; else if (!on) one.value = plan(text.value)[0]?.name || one.value;
      fill(box, on ? h("div", h("label.field", h("span", "One name per line"), text), h(".steps2", h("button.plain.small", { type: "button", onclick: () => shift(1) }, icon("indent", 18), "Subfolder"), h("button.plain.small", { type: "button", onclick: () => shift(-1) }, icon("outdent", 18), "Back")), count, list) : h("div", h("label.field", h("span", "Name"), one), paints),
        h("button.linky.infold", { type: "button", "aria-pressed": String(on), onclick: () => set(!on) }, icon(on ? "folder" : "folderadd", 18), h("span", on ? "Only one folder" : "Several folders at once")));
      if (on) draw(); else { yes.textContent = "Create"; yes.disabled = false; }
      (on ? text : one).focus();
      if (on) text.setSelectionRange(text.value.length, text.value.length);
    };
    const create = async () => {
      const all = many ? rows() : one.value.trim() ? compare([{ name: one.value.trim(), up: -1 }], here()) : [], fresh = all.filter(r => r.id === undefined).length, ids = [];
      if (!all.length) return many ? false : undefined;
      if (!many && !fresh) toast(`There is already a folder "${lib.folders.get(all[0].id)?.name}" here.`);
      let left = fresh;
      for (const r of all) ids.push(r.id ?? (await sync.newFolder(r.name, r.up < 0 ? here() : sync.now(ids[r.up]), false, --left > 0, many ? undefined : paint)));
      if (many) toast(`${fresh} ${fresh === 1 ? "folder" : "folders"} created`);
      out = ids.filter((_, i) => all[i].up < 0);
    };
    const d = dialog({ title, body: box, actions: [{ label: "Cancel" }, { label: "Create", kind: "primary", run: create }], onclose: () => done(out) }), yes = d.querySelector("footer .primary");
    colour();
    set(false);
  });
}
