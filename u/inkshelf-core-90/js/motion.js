// Short movements that show where something comes from: folders, settings, windows and PDFs. Off in Settings (Look), and when the device asks for less motion
import { h } from "./util.js";
import { settings } from "./db.js";

const calm = matchMedia("(prefers-reduced-motion: reduce)"), OUT = "cubic-bezier(.16, 1, .3, 1)";
const slow = () => settings.pace === "slow";
export const lively = () => settings.motion && !calm.matches;
export const dress = () => { const on = lively(); document.documentElement.classList.toggle("lively", on); document.documentElement.classList.toggle("slow", on && slow()); };
calm.addEventListener("change", dress);
export const asked = () => calm.matches; // the device wants no motion

const ms = n => Math.round(n * (slow() ? 1.9 : 1.2));
const play = (el, from, n) => { for (const a of el.getAnimations()) a.cancel(); return el.animate([from, { opacity: 1, transform: "none" }], { duration: ms(n), easing: OUT }); };
// A folder or a page of the settings. dir: 1 goes further in, -1 back out, 0 somewhere else
export const enter = (el, dir = 0) => { if (lively()) play(el, { opacity: 0, transform: dir ? `translateX(${dir * 38}px)` : "translateY(10px)" }, dir ? 230 : 190); };
// Only gets visible and does not move, because what is inside measures where it is: the pages of a PDF
export const appear = (el, n = 200) => { if (lively()) { for (const a of el.getAnimations()) a.cancel(); el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms(n), easing: OUT }); } };
// The cover of a PDF grows until it fills the screen (out), or shrinks back to its place on the shelf. spot: { rect, src }, see Shelf.spot
export function fly(spot, out) {
  if (!spot || !lively()) return;
  const { rect: r, src } = spot, W = innerWidth, H = innerHeight, k = Math.min(W / r.width, H / r.height), w = r.width * k, ht = r.height * k, x = (W - w) / 2, y = (H - ht) / 2;
  const el = h(".flyer", { "aria-hidden": "true", style: { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${ht}px` } }, src && h("img", { src, alt: "" }));
  const shelf = `translate(${r.left - x}px, ${r.top - y}px) scale(${1 / k})`;
  document.body.append(el);
  const a = el.animate(out ? [{ transform: shelf, opacity: 1 }, { opacity: 1, offset: 0.6 }, { transform: "none", opacity: 0 }] : [{ transform: "none", opacity: 0.9 }, { opacity: 1, offset: 0.6 }, { transform: shelf, opacity: 0.4 }], { duration: ms(out ? 360 : 270), easing: OUT });
  a.onfinish = a.oncancel = () => el.remove();
}
