// Fix 650-652: pure rules and wiring (print profile, issue snapshot, tax rows, report by authority and ledger check).
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { formatGenDate, generalPrintProblems, joinFooter, parseGeneralPrint, parseIssueSnapshot, profileFooterText } from "./general-print-profile.ts";
import { byAuthority, expectedTax, reconcileTax, NO_AUTHORITY, type GenRegisterRow } from "./general-tax-report.ts";

const read = (p: string) => fs.readFileSync(new URL(p, import.meta.url), "utf8");

test("Fix 651: date formats, profile checks, footer text", () => {
  assert.deepEqual(["dmy", "mdy", "ymd", "dmon"].map((f) => formatGenDate("2026-03-09", f as never)), ["09/03/2026", "03/09/2026", "2026-03-09", "09 Mar 2026"]);
  assert.equal(formatGenDate("", "dmy"), "");
  assert.equal(formatGenDate("not a date", "ymd"), "not a date");
  assert.equal(parseGeneralPrint("garbage").dateFormat, "dmy");
  assert.equal(parseGeneralPrint({ dateFormat: "xx" }).dateFormat, "dmy");
  assert.deepEqual(generalPrintProblems({ regNo: "C-1" }), ["Give the registration number a name (for example Company reg. no)."]);
  assert.deepEqual(generalPrintProblems({ dateFormat: "ymd", regLabel: "Reg", regNo: "1" }), []);
  const p = parseGeneralPrint({ regLabel: "Reg", regNo: "C-1", legalNote: "Note" });
  assert.equal(profileFooterText(p), "Reg: C-1 · Note");
  assert.equal(profileFooterText(parseGeneralPrint({})), "");
  assert.equal(joinFooter("Thank you", "Reg: 1"), "Thank you · Reg: 1");
  assert.equal(joinFooter("x".repeat(200), "y").length, 120);
});

test("Fix 651: issue snapshot reading", () => {
  assert.equal(parseIssueSnapshot(null), null);
  assert.equal(parseIssueSnapshot("{bad"), null);
  assert.deepEqual(parseIssueSnapshot(JSON.stringify({ lang: "fr", taxName: "GST", title: "INVOICE" })), { taxName: "GST", title: "INVOICE" });
});

const doc = (kind: GenRegisterRow["kind"], tax: number, more: Partial<GenRegisterRow> = {}): GenRegisterRow => ({ kind, id: `${kind}-${tax}`, date: "2026-11-01", no: "N", party: "P", taxNo: "", taxable: 100, tax, total: 100 + tax, vatKind: "", recoverable: true, ...more });

test("Fix 652: what each document should post, authority rows, the ledger check", () => {
  assert.deepEqual(expectedTax(doc("invoice", 16)), { output: 16, input: 0 });
  assert.deepEqual(expectedTax(doc("credit-note", 16)), { output: -16, input: 0 });
  assert.deepEqual(expectedTax(doc("purchase", 16, { recoverable: false })), { output: 0, input: 0 });
  assert.deepEqual(expectedTax(doc("purchase", 10, { vatKind: "REVERSE", notRecovered: 6 })), { output: 10, input: 4 });
  assert.deepEqual(expectedTax(doc("debit-note", 16)), { output: 0, input: -16 });
  assert.deepEqual(byAuthority([{ ratePct: 16, taxable: 100, tax: 16 }], []), []);
  assert.deepEqual(byAuthority([{ ratePct: 16, taxable: 100, tax: 16, authority: "Revenue" }], [{ ratePct: 16, taxable: 50, tax: 8 }]).map((r) => [r.authority, r.net]), [["Revenue", 16], [NO_AUTHORITY, -8]]);
  const r = reconcileTax({ docs: [doc("invoice", 16), doc("purchase", 8)], posted: [{ id: "invoice-16", output: 16, input: 0 }, { id: "purchase-8", output: 0, input: 7 }], ledgerOutput: 20, ledgerInput: 7, reportOutput: 16, reportInput: 8, halfUnit: 0.005 });
  assert.deepEqual([r.otherOutput, r.otherInput], [4, -1]);
  assert.deepEqual(r.docs.map((d) => [d.id, d.side, d.diff]), [["purchase-8", "input", -1]]);
});

test("Fix 650-652: wiring", () => {
  const sales = read("./server/sales.ts");
  assert.match(sales, /if \(!editId && !taxFree\) await applyTaxDefaults\(sql, "sales"/);
  assert.match(sales, /await stampTaxNote\(sql, "invoice_items", lineId, it\.taxNote\)/);
  assert.match(sales, /stampIssueSnapshot\(sql, "credit_notes", id, keptSnapshot\)/);
  assert.match(read("./server/purchases.ts"), /if \(!editId\) await applyTaxDefaults\(sql, "purchases"/);
  const manifest = read("../../desktop/server-fns-manifest.mjs");
  for (const name of ["tax-rates.getTaxDefault", "tax-rates.lineTaxDefault", "tax-rates.setTaxDefault", "general-tax.saveGeneralPrint"]) assert.ok(manifest.includes(`"${name}"`), name);
  const sheet = read("../components/print-sheet.tsx");
  assert.doesNotMatch(sheet, /formatDate\(doc\./);
  assert.match(sheet, /labelEn: generalTotalLabel\(settings\)/);
  assert.match(read("../../migrations/0136_general_defaults_print.sql"), /issue_snapshot text/);
  assert.match(read("./books-repair.ts"), /general_print/);
  assert.match(read("../routes/_authed/invoice-design.tsx"), /<GeneralPrintCard/);
  assert.match(read("../components/general-tax-report-view.tsx"), /Check against the ledger/);
});
