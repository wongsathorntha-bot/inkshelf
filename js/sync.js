// Keeps the library and Google Drive the same, all the time.
//
// In Drive:   InkShelf/                         the PDFs (and any folders inside)
//             InkShelf/_InkShelf data/          small helper files, one set per PDF:
//                 <file id>.ink   annotations, merged stroke by stroke between devices
//                 <file id>.text  text of the PDF, including OCR, so every device can search it
//                 <file id>.img.* pictures placed on pages
// Annotations travel within seconds through the small .ink file. The PDF itself is rewritten less often
// (when you close it), so a 100 MB textbook is not uploaded after every pen stroke.
import { db, settings } from "./db.js";
import { auth, AuthNeeded } from "./auth.js";
import { drive, DriveError, Offline, FOLDER, SHORTCUT, PDF } from "./drive.js";
import { lib } from "./lib.js";
import { Model, pageList } from "./model.js";
import { openPdf, split, readMarker, baseId } from "./pdfdoc.js";
import { files, fromBytes, join, packed, unpacked } from "./files.js";
import { Emitter, gzJSON, ungzJSON, debounce, dataBlob, cleanName } from "./util.js";
const GZ = "application/gzip";

export const APP_FOLDER = "InkShelf";
export const FULL = "Google Drive is full";
const DATA_FOLDER = "_InkShelf data (do not edit)";
const online = () => navigator.onLine !== false;

class Sync extends Emitter {
  status = { state: "off", text: "", pending: 0, last: 0 };
  sides = {};        // helper files: name -> { id, md5, seen, size }
  active = null;     // the open PDF: { doc, pdf } - set by the reader
  progress = new Map(); // doc id -> { kind: "up" | "down", part }
  #timer = 0;
  #running = false;
  #again = false;
  #fails = 0;
  #uploadNow = new Set();
  #left = false;
  #heard = 0; // when annotations from another device last arrived

  async start() {
    this.sides = (await db.get("kv", "sides")) || {};
    this.status.last = (await db.get("kv", "lastSync")) || 0;
    this.kick = debounce(() => this.run(), 400);
    lib.on("kick", () => this.kick());
    lib.on("ink", id => { // big notebooks wait for a longer pause, their file takes longer to send
      const size = this.sides[`${lib.docs.get(id)?.driveId}.ink`]?.size || 0;
      this.#soon(Math.min(20000, 1800 + size / 400));
    });
    auth.on("change", () => this.kick());
    addEventListener("online", () => this.kick());
    addEventListener("offline", () => this.#set("offline"));
    addEventListener("focus", () => this.kick());
    document.addEventListener("visibilitychange", () => { this.kick(); if (document.hidden) this.kick.flush(); });
    this.run();
  }
  kick = () => {};
  #soon(ms) { clearTimeout(this.#timer); this.#timer = setTimeout(() => this.run(), ms); }
  #set(state, text = "") {
    this.status = { ...this.status, state, text, pending: this.pending() };
    this.emit("status", this.status);
  }
  pending() {
    let n = 0;
    for (const d of lib.docs.values()) if (d.up || d.trash || d.rename || (d.driveId && (this.#inkDue(d) || this.#pdfDue(d)))) n++;
    return n;
  }
  #inkDue(d) { return (d.inkRev || 0) !== (d.inkPushed || 0); }
  #pdfDue(d) { return d.edited && settings.publish === "close" || !!d.small || this.#uploadNow.has(d.id); }

  // ---------- the loop ----------
  async run() {
    if (this.#running) { this.#again = true; return; }
    clearTimeout(this.#timer);
    if (!auth.connected && !(auth.expired && (await auth.quietly()))) return this.#set(auth.who || lib.root ? "auth" : "off");
    if (this.#running) return;
    if (!online()) return this.#set("offline");
    this.#running = true;
    // Look often while another device is writing, less often when nothing happens
    let wait = document.hidden ? 60000 : Date.now() - this.#heard < 90000 ? 3000 : this.active ? 8000 : 15000;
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
    } finally { this.#running = false; }
    if (this.#again) { this.#again = false; wait = 500; }
    if (wait) this.#soon(wait);
  }
  async #pass() {
    if (this.pending()) this.#set("busy", "Syncing");
    await this.folders();
    await this.pull();
    const docs = [...lib.docs.values()];
    for (const d of docs) if (d.trash) await this.#each(d, () => this.#trash(d));
    for (const d of docs) if (d.up && !d.trash && (!d.shrink || this.active)) await this.#each(d, () => this.#firstUpload(d)); // one that is just being made smaller comes a little later
    for (const d of docs) if (d.rename && d.driveId) await this.#each(d, async () => { const name = d.rename; await drive.patch(d.driveId, { name }); if (d.rename === name) await lib.save(d, { rename: undefined }); });
    for (const d of docs) if (d.driveId && this.#inkDue(d)) await this.#each(d, () => this.#pushInk(d));
    for (const d of docs) if (d.driveId && (d.textRev || 0) !== (d.textPushed || 0)) await this.#each(d, () => this.#pushText(d));
    for (const d of docs) if (d.driveId && d.has && !d.stale && d.md5 && d.fileMd5 && d.md5 !== d.fileMd5) await this.#each(d, () => this.#checkContent(d));
    for (const d of docs) if (d.stale && d.has && d.driveId && this.active?.doc !== d && (this.#pdfDue(d) || d.pin || settings.offlineAll || d.size < 30e6)) await this.#each(d, () => this.download(d));
    for (const d of docs) if (d.driveId && this.#pdfDue(d) && this.#canPublish(d)) await this.#each(d, () => this.publish(d));
    this.status.last = Date.now();
    db.put("kv", "lastSync", this.status.last);
    this.#set(docs.some(d => d.err) ? "warn" : "ok");
    return this.#background(docs);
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
    const until = Date.now() + 6000, stop = () => this.#again || Date.now() > until;
    for (const [name, side] of Object.entries(this.sides)) {
      if (side.md5 === side.seen || !name.endsWith(".text")) continue;
      const d = lib.byDrive(name.slice(0, -5));
      if (!d) continue;
      if (stop()) return true;
      await this.#each(d, () => this.#pullText(d, side));
    }
    for (const d of docs) {
      if (d.driveId && !d.has && (d.pin || settings.offlineAll) && !d.trash && !d.err) {
        if (stop()) return true;
        await this.#each(d, () => this.download(d));
      }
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
    lib.root = lib.data = "";
    lib.folders = new Map();
    this.sides = {};
    await db.del("kv", "changes");
    await lib.saveFolders();
  }
  async useFolder(root) {
    const [data] = await drive.findNamed(DATA_FOLDER, root);
    lib.root = root;
    lib.data = (data || (await drive.createFolder(DATA_FOLDER, root))).id;
    lib.folders = new Map([[root, { id: root, name: (await drive.get(root)).name, parent: "" }]]);
    this.sides = {};
    await db.del("kv", "changes");
    await lib.saveFolders();
  }

  // ---------- Drive -> here ----------
  async pull(full = false) {
    let token = full ? null : await db.get("kv", "changes");
    if (token) {
      try {
        const changed = [];
        for (;;) {
          const r = await drive.changes(token);
          changed.push(...r.changes.map(c => (c.removed ? { id: c.fileId, trashed: true } : c.file)).filter(Boolean));
          token = r.nextPageToken || r.newStartPageToken;
          if (!r.nextPageToken) break;
        }
        await this.#applyAll(changed);
        await db.put("kv", "changes", token);
        if (this.#left) { // another device chose a different app folder
          this.#left = false;
          const [other] = (await drive.findMarked("root")).filter(f => f.id !== lib.root);
          if (other) { await this.useFolder(other.id); this.emit("notice", `The app folder is now "${other.name}".`); return this.pull(true); }
        }
        await this.#readInk();
        return;
      } catch (e) {
        if (!(e instanceof DriveError) || ![400, 404, 410].includes(e.status)) throw e;
      }
    }
    // First time on this device, or the bookmark expired: read the whole library once.
    this.#set("busy", "Reading your library");
    token = await drive.startToken();
    lib.folders = new Map([[lib.root, lib.folders.get(lib.root) || { id: lib.root, name: APP_FOLDER, parent: "" }]]);
    const seen = new Set(await this.#tree([lib.root]));
    for (const d of [...lib.docs.values()]) if (d.driveId && !seen.has(d.driveId)) await this.#lost(d);
    const sides = {};
    for (const f of await drive.inData(lib.data)) await this.#side(f, sides);
    for (const n in this.sides) if (!sides[n]) delete this.sides[n];
    await db.put("kv", "changes", token);
    await this.#readInk();
  }
  async #tree(ids) {
    const seen = [];
    while (ids.length) {
      const batch = ids.splice(0, 40), next = [], found = [], known = new Map([...lib.docs.values()].map(d => [d.driveId, d]));
      for (const f of await drive.inFolders(batch)) {
        if (f.id === lib.data) continue;
        if (f.mimeType === FOLDER) { lib.folders.set(f.id, { id: f.id, name: f.name, parent: f.parents[0] }); next.push(f.id); }
        else { seen.push(f.id); const d = this.#read(f, known.get(f.id)); if (d) found.push(d); }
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
  async #dropFolder(id) {
    lib.folders.delete(id);
    for (const f of [...lib.folders.values()]) if (f.parent === id) await this.#dropFolder(f.id);
    for (const d of [...lib.docs.values()]) if (d.parent === id) await this.#lost(d);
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
      if (inside) { lib.folders.set(f.id, { id: f.id, name: f.name, parent }); await lib.saveFolders(); if (!known) await this.#tree([f.id]); }
      else if (known) { await this.#dropFolder(f.id); await lib.saveFolders(); }
      return;
    }
    if (inside && f.mimeType === PDF) await this.#file(f);
    else { const d = lib.byDrive(f.id); if (d) await this.#lost(d); }
  }
  async #file(f) {
    const doc = this.#read(f, lib.byDrive(f.id));
    return doc ? lib.save(doc) : lib.byDrive(f.id);
  }
  // Takes over what Drive says about a PDF. Returns its record, or null when nothing changed.
  #read(f, known) {
    const doc = known || { id: "D" + f.id, driveId: f.id, added: Date.parse(f.createdTime) || Date.now(), inkRev: 0, inkPushed: 0 };
    const now = { name: doc.rename || f.name, parent: f.parents?.[0], size: +f.size, md5: f.md5Checksum, mtime: Date.parse(f.modifiedTime), thumb: f.thumbnailLink, src: f.appProperties?.src, readOnly: f.capabilities?.canEdit === false || undefined };
    const same = known && Object.keys(now).every(k => k === "thumb" || doc[k] === now[k]);
    Object.assign(doc, now);
    return same ? null : doc;
  }
  // Gone from the Drive folder. If this device still has work that was never uploaded, keep it here.
  async #lost(doc) {
    if (this.active?.doc === doc || (doc.has && (doc.edited || this.#inkDue(doc)))) {
      await lib.save(doc, { driveId: undefined, local: true, up: false, md5: undefined, fileMd5: undefined, err: undefined, note: "Deleted in Google Drive. Kept on this device because it has annotations." });
      this.emit("notice", `"${cleanName(doc.name)}" was deleted in Google Drive. It is kept on this device.`);
    } else await lib.forget(doc);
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
    if (this.active?.doc !== doc) lib.release(doc);
  }
  async #pushInk(doc) {
    const name = `${doc.driveId}.ink`;
    let side = this.sides[name];
    if (side && side.md5 !== side.seen) await this.#pullInk(doc, side);
    const model = await lib.flush(doc), rev = doc.inkRev || 0;
    for (const o of model.living("img")) await this.#pushPicture(doc, o.a);
    await lib.prune(doc, model);
    const body = fromBytes(await gzJSON(model.toJSON()));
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
    if (this.active?.doc !== doc) lib.release(doc);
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
  #track(doc, kind) {
    this.progress.set(doc.id, { kind, part: 0 });
    lib.emit("change", doc.id);
    let last = 0;
    return { step: part => { this.progress.set(doc.id, { kind, part }); if (Date.now() - last > 120) { last = Date.now(); this.emit("progress", doc.id); } }, end: () => { this.progress.delete(doc.id); this.emit("progress", doc.id); lib.emit("change", doc.id); } };
  }
  #downloads = new Map();
  download(doc) {
    if (!this.#downloads.has(doc.id)) this.#downloads.set(doc.id, this.#download(doc).finally(() => this.#downloads.delete(doc.id)));
    return this.#downloads.get(doc.id);
  }
  async #download(doc) {
    const t = this.#track(doc, "down");
    try {
      const f = await drive.get(doc.driveId);
      const src = await drive.open(f.id, f.size), cut = await split(src), key = await files.save(src, { size: cut.size, onProgress: t.step });
      const base = { id: cut.id || (await baseId(files.open({ key, size: cut.size }))), size: cut.size, key }, before = doc.base;
      if (cut.model) { // annotations stored inside the PDF itself, for files that were annotated in another InkShelf library
        const m = await lib.model(doc);
        if (m.merge(cut.model).got.length) { await lib.saveModel(doc, m); if (!this.sides[`${doc.driveId}.ink`]) await lib.save(doc, { inkRev: (doc.inkRev || 0) + 1 }); }
      }
      const other = before && before.id !== base.id; // changed by another program: its cover and page count are new
      if (other) { await db.del("thumbs", doc.id); const s = this.sides[`${doc.driveId}.text`]; if (s) s.seen = undefined; }
      await lib.save(doc, { has: true, stale: undefined, base, fileMd5: f.md5Checksum, md5: f.md5Checksum, size: +f.size, pubFp: cut.fp, pubOcr: cut.ocr, small: undefined, ...(other && { pages: undefined, coverAt: Date.now() }) });
      files.remove(before?.key).catch(() => {});
      navigator.storage?.persist?.();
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
    if (this.active?.doc === doc) this.emit("replaced", doc);
  }
  #canPublish(doc) {
    if (doc.readOnly || !doc.has || doc.stale) return false;
    if (this.#uploadNow.has(doc.id)) return true;
    if (this.active?.doc !== doc) return true;
    // Still open: only after a quiet minute, and only when it is small enough not to matter
    return Date.now() - (doc.touched || 0) > 75000 && doc.size < 25e6;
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
    const done = async props => { this.#uploadNow.delete(doc.id); await lib.save(doc, { edited: false, ...props }); if (this.active?.doc !== doc) lib.release(doc); };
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
    let pdf = this.active?.doc === doc ? this.active.pdf : null;
    if (!pdf) { pdf = await openPdf(base); if (keep) keep(pdf); await pdf.adopt?.(model); }
    const pages = ocr && Object.fromEntries(Object.entries(ocr).map(([i, o]) => [i, { ...o, t: text.p[i] }]));
    const tail = await pdf.tail({ base, id: doc.base.id, model, list: pageList(model, pdf.count), ocr: pages, name: doc.name, asset: a => this.picture(doc, a) });
    if (!keep && this.active?.doc !== doc) pdf.close();
    return tail.length ? join(base, fromBytes(tail)) : base;
  }
  async #firstUpload(doc) {
    const t = this.#track(doc, "up");
    let own = null;
    try {
      const model = await lib.flush(doc), fp = model.fingerprint();
      const body = model.empty ? files.open(doc.base) : await this.build(doc, { keep: p => (own = p) });
      const f = await drive.upload({ meta: { name: doc.name, parents: [lib.folders.has(doc.parent) ? doc.parent : lib.root] }, body, onProgress: t.step });
      await lib.save(doc, { driveId: f.id, up: false, local: false, note: undefined, parent: f.parents?.[0] || lib.root, md5: f.md5Checksum, fileMd5: f.md5Checksum, size: +f.size, mtime: Date.parse(f.modifiedTime), pubFp: fp, edited: false, inkRev: (doc.inkRev || 0) + (model.empty ? 0 : 1), textRev: (doc.textRev || 0) + ((await lib.text(doc))?.p ? 1 : 0) });
    } finally { t.end(); own?.close(); }
  }
  async #trash(doc) {
    if (doc.driveId) {
      await drive.trash(doc.driveId).catch(e => { if (e.status !== 404) throw e; });
      for (const n of Object.keys(this.sides)) if (n.startsWith(doc.driveId + ".")) { drive.trash(this.sides[n].id).catch(() => {}); delete this.sides[n]; }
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
    const meta = { name: file.name, parents: [lib.folders.has(folder) ? folder : lib.root], appProperties: { src: file.id } };
    let copy;
    try { copy = await drive.copy(file.id, meta); }
    catch (e) {
      if (e.status !== 403 && e.status !== 404) throw e;
      if (file.capabilities?.canDownload === false) throw new Error("The owner of this PDF does not allow copying or downloading it.");
      const t = this.#track({ id: file.id }, "down"); // some shared files can be downloaded but not copied inside Drive
      try { copy = await drive.upload({ meta, body: await drive.open(file.id, file.size), onProgress: t.step }); } finally { t.end(); }
    }
    return { doc: await this.#file(copy), copied: true };
  }
  async toDrive(doc) { await lib.save(doc, { up: true, note: undefined }); this.kick(); }
  async rename(doc, name) {
    if (!/\.pdf$/i.test(name)) name += ".pdf";
    await lib.save(doc, { name, rename: doc.driveId ? name : undefined });
    this.kick();
  }
  async move(doc, folder) {
    if (doc.driveId) await drive.patch(doc.driveId, {}, { addParents: folder, removeParents: doc.parent });
    await lib.save(doc, { parent: folder });
  }
  async newFolder(name, parent) {
    await this.folders();
    const f = await drive.createFolder(name, parent || lib.root);
    lib.folders.set(f.id, { id: f.id, name: f.name, parent: parent || lib.root });
    await lib.saveFolders();
    return f.id;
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
