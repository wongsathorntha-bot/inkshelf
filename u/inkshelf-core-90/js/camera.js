// Taking a photo for a picture box. Phones and tablets open their own camera, computers show the picture of the webcam here.
import { h, isIOS } from "./util.js";
import { chooseFiles, dialog, toast } from "./ui.js";

export async function takePhoto() {
  if (isIOS || /Android/i.test(navigator.userAgent)) return chooseFiles({ accept: "image/*", capture: "environment" });
  return new Promise(done => {
    let stream = null, over = false, cams = [], shot = [];
    const video = h("video", { playsInline: true, muted: true }), note = h("p"), which = h("select", { "aria-label": "Camera", hidden: true, onchange: () => start(which.value) });
    const stop = () => stream?.getTracks().forEach(t => t.stop());
    const start = async id => {
      stop();
      try {
        const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
        stream = await navigator.mediaDevices.getUserMedia({ video: id ? { deviceId: { exact: id }, ...size } : { facingMode: "environment", ...size } });
        if (over) return stop();
        video.srcObject = stream;
        await video.play();
        cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "videoinput");
        const now = stream.getVideoTracks()[0].getSettings().deviceId;
        which.hidden = cams.length < 2;
        which.replaceChildren(...cams.map((c, i) => h("option", { value: c.deviceId, selected: c.deviceId === now }, c.label || `Camera ${i + 1}`)));
      } catch (e) {
        console.warn("camera", e);
        note.textContent = e.name === "NotAllowedError" ? "The browser does not allow the camera here. Allow it next to the address, or choose a picture instead." : "No camera was found. Choose a picture instead.";
      }
    };
    dialog({
      title: "Take a photo", wide: true, body: h("div", h(".cam", video), which, note),
      actions: [{ label: "Cancel" }, { label: "Take photo", kind: "primary", run: async () => {
        if (!video.videoWidth) return false;
        const c = document.createElement("canvas");
        c.width = video.videoWidth; c.height = video.videoHeight;
        c.getContext("2d").drawImage(video, 0, 0);
        const blob = await new Promise(ok => c.toBlob(ok, "image/jpeg", 0.92));
        if (!blob) { toast("The photo could not be taken.", { kind: "bad" }); return false; }
        shot = [new File([blob], "photo.jpg", { type: "image/jpeg" })];
      } }],
      onclose: () => { over = true; stop(); done(shot); },
    });
    start();
  });
}
