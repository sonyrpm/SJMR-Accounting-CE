// Fix 637: money rules follow the company's currency decimals (0, 2 or 3). Two-decimal books work exactly as before.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { money, moneyHalfUnit, setMoneyDecimals, statusFromBalance } from "./money.ts";
import { allocateLineVat } from "./vat-allocate.ts";
import { spellNumberAr } from "./spell-number.ts";

function withDecimals<T>(d: number, run: () => T): T {
  setMoneyDecimals(d);
  try { return run(); } finally { setMoneyDecimals(2); }
}

test("3 decimals: line VAT adds up to the document VAT", () => {
  withDecimals(3, () => {
    const lines = [{ amount: 1.001, rate: 0.05 }, { amount: 2.003, rate: 0.05 }, { amount: 7.777, rate: 0.05 }];
    const alloc = allocateLineVat({ lines, discount: 0, kind: "STANDARD", role: "sale" });
    const sum = money(alloc.lines.reduce((s, l) => s + l.vatAmount, 0));
    assert.equal(sum, alloc.vatAmount);
    assert.equal(alloc.vatAmount, 0.539);
    for (const l of alloc.lines) assert.equal(money(l.vatAmount), l.vatAmount);
  });
});

test("2 decimals: the same split as before", () => {
  const lines = [{ amount: 10, rate: 0.05 }, { amount: 20.1, rate: 0.05 }, { amount: 33.33, rate: 0.05 }];
  const alloc = allocateLineVat({ lines, discount: 1, kind: "STANDARD", role: "sale" });
  assert.equal(alloc.vatAmount, 3.12);
  assert.deepEqual(alloc.lines.map((l) => l.vatAmount), [0.49, 0.99, 1.64]);
});

test("PAID status: 3 decimals treat 0.001 as money left, 2 decimals keep the old rule", () => {
  withDecimals(3, () => {
    assert.equal(statusFromBalance(10, 9.999), "PARTIALLY_PAID");
    assert.equal(statusFromBalance(10, 10), "PAID");
  });
  assert.equal(statusFromBalance(10, 9.999), "PAID");
  assert.equal(statusFromBalance(10, 9.99), "PARTIALLY_PAID");
});

test("half unit per decimals", () => {
  assert.equal(moneyHalfUnit(), 0.005);
  withDecimals(3, () => assert.equal(moneyHalfUnit(), 0.0005));
  withDecimals(0, () => assert.equal(moneyHalfUnit(), 0.5));
});

test("Arabic words: AED as before, other currencies use their own names", () => {
  assert.equal(spellNumberAr(2.5, "AED"), "درهمان وخمسون فلساً فقط");
  const omr = spellNumberAr(115.5, "OMR");
  assert.match(omr, /ريال/);
  assert.match(omr, /بيسة/);
  assert.doesNotMatch(omr, /درهم|فلس/);
});

test("no fixed 0.005 money tolerance left on the posting paths", () => {
  for (const f of ["server/sales.ts", "server/purchases.ts", "server/pos.ts", "server/ledger.ts", "stock-cost.ts", "inventory-adjust-post.ts", "server/payroll.ts", "server/unpaid.ts", "vat-allocate.ts"]) {
    const src = readFileSync(new URL(`./${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /(?<![\d.])0\.005\b/, f);
  }
  const ledger = readFileSync(new URL("./server/ledger.ts", import.meta.url), "utf8");
  assert.match(ledger, /Math\.abs\(money\(dr - cr\)\) >= moneyHalfUnit\(\)/);
});
