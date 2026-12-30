import { db, settings } from "./db.js";
import { auth } from "./auth.js";
import { lib } from "./lib.js";
import { sync } from "./sync.js";
import { indexer } from "./search.js";
import { Shelf, applyTheme } from "./shelf.js";
import { Reader } from "./reader.js";
import { toast } from "./ui.js";
import { h, idle, sleep, isWebKit, cleanName, fmtBytes } from "./util.js";
import { drive } from "./drive.js";
import { connection } from "./connection.js";
import { shareSite, strayView, driveOff } from "./setup.js";
import { files } from "./files.js";
import { shrinker } from "./shrink.js";

const shelfHost = document.getElementById("shelf"), readerHost = document.getElementById("reader");
let shelf = null, reader = null;
let leaving = null; // going back one step in the browser's history takes a moment

async function openDoc(doc, at = {}) {
  if (reader) await reader.close();
  await leaving;
  indexer.stop();
  shrinker.stop(doc);
  document.body.classList.add("reading");
  shelfHost.inert = true;
  if (!history.state?.reader) history.pushState({ reader: true }, "");
  const r = (reader = new Reader(readerHost, {
    onclose: () => {
      if (reader !== r) return;
      reader = null;
      document.body.classList.remove("reading");
      shelfHost.inert = false;
      if (history.state?.reader) {
        leaving = new Promise(ok => { addEventListener("popstate", ok, { once: true }); setTimeout(ok, 600); });
        history.back();
      }
      shelf.show();
      setTimeout(() => shrinker.run().then(() => indexer.run()), 3000);
    },
    onsearch: async (q, reopen) => {
      await reader?.close();
      if (reopen) return openDoc(reopen);
      if (q === "settings") shelf.show("settings"); else shelf.show("search", q);
    },
  }));
  if (at.key && at.page === undefined) { const { pageList } = await import("./model.js"); at.page = Math.max(0, pageList(await lib.model(doc), doc.pages || 1).findIndex(p => p.key === at.key)); }
  else if (at.page !== undefined) { const { pageList } = await import("./model.js"); const i = pageList(await lib.model(doc), doc.pages || at.page + 1).findIndex(p => p.src === at.page); if (i >= 0) at.page = i; } // the page may have moved
  await r.open(doc, at);
}
addEventListener("popstate", () => { // the browser's Back, or a swipe: out of the PDF, or to the folder before
  if (history.state?.reader) return;
  if (reader) reader.close(); else shelf?.back(history.state?.view || "all");
});
addEventListener("pageshow", e => { if (e.persisted) location.reload(); }); // Back to a page the browser had frozen, from before the sign-in for example: what it shows is outdated
// What was dropped, with folders unfolded: every file knows the path it had
async function unfold(entries, path = "", out = []) {
  for (const x of entries) {
    if (x.isFile) { const f = await new Promise(ok => x.file(ok, () => ok(null))); if (f) { f.path = path + f.name; out.push(f); } }
    else if (x.isDirectory) for (const r = x.createReader(); ; ) { const part = await new Promise(ok => r.readEntries(ok, () => ok([]))); if (!part.length) break; await unfold(part, `${path}${x.name}/`, out); }
  }
  return out;
}

// Just signed in: whose Drive is it, and does this device stay signed in?
async function welcomeBack(quiet) {
  const { user } = await drive.about(), other = await auth.remember(user.emailAddress);
  if (other) await sync.newAccount();
  await connection.settle().catch(e => console.warn("the lasting connection could not be stored", e)); // without the hidden folder everything else still works
  if (quiet) return;
  toast(`Signed in as ${user.emailAddress}`);
  if (!auth.inSite && auth.cfg.secret && !(await db.get("kv", "told"))) { await db.put("kv", "told", true); shareSite(); } // once; Settings has it too
}
async function boot() {
  await settings.load().catch(e => { throw new Error(`This browser does not allow the app to store anything (${e.message}). Private windows usually cause this.`); });
  applyTheme();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
  await Promise.all([auth.load(), lib.load()]);

  let wanted = ""; // "Open with InkShelf" in Google Drive: remembered while signing in
  try {
    const state = new URLSearchParams(location.search).get("state");
    if (state?.startsWith("{")) { sessionStorage.setItem("inkshelf.open", JSON.parse(state).ids?.[0] || ""); history.replaceState(null, "", auth.redirectUri); }
    wanted = sessionStorage.getItem("inkshelf.open") || "";
  } catch {}
  const back = await auth.finish(); // did Google just send us back here?
  if (!back.ok && !back.stray && isWebKit && (await auth.trip())) return; // Safari: the hour is over, renew it before showing anything
  shelf = new Shelf(shelfHost, openDoc);
  shelf.show(!back.ok && history.state?.view?.startsWith("f:") ? history.state.view : "all", undefined, true); // after reloading the page: the same folder
  document.getElementById("splash")?.remove();
  if (back.stray) { shelf.main.replaceChildren(await strayView(back.stray)); return; }
  if (back.error) toast(back.error, { kind: "bad", ms: 12000 });
  const hello = () => welcomeBack(back.quiet).catch(e => { console.warn("after signing in", e); if (e.reason === "accessNotConfigured" || e.reason === "SERVICE_DISABLED") driveOff(e, () => { hello().then(() => sync.kick()); }); });
  if (back.ok) await hello();
  sync.start();
  // Without a lasting key: renew the hour, unnoticed or with a short trip to Google when nothing is open
  const again = async () => { if (!document.hidden && auth.expired && !(await auth.quietly()) && !reader && !document.querySelector("dialog, .menu")) await auth.trip(); };
  if (!isWebKit) again();
  document.addEventListener("visibilitychange", again);

  if (wanted) {
    if (auth.connected) { sessionStorage.removeItem("inkshelf.open"); shelf.fromDrive(wanted); } else toast("Sign in with Google, then the PDF opens here.");
  }
  // PDFs opened with the installed app from Finder or Windows Explorer
  self.launchQueue?.setConsumer(async p => { const files = await Promise.all((p.files || []).map(f => f.getFile())); if (files.length) shelf.importFiles(files); });

  // Drop PDFs anywhere on the library
  let over = 0;
  addEventListener("dragenter", e => { if (!reader && [...(e.dataTransfer?.types || [])].includes("Files")) { over++; document.body.classList.add("drop"); } });
  addEventListener("dragleave", () => { if (--over <= 0) { over = 0; document.body.classList.remove("drop"); } });
  addEventListener("dragover", e => { if (!shelf.dragging) e.preventDefault(); }); // PDFs of the library can only be put into folders
  addEventListener("drop", async e => {
    e.preventDefault();
    over = 0;
    document.body.classList.remove("drop");
    const list = [...(e.dataTransfer?.files || [])], entries = [...(e.dataTransfer?.items || [])].map(i => i.webkitGetAsEntry?.()).filter(Boolean);
    if (shelf.dragging || !list.length) return;
    if (reader) return reader.dropped(list, e.clientX, e.clientY);
    shelf.importFiles(entries.some(x => x.isDirectory) ? await unfold(entries) : list);
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden && reader?.model) lib.flush(reader.doc); }); // the phone may stop the app at any moment

  setTimeout(() => files.tidy(new Set([...lib.docs.values()].map(d => d.base?.key))).catch(() => {}), 20000);
  shrinker.on("done", ({ doc, before, after, kept, asked }) => { if (after) toast(`${cleanName(doc.name)} is smaller now: ${fmtBytes(before)} before, ${fmtBytes(after)} now.`, { ms: 7000 }); else if (asked) toast(`${cleanName(doc.name)} keeps its size: ${kept}.`, { ms: 8000 }); });
  setTimeout(() => shrinker.run().then(() => indexer.run()), 5000);
  sync.on("status", s => { if (s.state === "ok") setTimeout(() => indexer.run(), 2500); });
  worker();
}

// Offline copy of the app, and updates
async function worker() {
  if (!navigator.serviceWorker || self.INKSHELF_CONFIG?.noServiceWorker) return;
  try {
    const reg = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
    const ready = w => { if (navigator.serviceWorker.controller) toast("A new version of InkShelf is ready.", { action: "Restart", ms: 20000, run: () => { w.postMessage("now"); } }); };
    if (reg.waiting) ready(reg.waiting);
    reg.addEventListener("updatefound", () => { const w = reg.installing; w.addEventListener("statechange", () => { if (w.state === "installed") ready(w); }); });
    let looked = Date.now(); // an app that stays open for days looks for a new version too
    document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - looked > 20 * 60000) { looked = Date.now(); reg.update().catch(() => {}); } });
    let fresh = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (fresh) location.reload(); fresh = true; });
    await idle();
    await sleep(8000);
    (reg.active || navigator.serviceWorker.controller)?.postMessage("ocr"); // fetch the OCR files for offline use, after everything else
  } catch (e) { console.warn("offline mode is not available", e); }
}

addEventListener("unhandledrejection", e => { if (e.reason?.name === "AuthNeeded" || e.reason?.name === "Offline") e.preventDefault(); });
boot().catch(e => { console.error(e); document.getElementById("splash")?.replaceChildren(h("p", e.message), h("button.primary", { type: "button", onclick: () => location.reload() }, "Try again")); });

// For looking into problems from the console
self.inkshelf = { db, settings, auth, lib, sync, indexer, shrinker, get reader() { return reader; }, get shelf() { return shelf; } };
