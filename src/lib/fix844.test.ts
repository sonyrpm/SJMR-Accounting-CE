import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { belowZeroSince, cardTitle } from "./petty-phone.ts";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("Fix 844: phone cards say what an entry is when no description was typed", () => {
  assert.equal(cardTitle({ kind: "RECEIVED", expenseLabel: "From Main cash box" }), "Cash received from Main cash box");
  assert.equal(cardTitle({ kind: "RETURNED", expenseLabel: "Returned to Main cash" }), "Cash returned to Main cash");
  assert.equal(cardTitle({ kind: "PAID", expenseLabel: "Split (6)", lines: [1, 2, 3, 4, 5, 6] }), "Expenses · 6 items");
  assert.equal(cardTitle({ kind: "PAID", expenseLabel: "Cost of Goods Sold · Purchase bill · PB-45", purchaseId: "p1", billNumber: "PB-45" }), "Purchase bill PB-45");
  assert.equal(cardTitle({ kind: "PAID", expenseLabel: "Petrol · Site van", lines: [1] }), "Petrol");
  assert.equal(cardTitle({ kind: "PAID", description: "Taxi to site", expenseLabel: "Travel" }), "Taxi to site");
  assert.equal(cardTitle({ kind: "PAID" }), "Expense");
});

test("Fix 844: since when the balance is below zero", () => {
  const rows = [{ date: "2026-12-20", time: "20:09", balance: -473 }, { date: "2026-12-20", time: "20:10", balance: 327 }, { date: "2026-12-21", time: "09:00", balance: -10 }, { date: "2026-12-22", time: "", balance: -40 }];
  assert.deepEqual(belowZeroSince(0, rows), { date: "2026-12-21", time: "09:00" }, "the last time it went below zero and stayed");
  assert.equal(belowZeroSince(0, rows.slice(0, 2)), null, "ends above zero");
  assert.equal(belowZeroSince(-5, [{ date: "2026-12-01", balance: -20 }]), "before", "already below zero when the month started");
  assert.equal(belowZeroSince(-5, []), "before");
  assert.equal(belowZeroSince(10, []), null);
});

test("Fix 844: typed entries are guarded, Back closes boxes, the sheet reloads on resume, the ledger check shows on the phone", () => {
  const page = read("src/components/petty-cash.tsx");
  assert.match(page, /useDraftGuard\("petty-entry", entryOpen \?/);
  assert.match(page, /async function closeEntryAsk\(\) \{ if \(await askDiscard\("close"\)\) closeEntry\(\); \}/);
  assert.match(page, /onClose=\{\(\) => void closeEntryAsk\(\)\}/);
  assert.match(page, /w\.__sjmrBack = handler;/);
  assert.match(page, /if \(entryOpen\) \{ void closeEntryAsk\(\); return true; \}/);
  assert.match(page, /window\.addEventListener\("sjmr:android-resume", resume\)/);
  assert.match(page, /!resumeRef\.current\.entryOpen\) void resumeRef\.current\.refresh\(\)/);
  assert.match(page, /aria-label="Refresh"/);
  assert.match(page, /data-petty-ledger="diff"/);
  assert.match(page, /Below zero since/);
  assert.match(page, /lineName=\{\(code\) => spendAccounts\.find/);
  const phone = read("src/components/petty-phone.tsx");
  assert.match(phone, /data-petty-lines=""/);
  assert.match(phone, /\(\{l\.calc\}\)/);
});
