// Audit item 3: the Windows copy-and-restore check script (logic only; the real run needs a PostgreSQL cluster and administrator rights).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { main, parseArgs } from "./native-copy-check.mjs";

function company() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ncc-"));
  const dir = path.join(root, "books", "companies", "c1");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "storage.json"), JSON.stringify({ companyId: "c1", engine: "native", state: "native-live", native: { database: "sjmr_c_c1_aaaaaa", clusterId: "1234567" } }));
  return { root, dir };
}
const run = async (argv, deps) => { const out = []; const code = await main(argv, { log: (l) => out.push(l), connection: { host: "127.0.0.1", port: 1, user: "sjmr_app", password: "x".repeat(24) }, ...deps }); return { code, out: JSON.parse(out.join("")) }; };

test("arguments: all four are required", () => {
  assert.equal(parseArgs(["--root", "a", "--install", "b", "--company", "c"]).ok, false);
  assert.equal(parseArgs(["--root", "a", "--install", "b", "--company", "c", "--company-dir", "d\\"]).companyDir, "d");
  assert.equal(parseArgs(["--bogus", "1"]).ok, false);
});

test("a copy is made, then test-restored; exit 0 only when both worked", async () => {
  const { root, dir } = company(); const seen = [];
  const r = await run(["--root", root, "--install", "C:\\x", "--company", "c1", "--company-dir", dir], {
    makeCopy: async (o) => { seen.push(["copy", o.database, o.encrypted]); return { ok: true, name: "books-c1-2026-11-02T10-00-00Z.native.pgdump", tables: 90, size: 1000 }; },
    maintenance: async (o) => { seen.push(["restore", o.cmd, o.name]); return { ok: true, tables: 90, rows: 123 }; },
  });
  assert.equal(r.code, 0);
  assert.deepEqual(seen, [["copy", "sjmr_c_c1_aaaaaa", false], ["restore", "test-copy", "books-c1-2026-11-02T10-00-00Z.native.pgdump"]]);
  assert.equal(r.out.restore.rows, 123);
});

test("a failed copy or a failed restore gives exit 1 with the reason", async () => {
  const { root, dir } = company(); const base = ["--root", root, "--install", "C:\\x", "--company", "c1", "--company-dir", dir];
  const a = await run(base, { makeCopy: async () => ({ ok: false, error: "pg_dump failed" }) });
  assert.equal(a.code, 1); assert.match(a.out.error, /pg_dump failed/);
  const b = await run(base, { makeCopy: async () => ({ ok: true, name: "n", tables: 1, size: 1 }), maintenance: async () => ({ ok: false, error: "permission denied for schema public" }) });
  assert.equal(b.code, 1); assert.equal(b.out.restore.ok, false); assert.match(b.out.restore.error, /permission denied/);
});

test("a company that is not on PostgreSQL is refused, and passwords never show", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ncc-")); const dir = path.join(root, "books", "companies", "c2"); fs.mkdirSync(dir, { recursive: true });
  const r = await run(["--root", root, "--install", "C:\\x", "--company", "c2", "--company-dir", dir], {});
  assert.equal(r.code, 1);
  assert.doesNotMatch(JSON.stringify(r.out), /xxxxxxxx/);
});
