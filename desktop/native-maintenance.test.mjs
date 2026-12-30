import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { elevatedMaintenanceCommand, resultFolder, publicResult, requestNativeMaintenance, validCopyName } from "./native-maintenance.mjs";

const NAME = "books-main-2026-11-01T09-03-31Z.native.pgdump";

test("a restore may change an owner only while pg_restore runs", () => {
  const src = fs.readFileSync(new URL("./native-backup.mjs", import.meta.url), "utf8");
  const restore = src.slice(src.indexOf("export async function restoreNativeCopy"), src.indexOf("export async function testRestoreNativeCopy"));
  const grant = restore.indexOf("grant usage, create on schema public to sjmr_maint");
  const tool = restore.indexOf("pgTool(\"pg_restore\"");
  const revoke = restore.indexOf("revoke create on schema public from sjmr_maint");
  assert.ok(grant > 0 && tool > grant && revoke > tool);
  assert.match(restore, /set role sjmr_owner/);
  assert.match(restore, /grant usage, create on schema public to sjmr_app/);
  assert.match(restore, /grant usage on schema public to sjmr_maint/);
});

test("a PostgreSQL copy name is the file name only", () => {
  assert.equal(validCopyName(NAME), true);
  assert.equal(validCopyName("../" + NAME), false);
  assert.equal(validCopyName("C:\\safety\\" + NAME), false);
  assert.equal(validCopyName("books-main.pgdump"), false);
});

test("the administrator command carries no password", () => {
  const cmd = elevatedMaintenanceCommand("C:\\SJMR", "D:\\Data", "D:\\Data\\books", "main", NAME, "C:\\Temp\\sjmr-maint-x\\result.json", "test-copy");
  assert.match(cmd, /-Verb RunAs -Wait -PassThru/);
  assert.match(cmd, /test-copy/);
  assert.match(cmd, new RegExp(NAME.replace(/\./g, "\\.")));
  assert.doesNotMatch(cmd, /password|maint\.pass|PGPASSWORD/i);
});

test("off Windows, Test this copy does not start and changes nothing", async () => {
  let ran = 0;
  const out = await requestNativeMaintenance({ cmd: "test-copy", installDir: "C:\\SJMR", root: "D:\\Data", companyDir: "D:\\Data\\books", companyId: "main", name: NAME, platform: "linux", run: async () => { ran += 1; return { code: 0 }; } });
  assert.equal(ran, 0);
  assert.equal(out.ok, false);
  assert.match(out.error, /Developer screen/);
  assert.match(out.error, /Nothing was changed/);
});

test("a refused administrator prompt changes nothing", async () => {
  const out = await requestNativeMaintenance({
    cmd: "restore-copy", installDir: "C:\\SJMR", root: "D:\\Data", companyDir: "D:\\Data\\books", companyId: "main", name: NAME, platform: "win32",
    run: async () => ({ code: 1223 }),
  });
  assert.equal(out.ok, false);
  assert.match(out.error, /administrator permission was not given/);
  assert.doesNotMatch(JSON.stringify(out), /password/i);
});

test("the Developer screen shows the elevated result and drops the result file", async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "m6-"));
  let seen = "";
  const out = await requestNativeMaintenance({
    cmd: "test-copy", installDir: "C:\\SJMR", root: dataRoot, companyDir: path.join(dataRoot, "books"), companyId: "main", name: NAME, platform: "win32",
    run: async (command) => {
      const match = String(command).match(/--result "([^"]+)"/);
      assert.ok(match, command);
      seen = match[1];
      assert.ok(path.relative(resultFolder(dataRoot), match[1]).startsWith("run-"), "result lives under the data root (review M6), not in the elevated process temp");
      fs.mkdirSync(path.dirname(match[1]), { recursive: true });
      fs.writeFileSync(match[1], JSON.stringify({ ok: true, tables: 12, rows: 40, name: NAME, note: "Shown only. The open books were not changed.", error: "" }));
      return { code: 0 };
    },
  });
  assert.equal(out.ok, true);
  assert.equal(out.tables, 12);
  assert.match(out.note, /not changed/);
  assert.equal(fs.existsSync(seen), false, "result file removed");
  assert.equal(publicResult({ ok: false, error: "password=secret failed" }).error.includes("secret"), false);
});
