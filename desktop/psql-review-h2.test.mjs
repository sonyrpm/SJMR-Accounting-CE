// Review H2 / M2 / M4: a move that was killed does not lock the books for ever, and recovery only touches names the program made.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openPlan, writeDescriptor, readDescriptor, recoverUnfinishedMove, assertDatabaseUnshared, isRetiredName, isStageDbName, isCompanyDbName } from "./storage-descriptor.mjs";
import { planNativeUpdate } from "./native-updater-plan.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "h2-"));
function company(root, id, desc, { pgdata = true, retired = null } = {}) {
  const dir = path.join(root, "books", id);
  fs.mkdirSync(dir, { recursive: true });
  if (pgdata) { fs.mkdirSync(path.join(dir, "pgdata")); fs.writeFileSync(path.join(dir, "pgdata", "PG_VERSION"), "17"); }
  if (retired) { fs.mkdirSync(path.join(dir, retired)); fs.writeFileSync(path.join(dir, retired, "PG_VERSION"), "17"); }
  writeDescriptor(dir, desc);
  fs.writeFileSync(path.join(root, "books", "companies.json"), JSON.stringify({ active: id, companies: [{ id, name: id, path: `books/${id}/pgdata` }] }));
  return dir;
}
const base = { engine: "pglite", pglite: { path: "pgdata" }, migrationGeneration: 0 };

test("name checks accept only names the program makes", () => {
  assert.ok(isRetiredName("pgdata-pglite-20261102-g1"));
  assert.ok(!isRetiredName("../x") && !isRetiredName("pgdata") && !isRetiredName("pgdata-pglite-20261102-g1/.."));
  assert.ok(isStageDbName("sjmr_stage_main_1") && !isStageDbName("postgres") && !isStageDbName("sjmr_c_main"));
  assert.ok(isCompanyDbName("sjmr_c_main") && !isCompanyDbName("template1") && !isCompanyDbName("sjmr_c_x; drop"));
});

test("frozen company (move killed) opens again after recovery, no database service needed", () => {
  const root = tmp(); const dir = company(root, "a", { ...base, state: "frozen", frozenAt: "x", migrationGeneration: 1 });
  assert.throws(() => openPlan(path.join(dir, "pgdata")), (e) => e.code === "BOOKS_MOVING");
  const r = recoverUnfinishedMove(dir);
  assert.ok(r.actions.includes("descriptor back to ready"));
  assert.equal(openPlan(path.join(dir, "pgdata")).engine, "pglite");
  assert.equal(readDescriptor(dir).lastFailedMigration, 1);
});

test("publishing company with the folder already retired gets the folder back and remembers what to drop", () => {
  const root = tmp(); const ret = "pgdata-pglite-20261102-g1";
  const dir = company(root, "a", { ...base, state: "publishing", migrationGeneration: 1, database: "sjmr_c_a", stage: "sjmr_stage_a_1", retired: ret }, { pgdata: false, retired: ret });
  const r = recoverUnfinishedMove(dir);
  assert.ok(fs.existsSync(path.join(dir, "pgdata", "PG_VERSION")) && !fs.existsSync(path.join(dir, ret)));
  assert.deepEqual(r.pendingDrops.sort(), ["sjmr_c_a", "sjmr_stage_a_1"]);
  assert.deepEqual(readDescriptor(dir).pendingDrops.sort(), ["sjmr_c_a", "sjmr_stage_a_1"]);
  assert.equal(readDescriptor(dir).state, "ready");
});

test("M2: names written into storage.json by hand are never remembered or followed", () => {
  const root = tmp();
  const dir = company(root, "a", { ...base, state: "publishing", migrationGeneration: 1, database: "postgres", stage: "template1", retired: "../../evil" }, { pgdata: false });
  assert.throws(() => recoverUnfinishedMove(dir), (e) => e.code === "BOOKS_MOVE_UNRECOVERABLE", "no valid retired folder and no books folder: refuse, change nothing");
  assert.equal(readDescriptor(dir).state, "publishing");
  const dir2 = company(root, "b", { ...base, state: "frozen", migrationGeneration: 1, database: "postgres", stage: "template1" });
  assert.deepEqual(recoverUnfinishedMove(dir2).pendingDrops, []);
});

test("a running migration is not undone", () => {
  const root = tmp(); const dir = company(root, "a", { ...base, state: "frozen", migrationGeneration: 1 });
  const child = fs.openSync(path.join(dir, "migration.lock"), "w"); fs.writeSync(child, String(process.ppid)); fs.closeSync(child); // a live other pid
  assert.throws(() => recoverUnfinishedMove(dir), (e) => e.code === "BOOKS_MOVING");
  assert.equal(readDescriptor(dir).state, "frozen");
});

test("ready or native companies are left alone", () => {
  const root = tmp(); const dir = company(root, "a", { ...base, state: "ready" });
  assert.equal(recoverUnfinishedMove(dir), null);
});

test("updater plan no longer says 'recover first' for a move that can be undone", () => {
  const root = tmp(); company(root, "a", { ...base, state: "frozen", migrationGeneration: 1 });
  const p = planNativeUpdate(root, { role: "books-host", freeBytes: 1e12 });
  assert.equal(p.companies[0].action, "convert");
  assert.match(p.companies[0].reason, /undone first/);
});

test("M3: two companies naming one database are refused", () => {
  const root = tmp();
  const a = company(root, "a", { engine: "native", state: "native-live", native: { database: "sjmr_c_a" }, migrationGeneration: 1 });
  const b = company(root, "b", { engine: "native", state: "native-live", native: { database: "sjmr_c_a" }, migrationGeneration: 1 });
  assert.throws(() => assertDatabaseUnshared(a, "sjmr_c_a", [{ dir: a }, { dir: b }]), (e) => e.code === "NATIVE_DATABASE_SHARED");
  const c = company(root, "c", { engine: "native", state: "native-live", native: { database: "sjmr_c_c" }, migrationGeneration: 1 });
  assert.doesNotThrow(() => assertDatabaseUnshared(a, "sjmr_c_a", [{ dir: a }, { dir: c }]));
});

// ---- Review H1: program files used by the database service / elevated steps are not user-writable ----
import * as S from "./native-cluster-setup.mjs";

test("H1: reading icacls output", () => {
  assert.equal(S.writableByStandardUsers("C:\\SJMR\\node.exe BUILTIN\\Users:(I)(RX)\n   NT AUTHORITY\\SYSTEM:(I)(F)"), false);
  assert.equal(S.writableByStandardUsers("C:\\SJMR BUILTIN\\Users:(I)(OI)(CI)(M)"), true);
  assert.equal(S.writableByStandardUsers("x NT AUTHORITY\\Authenticated Users:(I)(OI)(CI)(M)"), true);
  assert.equal(S.writableByStandardUsers("x Everyone:(F)"), true);
  assert.equal(S.writableByStandardUsers("x BUILTIN\\Users:(OI)(CI)(RX,WD)"), true);
  assert.equal(S.writableByStandardUsers("x BUILTIN\\Administrators:(F)"), false);
});

test("H1: plan covers code only and leaves data folders alone", () => {
  const inst = tmp();
  for (const n of ["node.exe", "native-cluster-cli.mjs", "run.mjs", "notes.txt"]) fs.writeFileSync(path.join(inst, n), "");
  for (const n of ["pgsql", "node_modules", "books", "safety-copies", "PDF_SJMR"]) fs.mkdirSync(path.join(inst, n));
  const plan = S.programAclPlan(inst, path.join(inst, "pgsql", "bin"));
  const paths = plan.map((a) => path.basename(a[0])).sort();
  assert.deepEqual(paths, ["native-cluster-cli.mjs", "node.exe", "node_modules", "pgsql", "run.mjs"]);
  const pg = plan.find((a) => path.basename(a[0]) === "pgsql");
  assert.ok(pg.includes("*S-1-5-20:(OI)(CI)RX") && pg.includes("*S-1-5-32-545:(OI)(CI)RX") && pg.includes("/inheritance:r"));
  assert.ok(plan.every((a) => !a.some((x) => /^\*S-1-5-32-545:.*(F|M|W)$/.test(x))));
});

test("H1: the service is not set up while standard users can still change program files", async () => {
  const inst = tmp(); const root = tmp();
  fs.writeFileSync(path.join(inst, "node.exe"), ""); fs.mkdirSync(path.join(inst, "pgsql", "bin"), { recursive: true });
  const mk = (writable) => async (file, args) => {
    if (/initdb/.test(file)) { const d = args[1]; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "PG_VERSION"), "18\n"); fs.writeFileSync(path.join(d, "postgresql.conf"), ""); }
    if (/icacls/.test(file) && args.length === 1) return { ok: true, out: writable ? `${args[0]} BUILTIN\\Users:(I)(OI)(CI)(M)` : `${args[0]} BUILTIN\\Users:(RX)` };
    return { ok: true, out: "" };
  };
  const bad = await S.setupNativeCluster({ root, installDir: inst, bin: path.join(inst, "pgsql", "bin"), platform: "win32", user: "PC\\user", run: mk(true), sql: async () => "7431234567890123456" });
  assert.deepEqual([bad.ok, bad.step], [false, "program-files"]);
  assert.match(bad.error, /standard users can still change program files/);
  const root2 = tmp();
  const good = await S.setupNativeCluster({ root: root2, installDir: inst, bin: path.join(inst, "pgsql", "bin"), platform: "win32", user: "PC\\user", run: mk(false), sql: async () => "7431234567890123456" });
  assert.equal(good.ok, true, JSON.stringify(good));
});

test("L6: maint.pass is restricted while still empty, then the password is written", async () => {
  const inst = tmp(); const root = tmp();
  fs.mkdirSync(path.join(inst, "pgsql", "bin"), { recursive: true });
  let seen = null;
  const run = async (file, args) => {
    if (/initdb/.test(file)) { const d = args[1]; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "PG_VERSION"), "18\n"); fs.writeFileSync(path.join(d, "postgresql.conf"), ""); }
    if (/icacls/.test(file) && /maint\.pass$/.test(String(args[0])) && seen === null) seen = fs.existsSync(args[0]) ? fs.readFileSync(args[0], "utf8") : "(missing)";
    return { ok: true, out: "" };
  };
  const r = await S.setupNativeCluster({ root, installDir: inst, bin: path.join(inst, "pgsql", "bin"), platform: "win32", user: "PC\\user", run, sql: async () => "7431234567890123456" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(seen, "", "the first icacls on maint.pass saw an EMPTY file");
  assert.match(fs.readFileSync(path.join(S.nativeLayout(root, inst).dir, "maint.pass"), "utf8"), /\S/);
});

test("a stale lock whose pid was given to another program does not freeze the books (pid reuse after a crash)", async () => {
  const { lockFileAlive, LOCK_FRESH_MS } = await import("./storage-descriptor.mjs");
  const root = tmp(); const dir = company(root, "a", { ...base, state: "frozen", migrationGeneration: 1 });
  const lockPath = path.join(dir, "migration.lock");
  fs.writeFileSync(lockPath, String(process.ppid)); // a pid that is running now, but not a mover of these books
  const old = new Date(Date.now() - LOCK_FRESH_MS - 60_000);
  fs.utimesSync(lockPath, old, old); // nobody has touched the lock for longer than a running move would
  assert.equal(lockFileAlive(lockPath), false);
  assert.ok(recoverUnfinishedMove(dir), "the unfinished move is undone");
  assert.equal(readDescriptor(dir).state, "ready");
  fs.writeFileSync(lockPath, String(process.ppid)); // fresh lock + live pid = still a running move
  assert.equal(lockFileAlive(lockPath), true);
});
