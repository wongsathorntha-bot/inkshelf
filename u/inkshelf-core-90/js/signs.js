// The two small signs of a PDF: how it is with Google Drive, and whether it also lies on this device
import { h } from "./util.js";
import { icon } from "./ui.js";
import { settings } from "./db.js";
import { sync } from "./sync.js";
import { auth } from "./auth.js";

// [[picture, what it says, look], the same for this device]. Without a picture it is a ring that fills up
export function signsOf(d) {
  const p = sync.progress.get(d.id), waits = d.up || d.small || (d.inkRev || 0) !== (d.inkPushed || 0) || (d.edited && settings.publish === "close");
  const drive = p && p.kind !== "down" ? ["", p.kind === "fit" ? "Making it smaller for Google Drive" : "Uploading to Google Drive"]
    : d.err || d.note ? ["warn", d.err || d.note, "bad"]
    : d.local && !d.up ? ["cloudoff", "Only on this device, not in Google Drive"]
    : waits && auth.connected && sync.kept(d) ? ["cloudup", "Saved on this device, goes to Google Drive when you leave the PDF"]
    : waits ? ["cloudup", `Waiting to upload to Google Drive${!auth.connected ? ", it goes on when you sign in" : navigator.onLine === false ? ", it goes on when there is internet" : ""}`, "busy"]
    : !auth.connected ? ["cloudoff", "Not syncing until you sign in to Google Drive"]
    : d.stale ? ["clouddown", "A newer version is in Google Drive, it is loaded when you open it", "busy"]
    : ["cloudok", "In sync with Google Drive"];
  return [drive, p?.kind === "down" ? ["", "Downloading to this device"] : d.has ? ["deviceok", `${d.local && !d.up ? "S" : "Also s"}tored on this device`] : ["device", "Not stored on this device, it is downloaded when you open it", "away"]];
}
export const drawn = d => signsOf(d).map(([ic, label, look]) => (ic ? h(`i.sign${look ? `.${look}` : ""}`, { title: label }, icon(ic, 17)) : h("i.ring", { title: label, style: { "--p": sync.progress.get(d.id).part } })));
export const inWords = d => signsOf(d).map(x => x[1]).join(". ");
export const says = (d, both = true) => h(".says", signsOf(d).map(([ic, label, look = ""], i) => (both || i > 0) && h("p", { className: look }, icon(ic || (i ? "clouddown" : "cloudup"), 20), h("span", label)))); // for the top of a menu
