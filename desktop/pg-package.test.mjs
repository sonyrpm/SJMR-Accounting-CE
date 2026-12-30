// The "Database engine" controller on the main PC (option B): check, download, pick a file, install, and who may ask.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createPgPackage, infoFrom, pgPackageRequest } from "./pg-package.mjs";
import { appendCliLog } from "./native-cli-log.mjs";

const BYTES = Buffer.alloc(1_500_000, 3);
const SHA = createHash("sha256").update(BYTES).digest("hex");
const ANSWER = { ok: true, version: "18.6-1", size: BYTES.length, sha256: SHA, build: "abc1234" };
const ID = { installId: "i-1", licenseId: "l-1" };

function env() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-pgctl-"));
  const dir = path.join(base, "updates"); const install = path.join(base, "install"); const root = path.join(base, "data");
  fs.mkdirSync(install, { recursive: true });
  return { base, dir, install, root };
}
function fetcher({ info = ANSWER, infoStatus = 200, file = BYTES, fileStatus = 200, calls = [] } = {}) {
  return async (url, init = {}) => {
    calls.push({ url: String(url), range: init.headers && init.headers.range, body: init.body });
    if (String(url).endsWith("/v1/pg/info")) return new Response(JSON.stringify(infoStatus === 200 ? info : { ok: false }), { status: infoStatus });
    const range = init.headers && init.headers.range;
    if (range) { const start = Number(/bytes=(\d+)-/.exec(range)[1]); return new Response(file.subarray(start), { status: 206 }); }
    return new Response(file, { status: fileStatus });
  };
}
const make = (e, over = {}) => createPgPackage({ api: "https://x.example", licence: () => ID, dir: e.dir, installDir: e.install, root: e.root, platform: "win32", ...over });

test("the announced package must be complete and the local file name is built here", () => {
  assert.equal(infoFrom(ANSWER).name, "SJMR-PostgreSQL-Package-18.6-1.zip");
  assert.equal(infoFrom({ ...ANSWER, sha256: "zz" }), null);
  assert.equal(infoFrom({ ...ANSWER, size: 10 }), null);
  assert.equal(infoFrom({ ...ANSWER, version: "../x" }), null);
  assert.equal(infoFrom({ ...ANSWER, ok: false }), null);
});

test("check: the licence server's answers become plain states", async () => {
  const e = env();
  try {
    assert.equal((await make(e, { fetchImpl: fetcher() }).check()).state.status, "available");
    assert.match((await make(e, { fetchImpl: fetcher({ infoStatus: 403 }) }).check()).error, /server refused/);
    assert.match((await make(e, { fetchImpl: fetcher({ infoStatus: 404 }) }).check()).error, /not published yet/);
    assert.match((await make(e, { licence: () => null, fetchImpl: fetcher() }).check()).error, /no package server/);
    assert.match((await make(e, { fetchImpl: fetcher({ info: { ok: true, version: "x" } }) }).check()).error, /could not be used/);
    assert.match((await make(e, { fetchImpl: async () => { throw new Error("down"); } }).check()).error, /could not be reached/);
  } finally { fs.rmSync(e.base, { recursive: true, force: true }); }
});

test("download: the file is checked against the announced SHA-256; a wrong one is deleted; a cut one resumes", async () => {
  const e = env();
  try {
    const calls = [];
    const pg = make(e, { fetchImpl: fetcher({ calls }) });
    await pg.check();
    assert.equal(pg.download().ok, true);
    await pg.whenIdle();
    assert.equal(pg.status().status, "ready");
    assert.equal(fs.readFileSync(path.join(e.dir, "SJMR-PostgreSQL-Package-18.6-1.zip")).length, BYTES.length);
    assert.ok(!JSON.stringify(calls.map((c) => c.body)).includes("password"));
    // a second check finds the finished file and does not download again
    const again = make(e, { fetchImpl: fetcher() });
    assert.equal((await again.check()).state.status, "ready");
    // wrong content
    const e2 = env();
    const bad = make(e2, { fetchImpl: fetcher({ file: Buffer.alloc(BYTES.length, 9) }) });
    await bad.check(); bad.download(); await bad.whenIdle();
    assert.equal(bad.status().status, "available");
    assert.match(bad.status().error, /does not match its SHA-256/);
    assert.equal(fs.existsSync(path.join(e2.dir, "SJMR-PostgreSQL-Package-18.6-1.zip.part")), false, "the wrong file was deleted");
    // cut short, then resumed from where it stopped
    const e3 = env();
    fs.mkdirSync(e3.dir, { recursive: true });
    fs.writeFileSync(path.join(e3.dir, "SJMR-PostgreSQL-Package-18.6-1.zip.part"), BYTES.subarray(0, 700_000));
    const calls3 = [];
    const resume = make(e3, { fetchImpl: fetcher({ calls: calls3 }) });
    await resume.check(); resume.download(); await resume.whenIdle();
    assert.equal(resume.status().status, "ready");
    assert.equal(calls3.at(-1).range, "bytes=700000-");
    fs.rmSync(e2.base, { recursive: true, force: true }); fs.rmSync(e3.base, { recursive: true, force: true });
  } finally { fs.rmSync(e.base, { recursive: true, force: true }); }
});

test("a package file the developer sent is accepted only with the right SHA-256", async () => {
  const e = env();
  try {
    const file = path.join(e.base, "from-mail.zip");
    fs.writeFileSync(file, BYTES);
    const online = make(e, { fetchImpl: fetcher() });
    assert.equal((await online.useFile(file)).ok, true);
    assert.equal(online.status().source, "file");
    fs.writeFileSync(file, Buffer.alloc(BYTES.length, 4));
    const refused = await make(e, { fetchImpl: fetcher() }).useFile(file);
    assert.match(refused.error, /does not match/);
    // the refusal says which file and which package were compared: 12 characters of each hash, never the whole value
    const shown = refused.error.match(/[0-9a-f]{12}\.\.\./g) || [];
    assert.equal(shown.length, 2, "both short hashes are shown");
    assert.doesNotMatch(refused.error, /[0-9a-f]{20}/, "no long hash in the message");
    assert.match(refused.error, /The licence is offered: /);
    assert.match((await make(e, { fetchImpl: fetcher() }).useFile(path.join(e.base, "nothing.txt"))).error, /\.zip/);
    const offline = make(e, { fetchImpl: async () => { throw new Error("down"); } });
    fs.writeFileSync(file, BYTES);
    const noHash = await offline.useFile(file);
    assert.equal(noHash.needHash, true);
    assert.equal((await offline.useFile(file, "0".repeat(64))).ok, false);
    assert.equal((await offline.useFile(file, SHA.toUpperCase())).ok, true, "the typed hash is compared in lower case");
  } finally { fs.rmSync(e.base, { recursive: true, force: true }); }
});

test("install: needs Windows and a ready file, runs the elevated command with the hash, and reports the outcome in plain words", async () => {
  const e = env();
  try {
    const file = path.join(e.base, "pkg.zip"); fs.writeFileSync(file, BYTES);
    assert.match((await make(e, { platform: "linux", fetchImpl: fetcher() }).install()).error, /Windows main PC/);
    const commands = [];
    let code = 1223;
    const writeCliFailure = () => {
      const cliLog = path.join(e.root, "books", "native", "cli.log");
      fs.mkdirSync(path.dirname(cliLog), { recursive: true });
      fs.appendFileSync(cliLog, "2026-11-04T14:53:33.964Z [native-setup] FAILED step=service the database service SJMR-PostgreSQL already runs the books of another install (C:\\Users\\user\\AppData\\Local\\SJMRAccounting\\books\\native\\pg18). Uninstall that copy first, or install to the same folder. Nothing was changed.\n");
    };
    const pg = make(e, { fetchImpl: fetcher(), run: async (cmd) => { commands.push(cmd); if (code === 20) writeCliFailure(); if (code === 0) { for (const rel of ["postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore", "pg_controldata", "pg_amcheck", "psql"]) { fs.mkdirSync(path.join(e.install, "pgsql", "bin"), { recursive: true }); fs.writeFileSync(path.join(e.install, "pgsql", "bin", `${rel}.exe`), "x"); } fs.writeFileSync(path.join(e.install, "database-engine.json"), '{"schema":1,"defaultEngine":"native","preview":true}'); } return { code }; } });
    assert.match((await pg.install()).error, /No package is ready/);
    await pg.useFile(file);
    const refused = await pg.install();
    assert.match(refused.error, /Windows permission was not given/);
    assert.equal(pg.status().status, "ready", "a refused prompt leaves the package ready for another try");
    assert.match(commands[0], /install-package/);
    assert.ok(commands[0].includes(SHA), "the expected hash goes to the elevated step");
    assert.match(commands[0], /-Verb RunAs/);
    code = 5;
    assert.match((await pg.install()).error, /code 5\)\. Nothing was changed/);
    // Another copy of the program owns the Windows service: the answer offers the takeover; the elevated flag is sent only when asked for.
    code = 20;
    const mark0 = commands.length;
    const offered = await pg.install();
    assert.equal(offered.ok, false);
    assert.deepEqual(offered.takeServiceOffer, { other: "C:\\Users\\user\\AppData\\Local\\SJMRAccounting\\books\\native\\pg18" });
    assert.equal(commands[mark0].includes("take-service"), false, "the first try never takes the service");
    await pg.install({ takeService: true });
    assert.match(commands[mark0 + 1], /--take-service "yes"/);
    code = 0;
    const done = await pg.install();
    assert.equal(done.ok, true);
    assert.equal(pg.status().installed, true);
    assert.equal(pg.status().engine, "native");
    assert.match((await pg.install()).error, /already installed/);
  } finally { fs.rmSync(e.base, { recursive: true, force: true }); }
});

test("who may ask: an Administrator on the main PC; everything but the status needs the PostgreSQL permission", async () => {
  const e = env();
  try {
    const pg = make(e, { fetchImpl: fetcher() });
    const yes = { state: "active", canPost: true, modules: ["invoices", "postgresEngine"] };
    const no = { modules: null };
    for (const state of ["expired", "revoked", "verify-required", "none"]) {
      const refused = await pgPackageRequest(pg, { action: "install", role: "ADMIN", hostTrusted: true, licenceState: { ...yes, state, canPost: false } });
      assert.equal(refused.status, 403, `${state} never reaches installation even with the module permission`);
    }
    assert.equal((await pgPackageRequest(pg, { action: "status", role: "ADMIN", hostTrusted: false, licenceState: yes })).status, 403);
    assert.equal((await pgPackageRequest(pg, { action: "status", role: "SALES", hostTrusted: true, licenceState: yes })).status, 403);
    const status = await pgPackageRequest(pg, { action: "status", role: "ADMIN", hostTrusted: true, licenceState: no });
    assert.equal(status.status, 200); assert.equal(status.body.allowed, false);
    for (const action of ["check", "download", "use-file", "install"]) {
      const r = await pgPackageRequest(pg, { action, role: "ADMIN", hostTrusted: true, licenceState: no });
      assert.equal(r.status, 403, action); assert.match(r.body.error, /does not include PostgreSQL/);
    }
    assert.equal((await pgPackageRequest(pg, { action: "check", role: "SUPERADMIN", hostTrusted: true, licenceState: yes })).body.state.status, "available");
    assert.equal((await pgPackageRequest(pg, { action: "nope", role: "ADMIN", hostTrusted: true, licenceState: yes })).status, 400);
    assert.equal((await pgPackageRequest(pg, { action: "status", role: "ADMIN", hostTrusted: true, licenceState: { ...yes, moduleOff: ["postgresEngine"] } })).body.allowed, false, "a switch-off from the licence admin wins even with an active licence");
  } finally { fs.rmSync(e.base, { recursive: true, force: true }); }
});

// a test PC (2026-11-04): "The PostgreSQL setup stopped (code 20)" with no reason, and no log at all because books\native did not exist yet on that PC.
test("install: a failed setup shows the step's own reason from books\\native\\cli.log; the log is created for a setup on a fresh PC", async () => {
  const e = env();
  try {
    const file = path.join(e.base, "pkg.zip"); fs.writeFileSync(file, BYTES);
    const pg = make(e, { fetchImpl: fetcher(), run: async () => {
      appendCliLog(e.root, "--- install-package ---", { create: true });
      appendCliLog(e.root, "[native-setup] FAILED step=files The old PostgreSQL files could not be set aside (a file is in use). Close SJMR and stop the old database service.", { create: true });
      return { code: 20 };
    } });
    await pg.useFile(file);
    const r = await pg.install();
    assert.equal(r.ok, false);
    assert.match(r.error, /stopped at "files": The old PostgreSQL files could not be set aside/);
    assert.doesNotMatch(r.error, /code 20/, "no bare code when the step said why");
    assert.ok(fs.existsSync(path.join(e.root, "books", "native", "cli.log")), "the log exists on a fresh PC");
    // a step that is not an install does not create the folder by itself
    const root2 = path.join(e.base, "other"); fs.mkdirSync(root2, { recursive: true });
    appendCliLog(root2, "--- convert ---");
    assert.equal(fs.existsSync(path.join(root2, "books", "native")), false);
  } finally { fs.rmSync(e.base, { recursive: true, force: true }); }
});


test("package check preserves seat and licence rejection reasons instead of claiming PostgreSQL is missing", async () => {
  const e = env();
  try {
    for (const error of ["Seat is not active", "Licence is suspended", "This licence does not include PostgreSQL."]) {
      const pg = make(e, { fetchImpl: async () => new Response(JSON.stringify({ ok: false, error }), { status: 403 }) });
      assert.equal((await pg.check()).error, error);
    }
  } finally { fs.rmSync(e.base, { recursive: true, force: true }); }
});
