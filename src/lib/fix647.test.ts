// Fix 647-649: General extra taxes (percentage, fixed per unit, compound), chosen accounts, and the setup preview.
import assert from "node:assert/strict";
import test from "node:test";
import { previewGeneralTax } from "./general-tax-preview.ts";
import { computeExtras } from "./general-extras.ts";
import { checkGeneralTax, type GeneralTax } from "./tax/packs/gen/profile.ts";

const setup = (patch: Record<string, unknown>): GeneralTax => {
  const r = checkGeneralTax({ taxOn: true, taxName: "VAT", taxIdLabel: "TIN", countryCode: "ZZ", defaultRatePct: 10, ...patch });
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const one = { price: 100, quantity: 1, discount: 0 };
const amounts = (s: ReturnType<typeof previewGeneralTax>) => s.taxes.map((t) => [t.name, t.base, t.amount]);

test("brief: one 10% tax split 60/40 is 10.00 posted as 6.00 and 4.00; total 110.00", () => {
  const s = previewGeneralTax(setup({ parts: [{ name: "State", sharePct: 60 }, { name: "Federal", sharePct: 40 }] }), one, "sales");
  assert.deepEqual(s.taxes.map((t) => [t.amount, t.account]), [[6, "6014"], [4, "6016"]]);
  assert.equal(s.total, 110);
});

test("brief: independent 10% and 5% on the same base: 10.00 and 5.00, total 115.00", () => {
  const s = previewGeneralTax(setup({ extras: [{ name: "Levy", kind: "percent", value: 5 }] }), one, "sales");
  assert.deepEqual(amounts(s), [["VAT", 100, 10], ["Levy", 100, 5]]);
  assert.equal(s.total, 115);
});

test("brief: 10% followed by 5% on the tax-inclusive base: second base 110.00, 10.00 and 5.50, total 115.50", () => {
  const s = previewGeneralTax(setup({ extras: [{ name: "Levy", kind: "percent", value: 5, compound: true }] }), one, "sales");
  assert.deepEqual(amounts(s), [["VAT", 100, 10], ["Levy", 110, 5.5]]);
  assert.equal(s.total, 115.5);
  assert.deepEqual(s.journal.map((j) => [j.account, j.debit, j.credit]), [["AR", 115.5, 0], ["Sales", 0, 100], ["6014", 0, 10], ["6021", 0, 5.5]]);
});

test("brief: inclusive price 116.00 at 16%: base 100.00, tax 16.00, customer owes 116.00", () => {
  const s = previewGeneralTax(setup({ defaultRatePct: 16 }), { price: 116, quantity: 1, discount: 0, inclusive: true }, "sales");
  assert.deepEqual([s.net, s.tax, s.total], [100, 16, 116]);
});

test("brief: reverse-charge expense 100.00 at 10%, 40% recoverable: Dr expense 106 and input 4, Cr supplier 100 and output 10", () => {
  const s = previewGeneralTax(setup({ reverseCharge: true, inputRecovery: "partial", recoverPct: 40 }), { ...one, reverse: true }, "purchases");
  assert.deepEqual(s.journal.map((j) => [j.what.split(" ")[0], j.debit, j.credit]), [["Cost", 106, 0], ["Input", 4, 0], ["Supplier", 0, 100], ["Output", 0, 10]]);
});

test("fixed per unit, sides and discounts", () => {
  const extras = setup({ extras: [{ name: "Excise", kind: "fixed", value: 2, scope: "sales" }, { name: "Levy", kind: "percent", value: 5, compound: true }] }).extras;
  const r = computeExtras(extras, "sales", [{ amount: 100, quantity: 3, tax: 10, ratePct: 10 }, { amount: 50, quantity: 1, tax: 0, ratePct: 0 }], 0);
  assert.deepEqual(r.taxes.map((t) => [t.name, t.base, t.amount]), [["Excise", 3, 6], ["Levy", 116, 5.8]], "compound base = net + VAT + excise; 0% line has no extra tax");
  const buy = computeExtras(extras, "purchases", [{ amount: 100, quantity: 3, tax: 10, ratePct: 10 }], 0);
  assert.deepEqual(buy.taxes.map((t) => t.name), ["Levy"], "excise is for sales only");
  const disc = computeExtras(extras, "purchases", [{ amount: 100, quantity: 1, tax: 9, ratePct: 10 }], 10);
  assert.equal(disc.taxes[0].base, 99, "net after the discount (90) + its tax (9)");
});

test("Fix 648: an account cannot serve two purposes; reverse charge and extra taxes not together", () => {
  const dup = checkGeneralTax({ taxOn: true, taxName: "VAT", taxIdLabel: "TIN", countryCode: "ZZ", defaultRatePct: 10, extras: [{ name: "Levy", kind: "percent", value: 5, output: "6014" }] });
  assert.equal(dup.ok, false);
  assert.match(!dup.ok ? dup.error : "", /Account 6014 is chosen for both/);
  assert.equal(checkGeneralTax({ taxOn: true, taxName: "VAT", taxIdLabel: "TIN", countryCode: "ZZ", defaultRatePct: 10, reverseCharge: true, extras: [{ name: "Levy", kind: "percent", value: 5 }] }).ok, false);
  assert.equal(checkGeneralTax({ taxOn: true, taxName: "VAT", taxIdLabel: "TIN", countryCode: "ZZ", defaultRatePct: 10, extras: [{ name: "Excise", kind: "fixed", value: 2, compound: true }] }).ok, false);
  const custom = setup({ parts: [{ name: "State", sharePct: 50 }, { name: "Federal", sharePct: 50, output: "6040", input: "2040" }] });
  assert.deepEqual([custom.parts[1].output, custom.parts[1].input], ["6040", "2040"]);
});
