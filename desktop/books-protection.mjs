// Books protection (Fix 110): three switches kept in books/protection.json, all ON by default.
//   lock   - Windows account lock on the books folder (books-lock.mjs applies it)
//   copies - automatic safety copies of the open company, verified, newest N kept
//   guard  - if books that existed are gone, the program stops instead of starting empty books
// Plain file work only (no database), so the program can read the switches before the books open.
import fs from "node:fs";
import path from "node:path";

export const PROTECTION_DEFAULTS = Object.freeze({
  lock: true,
  copies: true,
  guard: true,
  verifyNative: false,
  copyEveryHours: 6,
  // Safety copies kept: 4 = one day at the default copy every 6 hours (Owner, 2026-10-31; was 14). Admin can set 1-100.
  copyKeep: 4,
  // true once an Administrator saved their own copyKeep (then a later default change never overrides it)
  copyKeepByUser: false,
  copyFolder: "",
  flushOff: false,
  booksInThread: false,
});

export const SAFETY_EXT = ".sjmr.safe";
const MARKER_FILE = "books-marker.json";
const MISSING_FILE = "books-missing.json";
const ACTION_FILE = "books-guard-action.json";
const ACTION_MAX_AGE_MS = 10 * 60 * 1000;

export function protectionFile(root) {
  return path.join(root, "books", "protection.json");
}

export function markerFile(root) {
  return path.join(root, MARKER_FILE);
}

/** The copyKeep default before 2026-10-31. */
export const LEGACY_COPY_KEEP = 14;

function clampInt(value, min, max, fallback) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function cleanConfig(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const flag = (value, fallback) => (typeof value === "boolean" ? value : fallback);
  const folder = typeof src.copyFolder === "string" ? src.copyFolder.trim() : "";
  return {
    lock: flag(src.lock, PROTECTION_DEFAULTS.lock),
    copies: flag(src.copies, PROTECTION_DEFAULTS.copies),
    guard: flag(src.guard, PROTECTION_DEFAULTS.guard),
    verifyNative: src.verifyNative === true,
    copyEveryHours: clampInt(src.copyEveryHours, 1, 168, PROTECTION_DEFAULTS.copyEveryHours),
    // An old default (14) that nobody chose is replaced by the new default; a value an Administrator saved is kept.
    copyKeep: src.copyKeepByUser !== true && Number(src.copyKeep) === LEGACY_COPY_KEEP ? PROTECTION_DEFAULTS.copyKeep : clampInt(src.copyKeep, 1, 100, PROTECTION_DEFAULTS.copyKeep),
    copyKeepByUser: src.copyKeepByUser === true,
    copyFolder: folder && path.isAbsolute(folder) ? folder : "",
    flushOff: flag(src.flushOff, PROTECTION_DEFAULTS.flushOff),
    booksInThread: flag(src.booksInThread, PROTECTION_DEFAULTS.booksInThread),
  };
}

function cleanState(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const text = (value) => (typeof value === "string" ? value.slice(0, 400) : "");
  const last = {};
  if (src.copyLast && typeof src.copyLast === "object") {
    for (const [id, at] of Object.entries(src.copyLast)) {
      if (typeof at === "string" && Number.isFinite(Date.parse(at))) last[String(id).slice(0, 80)] = at;
    }
  }
  return {
    lockDir: text(src.lockDir),
    lockUser: text(src.lockUser),
    lockAt: text(src.lockAt),
    lockError: text(src.lockError),
    copyLast: last,
    copyLastOk: typeof src.copyLastOk === "boolean" ? src.copyLastOk : null,
    copyLastError: text(src.copyLastError),
    copyLastFile: text(src.copyLastFile),
    copyLastAt: text(src.copyLastAt),
  };
}

/** Reads the switches. A missing or damaged file gives the defaults (all ON). */
export function readProtection(root) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(protectionFile(root), "utf8"));
  } catch {
    raw = null;
  }
  return { config: cleanConfig(raw && raw.config), state: cleanState(raw && raw.state) };
}

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** Saves switches and/or status. Never creates the books folder: if it is gone the write is skipped. */
export function writeProtection(root, { config, state } = {}) {
  const dir = path.join(root, "books");
  if (!fs.existsSync(dir)) return false;
  const now = readProtection(root);
  const next = {
    config: config ? cleanConfig({ ...now.config, ...config }) : now.config,
    state: state ? cleanState({ ...now.state, ...state }) : now.state,
  };
  try {
    writeAtomic(protectionFile(root), JSON.stringify(next, null, 2));
    return true;
  } catch {
    return false;
  }
}

/* ---------- safety copy folder and files ---------- */

export function safetyFolder(root, config) {
  const own = config && config.copyFolder ? String(config.copyFolder) : "";
  return own || path.join(root, "safety-copies");
}

function safeId(id) {
  return String(id || "main").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60) || "main";
}

export function safetyCopyName(companyId, when = new Date()) {
  const stamp = when.toISOString().slice(0, 19).replace(/:/g, "-");
  return `books-${safeId(companyId)}-${stamp}Z${SAFETY_EXT}`;
}

/** Newest first. Only complete files (no .part) of this company, or of every company when none is named. */
export function listSafetyCopies(folder, companyId) {
  let names;
  try {
    names = fs.readdirSync(folder);
  } catch {
    return [];
  }
  const prefix = companyId ? `books-${safeId(companyId)}-` : "books-";
  const rows = [];
  for (const name of names) {
    if (!name.startsWith(prefix) || !(name.endsWith(SAFETY_EXT) || name.endsWith(".tar.gz"))) continue;
    const file = path.join(folder, name);
    try {
      const st = fs.statSync(file);
      if (!st.isFile()) continue;
      rows.push({ name, file, size: st.size, at: st.mtime.toISOString() });
    } catch {
      /* removed while listing */
    }
  }
  rows.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  return rows;
}

/** Removes copies beyond `keep` (oldest first) and leftover .part files. Returns the names removed. */
export function pruneSafetyCopies(folder, companyId, keep) {
  const removed = [];
  const rows = listSafetyCopies(folder, companyId);
  for (const row of rows.slice(Math.max(1, keep))) {
    try {
      fs.rmSync(row.file, { force: true });
      removed.push(row.name);
    } catch {
      /* stays until next time */
    }
  }
  try {
    const prefix = `books-${safeId(companyId)}-`;
    for (const name of fs.readdirSync(folder)) {
      if (name.startsWith(prefix) && name.endsWith(".part")) fs.rmSync(path.join(folder, name), { force: true });
    }
  } catch {
    /* folder not readable */
  }
  return removed;
}

/** True when a new copy is due: nothing recorded yet, or the last one is older than the interval. */
export function copyDue(config, state, companyId, now = Date.now()) {
  if (!config.copies) return false;
  const last = Date.parse((state.copyLast || {})[safeId(companyId)] || "");
  if (!Number.isFinite(last)) return true;
  return now - last >= config.copyEveryHours * 3600 * 1000;
}

export function noteCopyResult(root, companyId, result, now = new Date()) {
  const cur = readProtection(root).state;
  const copyLast = { ...cur.copyLast };
  if (result.ok) copyLast[safeId(companyId)] = now.toISOString();
  return writeProtection(root, {
    state: {
      copyLast,
      copyLastOk: Boolean(result.ok),
      copyLastError: result.ok ? "" : String(result.error || "The safety copy failed."),
      copyLastFile: result.ok ? String(result.name || "") : cur.copyLastFile,
      copyLastAt: now.toISOString(),
    },
  });
}

/* ---------- missing-books guard ---------- */

export class BooksMissingError extends Error {
  constructor(problem) {
    super(problem.message);
    this.code = "BOOKS_MISSING";
    this.problem = problem;
  }
}

function pathKey(p) {
  const full = path.resolve(String(p || ""));
  return process.platform === "win32" ? full.toLowerCase() : full;
}

function readMarker(root) {
  try {
    const raw = JSON.parse(fs.readFileSync(markerFile(root), "utf8"));
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.paths)) return null;
    return { root: String(raw.root || ""), paths: raw.paths.map(String), at: String(raw.at || "") };
  } catch {
    return null;
  }
}

/** Remembers that books were really open at this path. Stored next to (not inside) the books folder. */
export function recordBooksMarker(root, pgdata) {
  const key = pathKey(pgdata);
  const marker = readMarker(root);
  if (marker && pathKey(marker.root) === pathKey(root) && marker.paths.some((p) => pathKey(p) === key)) return false;
  const keep = marker && pathKey(marker.root) === pathKey(root) ? marker.paths : [];
  const next = { version: 1, root: path.resolve(root), paths: [...keep, path.resolve(pgdata)], at: new Date().toISOString() };
  try {
    fs.mkdirSync(root, { recursive: true });
    writeAtomic(markerFile(root), JSON.stringify(next, null, 2));
    return true;
  } catch {
    return false;
  }
}

/** A company was deleted on purpose: its books path is no longer expected. */
export function forgetBooksMarker(root, pgdata) {
  const marker = readMarker(root);
  if (!marker) return false;
  const key = pathKey(pgdata);
  const paths = marker.paths.filter((p) => pathKey(p) !== key);
  if (paths.length === marker.paths.length) return false;
  try {
    writeAtomic(markerFile(root), JSON.stringify({ ...marker, paths }, null, 2));
    return true;
  } catch {
    return false;
  }
}

/**
 * null = fine. Otherwise books that this PC opened before are gone or empty at `pgdata`.
 * `looksUsed(dir)` is books-server's own check (PG_VERSION or real size).
 */
export function booksMissingProblem(root, pgdata, looksUsed, companyId) {
  const { config } = readProtection(root);
  if (!config.guard) return null;
  const marker = readMarker(root);
  if (!marker || pathKey(marker.root) !== pathKey(root)) return null;
  const key = pathKey(pgdata);
  if (!marker.paths.some((p) => pathKey(p) === key)) return null;
  if (looksUsed(pgdata)) return null;
  const copies = listSafetyCopies(safetyFolder(root, config), companyId);
  const copy = copies[0] || null;
  const lines = [
    "Your books are missing.",
    "",
    "SJMR Accounting opened books here before:",
    path.resolve(pgdata),
    "",
    "That folder is gone or empty. The program did NOT start new empty books, so nothing was created or overwritten.",
    "",
  ];
  if (copy) lines.push(`Latest safety copy: ${copy.name} (${copy.at.slice(0, 16).replace("T", " ")} UTC).`, "");
  lines.push(
    "If the books are on another drive, connect it and open SJMR Accounting again.",
    "If you removed the books on purpose, choose Start new empty books.",
  );
  return {
    message: lines.join("\n"),
    pgdata: path.resolve(pgdata),
    copyFile: copy ? copy.file : "",
    copyName: copy ? copy.name : "",
    markerFile: markerFile(root),
  };
}

export function writeMissingNotice(root, problem) {
  try {
    fs.mkdirSync(root, { recursive: true });
    writeAtomic(path.join(root, MISSING_FILE), JSON.stringify({ ...problem, at: new Date().toISOString() }, null, 2));
  } catch {
    /* the message is also printed to the startup log */
  }
}

export function readMissingNotice(root, maxAgeMs = 5 * 60 * 1000) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, MISSING_FILE), "utf8"));
    if (!raw || typeof raw.message !== "string") return null;
    if (Date.now() - Date.parse(raw.at || "") > maxAgeMs) return null;
    return raw;
  } catch {
    return null;
  }
}

export function clearMissingNotice(root) {
  try {
    fs.rmSync(path.join(root, MISSING_FILE), { force: true });
  } catch {
    /* already gone */
  }
}

/** The person chose what to do after the stop message. Read once by the next start. */
export function writeGuardAction(root, action, file = "") {
  if (action !== "empty" && action !== "restore" && action !== "repair") return false;
  try {
    writeAtomic(path.join(root, ACTION_FILE), JSON.stringify({ action, file: String(file || ""), at: new Date().toISOString() }));
    return true;
  } catch {
    return false;
  }
}

export function takeGuardAction(root) {
  const file = path.join(root, ACTION_FILE);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* ignore */
  }
  if (!raw || (raw.action !== "empty" && raw.action !== "restore" && raw.action !== "repair")) return null;
  if (Date.now() - Date.parse(raw.at || "") > ACTION_MAX_AGE_MS) return null;
  return { action: raw.action, file: String(raw.file || "") };
}

/** Start new empty books on purpose: the marker is removed, the next open records a fresh one. */
export function dropBooksMarker(root) {
  try {
    fs.rmSync(markerFile(root), { force: true });
    return true;
  } catch {
    return false;
  }
}

/** Only a file inside the safety folder with the safety name pattern may be restored. */
export function restorableCopy(root, file) {
  const { config } = readProtection(root);
  const folder = path.resolve(safetyFolder(root, config));
  const full = path.resolve(String(file || ""));
  if (path.dirname(full) !== folder) return "";
  const name = path.basename(full);
  if (!/^books-[A-Za-z0-9_-]+-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.(?:tar\.gz|sjmr\.safe)$/.test(name)) return "";
  return fs.existsSync(full) ? full : "";
}
