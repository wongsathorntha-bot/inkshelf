// The PDF files on this device, and where bytes come from.
//
// PDFs are kept as plain pieces of 1 MB, never as Blob or File objects: in Safari, Blobs that were stored in IndexedDB can
// come back whole instead of sliced, unreadable, or empty when uploaded (WebKit bugs 337402, 235687 and 319985). Pieces
// also mean that a 300 MB textbook never has to fit into the memory of an iPad.
//
// A "source" is anything with { size, read(from, to) }: a stored PDF, a picked file, a file in Drive, a PDF plus our additions.
import { db } from "./db.js";
import { uid } from "./util.js";

const PIECE = 1 << 20, STEP = 4 << 20;

export const fromBlob = b => ({ size: b.size, read: async (a, z) => new Uint8Array(await b.slice(a, z).arrayBuffer()) });
export const fromBytes = u8 => ({ size: u8.length, read: async (a, z) => u8.slice(a, z) });
export const readAll = src => src.read(0, src.size);
export const first = (src, size) => ({ size, far: !!src.far, read: (a, z) => src.read(a, Math.min(z, size)) });
export function join(a, b) { // one source after the other
  return {
    size: a.size + b.size,
    read: async (from, to) => {
      if (to <= a.size) return a.read(from, to);
      if (from >= a.size) return b.read(from - a.size, to - a.size);
      const x = await a.read(from, a.size), y = await b.read(0, to - a.size), out = new Uint8Array(x.length + y.length);
      out.set(x);
      out.set(y, x.length);
      return out;
    },
  };
}
export async function toFile(src, name, type = "application/pdf") { // for sharing and saving out of the app
  const parts = [];
  for (let at = 0; at < src.size; at += STEP) parts.push(await src.read(at, Math.min(src.size, at + STEP)));
  return new File(parts, name, { type });
}

export class MissingFile extends Error {
  constructor() { super("The copy on this device was removed by the system."); this.name = "MissingFile"; }
}
class Stored {
  #near = new Map(); // the pieces used last
  constructor(key, size) { this.key = key; this.size = size; }
  #piece(i) {
    let p = this.#near.get(i);
    if (p) this.#near.delete(i);
    else {
      p = db.get("files", [this.key, i]).then(b => { if (!b) throw new MissingFile(); return new Uint8Array(b); });
      p.catch(() => this.#near.delete(i));
    }
    this.#near.set(i, p);
    if (this.#near.size > 5) this.#near.delete(this.#near.keys().next().value);
    return p;
  }
  async read(from, to) {
    to = Math.min(to, this.size);
    const out = new Uint8Array(Math.max(0, to - from));
    for (let at = from; at < to; ) {
      const i = Math.floor(at / PIECE), p = await this.#piece(i), a = at - i * PIECE, z = Math.min(PIECE, to - i * PIECE);
      if (p.length < z) throw new MissingFile();
      out.set(p.subarray(a, z), at - from);
      at = i * PIECE + z;
    }
    return out;
  }
}
const alone = u8 => (u8.byteLength === u8.buffer.byteLength ? u8.buffer : u8.slice().buffer);
const held = new Map(); // key -> how many open readers still need this file
const later = new Set(); // delete these once the last reader lets go

export const files = {
  open: base => new Stored(base.key, base.size),
  hold(key) { if (key) held.set(key, (held.get(key) || 0) + 1); },
  release(key) { if (!key || !held.has(key)) return Promise.resolve(); const n = held.get(key) - 1; if (n > 0) { held.set(key, n); return Promise.resolve(); } held.delete(key); return later.delete(key) ? files.remove(key) : Promise.resolve(); },
  using: key => (held.get(key) || 0) > 0,
  // Copies a source onto this device. Returns the key that finds it again.
  async save(src, { size = src.size, onProgress, signal } = {}) {
    const key = `${Date.now().toString(36)}-${uid(6)}`;
    try {
      for (let at = 0; at < size; at += STEP) {
        signal?.throwIfAborted();
        const end = Math.min(size, at + STEP), u8 = await src.read(at, end), list = [];
        if (u8.length !== end - at) throw new Error("The file could not be read completely.");
        for (let k = 0; k < u8.length; k += PIECE) list.push([[key, (at + k) / PIECE], alone(u8.subarray(k, k + PIECE))]);
        await db.putMany("files", list);
        onProgress?.(end / size);
      }
    } catch (e) {
      await files.remove(key).catch(() => {});
      if (e?.name === "QuotaExceededError") throw new Error("There is not enough free space on this device for this PDF.");
      throw e;
    }
    return key;
  },
  // For a file that arrives in finished pieces of 1 MB
  writer() { const key = `${Date.now().toString(36)}-${uid(6)}`; return { key, put: (i, buf) => db.put("files", [key, i], buf) }; },
  async remove(key) { if (!key) return; if (held.get(key)) { later.add(key); return; } await db.del("files", IDBKeyRange.bound([key], [key, []])); },
  // Takes away pieces that no PDF uses any more (the app was closed in the middle of a download). Resolves with the files that are complete here
  async tidy(used) { // used: key -> size
    const have = new Map();
    for (const [key] of await db.keys("files")) have.set(key, (have.get(key) || 0) + 1);
    for (const key of have.keys()) if (!used.has(key) && !held.get(key) && Date.now() - parseInt(key, 36) > 3600e3) await files.remove(key);
    return new Set([...used].filter(([key, size]) => have.get(key) >= Math.ceil(size / PIECE)).map(x => x[0]));
  },
};
// Reads a source once and keeps every piece in IndexedDB. Only a few pieces stay in memory, so a large textbook does not.
export function spool(src, { size = src.size, onProgress, cache: cap } = {}) {
  const key = `${Date.now().toString(36)}-${uid(6)}`, n = Math.max(1, Math.ceil(size / PIECE));
  const budget = cap || (Math.min(64, Math.max(12, (navigator.deviceMemory || 4) * 4)) << 20);
  const done = new Set(), flight = new Map(), cache = new Map();
  let used = 0, bad = null, urgent = 0;
  const keep = (i, u8) => {
    if (cache.has(i)) { used -= cache.get(i).byteLength; cache.delete(i); }
    cache.set(i, u8);
    used += u8.byteLength;
    while (used > budget && cache.size > 1) { const k = cache.keys().next().value; used -= cache.get(k).byteLength; cache.delete(k); }
  };
  const load = i => {
    const hit = cache.get(i);
    if (hit) { cache.delete(i); cache.set(i, hit); return Promise.resolve(hit); }
    if (done.has(i)) return db.get("files", [key, i]).then(b => { if (!b) throw bad || new MissingFile(); const u8 = new Uint8Array(b); keep(i, u8); return u8; });
    let p = flight.get(i);
    if (p) return p;
    const from = i * PIECE, to = Math.min(size, from + PIECE);
    p = src.read(from, to).then(async u8 => {
      if (u8.length !== to - from) throw new Error("The file could not be read completely.");
      const buf = alone(u8);
      try { await db.put("files", [key, i], buf); } catch (e) { if (e?.name === "QuotaExceededError") throw new Error("There is not enough free space on this device for this PDF."); throw e; }
      const kept = u8.byteLength === buf.byteLength && u8.byteOffset === 0 ? u8 : new Uint8Array(buf);
      done.add(i);
      onProgress?.(Math.min(1, done.size / n));
      keep(i, kept);
      return kept;
    });
    p.catch(e => { bad = e; });
    p.finally(() => flight.delete(i));
    flight.set(i, p);
    return p;
  };
  return {
    size, key, far: !!src.far || size > 4e6,
    get cached() { return used; },
    close() { cache.clear(); used = 0; },
    read: async (from, to) => {
      urgent++;
      try {
        to = Math.min(to, size);
        const out = new Uint8Array(Math.max(0, to - from));
        for (let at = from; at < to;) {
          const i = Math.floor(at / PIECE), p = await load(i), a = at - i * PIECE, z = Math.min(p.length, to - i * PIECE);
          if (a >= p.length) throw bad || new Error("The file could not be read completely.");
          out.set(p.subarray(a, z), at - from);
          at = i * PIECE + z;
        }
        return out;
      } finally { urgent--; }
    },
    async rest(wait) {
      for (let i = 0; i < n; i++) {
        if (done.has(i)) continue;
        if (flight.has(i)) { await flight.get(i); continue; }
        while (urgent) { if (wait) await wait(); else await new Promise(r => setTimeout(r, 40)); if (done.has(i) || flight.has(i)) break; }
        if (done.has(i)) continue;
        if (flight.has(i)) { await flight.get(i); continue; }
        if (wait) await wait();
        await load(i);
      }
      if (done.size < n && bad) throw bad;
      return key;
    },
  };
}
// Pictures and covers are stored as bytes too
export const packed = async blob => ({ type: blob.type || "image/jpeg", buf: await blob.arrayBuffer() });
export const unpacked = r => r && new Blob([r.buf], { type: r.type });
