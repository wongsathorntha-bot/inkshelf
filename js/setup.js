// Signing in to Google Drive: the one-time registration of this copy, and what the other devices need.
import { h } from "./util.js";
import { icon, toast, dialog, chooseFiles } from "./ui.js";
import { auth } from "./auth.js";
import { sync } from "./sync.js";
import { connection } from "./connection.js";

// One page that registers an app for the person's own Google account and turns on Google's Workspace interfaces, Drive among them
export const PERSONAL = "https://console.cloud.google.com/auth/overview/personal?apis=ws&clientType=web";
export const link = (url, text) => h("a", { href: url, target: "_blank", rel: "noopener" }, text);
export const copyable = text => h("button.copyline", { type: "button", title: "Copy", onclick: async () => { try { await navigator.clipboard.writeText(text); toast("Copied"); } catch { toast("Select the text and copy it by hand."); } } }, h("code", text), icon("copy", 18));

export function setupView(redraw) {
  const id = h("input", { type: "text", value: auth.cfg.id, placeholder: "123456-abc.apps.googleusercontent.com", autocomplete: "off", autocapitalize: "off", spellcheck: false });
  const secret = h("input", { type: "password", value: auth.cfg.secret, placeholder: "GOCSPX-...", autocomplete: "off" });
  const go = async () => {
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id.value.trim())) return toast("The client ID ends with .apps.googleusercontent.com", { kind: "bad" });
    if (secret.value.trim() && !/^\S{10,}$/.test(secret.value.trim())) return toast("The client secret looks incomplete. Copy it again.", { kind: "bad" });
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
    h("p.lead", "Google only lets registered apps sign people in, so your copy needs to be registered once. It is free and takes a few minutes. After that, every device just has the Sign in with Google button."),
    h("ol.steps",
      step("Register your copy on one Google page",
        h("p", "Open ", link(PERSONAL, "Google Cloud: app for personal use"), " with the Google account whose Drive you want to use. Name it InkShelf and leave the application type on Web application. Under Authorized redirect URIs add this address, exactly as it is:"), copyable(auth.redirectUri),
        h("p", "Accept the user data policy and press Continue.")),
      step("Paste the two values and sign in", h("p", "Google shows the secret only once, so copy it now. You type it on this one device only: your other devices stay signed in through a hidden folder in your own Drive."),
        h("label.field", h("span", "Client ID"), id), h("label.field", h("span", "Client secret"), secret, h("small", "Without the secret signing in works too, but Google ends it every hour.")),
        h("button.linky", { type: "button", onclick: fromFile }, "Or use the file from Google's Download JSON button"),
        h("button.primary", { type: "button", onclick: go }, "Sign in with Google"),
        h("p.fine", "On Google's page tick every box."))),
    h("details.several", h("summary", "Should other people use this copy with their own Drive?"),
      h("p", "An app for personal use works only with the Google account that registered it. For up to 100 people do these steps instead of the first one, best on a computer:"),
      h("ol.steps",
        step("Create a project", h("p", "Open ", link("https://console.cloud.google.com/projectcreate", "Google Cloud: new project"), ", name it InkShelf and create it.")),
        step("Turn on the Drive API", h("p", "Open ", link("https://console.cloud.google.com/apis/library/drive.googleapis.com", "Google Drive API"), ", check that your project is selected at the top, and press Enable.")),
        step("Describe the app", h("p", "Open ", link("https://console.cloud.google.com/auth/overview", "Google Auth Platform"), " and press Get started. App name InkShelf, your own email twice, audience External. Then under Audience press Publish app. If it stays on Testing, Google signs everybody out every 7 days.")),
        step("Create the client", h("p", "Open ", link("https://console.cloud.google.com/auth/clients", "Clients"), ", Create client, type Web application, and add the address above under Authorized redirect URIs. Then paste the two values above."), h("p", "Google warns everybody once that it has not verified this app: choose Advanced, then Go to InkShelf.")))),
    h("section.join", h("h2", "Already signed in on another device?"), h("p", "There, open Settings, Your other devices, and show the code."), h(".actions", h("button.plain", { type: "button", onclick: () => connectDevice.scan(redraw) }, "Scan the code"), h("button.plain", { type: "button", onclick: () => connectDevice.paste(redraw) }, "Paste the code"))));
}
// Google Drive is not switched on for this registration. The page for it is named in Google's own message.
export function driveOff(e, again) {
  const at = /https:\/\/console\.(?:developers|cloud)\.google\.com\/[^\s"']+/.exec(e.message)?.[0] || "https://console.cloud.google.com/apis/library/drive.googleapis.com";
  dialog({ title: "One switch is still off", body: h("div", h("p", "The sign-in works, but the Google Drive API is not turned on for your registration."), h("p", link(at, "Open the page of the Drive API"), ", press Enable, wait a minute, then try again.")), actions: [{ label: "Later" }, { label: "Try again", kind: "primary", run: again }] });
}

// What to put into config.js, so that every device of this address has the button
export function siteBox() {
  const line = `self.INKSHELF_CONFIG = { clientId: "${auth.cfg.id}" };`, [, user, rest] = /^([\w-]+)\.github\.io$/.exec(location.hostname) ? [0, location.hostname.split(".")[0], location.pathname.split("/").filter(x => x && x !== "index.html")] : [];
  const repo = rest?.length ? rest[0] : `${user}.github.io`, sub = rest?.slice(1).join("/");
  return h(".sitebox",
    h("p", "Put this line into the file config.js of your copy. Then every iPhone, iPad, Mac and PC that opens the app has the Sign in with Google button ready."),
    copyable(line),
    user ? h("p", link(`https://github.com/${user}/${repo}/edit/main/${sub ? `${sub}/` : ""}config.js`, "Open config.js on GitHub"), ", replace everything in it with this line, and press Commit changes.") : h("p", "Replace everything in config.js with this line."),
    h("p.fine", "The Client ID is not a secret. The client secret is, so never put that into a file."));
}
export const shareSite = () => dialog({ title: "One thing left for your other devices", body: siteBox(), actions: [{ label: "Later" }, { label: "Done", kind: "primary" }] });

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
