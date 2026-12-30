// PSQL Phase 5 (Plan v3 4.2): per-company storage descriptor `books/<company>/storage.json`, next to the company's pgdata folder.
// No descriptor = legacy PGlite company (today's layout, nothing changes). Engine choice is read from the company being opened,
// every time; there is no PC-wide engine switch. Written atomically and durably (temp file, fsync, rename, fsync dir).
import fs from "node:fs";
import path from "node:path";
import { readNativeConnection } from "./native-cluster-config.mjs";

export const DESCRIPTOR_FILE = "storage.json";
export const STATES = Object.freeze(["ready", "frozen", "migrating", "native-unwritten", "native-live", "reversing", "switching-back"]);
// Users cannot open a company in these states (Plan v3 4.2).
export const CLOSED_STATES = Object.freeze(["frozen", "migrating", "reversing"]);

// States a move leaves behind when it is killed or fails with the database service down (review H2).
export const UNFINISHED_STATES = Object.freeze(["frozen", "migrating", "publishing"]);

export function companyDirFor(pgdataDir) { return path.dirname(path.resolve(pgdataDir)); }
export function descriptorPath(companyDir) { return path.join(companyDir, DESCRIPTOR_FILE); }

export class DescriptorError extends Error {
  constructor(message, code = "STORAGE_DESCRIPTOR") { super(message); this.code = code; }
}

// Normalised view; tolerant of the Phase 4 converter's earlier flat keys (database, retiredPglite) so reports stay readable.
export function normalise(raw) {
  if (!raw || typeof raw !== "object") throw new DescriptorError("The company storage file is damaged. The books were not opened.");
  const engine = raw.engine === "native" ? "native" : raw.engine === "pglite" || raw.engine === undefined ? "pglite" : null;
  if (!engine) throw new DescriptorError("The company storage file names an unknown database engine. The books were not opened.");
  const state = raw.state === "pglite" ? "ready" : raw.state || "ready";
  if (!STATES.includes(state) && state !== "publishing") throw new DescriptorError(`The company storage file has an unknown state (${state}). The books were not opened.`);
  return {
    ...raw,
    engine,
    state,
    pglite: raw.pglite || { path: "pgdata" },
    native: raw.native || (raw.database ? { database: raw.database, clusterId: raw.clusterId || null } : null),
    migrationGeneration: Number(raw.migrationGeneration ?? raw.generation ?? 0),
    minClientVersion: raw.minClientVersion || null,
    firstNativeWriteAt: raw.firstNativeWriteAt || null,
  };
}

export function readDescriptor(companyDir) {
  const p = descriptorPath(companyDir);
  if (!fs.existsSync(p)) return null;
  let raw;
  try { raw = JSON.parse(fs.readFileSync(p, "utf8")); } catch { throw new DescriptorError("The company storage file is damaged. The books were not opened."); }
  return normalise(raw);
}

export function writeDescriptor(companyDir, desc) {
  fs.mkdirSync(companyDir, { recursive: true });
  const p = descriptorPath(companyDir);
  const tmp = `${p}.tmp-${process.pid}-${Date.now()}`;
  const fd = fs.openSync(tmp, "w");
  try { fs.writeSync(fd, JSON.stringify({ ...desc, updatedAt: new Date().toISOString() }, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, p);
  try { const d = fs.openSync(companyDir, "r"); fs.fsyncSync(d); fs.closeSync(d); } catch { /* Windows: directory fsync not supported */ }
}

// What opening this company means. `nativeEnabled` is the Phase 5 feature flag (OFF by default).
export function openPlan(pgdataDir, { nativeEnabled = false } = {}) {
  const companyDir = companyDirFor(pgdataDir);
  const desc = readDescriptor(companyDir);
  if (!desc || desc.engine === "pglite") {
    if (desc && CLOSED_STATES.includes(desc.state)) throw new DescriptorError("These books are being moved to the new database. They open again when the move has finished.", "BOOKS_MOVING");
    return { engine: "pglite", companyDir, descriptor: desc };
  }
  if (CLOSED_STATES.includes(desc.state) || desc.state === "publishing" || desc.state === "switching-back") throw new DescriptorError("These books are being moved. They open again when the move has finished.", "BOOKS_MOVING");
  if (!nativeEnabled) throw new DescriptorError("This company's books were moved to the new database, which this version of SJMR Accounting cannot open. Install the latest version.", "NATIVE_NOT_ENABLED");
  if (!desc.native?.database) throw new DescriptorError("The company storage file does not name its database. The books were not opened.");
  return { engine: "native", companyDir, descriptor: desc };
}

// Append-only migration/audit trail (Plan v3 8.4): books/<company>/migration-log.jsonl
export function logMigrationEvent(companyDir, event) {
  const line = JSON.stringify({ at: new Date().toISOString(), ...event }) + "\n";
  const fd = fs.openSync(path.join(companyDir, "migration-log.jsonl"), "a");
  try { fs.writeSync(fd, line); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export function compareVersions(a, b) {
  const pa = String(a || "0").split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0), pb = String(b || "0").split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return Math.sign(d); }
  return 0;
}

// Flag (Plan v3 phase table: "Flag OFF by default"): env SJMR_NATIVE_ENGINE=1 or books protection config nativeEngine=true.
export function nativeFlagOn(config = {}) { return process.env.SJMR_NATIVE_ENGINE === "1" || config.nativeEngine === true; }

// Connection for the runtime role. Written by the Phase 6 updater into <root>/books/native/cluster.json (host, port, user, clusterId)
// and <root>/books/native/app.pass (password, ACL-protected); see native-cluster-config.mjs. Never logged. SJMR_NATIVE_CONN (JSON)
// overrides for tests.
export function nativeConnection(root) {
  if (process.env.SJMR_NATIVE_CONN) return JSON.parse(process.env.SJMR_NATIVE_CONN);
  return readNativeConnection(root);
}

// ---- Review H2 / M2: undo a move that did not finish, using only names the program itself can have made ----
export const isRetiredName = (n) => typeof n === "string" && /^pgdata-pglite-\d{8}-g\d+$/.test(n);
export const isStageDbName = (n) => typeof n === "string" && n.length <= 63 && /^sjmr_stage_[a-z0-9_]{1,40}_\d+$/.test(n);
export const isCompanyDbName = (n) => typeof n === "string" && n.length <= 63 && /^sjmr_c_[a-z0-9_]{1,40}$/.test(n);

// A migration lock file holds the pid of the process that moves the books and is touched every LOCK_BEAT_MS while it works. After a
// crash Windows can give the same pid to an unrelated program, so a pid that answers is not enough: the lock must also be fresh.
export const LOCK_BEAT_MS = 10_000;
export const LOCK_FRESH_MS = 5 * 60_000;

/** True when the lock file at p names a running process AND was touched within the last LOCK_FRESH_MS (now = test hook). */
export function lockFileAlive(p, now = Date.now()) {
  try {
    const pid = Number(fs.readFileSync(p, "utf8"));
    if (!pid || pid === process.pid) return false;
    if (now - fs.statSync(p).mtimeMs > LOCK_FRESH_MS) return false;
    process.kill(pid, 0);
    return true;
  } catch { return false; }
}

/** True while a migration process that holds migration.lock is still running. */
export function migrationLockAlive(companyDir, now = Date.now()) {
  return lockFileAlive(path.join(companyDir, "migration.lock"), now);
}

/**
 * Files-only recovery of a move that was killed or failed while the database service was down. The PGlite books are the books until
 * the descriptor says native: put the retired folder back, write the descriptor back to ready, and remember which databases of ours
 * may still exist (pendingDrops, validated names only) so the next move drops them. Never touches a folder it did not name itself.
 * Returns null when there is nothing to do.
 */
export function recoverUnfinishedMove(companyDir) {
  const d = readDescriptor(companyDir);
  if (d && d.engine === "native" && d.state === "switching-back") return recoverSwitchBack(companyDir, d);
  if (!d || d.engine !== "pglite" || !UNFINISHED_STATES.includes(d.state)) return null;
  if (migrationLockAlive(companyDir)) throw new DescriptorError("These books are being moved right now. They open again when the move has finished.", "BOOKS_MOVING");
  const actions = [];
  const pgdata = path.join(companyDir, d.pglite?.path || "pgdata");
  if (!fs.existsSync(pgdata)) {
    if (isRetiredName(d.retired) && fs.existsSync(path.join(companyDir, d.retired))) { fs.renameSync(path.join(companyDir, d.retired), pgdata); actions.push("books folder put back"); }
    else throw new DescriptorError("An earlier move did not finish and the books folder could not be found. Contact support; nothing was changed.", "BOOKS_MOVE_UNRECOVERABLE");
  }
  const pendingDrops = [...new Set([...(d.pendingDrops || []), ...[d.stage, d.database].filter((n) => isStageDbName(n) || isCompanyDbName(n))])];
  const { stage: _s, retired: _r, database: _db, frozenAt: _f, native: _n, retiredPglite: _rp, ...keep } = d;
  writeDescriptor(companyDir, { ...keep, engine: "pglite", state: "ready", pglite: { path: "pgdata" }, native: null, pendingDrops, lastFailedMigration: d.migrationGeneration });
  logMigrationEvent(companyDir, { event: "recovered-unfinished-move", from: d.state, actions });
  actions.push("descriptor back to ready");
  return { actions, pendingDrops };
}

/**
 * Pre-merge review finding 2: "Go back to PGlite" was killed (or failed with the database service down) after it wrote its record. Nothing was
 * ever written to the native database (the company was native-unwritten and the application login lost its CONNECT right first), so either
 * set of books is valid: this finishes the step forward with files only (no database login needed): the retained PGlite folder becomes the
 * books and the storage file says PGlite. The native database stays where it is (renamed or not) for diagnosis. Anything unclear stops
 * with a plain message and changes nothing.
 */
export function recoverSwitchBack(companyDir, d) {
  if (migrationLockAlive(companyDir)) throw new DescriptorError("These books are being moved right now. They open again when the move has finished.", "BOOKS_MOVING");
  const pgdata = path.join(companyDir, "pgdata");
  const retiredName = d.retiredPglite || d.pglite?.path;
  const retired = isRetiredName(retiredName) ? path.join(companyDir, retiredName) : null;
  const retiredThere = Boolean(retired && fs.existsSync(retired));
  const pgdataThere = fs.existsSync(pgdata) && (!fs.statSync(pgdata).isDirectory() || fs.readdirSync(pgdata).length > 0);
  const actions = [];
  if (retiredThere && !pgdataThere) {
    if (fs.existsSync(pgdata)) fs.rmdirSync(pgdata);
    fs.renameSync(retired, pgdata);
    actions.push("retained PGlite folder put back as the books");
  } else if (!(pgdataThere && !retiredThere)) {
    throw new DescriptorError("An earlier \"go back to PGlite\" did not finish and the books folders are not in a state the program can judge. Contact support; nothing was changed.", "BOOKS_MOVE_UNRECOVERABLE");
  }
  // The native database stays where it is (renamed or not). It may carry the name the next move wants, so it is remembered: the next move
  // drops it first (the go back only starts on a company that never saved anything in PostgreSQL, and a 'switching-back' record is never opened natively).
  const pendingDrops = [...new Set([...(d.pendingDrops || []), ...[d.native?.database || d.database, d.aside].filter((n) => isCompanyDbName(n))])];
  writeDescriptor(companyDir, { companyId: d.companyId, engine: "pglite", state: "ready", pglite: { path: "pgdata" }, native: null, migrationGeneration: (d.generation || d.migrationGeneration || 0) + 1, switchedBackFrom: d.aside || null, ...(pendingDrops.length ? { pendingDrops } : {}) });
  logMigrationEvent(companyDir, { event: "recovered-switch-back", actions, pendingDrops });
  actions.push("storage file says PGlite");
  return { actions, switchedBack: true };
}

/**
 * Review M3: one database belongs to one company. `others` = the companies.json entries as {id, dir}; refuses when a different
 * company folder already names the same native database (a copied folder or a hand-edited storage.json would otherwise open
 * another company's books).
 */
export function assertDatabaseUnshared(companyDir, database, others) {
  const mine = path.resolve(companyDir);
  for (const o of others || []) {
    const dir = path.resolve(o.dir);
    if (dir === mine) continue;
    let d;
    try { d = readDescriptor(dir); } catch { continue; }
    if (d && d.engine === "native" && d.native?.database === database) {
      throw new DescriptorError("Two companies point to the same database, so the books were not opened. Nothing was changed. Contact support.", "NATIVE_DATABASE_SHARED");
    }
  }
}
