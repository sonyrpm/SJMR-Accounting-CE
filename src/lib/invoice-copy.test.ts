import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { linesFromInvoiceCopy, meaningfulInvoiceItems } from "./invoice-copy.ts";
import { localTodayISO } from "./utils.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

test("a blank starter line is not meaningful and a typed line is", () => {
  assert.equal(meaningfulInvoiceItems([{ description: "", quantity: 1, unitPrice: 0 }]), false);
  assert.equal(meaningfulInvoiceItems([{ description: "Labour", quantity: 1, unitPrice: 10 }]), true);
  assert.equal(meaningfulInvoiceItems([{ description: "", quantity: 2, unitPrice: 0 }]), true);
});

test("copied lines get new ids and the current header VAT, not a stored total", () => {
  const lines = linesFromInvoiceCopy(
    [{ description: "Door", quantity: 2, unitPrice: 100, taxRateId: "vat5", jobId: "job-1", incomeAccount: "10000" }],
    "vat5",
    0.05,
    [{ id: "vat5", rate: 5 }],
  );
  assert.equal(lines.length, 1);
  assert.notEqual(lines[0].id, "");
  assert.equal(lines[0].quantity, 2);
  assert.equal(lines[0].unitPrice, 100);
  assert.equal(lines[0].amount, 200);
  assert.equal(lines[0].vatAmount, 10);
  assert.equal(lines[0].jobId, "job-1");
  assert.equal(lines[0].taxManual, false);
});

test("local today is the computer calendar date, not a UTC slice", () => {
  assert.equal(localTodayISO(new Date(2026, 8, 30, 0, 30, 0)), "2026-09-30");
  assert.equal(localTodayISO(new Date(2026, 9, 1, 1, 0, 0)), "2026-10-01");
  for (const file of ["src/lib/server/sales.ts", "src/lib/server/quotes.ts", "src/lib/server/purchases.ts"]) {
    assert.equal(read(file).includes("toISOString().slice(0, 10)"), false, file);
  }
});

test("numbering reads the settings row and does not stop at five tries", () => {
  const helpers = read("src/lib/server/helpers.ts");
  assert.match(helpers, /next_employee_no/);
  assert.match(helpers, /next_advance_no/);
  assert.match(helpers, /next_payroll_no/);
  assert.match(helpers, /next_emp_payment_no/);
  assert.match(helpers, /async function readNumberSettings/);
  assert.match(helpers, /Math\.max\(30, opts\.maxAttempts \?\? 30\)/);
  const seq = read("src/lib/doc-sequence.ts");
  assert.match(seq, /kind: "employee"/);
});

test("report fallbacks keep the live voucher predicate", () => {
  const ledger = read("src/lib/server/ledger.ts");
  assert.doesNotMatch(ledger, /where 1=1/);
  assert.match(ledger, /LIVE_REPORT_ERROR/);
  assert.match(ledger, /ensureLiveVoucherColumns/);
  const journal = read("src/lib/journal.ts");
  assert.match(journal, /liveVoucherReady = new WeakMap/);
});

test("stock method and reversal do not guess", () => {
  const stock = read("src/lib/stock.ts");
  assert.match(stock, /export function legacyRefIsAmbiguous/);
  assert.match(stock, /is not recognised/);
  assert.doesNotMatch(stock, /catch[\s\S]{0,180}return "MOVING_AVERAGE"/);
  assert.match(stock, /new WeakMap<object, Promise<void>>/);
  const preview = read("src/lib/server/stock-valuation.ts");
  assert.doesNotMatch(preview, /catch[\s\S]{0,80}return \[\]/);
});
