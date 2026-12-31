import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { headerValue } from "./vpn-proxy.mjs";

// Large company backups and imports can be well over 25 MB; normal requests (SQL with logos, print HTML) stay under 25 MB.
export const BODY_BACKUP = 300 * 1024 * 1024;
export const BODY_DEFAULT = 25 * 1024 * 1024;

const ACTION_SPEC = {
  "backup.view": { perm: ["backup", "view"] },
  "backup.add": { perm: ["backup", "add"] },
  "backup.edit": { perm: ["backup", "edit"] },
  "settings.folder": { perm: ["settings", "edit"] }, // Fix 926
  "cloud.status": { perm: ["backup", "view"] },
  "cloud.list": { perm: ["backup", "view"] },
  "cloud.upload": { perm: ["backup", "add"] },
  "cloud.settings": { perm: ["backup", "edit"] },
  "cloud.connect": { adminOnly: true },
  "cloud.disconnect": { adminOnly: true },
  "cloud.download": { superOnly: true },
  "protect.status": { perm: ["backup", "view"] },
  "protect.settings": { adminOnly: true },
  "protect.copy": { adminOnly: true },
  "installcount.status": { signedIn: true },
  "installcount.settings": { adminOnly: true },
  "freeregister.manage": { adminOnly: true },
  "feedback.send": { signedIn: true },
  "pintlint.check": { signedIn: true },
  "update.manage": { adminOnly: true },
  "whatsapp.status": { signedIn: true },
  "whatsapp.send": { perm: ["whatsapp", "add"] },
  "whatsapp.connect": { adminOnly: true },
  "whatsapp.disconnect": { adminOnly: true },
  "whatsapp.logout": { adminOnly: true },
  "whatsapp.fix-keys": { adminOnly: true },
  "whatsapp.library": { adminOnly: true },
  "whatsapp.inbox": { perm: ["whatsapp", "view"] },
  "whatsapp.inbox-download": { perm: ["whatsapp", "view"] },
  "whatsapp.inbox-fetch": { perm: ["whatsapp", "view"] },
  "whatsapp.inbox-delete": { perm: ["whatsapp", "view"] },
  "whatsapp.inbox-clear": { perm: ["whatsapp", "view"] },
  "whatsapp.inbox-open": { perm: ["whatsapp", "view"] },
  "whatsapp.inbox-on": { perm: ["whatsapp", "edit"] },
};

export function bodyLimitFor(pathname) {
  // /__desktop/fn-big: the books actions that carry a whole backup file (Fix 118, books-admin.booksRestore)
  if (pathname === "/__desktop/save-backup-file" || pathname === "/__desktop/import-books" || pathname === "/__desktop/first-company" || pathname === "/__desktop/companies/create-backup" || pathname === "/__desktop/fn-big") return BODY_BACKUP;
  return BODY_DEFAULT;
}

export function capIncoming(req, max, onTooBig) {
  if (!req || req.sjmrCap || typeof req.push !== "function") return;
  req.sjmrCap = true;
  const orig = req.push.bind(req);
  let size = 0;
  req.push = function cappedPush(chunk, encoding) {
    if (chunk && !req.sjmrTooBig) {
      const n = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
      size += n;
      if (size > max) {
        req.sjmrTooBig = true;
        try { onTooBig(); } catch { /* the response may already be finished */ }
        return true;
      }
    }
    if (req.sjmrTooBig) return true;
    return orig(chunk, encoding);
  };
}

/** VPN (Tailscale) addresses: 100.64.0.0/10, fd7a:115c:a1e0::/48 and MagicDNS names. */
function tailnetHost(name) {
  if (name.endsWith(".ts.net")) return true;
  if (name.startsWith("fd7a:115c:a1e0:")) return true;
  const m = name.match(/^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  return Boolean(m && Number(m[1]) >= 64 && Number(m[1]) <= 127);
}

function originAllowed(req, origin, listenPort, viaProxy = false) {
  if (!origin || origin === "null") return false;
  let parsed;
  try { parsed = new URL(origin); } catch { return false; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (viaProxy) {
    // The VPN helper rewrites Host to the books port, so the page's own origin is the
    // client forwarder (127.0.0.1:<local port>) or the main PC's VPN address. A web site never is.
    const proxied = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return proxied === "127.0.0.1" || proxied === "localhost" || proxied === "::1" || tailnetHost(proxied);
  }
  const host = headerValue(req, "host").toLowerCase();
  if (host && parsed.host.toLowerCase() === host) return true;
  const name = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  if ((name === "127.0.0.1" || name === "localhost" || name === "::1") && String(listenPort || "") && port === String(listenPort)) return true;
  return false;
}

/**
 * Fix 103 (S5): the Host header must name this PC. A web site that points its own name at this PC's address (DNS rebinding)
 * sends its own name as Host, so it is refused for every request, before the cross-site check trusts that header.
 * Allowed: an IP address, localhost, a Tailscale name, this PC's computer name (alone, or with .local / .lan / .home / .localdomain / .home.arpa / .internal / .intranet),
 * and names listed in the environment variable SJMR_ALLOWED_HOSTS (comma separated). VPN-proxied requests are checked by the proxy secret.
 */
export function hostRefusal(req, { viaProxy = false, ownNames = [], extra = [] } = {}) {
  if (viaProxy) return null;
  const raw = headerValue(req, "host").trim().toLowerCase();
  if (!raw) return null; // an old client with no Host header (not a browser)
  let name = raw;
  if (raw.startsWith("[")) name = raw.slice(1, raw.indexOf("]") < 0 ? undefined : raw.indexOf("]"));
  else if ((raw.match(/:/g) || []).length === 1) name = raw.slice(0, raw.indexOf(":"));
  if (!name) return null;
  if (name === "localhost" || name.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(name) || name.endsWith(".ts.net")) return null;
  const names = [...ownNames, ...extra].map((n) => String(n || "").trim().toLowerCase()).filter(Boolean);
  // the computer name alone, or with a suffix only a local network uses (never an internet domain an attacker could register)
  const LOCAL = ["", ".local", ".lan", ".home", ".localdomain", ".home.arpa", ".internal", ".intranet"];
  if (names.some((n) => LOCAL.some((suffix) => name === `${n}${suffix}`))) return null;
  return { status: 421, error: "This address is not allowed. Open the program by the PC's IP address or computer name." };
}

export function thisPcNames() {
  const extra = String(process.env.SJMR_ALLOWED_HOSTS || "").split(",");
  let own;
  try { own = os.hostname(); } catch { own = ""; }
  return { ownNames: [own], extra };
}

/** POST/PUT/DELETE from another site is refused. A request with neither Origin nor Referer needs the host token or a live sign-in. */
export function csrfRefusal(req, { hostTrusted = false, sessionLive = false, listenPort = 0, viaProxy = false } = {}) {
  const method = String(req.method || "GET").toUpperCase();
  if (method !== "POST" && method !== "PUT" && method !== "DELETE") return null;
  const origin = headerValue(req, "origin");
  const referer = headerValue(req, "referer");
  if (origin && !originAllowed(req, origin, listenPort, viaProxy)) return { status: 403, error: "Not allowed" };
  if (referer) {
    let refOrigin;
    try { refOrigin = new URL(referer).origin; } catch { refOrigin = "null"; }
    if (!originAllowed(req, refOrigin, listenPort, viaProxy)) return { status: 403, error: "Not allowed" };
  }
  if (!origin && !referer && !hostTrusted && !sessionLive) return { status: 403, error: "Not allowed" };
  return null;
}

export function sendJson(res, status, body) {
  if (!res || res.headersSent || res.writableEnded) return true;
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
  return true;
}

export function rejectIfUnsafe(req, res, { listenPort = 0, hostTrusted = false, sessionLive = false, pathname = "", viaProxy = false } = {}) {
  const limit = bodyLimitFor(pathname);
  const declared = Number(headerValue(req, "content-length") || "0");
  if (Number.isFinite(declared) && declared > limit) {
    sendJson(res, 413, { ok: false, error: "That request was too large. Nothing was changed." });
    return true;
  }
  capIncoming(req, limit, () => {
    sendJson(res, 413, { ok: false, error: "That request was too large. Nothing was changed." });
    if (typeof req.destroy === "function") req.destroy();
  });
  const csrf = csrfRefusal(req, { hostTrusted, sessionLive, listenPort, viaProxy });
  if (csrf) {
    sendJson(res, csrf.status, { ok: false, error: csrf.error });
    return true;
  }
  return false;
}

function parsePerm(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try { return JSON.parse(String(raw)); } catch { return {}; }
}

function whatsappDefault(role, action) {
  const who = String(role || "").toUpperCase();
  if (who === "ACCOUNTANT" || who === "SALES") return action === "view" || action === "add";
  if (who === "VIEWER") return action === "view";
  return false;
}

/** Same answers as hasPerm for backup and WhatsApp. Admin is allowed. Anyone else needs the saved tick, which defaults to Admin. */
export function actionPermitted(raw, role, action) {
  const spec = ACTION_SPEC[action];
  if (!spec) return false;
  const who = String(role || "").toUpperCase();
  if (spec.superOnly) return false;
  if (who === "SUPERADMIN" || who === "ADMIN") return true;
  if (spec.adminOnly) return false;
  if (spec.signedIn) return Boolean(who);
  const map = parsePerm(raw);
  const [module, act] = spec.perm;
  if (map[module] && typeof map[module] === "object") return Boolean(map[module][act]);
  if (module === "backup") return Boolean(map.settings && map.settings[act]);
  if (module === "whatsapp") return whatsappDefault(who, act);
  return false;
}

/**
 * Actions the desktop program itself (Electron main, no window user) may run with only the host token:
 * the safety copy taken before a risky step, and reading the protection status.
 */
export const HOST_ONLY_ACTIONS = new Set(["protect.copy", "protect.status"]);

/**
 * Who may run a desktop action.
 * - A Developer (SuperAdmin) proof that this PC accepts: SUPERADMIN.
 * - A signed-in staff user: their own role and ticks, even when the window also sends the host token.
 *   (The host token is given to every window on this PC, so on its own it does not say who is at the keyboard.)
 * - The host token with nobody signed in: only HOST_ONLY_ACTIONS.
 */
export function decideDesktopAccess({ action, hostTrusted = false, remoteDeveloper = false, staff = null, proofPresented = false, sessionPresented = false } = {}) {
  if (!Object.prototype.hasOwnProperty.call(ACTION_SPEC, action)) {
    return { ok: false, status: 403, error: "Not allowed" };
  }
  if (remoteDeveloper) return { ok: true, role: "SUPERADMIN" };
  if (staff) {
    if (!actionPermitted(staff.permissions, staff.role, action)) {
      return { ok: false, status: 403, error: "Not allowed" };
    }
    return { ok: true, role: String(staff.role || "").toUpperCase() };
  }
  if (hostTrusted && !sessionPresented && HOST_ONLY_ACTIONS.has(action)) return { ok: true, role: "HOST" };
  return proofPresented
    ? { ok: false, status: 403, error: "Not allowed" }
    : { ok: false, status: 401, error: "Sign in first." };
}

export function buildAuthorizer(deps) {
  return async function authorize(req, action) {
    const loopback = Boolean(deps.isLoopback(req));
    const hostOk = loopback && Boolean(deps.hostTrusted(req));
    const proofId = headerValue(req, "x-sjmr-superadmin-session");
    let developerOk = false;
    if (proofId) {
      const proof = deps.proof(req, proofId);
      // On this PC a Developer proof needs the host token too; from another PC it must be a remote proof.
      developerOk = Boolean(proof && proof.ok && (loopback ? hostOk : proof.remote === true));
    }
    let staff = null;
    const sessionId = headerValue(req, "x-sjmr-net-session");
    if (!developerOk) {
      const live = deps.sessionLive(req);
      if (live && live.username) staff = await deps.staffRow(live.username);
    }
    return decideDesktopAccess({
      action,
      hostTrusted: hostOk,
      remoteDeveloper: developerOk,
      staff,
      proofPresented: Boolean(proofId),
      sessionPresented: Boolean(sessionId),
    });
  };
}

export async function staffRowFromBooks(booksQuery, username) {
  const rows = await booksQuery(
    "select role, permissions, is_active from staff_users where lower(coalesce(username,'')) = lower($1) limit 1",
    [username],
  );
  const row = rows && rows[0];
  if (!row || row.is_active === false || row.is_active === 0 || row.is_active == null) return null;
  return { role: row.role, permissions: String(row.permissions || ""), username: String(username || "") };
}

export function approvedBackupFolder(dataRoot, saved) {
  const fallback = path.resolve(String(dataRoot || ""), "Backups");
  const custom = String(saved || "").trim();
  if (!custom) return { ok: true, folder: fallback };
  if (!path.isAbsolute(custom)) return { ok: false, error: "The backup folder in settings is not allowed." };
  if (custom.startsWith("\\\\") || custom.startsWith("//")) return { ok: false, error: "The backup folder is not allowed." };
  if (custom.includes("\0")) return { ok: false, error: "The backup folder is not allowed." };
  const drive = /^[A-Za-z]:[\\/]/.test(custom);
  if (custom.includes(":") && !(drive && custom.indexOf(":") === 1)) return { ok: false, error: "The backup folder is not allowed." };
  if (custom.split(/[\\/]/).some((part) => part === "..")) return { ok: false, error: "The backup folder is not allowed." };
  return { ok: true, folder: path.resolve(custom) };
}

/**
 * Makes a missing folder one level at a time and not with { recursive: true }: that call of Node may never come back for a folder that cannot
 * exist (a drive that is not there), and the main PC would hang. Throws when the drive is missing.
 */
export function makeFolder(dir) {
  const missing = [];
  for (let at = dir; !fs.existsSync(at); at = path.dirname(at)) {
    if (path.dirname(at) === at) throw new Error("no such drive");
    missing.push(at);
  }
  for (const one of missing.reverse()) fs.mkdirSync(one);
}

const FOLDER_AWAY = "The backup folder cannot be reached. Check that its drive is connected, or that the cloud program is running.";

/**
 * Fix 9: how the last copy into the backup folder went, per company, so an automatic backup that could not reach the folder does not stay unseen.
 * Kept on the main PC in books/backup-folder-copies.json. A note about an older folder does not count for a new one.
 */
export function backupCopyNotes(dataRoot) {
  const file = path.join(String(dataRoot || ""), "books", "backup-folder-copies.json");
  const all = () => {
    try { const v = JSON.parse(fs.readFileSync(file, "utf8")); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; }
  };
  const has = (rows, id) => Object.prototype.hasOwnProperty.call(rows, id);
  return {
    write(id, folder, error = "") {
      if (!id) return;
      try {
        const rows = all(), at = new Date().toISOString(), old = has(rows, id) ? rows[id] : null;
        const before = old && old.folder === folder ? String(old.lastOkAt || "") : "";
        rows[id] = { at, ok: !error, folder, error, lastOkAt: error ? before : at };
        const temp = `${file}.${process.pid}.part`;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(temp, JSON.stringify(rows), { mode: 0o600 });
        fs.renameSync(temp, file);
      } catch { /* the backup itself counts, not this note */ }
    },
    /** Without the folder: the screen shows it already, and an answer needs no path of the PC. */
    read(id, folder) {
      const rows = all(), row = id && has(rows, id) ? rows[id] : null;
      if (!row || row.folder !== folder || !row.at) return null;
      return { at: String(row.at), ok: row.ok === true, error: String(row.error || ""), lastOkAt: String(row.lastOkAt || "") };
    },
  };
}

/**
 * Fix 926: can the main PC use this folder? Asked before Settings saves a backup or PDF folder, so a wrong one is not found out at the next
 * backup. The folder is made when it is missing, and one small test file is written and taken away again. Empty = the standard folder.
 */
export function checkSavingFolder(dataRoot, kind, folder) {
  const text = String(folder || "").trim();
  if (!text) return { ok: true };
  let dir;
  if (kind === "backup") {
    const picked = approvedBackupFolder(dataRoot, text);
    if (!picked.ok) return { ok: false, error: `"${text}" cannot be the backup folder. Use a full folder on the main PC, for example D:\\SJMR Backups.` };
    dir = picked.folder;
  } else {
    // a name inside the program folder, or a network folder: accepted as before
    if (!path.isAbsolute(text) || text.startsWith("\\\\") || text.startsWith("//")) return { ok: true };
    dir = path.resolve(text);
  }
  const probe = path.join(dir, `.sjmr-check-${crypto.randomUUID()}.tmp`);
  try {
    makeFolder(dir);
    fs.writeFileSync(probe, "", { flag: "wx" });
    fs.unlinkSync(probe);
    return { ok: true };
  } catch {
    return { ok: false, error: `The main PC cannot save in "${text}". Check the drive and the folder name. Nothing was changed.` };
  }
}

export async function handleFolderCheckRoute(req, res, { method, dataRoot, authorize }) {
  if (method !== "POST") return sendJson(res, 405, { ok: false, error: "Not allowed" });
  const gate = await authorize(req, "settings.folder");
  if (!gate.ok) return sendJson(res, gate.status || 401, { ok: false, error: gate.error || "Sign in first." });
  let body;
  try { body = JSON.parse((await readRequestBuffer(req, 4_000)).toString("utf8") || "{}"); } catch { body = null; }
  if (!body || (body.kind !== "backup" && body.kind !== "pdf") || typeof body.folder !== "string") return sendJson(res, 400, { ok: false, error: "That folder could not be checked." });
  const answer = checkSavingFolder(dataRoot, body.kind, body.folder);
  return sendJson(res, answer.ok ? 200 : 400, answer);
}

export function backupFileName(raw) {
  const name = String(raw || "").trim();
  if (!name || name.length > 180 || name !== path.basename(name)) return null;
  if (name.includes("..") || name.includes(":") || name.includes("/") || name.includes("\\") || name.includes("\0")) return null;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) return null;
  const lower = name.toLowerCase();
  if (!(lower.endsWith(".json") || lower.endsWith(".sjmr.bak"))) return null;
  if (name.startsWith(".")) return null;
  return name;
}

export function backupShape(text) {
  if (typeof text !== "string" || !text.trim()) return { ok: false, status: 400, error: "This is not a books backup file." };
  if (Buffer.byteLength(text) > BODY_BACKUP) return { ok: false, status: 413, error: "That request was too large. Nothing was changed." };
  let parsed;
  try { parsed = JSON.parse(text); } catch { return { ok: false, status: 400, error: "This is not a books backup file." }; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, status: 400, error: "This is not a books backup file." };
  if (parsed.app === "sjmr-encrypted-backup" && parsed.enc === "AES-GCM" && typeof parsed.data === "string" && typeof parsed.salt === "string" && typeof parsed.iv === "string") {
    return { ok: true };
  }
  if (parsed.app === "sjmr-accounting" && parsed.tables && typeof parsed.tables === "object") {
    return { ok: true };
  }
  return { ok: false, status: 400, error: "This is not a books backup file." };
}

function numberedName(name, n) {
  if (name.toLowerCase().endsWith(".sjmr.bak")) return `${name.slice(0, -".sjmr.bak".length)}-${n}.sjmr.bak`;
  const dot = name.lastIndexOf(".");
  return `${name.slice(0, dot)}-${n}${name.slice(dot)}`;
}

function staysInside(dirReal, fileReal) {
  const rel = path.relative(dirReal, fileReal);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function writeBackupFile(folder, name, json) {
  const safe = backupFileName(name);
  if (!safe) return { ok: false, status: 400, error: "That backup name is not allowed." };
  const shape = backupShape(json);
  if (!shape.ok) return shape;
  let realDir;
  try { makeFolder(folder); realDir = fs.realpathSync(folder); } catch { return { ok: false, status: 500, error: FOLDER_AWAY }; }
  let destName = safe;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = path.join(realDir, destName);
    let stat;
    try { stat = fs.lstatSync(candidate); } catch { stat = null; }
    if (!stat) break;
    destName = numberedName(safe, n);
  }
  const dest = path.join(realDir, destName);
  if (!staysInside(realDir, dest) && path.relative(realDir, dest) !== destName) {
    return { ok: false, status: 400, error: "The backup folder is not allowed." };
  }
  const tmp = path.join(realDir, `.${destName}.${process.pid}.partial`);
  let fd;
  try {
    fd = fs.openSync(tmp, "wx", 0o600);
    fs.writeFileSync(fd, json);
  } catch {
    try { if (fd != null) fs.closeSync(fd); } catch { /* ignore */ }
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    return { ok: false, status: 500, error: "The backup folder could not be written." };
  }
  try { fs.closeSync(fd); } catch { /* ignore */ }
  let tmpReal;
  try { tmpReal = fs.realpathSync(tmp); } catch { tmpReal = ""; }
  if (!tmpReal || !staysInside(realDir, tmpReal)) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    return { ok: false, status: 400, error: "The backup folder is not allowed." };
  }
  try {
    fs.renameSync(tmp, dest);
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    return { ok: false, status: 500, error: "The backup folder could not be written." };
  }
  let finalStat;
  let finalReal = "";
  try {
    finalStat = fs.lstatSync(dest);
    finalReal = fs.realpathSync(dest);
  } catch {
    finalStat = null;
  }
  if (!finalStat || finalStat.isSymbolicLink() || !finalReal || !staysInside(realDir, finalReal)) {
    try { fs.rmSync(dest, { force: true }); } catch { /* ignore */ }
    return { ok: false, status: 400, error: "The backup folder is not allowed." };
  }
  return { ok: true, path: dest };
}

export function readRequestBuffer(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const ok = (buf) => {
      if (settled) return;
      settled = true;
      resolve(buf);
    };
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > max || req.sjmrTooBig) {
        const err = new Error("too large");
        err.statusCode = 413;
        if (typeof req.destroy === "function") req.destroy();
        fail(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (req.sjmrTooBig) {
        const err = new Error("too large");
        err.statusCode = 413;
        fail(err);
        return;
      }
      ok(Buffer.concat(chunks));
    });
    req.on("error", fail);
    req.on("aborted", () => {
      const err = new Error(req.sjmrTooBig ? "too large" : "aborted");
      err.statusCode = req.sjmrTooBig ? 413 : 400;
      fail(err);
    });
  });
}

export async function handleBackupRoute(req, res, { method, pathname, dataRoot, savedFolder, authorize, companyId = () => "", notes = backupCopyNotes(dataRoot) }) {
  if (pathname === "/__desktop/backup-folder-copy" && method === "GET") {
    const gate = await authorize(req, "backup.view");
    if (!gate.ok) return sendJson(res, gate.status || 401, { ok: false, error: gate.error || "Sign in first." });
    const picked = approvedBackupFolder(dataRoot, await savedFolder());
    return sendJson(res, 200, { ok: true, copy: picked.ok ? notes.read(companyId(), picked.folder) : null });
  }
  if (pathname === "/__desktop/default-backup-folder" && method === "GET") {
    const gate = await authorize(req, "backup.view");
    if (!gate.ok) return sendJson(res, gate.status || 401, { ok: false, error: gate.error || "Sign in first." });
    const picked = approvedBackupFolder(dataRoot, await savedFolder());
    if (!picked.ok) return sendJson(res, 400, { ok: false, error: picked.error });
    try { makeFolder(picked.folder); return sendJson(res, 200, { ok: true, path: fs.realpathSync(picked.folder) }); } catch {
      return sendJson(res, 500, { ok: false, error: FOLDER_AWAY });
    }
  }
  if (pathname === "/__desktop/save-backup-file" && method === "POST") {
    const gate = await authorize(req, "backup.add");
    if (!gate.ok) return sendJson(res, gate.status || 401, { ok: false, error: gate.error || "Sign in first." });
    let raw;
    try {
      raw = await readRequestBuffer(req, bodyLimitFor(pathname));
    } catch (err) {
      const status = err && err.statusCode === 413 ? 413 : 400;
      return sendJson(res, status, { ok: false, error: status === 413 ? "That request was too large. Nothing was changed." : "This is not a books backup file." });
    }
    let body;
    try { body = JSON.parse(raw.toString("utf8") || "{}"); } catch {
      return sendJson(res, 400, { ok: false, error: "This is not a books backup file." });
    }
    if (typeof body.json !== "string") return sendJson(res, 400, { ok: false, error: "This is not a books backup file." });
    const picked = approvedBackupFolder(dataRoot, await savedFolder());
    if (!picked.ok) return sendJson(res, 400, { ok: false, error: picked.error });
    const id = companyId();
    const saved = writeBackupFile(picked.folder, body.name, body.json);
    if (saved.ok || saved.status === 500) notes.write(id, picked.folder, saved.ok ? "" : `${saved.error} The backup is only in the backup list of the PC that made it.`);
    if (!saved.ok) return sendJson(res, saved.status || 400, { ok: false, error: saved.error });
    return sendJson(res, 200, { ok: true, path: saved.path });
  }
  return false;
}

const PROTECT_ACTIONS = { status: "protect.status", settings: "protect.settings", "copy-now": "protect.copy" };

/** Books protection switches, status and "make a safety copy now" (Fix 110). Changing anything needs an administrator. */
export async function handleProtectionRoute(req, res, { method, pathname, protection, authorize }) {
  if (pathname !== "/__desktop/protection" || method !== "POST") return false;
  let raw;
  try {
    raw = await readRequestBuffer(req, bodyLimitFor(pathname));
  } catch {
    return sendJson(res, 400, { ok: false, error: "That request could not be read. Nothing was changed." });
  }
  let body;
  try { body = JSON.parse(raw.toString("utf8") || "{}"); } catch { body = {}; }
  if (!body || typeof body !== "object" || Array.isArray(body)) body = {};
  const action = String(body.action || "status");
  const gateName = Object.prototype.hasOwnProperty.call(PROTECT_ACTIONS, action) ? PROTECT_ACTIONS[action] : "";
  if (!gateName) return sendJson(res, 400, { ok: false, error: "Not allowed" });
  const gate = await authorize(req, gateName);
  if (!gate.ok) return sendJson(res, gate.status || 401, { ok: false, error: gate.error || "Sign in first." });
  try {
    const result = action === "settings" ? await protection.save(body) : action === "copy-now" ? await protection.copyNow() : protection.status();
    return sendJson(res, 200, result);
  } catch (err) {
    return sendJson(res, 200, { ok: false, error: err instanceof Error ? err.message : "Books protection failed. Nothing was changed." });
  }
}

/** Send feedback (Fix 156): any signed-in user; the body carries up to 10 MB of files as base64 (default body limit 25 MB). */
export async function handleFeedbackRoute(req, res, { method, feedback, authorize, errorLogPreview = null }) {
  if (method !== "POST") return false;
  const gate = await authorize(req, "feedback.send");
  if (!gate.ok) return sendJson(res, gate.status || 401, { ok: false, error: gate.error || "Sign in first." });
  let raw;
  try {
    raw = await readRequestBuffer(req, bodyLimitFor("/__desktop/feedback"));
  } catch (err) {
    const status = err && err.statusCode === 413 ? 413 : 400;
    return sendJson(res, status, { ok: false, error: status === 413 ? "That message and its files are too large." : "The message could not be read." });
  }
  let body;
  try { body = JSON.parse(raw.toString("utf8") || "{}"); } catch { body = {}; }
  // "What will be sent": the form shows the person the error file text before it goes (nothing is sent by this call).
  if (body && body.action === "error-log-preview" && typeof errorLogPreview === "function") return sendJson(res, 200, { ok: true, ...(await errorLogPreview()) });
  return sendJson(res, 200, await feedback(body));
}

/** E-invoice checks for signed-in users. The PintLint route also accepts `{action:"status"}`. */
export async function handlePintlintRoute(req, res, { method, pintlint, authorize, checkLocal }) {
  if (method !== "POST") return false;
  const gate = await authorize(req, "pintlint.check");
  if (!gate.ok) return sendJson(res, gate.status || 401, { ok: false, error: gate.error || "Sign in first." });
  let raw;
  try {
    raw = await readRequestBuffer(req, bodyLimitFor("/__desktop/pintlint"));
  } catch {
    return sendJson(res, 400, { ok: false, error: "That request could not be read." });
  }
  let body;
  try { body = JSON.parse(raw.toString("utf8") || "{}"); } catch { body = {}; }
  if (checkLocal) return sendJson(res, 200, await checkLocal(body?.xml));
  if (body && body.action === "status") return sendJson(res, 200, await pintlint.available());
  return sendJson(res, 200, await pintlint.check(body && body.xml));
}

/**
 * Program updates (Fix 168): status, check, download, install. An administrator only. Installing is for the main PC's own window
 * (host token), refuses while the books are busy, and makes a safety copy of the books first; if that copy fails nothing is opened.
 */
let updatePopupDismissed = false; // Fix 196: "Later" hides the popup until the program is started again (memory only)
export function resetUpdatePopupForTest() { updatePopupDismissed = false; }

export async function handleUpdateRoute(req, res, { method, updater, authorize, hostTrusted, busy, safetyCopy, openSetup, popupOn }) {
  if (method !== "POST") return false;
  const gate = await authorize(req, "update.manage");
  if (!gate.ok) return sendJson(res, gate.status || 401, { ok: false, error: gate.error || "Sign in first." });
  let raw;
  try {
    raw = await readRequestBuffer(req, bodyLimitFor("/__desktop/update"));
  } catch {
    return sendJson(res, 400, { ok: false, error: "That request could not be read." });
  }
  let body;
  try { body = JSON.parse(raw.toString("utf8") || "{}"); } catch { body = {}; }
  const action = String(body && body.action || "status");
  if (action === "status") {
    // popup = the licence admin switched it On, this window is the main PC itself (it can install) and "Later" was not pressed yet
    const state = updater.status();
    const popup = typeof popupOn === "function" && popupOn(state.popupDefault === true) === true && hostTrusted(req) && !updatePopupDismissed;
    return sendJson(res, 200, { ok: true, state, popup });
  }
  if (action === "popup-dismiss") {
    updatePopupDismissed = true;
    return sendJson(res, 200, { ok: true });
  }
  if (action === "check") return sendJson(res, 200, await updater.check());
  if (action === "download") return sendJson(res, 200, updater.download());
  if (action === "install") {
    if (!hostTrusted(req)) return sendJson(res, 403, { ok: false, error: "Install the update on the main PC itself." });
    if (busy()) return sendJson(res, 200, { ok: false, error: "The books are busy (a save, backup or restore is running). Try again in a minute." });
    // Fix 187: every way this can fail answers with a plain reason (an unexpected error used to become a bare HTTP 500 and the card
    // could only say "could not be started").
    try {
      const target = await updater.installTarget();
      if (!target.ok) return sendJson(res, 200, target);
      let copy;
      try { copy = await safetyCopy(); } catch { copy = { copy: { ok: false } }; }
      if (!copy || !copy.copy || copy.copy.ok !== true) return sendJson(res, 200, { ok: false, error: "A safety copy of the books could not be made, so the update was not started. Nothing was changed." });
      const opened = await openSetup(target.file, target.release && target.release.installMode === "silent" ? "silent" : "normal");
      if (opened) return sendJson(res, 200, { ok: false, error: opened });
      return sendJson(res, 200, { ok: true, started: true });
    } catch (err) {
      return sendJson(res, 200, { ok: false, error: `The update could not be started: ${err instanceof Error ? err.message : "unknown error"}. Nothing was changed.` });
    }
  }
  return sendJson(res, 400, { ok: false, error: "Not allowed" });
}

const CLOUD_ACTIONS = {
  status: "cloud.status",
  list: "cloud.list",
  "after-local": "cloud.upload",
  settings: "cloud.settings",
  connect: "cloud.connect",
  disconnect: "cloud.disconnect",
};

/** Google Drive routes. Every action passes the same gate as local backup; restore download is SuperAdmin only. */
export async function handleCloudRoute(req, res, { method, pathname, cloud, dataRoot, savedFolder, authorize, licenceAllows }) {
  // Fix 143: Google Drive backup is a licence module. Refused before anything is read when the licence leaves it out.
  if (typeof licenceAllows === "function" && !licenceAllows()) {
    return sendJson(res, 403, { ok: false, error: "Google Drive backup is not included in this licence. Local backup is unchanged." });
  }
  if (pathname === "/__desktop/cloud" && method === "POST") {
    let raw;
    try {
      raw = await readRequestBuffer(req, bodyLimitFor(pathname));
    } catch (err) {
      const status = err && err.statusCode === 413 ? 413 : 400;
      return sendJson(res, status, { ok: false, error: status === 413 ? "That request was too large. Nothing was changed." : "Cloud backup failed. Local backup is unchanged." });
    }
    let body;
    try { body = JSON.parse(raw.toString("utf8") || "{}"); } catch { body = {}; }
    if (!body || typeof body !== "object" || Array.isArray(body)) body = {};
    const action = String(body.action || "status");
    const gateName = Object.prototype.hasOwnProperty.call(CLOUD_ACTIONS, action) ? CLOUD_ACTIONS[action] : "";
    if (!gateName) return sendJson(res, 400, { ok: false, error: "Not allowed" });
    const gate = await authorize(req, gateName);
    if (!gate.ok) return sendJson(res, gate.status || 401, { ok: false, error: gate.error || "Sign in first." });
    try {
      let result;
      if (action === "connect") result = await cloud.connect();
      else if (action === "disconnect") result = cloud.disconnect();
      else if (action === "settings") result = cloud.saveSettings(body);
      else if (action === "list") result = await cloud.listFiles();
      else if (action === "after-local") {
        const picked = approvedBackupFolder(dataRoot, await savedFolder());
        result = await cloud.afterLocal(body, picked.ok ? [picked.folder] : []);
      } else result = cloud.publicStatus();
      return sendJson(res, 200, result);
    } catch (err) {
      return sendJson(res, 200, { ok: false, error: err instanceof Error ? err.message : "Cloud backup failed. Local backup is unchanged." });
    }
  }
  if (pathname === "/__desktop/cloud-file" && method === "GET") {
    const gate = await authorize(req, "cloud.download");
    if (!gate.ok) return sendJson(res, gate.status || 401, { ok: false, error: gate.error || "Sign in first." });
    try {
      const fileId = String(new URL(req.url || "/", "http://127.0.0.1").searchParams.get("id") || "");
      const saved = await cloud.download(fileId, path.join(String(dataRoot || ""), "Backups"));
      res.statusCode = 200;
      res.setHeader("content-type", "application/octet-stream");
      res.setHeader("cache-control", "no-store");
      fs.createReadStream(saved.path).pipe(res);
      return true;
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : "Could not download that cloud backup." });
    }
  }
  return false;
}
