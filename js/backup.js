// The backup: one way, from the library to a second folder in Google Drive. Nothing is taken back from there, and what is deleted in the
// library stays in the backup.
//
// In Drive:   InkShelf Backup/                      beside the app folder, or in the Drive of another account
//             InkShelf Backup/<the same folders>/   the newest copy of every PDF, with everything that is written in it
//             InkShelf Backup/Earlier versions/     how a PDF was before it changed
// Google copies the PDFs by itself, so they do not have to pass through this device. For that another account may see the app folder.
// Every copy carries marks that only this app can see: { inkshelf: "backup", of: the PDF, rev: its version, old: an earlier one }.
// So a backup that was interrupted goes on where it was, on any device. How it is set up is kept in the app's hidden folder for all devices.
import { db, settings } from "./db.js";
import { auth, aside, AuthNeeded } from "./auth.js";
import { drive, driveOf, DriveError, Offline, FOLDER, PDF } from "./drive.js";
import { lib } from "./lib.js";
import { sync, FULL } from "./sync.js";
import { Emitter, cleanName, fmtBytes, isIOS, isPhone, pool, sleep, uid } from "./util.js";

const FILE = "backup.json", PLACE = "InkShelf Backup", OLD = "Earlier versions", HOUR = 36e5;
export const OFTEN = [["day", "Every day"], ["week", "Every week"], ["month", "Every month"], ["", "Only when I start it"]];
export const KEEP = [[0, "None"], [1, "The last one"], [3, "The last 3"], [10, "The last 10"]];
const SPAN = { day: 22 * HOUR, week: 7 * 24 * HOUR - 2 * HOUR, month: 30 * 24 * HOUR };
const marked = v => `appProperties has { key='inkshelf' and value='${v}' }`;
const DEVICE = isIOS ? (isPhone ? "iPhone" : "iPad") : /Mac/.test(navigator.platform) ? "Mac" : /Win/.test(navigator.platform) ? "Windows PC" : /Android/.test(navigator.userAgent) ? "Android device" : "computer";
const me = (() => { try { let d = localStorage.getItem("inkshelf.backup.me"); if (!d) localStorage.setItem("inkshelf.backup.me", (d = uid(6))); return d; } catch { return uid(6); } })();
const day = t => new Date(t).toLocaleString("sv-SE").slice(0, 16).replace(":", "."); // 2026-12-31 14.05
class Halt extends Error {} // the whole backup stops, with this text

class Backup extends Emitter {
  conf = null; // { to: "mine" | "other", who, how, keep, root: folder there, src: folder here, perm, key: for the other account, last: { t, n, made, bad, dev }, busy: { dev, t }, half: one was begun and is not finished }
  busy = null; // while it runs here: { done, total }
  error = "";  // why the last attempt stopped
  asks = false; // the other account has to sign in again
  alone = false; // the last attempt started by itself: nobody was waiting for it
  #stop = null;
  asked = 0; // when the hidden folder was read last
  #looked = 0;
  #failed = 0;
  #untold = false; // changed here, and not yet in the hidden folder
  #turn = 0; // counts the changes made here

  async load() {
    this.conf = (await db.get("kv", "backup.conf").catch(() => null)) || null;
    this.#untold = !!(await db.get("kv", "backup.untold").catch(() => false));
    await aside.load();
  }
  start() {
    const look = () => { if (!document.hidden && Date.now() - this.#looked > 5 * 60e3) this.look().catch(e => console.warn("backup", e)); };
    setTimeout(look, 40e3);
    let was = false;
    const signed = () => { const is = auth.connected; if (is && !was) setTimeout(() => this.refresh().catch(() => {}), 1500); was = is; }; // just signed in: is there a backup already?
    signed();
    auth.on("change", signed);
    setInterval(look, 60e3);
  }
  get due() { const { conf } = this; return !!conf && (!!conf.half || (!!conf.how && Date.now() - (conf.last?.t || 0) > SPAN[conf.how])); }
  // Is it time? Only while everything else is quiet
  async look() {
    if (!auth.connected || navigator.onLine === false || this.busy || sync.holds || !lib.root || !["ok", "warn"].includes(sync.status.state)) return;
    this.#looked = Date.now();
    if (Date.now() - this.#failed < HOUR) return;
    await this.refresh();
    if (this.due) await this.run(true);
  }

  // ---------- how it is set up ----------
  async #keep(conf, tell = true) {
    if (tell) this.#turn++;
    this.conf = conf;
    if (conf) await db.put("kv", "backup.conf", conf); else await db.del("kv", "backup.conf");
    this.emit("change");
    if (tell) await this.#tell();
  }
  async #tell() {
    await db.put("kv", "backup.untold", (this.#untold = true));
    try { await drive.hidden.write(FILE, this.conf || { off: true }); } catch (e) { if (!(e instanceof DriveError)) throw e; console.warn("backup: only this device knows about it", e); return; } // without the hidden folder it works on this device alone
    this.#untold = false;
    await db.del("kv", "backup.untold");
  }
  async refresh() { // another device may have changed it, or done it
    if (!auth.connected || navigator.onLine === false) return;
    this.asked = Date.now();
    if (this.#untold) return this.#tell();
    const turn = this.#turn, theirs = await drive.hidden.read(FILE).catch(e => { if (e instanceof AuthNeeded || e instanceof Offline) throw e; return undefined; });
    if (theirs === undefined || this.busy || turn !== this.#turn) return; // or it was changed here while the answer was on its way
    if (!theirs || theirs.off) { if (this.conf) await this.#keep(null, false); return; }
    if (JSON.stringify(theirs) !== JSON.stringify(this.conf)) await this.#keep(theirs, false);
    if (theirs.key && (!aside.stays || aside.who !== theirs.who)) { await aside.adopt(theirs.key); if (theirs.who) await aside.remember(theirs.who); }
  }
  async set(change) {
    this.conf = { ...this.conf, ...change }; // shown at once
    this.emit("change");
    if (!this.#untold) await this.refresh().catch(() => {}); // another device may have finished one in the meantime
    if (this.conf) await this.#keep({ ...this.conf, ...change }).catch(e => { if (!(e instanceof Offline)) throw e; });
    if (this.due) this.run(true);
  }
  async forget() { this.stop(); await this.#keep(null, false); await db.del("kv", "backup.untold"); this.#untold = false; this.error = ""; await aside.disconnect(); await aside.configure("", ""); } // on this device only: somebody signed out, or another account signed in
  mine(how, keep) { return this.#keep({ to: "mine", how, keep }); }
  // Another account: Google asks that person, and comes back to this page. What was chosen waits here
  async other(id, secret, how, keep) {
    await aside.configure(id, secret);
    await aside.disconnect();
    await db.put("kv", "backup.want", { how, keep });
    await aside.signIn();
  }
  async back() { // signed in there
    const { how = "week", keep = 3 } = (await db.get("kv", "backup.want")) || {}, old = this.conf;
    if (!aside.stays) throw new Error("Google did not give a lasting key for this account. Check the client secret and try again.");
    const again = old?.to === "other" && old.who === aside.who; // only the key is new
    if (old?.perm && !again) await drive2.unshare(old.src, old.perm).catch(() => {});
    await db.del("kv", "backup.want");
    this.error = "";
    this.asks = false;
    await this.#keep({ ...(again && old), to: "other", who: aside.who, key: { id: aside.cfg.id, secret: aside.cfg.secret, refresh: aside.tok.refresh }, how, keep });
  }
  async off() {
    this.stop();
    const { conf } = this;
    if (conf?.perm) await drive2.unshare(conf.src, conf.perm).catch(e => console.warn("backup: the app folder is still shared", e));
    await this.#keep(null);
    this.error = "";
    if (conf?.to === "other") await aside.disconnect();
  }

  // ---------- doing it ----------
  stop() { if (!this.busy) return; this.#stop.abort(); this.busy.ends = true; this.emit("change"); } // copies that Google is making right now are finished first
  // What would be copied: { n, bytes, free }
  async size() {
    const all = this.#docs(), a = await this.#there().about().catch(() => null), q = a?.storageQuota;
    return { n: all.length, bytes: all.reduce((n, d) => n + (d.size || 0), 0), free: q?.limit ? +q.limit - +q.usage : Infinity };
  }
  #docs() { return [...lib.docs.values()].filter(d => d.driveId && !d.trash && d.md5); }
  get skipped() { return [...lib.docs.values()].filter(d => !d.driveId && !d.trash).length; } // only on this device
  #there() { return this.conf?.to === "other" ? driveOf(aside) : drive2; }
  async run(alone = false) { // resolves with how many PDFs were copied, or null when it did not take place
    if (this.busy || !this.conf) return null;
    this.alone = alone;
    this.busy = { done: 0, total: 0 };
    this.error = "";
    this.asks = false;
    this.#stop = new AbortController();
    this.emit("change");
    let made = null;
    try {
      const work = async () => { made = await this.#all(); };
      if (navigator.locks) { if (!(await navigator.locks.request("inkshelf-backup", { ifAvailable: true }, async l => { if (!l) return false; await work(); return true; }))) throw new Halt("Another window of InkShelf is doing the backup."); } else await work();
    } catch (e) {
      if (!this.#stop.signal.aborted) {
        this.error = e instanceof Halt ? e.message : e instanceof Offline ? "The connection was lost. The backup goes on by itself later." : e instanceof AuthNeeded ? (this.conf?.to === "other" ? `Google asks ${this.conf.who} to sign in again.` : "Sign in to Google Drive again.") : /quota/i.test(`${e.reason} ${e.message}`) ? `${FULL}. The backup is not complete.` : e.message;
        this.asks = e instanceof AuthNeeded && this.conf?.to === "other";
        if (!(e instanceof Offline)) this.#failed = Date.now();
        if (!(e instanceof Halt || e instanceof Offline)) console.warn("backup", e);
      }
    } finally { this.busy = null; this.emit("change"); }
    return made;
  }
  async #all() {
    const D = this.#there(), other = this.conf.to === "other", over = () => { if (this.#stop.signal.aborted) throw new Halt(""); };
    await sync.folders();
    sync.kick();
    for (let i = 0; i < 50 && sync.pending() && navigator.onLine !== false; i++) { over(); await sleep(400); } // what was just written goes into Google Drive first
    const seen = await drive.hidden.read(FILE).catch(() => null);
    if (seen?.off) { await this.#keep(null, false); throw new Halt("The backup was turned off on another device."); }
    if (seen?.busy && seen.busy.dev !== me && Date.now() - seen.busy.t < 4 * 60e3) throw new Halt(`Your ${seen.busy.name || "other device"} is doing the backup right now.`);
    if (other) await this.#mayRead(D);
    const root = await this.#root(D);
    await this.#keep({ ...this.conf, half: true, busy: { dev: me, name: DEVICE, t: Date.now() } });
    over();

    // What is there already
    const list = await D.list(`trashed=false and ${marked("backup")}`), dirs = new Map(), byId = new Map(list.map(f => [f.id, f])), inside = f => { for (let k = 0; f && k < 60; k++) { if (f.parents?.[0] === root) return true; f = byId.get(f.parents?.[0]); } return false; };
    const now = new Map(), past = new Map(), add = (m, k, f) => { if (!m.has(k)) m.set(k, []); m.get(k).push(f); };
    for (const f of list) if (inside(f)) { const p = f.appProperties || {}; if (f.mimeType === FOLDER) dirs.set(p.dir, f); else if (p.of) add(p.old ? past : now, p.of, f); }
    for (const m of [now, past]) for (const l of m.values()) l.sort((a, b) => Date.parse(b.createdTime) - Date.parse(a.createdTime)); // the newest first

    // The same folders
    const move = (f, to) => (f.parents?.[0] === to ? {} : { addParents: to, removeParents: f.parents?.[0] });
    const dir = async (id, name, up) => {
      let f = dirs.get(id);
      if (!f) f = await D.folder(name, up, { inkshelf: "backup", dir: id }); else if (f.name !== name || f.parents?.[0] !== up) f = await D.patch(f.id, { name }, move(f, up)); else return f.id;
      dirs.set(id, f);
      return f.id;
    };
    const folderOf = async id => { let up = root; for (const f of lib.path(id)) up = await dir(f.id, f.name, up); return up; };
    for (const f of lib.folders.values()) if (f.id !== lib.root && f.id !== lib.data && !f.up && lib.place(f.id)) { over(); await folderOf(f.id); }

    const docs = this.#docs(), jobs = [], twice = [], built = d => d.edited && d.has && settings.publish !== "close"; // the PDF in Drive is updated by hand only: then the newest one is made here
    const same = (d, was, rev) => was === rev || (!!was && !rev.startsWith("ink ") && was.startsWith("ink ") && was.endsWith(rev)); // made on another device, from the same PDF and with notes that are not in it yet
    for (const d of docs) {
      const [has, ...twins] = now.get(d.driveId) || [], to = await folderOf(d.parent), rev = built(d) ? `ink ${(await lib.flush(d)).fingerprint()} ${d.md5}` : d.md5;
      if (!same(d, has?.appProperties.rev, rev)) jobs.push({ d, has, to, rev }); else if (has.name !== d.name || has.parents?.[0] !== to) jobs.push({ d, has, to });
      twice.push(...twins.filter(o => o.appProperties.rev === has.appProperties.rev)); // two devices have made the same copy at the same moment
    }
    for (const o of twice) { over(); await D.patch(o.id, { trashed: true }); }
    const fresh = jobs.filter(j => j.rev), need = fresh.reduce((n, j) => n + (j.d.size || 0), 0), q = need ? (await D.about()).storageQuota : null;
    if (q?.limit && need > +q.limit - +q.usage) throw new Halt(`There is not enough room${other ? ` in the Drive of ${this.conf.who}` : " in your Google Drive"}: the backup needs ${fmtBytes(need)}, and ${fmtBytes(Math.max(0, +q.limit - +q.usage)) || "nothing"} is free.`);
    this.busy.total = jobs.length;
    this.emit("change");

    let made = 0, beat = Date.now(), stopped = null;
    const bad = [], keep = this.conf.keep ?? 3, until = day(Date.now()), oldDir = keep && fresh.some(j => j.has) ? await dir("old", OLD, root) : "";
    const one = async ({ d, has, to, rev }) => {
      if (!rev) return void (await D.patch(has.id, { name: d.name }, move(has, to)));
      const meta = { name: d.name, parents: [to], appProperties: { inkshelf: "backup", of: d.driveId, rev, src: null, old: null } };
      const f = rev.startsWith("ink ") ? await D.upload({ meta, body: await sync.build(d), type: PDF }) : await this.#copy(D, d, meta, other);
      if (!rev.startsWith("ink ") && f.md5Checksum && f.md5Checksum !== rev) { if (f.md5Checksum !== (await drive.get(d.driveId)).md5Checksum) { await D.patch(f.id, { trashed: true }); throw new Error("The copy is not the same as the PDF."); } await D.patch(f.id, { appProperties: { rev: f.md5Checksum } }); } // it was saved again just now: then the copy is newer than expected
      made++;
      const before = [...(now.get(d.driveId) || [])];
      for (const o of before) await D.patch(o.id, keep ? { name: `${cleanName(o.name)} (until ${until}).pdf`, appProperties: { old: "1" } } : { trashed: true }, keep ? move(o, oldDir) : {});
      for (const o of [...before, ...(past.get(d.driveId) || [])].slice(keep)) if (keep || o.appProperties?.old) await D.patch(o.id, { trashed: true });
    };
    await pool(jobs, 4, async j => {
      if (stopped || this.#stop.signal.aborted) return;
      try { await one(j); } catch (e) {
        if (e instanceof Offline || e instanceof AuthNeeded || /quota/i.test(`${e.reason} ${e.message}`)) { stopped ||= e; return; }
        if (e.status !== 404 || !(await drive.get(j.d.driveId).then(f => f.trashed, x => x.status === 404).catch(() => false))) { console.warn("backup of", j.d.name, e); bad.push(cleanName(j.d.name)); } // or it was deleted just now
      }
      this.busy.done++;
      this.emit("change");
      if (Date.now() - beat > 60e3) { beat = Date.now(); await this.#keep({ ...this.conf, busy: { dev: me, name: DEVICE, t: beat } }).catch(() => {}); }
    });
    const rest = { ...this.conf, busy: undefined };
    if (stopped || this.#stop.signal.aborted) { await this.#keep(this.#stop.signal.aborted ? { ...rest, half: undefined } : rest).catch(() => {}); throw stopped || new Halt(""); } // stopped by hand: it does not go on by itself
    await this.#keep({ ...rest, half: undefined, last: { t: Date.now(), n: docs.length, made, bad: bad.length ? bad.slice(0, 5) : undefined, more: bad.length || undefined, dev: DEVICE } });
    return made;
  }
  // The other account has to see the app folder, or it cannot copy from there
  async #mayRead(D) {
    const { conf } = this, sees = () => D.get(lib.root).then(() => true, e => { if (e.status !== 404) throw e; return false; });
    if (conf.perm && conf.src === lib.root && (await sees())) return;
    if (conf.perm && conf.src !== lib.root) await drive2.unshare(conf.src, conf.perm).catch(() => {}); // the app folder is another one now
    await this.#keep({ ...conf, src: lib.root, perm: (await drive2.share(lib.root, conf.who)).id });
    for (let i = 0; i < 5 && !(await sees()); i++) await sleep(800 * 2 ** i);
  }
  // What was shared a moment ago is not always there at once
  async #copy(D, d, meta, other) {
    for (let i = 0; ; i++) {
      try { return await D.copy(d.driveId, meta); } catch (e) { if (!other || e.status !== 404 || i >= 4) throw e; await sleep(1500 * 2 ** i); }
    }
  }
  async #root(D) {
    const { conf } = this;
    let f = conf.root ? await D.get(conf.root).catch(e => { if (e.status !== 404) throw e; return null; }) : null;
    if (!f || f.trashed) f = (await D.list(`mimeType='${FOLDER}' and trashed=false and ${marked("backup-root")}`))[0] || (await D.folder(PLACE, conf.to === "other" ? "root" : (await D.get(lib.root)).parents?.[0], { inkshelf: "backup-root" }));
    if (conf.to !== "other" && (lib.folders.has(f.id) || lib.folders.has(f.parents?.[0]))) throw new Halt(`The folder "${f.name}" lies inside the app folder. Move it out in Google Drive, then start the backup again.`);
    if (conf.root !== f.id || conf.name !== f.name) await this.#keep({ ...conf, root: f.id, name: f.name });
    return f.id;
  }
}
const drive2 = driveOf(auth); // the account of the library
export const backup = new Backup();
