import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { bindCompany, boundCompany, resetBoundCompany } from "./company-binding.ts";
import { expectedCountry } from "./server/books-admin.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("a window keeps the company it was opened in until its own company change resets it (Fix 146)", () => {
  resetBoundCompany();
  assert.equal(boundCompany(), "");
  bindCompany("main");
  assert.equal(boundCompany(), "main");
  resetBoundCompany();
  assert.equal(boundCompany(), "");
});

test("a restore trusts the caller's country only while the books have none (Fix 146)", async () => {
  const sqlWith = (code: string | null) => ({ query: async () => [{ country_code: code }] }) as never;
  const india = { code: "IN", regime: "IN" } as never;
  assert.equal(await expectedCountry(sqlWith("AE"), india), false);
  assert.equal(await expectedCountry(sqlWith("IN"), india), false);
  assert.equal(await expectedCountry(sqlWith(""), india), true);
  assert.equal(await expectedCountry(sqlWith(""), undefined), false);
});

test("the books server refuses a request from another company and skips safety copies while a company is pending (Fix 146)", () => {
  const src = read("desktop/books-server.mjs");
  assert.match(src, /export function companyMismatch\(req\)/);
  assert.equal((src.match(/if \(companyMismatch\(req\)\)/g) || []).length, 5, "fn, sql (before and after reading the request, Fix 915), import-books and books-confirm-native routes");
  assert.match(src, /async function copyTick\(root\) \{\s*[^\n]*\n\s*if \(readPending\(\)\) return;/);
  assert.match(read("src/lib/lan-sql.ts"), /headers\["x-sjmr-company"\] = company/);
  assert.match(read("src/lib/companies.ts"), /resetBoundCompany\(\)/);
});
