// Keeps the library and Google Drive the same, all the time.
//
// In Drive:   InkShelf/                         the PDFs (and any folders inside)
//             InkShelf/_InkShelf data/          small helper files, one set per PDF:
//                 <file id>.ink   annotations, merged stroke by stroke between devices
//                 <file id>.text  text of the PDF, including OCR, so every device can search it
//                 <file id>.img.* pictures placed on pages
//                 library.tags    the tags, and which PDFs have them
// Annotations travel through the small .ink file, when their PDF is left or, if somebody wants that, within seconds (see holds). The PDF itself is rewritten less often
// (when you close it), so a 100 MB textbook is not uploaded after every pen stroke.
import { db, settings } from "./db.js";
import { auth, AuthNeeded } from "./auth.js";
import { drive, DriveError, Offline, FOLDER, SHORTCUT, PDF } from "./drive.js";
import { lib } from "./lib.js";
import { tags } from "./tags.js";
import { Model, pageList } from "./model.js";
import { openPdf, split, readMarker, baseId } from "./pdfdoc.js";
import { files, fromBytes, join, packed, unpacked, first, spool } from "./files.js";
import { Emitter, gzJSON, gzInk, ungzJSON, debounce, dataBlob, cleanName, uid, pool, ink } from "./util.js";
const GZ = "application/gzip";

export const APP_FOLDER = "InkShelf";
export const FULL = "Google Drive is full";
const DATA_FOLDER = "_InkShelf data (do not edit)", TAGS = "library.tags";
const READS = 2; // grows when more is wanted to know about each file than before: then the whole library is read once more
// Google Drive's own folder colours. Any other one would be replaced there by the closest of these.
export const TINTS = ["#ac725e", "#d06b64", "#f83a22", "#fa573c", "#ff7537", "#ffad46", "#fad165", "#fbe983", "#b3dc6c", "#7bd148", "#16a765", "#42d692", "#92e1c0", "#9fe1e7", "#9fc6e7", "#4986e7", "#9a9cff", "#b99aff", "#a47ae2", "#cd74e6", "#f691b2", "#cca6ac", "#cabdbf", "#c2c2c2"];
export const PAINTS = ["#9fc6e7", "#92e1c0", "#fad165", "#f691b2", "#b99aff", "#ffad46", "#7bd148", "#9a9cff"]; // new folders get one of these
const PLAIN = "#8f8f8f"; // what Drive says about a folder without a colour
const tint = c => { c = (c || "").toLowerCase(); return c && c !== PLAIN ? c : undefined; };
const online = () => navigator.onLine !== false;

class Sync extends Emitter {
  status = { state: "off", text: "", pending: 0, last: 0 };
  sides = {};        // helper files: name -> { id, md5, seen, size }
  fronts = new Map(); // the PDFs on the screen, one or two: doc id -> PdfDoc. Set by the reader
  open = new Map();  // the PDFs that are open in memory: doc id -> PdfDoc
  tabbed = () => false; // is this doc id open in a tab at all? - set by the tabs
  parked = new Map(); // doc id -> when it was put into the archive here
  waits = () => false; // is this doc id open in a tab, and somebody is using the tabs? - set by the tabs
  progress = new Map(); // doc id -> { kind: "up" | "down", part }
  #timer = 0;
  #running = false;
  #again = false;
  #fails = 0;
  #uploadNow = new Set();
  #left = false;
  #asked = false; // somebody or something wants it now, it is not only the clock
  #all = false;   // also the PDF that is open
  #whole = false; // that is happening right now
  #heard = 0; // when annotations from another device last arrived

  shows(doc) { return this.fronts.has(doc.id); }
  // While a PDF is open, Google Drive waits: nothing may come between the pencil and the page. Everything is saved on this device meanwhile. It goes
  // to Drive when the PDF is left: to the library, to another tab, closed, or when the app goes to the background
  get holds() { return settings.syncWhen !== "write" && this.fronts.size > 0 && !document.hidden; }
  kept(doc) { return this.holds && this.shows(doc) && !this.#whole; }
  atOnce() { this.#all = true; this.kick(); } // "Sync now"

  async start() {
    this.sides = (await db.get("kv", "sides")) || {};
    this.status.last = (await db.get("kv", "lastSync")) || 0;
    this.kick = debounce(() => this.run(true), 400);
    lib.on("kick", () => this.kick());
    lib.on("ink", id => { // big notebooks wait for a longer pause, their file takes longer to send
      const size = this.sides[`${lib.docs.get(id)?.driveId}.ink`]?.size || 0;
      this.#soon(document.hidden ? 0 : Math.min(20000, 1800 + size / 400)); // in the background there may be little time left
    });
    tags.on("due", () => this.#soon(1200));
    auth.on("change", () => this.kick());
    addEventListener("online", () => this.kick());
    addEventListener("offline", () => this.#set("offline"));
    addEventListener("focus", () => this.kick());
    document.addEventListener("visibilitychange", () => { this.kick(); if (document.hidden) this.kick.flush(); });
    this.run(true);
  }
  kick = () => {};
  #polite = 0;
  #soon(ms) { clearTimeout(this.#timer); this.#timer = setTimeout(() => this.run(), ms); }
  #set(state, text = "") {
    this.status = { ...this.status, state, text, pending: this.pending() };
    this.emit("status", this.status);
  }
  pending() {
    let n = 0;
    for (const d of lib.docs.values()) if (!this.kept(d) && (d.up || d.trash || d.rename || (d.driveId && (d.moved || this.#inkDue(d) || this.#pdfDue(d))))) n++;
    for (const f of lib.folders.values()) if ((f.up && !f.wait) || f.rename || f.moved || f.paint) n++;
    return n + (tags.due ? 1 : 0);
  }
  #inkDue(d) { return (d.inkRev || 0) !== (d.inkPushed || 0); }
  #pdfDue(d) { return d.edited && settings.publish === "close" || !!d.small || this.#uploadNow.has(d.id); }

  // ---------- the loop ----------
  async run(asked = false) {
    if (asked) this.#asked = true;
    if (this.#running) { this.#again = true; return; }
    clearTimeout(this.#timer);
    if (this.holds && !this.#asked) return; // whoever leaves the PDF asks again
    if (!ink.rests() && !document.hidden && (this.holds || this.#polite++ < 60)) return this.#soon(500); // somebody writes: that comes first, for half a minute at most
    this.#polite = 0;
    if (!auth.connected && !(auth.expired && (await auth.quietly()))) return this.#set(auth.who || lib.root ? "auth" : "off");
    if (this.#running) return;
    if (!online()) return this.#set("offline");
    this.#running = true;
    this.#asked = false;
    this.#whole = this.#all;
    this.#all = false;
    // Look often while another device is writing, less often when nothing happens
    let wait = document.hidden ? 60000 : Date.now() - this.#heard < 90000 ? 3000 : this.fronts.size ? 8000 : 15000;
    try {
      let more = false;
      const job = async () => { more = await this.#pass(); };
      if (navigator.locks) {
        const got = await navigator.locks.request("inkshelf-sync", { ifAvailable: true }, async lock => { if (!lock) return false; await job(); return true; });
        if (!got) { this.#set("ok"); wait = 5000; } // another window is syncing for us
      } else await job();
      if (more) wait = 300;
      this.#fails = 0;
    } catch (e) {
      if (e instanceof AuthNeeded) { this.#set("auth", e.message); wait = 0; }
      else if (e instanceof Offline) { this.#set("offline"); wait = 15000; }
      else { console.error("sync", e); this.#fails++; this.#set("error", e.message); wait = Math.min(300000, 8000 * 2 ** this.#fails); }
    } finally { this.#running = this.#whole = false; }
    if (this.#again) { this.#again = false; wait = 500; }
    if (wait) this.#soon(wait);
  }
  async #pass() {
    if (this.pending()) this.#set("busy", "Syncing");
    await this.folders();
    await this.pull();
    await this.#pushFolders();
    const docs = [...lib.docs.values()];
    await pool(docs.filter(d => d.trash), 4, d => this.#each(d, () => this.#trash(d)));
    for (const d of docs) if (d.up && !d.trash && !this.kept(d) && (!d.shrink || this.fronts.size)) await this.#each(d, () => this.#firstUpload(d)); // one that is just being made smaller comes a little later
    for (const d of docs) if (d.rename && d.driveId) await this.#each(d, async () => { const name = d.rename; await drive.patch(d.driveId, { name }); if (d.rename === name) await lib.save(d, { rename: undefined }); });
    await pool(docs.filter(d => d.moved && d.driveId && !d.trash), 4, d => this.#each(d, () => this.#pushMove(d)));
    await this.#pushTags();
    for (const d of docs) if (d.driveId && this.#inkDue(d) && !this.kept(d)) await this.#each(d, () => this.#pushInk(d));
    for (const d of docs) if (d.driveId && (d.textRev || 0) !== (d.textPushed || 0) && !this.kept(d)) await this.#each(d, () => this.#pushText(d));
    for (const d of docs) if (d.driveId && d.has && !d.stale && d.md5 && d.fileMd5 && d.md5 !== d.fileMd5) await this.#each(d, () => this.#checkContent(d));
    for (const d of docs) if (d.stale && d.has && d.driveId && !this.shows(d) && !lib.archived(d) && (this.#pdfDue(d) || d.pin || settings.offlineAll || d.size < 30e6)) { if (this.#busy()) { this.#again = true; break; } await this.#each(d, () => this.download(d)); }
    for (const d of docs) if (d.driveId && this.#pdfDue(d) && this.#canPublish(d)) { if (this.#busy()) { this.#again = true; break; } await this.#each(d, () => this.publish(d)); }
    for (const d of docs) if (this.#parkable(d)) await lib.dropFile(d);
    this.status.last = Date.now();
    db.put("kv", "lastSync", this.status.last);
    this.#set(docs.some(d => d.err) ? "warn" : "ok");
    return this.#background(docs);
  }
  // In the archive a PDF is only in Google Drive. Its copy on this device goes as soon as Drive has everything and nobody reads it
  #parkable(d) {
    return d.has && !!d.driveId && !d.trash && !d.up && !d.moved && !d.rename && !d.err && !d.shrink && !this.#inkDue(d) && !this.#pdfDue(d) && (d.textRev || 0) === (d.textPushed || 0) && lib.archived(d)
      && !this.shows(d) && !this.open.has(d.id) && !this.tabbed(d.id) && !this.progress.has(d.id) && Date.now() - (this.parked.get(d.id) || 0) > 9000; // a moment for "Undo"
  }
  async archive() { // its folder, made when it is needed for the first time
    const old = lib.archive;
    if (old) return old.id;
    const f = { id: "L" + uid(12), name: "Archive", parent: lib.root, up: true, arch: true, color: "#c2c2c2" };
    lib.folders.set(f.id, f);
    await lib.saveFolders();
    this.kick();
    return f.id;
  }
  // One PDF's problem must not stop the others.
  async #each(doc, fn) {
    try {
      await fn();
      if (doc.err && lib.docs.has(doc.id)) await lib.save(doc, { err: undefined });
    } catch (e) {
      if (!(e instanceof DriveError) || e.status === 401) throw e;
      if (e.status === 404 && doc.driveId) { await this.#lost(doc); return; }
      console.warn(doc.name, e);
      if (lib.docs.has(doc.id)) await lib.save(doc, { err: e.status === 403 && /quota/i.test(e.reason + e.message) ? FULL : e.message });
    }
  }
  // Fetch what other devices know, quietly, a few seconds at a time. True when there is more to fetch.
  async #background(docs) {
    if (this.#busy()) return true;
    const until = Date.now() + 6000, stop = () => this.#again || this.holds || Date.now() > until;
    for (const [name, side] of Object.entries(this.sides)) {
      if (side.md5 === side.seen || !name.endsWith(".text")) continue;
      const d = lib.byDrive(name.slice(0, -5));
      if (!d) continue;
      if (stop()) return true;
      await this.#each(d, () => this.#pullText(d, side));
    }
    const writing = [...this.fronts.keys()].some(id => Date.now() - (lib.docs.get(id)?.touched || 0) < 15000); // somebody writes: large downloads can wait
    for (const d of docs.filter(d => d.driveId && !d.has && (d.pin || settings.offlineAll) && !d.trash && !d.err && !lib.archived(d)).sort((a, b) => (b.added || 0) - (a.added || 0))) {
      if (d.pin === "new" && !settings.offlineAll && (writing || !(await this.#room(d.size)))) continue;
      if (stop()) return true;
      await this.#each(d, () => this.download(d));
    }
    if (this.status.state === "busy") this.#set("ok");
    return false;
  }

  // ---------- folders ----------
  #making = null;
  folders() { return lib.root && lib.data ? Promise.resolve() : (this.#making ||= this.#folders().finally(() => { this.#making = null; })); }
  async #folders() {
    let root = lib.root;
    if (!root) {
      const [found] = [...(await drive.findMarked("root")), ...(await drive.findNamed(APP_FOLDER, "root"))];
      root = (found || (await drive.createFolder(APP_FOLDER, "root", "root"))).id;
      if (found && !found.appProperties?.inkshelf) await drive.patch(root, { appProperties: { inkshelf: "root" } });
    }
    await this.useFolder(root);
  }
  // Somebody else signed in on this device: PDFs of the other account leave (unsent work is kept here), then a fresh start
  async newAccount() {
    for (const d of [...lib.docs.values()]) if (d.driveId) await this.#lost(d);
    const own = [...lib.docs.values()].flatMap(d => lib.path(d.parent)).filter(f => f.up); // folders that are only here stay with their PDFs
    lib.root = lib.data = "";
    lib.folders = new Map(own.map(f => [f.id, { ...f, wait: true }]));
    this.sides = {};
    await db.del("kv", "changes");
    await lib.saveFolders();
    await tags.newAccount();
  }
  async useFolder(root) {
    if (/^backup/.test((await drive.get(root)).appProperties?.inkshelf)) throw new Error("This folder is the backup. Choose another one.");
    const [data] = await drive.findNamed(DATA_FOLDER, root);
    lib.data = (data || (await drive.createFolder(DATA_FOLDER, root))).id;
    const top = { id: root, name: (await drive.get(root)).name, parent: "" };
    lib.root = root;
    lib.folders = new Map([[root, top], ...[...lib.folders.values()].filter(f => f.up).map(f => [f.id, f])]); // folders made before signing in come along
    this.sides = {};
    await db.del("kv", "changes");
    await lib.saveFolders();
    await tags.touch();
  }

  // ---------- Drive -> here ----------
  #news = false; // reading what has changed since the last time: a PDF that is not known yet is a new one, not just an old one that this device has never seen
  #came = []; // new PDFs that no InkShelf has put there: from the Share menu of another app, or by hand in Google Drive
  #mydrive = ""; // the id of My Drive itself
  // Tells about them. "arrived": they are in the library now. "nearby": saved to the top of My Drive a moment ago, where the Share menu puts a PDF when no folder is chosen
  async #announce(changed) {
    if (this.#came.length) this.emit("arrived", this.#came.filter(d => lib.docs.has(d.id)));
    const now = Date.now(), near = changed.filter(f => !f.trashed && f.mimeType === PDF && f.ownedByMe && f.parents?.length && !lib.folders.has(f.parents[0]) && !lib.byDrive(f.id) && now - Date.parse(f.createdTime) < 15 * 60e3 && ![...lib.docs.values()].some(d => d.src === f.id));
    if (!near.length || near.length > 3) return;
    this.#mydrive ||= (await drive.get("root")).id;
    const top = near.filter(f => f.parents[0] === this.#mydrive);
    if (top.length) this.emit("nearby", top);
  }
  // A PDF of the person's own goes into the library as it is, without a copy
  async takeIn(f, folder) {
    await this.folders();
    const to = await this.#real(folder), doc = await this.#file(await drive.patch(f.id, {}, { addParents: to, removeParents: f.parents?.[0] }));
    if (settings.keepNew && !doc.pin) await lib.save(doc, { pin: "new" });
    return doc;
  }
  async pull(full = false) {
    let token = full || (await db.get("kv", "reads")) !== READS ? null : await db.get("kv", "changes");
    if (token) {
      try {
        const changed = [];
        for (;;) {
          const r = await drive.changes(token);
          changed.push(...r.changes.map(c => (c.removed ? { id: c.fileId, trashed: true } : c.file)).filter(Boolean));
          token = r.nextPageToken || r.newStartPageToken;
          if (!r.nextPageToken) break;
        }
        this.#news = true;
        this.#came = [];
        try { await this.#applyAll(changed); } finally { this.#news = false; }
        await db.put("kv", "changes", token);
        this.#announce(changed).catch(e => console.warn("new in Drive", e));
        if (this.#left) { // another device chose a different app folder
          this.#left = false;
          const [other] = (await drive.findMarked("root")).filter(f => f.id !== lib.root);
          if (other) { await this.useFolder(other.id); this.emit("notice", `The app folder is now "${other.name}".`); return this.pull(true); }
        }
        await this.#readInk();
        await this.#readTags();
        return;
      } catch (e) {
        if (!(e instanceof DriveError) || ![400, 404, 410].includes(e.status)) throw e;
      }
    }
    // First time on this device, or the bookmark expired: read the whole library once.
    this.#set("busy", "Reading your library");
    token = await drive.startToken();
    if (!lib.folders.has(lib.root)) lib.folders.set(lib.root, { id: lib.root, name: APP_FOLDER, parent: "" });
    const dirs = new Set([lib.root]), seen = new Set(await this.#tree([lib.root], dirs));
    for (const f of [...lib.folders.values()]) if (!dirs.has(f.id) && !f.up) lib.folders.delete(f.id);
    await lib.saveFolders();
    for (const d of [...lib.docs.values()]) if (d.driveId && !seen.has(d.driveId)) await this.#lost(d);
    const sides = {};
    for (const f of await drive.inData(lib.data)) await this.#side(f, sides);
    for (const n in this.sides) if (!sides[n]) delete this.sides[n];
    await db.put("kv", "changes", token);
    await db.put("kv", "reads", READS);
    await this.#readTags();
    await this.#readInk();
  }
  async #tree(ids, dirs) {
    const seen = [];
    while (ids.length) {
      const batch = ids.splice(0, 40), next = [], found = [], known = new Map([...lib.docs.values()].map(d => [d.driveId || d.was, d]));
      for (const f of await drive.inFolders(batch)) {
        if (f.id === lib.data) continue;
        if (f.mimeType === FOLDER) { this.#folder(f); dirs?.add(f.id); next.push(f.id); }
        else { seen.push(f.id); const d = this.#read(f, known.has(f.id) ? this.#known(f.id, known.get(f.id)) : null); if (d) found.push(d); }
      }
      if (found.length) await lib.saveMany(found);
      ids.push(...next);
    }
    await lib.saveFolders();
    return seen;
  }
  // The order matters: a PDF can be listed before the folder it was moved into, or after the one it was moved out of.
  async #applyAll(list) {
    const isDir = f => f.mimeType === FOLDER || lib.folders.has(f.id), files = list.filter(f => !isDir(f));
    let dirs = list.filter(isDir), more = true;
    while (more && dirs.length) { // folders that are inside now, parents before children
      more = false;
      const rest = [];
      for (const f of dirs) if (!f.trashed && (f.id === lib.root || lib.folders.has(f.parents?.[0]))) { await this.#apply(f); more = true; } else rest.push(f);
      dirs = rest;
    }
    for (const f of files) await this.#apply(f);
    for (const f of dirs) await this.#apply(f); // folders that went away
  }
  // Takes over what Drive says about a folder. A name or place that was changed here and not sent yet stays.
  #folder(f) {
    const old = lib.folders.get(f.id), at = f.parents[0], away = old?.moved && old.parent !== at && lib.folders.has(old.parent);
    lib.folders.set(f.id, { id: f.id, name: old?.rename ? old.name : f.name, parent: away ? old.parent : at, ...(old?.rename && { rename: true }), ...(away && { moved: at }), ...(old?.paint ? { color: old.color, paint: true } : { color: tint(f.folderColorRgb) }), ...(f.appProperties?.inkshelf === "archive" && { arch: true }) });
  }
  // A folder is gone from Drive, and everything in it. What was only put there on this device goes back or to the top.
  async #dropFolder(id) {
    lib.folders.delete(id);
    for (const f of [...lib.folders.values()]) if (f.parent === id) {
      if (f.up) f.parent = lib.root;
      else if (f.moved) { f.parent = f.moved; delete f.moved; }
      else await this.#dropFolder(f.id);
    }
    for (const d of [...lib.docs.values()]) if (d.parent === id) {
      if (!d.driveId) await lib.save(d, { parent: lib.root });
      else if (d.moved) await lib.save(d, { parent: d.moved, moved: undefined });
      else await this.#lost(d);
    }
  }
  async #apply(f) {
    if (f.id === lib.data) return;
    const parent = f.parents?.[0], inside = !f.trashed && lib.folders.has(parent);
    if (f.id === lib.root) {
      if (f.trashed) throw new Error("The app folder in Google Drive was deleted. Restore it from Drive's trash, or choose another folder in Settings.");
      if (f.appProperties?.inkshelf !== "root") this.#left = true;
      return;
    }
    if (!f.trashed && parent === lib.data) return this.#side(f, this.sides);
    if (f.trashed) for (const n in this.sides) if (this.sides[n].id === f.id) delete this.sides[n];
    if (f.mimeType === FOLDER || lib.folders.has(f.id)) {
      const known = lib.folders.get(f.id);
      if (inside) { this.#folder(f); await lib.saveFolders(); if (!known) await this.#tree([f.id]); }
      else if (known) { await this.#dropFolder(f.id); await lib.saveFolders(); }
      return;
    }
    if (inside && f.mimeType === PDF) await this.#file(f);
    else { const d = lib.byDrive(f.id); if (d) await this.#lost(d); }
  }
  async #file(f) {
    const doc = this.#read(f, this.#known(f.id));
    return doc ? lib.save(doc) : lib.byDrive(f.id);
  }
  // Takes over what Drive says about a PDF. Returns its record, or null when nothing changed.
  #read(f, known) {
    const doc = known || { id: "D" + f.id, driveId: f.id, added: Date.parse(f.createdTime) || Date.now(), inkRev: 0, inkPushed: 0, ...(this.#news && settings.keepNew && { pin: "new" }) };
    if (!known) for (const n of [".ink", ".text"]) if (this.sides[f.id + n]?.seen) { this.sides[f.id + n].seen = undefined; this.#saveSides(); } // it was here before, left the folder and came back: read its annotations and text again
    if (!known && this.#news && !f.appProperties?.src && f.appProperties?.inkshelf !== "pdf") this.#came.push(doc);
    const at = f.parents?.[0], away = doc.moved && doc.parent !== at && lib.folders.has(doc.parent); // put into another folder here, and Drive does not know yet
    const now = { name: doc.rename || f.name, parent: away ? doc.parent : at, moved: away ? at : undefined, size: +f.size, md5: f.md5Checksum, mtime: Date.parse(f.modifiedTime), thumb: f.thumbnailLink, src: f.appProperties?.src, readOnly: f.capabilities?.canEdit === false || undefined };
    const same = known && Object.keys(now).every(k => k === "thumb" || doc[k] === now[k]);
    Object.assign(doc, now);
    if (!known && doc.pin && lib.archived(doc)) delete doc.pin;
    return same ? null : doc;
  }
  // Gone from the Drive folder: deleted, or moved out of it. If this device still has work that was never uploaded, keep it here.
  async #lost(doc) {
    if (doc.trash) return; // deleted here: #trash finishes that
    if (this.shows(doc) || (doc.has && (doc.edited || this.#inkDue(doc)))) {
      const gone = `no longer in the folder "${lib.folders.get(lib.root)?.name || APP_FOLDER}" in Google Drive`;
      await lib.save(doc, { driveId: undefined, was: doc.driveId, local: true, up: false, moved: undefined, rename: undefined, md5: undefined, fileMd5: undefined, err: undefined, note: `This PDF is ${gone}. It is kept on this device.` });
      this.emit("notice", `"${cleanName(doc.name)}" is ${gone}. It is kept on this device.`);
    } else await lib.forget(doc);
  }
  // The PDF in the library for a file in Drive. One that was kept here after it had gone from Drive is joined to it again when it comes back.
  #known(id, doc = lib.byDrive(id) || [...lib.docs.values()].find(d => d.was === id)) {
    if (doc?.was) Object.assign(doc, { driveId: id, was: undefined, local: false, up: false, note: undefined, fileMd5: "?", inkRev: (doc.inkRev || 0) + 1 }); // "?": compare the PDF itself; and send the annotations
    return doc;
  }
  async #side(f, into) {
    const old = this.sides[f.name], entry = { id: f.id, md5: f.md5Checksum, size: +f.size, seen: old?.id === f.id ? old.seen : undefined };
    if (into[f.name] && into[f.name].id !== f.id) { // two devices created it at the same moment: keep the lower id, merge the other
      const [keep, drop] = into[f.name].id < f.id ? [into[f.name], entry] : [entry, into[f.name]];
      (keep.also ||= []).push({ id: drop.id, size: drop.size });
      keep.seen = undefined;
      into[f.name] = this.sides[f.name] = keep;
    } else into[f.name] = this.sides[f.name] = entry;
    await this.#saveSides();
  }
  #saveSides = debounce(() => db.put("kv", "sides", this.sides), 100);

  // ---------- annotations ----------
  async #readInk() {
    for (const [name, side] of Object.entries(this.sides)) {
      if (side.md5 === side.seen || !name.endsWith(".ink")) continue;
      const d = lib.byDrive(name.slice(0, -4));
      if (d) await this.#each(d, () => this.#pullInk(d, side));
    }
  }
  async #pullInk(doc, side) {
    const model = await lib.model(doc);
    let give = false;
    for (const s of [side, ...(side.also || [])]) {
      let json;
      try { json = await ungzJSON(await drive.bytes(s.id, s.size)); } catch (e) { if (e instanceof DriveError || e instanceof Offline || e instanceof AuthNeeded) throw e; console.warn("unreadable annotation file", e); continue; }
      give = model.merge(json).give || give;
    }
    if (model.dirty.size) this.#heard = Date.now();
    await lib.saveModel(doc, model);
    if (give || side.also) await lib.save(doc, { inkRev: (doc.inkRev || 0) + 1 });
    side.seen = side.md5;
    await this.#saveSides();
    this.#pictures(doc, model).catch(() => {});
    if (!this.shows(doc)) lib.release(doc);
  }
  async #pushInk(doc) {
    const name = `${doc.driveId}.ink`;
    let side = this.sides[name];
    if (side && side.md5 !== side.seen) await this.#pullInk(doc, side);
    const model = await lib.flush(doc), rev = doc.inkRev || 0;
    for (const o of model.living("img")) { await this.#pushPicture(doc, o.a); if (o.of) await this.#pushPicture(doc, o.of.a); } // of: the whole picture, when it was cropped in its box
    await lib.prune(doc, model);
    await ink.pause();
    const body = fromBytes(await gzInk(model.toJSON()));
    let r;
    try {
      r = await drive.upload({ id: side?.id, meta: side ? {} : { name, parents: [lib.data] }, body, type: GZ });
    } catch (e) {
      if (!side || e.status !== 404) throw e;
      delete this.sides[name];
      r = await drive.upload({ meta: { name, parents: [lib.data] }, body, type: GZ });
    }
    for (const extra of side?.also || []) drive.trash(extra.id).catch(() => {});
    this.sides[name] = { id: r.id, md5: r.md5Checksum, seen: r.md5Checksum, size: +r.size };
    await this.#saveSides();
    await lib.save(doc, { inkPushed: rev });
    if (!this.shows(doc)) lib.release(doc);
  }
  async #pushPicture(doc, id) {
    const a = await db.get("assets", id);
    if (!a || a.up) return;
    await drive.upload({ meta: { name: `${doc.driveId}.img.${id}`, parents: [lib.data] }, body: fromBytes(new Uint8Array(a.buf)), type: a.type });
    await db.update("assets", id, x => x && { ...x, up: true });
  }
  async #pictures(doc, model) {
    for (const o of model.living("img")) await this.picture(doc, o.a);
  }
  // A picture used on a page; fetched from Drive the first time this device needs it
  async picture(doc, id) {
    const a = await db.get("assets", id);
    if (a) return unpacked(a);
    const side = this.sides[`${doc.driveId}.img.${id}`];
    if (!side || !auth.connected || !online()) return null;
    const pic = { id, doc: doc.id, type: "image/jpeg", buf: (await drive.bytes(side.id, side.size)).buffer, up: true };
    await db.put("assets", id, pic);
    lib.emit("picture", id);
    return unpacked(pic);
  }

  // ---------- tags: one file for all PDFs. A problem with it must not stop anything else ----------
  async #tagFile(work) {
    try { await work(); } catch (e) {
      if (!(e instanceof DriveError) || e.status === 401) throw e;
      console.warn("tags", e);
      if (e.status === 404) { delete this.sides[TAGS]; await tags.touch(); await this.#saveSides(); } // somebody has deleted it: this device writes it again
    }
  }
  #readTags() {
    return this.#tagFile(async () => {
      const side = this.sides[TAGS];
      if (!side || side.md5 === side.seen) return;
      for (const s of [side, ...(side.also || [])]) {
        let theirs;
        try { theirs = await ungzJSON(await drive.bytes(s.id, s.size)); } catch (e) { if (e instanceof DriveError || e instanceof Offline || e instanceof AuthNeeded) throw e; console.warn("unreadable tags", e); continue; }
        if (await tags.merge(theirs)) this.#heard = Date.now();
      }
      if (side.also) await tags.touch(); // two devices had made one: what is written now has everything, and the other one goes
      side.seen = side.md5;
      await this.#saveSides();
    });
  }
  async #pushTags() {
    await tags.settle();
    if (!tags.due) return;
    await this.#tagFile(async () => {
      await this.#readTags();
      const side = this.sides[TAGS], { rev } = tags;
      const r = await drive.upload({ id: side?.id, meta: side ? {} : { name: TAGS, parents: [lib.data] }, body: fromBytes(await gzJSON(tags.toJSON())), type: GZ });
      for (const extra of side?.also || []) drive.trash(extra.id).catch(() => {});
      this.sides[TAGS] = { id: r.id, md5: r.md5Checksum, seen: r.md5Checksum, size: +r.size };
      await this.#saveSides();
      await tags.told(rev);
    });
  }

  // ---------- text and OCR results ----------
  async #pullText(doc, side) {
    const theirs = await ungzJSON(await drive.bytes(side.id, side.size));
    await lib.saveText(doc, mine => {
      if (!mine.p || (mine.id !== theirs.id && !doc.has)) return theirs;
      if (!mine.c && theirs.c) mine.c = theirs.c;
      if (mine.id !== theirs.id) return theirs.id === doc.base?.id ? theirs : mine; // the PDF was made smaller on another device: its text moved along
      const n = { ...mine, p: mine.p.slice(), o: { ...mine.o } };
      for (const i in theirs.o || {}) if (!n.o[i]) { n.o[i] = theirs.o[i]; n.p[i] = theirs.p[i]; }
      return n;
    }, false);
    if (theirs.c && !(await db.get("thumbs", doc.id))) { await db.put("thumbs", doc.id, await packed(dataBlob(theirs.c))); await lib.save(doc, { coverAt: Date.now() }); }
    side.seen = side.md5;
    await this.#saveSides();
  }
  async #pushText(doc) {
    const name = `${doc.driveId}.text`, side = this.sides[name], rev = doc.textRev || 0;
    if (side && side.md5 !== side.seen) await this.#pullText(doc, side);
    const t = await lib.text(doc);
    if (t?.p) {
      const r = await drive.upload({ id: side?.id, meta: side ? {} : { name, parents: [lib.data] }, body: fromBytes(await gzJSON({ id: t.id, p: t.p, o: t.o, c: t.c, scan: t.scan })), type: GZ });
      this.sides[name] = { id: r.id, md5: r.md5Checksum, seen: r.md5Checksum, size: +r.size };
      await this.#saveSides();
    }
    await lib.save(doc, { textPushed: rev });
  }

  // ---------- the PDFs ----------
  #space = null; // { at, left }
  async #room(size = 0) { // may a new PDF be stored here without somebody asking for it? Not when space gets short, or with a connection that saves data
    if (navigator.connection?.saveData) return false;
    if (!this.#space || Date.now() - this.#space.at > 10000) { const { quota, usage = 0 } = (await navigator.storage?.estimate?.().catch(() => null)) || {}; this.#space = { at: Date.now(), left: quota ? quota - usage - Math.min(2e9, quota * 0.25) : Infinity }; }
    if (size > this.#space.left) return false;
    this.#space.left -= size;
    return true;
  }
  #track(doc, kind) {
    this.progress.set(doc.id, { kind, part: 0 });
    lib.emit("change", doc.id);
    let last = 0;
    return { step: part => { this.progress.set(doc.id, { kind, part }); if (Date.now() - last > 120) { last = Date.now(); this.emit("progress", doc.id); } }, end: () => { this.progress.delete(doc.id); this.emit("progress", doc.id); lib.emit("change", doc.id); } };
  }
  #downloads = new Map();
  #fast = new Map();
  #busy() { return !ink.rests(300) && !document.hidden; } // pen, scroll or pinch: a large transfer waits
  download(doc) {
    if (!this.#downloads.has(doc.id)) this.#downloads.set(doc.id, this.#download(doc).finally(() => this.#downloads.delete(doc.id)));
    return this.#downloads.get(doc.id);
  }
  async #fold(doc, cut) { // annotations stored inside the PDF itself, once. A second pass must not count them again
    if (!cut?.model) return;
    const model = cut.model;
    cut.model = null;
    const m = await lib.model(doc);
    if (m.merge(model).got.length) { await lib.saveModel(doc, m); if (!this.sides[`${doc.driveId}.ink`]) await lib.save(doc, { inkRev: (doc.inkRev || 0) + 1 }); }
  }
  async #store(doc, f, cut, key) {
    await this.#fold(doc, cut);
    const base = { id: cut.id || (await baseId(files.open({ key, size: cut.size }))), size: cut.size, key }, before = doc.base;
    const other = before && before.id !== base.id; // changed by another program: its cover and page count are new
    if (other) { await db.del("thumbs", doc.id); const s = this.sides[`${doc.driveId}.text`]; if (s) s.seen = undefined; }
    await lib.save(doc, { has: true, stale: undefined, base, fileMd5: f.md5Checksum, md5: f.md5Checksum, size: +f.size, pubFp: cut.fp, pubOcr: cut.ocr, small: undefined, ...(other && { pages: undefined, coverAt: Date.now() }) });
    if (before?.key && before.key !== key) files.remove(before.key).catch(() => {});
    navigator.storage?.persist?.();
  }
  async #download(doc) {
    const t = this.#track(doc, "down");
    try {
      const f = await drive.get(doc.driveId);
      const remote = await drive.open(f.id, f.size), cut = await split(remote), key = await files.save(first(remote, cut.size), { onProgress: t.step });
      await this.#store(doc, f, cut, key);
    } finally { t.end(); }
  }
  // The first pages can open before the whole file is stored. The rest arrives in the background, and waits while somebody writes or scrolls.
  openFast(doc) {
    let p = this.#fast.get(doc.id);
    if (!p) { p = this.#openFast(doc).finally(() => this.#fast.delete(doc.id)); this.#fast.set(doc.id, p); }
    return p;
  }
  async #openFast(doc) {
    const running = this.#downloads.get(doc.id);
    if (running) { await running; return { src: files.open(doc.base), finish: Promise.resolve() }; }
    const t = this.#track(doc, "down");
    let live = null;
    try {
      const f = await drive.get(doc.driveId);
      const remote = await drive.open(f.id, f.size, undefined, 1 << 18), cut = await split(remote); // under 256 KB one request is the whole file
      await this.#fold(doc, cut);
      live = spool(first(remote, cut.size), { onProgress: t.step });
      const id = cut.id || await baseId(live);
      cut.id = id;
      await lib.save(doc, { base: { id, size: cut.size, key: live.key } }); // the file is named now; has stays false until every piece is stored
      const finish = this.#finishFast(doc, f, cut, live, t);
      this.#downloads.set(doc.id, finish.finally(() => this.#downloads.delete(doc.id)));
      return { src: live, finish };
    } catch (e) { t.end(); if (live) files.remove(live.key).catch(() => {}); throw e; }
  }
  async #finishFast(doc, f, cut, live, t) {
    try {
      await live.rest(async () => { if (this.#busy()) await ink.pause(8000); });
      await this.#store(doc, f, cut, live.key);
    } catch (e) {
      await files.remove(live.key).catch(() => {});
      throw e;
    } finally { t.end(); }
  }
  // The PDF in Drive is not the version we know. Was it another InkShelf device (same original, other ink), or another program?
  async #checkContent(doc) {
    const mark = readMarker(await drive.tail(doc.driveId, doc.size, 1200)), is = b => !!b && mark?.base === b.size && mark.id === b.id;
    let same = is(doc.base) || is(doc.small);
    if (!mark && !doc.small && doc.size === doc.base.size) {
      const theirs = await drive.tail(doc.driveId, doc.size, 32768), ours = await files.open(doc.base).read(Math.max(0, doc.base.size - 32768), doc.base.size);
      same = theirs.length === ours.length && theirs.every((b, i) => b === ours[i]);
    }
    if (same) return lib.save(doc, { fileMd5: doc.md5, pubFp: mark?.fp || "", pubOcr: mark?.ocr || 0 });
    await lib.save(doc, { stale: true }); // the copy here stays usable until the new version has arrived
    if (this.shows(doc)) this.emit("replaced", doc);
  }
  #canPublish(doc) {
    if (doc.readOnly || !doc.has || doc.stale) return false;
    if (this.#uploadNow.has(doc.id)) return true;
    if (this.kept(doc)) return false;
    if (settings.syncWhen !== "write" && document.hidden && doc.size < 25e6) return true; // the app was left
    // Still open: only after a quiet minute. The one in front also only when it is small enough not to matter
    const front = this.shows(doc);
    return !(front || this.waits(doc.id)) || (Date.now() - (doc.touched || 0) > 75000 && (!front || doc.size < 25e6));
  }
  publishSoon(doc) { this.#uploadNow.add(doc.id); this.kick(); }
  // Rewrites the PDF on Drive as: original + current annotations.
  #publishing = new Map();
  publish(doc) {
    if (!this.#publishing.has(doc.id)) this.#publishing.set(doc.id, this.#publish(doc).finally(() => this.#publishing.delete(doc.id)));
    return this.#publishing.get(doc.id);
  }
  async #publish(doc) {
    const model = await lib.flush(doc), fp = model.fingerprint();
    const text = settings.ocrInPdf ? await lib.text(doc) : null;
    const ocr = text?.id === doc.base.id && text.o && Object.keys(text.o).length ? text.o : null, pubOcr = ocr ? Object.keys(ocr).length : 0;
    const done = async props => { this.#uploadNow.delete(doc.id); await lib.save(doc, { edited: false, ...props }); if (!this.shows(doc)) lib.release(doc); };
    const there = () => !doc.small && fp === (doc.pubFp || "") && pubOcr === (doc.pubOcr || 0);
    if (there()) return done({});
    const now = await drive.get(doc.driveId);
    if (now.trashed) throw new DriveError(404, "trashed", "This PDF was deleted in Google Drive");
    if (now.md5Checksum !== doc.fileMd5) { // never write over a version this device has not seen
      await lib.save(doc, { md5: now.md5Checksum, size: +now.size });
      await this.#checkContent(doc);
      if (doc.stale) return;
      if (there()) return done({}); // another device was faster
    }
    const t = this.#track(doc, "up");
    let own = null;
    try {
      const r = await drive.upload({ id: doc.driveId, body: await this.build(doc, { model, ocr, text, keep: p => (own = p) }), onProgress: t.step });
      await done({ md5: r.md5Checksum, fileMd5: r.md5Checksum, size: +r.size, mtime: Date.parse(r.modifiedTime), pubFp: fp, pubOcr, small: undefined });
      if (model.fingerprint() !== fp) await lib.save(doc, { edited: true }); // written on while uploading
    } catch (e) {
      if (e.needsPassword) return done({ edited: true, err: "Open this PDF once to finish uploading: it needs its password." });
      throw e;
    } finally { t.end(); own?.close(); }
  }
  async still(doc) { await Promise.all([this.#publishing.get(doc.id), this.#downloads.get(doc.id)].map(p => p?.catch(() => {}))); } // no transfer of this PDF is running
  // The finished PDF as a source, for uploading, sharing or saving to this device
  async build(doc, { model, ocr, text, keep } = {}) {
    model ||= await lib.flush(doc);
    if (text === undefined && settings.ocrInPdf) { text = await lib.text(doc); ocr = text?.id === doc.base?.id ? text?.o : null; }
    if (!doc.has) await this.download(doc);
    const base = files.open(doc.base);
    let pdf = this.open.get(doc.id);
    const own = !pdf;
    const mixed = model.get("base")?.b === doc.base.id; // another program has saved this original with annotations of ours in it
    if (own) { pdf = await openPdf(base); if (keep) keep(pdf); }
    if (own) await pdf.adopt(model, doc.base.id); else if (mixed) await pdf.hideAll();
    const pages = ocr && Object.fromEntries(Object.entries(ocr).map(([i, o]) => [i, { ...o, t: text.p[i] }]));
    const tail = await pdf.tail({ base, id: doc.base.id, model, list: pageList(model, pdf.count), ocr: pages, name: doc.name, asset: a => this.picture(doc, a) });
    if (own && !keep) pdf.close();
    return tail.length ? join(base, fromBytes(tail)) : base;
  }
  async #firstUpload(doc) {
    const t = this.#track(doc, "up");
    let own = null;
    try {
      const model = await lib.flush(doc), fp = model.fingerprint(), { name } = doc;
      const body = model.empty ? files.open(doc.base) : await this.build(doc, { keep: p => (own = p) });
      const f = await drive.upload({ meta: { name, parents: [lib.folders.get(doc.parent)?.up ? lib.root : lib.place(doc.parent) || lib.root], appProperties: { inkshelf: "pdf" } }, body, onProgress: t.step });
      const to = lib.place(doc.parent) || lib.root, at = f.parents?.[0] || lib.root; // it may have got another name or folder while it was on its way
      await lib.save(doc, { driveId: f.id, was: undefined, up: false, local: false, note: undefined, rename: doc.name === name ? undefined : doc.name, parent: to, moved: to === at ? undefined : at, md5: f.md5Checksum, fileMd5: f.md5Checksum, size: +f.size, mtime: Date.parse(f.modifiedTime), pubFp: fp, edited: false, inkRev: (doc.inkRev || 0) + (model.empty ? 0 : 1), textRev: (doc.textRev || 0) + ((await lib.text(doc))?.p ? 1 : 0) });
    } finally { t.end(); own?.close(); }
  }
  async #trash(doc) {
    if (doc.driveId) {
      if (doc.trash !== "folder") await drive.trash(doc.driveId).catch(e => { if (e.status !== 404) throw e; }); // else it went with its folder
      const own = Object.keys(this.sides).filter(n => n.startsWith(doc.driveId + ".")), ids = own.map(n => this.sides[n].id);
      for (const n of own) delete this.sides[n];
      await Promise.all(ids.map(id => drive.trash(id).catch(() => {})));
      await this.#saveSides();
    }
    await lib.forget(doc);
  }

  // ---------- things people do ----------
  // Opening a PDF from anywhere in Drive: if it is not in the app's folder yet, copy it there first.
  async adopt(file, folder) {
    if (file.mimeType === SHORTCUT) file = await drive.get(file.shortcutDetails.targetId);
    await this.folders();
    const mine = lib.byDrive(file.id);
    if (mine) return { doc: mine, copied: false };
    if (lib.folders.has(file.parents?.[0])) return { doc: await this.#file(file), copied: false };
    for (const d of lib.docs.values()) if (d.src === file.id && !d.trash) return { doc: d, copied: false };
    const meta = { name: file.name, parents: [await this.#real(folder)], appProperties: { src: file.id, inkshelf: null, of: null, rev: null, old: null } }; // a copy of a backup is not a backup
    let copy;
    try { copy = await drive.copy(file.id, meta); }
    catch (e) {
      if (e.status !== 403 && e.status !== 404) throw e;
      if (file.capabilities?.canDownload === false) throw new Error("The owner of this PDF does not allow copying or downloading it.");
      const t = this.#track({ id: file.id }, "down"); // some shared files can be downloaded but not copied inside Drive
      try { copy = await drive.upload({ meta, body: await drive.open(file.id, file.size), onProgress: t.step }); } finally { t.end(); }
    }
    const doc = await this.#file(copy);
    if (settings.keepNew && !doc.pin) await lib.save(doc, { pin: "new" });
    return { doc, copied: true };
  }
  async toDrive(docs, shrink) { // PDFs that were only on this device. shrink: see shrink.js
    docs = docs.filter(d => d.local && !d.up && !d.trash);
    for (const d of docs) Object.assign(d, { up: true, note: undefined }, shrink && !d.shrink && d.size > 1e6 && { shrink });
    if (docs.length) await lib.saveMany(docs);
    this.kick();
  }
  async rename(doc, name) {
    if (!/\.pdf$/i.test(name)) name += ".pdf";
    const was = cleanName(doc.name);
    await lib.save(doc, { name, unnamed: undefined, rename: doc.driveId ? name : undefined });
    this.kick();
    if (was !== cleanName(name)) import("./covers.js").then(c => c.retitle(doc, was)).catch(e => console.warn("the title on the cover", e));
  }
  // Folders and moves show at once and reach Drive with the next round, also after working offline. A place is a folder id, or "" for the top.
  async move(docs, place) {
    const to = lib.place(place) || lib.root, list = docs.filter(d => (lib.place(d.parent) || lib.root) !== to);
    for (const d of list) {
      if (d.driveId) { const from = d.moved || d.parent; d.moved = from === to ? undefined : from; }
      d.parent = to;
    }
    if (list.length) await lib.saveMany(list);
    this.kick();
  }
  // A colour for a new folder: that of the folder around it, or at the top the one that is used least there
  paintFor(place = "") {
    const up = lib.folders.get(lib.place(place)), n = c => [...lib.folders.values()].filter(f => !lib.place(f.parent) && f.color === c).length;
    return up?.color || PAINTS.reduce((a, b) => (n(b) < n(a) ? b : a));
  }
  async newFolder(name, place = "", wait, more, color = this.paintFor(place)) { // wait: it is made in Drive as soon as something in it goes there. more: others follow at once, the last one stores them all
    const f = { id: "L" + uid(12), name, parent: lib.place(place) || lib.root, up: true, ...(color && { color }), ...(wait && { wait }) };
    lib.folders.set(f.id, f);
    if (more) return f.id;
    await lib.saveFolders();
    this.kick();
    return f.id;
  }
  async renameFolder(id, name) {
    const f = lib.folders.get(id);
    if (!f || f.name === name) return;
    f.name = name;
    if (!f.up) f.rename = true;
    await lib.saveFolders();
    this.kick();
  }
  async paintFolder(id, color) { // "" takes the colour away
    const f = lib.folders.get(id);
    if (!f || (f.color || "") === color) return;
    f.color = color || undefined;
    if (!f.up) f.paint = true;
    await lib.saveFolders();
    this.kick();
  }
  async moveFolder(id, place) {
    const f = lib.folders.get(id), to = lib.place(place) || lib.root;
    if (!f || (lib.place(f.parent) || lib.root) === to || lib.inside(id).has(to)) return false; // not into itself
    if (!f.up) { const from = f.moved || f.parent; if (from === to) delete f.moved; else f.moved = from; }
    f.parent = to;
    await lib.saveFolders();
    this.kick();
    return true;
  }
  // The folder and everything in it. In Drive one move to the trash is enough, except for folders and PDFs that are still elsewhere there.
  async removeFolder(id) {
    const all = lib.inside(id), docs = [...lib.docs.values()].filter(d => all.has(d.parent) && !d.trash);
    for (const i of all) { const f = lib.folders.get(i); if (f && !f.up && (i === id || f.moved)) await drive.trash(i).catch(e => { if (e.status !== 404) throw e; }); }
    for (const d of docs) if (d.driveId) d.trash = d.moved ? true : "folder"; else await lib.forget(d);
    await lib.saveMany(docs.filter(d => d.driveId));
    for (const i of all) lib.folders.delete(i);
    await lib.saveFolders();
    this.kick();
  }
  #became = new Map(); // id on this device -> id in Drive, for whatever still holds the old one
  now(id) { return this.#became.get(id) || id; }
  #dirs = Promise.resolve();
  #pushFolders() { return (this.#dirs = this.#dirs.catch(() => {}).then(() => this.#sendFolders())); } // one after the other
  #wanted(id) { // this folder has to be in Drive, and the ones around it
    let n = 0;
    for (const f of lib.path(id)) if (f.wait) { delete f.wait; n++; }
    return n;
  }
  async #sendFolders() {
    if ([...lib.folders.values()].some(f => f.wait)) {
      const places = new Set([...lib.docs.values()].filter(d => !d.trash && (d.up || d.driveId)).map(d => d.parent));
      for (const f of lib.folders.values()) if (f.id !== lib.root && !f.wait) places.add(f.parent);
      if ([...places].reduce((n, id) => n + this.#wanted(id), 0)) await lib.saveFolders();
    }
    const tried = new Set(), next = () => [...lib.folders.values()].find(f => ((f.up && !f.wait) || f.rename || f.moved || f.paint) && !tried.has(f.id) && !lib.folders.get(f.parent)?.up); // parents before children
    for (let f; (f = next()); ) {
      tried.add(f.id);
      try { await (f.up ? this.#makeFolder(f) : this.#changeFolder(f)); } catch (e) {
        if (!(e instanceof DriveError) || e.status === 401 || e.status === 429 || e.status >= 500) throw e;
        console.warn(f.name, e);
        if (f.up) { // tried again with every round, reported once
          if (f.err !== e.message) this.emit("notice", `The folder "${f.name}" could not be created in Google Drive: ${e.message}`);
          f.err = e.message;
        } else { // Drive does not allow it: back to how it is there
          delete f.rename;
          delete f.moved;
          delete f.paint;
          await db.del("kv", "changes");
          this.#again = true;
          this.emit("notice", `The folder "${f.name}" could not be changed in Google Drive: ${e.message}`);
        }
        await lib.saveFolders();
      }
    }
  }
  async #makeFolder(f) {
    f.make ||= await drive.newId();
    await lib.saveFolders();
    const { id: old, name, make: id } = f, to = lib.place(f.parent) || lib.root;
    const got = await drive.createFolder(name, to, f.arch ? "archive" : null, id, f.color).catch(e => { if (e.status !== 409) throw e; }); // 409: it was created before, only the answer got lost
    this.#became.set(old, id);
    const now = lib.folders.get(old), docs = [...lib.docs.values()].filter(d => d.parent === old);
    if (!now) { drive.trash(id).catch(() => {}); return; } // deleted here in the meantime
    for (const d of docs) d.parent = id;
    if (docs.length) await lib.saveMany(docs);
    for (const k of lib.folders.values()) if (k.parent === old) k.parent = id;
    lib.folders.delete(old);
    lib.folders.set(id, { id, name: now.name, parent: lib.place(now.parent) || lib.root, ...(now.color && { color: now.color, ...(tint(got?.folderColorRgb) !== now.color && { paint: true }) }), ...(now.arch && { arch: true }) });
    if (now.name !== name) lib.folders.get(id).rename = true;
    if ((lib.place(now.parent) || lib.root) !== to) lib.folders.get(id).moved = to;
    this.emit("folder", { old, id });
    await lib.saveFolders();
  }
  async #changeFolder(f) {
    const { id, name, parent, moved, color, paint } = f, to = lib.place(parent) || lib.root;
    const got = await drive.patch(id, { ...(f.rename && { name }), ...(paint && { folderColorRgb: color || PLAIN }) }, moved && moved !== to ? { addParents: to, removeParents: moved } : {});
    const now = lib.folders.get(id);
    if (!now) return;
    if (paint && now.color === color) { delete now.paint; now.color = tint(got.folderColorRgb) ?? (got.folderColorRgb ? undefined : color); }
    if (now.name === name) delete now.rename;
    if (now.parent === parent) delete now.moved; else if (moved) now.moved = to;
    await lib.saveFolders();
  }
  async #pushMove(d) {
    const to = lib.place(d.parent) || lib.root, from = d.moved;
    if (lib.folders.get(to)?.up) return; // its folder is not in Drive yet
    try { if (to !== from) await drive.patch(d.driveId, {}, { addParents: to, removeParents: from }); } catch (e) {
      if (![400, 403, 404].includes(e.status) || (e.status === 404 && !e.message.includes(to))) throw e;
      await lib.save(d, { parent: from, moved: undefined });
      if (e.status === 404) { await db.del("kv", "changes"); this.#again = true; } // that folder is gone
      return this.emit("notice", `"${cleanName(d.name)}" could not be moved in Google Drive: ${e.message}`);
    }
    await lib.save(d, { moved: (lib.place(d.parent) || lib.root) === to ? undefined : to });
  }
  // ----- a whole folder from somewhere else in Drive -----
  // Looks through it: { dirs: [{ id, name, up: index of the folder around it, n: PDFs in and below it }], files: [{ file, dir }], bytes, more }
  async survey(id, name, { signal, onProgress, max = 3000 } = {}) {
    const dirs = [{ id, name, up: -1, n: 0 }], files = [], seen = new Set([id]);
    let bytes = 0, more = false, links = [];
    const take = (f, target, type, dir) => {
      if (seen.has(target) || lib.folders.has(target)) return;
      seen.add(target);
      if (type === FOLDER) dirs.push({ id: target, name: f.name, up: dir, n: 0 });
      else { files.push({ file: f, id: target, dir }); bytes += +f.size || 0; }
    };
    for (let i = 0; i < dirs.length && !more; ) { // one level after the other, so that every folder comes after the one around it
      const level = dirs.slice(i), at = i, found = [];
      i = dirs.length;
      await pool(level.keys(), 5, async k => { if (signal?.aborted) return; found[k] = await drive.allIn(level[k].id); onProgress?.(files.length + dirs.length + found.reduce((n, l) => n + (l?.length || 0), 0)); });
      if (signal?.aborted) return null;
      found.forEach((list, k) => { for (const f of list) if (f.mimeType === SHORTCUT) links.push([f, at + k]); else take(f, f.id, f.mimeType, at + k); });
      if (dirs.length === i) { // shortcuts last: what is really in here keeps its own place
        for (const [f, dir] of links) if ([FOLDER, PDF].includes(f.shortcutDetails?.targetMimeType)) take(f, f.shortcutDetails.targetId, f.shortcutDetails.targetMimeType, dir);
        links = [];
      }
      more = files.length > max || dirs.length > max;
    }
    for (const f of files) for (let d = f.dir; d >= 0; d = dirs[d].up) dirs[d].n++;
    return { dirs, files, bytes, more };
  }
  // Copies what survey() found, with its folders. Folders of the same name are filled up, PDFs that were copied before are left alone.
  async copyFolder({ dirs, files }, place, { signal, onProgress } = {}) {
    await this.folders();
    const ids = [], top = await this.#real(place), bad = [], docs = [];
    let done = 0, ended = null;
    for (const [i, d] of dirs.entries()) {
      if (!d.n || signal?.aborted) continue; // nothing to read in there
      const parent = i ? ids[d.up] : top, twin = [...lib.folders.values()].find(f => !f.up && f.name === d.name && (lib.place(f.parent) || lib.root) === parent && f.id !== lib.root);
      if (twin) { ids[i] = twin.id; continue; }
      const f = await drive.createFolder(d.name, parent);
      lib.folders.set(f.id, { id: f.id, name: f.name, parent });
      await lib.saveFolders();
      ids[i] = f.id;
    }
    onProgress?.(0);
    await pool(files, 3, async ({ file, dir }) => {
      if (signal?.aborted) return;
      try { const { doc, copied } = await this.adopt(file, ids[dir]); if (copied) docs.push(doc); } catch (e) {
        if (!(e instanceof DriveError) && (e instanceof AuthNeeded || e instanceof Offline)) throw e;
        bad.push({ name: cleanName(file.name), why: e.message });
      }
      onProgress?.(++done);
    }).catch(e => { ended = e; });
    return { folder: lib.place(ids[0]), docs, copied: docs.length, bad, ended };
  }

  // The same folder as Drive knows it. One that exists only here is created there first.
  async #real(place) {
    if (lib.folders.get(place)?.up) { this.#wanted(place); await this.#pushFolders(); }
    return lib.place(this.now(place)) || lib.root;
  }
  async remove(doc) {
    if (doc.driveId) { await lib.save(doc, { trash: true }); this.kick(); } else await lib.forget(doc);
  }
  async everything() { await db.del("kv", "changes"); this.#fails = 0; return this.run(); }
  async disconnect() {
    await auth.disconnect();
    this.#set("auth");
  }
}
export const sync = new Sync();
