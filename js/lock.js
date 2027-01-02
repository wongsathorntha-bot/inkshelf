// A passcode for this device. A button locks the app, or it locks itself when nobody has used it for a while.
// This keeps other people out of the app. It does not encrypt what is stored: whoever can read the browser's files does not need the app.
//
// The passcode itself is never stored, only what PBKDF2 makes of it. All windows of the app are locked and opened together.
import { db } from "./db.js";
import { auth } from "./auth.js";
import { h, fill, Emitter, b64encode, b64decode } from "./util.js";
import { icon, dialog, toast } from "./ui.js";

const STATE = "inkshelf.lock"; // in localStorage, shared by all windows: { on: locked, seen: last used, bad: wrong attempts in a row, wait: no attempt before }
const ROUNDS = 300000, MIN = 60000;
const PAUSES = [0, 0, 0, 0, 0.5, 0.5, 1, 5, 15]; // minutes to wait after so many wrong attempts in a row
export const WHEN = [[-1, "When I leave the app"], [1, "After 1 minute"], [2, "After 2 minutes"], [5, "After 5 minutes"], [15, "After 15 minutes"], [30, "After 30 minutes"], [60, "After 1 hour"], [0, "Only when I lock it"]];

const read = () => { try { return JSON.parse(localStorage.getItem(STATE)) || {}; } catch { return {}; } };
const note = x => { try { localStorage.setItem(STATE, JSON.stringify({ ...read(), ...x })); } catch {} };
async function mix(code, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(code), "PBKDF2", false, ["deriveBits"]);
  return b64encode(new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ROUNDS }, key, 256)));
}

// The keys 0 to 9 and a dot for every digit. done(code) runs when all digits are there. A keyboard works too, see type()
function pad(n, done) {
  let code = "", held = false;
  const dots = h(".codedots", { role: "img" }), say = h("p.padsay", { role: "status", "aria-live": "polite" });
  const show = () => { fill(dots, Array.from({ length: n }, (_, i) => h(`i${i < code.length ? ".on" : ""}`))); dots.setAttribute("aria-label", `${code.length} of ${n} digits`); };
  const type = async k => {
    if (held) return;
    if (k === "Backspace") code = code.slice(0, -1); else if (/^\d$/.test(k) && code.length < n) code += k; else return;
    say.textContent = "";
    show();
    if (code.length < n) return;
    held = true;
    const c = code;
    await new Promise(r => setTimeout(r, 90)); // the last dot is seen
    const bad = await done(c);
    code = "";
    held = false;
    if (bad) { say.textContent = bad; dots.classList.remove("no"); void dots.offsetWidth; dots.classList.add("no"); }
    show();
  };
  const key = (k, label, inside = k) => h(`button.key${label ? ".quiet" : ""}`, { type: "button", "aria-label": label || k, onclick: () => type(k) }, inside);
  const keys = h(".keys", ..."123456789".split("").map(k => key(k)), h("span"), key("0"), key("Backspace", "Delete the last digit", icon("back", 26)));
  show();
  return {
    el: h(".pad", dots, say, keys), type,
    length(x) { n = x; code = ""; show(); },
    text(x) { say.textContent = x; },
    rest(on) { held = on; for (const b of keys.querySelectorAll("button")) b.disabled = on; },
  };
}

class Lock extends Emitter {
  cfg = null; // { salt, hash, n: digits, idle: minutes, 0 only by the button, -1 as soon as the app is left }
  away = false; // the app itself goes to Google and comes back: that is not leaving it
  #view = null;
  #pad = null; // the keys that a keyboard types on
  #seen = 0;
  #told = 0;

  get set() { return !!this.cfg; }
  get locked() { return !!this.#view; }

  // Before anything is shown: was it locked, or not used for too long?
  async load() {
    this.cfg = (await db.get("kv", "lock").catch(() => null)) || null;
    const s = read();
    if (this.cfg && (s.on || Date.now() - (s.seen || 0) > (this.cfg.idle > 0 ? this.cfg.idle : 1) * MIN)) this.now();
    this.#use(true);
    addEventListener("storage", async e => { // another window locked or opened the app, or changed the passcode
      if (e.key !== STATE) return;
      this.cfg = (await db.get("kv", "lock").catch(() => null)) || null;
      if (this.cfg && read().on) this.now(); else this.#open();
    });
    for (const n of ["pointerdown", "pointermove", "wheel", "touchmove", "keydown"]) addEventListener(n, () => this.#use(), { capture: true, passive: true });
    document.addEventListener("visibilitychange", () => { if (document.hidden) { if (this.cfg?.idle === -1 && !this.away) this.now(); else this.#use(true); } else this.#look(); });
    addEventListener("pageshow", () => { this.away = false; this.#look(); });
    auth.on("leave", () => { this.away = true; });
    setInterval(() => this.#look(), 5000);
  }
  #use(tell) {
    if (this.locked) return;
    this.#seen = Date.now();
    if (tell || this.#seen - this.#told > 4000) { this.#told = this.#seen; if (this.cfg) note({ seen: this.#seen }); }
  }
  #look() {
    if (!this.cfg || this.locked || !(this.cfg.idle > 0)) return;
    if (Date.now() - Math.max(this.#seen, read().seen || 0) > this.cfg.idle * MIN) this.now(); // used in another window: that counts too
  }

  async #right(code) { return !!this.cfg && (await mix(code, b64decode(this.cfg.salt))) === this.cfg.hash; }
  async #keep(code, idle) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    this.cfg = { salt: b64encode(salt), hash: await mix(code, salt), n: code.length, idle };
    await db.put("kv", "lock", this.cfg);
    note({ on: false, seen: Date.now(), bad: 0, wait: 0 });
    this.emit("change");
  }
  async when(idle) { this.cfg = { ...this.cfg, idle }; await db.put("kv", "lock", this.cfg); note({ seen: Date.now() }); this.emit("change"); }
  async off() {
    this.cfg = null;
    await db.del("kv", "lock");
    try { localStorage.removeItem(STATE); } catch {}
    this.#open();
    this.emit("change");
  }

  // ---------- locked ----------
  now() {
    if (this.locked || !this.cfg) return;
    note({ on: true });
    const d = (this.#view = h("dialog.lockview", { "aria-label": "OVRA is locked", oncancel: e => e.preventDefault() }));
    const again = () => { if (this.#view === d && d.isConnected && !d.open) d.showModal(); };
    d.addEventListener("close", again); // Escape pressed twice closes any dialog in Chrome
    document.body.append(d);
    document.documentElement.classList.add("locked"); // hides everything else, see app.css
    this.#front(d);
    d.showModal();
    // A question that something else asks in the meantime would lie above the lock: the lock goes in front again
    new MutationObserver((_, o) => { if (this.#view !== d) return o.disconnect(); const top = [...document.querySelectorAll("dialog[open]")].at(-1); if (top && top !== d) { document.body.append(d); d.close(); again(); } }).observe(document.body, { childList: true });
    this.emit("change");
  }
  #front(d) {
    const p = (this.#pad = pad(this.cfg.n, code => this.#try(code)));
    fill(d, h(".lockbox", h("img", { src: "icons/icon-192.png", alt: "", width: 64, height: 64 }), h("h1", "OVRA is locked"), p.el, h("button.linky.forgot", { type: "button", onclick: () => this.#forgot(d) }, "Forgot the passcode?")));
    this.#pause();
  }
  async #try(code) {
    if (await this.#right(code)) { note({ on: false, seen: Date.now(), bad: 0, wait: 0 }); this.#open(); return; }
    const bad = (read().bad || 0) + 1, min = PAUSES[Math.min(bad, PAUSES.length) - 1];
    note({ bad, wait: min ? Date.now() + min * MIN : 0 });
    if (min) setTimeout(() => this.#pause(), 0);
    return "Wrong passcode";
  }
  #pause() { // after several wrong attempts: how long until the next one
    const p = this.#pad, left = Math.ceil(((read().wait || 0) - Date.now()) / 1000);
    if (!p || !this.locked) return;
    p.rest(left > 0);
    if (left <= 0) return p.text(read().bad > 4 ? "Try again" : "");
    p.text(`Wrong passcode. Try again in ${left > 90 ? `${Math.ceil(left / 60)} minutes` : `${left} seconds`}`);
    clearTimeout(this.waiting);
    this.waiting = setTimeout(() => this.#pause(), 500);
  }
  #open() {
    const d = this.#view;
    if (!d) return;
    this.#view = this.#pad = null;
    clearTimeout(this.waiting);
    document.documentElement.classList.remove("locked");
    d.close();
    d.remove();
    this.#use(true);
    this.emit("change");
  }
  // Whoever can sign in to the Google account of this library may take the passcode away: that person can open the PDFs in Google Drive anyway
  #forgot(d) {
    this.#pad = null;
    const back = h("button.plain", { type: "button", onclick: () => this.#front(d) }, "Back");
    fill(d, h(".lockbox", h("img", { src: "icons/icon-192.png", alt: "", width: 64, height: 64 }), h("h1", "Forgot the passcode?"),
      auth.configured && auth.who
        ? [h("p", `Sign in with the Google account of this library (${auth.masked}). Then the passcode is gone, and you can set a new one. Your PDFs and notes stay as they are.`), h("button.primary", { type: "button", onclick: () => auth.signIn({ prove: true }).catch(e => { fill(back.parentElement.querySelector(".padsay"), e.message); }) }, "Sign in with Google")]
        : [h("p", "This device is not signed in to Google, so InkShelf cannot check who you are. You can only start again: that removes everything InkShelf has stored on this device, also what is not in Google Drive."), h("button.danger", { type: "button", onclick: e => { if (e.currentTarget.dataset.sure) wipe(); else { e.currentTarget.dataset.sure = "1"; e.currentTarget.textContent = "Yes, remove everything from this device"; } } }, "Start again")],
      h("p.padsay"), back));
  }
  say(text) { const p = this.#view?.querySelector(".padsay"); if (p) p.textContent = text; }
  key(e) { // while it is locked, no key reaches the app behind
    e.stopImmediatePropagation();
    if (/^dr/.test(e.type)) e.preventDefault(); // a file that is dropped would replace the app
    if (e.type === "keydown" && this.#pad && !e.ctrlKey && !e.metaKey && !e.altKey && (/^\d$/.test(e.key) || e.key === "Backspace")) { e.preventDefault(); this.#pad.type(e.key); }
  }

  // ---------- setting it ----------
  // A window with the keys. check(code) says what is wrong with it, or nothing. Resolves with the code, or null
  #askCode(title, text, n, check, { other } = {}) {
    return new Promise(ok => {
      let out = null;
      const words = h("p", text), p = pad(n, async code => { const bad = await check(code, x => { words.textContent = x; }); if (bad !== undefined) return bad; out = code; d.close(""); });
      const swap = other && h("button.linky", { type: "button", onclick: () => { n = n === 6 ? 4 : 6; swap.textContent = `Use ${n === 6 ? 4 : 6} digits`; p.length(n); check(null); words.textContent = text.replace("6", n); } }, "Use 4 digits");
      const d = dialog({ title, body: h(".padbox", words, p.el, swap), onclose: () => ok(out) });
      d.addEventListener("keydown", e => { if (/^\d$/.test(e.key) || e.key === "Backspace") { e.preventDefault(); p.type(e.key); } });
      d.querySelector(".key").focus();
    });
  }
  async choose() { // a new passcode, typed twice
    let first = null;
    const idle = this.cfg?.idle ?? 5;
    const code = await this.#askCode(this.cfg ? "Change the passcode" : "Set a passcode", "Choose 6 digits.", 6, (c, say) => {
      if (c === null) { first = null; return; }
      if (first === null) { first = c; say("Once more, to be sure."); return ""; }
      if (first === c) return undefined;
      first = null;
      say(`Choose ${c.length} digits.`);
      return "They were not the same. Start again.";
    }, { other: true });
    if (!code) return false;
    const was = !!this.cfg;
    await this.#keep(code, idle);
    toast(was ? "The passcode is changed" : "The passcode is set for this device");
    return true;
  }
  prove(title) { // the present passcode, before it is changed or taken away
    return this.#askCode(title, "Enter your passcode.", this.cfg.n, async c => {
      const { wait = 0, bad = 0 } = read();
      if (Date.now() < wait) return `Try again in ${Math.ceil((wait - Date.now()) / 1000)} seconds`;
      if (await this.#right(c)) { note({ bad: 0, wait: 0 }); return undefined; }
      const min = PAUSES[Math.min(bad + 1, PAUSES.length) - 1];
      note({ bad: bad + 1, wait: min ? Date.now() + min * MIN : 0 });
      return "Wrong passcode";
    });
  }
}
async function wipe() {
  await new Promise(ok => { const rq = indexedDB.deleteDatabase("inkshelf"); rq.onsuccess = rq.onerror = rq.onblocked = ok; });
  try { localStorage.clear(); sessionStorage.clear(); } catch {}
  location.reload();
}

export const lock = new Lock();
for (const n of ["keydown", "keyup", "keypress", "paste", "copy", "cut", "dragenter", "dragover", "drop"]) addEventListener(n, e => { if (lock.locked) lock.key(e); }, true); // here and not later: this must come before everybody else's
