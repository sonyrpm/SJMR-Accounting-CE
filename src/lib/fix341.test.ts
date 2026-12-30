import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { serviceCodeProblem } from "./einvoice-lines.ts";

const part = readFileSync("src/components/add-service-item.tsx", "utf8");
const form = readFileSync("src/components/invoice-form.tsx", "utf8");

test("Fix 341: a typed line can be added as a service item with its service code and linked in one step", () => {
  assert.match(part, /item_kind: "SERVICE"/);
  assert.match(part, /hsn_code: code\.trim\(\)/);
  assert.match(part, /serviceCodeProblem\(code\)/);
  assert.match(part, /Add as service item/);
  // the invoice form shows it for each typed line (only with the inventory add right) and links the new item to that line
  assert.match(form, /<AddServiceItem name=\{line\.description\.trim\(\)\}/);
  assert.match(form, /can\("inventory","add"\) \? <div className="mt-2"><AddServiceItem/);
  assert.match(form, /await pickSalesItem\(line\.id,made\)/);
});

test("Fix 341: the service code rule is the one the item form uses", () => {
  assert.equal(serviceCodeProblem("9999"), "");
  assert.notEqual(serviceCodeProblem("bad@code"), "");
  assert.notEqual(serviceCodeProblem("x".repeat(21)), "");
});
