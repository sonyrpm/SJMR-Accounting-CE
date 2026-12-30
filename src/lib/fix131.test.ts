import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("../routes/_authed/companies.tsx", import.meta.url), "utf8");
const lib = readFileSync(new URL("./companies.ts", import.meta.url), "utf8");
const server = readFileSync(new URL("../../desktop/books-server.mjs", import.meta.url), "utf8");

test("create from a backup: pending company with the backup's country, same country check, aborts on any failure", () => {
  const fn = lib.slice(lib.indexOf("export async function createCompanyFromBackup"));
  assert.match(fn, /companies\/create-backup/);
  assert.match(fn, /reviewed\.country\.code !== chosen\.code/);
  const restore = server.slice(server.indexOf("export function createBackupCompany"), server.indexOf("export function confirmCompany"));
  assert.match(restore, /createCompanyNow\(\{ name: input\.name, country: country\.code \}/);
  assert.match(restore, /checked\.supported\.code !== country\.code/);
  assert.match(restore, /await fnHost\.restoreEmptyCompany\(input\.file, checked\.country\)/);
  assert.match(restore, /await confirmCompanyNow\(\{ name: input\.name \}\)/);
  assert.match(restore, /if \(readPending\(\)\?\.id === created\.id\) await abortCompanyNow\(\)/);
});

test("delete routes: Developer on the main PC only, typed name checked on the server, kept copies listed and purged", () => {
  const block = server.slice(server.indexOf("// Fix 131:"), server.indexOf('"/__desktop/license" && method === "GET"'));
  assert.equal((block.match(/actorRole\(req\) !== "SUPERADMIN" \|\| !requestHostTrusted\(req\)/g) || []).length, 1);
  assert.match(block, /const developerCall = actorRole\(req\) === "SUPERADMIN" && requestHostTrusted\(req\);/);
  assert.match(block, /confirmName/);
  assert.match(block, /purgeDeletedCompany/);
  assert.match(server, /limit: effectiveCompanyLimit\(enginePlanForLimits\(\), currentLicense\(\)\.maxCompanies\)/);
});
