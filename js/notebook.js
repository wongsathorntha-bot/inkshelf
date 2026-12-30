// A new, empty notebook: a tiny one-page PDF on the chosen paper. More pages are added while writing.
import { PAPERS, BOXES, paper, pdfPath } from "./objects.js";
import { settings } from "./db.js";
import { lib } from "./lib.js";

// The kinds of paper, as a menu
export const papers = (run, now) => [...Object.entries(PAPERS).map(([k, label]) => ({ icon: "note", label, on: k === now, run: () => run(k) })), "-", ...Object.entries(BOXES).map(([k, label]) => ({ icon: k, label, on: k === now, run: () => run(k) }))];

export async function newNotebook(name, tpl, parent) {
  const doc = await lib.importFile(new File([blankPdf(tpl)], `${name}.pdf`, { type: "application/pdf" }), { parent }), model = await lib.model(doc);
  model.put("pg:b0", "pg", { p: "b0", pp: tpl }, { undo: false }); // so that more pages get the same paper, and picture boxes work on this one
  await lib.flush(doc);
  settings.set("paper", tpl);
  return doc;
}

export function blankPdf(tpl, w = 595, h = 842) {
  const rgb = c => [1, 3, 5].map(i => (parseInt(c.slice(i, i + 2), 16) / 255).toFixed(3)).join(" ");
  const ops = paper(tpl, w, h).map(l => `q ${rgb(l.color)} RG ${l.width} w ${l.dash ? `1 J [0 ${l.dash}] 0 d ` : ""}\n${pdfPath(l.path, (x, y) => [x, h - y])}S Q\n`).join("");
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << >> /Contents 4 0 R >>`, `<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`, `<< /Producer (InkShelf) /CreationDate (D:${Date.now()}) >>`];
  let out = "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";
  const at = objs.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map(p => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, c => c.charCodeAt(0));
}
