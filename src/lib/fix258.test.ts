import test from "node:test";
import assert from "node:assert/strict";
import { isSmallLeftover, planSmallSettle, smallBalanceLimit } from "./small-balance.ts";

test("limit: default 0.05, kept between 0.01 and 1.00", () => {
  assert.equal(smallBalanceLimit(undefined), 0.05);
  assert.equal(smallBalanceLimit("x"), 0.05);
  assert.equal(smallBalanceLimit(0), 0.05);
  assert.equal(smallBalanceLimit(0.001), 0.01);
  assert.equal(smallBalanceLimit(0.1), 0.1);
  assert.equal(smallBalanceLimit(5), 1);
});

test("a leftover counts only when it is more than nothing and not more than the limit", () => {
  assert.equal(isSmallLeftover(0.01, 0.05), true);
  assert.equal(isSmallLeftover(0.05, 0.05), true);
  assert.equal(isSmallLeftover(0.06, 0.05), false);
  assert.equal(isSmallLeftover(0, 0.05), false);
  assert.equal(isSmallLeftover(-0.01, 0.05), false);
});

test("plan: only the lines that leave a small leftover are raised; extra is the total added", () => {
  const balances = new Map([["a", 105], ["b", 50], ["c", 30]]);
  const lines = [{ id: "a", amount: 104.99 }, { id: "b", amount: 49.9 }, { id: "c", amount: 30 }, { id: "z", amount: 5 }];
  const plan = planSmallSettle(lines, balances, 0.05);
  assert.deepEqual(plan.lines, [{ id: "a", amount: 105 }, { id: "b", amount: 49.9 }, { id: "c", amount: 30 }, { id: "z", amount: 5 }]);
  assert.equal(plan.extra, 0.01);
  const two = planSmallSettle([{ id: "a", amount: 104.97 }, { id: "b", amount: 49.98 }], balances, 0.05);
  assert.equal(two.extra, 0.05);
  assert.deepEqual(two.lines.map((l) => l.amount), [105, 50]);
});

test("Fix 260: Tax & Sales settings are one column; the settlement journal says Round off only", async () => {
  const { readFileSync } = await import("node:fs");
  const row = readFileSync(new URL("../components/setting-row.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../routes/_authed/settings.tsx", import.meta.url), "utf8");
  const sales = readFileSync(new URL("./server/sales.ts", import.meta.url), "utf8");
  assert.ok(!/grid-cols-2/.test(row), "settings rows must not use two columns");
  assert.ok(!/xl:grid-cols-\[/.test(page), "Tax rates must not sit beside the settings card");
  assert.match(sales, /narration: "Round off",\n\s+sourceType: "Manual"/);
  assert.ok(!/Small balance settled -/.test(sales), "journal narration is Round off only");
});
