// The first page of a PDF that is only in Google Drive, as a small picture. It is read from the PDF itself, piece by piece, so the rest
// of the PDF is not downloaded. For the covers in the Google Drive view, where Drive's own preview pictures do not load.
import { db } from "./db.js";
import { drive } from "./drive.js";
import { openPdf } from "./pdfdoc.js";
import { packed, unpacked } from "./files.js";
import { drawCover } from "./search.js";
import { isTouch } from "./util.js";

const MOST = 8e6;  // bytes for one picture: a first page that needs more stays without
const KEPT = 600;  // so many pictures are kept on this device
const queue = [];
const never = new Set(); // those that cannot be read: locked, damaged, or not to be downloaded
let busy = 0, swept = false;
const keyOf = id => `drive:${id}`;

// mark: changes with the content of the file
export async function kept(id, mark) { const r = await db.get("thumbs", keyOf(id)).catch(() => null); return r?.mark === mark ? unpacked(r) : null; }
// Resolves with the picture. The newest wish comes first: that is what is on the screen now. wanted: is it still?
export const peek = (file, wanted = () => true) => new Promise((ok, no) => { queue.push({ file, wanted, ok, no }); next(); });
function next() {
  while (busy < (isTouch ? 2 : 3) && queue.length) {
    const { file, wanted, ok, no } = queue.pop();
    if (!wanted()) { no(new DOMException("no longer on the screen", "AbortError")); continue; }
    if (never.has(file.id + file.mark)) { no(new Error("cannot be read")); continue; }
    busy++;
    read(file).then(ok, no).finally(() => { busy--; next(); });
  }
}
async function read({ id, size, mark }) {
  const stop = new AbortController();
  let sum = 0, pdf = null;
  try {
    const src = await drive.open(id, size, stop.signal, 3e5);
    const blob = await new Promise((ok, no) => {
      const pieces = { size: src.size, far: src.far, read: (a, z) => { if ((sum += z - a) > MOST) { no(new Error("its first page is too large")); throw new Error("too large"); } return src.read(a, z); } };
      openPdf(pieces, { lean: true, signal: stop.signal, onlost: () => no(new Error("no connection")) }).then(p => drawCover((pdf = p))).then(ok, no);
    });
    await db.put("thumbs", keyOf(id), { ...(await packed(blob)), mark }).catch(() => {});
    if (!swept) { swept = true; sweep().catch(() => {}); }
    return blob;
  } catch (e) {
    if (e.name !== "Offline" && e.name !== "AuthNeeded" && e.message !== "no connection") never.add(id + mark);
    throw e;
  } finally { stop.abort(); pdf?.close(); }
}
async function sweep() {
  const all = (await db.keys("thumbs")).filter(k => String(k).startsWith("drive:"));
  if (all.length > KEPT) for (const k of all.slice(KEPT / 2)) await db.del("thumbs", k); // they come again when they are looked at
}
