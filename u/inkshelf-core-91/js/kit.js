// The pencil case: the colours of the pens and of the highlighters, five each at most, and how a new text box looks.
// It is the same on all devices of a person. In Drive it lies in the app's hidden folder, and of each of the three the newest choice wins.
//   { pens: [[colours], when], marks: [[colours], when], text: [look or null, when] }     when: 0 as long as nobody has chosen
//   look: { ff: font, fs: size, c: colour, bg: background, b, i, u, s: 1 or nothing, a: "c" | "r" | "j", sp: line spacing }
import { db } from "./db.js";
import { auth } from "./auth.js";
import { drive } from "./drive.js";
import { lib } from "./lib.js";
import { PENS, MARKERS } from "./inks.js";
import { FACES, FIRST } from "./type.js";
import { Emitter, clamp, debounce } from "./util.js";

export const MOST = 5;
const FILE = "kit.json", HEX = /^#[0-9A-F]{6}$/, KINDS = ["pens", "marks", "text"];
export const PLAIN = { ff: FIRST, fs: 13, c: PENS[0], bg: "" }; // a text box as long as nothing was chosen
const start = () => ({ pens: [[...PENS], 0], marks: [[...MARKERS], 0], text: [null, 0] });

// Without what is not chosen. Then the same look is the same text too
export function tidy({ ff, fs, c, bg, b, i, u, s, a, sp }) { return { ff: ff || FIRST, fs, c, bg: bg || "", ...(b && { b: 1 }), ...(i && { i: 1 }), ...(u && { u: 1 }), ...(s && { s: 1 }), ...(a && { a }), ...(sp && Math.abs(sp - 1) > 0.02 && { sp }) }; }
export const alike = (x, y) => JSON.stringify(x) === JSON.stringify(y);

// What was stored, or comes from another device: only what this one understands
const colours = l => (Array.isArray(l) && l.length && l.length <= MOST && l.every(c => HEX.test(c)) ? l : undefined);
const READ = { pens: colours, marks: colours, text: t => (t === null ? null : t && HEX.test(t.c) && (!t.bg || HEX.test(t.bg)) && t.fs > 0 ? tidy({ ...t, ff: t.ff in FACES ? t.ff : FIRST, fs: clamp(+t.fs, 5, 144) }) : undefined) };

class Kit extends Emitter { // "change": { kind, was }
  #v = start();
  #asked = 0; // when the hidden folder was read last
  #turn = Promise.resolve();
  get pens() { return this.#v.pens[0]; }
  get marks() { return this.#v.marks[0]; }
  get text() { return this.#v.text[0]; }

  async load() { // also when another window has changed something
    const got = await db.get("kv", "kit").catch(() => null);
    if (got) this.#take(got, () => true); else this.#first(await db.get("kv", "pen").catch(() => null));
  }
  // Up to version 2.2 the ten colours of the app were always there, and beside them up to four of one's own. What a tool has in use stays in any case
  #first(old) {
    if (!old) return;
    let some = false;
    const use = { pens: [old.pen?.c, old.shape?.c, old.hl?.line], marks: [old.hl?.c, old.free?.c] }, light = c => 0.3 * parseInt(c.slice(1, 3), 16) + 0.59 * parseInt(c.slice(3, 5), 16) + 0.11 * parseInt(c.slice(5, 7), 16) > 165;
    for (const [k, other, base] of [["pens", "marks", PENS], ["marks", "pens", MARKERS]]) {
      const own = [...new Set([...use[k], ...(old.colors || [])])].filter(c => HEX.test(c) && !base.includes(c) && (use[k].includes(c) || (!use[other].includes(c) && light(c) === (k === "marks")))).slice(0, MOST), rest = [...base];
      while (own.length + rest.length > MOST) { const i = rest.findLastIndex(c => !use[k].includes(c)); rest.splice(i < 0 ? rest.length - 1 : i, 1); } // the last ones go, but not those in use
      this.#v[k] = [[...rest, ...own], 0];
      some ||= own.length > 0;
    }
    if (some) this.#keep();
  }
  #keep() { return db.put("kv", "kit", this.#v).then(() => lib.tell("kit")); }

  // ---------- choosing ----------
  async put(kind, value) {
    const [was, at] = this.#v[kind];
    this.#v[kind] = [value, Math.max(Date.now(), at + 1)];
    this.emit("change", { kind, was });
    await this.#keep();
    this.#soon();
  }
  reset(kind) { return this.put(kind, start()[kind][0]); } // as the app came
  isOwn(kind) { return !alike(this[kind], start()[kind][0]); }

  // ---------- the other devices ----------
  #take(theirs, newer = (x, mine) => x[1] > mine[1]) { // true when there was something new
    let some = false;
    for (const kind of KINDS) {
      const x = theirs?.[kind], mine = this.#v[kind], v = Array.isArray(x) && x[1] >= 0 ? READ[kind](x[0]) : undefined;
      if (v === undefined || !newer(x, mine)) continue;
      this.#v[kind] = [v, x[1]];
      some = true;
      if (!alike(v, mine[0])) this.emit("change", { kind, was: mine[0] });
    }
    return some;
  }
  #soon = debounce(() => this.refresh(), 1500);
  later = debounce(() => this.refresh(), 6000); // for what another window has chosen, in case it was closed at once
  start() {
    const look = () => { if (!document.hidden && Date.now() - this.#asked > 45e3) this.refresh(); };
    let was = false;
    const signed = () => { const is = auth.connected; if (is && !was) setTimeout(look, 2500); was = is; };
    signed();
    auth.on("change", signed);
    document.addEventListener("visibilitychange", look);
    addEventListener("focus", look);
  }
  // Without internet, or without the hidden folder, the choice waits here: it is newer than what lies there, so it goes there another time
  refresh() { return (this.#turn = this.#turn.then(() => this.#share()).catch(e => console.warn("the pencil case stays on this device for now", e))); } // one after the other
  async #share() {
    if (!auth.connected || navigator.onLine === false) return;
    this.#asked = Date.now();
    const theirs = await drive.hidden.read(FILE);
    if (this.#take(theirs)) await this.#keep();
    if (KINDS.some(k => this.#v[k][1] > (theirs?.[k]?.[1] || 0))) await drive.hidden.write(FILE, this.#v);
  }
  async newAccount() { // somebody else has signed in: what that person has chosen elsewhere counts, not what lies here
    for (const k of KINDS) this.#v[k] = [this.#v[k][0], 0];
    this.#asked = 0;
    await this.#keep();
  }
}
export const kit = new Kit();
lib.on("kit", async () => { await kit.load(); kit.later(); }); // changed in another window
