// Fix 646: tax codes of a General company (code, label, category, use, authority, exemption reason, valid dates).
import assert from "node:assert/strict";
import test from "node:test";
import { checkTaxCode, defaultCategory, kindForCategory, taxCodeOf, taxCodeProblem, type TaxCodeRow } from "./tax-code.ts";
import { buildGeneralTaxReport } from "./general-tax-report.ts";

const row = (patch: Partial<TaxCodeRow>): TaxCodeRow => ({ id: "x", name: "VAT@16%", rate: 16, isActive: true, ...taxCodeOf({ name: "VAT@16%", rate: 16 }), ...patch });

test("Fix 646: category must fit the rate; exemption reason only on 0% codes", () => {
  assert.equal(checkTaxCode({ category: "standard" }, { name: "Zero", rate: 0, isActive: true }, []).ok, false);
  assert.equal(checkTaxCode({ category: "exempt" }, { name: "VAT", rate: 16, isActive: true }, []).ok, false);
  assert.equal(checkTaxCode({ category: "standard", exemptReason: "Medical" }, { name: "VAT", rate: 16, isActive: true }, []).ok, false);
  const ok = checkTaxCode({ category: "exempt", exemptReason: "Financial services", scope: "sales", code: "EX" }, { name: "Exempt", rate: 0, isActive: true }, []);
  assert.equal(ok.ok, true);
  assert.equal(ok.ok && ok.value.code, "EX");
  assert.equal(checkTaxCode({ validFrom: "2027-01-02", validTo: "2027-01-01" }, { name: "VAT", rate: 16, isActive: true }, []).ok, false);
});

test("Fix 646: two active versions of one code may not overlap in dates", () => {
  const old = row({ id: "a", code: "VAT", validTo: "2026-12-31" });
  assert.equal(checkTaxCode({ code: "vat", validFrom: "2027-01-01" }, { name: "VAT@18%", rate: 18, isActive: true }, [old]).ok, true);
  const clash = checkTaxCode({ code: "VAT", validFrom: "2026-06-01" }, { name: "VAT@18%", rate: 18, isActive: true }, [old]);
  assert.equal(clash.ok, false);
  assert.match(!clash.ok ? clash.reason : "", /already has an active version/);
  assert.equal(checkTaxCode({ code: "VAT", validFrom: "2026-06-01" }, { name: "VAT@18%", rate: 18, isActive: false }, [old]).ok, true, "an inactive version may overlap");
});

test("Fix 646: a code is refused on the wrong side or outside its dates; categories give the kind", () => {
  assert.match(taxCodeProblem(row({ scope: "purchases" }), "sales", "2026-11-05"), /purchases only/);
  assert.match(taxCodeProblem(row({ validFrom: "2027-01-01" }), "sales", "2026-11-05"), /valid from 2027-01-01/);
  assert.match(taxCodeProblem(row({ validTo: "2026-10-31" }), "purchases", "2026-11-05"), /valid until 2026-10-31/);
  assert.equal(taxCodeProblem(row({}), "sales", "2026-11-05"), "");
  assert.deepEqual(["standard", "reduced", "zero", "exempt", "out_of_scope"].map((c) => kindForCategory(c as never)), ["STANDARD", "STANDARD", "ZERO", "EXEMPT", "EXEMPT"]);
  assert.equal(defaultCategory("Exempt", 0), "exempt");
  assert.equal(defaultCategory("VAT 0%", 0), "zero");
});

test("Fix 646: the report keeps zero-rated, exempt and out-of-scope sales apart", () => {
  const doc = (id: string, taxable: number, tax: number) => ({ kind: "invoice" as const, id, date: "2026-11-05", no: id, party: "A", taxNo: "", taxable, tax, total: taxable + tax, vatKind: "STANDARD", recoverable: true });
  const r = buildGeneralTaxReport({
    taxName: "VAT", from: "2026-11-01", to: "2026-11-30", purchases: [], purchaseLines: [], parts: [],
    sales: [doc("i1", 150, 16)],
    saleLines: [
      { docId: "i1", ratePct: 16, amount: 100, tax: 16, category: "standard", code: "VAT" },
      { docId: "i1", ratePct: 0, amount: 30, tax: 0, category: "exempt", code: "EX" },
      { docId: "i1", ratePct: 0, amount: 20, tax: 0, category: "out_of_scope", code: "OOS" },
    ],
  });
  assert.deepEqual(r.outputByRate, [
    { ratePct: 16, taxable: 100, tax: 16, category: "standard", code: "VAT" },
    { ratePct: 0, taxable: 30, tax: 0, category: "exempt", code: "EX" },
    { ratePct: 0, taxable: 20, tax: 0, category: "out_of_scope", code: "OOS" },
  ]);
  assert.equal(r.totals.salesTaxable, 150);
  assert.equal(r.totals.outputTax, 16);
});
