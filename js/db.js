// IndexedDB: everything the app keeps on this device.
//   kv      settings, sign-in, sync bookmarks        docs   one record per PDF in the library
//   files   the PDFs, in pieces (see files.js)       ink    annotations per PDF
//   text    extracted / recognized text per PDF      thumbs covers      assets  inserted pictures
import { isWebKit, isTablet } from "./util.js";

const STORES = ["kv", "docs", "files", "ink", "text", "thumbs", "assets"];
let opening;

function open() {
  return (opening ||= new Promise((resolve, reject) => {
    const rq = indexedDB.open("inkshelf", 1);
    rq.onupgradeneeded = () => { for (const n of STORES) if (!rq.result.objectStoreNames.contains(n)) rq.result.createObjectStore(n); };
    rq.onsuccess = () => {
      const db = rq.result;
      db.onversionchange = () => db.close();
      db.onclose = () => { opening = null; };
      resolve(db);
    };
    rq.onerror = () => { opening = null; reject(rq.error); };
    rq.onblocked = () => console.warn("database upgrade is waiting for another window");
  }));
}
// One transaction. iOS drops the database connection when the app sleeps: then open it again and repeat once.
// done: nothing follows after these requests, so they are finished right away. Otherwise a page that Safari freezes in this very
// moment (on the way to the sign-in) would keep the store locked, and the next page could not start.
// Reading is only finished like this in Safari. Chrome and Edge keep values over 64 KB in files of their own, and after commit() they
// say "complete" before such a value has arrived (Chrome 159, except in private windows): a stored PDF then looked like a missing one.
const LOST = new Set(["InvalidStateError", "UnknownError", "AbortError", "TransactionInactiveError"]);
async function run(name, mode, work, done) {
  for (let again = false; ; again = true) {
    try {
      const t = (await open()).transaction(name, mode);
      return await new Promise((ok, no) => {
        let out, bad = null, waits = 0, over = false; // it is over when it is complete and every answer is here, in whatever order they come
        const end = () => { if (over && !waits) ok(out); };
        const box = { set: v => { out = v; }, fail: e => { bad = e; t.abort(); }, ask: rq => { waits++; rq.onsuccess = () => { out = rq.result; waits--; end(); }; rq.onerror = () => no(rq.error); } };
        t.oncomplete = () => { over = true; end(); };
        t.onabort = () => no(bad || t.error || new DOMException("storage write was aborted", "AbortError"));
        work(t.objectStore(name), box);
        if (done && (mode === "readwrite" || isWebKit)) t.commit?.();
      });
    } catch (e) {
      if (again || !LOST.has(e?.name)) throw e;
      opening = null;
    }
  }
}

export const under = id => IDBKeyRange.bound([id], [id, []]); // every record whose key is [id, something]
export const db = {
  work: run,
  get: (n, k) => run(n, "readonly", (st, box) => box.ask(st.get(k)), true),
  keys: n => run(n, "readonly", (st, box) => box.ask(st.getAllKeys()), true),
  all: (n, range) => run(n, "readonly", (st, box) => box.ask(st.getAll(range)), true),
  put: (n, k, v) => run(n, "readwrite", st => { st.put(v, k); }, true),
  putMany: (n, list) => run(n, "readwrite", st => { for (const [k, v] of list) st.put(v, k); }, true),
  del: (n, k) => run(n, "readwrite", st => { st.delete(k); }, true),
  // Read-change-write in one transaction, so two open windows cannot overwrite each other.
  update: (n, k, fn) => run(n, "readwrite", (st, box) => {
    const rq = st.get(k);
    rq.onsuccess = () => { try { const next = fn(rq.result); box.set(next); if (next === undefined) st.delete(k); else st.put(next, k); } catch (e) { box.fail(e); } };
  }),
};

// Settings with defaults, cached in memory
const DEFAULTS = {
  syncWhen: "leave",     // notes go to Drive when somebody leaves the PDF, or also while they "write"
  publish: "close",      // when annotations are written into the PDF on Drive: "close" | "manual"
  newIn: "drive",        // notebooks, text documents and PDFs added on this device: synced with "drive", or only on this "device"
  keepNew: true,         // new PDFs, from wherever they come, are also stored on this device (see sync.js)
  autoName: "code",      // a new PDF is named by its title: "code" when its own name says nothing, "all" always, "off"
  fit: "ask",            // PDFs saved to Drive: "keep" their size, "small", "mid", "tiny", or "ask" for large ones
  offlineAll: false,     // keep every library PDF on this device, also the older ones
  flow: "y",             // pages scroll "y" up and down, or "x" sideways one by one
  driveView: "grid",     // PDFs in the Google Drive view as covers ("grid") or as a "list"
  up: 1,                 // pages seen at once: 1, 2 (1 x 2, side by side), 3 (2 x 1, one above the other) or 4 (2 x 2)
  wide: isTablet,        // up and down, one page at once: it is as wide as the screen, however large that is
  stopWide: true,        // up and down: zooming stops at page width before it goes on
  fits: "page",          // sideways: a whole "page" fits the screen, or it is as "wide" or as "high" as the screen. A pinch may go a little smaller, then it returns
  share: 0.5,            // two PDFs side by side: how much of the room the first one has
  stack: "auto",         // one above the other: "yes", "no", or "auto" when the screen is higher than wide
  paper: "blank",        // the template used last for a note page
  paperTone: "",         // and its colour: "" white, "y" yellow, "d" dark
  cover: "",             // the cover of new notebooks, see cover.js. "" none
  coverDye: "navy",      // and its colour
  finger: "auto",        // a finger draws: "auto" until a pencil is used, "both" also then, "off" never ("on" of older versions is the same as "auto")
  glide: true,           // on an iPad: the system scrolls under a finger while a drawing tool is chosen (see pen.js)
  ocrEngine: "device",   // "device" | "drive"
  ocrLang: "tha+eng",    // "tha+eng" | "eng"
  autoIndex: true,       // read the text of library PDFs in the background
  readAll: false,        // also when that means downloading a very large library once
  ocrInPdf: true,        // write recognized text into the PDF so other apps can search it
  autoToc: false,        // make contents for every opened PDF that has none
  night: false, theme: "auto", view: "grid", sort: "opened",
  flat: false,           // a folder also shows the PDFs of its subfolders
  side: false,           // all folders and subfolders are at the left, and only PDFs in the middle
  sideWide: 0,           // how wide the left side is, in pixels. 0: as it comes
  rail: true,            // the left side is shown. false: hidden, until the button at the top brings it back
  bar: "sky",            // the colour of the bar with the open PDFs, see BARS in shelf.js
  thumbs: 1,             // how large the pages are when many of them are shown at once: 0, 1 or 2
  motion: true,          // folders, settings, windows and PDFs open with a short movement
  pace: "smooth",        // "smooth" or "slow": how long those movements take
  tabs: 0,               // so many tabs are seen, those used last. The others stay open. 0: all
  searchIn: "all",       // searching looks in "names", "text", or both
  doc: null,             // how the last page to type on was set up: { pg, ff, fs, sp, gap, num }
};
export const settings = {
  ...DEFAULTS,
  async load() { Object.assign(this, await db.get("kv", "settings") || {}); },
  async set(k, v) {
    this[k] = v;
    const o = {};
    for (const key in DEFAULTS) o[key] = this[key];
    await db.put("kv", "settings", o);
  },
};
