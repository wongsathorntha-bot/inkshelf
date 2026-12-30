// Google sign-in for a personal app, without any server.
//
// Every device shows one button, Sign in with Google. Behind it:
//  - Where the client secret is known, Google gives a key that lasts (a refresh token). The device that was set up first keeps
//    this key in the app's hidden folder in the person's own Drive (connection.js). Every other device finds it there after its
//    own sign-in, so all of them stay signed in.
//  - Where it is not known, Google only allows one hour at a time. The hour is renewed quietly while the person is signed in to
//    Google in this browser: in a hidden frame, or where the browser forbids that, with a short trip to Google when the app opens.
import { db } from "./db.js";
import { uid, b64encode, b64decode, Emitter, isWebKit } from "./util.js";

const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const DRIVE = "https://www.googleapis.com/auth/drive";
const SCOPE = `${DRIVE} https://www.googleapis.com/auth/drive.appdata`;
const PENDING = "inkshelf.signin", NOQUIET = "inkshelf.noquiet";

export class AuthNeeded extends Error {
  constructor(msg = "Sign in to Google Drive to continue") { super(msg); this.name = "AuthNeeded"; }
}
const b64url = u8 => b64encode(u8).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = t => b64decode(t.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((t.length + 3) % 4));
const isClient = id => /^[\w-]+\.apps\.googleusercontent\.com$/.test(id);
const ends = seconds => Date.now() + (+seconds || 3600) * 1000;
const NOBOX = "Google Drive access was not allowed. Sign in again and tick every box on Google's page.";

class Auth extends Emitter {
  cfg = { id: "", secret: "" };
  tok = null; // { access, exp, refresh }
  who = ""; // the account's address: with it Google does not ask which account
  #refreshing = null;
  #quiet = null;
  #noFrame = isWebKit; // Safari keeps Google's cookies away from hidden frames
  #tried = 0; // when the hour was last renewed quietly, or that failed

  async load() {
    const site = (self.INKSHELF_CONFIG?.clientId || "").trim(), mine = (await db.get("kv", "oauth")) || {}, same = !site || !mine.id || mine.id === site;
    this.cfg = { id: site || mine.id || "", secret: (same && mine.secret) || "" };
    this.tok = (same && (await db.get("kv", "token"))) || null;
    this.who = (await db.get("kv", "who")) || "";
  }
  get inSite() { return isClient((self.INKSHELF_CONFIG?.clientId || "").trim()); } // the Client ID is part of this copy of the app
  get configured() { return isClient(this.cfg.id); }
  get stays() { return !!(this.tok?.refresh && this.cfg.secret); }
  get connected() { return !!this.tok && (this.stays || this.tok.exp > Date.now() + 5e3); }
  get expired() { return !!this.tok && !this.connected; } // was signed in, but the hour is over
  get redirectUri() { return location.origin + location.pathname.replace(/[^/]*$/, ""); }

  // The Client ID may have been added to config.js after this device stored the app: ask the site itself.
  async look() {
    try {
      const m = /^[^/\n]*clientId:\s*["']([^"']+)["']/m.exec(await (await fetch(`config.js?${Date.now()}`, { cache: "no-store" })).text());
      if (!m || !isClient(m[1].trim())) return false;
      self.INKSHELF_CONFIG = { ...self.INKSHELF_CONFIG, clientId: m[1].trim() };
      await this.load();
      return true;
    } catch { return false; }
  }
  async configure(id, secret) {
    this.cfg = { id: id.trim(), secret: secret.trim() };
    await db.put("kv", "oauth", this.cfg);
  }
  async #save(tok) {
    this.tok = tok;
    if (tok) { await db.put("kv", "token", tok); try { localStorage.removeItem(NOQUIET); } catch {} } else await db.del("kv", "token");
    this.emit("change");
  }
  // Remembers whose Drive this is. True when it is another account than before.
  async remember(email) {
    const other = !!this.who && this.who !== email;
    if (this.who !== email) await db.put("kv", "who", (this.who = email));
    return other;
  }

  async #address(state, { quiet, verifier }) {
    const p = new URLSearchParams({ client_id: this.cfg.id, redirect_uri: this.redirectUri, scope: SCOPE, state, include_granted_scopes: "true" });
    if (this.who) p.set("login_hint", this.who);
    if (verifier) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
      for (const [k, v] of Object.entries({ response_type: "code", access_type: "offline", prompt: "consent", code_challenge: b64url(digest), code_challenge_method: "S256" })) p.set(k, v);
    } else p.set("response_type", "token");
    if (quiet) p.set("prompt", "none");
    return `${AUTH}?${p}`;
  }
  async signIn({ quiet = false } = {}) {
    if (!this.configured) throw new Error("This copy of the app needs its one-time setup first.");
    const verifier = !quiet && this.cfg.secret ? b64url(crypto.getRandomValues(new Uint8Array(48))) : "", state = uid(20);
    localStorage.setItem(PENDING, JSON.stringify({ verifier, state, quiet }));
    location.assign(await this.#address(state, { quiet, verifier }));
  }

  // Runs once at start: finishes a sign-in when Google just sent us back here.
  // { ok } signed in, { error } a text to show, { stray } it came back to another window than the one that asked, {} nothing.
  async finish() {
    const q = new URLSearchParams(location.search), f = new URLSearchParams(location.hash.slice(1));
    const got = q.has("state") && (q.has("code") || q.has("error")) ? q : f.has("state") && (f.has("access_token") || f.has("error")) ? f : null;
    if (!got) return {};
    history.replaceState(null, "", this.redirectUri);
    let want = null;
    try { want = JSON.parse(localStorage.getItem(PENDING)); localStorage.removeItem(PENDING); } catch {}
    const mine = want && want.state === got.get("state"), error = got.get("error");
    if (error) {
      if (mine && want.quiet) { localStorage.setItem(NOQUIET, "1"); return {}; } // Google wants to see the person: the button does that
      return { error: error === "access_denied" ? "Google sign-in was cancelled." : `Google sign-in failed: ${error}` };
    }
    const scope = got.get("scope");
    if (scope && !scope.split(/\s+/).includes(DRIVE)) return { error: NOBOX };
    if (!mine) {
      if (this.connected) return { ok: true };
      return { stray: got.get("access_token") ? { access: got.get("access_token"), exp: ends(got.get("expires_in")) } : {} };
    }
    if (got.get("access_token")) { await this.#save({ access: got.get("access_token"), exp: ends(got.get("expires_in")) }); return { ok: true, quiet: want.quiet }; }
    try {
      const t = await this.#post({ grant_type: "authorization_code", code: got.get("code"), redirect_uri: this.redirectUri, code_verifier: want.verifier });
      await this.#save({ access: t.access_token, exp: ends(t.expires_in), refresh: t.refresh_token || this.tok?.refresh });
      return { ok: true };
    } catch (e) {
      return { error: `Google sign-in failed: ${e.message}` };
    }
  }
  async #post(body, cfg = this.cfg) {
    let res;
    try {
      res = await fetch(TOKEN, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: cfg.id, client_secret: cfg.secret, ...body }) });
    } catch { throw Object.assign(new Error("no connection"), { offline: true }); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(j.error_description || j.error || `HTTP ${res.status}`), { code: j.error });
    return j;
  }

  async token(force = false) {
    if (!this.stays) {
      const left = (this.tok?.exp || 0) - Date.now();
      if (!force && left > 5e3) { if (left < 600e3 && Date.now() - this.#tried > 24e4) this.quietly(); return this.tok.access; } // the last ten minutes: renew in good time
      if (this.tok && (await this.quietly())) return this.tok.access;
      throw new AuthNeeded();
    }
    if (!force && this.tok.access && this.tok.exp > Date.now() + 90e3) return this.tok.access;
    this.#refreshing ||= (async () => {
      try {
        const t = await this.#post({ grant_type: "refresh_token", refresh_token: this.tok.refresh });
        await this.#save({ access: t.access_token, exp: ends(t.expires_in), refresh: t.refresh_token || this.tok.refresh });
      } catch (e) {
        if (e.offline) throw e;
        if (e.code === "invalid_grant") { await this.#save(null); throw new AuthNeeded("Google ended this connection. Sign in again."); }
        throw new AuthNeeded(`Google refused the connection: ${e.message}`);
      } finally { this.#refreshing = null; }
    })();
    await this.#refreshing;
    return this.tok.access;
  }

  // Renews the hour in a hidden frame, without the person noticing. True when it worked.
  quietly() {
    if (this.#quiet) return this.#quiet;
    if (this.#noFrame || !this.configured || navigator.onLine === false || (this.expired && Date.now() - this.#tried < 3e4)) return Promise.resolve(false);
    this.#tried = Date.now();
    return (this.#quiet = (async () => {
      const state = `quiet${uid(20)}`, frame = document.createElement("iframe");
      frame.hidden = true;
      frame.src = await this.#address(state, { quiet: true });
      const answer = await new Promise(done => {
        const hear = e => {
          if (e.origin !== location.origin || e.source !== frame.contentWindow || typeof e.data?.inkshelf !== "string") return;
          const q = new URLSearchParams(e.data.inkshelf.slice(1));
          if (q.get("state") === state) { removeEventListener("message", hear); done(q); }
        };
        addEventListener("message", hear);
        setTimeout(() => { removeEventListener("message", hear); done(null); }, 9000);
        document.body.append(frame);
      });
      frame.remove();
      this.#quiet = null;
      if (answer && !answer.get("access_token")) this.#noFrame = true; // no cookies in frames here, or Google wants to see the person
      if (!answer?.get("access_token")) return false;
      await this.#save({ access: answer.get("access_token"), exp: ends(answer.get("expires_in")) });
      return true;
    })());
  }
  // The same with a visible trip to Google and back, which takes about a second. True when the page is leaving.
  async trip() {
    if (!this.configured || this.stays || !this.expired || localStorage.getItem(NOQUIET) || navigator.onLine === false) return false;
    try { await fetch("https://www.googleapis.com/drive/v3/about?fields=user", { signal: AbortSignal.timeout(4000) }); } catch { return false; } // no internet: stay here
    await this.signIn({ quiet: true });
    return true;
  }

  // Takes over a lasting connection that another device of the same person made. False when it does not work (any more).
  async adopt({ id, secret, refresh } = {}) {
    if (!secret || id !== this.cfg.id) return false;
    this.cfg = { id, secret };
    await db.put("kv", "oauth", this.cfg); // also with a dead key: then the next sign-in makes a new one that lasts
    if (!refresh) return false;
    let t;
    try { t = await this.#post({ grant_type: "refresh_token", refresh_token: refresh }); } catch { return false; }
    await this.#save({ access: t.access_token, exp: ends(t.expires_in), refresh });
    return true;
  }

  // The connection as one line of text (also shown as a QR code), for a device where the sign-in does not work.
  connectionCode({ id, secret } = this.cfg, tok = this.tok) { return "inkshelf1." + b64url(new TextEncoder().encode(JSON.stringify([id, secret, tok.refresh || "", ...(tok.refresh ? [] : [tok.access, tok.exp])]))); }
  async useConnectionCode(text) {
    const m = /inkshelf1\.([\w-]+)/.exec(text || "");
    if (!m) throw new Error("That is not an InkShelf connection code.");
    let parts;
    try { parts = JSON.parse(new TextDecoder().decode(unb64url(m[1]))); } catch { throw new Error("The connection code is incomplete. Copy it again."); }
    const [id, secret, refresh, access = "", exp = 0] = parts;
    if (!refresh && exp < Date.now() + 6e4) throw new Error("This code is too old. Sign in again and copy a new one.");
    await this.configure(id, secret);
    if (refresh) { this.tok = { access: "", exp: 0, refresh }; await this.token(true); } else await this.#save({ access, exp });
  }
  async disconnect() { await this.#save(null); await db.del("kv", "who"); this.who = ""; }
}
export const auth = new Auth();
