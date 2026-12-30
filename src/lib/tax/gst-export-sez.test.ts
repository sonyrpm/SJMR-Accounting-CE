import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildGstr1, buildGstr3b, type GstLine, type GstSaleDoc } from "./packs/in/gstr.ts";
import { buildGstReportSet } from "./packs/in/gst-reports.ts";
import { FOREIGN_CODE, supplyDeclaration, supplyProblem, normalizeSupplyType } from "./packs/in/export-supply.ts";
import { gstState } from "./packs/in/states.ts";
import { parseGstin } from "./packs/in/gstin.ts";
import { checkCompanyTax } from "./party-tax.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const line = (over: Partial<GstLine> = {}): GstLine => ({ hsn: "100630", description: "Rice", unit: "KG", qty: 2, ratePct: 0, taxable: 1000, igst: 0, cgst: 0, sgst: 0, ...over });
const inv = (over: Partial<GstSaleDoc> = {}): GstSaleDoc => ({
  kind: "INV", number: "EX-1", date: "2026-10-05", value: 1000, buyerGstin: "", buyerName: "Buyer Inc", placeOfSupply: "96",
  reverseCharge: false, taxKind: "ZERO", supplyType: "EXPORT_LUT", lines: [line()], ...over,
});
const base: Parameters<typeof supplyProblem>[0] = { type: "EXPORT_LUT" as const, enabled: true, hadType: "", kind: "ZERO", taxTotal: 0, placeCode: "96", companyState: "27", buyerGstin: "" };

test("supply type rules", () => {
  assert.equal(supplyProblem(base), "");
  assert.match(supplyProblem({ ...base, kind: "STANDARD", taxTotal: 18 }), /LUT/i);
  assert.match(supplyProblem({ ...base, type: "EXPORT_IGST", kind: "STANDARD", taxTotal: 0 }), /tax/i);
  assert.equal(supplyProblem({ ...base, type: "EXPORT_IGST", kind: "STANDARD", taxTotal: 180 }), "");
  assert.match(supplyProblem({ ...base, placeCode: "27" }), /foreign|place/i);
  assert.match(supplyProblem({ ...base, type: "SEZ_LUT", placeCode: "29" }), /GSTIN/i);
  assert.equal(supplyProblem({ ...base, type: "SEZ_LUT", placeCode: "29", buyerGstin: "29AAACH7409R1Z0" }), "");
  assert.match(supplyProblem({ ...base, type: "SEZ_IGST", kind: "STANDARD", taxTotal: 90, placeCode: "27", buyerGstin: "27AAACH7409R1Z1" }), /./);
  assert.match(supplyProblem({ ...base, type: "", placeCode: "96" }), /./);
  assert.match(supplyProblem({ ...base, enabled: false }), /setting|Settings/i);
  assert.equal(supplyProblem({ ...base, enabled: false, hadType: "EXPORT_LUT" }), "");
  assert.equal(normalizeSupplyType("junk"), "");
  assert.match(supplyDeclaration("EXPORT_LUT"), /LUT/);
});

test("foreign code 96 is for exports only", () => {
  assert.equal(FOREIGN_CODE, "96");
  assert.ok(gstState("96"));
  assert.equal(parseGstin("96AAACH7409R1Z0").ok, false);
  assert.equal(checkCompanyTax("IN", { taxId: "", stateCode: "96" }).ok, false);
});

test("GSTR-1 lists exports in 6A and SEZ as B2B SEWP / SEWOP", () => {
  const exp1 = inv();
  const exp2 = inv({ number: "EX-2", supplyType: "EXPORT_IGST", taxKind: "STANDARD", value: 1180, lines: [line({ ratePct: 18, igst: 180 })] });
  const sez = inv({ number: "SZ-1", supplyType: "SEZ_LUT", placeOfSupply: "29", buyerGstin: "29AAACH7409R1Z0" });
  const g1 = buildGstr1({ gstin: "27AAPFU0939F1ZV", stateCode: "27", from: "2026-10-01", to: "2026-10-31", docs: [exp1, exp2, sez] });
  assert.deepEqual(g1.exp.map((e) => e.exp_typ).sort(), ["WOPAY", "WPAY"]);
  assert.equal(g1.exp.find((e) => e.exp_typ === "WPAY")!.inv[0].itms[0].iamt, 180);
  assert.equal(g1.b2b[0].inv[0].inv_typ, "SEWOP");
  assert.equal(g1.warnings.filter((w) => /zero-rated/.test(w)).length, 0);
});

test("notes against export and SEZ invoices are listed, not dropped", () => {
  const crnExp = inv({ kind: "CRN", number: "CN-1", value: 590, supplyType: "EXPORT_IGST", taxKind: "STANDARD", lines: [line({ ratePct: 18, taxable: 500, igst: 90 })] });
  const dbnExp = inv({ kind: "DBN", number: "DN-1", supplyType: "EXPORT_LUT" });
  const crnSez = inv({ kind: "CRN", number: "CN-2", supplyType: "SEZ_LUT", placeOfSupply: "29", buyerGstin: "29AAACH7409R1Z0" });
  const g1 = buildGstr1({ gstin: "27AAPFU0939F1ZV", stateCode: "27", from: "2026-10-01", to: "2026-10-31", docs: [crnExp, dbnExp, crnSez] });
  assert.deepEqual(g1.cdnur.map((n) => n.typ).sort(), ["EXPWOP", "EXPWP"]);
  assert.equal(g1.cdnr[0].nt[0].inv_typ, "SEWOP");
  assert.equal(g1.warnings.length, 0);
  const g3 = buildGstr3b({ stateCode: "27", from: "2026-10-01", to: "2026-10-31", sales: [inv({ supplyType: "EXPORT_IGST", taxKind: "STANDARD", value: 1180, lines: [line({ ratePct: 18, igst: 180 })] }), crnExp], purchases: [] });
  assert.equal(g3.zeroRated.txval, 500);
  assert.equal(g3.zeroRated.iamt, 90);
});

test("GSTR-3B puts export and SEZ into 3.1(b) and the IGST paid into the payable", () => {
  const exp2 = inv({ number: "EX-2", supplyType: "EXPORT_IGST", taxKind: "STANDARD", value: 1180, lines: [line({ ratePct: 18, igst: 180 })] });
  const g3 = buildGstr3b({ stateCode: "27", from: "2026-10-01", to: "2026-10-31", sales: [inv(), exp2], purchases: [] });
  assert.equal(g3.zeroRated.txval, 2000);
  assert.equal(g3.zeroRated.iamt, 180);
  assert.equal(g3.outward.txval, 0);
  assert.equal(g3.payable.igst, 180);
});

test("reports show the supply type and the exports row", () => {
  const sales = [inv()];
  const gstr1 = buildGstr1({ gstin: "27AAPFU0939F1ZV", stateCode: "27", from: "2026-10-01", to: "2026-10-31", docs: sales });
  const gstr3b = buildGstr3b({ stateCode: "27", from: "2026-10-01", to: "2026-10-31", sales, purchases: [] });
  const r = buildGstReportSet({ sales, purchases: [], gstr1, gstr3b });
  assert.match(String(r.salesRegister.rows[0][6]), /Export/);
  assert.ok(r.gstr1Summary.rows.some((x) => String(x[0]).startsWith("6A")));
});

test("wiring: settings, save check, form, e-invoice refusal, print", () => {
  assert.match(read("migrations/0069_export_sez_options.sql"), /gst_export_enabled/);
  assert.match(read("src/lib/books-repair.ts"), /gst_export_enabled/);
  assert.match(read("src/lib/server/sales.ts"), /supplyProblem\(/);
  assert.match(read("src/lib/server/masters.ts"), /gst_export_enabled/);
  assert.match(read("src/routes/_authed/settings.tsx"), /gst_export_enabled/);
  assert.match(read("src/components/invoice-form.tsx"), /Supply type/);
  assert.match(read("src/lib/server/gst-returns.ts"), /Export and SEZ e-invoices are not built/);
  assert.match(read("src/lib/gst-sheet-model.ts"), /supplyDeclaration/);
});
