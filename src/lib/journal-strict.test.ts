import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { AC, postCreditNoteJournal, postInvoiceJournal, postJournalEntry, postPurchaseJournal } from "./journal.ts";
import { money } from "./money.ts";
import { invoiceRoundPosting } from "./round-off.ts";
import { assertCustomerChangeAllowed, CUSTOMER_LOCKED } from "./invoice-customer-lock.ts";

type Row = Record<string, unknown>;

/** In-memory books: enough of accounts, settings and vouchers for the real posting code. */
function books() {
  const codes = [AC.AR, AC.AP, AC.SALES, AC.SALES_RETURNS, AC.VAT_OUTPUT, AC.VAT_INPUT, AC.ROUND_OFF, AC.COGS, AC.INVENTORY, AC.CASH, AC.BANK, "10010", "10011"];
  const accounts = codes.map((code) => ({ id: `a${code}`, code, name: `Account ${code}` }));
  const vouchers: Row[] = [];
  const lines: Row[] = [];
  const settings = [{ id: "company", next_voucher_no: 1 }];
  const sql = {
    async query(text: string, params: unknown[] = []) {
      const q = text.replace(/\s+/g, " ").trim().toLowerCase();
      if (/^(savepoint|release|begin|commit|rollback)/.test(q)) return [];
      if (q.startsWith("select id, code, name from accounts")) return accounts.filter((row) => row.code === String(params[0]));
      if (q.startsWith("select next_voucher_no")) return settings;
      if (q.startsWith("update ") && q.includes("next_voucher_no")) {
        settings[0].next_voucher_no = Number(params[0]);
        return [];
      }
      if (q.startsWith("insert into vouchers")) {
        vouchers.push({ id: params[0] });
        return [];
      }
      if (q.startsWith("insert into voucher_lines")) {
        lines.push({ id: params[0], voucher: params[1], code: params[3], debit: Number(params[5]), credit: Number(params[6]) });
        return [];
      }
      if (q.startsWith("update voucher_lines set job_id")) {
        const row = lines.find((l) => l.id === params[1]);
        if (row) row.job_id = params[0];
        return [];
      }
      if (q.startsWith("select job_id from voucher_lines")) return lines.filter((l) => l.id === params[0]);
      return [];
    },
  };
  return { sql: sql as unknown as Sql, vouchers, lines };
}

function totals(lines: Row[]) {
  const dr = money(lines.reduce((s, l) => s + Number(l.debit), 0));
  const cr = money(lines.reduce((s, l) => s + Number(l.credit), 0));
  return { dr, cr };
}

test("a journal off by 0.01 to 0.05 is refused and nothing is written", async () => {
  for (const credit of [99.99, 99.98, 99.97, 99.96, 99.95, 100.01, 100.05]) {
    const { sql, vouchers, lines } = books();
    await assert.rejects(
      postJournalEntry(sql, {
        date: "2026-10-10",
        sourceType: "Manual",
        lines: [
          { code: AC.CASH, debit: 100 },
          { code: AC.SALES, credit },
        ],
      }),
      /Journal not balanced/,
    );
    assert.equal(vouchers.length, 0, String(credit));
    assert.equal(lines.length, 0, String(credit));
  }
});

test("a balanced journal posts with no round-off line added", async () => {
  const { sql, lines } = books();
  await postJournalEntry(sql, {
    date: "2026-10-10",
    sourceType: "Manual",
    lines: [
      { code: AC.CASH, debit: 100.1 },
      { code: AC.SALES, credit: 100.1 },
    ],
  });
  assert.equal(lines.length, 2);
  assert.equal(lines.some((l) => l.code === AC.ROUND_OFF), false);
});

test("explicit invoice round-off still posts and balances", async () => {
  const { sql, lines } = books();
  const posting = invoiceRoundPosting(120.25, 5.73, -0.25);
  await postInvoiceJournal(sql, {
    id: "inv-ro",
    invoiceNo: "2026/90",
    invoiceDate: "2026-10-10",
    subtotal: posting.taxable,
    discount: 0,
    vatAmount: 5.73,
    totalAmount: 120,
    totalBeforeRoundOff: 120.25,
    roundOffAmount: -0.25,
    paymentMethod: "CREDIT",
  });
  const { dr, cr } = totals(lines);
  assert.equal(dr, cr);
  assert.equal(lines.find((l) => l.code === AC.ROUND_OFF)?.debit, 0.25);
  assert.equal(lines.find((l) => l.code === AC.AR)?.debit, 120);
});

test("a discount split across income accounts puts its fils remainder on the largest revenue line", async () => {
  const { sql, lines } = books();
  // taxable 100.00, but the per-account discount shares round to 33.33 + 33.33 + 33.33 = 99.99
  await postInvoiceJournal(sql, {
    id: "inv-split",
    invoiceNo: "2026/91",
    invoiceDate: "2026-10-10",
    subtotal: 100,
    discount: 0,
    vatAmount: 5,
    totalAmount: 105,
    paymentMethod: "CREDIT",
    revenueLines: [
      { account: AC.SALES, amount: 33.33 },
      { account: "10010", amount: 33.34 - 0.01 },
      { account: "10011", amount: 33.33 },
    ],
  });
  const { dr, cr } = totals(lines);
  assert.equal(dr, 105);
  assert.equal(cr, 105);
  assert.equal(lines.some((l) => l.code === AC.ROUND_OFF), false);
  const sales = lines.filter((l) => [AC.SALES, "10010", "10011"].includes(String(l.code)));
  assert.equal(money(sales.reduce((s, l) => s + Number(l.credit), 0)), 100);
});

test("hundreds of real-world invoices, credit notes and bills all post exactly balanced", async () => {
  let seed = 7;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let n = 0; n < 300; n += 1) {
    const { sql, lines } = books();
    const parts = 1 + Math.floor(rand() * 4);
    const amounts = Array.from({ length: parts }, () => money(rand() * 900 + 0.01));
    const subtotal = money(amounts.reduce((s, a) => s + a, 0));
    const discount = money(rand() < 0.5 ? rand() * subtotal * 0.2 : 0);
    const taxable = money(subtotal - discount);
    const vat = money(taxable * 0.05);
    const total = money(taxable + vat);
    // proportional discount per line, rounded per line (the way grouped income lines arrive)
    const revenueLines = amounts.map((a, i) => ({ account: i % 2 ? "10010" : AC.SALES, amount: money(a - (discount * a) / subtotal) }));
    await postInvoiceJournal(sql, {
      id: `i${n}`, invoiceNo: `2026/${n}`, invoiceDate: "2026-10-10",
      subtotal, discount, vatAmount: vat, totalAmount: total, paymentMethod: "CREDIT", revenueLines,
    });
    const back = money(rand() * total);
    if (back > 0.01) {
      const backVat = money((back * 5) / 105);
      await postCreditNoteJournal(sql, {
        id: `c${n}`, creditNoteNo: `CN/${n}`, creditDate: "2026-10-10", amount: back, vatAmount: backVat,
        revenueLines: revenueLines.map((l) => ({ ...l, amount: money((l.amount * (back - backVat)) / taxable) })),
      });
    }
    const billJobs = amounts.map((amount, i) => ({ amount, jobId: i % 2 ? `job-${i}` : "" }));
    await postPurchaseJournal(sql, {
      id: `p${n}`, purchaseNo: `PUR/${n}`, purchaseDate: "2026-10-10",
      subtotal, discount, vatAmount: vat, totalAmount: total, chargeType: "STOCK", items: billJobs,
    });
    const byVoucher = new Map<string, Row[]>();
    for (const l of lines) byVoucher.set(String(l.voucher), [...(byVoucher.get(String(l.voucher)) || []), l]);
    for (const [voucher, rows] of byVoucher) {
      const { dr, cr } = totals(rows);
      assert.equal(dr, cr, `voucher ${voucher} case ${n}`);
      assert.equal(rows.some((l) => Number(l.debit) < 0 || Number(l.credit) < 0), false, `negative line ${voucher}`);
    }
    assert.equal(lines.some((l) => l.code === AC.ROUND_OFF), false);
  }
});

async function linkedBooks() {
  const pg = new PGlite();
  await pg.waitReady;
  await pg.exec(`
    create table receipts (id text primary key, invoice_id text, customer_id text, amount double precision);
    create table receipt_allocations (id text primary key, receipt_id text not null, invoice_id text not null, amount double precision not null default 0);
    create table credit_notes (id text primary key, invoice_id text, customer_id text, amount double precision);
  `);
  const sql = { query: async (text: string, params: unknown[] = []) => (await pg.query(text, params)).rows } as unknown as Sql;
  return { pg, sql };
}

test("a paid, credited or linked invoice cannot move to another customer", async () => {
  const { pg, sql } = await linkedBooks();
  const move = (invoiceId: string, paid = 0, credited = 0) =>
    assertCustomerChangeAllowed(sql, { invoiceId, fromCustomerId: "A", toCustomerId: "B", paid, credited });
  // 1,000 invoice with an 800 receipt
  await assert.rejects(move("inv-paid", 800), new RegExp(CUSTOMER_LOCKED.slice(0, 30)));
  await assert.rejects(move("inv-cn", 0, 50), /customer cannot be changed/);
  await pg.query("insert into receipts values ('r1', 'inv-direct', 'A', 0)");
  await assert.rejects(move("inv-direct"), /customer cannot be changed/);
  await pg.query("insert into receipt_allocations values ('ra1', 'r2', 'inv-alloc', 0)");
  await pg.query("insert into receipt_allocations values ('ra2', 'r2', 'inv-other', 300)");
  await assert.rejects(move("inv-alloc"), /customer cannot be changed/);
  await assert.rejects(move("inv-other"), /customer cannot be changed/);
  await pg.query("insert into credit_notes values ('c1', 'inv-credit', 'A', 0)");
  await assert.rejects(move("inv-credit"), /customer cannot be changed/);
  // allowed: unlinked and unsettled, or the same customer
  await move("inv-free");
  await assertCustomerChangeAllowed(sql, { invoiceId: "inv-paid", fromCustomerId: "A", toCustomerId: "A", paid: 800, credited: 0 });
});

test("older books without the allocation table still allow an unlinked customer change", async () => {
  const pg = new PGlite();
  await pg.waitReady;
  const sql = { query: async (text: string, params: unknown[] = []) => (await pg.query(text, params)).rows } as unknown as Sql;
  await assertCustomerChangeAllowed(sql, { invoiceId: "x", fromCustomerId: "A", toCustomerId: "B", paid: 0, credited: 0 });
});

test("saveInvoice checks the customer before any reversal or write", () => {
  const sales = readFileSync(new URL("./server/sales.ts", import.meta.url), "utf8");
  const save = sales.slice(sales.indexOf("export const saveInvoice"), sales.indexOf("export const deleteInvoice"));
  const check = save.indexOf("await assertCustomerChangeAllowed(");
  assert.ok(check > 0);
  for (const write of ["reverseJournalBySource(", "update customers set balance", "delete from invoice_items", "update invoices set"]) {
    assert.ok(check < save.indexOf(write), write);
  }
  const journal = readFileSync(new URL("./journal.ts", import.meta.url), "utf8");
  assert.doesNotMatch(journal, /narration: "Round off"/);
  assert.doesNotMatch(journal, /<= 0\.05/);
});
