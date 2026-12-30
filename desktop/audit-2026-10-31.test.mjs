// External audit 2026-10-31 (BUG-01..08) checked against current main. Source-shape tests where the path needs Windows or a live
// native company; behaviour tests where it can run here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const src = (f) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
const server = src("./books-server.mjs");
const fnBody = (text, start, len = 2500) => text.slice(text.indexOf(start), text.indexOf(start) + len);

test("BUG-01: native copies/repair/check get the pg tools folder (<install>/pgsql/bin or SJMR_PG_BIN)", async () => {
  assert.match(server, /export function nativeConnectionWithTools\(root\) \{\s+return \{ \.\.\.nativeConnection\(root\), pgBin: process\.env\.SJMR_PG_BIN \|\| path\.join\(installRoot\(root\), "pgsql", "bin"\) \};/);
  assert.match(server, /repairNativeCompany\(\{ admin, connection: nativeConnectionWithTools\(root\)/);
  assert.match(server, /checkNativeCompany\(\{ connection: nativeConnectionWithTools\(root\)/);
  assert.match(server, /openNativeConn = \{ \.\.\.connection, pgBin: process\.env\.SJMR_PG_BIN \|\| path\.join\(installRoot\(root\), "pgsql", "bin"\) \}/);
  const { pgTool } = await import("./native-backup.mjs");
  const saved = process.env.SJMR_PG_BIN; delete process.env.SJMR_PG_BIN;
  try {
    assert.throws(() => pgTool("pg_dump", {}), /not installed/);
    assert.equal(path.basename(path.dirname(pgTool("pg_dump", { pgBin: path.join("X", "pgsql", "bin") }))), "bin");
  } finally { if (saved !== undefined) process.env.SJMR_PG_BIN = saved; }
});

test("BUG-02: native copies listed with size; Backup screen shows them for a native company", async () => {
  const { listNativeCopies, nativeCopyName, copiesDir } = await import("./native-backup.mjs");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "audit-"));
  fs.mkdirSync(copiesDir(folder), { recursive: true });
  fs.writeFileSync(path.join(copiesDir(folder), nativeCopyName("main")), "abcde");
  const list = listNativeCopies(folder, "main");
  assert.equal(list.length, 1); assert.equal(list[0].size, 5); assert.match(list[0].at, /^\d{4}-/);
  fs.rmSync(folder, { recursive: true, force: true });
  const ps = fnBody(server, "function protectionStatus(root)", 1200);
  assert.match(ps, /openEngine === "native" \? listNativeCopies\(folder, id\) : \[\]\), \.\.\.listSafetyCopies\(folder, id\)/);
  assert.match(ps, /\.map\(\(\{ name, size, at \}\) => \(\{ name, size, at \}\)\)/);
});

test("BUG-03: makeSafetyCopy checks busy before the native branch and reads settings on the read pool", () => {
  const f = fnBody(server, "export async function makeSafetyCopy(");
  const busy = f.indexOf("if (switching || txSession || pgInTx)");
  assert.ok(busy > 0 && busy < f.indexOf('if (openEngine === "native")'));
  assert.equal(f.split("if (switching || txSession || pgInTx)").length, 2, "one busy check for both engines");
  assert.match(f, /pg\.read\(encSql\)/);
});

test("BUG-04: uninstall keeps books (cluster + connection files in books\\native) and a legacy native folder, and stops PostgreSQL first", () => {
  const nsi = src("./installer/sjmr-installer.nsi");
  const rd = fnBody(nsi, "Function un.RemoveDirKeepBooks", 1200);
  assert.match(rd, /StrCmp \$1 "books" rdf_next/); assert.match(rd, /StrCmp \$1 "native" rdf_next/);
  const un = nsi.slice(nsi.indexOf('Section "Uninstall"'));
  const stop = un.indexOf("sc.exe delete SJMR-PostgreSQL");
  assert.ok(stop > 0 && stop < un.indexOf("Call un.RemoveDirKeepBooks"));
  assert.match(un, /Name='postgres\.exe' OR Name='pg_ctl\.exe'[\s\S]{0,200}\$INSTDIR\\pgsql\\[\s\S]{0,120}taskkill\.exe \/PID/);
});

test("BUG-04: connection files live under books\\native (231d9b9)", async () => {
  const { nativeDir } = await import("./native-cluster-config.mjs");
  assert.equal(nativeDir("R"), path.join("R", "books", "native"));
});

test("BUG-07: reader session setup is awaited once per connection before its first query", async () => {
  const eng = src("./books-native-engine.mjs");
  assert.doesNotMatch(eng, /pool\?\.on\("connect"/);
  assert.match(eng, /if \(!readerReady\.has\(c\)\) \{\s+try \{ await c\.query\(READER_SQL\); await inspectConnection\(c\); readerReady\.add\(c\); \} catch \(e\) \{ c\.release\(/);
  assert.match(eng, /READER_SQL = `[^`]*default_transaction_read_only = on`/);
});

test("BUG-08: freeze pauses schema DDL on raw SQL; lanQuery handles BOOKS_GENERATION and FIRST_NATIVE_WRITE", async () => {
  const { sqlGateKind } = await import("./books-server.mjs");
  assert.deepEqual(sqlGateKind("create table if not exists x (a int)"), { write: false, ddl: true });
  assert.deepEqual(sqlGateKind("alter table x add column if not exists b int"), { write: false, ddl: true });
  assert.deepEqual(sqlGateKind("insert into x values (1)"), { write: true, ddl: false });
  assert.deepEqual(sqlGateKind("select 1"), { write: false, ddl: false });
  assert.match(server, /export function booksRequestGate\(req, \{ write, ddl = false \}\) \{\s+if \(migrationFreeze && \(write \|\| ddl\)\)/);
  assert.match(server, /booksRequestGate\(req, sqlGateKind\(body\.text\)\)/);
  const lan = fs.readFileSync(new URL("../src/lib/lan-sql.ts", import.meta.url), "utf8");
  const q = lan.slice(lan.indexOf("export async function lanQuery"), lan.indexOf("export function isLanSql"));
  assert.match(q, /BOOKS_GENERATION[\s\S]*window\.location\.replace\("\/login"\)/);
  assert.match(q, /FIRST_NATIVE_WRITE[\s\S]*confirmFirstNativeWrite\(headers\)\) \(\{ res, body \} = await sendOnce\(\)\)/);
  assert.match(fs.readFileSync(new URL("../src/lib/server-fn-client.ts", import.meta.url), "utf8"), /export async function confirmFirstNativeWrite/);
});
