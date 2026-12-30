import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CREDIT_NOTE_REVENUE_POLICY,
  JOB_REVENUE_NAME,
  PREFERRED_JOB_REVENUE,
  PREFERRED_SERVICE_REVENUE,
  SALES_ACCOUNT,
  allocateCreditByAccount,
  buildSalesJournal,
  groupRevenueCredits,
  journalBalanced,
  pickUnusedRevenueCode,
  suggestLineIncome,
  tradingSalesAccount,
} from "./income-accounts.ts";

assert.equal(pickUnusedRevenueCode(["10000", "10001", "10002", "10003", "10004", "10005"], PREFERRED_JOB_REVENUE), "10006");
assert.equal(pickUnusedRevenueCode(["10006"], PREFERRED_JOB_REVENUE), "10007");
assert.equal(pickUnusedRevenueCode(["10006", "10007"], PREFERRED_SERVICE_REVENUE), "10008");

const jobDefault = PREFERRED_JOB_REVENUE;
const plain = suggestLineIncome({ jobDefault });
assert.equal(plain.code, SALES_ACCOUNT);
assert.equal(plain.source, "sales");

const removed = suggestLineIncome({ jobId: "", jobDefault, explicit: false });
assert.equal(removed.code, SALES_ACCOUNT);
const keptOverride = suggestLineIncome({ jobId: "", explicit: true, explicitCode: "10002" });
assert.equal(keptOverride.code, "10002");
assert.equal(keptOverride.source, "explicit");

const jobLine = suggestLineIncome({ jobId: "job-a", jobAccount: PREFERRED_JOB_REVENUE, jobDefault: SALES_ACCOUNT });
assert.equal(jobLine.code, PREFERRED_JOB_REVENUE);
assert.equal(jobLine.source, "job");

const jobFallback = suggestLineIncome({ jobId: "job-a", jobAccount: "", jobDefault });
assert.equal(jobFallback.code, jobDefault);
assert.equal(jobFallback.source, "job_default");

const bill = buildSalesJournal({
  lines: [{ account: PREFERRED_JOB_REVENUE, jobId: "job-a", amount: 100000 }],
  discount: 0,
  vat: 5000,
});
assert.equal(journalBalanced(bill), true);
assert.equal(bill.find((row) => row.code === PREFERRED_JOB_REVENUE)?.credit, 100000);
assert.equal(bill.find((row) => row.code === "2000")?.debit, 105000);

const mixed = buildSalesJournal({
  lines: [
    { account: PREFERRED_JOB_REVENUE, jobId: "job-a", amount: 100 },
    { account: SALES_ACCOUNT, jobId: "", amount: 50 },
  ],
  discount: 10,
  vat: 7,
});
assert.equal(journalBalanced(mixed), true);
const jobCredit = mixed.find((row) => row.code === PREFERRED_JOB_REVENUE);
const salesCredit = mixed.find((row) => row.code === SALES_ACCOUNT);
assert.equal((jobCredit?.credit || 0) + (salesCredit?.credit || 0), 140);
assert.equal(mixed.find((row) => row.code === "6014")?.credit, 7);
assert.equal(mixed.find((row) => row.code === "2000")?.debit, 147);
assert.equal(jobCredit?.jobId, "job-a");

const typed = buildSalesJournal({
  lines: [{ account: SALES_ACCOUNT, jobId: "", amount: 200 }],
  discount: 0,
  vat: 10,
  cogs: [],
});
assert.equal(typed.some((row) => row.code === "12000"), false);
assert.equal(typed.some((row) => row.code === "3000"), false);

const credit = allocateCreditByAccount(
  [
    { account: PREFERRED_JOB_REVENUE, jobId: "job-a", amount: 100 },
    { account: SALES_ACCOUNT, jobId: "", amount: 50 },
  ],
  30,
);
assert.equal(credit.reduce((sum, row) => sum + row.amount, 0), 30);
assert.equal(credit.find((row) => row.account === PREFERRED_JOB_REVENUE)?.amount, 20);
assert.equal(credit.find((row) => row.account === SALES_ACCOUNT)?.amount, 10);
assert.match(CREDIT_NOTE_REVENUE_POLICY, /Sales Returns 10001/);

assert.equal(tradingSalesAccount({ code: PREFERRED_JOB_REVENUE, name: JOB_REVENUE_NAME, type: "REVENUE", pnlGroup: "operating_revenue" }), true);
assert.equal(tradingSalesAccount({ code: PREFERRED_SERVICE_REVENUE, name: "Service Revenue", type: "REVENUE" }), true);
assert.equal(tradingSalesAccount({ code: "10002", name: "Income", type: "REVENUE", pnlGroup: "other_income" }), false);
assert.equal(tradingSalesAccount({ code: "10001", name: "Sales Returns", type: "REVENUE", pnlGroup: "contra_revenue" }), true);

const same = groupRevenueCredits([{ account: SALES_ACCOUNT, jobId: "job-a", amount: 80 }], 0);
assert.equal(same[0].amount, 80);

const sales = readFileSync(new URL("./server/sales.ts", import.meta.url), "utf8");
assert.match(sales, /resolveSavedLineIncome/);
assert.ok(sales.indexOf("resolveSavedLineIncome") < sales.indexOf("await postInvoiceJournal"));
assert.match(sales, /revenueLines/);
assert.match(readFileSync(new URL("./journal.ts", import.meta.url), "utf8"), /revenueLines/);
assert.match(readFileSync(new URL("./job-settings.ts", import.meta.url), "utf8"), /incomeAccount/);
