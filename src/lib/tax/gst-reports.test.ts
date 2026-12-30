import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildGstr1, buildGstr3b, type GstLine, type GstPurchaseDoc, type GstSaleDoc } from "./packs/in/gstr.ts";
import { buildGstReportSet } from "./packs/in/gst-reports.ts";
import { reportGroups } from "../report-catalog.ts";
import { GST_REPORT_TABS, isGstReportTab } from "../gst-report-pack.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const line = (over: Partial<GstLine> = {}): GstLine => ({ hsn: "100630", description: "Rice", unit: "KG", qty: 2, ratePct: 18, taxable: 200, igst: 0, cgst: 18, sgst: 18, ...over });
const inv = (over: Partial<GstSaleDoc> = {}): GstSaleDoc => ({
  kind: "INV", number: "2026/0001", date: "2026-10-05", value: 236, buyerGstin: "27AAACH7409R1Z1", buyerName: "Local Buyer", placeOfSupply: "27",
  reverseCharge: false, taxKind: "STANDARD", lines: [line()], ...over,
});
const bill = (over: Partial<GstPurchaseDoc> = {}): GstPurchaseDoc => ({
  kind: "BILL", number: "B-1", date: "2026-10-06", supplierGstin: "29AAACH7409R1ZX", supplierName: "Karnataka Supplier", supplierState: "29",
  taxKind: "STANDARD", taxable: 400, igst: 72, cgst: 0, sgst: 0, value: 472, recoverable: true, ...over,
});

function set(sales: GstSaleDoc[], purchases: GstPurchaseDoc[]) {
  const args = { stateCode: "27", from: "2026-10-01", to: "2026-10-31" };
  const gstr1 = buildGstr1({ gstin: "27AAPFU0939F1ZV", ...args, docs: sales });
  const gstr3b = buildGstr3b({ ...args, sales, purchases });
  return buildGstReportSet({ sales, purchases, gstr1, gstr3b });
}

test("GST sales register: one row per document, credit notes negative, totals net", () => {
  const cn = inv({ kind: "CRN", number: "CN-1", value: 59, lines: [line({ taxable: 50, cgst: 4.5, sgst: 4.5 })] });
  const r = set([inv(), cn], []).salesRegister;
  assert.equal(r.rows.length, 2);
  assert.deepEqual(r.rows[0].slice(2, 3), ["2026/0001"]);
  assert.equal(r.rows[1][7], -50);
  assert.equal(r.rows[1][12], -59);
  assert.deepEqual(r.total, ["Total", "", "", "", "", "", "", 150, 13.5, 13.5, 0, 27, 177]);
});

test("rate summary, liability and ITC agree with the GSTR-3B figures", () => {
  const sales = [inv(), inv({ number: "2026/0002", value: 105, lines: [line({ ratePct: 5, taxable: 100, cgst: 2.5, sgst: 2.5 })] })];
  const rs = set(sales, [bill()]);
  assert.deepEqual(rs.rateSummary.rows.map((x) => x[0]), ["5%", "18%"]);
  assert.deepEqual(rs.rateSummary.total, ["Total", 300, 20.5, 20.5, 0, 41]);
  // output 41, input credit 72 (IGST): net -31 = a credit carried forward
  const liab = rs.liability.rows;
  assert.deepEqual(liab[0], ["Output tax (3.1 a + reverse charge d)", 20.5, 20.5, 0, 41]);
  assert.deepEqual(liab[1], ["Less: net input tax credit", 0, 0, 72, 72]);
  assert.equal(liab[2][4], -31);
  assert.equal(rs.itc.rows[0][9], 72);
  assert.equal(rs.itc.rows[0][10], "Yes");
  assert.equal(rs.purchaseRegister.total?.[10], 72);
});

test("GSTR-1 and HSN summaries come from the same builder as the return", () => {
  const rs = set([inv(), inv({ number: "2026/0003", buyerGstin: "", buyerName: "Walk-in", value: 118, lines: [line({ taxable: 100, cgst: 9, sgst: 9 })] })], []);
  const g = rs.gstr1Summary.rows;
  assert.equal(g[0][1], 1); // one B2B invoice
  assert.equal(g[2][1], 1); // one B2C small row group
  assert.equal(rs.hsnSummary.rows[0][0], "100630");
  assert.equal(rs.hsnSummary.total?.[5], 300);
});

test("an empty period gives empty tables, not errors", () => {
  const rs = set([], []);
  assert.deepEqual(rs.salesRegister.rows, []);
  assert.deepEqual(rs.rateSummary.rows, []);
  assert.equal(rs.liability.rows[2][4], 0);
});

test("India sees GST reports and no VAT reports; the UAE sees VAT reports and no GST", () => {
  const ids = (tax: "vat" | "gst") => reportGroups({ payroll: false, jobs: false, tax }).flatMap((g) => g.reports.map((x) => x.id));
  const india = ids("gst");
  const uae = ids("vat");
  assert.ok(!india.includes("vat") && !india.includes("vat201"));
  for (const t of GST_REPORT_TABS) {
    assert.ok(india.includes(t), `India lists ${t}`);
    assert.ok(!uae.includes(t), `UAE hides ${t}`);
  }
  assert.ok(uae.includes("vat") && uae.includes("vat201"));
  assert.deepEqual(ids("vat"), ids(undefined as unknown as "vat"));
  assert.ok(isGstReportTab("gst-itc") && !isGstReportTab("vat"));
});

test("wiring: the server refuses the other country's reports and the screen follows the company's tax", () => {
  assert.match(read("src/lib/server/ledger.ts"), /assertUaeBooks\("The VAT report"\)/);
  assert.match(read("src/lib/server/vat201.ts"), /assertUaeBooks\("The VAT 201 report"\)/);
  const server = read("src/lib/server/gst-returns.ts");
  const at = server.indexOf("export const gstReports");
  assert.ok(at > 0);
  assert.match(server.slice(at, at + 900), /requireIndia\(\)/);
  const screen = read("src/routes/_authed/reports.tsx");
  assert.match(screen, /VAT reports are for UAE companies/);
  assert.match(screen, /GST reports are for India companies/);
  assert.match(screen, /tax=\{taxMode\}/);
  assert.match(read("src/components/app-shell.tsx"), /Reports & GST/);
});

test("pack: a rate prints as a percentage and counts as plain numbers", async () => {
  const { gstCellText } = await import("../gst-report-pack.ts");
  const t = { headers: ["Rate", "Quantity", "Taxable"], rows: [] };
  const money = (n: number) => `₹${n.toFixed(2)}`;
  assert.equal(gstCellText(t, 18, 0, money), "18%");
  assert.equal(gstCellText(t, 5, 1, money), "5");
  assert.equal(gstCellText(t, 350, 2, money), "₹350.00");
});

test("printed report headers name the company's tax number: TRN for the UAE, GSTIN for India", async () => {
  const { setActiveRegime } = await import("./meta.ts");
  const { taxIdLabel } = await import("../tax-id-label.ts");
  const { statementDocumentHtml } = await import("../statement-layout.ts");
  try {
    setActiveRegime("AE");
    assert.equal(taxIdLabel(), "TRN");
    setActiveRegime("IN");
    assert.equal(taxIdLabel(), "GSTIN");
    assert.ok(typeof statementDocumentHtml === "function");
  } finally {
    setActiveRegime("AE");
  }
  for (const f of ["src/lib/statement-layout.ts", "src/lib/report-export.ts", "src/lib/financial-statement.ts", "src/components/financial-statement.tsx"]) {
    assert.doesNotMatch(read(f), /`TRN \$\{/, `${f} still prints a fixed TRN label`);
  }
});
