import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { appWindowKey } from "./doc-open.ts";
import { pettyBillNote } from "./petty-cash.ts";
// Fix 799: "Open in Journals" from the Petty cash review showed "Error invoking remote method 'sjmr-open-window': This transaction is not available."
// The desktop program opens a window only when its key starts with "sjmr"; the key used was "journals".
const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("every window key given to openAppPath becomes one the desktop program accepts", () => {
  const main = read("desktop/electron-main.cjs");
  const start = main.indexOf("function safeWindowKey(");
  const body = main.slice(start, main.indexOf("\n}\n", start) + 3);
  const safeWindowKey = vm.runInNewContext(`${body}; safeWindowKey`) as (k: string) => string;
  for (const raw of ["journals", "petty-bill-abc123", "supplier-9", "auditor-report:ledger", "sjmr_new_item_x", "sjmr-receipt-5", ""]) {
    const fixed = appWindowKey(raw);
    assert.ok(safeWindowKey(fixed).startsWith("sjmr"), `${JSON.stringify(raw)} -> ${fixed} is accepted`);
  }
  assert.equal(safeWindowKey("journals"), "", "the old key was refused (the bug)");
  assert.equal(appWindowKey("sjmr_new_item_x"), "sjmr_new_item_x", "a valid key is left as it is");
});

test("openAppPath normalises the key; Petty cash opens Journals with a valid, per-click key", () => {
  assert.match(read("src/lib/doc-window.ts"), /const key = appWindowKey\(rawKey\)/);
  const screen = read("src/components/petty-cash.tsx");
  assert.match(screen, /openAppPath\("\/journals", docWindowKey\("Journal", `petty-\$\{month\}-\$\{Date\.now\(\)\}`\)/);
});

test("Fix 800: the petty cash bill note names the person, the recorded time and the paid time", () => {
  assert.equal(pettyBillNote("Ahmed K.", "2026-12-18", "14:20", "2026-12-18", "14:35"), "Petty cash · Bill given by Ahmed K. · Expense recorded 18/12/2026 14:20 · Paid 18/12/2026 14:35");
  assert.equal(pettyBillNote("Ahmed K.", "2026-12-04", "", "2026-12-18", "09:05"), "Petty cash · Bill given by Ahmed K. · Expense recorded 04/12/2026 · Paid 18/12/2026 09:05", "an older entry has no time");
});
