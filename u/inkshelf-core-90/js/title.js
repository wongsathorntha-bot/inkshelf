// What a PDF is called: its title, found on its first page, and a file name made of it. Used by naming.js; see also toc.js.
import { readPage, join, letters, clean } from "./toc.js";
import { textOf, isHead } from "./blocks.js";
import { fold } from "./text.js";

// ---------- what is a title? ----------
const KIND = "(?:original |special |research |review |clinical |narrative |systematic |scientific |brief |invited |state[- ]of[- ]the[- ]art |mini[- ]?)*(?:articles?|research|investigations?|contributions?|papers?|reviews?|reports?|statements?|communications?|guidelines?|perspectives?|editorials?|viewpoints?|correspondence|letters?|consensus|documents?)";
const STRONG = /^(?:downloaded\b|https?:|www\.|doi\b|©|\(c\)|copyright|all rights|official reprint|vol(?:ume)?\.?\s*\d|no\.\s*\d|issn|isbn|received|accepted|revised|published|available online|contents lists?|journal homepage|see (?:the |related )?(?:article|editorial|discussions)|open access|check for updates|cite this|to cite|correspond|address for|page \d|slide \d|abstract\b|key ?words?|(?:table of )?contents$|references$|titles?$|สารบัญ|บทคัดย่อ)/i;
const LABEL = new RegExp(`^(?:${KIND}|(?:[a-z]{2,6}[/ ]){1,5}(?:guidelines?|scientific statements?|expert consensus.*|position paper))$`, "i"); // what stands above a title
const JOURNAL = /^(?:the )?(?:new england|lancet|jama|bmj|circulation|jacc|nature|hypertension|stroke|chest|thorax|gut|blood|diabetes care|kidney international|plos|frontiers in|european heart journal|(?:\S+ ){0,4}journal\b|annals of|archives of|current opinion|critical care medicine|intensive care medicine|proceedings of)/i;
const PRESS = /^(?:the)?(?:newengland|lancet|jama|bmj|\w{0,30}journalof|annalsof|archivesof)/i;
const BAD = /^(?:microsoft (?:word|powerpoint|excel)|(?:powerpoint |new )?presentation\d*$|untitled|no title|title$|document\d*$|slide \d|layout \d|print\b|pii\b|doi\b|screen ?shot|scan\b|\S+\.(?:docx?|pptx?|xlsx?|indd|pdf|tex|dvi|qxd|e?ps|rtf|key)\b|.*\.(?:png|jpe?g|tiff?|heic|html?)$|[\w.()-]+$)/i;
const MEMO = /^(?:บันทึกข้อความ|หนังสือราชการ)/, ABOUT = /^(?:เรื่อง|subject:|re:)\s*(.{6,})/i;
const thai = t => (t.match(/[\u0e01-\u0e2e]/g) || []).length, words = t => (thai(t) > letters(t) / 3 ? Math.max(1, letters(t) / 4.5) : t.split(/\s+/).filter(w => /\p{L}[\p{L}\p{M}’'-]*\p{L}/u.test(w)).length);
const plain = t => /[\p{Script=Latin}\p{Script=Thai}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{M}]{3}/u.test(t.replace(/[\u{1d400}-\u{1d7ff}]/gu, " ")); // not a formula
const tight = t => { const w = t.split(" "); return w.length > 5 && w.filter(x => x.length < 3).length > w.length * 0.6 ? w.join("") : t; }; // T h e  N e w  E n g l a n d

// The lines of a title belong together: the same size, one under the other
function pieces(page) {
  const near = page.scan ? 0.16 : 0.07, all = page.lines.filter(l => l.size && letters(l.t) && !STRONG.test(l.t) && !/@|https?:|\bdoi\b/i.test(l.t)).sort((a, b) => a.y - b.y || a.x0 - b.x0), used = new Set(), out = [];
  for (const l of all) {
    if (used.has(l) || LABEL.test(l.t)) continue;
    const own = [l];
    used.add(l);
    for (const m of all) {
      const z = own.at(-1), over = Math.min(z.x1, m.x1) - Math.max(z.x0, m.x0);
      if (used.has(m) || own.length > 6 || m.y - z.y < z.size * 0.5 || m.y - z.y > z.size * 1.85 || Math.abs(m.size - l.size) > l.size * near || over < 0.2 * Math.min(z.x1 - z.x0, m.x1 - m.x0) || Math.abs(m.b - l.b) > 0.6) continue;
      own.push(m);
      used.add(m);
    }
    out.push({ t: clean(join(own.map(x => x.t))), size: Math.max(...own.map(x => x.size)), y: l.y, b: l.b, mid: own.every(x => Math.abs(x.x0 + x.x1 - page.wide) < page.wide * 0.06 && x.x0 > page.wide * 0.12), n: own.length });
  }
  return out;
}
function largest(page) { // -> { t, score, size }
  const sizes = new Map(), slide = page.wide > page.high * 1.1 && page.chars < 900, list = pieces(page), seen = new Set();
  for (const l of page.lines) if (l.size) { const k = Math.round(l.size * 2) / 2; sizes.set(k, (sizes.get(k) || 0) + l.n); }
  if (!list.length) return null;
  const body = slide || page.chars < 500 ? Math.min(...sizes.keys()) : [...sizes].sort((a, b) => b[1] - a[1])[0][0];
  let best = null;
  for (const p of list) {
    const n = words(p.t), k = p.size / body, same = Math.round(p.size), first = !seen.has(same), high = p.y < page.high * 0.5, own = tight(p.t);
    if (letters(p.t) < 4 || !plain(p.t) || /^\(.*\)$/.test(p.t) || (p.t.match(/\d/g) || []).length > p.t.length * 0.45) continue;
    if (n >= 2) seen.add(same);
    p.score = Math.min(3.4, k) * (n < 2 ? 0.4 : n < 3 ? 0.65 : n < 4 ? 0.88 : n > 45 ? 0.3 : n > 32 ? 0.6 : 1) * (p.y < page.high * 0.64 ? 1 : 0.72) * ((JOURNAL.test(p.t) && n < 9) || PRESS.test(own.replace(/\s/g, "")) ? 0.35 : 1) * (first ? 1.15 : 1) + p.b * 0.1; // several slides on one page: the first one has the title
    if ((k > 1.1 || slide || (high && n > 3 && (p.b > 0.8 || (p.mid && p.n < 5 && k > 0.97 && p.y < page.high * 0.42)))) && (!best || p.score > best.score)) best = p;
  }
  return best;
}
const bare = t => fold(t).s.split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 2);
// undefined: there is no text on these pages. "": none of it looks like a title
export async function titleOfPdf(pdf, text) {
  const page = await readPage(pdf, 0, text), next = pdf.count > 1 && page.chars < 40 ? await readPage(pdf, 1, text) : null; // a cover without words
  const lines = [page, next].filter(Boolean).flatMap(p => p.lines), found = largest(page) || (next ? largest(next) : null);
  let own = "", seen = found?.t || "";
  try { own = clean((await pdf.pdf.getMetadata())?.info?.Title || "").replace(/^(?:microsoft (?:word|powerpoint) - )(?=.*\s.*\s)/i, "").replace(/\.(?:docx?|pptx?|pdf|indd)$/i, ""); } catch {}
  if (MEMO.test(seen) || !seen) seen = lines.map(l => ABOUT.exec(l.t)?.[1]).find(Boolean) || seen; // a memo says what it is about
  if (own && !BAD.test(own) && letters(own) > 7 && (words(own) >= 3 || thai(own) > 7) && own.length < 260) {
    // What the file says about itself is often left over from another one, or it is the name of the journal. It counts when these words are on the page, and not only in small letters
    const list = bare(own), there = fold(lines.map(l => l.t).join(" ")).s, hits = list.filter(w => there.includes(w)).length;
    if (!there.trim()) return own;
    if (hits >= list.length * 0.65) {
      const at = Math.max(0, ...lines.filter(l => { const w = bare(l.t), k = w.filter(x => list.includes(x)).length; return k > 1 && k >= w.length * 0.6; }).map(l => l.size));
      const small = found && bare(seen).length > 2 && at < found.size * 0.8 && !fold(seen).s.includes(fold(own).s);
      if (seen && fold(own).s.startsWith(fold(seen).s) && /^\s*[-–—|:].*\b(?:transactions|journal|proceedings|ieee|acm|wiley|elsevier|springer)\b/i.test(own.slice(seen.length))) return seen; // title - name of the journal
      if (!small && (!seen || bare(seen).length <= list.length + 3 || hits === list.length)) return own.length * 1.6 < seen.length && fold(seen).s.includes(fold(own).s) ? seen : own;
    }
  }
  return seen || (lines.some(l => letters(l.t)) ? "" : undefined);
}
export function typedTitle(model) { // of a text that was typed here: its first heading, or its first line
  const id = model.get("pg:b0")?.fl, list = (id && model.get(id)?.b) || [], one = list.find(b => isHead(b) && textOf(b).trim()) || list.find(b => textOf(b).trim());
  return one ? clean(textOf(one)).split(/(?<=\p{L}{3}[.!?])\s/u)[0].slice(0, 90) : "";
}

// ---------- from a title to a name ----------
const SMALL = new Set("a an and as at but by for from in into nor of on or over per the to via vs with without".split(" "));
const KEEP = new Set("AASLD ACC ACCP ACG ACR ACS ADA AF AGA AHA AI AKI AMI ARDS ARNI ASCO ASH ATS AV BMI BNP CABG CAD CCS CCU CKD CKM COPD COVID CPR CRT CT CV CVD DAPT DIC DKA DM DNA DOAC DVT EASD EASL ECG ECMO EF EHRA EKG ER ERS ESC ESICM ESR ESRD EULAR FDA GDMT GERD GI GLP GOLD HAP HBV HCC HCM HCV HF HFA HFSA HIV HLA HRS HT IBD ICD ICU ID IDSA IE IL ILD INR ISTH ITP IV JCS JNC KDIGO KT LDL LN LV LVEF MDR MI MRA MRI MS NCD NICE NOAC NSTEMI NYHA OAC OSA PAD PAH PCI PCSK PD PE PET PFO POCUS PPI RA RAAS RCPT RCT RNA RRT RV SCAI SCCM SGLT SLE SSI STEMI TAVI TAVR TB TIA TTE UA UK USA UTI VAP VT VTE WHO WPW II III IV VI VII VIII IX XI".split(" "));
function lower(t) { // A TITLE IN CAPITALS
  const list = t.split(/(\s+|(?<=[-–—/(]))/);
  return list.map((w, i) => {
    const k = w.replace(/[^\p{L}]/gu, ""), low = w.toLowerCase();
    if (!k || KEEP.has(k) || /\d/.test(w) || (k.length > 1 && !/[AEIOUY]/.test(k)) || (k.length < 6 && (/\/$/.test(w) || /\/$/.test(list[i - 1] || list[i - 2] || "")))) return w; // ACC/AHA/HFSA
    return i && SMALL.has(low) ? low : low.replace(/\p{L}/u, c => c.toUpperCase());
  }).join("");
}
export function nameOf(title, most = 140) {
  let t = clean(title).normalize("NFC").replace(/\u0e4d([\u0e48-\u0e4b]?)\u0e32/g, "$1\u0e33").replace(/[“”"]/g, "'").replace(/[∗⁎✱⋆★†‡§¶]+(?=\s|$)/g, "").replace(/\.pdf$/i, "").replace(/\s+/g, " ");
  const latin = t.replace(/[^\p{Script=Latin}]/gu, ""), list = t.split(" "), odd = list.filter(w => /\p{Ll}\p{Lu}\p{L}?\p{Ll}|\p{Ll}{2}\p{Lu}(?:\P{L}|$)/u.test(w)).length;
  if ((latin.length > 11 && latin.replace(/\P{Lu}/gu, "").length > latin.length * 0.8) || (odd > 2 && odd > list.length * 0.24)) t = lower(t.toUpperCase()); // capitals, or SMaLL CaPitals
  t = t.replace(/\s*:\s*|\?\s+(?=\p{L})/gu, " - ").replace(/\s*[\\/|]\s*/g, "-").replace(/[?*<>]/g, "").replace(/\s+/g, " ").replace(/^[\s\-–—•·,.]+|[\s\-–—•·,;.#]+$/g, ""); // no signs that file names cannot have
  const long = x => x.length > most || new TextEncoder().encode(x).length > 225; // a Thai letter takes three bytes, and a file name may have 255
  if (long(t)) {
    while (long(t)) { const k = t.lastIndexOf(" "); t = k > 40 ? t.slice(0, k) : t.slice(0, -1); }
    t = t.replace(/[\s\-–—,;:(]+$/, "").replace(/(?:[\s\-–—,;:(]+(?:a|an|the|and|or|of|in|on|for|with|to|by|from|at|as|its|their|versus|vs))+$/i, "").replace(/[\s\-–—,;:(]+$/, "").replace(/[\u0e40-\u0e44]$/, "");
  }
  return t;
}
// Names that say nothing: ehab368, 1-s2.0-S0735109721-main, NEJMoa1911303, circulationaha.121.056110, document (3), Lecture 2, scan0001
const EMPTY = /^(?:main|articles?|documents?|docs?|downloads?|downloaded|files?|final|print|printed|full|fulltext|text|untitled|scan|scans|scanned|camscanner|pages?|view|viewer|unknown|attachments?|images?|img|photos?|temp|test|slides?|presentations?|powerpoint|microsoft|word|handouts?|lectures?|chapters?|parts?|sessions?|talks?|cases?|topics?|modules?|weeks?|days?|new|updated?|versions?|rev|draft|copy|pdf|output|export|merged|compressed|the|of|and|no|jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec|january|february|march|april|august|september|october|november|december)$/i;
export function saysNothing(name) {
  const t = name.replace(/\.pdf$/i, "").replace(/\(\d+\)/g, " ").trim(), human = /\s/.test(t);
  if (/^\p{L}{3,}$/u.test(t) && !EMPTY.test(t)) return false; // one word that somebody chose
  const own = t.split(/[\s_.\-–+,()@#]+/).filter(w => !EMPTY.test(w) && (/^[A-Z]{2,5}$/.test(w) || (/\p{L}/u.test(w) && /[^\p{Script=Latin}\p{N}]/u.test(w)) || ((human ? /^\p{L}{2,}$/u : /^\p{L}{4,}$/u).test(w) && /[aeiouy]/i.test(w))));
  return !own.length || (own.length === 1 && !human && /\d{3}/.test(t));
}
// Good enough to be taken without asking? was: the name it had
export const isGood = (title, was) => (saysNothing(was) ? words(title) >= 2 || letters(title) > 7 : words(title) >= 3);
