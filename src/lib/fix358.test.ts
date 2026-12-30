import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("Fix 358: a failed save on the Companies screen never deletes the new company", () => {
  const src = read("src/routes/_authed/companies.tsx");
  const finish = src.slice(src.indexOf("const finish = () =>"), src.indexOf("const restore = () =>"));
  assert.doesNotMatch(finish, /abortNewCompany/);
  assert.match(finish, /Nothing was lost/);
});

test("Fix 358: the sign-in screen finishes a pending company with the details typed at creation", () => {
  assert.match(read("src/components/pending-company.tsx"), /pendingDraft/);
  assert.match(read("src/lib/lan-sql.ts"), /pendingDraft\?: Record<string, string>/);
});

test("Fix 358: the main PC keeps the details, the sign-in and the stricter first-company check", () => {
  const s = read("desktop/books-server.mjs");
  assert.match(s, /function takeSessionRow/);
  assert.match(s, /reinstateSession\(opts\.keepSession\)/);
  assert.match(s, /draft: pendingDraftOf\(profile\)/);
  assert.match(s, /dropSession\(pending\.keepSession\.id\)/);
  assert.match(s, /select company_name, country_code, vat_trn, state_code from settings/);
});
