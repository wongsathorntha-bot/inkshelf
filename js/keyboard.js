// On phones and tablets a keyboard comes up over the lower part of the page. Safari only slides the page up then, and the toolbar is
// gone. So the reading screen becomes as small as the part that can still be seen.
const box = () => document.getElementById("reader");
let on = false;
function fit() {
  const vv = window.visualViewport, el = box();
  if (!vv || !el) return;
  const hidden = innerHeight - vv.height, up = hidden > 110 && vv.scale < 1.05 && !!document.activeElement?.closest?.("#reader") && /^(true|plaintext-only)$/.test(document.activeElement.contentEditable || "");
  document.documentElement.style.setProperty("--kb", hidden > 110 ? `${Math.max(0, Math.round(hidden - vv.offsetTop))}px` : "0px"); // for menus that come from below
  if (!up && !on) return;
  on = up;
  document.documentElement.classList.toggle("overkeys", up);
  Object.assign(el.style, up ? { top: `${Math.round(vv.offsetTop)}px`, bottom: "auto", height: `${Math.round(vv.height)}px` } : { top: "", bottom: "", height: "" });
}
export function overKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  vv.addEventListener("resize", fit);
  vv.addEventListener("scroll", fit);
  document.addEventListener("focusin", () => setTimeout(fit, 60));
  document.addEventListener("focusout", () => setTimeout(fit, 60));
}
