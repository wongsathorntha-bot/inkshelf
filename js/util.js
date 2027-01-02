// Small helpers shared by every module.
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const sleep = ms => new Promise(r => setTimeout(r, ms));
// Works through a list with at most n at a time. The first error ends it.
export async function pool(list, n, work) {
  const left = [...list];
  await Promise.all(Array.from({ length: Math.min(n, left.length) }, async () => { while (left.length) try { await work(left.shift()); } catch (e) { left.length = 0; throw e; } }));
}
export const uid = (n = 10) => {
  const a = crypto.getRandomValues(new Uint8Array(n));
  let s = "";
  for (const b of a) s += "abcdefghijkmnpqrstuvwxyz23456789"[b & 31];
  return s;
};
export const idle = () => new Promise(r => (self.requestIdleCallback ? requestIdleCallback(r, { timeout: 400 }) : setTimeout(r, 24)));
export const nextFrame = () => new Promise(r => requestAnimationFrame(r));

export function debounce(fn, ms) {
  let t = 0;
  const f = (...a) => { clearTimeout(t); t = setTimeout(() => { t = 0; fn(...a); }, ms); };
  f.cancel = () => { clearTimeout(t); t = 0; };
  f.pending = () => t !== 0;
  f.flush = (...a) => { if (t) { clearTimeout(t); t = 0; fn(...a); } };
  return f;
}

export class Emitter {
  #m = new Map();
  on(type, fn) {
    if (!this.#m.has(type)) this.#m.set(type, new Set());
    this.#m.get(type).add(fn);
    return () => this.#m.get(type)?.delete(fn);
  }
  emit(type, data) {
    for (const fn of [...(this.#m.get(type) || [])]) {
      try { fn(data); } catch (e) { console.error(type, e); }
    }
  }
}

// DOM builder: h("button.primary#go", {onclick, title}, "Go", child)
export function h(spec, props, ...kids) {
  const [, tag, rest] = /^([a-z0-9-]*)(.*)$/i.exec(spec);
  const el = document.createElement(tag || "div");
  for (const [, t, name] of rest.matchAll(/([.#])([\w-]+)/g)) t === "." ? el.classList.add(name) : (el.id = name);
  if (props && (typeof props !== "object" || props instanceof Node || Array.isArray(props))) { kids.unshift(props); props = null; }
  for (const k in props || {}) {
    const v = props[k];
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") for (const s in v) s.startsWith("--") ? el.style.setProperty(s, v[s]) : (el.style[s] = v[s]);
    else if (k === "html") el.innerHTML = v; // only ever called with our own icon markup
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k in el && k !== "list" && k !== "form" && !k.startsWith("aria")) el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat(9).filter(x => x !== null && x !== undefined && x !== false));
  return el;
}
// Replaces everything inside an element; leaves out null, false and ""
export const fill = (el, ...kids) => { el.replaceChildren(...kids.flat(9).filter(x => x !== null && x !== undefined && x !== false && x !== "")); return el; };
const SVGNS = "http://www.w3.org/2000/svg";
export function s(tag, attrs) {
  const el = document.createElementNS(SVGNS, tag);
  for (const k in attrs || {}) if (attrs[k] !== undefined && attrs[k] !== null) el.setAttribute(k, attrs[k]);
  return el;
}

export const fmtBytes = n => !n ? "" : n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : n < 1e9 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB` : `${(n / 1e9).toFixed(1)} GB`;
export function fmtAgo(t) {
  if (!t) return "never";
  const d = (Date.now() - t) / 1000;
  if (d < 45) return "just now";
  if (d < 3600) return `${Math.round(d / 60)} min ago`;
  if (d < 86400) return `${Math.round(d / 3600)} h ago`;
  if (d < 86400 * 7) return `${Math.round(d / 86400)} d ago`;
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

// gzip / deflate with the browser's own streams
const pipe = async (blob, stream) => new Uint8Array(await new Response(blob.stream().pipeThrough(stream)).arrayBuffer());
export const deflate = u8 => pipe(new Blob([u8]), new CompressionStream("deflate"));
export const inflate = u8 => pipe(new Blob([u8]), new DecompressionStream("deflate"));
export const gzJSON = obj => pipe(new Blob([JSON.stringify(obj)]), new CompressionStream("gzip"));
export async function ungzJSON(u8) {
  if (u8[0] === 0x1f && u8[1] === 0x8b) u8 = await pipe(new Blob([u8]), new DecompressionStream("gzip"));
  return JSON.parse(new TextDecoder().decode(u8));
}
export function b64encode(u8) {
  let out = "";
  for (let i = 0; i < u8.length; i += 0x8000 - (0x8000 % 3)) out += btoa(String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000 - (0x8000 % 3))));
  return out;
}
export function b64decode(str) {
  const bin = atob(str);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
export function dataBlob(url) {
  const m = /^data:([\w/+.-]+);base64,(.*)$/s.exec(url || "");
  return m && new Blob([b64decode(m[2])], { type: m[1] });
}
export const toDataUrl = async blob => `data:${blob.type};base64,${b64encode(new Uint8Array(await blob.arrayBuffer()))}`;
// Fast 53-bit string hash (cyrb53), for fingerprints, not for security
export function hash(str, seed = 0) {
  let a = 0xdeadbeef ^ seed, b = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

export const PREVIEW = !!self.INKSHELF_CONFIG?.preview; // a copy to try the app without Google Drive
export const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export const isWebKit = /AppleWebKit/.test(navigator.userAgent) && !/Chrom(e|ium)\//.test(navigator.userAgent); // Safari, and every browser on iPhone and iPad
// When somebody writes, and when that was the last time: work that can wait does so
export const ink = { down: false, at: -1e9, until: 0, rests: (ms = 1200) => !ink.down && performance.now() - ink.at > ms && performance.now() >= ink.until, calm(ms = 450) { ink.until = Math.max(ink.until, performance.now() + ms); }, async pause(most = 15000) { const t = performance.now(); while (!ink.rests(500) && !document.hidden && performance.now() - t < most) await new Promise(r => setTimeout(r, 200)); } };
export const meter = { on: null }; // measures the pen, for whoever works on it: see inkmeter.js
let beat = 16.7; // milliseconds between the pictures we actually get, not the rate a screen claims
export function noteBeat(dt) { if (dt > 4 && dt < 40) beat = beat * 0.82 + dt * 0.18; }
export const frameBeat = () => beat;
export const frameGap = () => Math.round(Math.min(12, Math.max(6, beat * 0.55))); // how soon the next stroke may be drawn
export const paintSlice = () => Math.round(Math.min(12, Math.max(4, beat * 0.5))); // how long one piece of a page may draw
// The same as gzJSON(json) for the notes of a PDF, { v, objs: [...] }, in small steps: thousands of lines at once would stop the pen for a moment
export async function gzInk({ objs, ...rest }) {
  const parts = [`${JSON.stringify(rest).slice(0, -1)},"objs":[`];
  for (let i = 0, t = performance.now(); i < objs.length; i += 60) {
    parts.push((i ? "," : "") + objs.slice(i, i + 60).map(o => JSON.stringify(o)).join());
    if (performance.now() - t > 5) { await new Promise(r => setTimeout(r, 0)); if (ink.down) await ink.pause(4000); t = performance.now(); }
  }
  parts.push("]}");
  return pipe(new Blob(parts), new CompressionStream("gzip"));
}
export const isTouch = matchMedia("(pointer: coarse)").matches || navigator.maxTouchPoints > 1;
// Safari paints the page at 60 Hz even on a 120 Hz iPhone Pro or iPad Pro. A tiny moving layer is enough for the screen to run at its full rate, and only while the pencil or a pinch needs it.
let hzWant = false, hzOff = 0, hzTick = 0, hzLast = 0;
const hzSample = t => { if (!hzWant) { hzTick = 0; hzLast = 0; return; } if (hzLast) noteBeat(t - hzLast); hzLast = t; hzTick = requestAnimationFrame(hzSample); };
export function fastScreen(on) {
  if (!isIOS || !isWebKit || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  if (on) { clearTimeout(hzOff); hzWant = true; document.documentElement.classList.add("hz"); if (!hzTick) hzTick = requestAnimationFrame(hzSample); return; }
  if (!hzWant) return;
  clearTimeout(hzOff);
  hzOff = setTimeout(() => { hzWant = false; cancelAnimationFrame(hzTick); hzTick = 0; hzLast = 0; document.documentElement.classList.remove("hz"); }, 500);
}
export const isTablet = matchMedia("(pointer: coarse)").matches; // or a phone: fingers are what it is made for, unlike a computer whose screen can be touched too
export const isPhone = isTablet && Math.min(screen.width, screen.height) < 600;
export const canPair = () => innerWidth >= 700 && !isPhone; // two PDFs side by side need room: more than a phone has, also when it is held sideways
export const inApp = /\bLine\/|FBAN|FBAV|Instagram|MicroMessenger|; wv\)/.test(navigator.userAgent); // the small browser inside LINE, Facebook and others. Google lets nobody sign in there
export const isStandalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
export const latin = ({ key: k, code = "" }) => (k.length > 1 || k <= "~" ? k : { Equal: "=", Minus: "-" }[code] || code.replace(/^(Key|Digit)/, "")).toLowerCase(); // with a Thai keyboard the key F says ด
export const cleanName = n => (n || "Untitled").replace(/\.pdf$/i, "");
