/**
 * Fix 92 (integrity audit): bill balance with debit notes, note limits, company restore identity, read-only subledger check,
 * and the wiring of the server changes. Real code; the server handlers themselves are proved on Test PC G.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { billBalanceDrift, billOutstanding } from "./bill-balance.ts";
import { noteLinkProblem } from "./note-limits.ts";
import { checkSubledger, subledgerCsv } from "./subledger-check.ts";
import { IN_USE_TABLES, otherCompanyRestoreError } from "./db-manage.ts";
import { AC, postPurchaseJournal } from "./journal.ts";
import { money } from "./money.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("a payment after a debit note settles the bill to zero (the old formula left the debit note owed)", () => {
  // bill 100, debit note 20, so 80 is owed; pay 80
  const next = billOutstanding(100, 80, 20);
  assert.equal(next.balance, 0);
  assert.equal(next.status, "PAID");
  // what settlePurchasePaid used to store: total - paid, no debit note
  assert.equal(Math.max(0, 100 - 80), 20, "old result");
  assert.equal(billOutstanding(100, 30, 20).balance, 50);
  assert.equal(billOutstanding(100, 0, 0).status, "ISSUED");
  assert.equal(billOutstanding(100, 0, 20).status, "PARTIALLY_PAID");
  assert.equal(billOutstanding(100, 90, 40).balance, 0, "never negative");
});

test("a stored bill balance that ignores a debit note is reported, a right one and a cancelled one are not", () => {
  assert.equal(billBalanceDrift({ total_amount: 100, paid_amount: 80, debit_amount: 20, balance: 20, status: "PARTIALLY_PAID" }), 20);
  assert.equal(billBalanceDrift({ total_amount: 100, paid_amount: 80, debit_amount: 20, balance: 0, status: "PAID" }), 0);
  assert.equal(billBalanceDrift({ total_amount: 100, paid_amount: 0, debit_amount: 0, balance: 100, status: "ISSUED" }), 0);
  assert.equal(billBalanceDrift({ total_amount: 100, paid_amount: 80, debit_amount: 20, balance: 20, status: "CANCELLED" }), 0);
});

test("a note must be for the document's own customer / vendor and cannot pass the document total", () => {
  const base = { kind: "credit" as const, noteParty: "c1", docParty: "c1", docNo: "INV-1", docTotal: 105, alreadyNoted: 0, amount: 105 };
  assert.equal(noteLinkProblem(base), "");
  assert.match(noteLinkProblem({ ...base, noteParty: "c2" }), /different customer than invoice INV-1/);
  assert.match(noteLinkProblem({ ...base, amount: 105.5 }), /more than the invoice/);
  assert.match(noteLinkProblem({ ...base, alreadyNoted: 100, amount: 10 }), /Only 5\.00 is left to credit/);
  assert.equal(noteLinkProblem({ ...base, alreadyNoted: 100, amount: 5 }), "");
  assert.equal(noteLinkProblem({ ...base, docParty: "" }), "", "walk-in invoice: no customer to compare");
  assert.match(noteLinkProblem({ ...base, kind: "debit", noteParty: "s2", docParty: "s1", docNo: "B-1" }), /different vendor than bill B-1/);
  assert.match(noteLinkProblem({ ...base, kind: "debit", amount: 200 }), /more than the bill/);
});

test("credit and debit notes run the limit check, and a debit note takes its type from the bill", () => {
  const sales = read("src/lib/server/sales.ts");
  const purchases = read("src/lib/server/purchases.ts");
  assert.match(sales, /noteLinkProblem\(\{\s*kind: "credit"/);
  assert.match(purchases, /noteLinkProblem\(\{\s*kind: "debit"/);
  assert.match(purchases, /asChargeType\(linkedCharge \|\| data\.chargeType\)/);
  // the check sits after the unchanged-note shortcut, so an old note can still be edited without an accounting change
  assert.ok(sales.indexOf("noAccountingChange") < sales.indexOf('kind: "credit", noteParty'));
});

test("a cheque that is cleared, bounced or cancelled cannot be deleted from the receipt / payment screen", () => {
  const pdc = read("src/lib/server/pdc.ts");
  assert.match(pdc, /export function assertChequeNotFinished/);
  assert.match(read("src/lib/server/sales.ts"), /assertChequeNotFinished\(existing\[0\]\)/);
  assert.match(read("src/lib/server/purchases.ts"), /assertChequeNotFinished\(existing\[0\]\)/);
});

test("a bounced or cancelled cheque reopens what it settled; deleting a pending cheque undoes allocations and discount", () => {
  const pdc = read("src/lib/server/pdc.ts");
  assert.match(pdc, /if \(data\.status === "BOUNCED" \|\| data\.status === "CANCELLED"\) await reopenSettled\(sql, data\.kind, row\)/);
  assert.equal((pdc.match(/await reopenSettled\(sql, "(receivable|payable)", row\)/g) || []).length, 2);
  assert.match(pdc, /reverseReceiptAlloc/);
  assert.match(pdc, /reversePaymentAlloc/);
  assert.match(pdc, /const settle = money\(amount \+ chequeDiscount\(row\)\)/);
  // the discount comes back in the bounce draft journal
  assert.match(pdc, /nonCashParts\(r, discount\)\.map\(\(x\) => \(\{ code: x\.code \|\| AC\.DISCOUNT_ALLOWED, debit: 0, credit: x\.amount/);
  assert.match(pdc, /AC\.DISCOUNT_RECEIVED, debit: x\.amount/);
  // the old deletePdc rewrote the bill balance by hand and ignored debit notes
  assert.doesNotMatch(pdc, /asNum\(p\[0\]\.total_amount\) - paid/);
  assert.doesNotMatch(pdc, /postJournalEntry/);
});

test("restore compares company ids when the backup has one, names when it does not", () => {
  assert.equal(otherCompanyRestoreError("Acme", "Acme", true, { backup: "u1", open: "u1" }), "");
  assert.match(otherCompanyRestoreError("Acme", "Acme", true, { backup: "u1", open: "u2" }), /^This backup is from another company \(Acme\)\. The open company is Acme\./);
  assert.equal(otherCompanyRestoreError("Acme", "Acme", true), "", "no ids: same name is accepted as before");
  assert.equal(otherCompanyRestoreError("Acme", "North", true), "This backup is for Acme. The open company is North.");
  assert.equal(otherCompanyRestoreError("Acme", "North", false), "");
  assert.equal(otherCompanyRestoreError("Acme", "North", false, { backup: "a", open: "b" }), "", "an empty company accepts any backup");
  assert.ok(["suppliers", "items", "receipts", "employees"].every((t) => IN_USE_TABLES.includes(t)));
  const manage = read("src/lib/db-manage.ts");
  assert.match(manage, /startsWith\("This backup is from another company"\)/);
  assert.match(read("src/lib/local-backup.ts"), /company_id/);
});

test("the read-only check lists wrong bills and dead cheques and nothing else", () => {
  const result = checkSubledger({
    bills: [
      { id: "b1", purchase_no: "P1", supplier_inv_no: "S-1", total_amount: 100, paid_amount: 80, debit_amount: 20, balance: 20, status: "PARTIALLY_PAID", party: "Supplier" },
      { id: "b2", purchase_no: "P2", total_amount: 50, paid_amount: 0, debit_amount: 0, balance: 50, status: "ISSUED", party: "Supplier" },
    ],
    receipts: [
      { id: "r1", doc_no: "RV-1", cheque_no: "123", pdc_status: "BOUNCED", amount: 105, party: "Cust", links: 1, legacy_paid: 0 },
      { id: "r2", doc_no: "RV-2", cheque_no: "124", pdc_status: "BOUNCED", amount: 105, party: "Cust", links: 0, legacy_paid: 0 },
      { id: "r3", doc_no: "RV-3", cheque_no: "125", pdc_status: "CANCELLED", amount: 50, party: "Cust", links: 0, legacy_paid: 50 },
    ],
    payments: [],
  });
  assert.deepEqual(result.bills.map((b) => [b.no, b.stored, b.expected]), [["S-1", 20, 0]]);
  assert.deepEqual(result.cheques.map((c) => c.docNo), ["RV-1", "RV-3"]);
  assert.match(subledgerCsv(result), /"bill balance","S-1"/);
  const server = read("src/lib/server/subledger-check.ts");
  assert.doesNotMatch(server, /\b(insert into|update |delete from|alter table)\b/i);
  assert.match(server, /adminToolsRole\(staff\.role\)/);
});

test("child windows watch the open company and close after a switch", () => {
  const shell = read("src/components/app-shell.tsx");
  assert.match(shell, /const child = isChildWindow\(\);\s*let live = true;\s*let seen = "";/);
  assert.match(shell, /if \(child\) \{\s*live = false;\s*try \{\s*window\.close\(\);/);
});

test("the company server serialises operations, refuses open while pending and validates the folder id", () => {
  const books = read("desktop/books-server.mjs");
  assert.match(books, /function exclusiveCompanyOp\(run\)/);
  for (const name of ["openCompanyNow", "createCompanyNow", "confirmCompanyNow", "abortCompanyNow"]) assert.match(books, new RegExp(`exclusiveCompanyOp\\(\\(\\) => ${name}\\(`));
  assert.match(books, /A new company is being set up\. Finish or cancel it before opening another company\./);
  assert.match(books, /if \(safeCompanyFolderId\(pending\.id\)\) \{\s*fs\.rmSync/);
  assert.match(books, /companyCountry\(await settingsCountryCode\(\)\)/);
});

/** In-memory books with an expense item, enough for the real purchase posting code. */
function purchaseBooks() {
  const codes = [AC.AP, AC.VAT_INPUT, AC.INVENTORY, "10010"];
  const accounts = codes.map((code) => ({ id: `a${code}`, code, name: `Account ${code}` }));
  const lines: Array<{ code: string; debit: number; credit: number }> = [];
  const settings = [{ id: "company", next_voucher_no: 1 }];
  const sql = {
    async query(text: string, params: unknown[] = []) {
      const q = text.replace(/\s+/g, " ").trim().toLowerCase();
      if (/^(savepoint|release|begin|commit|rollback)/.test(q)) return [];
      if (q.startsWith("select id, code, name from accounts")) return accounts.filter((row) => row.code === String(params[0]));
      if (q.startsWith("select next_voucher_no")) return settings;
      if (q.startsWith("update ") && q.includes("next_voucher_no")) return [];
      if (q.startsWith("select expense_account, is_service, item_kind from items")) return [{ expense_account: "10010", is_service: false, item_kind: "EXPENSE" }];
      if (q.startsWith("insert into voucher_lines")) lines.push({ code: String(params[3]), debit: Number(params[5]), credit: Number(params[6]) });
      return [];
    },
  };
  return { sql: sql as unknown as import("./db.ts").Sql, lines };
}

test("a stock bill made only of expense items with a header discount still posts and balances", async () => {
  const { sql, lines } = purchaseBooks();
  await postPurchaseJournal(sql, {
    id: "p1", purchaseNo: "P-1", purchaseDate: "2026-10-12", subtotal: 100, discount: 10, vatAmount: 4.5, totalAmount: 94.5,
    paymentMethod: "CREDIT", vatKind: "STANDARD", chargeType: "STOCK", items: [{ itemId: "e1", amount: 100 }],
  });
  const dr = money(lines.reduce((s, l) => s + l.debit, 0));
  const cr = money(lines.reduce((s, l) => s + l.credit, 0));
  assert.equal(dr, cr);
  assert.equal(lines.find((l) => l.code === "10010")?.debit, 90, "the discount comes off the expense line");
  assert.equal(lines.some((l) => l.code === AC.INVENTORY && l.debit > 0), false);
});

test("a stock bill with stock and expense lines still takes the discount into stock (unchanged)", async () => {
  const { sql, lines } = purchaseBooks();
  await postPurchaseJournal(sql, {
    id: "p2", purchaseNo: "P-2", purchaseDate: "2026-10-12", subtotal: 150, discount: 10, vatAmount: 7, totalAmount: 147,
    paymentMethod: "CREDIT", vatKind: "STANDARD", chargeType: "STOCK", items: [{ itemId: "e1", amount: 100 }, { itemId: "", amount: 50 }],
  });
  assert.equal(lines.find((l) => l.code === "10010")?.debit, 100);
  assert.equal(lines.find((l) => l.code === AC.INVENTORY)?.debit, 40);
});
