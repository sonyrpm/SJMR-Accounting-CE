import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { postDebitNoteJournal, postPurchaseJournal } from "../journal.ts";
import { buildGstr3b, buildItcRows, type GstPurchaseDoc } from "./packs/in/gstr.ts";
import { blockedBillCost, blockedCreditProblem, blockedUnitCost } from "./itc-blocked.ts";
import { setActiveRegime } from "./meta.ts";
import { refreshDocumentTax } from "./document-tax.ts";
import { documentIssues } from "./gst-integrity-db.ts";
import { ensureTaxEngineTables } from "../../../desktop/feature-schema.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function journalBooks() {
  const codes = ["2000", "5000", "10000", "3000", "12000", "1001", "1002", "6014", "6016", "6017", "6018", "2010", "2011", "2012", "2013", "11046", "12002", "10001", "10002", "9000", "11000", "3010", "5010"];
  const accounts = codes.map((code) => ({ id: `a${code}`, code, name: `Account ${code}`, type: "ASSET" }));
  const lines: Array<{ code: string; debit: number; credit: number }> = [];
  let n = 1;
  const sql = {
    async query(text: string, params: unknown[] = []) {
      const q = text.replace(/\s+/g, " ").trim().toLowerCase();
      if (/^(savepoint|release|begin|commit|rollback)/.test(q)) return [];
      if (q.startsWith("select id, code, name from accounts")) return accounts.filter((r) => r.code === String(params[0]));
      if (q.startsWith("select next_voucher_no")) return [{ next_voucher_no: n }];
      if (q.startsWith("update ") && q.includes("next_voucher_no")) {
        n = Number(params[0]);
        return [];
      }
      if (q.startsWith("insert into voucher_lines")) lines.push({ code: String(params[3]), debit: Number(params[5]), credit: Number(params[6]) });
      return [];
    },
  } as unknown as Sql;
  return { sql, lines };
}
const net = (lines: Array<{ code: string; debit: number; credit: number }>, code: string) => Math.round(lines.filter((l) => l.code === code).reduce((a, l) => a + l.debit - l.credit, 0) * 100) / 100;
const sumDebit = (lines: Array<{ debit: number }>) => Math.round(lines.reduce((a, l) => a + l.debit, 0) * 100) / 100;
const sumCredit = (lines: Array<{ credit: number }>) => Math.round(lines.reduce((a, l) => a + l.credit, 0) * 100) / 100;
const bill = { id: "B1", purchaseNo: "B1", purchaseDate: "2026-10-11", paymentMethod: "CREDIT", vatKind: "STANDARD", chargeType: "EXPENSE", roundOffAmount: 0 };

test("blocked credit: the GST is booked with the cost, nothing goes to Input GST, and the entry balances", async () => {
  setActiveRegime("IN");
  try {
    // normal bill: 1000 + IGST 180
    const normal = journalBooks();
    await postPurchaseJournal(normal.sql, { ...bill, subtotal: 1000, discount: 0, vatAmount: 180, totalAmount: 1180, totalBeforeRoundOff: 1180, items: [{ amount: 1000 }], taxSplit: [{ component: "IGST", direction: "INPUT", amount: 180 }] });
    assert.equal(net(normal.lines, "2013"), 180);
    // the same bill with blocked credit
    const cost = blockedBillCost({ subtotal: 1000, vatAmount: 180, items: [{ amount: 1000, vatAmount: 180 }] });
    assert.equal(cost.subtotal, 1180);
    assert.equal(cost.vatAmount, 0);
    const blocked = journalBooks();
    await postPurchaseJournal(blocked.sql, { ...bill, subtotal: cost.subtotal, discount: 0, vatAmount: cost.vatAmount, totalAmount: 1180, totalBeforeRoundOff: 1180, items: cost.items, taxSplit: undefined });
    for (const code of ["2010", "2011", "2012", "2013"]) assert.equal(net(blocked.lines, code), 0, `Input GST ${code} untouched`);
    assert.equal(net(blocked.lines, "5000"), -1180, "payable is the full bill");
    assert.equal(sumDebit(blocked.lines), sumCredit(blocked.lines));
    assert.equal(sumDebit(blocked.lines), 1180);
    // the cost side is the normal cost plus the tax
    assert.equal(net(normal.lines, "12000"), 1000);
    assert.equal(net(blocked.lines, "12000"), 1180);
  } finally {
    setActiveRegime("");
  }
});

test("blocked credit with a discount and CGST + SGST: cost = net after discount + tax, still exact", async () => {
  setActiveRegime("IN");
  try {
    // 1000 less 100 = 900; GST 18% = 162 (81 + 81)
    const cost = blockedBillCost({ subtotal: 1000, vatAmount: 162, items: [{ amount: 600, vatAmount: 97.2 }, { amount: 400, vatAmount: 64.8 }] });
    const j = journalBooks();
    await postPurchaseJournal(j.sql, { ...bill, subtotal: cost.subtotal, discount: 100, vatAmount: 0, totalAmount: 1062, totalBeforeRoundOff: 1062, items: cost.items, taxSplit: undefined });
    assert.equal(sumDebit(j.lines), 1062);
    assert.equal(sumCredit(j.lines), 1062);
    assert.equal(net(j.lines, "5000"), -1062);
    for (const code of ["2010", "2011", "2012", "2013"]) assert.equal(net(j.lines, code), 0);
    // with a round-off the bill still balances to the rupee
    const r = journalBooks();
    await postPurchaseJournal(r.sql, { ...bill, subtotal: 1180.4, discount: 0, vatAmount: 0, totalAmount: 1180, totalBeforeRoundOff: 1180.4, roundOffAmount: -0.4, items: [{ amount: 1180.4 }], taxSplit: undefined });
    assert.equal(sumDebit(r.lines), sumCredit(r.lines));
  } finally {
    setActiveRegime("");
  }
});

test("a debit note on a blocked bill takes the tax back off the cost, not off Input GST", async () => {
  setActiveRegime("IN");
  try {
    const j = journalBooks();
    await postDebitNoteJournal(j.sql, { id: "D1", debitNoteNo: "D1", debitDate: "2026-10-12", amount: 118, vatAmount: 0, chargeType: "EXPENSE", roundOffAmount: 0, taxSplit: undefined });
    assert.equal(net(j.lines, "5000"), 118, "payable reduced by the whole note");
    assert.equal(net(j.lines, "12000"), -118, "cost reduced by net + tax");
    for (const code of ["2010", "2011", "2012", "2013"]) assert.equal(net(j.lines, code), 0);
  } finally {
    setActiveRegime("");
  }
});

test("stock cost carries the blocked GST per unit", () => {
  assert.equal(blockedUnitCost(100, 18, 1), 118);
  assert.equal(blockedUnitCost(50, 90, 10), 59);
  assert.equal(blockedUnitCost(50, 90, 0), 50);
});

test("only an ordinary taxed bill can have its credit blocked", () => {
  assert.equal(blockedCreditProblem(false, "STANDARD", 18), "");
  assert.equal(blockedCreditProblem(true, "STANDARD", 18), "");
  assert.match(blockedCreditProblem(true, "REVERSE", 18), /reverse-charge/);
  assert.equal(blockedCreditProblem(true, "EXEMPT", 0), "NOT_APPLICABLE");
  assert.equal(blockedCreditProblem(true, "STANDARD", 0), "NOT_APPLICABLE");
});

const p = (over: Partial<GstPurchaseDoc> = {}): GstPurchaseDoc => ({ kind: "BILL", number: "B1", date: "2026-10-03", supplierGstin: "29AAACH7409R1ZX", supplierName: "S", supplierState: "29", taxKind: "STANDARD", taxable: 1000, igst: 180, cgst: 0, sgst: 0, value: 1180, recoverable: true, ...over });

test("GSTR-3B: blocked credit is in 4(A), taken off in 4(D), and never in the net credit; its debit note leaves the net alone", () => {
  const purchases = [p(), p({ number: "B2", taxable: 500, igst: 90, value: 590, recoverable: false }), p({ kind: "DBN", number: "D2", taxable: 100, igst: 18, value: 118, recoverable: false })];
  const t = buildGstr3b({ stateCode: "27", from: "2026-10-01", to: "2026-10-31", sales: [], purchases });
  assert.equal(t.itc.other.iamt, 180 + 90 - 18);
  assert.equal(t.itc.ineligible.iamt, 90 - 18);
  assert.equal(t.itc.reversed.iamt, 0);
  assert.equal(t.itc.net.iamt, 180, "only the claimable bill counts");
  const rows = buildItcRows(purchases);
  assert.equal(rows.find((x) => x.number === "B2")!.eligible, "No (blocked)");
  assert.equal(rows.find((x) => x.number === "B1")!.eligible, "Yes");
});

async function pgBooks() {
  const db = new PGlite();
  await db.exec(`
    create table settings (id text primary key, company_name text, legal_name text, vat_trn text, state_code text, address text, city text, pincode text);
    insert into settings values ('company', 'G India', 'G India Pvt', '27AAPFU0939F1ZV', '27', 'a', 'c', '400001');
    create table places_of_supply (id text primary key, name text, code text, is_default boolean default false, is_active boolean default true, sort_order integer default 0);
    insert into places_of_supply (id, name, code) values ('p27', 'Maharashtra', '27'), ('p29', 'Karnataka', '29');
    create table suppliers (id text primary key, name text, trn text, place_of_supply_id text);
    insert into suppliers values ('s1', 'Supplier One', '29AAACH7409R1ZX', 'p29');
    create table purchases (id text primary key, purchase_no text, supplier_inv_no text, purchase_date date, supplier_id text, subtotal double precision default 0, discount double precision default 0,
      vat_amount double precision default 0, total_amount double precision default 0, round_off_amount double precision default 0, vat_kind text default 'STANDARD', vat_rate_pct double precision, status text default 'OPEN', itc_blocked boolean);
    create table purchase_items (id text primary key, purchase_id text, amount double precision, vat_amount double precision default 0, tax_rate_value double precision, sort_order integer default 0);
  `);
  await ensureTaxEngineTables(db as never);
  const sql = { async query<T>(text: string, params: unknown[] = []): Promise<T[]> { return (await db.query<T>(text, params)).rows; } } as unknown as Sql;
  return { db, sql };
}

test("a blocked bill's stored tax rows are marked not recoverable and still reconcile", async () => {
  setActiveRegime("IN");
  try {
    const { db, sql } = await pgBooks();
    for (const [id, blocked] of [["ok", false], ["bl", true]] as const) {
      await db.query("insert into purchases (id, purchase_no, supplier_inv_no, purchase_date, supplier_id, subtotal, vat_amount, total_amount, itc_blocked) values ($1,$1,$1,'2026-10-05','s1',100,18,118,$2)", [id, blocked]);
      await db.query("insert into purchase_items (id, purchase_id, amount, vat_amount, tax_rate_value, sort_order) values ($1,$2,100,18,18,0)", [`${id}-l`, id]);
      await refreshDocumentTax(sql, "purchase", id);
    }
    const flags = async (id: string) => (await db.query<{ r: boolean }>("select distinct recoverable as r from document_tax where doc_type = 'purchase' and doc_id = $1", [id])).rows.map((x) => x.r);
    assert.deepEqual(await flags("ok"), [true]);
    assert.deepEqual(await flags("bl"), [false]);
    assert.deepEqual(await documentIssues(sql, "purchase", "bl"), []);
  } finally {
    setActiveRegime("");
  }
});

test("wiring: bill flag, debit note, returns, form and schema all know about blocked credit", () => {
  const purchases = read("src/lib/server/purchases.ts");
  assert.match(purchases, /blockedBillCost\(/);
  assert.match(purchases, /taxSplit: cost \? undefined : priced\.components/);
  assert.match(purchases, /billBlocked/);
  assert.match(purchases, /itc_blocked = \$1/);
  assert.match(read("src/lib/tax/gst-data.ts"), /recoverable: r\.bill_blocked !== true/);
  assert.match(read("src/components/purchase-form.tsx"), /Not allowed \(blocked\)/);
  assert.match(read("migrations/0068_itc_blocked.sql"), /purchases add column if not exists itc_blocked boolean/);
  assert.match(read("src/lib/books-repair.ts"), /purchases add column if not exists itc_blocked boolean/);
  assert.match(read("src/routes/_authed/gst-returns.tsx"), /4\(D\) ITC not allowed/);
});
