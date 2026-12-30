// Keeps a copy of the app on the device, so it opens without internet.
// Raise CORE after changing files in js/, css/, icons/ or index.html. Raise the others only when vendor/ changes.
const CORE = "inkshelf-core-9", PDF = "inkshelf-pdf-6.5.438c", OCR = "inkshelf-ocr-7.0.0";
const FILES = {
  [CORE]: ["./", "config.js", "manifest.webmanifest", "css/app.css", "icons/icon.svg", "icons/icon-192.png", "icons/apple-touch-icon.png",
    ...["main", "util", "db", "files", "auth", "connection", "frame", "drive", "lib", "sync", "model", "objects", "paper", "letters", "text", "toc", "contents", "pdfdoc", "view", "pen", "crop", "reader", "tabs", "shelf", "setup", "search", "ocr", "notebook", "camera", "shrink", "ui"].map(f => `js/${f}.js`),
    ...["ui-latin-400", "ui-latin-500", "ui-latin-600", "ui-thai-400", "ui-thai-500", "ui-thai-600", "ui-extra-400", "note-latin-400", "note-thai-400", "note-extra-400"].map(f => `vendor/fonts/${f}.woff2`), "vendor/freehand.js", "vendor/qr.js"],
  [PDF]: ["pdf.min.mjs", "pdf.worker.min.mjs", "pdf.renderer.min.mjs", "cmaps.pack", "fonts.pack"].map(f => `vendor/pdfjs/${f}`),
  [OCR]: ["tesseract.esm.min.js", "worker.min.js", "tesseract-core-simd-lstm.wasm.js", "eng.traineddata.gz", "tha.traineddata.gz"].map(f => `vendor/ocr/${f}`),
};
async function fill(name) {
  const cache = await caches.open(name);
  for (const f of FILES[name]) if (!(await cache.match(f))) await cache.add(new Request(f, { cache: "reload" }));
}
self.addEventListener("install", e => e.waitUntil(Promise.all([fill(CORE), fill(PDF)])));
self.addEventListener("activate", e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("inkshelf-") && !(k in FILES)) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("message", e => {
  if (e.data === "now") self.skipWaiting();
  if (e.data === "ocr") e.waitUntil(fill(OCR).catch(() => {}));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url), scope = new URL(self.registration.scope);
  if (e.request.method !== "GET" || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  e.respondWith((async () => {
    const path = url.pathname.slice(scope.pathname.length), key = e.request.mode === "navigate" || path === "" || path === "index.html" ? "./" : path;
    if (path === "config.js" && !url.search) { // may change at any time: answer from the copy, and look for a new one
      const cache = await caches.open(CORE), old = await cache.match(path), now = fetch(new Request(path, { cache: "no-cache" })).then(async res => { if (res.ok) await cache.put(path, res.clone()); return res; });
      if (old) { e.waitUntil(now.catch(() => {})); return old; }
      return now;
    }
    if (path === "config.js") return fetch(e.request);
    for (const name in FILES) { const hit = await (await caches.open(name)).match(key); if (hit) return hit; }
    const res = await fetch(e.request);
    if (res.ok && FILES[OCR].includes(path)) (await caches.open(OCR)).put(path, res.clone());
    return res;
  })());
});
