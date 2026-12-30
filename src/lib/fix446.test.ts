// Fix 446 Stock Detail report, Fix 447 Item report by party.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { buildItemByParty, buildStockDetail } from "./stock-detail.ts";

const items = [{ id: "ro16", code: "RO16", name: "RO16 can", unit: "CAN" }, { id: "p7", code: "P777", name: "P777 can", unit: "CAN" }];
const moves = [
  { itemId: "ro16", date: "2026-01-05", type: "IN", quantity: 100 },
  { itemId: "ro16", date: "2026-02-10", type: "IN", quantity: 50 },
  { itemId: "ro16", date: "2026-02-12", type: "OUT", quantity: 30 },
  { itemId: "ro16", date: "2026-02-20", type: "OUT", quantity: 38 },
  { itemId: "ro16", date: "2026-04-01", type: "OUT", quantity: 5 },
];
const sales = [
  { itemId: "ro16", date: "2026-02-12", quantity: 30, amount: 900, partyId: "c1", partyName: "Alpha" },
  { itemId: "p7", date: "2026-02-15", quantity: 2, amount: 40, partyId: "c2", partyName: "Beta" },
  { itemId: "ro16", date: "2026-04-01", quantity: 5, amount: 150, partyId: "c1", partyName: "Alpha" },
];
const purchases = [
  { itemId: "ro16", date: "2026-01-05", quantity: 100, amount: 1000, partyId: "v1", partyName: "Supplier X" },
  { itemId: "ro16", date: "2026-02-10", quantity: 50, amount: 500, partyId: "v1", partyName: "Supplier X" },
];

test("stock detail: opening before the period, in / out inside it, closing; adjustments count as out", () => {
  const rows = buildStockDetail(items, moves, sales, purchases, "2026-02-01", "2026-03-31");
  assert.deepEqual(rows[0], ["RO16", "RO16 can", "CAN", "100", "50", "500.00", "68", "900.00", "82"]);
  assert.deepEqual(rows[1], ["P777", "P777 can", "CAN", "0", "0", "0.00", "0", "40.00", "0"]);
  assert.equal(buildStockDetail(items, moves, sales, purchases, "2027-01-01", "2027-12-31")[0][3], "77", "later period: only opening");
});

test("item report by party: one row per party and item, item filter", () => {
  const rows = buildItemByParty(items, sales, purchases, "2026-01-01", "2026-12-31");
  assert.deepEqual(rows, [
    ["Alpha", "Customer", "RO16", "RO16 can", "35", "1050.00", "", ""],
    ["Beta", "Customer", "P777", "P777 can", "2", "40.00", "", ""],
    ["Supplier X", "Vendor", "RO16", "RO16 can", "", "", "150", "1500.00"],
  ]);
  assert.equal(buildItemByParty(items, sales, purchases, "2026-01-01", "2026-12-31", "p7").length, 1);
});

test("wiring: server kinds, report list and panel", () => {
  const server = readFileSync(new URL("./server/stock-reports.ts", import.meta.url), "utf8");
  assert.match(server, /"detail", "party"\] as const/);
  const catalog = readFileSync(new URL("./report-catalog.ts", import.meta.url), "utf8");
  assert.match(catalog, /id: "stk-detail", title: "Stock Detail"/);
  assert.match(catalog, /id: "stk-party", title: "Item Report by Party"/);
  const panel = readFileSync(new URL("../components/stock-report-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /"stk-party": "party"/);
});
