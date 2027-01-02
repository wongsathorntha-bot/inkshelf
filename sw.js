// Keeps a copy of the app on the device, so it opens without internet.
// Raise CORE after changing files in js/, css/, icons/ or index.html, and the number behind js/main.js in index.html with it. Raise the others only when vendor/ changes.
const CORE = "inkshelf-core-90", PDF = "inkshelf-pdf-6.5.438d", OCR = "inkshelf-ocr-7.0.0", TYPE = "inkshelf-type-1";
const FILES = {
  [CORE]: ["./", "config.js", "manifest.webmanifest", "css/app.css", "css/type.css", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png", "icons/maskable-512.png",
    ...["main", "util", "db", "files", "auth", "connection", "frame", "boot", "drive", "lib", "sync", "model", "objects", "stroke", "wet", "inkmeter", "paper", "inks", "letters", "blocks", "type", "typefaces", "rich", "editor", "textbox", "textbar", "flow", "settle", "pagesetup", "pdftext", "keyboard", "text", "toc", "contents", "title", "naming", "pdfdoc", "view", "pen", "crop", "reader", "tabs", "shelf", "setup", "search", "ocr", "notebook", "camera", "shrink", "peek", "ways", "tags", "tagging", "props", "ui", "backup", "backupview", "cover", "covers", "folders", "lock", "kit", "palette", "signs", "clip", "motion"].map(f => `js/${f}.js`),
    ...["ui-latin-400", "ui-latin-500", "ui-latin-600", "ui-thai-400", "ui-thai-500", "ui-thai-600", "ui-extra-400", "note-latin-400", "note-thai-400", "note-extra-400"].map(f => `vendor/fonts/${f}.woff2`), "vendor/type/sarabun-400.woff", "vendor/type/sarabun-700.woff", "vendor/qr.js"],
  [PDF]: ["pdf.min.mjs", "pdf.worker.min.mjs", "pdf.renderer.min.mjs", "cmaps.pack", "fonts.pack"].map(f => `vendor/pdfjs/${f}`),
  [OCR]: ["tesseract.esm.min.js", "worker.min.js", "tesseract-core-simd-lstm.wasm.js", "eng.traineddata.gz", "tha.traineddata.gz"].map(f => `vendor/ocr/${f}`),
  [TYPE]: [...["sarabun", "arimo", "heros", "inksans", "apodi", "tinos", "caladea", "cousine", "trirong", "prompt", "kanit", "niramit", "k2d", "mali"].flatMap(f => ["400", "700", "400i", "700i"].map(s => `type/${f}-${s}.woff`)), "type/signs.woff", "type/maths.woff", "shape.js", "harfbuzz.wasm"].map(f => `vendor/${f}`), // the other fonts for typed text: kept when somebody types for the first time
};
async function pull(f) { // a copy as old as 3.0 answers with the files it stored, whatever the address. The new files are under one it has never stored
  const path = f === "./" ? "index.html" : f, n = /(\d+)$/.exec(CORE)[1];
  const res = await fetch(new Request(`u/${CORE}/${path}?${CORE}`, { cache: "reload" }));
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  const buf = await res.arrayBuffer();
  if (f === "./" && !new TextDecoder().decode(buf).includes(`main.js?${n}`)) throw new Error("old copy");
  const headers = new Headers();
  const type = res.headers.get("content-type");
  if (type) headers.set("content-type", type);
  return new Response(buf, { status: 200, headers });
}
async function fill(name) { // the name in the address: the servers of GitHub may hand out the previous version of a file for up to 10 minutes, but not under an address that is new
  const cache = await caches.open(name);
  for (const f of FILES[name]) if (!(await cache.match(f))) {
    const res = name === CORE ? await pull(f) : await fetch(new Request(`${f}?${name}`, { cache: "reload" }));
    if (!res.ok) throw new Error(`${f}: ${res.status}`);
    await cache.put(f, res);
  }
}
// Has nobody signed in on this device, and is no PDF here? Then there is nothing that a new version could disturb.
// Somebody who only gets to know the app must not stay with an old version until they press Restart.
async function unused() {
  const db = await new Promise((ok, no) => {
    const rq = indexedDB.open("inkshelf");
    rq.onupgradeneeded = () => rq.transaction.abort(); // there is none yet: do not make one here
    rq.onsuccess = () => ok(rq.result);
    rq.onerror = rq.onblocked = () => no(rq.error);
  });
  try {
    const t = db.transaction(["kv", "docs"]), of = rq => new Promise((ok, no) => { rq.onsuccess = () => ok(rq.result); rq.onerror = () => no(rq.error); });
    const [tok, who, docs] = await Promise.all([of(t.objectStore("kv").get("token")), of(t.objectStore("kv").get("who")), of(t.objectStore("docs").count())]);
    return !tok && !who && !docs;
  } finally { db.close(); }
}
self.addEventListener("install", e => e.waitUntil((async () => {
  await Promise.all([fill(CORE), fill(PDF)]);
  await self.skipWaiting(); // take over at once. Waiting for a Restart tap left people on the old copy
})()));
self.addEventListener("activate", e => e.waitUntil((async () => {
  let oldPage = false; // 3.0 on a Mac stored the page, and a later copy was handed those same files. Reload only that. Reloading a current iPad closes the app
  for (const k of await caches.keys()) {
    if (!k.startsWith("inkshelf-") || k in FILES) continue;
    if (/^inkshelf-core-\d+$/.test(k)) {
      const cache = await caches.open(k), hit = await cache.match("./") || await cache.match("index.html");
      const text = hit ? await hit.text().catch(() => "") : "";
      const q = /main\.js\?(\d+)/.exec(text);
      if (hit && (!q || +q[1] < 80)) oldPage = true;
    }
    await caches.delete(k);
  }
  if (!oldPage) return;
  await self.clients.claim();
  for (const c of await self.clients.matchAll({ type: "window", includeUncontrolled: true })) { try { await c.navigate(c.url); } catch (err) {} }
})()));
self.addEventListener("message", e => {
  if (e.data === "now") self.skipWaiting();
  if (e.data === "ocr") e.waitUntil(fill(OCR).catch(() => {}));
  if (e.data === "type") e.waitUntil(fill(TYPE).catch(() => {}));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url), scope = new URL(self.registration.scope);
  if (e.request.method !== "GET" || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  if (url.search.includes("inkshelf-core-") && !url.search.includes(CORE)) return; // a newer copy is filling its own cache: do not hand it this one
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
    for (const name of [OCR, TYPE]) if (res.ok && FILES[name].includes(path)) (await caches.open(name)).put(path, res.clone());
    return res;
  })());
});
