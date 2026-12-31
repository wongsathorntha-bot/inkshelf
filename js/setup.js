// Signing in to Google Drive: the one-time registration of this copy, and what the other devices need.
import { h, sleep, isIOS, isStandalone, inApp } from "./util.js";
import { icon, toast, dialog, chooseFiles } from "./ui.js";
import { auth } from "./auth.js";
import { sync } from "./sync.js";
import { connection } from "./connection.js";

// One page that registers an app for the person's own Google account and turns on Google's Workspace interfaces, Drive among them
export const PERSONAL = "https://console.cloud.google.com/auth/overview/personal?apis=ws&clientType=web";
export const link = (url, text) => h("a", { href: url, target: "_blank", rel: "noopener" }, text);
export const copyable = text => h("button.copyline", { type: "button", title: "Copy", onclick: async () => { try { await navigator.clipboard.writeText(text); toast("Copied"); } catch { toast("Select the text and copy it by hand."); } } }, h("code", text), icon("copy", 18));

const DRAFT = "inkshelf.draft"; // the Client ID somebody has typed: an iPhone may start the app anew while they fetch the secret
const draft = v => { try { if (v === undefined) return localStorage.getItem(DRAFT) || ""; v ? localStorage.setItem(DRAFT, v) : localStorage.removeItem(DRAFT); } catch {} return ""; };
// friend: not the owner of this copy. They register it for themselves, and use it with their own Drive
export function setupView(redraw, friend) {
  const id = h("input", { type: "text", oninput: () => draft(id.value.trim()), value: friend || auth.guest ? draft() : auth.cfg.id, placeholder: "123456-abc.apps.googleusercontent.com", autocomplete: "off", autocapitalize: "off", spellcheck: false });
  const secret = h("input", { type: "password", value: friend ? "" : auth.cfg.secret, placeholder: "GOCSPX-...", autocomplete: "off" });
  const go = async () => {
    if (inApp) return outsideDialog();
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id.value.trim())) return toast("The client ID ends with .apps.googleusercontent.com", { kind: "bad" });
    if (secret.value.trim() && !/^\S{10,}$/.test(secret.value.trim())) return toast("The client secret looks incomplete. Copy it again.", { kind: "bad" });
    draft("");
    await auth.configure(id.value, secret.value);
    auth.signIn().catch(e => toast(e.message, { kind: "bad" }));
  };
  const fromFile = async () => {
    const [f] = await chooseFiles({ accept: ".json,application/json" });
    if (!f) return;
    try { const j = JSON.parse(await f.text()), c = j.web || j.installed; id.value = c.client_id; secret.value = c.client_secret || ""; if (!j.web) toast("This client is not of the type Web application. Create one of that type.", { kind: "bad", ms: 8000 }); }
    catch { toast("That is not the file with the client ID.", { kind: "bad" }); }
  };
  const step = (title, ...body) => h("li", h("b", title), ...body);
  const local = location.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(location.hostname);
  return h(".setup",
    local ? h("p.warnline", icon("warn", 18), "Google sign-in needs an https address. Put the app online first, then do this there.") : "",
    inApp && outside(),
    friend && isIOS && !isStandalone && !inApp && h("p.warnline", icon("warn", 18), "First press Share, then Add to Home Screen, and go on in the app on the Home Screen. It does not know what you do here in Safari."),
    h("p.lead", friend ? "Use InkShelf with your own Google Drive. Google wants everybody to register it once for their own account. It is free and takes a few minutes. Your PDFs stay in your own Drive, and nobody else can see them." : "Google only lets registered apps sign people in, so your copy needs to be registered once. It is free and takes a few minutes. After that, every device just has the Sign in with Google button."),
    h("ol.steps",
      step(friend ? "Register InkShelf on one Google page" : "Register your copy on one Google page",
        h("p", "Open ", link(PERSONAL, "Google Cloud: app for personal use"), " with the Google account whose Drive you want to use. Name it InkShelf and leave the application type on Web application. Under Authorized redirect URIs add this address, exactly as it is:"), copyable(auth.redirectUri),
        h("p", "Accept the user data policy and press Continue.")),
      step("Paste the two values and sign in", h("p", friend ? "Google shows the secret only once: copy it and paste it here. Do not send it to anybody. For your other devices this one then shows a code: Settings, Your other devices." : "Google shows the secret only once, so copy it now. You type it on this one device only: your other devices stay signed in through a hidden folder in your own Drive."),
        h("label.field", h("span", "Client ID"), id), h("label.field", h("span", "Client secret"), secret, h("small", "Without the secret signing in works too, but Google ends it every hour.")),
        h("button.linky", { type: "button", onclick: fromFile }, "Or use the file from Google's Download JSON button"),
        h("button.primary", { type: "button", onclick: go }, "Sign in with Google"),
        h("p.fine", "On Google's page tick every box."))),
    h("section.join", h("h2", "Already signed in on another device?"), h("p", "There, open Settings, Your other devices, and show the code."), h(".actions", h("button.plain", { type: "button", onclick: () => connectDevice.scan(redraw) }, "Scan the code"), h("button.plain", { type: "button", onclick: () => connectDevice.paste(redraw) }, "Paste the code"))));
}
// Google Drive is not switched on for this registration. The page for it is named in Google's own message.
export function driveOff(e, again) {
  const at = /https:\/\/console\.(?:developers|cloud)\.google\.com\/[^\s"']+/.exec(e.message)?.[0] || "https://console.cloud.google.com/apis/library/drive.googleapis.com";
  dialog({ title: "One switch is still off", body: h("div", h("p", "The sign-in works, but the Google Drive API is not turned on for your registration."), h("p", link(at, "Open the page of the Drive API"), ", press Enable, wait a minute, then try again.")), actions: [{ label: "Later" }, { label: "Try again", kind: "primary", run: again }] });
}

// What to put into config.js, so that every device of this address has the button
const inSite = name => (self.INKSHELF_CONFIG?.[name] || "").trim();
const configLine = ({ own = inSite("clientId") || auth.cfg.id, friends = inSite("friendsId"), people = auth.people } = {}) => `self.INKSHELF_CONFIG = { clientId: "${own}"${friends && `, friendsId: "${friends}"`}${people.length ? `, people: [${people.map(p => `{ name: "${p.name}", id: "${p.id}" }`).join(", ")}]` : ""} };`;
function onGitHub() { // the page where config.js is changed
  const [, user] = /^([\w-]+)\.github\.io$/.exec(location.hostname) || [], rest = location.pathname.split("/").filter(x => x && x !== "index.html"), repo = rest.length ? rest[0] : `${user}.github.io`, sub = rest.slice(1).join("/");
  return user ? h("p", link(`https://github.com/${user}/${repo}/edit/main/${sub ? `${sub}/` : ""}config.js`, "Open config.js on GitHub"), ", replace everything in it with this line, and press Commit changes.") : h("p", "Replace everything in config.js with this line.");
}
export function siteBox() {
  return h(".sitebox",
    h("p", "Put this line into the file config.js of your copy. Then every iPhone, iPad, Mac and PC that opens the app has the Sign in with Google button ready."),
    copyable(configLine()), onGitHub(),
    h("p.fine", "The Client ID is not a secret. The client secret is, so never put that into a file."));
}
export const shareSite = () => dialog({ title: "One thing left for your other devices", body: siteBox(), actions: [{ label: "Later" }, { label: "Done", kind: "primary" }] });

// Other people with their own Drive. The registration of the owner only lets the owner in ("personal use"), so they need a second one
export async function friendsDialog() {
  await Promise.race([auth.read(), sleep(3000)]); // somebody may have been added since this window was opened: the new line must keep them
  const step = (title, ...body) => h("li", h("b", title), ...body), out = h("div"), now = inSite("friendsId");
  const show = () => { const v = id.value.trim(); out.replaceChildren(...(!v ? [] : !/^[\w-]+\.apps\.googleusercontent\.com$/.test(v) ? [h("p.warnline", icon("warn", 18), "The Client ID ends with .apps.googleusercontent.com")] : v === auth.cfg.id ? [h("p.warnline", icon("warn", 18), "That is your own registration. Your friends need the new one.")] : [copyable(configLine({ friends: v })), onGitHub()])); };
  const id = h("input", { type: "text", value: now, placeholder: "123456-abc.apps.googleusercontent.com", autocomplete: "off", autocapitalize: "off", spellcheck: false, oninput: show });
  // A friend with a registration of their own, by name
  const line = h("div"), name = h("input", { type: "text", maxLength: 30, autocomplete: "off", spellcheck: false, oninput: () => add() }), theirs = h("input", { type: "text", placeholder: "123456-abc.apps.googleusercontent.com", autocomplete: "off", autocapitalize: "off", spellcheck: false, oninput: () => add() });
  const add = () => {
    const n = name.value.replace(/["\\<>[\]]/g, "").trim(), v = theirs.value.trim(), bad = t => [h("p.warnline", icon("warn", 18), t)];
    line.replaceChildren(...(!v ? [] : !/^[\w-]+\.apps\.googleusercontent\.com$/.test(v) ? bad("The Client ID ends with .apps.googleusercontent.com") : v === inSite("clientId") ? bad("That is your own Client ID.") : !n ? [] : [copyable(configLine({ people: [...auth.people.filter(p => p.id !== v), { name: n, id: v }] })), onGitHub()]));
  };
  dialog({
    title: "Let friends sign in", wide: true, actions: [{ label: "Done", kind: "primary" }],
    body: h(".setup", h("p.lead", "Your registration lets only your own Google account in. Make a second one, once. Then your friends only press Sign in with Google and approve. It is for up to 100 people, each with their own Google Drive, and yours stays as it is. This is easiest on a computer."),
      now && h("div", h("p", h("b", "This is ready."), " Send your friends this address:"), copyable(auth.redirectUri + "?openExternalBrowser=1")),
      h("ol.steps",
        step("Create a project", h("p", "Open ", link("https://console.cloud.google.com/projectcreate", "Google Cloud: new project"), ", name it InkShelf friends and create it.")),
        step("Turn on Google Drive", h("p", "Open ", link("https://console.cloud.google.com/apis/library/drive.googleapis.com", "Google Drive API"), ". Check that the new project is selected at the top, then press Enable.")),
        step("Describe the app", h("p", "Open ", link("https://console.cloud.google.com/auth/overview", "Google Auth Platform"), " and press Get started. App name InkShelf, your own email address twice, audience External.")),
        step("Open it for your friends", h("p", "Open ", link("https://console.cloud.google.com/auth/audience", "Audience"), ", press Publish app and confirm. You do not need to have it verified: Google then shows your friends a warning first, and lets in 100 people at most.")),
        step("Create the client", h("p", "Open ", link("https://console.cloud.google.com/auth/clients", "Clients"), ", Create client, type Web application. Under Authorized redirect URIs add this address, exactly as it is:"), copyable(auth.redirectUri)),
        step("Paste the new Client ID", h("p", "The client secret is not needed here. Do not send it to anybody."), h("label.field", h("span", "Client ID for friends"), id), out)),
      h("section.join", h("h2", "Or a friend registers alone"), h("p", "Nothing to do for you, but a few minutes of work for your friend. Send this address:"), copyable(auth.redirectUri + FRIEND),
        h("p", "On a new device they then use a code from the first one. Or put their name on the sign-in page here. They find their Client ID in Settings, Your other devices. The name and the Client ID can be seen by anybody who looks at your site, so take a nickname. Never ask for the client secret."),
        auth.people.length > 0 && h("p", "On the page now: ", h("b", auth.people.map(p => p.name).join(", "))),
        h("label.field", h("span", "Name"), name), h("label.field", h("span", "Client ID of your friend"), theirs), line)),
  });
  show();
}
// The same, when it is only registered for its owner. Everybody else would see Google's page Access blocked
// blocked: they have just seen it
export function ownerDialog(friend, blocked) {
  if (auth.people.length) { // config.js knows friends by name
    const go = p => { d.close(""); (p ? auth.configure(p.id, "") : Promise.resolve()).then(() => auth.signIn()).catch(e => toast(e.message, { kind: "bad" })); };
    const d = dialog({
      title: blocked ? "Did Google say Access blocked?" : "Who are you?",
      body: h(".whoask", h("p", blocked ? "Choose your own name. On Google's page then choose the account that belongs to it." : "Choose your name, then your Google account."),
        h(".names", auth.people.map(p => h("button.plain", { type: "button", onclick: () => go(p) }, p.name)), h("button.plain", { type: "button", onclick: () => go() }, "I made this site"))),
      actions: [{ label: "I am not on this list", run: friend }],
    });
    return;
  }
  dialog({
    title: blocked ? "Did Google say Access blocked?" : "Did somebody send you the link?",
    body: h(".whoask", h("p", "This InkShelf site belongs to one person, and Google lets only that person in here directly."), h("p", "Everybody else can use it with their own Google Drive. That takes a few minutes, once.")),
    actions: [{ label: "I made this site", run: () => { auth.signIn().catch(e => toast(e.message, { kind: "bad" })); } }, { label: "Use my own Drive", kind: "primary", run: friend }],
  });
}
// Back from Google without an answer, with a registration of their own
export function wrongAccount(other) { // other: a name was chosen, maybe the wrong one
  dialog({
    title: "Did Google say Access blocked?",
    body: h(".whoask", h("p", "Your registration lets in only the Google account that made it. Sign in again, and choose that account on Google's page."), !other && h("p", "If you do not know which one it was, register InkShelf once more, with the account whose Drive you want to use.")),
    actions: [other ? { label: "I am somebody else", run: () => { auth.nobody().then(other); } } : { label: "Close" }, { label: "Sign in again", kind: "primary", run: () => { auth.signIn().catch(e => toast(e.message, { kind: "bad" })); } }],
  });
}
// What a friend sends to the owner of this copy, to be on the sign-in page by name
export function nameDialog() {
  dialog({
    title: "Sign in without a code", actions: [{ label: "Done", kind: "primary" }],
    body: h(".whoask", h("p", "Send this Client ID and a nickname to whoever owns this site. They can put your name on the sign-in page. On a new device you then only press Sign in with Google and choose it."), copyable(auth.cfg.id), h("p.fine", "The Client ID is not a secret. Never send the client secret, or the code for another device.")),
  });
}
// In the small browser of LINE or Facebook Google turns everybody away
export const FRIEND = "?friend&openExternalBrowser=1"; // the second word makes LINE open Safari or Chrome instead of its own browser
const outside = () => h(".outside", h("p.warnline", icon("warn", 18), "This is the small browser inside another app, and Google lets nobody sign in here. Copy this address and open it in Safari or Chrome."), copyable(auth.redirectUri + FRIEND));
export function outsideDialog() { dialog({ title: "Open InkShelf in Safari or Chrome", body: h(".whoask", outside()), actions: [{ label: "Close", kind: "primary" }] }); }
// The first sign-in on a device, when this copy is also open to other people
export function whoDialog() {
  const off = e => toast(e.message, { kind: "bad" }), go = owner => auth.as(owner).then(() => auth.signIn()).catch(off);
  const d = dialog({
    title: "Sign in with Google",
    body: h(".whoask", h("p", "InkShelf is a private app that Google has not checked, so Google shows a warning first. Press Continue there. If you do not see it, press Advanced, then Go to InkShelf."), h("p", "On the next page tick every box, or InkShelf cannot open your PDFs."),
      h("p", "Your PDFs stay in your own Google Drive. The owner of this app cannot see them."), auth.people.length > 0 && h("div", h("p", "Is your name here? Then choose it instead:"), h(".names", auth.people.map(p => h("button.plain", { type: "button", onclick: () => { d.close(""); auth.configure(p.id, "").then(() => auth.signIn()).catch(off); } }, p.name)))),
      h("button.linky", { type: "button", onclick: () => { d.close(""); go(true); } }, "This copy of InkShelf is mine")),
    actions: [{ label: "Cancel" }, { label: "Continue", kind: "primary", run: () => { go(false); } }],
  });
}

// Google came back to another window than the one that asked (an iPhone can open its own). Nothing is stored here; the person
// can carry the sign-in over to the app by hand.
export async function strayView(tok) {
  const box = h(".setup", h("h2", "Go back to InkShelf"), h("p", "The sign-in worked, but it opened in a different window than the app. Copy this code, go back to InkShelf, and choose Use a code from another device."));
  if (!tok.access) { box.lastChild.textContent = "The sign-in opened in a different window than the app. Go back to InkShelf and try once more."; return box; }
  const { drive } = await import("./drive.js"), [who, c] = await Promise.all([drive.about(tok.access).catch(() => null), connection.find(tok.access).catch(() => null)]);
  if (who) box.append(h("p", "Account: ", h("b", who.user.emailAddress)));
  box.append(copyable(auth.connectionCode(c?.id === auth.cfg.id ? c : auth.cfg, c?.id === auth.cfg.id ? { refresh: c.refresh } : tok)), h("p.warnline", icon("warn", 18), "Whoever has this code can open this Google Drive. Use it only for your own app."));
  return box;
}

export const connectDevice = {
  async show() {
    const code = auth.connectionCode(), { qrcode } = await import("../vendor/qr.js"), qr = qrcode(0, "L");
    qr.addData(code);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`;
    dialog({
      title: "Connect with a code",
      body: h("div", h("p", "Only needed when Sign in with Google does not work there. On the other device open InkShelf, choose Use a code from another device, then scan this."), h(".qr", { html: `<svg viewBox="0 0 ${n + 8} ${n + 8}" shape-rendering="crispEdges" role="img" aria-label="Connection code"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>` }), h("p.warnline", icon("warn", 18), "Whoever has this code can open your Google Drive. Show it only to your own devices.")),
      actions: [{ label: "Copy as text", run: async () => { try { await navigator.clipboard.writeText(code); toast("Copied. Paste it on the other device, then clear it from wherever you sent it."); } catch { toast("Copying is blocked by the browser.", { kind: "bad" }); } return false; } }, { label: "Done", kind: "primary" }],
    });
  },
  paste(done) {
    const area = h("textarea", { rows: 4, spellcheck: false, autocapitalize: "off", placeholder: "inkshelf1...." });
    dialog({ title: "Paste the connection code", body: h("label.field", h("span", "Code from your other device"), area), actions: [{ label: "Cancel" }, { label: "Connect", kind: "primary", run: () => connectDevice.join(area.value, done) }] });
    area.focus();
  },
  choose(done) { dialog({ title: "Use a code from another device", body: h("p", "On a device that is signed in, open Settings, Your other devices, Show code."), actions: [{ label: "Paste the code", run: () => connectDevice.paste(done) }, { label: "Scan the code", kind: "primary", run: () => { connectDevice.scan(done); } }] }); },
  // A photo of the QR code is enough, so this also works where live camera access does not
  async scan(done) {
    const video = h("video", { playsInline: true, muted: true }), note = h("p", "Point the camera at the code on your other screen."), file = h("input", { type: "file", accept: "image/*", capture: "environment", hidden: true });
    let stream = null, over = false;
    const { jsQR } = await import("../vendor/qr.js"), c = document.createElement("canvas"), ctx = c.getContext("2d", { willReadFrequently: true });
    const read = (src, w, ht) => { const k = Math.min(1, 1100 / Math.max(w, ht)); c.width = w * k; c.height = ht * k; ctx.drawImage(src, 0, 0, c.width, c.height); return jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height)?.data; };
    const d = dialog({ title: "Scan the code", body: h("div", h(".cam", video), note, file), actions: [{ label: "Take a photo instead", run: () => { file.click(); return false; } }, { label: "Cancel" }], onclose: () => { over = true; stream?.getTracks().forEach(t => t.stop()); } });
    const got = async text => { if (await connectDevice.join(text, done)) d.close(""); else over = false; };
    file.onchange = async () => { if (!file.files[0]) return; const bmp = await createImageBitmap(file.files[0]), text = read(bmp, bmp.width, bmp.height); if (text) got(text); else note.textContent = "No code found in that photo. Move closer so the code fills the picture."; };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 } } });
      video.srcObject = stream;
      await video.play();
      const look = async () => { if (over) return; if (video.videoWidth) { const text = read(video, video.videoWidth, video.videoHeight); if (text?.startsWith("inkshelf1.")) { over = true; return got(text); } } setTimeout(look, 180); };
      look();
    } catch { note.textContent = "The camera is not available here. Take a photo of the code, or paste the code as text."; video.parentNode.remove(); }
  },
};
// Uses a code from another device. True when it worked.
connectDevice.join = async (text, done) => {
  try { await auth.useConnectionCode(text); toast("Signed in to Google Drive"); sync.kick(); done?.(); return true; } catch (e) { toast(e.offline ? "No internet connection." : e.message, { kind: "bad", ms: 7000 }); return false; }
};
