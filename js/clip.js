// Pictures that were copied in another app, for a button that says Paste. (Ctrl+V and Cmd+V arrive as an event, see paste() in reader.js)
import { isIOS, isWebKit } from "./util.js";
import { toast } from "./ui.js";

const KEYS = /Mac/.test(navigator.platform) ? "Cmd+V" : "Ctrl+V", END = { "image/jpeg": "jpg", "image/svg+xml": "svg" };
const file = (b, type) => new File([b], `Picture.${END[type] || type.slice(6)}`, { type });

// Has to be called by the tap itself, with nothing to wait for before. Resolves with { files, why }. why: "" | "none" | "no" (not allowed) | "old" (the browser cannot do it)
export async function copied() {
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
// Word and web pages may copy a picture as a part of their text
function inside(html) {
  return [...html.matchAll(/<img[^>]+src=["']data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/=\s]+)["']/g)].flatMap(([, type, code]) => { try { return [file(Uint8Array.from(atob(code.replace(/\s/g, "")), c => c.charCodeAt(0)), type)]; } catch { return []; } });
}
export const nothing = why => toast({
  none: `There is no copied picture. Copy one in another app first${isIOS ? ": hold it, then Copy" : `. If you copied a file, press ${KEYS} instead`}.`,
  no: isWebKit ? "Nothing was pasted. Safari shows a small button Paste as well: press that too." : `The browser did not allow it. Press ${KEYS} instead, that always works.`,
  old: `This browser can only paste with ${KEYS}.`,
}[why], { ms: 8000 });
