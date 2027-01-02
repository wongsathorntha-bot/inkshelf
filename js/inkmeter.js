// For whoever works on the pen: how fast the points come, how evenly the pictures follow, how late the ink is. Nobody sees it unless the line with the
// version in the settings is tapped seven times. While it is off, nothing is measured.
import { h, meter, frameBeat } from "./util.js";
import { db } from "./db.js";
import { VERSION } from "./shelf.js?88";
import { Wet } from "./wet.js?88";

const mid = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1] || 0; }, at = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * q))] || 0; }, n1 = x => x.toFixed(1);
const MOST = 4000;
const push = (a, v) => { a.push(v); if (a.length > MOST) a.splice(0, MOST / 4); };

class Meter {
  constructor() {
    this.out = h("pre");
    this.el = h(".inkmeter", { onpointerdown: e => e.stopPropagation() }, this.out, h("div", ...[["Again", () => this.reset()], ["Copy", e => { const b = e.currentTarget; navigator.clipboard.writeText(this.text()).then(() => { b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1200); }, () => {}); }], ["Other way", () => { for (const r of window.inkshelf?.tabs.awake || []) r.view?.wet.dry(); Wet.whole = !Wet.whole; this.reset(); }], ["Close", () => measure(false)]].map(([t, onclick]) => h("button.plain.small", { type: "button", onclick }, t))));
    this.reset();
    document.body.append(this.el);
    this.timer = setInterval(() => this.show(), 500);
    this.screen(); // how often the screen shows a new picture
  }
  reset() { Object.assign(this, { strokes: 0, events: 0, points: 0, twice: 0, time: 0, frames: [], late: [], work: [], off: [], dry: [], rub: [], guess: null, theirs: 0, own: 0, fine: 0, whole: 0, first: [], press: [1, 0], tilt: null, most: 0, since: 0, last: 0 }); this.show(); }
  screen() { const a = []; let last = 0; const tick = t => { if (last) a.push(t - last); last = t; if (a.length < 50) requestAnimationFrame(tick); else this.beat = mid(a); }; requestAnimationFrame(tick); }
  // ----- called by the pen -----
  writes(on) {
    const now = performance.now();
    if (on) {
      this.strokes++; this.since = now; this.last = 0; this.down = true;
      const tick = t => { if (!this.down) return; if (this.last) push(this.frames, t - this.last); this.last = t; requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    } else if (this.down) { this.down = false; this.time += now - this.since; }
  }
  news(e, all, kept) {
    this.events++; this.points += kept.length; this.twice += Math.max(0, (all?.length || 1) - kept.length); this.most = Math.max(this.most, all?.length || 1);
    for (const x of kept) { x.clientX % 1 || x.clientY % 1 ? this.fine++ : this.whole++; if (x.pressure) { this.press[0] = Math.min(this.press[0], x.pressure); this.press[1] = Math.max(this.press[1], x.pressure); } }
    if (e.altitudeAngle !== undefined) this.tilt = Math.round(e.altitudeAngle * 180 / Math.PI);
  }
  drawn(line, more, t0, theirs) {
    const now = performance.now(), T = line.t.at(-1), { px } = line;
    push(this.work, now - t0);
    if (now - T < 1000 && now >= T) push(this.late, now - T);
    if (line.n === 1) push(this.first, now - T);
    const g = this.guess;
    if (g && g.line === line && T >= g.t) { let i = line.n - 1; while (i > 0 && line.t[i - 1] >= g.t) i--; const a = Math.max(0, i - 1), u = line.t[i] > line.t[a] ? (g.t - line.t[a]) / (line.t[i] - line.t[a]) : 1, x = line.raw[a * 3] + (line.raw[i * 3] - line.raw[a * 3]) * u, y = line.raw[a * 3 + 1] + (line.raw[i * 3 + 1] - line.raw[a * 3 + 1]) * u; push(this.off, [Math.hypot(g.x - x, g.y - y) / px, Math.hypot(g.x0 - x, g.y0 - y) / px]); this.guess = null; }
    if (more?.length) { theirs ? this.theirs++ : this.own++; this.guess ||= { line, t: T + 16, x: more.at(-3), y: more.at(-2), x0: line.raw.at(-3), y0: line.raw.at(-2) }; }
  }
  settled(ms) { push(this.dry, ms); }
  rubbed(ms) { push(this.rub, ms); }
  text() {
    const s = this.time / 1000 || 1e9, writing = this.frames.length > 8 ? mid(this.frames) : 0, beat = writing || this.beat || frameBeat(), f = this.frames, lost = f.reduce((n, x) => n + Math.max(0, Math.round(x / beat) - 1), 0), r = window.inkshelf?.reader, v = r?.view, all = [...document.querySelectorAll("canvas")], mb = all.reduce((n, c) => n + c.width * c.height * 4, 0) / 1e6, ua = /Version\/([\d.]+)/.exec(navigator.userAgent)?.[1], m = performance.memory, on = v ? v.pages.reduce((n, p) => n + (p.el ? 1 : 0), 0) : 0;
    return [
      `OVRA ${VERSION}  ${ua ? `Safari ${ua}` : /Chrome\/(\d+)/.exec(navigator.userAgent)?.[0] || ""}  ${matchMedia("(display-mode: standalone)").matches ? "installed app" : "browser"}`,
      `Screen ${Math.round(1000 / beat)} Hz${writing ? " while writing" : this.beat ? " at start" : ""}, ${innerWidth} x ${innerHeight} x ${devicePixelRatio}`,
      `Ink on ${Wet.whole ? "one canvas as large as the screen (as before)" : "small tiles"}`,
      `Lines written ${this.strokes}, on this page ${v ? r.model.onPage(v.pages[v.current]?.key).length : 0}`,
      v ? `Pages on screen ${on} of ${v.pages.length}` : "",
      "MEASURED",
      `Events ${n1(this.events / s)}/s, points ${n1(this.points / s)}/s`,
      `Points in one event: up to ${this.most}, came twice: ${this.twice}`,
      `Positions: ${this.fine ? "decimals" : this.whole ? "whole pixels" : "-"}`,
      `Pressure ${this.press[1] ? `${this.press[0].toFixed(2)} to ${this.press[1].toFixed(2)}` : "none"}${this.tilt !== null ? `, tilt ${this.tilt}°` : ""}`,
      `Picture every ${n1(mid(f))} ms, 95%: ${n1(at(f, 0.95))}, worst ${n1(at(f, 1))}`,
      `Pictures missed ${lost} of ${f.length + lost}`,
      `Drawing ${n1(mid(this.work))} ms, 95%: ${n1(at(this.work, 0.95))}`,
      `Ink settles ${n1(mid(this.dry))} ms, 95%: ${n1(at(this.dry, 0.95))}`,
      this.rub.length ? `Erase ${n1(mid(this.rub))} ms, 95%: ${n1(at(this.rub, 0.95))}` : "",
      `Point to drawn ${n1(mid(this.late))} ms, 95%: ${n1(at(this.late, 0.95))}`,
      `First dot ${n1(mid(this.first))} ms`,
      `Memory ${m ? `${(m.usedJSHeapSize / 1e6).toFixed(0)} MB` : "not told by Safari"}, canvases ${all.length}, ${mb.toFixed(0)} MB`,
      "ESTIMATED",
      `Pencil to light about ${n1(mid(this.late) + beat)} to ${n1(mid(this.late) + 2 * beat)} ms`,
      `Look-ahead: ${this.theirs ? "by the browser" : this.own ? "by InkShelf" : "none"}${this.off.length ? `, off by ${n1(mid(this.off.map(x => x[0])))} px, without it ${n1(mid(this.off.map(x => x[1])))} px` : ""}`,
    ].filter(Boolean).join("\n");
  }
  show() { if (!this.down) this.out.textContent = this.text(); } // not while somebody writes: that would be measured too
  end() { clearInterval(this.timer); this.el.remove(); }
}
export function measure(on = !meter.on) {
  meter.on?.end();
  meter.on = on ? new Meter() : null;
  db.put("kv", "inkmeter", on);
  return on;
}
