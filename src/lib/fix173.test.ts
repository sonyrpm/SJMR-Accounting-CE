import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { otherCompanyRestoreError } from "./db-manage.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("Fix 173: a restore into a company in use still refuses a backup of another company", () => {
  // the guard is unchanged for every normal restore (Backup screen, vault, upload)
  const msg = otherCompanyRestoreError("EXAMPLE WATER", "EXAMPLE WATER", true, { backup: "id-old", open: "id-new" });
  assert.match(msg, /^This backup is from another company \(EXAMPLE WATER\)\. The open company is EXAMPLE WATER\./);
  assert.equal(otherCompanyRestoreError("A", "B", false, { backup: "x", open: "y" }), "");
  assert.equal(otherCompanyRestoreError("A", "A", true, { backup: "x", open: "x" }), "");
});

test("Fix 173: creating a company from a backup restores into the new empty company without the other-company check, with the country check kept", () => {
  const lib = read("src/lib/companies.ts");
  const fn = lib.slice(lib.indexOf("export async function createCompanyFromBackup"));
  assert.match(fn, /companies\/create-backup/);
  assert.match(fn, /reviewed\.country\.code !== chosen\.code/);
  const server = read("desktop/books-server.mjs");
  const restore = server.slice(server.indexOf("export function createBackupCompany"), server.indexOf("export function confirmCompany"));
  assert.ok(restore.indexOf("createCompanyNow(") < restore.indexOf("restoreEmptyCompany("));
  assert.match(restore, /checked\.supported\.code !== country\.code/);
  assert.match(restore, /restoreEmptyCompany\(input\.file, checked\.country\)/);
  const dm = read("src/lib/db-manage.ts");
  // the other-company guard is skipped only when confirmOther is passed; the country guard runs first every time
  assert.ok(dm.indexOf("await refuseOtherCountryBackup(parsed, expect);") < dm.indexOf("await refuseOtherCompanyBackup(parsed, opts);"));
  assert.match(dm, /if \(opts\?\.confirmOther\) return;/);
});
