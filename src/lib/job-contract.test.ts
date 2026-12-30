import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  allocateInvoiceDiscount,
  contractPositionFromSources,
  creditNoteNet,
  summarizeJobLines,
} from "./job-engine.ts";
import { periodStatement } from "./party-statement.ts";
import { statementDocumentHtml } from "./statement-layout.ts";

const lines = (amounts: number[], id = "j") =>
  amounts.map((amount) => ({
    id,
    status: "ISSUED",
    subtotal: amount,
    discount: 0,
    lines: [{ jobId: id, amount }],
  }));

const example = contractPositionFromSources({
  revised: 150000,
  billingMethod: "both",
  jobId: "j",
  invoices: [
    { id: "a", status: "ISSUED", subtotal: 50000, discount: 0, lines: [{ jobId: "j", amount: 50000 }] },
    { id: "b", status: "PAID", subtotal: 15000, discount: 0, lines: [{ jobId: "j", amount: 15000 }] },
    { id: "c", status: "ISSUED", subtotal: 40000, discount: 0, lines: [{ jobId: "j", amount: 40000 }] },
    { id: "d", status: "PARTIALLY_PAID", subtotal: 37500, discount: 0, lines: [{ jobId: "j", amount: 37500 }] },
  ],
  percentages: [],
  credits: [],
});
assert.equal(example.billed, 142500);
assert.equal(example.percent, 95);
assert.equal(example.unbilled, 7500);
assert.equal(example.overbilled, 0);

const result = summarizeJobLines([
  { jobId: "j", accountCode: "10000", accountType: "REVENUE", credit: 142500, sourceType: "Invoice" },
  { jobId: "j", accountCode: "11019", accountType: "EXPENSE", debit: 35000, sourceType: "Journal" },
]);
assert.equal(result.revenue, 142500);
assert.equal(result.expense, 35000);
assert.equal(result.result, 107500);

const once = contractPositionFromSources({
  revised: 150000,
  billingMethod: "both",
  jobId: "j",
  invoices: lines([50000]).map((row, index) => ({ ...row, id: index === 0 ? "pct" : row.id })),
  percentages: [{ invoiceId: "pct", amount: 50000 }],
  credits: [],
});
assert.equal(once.billed, 50000);
assert.equal(once.directBilled, 0);
assert.equal(once.percentageBilled, 50000);
assert.deepEqual(once.mismatched, []);

const mismatch = contractPositionFromSources({
  revised: 100000,
  billingMethod: "both",
  jobId: "j",
  invoices: [{ id: "m", status: "ISSUED", subtotal: 50000, discount: 0, lines: [{ jobId: "j", amount: 50000 }] }],
  percentages: [{ invoiceId: "m", amount: 40000 }],
  credits: [],
});
assert.equal(mismatch.billed, 40000);
assert.deepEqual(mismatch.mismatched, ["m"]);

const credited = contractPositionFromSources({
  revised: 100000,
  billingMethod: "both",
  jobId: "j",
  invoices: [{ id: "p", status: "ISSUED", subtotal: 50000, discount: 0, lines: [{ jobId: "j", amount: 50000 }] }],
  percentages: [
    { invoiceId: "p", amount: 50000 },
    { invoiceId: "p", creditNoteId: "cn1", amount: -10000 },
  ],
  credits: [{ id: "cn1", invoiceId: "p", net: 10000 }],
});
assert.equal(credited.billed, 40000);
assert.equal(credited.credits, 10000);

const directCredit = contractPositionFromSources({
  revised: 100000,
  billingMethod: "item",
  jobId: "j",
  invoices: [{ id: "d", status: "ISSUED", subtotal: 20000, discount: 0, lines: [{ jobId: "j", amount: 20000 }] }],
  percentages: [],
  credits: [{ id: "cn2", invoiceId: "d", net: creditNoteNet(5250, 250) }],
});
assert.equal(directCredit.billed, 15000);

const unresolved = contractPositionFromSources({
  revised: 100000,
  billingMethod: "percentage",
  jobId: "j",
  invoices: [{ id: "u", status: "ISSUED", subtotal: 25000, discount: 0, lines: [{ jobId: "j", amount: 25000 }] }],
  percentages: [],
  credits: [],
});
assert.equal(unresolved.billed, 0);
assert.deepEqual(unresolved.unresolvedInvoiceIds, ["u"]);

const zero = contractPositionFromSources({
  revised: 0,
  billingMethod: "both",
  jobId: "j",
  invoices: lines([1000]),
  percentages: [],
  credits: [],
});
assert.equal(zero.percent, null);
assert.equal(zero.billed, 1000);
assert.equal(zero.unbilled, -1000);
assert.equal(zero.overbilled, 1000);
assert.equal(Number.isFinite(zero.unbilled), true);

const over = contractPositionFromSources({
  revised: 100000,
  billingMethod: "both",
  jobId: "j",
  invoices: [{ id: "o", status: "ISSUED", subtotal: 120000, discount: 0, lines: [{ jobId: "j", amount: 120000 }] }],
  percentages: [],
  credits: [],
});
assert.equal(over.billed, 120000);
assert.equal(over.percent, 120);
assert.equal(over.unbilled, -20000);
assert.equal(over.overbilled, 20000);

const excluded = contractPositionFromSources({
  revised: 150000,
  billingMethod: "both",
  jobId: "j",
  invoices: [{ id: "new", status: "ISSUED", subtotal: 37500, discount: 0, lines: [{ jobId: "j", amount: 37500 }] }],
  percentages: [],
  credits: [],
  excludeInvoiceId: "new",
});
assert.equal(excluded.billed, 0);

const shares = allocateInvoiceDiscount(
  [
    { jobId: "a", amount: 60000 },
    { jobId: "b", amount: 40000 },
  ],
  10000,
);
assert.equal(shares[0].amount, 54000);
assert.equal(shares[1].amount, 36000);

const split = contractPositionFromSources({
  revised: 200000,
  billingMethod: "both",
  jobId: "a",
  invoices: [{
    id: "mix",
    status: "ISSUED",
    subtotal: 100000,
    discount: 10000,
    lines: [
      { jobId: "a", amount: 60000 },
      { jobId: "b", amount: 40000 },
    ],
  }],
  percentages: [],
  credits: [],
});
assert.equal(split.billed, 54000);

const dead = contractPositionFromSources({
  revised: 100000,
  billingMethod: "both",
  jobId: "j",
  invoices: [{ id: "x", status: "CANCELLED", subtotal: 50000, discount: 0, lines: [{ jobId: "j", amount: 50000 }] }],
  percentages: [],
  credits: [],
});
assert.equal(dead.billed, 0);

const statement = periodStatement(
  [
    { date: "2026-01-02", no: "INV-1", debit: 5512.5, credit: 0 },
    { date: "2026-01-03", no: "INV-2", debit: 5512.5, credit: 0 },
    { date: "2026-01-04", no: "RCT-1", debit: 0, credit: 4000 },
  ],
  "2026-01-01",
  "2026-01-31",
);
assert.equal(statement.opening, 0);
assert.equal(statement.lines.length, 3);
assert.equal(statement.lines[0].debit, 5512.5);
assert.equal(statement.lines[1].debit, 5512.5);
assert.equal(statement.lines[2].credit, 4000);
assert.equal(statement.closing, 7025);

const html = statementDocumentHtml({
  title: "Customer Statement",
  company: { company_name: "Acme <script>", currency: "AED" },
  party: { code: "C1", name: "North & Co" },
  from: "2026-01-01",
  to: "2026-01-31",
  opening: statement.opening,
  closing: statement.closing,
  lines: statement.lines.map((line, index) => ({
    date: line.date,
    kind: index === 2 ? "Receipt" : "Invoice",
    no: line.no,
    debit: line.debit,
    credit: line.credit,
    balance: line.balance,
  })),
});
assert.equal(html.includes("<script>"), false);
assert.equal(html.includes("&" + "lt;script" + "&" + "gt;"), true);
assert.equal(html.includes("7,025.00"), true);
assert.equal(html.includes("5,512.50"), true);
assert.equal(html.includes("4,000.00"), true);

const printSrc = readFileSync(new URL("./report-export.ts", import.meta.url), "utf8");
const printFn = printSrc.slice(printSrc.indexOf("export function printHtml"), printSrc.indexOf("export function moneyTxt"));
assert.equal(printFn.includes("window.print"), false);
assert.equal((printFn.match(/\.print\(/g) || []).length, 0);
assert.match(printFn, /REPORT_PREVIEW_EVENT/);
assert.equal((printFn.match(/setTimeout\(\s*run/g) || []).length, 0);
