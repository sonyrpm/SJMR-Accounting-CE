// Audit N1 (PSQL ace8eac): plain pg_dump temp files stay in a private work folder inside the safety-copy folder and leftovers are swept.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspectDump, sweepNativeLeftovers, pruneNativeCopies, workDirOf, hashFile, copiesDir, STALE_WORK_MS, nativeCopyName } from "./native-backup.mjs";

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), "n1-"));
const old = (file, ageMs) => { const t = new Date(Date.now() - ageMs); fs.utimesSync(file, t, t); };

test("sweep removes stale .dump.tmp, .part and work files; fresh ones and real copies stay", () => {
  const folder = mk();
  const dir = copiesDir(folder); const work = workDirOf(dir);
  fs.mkdirSync(work, { recursive: true });
  const real = path.join(dir, nativeCopyName("c1", new Date("2026-11-01T10:00:00Z")));
  const staleTmp = path.join(dir, "books-c1-x.dump.tmp"), stalePart = path.join(dir, "books-c1-y.part");
  const staleWork = path.join(work, "sjmr-restore-1-aa.dump"), freshWork = path.join(work, "sjmr-dump-2-bb.dump");
  for (const f of [real, staleTmp, stalePart, staleWork, freshWork]) fs.writeFileSync(f, "x");
  for (const f of [staleTmp, stalePart, staleWork]) old(f, STALE_WORK_MS + 60_000);
  const gone = sweepNativeLeftovers(dir);
  assert.deepEqual(gone.sort(), [".work/sjmr-restore-1-aa.dump", "books-c1-x.dump.tmp", "books-c1-y.part"].sort());
  assert.ok(fs.existsSync(real) && fs.existsSync(freshWork), "the real copy and a running job's file are kept");
  assert.ok(!fs.existsSync(staleTmp) && !fs.existsSync(stalePart) && !fs.existsSync(staleWork));
});

test("pruneNativeCopies also sweeps leftovers", () => {
  const folder = mk(); const dir = copiesDir(folder);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, "books-c1-z.dump.tmp"); fs.writeFileSync(tmp, "plain dump"); old(tmp, STALE_WORK_MS + 1000);
  pruneNativeCopies(folder, "c1", 4);
  assert.ok(!fs.existsSync(tmp));
});

test("a Buffer dump is written inside the given work folder (mode 0600), not the OS temp folder, and removed afterwards", async () => {
  const folder = mk(); const work = workDirOf(copiesDir(folder));
  const bin = mk(); const seen = path.join(bin, "seen.txt");
  const tool = path.join(bin, process.platform === "win32" ? "pg_restore.exe" : "pg_restore");
  fs.writeFileSync(tool, `#!/bin/sh\necho "$2" > "${seen}"\nstat -c %a "$2" >> "${seen}"\necho "1; 0 0 TABLE DATA public customers sjmr_app"\n`, { mode: 0o755 });
  const r = await inspectDump({ pgBin: bin, host: "127.0.0.1", port: 1, user: "u", password: "p" }, Buffer.from("PGDMPxxxx"), work);
  assert.deepEqual(r.tables, ["customers"]);
  const [usedPath, mode] = fs.readFileSync(seen, "utf8").trim().split("\n");
  assert.equal(path.dirname(usedPath), work, "temp dump is inside the safety-copy work folder");
  assert.notEqual(path.dirname(usedPath), os.tmpdir());
  if (process.platform !== "win32") assert.equal(mode, "600");
  assert.deepEqual(fs.readdirSync(work), [], "the plain dump is deleted after use");
});

test("hashFile streams and equals the in-memory hash", async () => {
  const f = path.join(mk(), "a.bin"); fs.writeFileSync(f, Buffer.alloc(300_000, 7));
  const want = (await import("node:crypto")).createHash("sha256").update(fs.readFileSync(f)).digest("hex");
  assert.equal(await hashFile(f), want);
});

test("source pins: copy and restore use the private work folder, no os.tmpdir() writes, streaming hash", () => {
  const src = fs.readFileSync(new URL("./native-backup.mjs", import.meta.url), "utf8");
  assert.match(src, /const dumpFile = path\.join\(work, `\$\{name\}\.dump\.tmp`\)/);
  assert.match(src, /sweepNativeLeftovers\(dir\)/);
  assert.match(src, /const sha256 = await hashFile\(final\)/);
  assert.doesNotMatch(src, /path\.join\(os\.tmpdir\(\), `sjmr-(dump|restore)/);
});
