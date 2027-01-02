// New, empty notebooks, and choosing the paper of a page.
import { h, s, fill, uid, isTouch } from "./util.js";
import { dialog, icon, chooseFiles } from "./ui.js";
import { takePhoto } from "./camera.js";
import { svgD } from "./objects.js";
import { NAMES, GROUPS, LIKE, TONES, paper, paperPdf } from "./paper.js";
import { coverRow, titleBox, picture } from "./covers.js";
import { settings } from "./db.js";
import { newFlow } from "./flow.js";
import { lib } from "./lib.js";

// A page to type on is shown with some words on it
function words(svg, w, ht, pc) {
  const c = TONES[pc || ""].text, x = w * 0.13, W = w * 0.74;
  svg.append(s("rect", { x, y: ht * 0.105, width: W * 0.52, height: 23, rx: 5, fill: c }));
  for (let k = 0, y = ht * 0.185; y < ht * 0.86; k++, y += k % 5 ? 27 : 44) svg.append(s("rect", { x, y, width: W * (k % 5 === 4 ? 0.58 : 1 - (k * 37 % 9) / 90), height: 9, rx: 4, fill: c, opacity: 0.55 }));
  return svg;
}
const NEAR = { blank: 0.42, ruled: 0.42, lined: 0.42, narrow: 0.42, wide: 0.42, dots5: 0.36, dotsw: 0.36, grid5: 0.36, grid10: 0.56, iso: 0.4, mm: 0.17, legal: 0.5, music: 0.62, tab: 0.62 }; // patterns are shown from near, else they would be a grey area
function sheet(tpl, w, ht, pc) {
  const z = NEAR[tpl] || 1, svg = s("svg", { viewBox: `0 0 ${w * z} ${ht * z}`, "aria-hidden": "true" });
  for (const l of paper(tpl, w, ht, pc)) svg.append(s("path", { d: svgD(l.path), fill: l.fill || "none", ...(l.color && { stroke: l.color, "stroke-width": l.dash ? l.width * 1.9 : Math.min(1.1, Math.max(0.6, l.width * 1.1)), ...(l.dash ? { "stroke-linecap": "round", "stroke-dasharray": `0 ${l.dash}` } : { "vector-effect": "non-scaling-stroke" }) }) }));
  return tpl === "doc" ? words(svg, w, ht, pc) : svg;
}

// Shows all templates. One tap takes a template; with a name (a new notebook) it is chosen first, and then created. There a cover can be chosen too.
// now: { tpl, pc } to be marked. size: [width, height]. shape: may the page be turned? where: ask for the place too ("before", "after", "end").
// pictures: a page can also be made of a picture.
// Resolves with { tpl, pc, w, h, name, where, cover, dye }, or with { files: a promise of pictures, where }, or null.
export function choosePaper({ title, yes = "Create", name, now = {}, size = [595, 842], shape = true, where, pictures }) {
  return new Promise(done => {
    let out = null, tpl = LIKE[now.tpl] || (NAMES[now.tpl] ? now.tpl : "blank"), pc = TONES[now.pc] ? now.pc : "", [w, ht] = size;
    const input = name === undefined ? null : h("input", { type: "text", value: name, "aria-label": "Name", autocomplete: "off", spellcheck: false });
    const list = h(".sheets"), opts = h(".sheetopts"), sheets = h("div"), covers = input && coverRow({ size: () => [w, ht], title: () => input.value.trim(), now: { cover: settings.cover, dye: settings.coverDye } });
    if (input) input.oninput = () => covers.rename();
    const photo = (name, label, choose) => h("button.plain", { type: "button", onclick: () => { d.close(""); out = { files: choose(), where }; } }, icon(name, 20), h("span", label)); // the window closes first: what is behind it can be used again then
    const take = k => { tpl = k; out = { tpl, pc, w, h: ht, name: input?.value.trim() || name, where, ...covers?.value }; covers?.keep(); settings.set("paper", tpl); settings.set("paperTone", pc); };
    const seg = (label, items, on, set) => h(".seg", { role: "group", "aria-label": label }, items.map(([v, t]) => h(`button${v === on ? ".on" : ""}`, { type: "button", "aria-pressed": String(v === on), onclick: () => { set(v); draw(); } }, t)));
    const draw = () => {
      fill(opts,
        h(".tones", { role: "group", "aria-label": "Paper colour" }, Object.entries(TONES).map(([k, t]) => h(`button.tone${k === pc ? ".on" : ""}`, { type: "button", title: t.name, "aria-label": `${t.name} paper`, "aria-pressed": String(k === pc), style: { "--c": t.bg || "#fff" }, onclick: () => { pc = k; draw(); } }))),
        shape && seg("Shape", [["up", "Upright"], ["wide", "Wide"]], w > ht ? "wide" : "up", v => { if ((v === "wide") !== (w > ht)) [w, ht] = [ht, w]; }),
        where && seg("Place", [["before", "Before this page"], ["after", "After"], ["end", "At the end"]], where, v => { where = v; }));
      const top = list.scrollTop;
      covers?.draw();
      fill(sheets, GROUPS.flatMap(([group, items]) => [h("h3", group), h(`.sheetgrid${w > ht ? ".wide" : ""}`, items.map(k => h(`button.sheetbtn${k === tpl ? ".on" : ""}`, { type: "button", "aria-pressed": String(k === tpl), dataset: { tpl: k }, onclick: () => { if (input) { tpl = k; draw(); } else { take(k); d.close(""); } }, ondblclick: () => { if (input) { take(k); d.close(""); } } }, h("i", { style: { aspectRatio: `${w} / ${ht}` } }, sheet(k, w, ht, pc)), h("span", NAMES[k]))))]));
      list.scrollTop = top;
    };
    fill(list, covers && [h("h3", "Cover"), covers.el, h("h3.papers", "Paper")], opts, sheets);
    const d = dialog({ title, wide: true, body: [input && h("label.field", h("span", "Name"), input), pictures && h(".photos", photo("imagepage", "Picture as a page", () => chooseFiles({ accept: "image/*", multiple: true })), photo("camera", "Photo as a page", takePhoto)), !covers && opts, list], actions: input ? [{ label: "Cancel" }, { label: yes, kind: "primary", run: () => take(tpl) }] : [], onclose: () => done(out) });
    d.classList.add("paperdlg");
    draw();
    covers?.show();
    const on = sheets.querySelector(".on");
    if (!covers && on && on.offsetTop + on.offsetHeight > list.clientHeight) on.scrollIntoView({ block: "center" });
    if (input && !isTouch) { input.focus(); input.select(); } else on?.focus({ preventScroll: true });
  });
}

export async function newNotebook(name, { tpl = "blank", pc = "", w = 595, h: ht = 842, unnamed, cover, dye } = {}, parent) {
  const sheets = [...(cover ? [{ tpl: cover, pc: dye }] : []), { tpl, pc }], doc = await lib.importFile(new File([bound(sheets, w, ht)], `${name}.pdf`, { type: "application/pdf" }), { parent, unnamed }), model = await lib.model(doc), text = tpl === "doc" ? newFlow(w, ht) : null;
  if (text) model.apply([{ id: text.id, to: text }], { undo: false });
  sheets.forEach((x, i) => model.put(`pg:b${i}`, "pg", { p: `b${i}`, pp: x.tpl, ...(x.pc && { pc: x.pc }), ...(text && x.tpl === tpl && { fl: text.id }) }, { undo: false })); // so that more pages get the same paper, and picture boxes work on this one
  if (cover && name.trim()) model.apply([{ id: uid(), to: { ...(await titleBox(name.trim(), "b0", { cover, dye }, w, ht)), z: Date.now() } }], { undo: false });
  if (cover) await picture(doc, model, { tpl: cover, pc: dye, w, ht, page: "b0" }).catch(e => console.warn("the picture of the cover", e));
  await lib.flush(doc);
  return doc;
}

export const blankPdf = (tpl, w, h, pc = "") => bound([{ tpl, pc }], w, h); // a tiny one-page PDF. More pages are added while writing
function bound(sheets, w = 595, h = 842) { // the same with a page for each of these: { tpl, pc }
  const n = sheets.length, at = i => 3 + 2 * i, objs = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${sheets.map((_, i) => `${at(i)} 0 R`).join(" ")}] /Count ${n} >>`];
  sheets.forEach(({ tpl, pc }, i) => { const ops = paperPdf(tpl, w, h, pc); objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << >> /Contents ${at(i) + 1} 0 R >>`, `<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`); });
  objs.push(`<< /Producer (InkShelf) /CreationDate (D:${new Date().toISOString().slice(0, 19).replace(/\D/g, "")}Z) /Made (${Date.now()}) >>`); // Made: two notebooks are never the same file
  let out = "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";
  const places = objs.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p; }), xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${places.map(p => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${objs.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, c => c.charCodeAt(0));
}
