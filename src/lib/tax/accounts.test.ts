import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { COA } from "../coa.ts";
import { postCreditNoteJournal, postDebitNoteJournal, postInvoiceJournal, postPurchaseJournal } from "../journal.ts";
import { standardTaxRatePct, taxAccount, taxAccountCodes } from "./accounts.ts";
import { PACK_META, packMeta } from "./meta.ts";

void PGlite;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("UAE tax roles are the codes used before: output 6014, input 2010", () => {
  assert.equal(taxAccount("tax.output.VAT"), "6014");
  assert.equal(taxAccount("tax.input.VAT"), "2010");
  assert.equal(taxAccount("tax.output.VAT", "AE"), "6014");
  assert.equal(taxAccount("tax.input.VAT", " ae "), "2010");
  assert.deepEqual(taxAccountCodes(), ["6014", "2010"]);
  assert.equal(standardTaxRatePct(), 5);
});

test("an unknown role or regime is refused", () => {
  assert.throws(() => taxAccount("tax.other.VAT" as never), /Unknown tax account role/);
  assert.throws(() => taxAccount("tax.output.VAT", "ZZ"), /not available/);
  assert.throws(() => packMeta("XX"), /not available/);
  assert.deepEqual(Object.keys(PACK_META), ["AE", "IN", "GEN"]);
});

test("the UAE chart of accounts seeds the pack's tax accounts with the right types", () => {
  const find = (code: string) => COA.find((row) => row.code === code);
  assert.equal(find(taxAccount("tax.output.VAT"))?.type, "LIABILITY");
  assert.equal(find(taxAccount("tax.input.VAT"))?.type, "ASSET");
});

// ---- golden journals: the exact lines the program posts today, written by hand ----
type Row = Record<string, unknown>;
function books() {
  const codes = ["2000", "5000", "10000", "10001", "6014", "2010", "11046", "12000", "3000", "1002", "1001"];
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
      if (q.startsWith("insert into vouchers")) return [];
      if (q.startsWith("insert into voucher_lines")) {
        lines.push({ code: params[3], debit: Number(params[5]), credit: Number(params[6]), narration: params[7] });
        return [];
      }
      return [];
    },
  };
  return { sql: sql as unknown as Sql, lines };
}
const shape = (rows: Row[]) => rows.map((r) => `${r.code} Dr ${r.debit} Cr ${r.credit} | ${r.narration}`);

test("golden: tax invoice, credit sale, VAT 5.00 on 100.00", async () => {
  const { sql, lines } = books();
  await postInvoiceJournal(sql, { id: "i", invoiceNo: "I1", invoiceDate: "2026-10-10", subtotal: 100, discount: 0, vatAmount: 5, totalAmount: 105, paymentMethod: "CREDIT", vatKind: "STANDARD", cogs: 0 });
  assert.deepEqual(shape(lines), [
    "2000 Dr 105 Cr 0 | Accounts Receivable",
    "10000 Dr 0 Cr 100 | Sales",
    "6014 Dr 0 Cr 5 | Output VAT 5%",
  ]);
});

test("golden: purchase STANDARD posts input VAT 2010; REVERSE posts both 2010 and 6014", async () => {
  const std = books();
  await postPurchaseJournal(std.sql, { id: "p", purchaseNo: "P1", purchaseDate: "2026-10-10", subtotal: 100, discount: 0, vatAmount: 5, totalAmount: 105, paymentMethod: "CREDIT", vatKind: "STANDARD", chargeType: "STOCK" });
  assert.deepEqual(shape(std.lines), [
    "3000 Dr 100 Cr 0 | Inventory",
    "2010 Dr 5 Cr 0 | Input VAT 5%",
    "5000 Dr 0 Cr 105 | Accounts Payable",
  ]);
  const rev = books();
  await postPurchaseJournal(rev.sql, { id: "p2", purchaseNo: "P2", purchaseDate: "2026-10-10", subtotal: 100, discount: 0, vatAmount: 5, totalAmount: 100, paymentMethod: "CREDIT", vatKind: "REVERSE", chargeType: "STOCK" });
  assert.deepEqual(shape(rev.lines), [
    "3000 Dr 100 Cr 0 | Inventory",
    "2010 Dr 5 Cr 0 | Input VAT reverse charge",
    "5000 Dr 0 Cr 100 | Accounts Payable",
    "6014 Dr 0 Cr 5 | Output VAT reverse charge",
  ]);
});

test("golden: credit note debits 6014, debit note credits 2010", async () => {
  const cn = books();
  await postCreditNoteJournal(cn.sql, { id: "c", creditNoteNo: "CN1", creditDate: "2026-10-10", amount: 105, vatAmount: 5 });
  assert.deepEqual(shape(cn.lines), [
    "10001 Dr 100 Cr 0 | Sales returns",
    "6014 Dr 5 Cr 0 | Output VAT reversal",
    "2000 Dr 0 Cr 105 | Accounts Receivable",
  ]);
  const dn = books();
  await postDebitNoteJournal(dn.sql, { id: "d", debitNoteNo: "DN1", debitDate: "2026-10-10", amount: 105, vatAmount: 5, chargeType: "STOCK" });
  assert.deepEqual(shape(dn.lines), [
    "5000 Dr 105 Cr 0 | Accounts Payable",
    "3000 Dr 0 Cr 100 | Purchase return",
    "2010 Dr 0 Cr 5 | Input VAT reversal",
  ]);
});
