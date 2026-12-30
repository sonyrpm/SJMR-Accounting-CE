// Sandbox run 2026-11-02: "verify: permission denied to terminate process" in the second move. The maintenance role is not a superuser, so
// pg_terminate_backend on a server-owned background worker (autovacuum on a freshly loaded database) is refused. Only client sessions may be ended.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

test("every database-wide pg_terminate_backend in the restore code carries the filter", () => {
  for (const f of ["native-backup.mjs"]) {
    const src = fs.readFileSync(path.join(here, f), "utf8");
    const lines = src.split("\n").filter((l) => /pg_terminate_backend\(pid\)/.test(l));
    assert.ok(lines.length >= 1, `${f} has such a query`);
    for (const l of lines) assert.match(l, /backend_type\s*=\s*'client backend'/, `${f}: ${l.trim().slice(0, 90)}`);
  }
});

test("restore: the runtime role may create in schema public while pg_restore changes owners to it", () => {
  const src = fs.readFileSync(path.join(here, "native-backup.mjs"), "utf8");
  const i = src.indexOf('"set role sjmr_owner"');
  const j = src.indexOf('"reset role"', i);
  assert.ok(i > 0 && j > i);
  const before = src.slice(i, j);
  assert.match(before, /grant usage, create on schema public to sjmr_maint/);
  assert.match(before, /grant usage, create on schema public to sjmr_app/, "ALTER ... OWNER TO sjmr_app needs CREATE for the new owner");
  assert.ok(src.indexOf("pg_restore", j) > j || src.indexOf('pgTool("pg_restore"', j) > j, "the grant comes before pg_restore runs");
});
