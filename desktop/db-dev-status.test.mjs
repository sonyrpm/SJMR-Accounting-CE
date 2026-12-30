import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { copiesSummary, folderSize, parseScQc, parseScQuery, readClusterInfo, serviceInfo, SERVICE_NAME } from "./db-dev-status.mjs";

test("cluster info never carries a password and app.pass/maint.pass are never read", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-dbst-"));
  const dir = path.join(root, "books", "native");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "cluster.json"), JSON.stringify({ host: "127.0.0.1", port: 54318, user: "sjmr_app", clusterId: "7412345678901234567", pgVersion: "18.6", password: "leak-me" }));
  fs.writeFileSync(path.join(dir, "app.pass"), "APP-SECRET-1234567890123456\n");
  fs.writeFileSync(path.join(dir, "maint.pass"), "MAINT-SECRET-123456789012345\n");
  const info = readClusterInfo(root);
  assert.equal(info.port, 54318);
  assert.equal(info.user, "sjmr_app");
  const text = JSON.stringify(info);
  for (const bad of ["leak-me", "APP-SECRET", "MAINT-SECRET", "password"]) assert.equal(text.includes(bad), false, bad);
  assert.equal(readClusterInfo(fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-dbst-none-"))), null);
});

test("sc.exe output is parsed; non-Windows reports not supported without running anything", async () => {
  assert.equal(parseScQuery("SERVICE_NAME: SJMR-PostgreSQL\n        STATE              : 4  RUNNING \n"), "RUNNING");
  assert.deepEqual(parseScQc("        START_TYPE         : 2   AUTO_START  (DELAYED)\r\n        SERVICE_START_NAME : NT AUTHORITY\\NetworkService\r\n"), { startType: "AUTO_START  (DELAYED)", account: "NT AUTHORITY\\NetworkService", binaryPath: "" });
  assert.equal(parseScQc("        BINARY_PATH_NAME   : \"C:\\x\\pg_ctl.exe\" runservice -N \"SJMR-PostgreSQL\" -D \"C:\\x\\pg18\"\r\n").binaryPath, "\"C:\\x\\pg_ctl.exe\" runservice -N \"SJMR-PostgreSQL\" -D \"C:\\x\\pg18\"");
  let called = 0;
  const off = await serviceInfo("linux", async () => { called++; return { ok: true, out: "" }; });
  assert.equal(off.supported, false);
  assert.equal(called, 0);
  const calls = [];
  const on = await serviceInfo("win32", async (f, args) => { calls.push([f, ...args]); return args[0] === "query" ? { ok: true, out: "STATE : 1 STOPPED" } : { ok: true, out: "START_TYPE : 2 AUTO_START\nSERVICE_START_NAME : NT AUTHORITY\\NetworkService" }; });
  assert.deepEqual(on, { name: SERVICE_NAME, supported: true, state: "STOPPED", startType: "AUTO_START", account: "NT AUTHORITY\\NetworkService", binaryPath: "" });
  assert.deepEqual(calls.map((c) => c[1]), ["query", "qc"], "read-only sc commands only");
  const missing = await serviceInfo("win32", async () => ({ ok: false, out: "" }));
  assert.equal(missing.state, "NOT INSTALLED");
});

test("folder size and copies summary", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-dbst-size-"));
  fs.mkdirSync(path.join(d, "a"));
  fs.writeFileSync(path.join(d, "x"), "12345");
  fs.writeFileSync(path.join(d, "a", "y"), "123");
  assert.deepEqual(folderSize(d), { bytes: 8, partial: false });
  const c = copiesSummary([{ name: "old", size: 10, at: "2026-10-01T00:00:00Z", file: "/x" }, { name: "new", size: 20, at: "2026-10-31T00:00:00Z" }], { keep: undefined, folder: "/f", state: { copyLastAt: "t", copyLastOk: null } });
  assert.equal(c.count, 2);
  assert.equal(c.totalBytes, 30);
  assert.equal(c.keep, 4);
  assert.equal(c.latest[0].name, "new");
  assert.equal(Object.hasOwn(c.latest[0], "file"), false);
  assert.equal(c.lastOk, null);
});

test("books-server exposes /__desktop/db-status with the perf gate and only reads", () => {
  const src = fs.readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");
  const i = src.indexOf('url.pathname === "/__desktop/db-status"');
  assert.ok(i > 0);
  assert.match(src.slice(i, i + 400), /!requestHostTrusted\(req\) && actorRole\(req\) !== "SUPERADMIN"/);
  const fn = src.slice(src.indexOf("export async function databaseStatus"), src.indexOf("function perfSnapshotLite"));
  assert.doesNotMatch(fn, /app\.pass|maint\.pass|password|readNativeConnection|nativeConnection\(/);
  assert.doesNotMatch(fn, /insert |update |delete |drop |makeSafetyCopy|repair/i);
});

test("db-status on real PGlite books: gate, engine, size, no secrets", async () => {
  const { closeBooks, handleBooksRequest, initBooks, rememberLicense } = await import("./books-server.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-dbst-live-"));
  const prev = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = "host-token-dbst";
  const res = () => ({ statusCode: 0, body: "", setHeader() {}, end(t) { this.body = t; } });
  const req = (headers, ip = "127.0.0.1") => ({ method: "GET", headers, socket: { remoteAddress: ip }, on() { return this; } });
  try {
    rememberLicense({ state: "active", canPost: true, maxClients: 0, maxCompanies: 0, modules: null, expiresAt: null, trialEndsAt: null, nextCheckAt: null, offlineUntil: null });
    await initBooks(root);
    const denied = res();
    await handleBooksRequest(req({}), denied, new URL("http://127.0.0.1/__desktop/db-status"), 18765);
    assert.equal(denied.statusCode, 403);
    const ok = res();
    await handleBooksRequest(req({ "x-sjmr-host-token": "host-token-dbst" }), ok, new URL("http://127.0.0.1/__desktop/db-status"), 18765);
    assert.equal(ok.statusCode, 200);
    const b = JSON.parse(ok.body);
    assert.equal(b.engine, "pglite");
    assert.equal(b.server.connected, true);
    assert.ok(b.server.version);
    assert.ok(b.pglite.bytes > 0);
    assert.equal(b.copies.keep, 4);
    assert.equal(typeof b.queueLength, "number");
    assert.equal(/password|app\.pass|maint\.pass/i.test(ok.body), false);
  } finally {
    await closeBooks();
    if (prev === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN; else process.env.SJMR_HOST_OPEN_TOKEN = prev;
  }
});
