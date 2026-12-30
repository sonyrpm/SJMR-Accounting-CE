import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  belowPaidError,
  belowPaidPolicy,
  invoiceCustomerEffect,
  invoiceExcessCredit,
  storedCustomerEffect,
} from "./invoice-below-paid.ts";

/** Same steps as saveInvoice on an unpaid-terms invoice: take off the stored effect, add the new one. */
function editInvoice(customer: number, row: { total: number; paid: number; credited: number; balance: number; excess: number | null }, nextTotal: number) {
  const after = customer - storedCustomerEffect(row.balance, row.excess) + invoiceCustomerEffect(nextTotal, row.paid, row.credited);
  const balance = Math.max(0, nextTotal - row.paid - row.credited);
  return { customer: after, row: { ...row, total: nextTotal, balance, excess: invoiceExcessCredit(nextTotal, row.paid, row.credited) } };
}

test("policy reads BLOCK by default and CREDIT only when chosen", () => {
  assert.equal(belowPaidPolicy(""), "BLOCK");
  assert.equal(belowPaidPolicy(null), "BLOCK");
  assert.equal(belowPaidPolicy("credit"), "CREDIT");
  assert.equal(belowPaidPolicy("other"), "BLOCK");
});

test("(a) Block: an edit below the amount received is refused; at or above is allowed", () => {
  assert.match(belowPaidError("BLOCK", 700, 800, 0), /already has 800\.00 received or credited/);
  assert.match(belowPaidError("BLOCK", 900, 800, 150), /950\.00/);
  assert.equal(belowPaidError("BLOCK", 800, 800, 0), "");
  assert.equal(belowPaidError("BLOCK", 799.996, 800, 0), "");
  assert.equal(belowPaidError("BLOCK", 1200, 800, 0), "");
  assert.equal(belowPaidError("CREDIT", 700, 800, 0), "");
});

test("(b) Credit: 1000 invoice, 800 received, edited to 700 leaves customer credit 100", () => {
  // Invoice 1000 saved: customer +1000. Receipt 800: customer -800.
  let customer = 1000 - 800;
  let row = { total: 1000, paid: 800, credited: 0, balance: 200, excess: 0 as number | null };
  ({ customer, row } = editInvoice(customer, row, 700));
  assert.equal(customer, -100);
  assert.equal(row.balance, 0);
  assert.equal(row.excess, 100);
  // Edit back up to 1000: customer owes 200 again.
  ({ customer, row } = editInvoice(customer, row, 1000));
  assert.equal(customer, 200);
  assert.equal(row.excess, 0);
  // Edit to the same 700 twice: no drift.
  ({ customer, row } = editInvoice(customer, row, 700));
  ({ customer } = editInvoice(customer, row, 700));
  assert.equal(customer, -100);
});

test("(b) Credit: receipt deleted after the edit keeps the customer balance right", () => {
  let customer = 1000 - 800;
  let row = { total: 1000, paid: 800, credited: 0, balance: 200, excess: 0 as number | null };
  ({ customer, row } = editInvoice(customer, row, 700));
  // deleteReceipt: customer +800; settleInvoicePaid(-800) recomputes balance and excess.
  customer += 800;
  row = { ...row, paid: 0, balance: 700, excess: invoiceExcessCredit(700, 0, 0) };
  assert.equal(customer, 700);
  ({ customer } = editInvoice(customer, row, 750));
  assert.equal(customer, 750);
});

test("older invoices without excess_credit keep today's balance rule", () => {
  assert.equal(storedCustomerEffect(200, null), 200);
  assert.equal(storedCustomerEffect(200, undefined), 200);
  assert.equal(storedCustomerEffect(0, 100), -100);
  assert.equal(invoiceCustomerEffect(700, 800, 0), -100);
  assert.equal(invoiceCustomerEffect(1000, 800, 0), 200);
});

test("saveInvoice, deleteInvoice and the settle helpers use the shared rule", () => {
  const sales = readFileSync(new URL("./server/sales.ts", import.meta.url), "utf8");
  assert.match(sales, /belowPaidError\(belowPolicy, totalAmount, paid, credited\)/);
  assert.equal((sales.match(/storedCustomerEffect\(existing\[0\]\.balance, existing\[0\]\.excess_credit\)/g) || []).length, 2);
  assert.match(sales, /invoiceCustomerEffect\(totalAmount, paid, credited\)/);
  assert.equal((sales.match(/await keepExcessCredit\(/g) || []).length, 2);
  assert.doesNotMatch(sales, /update customers set balance = balance \+ \$1 where id = \$2", \[balance, customerId\]/);
});
