// Pictures that were copied in another app, for a button that says Paste. (Ctrl+V and Cmd+V arrive as an event, see paste() in reader.js)
import { h, isIOS, isWebKit } from "./util.js";
import { toast } from "./ui.js";

const KEYS = /Mac/.test(navigator.platform) ? "Cmd+V" : "Ctrl+V", END = { "image/jpeg": "jpg", "image/svg+xml": "svg" };
const file = (b, type) => new File([b], `Picture.${END[type] || type.slice(6)}`, { type });

// Has to be called by the tap itself, with nothing to wait for before. Resolves with { files, why }. why: "" | "none" | "no" (not allowed) | "old" (the browser cannot do it)
export async function copied() {
  const got = isIOS && take();
  if (got) { const files = got.files.length ? got.files : [...inside(got.html), ...(await Promise.all(got.pics)).filter(Boolean)]; return { files, why: files.length ? "" : "none" }; }
  if (!navigator.clipboard?.read) return { files: [], why: "old" };
  let items;
  try { items = await navigator.clipboard.read(); } catch (e) { console.info("clipboard", e.name); return { files: [], why: e.name === "DataError" || e.name === "NotFoundError" ? "none" : "no" }; }
  const files = [];
  for (const it of items) {
    const type = it.types.find(t => /^image\/(png|jpeg|webp|gif|avif|bmp|heic|heif|tiff)$/.test(t)) || it.types.find(t => t.startsWith("image/"));
    if (type) { const b = await it.getType(type).catch(() => null); if (b?.size) files.push(file(b, type)); }
    else if (it.types.includes("text/html")) files.push(...inside(await it.getType("text/html").then(b => b.text(), () => "")));
  }
  return { files, why: files.length ? "" : "none" };
}
// iPhone and iPad: clipboard.read() only knows PNG there and keeps quiet about a copied photo, which is a JPEG. A real paste brings it along.
// So this is one, into an empty place that nobody sees. Both ask with the small button Paste, and only one of them may, or it would come up twice.
// null: there was no paste, because the browser cannot do it like this or because nobody pressed that button
function take() {
  const was = document.activeElement, box = h("div", { contentEditable: "true", inputMode: "none", tabIndex: -1, "aria-hidden": "true", style: { position: "fixed", left: "0", top: "0", width: "2px", height: "2px", overflow: "hidden", opacity: "0", fontSize: "16px" } });
  let got = null;
  const on = e => {
    const c = e.clipboardData, files = [...(c?.files || [])].filter(f => f.type.startsWith("image/")), words = [...(c?.types || [])].some(t => t.startsWith("text/"));
    e.stopImmediatePropagation();
    got = { files, html: c?.getData("text/html") || "", pics: [] };
    if (files.length || words) e.preventDefault(); // else it is put in there, and with it kinds of pictures that do not count as files
  };
  document.body.append(box);
  addEventListener("paste", on, true);
  try { box.focus({ preventScroll: true }); document.execCommand("paste"); } catch (e) { console.info("paste", e); }
  removeEventListener("paste", on, true);
  if (got) got.pics = [...box.querySelectorAll("img[src^='blob:'], img[src^='data:']")].map(i => fetch(i.src).then(r => r.blob()).then(b => (b.size ? file(b, b.type.startsWith("image/") ? b.type : "image/png") : null), () => null));
  box.remove();
  was?.focus?.({ preventScroll: true });
  return got;
}
// Word and web pages may copy a picture as a part of their text
function inside(html) {
  return [...html.matchAll(/<img[^>]+src=["']data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/=\s]+)["']/g)].flatMap(([, type, code]) => { try { return [file(Uint8Array.from(atob(code.replace(/\s/g, "")), c => c.charCodeAt(0)), type)]; } catch { return []; } });
}
// choose: takes pictures from the photo library instead
export const nothing = (why, choose) => toast({
  none: isIOS ? "No copied picture arrived. Safari does not pass on every kind, and some apps copy only a link." : `There is no copied picture. Copy one in another app first. If you copied a file, press ${KEYS} instead.`,
  no: isIOS ? "Nothing was pasted. Tap the small button Paste when it comes up." : isWebKit ? "Nothing was pasted. Safari shows a small button Paste as well: press that too." : `The browser did not allow it. Press ${KEYS} instead, that always works.`,
  old: `This browser can only paste with ${KEYS}.`,
}[why], { ms: 9000, ...(isIOS && choose && { action: "Choose pictures", run: choose }) });
