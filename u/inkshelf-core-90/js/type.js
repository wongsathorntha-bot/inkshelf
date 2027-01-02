// The fonts for typed text: how they are called, when they are there, and where a line of text stands.
import { h } from "./util.js";
import { FACES } from "./typefaces.js";

export { FACES };
export const FIRST = "sarabun"; // the font of everything typed, unless another one is chosen
export const family = ff => { const f = FACES[ff] || FACES[FIRST]; return `"Ink ${f.name}", ${f.last}`; };
export const named = css => { const m = /Ink ([^",']+)/.exec(css || ""); return m ? Object.keys(FACES).find(k => FACES[k].name === m[1].trim()) : undefined; }; // the other way round
export const cssFont = ([ff, fs, , how = ""], k = 1) => `${how.includes("i") ? "italic " : ""}${how.includes("b") ? 700 : 400} ${fs * k}px ${family(ff)}`;

// Resolves when these styles can be measured and drawn. A style: [font, size, colour, "bius", highlight]
export const ready = styles => Promise.all([...new Set(styles.map(s => cssFont([s[0], 12, "", (s[3] || "").replace(/[us]/g, "")])))].map(f => document.fonts.load(f, "Aก≤").catch(() => {})));

// How far below the top of its box a text has its baseline, as this browser does it (it rounds). Asked once for each font and size.
// lh: below the top of a line that is so high instead
const tops = new Map();
let probe = null;
export function baseline(st, lh) {
  const f = cssFont(st), key = lh ? `${f}/${lh}` : f;
  let v = tops.get(key);
  if (v !== undefined) return v;
  if (!probe?.isConnected) document.body.append((probe ||= h("div", { "aria-hidden": "true", style: { position: "fixed", left: "-999px", top: "0", visibility: "hidden", whiteSpace: "pre", textRendering: "geometricPrecision" } }, h("span", "x"), h("i", { style: { display: "inline-block", width: "1px", height: "0" } }))));
  probe.style.font = f;
  probe.style.lineHeight = lh ? `${lh}px` : "";
  const r = document.createRange();
  r.selectNodeContents(probe.firstChild.firstChild);
  v = probe.lastChild.getBoundingClientRect().bottom - (lh ? probe : r).getBoundingClientRect().top;
  if (document.fonts.check(f, "x")) tops.set(key, v);
  return v;
}
let ctx = null;
export function widthOf(text, st) { ctx ||= document.createElement("canvas").getContext("2d"); ctx.font = cssFont(st, 8); return ctx.measureText(text).width / 8; }
