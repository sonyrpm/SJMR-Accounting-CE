// Fix 659: one backup per day across windows, import backups reach the folder, rename without prompt(), no timing log.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("a label without extension gets .sjmr.bak for the folder, others unchanged", async () => {
  const { folderFileName } = await import("./db-manage.ts");
  assert.equal(folderFileName("before-vyb-proforma"), "before-vyb-proforma.sjmr.bak");
  assert.equal(folderFileName("x-backup.sjmr.bak"), "x-backup.sjmr.bak");
  assert.equal(folderFileName("pre-reset.JSON"), "pre-reset.JSON");
});

test("the second window cannot claim the same backup", async () => {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const { claimBackup } = await import("./db-manage.ts");
  assert.equal(claimBackup("c1"), true);
  assert.equal(claimBackup("c1"), false);
  assert.equal(claimBackup("c2"), true);
});

test("wiring: claim in both backup paths, no prompt(), timing log gone", () => {
  const lib = read("src/lib/db-manage.ts");
  assert.equal((lib.match(/claimBackup\(/g) || []).length >= 3, true);
  assert.doesNotMatch(lib, /backup-timing-log/);
  assert.doesNotMatch(read("desktop/server-gate.mjs"), /backup-timing-log/);
  assert.doesNotMatch(read("src/components/design-tools.tsx"), /window\.prompt/);
});
