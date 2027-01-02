// The library on this device: PDFs, their annotations, their text. Works without any connection.
//
// doc: { id, driveId, name, parent, size, md5, mtime, thumb, src        - as on Drive
//        local     only on this device, never uploaded
//        up        waiting for its first upload
//        was       its id in Drive before it was deleted or moved away there (kept here, because it has unsent work)
//        has, base:{id,size,key}   the original PDF is stored here (see files.js);  stale = Drive has a newer one
//        fileMd5, pubFp, pubOcr  what the PDF on Drive currently contains
//        edited    annotated here since the PDF on Drive was last rewritten
//        shrink    "small" | "mid" | "tiny": waits to be made smaller;   small  { id, size } of the larger original that Drive still has
//        orig      id of the original before it was made smaller
//        inkRev/inkPushed, textRev/textPushed   counters: different = something to upload
//        txt       which original its searchable text was read from;   notes  typed notes [[page key, text, 1: a page of typed text]...]
//        moved     the folder it is still in on Drive, when it was put into another one here (parent)
//        unnamed   waits for a name made of its title, see naming.js
//        pin       is kept on this device: true by hand, "new" because it was new (settings.keepNew)
//        pages, last, opened, added }
// folder: { id, name, parent }  and what Drive does not know yet:
//        up        waiting to be created there;   make  the id it will get;   wait  not before something in it goes to Drive
//        rename    true: it has a new name here;  moved  the folder it is still in on Drive;  paint  true: a new colour
//        color     one of Drive's own folder colours, or none
//        arch      the archive: what is in it is kept only in Google Drive, and is neither searched nor read
import { db, settings, under } from "./db.js";
import { Emitter, uid, debounce, sleep, PREVIEW } from "./util.js";
import { Model, newer } from "./model.js";
import { split, baseId } from "./pdfdoc.js";
import { files, fromBlob } from "./files.js";
import { fold } from "./text.js";

const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export const byName = (a, b) => order.compare(a.name, b.name);

class Library extends Emitter {
  docs = new Map();
  folders = new Map(); // id -> folder, the top one included (root)
  root = "";
  data = "";
  #models = new Map(); // id -> Promise<Model>
  #bus = null;

  async load() {
    for (const d of await db.all("docs")) this.docs.set(d.id, d);
    const f = await db.get("kv", "folders");
    if (f) { this.root = f.root; this.data = f.data; for (const x of f.list || []) this.folders.set(x.id, x); }
    try {
      this.#bus = new BroadcastChannel("inkshelf"); // other windows of the app on this computer
      this.#bus.onmessage = async ({ data: m }) => {
        if (m.type === "ink" && this.#models.has(m.id)) (await this.#models.get(m.id)).merge({ objs: await db.work("ink", "readonly", (st, box) => { const got = []; box.set(got); for (const i of m.ids) { const rq = st.get([m.id, i]); rq.onsuccess = () => rq.result && got.push(rq.result); } }) });
        if (m.type === "doc") {
          const d = await db.get("docs", m.id), mine = this.docs.get(m.id);
          if (!d) this.docs.delete(m.id);
          else if (!mine) this.docs.set(m.id, d);
          else { for (const k in mine) if (!(k in d)) delete mine[k]; Object.assign(mine, d); } // keep the same object: the reader may hold it
          this.emit("change", m.id);
        }
        if (m.type === "folders") { const f = await db.get("kv", "folders"); this.folders = new Map((f?.list || []).map(x => [x.id, x])); this.root = f?.root || ""; this.data = f?.data || ""; this.emit("change"); }
        if (m.type === "tags" || m.type === "kit") this.emit(m.type);
        if (m.type === "kick") this.emit("kick");
      };
    } catch {}
  }
  tell(type, id, ids) { try { this.#bus?.postMessage({ type, id, ids }); } catch {} }

  byDrive(driveId) { for (const d of this.docs.values()) if (d.driveId === driveId) return d; return null; }
  async save(doc, props) {
    Object.assign(doc, props);
    if (doc.gone) return doc; // deleted while something was still being finished for it
    this.docs.set(doc.id, doc);
    await db.put("docs", doc.id, doc);
    this.emit("change", doc.id);
    this.tell("doc", doc.id);
    return doc;
  }
  async saveMany(docs) { // a whole library at once
    docs = docs.filter(d => !d.gone);
    for (const d of docs) this.docs.set(d.id, d);
    await db.putMany("docs", docs.map(d => [d.id, d]));
    this.emit("change");
    for (const d of docs) this.tell("doc", d.id);
  }
  async saveFolders() {
    await db.put("kv", "folders", { root: this.root, data: this.data, list: [...this.folders.values()] });
    this.tell("folders");
    this.emit("change");
  }
  // ----- folders inside folders. Outside syncing the top is "", and whatever is in an unknown folder is at the top. -----
  get archive() { let a = null; for (const f of this.folders.values()) if (f.arch && (!a || (a.up && !f.up) || (!a.up === !f.up && f.id < a.id))) a = f; return a; } // two devices may have made one each
  inArchive(id) { for (let f = this.folders.get(this.place(id)), n = 0; f && n < 60; f = this.folders.get(this.place(f.parent)), n++) if (f.arch) return true; return false; }
  archived(doc) { return this.inArchive(doc.parent); }
  place(id) { return id && id !== this.root && this.folders.has(id) ? id : ""; }
  // { kids: folders in each folder, by name;  docs: PDFs in each folder;  total: PDFs in it and everything below }. The archive is beside the others, in no list of kids
  tree() {
    const kids = new Map([["", []]]), docs = new Map([["", []]]), total = new Map(), seen = new Set();
    const dirs = [...this.folders.values()].filter(f => f.id !== this.root);
    for (const f of dirs) { kids.set(f.id, []); docs.set(f.id, []); }
    const put = this.archive; // a second one, made by another device at the same time, is shown inside the first
    for (const f of dirs) if (f !== put) kids.get(f.arch ? put.id : this.place(f.parent)).push(f);
    for (const d of this.docs.values()) if (!d.trash) docs.get(this.place(d.parent)).push(d);
    const walk = id => {
      const own = kids.get(id).filter(f => !seen.has(f.id)).sort(byName);
      for (const f of own) seen.add(f.id);
      kids.set(id, own);
      const n = own.reduce((sum, f) => sum + walk(f.id), docs.get(id).length);
      total.set(id, n);
      return n;
    };
    walk("");
    if (put && !seen.has(put.id)) { seen.add(put.id); walk(put.id); }
    // Two devices can put two folders into each other at the same moment. Until Drive has decided, they are at the top.
    for (const f of dirs) if (!seen.has(f.id)) { seen.add(f.id); kids.get("").push(f); total.set("", total.get("") + walk(f.id)); }
    return { kids, docs, total };
  }
  inside(id, { kids } = this.tree()) { const all = new Set([id]); for (const i of all) for (const f of kids.get(i) || []) all.add(f.id); return all; } // the folder and everything below it
  recent(n) { return [...this.docs.values()].filter(d => d.opened && !d.trash && !this.archived(d)).sort((a, b) => b.opened - a.opened).slice(0, n); } // the PDFs opened last
  path(id) { const way = []; for (let f = this.folders.get(this.place(id)); f && !way.includes(f); f = this.folders.get(this.place(f.parent))) way.unshift(f); return way; }

  async forget(doc) {
    doc.gone = true;
    this.docs.delete(doc.id);
    this.#models.delete(doc.id);
    await Promise.all([files.remove(doc.base?.key), db.del("ink", under(doc.id)), ...["docs", "text", "thumbs"].map(s => db.del(s, doc.id))]);
    this.emit("change", doc.id);
    this.tell("doc", doc.id);
  }

  // ----- annotations -----
  model(doc) {
    let p = this.#models.get(doc.id);
    if (!p) {
      p = db.all("ink", under(doc.id)).then(objs => {
        const m = new Model({ objs });
        m.dirty = new Set();
        m.saver = debounce(() => this.saveModel(doc, m).catch(() => {}), 250);
        m.on("change", ({ ids, local }) => { if (local) m.touched = true; for (const i of ids) m.dirty.add(i); m.saver(); });
        return m;
      });
      this.#models.set(doc.id, p);
    }
    return p;
  }
  async saveModel(doc, m) {
    m.saver.cancel();
    try { await this.#keep(doc, m); } catch (e) { // whoever asked for it: the person hears of it, and it is tried again
      console.error("saving annotations", e);
      this.emit("trouble", e);
      clearTimeout(m.again);
      m.again = setTimeout(() => m.saver(), 5000);
      throw e;
    }
  }
  async #keep(doc, m) {
    const ids = [...m.dirty], wrote = [], theirs = [];
    m.dirty.clear();
    if (ids.length) {
      try {
        await db.work("ink", "readwrite", st => { // only what changed; newest wins if another window was writing too
          for (const id of ids) {
            const key = [doc.id, id], mine = m.raw(id);
            if (!mine) continue;
            const rq = st.get(key);
            rq.onsuccess = () => { const old = rq.result; if (!old || newer(mine, old)) { st.put(mine, key); wrote.push(id); } else if (newer(old, mine)) theirs.push(old); };
          }
        });
      } catch (e) { for (const id of ids) m.dirty.add(id); throw e; }
      if (wrote.length) this.tell("ink", doc.id, wrote);
      if (theirs.length) m.merge({ objs: theirs });
    }
    const notes = m.living("text").filter(o => o.t).map(o => (o.fl ? [o.p, o.t, 1] : [o.p, o.t])), props = JSON.stringify(notes) === JSON.stringify(doc.notes || []) ? null : { notes };
    if (!m.touched) { if (props) await this.save(doc, props); return; }
    m.touched = false;
    try { await this.save(doc, { ...props, edited: true, inkRev: (doc.inkRev || 0) + 1 }); } catch (e) { m.touched = true; throw e; }
    this.emit("ink", doc.id);
  }
  async flush(doc) { const m = await this.model(doc); if (m.saver.pending()) await this.saveModel(doc, m); return m; }
  held = new Set(); // PDFs that are open: their annotations stay loaded
  async prune(doc, m) { const old = m.prune(); if (old.length) await db.work("ink", "readwrite", st => { for (const i of old) st.delete([doc.id, i]); }); }
  release(doc) { if (!this.held.has(doc.id)) this.#models.delete(doc.id); }

  // ----- text (from the PDF or from OCR) -----
  // record: { id: base id, p: [text per page], o: { page: {rot, words} }, f: [folded text], c: small cover, scan }
  text(doc) { return db.get("text", doc.id); }
  async saveText(doc, change, own = true) {
    const now = await db.update("text", doc.id, t => { const n = change(t || { p: null, o: {} }); if (n.p) n.f = n.p.map(x => fold(x || "").s); return n; });
    await this.save(doc, { txt: now.p ? now.id : undefined, ...(own && { textRev: (doc.textRev || 0) + 1 }) });
    this.emit("text", doc.id);
  }

  // ----- adding a PDF from this device -----
  async importFile(file, { toDrive = settings.newIn === "drive" && !PREVIEW, parent, shrink, unnamed } = {}) {
    const src = fromBlob(file), cut = await split(src), id = cut.id || (await baseId(src));
    for (const d of this.docs.values()) if ((d.base?.id === id || d.orig === id) && !d.trash) return d; // already here
    const key = await files.save(src, { size: cut.size });
    const doc = { id: "L" + uid(12), name: /\.pdf$/i.test(file.name || "") ? file.name : `${file.name || "Untitled"}.pdf`, size: file.size, mtime: file.lastModified || Date.now(), parent: parent || this.root, local: !toDrive, up: toDrive, has: true, base: { id, size: cut.size, key }, added: Date.now(), inkRev: 0, inkPushed: 0, shrink: (toDrive && shrink) || undefined, unnamed: unnamed || undefined, pin: settings.keepNew ? "new" : undefined };
    if (cut.model) await db.putMany("ink", cut.model.objs.map(o => [[doc.id, o.id], o]));
    await this.save(doc);
    this.emit("kick");
    return doc;
  }
  // The system may take stored PDFs away, or a part of them. Then they are no longer called "stored on this device", and what shall stay here is downloaded again
  async checkFiles() {
    const all = [...this.docs.values()].filter(d => d.base?.key), was = all.map(d => [d, d.base.key]), whole = await files.tidy(new Map(all.map(d => [d.base.key, d.base.size])));
    const gone = ([d, key]) => d.has && d.driveId && d.base?.key === key && !whole.has(key);
    if (!was.some(gone)) return 0;
    await sleep(1500); // another window may just have put a newer version in its place
    const lost = was.filter(gone);
    for (const [d] of lost) await this.save(d, { has: false });
    return lost.length;
  }
  async dropFile(doc) { const { key, ...base } = doc.base; await this.save(doc, { has: false, pin: false, base }); await files.remove(key); }
  async usage() {
    const est = await navigator.storage?.estimate?.().catch(() => null);
    return { used: est?.usage || 0, quota: est?.quota || 0, files: [...this.docs.values()].reduce((n, d) => n + (d.has ? d.base?.size || 0 : 0), 0) };
  }
}
export const lib = new Library();
