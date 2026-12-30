import assert from "node:assert/strict";
import test from "node:test";
import { bytesText, engineLabel, statusText, versionText, type DbStatus } from "./db-status.ts";

const base: DbStatus = {
  ok: true, engine: "native", open: true, company: "main", busy: false, switching: false, queueLength: 0, holderAgeMs: 0, inTransaction: false,
  server: { connected: true, version: "18.6", database: "sjmr_main", dbBytes: 9 * 1024 * 1024, ms: 3, error: "" },
  native: { service: { name: "SJMR-PostgreSQL", supported: true, state: "RUNNING", startType: "AUTO_START (DELAYED)", account: "NT AUTHORITY\\NetworkService" }, host: "127.0.0.1", port: 54318, user: "sjmr_app", clusterId: "7412345678901234567", pgVersion: "18.6", database: "sjmr_main", configFolder: "C:\\SJMR\\books\\native", dataFolder: "C:\\SJMR\\books\\native\\pg18", dataFolderFound: true, pgBin: "C:\\SJMR\\pgsql\\bin", pgBinFound: true },
  copies: { folder: "C:\\SJMR\\safety-copies", count: 1, totalBytes: 2048, latest: [{ name: "books-main-x.sjmrpg", size: 2048, at: "2026-10-31T10:00:00Z" }], keep: 4, lastAt: "2026-10-31T10:00:00Z", lastOk: true, lastError: "", lastFile: "books-main-x.sjmrpg" },
  checkedAt: "2026-10-31T10:01:00Z",
};

test("engine label and sizes", () => {
  assert.equal(engineLabel("native"), "PostgreSQL (native)");
  assert.equal(engineLabel("pglite"), "PGlite (built-in)");
  assert.equal(engineLabel(null), "Not open");
  assert.equal(bytesText(null), "—");
  assert.equal(bytesText(2048), "2.0 KB");
});

test("copied status shows the key facts and never a password", () => {
  const t = statusText({ ...base, server: { ...base.server, error: "password authentication failed: password=abc123" } });
  for (const want of ["PostgreSQL (native)", "SJMR-PostgreSQL", "RUNNING", "NetworkService", "127.0.0.1:54318", "18.6", "books\\native\\pg18", "pgsql\\bin", "kept: 4", "Queue: 0"]) assert.ok(t.includes(want), want);
  assert.equal(t.includes("abc123"), false);
  const p = statusText({ ...base, engine: "pglite", native: undefined, pglite: { dataFolder: "/d/pgdata", bytes: 100, partial: false } });
  assert.match(p, /PGlite folder: \/d\/pgdata · Size: 100 B/);
});

test("PGlite: version says PGlite and the internal database name is not shown", () => {
  const p = { ...base, engine: "pglite" as const, native: undefined, server: { ...base.server, version: "18.3", database: "postgres" }, pglite: { dataFolder: "/d", bytes: 1, partial: false } };
  assert.equal(versionText(p), "PGlite (PostgreSQL 18.3 compatible)");
  assert.equal(versionText(base), "18.6");
  const t = statusText(p);
  assert.match(t, /Engine version: PGlite \(PostgreSQL 18\.3 compatible\)/);
  assert.doesNotMatch(t, /Database: postgres/);
  assert.match(statusText(base), /Database: sjmr_main/);
});
