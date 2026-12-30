import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setCurrencyDisplay } from "./currency-display.ts";
import { normalizeReportDesign, REPORT_SETS } from "./report-design.ts";
import { rowsFromGrid, tableColumns, tablePack, tableSection, tableSheet } from "./report-tables.ts";
import { dueReportPack } from "./due-report-pack.ts";
import { gstPack, GST_REPORT_TABS } from "./gst-report-pack.ts";
import { buildGstReportSet } from "./tax/packs/in/gst-reports.ts";
import { sampleReportDoc } from "./report-design-sample.ts";
import { platformArticleHtml } from "./report-platform.ts";

setCurrencyDisplay(null);
const company = { company_name: "Al Noor Trading LLC", address: "Ajman" };
const design = (reports: Record<string, unknown>) => normalizeReportDesign({ reports });

const salesRows = [
  { date: "2026-10-03", no: "INV-1", code: "C1", party: "<b>Customer</b> & Co", taxId: "100", taxable: 100, vat: 5, total: 105, paid: 0, balance: 105 },
  { date: "2026-10-04", no: "INV-2", code: "C2", party: "Other", taxId: "", taxable: 200, vat: 10, total: 210, paid: 210, balance: 0 },
];
const salesTotals = { date: "Total", taxable: 300, vat: 15, total: 315, paid: 210, balance: 105 };
const base = { reportKey: "sales-register", title: "Sales report by invoice", from: "2026-10-01", to: "2026-10-31", company, currency: "AED", rows: salesRows, totals: salesTotals, excel: { name: "Sales invoices", file: "sales.xls" } };

test("a table report has the standard columns until the company changes them", () => {
  const pack = tablePack({ ...base, design: design({}) });
  assert.deepEqual(pack.sheets[0]!.headers, ["Date", "Invoice", "Code", "Customer", "Tax number", "Taxable", "VAT", "Total", "Paid", "Balance"]);
  assert.equal(pack.sheets[0]!.rows.length, 3, "two documents and the total");
  assert.deepEqual(pack.sheets[0]!.totalRows, [2]);
  assert.equal(pack.sheets[0]!.rows[2]![5], 300);
});

test("country headings are used until the company renames the column", () => {
  const labels = { taxId: "TRN", vat: "GST" };
  const plain = tablePack({ ...base, labels, design: design({}) });
  assert.ok(plain.sheets[0]!.headers.includes("TRN") && plain.sheets[0]!.headers.includes("GST"));
  const renamed = tablePack({ ...base, labels, design: design({ "sales-register": [{ id: "date", show: true }, { id: "vat", show: true, label: "Tax amount" }, { id: "total", show: true }] }) });
  assert.deepEqual(renamed.sheets[0]!.headers, ["Date", "Tax amount", "Total"]);
});

test("hidden columns leave print and Excel; the order of the columns is kept", () => {
  const d = design({ "sales-register": [{ id: "total", show: true }, { id: "no", show: true }, { id: "date", show: false }, { id: "balance", show: true }] });
  const pack = tablePack({ ...base, design: d });
  assert.deepEqual(pack.sheets[0]!.headers, ["Total", "Invoice", "Balance"]);
  assert.deepEqual(pack.sheets[0]!.rows[0], [105, "INV-1", 105]);
  assert.ok(!pack.fullHtml.includes("<th class=\"\">Date</th>"));
  assert.match(pack.fullHtml, /Total<\/th>/);
});

test("names typed by people are escaped in the printed copy", () => {
  const pack = tablePack({ ...base, design: design({}) });
  assert.ok(!pack.fullHtml.includes("<b>Customer</b>"));
  assert.match(pack.fullHtml, /&lt;b&gt;Customer&lt;\/b&gt;/);
  assert.match(pack.article, /Printed on/);
});

test("rows of a section kind are headings in print and left out of Excel; subtotals are bold rows", () => {
  const sheet = tableSheet(tableColumns("income-expense", design({})), [
    { code: "Income", rowKind: "section" },
    { code: "4000", name: "Sales", amount: 100 },
    { name: "Income total", amount: 100, rowKind: "subtotal" },
  ], { name: "Net income", amount: 100 }, { name: "Income expense" });
  assert.equal(sheet.rows.length, 3);
  assert.deepEqual(sheet.totalRows, [1, 2]);
  assert.deepEqual(sheet.rows[0], ["4000", "Sales", 100]);
});

test("a table section uses the same report columns", () => {
  const section = tableSection("vat-documents", "Credit notes", [{ date: "2026-10-01", no: "CN-1", party: "X", taxId: "1", taxable: 1, vat: 0.05, total: 1.05 }], null, { design: design({}), labels: { vat: "GST" } });
  assert.equal(section.title, "Credit notes");
  assert.deepEqual(section.columns.map((c) => c.label), ["Date", "Document", "Customer / supplier", "Tax number", "Taxable", "GST", "Total"]);
});

const due = {
  basis: "Current outstanding", discrepancyCount: 0, unknownDueCount: 1, partyCount: 2, documentCount: 3, outstanding: 70,
  groups: [
    { partyId: "p1", partyCode: "P1", partyName: "Alpha <x>", count: 2, total: 60, paid: 10, credit: 0, outstanding: 50, rows: [
      { id: "1", partyId: "p1", partyCode: "P1", partyName: "Alpha <x>", number: "D-1", numberMissing: false, date: "2026-10-01", dueDate: "2026-10-31", total: 30, paid: 10, credit: 0, outstanding: 20, status: "Partially Paid" },
      { id: "2", partyId: "p1", partyCode: "P1", partyName: "Alpha <x>", number: "D-2", numberMissing: false, date: "2026-10-02", dueDate: null, total: 30, paid: 0, credit: 0, outstanding: 30, status: "Unpaid" },
    ] },
    { partyId: "p2", partyCode: "P2", partyName: "Beta", count: 1, total: 20, paid: 0, credit: 0, outstanding: 20, rows: [
      { id: "3", partyId: "p2", partyCode: "P2", partyName: "Beta", number: "D-3", numberMissing: false, date: "2026-10-03", dueDate: null, total: 20, paid: 0, credit: 0, outstanding: 20, status: "Unpaid" },
    ] },
  ],
};

test("due list: party headings in print, party columns on every Excel row, group totals bold", () => {
  const pack = dueReportPack(due as never, "sales", "AED", company);
  assert.match(pack.fullHtml, /P1 · Alpha &lt;x&gt;/);
  assert.ok(!pack.fullHtml.includes("Alpha <x>"));
  const sheet = pack.sheets[0]! as { headers: string[]; rows: Array<Array<string | number>>; totalRows?: number[] };
  assert.deepEqual(sheet.headers.slice(0, 3), ["Party code", "Party", "Invoice No"]);
  assert.equal(sheet.rows.length, 3 + 2 + 1, "three documents, two group totals and the grand total");
  assert.deepEqual(sheet.rows[0]!.slice(0, 3), ["P1", "Alpha <x>", "D-1"]);
  assert.deepEqual(sheet.totalRows, [2, 4, 5]);
  assert.equal(sheet.rows[5]![8], 70);
  assert.equal(pack.sheets[1]!.name, "Report notes");
});

const gstTable = buildGstReportSet({ sales: [], purchases: [], gstr1: { b2b: [], b2cl: [], b2cs: [], exp: [], cdnr: [], cdnur: [], hsn: [], nil: {}, docs: {} } as never, gstr3b: { outward: { txval: 0, iamt: 0, camt: 0, samt: 0 }, zeroRated: { txval: 0, iamt: 0 }, nilExempt: { txval: 0 }, reverse: { txval: 0, iamt: 0, camt: 0, samt: 0 }, itc: { rcm: { iamt: 0, camt: 0, samt: 0 }, other: { iamt: 0, camt: 0, samt: 0 }, reversed: { iamt: 0, camt: 0, samt: 0 }, ineligible: { iamt: 0, camt: 0, samt: 0 }, net: { iamt: 0, camt: 0, samt: 0 } }, payable: { cgst: 0, sgst: 0, igst: 0 } } as never });

test("the column ids of every GST report match the table its builder makes", () => {
  const tables = { "gst-sales": gstTable.salesRegister, "gst-purchases": gstTable.purchaseRegister, "gst-rate": gstTable.rateSummary, "gst-hsn": gstTable.hsnSummary, "gst-gstr1": gstTable.gstr1Summary, "gst-gstr3b": gstTable.gstr3bSummary, "gst-liability": gstTable.liability, "gst-itc": gstTable.itc };
  for (const tab of GST_REPORT_TABS) {
    const set = REPORT_SETS[tab]!;
    const headers = tables[tab].headers;
    assert.equal(set.columns.length, headers.length, tab);
    set.columns.forEach((col, i) => assert.ok(headers[i] === col.label || headers[i] === "", `${tab} column ${i}: ${headers[i]} / ${col.label}`));
  }
});

test("GST pack: a quantity and a rate print as plain text, Excel keeps the numbers, warnings are notes", () => {
  const table = { headers: ["HSN / SAC", "Description", "Unit", "Quantity", "Rate", "Taxable", "CGST", "SGST", "IGST", "Total tax", "Total value"], rows: [["1234", "Item <1>", "NOS", 10, 18, 100, 9, 9, 0, 18, 118]], total: ["Total", "", "", "", "", 100, 9, 9, 0, 18, 118] };
  const reports = Object.fromEntries(["salesRegister", "purchaseRegister", "rateSummary", "hsnSummary", "gstr1Summary", "gstr3bSummary", "liability", "itc"].map((k) => [k, table]));
  const data = { blocked: false, company: { name: "GST Co", gstin: "29ABCDE1234F1Z5" }, from: "2026-10-01", to: "2026-10-31", warnings: ["Review <this>"], reports } as never;
  const pack = gstPack("gst-hsn", data, "", "INR", company)!;
  assert.match(pack.fullHtml, /18%/);
  assert.match(pack.fullHtml, /Item &lt;1&gt;/);
  assert.match(pack.fullHtml, /Warning: Review &lt;this&gt;/);
  assert.equal(pack.sheets[0]!.rows[0]![3], 10);
  assert.equal(pack.sheets[0]!.rows[0]![4], 18);
  assert.ok(pack.sheets.some((s) => s.name === "Warnings"));
  assert.equal(gstPack("gst-hsn", { blocked: true } as never, ""), null);
});

test("every report set has unique column ids and a preview in the design screen", () => {
  for (const [key, set] of Object.entries(REPORT_SETS)) {
    assert.equal(new Set(set.columns.map((c) => c.id)).size, set.columns.length, key);
    assert.ok(set.columns.some((c) => c.on), key);
    const html = platformArticleHtml(sampleReportDoc(key, design({}), company, "AED"), design({}));
    assert.ok(html.length > 200, key);
  }
  assert.ok(Object.keys(REPORT_SETS).length >= 20);
});

test("the reports are wired to the common platform", () => {
  const reports = readFileSync(new URL("../routes/_authed/reports.tsx", import.meta.url), "utf8");
  for (const key of ["sales-register", "purchase-register", "vat-boxes", "account-summary", "income-expense"]) assert.ok(reports.includes(`reportKey: "${key}"`), key);
  const dueSrc = readFileSync(new URL("./due-report-pack.ts", import.meta.url), "utf8");
  assert.match(dueSrc, /tablePack/);
  const panel = readFileSync(new URL("../components/due-report-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /pack\.fullHtml/);
  const vat201 = readFileSync(new URL("./vat201-pack.ts", import.meta.url), "utf8");
  assert.match(vat201, /Printed by/);
  assert.match(vat201, /design\.look\.accent/);
});

test("rows from a grid are keyed by column id", () => {
  assert.deepEqual(rowsFromGrid(["a", "b", "c"], [[1, "x"]]), [{ a: 1, b: "x", c: "" }]);
});
