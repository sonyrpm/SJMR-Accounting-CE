// Fix 857: the purchase bill has the compact PC form of Fix 855; the phone, Classic and what is saved stay the same.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../components/purchase-form.tsx", import.meta.url), "utf8");

test("the compact bill keeps every field: vendor, number, date and due date on top, the rest in More details", () => {
  const head = src.slice(src.indexOf("data-compact-head"), src.indexOf('<Card data-form-head="">\n        <div className="grid items-start'));
  const top = head.slice(0, head.indexOf("data-more-grid"));
  for (const part of ["{vendorPicker}", "{fNo}", "{fBillDate}", "{fDue}", "<PartyRow", "priceMemory", 'data-more-link=""']) assert.ok(top.includes(part), part);
  const more = head.slice(head.indexOf("data-more-grid"));
  for (const part of ["{fPo}", "{fCharge}", "{fTax}", "{fRc}", "{fItc}"]) assert.ok(more.includes(part), part);
  for (const field of ["fBillDate", "fDue", "fPay", "fCash", "paymentFields"]) assert.equal(src.split(`const ${field} =`).length - 1, 1, `${field} is written once for every layout`);
});

test("Save & Print stays on the purchase order: a purchase bill has no print", () => {
  assert.match(src, /\{compact && kind === "po" && !id \? <Button[^\n]{0,250}startSave\(true\)/);
  assert.match(src, /adds=\{kind === "bill" && !id && paymentMethod === "CREDIT" \? payable : 0\}/, "only a new unpaid bill adds to what we owe");
});
