import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import {
  allocateNoteShares,
  assertBillingRoom,
  billingAmount,
  changedJobIds,
  classifyJobLine,
  closedJobDrift,
  invoiceJobCustomerError,
  invoiceJobOptions,
  invoiceJobsAfterCustomerChange,
  jobDeleteRefusal,
  jobRemovalPlan,
  nextJobNo,
  preserveFrozenJobs,
  revisedContract,
  staleJobBillingReason,
  summarizeJobLines,
} from "./job-engine.ts";

assert.equal(billingAmount(500000, 20, 10), 100000);
assert.equal(billingAmount(500000, 30, 10), 150000);
assert.equal(revisedContract(500000, 50000), 550000);
assert.equal(nextJobNo("JOB-", ["JOB-0001", "JOB-0009", "VA001"]), "JOB-0010");

assert.doesNotThrow(() => assertBillingRoom(50, 30, 100));
assert.throws(() => assertBillingRoom(50, 60, 100), /Only 50%/);

const totals = summarizeJobLines([
  { jobId: "j1", accountCode: "10000", accountType: "REVENUE", credit: 100000, sourceType: "Invoice" },
  { jobId: "j1", accountCode: "2000", accountType: "ASSET", debit: 105000, sourceType: "Invoice" },
  { jobId: "j1", accountCode: "6014", accountType: "LIABILITY", credit: 5000, sourceType: "Invoice" },
  { jobId: "j1", accountCode: "12000", accountType: "EXPENSE", debit: 40000, sourceType: "Invoice" },
  { jobId: "", accountCode: "3000", accountType: "ASSET", credit: 40000, sourceType: "Invoice" },
  { jobId: "j1", accountCode: "11019", accountType: "EXPENSE", debit: 5000, sourceType: "Manual" },
  { jobId: "j1", accountCode: "1002", accountType: "ASSET", credit: 5000, sourceType: "Manual" },
  { jobId: "j1", accountCode: "10000", accountType: "REVENUE", debit: 10000, sourceType: "CreditNote" },
  { jobId: "j1", accountCode: "1001", accountType: "ASSET", debit: 100000, sourceType: "Receipt" },
  { jobId: "j1", accountCode: "2000", accountType: "ASSET", credit: 100000, sourceType: "Receipt" },
  { jobId: "j1", accountCode: "3000", accountType: "ASSET", debit: 10000, sourceType: "Purchase" },
]);
assert.equal(classifyJobLine({ jobId: "j1", accountCode: "2000", accountType: "ASSET", debit: 1 }), "ignore");
assert.equal(totals.revenue, 90000);
assert.equal(totals.expense, 45000);
assert.equal(totals.material, 10000);
assert.equal(totals.result, 45000);

const stored = [
  { id: "a", description: "Pump", quantity: 1, unitPrice: 100, amount: 100, jobId: "job-a" },
  { id: "b", description: "Valve", quantity: 1, unitPrice: 40, amount: 40, jobId: "job-b" },
];
const reordered = preserveFrozenJobs(stored, [
  { id: "b", description: "Valve", quantity: 1, unitPrice: 40, amount: 40, jobId: "" },
  { id: "a", description: "Pump", quantity: 1, unitPrice: 100, amount: 100, jobId: "" },
]);
assert.equal(reordered[0].jobId, "job-b");
assert.equal(reordered[1].jobId, "job-a");

const ambiguous = preserveFrozenJobs(
  [
    { description: "Same", quantity: 1, unitPrice: 10, amount: 10, jobId: "job-a" },
    { description: "Same", quantity: 1, unitPrice: 10, amount: 10, jobId: "job-b" },
  ],
  [
    { description: "Same", quantity: 1, unitPrice: 10, amount: 10, jobId: "sent" },
    { description: "Same", quantity: 1, unitPrice: 10, amount: 10, jobId: "sent" },
  ],
);
assert.equal(ambiguous[0].jobId, "");
assert.equal(ambiguous[1].jobId, "");

assert.equal(closedJobDrift(stored, [{ id: "a", amount: 90, jobId: "job-a" }], ["job-a"]), "This job is closed. Its allocation cannot change.");
assert.equal(closedJobDrift(stored, stored, ["job-a"]), "");
assert.deepEqual(changedJobIds(stored, stored), []);

const shares = allocateNoteShares(
  [{ jobId: "job-a", amount: 60 }, { jobId: "job-b", amount: 40 }],
  100,
  50,
);
assert.equal(shares[0].net, 60);
assert.equal(shares[1].net, 40);
assert.equal(shares[0].cogs + shares[1].cogs, 50);

const catalog = [
  { id: "ja", jobNo: "JOB-0001", name: "A shop", customerId: "cust-a" },
  { id: "jb", jobNo: "JOB-0002", name: "B shop", customerId: "cust-b" },
];
assert.deepEqual(invoiceJobOptions("", catalog).map((job) => job.id), []);
assert.deepEqual(invoiceJobOptions("cust-a", catalog).map((job) => job.id), ["ja"]);
assert.deepEqual(invoiceJobOptions("cust-a", catalog, ["jb"]).map((job) => job.id), ["ja", "jb"]);

const cleared = invoiceJobsAfterCustomerChange({
  unsaved: true,
  customerId: "cust-b",
  catalogLoaded: true,
  catalog,
  headerJobId: "ja",
  items: [{ description: "Site labour", unitPrice: 25, jobId: "ja" }],
});
assert.equal(cleared.headerJobId, "");
assert.equal(cleared.items[0].jobId, "");
assert.equal(cleared.items[0].description, "Site labour");
assert.equal(cleared.items[0].unitPrice, 25);

const kept = invoiceJobsAfterCustomerChange({
  unsaved: false,
  customerId: "cust-b",
  catalogLoaded: true,
  catalog,
  headerJobId: "ja",
  items: [{ description: "Site labour", unitPrice: 25, jobId: "ja" }],
});
assert.equal(kept.items[0].jobId, "ja");
assert.equal(kept.items[0].description, "Site labour");

assert.match(invoiceJobCustomerError({
  customerId: "cust-b",
  jobIds: ["ja"],
  jobs: catalog,
}), /JOB-0001 A shop belongs to a different customer/);
assert.equal(invoiceJobCustomerError({
  customerId: "cust-a",
  jobIds: ["ja"],
  jobs: catalog,
}), "");
assert.equal(nextJobNo("JOB-", ["JOB-0001", "JOB-0009"]), "JOB-0010");

const none = { invoices: 0, purchases: 0, creditNotes: 0, debitNotes: 0, vouchers: 0, billing: 0, expenses: 0, hours: 0, variations: 0 };
assert.equal(jobDeleteRefusal("JOB-0003", "Empty", none), "");
assert.match(jobDeleteRefusal("JOB-0004", "Live", { ...none, invoices: 1, hours: 2 }), /cannot be deleted/);
assert.match(jobDeleteRefusal("JOB-0004", "Live", { ...none, invoices: 1, hours: 2 }), /Close or cancel/);
assert.match(jobDeleteRefusal("JOB-0004", "Live", { ...none, billing: 1 }), /Accounting history is not deleted/);

assert.equal(staleJobBillingReason({ status: "reversed", invoiceId: "inv", invoiceExists: false }), "not-posted");
assert.equal(staleJobBillingReason({ status: "posted", invoiceId: "inv", invoiceExists: false }), "invoice-gone");
assert.equal(staleJobBillingReason({ status: "posted", invoiceId: "inv", invoiceExists: true }), "");
assert.equal(staleJobBillingReason({ status: "posted", creditNoteId: "cn", creditNoteExists: true, invoiceExists: false }), "");
assert.equal(staleJobBillingReason({ status: "posted", creditNoteId: "cn", creditNoteExists: false }), "credit-note-gone");

const memoPlan = jobRemovalPlan({
  invoices: 0, sharedInvoices: 0, purchases: 0, creditNotes: 0, debitNotes: 0, receipts: 0,
  expenses: 0, otherVouchers: 0, liveBilling: 0, historicalVouchers: 0,
});
assert.equal(memoPlan.outcome, "delete-active");
const historyPlan = jobRemovalPlan({ ...{ invoices: 0, sharedInvoices: 0, purchases: 0, creditNotes: 0, debitNotes: 0, receipts: 0, expenses: 0, otherVouchers: 0, liveBilling: 0 }, historicalVouchers: 2 });
assert.equal(historyPlan.outcome, "archive-with-history");
const blockedPlan = jobRemovalPlan({
  invoices: 1, sharedInvoices: 1, purchases: 0, creditNotes: 0, debitNotes: 0, receipts: 1,
  expenses: 0, otherVouchers: 0, liveBilling: 1, historicalVouchers: 3,
});
assert.equal(blockedPlan.outcome, "blocked");
assert.equal(blockedPlan.blockers.length, 4);
const payPlan = jobRemovalPlan({
  invoices: 0, sharedInvoices: 0, purchases: 1, creditNotes: 0, debitNotes: 0, receipts: 0,
  expenses: 0, otherVouchers: 0, liveBilling: 0, historicalVouchers: 0, supplierPayments: 1,
});
assert.equal(payPlan.outcome, "blocked");
assert.match(payPlan.blockers.join(" "), /supplier payment/);

const form = readFileSync(new URL("../components/invoice-form.tsx", import.meta.url), "utf8");
assert.match(form, /onQueryCommit=\{noTypedLines \? undefined : \(q\) => updateLine\(it\.id, \{ description: q, itemId: null \}\)\}/);
const formCode = ts.createPrinter({ removeComments: true }).printFile(ts.createSourceFile("invoice-form.tsx", form, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
assert.doesNotMatch(formCode, /automatic job item|service line/i);
const sales = readFileSync(new URL("./server/sales.ts", import.meta.url), "utf8");
const guard = sales.indexOf("await assertInvoiceJobCustomers");
const post = sales.indexOf("await postInvoiceJournal");
assert.ok(guard > 0 && post > guard);
assert.match(sales, /customer_id/);
const jobs = readFileSync(new URL("./server/jobs.ts", import.meta.url), "utf8");
assert.match(jobs, /requireModule\(sql, context\.userId, "jobs", "delete"\)/);
assert.match(jobs, /job_retired_nos/);
assert.match(jobs, /action: "DELETE_JOB"/);
assert.match(jobs, /updateJobHours/);
assert.match(jobs, /deleteJobHours/);
assert.match(jobs, /updateJobVariation/);
assert.match(jobs, /deleteJobVariation/);
assert.match(jobs, /previewJobRemoval/);
assert.match(jobs, /deleteJobRelated/);
assert.match(jobs, /Deleted from active Jobs/);
assert.match(jobs, /Archived with accounting history/);
assert.match(jobs, /requireHiSec/);
assert.match(jobs, /Not posted to the ledger/);
assert.doesNotMatch(jobs, /status = 'reversed'/);
assert.match(sales, /archiveJobBillingForCredit/);
assert.match(sales, /coalesce\(credit_note_id, ''\) = ''/);
assert.doesNotMatch(sales, /rollback to savepoint sjmr_job_bill/);
assert.match(sales, /percentage billing that does not match the new net/);
