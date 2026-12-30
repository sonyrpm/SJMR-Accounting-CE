import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const server = readFileSync(new URL("../../desktop/books-server.mjs", import.meta.url), "utf8");
const companies = readFileSync(new URL("./companies.ts", import.meta.url), "utf8");

test("the company list name follows the books only when these books are that company's books", () => {
  assert.match(server, /let openBooksDir = "";/);
  assert.match(server, /openBooksDir = chosen;/);
  assert.match(server, /pg = null;\s+openBooksDir = "";/);
  assert.match(server, /const booksAreActive = Boolean\(active\?\.path\) && Boolean\(openBooksDir\) && path\.resolve\(resolveCompanyPath\(rootDir, active\.path\)\) === path\.resolve\(openBooksDir\);/);
  assert.match(server, /if \(settingsName && active && booksAreActive && settingsName !== active\.name\)/);
});

test("create from a backup / demo cancels only a company it created, and restores only into that pending company", () => {
  const fn = companies.slice(companies.indexOf("export async function createCompanyFromBackup"), companies.indexOf("export async function createCompanyFromDemo"));
  assert.match(fn, /companies\/create-backup/);
  assert.doesNotMatch(fn, /restoreFromUpload|abortNewCompany/);
  assert.match(server, /if \(readPending\(\)\?\.id === created\.id\) await abortCompanyNow\(\);/);
});
