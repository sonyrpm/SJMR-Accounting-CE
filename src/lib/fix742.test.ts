import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setCurrencyDisplay } from "./currency-display.ts";
import {
  DEFAULT_REPORT_DESIGN,
  designDate,
  designNumber,
  expandFooter,
  normalizeReportDesign,
  reportDesignToText,
  resolveColumns,
  statementColumnsFor,
  storedStatementChoice,
} from "./report-design.ts";
import { platformDocumentHtml, platformArticleHtml, designMoney } from "./report-platform.ts";
import { statementDocument, statementDocumentHtml } from "./statement-layout.ts";
import { buildExcelBook, excelNumberFormat } from "./report-export.ts";
import { sampleReportDoc } from "./report-design-sample.ts";

setCurrencyDisplay(null);

const company = { company_name: "Al Noor Trading LLC", address: "Ajman", vat_trn: "100123456700003" };
const lines = [
  { date: "2026-03-12", kind: "Invoice", no: "2026/045", debit: 1312.5, credit: 0, balance: 1312.5 },
  { date: "2026-04-20", kind: "Receipt", no: "RV-0021", debit: 0, credit: 1000, balance: 312.5 },
];
const base = { title: "Customer statement", company, party: { code: "CA101", name: "Sample" }, from: "2026-01-01", to: "2026-07-31", currency: "AED", opening: 0, closing: 312.5, lines };

test("an empty or damaged saved design is the standard design; a standard design is saved as empty text", () => {
  assert.deepEqual(normalizeReportDesign(""), DEFAULT_REPORT_DESIGN);
  assert.deepEqual(normalizeReportDesign("{not json"), DEFAULT_REPORT_DESIGN);
  assert.equal(reportDesignToText(DEFAULT_REPORT_DESIGN), "");
  const changed = normalizeReportDesign({ look: { accent: "#123456" }, page: { paper: "Letter", marginTopMm: 999 } });
  assert.equal(changed.look.accent, "#123456");
  assert.equal(changed.page.paper, "Letter");
  assert.equal(changed.page.marginTopMm, 30); // limited
  assert.equal(normalizeReportDesign({ look: { accent: "red; background:url(x)" } }).look.accent, DEFAULT_REPORT_DESIGN.look.accent);
});

test("columns: known ids only, hidden ones left out, headings / order / widths applied, one column always stays", () => {
  const design = normalizeReportDesign({ reports: { "customer-statement": [
    { id: "balance", show: true, label: "Running balance", width: 20 },
    { id: "bogus", show: true },
    { id: "date", show: true },
    { id: "no", show: false },
  ] } });
  const cols = resolveColumns("customer-statement", design);
  assert.deepEqual(cols.map((c) => c.id), ["balance", "date"]);
  assert.equal(cols[0]!.label, "Running balance");
  assert.equal(cols[0]!.width, 20);
  assert.equal(cols[0]!.align, "right");
  const none = normalizeReportDesign({ reports: { "customer-statement": [{ id: "date", show: false }] } });
  assert.ok(resolveColumns("customer-statement", none).length >= 1);
  assert.deepEqual(resolveColumns("customer-statement", DEFAULT_REPORT_DESIGN).map((c) => c.id), ["date", "type", "no", "debit", "credit", "balance"]);
});

test("precedence: this PC's own choice beats the report's saved columns, which beat the standard ones", () => {
  const design = normalizeReportDesign({ reports: { "customer-statement": [{ id: "date", show: true }, { id: "balance", show: true }] } });
  assert.deepEqual(statementColumnsFor("customer-statement", null, design).map((c) => c.id), ["date", "balance"]);
  assert.deepEqual(statementColumnsFor("customer-statement", ["no", "debit"], design).map((c) => c.id), ["no", "debit"]);
  const store = { getItem: (k: string) => (k === "sjmr.stmt-cols" ? JSON.stringify(["narration", "balance"]) : null) };
  assert.deepEqual(storedStatementChoice(store), ["narration", "balance"]);
  assert.equal(storedStatementChoice({ getItem: () => null }), null);
});

test("numbers and dates follow the design", () => {
  const d = (n: object) => normalizeReportDesign({ numbers: n });
  assert.equal(designNumber(1234567.5, { decimals: 2, design: d({}) }), "1,234,567.50");
  assert.equal(designNumber(1234567.5, { decimals: 2, design: d({ style: "space" }) }), "1 234 567.50");
  assert.equal(designNumber(1234567.5, { decimals: 2, design: d({ style: "plain" }) }), "1234567.50");
  assert.equal(designNumber(1234567.5, { decimals: 2, design: d({ style: "eu" }) }), "1.234.567,50");
  assert.equal(designNumber(-1000, { decimals: 2, design: d({ negative: "brackets" }) }), "(1,000.00)");
  assert.equal(designNumber(-1000, { decimals: 2, design: d({}) }), "-1,000.00");
  assert.equal(designNumber(0, { decimals: 2, design: d({ zero: "blank" }) }), "");
  assert.equal(designNumber(0, { decimals: 2, design: d({ zero: "dash" }) }), "–");
  assert.equal(designNumber(12.345, { decimals: 2, design: d({ decimals: 0 }) }), "12");
  const dt = (f: string) => designDate("2026-11-18", normalizeReportDesign({ numbers: { date: f } }));
  assert.deepEqual(["dmy", "dmy-short", "ymd", "mdy"].map(dt), ["18/11/2026", "18 Nov 2026", "2026-11-18", "11/18/2026"]);
  assert.equal(designDate("already text", DEFAULT_REPORT_DESIGN), "already text");
  assert.equal(expandFooter("{company} · {report} · {period}", { company: "A", report: "B", period: "" }), "A · B");
});

test("currency mark rule: company / every row / totals only / none", () => {
  setCurrencyDisplay({ showSymbols: true, totalsOnly: true, scalePct: 90, symbol: "text:Rs", currency: "INR" });
  try {
    const m = (policy: string, role: "detail" | "total") => designMoney(1500, "INR", role, normalizeReportDesign({ numbers: { mark: policy } }));
    assert.ok(!m("company", "detail").includes("Rs"), "company choice: detail rows have no mark");
    assert.ok(m("all", "detail").includes("Rs"), "every row");
    assert.ok(!m("totals", "detail").includes("Rs") && m("totals", "total").includes("Rs"), "totals only");
    assert.ok(!m("none", "total").includes("Rs"), "none");
  } finally {
    setCurrencyDisplay(null);
  }
});

test("statement: tiles, identity, opening / closing rows, Printed by and a footer on every page", () => {
  const html = statementDocumentHtml({ ...base, printedBy: "Ahmed <script>" });
  assert.match(html, /<article class="sjmr-rp">/);
  assert.match(html, /Printed by <b>Ahmed &lt;script&gt;<\/b>/);
  assert.match(html, /class="tile"[\s\S]*Opening balance/);
  assert.match(html, /Opening balance/);
  assert.match(html, /Closing balance/);
  assert.match(html, /@bottom-right \{ content: "Page " counter\(page\) " of " counter\(pages\)/);
  assert.match(html, /@bottom-left \{ content: "Al Noor Trading LLC · Customer statement · 01\/01\/2026 – 31\/07\/2026"/);
  assert.match(html, /<thead>/);
  assert.ok(!html.includes("<script>"));
});

test("a company name in the footer can never close the style element or start markup", () => {
  const html = statementDocumentHtml({ ...base, company: { company_name: "A</style><script>alert(1)</script>" } });
  assert.ok(!html.includes("<script>"));
  assert.equal((html.match(/<\/style>/g) || []).length, 1);
  assert.match(html, /content: "A\\3c \/style\\3e \\3c script\\3e/);
});

test("Printed by can be switched off, and tiles, chips, logo too", () => {
  const design = normalizeReportDesign({ header: { printedBy: false, tiles: false, printedOn: false } });
  const html = statementDocumentHtml({ ...base, printedBy: "Ahmed", design });
  assert.ok(!html.includes("Printed by"));
  assert.ok(!html.includes('class="tiles"'));
  assert.ok(!html.includes("Printed on"));
});

test("design page rules: Letter paper, landscape, margins, accent colour and font reach the CSS", () => {
  const design = normalizeReportDesign({ page: { paper: "Letter", orientation: "landscape", marginTopMm: 20 }, look: { accent: "#1f4e8c", font: "arial", sizePt: 10 }, footer: { pages: "none", text: "" } });
  const html = platformDocumentHtml(statementDocument({ ...base, design }), design);
  assert.match(html, /@page \{ size: Letter landscape; margin: 20mm 13mm 16mm; \}/);
  assert.match(html, /--ac: #1f4e8c/);
  assert.match(html, /font: 10pt\/1\.4 dirham, Arial/);
  assert.ok(!html.includes("@bottom-right"));
});

test("a wide report switches to a landscape page by itself; the design can force portrait", () => {
  const cols = Array.from({ length: 10 }, (_, i) => ({ key: `c${i}`, label: `C${i}` }));
  const doc = { title: "Wide", basis: "", company, columns: cols, rows: [] };
  assert.match(platformDocumentHtml(doc, DEFAULT_REPORT_DESIGN), /size: A4 landscape/);
  assert.match(platformDocumentHtml(doc, normalizeReportDesign({ page: { orientation: "portrait" } })), /size: A4 portrait/);
});

test("the article for the screen carries its own style, and every text is escaped", () => {
  const doc = statementDocument({ ...base, party: { code: "<b>", name: "A&B" } });
  const article = platformArticleHtml(doc, DEFAULT_REPORT_DESIGN, { inlineCss: true });
  assert.ok(article.startsWith("<style>"));
  assert.ok(article.includes("A&amp;B") && article.includes("&lt;b&gt;"));
});

test("the sample report for the settings screen uses the platform for every report with columns", () => {
  for (const key of ["customer-statement", "supplier-statement", "account-statement", "cash-bank-statement"]) {
    const html = platformArticleHtml(sampleReportDoc(key), DEFAULT_REPORT_DESIGN);
    assert.match(html, /<th/, key);
  }
  const renamed = normalizeReportDesign({ reports: { "cash-bank-statement": [{ id: "no", show: true, label: "Voucher" }, { id: "balance", show: true }] } });
  const html = platformArticleHtml(sampleReportDoc("cash-bank-statement", renamed), renamed);
  assert.match(html, /<th class="">Voucher<\/th>/);
  assert.ok(!html.includes(">Narration<"));
});

test("Excel: title block, coloured heading, frozen header, widths, number format, totals bold, filter", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const book = buildExcelBook(ExcelJS, [{
    name: "Statement",
    company: "Al Noor",
    title: "Customer statement",
    subtitle: "01/01/2026 – 31/07/2026",
    headers: ["Date", "Type", "Debit", "Balance"],
    rows: [["2026-03-12", "Invoice", 1312.5, 1312.5], ["", "Closing", "", 312.5]],
    columns: [{ fmt: "date" }, { fmt: "text" }, { fmt: "money" }, { fmt: "money" }],
    totalRows: [1],
    decimals: 2,
  }], { design: DEFAULT_REPORT_DESIGN, user: "Ahmed" });
  const ws = book.getWorksheet("Statement")!;
  assert.equal(ws.getRow(1).getCell(1).value, "Al Noor");
  assert.match(String(ws.getRow(4).getCell(1).value), /Printed .* by Ahmed/);
  const header = ws.getRow(6);
  assert.equal(header.getCell(1).value, "Date");
  assert.equal((header.getCell(1).fill as { fgColor?: { argb?: string } }).fgColor?.argb, "FF0E7C7B");
  assert.deepEqual(ws.views[0], { state: "frozen", ySplit: 6, xSplit: 0 });
  assert.equal(ws.getRow(7).getCell(1).value instanceof Date, true);
  assert.equal(ws.getRow(7).getCell(3).numFmt, excelNumberFormat(DEFAULT_REPORT_DESIGN, 2));
  assert.equal(ws.getRow(8).font?.bold, true);
  assert.ok(ws.getColumn(1).width! >= 8);
  assert.ok(ws.autoFilter);
});

test("Excel switches: with title block, header colour and freeze off the sheet is plain again", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const design = normalizeReportDesign({ excel: { title: false, header: false, freeze: false, widths: false, formats: false, totals: false, filter: false } });
  const book = buildExcelBook(ExcelJS, [{ name: "S", title: "T", headers: ["A"], rows: [[1.5]] }], { design });
  const ws = book.getWorksheet("S")!;
  assert.equal(ws.getRow(1).getCell(1).value, "T");
  assert.equal(ws.getRow(2).getCell(1).value, "A");
  assert.ok(!ws.views.length || ws.views[0]!.state !== "frozen");
  assert.ok(!ws.autoFilter);
});

test("Excel number format of the design: brackets, blank zero, plain thousands", () => {
  const f = (n: object) => excelNumberFormat(normalizeReportDesign({ numbers: n }), 2);
  assert.equal(f({}), "#,##0.00;-#,##0.00;#,##0.00");
  assert.equal(f({ negative: "brackets", zero: "blank" }), "#,##0.00;(#,##0.00);");
  assert.equal(f({ style: "plain", zero: "dash" }), '0.00;-0.00;"–"');
});

test("wiring: the settings column, the screen, the window hooks and the callers use the platform", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  assert.match(read("../../migrations/0144_report_design.sql"), /add column if not exists report_design text/);
  assert.match(read("./books-repair.ts"), /report_design text not null default ''/);
  assert.match(read("./server/masters.ts"), /Only an administrator can change the report design/);
  assert.match(read("./server/helpers.ts"), /report_design: asStr\(row\.report_design\)/);
  assert.match(read("./tax/active.ts"), /setActiveReportDesign\(settings\.report_design\)/);
  assert.match(read("./use-app.ts"), /setReportUser\(me\?\.staff\?\.name\)/);
  assert.match(read("../routes/_authed/settings.tsx"), /section === "report-design" \? <ReportDesignSettings/);
  assert.match(read("../routes/_authed/reports.tsx"), /statementColumnsFor\(reportKey, stored\)/);
  assert.match(read("../routes/_authed/cash-assets/$kind.tsx"), /resolveColumns\("cash-bank-statement"\)/);
  assert.match(read("./statement-layout.ts"), /platformDocumentHtml/);
});
