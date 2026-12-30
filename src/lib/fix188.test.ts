import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const src = readFileSync(new URL("../../desktop/books-server.mjs", import.meta.url), "utf8");

test("Fix 188: the new company's counts are compared with the backup before it is registered", () => {
  const body = src.slice(src.indexOf("export function createBackupCompany"), src.indexOf("export function confirmCompany"));
  const restore = body.indexOf("await fnHost.restoreEmptyCompany(");
  const check = body.indexOf("got !== input.file.tables[table].length", restore);
  const register = body.indexOf("await confirmCompanyNow(", restore);
  assert.ok(restore > 0);
  assert.ok(check > restore);
  assert.ok(register > check);
  assert.match(body, /Nothing was created and your companies were not changed/);
});
