// Google Drive REST client (v3). Only this file talks to Google Drive.
import { auth, AuthNeeded } from "./auth.js";
import { sleep } from "./util.js";
import { fromBytes, readAll } from "./files.js";

const API = "https://www.googleapis.com/drive/v3";
const UP = "https://www.googleapis.com/upload/drive/v3";
export const FOLDER = "application/vnd.google-apps.folder";
export const SHORTCUT = "application/vnd.google-apps.shortcut";
export const PDF = "application/pdf";
const FILE = "id,name,mimeType,size,md5Checksum,modifiedTime,createdTime,viewedByMeTime,parents,trashed,thumbnailLink,appProperties,shortcutDetails(targetId,targetMimeType),capabilities(canCopy,canEdit,canDownload),ownedByMe,driveId,folderColorRgb";
const WHOLE = 8 << 20, PIECE = 8 << 20; // up to 8 MB in one download; uploads need multiples of 256 KB
const EVERYWHERE = { supportsAllDrives: "true", includeItemsFromAllDrives: "true" };

export class DriveError extends Error {
  constructor(status, reason, message) { super(message || `Google Drive error ${status}`); this.name = "DriveError"; this.status = status; this.reason = reason; }
}
export class Offline extends Error {
  constructor() { super("No connection"); this.name = "Offline"; }
}
const esc = t => t.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const RETRY = new Set(["rateLimitExceeded", "userRateLimitExceeded", "backendError", "internalError", "sharingRateLimitExceeded"]);

async function request(url, opt = {}, tries = 5) {
  let refreshed = false;
  for (let i = 0; ; i++) {
    let token;
    try { token = opt.access || (await (opt.as || auth).token(refreshed === "now")); } catch (e) { throw e.offline ? new Offline() : e; }
    if (refreshed === "now") refreshed = true;
    let res;
    try {
      res = await fetch(url, { ...opt, headers: { ...opt.headers, Authorization: `Bearer ${token}` } });
    } catch (e) {
      if (e.name === "AbortError") throw e;
      if (navigator.onLine === false || i >= 2) throw new Offline();
      await sleep(500 * 2 ** i);
      continue;
    }
    if (res.ok || res.status === 308) return res;
    let info = {};
    try { info = (await res.json()).error || {}; } catch {}
    const reason = info.errors?.[0]?.reason || info.status || "";
    if (res.status === 401) {
      if (refreshed || opt.access) throw new AuthNeeded("Google Drive needs you to sign in again");
      refreshed = "now";
      continue;
    }
    if ((res.status === 429 || res.status >= 500 || (res.status === 403 && RETRY.has(reason))) && i < tries) {
      await sleep(Math.min(32000, 600 * 2 ** i) + Math.random() * 500);
      continue;
    }
    throw new DriveError(res.status, reason, info.message);
  }
}
const qs = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ""));
const json = async (url, opt) => (await request(url, opt)).json();
const send = (method, body) => ({ method, headers: { "Content-Type": "application/json; charset=UTF-8" }, body: JSON.stringify(body) });

async function listAll(params, max = 5000, as) { // as: another account, see backup.js
  const out = [];
  let pageToken;
  do {
    const r = await json(`${API}/files?${qs({ ...EVERYWHERE, spaces: "drive", pageSize: 1000, fields: `nextPageToken,files(${FILE})`, ...params, pageToken })}`, { as });
    out.push(...r.files);
    pageToken = r.nextPageToken;
  } while (pageToken && out.length < max);
  return out;
}

export const drive = {
  about: access => json(`${API}/about?fields=user(displayName,emailAddress),storageQuota(limit,usage)`, { access }),
  get: id => json(`${API}/files/${id}?${qs({ supportsAllDrives: "true", fields: FILE })}`),

  // ----- the app's hidden folder: small settings that follow the person, invisible in Drive -----
  hidden: {
    find: async (name, access) => (await json(`${API}/files?${qs({ spaces: "appDataFolder", q: `name='${esc(name)}' and trashed=false`, orderBy: "modifiedTime desc", fields: "files(id,size)" })}`, { access })).files[0],
    async read(name, access) {
      const f = await drive.hidden.find(name, access);
      return f ? (await request(`${API}/files/${f.id}?alt=media`, { access })).json() : null;
    },
    async write(name, obj) {
      const f = await drive.hidden.find(name);
      await drive.upload({ id: f?.id, meta: f ? {} : { name, parents: ["appDataFolder"] }, body: fromBytes(new TextEncoder().encode(JSON.stringify(obj))), type: "application/json" });
    },
  },

  // ----- browsing -----
  async page(params, pageToken) {
    return json(`${API}/files?${qs({ ...EVERYWHERE, spaces: "drive", pageSize: 100, fields: `nextPageToken,files(${FILE})`, ...params, pageToken })}`);
  },
  folderQuery: id => ({ q: `'${esc(id)}' in parents and trashed=false and (mimeType='${PDF}' or mimeType='${FOLDER}' or mimeType='${SHORTCUT}')`, orderBy: "folder,name_natural" }),
  sharedQuery: () => ({ q: `sharedWithMe=true and trashed=false and (mimeType='${PDF}' or mimeType='${FOLDER}')`, orderBy: "sharedWithMeTime desc" }),
  recentQuery: () => ({ q: `mimeType='${PDF}' and trashed=false`, orderBy: "viewedByMeTime desc" }),
  starredQuery: () => ({ q: `starred=true and trashed=false and (mimeType='${PDF}' or mimeType='${FOLDER}')`, orderBy: "folder,name_natural" }),
  searchQuery: text => ({ q: `mimeType='${PDF}' and trashed=false and (name contains '${esc(text)}' or fullText contains '${esc(text)}')` }),
  sharedDrives: async () => (await json(`${API}/drives?pageSize=100&fields=drives(id,name)`)).drives || [],

  // ----- library folders -----
  inFolders(ids) {
    const parents = ids.map(id => `'${esc(id)}' in parents`).join(" or ");
    return listAll({ q: `(${parents}) and trashed=false and (mimeType='${PDF}' or mimeType='${FOLDER}')` }, 20000);
  },
  inData: id => listAll({ q: `'${esc(id)}' in parents and trashed=false` }, 50000),
  findMarked: value => listAll({ q: `mimeType='${FOLDER}' and trashed=false and appProperties has { key='inkshelf' and value='${value}' }`, orderBy: "createdTime" }),
  findNamed: (name, parent) => listAll({ q: `mimeType='${FOLDER}' and trashed=false and name='${esc(name)}' and '${esc(parent)}' in parents`, orderBy: "createdTime" }),
  createFolder: (name, parent, mark, id, color) => json(`${API}/files?${qs({ supportsAllDrives: "true", fields: FILE })}`, send("POST", { id, name, mimeType: FOLDER, parents: [parent || "root"], ...(mark && { appProperties: { inkshelf: mark } }), ...(color && { folderColorRgb: color }) })),
  newId: async () => (await json(`${API}/files/generateIds?count=1&space=drive&type=files`)).ids[0], // known before creating, so a repeated try cannot make a second folder
  allIn: id => listAll({ q: `'${esc(id)}' in parents and trashed=false and (mimeType='${PDF}' or mimeType='${FOLDER}' or mimeType='${SHORTCUT}')` }, 10000),

  // ----- changing files -----
  copy: (id, meta) => json(`${API}/files/${id}/copy?${qs({ supportsAllDrives: "true", fields: FILE })}`, send("POST", meta)),
  patch: (id, meta, move = {}) => json(`${API}/files/${id}?${qs({ supportsAllDrives: "true", fields: FILE, ...move })}`, send("PATCH", meta)),
  trash: id => drive.patch(id, { trashed: true }),
  remove: async id => { await request(`${API}/files/${id}?supportsAllDrives=true`, { method: "DELETE" }); },

  // ----- what changed since last time -----
  startToken: async () => (await json(`${API}/changes/startPageToken?supportsAllDrives=true`)).startPageToken,
  changes: token => json(`${API}/changes?${qs({ ...EVERYWHERE, pageToken: token, pageSize: 1000, includeRemoved: "true", spaces: "drive", fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE}))` })}`),

  // ----- content -----
  // The content of a file as a source. `whole`: up to this many bytes, one request is the whole file.
  // Anything larger is read in ranges, so the first pages can open before the rest has arrived. 0 is not a size: the whole file comes.
  async open(id, size, signal, whole = WHOLE) {
    const url = `${API}/files/${id}?alt=media&supportsAllDrives=true`;
    size = +size || 0;
    const get = async headers => {
      for (let i = 0; ; i++) {
        const res = await request(url, { signal, headers });
        try { return [res.status, new Uint8Array(await res.arrayBuffer())]; } catch (e) { // the connection dropped in the middle
          if (e.name === "AbortError") throw e;
          if (i >= 3) throw new Offline();
          await sleep(700 * 2 ** i);
        }
      }
    };
    if (!size || (whole > 0 && size <= whole)) return fromBytes((await get())[1]);
    let kept = null; // a server that ignores Range and sends the whole file: keep it, do not ask again
    return {
      size, far: true,
      read: async (a, z) => {
        z = Math.min(z, size);
        if (kept) return kept.subarray(a, z);
        const [status, u8] = await get({ Range: `bytes=${a}-${z - 1}` });
        if (status === 200 && u8.length >= size) { kept = u8.length === size ? u8 : u8.subarray(0, size); return kept.subarray(a, z); }
        return status === 200 && u8.length > z - a ? u8.subarray(a, z) : u8;
      },
    };
  },
  bytes: async (id, size) => readAll(await drive.open(id, Math.min(+size || 0, WHOLE))),
  async tail(id, size, n) { const u8 = await (await drive.open(id, Infinity)).read(Math.max(0, +size - n), +size); return u8.length > n ? u8.slice(-n) : u8; },

  // Creates (no id) or replaces the content (id) of a file. Small files go in one request, big ones in pieces that can be
  // repeated. The answer must report the size that was sent: a truncated upload must never pass for a saved PDF.
  async upload({ id, meta = {}, body, type = PDF, onProgress, as }) {
    const base = `${UP}/files${id ? `/${id}` : ""}?${qs({ supportsAllDrives: "true", fields: FILE })}`;
    const method = id ? "PATCH" : "POST";
    const right = f => { if (+f.size !== body.size) throw new DriveError(502, "incomplete", "Google Drive received only a part of the file. It will be sent again."); onProgress?.(1); return f; };
    if (body.size < 4e6) return right(await (await multipart(`${base}&uploadType=multipart`, method, meta, type, await readAll(body), as)).json());
    for (let round = 0; ; round++) {
      const start = await request(`${base}&uploadType=resumable`, { as, method, headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": type, "X-Upload-Content-Length": String(body.size) }, body: JSON.stringify(meta) });
      const session = start.headers.get("Location");
      if (!session) throw new DriveError(0, "noSession", "Google Drive did not open an upload session");
      const f = await sendPieces(session, body, onProgress);
      if (f) return right(f);
      if (round >= 1) throw new DriveError(502, "upload", "The upload did not finish. It will be tried again.");
    }
  },

  // Google's own OCR: turn one page image into a temporary Google Doc, read its text, delete it.
  async ocr(jpeg, lang, parent) {
    const meta = { name: "ocr page (temporary)", mimeType: "application/vnd.google-apps.document", parents: [parent] };
    const doc = await (await multipart(`${UP}/files?${qs({ uploadType: "multipart", ocrLanguage: lang, fields: "id" })}`, "POST", meta, "image/jpeg", jpeg)).json();
    try {
      const text = await (await request(`${API}/files/${doc.id}/export?mimeType=text/plain`)).text();
      return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/_{8,}/g, "").trim();
    } finally {
      drive.remove(doc.id).catch(() => {});
    }
  },
};

// What the backup needs, for any account: `as` is an Auth. Without one it is the account of the library
export const driveOf = as => ({
  about: () => json(`${API}/about?fields=user(displayName,emailAddress),storageQuota(limit,usage)`, { as }),
  get: id => json(`${API}/files/${id}?${qs({ supportsAllDrives: "true", fields: FILE })}`, { as }),
  list: q => listAll({ q }, 200000, as),
  copy: (id, meta) => json(`${API}/files/${id}/copy?${qs({ supportsAllDrives: "true", fields: FILE })}`, { ...send("POST", meta), as }),
  patch: (id, meta, move = {}) => json(`${API}/files/${id}?${qs({ supportsAllDrives: "true", fields: FILE, ...move })}`, { ...send("PATCH", meta), as }),
  folder: (name, parent, appProperties) => json(`${API}/files?${qs({ supportsAllDrives: "true", fields: FILE })}`, { ...send("POST", { name, mimeType: FOLDER, parents: [parent || "root"], appProperties }), as }),
  upload: x => drive.upload({ ...x, as }),
  share: (id, emailAddress) => json(`${API}/files/${id}/permissions?${qs({ supportsAllDrives: "true", sendNotificationEmail: "false", fields: "id" })}`, { ...send("POST", { type: "user", role: "reader", emailAddress }), as }),
  unshare: async (id, permission) => { await request(`${API}/files/${id}/permissions/${permission}?supportsAllDrives=true`, { method: "DELETE", as }); },
});

// Description and content in one request. Plain bytes on purpose: Safari sometimes sends Blob bodies empty.
function multipart(url, method, meta, type, u8, as) {
  const edge = "inkshelf" + Math.random().toString(36).slice(2), enc = new TextEncoder();
  const head = enc.encode(`--${edge}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${edge}\r\nContent-Type: ${type}\r\n\r\n`), foot = enc.encode(`\r\n--${edge}--`);
  const body = new Uint8Array(head.length + u8.length + foot.length);
  body.set(head);
  body.set(u8, head.length);
  body.set(foot, head.length + u8.length);
  return request(url, { as, method, headers: { "Content-Type": `multipart/related; boundary=${edge}` }, body });
}

// Sends a big file in pieces of 8 MB. Returns the finished file, or null when the session is of no use any more.
async function sendPieces(session, body, onProgress) {
  let at = 0, fails = 0;
  for (;;) {
    const end = Math.min(body.size, at + PIECE), u8 = await body.read(at, end);
    const r = await put(session, u8, `bytes ${at}-${end - 1}/${body.size}`, part => onProgress?.((at + part * u8.length) / body.size));
    if (r.file) return r.file;
    if (r.status === 308) { at = r.got ?? end; fails = 0; continue; }
    if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) {
      if (r.status === 404 || r.status === 410 || r.status === 400) return null;
      throw new DriveError(r.status, r.reason || "upload", r.message || "The upload was refused");
    }
    if (++fails > 7) throw new Offline();
    await sleep(Math.min(20000, 800 * 2 ** (fails - 1)));
    const now = await put(session, null, `bytes */${body.size}`); // how much has arrived?
    if (now.file) return now.file; // it had finished, only the answer was lost
    if (now.status === 404 || now.status === 410) return null;
    if (now.status === 308) at = now.got ?? 0;
  }
}
function put(session, u8, range, onProgress) {
  return new Promise(resolve => {
    const x = new XMLHttpRequest();
    x.open("PUT", session);
    x.setRequestHeader("Content-Range", range);
    if (onProgress) x.upload.onprogress = e => onProgress(e.total ? e.loaded / e.total : 0);
    x.onload = () => {
      let j = null;
      try { j = JSON.parse(x.responseText); } catch {}
      if (x.status === 200 || x.status === 201) return resolve({ file: j });
      const m = /(\d+)-(\d+)/.exec(x.status === 308 ? x.getResponseHeader("Range") || "" : "");
      resolve({ status: x.status, got: m ? +m[2] + 1 : undefined, reason: j?.error?.errors?.[0]?.reason, message: j?.error?.message });
    };
    x.onerror = x.ontimeout = x.onabort = () => resolve({ status: 0 });
    x.send(u8);
  });
}
