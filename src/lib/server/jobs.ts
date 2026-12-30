import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr, withTx } from "@/lib/app-db";
import { supplierBillLabel } from "@/lib/supplier-bill";
import { partyPhones } from "@/lib/party-contact";
import { fieldsText, partyFields, partyFoundSql } from "@/lib/list-search";
import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { money } from "@/lib/money";
import { requireModule, writeAudit } from "@/lib/staff";
import type { Staff } from "@/lib/types";
import { requireHiSec } from "@/lib/server/hi-sec";
import { isSuperAdminId } from "@/lib/super-admin";
import { getSettings, isUniqueViolation } from "./helpers";
import { isModuleEnabled, jobWorkOn } from "@/lib/module-flags";
import { postJournalEntry } from "@/lib/journal";
import {
  assertBillingRoom,
  billedPercentOf,
  billingAmount,
  classifyJobLine,
  invoiceJobCustomerError,
  jobDeleteRefusal,
  jobRemovalPlan,
  nextJobNo,
  revisedContract,
  staleJobBillingReason,
  summarizeJobLines,
  type JobActivityCounts,
  type JobJournalLine,
} from "@/lib/job-engine";
import { loadJobContractPosition } from "@/lib/server/job-contract";
import { JOB_STATUSES, jobIsOpen, jobStatusLocks, parseJobSettings, type JobSettings } from "@/lib/job-settings";
import { assertPostableAccount, ensureIncomeSchema } from "@/lib/server/income-accounts";

const COMPANY = "company";

export async function jobAccess(sql: Sql) {
  const settings = await getSettings(sql);
  const on = jobWorkOn(settings);
  return {
    developer: isModuleEnabled(settings.module_flags, "jobs"),
    company: on,
    active: on,
    prefs: parseJobSettings(settings.job_settings),
  };
}

export async function assertJobWork(sql: Sql) {
  const access = await jobAccess(sql);
  if (!access.developer) throw new Error("Job Work is switched off by Developer");
  if (!access.company) throw new Error("Job Work is switched off for this company. Turn it on in Settings, Job Work.");
  return access;
}

export async function reverseJobBillingForInvoice(sql: Sql, invoiceId: string) {
  try {
    const rows = await sql.query<Record<string, unknown>>(
      `select b.*
       from job_billing b
       left join credit_notes c on c.id = b.credit_note_id
       where b.invoice_id = $1 and b.company_id = $2
         and (coalesce(b.credit_note_id, '') = '' or c.id is null)`,
      [invoiceId, COMPANY],
    );
    return await archiveBillingRows(sql, rows, "invoice-removed-from-active-job");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/job_billing/i.test(msg) && /does not exist|no such|undefined/i.test(msg)) return [] as string[];
    throw err;
  }
}

async function ensureJobArchive(sql: Sql) {
  await sql.query(
    `create table if not exists job_billing_archive (
      id text primary key,
      company_id text not null,
      job_id text not null,
      invoice_id text,
      credit_note_id text,
      billing_percentage double precision not null default 0,
      billing_amount double precision not null default 0,
      billing_date date,
      status text not null,
      sequence_no integer not null default 1,
      created_at timestamptz,
      archived_at timestamptz not null default now(),
      reason text not null default ''
    )`,
  );
  try {
    await sql.query("alter table jobs add column if not exists archived_at timestamptz");
  } catch {
    /* already present */
  }
}

async function archiveBillingRows(sql: Sql, rows: Record<string, unknown>[], reason: string) {
  if (!rows.length) return [] as string[];
  await ensureJobArchive(sql);
  const ids: string[] = [];
  for (const row of rows) {
    const id = asStr(row.id);
    if (!id) continue;
    await sql.query(
      `insert into job_billing_archive (
         id, company_id, job_id, invoice_id, credit_note_id, billing_percentage, billing_amount,
         billing_date, status, sequence_no, created_at, reason
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       on conflict (id) do nothing`,
      [
        id,
        asStr(row.company_id) || COMPANY,
        asStr(row.job_id),
        row.invoice_id || null,
        row.credit_note_id || null,
        asNum(row.billing_percentage),
        asNum(row.billing_amount),
        row.billing_date || null,
        asStr(row.status) || "posted",
        asNum(row.sequence_no) || 1,
        row.created_at || null,
        reason,
      ],
    );
    await sql.query("delete from job_billing where id = $1", [id]);
    ids.push(id);
  }
  return ids;
}

export async function repairStaleJobBilling(sql: Sql, jobId = "") {
  let rows: Record<string, unknown>[];
  try {
    rows = await sql.query<Record<string, unknown>>(
      `select b.*,
         case when b.invoice_id is null or b.invoice_id = '' or i.id is not null then 1 else 0 end as invoice_exists,
         case when b.credit_note_id is null or b.credit_note_id = '' or c.id is not null then 1 else 0 end as credit_exists
       from job_billing b
       left join invoices i on i.id = b.invoice_id
       left join credit_notes c on c.id = b.credit_note_id
       where b.company_id = $1 and ($2 = '' or b.job_id = $2)`,
      [COMPANY, jobId || ""],
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/does not exist|no such|undefined/i.test(msg)) return [] as string[];
    throw err;
  }
  const stale = rows.filter((row) =>
    staleJobBillingReason({
      status: asStr(row.status),
      invoiceId: row.invoice_id ? asStr(row.invoice_id) : "",
      invoiceExists: asNum(row.invoice_exists) === 1,
      creditNoteId: row.credit_note_id ? asStr(row.credit_note_id) : "",
      creditNoteExists: asNum(row.credit_exists) === 1,
    }),
  );
  return archiveBillingRows(sql, stale, "repair-inactive-billing");
}

export async function archiveJobBillingForCredit(sql: Sql, creditNoteId: string) {
  try {
    const rows = await sql.query<Record<string, unknown>>(
      "select * from job_billing where credit_note_id = $1 and company_id = $2",
      [creditNoteId, COMPANY],
    );
    return await archiveBillingRows(sql, rows, "credit-note-removed-from-active-job");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/job_billing/i.test(msg) && /does not exist|no such|undefined/i.test(msg)) return [] as string[];
    throw err;
  }
}

async function postedBilling(sql: Sql, jobId: string, excludeInvoiceId = "") {
  const position = await loadJobContractPosition(sql, jobId, { excludeInvoiceId });
  return {
    percent: position.percent == null ? 0 : position.percent,
    amount: position.billed,
    position,
  };
}

async function variationTotal(sql: Sql, jobId: string) {
  const rows = await sql.query<{ amount: number }>(
    "select coalesce(sum(amount), 0) as amount from job_variations where job_id = $1 and company_id = $2",
    [jobId, COMPANY],
  );
  return money(asNum(rows[0]?.amount));
}

async function lockJob(sql: Sql, jobId: string) {
  try {
    await sql.query("select id from jobs where id = $1 and company_id = $2 for update", [jobId, COMPANY]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/for update|lock/i.test(msg)) throw new Error("Job billing could not be locked. Nothing was saved.", { cause: err });
    throw err;
  }
}

async function nextBillingSeq(sql: Sql, jobId: string) {
  const seqRows = await sql.query<{ n: number }>(
    "select coalesce(max(sequence_no), 0)::int as n from job_billing where job_id = $1 and company_id = $2",
    [jobId, COMPANY],
  );
  return asNum(seqRows[0]?.n) + 1;
}

async function ensureRetiredJobNos(sql: Sql) {
  await sql.query(
    `create table if not exists job_retired_nos (
      company_id text not null,
      job_no text not null,
      retired_at timestamptz not null default now(),
      primary key (company_id, job_no)
    )`,
  );
}

async function usedJobNos(sql: Sql) {
  await ensureRetiredJobNos(sql);
  const rows = await sql.query<{ job_no: string }>(
    `select job_no from jobs where company_id = $1
     union
     select job_no from job_retired_nos where company_id = $1`,
    [COMPANY],
  );
  return rows.map((row) => asStr(row.job_no));
}

async function countJobRef(sql: Sql, query: string, params: unknown[]) {
  try {
    const rows = await sql.query<{ n: number }>(query, params);
    return Number(rows[0]?.n || 0);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/does not exist|no such|undefined column/i.test(msg)) return 0;
    throw err;
  }
}

export async function assertInvoiceJobCustomers(
  sql: Sql,
  userId: string,
  customerId: string,
  jobIds: string[],
) {
  const unique = [...new Set(jobIds.map((id) => String(id || "").trim()).filter(Boolean))];
  if (!unique.length) return;
  await assertJobWork(sql);
  await requireModule(sql, userId, "jobs", "view");
  const placeholders = unique.map((_, index) => `$${index + 2}`).join(",");
  const rows = await sql.query<{ id: string; job_no: string; name: string; customer_id: string | null; status: string }>(
    `select id, job_no, name, customer_id, status from jobs where company_id = $1 and id in (${placeholders})`,
    [COMPANY, ...unique],
  );
  const reason = invoiceJobCustomerError({
    customerId,
    jobIds: unique,
    companyId: COMPANY,
    jobs: rows.map((row) => ({
      id: asStr(row.id),
      jobNo: asStr(row.job_no),
      name: asStr(row.name),
      customerId: row.customer_id ? asStr(row.customer_id) : "",
      companyId: COMPANY,
    })),
  });
  if (reason) throw new Error(reason);
  const found = new Set(rows.map((row) => asStr(row.id)));
  if (unique.some((id) => !found.has(id))) throw new Error("Job is not in this company");
}

export async function commitJobBilling(
  sql: Sql,
  opts: { jobId: string; invoiceId: string; percent: number; invoiceNet: number; date: string; prefs: JobSettings },
) {
  if (!opts.prefs.allowPercentage) throw new Error("Percentage billing is switched off");
  await lockJob(sql, opts.jobId);
  const jobs = await sql.query<{ id: string; status: string; contract_value: number }>(
    "select id, status, contract_value from jobs where id = $1 and company_id = $2",
    [opts.jobId, COMPANY],
  );
  if (!jobs[0]) throw new Error("Job not found");
  if (jobStatusLocks(asStr(jobs[0].status))) throw new Error("This job is closed. Billing is not allowed.");
  const variations = await variationTotal(sql, opts.jobId);
  const revised = revisedContract(asNum(jobs[0].contract_value), variations);
  if (!(revised > 0)) throw new Error("Set a contract value before percentage billing");
  const already = await postedBilling(sql, opts.jobId, opts.invoiceId);
  const alreadyPct = billedPercentOf(already.amount, revised);
  assertBillingRoom(alreadyPct, opts.percent, opts.prefs.maxBillingPct);
  const expected = billingAmount(revised, opts.percent, opts.prefs.roundTo);
  if (Math.abs(money(opts.invoiceNet) - expected) > Math.max(opts.prefs.roundTo, 0.05) + 0.05) {
    throw new Error(`Billing amount must be ${expected.toFixed(2)} for ${opts.percent}% of the revised contract. The invoice was not changed.`);
  }
  const existing = await sql.query<{ id: string }>(
    "select id from job_billing where company_id = $1 and invoice_id = $2 and status = 'posted' and coalesce(credit_note_id, '') = '' and billing_percentage > 0",
    [COMPANY, opts.invoiceId],
  );
  if (existing[0]) throw new Error("This invoice is already billed to a job.");
  await sql.query(
    `insert into job_billing (id, company_id, job_id, invoice_id, billing_percentage, billing_amount, billing_date, status, sequence_no)
     values ($1,$2,$3,$4,$5,$6,$7,'posted',$8)`,
    [nid(), COMPANY, opts.jobId, opts.invoiceId, money(opts.percent), money(opts.invoiceNet), opts.date, await nextBillingSeq(sql, opts.jobId)],
  );
}

export async function restoreJobBilling(
  sql: Sql,
  opts: { jobId: string; invoiceId: string; percent: number; amount: number; date: string; prefs: JobSettings },
) {
  if (!(opts.percent > 0) || !opts.jobId) return;
  const jobs = await sql.query<{ id: string; contract_value: number }>(
    "select id, contract_value from jobs where id = $1 and company_id = $2",
    [opts.jobId, COMPANY],
  );
  if (!jobs[0]) return;
  await lockJob(sql, opts.jobId);
  const variations = await variationTotal(sql, opts.jobId);
  const revised = revisedContract(asNum(jobs[0].contract_value), variations);
  const already = await postedBilling(sql, opts.jobId, opts.invoiceId);
  assertBillingRoom(billedPercentOf(already.amount, revised), opts.percent, opts.prefs.maxBillingPct);
  await sql.query(
    `insert into job_billing (id, company_id, job_id, invoice_id, billing_percentage, billing_amount, billing_date, status, sequence_no)
     values ($1,$2,$3,$4,$5,$6,$7,'posted',$8)`,
    [nid(), COMPANY, opts.jobId, opts.invoiceId, money(opts.percent), money(opts.amount), opts.date, await nextBillingSeq(sql, opts.jobId)],
  );
}

export async function adjustJobBillingForCredit(
  sql: Sql,
  opts: { invoiceId: string; creditNoteId: string; creditNet: number; date: string },
) {
  await archiveJobBillingForCredit(sql, opts.creditNoteId);
  const rows = await sql.query<Record<string, unknown>>(
    "select * from job_billing where invoice_id = $1 and status = 'posted' and company_id = $2 and billing_percentage > 0 and coalesce(credit_note_id, '') = '' order by sequence_no desc limit 1",
    [opts.invoiceId, COMPANY],
  );
  const row = rows[0];
  if (!row) return;
  const billed = asNum(row.billing_amount);
  if (!(billed > 0) || !(opts.creditNet > 0)) return;
  const ratio = Math.min(1, opts.creditNet / billed);
  const pct = money(asNum(row.billing_percentage) * ratio);
  const amt = money(Math.min(billed, opts.creditNet));
  const jobId = asStr(row.job_id);
  await lockJob(sql, jobId);
  await sql.query(
    `insert into job_billing (id, company_id, job_id, invoice_id, credit_note_id, billing_percentage, billing_amount, billing_date, status, sequence_no)
     values ($1,$2,$3,$4,$5,$6,$7,$8,'posted',$9)`,
    [nid(), COMPANY, jobId, opts.invoiceId, opts.creditNoteId, -pct, -amt, opts.date, await nextBillingSeq(sql, jobId)],
  );
}

async function assertOpenJobs(sql: Sql, ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))];
  for (const id of unique) {
    const rows = await sql.query<{ status: string; job_no: string }>(
      "select status, job_no from jobs where id = $1 and company_id = $2",
      [id, COMPANY],
    );
    if (!rows[0]) throw new Error("Job not found");
    const status = asStr(rows[0].status);
    if (!jobIsOpen(status)) {
      throw new Error(jobStatusLocks(status) ? `${asStr(rows[0].job_no)} is closed` : `${asStr(rows[0].job_no)} is not open`);
    }
  }
}

export const listJobs = createServerFn({ method: "GET", name: "jobs.listJobs" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "jobs", "view");
    const access = await assertJobWork(sql);
    await ensureJobArchive(sql);
    const rows = await sql.query<Record<string, unknown>>(
      `select j.*, c.name as customer_name, c.phone1, c.phone2, ${partyFoundSql("c")}
       from jobs j
       left join customers c on c.id = j.customer_id
       where j.company_id = $1 and j.archived_at is null
       order by j.job_no desc`,
      [COMPANY],
    );
    return { jobs: rows.map((row) => ({ ...mapJob(row), customerPhone: partyPhones(row), customerSearch: fieldsText(partyFields(row.found_party as object | null, asStr(row.found_place))) })), prefs: access.prefs };
  });

function mapJob(row: Record<string, unknown>) {
  return {
    id: asStr(row.id),
    jobNo: asStr(row.job_no),
    name: asStr(row.name),
    customerId: row.customer_id ? asStr(row.customer_id) : "",
    customerName: row.customer_name ? asStr(row.customer_name) : "",
    status: asStr(row.status) || "Active",
    estimatedValue: asNum(row.estimated_value),
    contractValue: asNum(row.contract_value),
    description: row.description ? asStr(row.description) : "",
    startDate: row.start_date ? asStr(row.start_date).slice(0, 10) : "",
    billingMethod: asStr(row.billing_method) || "both",
    incomeAccount: row.income_account ? asStr(row.income_account) : "",
  };
}

export const saveJob = createServerFn({ method: "POST", name: "jobs.saveJob" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const id = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "jobs", id ? "edit" : "add");
    const access = await assertJobWork(sql);
    const name = String(data.name || "").trim();
    if (!name) throw new Error("Job name is required");
    const customerId = String(data.customerId || "").trim();
    if (access.prefs.requireCustomer && !customerId && !access.prefs.allowInternal) {
      throw new Error("Select a customer, or allow internal jobs in Job Work settings");
    }
    if (!customerId && !access.prefs.allowInternal) throw new Error("Select a customer");
    const status = String(data.status || access.prefs.defaultStatus || "Active");
    if (!JOB_STATUSES.includes(status as (typeof JOB_STATUSES)[number])) throw new Error("Job status is not valid");
    const estimated = money(data.estimatedValue);
    const contract = money(data.contractValue);
    const billingMethod = String(data.billingMethod || access.prefs.billingMethod || "both");
    if (billingMethod !== "item" && billingMethod !== "percentage" && billingMethod !== "both") {
      throw new Error("Job billing method is not valid");
    }
    await ensureIncomeSchema(sql);
    const incomeAccount = String(data.incomeAccount || "").trim();
    if (incomeAccount) await assertPostableAccount(sql, incomeAccount, "REVENUE", "Job income account");
    if (id) {
      const current = await sql.query<{ contract_value: number }>(
        "select contract_value from jobs where id = $1 and company_id = $2",
        [id, COMPANY],
      );
      if (!current[0]) throw new Error("Job not found");
      await withTx(sql, async () => {
        await lockJob(sql, id);
        const variations = await variationTotal(sql, id);
        const revised = revisedContract(contract, variations);
        const billed = await postedBilling(sql, id);
        if (revised + 0.009 < billed.amount) {
          throw new Error("Contract value cannot go below the billing already posted.");
        }
        await sql.query(
          `update jobs set name=$1, customer_id=$2, status=$3, estimated_value=$4, contract_value=$5, description=$6, start_date=$7, billing_method=$8, income_account=$9, updated_at=now()
           where id=$10 and company_id=$11`,
          [name, customerId || null, status, estimated, contract, data.description || null, data.startDate || null, billingMethod, incomeAccount || null, id, COMPANY],
        );
        await writeAudit(sql, staff, {
          action: "UPDATE_JOB",
          entityType: "Job",
          entityId: id,
          amount: contract,
          notes: `Status ${status}. Contract ${contract.toFixed(2)}.`,
          oldData: { contract: asNum(current[0].contract_value) },
          newData: { contract, status, name, customerId, billingMethod },
        });
      });
      return { id };
    }
    const newId = nid();
    let jobNo = "";
    await withTx(sql, async () => {
      for (let attempt = 0; attempt < 6; attempt++) {
        const existing = await usedJobNos(sql);
        jobNo = nextJobNo(access.prefs.prefix, existing);
        try {
          await sql.query(
            `insert into jobs (id, company_id, job_no, name, customer_id, status, estimated_value, contract_value, description, start_date, billing_method, income_account)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [newId, COMPANY, jobNo, name, customerId || null, status, estimated, contract, data.description || null, data.startDate || null, billingMethod, incomeAccount || null],
          );
          break;
        } catch (err) {
          if (!isUniqueViolation(err) || attempt === 5) throw err;
        }
      }
      await writeAudit(sql, staff, {
        action: "CREATE_JOB",
        entityType: "Job",
        entityId: newId,
        entityNo: jobNo,
        amount: contract,
        notes: `Status ${status}.`,
        newData: { jobNo, name, customerId, contract, status, billingMethod },
      });
    });
    return { id: newId, jobNo };
  });

async function finishJobRemoval(
  sql: Sql,
  staff: Staff,
  job: { id: string; jobNo: string; name: string },
) {
  await ensureRetiredJobNos(sql);
  await ensureJobArchive(sql);
  await sql.query(
    "insert into job_retired_nos (company_id, job_no) values ($1,$2) on conflict (company_id, job_no) do nothing",
    [COMPANY, job.jobNo],
  );
  const history = await countJobRef(sql, "select count(*)::int as n from voucher_lines where job_id = $1", [job.id]);
  if (history > 0) {
    await sql.query("update jobs set archived_at = now(), updated_at = now() where id = $1 and company_id = $2", [job.id, COMPANY]);
    await writeAudit(sql, staff, {
      action: "ARCHIVE_JOB",
      entityType: "Job",
      entityId: job.id,
      entityNo: job.jobNo,
      notes: `Archived with accounting history. ${job.jobNo} ${job.name} is removed from active Jobs. Posted journals stay. The job number will not be used again.`,
    });
    return { ok: true as const, outcome: "Archived with accounting history" };
  }
  await sql.query("delete from jobs where id = $1 and company_id = $2", [job.id, COMPANY]);
  await writeAudit(sql, staff, {
    action: "DELETE_JOB",
    entityType: "Job",
    entityId: job.id,
    entityNo: job.jobNo,
    notes: `Deleted from active Jobs. ${job.jobNo} ${job.name} had no posted journal lines. The job number will not be used again.`,
  });
  return { ok: true as const, outcome: "Deleted from active Jobs" };
}

export const deleteJob = createServerFn({ method: "POST", name: "jobs.deleteJob" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const staff = await requireModule(sql, context.userId, "jobs", "delete");
    await assertJobWork(sql);
    const id = String(data.id || "").trim();
    if (!id) throw new Error("Job not found");
    return await withTx(sql, async () => {
      await lockJob(sql, id);
      await repairStaleJobBilling(sql, id);
      const rows = await sql.query<{ job_no: string; name: string }>(
        "select job_no, name from jobs where id = $1 and company_id = $2",
        [id, COMPANY],
      );
      if (!rows[0]) throw new Error("Job not found");
      const jobNo = asStr(rows[0].job_no);
      const name = asStr(rows[0].name);
      const counts: JobActivityCounts = {
        invoices: await countJobRef(sql, "select count(*)::int as n from invoice_items where job_id = $1", [id]),
        purchases: await countJobRef(sql, "select count(*)::int as n from purchase_items where job_id = $1", [id]),
        creditNotes: await countJobRef(sql, "select count(*)::int as n from credit_notes where job_id = $1", [id]),
        debitNotes: await countJobRef(sql, "select count(*)::int as n from debit_notes where job_id = $1", [id]),
        vouchers: await countJobRef(
          sql,
          `select count(*)::int as n from voucher_lines l
           left join vouchers v on v.id = l.voucher_id
           where l.job_id = $1 and coalesce(v.source_type, '') <> 'JobExpense'
             and coalesce(v.reversal_of, '') = '' and coalesce(v.reversed_by, '') = ''`,
          [id],
        ),
        billing: await countJobRef(sql, "select count(*)::int as n from job_billing where job_id = $1 and company_id = $2 and status = 'posted'", [id, COMPANY]),
        expenses: await countJobRef(
          sql,
          `select count(*)::int as n from vouchers
           where source_type = 'JobExpense' and source_id = $1
             and coalesce(reversal_of, '') = '' and coalesce(reversed_by, '') = ''`,
          [id],
        ),
        hours: await countJobRef(sql, "select count(*)::int as n from job_hours where job_id = $1 and company_id = $2", [id, COMPANY]),
        variations: await countJobRef(sql, "select count(*)::int as n from job_variations where job_id = $1 and company_id = $2", [id, COMPANY]),
      };
      const reason = jobDeleteRefusal(jobNo, name, counts);
      if (reason) throw new Error(reason);
      return await finishJobRemoval(sql, staff, { id, jobNo, name });
    });
  });

export const getJob = createServerFn({ method: "GET", serial: true, name: "jobs.getJob" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "jobs", "view");
    const access = await assertJobWork(sql);
    const rows = await sql.query<Record<string, unknown>>(
      `select j.*, c.name as customer_name from jobs j left join customers c on c.id = j.customer_id where j.id = $1 and j.company_id = $2`,
      [data.id, COMPANY],
    );
    if (!rows[0]) throw new Error("Job not found");
    if (rows[0].archived_at) throw new Error("This job was removed from active Jobs.");
    await withTx(sql, async () => {
      const archived = await repairStaleJobBilling(sql, data.id);
      if (archived.length) {
        await writeAudit(sql, staff, {
          action: "REPAIR_JOB_BILLING",
          entityType: "Job",
          entityId: data.id,
          entityNo: asStr(rows[0].job_no),
          notes: `Moved ${archived.length} inactive billing row(s) out of the active job: ${archived.join(", ")}`,
          newData: { ids: archived },
        });
      }
    });
    const variations = await sql.query<Record<string, unknown>>(
      "select * from job_variations where job_id = $1 and company_id = $2 order by variation_date, created_at",
      [data.id, COMPANY],
    );
    const billing = await sql.query<Record<string, unknown>>(
      `select b.*, i.invoice_no, cn.credit_note_no
       from job_billing b
       left join invoices i on i.id = b.invoice_id
       left join credit_notes cn on cn.id = b.credit_note_id
       where b.job_id = $1 and b.company_id = $2 and b.status = 'posted'
       order by b.sequence_no, b.created_at`,
      [data.id, COMPANY],
    );
    const hours = await sql.query<Record<string, unknown>>(
      "select * from job_hours where job_id = $1 and company_id = $2 order by work_date desc",
      [data.id, COMPANY],
    );
    const lines = await sql.query<Record<string, unknown>>(
      `select l.account_code, l.account_name, l.debit, l.credit, l.narration, l.job_id,
              v.id as voucher_id, v.voucher_date, v.ref_no, v.source_type, v.source_id, a.type as account_type
       from voucher_lines l
       join vouchers v on v.id = l.voucher_id
       left join accounts a on a.code = l.account_code
       where l.job_id = $1
         and coalesce(v.reversal_of, '') = ''
         and coalesce(v.reversed_by, '') = ''
       order by v.voucher_date, v.created_at, v.entry_no`,
      [data.id],
    );
    const journalLines: JobJournalLine[] = lines.map((r) => ({
      jobId: asStr(r.job_id),
      accountCode: asStr(r.account_code),
      accountType: asStr(r.account_type),
      debit: asNum(r.debit),
      credit: asNum(r.credit),
      sourceType: r.source_type ? asStr(r.source_type) : "",
    }));
    const totals = summarizeJobLines(journalLines);
    const variationSum = money(variations.reduce((s, r) => s + asNum(r.amount), 0));
    const revised = revisedContract(asNum(rows[0].contract_value), variationSum);
    const contract = await loadJobContractPosition(sql, data.id);
    const billedAmount = contract.billed;
    const billedPct = contract.percent;
    const hourMemo = money(hours.reduce((s, r) => s + asNum(r.hours) * asNum(r.cost_rate), 0));
    const overhead = access.prefs.enableOverhead && !access.prefs.overheadPosts
      ? money(totals.expense * (access.prefs.overheadRate || 0) / 100)
      : 0;
    return {
      job: mapJob(rows[0]),
      prefs: access.prefs,
      variations: variations.map((r) => ({
        id: asStr(r.id),
        date: dateKey(r.variation_date),
        amount: asNum(r.amount),
        notes: r.notes ? asStr(r.notes) : "",
      })),
      billing: billing.map((r) => ({
        id: asStr(r.id),
        invoiceId: r.invoice_id ? asStr(r.invoice_id) : "",
        invoiceNo: r.invoice_no ? asStr(r.invoice_no) : "",
        creditNoteId: r.credit_note_id ? asStr(r.credit_note_id) : "",
        creditNoteNo: r.credit_note_no ? asStr(r.credit_note_no) : "",
        percent: asNum(r.billing_percentage),
        amount: asNum(r.billing_amount),
        date: r.billing_date ? asStr(r.billing_date).slice(0, 10) : "",
        status: asStr(r.status),
      })),
      hours: hours.map((r) => ({
        id: asStr(r.id),
        employeeName: r.employee_name ? asStr(r.employee_name) : "",
        date: dateKey(r.work_date),
        hours: asNum(r.hours),
        costRate: asNum(r.cost_rate),
        notes: r.notes ? asStr(r.notes) : "",
      })),
      ledger: lines.map((r) => ({
        date: asStr(r.voucher_date).slice(0, 10),
        ref: r.ref_no ? asStr(r.ref_no) : "",
        sourceType: r.source_type ? asStr(r.source_type) : "",
        sourceId: r.source_id ? asStr(r.source_id) : "",
        voucherId: r.voucher_id ? asStr(r.voucher_id) : "",
        account: asStr(r.account_code),
        accountName: asStr(r.account_name),
        debit: asNum(r.debit),
        credit: asNum(r.credit),
        narration: r.narration ? asStr(r.narration) : "",
        bucket: classifyJobLine({
          jobId: data.id,
          accountCode: asStr(r.account_code),
          accountType: asStr(r.account_type),
          accountRole: asStr(r.account_code) === "4000" ? "FIXED_ASSET" : asStr(r.account_code) === "3000" ? "INVENTORY" : "",
          debit: asNum(r.debit),
          credit: asNum(r.credit),
          sourceType: r.source_type ? asStr(r.source_type) : "",
        }),
      })),
      summary: {
        revised,
        variationSum,
        billedAmount,
        billedPct,
        unbilled: contract.unbilled,
        overbilled: contract.overbilled,
        directBilled: contract.directBilled,
        percentageBilled: contract.percentageBilled,
        contractCredits: contract.credits,
        ...totals,
        hourMemo,
        overheadMemo: overhead,
      },
    };
  });

export const addJobVariation = createServerFn({ method: "POST", name: "jobs.addJobVariation" })
  .middleware([authMiddleware])
  .validator((d: { jobId: string; amount: number; notes?: string; date?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "jobs", "edit");
    const access = await assertJobWork(sql);
    if (!access.prefs.allowVariations) throw new Error("Contract variations are switched off");
    const amount = money(data.amount);
    if (!amount) throw new Error("Enter a variation amount");
    await withTx(sql, async () => {
      await assertOpenJobs(sql, [data.jobId]);
      await lockJob(sql, data.jobId);
      const jobs = await sql.query<{ contract_value: number }>(
        "select contract_value from jobs where id = $1 and company_id = $2",
        [data.jobId, COMPANY],
      );
      if (!jobs[0]) throw new Error("Job not found");
      const variations = await variationTotal(sql, data.jobId);
      const revised = revisedContract(asNum(jobs[0].contract_value), money(variations + amount));
      const billed = await postedBilling(sql, data.jobId);
      if (revised + 0.009 < billed.amount) {
        throw new Error("This variation would put the contract below billing already posted.");
      }
      await sql.query(
        `insert into job_variations (id, company_id, job_id, variation_date, amount, notes) values ($1,$2,$3,$4,$5,$6)`,
        [nid(), COMPANY, data.jobId, data.date || new Date().toISOString().slice(0, 10), amount, data.notes || null],
      );
      await writeAudit(sql, staff, {
        action: "JOB_VARIATION",
        entityType: "Job",
        entityId: data.jobId,
        amount,
        notes: data.notes,
        oldData: { contract: asNum(jobs[0].contract_value), variations },
        newData: { revised, variation: amount },
      });
    });
    return { ok: true };
  });

export const addJobHours = createServerFn({ method: "POST", name: "jobs.addJobHours" })
  .middleware([authMiddleware])
  .validator((d: { jobId: string; employeeName: string; date?: string; hours: number; costRate: number; notes?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "jobs", "add");
    const access = await assertJobWork(sql);
    if (!access.prefs.enableHours) throw new Error("Employee hour costing is switched off");
    if (access.prefs.labourMethod === "payroll") {
      throw new Error("Labour cost comes from payroll. These hours are not posted.");
    }
    await assertOpenJobs(sql, [data.jobId]);
    const hours = Number(data.hours) || 0;
    if (!(hours > 0)) throw new Error("Hours must be greater than zero");
    const rate = money(data.costRate);
    const memo = true;
    await withTx(sql, async () => {
      await sql.query(
        `insert into job_hours (id, company_id, job_id, employee_name, work_date, hours, cost_rate, notes) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [nid(), COMPANY, data.jobId, data.employeeName || null, data.date || new Date().toISOString().slice(0, 10), hours, rate, data.notes || null],
      );
      await writeAudit(sql, staff, {
        action: "JOB_HOURS",
        entityType: "Job",
        entityId: data.jobId,
        amount: money(hours * rate),
        notes: memo
          ? `${data.employeeName || "Employee"} ${hours} h. Not posted to the ledger.`
          : `${data.employeeName || "Employee"} ${hours} h.`,
        newData: { employeeName: data.employeeName || "", hours, costRate: rate, memo },
      });
    });
    return { ok: true, memo };
  });

export const addJobExpense = createServerFn({ method: "POST", name: "jobs.addJobExpense" })
  .middleware([authMiddleware])
  .validator((d: { jobId: string; amount: number; date?: string; expenseAccount?: string; cashAccount?: string; narration?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "jobs", "add");
    const access = await assertJobWork(sql);
    if (!access.prefs.enableDirectExpense) throw new Error("Direct job expenses are switched off");
    await assertOpenJobs(sql, [data.jobId]);
    const amount = money(data.amount);
    if (!(amount > 0)) throw new Error("Amount must be greater than zero");
    const expense = String(data.expenseAccount || access.prefs.expenseAccount).trim();
    const cash = String(data.cashAccount || "").trim();
    if (!cash) throw new Error("Select the cash or bank account");
    await assertJobAccount(sql, expense, "EXPENSE");
    await assertJobAccount(sql, cash, "ASSET");
    const date = data.date || new Date().toISOString().slice(0, 10);
    const job = await sql.query<{ job_no: string }>("select job_no from jobs where id = $1 and company_id = $2", [data.jobId, COMPANY]);
    const ref = job[0] ? asStr(job[0].job_no) : "";
    const posted = await withTx(sql, async () => {
      const voucher = await postJournalEntry(sql, {
        date,
        voucherType: "JOURNAL",
        refNo: ref,
        narration: data.narration || `Job expense ${ref}`,
        sourceType: "JobExpense",
        sourceId: data.jobId,
        createdBy: staff.name,
        lines: [
          { code: expense, debit: amount, narration: data.narration || "Job expense", jobId: data.jobId },
          { code: cash, credit: amount, narration: "Cash/Bank" },
        ],
      });
      await writeAudit(sql, staff, {
        action: "JOB_EXPENSE",
        entityType: "Job",
        entityId: data.jobId,
        entityNo: ref,
        amount,
        notes: data.narration || "",
        newData: { expense, cash, journalId: voucher.id },
      });
      return voucher;
    });
    return { id: posted.id };
  });

async function assertJobAccount(sql: Sql, code: string, type: "EXPENSE" | "ASSET") {
  const rows = await sql.query<{ code: string; type: string; is_active: boolean | null }>(
    "select code, type, is_active from accounts where lower(code) = lower($1) limit 1",
    [code],
  );
  if (!rows[0]) throw new Error(type === "EXPENSE" ? "Job expense account is not valid" : "Payment account is not valid");
  if (rows[0].is_active === false) throw new Error("That account is inactive");
  if (String(rows[0].type || "").toUpperCase() !== type) {
    throw new Error(type === "EXPENSE" ? "Job expense account must be an expense account" : "Payment account must be a cash or bank account");
  }
}

export const listJobAccounts = createServerFn({ method: "GET", name: "jobs.listJobAccounts" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "jobs", "view");
    const rows = await sql.query<{ code: string; name: string; type: string }>(
      `select code, name, type from accounts
       where is_active = true and (type = 'EXPENSE' or (type = 'ASSET' and code like '100%'))
       order by code`,
    );
    return {
      expenses: rows.filter((row) => row.type === "EXPENSE").map((row) => ({ code: row.code, name: row.name })),
      payments: rows.filter((row) => row.type === "ASSET").map((row) => ({ code: row.code, name: row.name })),
    };
  });

type MemoSnap = { employeeName?: string; date?: string; hours?: number; costRate?: number; notes?: string; amount?: number };

function dateKey(v: unknown) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  const s = asStr(v);
  const m = s.match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s.slice(0, 10);
}

function sameMemoText(a: unknown, b: unknown) {
  return asStr(a).trim() === asStr(b).trim();
}

async function safeRows<T>(sql: Sql, query: string, params: unknown[]) {
  try {
    return await sql.query<T>(query, params);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/does not exist|no such|undefined column/i.test(msg)) return [] as T[];
    throw err;
  }
}

async function loadHourRow(sql: Sql, id: string, jobId: string) {
  const rows = await sql.query<Record<string, unknown>>(
    "select * from job_hours where id = $1 and job_id = $2 and company_id = $3",
    [id, jobId, COMPANY],
  );
  if (!rows[0]) throw new Error("Hours row not found on this job");
  return rows[0];
}

function hourMatches(row: Record<string, unknown>, expected: MemoSnap | undefined) {
  if (!expected) return false;
  return sameMemoText(row.employee_name, expected.employeeName)
    && dateKey(row.work_date) === dateKey(expected.date)
    && Math.abs(asNum(row.hours) - asNum(expected.hours)) < 0.0001
    && Math.abs(money(row.cost_rate) - money(expected.costRate)) < 0.0001
    && sameMemoText(row.notes, expected.notes);
}

async function loadVariationRow(sql: Sql, id: string, jobId: string) {
  const rows = await sql.query<Record<string, unknown>>(
    "select * from job_variations where id = $1 and job_id = $2 and company_id = $3",
    [id, jobId, COMPANY],
  );
  if (!rows[0]) throw new Error("Variation not found on this job");
  return rows[0];
}

function variationMatches(row: Record<string, unknown>, expected: MemoSnap | undefined) {
  if (!expected) return false;
  return dateKey(row.variation_date) === dateKey(expected.date)
    && Math.abs(money(row.amount) - money(expected.amount)) < 0.0001
    && sameMemoText(row.notes, expected.notes);
}

const REMOVAL_VAT_NOTE = "These books do not store a filed VAT period. VAT reports use live invoices and credit notes. This action does not change VAT, stock, customer balances or the ledger. Printed or exported copies are not deleted.";

function removalOutcomeLabel(outcome: "blocked" | "delete-active" | "archive-with-history") {
  if (outcome === "delete-active") return "Deleted from active Jobs";
  if (outcome === "archive-with-history") return "Archived with accounting history";
  return "";
}

async function loadJobRemoval(sql: Sql, jobId: string) {
  const jobs = await sql.query<Record<string, unknown>>(
    `select j.*, c.name as customer_name
     from jobs j left join customers c on c.id = j.customer_id
     where j.id = $1 and j.company_id = $2`,
    [jobId, COMPANY],
  );
  if (!jobs[0]) throw new Error("Job not found");
  if (jobs[0].archived_at) throw new Error("This job was removed from active Jobs.");
  const jobNo = asStr(jobs[0].job_no);
  const name = asStr(jobs[0].name);
  const hours = await safeRows<Record<string, unknown>>(
    sql,
    "select * from job_hours where job_id = $1 and company_id = $2 order by work_date, created_at",
    [jobId, COMPANY],
  );
  const variations = await safeRows<Record<string, unknown>>(
    sql,
    "select * from job_variations where job_id = $1 and company_id = $2 order by variation_date, created_at",
    [jobId, COMPANY],
  );
  const invoices = await safeRows<Record<string, unknown>>(
    sql,
    `select i.id, i.invoice_no, i.total_amount,
       (select count(*)::int from invoice_items o
         where o.invoice_id = i.id and coalesce(o.job_id, '') <> '' and o.job_id <> $1) as other_jobs
     from invoices i
     where exists (select 1 from invoice_items ii where ii.invoice_id = i.id and ii.job_id = $1)
     order by i.invoice_no`,
    [jobId],
  );
  const purchases = await safeRows<Record<string, unknown>>(
    sql,
    `select p.id, p.purchase_no, p.supplier_inv_no, p.total_amount,
       (select count(*)::int from purchase_items o
         where o.purchase_id = p.id and coalesce(o.job_id, '') <> '' and o.job_id <> $1) as other_jobs
     from purchases p
     where exists (select 1 from purchase_items pi where pi.purchase_id = p.id and pi.job_id = $1)
     order by p.purchase_no`,
    [jobId],
  );
  const creditByJob = await safeRows<Record<string, unknown>>(
    sql,
    "select id, credit_note_no, amount from credit_notes where job_id = $1 order by credit_note_no",
    [jobId],
  );
  const creditByInvoice = await safeRows<Record<string, unknown>>(
    sql,
    `select id, credit_note_no, amount from credit_notes
     where invoice_id in (select invoice_id from invoice_items where job_id = $1)
     order by credit_note_no`,
    [jobId],
  );
  const creditMap = new Map<string, Record<string, unknown>>();
  for (const row of [...creditByJob, ...creditByInvoice]) creditMap.set(asStr(row.id), row);
  const creditNotes = [...creditMap.values()];
  const debitByJob = await safeRows<Record<string, unknown>>(
    sql,
    "select id, debit_note_no, amount from debit_notes where job_id = $1 order by debit_note_no",
    [jobId],
  );
  const debitByPurchase = await safeRows<Record<string, unknown>>(
    sql,
    `select id, debit_note_no, amount from debit_notes
     where purchase_id in (select purchase_id from purchase_items where job_id = $1)
     order by debit_note_no`,
    [jobId],
  );
  const debitMap = new Map<string, Record<string, unknown>>();
  for (const row of [...debitByJob, ...debitByPurchase]) debitMap.set(asStr(row.id), row);
  const debitNotes = [...debitMap.values()];
  const receipts = await safeRows<Record<string, unknown>>(
    sql,
    `select r.id, r.receipt_no, r.amount
     from receipts r
     where r.invoice_id in (select invoice_id from invoice_items where job_id = $1)
     order by r.receipt_no`,
    [jobId],
  );
  const payDirect = await safeRows<Record<string, unknown>>(
    sql,
    `select p.id, p.payment_no, p.amount
     from vendor_payments p
     where p.purchase_id in (select purchase_id from purchase_items where job_id = $1)`,
    [jobId],
  );
  const payAlloc = await safeRows<Record<string, unknown>>(
    sql,
    `select p.id, p.payment_no, p.amount
     from vendor_payments p
     join vendor_payment_allocations a on a.payment_id = p.id
     where a.purchase_id in (select purchase_id from purchase_items where job_id = $1)`,
    [jobId],
  );
  const payMap = new Map<string, Record<string, unknown>>();
  for (const row of [...payDirect, ...payAlloc]) payMap.set(asStr(row.id), row);
  const supplierPayments = [...payMap.values()];
  const liveVoucher = "and coalesce(v.reversal_of, '') = '' and coalesce(v.reversed_by, '') = ''";
  const expenses = await safeRows<Record<string, unknown>>(
    sql,
    `select v.id, v.ref_no, v.source_id, v.source_type,
       coalesce((select sum(l.debit) from voucher_lines l where l.voucher_id = v.id and l.job_id = $1), 0) as amount
     from vouchers v
     where v.source_type = 'JobExpense' and v.source_id = $1
       and coalesce(v.reversal_of, '') = '' and coalesce(v.reversed_by, '') = ''
     order by v.ref_no`,
    [jobId],
  );
  const payroll = await safeRows<Record<string, unknown>>(
    sql,
    `select distinct v.id, v.ref_no, v.source_id, v.source_type
     from vouchers v
     join voucher_lines l on l.voucher_id = v.id
     where l.job_id = $1 and v.source_type = 'PayrollRun' ${liveVoucher}
     order by v.ref_no`,
    [jobId],
  );
  const manuals = await safeRows<Record<string, unknown>>(
    sql,
    `select distinct v.id, v.ref_no, v.source_id, v.source_type
     from vouchers v
     join voucher_lines l on l.voucher_id = v.id
     where l.job_id = $1 ${liveVoucher}
       and coalesce(v.source_type, '') not in ('Invoice','Purchase','CreditNote','DebitNote','Receipt','VendorPayment','JobExpense','PayrollRun')
     order by v.ref_no`,
    [jobId],
  );
  const billingRows = await safeRows<Record<string, unknown>>(
    sql,
    `select b.*,
       case when b.invoice_id is null or b.invoice_id = '' or i.id is not null then 1 else 0 end as invoice_exists,
       case when b.credit_note_id is null or b.credit_note_id = '' or c.id is not null then 1 else 0 end as credit_exists
     from job_billing b
     left join invoices i on i.id = b.invoice_id
     left join credit_notes c on c.id = b.credit_note_id
     where b.company_id = $1 and b.job_id = $2`,
    [COMPANY, jobId],
  );
  let liveBilling = 0;
  let staleBilling = 0;
  for (const row of billingRows) {
    const reason = staleJobBillingReason({
      status: asStr(row.status),
      invoiceId: row.invoice_id ? asStr(row.invoice_id) : "",
      invoiceExists: asNum(row.invoice_exists) === 1,
      creditNoteId: row.credit_note_id ? asStr(row.credit_note_id) : "",
      creditNoteExists: asNum(row.credit_exists) === 1,
    });
    if (reason) staleBilling += 1;
    else liveBilling += 1;
  }
  const historicalVouchers = await countJobRef(sql, "select count(*)::int as n from voucher_lines where job_id = $1", [jobId]);
  const docRefs = [
    ...invoices.map((row) => asStr(row.invoice_no)),
    ...purchases.map((row) => asStr(row.purchase_no)),
    ...creditNotes.map((row) => asStr(row.credit_note_no)),
    ...debitNotes.map((row) => asStr(row.debit_note_no)),
  ].filter(Boolean);
  let stockMoves = 0;
  if (docRefs.length) {
    const ph = docRefs.map((_, i) => `$${i + 1}`).join(",");
    stockMoves = await countJobRef(sql, `select count(*)::int as n from stock_movements where reference in (${ph})`, docRefs);
  }
  const sharedInvoices = invoices.filter((row) => asNum(row.other_jobs) > 0).length;
  const plan = jobRemovalPlan({
    invoices: invoices.length,
    sharedInvoices,
    purchases: purchases.length,
    creditNotes: creditNotes.length,
    debitNotes: debitNotes.length,
    receipts: receipts.length,
    supplierPayments: supplierPayments.length,
    expenses: expenses.length,
    otherVouchers: payroll.length + manuals.length,
    liveBilling,
    historicalVouchers,
  });
  const link = (row: Record<string, unknown>, noKey: string, href: string, shared = false, note = "") => ({
    id: asStr(row.id),
    no: asStr(row[noKey]),
    amount: asNum(row.amount ?? row.total_amount),
    href,
    shared,
    note,
  });
  return {
    job: {
      id: jobId,
      jobNo,
      name,
      customerName: jobs[0].customer_name ? asStr(jobs[0].customer_name) : "",
      status: asStr(jobs[0].status) || "Active",
    },
    hours: hours.map((row) => ({
      id: asStr(row.id),
      employeeName: row.employee_name ? asStr(row.employee_name) : "",
      date: dateKey(row.work_date),
      hours: asNum(row.hours),
      costRate: asNum(row.cost_rate),
      notes: row.notes ? asStr(row.notes) : "",
    })),
    variations: variations.map((row) => ({
      id: asStr(row.id),
      date: dateKey(row.variation_date),
      amount: asNum(row.amount),
      notes: row.notes ? asStr(row.notes) : "",
    })),
    invoices: invoices.map((row) => link(
      row,
      "invoice_no",
      `/invoices/${asStr(row.id)}`,
      asNum(row.other_jobs) > 0,
      asNum(row.other_jobs) > 0 ? "Shared with another job. Deleting this job will not remove it." : "Delete the invoice on its own screen first.",
    )),
    purchases: purchases.map((row) => ({
      ...link(
        row,
        "purchase_no",
        `/purchases/${asStr(row.id)}`,
        asNum(row.other_jobs) > 0,
        asNum(row.other_jobs) > 0 ? "Shared with another job. Deleting this job will not remove it." : "Delete the purchase on its own screen first.",
      ),
      no: supplierBillLabel(row.supplier_inv_no),
    })),
    creditNotes: creditNotes.map((row) => link(row, "credit_note_no", `/credit-notes/${asStr(row.id)}`, false, "Delete the credit note on its own screen first.")),
    debitNotes: debitNotes.map((row) => link(row, "debit_note_no", `/debit-notes/${asStr(row.id)}`, false, "Delete the debit note on its own screen first.")),
    receipts: receipts.map((row) => link(row, "receipt_no", `/receipts/${asStr(row.id)}`, false, "Delete this receipt before its invoice.")),
    supplierPayments: supplierPayments.map((row) => link(row, "payment_no", `/vendor-payments/${asStr(row.id)}`, false, "Delete this supplier payment before its purchase.")),
    expenses: expenses.map((row) => link(row, "ref_no", `/journals?open=${encodeURIComponent(asStr(row.id))}`, false, "Reverse this journal from the journal screen. The job screen will not delete it.")),
    payroll: payroll.map((row) => ({
      ...link(row, "ref_no", row.source_id ? `/payroll/${asStr(row.source_id)}` : `/journals?open=${encodeURIComponent(asStr(row.id))}`, false, "Payroll is not removed with the job."),
      no: asStr(row.ref_no) || "Payroll",
    })),
    manuals: manuals.map((row) => link(
      row,
      "ref_no",
      `/journals?open=${encodeURIComponent(asStr(row.id))}`,
      false,
      `${asStr(row.source_type) || "Journal"} stays. Open it and correct it there.`,
    )),
    liveBilling,
    staleBilling,
    historicalVouchers,
    stockMoves,
    stockNote: stockMoves
      ? `${stockMoves} stock movement(s) use a document number on this job. Stock follows that document and is not deleted here.`
      : "No stock movement is referenced by this job's live document numbers.",
    vatNote: REMOVAL_VAT_NOTE,
    blockers: plan.blockers,
    outcome: plan.outcome,
    outcomeLabel: removalOutcomeLabel(plan.outcome),
    removes: plan.outcome === "blocked" ? null : {
      hours: hours.length,
      variations: variations.length,
      staleBilling,
      accountingDocuments: 0,
    },
  };
}

export const updateJobHours = createServerFn({ method: "POST", name: "jobs.updateJobHours" })
  .middleware([authMiddleware])
  .validator((d: { id: string; jobId: string; employeeName?: string; date?: string; hours?: number; costRate?: number; notes?: string; expected?: MemoSnap }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "jobs", "edit");
    await assertJobWork(sql);
    const id = String(data.id || "").trim();
    const jobId = String(data.jobId || "").trim();
    const hours = Number(data.hours) || 0;
    if (!(hours > 0)) throw new Error("Hours must be greater than zero");
    const rate = money(data.costRate);
    const employeeName = String(data.employeeName || "").trim();
    const notes = String(data.notes || "");
    const date = String(data.date || "").slice(0, 10) || new Date().toISOString().slice(0, 10);
    await withTx(sql, async () => {
      await assertOpenJobs(sql, [jobId]);
      const row = await loadHourRow(sql, id, jobId);
      if (!hourMatches(row, data.expected)) throw new Error("This hours row was changed. Reload the job and try again.");
      await sql.query(
        `update job_hours set employee_name = $1, work_date = $2, hours = $3, cost_rate = $4, notes = $5
         where id = $6 and job_id = $7 and company_id = $8`,
        [employeeName || null, date, hours, rate, notes || null, id, jobId, COMPANY],
      );
      await writeAudit(sql, staff, {
        action: "UPDATE_JOB_HOURS",
        entityType: "Job",
        entityId: jobId,
        amount: money(hours * rate),
        notes: `${employeeName || "Employee"} ${hours} h. Memo only. Not posted to the ledger.`,
        oldData: {
          id,
          employeeName: row.employee_name ? asStr(row.employee_name) : "",
          date: dateKey(row.work_date),
          hours: asNum(row.hours),
          costRate: asNum(row.cost_rate),
          notes: row.notes ? asStr(row.notes) : "",
        },
        newData: { id, employeeName, date, hours, costRate: rate, notes, memo: true },
      });
    });
    return { ok: true };
  });

export const deleteJobHours = createServerFn({ method: "POST", name: "jobs.deleteJobHours" })
  .middleware([authMiddleware])
  .validator((d: { id: string; jobId: string; expected?: MemoSnap; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const staff = await requireModule(sql, context.userId, "jobs", "delete");
    await assertJobWork(sql);
    const id = String(data.id || "").trim();
    const jobId = String(data.jobId || "").trim();
    await withTx(sql, async () => {
      const row = await loadHourRow(sql, id, jobId);
      if (!hourMatches(row, data.expected)) throw new Error("This hours row was changed. Reload the job and try again.");
      const jobs = await sql.query<{ status: string; job_no: string }>(
        "select status, job_no from jobs where id = $1 and company_id = $2",
        [jobId, COMPANY],
      );
      if (!jobs[0]) throw new Error("Job not found");
      await sql.query("delete from job_hours where id = $1 and job_id = $2 and company_id = $3", [id, jobId, COMPANY]);
      const closed = jobStatusLocks(asStr(jobs[0].status));
      await writeAudit(sql, staff, {
        action: "DELETE_JOB_HOURS",
        entityType: "Job",
        entityId: jobId,
        entityNo: asStr(jobs[0].job_no),
        amount: money(asNum(row.hours) * asNum(row.cost_rate)),
        notes: closed
          ? "Closed-job memo correction. Hours row removed. Not posted to the ledger."
          : "Hours row removed. Not posted to the ledger.",
        oldData: {
          id,
          employeeName: row.employee_name ? asStr(row.employee_name) : "",
          date: dateKey(row.work_date),
          hours: asNum(row.hours),
          costRate: asNum(row.cost_rate),
          notes: row.notes ? asStr(row.notes) : "",
        },
        newData: { id, removed: true, memo: true, closed },
      });
    });
    return { ok: true };
  });

async function assertVariationFits(sql: Sql, jobId: string, nextTotal: number) {
  const jobs = await sql.query<{ contract_value: number }>(
    "select contract_value from jobs where id = $1 and company_id = $2",
    [jobId, COMPANY],
  );
  if (!jobs[0]) throw new Error("Job not found");
  const revised = revisedContract(asNum(jobs[0].contract_value), nextTotal);
  const billed = await postedBilling(sql, jobId);
  if (revised + 0.009 < billed.amount) {
    throw new Error("This variation would put the contract below billing already posted.");
  }
  return { contract: asNum(jobs[0].contract_value), revised, billed: billed.amount };
}

export const updateJobVariation = createServerFn({ method: "POST", name: "jobs.updateJobVariation" })
  .middleware([authMiddleware])
  .validator((d: { id: string; jobId: string; amount?: number; date?: string; notes?: string; expected?: MemoSnap }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "jobs", "edit");
    const access = await assertJobWork(sql);
    if (!access.prefs.allowVariations) throw new Error("Contract variations are switched off");
    const id = String(data.id || "").trim();
    const jobId = String(data.jobId || "").trim();
    const amount = money(data.amount);
    if (!amount) throw new Error("Enter a variation amount");
    const notes = String(data.notes || "");
    const date = String(data.date || "").slice(0, 10) || new Date().toISOString().slice(0, 10);
    await withTx(sql, async () => {
      await assertOpenJobs(sql, [jobId]);
      await lockJob(sql, jobId);
      const row = await loadVariationRow(sql, id, jobId);
      if (!variationMatches(row, data.expected)) throw new Error("This variation was changed. Reload the job and try again.");
      const current = await variationTotal(sql, jobId);
      const next = money(current - asNum(row.amount) + amount);
      const fit = await assertVariationFits(sql, jobId, next);
      await sql.query(
        "update job_variations set variation_date = $1, amount = $2, notes = $3 where id = $4 and job_id = $5 and company_id = $6",
        [date, amount, notes || null, id, jobId, COMPANY],
      );
      await writeAudit(sql, staff, {
        action: "UPDATE_JOB_VARIATION",
        entityType: "Job",
        entityId: jobId,
        amount,
        notes: "Contract memo only. Posted invoices were not renumbered or recalculated.",
        oldData: { id, amount: asNum(row.amount), date: dateKey(row.variation_date), notes: row.notes ? asStr(row.notes) : "", variations: current },
        newData: { id, amount, date, notes, revised: fit.revised, billed: fit.billed },
      });
    });
    return { ok: true };
  });

export const deleteJobVariation = createServerFn({ method: "POST", name: "jobs.deleteJobVariation" })
  .middleware([authMiddleware])
  .validator((d: { id: string; jobId: string; expected?: MemoSnap; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const staff = await requireModule(sql, context.userId, "jobs", "delete");
    await assertJobWork(sql);
    const id = String(data.id || "").trim();
    const jobId = String(data.jobId || "").trim();
    await withTx(sql, async () => {
      await lockJob(sql, jobId);
      const row = await loadVariationRow(sql, id, jobId);
      if (!variationMatches(row, data.expected)) throw new Error("This variation was changed. Reload the job and try again.");
      const jobs = await sql.query<{ status: string; job_no: string }>(
        "select status, job_no from jobs where id = $1 and company_id = $2",
        [jobId, COMPANY],
      );
      if (!jobs[0]) throw new Error("Job not found");
      const current = await variationTotal(sql, jobId);
      const next = money(current - asNum(row.amount));
      const fit = await assertVariationFits(sql, jobId, next);
      await sql.query("delete from job_variations where id = $1 and job_id = $2 and company_id = $3", [id, jobId, COMPANY]);
      const closed = jobStatusLocks(asStr(jobs[0].status));
      await writeAudit(sql, staff, {
        action: "DELETE_JOB_VARIATION",
        entityType: "Job",
        entityId: jobId,
        entityNo: asStr(jobs[0].job_no),
        amount: asNum(row.amount),
        notes: closed
          ? "Closed-job memo correction. Variation removed. Posted invoices were not changed."
          : "Variation removed. Posted invoices were not changed.",
        oldData: { id, amount: asNum(row.amount), date: dateKey(row.variation_date), notes: row.notes ? asStr(row.notes) : "" },
        newData: { id, removed: true, revised: fit.revised, billed: fit.billed, closed },
      });
    });
    return { ok: true };
  });

export const previewJobRemoval = createServerFn({ method: "POST", name: "jobs.previewJobRemoval" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "jobs", "view");
    if (!isSuperAdminId(staff.user_id)) throw new Error("Only SuperAdmin can review Delete Job and related transactions.");
    await assertJobWork(sql);
    const id = String(data.id || "").trim();
    if (!id) throw new Error("Job not found");
    return loadJobRemoval(sql, id);
  });

export const deleteJobRelated = createServerFn({ method: "POST", name: "jobs.deleteJobRelated" })
  .middleware([authMiddleware])
  .validator((d: { id: string; jobNo: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const pin = String(data.hiSecPin || "");
    await requireHiSec(sql, context.userId, pin);
    const staff = await requireModule(sql, context.userId, "jobs", "delete");
    if (!isSuperAdminId(staff.user_id)) throw new Error("Only SuperAdmin can delete a job and its related memo records.");
    await assertJobWork(sql);
    const id = String(data.id || "").trim();
    const typed = String(data.jobNo || "").trim();
    if (!id) throw new Error("Job not found");
    return await withTx(sql, async () => {
      await lockJob(sql, id);
      const plan = await loadJobRemoval(sql, id);
      if (typed !== plan.job.jobNo) {
        throw new Error(`Type ${plan.job.jobNo} exactly to confirm. Nothing was changed.`);
      }
      if (plan.blockers.length) {
        throw new Error(`Nothing was changed. This job still has ${plan.blockers.join(", ")}. Open each source document and use its own delete. A shared document is not removed from the job screen.`);
      }
      const hourRows = await sql.query<{ id: string }>(
        "select id from job_hours where job_id = $1 and company_id = $2",
        [id, COMPANY],
      );
      const variationRows = await sql.query<{ id: string }>(
        "select id from job_variations where job_id = $1 and company_id = $2",
        [id, COMPANY],
      );
      await sql.query("delete from job_hours where job_id = $1 and company_id = $2", [id, COMPANY]);
      await sql.query("delete from job_variations where job_id = $1 and company_id = $2", [id, COMPANY]);
      const archived = await repairStaleJobBilling(sql, id);
      const again = await loadJobRemoval(sql, id);
      if (again.blockers.length) {
        throw new Error(`Nothing was changed. This job still has ${again.blockers.join(", ")}.`);
      }
      const outcome = await finishJobRemoval(sql, staff, { id, jobNo: plan.job.jobNo, name: plan.job.name });
      await writeAudit(sql, staff, {
        action: "DELETE_JOB_RELATED",
        entityType: "Job",
        entityId: id,
        entityNo: plan.job.jobNo,
        notes: `Removed ${hourRows.length} memo hour row(s), ${variationRows.length} variation(s) and ${archived.length} inactive billing row(s). No invoice, purchase, receipt or journal was deleted. ${outcome.outcome}.`,
        oldData: {
          hours: hourRows.map((row) => asStr(row.id)),
          variations: variationRows.map((row) => asStr(row.id)),
          staleBilling: archived,
        },
        newData: { outcome: outcome.outcome, accountingDocuments: 0 },
      });
      return outcome;
    });
  });

export { assertOpenJobs };
