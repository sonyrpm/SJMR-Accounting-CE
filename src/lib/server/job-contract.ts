import type { Sql } from "@/lib/db";
import { asNum, asStr } from "@/lib/app-db";
import { money } from "@/lib/money";
import {
  contractPositionFromSources,
  creditNoteNet,
  revisedContract,
  type ContractBillingPosition,
  type ContractCreditInput,
  type ContractInvoiceInput,
  type ContractPercentageInput,
} from "@/lib/job-engine";

const COMPANY = "company";

export type LoadedContract = ContractBillingPosition & {
  original: number;
  variations: number;
  billingMethod: string;
};

type JobRow = { id: string; contract: number; method: string };
type LineRow = { invoiceId: string; jobId: string; amount: number; date: string; status: string; subtotal: number; discount: number };
type PctRow = { jobId: string; invoiceId: string; creditNoteId: string; amount: number; date: string };
type CreditRow = { id: string; invoiceId: string; jobId: string; net: number; date: string };

function onOrBefore(date: string, asOf: string): boolean {
  if (!asOf) return true;
  if (!date) return true;
  return date.slice(0, 10) <= asOf;
}

export async function loadJobContractPosition(
  sql: Sql,
  jobId: string,
  opts?: { excludeInvoiceId?: string; asOf?: string },
): Promise<LoadedContract> {
  const many = await loadJobContractPositions(sql, [jobId], opts?.asOf || "", opts?.excludeInvoiceId || "");
  return (
    many.get(jobId) || {
      original: 0,
      variations: 0,
      billingMethod: "both",
      revised: 0,
      billed: 0,
      percent: null,
      unbilled: 0,
      overbilled: 0,
      directBilled: 0,
      percentageBilled: 0,
      credits: 0,
      mismatched: [],
      unresolvedInvoiceIds: [],
      duplicateInvoiceIds: [],
      unresolvedCreditIds: [],
    }
  );
}

export async function loadJobContractPositions(
  sql: Sql,
  jobIds: string[],
  asOf = "",
  excludeInvoiceId = "",
): Promise<Map<string, LoadedContract>> {
  const ids = [...new Set(jobIds.map((id) => String(id || "").trim()).filter(Boolean))];
  const out = new Map<string, LoadedContract>();
  if (!ids.length) return out;
  const jobs = await readJobs(sql, ids);
  const variations = await readVariations(sql, ids, asOf);
  const lines = await readInvoiceLines(sql, ids);
  const percentages = await readPercentages(sql, ids);
  const invoiceIds = [...new Set(lines.map((line) => line.invoiceId).filter(Boolean))];
  const credits = await readCredits(sql, ids, invoiceIds);
  for (const job of jobs) {
    const jobLines = lines.filter((line) => onOrBefore(line.date, asOf));
    const touched = new Set(jobLines.filter((line) => line.jobId === job.id).map((line) => line.invoiceId));
    const invoices = invoicesFor(jobLines, touched);
    const pcts: ContractPercentageInput[] = percentages
      .filter((row) => row.jobId === job.id && onOrBefore(row.date, asOf))
      .map((row) => ({ invoiceId: row.invoiceId, creditNoteId: row.creditNoteId, amount: row.amount }));
    const creditInputs: ContractCreditInput[] = credits
      .filter((row) => onOrBefore(row.date, asOf))
      .filter((row) => touched.has(row.invoiceId) || row.jobId === job.id)
      .map((row) => ({ id: row.id, invoiceId: row.invoiceId, jobId: row.jobId, net: row.net }));
    const variation = variations.get(job.id) || 0;
    const revised = revisedContract(job.contract, variation);
    const position = contractPositionFromSources({
      revised,
      billingMethod: job.method,
      jobId: job.id,
      invoices,
      percentages: pcts,
      credits: creditInputs,
      excludeInvoiceId,
    });
    out.set(job.id, { ...position, original: job.contract, variations: variation, billingMethod: job.method });
  }
  for (const id of ids) {
    if (!out.has(id)) {
      out.set(id, {
        original: 0,
        variations: 0,
        billingMethod: "both",
        revised: 0,
        billed: 0,
        percent: null,
        unbilled: 0,
        overbilled: 0,
        directBilled: 0,
        percentageBilled: 0,
        credits: 0,
        mismatched: [],
        unresolvedInvoiceIds: [],
        duplicateInvoiceIds: [],
        unresolvedCreditIds: [],
      });
    }
  }
  return out;
}

function invoicesFor(lines: LineRow[], invoiceIds: Set<string>): ContractInvoiceInput[] {
  const byId = new Map<string, ContractInvoiceInput>();
  for (const line of lines) {
    if (!invoiceIds.has(line.invoiceId)) continue;
    const current = byId.get(line.invoiceId) || {
      id: line.invoiceId,
      status: line.status,
      subtotal: line.subtotal,
      discount: line.discount,
      lines: [],
    };
    current.lines.push({ jobId: line.jobId, amount: line.amount });
    byId.set(line.invoiceId, current);
  }
  return [...byId.values()];
}

async function readJobs(sql: Sql, ids: string[]): Promise<JobRow[]> {
  const where = ids.map((_, index) => `$${index + 2}`).join(",");
  const rows = await sql.query<Record<string, unknown>>(
    `select id, contract_value, billing_method from jobs where company_id = $1 and id in (${where})`,
    [COMPANY, ...ids],
  );
  return rows.map((row) => ({
    id: asStr(row.id),
    contract: money(asNum(row.contract_value)),
    method: asStr(row.billing_method) || "both",
  }));
}

async function readVariations(sql: Sql, ids: string[], asOf: string): Promise<Map<string, number>> {
  const where = ids.map((_, index) => `$${index + 2}`).join(",");
  const rows = await sql.query<Record<string, unknown>>(
    `select job_id, amount, variation_date from job_variations where company_id = $1 and job_id in (${where})`,
    [COMPANY, ...ids],
  );
  const totals = new Map<string, number>();
  for (const row of rows) {
    const date = row.variation_date ? asStr(row.variation_date).slice(0, 10) : "";
    if (!onOrBefore(date, asOf)) continue;
    const id = asStr(row.job_id);
    totals.set(id, money((totals.get(id) || 0) + asNum(row.amount)));
  }
  return totals;
}

async function readInvoiceLines(sql: Sql, ids: string[]): Promise<LineRow[]> {
  const where = ids.map((_, index) => `$${index + 1}`).join(",");
  try {
    const rows = await sql.query<Record<string, unknown>>(
      `select i.id as invoice_id, i.status, i.subtotal, i.discount, i.invoice_date,
              ii.job_id, ii.amount
       from invoice_items ii
       join invoices i on i.id = ii.invoice_id
       where i.id in (
         select invoice_id from invoice_items where job_id in (${where})
       )`,
      ids,
    );
    return rows.map((row) => ({
      invoiceId: asStr(row.invoice_id),
      jobId: row.job_id ? asStr(row.job_id) : "",
      amount: money(asNum(row.amount)),
      date: row.invoice_date ? asStr(row.invoice_date).slice(0, 10) : "",
      status: asStr(row.status),
      subtotal: money(asNum(row.subtotal)),
      discount: money(asNum(row.discount)),
    }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/job_id|does not exist|no such|undefined/i.test(msg)) return [];
    throw err;
  }
}

async function readPercentages(sql: Sql, ids: string[]): Promise<PctRow[]> {
  const where = ids.map((_, index) => `$${index + 2}`).join(",");
  try {
    const rows = await sql.query<Record<string, unknown>>(
      `select job_id, invoice_id, credit_note_id, billing_amount, billing_date
       from job_billing
       where company_id = $1 and status = 'posted' and job_id in (${where})`,
      [COMPANY, ...ids],
    );
    return rows.map((row) => ({
      jobId: asStr(row.job_id),
      invoiceId: row.invoice_id ? asStr(row.invoice_id) : "",
      creditNoteId: row.credit_note_id ? asStr(row.credit_note_id) : "",
      amount: money(asNum(row.billing_amount)),
      date: row.billing_date ? asStr(row.billing_date).slice(0, 10) : "",
    }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/job_billing|does not exist|no such|undefined/i.test(msg)) return [];
    throw err;
  }
}

async function readCredits(sql: Sql, jobIds: string[], invoiceIds: string[]): Promise<CreditRow[]> {
  if (!jobIds.length && !invoiceIds.length) return [];
  const params: unknown[] = [];
  const bits: string[] = [];
  if (jobIds.length) {
    const where = jobIds.map((_, index) => `$${params.length + index + 1}`).join(",");
    bits.push(`job_id in (${where})`);
    params.push(...jobIds);
  }
  if (invoiceIds.length) {
    const where = invoiceIds.map((_, index) => `$${params.length + index + 1}`).join(",");
    bits.push(`invoice_id in (${where})`);
    params.push(...invoiceIds);
  }
  try {
    const rows = await sql.query<Record<string, unknown>>(
      `select id, invoice_id, job_id, amount, vat_amount, credit_date from credit_notes where ${bits.join(" or ")}`,
      params,
    );
    return rows.map((row) => ({
      id: asStr(row.id),
      invoiceId: row.invoice_id ? asStr(row.invoice_id) : "",
      jobId: row.job_id ? asStr(row.job_id) : "",
      net: creditNoteNet(asNum(row.amount), asNum(row.vat_amount)),
      date: row.credit_date ? asStr(row.credit_date).slice(0, 10) : "",
    }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/job_id/i.test(msg) && /does not exist|no such|undefined/i.test(msg)) {
      if (!invoiceIds.length) return [];
      const where = invoiceIds.map((_, index) => `$${index + 1}`).join(",");
      const rows = await sql.query<Record<string, unknown>>(
        `select id, invoice_id, amount, vat_amount, credit_date from credit_notes where invoice_id in (${where})`,
        invoiceIds,
      );
      return rows.map((row) => ({
        id: asStr(row.id),
        invoiceId: row.invoice_id ? asStr(row.invoice_id) : "",
        jobId: "",
        net: creditNoteNet(asNum(row.amount), asNum(row.vat_amount)),
        date: row.credit_date ? asStr(row.credit_date).slice(0, 10) : "",
      }));
    }
    throw err;
  }
}
