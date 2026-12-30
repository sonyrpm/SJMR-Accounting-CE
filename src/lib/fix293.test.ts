// Fix 293: phone cards for advances & deductions, salary payments and payroll runs (the same card list as the other document lists).
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("the three payroll lists use the phone cards and keep their table and row menus", () => {
  for (const route of ["advances", "employee-payments", "payroll"]) {
    const src = read(`src/routes/_authed/${route}/index.tsx`);
    assert.match(src, /phone=\{\{/, `${route} has the phone view`);
    assert.match(src, /key: "actions"/, `${route} keeps its Actions column (the card opens it as the bottom sheet)`);
    assert.match(src, /columns=\{\[/, `${route} keeps the table for wide screens`);
  }
});

test("advance cards say draft, outstanding or settled; salary payments are paid; payroll runs show their status and month", () => {
  const adv = read("src/routes/_authed/advances/index.tsx");
  assert.match(adv, /"OUTSTANDING" : "SETTLED"\) : "DRAFT"/);
  assert.match(adv, /Outstanding <Money value=\{a\.outstanding\}/);
  assert.match(read("src/routes/_authed/employee-payments/index.tsx"), /chip: \(\) => \(\{ text: "PAID", tone: "ok" \}\)/);
  const run = read("src/routes/_authed/payroll/index.tsx");
  assert.match(run, /amount: \(r\) => formatMonthYear\(r\.periodFrom\)/);
  assert.match(run, /r\.status === "posted" \? "ok" : r\.status === "reversed" \? "bad" : "none"/);
});
