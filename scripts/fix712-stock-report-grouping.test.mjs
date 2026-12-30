// Fix 712: the stock summary, valuation, profit and age reports group movements and value events by item once, keeping their
// original order and position (the cost replay's tie-break), instead of scanning every movement once per item.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const src = readFileSync("src/lib/server/stock-reports.ts", "utf8");

test("movements are grouped once, with their original position", () => {
  assert.match(src, /Fix 712/);
  assert.match(src, /function groupByItem\(list: Record<string, unknown>\[\]\)/);
  assert.match(src, /list\.forEach\(\(row, index\) => \{/);
  assert.match(src, /const movesByItem = groupByItem\(moves\);/);
  assert.match(src, /const valuesByItem = groupByItem\(valueEvents\);/);
});

test("the per-item loops read their own group; events keep the same ids, seq and tie-breaks", () => {
  assert.match(src, /for \(const \{ row: move, index \} of movesByItem\.get\(asStr\(item\.id\)\) \|\| \[\]\) \{/);
  assert.match(src, /events\.push\(\{ kind: "in", id: asStr\(move\.id\) \|\| String\(index\), date: day, seq: index, qty, unitCost: asNum\(move\.unit_cost\) \}\);/);
  assert.match(src, /for \(const \{ row, index \} of valuesByItem\.get\(asStr\(item\.id\)\) \|\| \[\]\) \{/);
  assert.match(src, /seq: 100000 \+ index, amount: asNum\(row\.amount\)/);
  assert.match(src, /const hasMoves = hasMoveIds\.has\(asStr\(item\.id\)\) \|\| movesByItem\.has\(asStr\(item\.id\)\);/);
  assert.match(src, /const outs = itemMoves\(asStr\(item\.id\)\)\.filter\(/);
  assert.match(src, /const last = itemMoves\(asStr\(item\.id\)\)\.filter\(\(move\) => asStr\(move\.type\) === "IN"\)\.at\(-1\);/);
  assert.doesNotMatch(src, /moves\.forEach\(\(move, index\)/);
  assert.doesNotMatch(src, /moves\.some\(/);
});
