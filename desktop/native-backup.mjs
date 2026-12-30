// PSQL Phase 5 slice 2 (Plan v3 11): safety copies, test restores and repair for a company on native PostgreSQL.
// - Safety copy = pg_dump custom format of the company database, made as the app role, written to <file>.part, encrypted with the same
//   codec as PGlite safety copies when the company has backup encryption on, checked (pg_restore --list must list every table's data),
//   then renamed. Kept in <folder>/native/ with their own names, never mixed with PGlite copies.
// - Test restore = the copy restored into a scratch database (needs the local admin connection: Owner decision 27.2, the app role has no
//   CREATEDB), every table's row count compared with the live books, scratch database dropped.
// - Repair = newest copy that test-restores is restored into a NEW database, the descriptor is pointed at it (generation + 1, every window
//   signs in again) and the damaged database is renamed aside, never dropped.
// The pg tools come from connection.pgBin / SJMR_PG_BIN (Windows: <install>\pgsql\bin), never from PATH guesses.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// pg is loaded only when a native company is used (the installer without pg still loads the books server)
const loadPg = async () => (await import("pg")).default;
import { backupIsEncrypted, decryptBooksJson } from "./backup-codec.mjs";
import { devNull } from "node:os";
import { readSafetyCopyFile, writeSafetyCopyFile } from "./safety-copy-file.mjs";

/** A native copy: raw pg_dump custom archive ("PGDMP") or the same wrapped by the safety-copy encryption. */
export async function decodeNativeCopy(bytes) {
  const buf = Buffer.from(bytes);
  if (buf.subarray(0, 5).toString("latin1") === "PGDMP") return buf;
  let raw;
  try { raw = new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { throw err("COPY_DAMAGED", "The safety copy is damaged."); }
  if (!backupIsEncrypted(raw)) throw err("COPY_DAMAGED", "This is not an SJMR safety copy.");
  let file;
  try { file = JSON.parse(await decryptBooksJson(raw)); } catch { throw err("COPY_DAMAGED", "The safety copy is damaged."); }
  if (file?.kind !== "sjmr-safety-copy") throw err("COPY_DAMAGED", "This is not an SJMR safety copy.");
  const out = Buffer.from(String(file.archive || ""), "base64");
  if (out.subarray(0, 5).toString("latin1") !== "PGDMP") throw err("COPY_DAMAGED", "The safety copy is damaged.");
  return out;
}
import * as SD from "./storage-descriptor.mjs";
import { PROTECTION_DEFAULTS } from "./books-protection.mjs";

export const NATIVE_COPY_SUFFIX = ".native.pgdump";
const err = (code, message) => Object.assign(new Error(message), { code });
const safeId = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, "_");
const ident = (s) => { if (!/^[a-z_][a-z0-9_]{0,62}$/.test(s)) throw err("BAD_NAME", `bad database name ${s}`); return `"${s}"`; };

export function pgTool(name, connection = {}) {
  const dir = connection.pgBin || process.env.SJMR_PG_BIN || "";
  if (!dir) throw err("PG_TOOLS_MISSING", "The database tools (pg_dump) are not installed with this build.");
  return path.join(dir, process.platform === "win32" ? `${name}.exe` : name);
}
function connArgs(c, database) {
  return ["-h", String(c.host), "-p", String(c.port || 5432), "-U", String(c.user), "-d", database, "-w"];
}
function toolEnv(c) { return { ...process.env, PGPASSWORD: c.password || "", PGCONNECT_TIMEOUT: "10", PGAPPNAME: "sjmr-safety-copy" }; }

/** Runs a pg tool; stdin from a Buffer, stdout collected (or streamed to `outFile`). */
function run(bin, args, env, { input = null, outFile = null } = {}) {
  return new Promise((resolve, reject) => {
    let p;
    try {
      p = spawn(bin, args, { env, stdio: ["pipe", outFile ? fs.openSync(outFile, "w") : "pipe", "pipe"], windowsHide: true });
    } catch (e) {
      return reject(e);
    }
    // A tool that exits early (bad archive, missing DLL) closes its stdin: EPIPE/EOF there must not crash the books service.
    p.stdin.on("error", () => {});
    p.stdout?.on("error", () => {});
    p.stderr.on("error", () => {});
    const out = [], errs = [];
    p.stdout?.on("data", (d) => out.push(d));
    p.stderr.on("data", (d) => errs.push(d));
    p.on("error", (e) => reject(e?.code === "ENOENT" ? err("PG_TOOLS_MISSING", `${path.basename(bin)} was not found at ${bin}.`) : e));
    p.on("close", (code) => code === 0 ? resolve(Buffer.concat(out)) : reject(err("PG_TOOL_FAILED", `${path.basename(bin)} failed (${code}): ${Buffer.concat(errs).toString().replace(/password=\S+/g, "password=***").slice(0, 300)}`)));
    if (input) p.stdin.end(input); else p.stdin.end();
  });
}

async function liveCounts(conn, database, namesOnly = false) {
  const c = new (await loadPg()).Client({ ...conn, database });
  await c.connect();
  try {
    const tables = (await c.query("select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1")).rows.map((r) => r.table_name);
    if (namesOnly) return tables;
    const counts = Object.create(null);
    for (const t of tables) counts[t] = Number((await c.query(`select count(*)::bigint as n from public."${t.replaceAll('"', '""')}"`)).rows[0].n);
    return counts;
  } finally { await c.end().catch(() => {}); }
}

export function copiesDir(folder) { return path.join(folder, "native"); }

// Audit N1: a plain pg_dump is written while a copy is made, checked or restored. It lives in a private work folder INSIDE the
// safety-copy folder (locked to the owner and administrators by the books lock), never in the shared user temp folder, and
// leftovers of a crash or power cut are swept (older than STALE_WORK_MS, so a copy that is running right now is never touched).
export const WORK_DIR_NAME = ".work";
export const STALE_WORK_MS = 10 * 60 * 1000;
export function workDirOf(copyFolder) { return path.join(copyFolder, WORK_DIR_NAME); }
/** Creates (mode 0700) and returns the folder for plain temporary dumps; falls back to the OS temp folder only when none is given. */
function privateWorkDir(workFolder) {
  if (!workFolder) return os.tmpdir();
  fs.mkdirSync(workFolder, { recursive: true, mode: 0o700 });
  return workFolder;
}
/** Removes stale plain temp dumps and .part files of native copies. `copyFolder` = <safety folder>/native. Returns the names removed. */
export function sweepNativeLeftovers(copyFolder, now = Date.now(), staleMs = STALE_WORK_MS) {
  const removed = [];
  const stale = (file) => { try { const st = fs.statSync(file); return st.isFile() && now - st.mtimeMs >= staleMs; } catch { return false; } };
  const drop = (file, label) => { if (stale(file)) { try { fs.rmSync(file, { force: true }); removed.push(label); } catch { /* stays until next time */ } } };
  let names;
  try { names = fs.readdirSync(copyFolder); } catch { return removed; }
  for (const n of names) if (n.endsWith(".part") || n.endsWith(".dump.tmp")) drop(path.join(copyFolder, n), n);
  const work = workDirOf(copyFolder);
  let inside = [];
  try { inside = fs.readdirSync(work); } catch { /* no work folder yet */ }
  for (const n of inside) drop(path.join(work, n), `${WORK_DIR_NAME}/${n}`);
  return removed;
}
/** SHA-256 of a file without reading it all into memory. */
export function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    const s = fs.createReadStream(file);
    s.on("error", reject);
    s.on("data", (d) => h.update(d));
    s.on("end", () => resolve(h.digest("hex")));
  });
}
export function nativeCopyName(companyId, when = new Date()) { return `books-${safeId(companyId)}-${when.toISOString().slice(0, 19).replace(/:/g, "-")}Z${NATIVE_COPY_SUFFIX}`; }
export function listNativeCopies(folder, companyId) {
  const dir = copiesDir(folder);
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const pre = `books-${safeId(companyId)}-`;
  return names.filter((n) => n.startsWith(pre) && n.endsWith(NATIVE_COPY_SUFFIX)).sort().reverse().map((name) => { const st = fs.statSync(path.join(dir, name)); return { name, file: path.join(dir, name), size: st.size, at: st.mtime.toISOString() }; });
}
export function pruneNativeCopies(folder, companyId, keep) {
  sweepNativeLeftovers(copiesDir(folder));
  const old = listNativeCopies(folder, companyId).slice(Math.max(1, Number(keep) || 1));
  for (const c of old) fs.rmSync(c.file, { force: true });
  return old.map((c) => c.name);
}

/** Lists what is inside a dump: { tables: [...] with data entries }. Throws when the file is not a readable pg_dump archive. */
export async function inspectDump(connection, raw, workFolder = null) {
  // Windows: pg_restore reading a custom-format archive from a stdin pipe is unreliable (it needs a seekable file). Pass a file path.
  if (typeof raw === "string") return listDumpFile(connection, raw);
  const tmp = path.join(privateWorkDir(workFolder), `sjmr-dump-${process.pid}-${crypto.randomBytes(6).toString("hex")}.dump`);
  try {
    fs.writeFileSync(tmp, raw, { mode: 0o600 });
    return await listDumpFile(connection, tmp);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
  }
}
async function listDumpFile(connection, file) {
  const list = (await run(pgTool("pg_restore", connection), ["--list", file], toolEnv(connection))).toString();
  const tables = [...list.matchAll(/^\d+;\s+\d+\s+\d+\s+TABLE DATA public (\S+)/gm)].map((m) => m[1]);
  return { tables };
}

export async function verifySavedDump(file, dumpFile, encrypted) {
  const saved = encrypted ? await readSafetyCopyFile(file, { nativeDigest: true }) : await hashFile(file);
  if (saved !== await hashFile(dumpFile)) throw err("COPY_DAMAGED", "The saved archive differs from the database dump.");
}

/** One safety copy of a native company (Plan 11). */
export async function makeNativeSafetyCopy({ verifyNative = false, connection, database, folder, companyId, keep = PROTECTION_DEFAULTS.copyKeep, encrypted = true, now = new Date() }) {
  const dir = copiesDir(folder);
  const name = nativeCopyName(companyId, now);
  const final = path.join(dir, name);
  const part = `${final}.part`;
  const t0 = Date.now();
  const work = workDirOf(dir);
  const dumpFile = path.join(work, `${name}.dump.tmp`);
  try {
    try {
      fs.mkdirSync(dir, { recursive: true });
      privateWorkDir(work);
    } catch (e) {
      throw err("COPY_FOLDER", `The safety copy folder cannot be used (${dir}): ${e?.code || e?.message || e}`);
    }
    sweepNativeLeftovers(dir); // leftovers of an earlier crash (plain dumps, .part files)
    // pg_dump writes the archive to a file (-f) and pg_restore lists that file: no large pipes on Windows.
    await run(pgTool("pg_dump", connection), ["-Fc", "-Z", "6", "-f", dumpFile, ...connArgs(connection, database)], toolEnv(connection));
    const raw = await fs.promises.readFile(dumpFile); // the copy is written from these bytes in pieces (Fix 700); the hash below streams
    const live = await liveCounts(connection, database, true);
    const inside = await inspectDump(connection, dumpFile);
    const missing = live.filter((t) => !inside.tables.includes(t));
    if (missing.length) throw err("COPY_INCOMPLETE", `The copy is missing ${missing.length} tables (${missing.slice(0, 3).join(", ")}).`);
    // Fix 700: same file as encodeSafetyBackup made, written and flushed in pieces
    await writeSafetyCopyFile(part, new Uint8Array(raw.buffer, raw.byteOffset, raw.length), encrypted);
    if (verifyNative) {
      await verifySavedDump(part, dumpFile, encrypted);
      // Produce all restore SQL to the null device. No database connection or elevated credentials.
      await run(pgTool("pg_restore", connection), ["--exit-on-error", "--file", devNull, dumpFile], toolEnv(connection));
    }
    fs.renameSync(part, final);
    try { const d = fs.openSync(dir, "r"); fs.fsyncSync(d); fs.closeSync(d); } catch { /* Windows */ }
    const sha256 = await hashFile(final);
    const pruned = pruneNativeCopies(folder, companyId, keep);
    return { ok: true, name, file: final, size: fs.statSync(final).size, sha256, tables: inside.tables.length, ms: Date.now() - t0, pruned };
  } catch (e) {
    try { fs.rmSync(part, { force: true }); } catch { /* ignore */ }
    return { ok: false, error: `Safety copy failed: ${e instanceof Error ? e.message : String(e)}`, code: e?.code };
  } finally {
    try { fs.rmSync(dumpFile, { force: true }); } catch { /* ignore */ }
  }
}

async function adminQuery(admin, text, params) {
  const c = new (await loadPg()).Client({ ...admin, database: admin.database || "postgres" });
  await c.connect();
  try { return (await c.query(text, params)).rows; } finally { await c.end().catch(() => {}); }
}

/** Several statements on one connection. SET ROLE does not survive a new connection. */
async function adminExec(admin, statements) {
  const c = new (await loadPg()).Client({ ...admin, database: admin.database || "postgres" });
  await c.connect();
  try {
    for (const text of statements) await c.query(text);
  } finally { await c.end().catch(() => {}); }
}

/** Restores a copy into `target` (created here, owned by sjmr_owner; table owners/grants from the dump). Admin connection only. */
export async function restoreNativeCopy({ admin, connection, file, target }) {
  const raw = await decodeNativeCopy(fs.readFileSync(file));
  const workFolder = workDirOf(path.dirname(file));
  await inspectDump(connection, raw, workFolder);
  if ((await adminQuery(admin, "select 1 from pg_database where datname=$1", [target])).length) throw err("TARGET_EXISTS", `database ${target} already exists; nothing was restored`);
  await adminQuery(admin, `create database ${ident(target)} owner sjmr_owner template template0 encoding 'UTF8' locale_provider builtin builtin_locale 'C.UTF-8' lc_collate 'C' lc_ctype 'C'`);
  await adminQuery(admin, `revoke all on database ${ident(target)} from public`);
  const onTarget = { ...admin, database: target };
  try {
    // PostgreSQL 15+ keeps schema public with the database owner. Membership of that owner is not enough
    // to change a function's owner, so the restore is allowed CREATE only while pg_restore runs. The runtime role must hold CREATE
    // as well: pg_restore ends every object with ALTER ... OWNER TO sjmr_app, and PostgreSQL refuses that ("permission denied for
    // schema public") unless the NEW owner may create objects in the schema. Found when a safety copy was restored.
    await adminExec(onTarget, [
      "set role sjmr_owner",
      "grant usage, create on schema public to sjmr_maint",
      "grant usage, create on schema public to sjmr_app",
      "reset role",
    ]);
    const tmp = path.join(privateWorkDir(workFolder), `sjmr-restore-${process.pid}-${crypto.randomBytes(6).toString("hex")}.dump`);
    fs.writeFileSync(tmp, raw, { mode: 0o600 });
    try {
      await run(pgTool("pg_restore", connection), ["--exit-on-error", "--single-transaction", ...connArgs({ ...admin }, target), tmp], toolEnv(admin));
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    }
    await adminExec(onTarget, [
      "revoke all on schema public from public",
      "revoke create on schema public from sjmr_maint",
      "grant usage, create on schema public to sjmr_app",
      "grant usage on schema public to sjmr_maint",
    ]);
  } catch (e) {
    await adminQuery(admin, `drop database if exists ${ident(target)} with (force)`).catch(() => {});
    throw e;
  }
}

/** Test restore (Plan 11): the copy is restored into a scratch database and every table's row count must match `expect`. */
export async function testRestoreNativeCopy({ admin, connection, file, expect = null }) {
  const scratch = `sjmr_rt_${crypto.randomBytes(5).toString("hex")}`;
  const t0 = Date.now();
  try {
    await restoreNativeCopy({ admin, connection, file, target: scratch });
    const got = await liveCounts({ ...admin }, scratch);
    const diff = expect ? Object.keys({ ...expect, ...got }).filter((t) => expect[t] !== got[t]) : [];
    return { ok: diff.length === 0 && Object.keys(got).length > 0, tables: Object.keys(got).length, rows: Object.values(got).reduce((s, n) => s + n, 0), diff, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    await adminQuery(admin, `drop database if exists ${ident(scratch)} with (force)`).catch(() => {});
  }
}

// Publish the validated replacement before retiring the previous database. A descriptor failure therefore leaves the old books openable.
async function publishNativeRestore({ admin, companyDir, descriptor: d, target, copy, gen, now }) {
  const previous = d.native.database;
  const exists = (await adminQuery(admin, "select 1 from pg_database where datname=$1", [previous])).length > 0;
  const stamp = now.toISOString().slice(0, 19).replace(/[-:T]/g, "");
  const wanted = `${previous.slice(0, 30)}_damaged_${stamp}_${crypto.randomBytes(3).toString("hex")}`;
  const next = { ...d, native: { ...d.native, database: target }, migrationGeneration: gen,
    repairedFrom: { copy: copy.name, aside: exists ? previous : null, renameTo: exists ? wanted : null, at: now.toISOString() } };
  try {
    await adminQuery(admin, `grant connect on database ${ident(target)} to sjmr_app`);
    SD.writeDescriptor(companyDir, next);
  } catch (e) {
    // Never remove a replacement that was actually published, even if an unusual filesystem error follows the rename.
    let published;
    try { published = SD.readDescriptor(companyDir)?.native?.database === target; } catch { throw e; }
    if (!published) await adminQuery(admin, `drop database if exists ${ident(target)} with (force)`).catch(() => {});
    if (!published) throw e;
  }
  let aside = exists ? previous : "", warning = "";
  if (exists) {
    try {
      await adminQuery(admin, `revoke connect on database ${ident(previous)} from sjmr_app`);
      await adminQuery(admin, "select pg_terminate_backend(pid) from pg_stat_activity where datname=$1 and pid<>pg_backend_pid() and backend_type = 'client backend'", [previous]);
      await adminQuery(admin, `alter database ${ident(previous)} rename to ${ident(wanted)}`);
      aside = wanted;
      try { SD.writeDescriptor(companyDir, { ...next, repairedFrom: { ...next.repairedFrom, aside, renameTo: null } }); } catch { /* the published database pointer remains valid; renameTo records the retained database */ }
    } catch { warning = `Restored. The previous database was kept as ${aside}; its retirement did not finish.`; }
  }
  try { SD.logMigrationEvent(companyDir, { event: "repaired", generation: gen, database: target, copy: copy.name, aside: aside || null }); } catch { /* never report an already published restore as unchanged */ }
  return { aside, warning };
}

/**
 * Repair (rescue) of a native company: newest copy that restores becomes a NEW database; the descriptor points at it with generation + 1;
 * the damaged database is renamed aside (kept). Books must be closed. Admin connection only.
 */
export async function repairNativeCompany({ admin, connection, companyDir, folder, companyId, now = new Date() }) {
  const d = SD.readDescriptor(companyDir);
  if (!d || d.engine !== "native") throw err("NOT_NATIVE", "This company is not on the new database.");
  const copies = listNativeCopies(folder, companyId);
  if (!copies.length) return { ok: false, error: "No safety copy of this company was found. Nothing was changed." };
  const tried = [];
  const gen = Number(d.migrationGeneration || 0) + 1;
  const base = String(d.native.database).replace(/_r\d+$/, "");
  for (const copy of copies) {
    const target = `${base}_r${gen}`.slice(0, 63);
    try {
      await restoreNativeCopy({ admin, connection, file: copy.file, target });
    } catch (e) { tried.push(`${copy.name}: ${String(e.message).slice(0, 120)}`); continue; }
    const published = await publishNativeRestore({ admin, companyDir, descriptor: d, target, copy, gen, now });
    return { ok: true, copy, database: target, aside: published.aside, warning: published.warning, tried, generation: gen };
  }
  return { ok: false, error: `No safety copy of this company restores. Nothing was changed. (${tried.join("; ")})`, tried };
}

/**
 * Developer screen: restore the one named PostgreSQL copy into a new database.
 * The current database is renamed aside and kept. Admin connection only.
 */
export async function restoreChosenNativeCopy({ admin, connection, companyDir, folder, companyId, name, now = new Date() }) {
  const d = SD.readDescriptor(companyDir);
  if (!d || d.engine !== "native") return { ok: false, error: "This company is not on PostgreSQL. Nothing was changed." };
  const wanted = String(name || "");
  if (!wanted || wanted.includes("/") || wanted.includes("\\") || wanted.includes("..")) return { ok: false, error: "That safety copy is not in the list. Nothing was changed." };
  const copy = listNativeCopies(folder, companyId).find((row) => row.name === wanted);
  if (!copy) return { ok: false, error: "That safety copy is not in the list. Nothing was changed." };
  const gen = Number(d.migrationGeneration || 0) + 1;
  const base = String(d.native.database).replace(/_r\d+$/, "");
  const target = `${base}_r${gen}`.slice(0, 63);
  try {
    await restoreNativeCopy({ admin, connection, file: copy.file, target });
  } catch (e) {
    return { ok: false, error: `The safety copy did not restore. Nothing was changed. ${e instanceof Error ? e.message : ""}`.trim() };
  }
  const published = await publishNativeRestore({ admin, companyDir, descriptor: d, target, copy, gen, now });
  return { ok: true, name: copy.name, database: target, aside: published.aside, tables: null, note: published.warning || "Restored. The previous database was kept. Sign in again if this window asks." };
}

/**
 * Health check of a native company (Plan 11 / books-rescue checkCompanies): ok | missing | wrong-cluster | unsafe | unreachable | damaged.
 * Read-only: connects as the app role, checks identity, durability, reads every table once.
 */
export async function checkNativeCompany({ connection, descriptor }) {
  const database = descriptor?.native?.database;
  const c = new (await loadPg()).Client({ ...connection, database, connectionTimeoutMillis: 10_000, statement_timeout: 60_000 });
  c.on("error", () => {});
  try { await c.connect(); } catch (e) {
    return { state: e?.code === "3D000" ? "missing" : "unreachable", error: String(e.code || e.message) };
  }
  try {
    const id = (await c.query("select (select system_identifier::text from pg_control_system()) as cluster, current_setting('fsync') f, current_setting('synchronous_commit') s, current_setting('full_page_writes') p")).rows[0];
    if (descriptor.native.clusterId && id.cluster !== String(descriptor.native.clusterId)) return { state: "wrong-cluster" };
    if (id.f !== "on" || id.s !== "on" || id.p !== "on") return { state: "unsafe", error: `fsync=${id.f} synchronous_commit=${id.s} full_page_writes=${id.p}` };
    const tables = (await c.query("select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE'")).rows.map((r) => r.table_name);
    let rows = 0;
    for (const t of tables) rows += Number((await c.query(`select count(*)::bigint n from public."${t}"`)).rows[0].n);
    const invoices = tables.includes("invoices") ? Number((await c.query("select count(*)::int n from invoices")).rows[0].n) : 0;
    return { state: "ok", tables: tables.length, rows, invoices };
  } catch (e) {
    return { state: "damaged", error: String(e.message).slice(0, 200) };
  } finally { await c.end().catch(() => {}); }
}
