import { lock } from "./lock.js"; // first: while it is locked, no key may reach what comes after it
import { db, settings } from "./db.js";
import { auth } from "./auth.js";
import { lib } from "./lib.js";
import { tags } from "./tags.js";
import { sync } from "./sync.js";
import { indexer } from "./search.js";
import { Shelf, applyTheme, VERSION, NAME } from "./shelf.js";
import { Tabs } from "./tabs.js";
import { toast } from "./ui.js";
import { h, idle, sleep, isWebKit, cleanName, fmtBytes } from "./util.js";
import { drive } from "./drive.js";
import { connection } from "./connection.js";
import { shareSite, strayView, driveOff } from "./setup.js";
import { shrinker } from "./shrink.js";
import { nameAll } from "./naming.js";
import { overKeyboard } from "./keyboard.js";
import { backup } from "./backup.js";
import { kit } from "./kit.js";
import { backupNow } from "./backupview.js";

const rest = () => shrinker.run().then(() => nameAll()).then(() => indexer.run()); // what is left to do while nobody reads
const shelfHost = document.getElementById("shelf");
let shelf = null;
const tabs = new Tabs({
  host: document.getElementById("reader"), shelfHost,
  onopen: doc => { indexer.stop(); shrinker.stop(doc); },
  onshelf: () => { shelf.show(); setTimeout(rest, 3000); },
});
addEventListener("popstate", () => { // the browser's Back, or a swipe: out of the PDF, or to the folder before. And Forward: into the PDF again
  if (history.state?.reader) tabs.forward();
  else if (tabs.front) tabs.leave(true);
  else shelf?.back(history.state?.view || "all");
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
  if (other) { await sync.newAccount(); await backup.forget(); await kit.newAccount(); }
  await connection.settle().catch(e => console.warn("the lasting connection could not be stored", e)); // without the hidden folder everything else still works
  if (quiet) return;
  toast(`Signed in as ${user.emailAddress}`);
  if (!auth.inSite && auth.cfg.secret && !(await db.get("kv", "told"))) { await db.put("kv", "told", true); shareSite(); } // once; Settings has it too
}
async function boot() {
  const splash = document.getElementById("splash"); // when another window holds the storage, waiting forever helps nobody
  const slow = setTimeout(() => splash?.replaceChildren(h("p", "InkShelf is waiting for another window of the app. Close its other windows and tabs, then try again."), h("button.primary", { type: "button", onclick: () => location.reload() }, "Try again")), 9000);
  await settings.load().catch(e => { throw new Error(`This browser does not allow the app to store anything (${e.message}). Private windows usually cause this.`); });
  applyTheme();
  overKeyboard();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
  await Promise.all([auth.load(), lib.load(), tags.load(), lock.load(), backup.load(), kit.load()]);

  let wanted = ""; // "Open with InkShelf" in Google Drive: remembered while signing in
  try {
    const state = new URLSearchParams(location.search).get("state");
    if (state?.startsWith("{")) { sessionStorage.setItem("inkshelf.open", JSON.parse(state).ids?.[0] || ""); history.replaceState(null, "", auth.redirectUri); }
    wanted = sessionStorage.getItem("inkshelf.open") || "";
  } catch {}
  const back = await auth.finish(); // did Google just send us back here?
  if (!back.ok && !back.stray && !back.side && isWebKit && (await auth.trip())) return; // Safari: the hour is over, renew it before showing anything
  shelf = tabs.shelf = new Shelf(shelfHost, tabs);
  await shelf.loadFolds();
  shelf.show(!back.ok && history.state?.view?.startsWith("f:") ? history.state.view : "all", undefined, true); // after reloading the page: the same folder
  clearTimeout(slow);
  splash?.remove();
  if (back.stray) { shelf.main.replaceChildren(await strayView(back.stray)); return; }
  if (back.side) { // another account for the backup
    shelf.show("s:backup");
    if (back.ok) backup.back().then(() => { toast(`The backup goes to ${backup.conf.who}`); return backupNow(); }).catch(e => toast(e.message, { kind: "bad", ms: 12000 }));
  }
  if (back.error) { if (lock.locked) lock.say(back.error); else toast(back.error, { kind: "bad", ms: 12000 }); }
  const failed = auth.blocked;
  if (new URLSearchParams(location.search).has("friend")) { // the address somebody sends to a friend. It stays until they are signed in: whoever comes back or loads the page again is here once more
    if (auth.connected || auth.who) history.replaceState(history.state, "", auth.redirectUri); else auth.asks ? shelf.signIn() : shelf.show("setup", { friend: true });
  }
  if (failed && !back.error) shelf.blocked();
  addEventListener("pageshow", e => { if (e.persisted && auth.blocked) shelf.blocked(); }); // the Back button shows the page as it was
  if (back.proved && lock.set) { await lock.off(); toast("The passcode is gone. You can set a new one in Settings.", { ms: 9000 }); }
  const hello = () => welcomeBack(back.quiet).catch(e => { console.warn("after signing in", e); if (e.reason === "accessNotConfigured" || e.reason === "SERVICE_DISABLED") driveOff(e, () => { hello().then(() => sync.kick()); }); });
  if (back.ok && !back.side) await hello();
  sync.start();
  backup.start();
  kit.start();
  // Without a lasting key: renew the hour, unnoticed or with a short trip to Google when nothing is open
  const again = async () => { if (!document.hidden && auth.expired && !(await auth.quietly()) && !tabs.front && !document.querySelector("dialog[open], .menu")) await auth.trip(); };
  if (!isWebKit) again();
  document.addEventListener("visibilitychange", again);

  if (wanted) {
    if (auth.connected) { sessionStorage.removeItem("inkshelf.open"); shelf.fromDrive(wanted); } else toast("Sign in with Google, then the PDF opens here.");
  }
  // The tabs of the last time, with the PDF that was in front
  tabs.load().then(id => { if (id && !wanted && !tabs.front && !back.side && (!back.ok || back.quiet)) return tabs.again(id); }).catch(e => console.warn("tabs", e));
  // PDFs opened with the installed app from Finder or Windows Explorer
  self.launchQueue?.setConsumer(async p => { const files = await Promise.all((p.files || []).map(f => f.getFile())); if (files.length) shelf.importFiles(files, true); });

  // Drop PDFs anywhere on the library
  let over = 0;
  addEventListener("dragenter", e => { if (!tabs.front && [...(e.dataTransfer?.types || [])].includes("Files")) { over++; document.body.classList.add("drop"); } });
  addEventListener("dragleave", () => { if (--over <= 0) { over = 0; document.body.classList.remove("drop"); } });
  addEventListener("dragover", e => { if (!shelf.dragging) e.preventDefault(); }); // PDFs of the library can only be put into folders
  addEventListener("drop", async e => {
    e.preventDefault();
    over = 0;
    document.body.classList.remove("drop");
    const list = [...(e.dataTransfer?.files || [])], entries = [...(e.dataTransfer?.items || [])].map(i => i.webkitGetAsEntry?.()).filter(Boolean);
    if (shelf.dragging || !list.length) return;
    if (tabs.front && !list.some(f => /\.pdf$/i.test(f.name))) return tabs.under(e.clientX, e.clientY)?.dropped(list, e.clientX, e.clientY); // PDFs open in tabs of their own
    shelf.importFiles(entries.some(x => x.isDirectory) ? await unfold(entries) : list, !!tabs.front);
  });
  // PDFs copied in Finder or File Explorer, pasted into the library. Or the link of one in Google Drive
  const typing = e => !!e.target.closest?.("input, textarea, select, [contenteditable]") || !!document.querySelector("dialog[open], .menu");
  addEventListener("beforepaste", e => { if (!typing(e)) e.preventDefault(); }); // Safari asks first whether there is anything to paste into
  addEventListener("paste", e => {
    if (e.defaultPrevented || typing(e)) return;
    if (tabs.front) { if (!e.target.closest?.(".rhost")) tabs.reader?.paste(e); return; }
    const list = [...(e.clipboardData?.files || [])], text = e.clipboardData?.getData("text/plain") || "";
    if (list.length) { e.preventDefault(); shelf.importFiles(list, true); } else if (/^https:\/\/drive\.google\.com\/\S+$/.test(text.trim()) && auth.connected) { e.preventDefault(); shelf.fromLink(text.trim()); }
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) for (const r of tabs.awake) if (r.model) lib.flush(r.doc); }); // the phone may stop the app at any moment

  let checked = 0;
  const check = () => { checked = Date.now(); lib.checkFiles().then(n => n && sync.kick(), e => console.warn("stored files", e)); };
  setTimeout(check, 4000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && checked && Date.now() - checked > 6 * 3600e3) check(); });
  shrinker.on("done", ({ doc, before, after, kept, asked }) => { if (after) toast(`${cleanName(doc.name)} is smaller now: ${fmtBytes(before)} before, ${fmtBytes(after)} now.`, { ms: 7000 }); else if (asked) toast(`${cleanName(doc.name)} keeps its size: ${kept}.`, { ms: 8000 }); });
  setTimeout(rest, 5000);
  db.get("kv", "version").then(was => { // the first start after an update says which version this is now
    if (was === VERSION) return;
    db.put("kv", "version", VERSION).catch(() => {});
    if (was || lib.docs.size) toast(`This is InkShelf V${VERSION}${NAME && ` ${NAME}`} now.`, { ms: 7000 });
  }, () => {});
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
self.inkshelf = { db, settings, auth, lock, backup, lib, kit, sync, indexer, shrinker, tabs, get reader() { return tabs.reader; }, get shelf() { return shelf; } };
