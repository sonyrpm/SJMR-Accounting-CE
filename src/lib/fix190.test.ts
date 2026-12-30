import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const server = readFileSync(new URL("../../desktop/books-server.mjs", import.meta.url), "utf8");
const companies = readFileSync(new URL("./companies.ts", import.meta.url), "utf8");

test("Fix 190: the window only sends the demo file; the main PC creates, loads and registers it in one step", () => {
  const fn = companies.slice(companies.indexOf("export async function createCompanyFromDemo"));
  assert.match(fn, /\/__desktop\/companies\/create-demo/);
  assert.doesNotMatch(fn, /createCompanyFromBackup|restoreFromUpload|companies\/create"/);
  assert.match(server, /url\.pathname === "\/__desktop\/companies\/create-demo" && method === "POST"/);
  assert.match(server, /gateCompanyChange\(req, body\)[\s\S]{0,400}createDemoCompany\(/);
});

test("Fix 190: createDemoCompany loads the file into the new company, checks the rows, and removes the company on any failure", () => {
  const start = server.indexOf("async function createDemoCompanyNow");
  const body = server.slice(start, server.indexOf("export function confirmCompany(", start));
  assert.match(body, /createCompanyNow\(\{ name: demoName, country: country\.code, demo: true \}, admin\)/);
  assert.match(body, /checkBackupBeforeRestore\(file, \{ demo: true \}\)/);
  assert.match(body, /await importBooks\(file, checked\.country\)/);
  assert.match(body, /was not loaded completely/);
  const confirmAt = body.indexOf("confirmCompanyNow(");
  assert.ok(body.indexOf("was not loaded completely") < confirmAt, "the rows are checked before the company is registered");
  assert.match(body, /catch \(err\) \{[\s\S]*abortCompanyNow\(\)[\s\S]*throw err/);
});

test("Fix 190: the first company restore uses the same backup checks", () => {
  const first = server.slice(server.indexOf("async function restoreFirstCompany"));
  assert.match(first.slice(0, 700), /checkBackupBeforeRestore\(file, opts\)/);
});
