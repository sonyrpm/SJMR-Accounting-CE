import { gcm } from "@noble/ciphers/aes.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { pbkdf2Async } from "@noble/hashes/pbkdf2.js";

const APP = "sjmr-encrypted-backup";
const KEY_ID = "sjmr-ce-portable-1";
/** CE Fix 16: files locked with the company's own backup password. */
const OWN_KEY_ID = "sjmr-ce-own-1";
const text = new TextEncoder();
// This key is NOT a secret: it stands here in open source. It lets any SJMR Community copy open a backup without a password, and it
// shows when a file was damaged or changed. It does not keep a stranger who has the file from reading it. Only the company's own backup
// password does that (version 3 files below). Keep this version readable permanently: reinstall/new-PC restores need it.
const material = sha256(text.encode("sjmr-ce-open:a9d0280b62b2781535b1215aee87f222d5d4fad2842747ad"));
/** Rounds for the own backup password; a file may not ask for more than the upper limit (a made-up file must not hang the program). */
export const OWN_PASSWORD_ROUNDS = 600_000;
export const OWN_PASSWORD_MIN = 10;

/** @param {Uint8Array} bytes */
function b64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(out);
}
/**
 * Fix 872: a backup is built in short pieces with a turn for everybody else in between, so the main PC keeps answering and the window keeps
 * moving while a large company is saved. The text is exactly the text JSON.stringify makes.
 */
const STEP_MS = 8;
const turn = () => new Promise((resolve) => {
  if (typeof setImmediate === "function") { setImmediate(resolve); return; }
  // a hidden window slows timers down to one a second, messages are not slowed down
  const channel = new MessageChannel();
  channel.port1.onmessage = () => { channel.port1.close(); resolve(undefined); };
  channel.port2.postMessage(0);
});
const stepper = () => { let last = Date.now(); return async () => { if (Date.now() - last >= STEP_MS) { await turn(); last = Date.now(); } }; };
const ROWS = 200;

/** @param {unknown} value */
const isPlain = (value) => Boolean(value) && Object.getPrototypeOf(value) === Object.prototype && typeof (/** @type {any} */ (value)).toJSON !== "function";

/** JSON.stringify(file) in pieces: the lists inside `tables` are cut into rows. @param {Record<string, any>} file @param {(piece: string) => void} write */
async function jsonInPieces(file, write) {
  if (!isPlain(file) || !isPlain(file.tables)) { write(JSON.stringify(file)); return; }
  const rest = stepper();
  let first = true;
  write("{");
  for (const [name, value] of Object.entries(file)) {
    if (name !== "tables") {
      const piece = JSON.stringify(value);
      if (piece === undefined) continue;
      write(`${first ? "" : ","}${JSON.stringify(name)}:${piece}`);
      first = false;
      continue;
    }
    write(`${first ? "" : ","}"tables":{`);
    first = false;
    let firstTable = true;
    for (const [table, rows] of Object.entries(value)) {
      const whole = Array.isArray(rows) ? "" : JSON.stringify(rows);
      if (whole === undefined) continue;
      write(`${firstTable ? "" : ","}${JSON.stringify(table)}:${Array.isArray(rows) ? "[" : whole}`);
      firstTable = false;
      if (!Array.isArray(rows)) continue;
      for (let i = 0; i < rows.length; i += ROWS) {
        write(`${i ? "," : ""}${JSON.stringify(rows.slice(i, i + ROWS)).slice(1, -1)}`);
        await rest();
      }
      write("]");
    }
    write("}");
  }
  write("}");
}

/** Base64 of a large file, in pieces. @param {Uint8Array} bytes */
async function b64InPieces(bytes) {
  const rest = stepper();
  const size = 3 * 64 * 1024; // whole groups of 3 bytes, so the pieces join up
  const nodeBuffer = /** @type {any} */ (globalThis).Buffer;
  let out = "";
  for (let i = 0; i < bytes.length; i += size) {
    const part = bytes.subarray(i, i + size);
    out += nodeBuffer ? nodeBuffer.from(part.buffer, part.byteOffset, part.length).toString("base64") : b64(part);
    await rest();
  }
  return out;
}

/** @param {unknown} value */
function unb64(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4) throw new Error("Invalid backup encoding.");
  return Uint8Array.from(atob(value), c => c.charCodeAt(0));
}
/** @param {string} raw */
export function backupIsEncrypted(raw) {
  try { return JSON.parse(raw)?.app === APP; } catch { return false; }
}
/** Version 3 files (own backup password) and the old version 1 files need a password. @param {string} raw */
export function backupRequiresPassword(raw) {
  try { const p = JSON.parse(raw); return p?.app === APP && (p.v === 1 || p.v === 3); } catch { return false; }
}
/** @param {Record<string, any>} file */
export function backupEncryptionEnabled(file) {
  return file?.tables?.settings?.find((/** @type {Record<string, any>} */ row) => row.id === "company")?.backup_encryption_enabled !== false;
}
/** @param {Record<string, any>} p */
function aad(p) { return text.encode(JSON.stringify([p.v, p.app, p.enc, p.keyId, p.createdAt, ...(p.v === 3 ? [p.pw.salt, p.pw.rounds] : [])])); }
/** @param {Uint8Array} salt */
function keyFor(salt) { return hkdf(sha256, material, salt, text.encode(KEY_ID), 32); }

/** @param {string} password @param {Uint8Array} salt @param {number} rounds @returns {Promise<Uint8Array>} */
async function passwordKey(password, salt, rounds) {
  const secret = text.encode(password.normalize("NFC"));
  if (!crypto.subtle) return pbkdf2Async(sha256, secret, salt, { c: rounds, dkLen: 32 }); // a phone or PC over plain http has no built-in crypto
  const base = await crypto.subtle.importKey("raw", secret, "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new Uint8Array(salt), iterations: rounds }, base, 256));
}
/** @param {unknown} salt @param {unknown} rounds */
function passwordParts(salt, rounds) {
  const bytes = unb64(salt);
  if (bytes.length !== 16 || !Number.isInteger(rounds) || Number(rounds) < 100_000 || Number(rounds) > 5_000_000) throw new Error("Invalid backup password details.");
  return bytes;
}
/**
 * CE Fix 16: what the company's settings keep for its own backup password: the key made from it, never the password. With it every
 * backup (also the automatic one) is locked without asking. It is inside the books, so it is also inside each locked backup.
 * @param {string} password
 */
export async function makeOwnBackupKey(password) {
  const chosen = String(password || "");
  if (chosen.trim().length < OWN_PASSWORD_MIN) throw new Error(`Use at least ${OWN_PASSWORD_MIN} characters for the backup password.`);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return JSON.stringify({ salt: b64(salt), rounds: OWN_PASSWORD_ROUNDS, key: b64(await passwordKey(chosen, salt, OWN_PASSWORD_ROUNDS)) });
}
/** The own key saved in the settings of these books, or null. A damaged one stops the backup: it is never saved open instead. @param {Record<string, any>} file */
function ownKeyOf(file) {
  const rows = file?.tables?.settings;
  const saved = Array.isArray(rows) ? rows.find((/** @type {Record<string, any>} */ row) => row?.id === "company")?.backup_own_key : "";
  if (!saved) return null;
  try {
    const p = JSON.parse(String(saved));
    const key = unb64(p.key);
    passwordParts(p.salt, p.rounds);
    if (key.length !== 32) throw new Error("length");
    return { pw: { salt: p.salt, rounds: p.rounds }, key };
  } catch {
    throw new Error("The backup password of this company is damaged. Set it again in Settings, Backup. No backup was made.");
  }
}

/** No plaintext fallback: if encryption fails, the backup operation fails.
 * @param {Record<string, any>} file
 */
export async function encodeBooksBackup(file) {
  const own = ownKeyOf(file);
  if (!own && !backupEncryptionEnabled(file)) {
    let plain = "";
    await jsonInPieces(file, (piece) => { plain += piece; });
    return plain;
  }
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const packed = { v: own ? 3 : 2, app: APP, enc: "AES-GCM", keyId: own ? OWN_KEY_ID : KEY_ID, ...(own ? { pw: own.pw } : {}), createdAt: new Date().toISOString(), salt: b64(salt), iv: b64(iv), data: "" };
  const key = own ? hkdf(sha256, own.key, salt, text.encode(OWN_KEY_ID), 32) : keyFor(salt);
  own?.key.fill(0);
  try {
    /** @type {Uint8Array[]} */
    const parts = [];
    let length = 0;
    await jsonInPieces(file, (piece) => { const part = text.encode(piece); parts.push(part); length += part.length; });
    const bytes = new Uint8Array(length);
    let at = 0;
    for (const part of parts) { bytes.set(part, at); at += part.length; }
    parts.length = 0;
    const head = JSON.stringify(packed); // ends with "data":""}
    const data = await b64InPieces(crypto.subtle
      ? new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(packed) }, await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]), bytes))
      : gcm(key, iv, aad(packed)).encrypt(bytes));
    return `${head.slice(0, -2)}${data}"}`; // base64 needs no escaping
  } finally { key.fill(0); }
}

/** Backups of this edition (with or without the own password), old password backups and plain backups.
 * Decrypt/authenticate completely before callers parse or change any books.
 * @param {string} raw
 * @param {string} [password]
 * @param {Record<string, any>} [books] the open books: their own saved key opens their own backup without asking (year-end check)
 */
export async function decryptBooksJson(raw, password = "", books) {
  let p;
  try { p = JSON.parse(raw); } catch { throw new Error("Backup file is not valid."); }
  if (p?.app !== APP) return raw;
  if (p.enc !== "AES-GCM" || ![1, 2, 3].includes(p.v)) throw new Error("Unsupported backup format. Update SJMR before restoring this backup.");
  if (p.v === 2 && p.keyId === "sjmr-portable-1") throw new Error("This backup was made with another edition of SJMR Accounting, or with an early test build of the Community edition. The Community edition cannot open it.");
  if (p.keyId && p.keyId !== (p.v === 3 ? OWN_KEY_ID : KEY_ID)) throw new Error("Unsupported backup key version. Update SJMR before restoring this backup.");
  if (p.v === 1 && !password.trim()) throw new Error("This older backup needs its original backup password.");
  const own = p.v === 3 && books ? ownKeyOf(books) : null;
  const known = own && own.pw.salt === p.pw?.salt && own.pw.rounds === p.pw?.rounds ? own.key : null;
  if (p.v === 3 && !known && !password) throw new Error("This backup is locked. Enter its backup password.");
  let key;
  try {
    const salt = unb64(p.salt), iv = unb64(p.iv), data = unb64(p.data);
    if (iv.length !== 12 || salt.length !== (p.v === 1 ? 16 : 32) || data.length < 16) throw new Error("Invalid backup envelope.");
    if (p.v === 3) {
      const master = known || await passwordKey(password, passwordParts(p.pw?.salt, p.pw?.rounds), p.pw.rounds);
      key = hkdf(sha256, master, salt, text.encode(OWN_KEY_ID), 32);
      master.fill(0);
    } else key = p.v === 1
      ? await pbkdf2Async(sha256, text.encode(password), salt, { c: 120000, dkLen: 32 })
      : keyFor(salt);
    const additionalData = p.v === 1 ? undefined : aad(p);
    const plain = crypto.subtle
      ? new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData }, await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]), data))
      : gcm(key, iv, additionalData).decrypt(data);
    return new TextDecoder("utf-8", { fatal: true }).decode(plain);
  } catch {
    throw new Error(p.v === 3 ? "Wrong backup password, or the backup is damaged. Nothing was restored." : p.v === 1 ? "Wrong restore password or backup is damaged." : "Backup is damaged or has been changed. Nothing was restored.");
  } finally { key?.fill(0); }
}

/** Legacy encoder retained for compatibility checks; new backups use encodeBooksBackup.
 * @param {string} plain
 * @param {string} password
 */
export async function encryptBooksJson(plain, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await pbkdf2Async(sha256, text.encode(password), salt, { c: 120000, dkLen: 32 });
  try {
    return JSON.stringify({ v: 1, app: APP, enc: "AES-GCM", createdAt: new Date().toISOString(), salt: b64(salt), iv: b64(iv), data: b64(gcm(key, iv).encrypt(text.encode(plain))) });
  } finally { key.fill(0); }
}

/**
 * Fix 700: the parts of a v2 envelope, for the safety copy file writer and reader (desktop/safety-copy-file.mjs), which make and read
 * exactly the files encodeSafetyBackup / decodeSafetyBackup do, in pieces. Without `head`: a new head (salt, iv, time, made the same way
 * as encodeBooksBackup). With the head of an existing file (its envelope without `data`): its parts, or null when it is not a v2 envelope.
 * @param {Record<string, any>} [head]
 */
export function safetyEnvelope(head) {
  if (head === undefined) {
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const made = { v: 2, app: APP, enc: "AES-GCM", keyId: KEY_ID, createdAt: new Date().toISOString(), salt: b64(salt), iv: b64(iv) };
    return { head: made, iv, aad: aad(made), key: () => keyFor(salt) };
  }
  if (!head || head.app !== APP || head.v !== 2 || head.enc !== "AES-GCM" || head.keyId !== KEY_ID) return null;
  let salt, iv;
  try { salt = unb64(head.salt); iv = unb64(head.iv); } catch { return null; }
  if (salt.length !== 32 || iv.length !== 12) return null;
  return { head, iv, aad: aad(head), key: () => keyFor(salt) };
}

/** @param {Uint8Array} bytes @param {boolean} enabled */
export async function encodeSafetyBackup(bytes, enabled) {
  if (!enabled) return bytes;
  return text.encode(await encodeBooksBackup({ kind: "sjmr-safety-copy", archive: b64(bytes) }));
}

/** Old gzip safety copies remain readable. @param {Uint8Array} bytes */
export async function decodeSafetyBackup(bytes) {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return bytes;
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (!backupIsEncrypted(raw)) throw new Error("This is not an SJMR safety copy.");
  const file = JSON.parse(await decryptBooksJson(raw));
  if (file?.kind !== "sjmr-safety-copy") throw new Error("This is not an SJMR safety copy.");
  const archive = unb64(file.archive);
  if (archive[0] !== 0x1f || archive[1] !== 0x8b) throw new Error("The safety copy is damaged.");
  return archive;
}
