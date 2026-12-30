// Seen on a real PC: "The move stopped (code 20)". The elevated step's own words were lost in a hidden window, and a stopped database
// service only showed up after the Windows prompt. Now: the step writes its reason to books\native\cli.log and the program shows it; and the
// service / database answer is checked BEFORE the Windows prompt.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { appendCliLog, cliFailureReason, cliLogMark, cliLogPath } from "./native-cli-log.mjs";
import { checkNativeReady, defaultConnect, PREFLIGHT_DATABASE } from "./native-preflight.mjs";
import { requestNativeCompanyDb } from "./native-company-db.mjs";
import { main, EXIT } from "./native-cluster-cli.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-pf-"));
const withNative = (root) => { fs.mkdirSync(path.join(root, "books", "native"), { recursive: true }); fs.writeFileSync(path.join(root, "books", "native", "cluster.json"), "{}"); return root; };

test("the log: written only where books\\native exists, trimmed, one line per entry, and the reason of the newest failure after a mark is found", () => {
  const none = tmp();
  try {
    appendCliLog(none, "hello"); // nothing is created
    assert.equal(fs.existsSync(path.join(none, "books")), false, "no folder is made by a step or a test that runs before the database exists");
    assert.equal(cliFailureReason(none, 0), null);
  } finally { fs.rmSync(none, { recursive: true, force: true }); }
  const root = withNative(tmp());
  try {
    appendCliLog(root, "[native-setup] FAILED step=convert old problem");
    const mark = cliLogMark(root);
    assert.equal(cliFailureReason(root, mark), null, "an older failure is not shown for a new step");
    appendCliLog(root, "[native-setup] step preflight");
    appendCliLog(root, "[native-setup] FAILED step=convert the maintenance login did not work\nsecond line");
    const r = cliFailureReason(root, mark);
    assert.deepEqual(r, { step: "convert", text: "the maintenance login did not work second line" }, "a line break inside one entry is flattened into the same line");
    assert.equal(fs.readFileSync(cliLogPath(root), "utf8").split("\n").filter(Boolean).length, 3, "three entries are three lines");
    // trimming
    fs.writeFileSync(cliLogPath(root), "x".repeat(300 * 1024));
    appendCliLog(root, "[native-setup] FAILED step=convert after the trim");
    assert.ok(fs.statSync(cliLogPath(root)).size < 120 * 1024);
    assert.equal(cliFailureReason(root, 0).text, "after the trim");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("pre-flight: the database must be running and answering before any Windows prompt", async () => {
  const root = withNative(tmp());
  try {
    fs.writeFileSync(path.join(root, "books", "native", "cluster.json"), JSON.stringify({ schema: 1, host: "127.0.0.1", port: 54318, user: "sjmr_app", clusterId: "123456789" }));
    fs.writeFileSync(path.join(root, "books", "native", "app.pass"), "pw\n");
    const svc = (state) => async () => ({ supported: true, state });
    const ok = async () => undefined;
    const run = (state, connect = ok) => checkNativeReady({ root, platform: "win32", service: svc(state), connect });
    assert.deepEqual(await checkNativeReady({ root, platform: "linux" }), { ok: true, skipped: true });
    assert.equal((await run("NOT INSTALLED")).code, "SERVICE_MISSING");
    const stopped = await run("STOPPED");
    assert.equal(stopped.code, "SERVICE_NOT_RUNNING"); assert.match(stopped.error, /not running \(stopped\)[\s\S]*Windows Services[\s\S]*Nothing was changed/);
    assert.equal((await run("START_PENDING")).code, "SERVICE_STARTING");
    const deaf = await run("RUNNING", async () => { throw new Error("connect ECONNREFUSED 127.0.0.1:54318 password=zzz"); });
    assert.equal(deaf.code, "NO_ANSWER"); assert.match(deaf.error, /running but does not answer/); assert.doesNotMatch(deaf.error, /zzz/);
    assert.deepEqual(await run("RUNNING"), { ok: true });
    fs.rmSync(path.join(root, "books", "native", "app.pass"));
    assert.equal((await run("RUNNING")).code, "NO_LOGIN");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("wiring: the check runs before the elevated step for a new company", () => {
  const s = fs.readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");
  const create = s.slice(s.indexOf("if (goNative) {\n    const ready"), s.indexOf("await switchBooks(path.join(folder, \"pgdata\"));"));
  assert.ok(create.indexOf("nativeReadyCheck") < create.indexOf("nativeProvisioner("), "new company: checked before the Windows prompt");
});

test("a database service that belongs to ANOTHER SJMR copy is named, not 'start the service' (a start would not help)", async () => {
  const root = withNative(tmp());
  try {
    const mine = path.join(root, "books", "native", "pg18");
    const svc = (binaryPath, state = "STOPPED") => async () => ({ supported: true, state, binaryPath });
    const theirs = '"C:\\Users\\user\\AppData\\Local\\SJMRAccounting\\pgsql\\bin\\pg_ctl.exe" runservice -N "SJMR-PostgreSQL" -D "C:\\Users\\user\\AppData\\Local\\SJMRAccounting\\books\\native\\pg18" -w -o "-p 54318"';
    const other = await checkNativeReady({ root, platform: "win32", service: svc(theirs), connect: async () => undefined });
    assert.equal(other.code, "SERVICE_OTHER_INSTALL"); assert.match(other.error, /belongs to another SJMR copy \(C:\\Users\\user\\AppData\\Local\\SJMRAccounting\\books\\native\\pg18\)[\s\S]*Nothing was changed/);
    assert.equal((await checkNativeReady({ root, platform: "win32", service: svc(theirs, "RUNNING"), connect: async () => undefined })).code, "SERVICE_OTHER_INSTALL", "also while it runs");
    // the service of THIS copy (any case, forward slashes) is fine
    const ours = `"X:\\app\\pgsql\\bin\\pg_ctl.exe" runservice -N "SJMR-PostgreSQL" -D "${mine.replace(/\//g, "\\").toUpperCase()}"`;
    assert.equal((await checkNativeReady({ root, platform: "win32", service: svc(ours), connect: async () => undefined })).code, "SERVICE_NOT_RUNNING");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("the real connection asks for a database that exists (Hyper-V run 2026-11-04: it asked for \"sjmr_app\" and every check said the database did not answer)", async () => {
  const seen = [];
  const client = async (opts) => { seen.push(opts); return { query: async (q) => ({ q }), end: async () => undefined }; };
  // the login file carries no database, exactly like readNativeConnection's result
  await defaultConnect({ host: "127.0.0.1", port: 54318, user: "sjmr_app", password: "x" }, 5000, client);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].database, "template1", "never left empty: the pg client would use the user name");
  assert.equal(PREFLIGHT_DATABASE, "template1");
  assert.equal(seen[0].user, "sjmr_app");
  assert.equal(seen[0].connectionTimeoutMillis, 5000);
  // a database set by the caller's login object cannot send the check to a database the app role may not open
  await defaultConnect({ host: "127.0.0.1", port: 54318, user: "sjmr_app", password: "x", database: "postgres" }, 5000, client);
  assert.equal(seen[1].database, "template1");
  // the connection is closed even when the query fails
  let ended = 0;
  await assert.rejects(defaultConnect({ user: "sjmr_app" }, 1000, async () => ({ query: async () => { throw new Error("boom"); }, end: async () => { ended++; } })), /boom/);
  assert.equal(ended, 1);
});


test("Free refuses the old database conversion commands", async () => {
  for (const action of ["convert", "switch-back"]) {
    assert.equal((await import("./native-cluster-cli.mjs")).parseArgs([action, "--root", "books", "--install", "x", "--company-dir", "company", "--company", "c1"]).ok, false);
  }
});
