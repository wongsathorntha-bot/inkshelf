// The table of contents in the side panel: the one the PDF came with, or one made here from its headings.
// One made here is an object among the annotations, { id: "toc", k: "toc", auto, items: [[depth, page key, x, y, title], ...] }.
// So it syncs, it can be undone, and it is written into the PDF in Drive for other programs (see tail() in pdfdoc.js).
// The headings of typed text (see flow.js) are always there as well: they follow the text by themselves.
import { h, fill, idle, debounce } from "./util.js";
import { btn, icon, menu, toast, ask, askText } from "./ui.js";
import { settings } from "./db.js";
import { lib } from "./lib.js";
import { needsOcr } from "./search.js";
import { headings, among } from "./flow.js";

const DEEP = 4;

export class Contents {
  busy = null;   // while the headings are looked for
  #given = null;
  #rows = [];    // what the panel shows: { el, i: page, y: place on it as seen }
  #list = null;
  #none = false; // looked, and found nothing
  constructor(reader) { this.r = reader; }

  get made() { return this.r.model.get("toc"); }
  get typed() { return headings(this.r.model, this.r.view.pages); }
  // The PDF's own, as one list
  given() {
    return (this.#given ||= this.r.pdf.pdf.getOutline().catch(() => null).then(items => {
      const out = [], walk = (list, d) => { for (const it of list || []) { out.push({ d: Math.min(d, DEEP), t: it.title.trim() || "Untitled", dest: it.dest, url: it.url }); walk(it.items, d + 1); } };
      walk(items, 0);
      return out;
    }));
  }
  // Those whose page is still there
  entries() {
    const { view } = this.r, at = new Map(view.pages.map((p, i) => [p.key, i]));
    return among(this.made?.items || [], this.typed, view.pages).map(({ e: [d, key, x, y, t], n }) => { const i = at.get(key) ?? -1; return { n, d: Math.min(d, DEEP), key, t, i, y: i < 0 ? 0 : view.toDisplay(view.pages[i], x, y)[1] }; }).filter(e => e.i >= 0);
  }

  // ---------- the panel ----------
  refresh() { if (this.#list?.isConnected) this.show(this.#list, this.#list.scrollTop); }
  async show(list, top = 0) {
    this.#list = list;
    this.#rows = [];
    if (this.busy) return this.#progress();
    const { made } = this, given = made ? [] : await this.given(), typed = this.entries(), rows = [...given, ...typed];
    if (this.#list !== list || !list.isConnected) return;
    if (!made && !rows.length) return this.#offer(list);
    fill(list, h(".tochead", h("small", given.length ? "Comes with this PDF" : !made ? "The headings of your text" : made.auto ? "Made from the headings" : "Your contents"), btn("more", "Options for the contents", e => this.#options(e.currentTarget, made))),
      ...given.map(e => this.#row(e)), given.length > 0 && typed.length > 0 && h(".tochead", h("small", "The headings of your text")), ...typed.map(e => this.#row(e, e.n >= 0)), !rows.length && h("p.empty", "The pages of these contents were removed."));
    if (top) list.scrollTop = top;
    this.here();
    if (given.length) this.#places(list, given);
  }
  #row(e, made) {
    const no = h("small", e.i >= 0 ? `${e.i + 1}` : ""), el = h(".tocrow", { dataset: { d: e.d }, style: { "--d": e.d } }, h("button.row", { type: "button", onclick: () => this.#go(e) }, h("span", e.t), no), made && btn("more", `Options for ${e.t}`, x => this.#entry(x.currentTarget, e)));
    if (made) el.addEventListener("contextmenu", x => { x.preventDefault(); this.#entry({ left: x.clientX, right: x.clientX, top: x.clientY, bottom: x.clientY }, e); });
    this.#rows.push(Object.assign(e, { el, no }));
    return el;
  }
  async #places(list, rows) { // the PDF's own entries only name a place: which page is it?
    for (const [n, e] of rows.entries()) {
      if (n % 25 === 24) await idle();
      if (this.#list !== list || !list.isConnected) return;
      const at = e.dest && (await this.r.pdf.place(e.dest).catch(() => null)), i = at ? this.r.view.pages.findIndex(p => p.src === at.src) : -1;
      if (i >= 0) { e.i = i; e.y = at.y; e.no.textContent = `${i + 1}`; }
    }
    this.here();
  }
  async #go(e) {
    const { r } = this;
    if (e.key) r.view.goTo(e.i, { y: Math.max(1, e.y), smooth: true });
    else if (e.dest) await r.dest(e.dest);
    else if (e.url && /^https?:/i.test(e.url)) window.open(e.url, "_blank", "noopener");
    if (r.host.clientWidth < 760) r.panel();
  }
  // Marks the entry somebody is reading right now
  here = debounce(() => {
    const v = this.r.view;
    if (!this.#list?.isConnected || !this.#rows.length || this.r.closed) return;
    const line = v.scroll.scrollTop + v.vh * 0.36, i = v.flow === "x" ? v.current : v.indexAt(line), y = (line - v.pages[i].top) / v.S;
    let now = null;
    for (const e of this.#rows) if (e.i >= 0 && (e.i < i || (e.i === i && (e.y <= y || !now))) && (!now || e.i > now.i || (e.i === now.i && e.y >= now.y))) now = e;
    for (const e of this.#rows) if (e.el.classList.contains("on") !== (e === now)) { e.el.classList.toggle("on", e === now); if (e === now) e.el.scrollIntoView({ block: "nearest" }); }
  }, 60);

  // ---------- none yet ----------
  async #offer(list) {
    const { r } = this, t = await lib.text(r.doc), count = r.pdf.count, scans = t?.p && t.scan !== false ? t.p.filter((x, i) => needsOcr(x) && !t.o?.[i]).length : 0, scan = scans > count * 0.5;
    if (this.#list !== list || !list.isConnected) return;
    fill(list, h(".tocnone",
      h("p", scan ? "This PDF has no table of contents. It is a scan, so its text has to be recognized first." : this.#none ? "No headings were found in this PDF." : "This PDF has no table of contents yet."),
      scan ? h("button.primary", { type: "button", onclick: () => r.ocr({ then: () => this.make() }) }, icon("ocr", 20), "Recognize text")
        : !this.#none && h("button.primary", { type: "button", onclick: () => this.make() }, icon("list", 20), "Make contents"),
      !this.#none && h("small", scan ? "The contents are made right after that." : "Finds the headings, or the titles of the slides, and lists them here. They are saved in the PDF too, so other programs show them."),
      h("button.plain.small", { type: "button", onclick: () => this.#add() }, icon("plus", 18), "Add this page"),
      !this.#none && h("label.check", h("input", { type: "checkbox", checked: settings.autoToc, onchange: async e => { await settings.set("autoToc", e.target.checked); if (settings.autoToc && !scan) this.make(); } }), h("span", "Do this for every PDF without contents"))));
  }
  #progress() {
    const { list = this.#list, busy } = this;
    if (!busy || !list?.isConnected) return;
    this.bar = h("i");
    this.say = h("p", "Looking for headings");
    fill(list, h(".tocnone", this.say, h(".bar", this.bar), h("button.plain.small", { type: "button", onclick: () => busy.abort() }, "Stop")));
  }

  // ---------- making them ----------
  async make({ quiet } = {}) {
    if (this.busy) return;
    const { r } = this, { doc, pdf, model } = r, stop = (this.busy = new AbortController());
    r.stop.signal.addEventListener("abort", () => stop.abort());
    r.busy = true; // the PDF is needed until this is done, also behind another tab
    this.#none = false;
    this.#progress();
    let found = null;
    try {
      const { findContents } = await import("./toc.js"), text = await lib.text(doc);
      found = await findContents(pdf, { text: text?.id === doc.base.id ? text : null, signal: stop.signal, pause: idle, onProgress: (n, all) => { if (!this.bar) return; this.bar.style.width = `${(n / all) * 100}%`; if (all > 30) this.say.textContent = `Looking for headings, page ${n} of ${all}`; } });
    } catch (e) { console.warn("contents", e); if (!quiet && !r.closed) toast(`The contents could not be made: ${e.message}`, { kind: "bad" }); }
    r.busy = false;
    this.busy = this.bar = null;
    if (r.closed) return;
    if (found?.length) {
      model.put("toc", "toc", { auto: 1, items: found.map(e => [e.d, `b${e.src}`, e.x, e.y, e.t]) }, { undo: !quiet });
      if (quiet && !r.resting && !this.#list?.isConnected) r.say(`Contents made: ${found.length} entries.`, { action: "Show", run: () => r.panel("outline") });
    } else {
      this.#none = !!found;
      this.refresh();
    }
    return found?.length || 0;
  }
  // By itself, for PDFs that are opened and have none (a setting). Not again when somebody removed them.
  async auto() {
    const { doc, pdf, model } = this.r;
    if (!settings.autoToc || pdf.count < 4 || doc.readOnly || model.objs.has("toc") || doc.tocTried === doc.base.id || (this.r.scans?.length || 0) > pdf.count / 2) return;
    if ((await this.given()).length > 1 || this.r.closed || this.r.resting) return;
    await this.make({ quiet: true });
    if (!this.r.closed) await lib.save(doc, { tocTried: doc.base.id });
  }

  // ---------- changing them ----------
  #options(a, made) {
    menu(a, made ? [
      { icon: "plus", label: "Add this page", hint: `An entry for page ${this.r.view.current + 1}`, run: () => this.#add() },
      { icon: "list", label: made.auto ? "Make them again" : "Make them from the headings", hint: "Replaces this list", run: () => this.make() },
      { icon: "trash", label: "Remove the contents", danger: true, run: () => { this.r.model.remove("toc"); this.r.say("Contents removed", { action: "Undo", run: () => this.r.model.undo() }); } },
    ] : [{ icon: "list", label: "Make contents from the headings", hint: "Instead of the list this PDF came with", run: () => this.make() }]);
  }
  #change(fn) { const items = structuredClone(this.made?.items || []); fn(items); this.r.model.put("toc", "toc", { items }); }
  static below(items, n) { let k = n + 1; while (k < items.length && items[k][0] > items[n][0]) k++; return k; } // where the entries under this one end
  #entry(a, e) {
    const { items } = this.made, n = e.n, shift = by => this.#change(l => { for (let k = n, end = Contents.below(l, n); k < end; k++) l[k][0] = Math.max(0, l[k][0] + by); });
    menu(a, [
      { icon: "rename", label: "Rename", run: async () => { const t = (await askText("Rename the entry", { value: e.t, yes: "Rename" }))?.trim(); if (t && t !== e.t) this.#change(l => { l[n][4] = t.slice(0, 200); }); } },
      { icon: "indent", label: "Move under the one above", off: !n || items[n][0] > items[n - 1][0] || items[n][0] >= DEEP, run: () => shift(1) },
      { icon: "outdent", label: "Move up a level", off: !items[n][0], run: () => shift(-1) },
      { icon: "trash", label: "Remove", danger: true, run: () => this.#change(l => { for (let k = n + 1, end = Contents.below(l, n); k < end; k++) l[k][0]--; l.splice(n, 1); }) },
    ], { title: e.t });
  }
  async #add() {
    const { view } = this.r, i = view.current, p = view.pages[i], t = (await askText("Add this page to the contents", { value: `Page ${i + 1}`, yes: "Add" }))?.trim();
    if (!t) return;
    const at = new Map(view.pages.map((q, k) => [q.key, k])), [x, y] = view.fromDisplay(p, 0, 0);
    this.#change(l => { let n = l.findIndex(q => (at.get(q[1]) ?? -1) > i); if (n < 0) n = l.length; l.splice(n, 0, [Math.min(n ? l[n - 1][0] : 0, l[n]?.[0] ?? 9), p.key, Math.round(x), Math.round(y), t.slice(0, 200)]); });
  }
}
