// PSQL Phase 6 (Owner decision 2026-10-31 22:24 GST, overrides 30.1): a NEW company on a PC installed with PostgreSQL gets its own
// database. Creating a database needs the maintenance role, whose password (books\native\maint.pass) only Administrators and
// SYSTEM can read, so the app asks Windows for an administrator (UAC) each time and runs `native-cluster-cli.mjs create-db`.
// The elevated step creates the database and writes the company's storage.json (engine native, native-live); the app then opens it.
// No silent fallback to PGlite: a refused or failed prompt leaves nothing behind and the user can try again.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import * as SD from "./storage-descriptor.mjs";
import { CLUSTER_FILE, nativeDir, validateConnection } from "./native-cluster-config.mjs";
import { elevatedNodeCommand } from "./elevate.mjs";
import { cliFailureReason, cliLogMark } from "./native-cli-log.mjs";

export const MAINT_PASS = "maint.pass";
export const OWNER_ROLE = "sjmr_owner";
const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;

export function validCompanyId(id) { return /^[A-Za-z0-9_-]{1,64}$/.test(String(id || "")); }

/**
 * sjmr_c_<company id letters and digits>_<6 random hex>, at most 63 characters (PostgreSQL limit). The random part keeps a
 * reinstall (new "main" company, old cluster kept in books\native) from ever meeting an older company's database.
 */
export function companyDbName(companyId, suffix = crypto.randomBytes(3).toString("hex")) {
  if (!validCompanyId(companyId)) throw new Error("The company id is not valid.");
  return `sjmr_c_${String(companyId).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 48)}_${suffix}`;
}

/** The company folder must be <root>/books (main company) or <root>/books/companies/<id>. */
export function companyDirAllowed(root, companyDir) {
  const books = path.resolve(root, "books");
  const d = path.resolve(companyDir);
  if (d === books) return true;
  const rel = path.relative(path.join(books, "companies"), d);
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel) && !rel.includes(path.sep);
}

/** Maintenance connection for the ELEVATED step only. Never logged, never returned to the app. */
export function readMaintConnection(root) {
  const dir = nativeDir(root);
  const c = validateConnection(JSON.parse(fs.readFileSync(path.join(dir, CLUSTER_FILE), "utf8")));
  const password = fs.readFileSync(path.join(dir, MAINT_PASS), "utf8").replace(/\r?\n$/, "");
  if (!password) throw new Error("The database maintenance password file is empty.");
  return { host: c.host, port: c.port, user: "sjmr_maint", password, database: "postgres" };
}

export async function pgClient(conn) {
  const { default: pg } = await import("pg");
  const c = new pg.Client(conn);
  await c.connect();
  return c;
}

/** The NOLOGIN owner of company databases; created by sjmr_maint (CREATEROLE) on clusters set up before it existed. */
export async function ensureOwnerRole(c) {
  if (!(await c.query("select 1 from pg_roles where rolname = $1", [OWNER_ROLE])).rows.length) await c.query(`create role ${OWNER_ROLE} nologin`);
  const member = (await c.query("select pg_has_role(current_user, $1, 'USAGE') as m", [OWNER_ROLE])).rows[0]?.m;
  if (!member) await c.query(`grant ${OWNER_ROLE} to current_user`);
}

/**
 * Creates the company database (owner sjmr_owner, the app role may create its tables; same grants as the migrator).
 * Re-run safe: an existing database with no tables is reused; one with tables is refused (never two companies in one).
 * Returns { database, clusterId, reused }.
 */
export async function createCompanyDatabase(admin, database, { connect = pgClient } = {}) {
  const c = await connect({ ...admin, database: "postgres" });
  let reused = false, clusterId;
  try {
    await ensureOwnerRole(c);
    clusterId = String((await c.query("select system_identifier::text as id from pg_control_system()")).rows[0].id);
    if ((await c.query("select 1 from pg_database where datname = $1", [database])).rows.length) reused = true;
    else await c.query(`create database ${ident(database)} owner ${OWNER_ROLE} template template0 encoding 'UTF8' locale_provider builtin builtin_locale 'C.UTF-8' lc_collate 'C' lc_ctype 'C'`);
    await c.query(`revoke all on database ${ident(database)} from public`);
    await c.query(`grant connect on database ${ident(database)} to sjmr_app`);
  } finally { await c.end().catch(() => {}); }
  const d = await connect({ ...admin, database });
  try {
    if (reused) {
      const n = Number((await d.query("select count(*)::int as n from information_schema.tables where table_schema = 'public'")).rows[0].n);
      if (n > 0) throw Object.assign(new Error(`The database ${database} already holds books. Nothing was changed.`), { code: "DB_NOT_EMPTY" });
    }
    await d.query("revoke all on schema public from public; grant usage, create on schema public to sjmr_app; grant usage on schema public to sjmr_maint");
  } finally { await d.end().catch(() => {}); }
  return { database, clusterId, reused };
}

/** storage.json for a company that starts on PostgreSQL (nothing to move, so it is live from the first save). */
export function writeNewNativeDescriptor(companyDir, { companyId, database, clusterId, now = new Date() }) {
  SD.writeDescriptor(companyDir, { companyId: String(companyId), engine: "native", state: "native-live", native: { database, clusterId: clusterId || null }, migrationGeneration: 1, minClientVersion: null, firstNativeWriteAt: now.toISOString(), createdNative: true });
  try { SD.logMigrationEvent(companyDir, { event: "created-native", database }); } catch { /* the descriptor is what matters */ }
}

/** The whole elevated step (run by native-cluster-cli create-db). */
export async function createNativeCompany({ root, companyDir, companyId, admin = null, connect } = {}) {
  if (!validCompanyId(companyId)) throw new Error("The company id is not valid.");
  if (!companyDirAllowed(root, companyDir)) throw new Error("The company folder is not inside the books folder.");
  const existing = SD.readDescriptor(companyDir);
  if (existing && existing.engine === "native") return { ok: true, already: true, database: existing.native.database };
  const conn = admin || readMaintConnection(root);
  const database = companyDbName(companyId);
  const made = await createCompanyDatabase(conn, database, connect ? { connect } : {});
  writeNewNativeDescriptor(companyDir, { companyId, database, clusterId: made.clusterId });
  return { ok: true, database, reused: made.reused };
}

export function elevatedCreateDbCommand(installDir, root, companyDir, companyId) {
  return elevatedNodeCommand(installDir, "create-db", { root, install: installDir, "company-dir": companyDir, company: companyId });
}

function runPs(command) {
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], { windowsHide: true, timeout: 300000 },
      (err) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0 }));
  });
}

/** App side: ask Windows for an administrator, then check the descriptor the elevated step wrote. */
export async function requestNativeCompanyDb({ installDir, root, companyDir, companyId, platform = process.platform, run = runPs } = {}) {
  if (platform !== "win32") return { ok: false, code: "NOT_WINDOWS", error: "A PostgreSQL company can be created on the Windows main PC only." };
  if (!fs.existsSync(path.join(nativeDir(root), CLUSTER_FILE))) return { ok: false, code: "NO_CLUSTER", error: "The PostgreSQL database is not set up on this PC. Run SJMR setup again and choose PostgreSQL. Nothing was created." };
  const mark = cliLogMark(root);
  const r = await run(elevatedCreateDbCommand(installDir, root, companyDir, companyId));
  if (r.code !== 0) {
    const said = cliFailureReason(root, mark);
    const why = said ? `The PostgreSQL database could not be created: ${said.text.replace(/[.\s]*$/, ".")}` : r.code === 1223 || r.code === 1 ? "Windows administrator permission was not given (or the step could not start)." : `The PostgreSQL database could not be created (code ${r.code}).`;
    return { ok: false, code: "CREATE_DB_FAILED", exitCode: r.code, error: `${why} Nothing was created. Try again and choose Yes when Windows asks.` };
  }
  let d;
  try { d = SD.readDescriptor(companyDir); } catch { d = null; }
  if (!d || d.engine !== "native" || !d.native?.database) return { ok: false, code: "CREATE_DB_FAILED", error: "The PostgreSQL database was not set up for this company. Nothing was created. Try again." };
  return { ok: true, database: d.native.database };
}
