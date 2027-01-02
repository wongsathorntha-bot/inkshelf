// Tags: a colour and a name for PDFs that belong together, whatever folder they are in. A PDF can have several.
// All of them are kept in one small file in Drive (see sync.js), and every device merges what it finds there: for each tag, and for each
// PDF that has it, the newest change wins. So two devices can change tags at the same time, or without internet.
//   t: { tag: { n: name, c: colour, u: changed, x: 1 when it was deleted } }
//   d: { PDF: { tag: [1 or 0, changed] } }     PDF: its id in Drive, or doc.id as long as it is only on this device
import { db } from "./db.js";
import { lib, byName } from "./lib.js";
import { Emitter, uid } from "./util.js";

export const COLOURS = [["#E5484D", "Red"], ["#F0803C", "Orange"], ["#F2C230", "Yellow"], ["#8DB83F", "Lime"], ["#3FA65A", "Green"], ["#21A3A3", "Teal"], ["#3B82E6", "Blue"], ["#5F5BD7", "Indigo"], ["#9B59D0", "Purple"], ["#E2609F", "Pink"], ["#A5744F", "Brown"], ["#8791A3", "Grey"]];
const LONG = 180 * 864e5; // so long it is remembered that something was taken away, for devices that have not heard of it yet

// Is y newer than x? Of two changes in the same moment every device chooses the same one
const tagLater = (x, y) => !x || y.u > x.u || (y.u === x.u && JSON.stringify(y) > JSON.stringify(x));
const useLater = (x, y) => !x || y[1] > x[1] || (y[1] === x[1] && y[0] > x[0]);
function take(a, b) { // a learns what is newer in b. True when there was something
  let some = false;
  for (const id in b.t) if (tagLater(a.t[id], b.t[id])) { a.t[id] = b.t[id]; some = true; }
  for (const k in b.d) for (const id in b.d[k]) if (useLater(a.d[k]?.[id], b.d[k][id])) { (a.d[k] ||= {})[id] = b.d[k][id]; some = true; }
  return some;
}
const keys = doc => [doc.driveId, doc.was, doc.id].filter(Boolean); // under these it may be found

class Tags extends Emitter {
  t = {};
  d = {};
  rev = 0;  // counters: different = the file in Drive does not know everything yet
  sent = 0;
  list = []; // the tags there are, by name: { id, name, c }

  async load() { this.#set((await db.get("kv", "tags")) || { t: {}, d: {}, rev: 0, sent: 0 }); }
  #set({ t, d, rev, sent }) {
    Object.assign(this, { t, d, rev, sent });
    this.list = Object.entries(t).filter(([, v]) => !v.x).map(([id, v]) => ({ id, name: v.n, c: v.c })).sort((a, b) => byName(a, b) || (a.id < b.id ? -1 : 1));
    this.emit("change");
  }
  // Stores them. Other windows of the app may have changed something too: what is newer stays
  async #keep(more = () => ({})) {
    const mine = { t: this.t, d: this.d }, now = await db.update("kv", "tags", old => { const n = old || { t: {}, d: {}, rev: 0, sent: 0 }; take(n, mine); return { ...n, ...more(n) }; });
    this.#set(now);
    lib.tell("tags");
  }
  async #changed() { await this.#keep(n => ({ rev: n.rev + 1 })); this.emit("due"); }

  get(id) { return this.list.find(t => t.id === id) || null; }
  has(doc, id) {
    let v;
    for (const k of keys(doc)) { const x = this.d[k]?.[id]; if (x && useLater(v, x)) v = x; }
    return !!v?.[0] && !!this.t[id] && !this.t[id].x;
  }
  of(doc) { return keys(doc).some(k => this.d[k]) ? this.list.filter(t => this.has(doc, t.id)) : []; }
  docs(id) { return [...lib.docs.values()].filter(d => !d.trash && !lib.archived(d) && this.has(d, id)); }
  count() { const n = new Map(); for (const d of lib.docs.values()) if (!d.trash && !lib.archived(d)) for (const t of this.of(d)) n.set(t.id, (n.get(t.id) || 0) + 1); return n; }

  async make(name, c) { const id = uid(8); this.t[id] = { n: name, c, u: Date.now() }; await this.#changed(); return id; }
  async change(id, { name, c }) { const v = this.t[id]; this.t[id] = { n: name ?? v.n, c: c ?? v.c, u: Math.max(Date.now(), v.u + 1) }; await this.#changed(); }
  async remove(id) { const v = this.t[id]; this.t[id] = { ...v, x: 1, u: Math.max(Date.now(), v.u + 1) }; await this.#changed(); }
  async put(docs, id, on = true) { // gives this tag to PDFs, or takes it away. Resolves with those that were changed
    const all = docs.filter(d => this.has(d, id) !== on);
    for (const d of all) { const k = keys(d)[0]; (this.d[k] ||= {})[id] = [on ? 1 : 0, Math.max(Date.now(), ...keys(d).map(q => (this.d[q]?.[id]?.[1] || 0) + 1))]; }
    if (all.length) await this.#changed();
    return all;
  }

  // ----- with Drive -----
  get due() { return this.rev !== this.sent; }
  // What other devices should know. PDFs that are only here are not among it, and neither is what was taken away long ago
  toJSON() {
    const old = Date.now() - LONG, t = {}, d = {};
    for (const id in this.t) if (!this.t[id].x || this.t[id].u > old) t[id] = this.t[id];
    for (const k in this.d) if (!lib.docs.has(k)) for (const id in this.d[k]) { const v = this.d[k][id]; if (t[id] && !t[id].x && (v[0] || v[1] > old)) (d[k] ||= {})[id] = v; }
    return { t, d };
  }
  async merge(theirs) { // true when there was something new
    const b = { t: theirs?.t || {}, d: theirs?.d || {} }, got = take(this, b), give = take(structuredClone(b), this.toJSON());
    if (got || give) await this.#keep(n => (give ? { rev: n.rev + 1 } : {}));
    return got;
  }
  async settle() { // PDFs that have come to Drive in the meantime have another id now
    const moved = [...lib.docs.values()].filter(d => d.driveId && [d.id, d.was].some(k => k && this.d[k]));
    if (moved.length) await this.#keep(n => { for (const d of moved) for (const k of [d.id, d.was]) if (k && n.d[k]) { take(n, { t: {}, d: { [d.driveId]: n.d[k] } }); delete n.d[k]; } return { rev: n.rev + 1 }; });
  }
  async touch() { if (Object.keys(this.t).length) await this.#keep(n => ({ rev: n.rev + 1 })); } // the file has to be written once more
  async told(rev) { await this.#keep(() => ({ sent: rev })); }
  // Somebody else has signed in here: the tags of the other account leave. Those of PDFs that stay on this device stay with them
  async newAccount() {
    const n = { t: {}, d: {}, rev: 1, sent: 0 };
    for (const doc of lib.docs.values()) for (const k of keys(doc)) if (this.d[k]) take(n, { t: {}, d: { [doc.id]: this.d[k] } });
    for (const k in n.d) for (const id in n.d[k]) if (this.t[id]) n.t[id] = this.t[id];
    if (!Object.keys(n.t).length) n.rev = 0;
    await db.put("kv", "tags", n);
    this.#set(n);
    lib.tell("tags");
  }
}
export const tags = new Tags();
lib.on("tags", () => tags.load()); // changed in another window
