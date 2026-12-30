// Fix 300: a slow backup says where the time went (read, encrypt, backup list, folder).
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("saveBackupToVault times its four steps and the Backup screen shows them", () => {
  const lib = read("src/lib/db-manage.ts");
  const fn = lib.slice(lib.indexOf("export async function saveBackupToVault"), lib.indexOf("export function downloadJson")) + lib.slice(lib.indexOf("async function putVault"), lib.indexOf("export async function listVaultBackups"));
  for (const name of ['lap("read")', 'lap("encrypt")', 'lap?.("vault write")', 'lap?.("vault prune")', 'lap("folder")']) assert.ok(fn.includes(name), name);
  assert.match(fn, /timing/);
  assert.match(read("src/routes/_authed/backup.tsx"), /row\.timing/);
});
