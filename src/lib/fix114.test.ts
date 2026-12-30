import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Sql } from "./db.ts";
import { AC, postDebitNoteJournal } from "./journal.ts";
import { money } from "./money.ts";

type Row = Record<string, unknown>;

function books() {
  const codes = [AC.AP, AC.INVENTORY, AC.PURCHASE_RETURNS, AC.VAT_INPUT, AC.VAT_OUTPUT, AC.ROUND_OFF, AC.COGS];
  const accounts = codes.map((code) => ({ id: `a${code}`, code, name: `Account ${code}` }));
  const lines: Row[] = [];
  const settings = [{ id: "company", next_voucher_no: 1 }];
  const sql = {
    async query(text: string, params: unknown[] = []) {
      const q = text.replace(/\s+/g, " ").trim().toLowerCase();
      if (/^(savepoint|release|begin|commit|rollback)/.test(q)) return [];
      if (q.startsWith("select id, code, name from accounts")) return accounts.filter((row) => row.code === String(params[0]));
      if (q.startsWith("select next_voucher_no")) return settings;
      if (q.startsWith("update ") && q.includes("next_voucher_no")) return [];
      if (q.startsWith("insert into voucher_lines")) {
        lines.push({ code: params[3], debit: Number(params[5]), credit: Number(params[6]) });
        return [];
      }
      return [];
    },
  };
  return { sql: sql as unknown as Sql, lines };
}

const net = (lines: Row[], code: string) => money(lines.filter((l) => l.code === code).reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0));

const note = { id: "dn1", debitNoteNo: "DN/1", debitDate: "2026-10-13", amount: 47.25, vatAmount: 2.25, chargeType: "STOCK" };

test("F1: purchase return credits Inventory with the cost taken from the stock layers", async () => {
  const { sql, lines } = books();
  await postDebitNoteJournal(sql, { ...note, stockValue: 36 });
  assert.equal(net(lines, AC.INVENTORY), -36);
  assert.equal(net(lines, AC.PURCHASE_RETURNS), -9);
  assert.equal(net(lines, AC.VAT_INPUT), -2.25);
  assert.equal(net(lines, AC.AP), 47.25);
  const dr = money(lines.reduce((s, l) => s + Number(l.debit), 0));
  const cr = money(lines.reduce((s, l) => s + Number(l.credit), 0));
  assert.equal(dr, cr);
});

test("F1: cost above the note value is the other way round; no stock value = as before", async () => {
  const high = books();
  await postDebitNoteJournal(high.sql, { ...note, stockValue: 50 });
  assert.equal(net(high.lines, AC.INVENTORY), -50);
  assert.equal(net(high.lines, AC.PURCHASE_RETURNS), 5);
  const plain = books();
  await postDebitNoteJournal(plain.sql, note);
  assert.equal(net(plain.lines, AC.INVENTORY), -45);
  assert.equal(net(plain.lines, AC.PURCHASE_RETURNS), 0);
  const same = books();
  await postDebitNoteJournal(same.sql, { ...note, stockValue: 45 });
  assert.equal(net(same.lines, AC.INVENTORY), -45);
});

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("F2 to F5: wiring", () => {
  const rates = read("src/lib/server/tax-rates.ts");
  assert.match(rates, /let percent = standardTaxRatePct\(\);/);
  assert.doesNotMatch(rates, /kindReq === "REVERSE"[^}]*percent = 5;/);
  assert.match(rates, /not one of the active tax rates/);
  const purchasesSrc = read("src/lib/server/purchases.ts");
  assert.equal((purchasesSrc.match(/data\.reverseRatePct/g) || []).length >= 2, true);
  const form = read("src/components/purchase-form.tsx");
  assert.match(form, /reverseRatePct/);
  assert.match(form, /rcRate/);
  const purchases = read("src/lib/server/purchases.ts");
  // F4 not changed: a bill may go below zero after a debit note (supplier owes a refund); accounting-integrity.test.ts pins it
  assert.match(purchases, /money\(total - paid - deb\)/);
  assert.match(purchases, /stockValue/);
  const sales = read("src/lib/server/sales.ts");
  assert.match(sales, /autoNumber/);
  assert.match(read("src/lib/server/pos.ts"), /autoNumber: true/);
  assert.match(read("src/lib/server/vat201.ts"), /linked_kind/);
});
