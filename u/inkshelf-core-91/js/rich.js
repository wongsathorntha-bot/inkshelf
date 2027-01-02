// Formatted text. It exists in three forms:
//   blocks  what is stored: [{ k: "h1".."h4", a: "c"|"r"|"j", l: "b"|"n", v: level, n: first number, s: line spacing, pb: 1 on a new page, r: [[text, style], ...] }, ...]
//           a style has only what differs from the block: { b, i, u, s: 0|1, v: 1|-1 (above, below), c, h: colours, ff, fs }. See blocks.js
//   html    what is typed in (a contenteditable element)
//   lines   what is drawn: st: styles [font, size, colour, "bius", highlight], rl: runs [y, x, width, style, text, 1: the mark of a list, 2: page number]
// The lines are measured where the text is typed and stored with it. So every device shows the same, whatever its browser would do.
import { h, s } from "./util.js";
import { FACES, FIRST, family, named, cssFont, baseline, widthOf } from "./type.js";
import { HOLD, clean, same, join, isHead } from "./blocks.js";
import { LINE } from "./objects.js";

// Title, headings 1 to 3: size against the text, and space above and below in font sizes. The same numbers are in the CSS (.rich)
export const HEADS = { h1: { name: "Title", z: 2.1, b: 1 }, h2: { name: "Heading 1", z: 1.5, b: 1 }, h3: { name: "Heading 2", z: 1.22, b: 1 }, h4: { name: "Heading 3", z: 1, b: 1 } };
const MARK = 5, SHIFT = 36; // between the mark of a list and its text, and one step of a paragraph that is moved in
const BLOCK = /^(P|DIV|H[1-6]|LI|UL|OL|BLOCKQUOTE|PRE|TABLE|TBODY|THEAD|TFOOT|TR|SECTION|ARTICLE|HEADER|FOOTER|ADDRESS|DL|DT|DD|FIGURE|MAIN|ASIDE|HR)$/, SKIP = /^(SCRIPT|STYLE|META|LINK|TITLE|HEAD|TEMPLATE|SVG|IMG|OBJECT|IFRAME|INPUT|BUTTON|SELECT|TEXTAREA|COLGROUP)$/;

export function hex(v) { // any CSS colour -> #RRGGBB, or "" when there is none
  const m = /^rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[,/ ]+([\d.]+%?))?\)$/.exec(v || "");
  if (m) return parseFloat(m[4] ?? "1") === 0 ? "" : `#${[1, 2, 3].map(i => Math.round(+m[i]).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
  if (/^#[0-9a-f]{6}$/i.test(v || "")) return v.toUpperCase();
  if (!v || /^(transparent|inherit|initial|currentcolor|auto|none|unset|windowtext|var)/i.test(v)) return "";
  const c = (hex.ctx ||= document.createElement("canvas").getContext("2d"));
  c.fillStyle = "#010203"; c.fillStyle = v;
  return c.fillStyle === "#010203" ? "" : hex(c.fillStyle);
}

// ---------- html -> blocks ----------
// foreign: from somewhere else (pasted): colours, fonts and sizes are left behind, and spaces in the source do not count
// spots: a list to be filled with [node, block, character, length] of every piece of text, for finding places. Then HOLD is a letter too.
export function read(root, { foreign, base = {}, spots } = {}) {
  const out = [];
  let cur = null, n = 0; // the block, and how many letters it has
  const open = props => { cur = { ...clean(props), r: [] }; n = 0; out.push(cur); };
  const put = (t, st, blk, node) => {
    if (!cur) open(blk);
    spots?.push([node, out.length - 1, n, t.length]);
    if (!t) return;
    const last = cur.r[cur.r.length - 1];
    if (last && same(last[1], st)) last[0] += t; else cur.r.push([t, st]);
    n += t.length;
  };
  const styled = (el, st) => {
    const n = { ...st }, c = el.style, tag = el.tagName;
    if (/^(B|STRONG)$/.test(tag)) n.b = 1;
    if (/^(I|EM)$/.test(tag)) n.i = 1;
    if (/^(U|INS)$/.test(tag)) n.u = 1;
    if (/^(S|STRIKE|DEL)$/.test(tag)) n.s = 1;
    if (tag === "SUP") n.v = 1;
    if (tag === "SUB") n.v = -1;
    if (c.fontWeight) n.b = c.fontWeight === "bold" || c.fontWeight === "bolder" || +c.fontWeight >= 600 ? 1 : 0;
    if (c.fontStyle) n.i = c.fontStyle !== "normal" ? 1 : 0;
    const line = c.textDecorationLine || c.textDecoration || c.webkitTextDecorationsInEffect || "";
    if (/underline/.test(line)) n.u = 1;
    if (/line-through/.test(line)) n.s = 1;
    if (/^none/.test(line)) n.u = n.s = 0;
    if (/^(super|sub)$/.test(c.verticalAlign)) n.v = c.verticalAlign === "super" ? 1 : -1;
    if (!foreign) {
      const ink = hex(c.color || el.getAttribute("color") || ""), back = c.backgroundColor, ff = named(c.fontFamily || el.getAttribute("face")), fs = /^([\d.]+)px$/.exec(c.fontSize || "");
      if (ink) n.c = ink;
      if (back) n.h = hex(back);
      if (ff) n.ff = ff;
      if (fs) n.fs = Math.round(fs[1] * 100) / 100;
    }
    return n;
  };
  const walk = (node, st, blk, flat) => { // flat: a cell of a table, all in one line
    for (const c of node.childNodes) {
      if (c.nodeType === 3) {
        let t = c.data.replace(/\r/g, "");
        if (!spots) t = t.replaceAll(HOLD, "");
        if (foreign) { t = t.replace(/[ \t\n]+/g, " "); if (!n || !cur || / $/.test(cur.r.at(-1)?.[0] || " ")) t = t.trimStart(); if (!t) continue; }
        else if (!t && !cur) continue;
        else if (/\n$/.test(t) && cur && last(c)) t = t.slice(0, -1); // it only holds the next line open, as a <br> at the end does
        put(t.replace(/\u00a0/g, " "), st, blk, c);
      } else if (c.nodeType === 1) {
        const tag = c.tagName.toUpperCase();
        const word = foreign && c.getAttribute("style") || ""; // Microsoft Word: lists are paragraphs, with the bullet written out
        if (SKIP.test(tag) || c.dataset?.no || /mso-list:\s*ignore/i.test(word)) continue;
        if (tag === "BR") { put(flat ? " " : last(c) ? "" : "\n", st, blk, c); continue; } // the last one only holds the line open
        if (foreign && tag === "TR") { cur = null; for (const q of c.children) { walk(q, st, blk, true); if (q.nextElementSibling) put("\t", {}, blk, q); } cur = null; continue; }
        if (flat && BLOCK.test(tag)) { if (cur?.r.length && !/\s$/.test(cur.r.at(-1)[0])) put(" ", st, blk, c); walk(c, styled(c, st), blk, true); continue; }
        if (!BLOCK.test(tag)) { walk(c, styled(c, st), blk, flat); continue; }
        cur = null;
        if (tag === "HR") continue;
        const a = { center: "c", right: "r", end: "r", justify: "j", left: "", start: "" }[c.style.textAlign || c.getAttribute("align") || ""], own = { ...blk, pb: undefined };
        if (a !== undefined) own.a = a || undefined;
        if (/^H[1-6]$/.test(tag)) own.k = `h${Math.min(4, +tag[1] + (foreign ? 1 : 0))}`; else if (tag === "P") own.k = undefined;
        if (!foreign) {
          const lh = c.style.lineHeight, move = parseFloat(c.style.marginLeft); // a multiple of the usual line height, see html()
          if (/^[\d.]+$/.test(lh)) own.s = Math.round(lh / (base.lh || 1.3) * 100) / 100;
          if (move && tag !== "LI") own.v = Math.round(move / SHIFT);
          if (c.dataset.pb) own.pb = 1;
        }
        own.n = tag === "LI" && !c.previousElementSibling && +c.parentNode.dataset.n || undefined;
        if (tag === "UL" || tag === "OL") { own.l = tag === "UL" ? "b" : "n"; own.v = blk.l ? (blk.v || 0) + 1 : 0; }
        if (tag === "BLOCKQUOTE") own.v = (blk.v || 0) + 1;
        const item = /mso-list:[^;]*level(\d)/i.exec(word);
        if (item) { own.l = /^\s*\(?[0-9a-z]{1,3}[.)]/i.test(c.textContent) ? "n" : "b"; own.v = item[1] - 1; own.k = undefined; }
        const before = out.length, holds = [...c.children].some(x => BLOCK.test(x.tagName)), inside = styled(c, isHead(own) ? {} : st), next = { ...own, v: own.v || undefined };
        if (foreign && isHead(own)) inside.b = undefined;
        if (!holds && !/^(UL|OL|TABLE|TBODY|THEAD|TFOOT)$/.test(tag)) open(next);
        walk(c, inside, next);
        if (foreign && cur && !cur.r.length && out.length > before) out.pop();
        cur = null;
      }
    }
  };
  walk(root, {}, {});
  if (!out.length && !foreign) { open({}); spots?.push([root, 0, 0, 0]); }
  for (const b of out) { // only what differs from the block is kept
    const head = isHead(b), size = head ? round(base.fs * HEADS[b.k].z) : base.fs;
    b.r = join(b.r.map(([t, st]) => [t, { ...st, b: st.b === undefined || !!st.b === head ? undefined : st.b, i: st.i || undefined, u: st.u || undefined, s: st.s || undefined, h: st.h || undefined, c: st.c === base.c ? undefined : st.c, ff: st.ff === base.ff ? undefined : st.ff, fs: st.fs === size ? undefined : st.fs }]));
  }
  return out;
}
const round = v => Math.round(v * 100) / 100;
function last(n) { // nothing comes after it in its paragraph
  for (; ; n = n.parentNode) {
    for (let x = n.nextSibling; x; x = x.nextSibling) if (x.nodeType !== 3 || x.data.replaceAll(HOLD, "")) return x.nodeType === 1 && BLOCK.test(x.tagName);
    if (!n.parentNode || BLOCK.test(n.parentNode.tagName) || n.parentNode.isContentEditable === true && n.parentNode.classList?.contains("rich")) return true;
  }
}

// ---------- blocks -> html ----------
const esc = t => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const html = (blocks, base) => pieces(blocks, base).join("");
export function pieces(blocks, base = {}) { // one for each paragraph, and one for each list
  const run = ([t, st]) => {
    let x = esc(t).replace(/\n/g, "<br>");
    if (st.v) x = st.v > 0 ? `<sup>${x}</sup>` : `<sub>${x}</sub>`;
    if (st.s) x = `<s>${x}</s>`;
    if (st.u) x = `<u>${x}</u>`;
    if (st.i) x = `<i>${x}</i>`;
    if (st.b) x = `<b>${x}</b>`;
    const css = [st.b === 0 && "font-weight:400", st.c && `color:${st.c}`, st.h && `background-color:${st.h}`, st.ff && FACES[st.ff] && `font-family:${family(st.ff).replace(/"/g, "'")}`, st.fs && `font-size:${st.fs}px`, base.rule && (st.ff || st.fs) && (st.fs || base.fs) * 1.1 <= base.rule && "line-height:0"].filter(Boolean).join(";"), hold = t.includes(HOLD) ? " data-hold" : "";
    return css || hold ? `<span${hold}${css ? ` style="${css}"` : ""}>${x}</span>` : x;
  };
  const out = [], open = []; // the lists around this place
  let list = "";
  const shut = n => { while (open.length > n) list += `</li></${open.pop()}>`; if (!open.length && list) { out.push(list); list = ""; } };
  for (const b of blocks) {
    const css = [b.a && `text-align:${{ c: "center", r: "right", j: "justify" }[b.a]}`, b.s && `line-height:${Math.round(b.s * (base.lh || 1.3) * 1000) / 1000}`, b.v && !b.l && `margin-left:${b.v * SHIFT}px`].filter(Boolean).join(";"), at = (b.pb ? " data-pb=1" : "") + (css ? ` style="${css}"` : "");
    const body = (b.r.map(run).join("") || "<br>") + (/\n$/.test(b.r.at(-1)?.[0] || "") ? "<br>" : "");
    if (!b.l) { shut(0); const t = HEADS[b.k] ? b.k : "p"; out.push(`<${t}${at}>${body}</${t}>`); continue; }
    const from = b.l === "n" && b.n > 1 ? ` data-n=${b.n} style="counter-reset:n ${b.n - 1}"` : "";
    const depth = (b.v || 0) + 1, tag = b.l === "n" ? "ol" : "ul";
    shut(depth);
    if (open.length === depth && (open.at(-1) !== tag || from)) shut(depth - 1);
    if (open.length === depth) list += `</li><li${at}>${body}`;
    else while (open.length < depth) { const last = open.length + 1 === depth; list += `<${tag}${last ? from : ""}><li${last ? at : " data-none=1"}>${last ? body : ""}`; open.push(tag); }
  }
  shut(0);
  return out;
}

// ---------- places: [block, character] <-> [node, offset], with the spots from read() ----------
export function placeAt(spots, node, off) {
  const known = node.nodeType === 3 && spots.find(x => x[0] === node);
  if (known) return [known[1], known[2] + Math.min(off, known[3])];
  const next = node.nodeType === 3 ? node : node.childNodes[off];
  if (next) { const x = spots.find(x => next === x[0] || next.compareDocumentPosition(x[0]) & 20); if (x) return [x[1], x[2]]; } // inside it, or after it
  const x = spots.findLast(x => node.contains(x[0])) || spots.findLast(x => node.compareDocumentPosition(x[0]) & 2) || spots[0];
  return [x[1], x[2] + x[3]];
}
export function pointAt(spots, [b, i]) {
  const mine = spots.filter(x => x[1] === b && i >= x[2] && i <= x[2] + x[3]), text = mine.filter(x => x[0].nodeType === 3), x = text.find(x => x[2] < i) || text[0] || mine[0] || spots[spots.length - 1];
  if (x[0].nodeType === 3) return [x[0], Math.min(i - x[2], x[0].data.length)];
  if (!x[0].parentNode || x[0].tagName !== "BR") return [x[0], 0];
  return [x[0].parentNode, [...x[0].parentNode.childNodes].indexOf(x[0]) + (x[3] && i > x[2] ? 1 : 0)];
}

// ---------- the element itself -> lines ----------
// Measures what the browser made of it. scale: how much larger than in points it is on the screen. Returns { st, runs: [{ y, x, w, s, t, top, bottom, block, mark } or { gap, block }], blocks }
// base: { ff, fs, c } of the text. The runs are in reading order, x and y in points from the element's own corner.
// known: { map: a WeakMap that remembers what was measured before, whole(box): is this paragraph on one page? }. Whoever types has to
// take changed paragraphs out of the map. So in a long text only a few of them are measured again.
export function measure(root, base, scale = 1, known = null) {
  const o = root.getBoundingClientRect(), range = document.createRange(), runs = [], styles = [], index = new Map(), looks = new Map();
  const style = v => { const k = v.join("|"); let i = index.get(k); if (i === undefined) { index.set(k, (i = styles.length)); styles.push(v); } return i; };
  const look = el => { // of an element: its style, once
    let v = looks.get(el);
    if (v) return v;
    const c = getComputedStyle(el), how = [+c.fontWeight >= 600 && "b", c.fontStyle !== "normal" && "i"];
    let u = false, st = false, back = "";
    for (let e = el; e && e !== root.parentNode; e = e.parentNode) { const q = getComputedStyle(e), line = q.textDecorationLine; if (/underline/.test(line)) u = true; if (/line-through/.test(line)) st = true; if (!back && e !== root) back = hex(q.backgroundColor); if (e === root) break; }
    v = [named(c.fontFamily) || base.ff || FIRST, Math.round(parseFloat(c.fontSize) * 100) / 100, hex(c.color) || base.c, [...how, u && "u", st && "s"].filter(Boolean).join(""), back];
    looks.set(el, v);
    return v;
  };
  const rects = (n, a, b) => { range.setStart(n, a); range.setEnd(n, b); return range.getClientRects(); };
  const place = (n, a, b) => { // where these characters are: [left, top, right, bottom] of the ones on the first line
    const r = [...rects(n, a, b)], real = r.filter(q => q.width > 0); // Safari also reports the empty end of the line before
    let v = null;
    for (const q of real.length ? real : r) v = v && Math.abs(v[1] - q.top) < 1 ? [Math.min(v[0], q.left), v[1], Math.max(v[2], q.right), q.bottom] : v || [q.left, q.top, q.right, q.bottom];
    return v;
  };
  let block = -1;
  const put = (n, a, b, st, words) => {
    const raw = b === n.data.length && /\n$/.test(n.data) && last(n) ? n.data.slice(a, b - 1) : n.data.slice(a, b), t = raw.replace(/[ \t\n\u00a0\u200b]+$/, ""), lead = t.length - t.replace(/^[ \t\n\u00a0\u200b]+/, "").length;
    if (!t || lead === t.length) { if (raw) runs.push({ gap: raw, block }); return; }
    if (words && / /.test(t)) { // spread out to both edges: every word on its own
      let k = a;
      for (const w of raw.match(/\S+\s*|\s+/g)) { put(n, k, k + w.length, st); k += w.length; }
      return;
    }
    if (/\t/.test(t)) { let k = a; for (const w of raw.match(/[^\t]+|\t/g)) { if (w === "\t") runs.push({ gap: w, block }); else put(n, k, k + w.length, st); k += w.length; } return; }
    if (lead) runs.push({ gap: t.slice(0, lead), block });
    const p = place(n, a + lead, a + t.length);
    if (!p) return;
    runs.push({ x: (p[0] - o.left) / scale, w: (p[2] - p[0]) / scale, y: (p[1] - o.top) / scale + baseline(st), top: (p[1] - o.top) / scale, bottom: (p[3] - o.top) / scale, s: style(st), v: st, t: t.slice(lead).replace(/\u00a0/g, " ").replaceAll(HOLD, ""), block });
    if (raw.length > t.length) runs.push({ gap: raw.slice(t.length), block });
  };
  const text = (n, words) => {
    const len = n.data.length, st = look(n.parentNode);
    if (!len) return;
    const top = k => { const r = rects(n, k, k + 1), q = r[r.length - 1]; return q && (q.width || q.height) ? q.top : null; };
    const all = new Set([...rects(n, 0, len)].map(q => Math.round(q.top * 2) / 2));
    let a = 0;
    if (all.size > 1) while (a < len) { // where does this line end?
      let t0 = null, k0 = a;
      while (t0 === null && k0 < len) t0 = top(k0++);
      if (t0 === null) break;
      let lo = k0 - 1, hi = len; // the last character known to be on this line, the first one known not to be
      const last = top(len - 1);
      if (last !== null && Math.abs(last - t0) < 1) lo = len - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1, t = top(m); let v = t; for (let q = m; v === null && q > lo; ) v = top(--q); if (v === null || Math.abs(v - t0) < 1) lo = m; else hi = m; }
      put(n, a, lo + 1, st, words);
      a = lo + 1;
    }
    if (a < len) put(n, a, len, st, words);
  };
  const blocks = [], counts = [];
  let still = false;
  const shut = () => { if (still) runs.push({ gap: "\n", block }); still = false; };
  const walk = (el, depth) => {
    for (const c of el.childNodes) {
      if (c.nodeType === 3) { if (c.data) text(c, blocks[block]?.a === "justify"); continue; }
      if (c.nodeType !== 1) continue;
      if (c.tagName === "BR") { if (!last(c)) runs.push({ gap: "\n", block }); continue; }
      if (!BLOCK.test(c.tagName)) { walk(c, depth); continue; }
      const list = /^(UL|OL)$/.test(c.tagName);
      if (list) { counts.push((+c.dataset.n || 1) - 1); walk(c, depth + 1); counts.pop(); continue; }
      if (c.dataset.none || ([...c.children].some(x => BLOCK.test(x.tagName)) && c.tagName !== "LI")) { walk(c, depth); continue; }
      const q = c.getBoundingClientRect(), cs = getComputedStyle(c), st = look(c);
      shut();
      still = true;
      block = blocks.length;
      blocks.push({ a: cs.textAlign, tag: c.tagName });
      if (c.tagName === "LI") { // its mark is drawn by us: the browser does not say where it is
        const n = ++counts[counts.length - 1], own = [st[0], st[1], st[2], st[3].replace(/[us]/g, ""), ""], sign = c.parentNode.tagName === "OL" ? `${counts.length % 3 === 2 ? letter(n) : n}.` : ["•", "–", "▪"][(depth - 1) % 3], at = runs.length;
        const now = block;
        walk(c, depth);
        const f = runs.slice(at).find(r => r.t && r.block === now), lh = parseFloat(cs.lineHeight) || st[1] * 1.3, w = widthOf(sign, own), half = (q.top - o.top) / scale + lh / 2;
        const y = f ? f.y : lastLine(c, o, scale) ?? half + st[1] * 0.3, left = (q.left - o.left) / scale;
        runs.splice(at, 0, { x: left - MARK - w, w, y, top: f ? f.top : y - st[1], bottom: f ? f.bottom : y + st[1] * 0.3, s: style(own), v: own, t: sign, block: now, mark: 1 });
      } else walk(c, depth);
      shut();
    }
  };
  if (!known) walk(root, 0);
  else for (const c of root.children) {
    const q = c.getBoundingClientRect(), y = (q.top - o.top) / scale, old = known.map.get(c), whole = known.whole(y, (q.bottom - o.top) / scale);
    if (old && whole && old.whole && Math.abs(old.ht - q.height) < 0.05) { // as before, only at another height perhaps
      const n = blocks.length, d = y - old.y;
      for (const r of old.runs) runs.push(r.t ? { ...r, y: r.y + d, top: r.top + d, bottom: r.bottom + d, s: style(r.v), block: r.block + n } : { gap: r.gap, block: r.block + n });
      blocks.push(...old.blocks);
      continue;
    }
    const a = runs.length, n = blocks.length;
    walk({ childNodes: [c] }, 0);
    known.map.set(c, { y, ht: q.height, whole, runs: runs.slice(a).map(r => ({ ...r, block: r.block - n })), blocks: blocks.slice(n) });
  }
  return { st: styles, runs, blocks };
}
const letter = n => String.fromCharCode(96 + ((n - 1) % 26) + 1);
function lastLine(el, o, scale) { // the baseline of an empty list item
  const br = el.querySelector("br"), r = br?.getBoundingClientRect();
  return r?.height ? (r.top - o.top) / scale + r.height * 0.78 : null;
}
const r2 = v => Math.round(v * 100) / 100;
export const asLines = (runs, dx = 0, dy = 0) => runs.filter(r => r.t).map(r => [r2(r.y - dy), r2(r.x - dx), r2(r.w), r.s, r.t, ...(r.mark ? [1] : [])]);
export function asText(runs) { // the same as words, for searching and copying: as long as the blocks say
  let t = "";
  for (const r of runs) if (!r.mark) t += r.t ?? r.gap;
  return t.replace(/\u00a0/g, " ").replaceAll(HOLD, "");
}
export function asPlainLines(runs) { // for devices with an older version: whole lines without any format
  const out = new Map();
  for (const r of runs) if (r.t) { const k = Math.round(r.y); out.set(k, out.has(k) ? `${out.get(k)} ${r.t}` : r.t); }
  return [...out.entries()].sort((a, b) => a[0] - b[0]).map(x => x[1]);
}

// ---------- lines -> what is painted ----------
// First the areas behind the text, then letters, then lines under and through it. All in points from the corner of the object.
export function painted(o) {
  const back = [], text = [], line = [];
  o.rl.forEach(([y, x, w, i, t], n) => {
    const st = o.st[i], next = o.rl[n + 1], fs = st[1], on = f => next && Math.abs(next[0] - y) < 0.3 && next[1] > x && next[1] - x - w < fs * 1.2 && f(o.st[next[3]]) && !next[5]; // it goes on with the next word
    if (st[4]) back.push([x, y - fs * 0.98, (on(q => q[4] === st[4]) ? next[1] - x : w) + 0.2, fs * 1.28, st[4]]);
    text.push([x, y, t, st, w, o.rl[n][5]]);
    if (st[3].includes("u")) line.push([x, y + fs * 0.115, on(q => q[3].includes("u")) ? next[1] - x : w, Math.max(0.45, fs * 0.058), st[2]]);
    if (st[3].includes("s")) line.push([x, y - fs * 0.29, on(q => q[3].includes("s")) ? next[1] - x : w, Math.max(0.45, fs * 0.055), st[2]]);
  });
  return { back, text, line };
}
export function svgRich(o, g) {
  const { back, text, line } = painted(o), rect = ([x, y, width, height, fill]) => s("rect", { x, y, width, height, fill });
  g.append(...back.map(rect));
  for (const [x, y, t, st, , mark] of text) { const el = s("text", { x, y, fill: st[2], class: mark === 2 ? "foot" : null }); el.style.font = cssFont(st); el.textContent = t; g.append(el); }
  g.append(...line.map(rect));
}
export function canvasRich(ctx, o) {
  const { back, text, line } = painted(o), rect = ([x, y, w, ht, c]) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, ht); };
  back.forEach(rect);
  for (const [x, y, t, st] of text) { ctx.font = cssFont(st); ctx.fillStyle = st[2]; ctx.fillText(t, x, y); }
  line.forEach(rect);
}

// ---------- a text box ----------
// { ff, fs, c } are its font, size and colour, rt its blocks. A box without any of this is stored as it always was: t, ln, fs, c.
export const needsRich = (o, blocks) => !!((o.ff && o.ff !== FIRST) || o.lp || blocks.some(b => b.l || b.k || b.a || b.s || b.v || b.r.some(([, st]) => Object.keys(clean(st)).length)));
export const boxLine = ff => (!ff || ff === FIRST ? LINE : FACES[ff]?.lh || LINE); // the same height of a line as in boxes without formatting
export const baseOfBox = ({ ff = FIRST, fs, c, lp }) => ({ ff, fs, c, lh: lp ? lp / fs : boxLine(ff), rule: lp }); // lp: on ruled paper every line is so high, whatever stands in it
export function layoutBox(o) { // -> its lines, measured
  const ff = FACES[o.ff] ? o.ff : FIRST, base = baseOfBox({ ...o, ff }), el = h(".rich.boxed", { style: { position: "fixed", left: "-9999px", top: "0", visibility: "hidden", width: `${o.wd}px`, fontFamily: family(ff), fontSize: `${o.fs}px`, lineHeight: o.lp ? `${o.lp}px` : String(base.lh), color: o.c } });
  el.innerHTML = html(o.rt, base);
  document.body.append(el);
  const m = measure(el, base), ht = el.getBoundingClientRect().height;
  el.remove();
  return { t: asText(m.runs).trimEnd(), ln: asPlainLines(m.runs), st: m.st, rl: asLines(m.runs), ht: r2(ht) };
}
