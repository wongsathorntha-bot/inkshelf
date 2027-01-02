// When another program (Preview, Acrobat...) has saved a PDF, everything that was written into it here is an ordinary part of the file:
// pages that were put in are pages like all others, pages that were removed are gone, turned pages are turned, and typed text and merged
// pictures belong to the page. What the annotations say about the pages has to follow, or pages would appear twice, vanish, or turn again.
//
// So the file carries small marks that nobody sees. In the content of its first two pages: how many pages the original had, the state of
// the pages when it was written, and the time. Around typed text and merged pictures: which object it is, and which text.
// Ink and text boxes are PDF annotations with a name of ours, their twins in the file are found by it.
import { hash } from "./util.js";
import { pageList } from "./model.js";

const PAGES = "InkShelf_pages:", TEXT = "InkShelf_is:", OWN = "InkShelf_";
const changesPages = s => s.tpl || s.np || s.del || s.rot; // what makes the pages differ from the original
const stateOf = own => hash(own.map(s => s.id + s.u).sort().join());
const mark = name => `/${name} <<>> BDC\nEMC\n`;
export const pagesMark = (model, count) => mark(`${PAGES}${count}:${stateOf(model.living("pg").filter(changesPages))}:${model.clock.toString(36)}`);
export const textMark = o => mark(TEXT + hash(o.t));

// file: { count, tags(i): the marks on a page, twins(i): [{ name: id of our object }] the annotations with our names }
// -> { changes: [{ id, to }], ours: something of ours is part of this file }
export async function settle(model, file) {
  const { count } = file, twins = [];
  for (let i = 0; i < count; i++) twins.push((await file.twins(i)).map(t => t.name));
  // The pages as they were when this file was written: what was done to them later is left out, and follows at the end
  const note = model.living("pg").some(changesPages) ? await newest(file) : null, late = o => !!note && o.u > note.time;
  const then = { get: id => { const o = model.get(id); return o?.k === "pg" && late(o) ? null : o; }, living: k => model.living(k).filter(o => o.k !== "pg" || !late(o)) };
  const own = then.living("pg").filter(changesPages), sure = !!own.length && note?.state === stateOf(own);
  let far = count - own.filter(s => s.tpl).length + own.filter(s => s.del).length;
  for (const [key, ids] of model.pages) if (key[0] === "b" && ids.size) far = Math.max(far, +key.slice(1) + 1);
  let list = pageList(then, sure ? note.count : Math.max(far, 0)), to = await match(model, file, twins, list, sure, late);
  const moved = !!to;
  if (!moved) { list = pageList(model, count); to = list.map(p => (p.key[0] === "b" ? +p.key.slice(1) : undefined)); }

  // What is part of a page now. Of typed text also: is it still the same text?
  const burned = new Map();
  for (const [j, p] of list.entries()) {
    const fixed = to[j] === undefined ? [] : model.onPage(p.key).filter(o => o.fx || o.fl);
    if (!fixed.length) continue;
    const tags = await file.tags(to[j]), known = tags.some(t => t.startsWith(TEXT));
    for (const o of fixed) if (tags.includes(OWN + o.id)) burned.set(o.id, !o.fl || !known || tags.includes(TEXT + hash(o.t)));
  }
  if (!moved && !burned.size) return { changes: [], ours: false };

  const gone = new Set(), now = new Map(), put = (id, o) => now.set(id, o), where = new Map(list.map((p, j) => [p.key, j]));
  const place = key => { const i = to[where.get(key)]; return i === undefined ? null : `b${i}`; }, stays = key => key[0] === "n" && !where.has(key) && !!model.get(`pg:${key}`)?.tpl; // a page that is not in the file yet
  // Typed text that is part of the pages now cannot be typed on any more. Was it changed here in the meantime, then that version follows on pages of its own
  const fixedText = new Set(), newer = new Map();
  for (const f of model.living("flow")) {
    const pages = pageList(model, Math.max(far, count, note?.count || 0)).filter(p => p.fl === f.id);
    if (!pages.some(p => burned.has(`ft:${p.key}`))) continue;
    pages.some(p => { const o = model.get(`ft:${p.key}`); return o && (stays(p.key) || (place(p.key) !== null && !burned.get(o.id))); }) ? newer.set(f.id, pages) : fixedText.add(f.id);
  }
  for (const o of model.objs.values()) {
    if (o.gone) continue;
    if (o.k === "flow") { if (fixedText.has(o.id)) gone.add(o.id); continue; }
    if (o.fx && burned.has(o.id)) { gone.add(o.id); continue; }
    if (o.fl && o.k === "text") {
      if (fixedText.has(o.fl)) gone.add(o.id);
      else if (moved && !newer.has(o.fl) && !stays(o.p)) { const key = place(o.p); if (key !== o.p) { gone.add(o.id); if (key) put(`ft:${key}`, { ...o, p: key }); } }
      continue;
    }
    if (!moved) { if (o.k === "pg" && (fixedText.has(o.fl) || newer.has(o.fl))) put(o.id, { ...o, fl: undefined }); continue; }
    if (o.k === "pg") {
      const key = place(o.at || o.p);
      if (stays(o.at || o.p)) continue; // see below
      if (o.p[0] === "n" && key) put(o.id, { k: "pg", p: o.p, at: key }); // for what still arrives for this page from another device, see merge()
      else gone.add(o.id);
    } else if (o.k === "bm") {
      const key = stays(o.p) ? o.p : place(o.p);
      if (key !== o.p) { gone.add(o.id); if (key) put(`bm:${key}`, { ...o, p: key }); }
    } else if (o.k === "toc") put(o.id, { ...o, items: o.items.map(([d, key, ...rest]) => [d, stays(key) ? key : place(key), ...rest]).filter(e => e[1]) });
    else if (o.p && !stays(o.p)) {
      const key = place(o.p);
      if (!key) gone.add(o.id); else if (key !== o.p) put(o.id, { ...o, p: key });
    }
  }
  if (moved) {
    for (const p of list) { // what is worth knowing about a page of the file: its paper, and whose text it holds
      const pp = p.tpl || p.pp, fl = p.fl && !fixedText.has(p.fl) && !newer.has(p.fl) ? p.fl : undefined, key = place(p.key);
      if (key && (pp || p.pc)) put(`pg:${key}`, { k: "pg", p: key, ...(pp && { pp }), ...(p.pc && { pc: p.pc }), ...(fl && { fl }) });
    }
    let at = -1, k = 0; // and what was done to the pages after the file was written
    for (const p of pageList(model, note?.count ?? far)) {
      if (!stays(p.key)) { const i = to[where.get(p.key)]; if (i !== undefined) { at = i; k = 0; } continue; }
      if (!newer.has(p.fl)) put(`pg:${p.key}`, { ...model.get(`pg:${p.key}`), pos: at + 0.0001 * ++k });
    }
    for (const s of model.living("pg")) if (s.p[0] === "b" && late(s) && place(s.p)) { const key = place(s.p); if (s.del || s.rot || s.np) put(`pg:${key}`, { ...now.get(`pg:${key}`), ...s, id: undefined, fl: undefined, p: key }); }
  }
  for (const [id, pages] of newer) {
    const { pg } = model.get(id), last = pages.at(-1), at = moved ? Math.max(-1, ...pages.map(p => to[where.get(p.key)] ?? -1)) : last.pos;
    for (const [k, p] of pages.entries()) {
      const key = p.key[0] === "n" ? p.key : `n${hash(id + p.key + model.get(id).u)}`, o = model.get(`ft:${p.key}`); // the same name on every device
      put(`pg:${key}`, { k: "pg", p: key, tpl: "doc", fl: id, ...(p.pc && { pc: p.pc }), wd: pg.w, ht: pg.h, pos: at + 0.0001 * (k + 1) });
      if (o && key !== p.key) { gone.add(o.id); put(`ft:${key}`, { ...o, p: key }); }
    }
  }
  return { changes: [...[...gone].filter(id => !now.has(id)).map(id => ({ id, to: null })), ...[...now].map(([id, o]) => ({ id, to: o }))], ours: true };
}

async function newest(file) { // the last mark in the first pages: { count, state, time }
  let best = null;
  for (let i = 0; i < Math.min(3, file.count); i++) for (const t of await file.tags(i)) {
    if (!t.startsWith(PAGES)) continue;
    const [count, state, time] = t.slice(PAGES.length).split(":"), m = { count: +count, state, time: parseInt(time, 36) };
    if (!best || m.time > best.time) best = m;
  }
  return best;
}

// Where are the pages of `list` in the file? null: they are where they always were, or this cannot be said.
// sure: the pages of the file were these, when it was written here
async function match(model, file, twins, list, sure, late) {
  const { count } = file, where = new Map(list.map((p, j) => [p.key, j])), seen = new Map(), fixed = new Map();
  const found = (j, i) => { if (j !== undefined) seen.has(j) ? seen.get(j).add(i) : seen.set(j, new Set([i])); };
  for (const [i, all] of twins.entries()) for (const name of all) found(where.get(model.get(name)?.p), i); // an object never changes its page, so its twin tells where this page is
  for (const [j, p] of list.entries()) for (const o of model.onPage(p.key)) if (o.fx || o.fl) fixed.set(OWN + o.id, { j, old: !late(o) });
  const look = async i => { for (const t of await file.tags(i)) if (fixed.has(t)) found(fixed.get(t).j, i); };
  if (fixed.size) {
    for (let i = 0; i < count; i++) if (list[i] && model.onPage(list[i].key).some(o => o.fx || o.fl)) await look(i);
    if (count <= 200 && [...fixed.values()].some(x => x.old && !seen.has(x.j)) && (sure || seen.size)) for (let i = 0; i < count; i++) await look(i);
  }
  if (!sure && ![...seen].some(([j, all]) => !all.has(+list[j].key.slice(1)) || list[j].key[0] === "n")) return null;
  // Pages with something of ours are known. The others keep their distance to them, because the other program may have added or removed pages
  const at = new Map(), near = j => { let a, z; for (const k of at.keys()) { if (k < j && (a === undefined || k > a)) a = k; if (k > j && (z === undefined || k < z)) z = k; } return [a, z]; };
  for (const [j, all] of seen) if (all.size === 1) at.set(j, [...all][0]);
  for (const [j, all] of seen) if (all.size > 1) { const [a] = near(j), off = a === undefined ? 0 : at.get(a) - a; at.set(j, [...all].sort((x, y) => Math.abs(x - j - off) - Math.abs(y - j - off))[0]); } // a page that is there twice
  const used = new Set(at.values()), lost = new Set(sure ? [...fixed.values()].filter(x => x.old && !at.has(x.j)).map(x => x.j) : []), known = new Map(at);
  return list.map((_, j) => {
    if (known.has(j)) return known.get(j);
    if (lost.has(j)) return undefined; // its text would be there
    const [a, z] = near(j), i = a !== undefined ? at.get(a) + j - a : z !== undefined && at.get(z) < z ? at.get(z) + j - z : j;
    return i < 0 || i >= count || used.has(i) || (a !== undefined && z !== undefined && at.get(a) < at.get(z) && i > at.get(z)) ? undefined : i;
  });
}
