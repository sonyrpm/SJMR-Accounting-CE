// Fix 295: the employees list has phone cards like the other lists.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("employees: phone cards (name, basic salary, code and designation, status chip, pending salary) with the row menu; the table stays for wide screens", () => {
  const src = read("src/routes/_authed/employees/index.tsx");
  assert.match(src, /<PhoneCards/);
  assert.match(src, /sjmr-phone-only/);
  assert.match(src, /sjmr-list sjmr-has-phone/);
  assert.match(src, /actions: \(e\) => rowMenu\(e\)/);
  assert.match(src, /\{rowMenu\(e\)\}/, "the table uses the same menu");
  assert.match(src, /ACTIVE|INACTIVE/);
  assert.match(src, /Pending \{formatCurrency\(pending\)\}/);
});
