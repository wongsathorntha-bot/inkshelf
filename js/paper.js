// Note pages: what is printed on them. Everything is in points and looks the same on the screen, on covers and in the PDF.
import { label } from "./letters.js";
import { pdfPath } from "./objects.js";
import { DYES, cover, isCover, isDeep, dyeOf } from "./cover.js";

const r2 = v => Math.round(v * 100) / 100, MM = 72 / 25.4;
// The colours of the paper. bg: the paper itself, line: ruling, soft: grids, dot: dots, edge: frames, firm: what divides a page, red: margins, text: labels
export const TONES = {
  "": { name: "White", bg: "", line: "#B9CBE8", soft: "#D5DFF0", dot: "#A9B4C6", edge: "#B9C6DC", firm: "#96A8C8", red: "#E9A3A6", text: "#7C8AA3", band: "#EEF2F9", mm: ["#F8D9DB", "#EDA9AE"] },
  y: { name: "Yellow", bg: "#FFF7D6", line: "#D3C894", soft: "#E8DEB4", dot: "#B9AD7E", edge: "#CDC08A", firm: "#B3A56B", red: "#E09C88", text: "#8F8352", band: "#F8ECBF", mm: ["#F0DDAE", "#DFBE80"] },
  d: { name: "Dark", bg: "#22262E", line: "#475060", soft: "#373E4A", dot: "#667184", edge: "#525C6D", firm: "#6B778C", red: "#83494D", text: "#95A1B5", band: "#2C323C", mm: ["#3A3236", "#5E4A50"] },
};
const PAD = { ...TONES.y, bg: "#FFF3B3", line: "#A9BEDB", red: "#E48D8D", firm: "#E48D8D" }; // a legal pad is yellow, with blue lines
export const NAMES = {
  doc: "Text page", blank: "Blank", ruled: "Ruled", lined: "Ruled with margin", narrow: "Ruled, narrow", wide: "Ruled, wide", dots5: "Dotted", dotsw: "Dotted, wide", grid5: "Grid", grid10: "Grid, 1 cm", iso: "Isometric", mm: "Millimetre (ECG)",
  cornell: "Cornell", cols2: "Two columns", cols3: "Three columns", legal: "Legal pad", todo: "Checklist", meeting: "Meeting", table: "Table",
  day: "Day", week: "Week", month: "Month", music: "Music", tab: "Guitar tab",
  box12: "2 pictures, 1 × 2", box12n: "2 pictures with text, 1 × 2", box13n: "3 pictures with text, 1 × 3", box22: "4 pictures, 2 × 2", box23: "6 pictures, 2 × 3",
  dots: "Dotted", grid: "Grid", // of the first versions: their pattern breaks off at the end of a page. Pages made with them stay as they are
  box12u: "2 pictures with text, 1 × 2",
  box12t: "2 pictures with text, 1 × 2", // until version 1.7: upright boxes for the pictures, no lines for the text. And box12n until 2.7: text also beside the pictures
};
export const NEWER = { box12t: "box12u", box12n: "box12u" }; // the page after one of these gets the new paper
export const LIKE = { dots: "dots5", grid: "grid5", ...NEWER }; // offered in their place
export const GROUPS = [
  ["To type on, like in Word", ["doc"]],
  ["Basic", ["blank", "ruled", "lined", "narrow", "wide", "dots5", "dotsw", "grid5", "grid10", "iso", "mm"]],
  ["Notes", ["cornell", "cols2", "cols3", "legal", "todo", "meeting", "table"]],
  ["Planner", ["day", "week", "month"]],
  ["Music", ["music", "tab"]],
  ["Pictures", ["box12", "box12u", "box13n", "box22", "box23"]],
];
export const isDark = pc => pc === "d" || (!!DYES[pc] && isDeep(pc)); // the colour of a cover counts too
export const toneOf = pc => TONES[pc || ""] || (DYES[pc] ? { ...TONES[isDeep(pc) ? "d" : ""], bg: dyeOf(pc) } : TONES[""]);
export const hasBoxes = tpl => !!GRID[tpl];

// ---------- pages with picture boxes ----------
const GRID = { box12: [1, 2], box12u: [1, 2], box12n: [1, 2], box13n: [1, 3], box22: [2, 2], box23: [2, 3], box12t: [1, 2], box13: [1, 3], box14: [1, 4] }; // columns and rows of an upright page. The last three are not offered any more, pages made with them stay as they are
const TEXT = 0.3; // beside a picture: this much of the width is for text
const texts = tpl => tpl === "box12n" || tpl === "box12t";
function cells(tpl, w, ht) { // [left, top, right, bottom] of each. On a wide page there are as many columns as there were rows, except with text
  const grid = GRID[tpl], [cols, rows] = !grid || ht >= w || texts(tpl) ? grid || [0, 0] : [grid[1], grid[0]], m = Math.min(28, Math.min(w, ht) * 0.05), g = m * 0.72;
  const bw = (w - 2 * m - g * (cols - 1)) / cols, bh = (ht - 2 * m - g * (rows - 1)) / rows;
  return Array.from({ length: cols * rows }, (_, i) => { const x = m + (i % cols) * (bw + g), y = m + Math.floor(i / cols) * (bh + g); return [x, y, x + bw, y + bh, g]; });
}
// Two pictures with text: each has the shape of the boxes without text (on an upright page), only smaller. So there is room for text beside it and also under it.
// Everything is a whole number of lines high, and a line a whole number of points: so the lines go on evenly, and typed text can stand on them in every browser.
function noted(w, ht) {
  const m = Math.min(28, Math.min(w, ht) * 0.05), g0 = m * 0.72, all = ht - 2 * m, wide = w - 2 * m, cell = (all - g0) / 2;
  const high = (wide * (1 - TEXT) - g0 / 2) / Math.min(Math.max(wide / cell, 4 / 3), 1.6), under = cell - high - g0 > 50, gaps = under ? 3 : 1;
  const [step, rows, g] = [20, 18, 22].map(st => { const n = Math.floor((all - gaps * 10) / 2 / st); return [st, n, (all - 2 * n * st) / gaps]; }).reduce((a, b) => (Math.abs(b[2] - g0) + 2 < Math.abs(a[2] - g0) ? b : a)); // 20 points are 7 mm
  const top = under ? Math.round(high / step) : rows, x = m + wide * (1 - TEXT), r = w - m;
  return { step, all: [0, 1].map(i => { const y = m + i * (rows * step + (under ? 2 : 1) * g), z = y + top * step; return { box: [m, y, x - g / 2, z], side: [x + g / 2, y, r, z], low: under && [m, z + g, r, z + g + (rows - top) * step] }; }) };
}
// Three wide pictures below each other, with text only beside them: from 4:3 to 16:9, and what is not needed for them goes to the text
function noted3(w, ht) {
  const m = Math.min(28, Math.min(w, ht) * 0.05), g0 = m * 0.72, all = ht - 2 * m, wide = w - 2 * m, most = wide * (1 - TEXT) - g0 / 2;
  const [step, rows] = [20, 18, 22].map(st => { const n = Math.max(4, Math.min(Math.floor((all - 20) / 3 / st), Math.round(most * 0.75 / st))); return [st, n, (all - 3 * n * st) / 2]; }).reduce((a, b) => (Math.abs(b[2] - g0) + 2 < Math.abs(a[2] - g0) ? b : a));
  const high = rows * step, g = (all - 3 * high) / 2, x = m + Math.min(most, high * 16 / 9), r = w - m;
  return { step, all: [0, 1, 2].map(i => { const y = m + i * (high + g); return { box: [m, y, x, y + high], side: [x + g0, y, r, y + high] }; }) };
}
// Two pictures as wide as the page, with lined text only below each of them. On a wide page they are side by side
function noted2(w, ht) {
  const m = Math.min(28, Math.min(w, ht) * 0.05), g = m * 0.72, gap = 6, flat = w > ht, wide = flat ? (w - 2 * m - g) / 2 : w - 2 * m, high = flat ? ht - 2 * m : (ht - 2 * m - g) / 2, step = 18;
  let n = Math.max(3, Math.floor((high - gap - wide * 0.75) / step)); // as many lines as fit below a picture of 4:3, else as few as leave room for one of 16:9
  if (n === 3 && wide / (high - gap - 4 * step) < 1.85) n = 4;
  return { step, all: [0, 1].map(i => { const x = m + (flat ? i * (wide + g) : 0), y = m + (flat ? 0 : i * (high + g)), z = y + high - n * step; return { box: [x, y, x + wide, z - gap], low: [x, z, x + wide, y + high] }; }) };
}
const LINED = { box12u: noted2, box12n: noted, box13n: noted3 };
export const whole = tpl => tpl === "box13n" || tpl === "box12u"; // pictures are put in there as they are, with nothing cut off
const parts = (tpl, w, ht) => (LINED[tpl] ? LINED[tpl](w, ht).all : cells(tpl, w, ht).map(([a, b, c, d, g]) => { if (!texts(tpl)) return { box: [a, b, c, d] }; const x = a + (c - a) * (1 - TEXT); return { box: [a, b, x - g / 2, d], side: [x + g / 2, b, c, d] }; }));
export const boxes = (tpl, w, ht) => parts(tpl, w, ht).map(p => p.box.map(r2)); // for the pictures
export const notes = (tpl, w, ht) => { const all = parts(tpl, w, ht); return [...all.map(p => p.side), ...all.map(p => p.low)].filter(Boolean).map(r => r.map(r2)); }; // for text: first the places beside the pictures, then those under them
export const ruled = (tpl, w, ht) => (LINED[tpl] ? LINED[tpl](w, ht).step : 0); // how far apart the lines are there. The last one is the lower edge of the place

// ---------- drawing ----------
// Lists what is printed: { path, color, width, dash } is a line (dash: dots at this distance), { path, fill } an area or letters
export function paper(tpl, w, ht, pc = "") {
  if (isCover(tpl)) return cover(tpl, w, ht, pc).map(l => ({ ...l, path: l.path.map(r2), ...(l.color && { width: r2(l.width) }) }));
  const T = tpl === "legal" && pc !== "d" ? PAD : TONES[pc] || TONES[""], out = [], words = [], M = 36;
  const add = (path, color, width, dash) => { if (path.length) out.push({ path: path.map(r2), color, width, ...(dash && { dash }) }); };
  const area = ([a, b, c, d], fill) => out.push({ path: [0, a, b, 1, c, b, 1, c, d, 1, a, d, 4].map(r2), fill });
  const row = (y, a = 0, b = w) => [0, a, y, 1, b, y], col = (x, a = 0, b = ht) => [0, x, a, 1, x, b], frame = (a, b, c, d) => [0, a, b, 1, c, b, 1, c, d, 1, a, d, 4];
  const rows = (from, to, step, a, b) => { const p = []; for (let y = from; y < to; y += step) p.push(...row(y, a, b)); return p; };
  const say = (text, x, y, size = 8.5, at) => words.push(...label(text, x, y, size, at));
  const dots = (x0, y0, x1, y1, st) => { const p = []; for (let y = y0; y < y1; y += st) p.push(...row(y, x0, x1)); return p; };
  // Patterns that go on from page to page in one long sheet: a whole number of steps on every page, half a step before the first and after the last line
  const even = (all, step) => all / Math.max(1, Math.round(all / step)), run = step => { const st = even(ht, step); return rows(st / 2, ht, st); };
  const check = (x, y, s = 11) => frame(x, y - s, x + s, y);
  if (T.bg) area([0, 0, w, ht], T.bg);
  switch (GRID[tpl] ? "boxes" : tpl) {
    case "boxes": {
      const text = notes(tpl, w, ht), st = ruled(tpl, w, ht);
      if (st) add(text.flatMap(r => rows(r[1] + st, r[3] - 1, st, r[0] + 6, r[2] - 6)), T.line, 0.55);
      add([...boxes(tpl, w, ht), ...text].flatMap(r => frame(...r)), T.edge, 0.8);
      break;
    }
    case "lined": add(rows(72, ht - 30, 22.7), T.line, 0.6); add(col(56), T.red, 0.7); break;
    case "ruled": add(run(8 * MM), T.line, 0.6); break;
    case "narrow": add(run(6 * MM), T.line, 0.55); break;
    case "wide": add(run(10 * MM), T.line, 0.65); break;
    case "legal": add(rows(84, ht - 26, 8.7 * MM), T.line, 0.6); add([...col(84), ...col(88)], T.red, 0.8); break;
    case "grid": {
      const st = 14.17, g = [];
      for (let x = st; x < w; x += st) g.push(...col(x));
      add([...g, ...rows(st, ht, st)], T.soft, 0.4);
      break;
    }
    case "grid5": case "grid10": {
      const step = (tpl === "grid5" ? 5 : 10) * MM, sx = even(w, step), g = [];
      for (let x = sx / 2; x < w; x += sx) g.push(...col(x));
      add([...g, ...run(step)], T.soft, tpl === "grid5" ? 0.4 : 0.6);
      break;
    }
    case "mm": { // 1 mm and 5 mm, as on ECG paper
      const fine = [], bold = [];
      for (let i = 1; i * MM < w; i++) (i % 5 ? fine : bold).push(...col(i * MM));
      for (let i = 1; i * MM < ht; i++) (i % 5 ? fine : bold).push(...row(i * MM));
      add(fine, T.mm[0], 0.25);
      add(bold, T.mm[1], 0.55);
      break;
    }
    case "dots": add(dots(14.17, 14.17, w - 7, ht, 14.17), T.dot, 1.1, 14.17); break;
    case "dots5": case "dotsw": {
      const step = (tpl === "dots5" ? 5 : 7.5) * MM, sx = even(w, step), sy = even(ht, step);
      add(rows(sy / 2, ht, sy, sx / 2, w - sx / 2 + 0.1), T.dot, tpl === "dots5" ? 1.1 : 1.25, sx);
      break;
    }
    case "iso": {
      const st = even(ht, 6 * MM), k = Math.tan(Math.PI / 6), g = [], line = (y0, s) => { // y = y0 + s * k * x, cut off at the edges
        let a = 0, b = w;
        const at = y => (y - y0) / (s * k), t = [at(0), at(ht)].sort((p, q) => p - q);
        a = Math.max(a, t[0]); b = Math.min(b, t[1]);
        if (b - a > 1) g.push(0, a, y0 + s * k * a, 1, b, y0 + s * k * b);
      };
      for (let y = -Math.ceil(w * k / st) * st; y < ht; y += st) line(y, 1);
      for (let y = st; y < ht + w * k; y += st) line(y, -1);
      for (let x = st * Math.cos(Math.PI / 6); x < w; x += st * Math.cos(Math.PI / 6)) g.push(...col(x));
      add(g, T.soft, 0.45);
      break;
    }
    case "cols2": case "cols3": {
      const n = tpl === "cols2" ? 2 : 3, p = [], g = 9, bw = (w - 2 * M) / n;
      for (let i = 0; i < n; i++) p.push(...rows(64, ht - 28, 8 * MM, M + i * bw + (i ? g : 0), M + (i + 1) * bw - (i < n - 1 ? g : 0)));
      add(p, T.line, 0.6);
      add(Array.from({ length: n - 1 }, (_, i) => col(M + (i + 1) * bw, 42, ht - 28)).flat(), T.firm, 0.8);
      break;
    }
    case "cornell": {
      const top = 70, x = Math.round(w * 0.3), low = Math.round(ht * 0.8), st = 8 * MM;
      add([...rows(top + st + 14, low - 4, st, x + 10, w - M / 2), ...rows(low + st + 14, ht - 20, st, M / 2, w - M / 2)], T.line, 0.55);
      add([...row(top), ...row(low), ...col(x, top, low)], T.firm, 1);
      say("Topic", M / 2, 26); say("Date", w - 150, 26); say("Cues", M / 2, top + 16); say("Notes", x + 10, top + 16); say("Summary", M / 2, low + 16);
      break;
    }
    case "todo": {
      const p = [], q = [];
      for (let y = 104; y < ht - 26; y += 10 * MM) { p.push(...row(y + 3, M + 22, w - M)); q.push(...check(M, y)); }
      add(p, T.line, 0.6);
      add([...q, ...row(66, M, w - M)], T.firm, 0.9);
      break;
    }
    case "meeting": {
      const low = Math.round(ht * 0.72), st = 8 * MM, p = [], q = [], mid = w * 0.6;
      add(rows(172, low - 14, st, M, w - M), T.line, 0.6);
      for (let y = low + 48; y < ht - 22; y += st + 2) { p.push(...row(y + 3, M + 20, w - M)); q.push(...check(M, y, 10)); }
      add(p, T.line, 0.6);
      add([...q, ...row(64, M, mid), ...row(64, mid + 20, w - M), ...row(106, M, w - M), ...row(low, M, w - M)], T.firm, 0.9);
      say("Topic", M, 34); say("Date", mid + 20, 34); say("People", M, 80); say("Notes", M, 138, 10); say("To do", M, low + 20, 10);
      break;
    }
    case "table": {
      const top = 60, st = 8 * MM, cut = [0.11, 0.55, 0.7, 0.85], low = top + Math.floor((ht - top - 28) / st) * st, x = f => M / 2 + (w - M) * f;
      area([x(0), top, x(1), top + st], T.band);
      add([...rows(top + 2 * st, low - 1, st, x(0), x(1)), ...cut.flatMap(f => col(x(f), top, low))], T.line, 0.6);
      add([...frame(x(0), top, x(1), low), ...row(top + st, x(0), x(1))], T.firm, 0.9);
      break;
    }
    case "day": {
      const top = 78, low = ht - 28, mid = Math.round(w * 0.54), n = 17, st = (low - top) / n, p = [], q = [], z = Math.min(st, 9 * MM);
      for (let i = 0; i < n; i++) { const y = top + i * st; p.push(...row(y + st, M + 26, mid - 14)); say(`${i + 6}:00`, M + 20, y + st - 3, 7.5, "end"); }
      const list = (y, k) => { for (let i = 0; i < k; i++) { p.push(...row(y + i * z + 3, mid + 20, w - M)); q.push(...check(mid + 1, y + i * z, 9.5)); } return y + k * z; };
      let y = list(top + 36, 3);
      const todo = y + 16;
      y = list(todo + 24, Math.max(3, Math.floor((low - top) * 0.42 / z)));
      const free = y + 16;
      add(p, T.line, 0.6);
      if (free + 40 < low) add(dots(mid + 7, free + 22, w - M, low + 1, 14.17), T.dot, 1.1, 14.17);
      add([...q, ...row(56, M, mid - 14), ...col(mid - 7, top, low)], T.firm, 0.9);
      say("Date", M, 34); say("Priorities", mid, top + 12, 10); say("To do", mid, todo, 10); if (free + 40 < low) say("Notes", mid, free, 10);
      ["M", "T", "W", "T", "F", "S", "S"].forEach((c, i) => say(c, w - M - 6 - (6 - i) * 20, 52, 9.5, "middle"));
      break;
    }
    case "week": {
      const [nx, ny] = ht >= w ? [2, 4] : [4, 2], top = 66, g = 10, bw = (w - 2 * M + 0 - g * (nx - 1)) / nx, bh = (ht - top - 28 - g * (ny - 1)) / ny, p = [], q = [];
      ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "Notes"].forEach((d, i) => { const x = M + (i % nx) * (bw + g), y = top + Math.floor(i / nx) * (bh + g); q.push(...frame(x, y, x + bw, y + bh)); p.push(...row(y + 22, x, x + bw)); say(d, x + 8, y + 15, 9); });
      add(p, T.line, 0.7);
      add(q, T.edge, 0.9);
      add(row(48, M, w - M), T.firm, 0.9);
      say("Week", M, 32, 10);
      break;
    }
    case "month": {
      const top = 92, low = ht >= w ? Math.round(ht * 0.68) : ht - 26, bw = (w - M) / 7, bh = (low - top) / 6, x = i => M / 2 + i * bw, p = [];
      ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].forEach((d, i) => say(d, x(i) + bw / 2, top - 8, 9, "middle"));
      for (let i = 1; i < 7; i++) p.push(...col(x(i), top, low));
      add([...p, ...rows(top + bh, low - 1, bh, x(0), x(7))], T.line, 0.7);
      add([...frame(x(0), top, x(7), low), ...row(56, M / 2, w - M / 2)], T.firm, 0.9);
      say("Month", M / 2, 34, 10);
      if (ht >= w) { say("Notes", M / 2, low + 24, 10); add(rows(low + 24 + 8 * MM, ht - 20, 8 * MM, M / 2, w - M / 2), T.line, 0.6); }
      break;
    }
    case "music": case "tab": {
      const n = tpl === "music" ? 5 : 6, s = tpl === "music" ? 6.6 : 8.6, high = (n - 1) * s, st = high + (tpl === "music" ? 46 : 44), p = [];
      for (let y = 74; y + high < ht - 30; y += st) { for (let i = 0; i < n; i++) p.push(...row(y + i * s, M, w - M)); p.push(...col(M, y, y + high), ...col(w - M, y, y + high)); }
      add(p, T.firm, 0.6);
      break;
    }
  }
  if (words.length) out.push({ path: words, fill: T.text });
  return out;
}
// The same for the content of a PDF page
const rgb = c => [1, 3, 5].map(i => Math.round(parseInt(c.slice(i, i + 2), 16) / 255 * 1000) / 1000).join(" ");
export const paperPdf = (tpl, w, ht, pc) => paper(tpl, w, ht, pc).map(l => { const d = pdfPath(l.path, (x, y) => [x, ht - y]); return l.fill ? `q ${rgb(l.fill)} rg\n${d}f Q\n` : `q ${rgb(l.color)} RG ${l.width} w ${l.dash ? `1 J [0 ${r2(l.dash)}] 0 d ` : l.round ? "1 J 1 j " : ""}\n${d}S Q\n`; }).join("");
