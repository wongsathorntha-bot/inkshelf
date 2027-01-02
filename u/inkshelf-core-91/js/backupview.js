// The backup in the settings, and the window that sets it up. What it does is in backup.js.
import { h, fill, fmtAgo, fmtBytes } from "./util.js";
import { icon, dialog, ask, toast } from "./ui.js";
import { auth, aside } from "./auth.js";
import { lib } from "./lib.js";
import { APP_FOLDER } from "./sync.js";
import { backup, OFTEN, KEEP } from "./backup.js";
import { PERSONAL, link, copyable } from "./setup.js";

const pdfs = n => (n === 1 ? "1 PDF" : `${n} PDFs`);
const choice = (label, list, now, set) => h("select", { "aria-label": label, onchange: e => set(list[e.target.selectedIndex][0]) }, list.map(([v, t]) => h("option", { value: v, selected: v === now }, t)));
const row = (label, hint, ...right) => h(".set", h("span", h("b", label), hint && h("small", hint)), ...right);
const button = (text, run, kind = "plain") => h(`button.${kind}.small`, { type: "button", onclick: run }, text);

export async function backupNow() {
  if (backup.busy) return;
  const n = await backup.run();
  if (n !== null) { const { bad, more } = backup.conf?.last || {}; toast(bad ? `${pdfs(more)} could not be copied. Settings, Backup says which.` : n ? `Backup finished: ${pdfs(n)} copied.` : "Backup finished. Nothing had changed.", bad && { kind: "bad", ms: 9000 }); }
  else if (backup.error) toast(backup.error, { kind: "bad", ms: 10000 });
  else if (backup.conf) toast("Backup stopped. The next one goes on from here.");
}
const upper = s => s[0].toUpperCase() + s.slice(1);
const told = l => (l ? `${upper(fmtAgo(l.t))}, on your ${l.dev || "computer"}: ${pdfs(l.n)}${l.made ? `, ${l.made} new or changed` : ", nothing had changed"}` : "Not finished yet");
const line = () => { const b = backup.busy; return b.total ? `${b.done} of ${b.total} ${b.total === 1 ? "PDF" : "PDFs"}` : "Looking at what has changed"; };

// The rows in Settings
export function backupRows() {
  const c = backup.conf, own = backup.skipped;
  if (!c) return [row("Backup in Google Drive", "Copies every PDF into a second folder, by itself or when you say so. What you delete here stays there.", button("Set up", setUp))];
  const last = c.last;
  return [
    backup.busy ? row("Backing up", h("span.bakline", line()), backup.busy.ends ? h("span.bakline", "Stopping") : button("Stop", () => backup.stop())) : row("Last backup", told(last), button("Back up now", backupNow, "primary")),
    (backup.error || last?.bad) && !backup.busy && h("p.warnline", icon("warn", 18), h("span", backup.error || `Not copied: ${last.bad.join(", ")}${last.more > last.bad.length ? ` and ${last.more - last.bad.length} more` : ""}`), backup.asks && button("Sign in", () => backup.other(aside.cfg.id, aside.cfg.secret, c.how, c.keep).catch(e => toast(e.message, { kind: "bad" })))),
    row("How often", "Runs while InkShelf is open, on any of your devices", choice("How often", OFTEN, c.how, v => backup.set({ how: v }))),
    row("Earlier versions", "Kept when a PDF has changed, in case something was erased by mistake", choice("Earlier versions", KEEP, c.keep, v => backup.set({ keep: v }))),
    row("Where", `The folder "${c.name || "InkShelf Backup"}" in ${c.to === "other" ? `the Google Drive of ${c.who}` : "your Google Drive"}`, h(".bakbtns", c.root && button("Open", () => window.open(`https://drive.google.com/drive/folders/${c.root}`, "_blank", "noopener")), button("Change", setUp))),
    row("Turn off the backup", "The copies stay where they are", button("Turn off", async () => { if (await ask("Turn off the backup?", `The copies in "${c.name || "InkShelf Backup"}" stay there. New and changed PDFs are not copied any more.`, "Turn off")) await backup.off(); })),
    h("p.setp", c.to === "other" ? `To get a PDF back, open the folder in Google Drive as ${c.who} and download it.` : `To get a PDF back, choose Open from Google Drive and look in "${c.name || "InkShelf Backup"}".`, own > 0 && ` ${pdfs(own)} ${own === 1 ? "is" : "are"} only on this device, and not in the backup.`),
  ];
}
// In the sidebar, while it runs
export const backupLine = () => backup.busy && h(".jobline.bak", h("span", `Backup: ${line()}`), h(".bar", h("i", { style: { width: `${backup.busy.total ? (backup.busy.done / backup.busy.total) * 100 : 0}%` } })));

export function setUp() {
  if (!auth.connected) return toast("Sign in to Google Drive first.");
  if (navigator.onLine === false) return toast("Connect to the internet first.");
  const c = backup.conf, app = lib.folders.get(lib.root)?.name || APP_FOLDER;
  let to = c?.to || "mine", how = c ? c.how : "day", keep = c?.keep ?? 3, room = null;
  const id = h("input", { type: "text", value: aside.cfg.id, placeholder: "123456-abc.apps.googleusercontent.com", autocomplete: "off", autocapitalize: "off", spellcheck: false }), secret = h("input", { type: "password", value: aside.cfg.secret, placeholder: "GOCSPX-...", autocomplete: "off" });
  const same = h("button.linky", { type: "button", onclick: () => { id.value = auth.cfg.id; secret.value = auth.cfg.secret; } }, "My registration is for several people: use it here too");
  const more = h("div"), size = h("p.fine", { role: "status" }, "");
  const radio = (v, label, hint) => h("label.pick", h("input", { type: "radio", name: "place", checked: to === v, onchange: () => { to = v; draw(); } }), h("span", label, h("small", hint)));
  const step = (title, ...body) => h("li", h("b", title), ...body);
  const count = () => { size.textContent = room ? `${pdfs(room.n)}, ${fmtBytes(room.bytes) || "0 KB"}.${to === "mine" && room.free < Infinity ? ` ${fmtBytes(Math.max(0, room.free)) || "Nothing"} is free in this Google Drive.` : ""}` : ""; };
  const draw = () => {
    count();
    fill(more, to === "other" && h("div", h("p", "The copies then belong to the other account. Google makes them directly, so the other account gets to see your app folder, read only. InkShelf keeps the key to the other account in the app's hidden folder in your Drive, so that all your devices can do the backup."),
      h("ol.steps",
        step("Register InkShelf for the other account", h("p", "Open ", link(PERSONAL, "Google Cloud: app for personal use"), " and choose the other account at the top right. Name it InkShelf, leave the application type on Web application, and add this address under Authorized redirect URIs:"), copyable(auth.redirectUri), h("p", "Accept the user data policy and press Continue.")),
        step("Paste its two values", h("p", "Your own registration lets only your own account in, so the other account needs values of its own. After that Google asks you to sign in there: tick every box."), h("label.field", h("span", "Client ID"), id), h("label.field", h("span", "Client secret"), secret), same))));
    go.textContent = to === "other" ? "Sign in with Google" : c ? "Save" : "Start the backup";
  };
  const start = async () => {
    if (to === "mine") {
      if (c?.to === "mine") return void (await backup.set({ how, keep }));
      if (c) await backup.off();
      await backup.mine(how, keep);
      backupNow();
      return;
    }
    if (c?.to === "other" && id.value.trim() === aside.cfg.id && secret.value.trim() === aside.cfg.secret && !backup.error) return void (await backup.set({ how, keep }));
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id.value.trim())) { toast("The client ID ends with .apps.googleusercontent.com", { kind: "bad" }); return false; }
    if (!/^\S{10,}$/.test(secret.value.trim())) { toast("The client secret is missing or incomplete.", { kind: "bad" }); return false; }
    await backup.other(id.value, secret.value, how, keep).catch(e => toast(e.message, { kind: "bad" }));
    return false; // the page is leaving for Google
  };
  const d = dialog({
    title: c ? "Change the backup" : "Back up your PDFs", wide: true,
    body: h(".bakset", h("fieldset", h("legend", "Where"), radio("mine", "In this Google Drive", `The folder "InkShelf Backup", beside "${app}" and with the same folders. Your PDFs then take up twice the room.`), radio("other", "In the Drive of another Google account", "Also safe when something happens to this account")), more,
      h("label.set", h("span", h("b", "How often"), h("small", "It runs while InkShelf is open, on any of your devices")), choice("How often", OFTEN, how, v => { how = v; })),
      h("label.set", h("span", h("b", "Earlier versions"), h("small", "Kept when a PDF has changed, in case something was erased by mistake")), choice("Earlier versions", KEEP, keep, v => { keep = v; })), size),
    actions: [{ label: "Cancel" }, { label: "Start the backup", kind: "primary", run: start }],
  }), go = d.querySelector("footer .primary");
  draw();
  d.classList.add("tall");
  if (!c) backup.size().then(x => { room = x; count(); }).catch(() => {});
}
