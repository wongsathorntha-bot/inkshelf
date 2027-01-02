// The windows for tags: name and colour of one, which tags a PDF has, and which PDFs have a tag
import { h, fill, cleanName } from "./util.js";
import { dialog, icon, btn, ask, toast } from "./ui.js";
import { lib } from "./lib.js";
import { fold } from "./text.js";
import { tags, COLOURS } from "./tags.js";

export const flag = t => h("i.flag", { title: t.name, style: { "--tint": t.c } }); // its colour, in the shape of a label
const hue = c => COLOURS.find(x => x[0] === c)?.[1] || "Tag";

// A new tag, or another name and colour for this one. Resolves with its id, or null
export function editTag(id) {
  return new Promise(done => {
    const was = id ? tags.get(id) : null, used = new Set(tags.list.map(t => t.c));
    let c = was?.c || (COLOURS.find(([v]) => !used.has(v)) || COLOURS[0])[0], out = null;
    const name = h("input", { type: "text", value: was?.name || "", placeholder: hue(c), maxLength: 60, autocomplete: "off", spellcheck: false }), hues = h(".hues", { role: "radiogroup", "aria-label": "Colour" });
    const draw = () => fill(hues, COLOURS.map(([v, label]) => h(`button.hue${v === c ? ".on" : ""}`, { type: "button", role: "radio", "aria-checked": String(v === c), "aria-label": label, title: label, style: { "--tint": v }, onclick: () => { c = v; name.placeholder = label; draw(); } }, v === c && icon("check", 20))));
    const save = async () => {
      const text = name.value.trim() || was?.name || hue(c), twin = tags.list.find(t => t.id !== id && t.name.toLowerCase() === text.toLowerCase());
      if (twin) { toast(`There is already a tag "${twin.name}".`); out = was ? null : twin.id; return !was; } // a new one: take the one that is there
      if (was) { await tags.change(id, { name: text, c }); out = id; } else out = await tags.make(text, c);
    };
    const drop = async () => {
      const n = tags.docs(id).length;
      if (!(await ask(`Delete the tag "${was.name}"?`, n ? `${n} ${n === 1 ? "PDF loses" : "PDFs lose"} this tag. The ${n === 1 ? "PDF itself stays" : "PDFs themselves stay"} where ${n === 1 ? "it is" : "they are"}.` : "No PDF has this tag.", "Delete", { danger: true }))) return false;
      await tags.remove(id);
    };
    draw();
    dialog({ title: was ? "Edit tag" : "New tag", body: h("div", h("label.field", h("span", "Name"), name), hues), actions: [was && { label: "Delete", kind: "danger", run: drop }, { label: "Cancel" }, { label: was ? "Save" : "Create", kind: "primary", run: save }].filter(Boolean), onclose: () => done(out) });
    name.focus();
    name.select();
  });
}

// The tags of a PDF, or of several at once: every tap counts right away
export function tagPdfs(docs) {
  return new Promise(done => {
    const list = h(".taglist"), add = async () => { const id = await editTag(); if (id) { await tags.put(docs, id); list.lastElementChild?.scrollIntoView({ block: "nearest" }); } };
    const draw = () => fill(list, tags.list.length ? tags.list.map(t => {
      const n = docs.filter(d => tags.has(d, t.id)).length, box = h("input", { type: "checkbox", checked: n === docs.length, onchange: () => tags.put(docs, t.id, box.checked) });
      box.indeterminate = n > 0 && n < docs.length;
      return h(".tagrow", h("label", box, flag(t), h("span", t.name), n > 0 && n < docs.length && h("small", `${n} of ${docs.length}`)), btn("rename", `Name and colour of ${t.name}`, () => editTag(t.id)));
    }) : h("p.fine", "A tag has a colour and a name. PDFs with the same tag are shown together, whatever folder they are in."));
    const off = tags.on("change", draw);
    draw();
    dialog({ title: docs.length === 1 ? "Tags" : `Tags of ${docs.length} PDFs`, body: h("div", docs.length === 1 && h("p.crumbline", cleanName(docs[0].name)), list, h("button.linky.infold", { type: "button", onclick: add }, icon("plus", 18), h("span", "New tag"))), actions: [{ label: "Done", kind: "primary" }], onclose: () => { off(); done(); } });
    if (!tags.list.length) add();
  });
}

// The PDFs with this tag, from the whole library. home: how the top of the library is called
export function choosePdfs(id, home) {
  return new Promise(done => {
    const t = tags.get(id), at = d => Math.max(d.opened || 0, d.added || 0), all = [...lib.docs.values()].filter(d => !d.trash && !lib.archived(d)).map(d => ({ d, name: cleanName(d.name), on: tags.has(d, id) })).sort((a, b) => b.on - a.on || at(b.d) - at(a.d));
    for (const x of all) x.fold = fold(x.name).s;
    const list = h(".taglist.pdfs"), find = h("input", { type: "search", placeholder: "Find by name", "aria-label": "Find a PDF by its name", autocomplete: "off", autocapitalize: "off", spellcheck: false, oninput: () => draw() }), n = h("small.chosen2");
    const count = () => { const k = tags.docs(id).length; n.textContent = k ? `${k} ${k === 1 ? "PDF has" : "PDFs have"} this tag` : "No PDF has this tag yet"; };
    const draw = () => {
      const q = fold(find.value.trim()).s, fits = all.filter(x => x.fold.includes(q));
      fill(list, ...fits.slice(0, 300).map(({ d, name }) => {
        const box = h("input", { type: "checkbox", checked: tags.has(d, id), onchange: () => tags.put([d], id, box.checked).then(count) }), where = lib.path(d.parent).map(f => f.name).join(" / ");
        return h(".tagrow", h("label", box, h("span", name, h("small", where || home))));
      }), !fits.length && h("p.fine", all.length ? "No PDF has this name." : "There are no PDFs in the library yet."), fits.length > 300 && h("p.fine", `${fits.length - 300} more. Type a part of the name.`));
      list.scrollTop = 0;
    };
    draw();
    count();
    dialog({ title: `PDFs with the tag "${t.name}"`, body: h("div", h(".searchbox", icon("search", 20), find), list, n), actions: [{ label: "Done", kind: "primary" }], onclose: () => done() });
  });
}
