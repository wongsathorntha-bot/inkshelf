// How a PDF gets from another app into InkShelf on this device. Apple does not let web apps appear in the Share menu. So on iPhone and iPad the
// way leads through the app's folder in Google Drive, which is watched all the time: see #announce in sync.js.
import { h, isIOS, isTouch } from "./util.js";
import { dialog, icon } from "./ui.js";

const MAC = /Mac/.test(navigator.platform) && !isIOS, IPAD = isIOS && !/iPhone|iPod/.test(navigator.userAgent);

export const waysHint = isIOS ? "Share a PDF from Safari, Mail, LINE or Files to InkShelf" : isTouch && !/Win/.test(navigator.platform) ? "With its Share button" : "Drag it onto this window, paste it, or use Open with";
export function showWays(folder) { // folder: what the app's folder in Drive is called
  const step = (title, text) => h("li", h("b", title), h("p", text)), way = (ic, title, text) => h("li", icon(ic, 22), h("div", h("b", title), h("p", text)));
  const drive = `With Google Drive for desktop: save or export it into My Drive, ${folder}. It shows up here by itself.`;
  const body = isIOS || (isTouch && !/Win/.test(navigator.platform)) ? [
    h("ol.steps", step("Share the PDF", "In the other app: Share, then Drive (the Google Drive app). If it is not in the row of apps, tap More at the end of the row."), step(`Choose the folder ${folder}`, "It is in My Drive. Then upload."), step("Open InkShelf", "The PDF is there within seconds, with a button to open it. If it was saved to the top of My Drive instead, InkShelf offers to move it here.")),
    h("ul.ways", IPAD && way("move", "Or drag it", "Put both apps side by side and drag the PDF onto InkShelf."), way("device", "Without the Google Drive app", "Share, Save to Files. Then here: Add PDF, From this device.")),
    isIOS && h("p.fine", "Apple does not let web apps appear in the Share menu themselves."),
  ] : [
    h("ul.ways",
      way("move", "Drag it here", `From ${MAC ? "Finder, Mail" : "File Explorer, Outlook"} or the desktop onto this window. Several at once work too.`),
      way("copy", "Copy and paste", `Select the PDF in ${MAC ? "Finder and press ⌘C. Then press ⌘V" : "File Explorer and press Ctrl C. Then press Ctrl V"} here in the library.`),
      way("file", "Open with", `${MAC ? "In Finder, right-click the PDF, Open With, InkShelf. For this, InkShelf has to be installed with Chrome or Edge" : "Right-click the PDF, Open with, InkShelf. For this, InkShelf has to be installed (the button in the address bar)"}.`),
      way("drive", "From any program", drive)),
    MAC && h("p.fine", "Apple does not let web apps appear in the Share menu themselves."),
  ];
  return dialog({ title: "PDFs from other apps", body: h("div", body), actions: [{ label: "Done", kind: "primary" }] });
}
