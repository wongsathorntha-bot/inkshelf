// Paper, margins and spacing of pages to type on.
import { h, s, fill } from "./util.js";
import { dialog } from "./ui.js";
import { TONES } from "./paper.js";
import { PAPERS, MARGINS, CM } from "./flow.js";

const SPACES = [[1, "1"], [1.15, "1.15"], [1.5, "1.5"], [2, "2"]], GAPS = [[0, "None"], [0.45, "Small"], [1, "Wide"]];
const near = (a, b) => Math.abs(a - b) < 0.6;
const paperOf = (w, ht) => Object.keys(PAPERS).find(k => { const [, a, b] = PAPERS[k]; return near(Math.min(w, ht), a) && near(Math.max(w, ht), b); });
const marginsOf = pg => Object.keys(MARGINS).find(k => { const [t, r, b, l] = MARGINS[k][1]; return near(t, pg.mt) && near(r, pg.mr) && near(b, pg.mb) && near(l, pg.ml); });

// now: { pg, sp, gap, num, pc }. Resolves with the same, changed, or null
export function askSetup(now) {
  return new Promise(done => {
    let out = null;
    const v = { ...now, pg: { ...now.pg } }, box = h(".setup"), look = h(".setuplook");
    const seg = (label, items, on, set) => h("fieldset", h("legend", label), h(".seg", { role: "group", "aria-label": label }, items.map(([k, t]) => h(`button${k === on ? ".on" : ""}`, { type: "button", "aria-pressed": String(k === on), onclick: () => { set(k); draw(); } }, t))));
    const least = () => Math.min(v.pg.w, v.pg.h) * 0.4;
    const side = (k, label) => h("label.cm", h("span", label), h("input", { type: "number", min: 0.5, max: 12, step: 0.1, value: String(Math.round(v.pg[k] / CM * 100) / 100), inputMode: "decimal", onchange: e => { v.pg[k] = Math.round(Math.min(least(), Math.max(0.5 * CM, (parseFloat(e.target.value) || 0) * CM)) * 10) / 10; draw(); } }), h("i", "cm"));
    const draw = () => {
      const { pg } = v, wide = pg.w > pg.h, T = TONES[v.pc || ""], W = pg.w - pg.ml - pg.mr, H = pg.h - pg.mt - pg.mb, svg = s("svg", { viewBox: `0 0 ${pg.w} ${pg.h}`, "aria-hidden": "true" }), step = 15.6 * (v.sp || 1), ink = v.pc === "d" ? "#95A1B5" : "#A9B4C6";
      svg.append(s("rect", { width: pg.w, height: pg.h, fill: T.bg || "#fff" }), s("rect", { x: pg.ml, y: pg.mt, width: W, height: H, fill: "none", stroke: "#6C8BE0", "stroke-width": 1, "stroke-dasharray": "5 4", "vector-effect": "non-scaling-stroke" }));
      let y = pg.mt + step * 0.75;
      for (let k = 0; y < pg.mt + H - 3; k++) { const last = k % 5 === 4; svg.append(s("rect", { x: pg.ml, y: y - 3, width: Math.max(20, W * (last ? 0.55 : 1 - (k * 37 % 9) / 90)), height: 5, rx: 2.5, fill: ink })); y += step + (last ? v.gap * 12 : 0); }
      if (v.num) svg.append(s("rect", { x: pg.w / 2 - 6, y: pg.h - Math.max(18, pg.mb * 0.5) - 5, width: 12, height: 5, rx: 2.5, fill: ink }));
      fill(look, svg);
      const turn = on => { if (on !== wide) { [pg.w, pg.h] = [pg.h, pg.w]; for (const k of ["mt", "mr", "mb", "ml"]) pg[k] = Math.min(pg[k], least()); } };
      fill(box,
        seg("Paper", Object.entries(PAPERS).map(([k, [t]]) => [k, t]), paperOf(pg.w, pg.h), k => { const [, a, b] = PAPERS[k]; [pg.w, pg.h] = wide ? [b, a] : [a, b]; for (const m of ["mt", "mr", "mb", "ml"]) pg[m] = Math.min(pg[m], least()); }),
        seg("Shape", [[false, "Upright"], [true, "Wide"]], wide, turn),
        seg("Margins", Object.entries(MARGINS).map(([k, [t]]) => [k, t]), marginsOf(pg), k => { [pg.mt, pg.mr, pg.mb, pg.ml] = MARGINS[k][1]; }),
        h(".cms", side("mt", "Top"), side("mb", "Bottom"), side("ml", "Left"), side("mr", "Right")),
        seg("Line spacing", SPACES, v.sp || 1, k => { v.sp = k; }),
        seg("Space after a paragraph", GAPS, v.gap ?? 0.45, k => { v.gap = k; }),
        h(".setuprow", h("label.check", h("input", { type: "checkbox", checked: !!v.num, onchange: e => { v.num = e.target.checked ? 1 : undefined; draw(); } }), h("span", "Page numbers")),
          h(".tones", { role: "group", "aria-label": "Paper colour" }, Object.entries(TONES).map(([k, t]) => h(`button.tone${k === (v.pc || "") ? ".on" : ""}`, { type: "button", title: t.name, "aria-label": `${t.name} paper`, "aria-pressed": String(k === (v.pc || "")), style: { "--c": t.bg || "#fff" }, onclick: () => { v.pc = k; draw(); } })))));
    };
    const d = dialog({ title: "Page setup", wide: true, body: h(".setupbody", look, box), actions: [{ label: "Cancel" }, { label: "Use it", kind: "primary", run: () => { document.activeElement?.blur?.(); out = v; } }], onclose: () => done(out) });
    d.classList.add("setupdlg");
    draw();
  });
}
