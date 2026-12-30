import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Application branding for the software vendor.
 * Stored in books/vendor-branding.json, next to but not inside books/pgdata.
 * Company backup, restore, and a new company in the same install do not read or write this file.
 * A program update keeps the books folder, so a saved branding record is not reset.
 * Office PCs use the main PC copy. There is one record per install folder, not per company.
 */

const SUPERADMIN_ACTOR = "superadmin-local";
const SESSION_MS = 12 * 60 * 60 * 1000;
const LOCK_MS = 10 * 60 * 1000;
const FAIL_LIMIT = 5;
const KDF_ITERS = 210000;
const FAIL_DELAY_MS = 450;

// Community Edition: no built-in branding password. The first SuperAdmin sets it.
const BOOTSTRAP = Object.freeze({ i: 210000, s: "", h: "" });

const DEFAULTS = Object.freeze({
  vendor: "sonyrpm",
  email: "info@sjmrsoft.com",
  phone: "",
  website: "",
});

// Fix 191: the support address used before info@sjmrsoft.com. A record that still holds it (never changed by the owner) shows the new one.
const OLD_DEFAULT_EMAIL = ["sjmracc", "gmail.com"].join("@");

const chains = new Map();

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withLock(root, fn) {
  const key = path.resolve(root);
  const prev = chains.get(key) || Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  chains.set(key, next);
  return next;
}

export function brandingPaths(root) {
  const books = path.join(root, "books");
  return {
    books,
    record: path.join(books, "vendor-branding.json"),
    sessions: path.join(books, "vendor-branding-sessions.json"),
    audit: path.join(books, "vendor-branding-audit.jsonl"),
  };
}

export function brandingAttribution(productName, vendor, year = new Date().getFullYear()) {
  const product = String(productName || "SJMR Accounting").replace(/\s+/g, " ").trim() || "SJMR Accounting";
  let who = String(vendor || DEFAULTS.vendor).replace(/\s+/g, " ").trim() || DEFAULTS.vendor;
  who = who.replace(/^(?:©\s*)+/u, "").trim() || DEFAULTS.vendor;
  const yr = Number.isFinite(Number(year)) ? Math.trunc(Number(year)) : new Date().getFullYear();
  return `${product} · © ${yr} ${who}. Licensed under GPL-3.0-only.`;
}

export function validateBrandingFields(input) {
  const vendor = String(input?.vendor ?? "").trim();
  if (!vendor || vendor.length > 80) return "Vendor name is required.";
  if (/[<>]/.test(vendor)) return "Vendor name cannot include HTML.";
  const email = String(input?.email ?? "").trim();
  if (email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "Enter a valid support email.";
  const phone = String(input?.phone ?? "").trim();
  if (phone && (phone.length > 24 || !/^[+0-9 ()-]{6,24}$/.test(phone))) return "Enter a valid phone number, or leave it blank.";
  const website = String(input?.website ?? "").trim();
  if (website) {
    if (website.length > 200) return "Website address is too long.";
    let url;
    try {
      url = new URL(website);
    } catch {
      return "Enter a valid website, or leave it blank.";
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return "Website must start with http:// or https://.";
  }
  return "";
}

function emptyRecord() {
  return {
    version: 1,
    vendor: DEFAULTS.vendor,
    email: DEFAULTS.email,
    phone: DEFAULTS.phone,
    website: DEFAULTS.website,
    password: null,
    bootstrapDisabled: false,
    fails: 0,
    lockedUntil: 0,
    updatedAt: null,
  };
}

function isHash(value) {
  return Boolean(
    value &&
      value.kdf === "pbkdf2-sha256" &&
      Number(value.i) >= 100000 &&
      typeof value.s === "string" &&
      typeof value.h === "string",
  );
}

function normalize(raw) {
  const base = emptyRecord();
  if (!raw || typeof raw !== "object") return base;
  const vendor = String(raw.vendor || "").trim();
  const email = String(raw.email || "").trim();
  return {
    version: 1,
    vendor: vendor || base.vendor,
    email: !email || email.toLowerCase() === OLD_DEFAULT_EMAIL ? base.email : email,
    phone: String(raw.phone || "").trim(),
    website: String(raw.website || "").trim(),
    password: isHash(raw.password) ? { kdf: "pbkdf2-sha256", i: Number(raw.password.i), s: raw.password.s, h: raw.password.h } : null,
    bootstrapDisabled: raw.bootstrapDisabled === true,
    fails: Math.max(0, Number(raw.fails) || 0),
    lockedUntil: Math.max(0, Number(raw.lockedUntil) || 0),
    updatedAt: raw.updatedAt ? String(raw.updatedAt) : null,
  };
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

function loadRecord(root) {
  return normalize(readJson(brandingPaths(root).record, null));
}

function saveRecord(root, record) {
  const next = normalize(record);
  writeJson(brandingPaths(root).record, next);
  return next;
}

function loadSessions(root) {
  const raw = readJson(brandingPaths(root).sessions, {});
  return raw && typeof raw === "object" ? raw : {};
}

function saveSessions(root, sessions) {
  writeJson(brandingPaths(root).sessions, sessions);
}

function audit(root, actor, action, outcome) {
  try {
    const file = brandingPaths(root).audit;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line = JSON.stringify({
      at: new Date().toISOString(),
      actor: String(actor || ""),
      action,
      outcome,
    });
    fs.appendFileSync(file, `${line}\n`);
  } catch {
    /* audit must not block accounting */
  }
}

function readVersion(root) {
  const files = [path.join(root, "static", "sjmr-desktop.json"), path.join(root, "sjmr-desktop.json")];
  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      const version = String(parsed?.version || "").trim();
      if (version) return version;
    } catch {
      /* try the next location */
    }
  }
  return null;
}

export function publicBranding(record, extras = {}) {
  const row = normalize(record);
  const version = extras.version === undefined ? null : extras.version;
  return {
    ok: true,
    vendor: row.vendor,
    email: row.email,
    phone: row.phone,
    website: row.website,
    mustRotate: !row.bootstrapDisabled || !row.password,
    version: version || null,
    attribution: brandingAttribution(extras.productName || "SJMR Accounting", row.vendor, extras.year),
  };
}

function verifyPbkdf(password, iterations, saltB64, hashB64) {
  let salt;
  let expected;
  try {
    salt = Buffer.from(String(saltB64 || ""), "base64");
    expected = Buffer.from(String(hashB64 || ""), "base64");
  } catch {
    return false;
  }
  const rounds = Number(iterations);
  if (!Number.isFinite(rounds) || rounds < 100000 || salt.length < 8 || expected.length < 16) return false;
  let actual;
  try {
    actual = crypto.pbkdf2Sync(String(password ?? ""), salt, rounds, expected.length, "sha256");
  } catch {
    return false;
  }
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function verifyBootstrap(password) {
  return verifyPbkdf(password, BOOTSTRAP.i, BOOTSTRAP.s, BOOTSTRAP.h);
}

function verifyStored(password, stored) {
  if (!isHash(stored)) return false;
  return verifyPbkdf(password, stored.i, stored.s, stored.h);
}

export function hashBrandingPassword(password) {
  let salt;
  try {
    salt = crypto.randomBytes(16);
  } catch {
    throw new Error("Could not save branding.");
  }
  if (!salt || salt.length !== 16) throw new Error("Could not save branding.");
  const hash = crypto.pbkdf2Sync(String(password ?? ""), salt, KDF_ITERS, 32, "sha256");
  return { kdf: "pbkdf2-sha256", i: KDF_ITERS, s: salt.toString("base64"), h: hash.toString("base64") };
}

function verifyCurrent(record, password) {
  if (record.bootstrapDisabled) return verifyStored(password, record.password);
  return verifyBootstrap(password);
}

function locked(record) {
  return Number(record.lockedUntil) > Date.now();
}

function noteFail(root, record) {
  const fails = (locked(record) ? record.fails : Number(record.fails) || 0) + 1;
  const next = {
    ...record,
    fails,
    lockedUntil: fails >= FAIL_LIMIT ? Date.now() + LOCK_MS : 0,
  };
  saveRecord(root, next);
  return next;
}

function noteOk(root, record) {
  if (!record.fails && !record.lockedUntil) return record;
  return saveRecord(root, { ...record, fails: 0, lockedUntil: 0 });
}

function sessionOk(root, sessionId) {
  const id = String(sessionId || "");
  if (!id) return null;
  const sessions = loadSessions(root);
  const row = sessions[id];
  if (!row || row.role !== "SUPERADMIN" || row.userId !== SUPERADMIN_ACTOR) return null;
  const seen = Date.parse(row.lastSeen || row.createdAt || "");
  if (!Number.isFinite(seen) || Date.now() - seen > SESSION_MS) {
    delete sessions[id];
    saveSessions(root, sessions);
    return null;
  }
  row.lastSeen = new Date().toISOString();
  sessions[id] = row;
  saveSessions(root, sessions);
  return row;
}

function assertPasswordPair(current, next, confirm, record) {
  const fresh = String(next ?? "");
  if (fresh.length < 8 || fresh.length > 128) return "Choose a branding password of at least 8 characters.";
  if (fresh !== String(confirm ?? "")) return "New branding password and confirmation do not match.";
  if (verifyBootstrap(fresh) || verifyCurrent(record, fresh) || fresh === String(current ?? "")) {
    return "Choose a different branding password.";
  }
  return "";
}

export async function handleBrandingHttp({ root, dataRoot = root, method, pathname, body, loopback, strictLoopback }) {
  const verb = String(method || "GET").toUpperCase();
  const input = body && typeof body === "object" ? body : {};
  if (pathname === "/__desktop/branding-session") {
    if (verb !== "POST") return { status: 405, body: { ok: false, error: "Not allowed." } };
    return withLock(dataRoot, async () => openSession(dataRoot, input, { loopback, strictLoopback }));
  }
  if (pathname !== "/__desktop/branding") return { status: 404, body: { ok: false, error: "Not allowed." } };
  if (verb === "GET" || verb === "HEAD") {
    const record = loadRecord(dataRoot);
    return { status: 200, body: publicBranding(record, { version: readVersion(root) }) };
  }
  if (verb !== "POST") return { status: 405, body: { ok: false, error: "Not allowed." } };
  return withLock(dataRoot, async () => mutate(dataRoot, input, { loopback, strictLoopback }, root));
}

function openSession(root, body, ctx) {
  if (ctx.strictLoopback && !ctx.loopback) {
    audit(root, "", "BRANDING_SESSION", "denied");
    return { status: 403, body: { ok: false, error: "Not allowed." } };
  }
  if (String(body.userId || "") !== SUPERADMIN_ACTOR) {
    audit(root, String(body.userId || ""), "BRANDING_SESSION", "denied");
    return { status: 403, body: { ok: false, error: "Not allowed." } };
  }
  const sessions = loadSessions(root);
  const now = new Date().toISOString();
  for (const [id, row] of Object.entries(sessions)) {
    const seen = Date.parse(row?.lastSeen || row?.createdAt || "");
    if (!Number.isFinite(seen) || Date.now() - seen > SESSION_MS) delete sessions[id];
  }
  let id;
  try {
    id = crypto.randomUUID();
  } catch {
    return { status: 500, body: { ok: false, error: "Could not save branding." } };
  }
  sessions[id] = { userId: SUPERADMIN_ACTOR, role: "SUPERADMIN", createdAt: now, lastSeen: now };
  saveSessions(root, sessions);
  audit(root, SUPERADMIN_ACTOR, "BRANDING_SESSION", "ok");
  return { status: 200, body: { ok: true, sessionId: id } };
}

async function mutate(root, body, ctx, programRoot = root) {
  const action = String(body.action || "");
  const session = sessionOk(root, body.sessionId);
  if (!session) {
    audit(root, "", action || "BRANDING", "denied");
    return { status: 403, body: { ok: false, error: "Not allowed." } };
  }
  if (action === "recover") {
    if (ctx.strictLoopback && !ctx.loopback) {
      audit(root, session.userId, "BRANDING_RECOVER", "denied");
      return { status: 403, body: { ok: false, error: "Not allowed." } };
    }
    const record = loadRecord(root);
    if (!record.bootstrapDisabled || !record.password) {
      return { status: 400, body: { ok: false, error: "Set a branding password before using recovery." } };
    }
    const problem = assertPasswordPair("", body.nextPassword, body.nextPassword2, record);
    if (problem) return { status: 400, body: { ok: false, error: problem } };
    let password;
    try {
      password = hashBrandingPassword(body.nextPassword);
    } catch (err) {
      return { status: 500, body: { ok: false, error: err instanceof Error ? err.message : "Could not save branding." } };
    }
    saveRecord(root, { ...record, password, bootstrapDisabled: true, fails: 0, lockedUntil: 0, updatedAt: new Date().toISOString() });
    audit(root, session.userId, "BRANDING_RECOVER", "ok");
    return { status: 200, body: { ...publicBranding(loadRecord(root), { version: readVersion(programRoot) }), ok: true } };
  }
  if (action !== "save" && action !== "rotate") {
    return { status: 400, body: { ok: false, error: "Not allowed." } };
  }
  let record = loadRecord(root);
  if (locked(record)) {
    await delay(FAIL_DELAY_MS);
    audit(root, session.userId, "BRANDING_LOCKOUT", "denied");
    return { status: 429, body: { ok: false, error: "Too many attempts. Try again later." } };
  }
  const current = String(body.password ?? "");
  if (!verifyCurrent(record, current)) {
    await delay(FAIL_DELAY_MS);
    record = noteFail(root, record);
    audit(root, session.userId, record.lockedUntil ? "BRANDING_LOCKOUT" : "BRANDING_FAIL", "denied");
    if (record.lockedUntil) return { status: 429, body: { ok: false, error: "Too many attempts. Try again later." } };
    return { status: 403, body: { ok: false, error: "Branding password was not accepted." } };
  }
  if (action === "rotate" || !record.bootstrapDisabled || !record.password) {
    if (action === "save" && (!record.bootstrapDisabled || !record.password)) {
      return { status: 400, body: { ok: false, error: "Choose a branding password before changing vendor details." } };
    }
    const problem = assertPasswordPair(current, body.nextPassword, body.nextPassword2, record);
    if (problem) return { status: 400, body: { ok: false, error: problem } };
    let password;
    try {
      password = hashBrandingPassword(body.nextPassword);
    } catch (err) {
      return { status: 500, body: { ok: false, error: err instanceof Error ? err.message : "Could not save branding." } };
    }
    record = saveRecord(root, {
      ...record,
      password,
      bootstrapDisabled: true,
      fails: 0,
      lockedUntil: 0,
      updatedAt: new Date().toISOString(),
    });
    audit(root, session.userId, "BRANDING_ROTATE", "ok");
    if (action === "rotate") {
      return { status: 200, body: { ...publicBranding(record, { version: readVersion(programRoot) }), ok: true } };
    }
  }
  const fields = {
    vendor: body.vendor,
    email: body.email,
    phone: body.phone,
    website: body.website,
  };
  const invalid = validateBrandingFields(fields);
  if (invalid) return { status: 400, body: { ok: false, error: invalid } };
  record = noteOk(root, record);
  record = saveRecord(root, {
    ...record,
    vendor: String(fields.vendor).trim(),
    email: String(fields.email).trim(),
    phone: String(fields.phone || "").trim(),
    website: String(fields.website || "").trim(),
    updatedAt: new Date().toISOString(),
  });
  audit(root, session.userId, "BRANDING_SAVE", "ok");
  return { status: 200, body: { ...publicBranding(record, { version: readVersion(programRoot) }), ok: true } };
}
