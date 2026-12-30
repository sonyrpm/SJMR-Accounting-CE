// Pre-merge review finding 4 (2026-11-04): the licence permission postgresEngine is checked on the server for every path that creates a
// PostgreSQL company or moves one to it (new company, first company, move, the old add-postgresql endpoint). Existing PostgreSQL companies are
// never touched by it. The Developer (SuperAdmin on the trusted main PC) is exempt.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as BS from "./books-server.mjs";

const lic = (modules) => ({ state: "active", canPost: true, maxClients: 0, maxCompanies: 0, modules, expiresAt: null, trialEndsAt: null, nextCheckAt: null, offlineUntil: null });
// Fix 761: PostgreSQL is the default database. Only a list that carries the V8 mark and does not tick it is limited to Standard (PGlite).
const WITH = lic(["postgresEngine", "licenceV8"]);
const WITHOUT = lic(["settings", "licenceV8"]);

test("nativeEntitled: the licence permission, or the Developer on the trusted main PC", () => {
  const e = (role, hostTrusted, l) => BS.nativeEntitled({ role, hostTrusted, lic: l });
  for (const role of ["ADMIN", "ACCOUNTANT", "SALES", "VIEWER", ""]) {
    assert.equal(e(role, true, WITH), true, `${role} with the permission`);
    assert.equal(e(role, true, WITHOUT), false, `${role} without it`);
    assert.equal(e(role, false, WITHOUT), false);
  }
  assert.equal(e("SUPERADMIN", true, WITHOUT), true, "the Developer on the main PC is exempt");
  assert.equal(e("SUPERADMIN", false, WITHOUT), false, "a remote caller claiming SuperAdmin is not exempt");
  assert.equal(e("ADMIN", true, lic(null)), true, "an all-modules list has PostgreSQL (it is the default)");
  assert.equal(e("ADMIN", true, lic(["settings"])), true, "a list saved before the V8 mark has PostgreSQL (nobody loses it)");
  assert.equal(e("ADMIN", true, { ...WITH, moduleOff: ["postgresEngine"] }), false, "switched off on this PC");
});

function pcWithPostgresFiles() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-ent-"));
  const inst = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-ent-inst-"));
  fs.writeFileSync(path.join(inst, "database-engine.json"), '{"schema":1,"defaultEngine":"native","preview":true}');
  fs.mkdirSync(path.join(inst, "pgsql", "bin"), { recursive: true });
  for (const b of ["postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore", "pg_controldata", "pg_amcheck", "psql"]) fs.writeFileSync(path.join(inst, "pgsql", "bin", b), "");
  return { root, inst };
}

test("a new company without the permission is created on the standard database (with a note); with it, or as the Developer, PostgreSQL is asked for", async () => {
  const { root, inst } = pcWithPostgresFiles();
  const saved = { ...process.env };
  process.env.SJMR_ENGINE_INSTALL_DIR = inst;
  delete process.env.SJMR_NATIVE_CONN; delete process.env.SJMR_NATIVE_ENGINE;
  const calls = [];
  BS.setNativeProvisionerForTests(async ({ companyId }) => { calls.push(companyId); return { ok: false, code: "CREATE_DB_FAILED", error: "stop here (test)" }; });
  BS.setNativeReadyCheckForTests(async () => ({ ok: true }));
  try {
    BS.rememberLicense(WITH);
    await BS.initBooks(root);
    BS.rememberLicense(WITHOUT);
    const made = await BS.createCompany({ name: "No Permission Co", country: "AE" }, null);
    assert.equal(calls.length, 0, "PostgreSQL was NOT asked for");
    assert.match(made.engineNote, /not included in this licence[\s\S]*standard database/);
    const dir = path.join(root, "books", "companies", made.id);
    const sj = path.join(dir, "storage.json");
    assert.ok(!fs.existsSync(sj) || JSON.parse(fs.readFileSync(sj, "utf8")).engine !== "native", "the company is not a PostgreSQL company");
    await BS.abortCompany(); // cancel the pending company so the next one can be made
    // with the permission: the PostgreSQL step runs (it stops here on purpose)
    BS.rememberLicense(WITH);
    await assert.rejects(BS.createCompany({ name: "Permitted Co", country: "AE" }, null), /stop here/);
    assert.equal(calls.length, 1);
    // the Developer without the permission: also asked for
    BS.rememberLicense(WITHOUT);
    await assert.rejects(BS.createCompany({ name: "Developer Co", country: "AE" }, null, { developer: true }), /stop here/);
    assert.equal(calls.length, 2);
  } finally {
    BS.setNativeProvisionerForTests(null); BS.setNativeReadyCheckForTests(null);
    await BS.closeBooks().catch(() => {});
    process.env = saved;
    fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(inst, { recursive: true, force: true });
  }
});

test("wiring: the move route, the first-company step and the old add-postgresql endpoint all check it on the server", () => {
  const s = fs.readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");
  const first = s.slice(s.indexOf("async function ensureFirstCompanyEngine"), s.indexOf("async function ensureFirstCompanyEngine") + 2500);
  assert.match(first, /!postgresAllowed\(currentLicense\(\)\)\) return;/);
  assert.match(s, /\{ developer: String\(actorRole\(req\) \|\| ""\)\.toUpperCase\(\) === "SUPERADMIN" && requestHostTrusted\(req\) \}/, "the create route passes the Developer flag");
});

test("first setup honors an explicit PGlite choice even when PostgreSQL is installed, and refuses an unlicensed PostgreSQL choice", async () => {
  const { root, inst } = pcWithPostgresFiles();
  const saved = { ...process.env }, calls = [];
  process.env.SJMR_ENGINE_INSTALL_DIR = inst;
  process.env.SJMR_HOST_OPEN_TOKEN = "first-selection-test";
  delete process.env.SJMR_NATIVE_CONN; delete process.env.SJMR_NATIVE_ENGINE;
  BS.setNativeProvisionerForTests(async () => { calls.push(true); return { ok: false, error: "Unexpected native provisioning" }; });
  const call = async engine => {
    const body = { action: "start", profile: { name: "Chosen books", country: "AE", databaseEngine: engine } };
    const req = { method: "POST", headers: { "x-sjmr-host-token": "first-selection-test" }, socket: { remoteAddress: "127.0.0.1" }, on(ev, fn) { if(ev === "data") fn(Buffer.from(JSON.stringify(body))); if(ev === "end") fn(); } };
    const res = { statusCode: 0, body: "", setHeader() {}, end(t) { this.body = String(t); } };
    await BS.handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/first-company"), 18765);
    return res;
  };
  try {
    await BS.initBooks(root); BS.rememberLicense(WITH);
    const standard = await call("pglite"); assert.equal(standard.statusCode, 200, standard.body);
    assert.equal(calls.length, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "books/first-company.json"), "utf8")).draft.databaseEngine, "pglite");
    BS.rememberLicense(WITHOUT);
    const refused = await call("native"); assert.notEqual(refused.statusCode, 200);
    assert.match(refused.body, /licence does not include PostgreSQL/); assert.equal(calls.length, 0);
  } finally {
    BS.setNativeProvisionerForTests(null); await BS.closeBooks().catch(() => {}); process.env = saved;
    fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(inst, { recursive: true, force: true });
  }
});
