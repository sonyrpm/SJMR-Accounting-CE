import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkAuditTables, type AuditCoverage, type AuditTables } from "./auditor-check.ts";
import { checkTaxTables, type TaxTables } from "./tax/check.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

const acct = (code: string, name: string, type: string) => ({ id: `a${code}`, code, name, type, report_group: "", account_kind: "" });
const ACCOUNTS = [acct("1001", "Cash", "ASSET"), acct("1002", "Bank", "ASSET"), acct("1005", "P.D.C Receivable", "ASSET"), acct("6003", "P.D.C Payable", "LIABILITY"), acct("2000", "Receivable", "ASSET")];
const voucher = (id: string, extra: Record<string, unknown> = {}) => ({ id, entry_no: id, voucher_type: "JOURNAL", voucher_date: "2026-10-01", source_type: "Manual", source_id: id, status: "", ...extra });
const line = (voucherId: string, code: string, debit: number, credit: number) => ({ id: `${voucherId}-${code}`, voucher_id: voucherId, account_code: code, debit, credit });
const cover: AuditCoverage[] = [];

function chequeTables(statusLines: Array<ReturnType<typeof line>>, statusJv: string | null) {
  return {
    accounts: ACCOUNTS,
    vouchers: [voucher("v-open"), voucher("v-status"), voucher("v-other")],
    voucher_lines: [line("v-open", "1005", 30, 0), line("v-open", "2000", 0, 30), ...statusLines],
    receipts: [{ id: "r1", receipt_no: "RC-1", cheque_no: "CH-1", amount: 30, discount_amount: 0, pdc_status: "CLEARED", pdc_status_jv_id: statusJv, customer_id: "c1" }],
    customers: [{ id: "c1", customer_code: "C1", name: "C", balance: 0 }],
  } as unknown as AuditTables;
}

test("A5: a cleared cheque whose status journal does not move the holding account is an error; a real clearing journal passes", () => {
  const bad = checkAuditTables(chequeTables([line("v-status", "1001", 1000, 0), line("v-status", "2000", 0, 1000)], "v-status"), cover);
  const hit = bad.findings.find((f) => f.check === "Cheque status journal does not clear the holding account");
  assert.ok(hit, JSON.stringify(bad.findings.map((f) => f.check)));
  assert.equal(hit?.severity, "error");
  const good = checkAuditTables(chequeTables([line("v-status", "1002", 30, 0), line("v-status", "1005", 0, 30)], "v-status"), cover);
  assert.equal(good.findings.filter((f) => /Cheque/.test(f.check)).length, 0);
  const none = checkAuditTables(chequeTables([], null), cover);
  assert.equal(none.findings.find((f) => /Cheque/.test(f.check))?.severity, "warning", "an older cheque with no recorded journal is a warning");
  const gone = checkAuditTables(chequeTables([], "v-missing"), cover);
  assert.equal(gone.findings.find((f) => /Cheque/.test(f.check))?.check, "Cheque status journal missing");
});

test("A5: areas the audit has no check for are counted apart and are not 'incomplete'", () => {
  const result = checkAuditTables(
    { vouchers: [], voucher_lines: [], accounts: [] } as unknown as AuditTables,
    [{ name: "Payroll", status: "notChecked", rows: 0, detail: "x" }, { name: "Journals", status: "checked", rows: 0, detail: "" }],
  );
  assert.equal(result.notCovered, 1);
  assert.equal(result.incomplete, 0);
  const src = read("src/lib/server/auditor.ts");
  assert.match(src, /NOT_CHECKED_AREAS/);
  assert.match(read("src/components/auditor-desk.tsx"), /A clean result says nothing about them/);
});

function india(opts: { journalLines: Array<[string, number, number]>; blocked?: boolean; kind?: string }) {
  return {
    invoices: [{ id: "i1", invoice_no: "INV-1", invoice_date: "2026-10-01", vat_kind: "STANDARD", subtotal: 300, discount: 0, vat_amount: 54, total_amount: 354, round_off_amount: 0 }],
    invoice_items: [{ id: "l1", invoice_id: "i1", sort_order: 1, amount: 300, vat_amount: 54, tax_rate_value: 18, description: "x" }],
    purchases: [{ id: "p1", purchase_no: "P-1", purchase_date: "2026-10-01", vat_kind: opts.kind || "STANDARD", subtotal: 200, discount: 0, vat_amount: 36, total_amount: 236, round_off_amount: 0, itc_blocked: Boolean(opts.blocked) }],
    purchase_items: [{ id: "pl1", purchase_id: "p1", sort_order: 1, amount: 200, vat_amount: 36, tax_rate_value: 18, description: "y" }],
    vouchers: [voucher("vj", { source_type: "Invoice", source_id: "i1" })],
    voucher_lines: opts.journalLines.map(([code, d, c]) => line("vj", code, d, c)),
    credit_notes: [{ id: "n1", credit_note_no: "CN-1", amount: 118, vat_amount: 18, invoice_id: "i1", round_off_amount: 0 }],
    debit_notes: [],
  } as unknown as TaxTables;
}

test("A3: an India sale split over CGST and SGST is not reported against a single account, and a missing component is", () => {
  const clean = checkTaxTables(india({ journalLines: [["2000", 354, 0], ["6014", 0, 27], ["6016", 0, 27], ["4000", 0, 300]] }), { regime: "IN" });
  assert.deepEqual(clean.differences.filter((d) => d.docType === "invoice"), []);
  const igst = checkTaxTables(india({ journalLines: [["6018", 0, 54]] }), { regime: "IN" });
  assert.deepEqual(igst.differences.filter((d) => d.docType === "invoice"), []);
  const missing = checkTaxTables(india({ journalLines: [["6014", 0, 27]] }), { regime: "IN" });
  const hit = missing.differences.find((d) => d.docType === "invoice" && d.field === "journal output VAT");
  assert.ok(hit);
  assert.equal(hit?.stored, 27);
  assert.equal(hit?.expected, 54);
  assert.match(hit?.note || "", /6014, 6016, 6017, 6018/);
});

test("A3: India purchases check every input component, honour blocked credit, and notes are not judged by one rate", () => {
  const inputs: Array<[string, number, number]> = [["2010", 18, 0], ["2011", 18, 0]];
  const purchaseJournal = (lines: Array<[string, number, number]>, blocked = false) => {
    const t = india({ journalLines: lines, blocked });
    (t.vouchers as unknown[])[0] = voucher("vj", { source_type: "Purchase", source_id: "p1" });
    t.invoices = [];
    t.invoice_items = [];
    return checkTaxTables(t, { regime: "IN" });
  };
  assert.deepEqual(purchaseJournal(inputs).differences.filter((d) => d.docType === "purchase"), []);
  assert.deepEqual(purchaseJournal([["2013", 36, 0]]).differences.filter((d) => d.docType === "purchase"), []);
  assert.deepEqual(purchaseJournal([["3000", 236, 0]], true).differences.filter((d) => d.docType === "purchase"), [], "blocked credit: tax is in the cost");
  assert.ok(purchaseJournal([["3000", 236, 0]], false).differences.some((d) => d.field === "journal input VAT"));
  const withNote = checkTaxTables(india({ journalLines: [["6014", 0, 27], ["6016", 0, 27]] }), { regime: "IN" });
  assert.deepEqual(withNote.differences.filter((d) => d.docType === "credit_note"), []);
  assert.equal(withNote.summary.find((s) => s.docType === "credit_note")?.skipped, 0);
});

test("A3: the UAE check is unchanged (one account, engine recomputation)", () => {
  const uae = {
    invoices: [{ id: "i1", invoice_no: "INV-1", invoice_date: "2026-10-01", vat_kind: "STANDARD", subtotal: 100, discount: 0, vat_amount: 5, total_amount: 105, round_off_amount: 0 }],
    invoice_items: [{ id: "l1", invoice_id: "i1", sort_order: 1, amount: 100, vat_amount: 5, tax_rate_value: 5, description: "x" }],
    vouchers: [voucher("vj", { source_type: "Invoice", source_id: "i1" })],
    voucher_lines: [line("vj", "6014", 0, 4)],
  } as unknown as TaxTables;
  const result = checkTaxTables(uae, { regime: "AE" });
  const hit = result.differences.find((d) => d.field === "journal output VAT");
  assert.equal(hit?.stored, 4);
  assert.equal(hit?.expected, 5);
});

test("A2: a cheque can only be opened, cleared, bounced or cancelled by a live journal that moves the holding account by its amount", async () => {
  const { readdirSync } = await import("node:fs");
  const { PGlite } = await import("@electric-sql/pglite");
  const { assertJournalMovesCheque } = await import("./pdc-journal.ts");
  const db = new PGlite();
  try {
    for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) await db.exec(read("migrations/" + name));
    const sql = { query: async <T>(text: string, params: unknown[] = []) => JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows)) as T[] };
    await db.exec(`
      insert into accounts(id,code,name,type) values ('x1005','1005','P.D.C Receivable','ASSET'),('x6003','6003','P.D.C Payable','LIABILITY'),('x1002','1002','Bank','ASSET'),('x2000','2000','Receivable','ASSET') on conflict (code) do nothing;
      insert into vouchers(id,entry_no,voucher_date,voucher_type) values ('clear',9001,'2026-10-01','JOURNAL'),('unrelated',9002,'2026-10-01','JOURNAL'),('open',9003,'2026-10-01','JOURNAL'),('payclear',9004,'2026-10-01','JOURNAL');
      insert into vouchers(id,entry_no,voucher_date,voucher_type,reversed_by) values ('gone',9005,'2026-10-01','JOURNAL','clear');
      insert into voucher_lines(id,voucher_id,account_code,account_name,debit,credit) values
       ('l1','clear','1002','Bank',30,0),('l2','clear','1005','PDC',0,30),
       ('l3','unrelated','1002','Bank',1000,0),('l4','unrelated','2000','AR',0,1000),
       ('l5','open','1005','PDC',30,0),('l6','open','2000','AR',0,30),
       ('l7','payclear','6003','PDC',30,0),('l8','payclear','1002','Bank',0,30),
       ('l9','gone','1005','PDC',0,30),('l10','gone','1002','Bank',30,0);`);
    const ok = (journalId: string, kind: "receivable" | "payable", status: string) => assertJournalMovesCheque(sql as never, { journalId, kind, status, amount: 30 });
    await ok("clear", "receivable", "CLEARED");
    await ok("clear", "receivable", "BOUNCED");
    await ok("open", "receivable", "PENDING");
    await ok("payclear", "payable", "CLEARED");
    await assert.rejects(ok("unrelated", "receivable", "CLEARED"), /does not move the cheque holding account/);
    await assert.rejects(ok("open", "receivable", "CLEARED"), /does not move the cheque holding account/, "an opening journal cannot clear");
    await assert.rejects(ok("clear", "payable", "CLEARED"), /does not move the cheque holding account/, "a receivable journal cannot clear a payable cheque");
    await assert.rejects(ok("gone", "receivable", "CLEARED"), /reversed or replaced/);
    await assert.rejects(ok("nope", "receivable", "CLEARED"), /Post the Manual JV first/);
  } finally {
    await db.close();
  }
});
