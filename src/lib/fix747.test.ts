import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setCurrencyDisplay } from "./currency-display.ts";
import { sampleReportDoc } from "./report-design-sample.ts";
import { DEFAULT_REPORT_DESIGN, DESIGN_PRESETS, REPORT_SETS, applyDesignPreset, copyColumnChoices, normalizeReportDesign, sharedColumnCount, type ReportDesign } from "./report-design.ts";
import { adjustmentListPack, gstReturnSheets, pdcListPack, type GstSheetsInput } from "./list-packs.ts";

setCurrencyDisplay(null);
const company = { company_name: "Al Noor <Trading> LLC", address: "Ajman" };
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const withCols = (key: string, cols: Array<{ id: string; show: boolean; label?: string }>): ReportDesign =>
  normalizeReportDesign({ ...DEFAULT_REPORT_DESIGN, reports: { [key]: cols } });

const NEW_SETS = ["pdc-list", "adjustment-list", "gstret-b2b", "gstret-exports", "gstret-b2cl", "gstret-b2cs", "gstret-cdn", "gstret-hsn", "gstret-3b", "gstret-itc"];

test("the new lists have column sets and a live preview", () => {
  for (const key of NEW_SETS) {
    assert.ok(REPORT_SETS[key], key);
    const doc = sampleReportDoc(key, DEFAULT_REPORT_DESIGN, company, "AED");
    assert.ok(doc.columns.length > 0 && doc.rows.length > 0, `${key} preview has columns and rows`);
  }
});

const pdcRows = [
  { chequeDate: "2026-12-20", chequeNo: "000123", partyName: "Gulf <Traders>", amount: 1500, cashAccount: "1010", sourceNo: "INV-9", docNo: "RV-4", status: "PENDING" },
  { chequeDate: "2026-12-28", chequeNo: "000124", partyName: "Sea Co", amount: 2500.5, cashAccount: "1010", sourceNo: "", docNo: "RV-5", status: "DRAFT" },
];

test("PDC list: print, PDF and Excel come from the same rows and follow the design", () => {
  const pack = pdcListPack(pdcRows, { kind: "receivable", view: "all", currency: "AED", company });
  assert.equal(pack.sheets.length, 1);
  assert.deepEqual(pack.sheets[0]!.headers, ["Cheque date", "Cheque no", "Party", "Amount", "Cash / Bank", "Source", "Document", "Status"]);
  assert.match(pack.fullHtml, /PDC Receivable · All/);
  assert.match(pack.fullHtml, /Gulf &lt;Traders&gt;/);
  assert.ok(!pack.fullHtml.includes("<Traders>"));
  assert.match(pack.fullHtml, /Unposted/);
  assert.equal(pack.file, "PDC-receivable-all");
  const design = withCols("pdc-list", [
    { id: "chequeNo", show: true, label: "Chq" }, { id: "party", show: true }, { id: "amount", show: true }, { id: "chequeDate", show: false },
    { id: "cashAccount", show: false }, { id: "source", show: false }, { id: "docNo", show: false }, { id: "status", show: false },
  ]);
  const own = pdcListPack(pdcRows, { kind: "payable", view: "pending", currency: "AED", company, design });
  assert.deepEqual(own.sheets[0]!.headers, ["Chq", "Party", "Amount"]);
  assert.match(own.fullHtml, /PDC Payable · Pending/);
  assert.ok(!own.fullHtml.includes("Cheque date"));
  // the total row in Excel is the sum
  const last = own.sheets[0]!.rows[own.sheets[0]!.rows.length - 1]!;
  assert.equal(last[2], 4000.5);
});

test("inventory adjustment list on the platform", () => {
  const pack = adjustmentListPack([
    { reference: "ADJ-0002", date: "2026-12-10", purpose: "Damage", accountCode: "12000", items: 2, valueChange: -120.5 },
    { reference: "ADJ-0001", date: "2026-12-01", purpose: "Count", accountCode: "12000", items: 1, valueChange: 40 },
  ], { currency: "AED", company });
  assert.deepEqual(pack.sheets[0]!.headers, ["Reference", "Date", "Purpose", "Account", "Items", "Value"]);
  assert.match(pack.fullHtml, /ADJ-0002/);
  assert.equal(pack.file, "inventory-adjustments");
  assert.equal(pack.sheets[0]!.rows.at(-1)![5], -80.5);
});

const gst: GstSheetsInput = {
  g1: {
    b2b: [{ ctin: "29AAAAA0000A1Z5", inv: [{ inum: "INV-1", idt: "2026-12-02", val: 118, pos: "29", itms: [{ itm_det: { rt: 18, txval: 100, iamt: 18, camt: 0, samt: 0 } }] }] }],
    exp: [], b2cl: [], b2cs: [{ sply_ty: "INTRA", pos: "29", rt: 5, txval: 200, iamt: 0, camt: 5, samt: 5 }],
    cdnr: [], cdnur: [],
    hsn: [{ hsn_sc: "998717", desc: "Maintenance", uqc: "NA", qty: 0, val: 118, txval: 100, rt: 18, iamt: 18, camt: 0, samt: 0 }],
  },
  g3: {
    outward: { txval: 300, iamt: 18, camt: 5, samt: 5 }, zeroRated: { txval: 0, iamt: 0 }, nilExempt: { txval: 0 }, reverse: { txval: 0, iamt: 0, camt: 0, samt: 0 },
    itc: { rcm: { iamt: 0, camt: 0, samt: 0 }, other: { txval: 50, iamt: 9, camt: 0, samt: 0 }, reversed: { iamt: 0, camt: 0, samt: 0 }, ineligible: { iamt: 0, camt: 0, samt: 0 }, net: { iamt: 9, camt: 0, samt: 0 } },
  },
  itc: [{ date: "2026-12-03", number: "B-7", supplier: "Supplier", gstin: "29BBBBB0000B1Z5", taxable: 50, igst: 9, cgst: 0, sgst: 0, total: 9, eligible: "Yes" }],
};

test("GST returns Excel: eight sheets, same figures, columns follow the design", () => {
  const sheets = gstReturnSheets(gst, { period: "2026-12-01 to 2026-12-31", company, stateName: (c) => (c === "29" ? "Karnataka" : c) });
  assert.deepEqual(sheets.map((s) => s.name), ["B2B", "Exports", "B2CL", "B2CS", "CDN", "HSN", "GSTR-3B", "ITC"]);
  const b2b = sheets[0]!;
  assert.deepEqual(b2b.headers, ["GSTIN", "Invoice", "Date", "Value", "Place of supply", "Rate", "Taxable", "IGST", "CGST", "SGST"]);
  assert.deepEqual(b2b.rows[0], ["29AAAAA0000A1Z5", "INV-1", "2026-12-02", 118, "Karnataka", 18, 100, 18, 0, 0]);
  assert.equal(sheets[6]!.rows.length, 9, "the nine 3B lines");
  assert.equal(sheets[1]!.rows.length, 0, "an empty sheet stays a sheet");
  const own = gstReturnSheets(gst, { period: "p", company, stateName: (c) => c, design: withCols("gstret-b2b", [{ id: "invoice", show: true, label: "Bill" }, { id: "taxable", show: true }, { id: "gstin", show: false }]) });
  assert.deepEqual(own[0]!.headers, ["Bill", "Taxable"]);
  assert.deepEqual(own[0]!.rows[0], ["INV-1", 100]);
});

test("presets change the look only and keep columns, numbers and footer", () => {
  const base = normalizeReportDesign({ page: { paper: "Letter" }, numbers: { decimals: 3 }, footer: { text: "{company} secret" }, reports: { "pdc-list": [{ id: "party", show: true }] } });
  for (const p of DESIGN_PRESETS) {
    const out = applyDesignPreset(base, p.id);
    assert.equal(out.page.paper, "Letter");
    assert.equal(out.numbers.decimals, 3);
    assert.equal(out.footer.text, "{company} secret");
    assert.deepEqual(out.reports["pdc-list"]!.map((c) => c.id).slice(0, 1), ["party"]);
    assert.match(out.look.accent, /^#[0-9a-f]{6}$/);
  }
  const ink = applyDesignPreset(base, "ink-saver");
  assert.equal(ink.header.logo, false);
  assert.equal(ink.header.tiles, false);
  assert.equal(ink.look.rows, "plain");
  const back = applyDesignPreset(ink, "standard");
  assert.equal(back.header.logo, true);
  assert.equal(back.look.accent, DEFAULT_REPORT_DESIGN.look.accent);
  assert.equal(applyDesignPreset(base, "nope"), base);
});

test("copy the columns of one report to others", () => {
  const base = withCols("customer-statement", [
    { id: "balance", show: true }, { id: "date", show: true, label: "Day" }, { id: "debit", show: true }, { id: "credit", show: false },
    { id: "type", show: false }, { id: "narration", show: false }, { id: "no", show: false },
  ]);
  assert.ok(sharedColumnCount("customer-statement", "supplier-statement") >= 5);
  assert.equal(sharedColumnCount("customer-statement", "customer-statement"), 0);
  assert.equal(sharedColumnCount("customer-statement", "gst-hsn"), 0);
  const { design, copied } = copyColumnChoices(base, "customer-statement", ["supplier-statement", "account-statement", "gst-hsn", "nope"]);
  assert.deepEqual(Object.keys(copied).sort(), ["account-statement", "supplier-statement"]);
  const sup = design.reports["supplier-statement"]!;
  assert.deepEqual(sup.slice(0, 3).map((c) => c.id), ["balance", "date", "debit"]);
  assert.equal(sup[1]!.label, "Day");
  assert.equal(sup.find((c) => c.id === "credit")!.show, false);
  assert.equal(design.reports["gst-hsn"], undefined, "a report with no shared column is left alone");
  // the source and the other reports are not changed
  assert.deepEqual(design.reports["customer-statement"], base.reports["customer-statement"]);
  // a report that keeps its own extra columns after the copied ones
  const two = copyColumnChoices(base, "cash-bank-statement", ["customer-statement"]);
  assert.ok(two.design.reports["customer-statement"]!.some((c) => c.show));
});

test("wiring: screens use the platform and the design screen has presets and copy", () => {
  assert.match(src("../routes/_authed/pdc.tsx"), /pdcListPack\(/);
  assert.ok(!src("../routes/_authed/pdc.tsx").includes("exportCleared"));
  assert.match(src("../routes/_authed/inventory-adjustments.tsx"), /adjustmentListPack\(/);
  assert.match(src("../routes/_authed/gst-returns.tsx"), /gstReturnSheets\(/);
  const screen = src("../components/report-design-settings.tsx");
  assert.match(screen, /applyDesignPreset/);
  assert.match(screen, /copyColumnChoices/);
  assert.match(screen, /data-copy-columns/);
  assert.match(screen, /data-design-presets/);
  // the customer, vendor and inventory exports stay plain: they are import templates
  assert.ok(!src("../routes/_authed/customers.tsx").includes("list-packs"));
  assert.ok(!src("../routes/_authed/inventory.tsx").includes("list-packs"));
});

test("Fix 748: the company's own saved looks", async () => {
  const { saveOwnLook, applyOwnLook, deleteOwnLook, reportDesignToText, MAX_SAVED_LOOKS } = await import("./report-design.ts");
  const base = normalizeReportDesign({ look: { accent: "#7a2e4f", font: "times", rows: "lined" }, header: { logo: false }, numbers: { decimals: 3 }, reports: { "pdc-list": [{ id: "party", show: true }] } });
  const one = saveOwnLook(base, "  Branch copy ")!;
  assert.equal(one.saved!.length, 1);
  assert.equal(one.saved![0]!.name, "Branch copy");
  assert.equal(one.saved![0]!.look.accent, "#7a2e4f");
  // survives the saved text round trip
  const again = normalizeReportDesign(reportDesignToText(one));
  assert.equal(again.saved![0]!.header.logo, false);
  // a standard design with no own looks is still saved as an empty text
  assert.equal(reportDesignToText(DEFAULT_REPORT_DESIGN), "");
  assert.equal(normalizeReportDesign(DEFAULT_REPORT_DESIGN).saved, undefined);
  // apply: only the look comes back, numbers and columns stay
  const other = normalizeReportDesign({ ...one, look: { accent: "#333333" }, header: { logo: true }, numbers: { decimals: 1 } });
  const back = applyOwnLook(other, one.saved![0]!.id);
  assert.equal(back.look.accent, "#7a2e4f");
  assert.equal(back.header.logo, false);
  assert.equal(back.numbers.decimals, 1);
  assert.equal(back.reports["pdc-list"]![0]!.id, "party");
  // same name replaces, other name adds, list is capped
  const replaced = saveOwnLook({ ...one, look: { ...one.look, accent: "#1f4e8c" } }, "branch COPY")!;
  assert.equal(replaced.saved!.length, 1);
  assert.equal(replaced.saved![0]!.look.accent, "#1f4e8c");
  let full = base;
  for (let i = 0; i < MAX_SAVED_LOOKS; i++) full = saveOwnLook(full, `Look ${i}`)!;
  assert.equal(full.saved!.length, MAX_SAVED_LOOKS);
  assert.equal(saveOwnLook(full, "One too many"), null);
  assert.equal(saveOwnLook(base, "   "), null);
  // delete
  assert.equal(deleteOwnLook(one, one.saved![0]!.id).saved, undefined);
  // bad saved data is cleaned
  const dirty = normalizeReportDesign({ saved: [{ name: "x", look: { accent: "red; background:url(x)" }, header: 5 }, { name: "x" }, null, { name: "" }] });
  assert.equal(dirty.saved!.length, 1);
  assert.match(dirty.saved![0]!.look.accent, /^#[0-9a-f]{6}$/);
  // screen has the controls
  const screen = src("../components/report-design-settings.tsx");
  assert.match(screen, /data-own-looks/);
  assert.match(screen, /saveOwnLook/);
});

test("Fix 749: Excel sheets of the Auditor, Business Health, Year-End, production register and the job ledger follow the design", async () => {
  const { designSheet, jobLedgerPack } = await import("./list-packs.ts");
  const keys = ["auditor-findings", "auditor-coverage", "auditor-balances", "auditor-journals", "yearend-balances", "yearend-journal", "production-register", "health-trend", "health-receivables", "health-payables", "health-findings", "health-outlook"];
  for (const key of keys) {
    assert.ok(REPORT_SETS[key], key);
    const doc = sampleReportDoc(key, DEFAULT_REPORT_DESIGN, company, "AED");
    assert.ok(doc.columns.length > 0 && doc.rows.length > 0, `${key} preview`);
  }
  const sheet = designSheet("auditor-findings", ["severity", "check", "type", "id", "reference", "detail"], [["error", "Balance", "Invoice", "i1", "INV-1", "Off by 1"], ["warn", "Tax", "Bill", "b1", "B-2", ""]], { name: "Findings", company: "Co" });
  assert.deepEqual(sheet.headers, ["Severity", "Check", "Type", "Document ID", "Reference", "Details"]);
  assert.equal(sheet.rows.length, 2);
  const own = designSheet("auditor-findings", ["severity", "check", "type", "id", "reference", "detail"], [["error", "Balance", "Invoice", "i1", "INV-1", "Off by 1"]], {
    name: "Findings", design: withCols("auditor-findings", [{ id: "reference", show: true, label: "Ref" }, { id: "severity", show: true }, { id: "check", show: false }, { id: "type", show: false }, { id: "id", show: false }, { id: "detail", show: false }]),
  });
  assert.deepEqual(own.headers, ["Ref", "Severity"]);
  assert.deepEqual(own.rows[0], ["INV-1", "error"]);
  // a null cell (journal reversal id) is an empty cell
  const nulls = designSheet("auditor-journals", ["id", "number", "date", "source", "sourceId", "status", "debit", "credit", "difference", "reversalOf", "replacedBy"], [["1", "JV-1", "2026-12-01", "Manual", "", "POSTED", 10, 10, 0, null as never, null as never]], { name: "Journal register" });
  assert.equal(nulls.rows[0]![9], "");
  const job = jobLedgerPack({ title: "Job ledger", basis: "Posted", currency: "AED", company, columns: [{ key: "date" }, { key: "no" }, { key: "debit" }], rows: [{ date: "2026-12-01", no: "J-1", debit: 50 }], totals: { no: "Total", debit: 50 } });
  assert.deepEqual(job.sheets[0]!.headers, ["Date", "Document No.", "Debit"]);
  assert.match(job.fullHtml, /J-1/);
  for (const [file, pin] of [["../components/auditor-desk.tsx", /designSheet\("auditor-journals"/], ["../lib/business-health-pack.ts", /designSheet\("health-outlook"/], ["../routes/_authed/year-end.tsx", /designSheet\("yearend-balances"/], ["../routes/_authed/manufacturing.tsx", /designSheet\(\s*"production-register"/], ["../routes/_authed/jobs.tsx", /jobLedgerPack\(/]] as const) {
    assert.match(src(file), pin, file);
  }
});
