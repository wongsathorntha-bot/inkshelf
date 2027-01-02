// Changing formatted text: nothing here knows about the screen. Blocks as in rich.js. A place in them is [block, character].
// Nothing is changed in place: every function gives new blocks and leaves the old ones alone.
export const HOLD = "\u200b"; // stands where nothing is typed yet, but something was chosen for what will be typed (bold, a font)

const keys = o => Object.keys(o).filter(k => o[k] !== undefined), LINE = ["k", "a", "l", "v", "n", "s", "pb", "b", "i", "u", "c", "h", "ff", "fs"];
export const same = (a, b) => { const x = keys(a); return x.length === keys(b).length && x.every(k => a[k] === b[k]); };
export const clean = o => { const n = {}; for (const k of [...LINE, ...keys(o)]) if (o[k] !== undefined) n[k] = o[k]; return n; }; // always in the same order: then the same things are the same text too
export const sizeOf = b => b.r.reduce((n, r) => n + r[0].length, 0);
export const order = (a, b) => a[0] - b[0] || a[1] - b[1];
export const endOf = blocks => [blocks.length - 1, sizeOf(blocks[blocks.length - 1])];
export const textOf = b => b.r.map(r => r[0]).join("");
export const plain = blocks => blocks.map(textOf).join("\n");
export const fromPlain = t => t.replace(/\r\n?/g, "\n").split("\n").map(x => ({ r: x ? [[x, {}]] : [] }));
export const isHead = b => /^h[1-4]$/.test(b?.k || "");
export const boldIn = (b, st) => (st.b === undefined ? isHead(b) : !!st.b); // headings are bold by themselves

export function join(runs) { // neighbours that look the same become one
  const out = [];
  for (const [t, st] of runs) {
    if (!t) continue;
    const last = out[out.length - 1];
    if (last && same(last[1], st)) last[0] += t; else out.push([t, clean(st)]);
  }
  return out;
}
export function cut(runs, from, to = Infinity) { // the part between two characters
  const out = [];
  let at = 0;
  for (const [t, st] of runs) { const a = Math.max(0, from - at), b = Math.min(t.length, to - at); if (b > a) out.push([t.slice(a, b), st]); at += t.length; }
  return out;
}
const props = ({ r, ...p }) => p;

// The style of what would be typed at this place: as the letter before it, at the start of a block as the one after it
export function styleAt(blocks, [b, i]) {
  let at = 0, last = null;
  for (const [t, st] of blocks[b]?.r || []) { if (i > at || last === null) last = st; at += t.length; if (at >= i) break; }
  return last || {};
}
// Calls fn(style, block) for everything between two places
export function stylesIn(blocks, from, to) {
  const out = [];
  for (let b = from[0]; b <= to[0]; b++) for (const r of cut(blocks[b].r, b === from[0] ? from[1] : 0, b === to[0] ? to[1] : Infinity)) out.push([r[1], blocks[b], r[0]]);
  return out;
}
export function restyle(blocks, from, to, change) { // change(style, block) -> the new style
  return blocks.map((bl, b) => {
    if (b < from[0] || b > to[0]) return bl;
    const x = b === from[0] ? from[1] : 0, y = b === to[0] ? to[1] : Infinity;
    if (y <= x) return bl;
    return { ...bl, r: join([...cut(bl.r, 0, x), ...cut(bl.r, x, y).map(([t, st]) => [t, change({ ...st }, bl)]), ...cut(bl.r, y)]) };
  });
}
export const reblock = (blocks, a, b, change) => blocks.map((bl, i) => (i < a || i > b ? bl : clean({ ...change({ ...bl }, i) }))); // whole paragraphs a to b

export function take(blocks, from, to) { // the part between two places
  return blocks.slice(from[0], to[0] + 1).map((b, k) => { const n = from[0] + k, r = cut(b.r, n === from[0] ? from[1] : 0, n === to[0] ? to[1] : Infinity); return k || !from[1] ? { ...b, r } : { ...props(from[0] === to[0] ? {} : b), pb: undefined, r }; }).map(clean);
}
export function erase(blocks, from, to) { // -> what is left. The place is then `from`
  if (order(from, to) >= 0) return blocks;
  const a = blocks[from[0]], z = blocks[to[0]], keep = from[0] !== to[0] && !from[1] && to[1] < sizeOf(z) ? z : a; // a paragraph that lost its whole beginning looks like the one that remains
  return [...blocks.slice(0, from[0]), clean({ ...props(keep), pb: a.pb, r: join([...cut(a.r, 0, from[1]), ...cut(z.r, to[1])]) }), ...blocks.slice(to[0] + 1)];
}
export function insert(blocks, at, more) { // -> { blocks, at: where the inserted part ends }
  if (!more.length) return { blocks, at };
  const [b, i] = at, t = blocks[b], head = cut(t.r, 0, i), tail = cut(t.r, i), first = more[0], last = more[more.length - 1], bare = !sizeOf(t) && !t.l; // an empty line takes the looks of what comes
  if (more.length === 1) { const n = { ...props(bare ? { ...first, pb: t.pb } : t), r: join([...head, ...first.r, ...tail]) }; return { blocks: [...blocks.slice(0, b), clean(n), ...blocks.slice(b + 1)], at: [b, i + sizeOf(first)] }; }
  const one = clean({ ...props(bare || !i ? { ...first, pb: t.pb } : t), r: join([...head, ...first.r]) }), end = clean({ ...props(tail.length && !sizeOf(last) ? { ...t, pb: undefined } : last), r: join([...last.r, ...tail]) });
  return { blocks: [...blocks.slice(0, b), one, ...more.slice(1, -1), end, ...blocks.slice(b + 1)], at: [b + more.length - 1, sizeOf(last)] };
}
// The Enter key. An empty item ends its list, and after a heading comes normal text
export function split(blocks, [b, i]) {
  const t = blocks[b], n = sizeOf(t), put = (...x) => [...blocks.slice(0, b), ...x.map(clean), ...blocks.slice(b + 1)];
  if (t.l && !textOf(t).replaceAll(HOLD, "")) return { blocks: put(t.v ? { ...t, v: t.v > 1 ? t.v - 1 : undefined, r: [] } : { ...props(t), l: undefined, v: undefined, r: [] }), at: [b, 0] };
  const head = join(cut(t.r, 0, i)), tail = join(cut(t.r, i)), next = { ...props(t), pb: undefined, n: undefined, r: tail };
  if (isHead(t) && i >= n) next.k = undefined;
  if (!tail.length) { const st = head.length ? styleAt(blocks, [b, i]) : {}; if (!isHead(t) && keys(st).length) next.r = [[HOLD, st]]; } // go on in the same way
  return { blocks: put({ ...t, r: head }, next), at: [b + 1, next.r[0]?.[0] === HOLD ? 1 : 0] };
}
// The backspace key at the start of a paragraph: first its bullet, indent or page break goes, then it joins the one before it
export function back(blocks, b) {
  const t = blocks[b];
  if (t.pb) return { blocks: reblock(blocks, b, b, x => ({ ...x, pb: undefined })), at: [b, 0] };
  if (t.l || t.v) return { blocks: reblock(blocks, b, b, x => (x.l ? { ...x, l: undefined, v: undefined } : { ...x, v: x.v > 1 ? x.v - 1 : undefined })), at: [b, 0] };
  if (!b) return isHead(t) || t.a ? { blocks: reblock(blocks, 0, 0, x => ({ ...x, k: undefined, a: undefined })), at: [0, 0] } : null;
  const at = [b - 1, sizeOf(blocks[b - 1])];
  return { blocks: erase(blocks, at, [b, 0]), at };
}
export const tidy = blocks => blocks.map(b => ({ ...clean(b), r: join(b.r.map(([t, st]) => [t.replaceAll(HOLD, ""), st])) })); // as it is stored

// Two devices changed the same text at the same time. Nothing that somebody typed may be lost: what is in both comes once, and where
// they differ, both versions follow each other. The same two texts give the same result on every device.
export function mergeBlocks(a, b) {
  const A = a.map(x => JSON.stringify(x)), B = b.map(x => JSON.stringify(x)), n = A.length, m = B.length;
  let lo = 0, hi = 0;
  while (lo < n && lo < m && A[lo] === B[lo]) lo++;
  while (hi < n - lo && hi < m - lo && A[n - 1 - hi] === B[m - 1 - hi]) hi++;
  const p = n - lo - hi, q = m - lo - hi, out = [...b.slice(0, lo)];
  if (p * q > 4e6) out.push(...a.slice(lo, n - hi), ...b.slice(lo, m - hi));
  else {
    const L = Array.from({ length: p + 1 }, () => new Uint16Array(q + 1)); // the longest part they have in common
    for (let i = p - 1; i >= 0; i--) for (let j = q - 1; j >= 0; j--) L[i][j] = A[lo + i] === B[lo + j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0, j = 0;
    while (i < p || j < q) {
      if (i < p && j < q && A[lo + i] === B[lo + j]) { out.push(b[lo + j]); i++; j++; }
      else { // a place where they differ: one version after the other, but not the same words twice
        const x = [], y = [];
        while (i < p || j < q) { if (i < p && j < q && A[lo + i] === B[lo + j]) break; if (j >= q || (i < p && L[i + 1][j] >= L[i][j + 1])) x.push(a[lo + i++]); else y.push(b[lo + j++]); }
        if (x.length === y.length) x.forEach((o, k) => { const s = textOf(o), t = textOf(y[k]); if (t.startsWith(s) || !s.trim()) out.push(y[k]); else if (s.startsWith(t) || !t.trim()) out.push(o); else out.push(o, y[k]); });
        else out.push(...x, ...y);
      }
    }
  }
  return [...out, ...b.slice(m - hi)];
}
