// Fix 476: Stock Detail (Fix 446) and Item Report by Party (Fix 447) net sales returns (credit note item lines) from the
// sales, as the VAT report nets credit notes. Before, a returned sale stayed in the sale amount and the sold quantity.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { buildItemByParty, buildStockDetail } from "./stock-detail.ts";

const items = [{ id: "ro16", code: "RO16", name: "RO16 can", unit: "CAN" }];
const moves = [
  { itemId: "ro16", date: "2026-01-05", type: "IN", quantity: 100 },
  { itemId: "ro16", date: "2026-02-12", type: "OUT", quantity: 30 },
  { itemId: "ro16", date: "2026-02-20", type: "IN", quantity: 4 }, // the return comes back into stock
];
const sales = [{ itemId: "ro16", date: "2026-02-12", quantity: 30, amount: 900, partyId: "c1", partyName: "Alpha" }];
const purchases = [{ itemId: "ro16", date: "2026-01-05", quantity: 100, amount: 1000, partyId: "v1", partyName: "Supplier X" }];
const returns = [
  { itemId: "ro16", date: "2026-02-20", quantity: 4, amount: 120, partyId: "c1", partyName: "Alpha" },
  { itemId: "ro16", date: "2026-05-01", quantity: 1, amount: 30, partyId: "c1", partyName: "Alpha" }, // after the period
];

test("Fix 476: Stock Detail sale amount is net of returned lines in the period", () => {
  const [row] = buildStockDetail(items, moves, sales, purchases, "2026-02-01", "2026-03-31", returns);
  assert.deepEqual(row, ["RO16", "RO16 can", "CAN", "100", "4", "0.00", "30", "780.00", "74"]);
  assert.equal(buildStockDetail(items, moves, sales, purchases, "2026-02-01", "2026-03-31")[0][7], "900.00", "no returns: unchanged");
});

test("Fix 476: Item Report by Party sold quantity and amount are net of that customer's returns", () => {
  const rows = buildItemByParty(items, sales, purchases, "2026-01-01", "2026-03-31", "", returns);
  assert.deepEqual(rows, [
    ["Alpha", "Customer", "RO16", "RO16 can", "26", "780.00", "", ""],
    ["Supplier X", "Vendor", "RO16", "RO16 can", "", "", "100", "1000.00"],
  ]);
  const all = buildItemByParty(items, [], [], "2026-01-01", "2026-12-31", "", [{ itemId: "ro16", date: "2026-02-20", quantity: 2, amount: 60, partyId: "c9", partyName: "Gamma" }]);
  assert.deepEqual(all, [["Gamma", "Customer", "RO16", "RO16 can", "-2", "-60.00", "", ""]], "a return of an earlier period's sale shows as negative");
});

test("Fix 476: the server reads credit note item lines and passes them to both reports", () => {
  const server = readFileSync(new URL("./server/stock-reports.ts", import.meta.url), "utf8");
  assert.match(server, /from credit_note_items cni join credit_notes cn on cn\.id = cni\.credit_note_id/);
  assert.match(server, /buildStockDetail\([^\n]*returnRows\.map\(lineOf\)\)/);
  assert.match(server, /buildItemByParty\([^\n]*returnRows\.map\(lineOf\)\)/);
});
