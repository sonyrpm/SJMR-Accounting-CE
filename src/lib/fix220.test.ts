import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { commitIncl, rateShown, toggleIncl } from "./incl-vat.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const form = readFileSync(join(ROOT, "src/components/purchase-form.tsx"), "utf8");

test("purchase bill and order use the new calmer layout by default, Classic brings the old one back", () => {
  assert.match(form, /useFormClassic\(\)/);
  for (const mark of ["data-more-details", "data-line-details", "data-add-line-row", "data-form-total", 'className="doc-lines doc-new"', "data-form-head"]) {
    assert.ok(form.includes(mark), `purchase form lost ${mark}`);
  }
  // the classic block still has every old field, written once as constants
  for (const name of ["vendorPicker", "vendorSummary", "priceMemory", "fNo", "fDate", "fPo", "fPay", "fCharge", "fTax", "fRc", "fItc", "fCash", "notesField", "totalsBody"]) {
    assert.ok(new RegExp(`const ${name} = (noTaxCompany\\(\\) \\? null : )?\\(`).test(form), `constant ${name} missing`);
    assert.ok(new RegExp(`\\{${name}\\}`).test(form), `constant ${name} is not used`);
  }
});

test("the header shows only the vendor, the number and the date; the rest is under More details (bill only)", () => {
  const head = form.slice(form.indexOf('<Card data-form-head="">'), form.indexOf("</Card>", form.indexOf('<Card data-form-head="">')));
  assert.ok(head.includes("{vendorPicker}") && head.includes("{fNo}") && head.includes("{fDate}"));
  const more = head.slice(head.indexOf('data-more-grid=""'));
  for (const f of ["{fPo}", "{fCharge}", "{fTax}", "{fRc}", "{fItc}"]) assert.ok(more.includes(f), `${f} must sit under More details`);
  assert.ok(!head.slice(0, head.indexOf('data-more-grid=""')).includes("{fPay}"), "Pay is not in the header");
  assert.ok(head.includes('kind === "bill" ? ('), "the purchase order has nothing to put under More details");
});

test("the incl. VAT tick is on purchase order lines only and converts like the sales form", () => {
  assert.match(form, /kind === "po" && \(orderInclOffered\(\) \|\| it\.inclTick\) \? \(\s*<label className=\{`doc-incl/);
  assert.ok(form.includes("toggleIncl(") && form.includes("commitIncl(") && form.includes("rateShown("));
  // 100 typed with the tick on becomes 95.24 at 5% and unticking gives 100.00 back
  const net = toggleIncl({ unitPrice: 100 }, true, 0.05);
  assert.equal(Number(Number(net.unitPrice).toFixed(2)), 95.24);
  assert.equal(rateShown(Number(net.unitPrice), true), 95.24);
  const back = toggleIncl({ unitPrice: Number(net.unitPrice), inclTick: true, inclDirty: false }, false, 0.05);
  assert.equal(back.unitPrice, 100);
  // a price typed while the tick is on is converted when the box is left
  const typed = commitIncl({ unitPrice: 210, inclTick: true, inclDirty: true }, 0.05);
  assert.equal(Number(Number(typed?.unitPrice).toFixed(2)), 200);
  // the saved payload never carries the screen-only fields
  const payload = form.slice(form.indexOf("items: items.filter((i) => i.description.trim())"), form.indexOf("items: items.filter((i) => i.description.trim())") + 700);
  assert.ok(!payload.includes("inclTick") && !payload.includes("inclDirty"));
});

test("the purchase form keeps the same save and total rules (no change to posting)", () => {
  assert.ok(form.includes("savePurchaseOrder(") && form.includes("savePurchase("));
  assert.ok(form.includes("documentVat(items.map((it) => ({ amount: it.amount, rate: vatFraction })), discount, vatKind, \"purchase\")"));
});
