// Google sign-in for a personal app, without any server.
//
// Every device shows one button, Sign in with Google. Behind it:
//  - Where the client secret is known, Google gives a key that lasts (a refresh token). The device that was set up first keeps
//    this key in the app's hidden folder in the person's own Drive (connection.js). Every other device finds it there after its
//    own sign-in, so all of them stay signed in.
//  - Where it is not known, Google only allows one hour at a time. The hour is renewed quietly while the person is signed in to
//    Google in this browser: in a hidden frame, or where the browser forbids that, with a short trip to Google when the app opens.
import { db } from "./db.js";
import { uid, b64encode, b64decode, Emitter, isWebKit, sleep } from "./util.js";

const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const DEVICE = "https://oauth2.googleapis.com/device/code";
const DRIVE = "https://www.googleapis.com/auth/drive";
// A sign-in with no website. Google only allows these scopes for it, not the whole of Drive.
const CODE_SCOPE = "https://www.googleapis.com/auth/drive.file email";
const SCOPE = DRIVE; // one permission: your Google Drive. Google then shows one Allow, not a list of boxes
const PENDING = "inkshelf.signin", NOQUIET = "inkshelf.noquiet", AWAY = "inkshelf.away";

export class AuthNeeded extends Error {
  constructor(msg = "Sign in to Google Drive to continue") { super(msg); this.name = "AuthNeeded"; }
}
const b64url = u8 => b64encode(u8).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = t => b64decode(t.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((t.length + 3) % 4));
const isClient = id => /^[\w-]+\.apps\.googleusercontent\.com$/.test(id);
const inConfig = name => (self.INKSHELF_CONFIG?.[name] || "").trim(); // config.js: clientId is the registration of the owner, friendsId one that lets other people in with their own Drive
const ends = seconds => Date.now() + (+seconds || 3600) * 1000;
const NOBOX = "Press Allow on Google's page so OVRA can use your Drive.";

class Auth extends Emitter {
  constructor(side = "") { super(); this.side = side; } // side: another account beside the own one, see backup.js. It has a registration and a key of its own
  #key(name) { return this.side ? `${this.side}.${name}` : name; }
  cfg = { id: "", secret: "" };
  tok = null; // { access, exp, refresh }
  who = ""; // the account's address: with it Google does not ask which account
  #refreshing = null;
  #quiet = null;
  #noFrame = isWebKit; // Safari keeps Google's cookies away from hidden frames
  #tried = 0; // when the hour was last renewed quietly, or that failed

  async load() {
    const site = this.side ? "" : inConfig("clientId"), friends = this.side ? "" : inConfig("friendsId"), [mine, tok, who] = await Promise.all(["oauth", "token", "who"].map(k => db.get("kv", this.#key(k))));
    const known = !!mine?.id && (mine.own || mine.id === site || mine.id === friends); // chosen on this device: that stays
    const id = known ? mine.id : !isClient(friends) ? site || mine?.id || "" : (tok || who) ? site : "", same = !mine?.id || mine.id === id; // signed in from the time before there was a choice: that is the owner
    this.cfg = { id, secret: (same && mine?.secret) || "" };
    this.tok = (same && tok) || null;
    this.who = who || "";
    this.device = (await db.get("kv", this.#key("device"))) || null;
    this.chosen = !!mine?.id;
    if (this.tok?.via === "code" && this.device?.id) this.cfg = { id: this.device.id, secret: this.device.secret || "" };
  }
  chosen = false; // somebody has decided on this device which registration it uses
  get inSite() { return isClient(inConfig("clientId")); } // the Client ID is part of this copy of the app
  get asks() { return !this.configured && isClient(inConfig("friendsId")); } // nobody has signed in here yet: is it the owner of this copy, or somebody else?
  get fresh() { return this.inSite && this.cfg.id === inConfig("clientId") && !this.chosen && !this.tok && !this.who; } // the registration of the owner, and nobody has signed in here yet: Google would turn everybody else away
  get apart() { return this.inSite && this.configured && !this.guest && this.cfg.id !== inConfig("clientId"); } // somebody else, with a registration of their own
  get guest() { return !!this.cfg.id && this.cfg.id === inConfig("friendsId"); } // somebody else, with their own Drive. Without a secret, so Google is asked again every hour
  as(owner) { return this.configure(inConfig(owner ? "clientId" : "friendsId"), ""); }
  get configured() { return isClient(this.cfg.id); }
  get stays() { return !!(this.tok?.refresh && this.cfg.secret); }
  get connected() { return !!this.tok && (this.stays || this.tok.exp > Date.now() + 5e3); }
  get expired() { return !!this.tok && !this.connected; } // was signed in, but the hour is over
  get redirectUri() {
    let path = location.pathname;
    if (!path.endsWith("/")) path = /\.[a-z0-9]+$/i.test(path) ? path.replace(/[^/]*$/, "") : `${path}/`;
    return location.origin + path;
  }
  get #onGitHub() { return location.hostname.endsWith("github.io"); }
  get hasDevice() { return isClient(this.device?.id || "") && (this.device?.secret || "").length > 8; }
  async saveDevice(id, secret) {
    this.device = { id: id.trim(), secret: secret.trim() };
    if (!isClient(this.device.id) || this.device.secret.length < 8) throw new Error("Paste the client ID and the client secret from a TVs and Limited Input devices client.");
    await db.put("kv", this.#key("device"), this.device);
  }
  // Sign in from any address. Google shows a short code, the person presses Allow, and this app receives the key. No GitHub page is involved.
  async signInWithCode({ onCode, signal } = {}) {
    if (!this.hasDevice) throw new Error("Add the Google client for this sign-in first.");
    const began = await fetch(DEVICE, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: this.device.id, scope: CODE_SCOPE }) });
    const start = await began.json().catch(() => ({}));
    if (!began.ok) throw new Error(this.#deviceError(start));
    onCode?.({ userCode: start.user_code, url: start.verification_url || "https://www.google.com/device" });
    const wait = Math.max(5, start.interval || 5) * 1000;
    const deadline = Date.now() + (start.expires_in || 1800) * 1000;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error("Sign-in was cancelled.");
      await sleep(wait);
      if (signal?.aborted) throw new Error("Sign-in was cancelled.");
      const res = await fetch(TOKEN, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: this.device.id, client_secret: this.device.secret, device_code: start.device_code, grant_type: "urn:ietf:params:oauth:grant-type:device_code" }) });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.access_token) {
        this.cfg = { id: this.device.id, secret: this.device.secret };
        await this.#keepCfg();
        await this.#save({ access: j.access_token, exp: ends(j.expires_in), refresh: j.refresh_token, via: "code" });
        return;
      }
      if (j.error === "authorization_pending") continue;
      if (j.error === "slow_down") { await sleep(wait); continue; }
      if (j.error === "access_denied") throw new Error("Google sign-in was cancelled.");
      if (j.error === "expired_token") throw new Error("That code expired. Start again.");
      throw new Error(this.#deviceError(j));
    }
    throw new Error("That code expired. Start again.");
  }
  #deviceError(j) {
    const t = j.error_description || j.error || "Google did not start sign-in";
    return /TVs and Limited Input|invalid_client/i.test(t) ? "That client has to be of the type TVs and Limited Input devices. A website client cannot do this sign-in." : t.replace(/&#39;/g, "'");
  }

  // The Client ID may have been added to config.js after this device stored the app: ask the site itself.
  async look() {
    try {
      const text = await (await fetch(`config.js?${Date.now()}`, { cache: "no-store" })).text(), of = name => new RegExp(`^[^/\\n]*\\b${name}:\\s*["']([^"']+)["']`, "m").exec(text)?.[1].trim() || "";
      if (!isClient(of("clientId")) && !isClient(of("friendsId"))) return false;
      self.INKSHELF_CONFIG = { ...self.INKSHELF_CONFIG, clientId: of("clientId"), friendsId: of("friendsId") };
      await this.load();
      return true;
    } catch { return false; }
  }
  async configure(id, secret) {
    this.cfg = { id: id.trim(), secret: secret.trim() };
    this.chosen = !!this.cfg.id;
    await this.#keepCfg();
  }
  #keepCfg() { const { id } = this.cfg; return db.put("kv", this.#key("oauth"), { ...this.cfg, ...(!this.side && id && id !== inConfig("clientId") && id !== inConfig("friendsId") && { own: true }) }); } // own: a registration that is not the one of this copy. It counts more than config.js
  async #save(tok) {
    this.tok = tok;
    if (tok) { await db.put("kv", this.#key("token"), tok); if (!this.side) try { localStorage.removeItem(NOQUIET); } catch {} } else await db.del("kv", this.#key("token"));
    this.emit("change");
  }
  // Remembers whose Drive this is. True when it is another account than before.
  async remember(email) {
    const other = !!this.who && this.who !== email;
    if (this.who !== email) await db.put("kv", this.#key("who"), (this.who = email));
    return other;
  }

  async #address(state, { quiet, verifier }) {
    const p = new URLSearchParams({ client_id: this.cfg.id, redirect_uri: this.redirectUri, scope: this.side ? DRIVE : SCOPE, state, ...(!this.side && { include_granted_scopes: "true" }) });
    if (this.who) p.set("login_hint", this.who);
    if (verifier) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
      for (const [k, v] of Object.entries({ response_type: "code", access_type: "offline", prompt: this.tok?.refresh ? "select_account" : "select_account consent", code_challenge: b64url(digest), code_challenge_method: "S256" })) p.set(k, v);
    } else { p.set("response_type", "token"); if (!quiet) p.set("prompt", "select_account consent"); }
    if (quiet) p.set("prompt", "none");
    return `${AUTH}?${p}`;
  }
  async signIn({ quiet = false, prove = false } = {}) { // prove: only the account whose library this is counts, see lock.js
    if (!this.configured) throw new Error("This copy of the app needs its one-time setup first.");
    const verifier = !quiet && this.cfg.secret ? b64url(crypto.getRandomValues(new Uint8Array(48))) : "", state = uid(20);
    localStorage.setItem(PENDING, JSON.stringify({ verifier, state, quiet, prove, side: this.side || undefined }));
    const to = await this.#address(state, { quiet, verifier });
    if (!quiet && !this.side) localStorage.setItem(AWAY, "1");
    auth.emit("leave");
    location.assign(to);
  }

  // Did somebody go to Google and come back without an answer? Google's page Access blocked has no way back. Says so once.
  get blocked() {
    const was = localStorage.getItem(AWAY);
    if (was) localStorage.removeItem(AWAY);
    return !!was && !this.connected && !this.who;
  }

  // Runs once at start: finishes a sign-in when Google just sent us back here.
  // { ok } signed in, { error } a text to show, { stray } it came back to another window than the one that asked, {} nothing. { proved } the account is the one of this library. { side } it was the sign-in of another account, for the backup.
  async finish() {
    const q = new URLSearchParams(location.search), f = new URLSearchParams(location.hash.slice(1));
    const got = q.has("state") && (q.has("code") || q.has("error")) ? q : f.has("state") && (f.has("access_token") || f.has("error")) ? f : null;
    if (!got) return {};
    history.replaceState(null, "", this.redirectUri);
    localStorage.removeItem(AWAY);
    let want = null;
    try { want = JSON.parse(localStorage.getItem(PENDING)); localStorage.removeItem(PENDING); } catch {}
    if (want?.side && want.state === got.get("state")) return { side: want.side, ...(await aside.#finish(got, want)) };
    return this.#finish(got, want);
  }
  async #finish(got, want) {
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
    const done = async tok => {
      if (this.side) {
        const who = await this.#account(tok.access);
        if (who === auth.who) return { error: "That is the account of your library. Choose another one for the backup." };
        await this.remember(who);
      }
      if (want.prove && (await this.#account(tok.access)) !== this.who) return { error: `That is another Google account. Sign in with ${this.masked}.` };
      await this.#save(tok);
      return { ok: true, quiet: want.quiet, proved: !!want.prove };
    };
    try {
      if (got.get("access_token")) return await done({ access: got.get("access_token"), exp: ends(got.get("expires_in")) });
      const t = await this.#post({ grant_type: "authorization_code", code: got.get("code"), redirect_uri: this.redirectUri, code_verifier: want.verifier });
      return await done({ access: t.access_token, exp: ends(t.expires_in), refresh: t.refresh_token || this.tok?.refresh });
    } catch (e) {
      return { error: `Google sign-in failed: ${e.message}` };
    }
  }
  get masked() { return this.who.replace(/^(.{2})[^@]*/, "$1…"); } // enough to know which account is meant
  async #account(access) {
    const r = await fetch("https://www.googleapis.com/drive/v3/about?fields=user", { headers: { Authorization: `Bearer ${access}` } });
    if (!r.ok) throw new Error(`Google did not say whose account this is (${r.status})`);
    return (await r.json()).user.emailAddress;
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
    if (!secret || (id !== this.cfg.id && !this.side)) return false;
    this.cfg = { id, secret };
    await this.#keepCfg(); // also with a dead key: then the next sign-in makes a new one that lasts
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
  async disconnect() { await this.#save(null); await db.del("kv", this.#key("who")); this.who = ""; }
}
export const auth = new Auth();
export const aside = new Auth("backup"); // the account that keeps the backup, when it is another one
