import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkTaxTables, differencesToCsv, type TaxTables } from "./check.ts";
import { computeDocumentTax } from "./engine.ts";
import { money } from "../money.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Rows exactly as the program saves them: header from the engine, journal VAT lines from the journal rules. */
function build(docs: { type: "invoice" | "purchase"; id: string; no: string; lines: number[]; discount?: number; kind?: string; pct?: number; roundOff?: number }[]): TaxTables {
  const t: TaxTables = { invoices: [], invoice_items: [], purchases: [], purchase_items: [], proformas: [], proforma_items: [], quotations: [], quotation_items: [], credit_notes: [], debit_notes: [], vouchers: [], voucher_lines: [] };
  for (const d of docs) {
    const kind = d.kind ?? "STANDARD";
    const pct = d.pct ?? 5;
    const r = computeDocumentTax({ regime: "AE", docType: d.type, role: d.type === "invoice" ? "sale" : "purchase", date: "2026-03-05", kind, discount: d.discount ?? 0, lines: d.lines.map((amount) => ({ amount, ratePct: pct })) });
    const head = d.type === "invoice" ? t.invoices! : t.purchases!;
    const items = d.type === "invoice" ? t.invoice_items! : t.purchase_items!;
    const ro = d.roundOff ?? 0;
    head.push({
      id: d.id, [d.type === "invoice" ? "invoice_no" : "purchase_no"]: d.no, [d.type === "invoice" ? "invoice_date" : "purchase_date"]: "2026-03-05",
      subtotal: r.subtotal, discount: d.discount ?? 0, vat_amount: r.taxTotal, total_amount: money(r.total + ro), round_off_amount: ro, vat_kind: r.kind, vat_rate_pct: pct,
    });
    d.lines.forEach((amount, i) => items.push({ id: `${d.id}-${i}`, [d.type === "invoice" ? "invoice_id" : "purchase_id"]: d.id, amount, vat_amount: r.lines[i].taxes[0].amount, tax_rate_value: pct, sort_order: i, description: `line ${i}` }));
    const vid = `v-${d.id}`;
    t.vouchers!.push({ id: vid, source_type: d.type === "invoice" ? "Invoice" : "Purchase", source_id: d.id, reversal_of: null, reversed_by: null, status: "POSTED" });
    const vat = r.taxTotal;
    if (d.type === "invoice" && vat > 0.005) t.voucher_lines!.push({ voucher_id: vid, account_code: "6014", debit: 0, credit: vat });
    if (d.type === "purchase" && vat > 0.005 && (r.kind === "STANDARD" || r.kind === "REVERSE")) t.voucher_lines!.push({ voucher_id: vid, account_code: "2010", debit: vat, credit: 0 });
    if (d.type === "purchase" && vat > 0.005 && r.kind === "REVERSE") t.voucher_lines!.push({ voucher_id: vid, account_code: "6014", debit: 0, credit: vat });
  }
  return t;
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const only = (t: TaxTables, key: string) => t[key]![0];

test("documents saved the way the program saves them show no difference (1,000 random documents)", () => {
  const next = rng(4242);
  const docs = Array.from({ length: 1000 }, (_, n) => {
    const lines = Array.from({ length: 1 + Math.floor(next() * 6) }, () => money(next() * 1500));
    const sub = money(lines.reduce((s, x) => s + x, 0));
    const kinds = ["STANDARD", "STANDARD", "STANDARD", "ZERO", "EXEMPT", "REVERSE"];
    const kind = kinds[Math.floor(next() * kinds.length)];
    return { type: (next() < 0.6 ? "invoice" : "purchase") as "invoice" | "purchase", id: `d${n}`, no: `N${n}`, lines, discount: next() < 0.4 ? money(next() * sub * 0.3) : 0, kind, pct: kind === "ZERO" || kind === "EXEMPT" ? 0 : 5, roundOff: next() < 0.2 ? 0.25 : 0 };
  });
  const result = checkTaxTables(build(docs));
  assert.deepEqual(result.differences, []);
  assert.equal(result.documents, 1000);
  assert.equal(result.material, 0);
  assert.ok(result.summary.filter((s) => s.docType === "invoice" || s.docType === "purchase").every((s) => s.noJournal === 0));
});

test("a wrong header, total, subtotal or line is found; 0.01 is 'fils', more is 'material'", () => {
  const base = build([{ type: "invoice", id: "i1", no: "2026/1", lines: [238.1, 261.9] }]);
  const run = (edit: (t: TaxTables) => void) => {
    const t = clone(base);
    edit(t);
    return checkTaxTables(t);
  };
  // Fix 481: UAE VAT defaults to Off (per rate = 25.00); an invoice saved on the per-line rule (25.01) is a fils difference
  let r = run((t) => (only(t, "invoices").vat_amount = 25.01));
  assert.deepEqual(r.differences.map((d) => [d.field, d.severity]), [["vat_amount", "fils"], ["journal output VAT", "fils"]]);
  r = run((t) => (only(t, "invoices").vat_amount = 26));
  assert.ok(r.differences.some((d) => d.field === "vat_amount" && d.severity === "material"));
  r = run((t) => (only(t, "invoices").total_amount = 524));
  assert.deepEqual(r.differences.map((d) => d.field), ["total_amount"]);
  r = run((t) => (only(t, "invoices").subtotal = 499));
  assert.deepEqual(r.differences.map((d) => d.field), ["subtotal"]);
  r = run((t) => (only(t, "invoice_items").vat_amount = 12.91));
  assert.deepEqual(r.differences.map((d) => [d.field, d.stored, d.expected]), [["line 1 vat_amount", 12.91, 11.91]]);
  assert.equal(r.material, 1);
});

test("journal VAT lines are compared; reversed vouchers and reversal entries are ignored", () => {
  const base = build([
    { type: "invoice", id: "i1", no: "I1", lines: [100] },
    { type: "purchase", id: "p1", no: "P1", lines: [100] },
    { type: "purchase", id: "p2", no: "P2", lines: [100], kind: "REVERSE" },
  ]);
  assert.equal(checkTaxTables(base).differences.length, 0);
  let t = clone(base);
  t.voucher_lines!.find((l) => l.account_code === "6014" && l.voucher_id === "v-i1")!.credit = 4;
  let r = checkTaxTables(t);
  assert.deepEqual(r.differences.map((d) => [d.docNo, d.field, d.stored, d.expected]), [["I1", "journal output VAT", 4, 5]]);
  t = clone(base);
  t.voucher_lines = t.voucher_lines!.filter((l) => !(l.voucher_id === "v-p2" && l.account_code === "6014"));
  r = checkTaxTables(t);
  assert.deepEqual(r.differences.map((d) => [d.docNo, d.field, d.stored, d.expected]), [["P2", "journal output VAT", 0, 5]]);
  // an edited invoice: old voucher reversed + a reversal entry + the new live voucher
  t = clone(base);
  t.vouchers!.push({ id: "old", source_type: "Invoice", source_id: "i1", reversal_of: null, reversed_by: "rev", status: "REVERSED" }, { id: "rev", source_type: "Invoice", source_id: "i1", reversal_of: "old", reversed_by: null, status: "POSTED" });
  t.voucher_lines!.push({ voucher_id: "old", account_code: "6014", debit: 0, credit: 9 }, { voucher_id: "rev", account_code: "6014", debit: 9, credit: 0 });
  assert.equal(checkTaxTables(t).differences.length, 0);
  // a document with no live journal is counted, not reported as a difference
  t = clone(base);
  t.vouchers = [];
  r = checkTaxTables(t);
  assert.equal(r.differences.length, 0);
  assert.equal(r.summary.find((s) => s.docType === "invoice")!.noJournal, 1);
});

test("round-off is part of the stored total and is not reported", () => {
  const t = build([{ type: "invoice", id: "i1", no: "I1", lines: [333.33], roundOff: -0.33 }]);
  assert.equal(only(t, "invoices").total_amount, money(333.33 + 16.67 - 0.33));
  assert.equal(checkTaxTables(t).differences.length, 0);
});

test("an old import where VAT = total - subtotal differs by 0.01 only: fils, never material", () => {
  // shape taken from the real books check: lines 360 + 200 + 238.09, VAT 39.91, total 838
  const t = build([{ type: "invoice", id: "i1", no: "2026/50", lines: [360, 200, 238.09] }]);
  const inv = only(t, "invoices");
  inv.vat_amount = 39.91;
  inv.total_amount = 838;
  const items = t.invoice_items!;
  items[2].vat_amount = 11.91;
  t.voucher_lines![0].credit = 39.91;
  const r = checkTaxTables(t);
  assert.ok(r.differences.length > 0);
  assert.equal(r.material, 0);
  assert.ok(r.differences.every((d) => d.severity === "fils"));
});

test("old lines with no stored rate use the document rate; a document with no lines is skipped", () => {
  const t = build([{ type: "invoice", id: "i1", no: "I1", lines: [200] }]);
  only(t, "invoice_items").tax_rate_value = null;
  assert.equal(checkTaxTables(t).differences.length, 0);
  t.invoices!.push({ id: "empty", invoice_no: "E1", subtotal: 0, discount: 0, vat_amount: 0, total_amount: 0 });
  const r = checkTaxTables(t);
  assert.equal(r.summary.find((s) => s.docType === "invoice")!.skipped, 1);
  assert.equal(r.notes.length, 1);
});

test("proformas and quotations are checked without a journal", () => {
  const t = build([]);
  t.proformas!.push({ id: "pf", proforma_no: "PF1", proforma_date: "2026-03-05", subtotal: 100, discount: 0, vat_amount: 5, total_amount: 105, vat_rate_pct: 5 });
  t.proforma_items!.push({ id: "pf1", proforma_id: "pf", amount: 100, vat_amount: 5, tax_rate_value: 5, sort_order: 0 });
  t.quotations!.push({ id: "q", quotation_no: "Q1", quotation_date: "2026-03-05", subtotal: 100, discount: 0, vat_amount: 4, total_amount: 104, vat_rate_pct: 5 });
  t.quotation_items!.push({ id: "q1", quotation_id: "q", amount: 100, vat_amount: 4, tax_rate_value: 5, sort_order: 0 });
  const r = checkTaxTables(t);
  assert.deepEqual(r.differences.map((d) => [d.docNo, d.field]).sort(), [["Q1", "line 1 vat_amount"], ["Q1", "total_amount"], ["Q1", "vat_amount"]].sort());
  assert.equal(r.summary.find((s) => s.docType === "proforma")!.noJournal, 0);
});

test("credit and debit notes: VAT inside the note, and in line with the linked document", () => {
  const t = build([{ type: "invoice", id: "i1", no: "I1", lines: [100] }, { type: "purchase", id: "p1", no: "P1", lines: [100] }]);
  t.credit_notes!.push({ id: "c1", credit_note_no: "CN1", invoice_id: "i1", amount: 105, vat_amount: 5 }, { id: "c2", credit_note_no: "CN2", invoice_id: "i1", amount: 105, vat_amount: 200 });
  t.debit_notes!.push({ id: "d1", debit_note_no: "DN1", purchase_id: "p1", amount: 52.5, vat_amount: 2.5 }, { id: "d2", debit_note_no: "DN2", purchase_id: "p1", amount: 52.5, vat_amount: 0 }, { id: "d3", debit_note_no: "DN3", purchase_id: "gone", amount: 10, vat_amount: 0.4 });
  const r = checkTaxTables(t);
  assert.deepEqual(r.differences.map((d) => [d.docNo, d.field, d.severity]).sort(), [
    ["CN2", "vat_amount", "material"], ["CN2", "vat_amount vs linked document", "material"], ["DN2", "vat_amount vs linked document", "material"],
  ].sort());
  assert.equal(r.summary.find((s) => s.docType === "debit_note")!.skipped, 1, "an unlinked note is not compared to a document");
});

test("the check changes nothing and writes nothing", () => {
  const t = build([{ type: "invoice", id: "i1", no: "I1", lines: [100, 50], discount: 3 }]);
  const frozen = JSON.stringify(t);
  checkTaxTables(t);
  assert.equal(JSON.stringify(t), frozen);
  for (const file of ["src/lib/tax/check.ts", "src/lib/server/tax-check.ts", "scripts/tax-check.mjs"]) {
    const src = readFileSync(join(ROOT, file), "utf8");
    assert.doesNotMatch(src, /\b(insert into|update\s+\w+\s+set|delete from|drop table|alter table|truncate)\b/i, file);
  }
  const server = readFileSync(join(ROOT, "src/lib/server/tax-check.ts"), "utf8");
  assert.match(server, /if \(!adminToolsRole\(staff\.role\)\) throw new Error\("Only the administrator can run the tax check"\)/);
});

test("CSV: quotes are doubled and text that could run as a formula is neutralised", () => {
  const csv = differencesToCsv([{ docType: "invoice", docNo: "=1+1", docId: "x", field: "line 1 vat_amount", stored: 1.5, expected: 2, note: 'FILTER 20"x4, big', severity: "fils" }]);
  const [head, line] = csv.trim().split("\r\n");
  assert.equal(head, "doc_type,doc_no,doc_id,field,stored,engine,severity,note");
  assert.equal(line, `invoice,'=1+1,x,line 1 vat_amount,1.5,2,fils,"FILTER 20""x4, big"`);
});
