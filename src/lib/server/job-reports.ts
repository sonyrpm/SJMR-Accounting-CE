import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import type { Sql } from "@/lib/db";
import { money } from "@/lib/money";
import { requireModule } from "@/lib/staff";
import { allocateInvoiceDiscount, classifyJobLine, directContractRole, summarizeJobLines, type JobCostBucket, type JobJournalLine } from "@/lib/job-engine";
import { getSettings } from "./helpers";
import { assertJobWork } from "@/lib/server/jobs";
import { loadJobContractPositions, type LoadedContract } from "@/lib/server/job-contract";
import type { ReportColumn, ReportRow, ReportSection, StatementCompany } from "@/lib/statement-layout";

const COMPANY = "company";

const REPORTS = new Set([
  "job-summary",
  "job-ledger",
  "job-profit",
  "job-billing",
  "job-invoices",
  "job-cost",
  "job-wip",
  "job-hours",
  "job-exceptions",
]);

type JobRow = {
  id: string;
  jobNo: string;
  name: string;
  customerId: string;
  customerName: string;
  customerCode: string;
  status: string;
  billingMethod: string;
};

type JournalRow = {
  jobId: string;
  date: string;
  ref: string;
  sourceType: string;
  sourceId: string;
  voucherId: string;
  entryNo: number;
  lineId: string;
  account: string;
  accountName: string;
  accountType: string;
  debit: number;
  credit: number;
  narration: string;
};

export type JobReportPayload = {
  report: string;
  title: string;
  basis: string;
  landscape: boolean;
  from: string;
  to: string;
  currency: string;
  filters: string;
  company: StatementCompany;
  columns: ReportColumn[];
  rows: ReportRow[];
  totals: ReportRow | null;
  notes: string[];
  sections: ReportSection[];
  catalogJobs: Array<{ id: string; jobNo: string; name: string; customerId: string; customerName: string; status: string }>;
};

function bucketOf(row: JournalRow): JobCostBucket {
  return classifyJobLine({
    jobId: row.jobId,
    accountCode: row.account,
    accountType: row.accountType,
    accountRole: row.account === "3000" ? "INVENTORY" : row.account === "4000" ? "FIXED_ASSET" : "",
    debit: row.debit,
    credit: row.credit,
    sourceType: row.sourceType,
  });
}

function bucketLabel(bucket: JobCostBucket): string {
  if (bucket === "revenue") return "Revenue";
  if (bucket === "expense") return "Cost";
  if (bucket === "material") return "Material / WIP";
  return "Not counted";
}

function pctText(value: number | null): string {
  return value == null ? "N/A" : value.toFixed(2);
}

function inList(start: number, values: string[]) {
  return values.map((_, index) => `$${start + index}`).join(",");
}

export const jobWorkReport = createServerFn({ method: "GET", name: "job-reports.jobWorkReport" })
  .middleware([authMiddleware])
  .validator((d: { report?: string; from?: string; to?: string; jobId?: string; customerId?: string; status?: string; lifetime?: boolean }) => ({
    report: String(d?.report || "job-summary"),
    from: String(d?.from || "").slice(0, 10),
    to: String(d?.to || "").slice(0, 10),
    jobId: String(d?.jobId || ""),
    customerId: String(d?.customerId || ""),
    status: String(d?.status || ""),
    lifetime: d?.lifetime === true,
  }))
  .handler(async ({ data, context }): Promise<JobReportPayload> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    await assertJobWork(sql);
    if (!REPORTS.has(data.report)) throw new Error("That job report is not available");
    const settings = await getSettings(sql);
    const company: StatementCompany = {
      company_name: settings.company_name,
      address: settings.address,
      phone: settings.phone,
      email: settings.email,
      vat_trn: settings.vat_trn,
      logo_url: settings.logo_url,
      currency: settings.currency || "AED",
    };
    const catalog = await listReportJobs(sql);
    const jobs = catalog.filter((job) => {
      if (data.jobId && job.id !== data.jobId) return false;
      if (data.customerId && job.customerId !== data.customerId) return false;
      if (data.status && job.status !== data.status) return false;
      return true;
    });
    const ids = jobs.map((job) => job.id);
    const asOf = data.to;
    const positions = await loadJobContractPositions(sql, ids, asOf);
    const journals = await readJournals(sql, ids, data.to);
    const filters = describeFilters(data, jobs);
    const base = {
      report: data.report,
      from: data.from,
      to: data.to,
      currency: company.currency || "AED",
      filters,
      company,
      catalogJobs: catalog.map((job) => ({
        id: job.id,
        jobNo: job.jobNo,
        name: job.name,
        customerId: job.customerId,
        customerName: job.customerName,
        status: job.status,
      })),
      sections: [] as ReportSection[],
      notes: [] as string[],
      totals: null as ReportRow | null,
    };
    if (data.report === "job-summary") return { ...base, ...summaryReport(jobs, positions, journals, data) };
    if (data.report === "job-ledger") return { ...base, ...ledgerReport(jobs, journals, data) };
    if (data.report === "job-profit") return { ...base, ...profitReport(jobs, journals, data) };
    if (data.report === "job-billing") return { ...base, ...billingReport(jobs, positions, data) };
    if (data.report === "job-invoices") return { ...base, ...(await invoiceReport(sql, jobs, positions, data)) };
    if (data.report === "job-cost") return { ...base, ...costReport(jobs, journals, data) };
    if (data.report === "job-wip") return { ...base, ...wipReport(jobs, journals, data) };
    if (data.report === "job-hours") return { ...base, ...(await hoursReport(sql, jobs, journals, data)) };
    return { ...base, ...(await exceptionReport(sql, jobs, positions, journals, data)) };
  });

function describeFilters(
  data: { from: string; to: string; lifetime: boolean; status: string },
  jobs: JobRow[],
): string {
  const bits = [
    data.from ? `From ${data.from}` : "From the start of the books",
    data.to ? `to ${data.to}` : "through today",
    data.status ? `Status ${data.status}` : "All statuses in the filter",
    `${jobs.length} job${jobs.length === 1 ? "" : "s"}`,
    data.lifetime ? "Lifetime movement is included where the report says so" : "",
  ];
  return bits.filter(Boolean).join(" · ");
}

function summaryReport(
  jobs: JobRow[],
  positions: Map<string, LoadedContract>,
  journals: JournalRow[],
  data: { from: string; to: string; lifetime: boolean },
): Pick<JobReportPayload, "title" | "basis" | "landscape" | "columns" | "rows" | "totals" | "notes"> {
  const columns: ReportColumn[] = [
    { key: "job", label: "Job" },
    { key: "customer", label: "Customer" },
    { key: "status", label: "Status" },
    { key: "revised", label: "Revised contract", numeric: true },
    { key: "billed", label: "Billed", numeric: true },
    { key: "percent", label: "Billed %" },
    { key: "unbilled", label: "Unbilled", numeric: true },
    { key: "over", label: "Overbilled", numeric: true },
    { key: "revenue", label: "Period revenue", numeric: true },
    { key: "cost", label: "Period cost", numeric: true },
    { key: "result", label: "Period result", numeric: true },
    { key: "wip", label: "WIP as of To", numeric: true },
  ];
  if (data.lifetime) {
    columns.push(
      { key: "lifeRevenue", label: "Lifetime revenue", numeric: true },
      { key: "lifeCost", label: "Lifetime cost", numeric: true },
      { key: "lifeResult", label: "Lifetime result", numeric: true },
    );
  }
  const rows: ReportRow[] = jobs.map((job) => {
    const position = positions.get(job.id);
    const period = summarizeJobLines(toEngine(journals.filter((line) => line.jobId === job.id && inPeriod(line.date, data.from, data.to))));
    const life = summarizeJobLines(toEngine(journals.filter((line) => line.jobId === job.id)));
    return {
      jobId: job.id,
      job: `${job.jobNo} ${job.name}`.trim(),
      customer: job.customerName,
      status: job.status,
      revised: position?.revised || 0,
      billed: position?.billed || 0,
      percent: pctText(position?.percent ?? null),
      unbilled: position?.unbilled || 0,
      over: position?.overbilled || 0,
      revenue: period.revenue,
      cost: period.expense,
      result: period.result,
      wip: life.material,
      lifeRevenue: life.revenue,
      lifeCost: life.expense,
      lifeResult: life.result,
    };
  });
  return {
    title: "Job Summary & Status",
    basis: "Contract billing and WIP are as of the To date. Revenue, cost and result are movement in the selected period.",
    landscape: true,
    columns,
    rows,
    totals: sumRow(rows, ["revised", "billed", "unbilled", "over", "revenue", "cost", "result", "wip", "lifeRevenue", "lifeCost", "lifeResult"], "job"),
    notes: ["Billed % is blank in the total because percentages are not added together. N/A means the revised contract is zero."],
  };
}

function ledgerReport(
  jobs: JobRow[],
  journals: JournalRow[],
  data: { from: string; to: string; lifetime: boolean },
): Pick<JobReportPayload, "title" | "basis" | "landscape" | "columns" | "rows" | "totals" | "notes" | "sections"> {
  const from = data.lifetime ? "" : data.from;
  const names = new Map(jobs.map((job) => [job.id, `${job.jobNo} ${job.name}`.trim()]));
  const ordered = [...journals].sort((a, b) => a.date.localeCompare(b.date) || a.entryNo - b.entryNo || a.lineId.localeCompare(b.lineId));
  const openingLines = ordered.filter((line) => from && line.date < from);
  const body = ordered.filter((line) => inPeriod(line.date, from, data.to));
  const opening = summarizeJobLines(toEngine(openingLines));
  const running: Record<string, number> = {};
  const seed = (jobId: string, bucket: string, value: number) => {
    running[`${jobId}:${bucket}`] = value;
  };
  for (const line of openingLines) {
    const bucket = bucketOf(line);
    if (bucket === "ignore") continue;
    const key = `${line.jobId}:${bucket}`;
    const move = bucket === "revenue" ? money(line.credit - line.debit) : money(line.debit - line.credit);
    seed(line.jobId, bucket, money((running[key] || 0) + move));
  }
  const rows: ReportRow[] = body.map((line) => {
    const bucket = bucketOf(line);
    let balance: number | null = null;
    if (bucket !== "ignore") {
      const key = `${line.jobId}:${bucket}`;
      const move = bucket === "revenue" ? money(line.credit - line.debit) : money(line.debit - line.credit);
      running[key] = money((running[key] || 0) + move);
      balance = running[key];
    }
    return {
      jobId: line.jobId,
      voucherId: line.voucherId,
      sourceType: line.sourceType,
      sourceId: line.sourceId,
      date: line.date,
      job: names.get(line.jobId) || line.jobId,
      type: line.sourceType || "Journal",
      no: line.ref,
      account: `${line.account} ${line.accountName}`.trim(),
      narration: line.narration,
      debit: line.debit,
      credit: line.credit,
      counts: bucketLabel(bucket),
      balance,
    };
  });
  const period = summarizeJobLines(toEngine(body));
  return {
    title: "Detailed Job Ledger",
    basis: data.lifetime
      ? "Lifetime posted lines through the To date. Bucket balance is that bucket only, not an amount due and not profit."
      : "Posted lines in the selected period. Opening is the bucket position before From. A job tag is not a balanced journal.",
    landscape: true,
    columns: [
      { key: "date", label: "Date" },
      { key: "job", label: "Job" },
      { key: "type", label: "Type" },
      { key: "no", label: "Document No." },
      { key: "account", label: "Account" },
      { key: "narration", label: "Narration" },
      { key: "debit", label: "Debit", numeric: true },
      { key: "credit", label: "Credit", numeric: true },
      { key: "counts", label: "Counts as" },
      { key: "balance", label: "Bucket balance", numeric: true },
    ],
    rows,
    totals: {
      date: "",
      job: "",
      type: "",
      no: "",
      account: "",
      narration: "Period movement",
      debit: money(body.reduce((sum, line) => sum + line.debit, 0)),
      credit: money(body.reduce((sum, line) => sum + line.credit, 0)),
      counts: "",
      balance: null,
    },
    notes: [
      "Debit and credit of tagged lines are not required to match. Cash, bank, tax and party lines often have no job tag.",
      `Opening before the period — revenue ${opening.revenue.toFixed(2)}, cost ${opening.expense.toFixed(2)}, material ${opening.material.toFixed(2)}.`,
      `Period result ${period.result.toFixed(2)} is period revenue ${period.revenue.toFixed(2)} less period cost ${period.expense.toFixed(2)}. Material is not in that result.`,
    ],
    sections: [],
  };
}

function profitReport(
  jobs: JobRow[],
  journals: JournalRow[],
  data: { from: string; to: string; lifetime: boolean },
): Pick<JobReportPayload, "title" | "basis" | "landscape" | "columns" | "rows" | "totals" | "notes" | "sections"> {
  const rows: ReportRow[] = jobs.map((job) => {
    const totals = summarizeJobLines(toEngine(journals.filter((line) => line.jobId === job.id && inPeriod(line.date, data.lifetime ? "" : data.from, data.to))));
    const margin = totals.revenue > 0.009 ? money((totals.result / totals.revenue) * 100) : null;
    return {
      jobId: job.id,
      job: `${job.jobNo} ${job.name}`.trim(),
      customer: job.customerName,
      revenue: totals.revenue,
      cost: totals.expense,
      result: totals.result,
      margin: margin == null ? "N/A" : margin.toFixed(2),
      review: totals.result < -0.009 ? "Negative result" : "",
    };
  });
  const accountMap = new Map<string, { account: string; debit: number; credit: number }>();
  for (const line of journals.filter((row) => inPeriod(row.date, data.lifetime ? "" : data.from, data.to))) {
    const bucket = bucketOf(line);
    if (bucket !== "revenue" && bucket !== "expense") continue;
    const key = `${line.account} ${bucket}`;
    const slot = accountMap.get(key) || { account: `${line.account} ${line.accountName}`.trim(), debit: 0, credit: 0 };
    slot.debit = money(slot.debit + line.debit);
    slot.credit = money(slot.credit + line.credit);
    accountMap.set(key, slot);
  }
  return {
    title: "Job Profitability",
    basis: data.lifetime
      ? "Lifetime posted revenue less posted cost through the To date. Receipts are not revenue. Memo hours are not cost."
      : "Posted revenue less posted cost for the selected period only. This is not mixed with all-time cost.",
    landscape: false,
    columns: [
      { key: "job", label: "Job" },
      { key: "customer", label: "Customer" },
      { key: "revenue", label: "Revenue", numeric: true },
      { key: "cost", label: "Cost", numeric: true },
      { key: "result", label: "Result", numeric: true },
      { key: "margin", label: "Margin %" },
      { key: "review", label: "Review" },
    ],
    rows,
    totals: sumRow(rows, ["revenue", "cost", "result"], "job"),
    notes: ["A negative result is marked for review. It is not hidden."],
    sections: [
      {
        title: "By account",
        note: "Revenue and cost accounts only.",
        columns: [
          { key: "account", label: "Account" },
          { key: "debit", label: "Debit", numeric: true },
          { key: "credit", label: "Credit", numeric: true },
        ],
        rows: [...accountMap.values()],
      },
    ],
  };
}

function billingReport(
  jobs: JobRow[],
  positions: Map<string, LoadedContract>,
  _data: { to: string },
): Pick<JobReportPayload, "title" | "basis" | "landscape" | "columns" | "rows" | "totals" | "notes"> {
  const rows: ReportRow[] = jobs.map((job) => {
    const position = positions.get(job.id);
    return {
      jobId: job.id,
      job: `${job.jobNo} ${job.name}`.trim(),
      customer: job.customerName,
      method: job.billingMethod,
      original: position?.original || 0,
      variations: position?.variations || 0,
      revised: position?.revised || 0,
      direct: position?.directBilled || 0,
      percentage: position?.percentageBilled || 0,
      credits: position?.credits || 0,
      billed: position?.billed || 0,
      percent: pctText(position?.percent ?? null),
      unbilled: position?.unbilled || 0,
      over: position?.overbilled || 0,
    };
  });
  return {
    title: "Contract Billing & Unbilled",
    basis: "As of the To date. Direct and percentage contract invoices count once, after discounts and contract credit notes, excluding VAT. This is not physical completion.",
    landscape: true,
    columns: [
      { key: "job", label: "Job" },
      { key: "customer", label: "Customer" },
      { key: "method", label: "Billing method" },
      { key: "original", label: "Original", numeric: true },
      { key: "variations", label: "Variations", numeric: true },
      { key: "revised", label: "Revised", numeric: true },
      { key: "direct", label: "Direct", numeric: true },
      { key: "percentage", label: "Percentage", numeric: true },
      { key: "credits", label: "Credit notes", numeric: true },
      { key: "billed", label: "Billed", numeric: true },
      { key: "percent", label: "Billed %" },
      { key: "unbilled", label: "Unbilled", numeric: true },
      { key: "over", label: "Overbilled", numeric: true },
    ],
    rows,
    totals: sumRow(rows, ["original", "variations", "revised", "direct", "percentage", "credits", "billed", "unbilled", "over"], "job"),
    notes: ["Unbilled can be negative. Overbilled repeats that amount and is not clamped to zero."],
  };
}

async function invoiceReport(
  sql: Sql,
  jobs: JobRow[],
  positions: Map<string, LoadedContract>,
  data: { from: string; to: string },
): Promise<Pick<JobReportPayload, "title" | "basis" | "landscape" | "columns" | "rows" | "totals" | "notes">> {
  const ids = jobs.map((job) => job.id);
  const names = new Map(jobs.map((job) => [job.id, job]));
  const rows: ReportRow[] = [];
  if (ids.length) {
    const where = inList(1, ids);
    try {
      const billIds = new Set<string>();
      try {
        const billed = await sql.query<Record<string, unknown>>(
          `select invoice_id from job_billing
           where company_id = $1 and status = 'posted' and billing_amount > 0 and coalesce(credit_note_id, '') = ''
             and job_id in (${inList(2, ids)})`,
          [COMPANY, ...ids],
        );
        for (const row of billed) if (row.invoice_id) billIds.add(asStr(row.invoice_id));
      } catch {
        /* billing table is optional on an old book */
      }
      const lines = await sql.query<Record<string, unknown>>(
        `select i.id as invoice_id, i.invoice_no, i.invoice_date, i.status, i.discount, i.subtotal, i.vat_amount,
                c.name as customer_name, ii.job_id, ii.amount, ii.vat_amount as line_vat, ii.description
         from invoice_items ii
         join invoices i on i.id = ii.invoice_id
         left join customers c on c.id = i.customer_id
         where ii.job_id in (${where})`,
        ids,
      );
      const byInvoice = new Map<string, Record<string, unknown>[]>();
      for (const line of lines) {
        const id = asStr(line.invoice_id);
        const list = byInvoice.get(id) || [];
        list.push(line);
        byInvoice.set(id, list);
      }
      for (const [invoiceId, group] of byInvoice) {
        const first = group[0];
        const date = first.invoice_date ? asStr(first.invoice_date).slice(0, 10) : "";
        if (!inPeriod(date, data.from, data.to)) continue;
        const discount = money(asNum(first.discount));
        const scaled = allocateInvoiceDiscount(
          group.map((line) => ({
            jobId: asStr(line.job_id),
            amount: money(asNum(line.amount)),
            description: line.description ? asStr(line.description) : "",
            vat: money(asNum(line.line_vat)),
          })),
          discount,
        );
        for (const line of scaled) {
          const job = names.get(line.jobId);
          if (!job) continue;
          const role = billIds.has(invoiceId)
            ? "Percentage contract"
            : directContractRole(job.billingMethod) === "contract"
              ? "Direct contract"
              : "Unresolved";
          rows.push({
            invoiceId,
            jobId: job.id,
            date,
            no: asStr(first.invoice_no),
            customer: asStr(first.customer_name),
            job: `${job.jobNo} ${job.name}`.trim(),
            method: job.billingMethod,
            className: role,
            detail: line.description,
            net: line.amount,
            vat: line.vat,
            status: asStr(first.status),
          });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/job_id|does not exist|no such/i.test(msg)) throw err;
    }
  }
  rows.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.no).localeCompare(String(b.no)));
  return {
    title: "Job Invoice & Credit Note Register",
    basis: "Each row is one job's share of a saved invoice after the header discount, excluding VAT. Multi-job invoices are not charged in full to every job. Collections are not listed.",
    landscape: true,
    columns: [
      { key: "date", label: "Date" },
      { key: "no", label: "Document No." },
      { key: "customer", label: "Customer" },
      { key: "job", label: "Job" },
      { key: "method", label: "Billing method" },
      { key: "className", label: "Classification" },
      { key: "detail", label: "Description" },
      { key: "net", label: "Net", numeric: true },
      { key: "vat", label: "VAT on line", numeric: true },
      { key: "status", label: "Status" },
    ],
    rows,
    totals: sumRow(rows, ["net", "vat"], "date"),
    notes: ["VAT on the line is the stored line VAT. It is not added into contract billing. Outstanding customer balance is not the unbilled contract."],
  };
}

function costReport(
  jobs: JobRow[],
  journals: JournalRow[],
  data: { from: string; to: string; lifetime: boolean },
): Pick<JobReportPayload, "title" | "basis" | "landscape" | "columns" | "rows" | "totals" | "notes" | "sections"> {
  const names = new Map(jobs.map((job) => [job.id, `${job.jobNo} ${job.name}`.trim()]));
  const period = journals.filter((line) => inPeriod(line.date, data.lifetime ? "" : data.from, data.to));
  const group = (bucket: JobCostBucket) => {
    const map = new Map<string, ReportRow>();
    for (const line of period) {
      if (bucketOf(line) !== bucket) continue;
      const key = `${line.jobId}|${line.account}|${line.sourceType}`;
      const row = map.get(key) || {
        jobId: line.jobId,
        job: names.get(line.jobId) || line.jobId,
        account: `${line.account} ${line.accountName}`.trim(),
        source: line.sourceType || "Journal",
        amount: 0,
      };
      const move = bucket === "revenue" ? money(line.credit - line.debit) : money(line.debit - line.credit);
      row.amount = money(Number(row.amount) + move);
      map.set(key, row);
    }
    return [...map.values()];
  };
  const costs = group("expense");
  return {
    title: "Job Cost Breakdown",
    basis: data.lifetime
      ? "Lifetime posted cost through the To date. Inventory stays in Materials, not in this cost total."
      : "Posted cost movement in the selected period. Inventory and other balance-sheet tags are listed apart and are not added to cost.",
    landscape: false,
    columns: [
      { key: "job", label: "Job" },
      { key: "account", label: "Account" },
      { key: "source", label: "Source" },
      { key: "amount", label: "Cost", numeric: true },
    ],
    rows: costs,
    totals: sumRow(costs, ["amount"], "job"),
    notes: ["A purchase that is still inventory is not job cost until the accounts expense it."],
    sections: [
      {
        title: "Inventory and WIP",
        note: "Carrying value tagged to the job. Not included in the cost total above.",
        columns: [
          { key: "job", label: "Job" },
          { key: "account", label: "Account" },
          { key: "source", label: "Source" },
          { key: "amount", label: "Balance movement", numeric: true },
        ],
        rows: group("material"),
      },
      {
        title: "Other tagged lines",
        note: "Not revenue, cost or inventory. Shown so they are not mistaken for cost.",
        columns: [
          { key: "job", label: "Job" },
          { key: "account", label: "Account" },
          { key: "source", label: "Source" },
          { key: "amount", label: "Net debit", numeric: true },
        ],
        rows: group("ignore"),
      },
    ],
  };
}

function wipReport(
  jobs: JobRow[],
  journals: JournalRow[],
  data: { to: string },
): Pick<JobReportPayload, "title" | "basis" | "landscape" | "columns" | "rows" | "totals" | "notes"> {
  const names = new Map(jobs.map((job) => [job.id, `${job.jobNo} ${job.name}`.trim()]));
  const lines = journals
    .filter((line) => bucketOf(line) === "material" && (!data.to || line.date <= data.to))
    .sort((a, b) => a.date.localeCompare(b.date) || a.entryNo - b.entryNo || a.lineId.localeCompare(b.lineId));
  const running = new Map<string, number>();
  const rows: ReportRow[] = lines.map((line) => {
    const next = money((running.get(line.jobId) || 0) + line.debit - line.credit);
    running.set(line.jobId, next);
    return {
      jobId: line.jobId,
      date: line.date,
      job: names.get(line.jobId) || line.jobId,
      no: line.ref,
      source: line.sourceType || "Journal",
      account: `${line.account} ${line.accountName}`.trim(),
      narration: line.narration,
      debit: line.debit,
      credit: line.credit,
      balance: next,
    };
  });
  const totals = jobs.map((job) => ({
    job: names.get(job.id) || job.jobNo,
    balance: running.get(job.id) || 0,
  }));
  return {
    title: "Job Materials & WIP",
    basis: "Inventory carrying value tagged to the job, as of the To date. A later expense issue is cost only when it posts to an expense account. Quantity is not invented from the journal.",
    landscape: true,
    columns: [
      { key: "date", label: "Date" },
      { key: "job", label: "Job" },
      { key: "no", label: "Document No." },
      { key: "source", label: "Source" },
      { key: "account", label: "Account" },
      { key: "narration", label: "Narration" },
      { key: "debit", label: "Debit", numeric: true },
      { key: "credit", label: "Credit", numeric: true },
      { key: "balance", label: "WIP balance", numeric: true },
    ],
    rows,
    totals: {
      date: "",
      job: "Closing WIP",
      no: "",
      source: "",
      account: "",
      narration: "",
      debit: null,
      credit: null,
      balance: money(totals.reduce((sum, row) => sum + row.balance, 0)),
    },
    notes: ["This balance is not job profit and not customer outstanding."],
  };
}

async function hoursReport(
  sql: Sql,
  jobs: JobRow[],
  journals: JournalRow[],
  data: { from: string; to: string },
): Promise<Pick<JobReportPayload, "title" | "basis" | "landscape" | "columns" | "rows" | "totals" | "notes" | "sections">> {
  const ids = jobs.map((job) => job.id);
  const names = new Map(jobs.map((job) => [job.id, `${job.jobNo} ${job.name}`.trim()]));
  const rows: ReportRow[] = [];
  if (ids.length) {
    const where = inList(2, ids);
    try {
      const found = await sql.query<Record<string, unknown>>(
        `select job_id, employee_name, work_date, hours, cost_rate, notes
         from job_hours where company_id = $1 and job_id in (${where})`,
        [COMPANY, ...ids],
      );
      for (const row of found) {
        const date = row.work_date ? asStr(row.work_date).slice(0, 10) : "";
        if (!inPeriod(date, data.from, data.to)) continue;
        const hours = asNum(row.hours);
        const rate = money(asNum(row.cost_rate));
        rows.push({
          jobId: asStr(row.job_id),
          date,
          employee: row.employee_name ? asStr(row.employee_name) : "",
          job: names.get(asStr(row.job_id)) || "",
          hours,
          rate,
          memo: money(hours * rate),
          notes: row.notes ? asStr(row.notes) : "",
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/job_hours|does not exist|no such/i.test(msg)) throw err;
    }
  }
  const posted = journals.filter((line) => {
    if (!inPeriod(line.date, data.from, data.to)) return false;
    if (bucketOf(line) !== "expense") return false;
    return /payroll/i.test(line.sourceType);
  });
  return {
    title: "Employee Hours & Memo Cost",
    basis: "Hours entered on the job are a memo. They are not posted and are not added to profit. A payroll journal tagged to the job is posted cost and is listed once, separately.",
    landscape: false,
    columns: [
      { key: "date", label: "Date" },
      { key: "employee", label: "Employee" },
      { key: "job", label: "Job" },
      { key: "hours", label: "Hours" },
      { key: "rate", label: "Rate", numeric: true },
      { key: "memo", label: "Memo amount", numeric: true },
      { key: "notes", label: "Notes" },
    ],
    rows,
    totals: sumRow(rows, ["memo"], "date"),
    notes: ["Not posted to ledger — excluded from financial job result."],
    sections: [
      {
        title: "Posted payroll cost",
        note: "Included in job cost when the journal is tagged. Do not add the memo as well.",
        columns: [
          { key: "date", label: "Date" },
          { key: "job", label: "Job" },
          { key: "no", label: "Document No." },
          { key: "account", label: "Account" },
          { key: "amount", label: "Posted cost", numeric: true },
        ],
        rows: posted.map((line) => ({
          date: line.date,
          job: names.get(line.jobId) || line.jobId,
          no: line.ref,
          account: `${line.account} ${line.accountName}`.trim(),
          amount: money(line.debit - line.credit),
        })),
      },
    ],
  };
}

async function exceptionReport(
  sql: Sql,
  jobs: JobRow[],
  positions: Map<string, LoadedContract>,
  journals: JournalRow[],
  _data: { to: string },
): Promise<Pick<JobReportPayload, "title" | "basis" | "landscape" | "columns" | "rows" | "totals" | "notes">> {
  const names = new Map(jobs.map((job) => [job.id, `${job.jobNo} ${job.name}`.trim()]));
  const invoiceIds = new Set<string>();
  for (const position of positions.values()) {
    for (const id of [...position.mismatched, ...position.unresolvedInvoiceIds, ...position.duplicateInvoiceIds]) invoiceIds.add(id);
  }
  const labels = await invoiceLabels(sql, [...invoiceIds]);
  const rows: ReportRow[] = [];
  for (const job of jobs) {
    const position = positions.get(job.id);
    if (!position) continue;
    const jobName = names.get(job.id) || job.jobNo;
    for (const id of position.mismatched) {
      rows.push({ jobId: job.id, invoiceId: id, job: jobName, kind: "Amount mismatch", detail: labels.get(id) || id, amount: null });
    }
    for (const id of position.unresolvedInvoiceIds) {
      rows.push({ jobId: job.id, invoiceId: id, job: jobName, kind: "Unresolved or inactive link", detail: labels.get(id) || id, amount: null });
    }
    for (const id of position.duplicateInvoiceIds) {
      rows.push({ jobId: job.id, invoiceId: id, job: jobName, kind: "Duplicate percentage row", detail: labels.get(id) || id, amount: null });
    }
    for (const id of position.unresolvedCreditIds) {
      rows.push({ jobId: job.id, job: jobName, kind: "Credit note without an invoice", detail: id, amount: null });
    }
    const life = summarizeJobLines(toEngine(journals.filter((line) => line.jobId === job.id)));
    if (Math.abs(money(life.revenue - position.billed)) > 0.05) {
      rows.push({
        jobId: job.id,
        job: jobName,
        kind: "Revenue ledger differs from contract billing",
        detail: "Review only. Extra work, unresolved lines and manual journals can cause this. Nothing was reposted.",
        amount: money(life.revenue - position.billed),
      });
    }
  }
  return {
    title: "Job Billing / Reconciliation Exceptions",
    basis: "Review only. Opening this report does not change invoices, journals, VAT or balances.",
    landscape: false,
    columns: [
      { key: "job", label: "Job" },
      { key: "kind", label: "Exception" },
      { key: "detail", label: "Detail" },
      { key: "amount", label: "Difference", numeric: true },
    ],
    rows,
    totals: null,
    notes: rows.length ? ["Resolve these in the source documents. Do not post a journal only to clear a report."] : ["No exceptions for the current filter."],
  };
}

function toEngine(lines: JournalRow[]): JobJournalLine[] {
  return lines.map((line) => ({
    jobId: line.jobId,
    accountCode: line.account,
    accountType: line.accountType,
    accountRole: line.account === "3000" ? "INVENTORY" : line.account === "4000" ? "FIXED_ASSET" : "",
    debit: line.debit,
    credit: line.credit,
    sourceType: line.sourceType,
  }));
}

function inPeriod(date: string, from: string, to: string): boolean {
  if (from && date < from) return false;
  if (to && date > to) return false;
  return true;
}

function sumRow(rows: ReportRow[], keys: string[], labelKey: string): ReportRow {
  const totals: ReportRow = { [labelKey]: "Total" };
  for (const key of keys) {
    totals[key] = money(rows.reduce((sum, row) => sum + (typeof row[key] === "number" ? row[key] : 0), 0));
  }
  return totals;
}

async function listReportJobs(sql: Sql): Promise<JobRow[]> {
  const sqlText = `select j.id, j.job_no, j.name, j.customer_id, j.status, j.billing_method, c.name as customer_name, c.customer_code
     from jobs j
     left join customers c on c.id = j.customer_id
     where j.company_id = $1 and j.archived_at is null
     order by j.job_no`;
  let rows: Record<string, unknown>[];
  try {
    rows = await sql.query<Record<string, unknown>>(sqlText, [COMPANY]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/archived_at/i.test(msg)) throw err;
    rows = await sql.query<Record<string, unknown>>(
      `select j.id, j.job_no, j.name, j.customer_id, j.status, j.billing_method, c.name as customer_name, c.customer_code
       from jobs j left join customers c on c.id = j.customer_id
       where j.company_id = $1 order by j.job_no`,
      [COMPANY],
    );
  }
  return rows.map((row) => ({
    id: asStr(row.id),
    jobNo: asStr(row.job_no),
    name: asStr(row.name),
    customerId: row.customer_id ? asStr(row.customer_id) : "",
    customerName: row.customer_name ? asStr(row.customer_name) : "",
    customerCode: row.customer_code ? asStr(row.customer_code) : "",
    status: asStr(row.status) || "Active",
    billingMethod: asStr(row.billing_method) || "both",
  }));
}

async function readJournals(sql: Sql, ids: string[], to: string): Promise<JournalRow[]> {
  if (!ids.length) return [];
  const where = inList(1, ids);
  const params: unknown[] = [...ids];
  let dateSql = "";
  if (to) {
    params.push(to);
    dateSql = ` and v.voucher_date <= $${params.length}`;
  }
  const rows = await sql.query<Record<string, unknown>>(
    `select l.id as line_id, l.job_id, l.account_code, l.account_name, l.debit, l.credit, l.narration,
            v.id as voucher_id, v.voucher_date, v.ref_no, v.source_type, v.source_id, v.entry_no,
            a.type as account_type
     from voucher_lines l
     join vouchers v on v.id = l.voucher_id
     left join accounts a on a.code = l.account_code
     where l.job_id in (${where})
       and coalesce(v.reversal_of, '') = ''
       and coalesce(v.reversed_by, '') = ''
       ${dateSql}
     order by v.voucher_date, v.created_at, v.entry_no, l.id`,
    params,
  );
  return rows.map((row) => ({
    jobId: asStr(row.job_id),
    date: row.voucher_date ? asStr(row.voucher_date).slice(0, 10) : "",
    ref: row.ref_no ? asStr(row.ref_no) : "",
    sourceType: row.source_type ? asStr(row.source_type) : "",
    sourceId: row.source_id ? asStr(row.source_id) : "",
    voucherId: row.voucher_id ? asStr(row.voucher_id) : "",
    entryNo: asNum(row.entry_no),
    lineId: asStr(row.line_id),
    account: asStr(row.account_code),
    accountName: asStr(row.account_name),
    accountType: asStr(row.account_type),
    debit: money(asNum(row.debit)),
    credit: money(asNum(row.credit)),
    narration: row.narration ? asStr(row.narration) : "",
  }));
}

async function invoiceLabels(sql: Sql, ids: string[]): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  if (!ids.length) return labels;
  const where = inList(1, ids);
  const rows = await sql.query<Record<string, unknown>>(
    `select id, invoice_no from invoices where id in (${where})`,
    ids,
  );
  for (const row of rows) labels.set(asStr(row.id), asStr(row.invoice_no));
  return labels;
}
