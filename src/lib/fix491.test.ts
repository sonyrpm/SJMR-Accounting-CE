import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { replayStock, walkMovingAverage, type CostEvent, type MovingAverageStep } from "./stock-cost.ts";

const read = (file: string) => readFileSync(new URL("../../" + file, import.meta.url), "utf8");

function day(n: number): string {
  return new Date(Date.UTC(2024, 0, 1 + n)).toISOString().slice(0, 10);
}

function history(count: number): MovingAverageStep[] {
  const steps: MovingAverageStep[] = [];
  for (let i = 0; i < count; i++) {
    const date = day(i % 370);
    const seq = i;
    const id = `e${i}`;
    let event: CostEvent;
    if (i % 11 === 0) event = { kind: "in", id, date, seq, qty: 0, unitCost: 9 };
    else if (i % 7 === 0) event = { kind: "value", id, date, seq, amount: i % 2 ? 3.25 : -1.1 };
    else if (i % 5 === 0) event = { kind: "out", id, date, seq, qty: i === 5 ? 10 : 2 };
    else event = { kind: "in", id, date, seq, qty: (i % 4) + 1, unitCost: 4.5 + (i % 9) * 0.1 };
    steps.push({ day: date, seq, id, label: i % 13 === 0 ? "Value adjustment" : `M${i}`, event });
  }
  return steps;
}

function replayRows(steps: readonly MovingAverageStep[], from: string, to: string) {
  const ordered = [...steps].sort((a, b) => a.day.localeCompare(b.day) || a.seq - b.seq || a.id.localeCompare(b.id));
  const events: CostEvent[] = [];
  const rows: Array<{ day: string; label: string; qty: number; average: number }> = [];
  for (const step of ordered) {
    if (step.day > to) break;
    events.push(step.event);
    if (step.day < from) continue;
    const replay = replayStock("MOVING_AVERAGE", events);
    rows.push({ day: step.day, label: step.label, qty: replay.qty, average: replay.average });
  }
  return rows;
}

test("one moving-average walk matches replaying every earlier row", () => {
  const steps = history(400);
  const from = day(40);
  const to = day(300);
  const walked = walkMovingAverage(steps, from, to);
  const expected = replayRows(steps, from, to);
  assert.ok(walked.length > 50);
  assert.equal(walked.length, expected.length);
  for (let i = 0; i < walked.length; i++) {
    assert.equal(walked[i]!.day, expected[i]!.day);
    assert.equal(walked[i]!.label, expected[i]!.label);
    assert.equal(walked[i]!.qty, expected[i]!.qty);
    assert.equal(walked[i]!.average, expected[i]!.average);
  }
  assert.ok(walked.some((row) => row.average > 0));
});

test("days before the report still set the average, and later days are left out", () => {
  const steps: MovingAverageStep[] = [
    { day: "2026-09-01", seq: 0, id: "0", label: "open", event: { kind: "in", id: "0", date: "2026-09-01", seq: 0, qty: 10, unitCost: 10 } },
    { day: "2026-10-01", seq: 1, id: "1", label: "buy", event: { kind: "in", id: "1", date: "2026-10-01", seq: 1, qty: 10, unitCost: 20 } },
    { day: "2026-10-02", seq: 2, id: "2", label: "sell", event: { kind: "out", id: "2", date: "2026-10-02", seq: 2, qty: 4 } },
    { day: "2026-10-03", seq: 100000, id: "v", label: "Value adjustment", event: { kind: "value", id: "v", date: "2026-10-03", seq: 100000, amount: 8 } },
    { day: "2026-11-01", seq: 3, id: "3", label: "later", event: { kind: "in", id: "3", date: "2026-11-01", seq: 3, qty: 100, unitCost: 1 } },
  ];
  const rows = walkMovingAverage(steps, "2026-10-01", "2026-10-15");
  assert.deepEqual(rows.map((row) => [row.day, row.qty, row.average, row.label]), [
    ["2026-10-01", 20, 15, "buy"],
    ["2026-10-02", 16, 15, "sell"],
    ["2026-10-03", 16, 15.5, "Value adjustment"],
  ]);
  const short = walkMovingAverage([
    { day: "2026-10-01", seq: 0, id: "s", label: "short", event: { kind: "out", id: "s", date: "2026-10-01", seq: 0, qty: 5 } },
  ], "2026-10-01", "2026-10-31");
  assert.deepEqual(short, [{ day: "2026-10-01", label: "short", qty: 0, average: 0 }]);
});

test("the average report groups each item and does not replay the history per row", () => {
  const source = read("src/lib/server/stock-reports.ts");
  const average = source.slice(source.indexOf('headers.push("Date", "Item", "Quantity", "Average"'), source.indexOf('headers.push("Date", "Item", "Type"'));
  assert.match(average, /movesByItem/);
  assert.match(average, /valuesByItem/);
  assert.match(average, /walkMovingAverage\(steps, data\.from, data\.to\)/);
  assert.doesNotMatch(average, /replayStock/);
  assert.match(source, /replayStock\(method, events\)/);
});
