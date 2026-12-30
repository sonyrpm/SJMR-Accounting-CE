import assert from "node:assert/strict";
import test from "node:test";
import { parsePosPrefs, posSettlement } from "./pos.ts";

test("cash tender above the total posts the invoice amount and keeps the change", () => {
  const result = posSettlement({ total: 175, tendered: 200, method: "CASH", walkIn: true });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.invoiceMethod, "CREDIT");
  assert.equal(result.receipt, 175);
  assert.equal(result.change, 25);
  assert.equal(result.receiptMethod, "CASH");
});

test("walk-in credit and partial cash are refused", () => {
  const credit = posSettlement({ total: 175, tendered: 0, method: "CREDIT", walkIn: true });
  assert.equal(credit.ok, false);
  const partial = posSettlement({ total: 175, tendered: 50, method: "CASH", walkIn: true });
  assert.equal(partial.ok, false);
});

test("a real customer can take a partial receipt and leave the balance", () => {
  const result = posSettlement({ total: 175, tendered: 50, method: "CASH", walkIn: false });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.receipt, 50);
  assert.equal(result.change, 0);
  assert.equal(result.invoiceMethod, "CREDIT");
});

test("card and bank cannot give cash change", () => {
  const card = posSettlement({ total: 175, tendered: 200, method: "CARD", walkIn: false });
  assert.equal(card.ok, false);
  const bank = posSettlement({ total: 175, tendered: 200, method: "BANK_TRANSFER", walkIn: true });
  assert.equal(bank.ok, false);
  const exact = posSettlement({ total: 175, tendered: 175, method: "CARD", walkIn: true });
  assert.equal(exact.ok, true);
  if (!exact.ok) return;
  assert.equal(exact.receipt, 175);
  assert.equal(exact.change, 0);
  assert.equal(exact.receiptMethod, "CARD");
});

test("credit with no cash leaves the whole invoice on the customer", () => {
  const result = posSettlement({ total: 80, tendered: 0, method: "CREDIT", walkIn: false });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.receipt, 0);
  assert.equal(result.change, 0);
});

test("pos prefs ignore a bad payload", () => {
  assert.deepEqual(parsePosPrefs("nope").permanentUserIds, []);
  const parsed = parsePosPrefs(JSON.stringify({ permanentUserIds: ["u1", "u1"], petty: [{ id: "", accountCode: "1" }] }));
  assert.deepEqual(parsed.permanentUserIds, ["u1"]);
  assert.equal(parsed.petty.length, 0);
});
