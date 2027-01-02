// The cover of a notebook: choosing one, and the title on it. How covers look is in cover.js.
import { h, s, fill, cleanName } from "./util.js";
import { dialog } from "./ui.js";
import { db, settings } from "./db.js";
import { lib } from "./lib.js";
import { keepCover } from "./search.js";
import { svgD, boxHeight } from "./objects.js";
import { finish, fontsOf } from "./textbox.js";
import { canvasRich } from "./rich.js";
import { COVERS, DYES, cover, titleOn, isCover } from "./cover.js";

const FACE = "prompt", FEWEST = 12; // the font of the title, and the smallest letters

// ---------- the title: a text box like any other. cv: the size of its page, and the sign that it is the title ----------
const titled = (T, name, fs, page) => ({ k: "text", p: page, x: T.x, y: T.y, r: 0, wd: T.wd, fs, c: T.c, bg: "", ff: FACE, t: name, rt: [{ ...(T.mid && !T.left && { a: "c" }), ...(!/[\u0e00-\u0e7f]/.test(name) && { s: 0.85 }), r: [[name, { b: 1 }]] }] }); // Thai needs all the room between the lines
function fitted(make, most, max) { // in the largest letters that fit
  for (let fs = Math.round(most); ; fs = Math.max(FEWEST, fs - 2)) { const o = finish(make(fs)); if (fs <= FEWEST || boxHeight(o) <= max) return o; }
}
export async function titleBox(name, page, { cover: tpl, dye }, w, ht) {
  const T = titleOn(tpl, w, ht, dye);
  await fontsOf(titled(T, name, T.fs, page));
  const o = fitted(fs => titled(T, name, fs, page), T.fs, T.max);
  if (T.mid) o.y = T.y + Math.max(0, (T.max - boxHeight(o)) / 2);
  return { ...o, cv: [w, ht] };
}
export const titleOf = (model, page) => model.living("text").find(o => o.cv && (!page || o.p === page));
// The notebook has another name: so has its cover, unless somebody has written something else there
export async function retitle(doc, was) {
  const model = await lib.model(doc), o = titleOf(model), name = cleanName(doc.name);
  if (!o || !name || o.t.replace(/\s+/g, " ").trim() !== was.replace(/\s+/g, " ").trim()) return;
  const pg = model.get(`pg:${o.p}`), tpl = pg?.np || pg?.tpl || pg?.pp, style = o.rt?.[0]?.r?.[0]?.[1] || { b: 1 };
  if (!isCover(tpl) || pg.del) return;
  const [w, ht] = o.cv, T = titleOn(tpl, w, ht, pg.pc), moved = Math.abs(o.x - T.x) > 1 || Math.abs(o.wd - T.wd) > 1, look = { ...o, t: name, rt: [{ ...o.rt?.[0], r: [[name, style]] }] };
  await fontsOf(look);
  const n = moved ? finish(look) : fitted(fs => ({ ...look, fs }), T.fs, T.max);
  if (!moved) n.y = T.y + (T.mid ? Math.max(0, (T.max - boxHeight(n)) / 2) : 0);
  model.apply([{ id: o.id, to: n }], { undo: false });
  await lib.flush(doc);
  if (o.p === firstPage(model)) await picture(doc, model, { tpl, pc: pg.pc, w, ht, page: o.p });
}
const firstPage = model => [...model.living("pg")].filter(p => !p.del && isCover(p.np || p.tpl || p.pp)).sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0))[0]?.p;
// The picture on the shelf, without opening the PDF: a cover is only colours and letters
export async function picture(doc, model, { tpl, pc, w, ht, page }) {
  const k = 360 / Math.max(w, ht), c = h("canvas", { width: Math.round(w * k), height: Math.round(ht * k) }), ctx = c.getContext("2d");
  if (model.onPage(page).some(o => o.k !== "text")) return db.del("thumbs", doc.id); // something is drawn on it: the picture is made when it is opened
  ctx.scale(k, k);
  for (const l of cover(tpl, w, ht, pc)) { const p = new Path2D(svgD(l.path)); if (l.fill) { ctx.fillStyle = l.fill; ctx.fill(p); } else { ctx.strokeStyle = l.color; ctx.lineWidth = l.width; ctx.lineJoin = l.round ? "round" : "miter"; ctx.lineCap = l.round ? "round" : "butt"; ctx.stroke(p); } }
  for (const o of model.onPage(page)) if (o.rl) { ctx.save(); ctx.translate(o.x, o.y); ctx.rotate((o.r || 0) * Math.PI / 180); canvasRich(ctx, o); ctx.restore(); }
  const blob = await new Promise(ok => c.toBlob(ok, "image/jpeg", 0.8));
  if (blob) await keepCover(doc, blob);
}

// ---------- choosing one ----------
function small(tpl, w, ht, dye, title) { // a small picture of it, with the title
  const svg = s("svg", { viewBox: `0 0 ${w} ${ht}`, "aria-hidden": "true" }), T = titleOn(tpl, w, ht, dye), pc = v => `${(v * 100).toFixed(2)}%`;
  for (const l of cover(tpl, w, ht, dye)) svg.append(s("path", { d: svgD(l.path), fill: l.fill || "none", ...(l.color && { stroke: l.color, "stroke-width": l.width }), ...(l.round && { "stroke-linejoin": "round", "stroke-linecap": "round" }) }));
  return [svg, h(`span.cvtext${T.mid ? ".mid" : ""}${T.mid && !T.left ? ".center" : ""}`, { style: { left: pc(T.x / w), top: pc(T.y / ht), width: pc(T.wd / w), height: pc(T.max / ht), color: T.c, fontSize: `calc(var(--wide) * ${(T.fs / w).toFixed(4)})` } }, h("span", title))];
}
// A row of covers, and their colours. size() is the size of the page, title() what stands on it. value: { cover, dye }, or {} for none
export function coverRow({ size, title, now = {}, none = "No cover" }) {
  let tpl = isCover(now.cover) ? now.cover : "", dye = DYES[now.dye] ? now.dye : "navy";
  const row = h(".covrow", { role: "group", "aria-label": "Cover" }), dyes = h(".tones.dyes", { role: "group", "aria-label": "Colour of the cover" });
  const draw = () => {
    const [w, ht] = size(), name = title(), at = row.scrollLeft, one = (k, label, ...inside) => h(`button.covbtn${k === tpl ? ".on" : ""}`, { type: "button", "aria-pressed": String(k === tpl), dataset: { cover: k || "none" }, onclick: () => { tpl = k; draw(); } }, h("i", { style: { aspectRatio: `${w} / ${ht}` } }, ...inside), h("span", label));
    fill(row, one("", none, h("span.nocover")), ...Object.entries(COVERS).map(([k, label]) => one(k, label, ...small(k, w, ht, dye, name))));
    row.scrollLeft = at;
    dyes.hidden = !tpl;
    fill(dyes, Object.entries(DYES).map(([k, [label, c]]) => h(`button.tone${k === dye ? ".on" : ""}`, { type: "button", title: label, "aria-label": `${label} cover`, "aria-pressed": String(k === dye), style: { "--c": c }, onclick: () => { dye = k; draw(); } })));
  };
  const rename = () => { const t = title(); for (const x of row.querySelectorAll(".cvtext > span")) x.textContent = t; };
  draw();
  return { el: h(".covers2", row, dyes), draw, rename, get value() { return tpl ? { cover: tpl, dye } : {}; }, keep() { settings.set("cover", tpl); settings.set("coverDye", dye); }, show() { row.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "center" }); } };
}
// For a PDF that is there already. now: its cover and title, if it has one. Resolves with { cover, dye, title }, or null
export function askCover({ now, title, size }) {
  return new Promise(done => {
    let out = null;
    const input = h("input", { type: "text", value: title, "aria-label": "Title on the cover", autocomplete: "off", spellcheck: false, oninput: () => pick.rename() });
    const pick = coverRow({ size: () => size, title: () => input.value.trim(), now: now || { cover: isCover(settings.cover) ? settings.cover : "cv-plain", dye: settings.coverDye }, none: now ? "Remove it" : "No cover" });
    const d = dialog({ title: now ? "Change the cover" : "Add a cover", wide: true, body: [h("label.field", h("span", "Title"), input), pick.el], actions: [{ label: "Cancel" }, { label: now ? "Change" : "Add", kind: "primary", run: () => { out = { ...pick.value, title: input.value.trim() }; if (out.cover) pick.keep(); } }], onclose: () => done(out) });
    d.classList.add("coverdlg");
    pick.show();
  });
}
