import assert from "node:assert/strict";
import test from "node:test";
import { allocateStockCosts, issuedUnitCost, replayStock } from "./stock-cost.ts";

const buy = (id: string, date: string, seq: number, qty: number, unitCost: number) =>
  ({ kind: "in" as const, id, date, seq, qty, unitCost });
const sell = (id: string, date: string, seq: number, qty: number) =>
  ({ kind: "out" as const, id, date, seq, qty });

test("fifo and moving average differ on the same purchases and sale", () => {
  const events = [buy("a", "2026-01-01", 1, 10, 100), buy("b", "2026-01-02", 2, 10, 200), sell("c", "2026-01-03", 3, 12)];
  const fifo = replayStock("FIFO", events);
  const avg = replayStock("MOVING_AVERAGE", events);
  assert.equal(fifo.cogs, 1400);
  assert.equal(fifo.qty, 8);
  assert.equal(fifo.value, 1600);
  assert.equal(avg.cogs, 1800);
  assert.equal(avg.qty, 8);
  assert.equal(avg.value, 1200);
});

test("moving average follows receipt and issue order, not all purchases first", () => {
  const events = [
    buy("a", "2026-01-01", 1, 10, 100),
    sell("b", "2026-01-02", 2, 8),
    buy("c", "2026-01-03", 3, 10, 200),
    sell("d", "2026-01-04", 4, 4),
  ];
  const fifo = replayStock("FIFO", events);
  const avg = replayStock("MOVING_AVERAGE", events);
  const wrong = replayStock("MOVING_AVERAGE", [
    buy("a", "2026-01-01", 1, 10, 100),
    buy("c", "2026-01-01", 2, 10, 200),
    sell("b", "2026-01-02", 3, 8),
    sell("d", "2026-01-02", 4, 4),
  ]);
  assert.equal(fifo.cogs, 1400);
  assert.equal(fifo.value, 1600);
  assert.equal(avg.cogs, 1533.33);
  assert.equal(avg.value, 1466.67);
  assert.notEqual(avg.cogs, wrong.cogs);
});

test("document discount is capitalized into stock and the last line takes the residual", () => {
  const costs = allocateStockCosts(
    [{ qty: 10, amount: 1000, stock: true }],
    100,
  );
  assert.equal(costs[0], 90);
  const mixed = allocateStockCosts(
    [
      { qty: 10, amount: 500, stock: true },
      { qty: 0, amount: 100, stock: false },
      { qty: 5, amount: 500, stock: true },
    ],
    100,
  );
  assert.equal(mixed[1], 0);
  const stockValue = 10 * mixed[0] + 5 * mixed[2];
  assert.ok(Math.abs(stockValue - 900) < 0.02);
});

test("a return uses the original issue cost, not a later receipt", () => {
  assert.equal(issuedUnitCost([{ qty: 4, unitCost: 100 }, { qty: 0, unitCost: 200 }], 200), 100);
});

test("fifo does not leave a value on an exhausted layer", () => {
  const result = replayStock("FIFO", [buy("a", "2026-01-01", 1, 3, 10.01), sell("b", "2026-01-02", 2, 3)]);
  assert.equal(result.qty, 0);
  assert.equal(result.value, 0);
  assert.equal(result.cogs, 30.03);
});
