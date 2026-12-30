import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { asStr } from "@/lib/app-db";
import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import {
  JOB_REVENUE_NAME,
  PREFERRED_JOB_REVENUE,
  PREFERRED_SERVICE_REVENUE,
  SALES_ACCOUNT,
  SERVICE_REVENUE_NAME,
  pickUnusedRevenueCode,
  suggestLineIncome,
} from "@/lib/income-accounts";
import type { JobSettings } from "@/lib/job-settings";
import { onceSchema } from "@/lib/schema-ready";
import { taxAccountCodes } from "@/lib/tax/accounts";

type AccountRow = { code: string; name: string; type: string; is_active: boolean | null; pnl_group?: string | null; id?: string };

const controlCodes = () => new Set(["1000", "11000", "2000", ...taxAccountCodes(), "5000"]);

export async function ensureIncomeSchema(sql: Sql) {
  await onceSchema(sql, "income", async () => {
    await sql.query("alter table accounts add column if not exists pnl_group text");
    await sql.query("alter table jobs add column if not exists income_account text");
    await sql.query("alter table invoice_items add column if not exists income_account text");
    await sql.query("alter table invoice_items add column if not exists income_source text");
  });
}

export async function ensureOperatingRevenue(sql: Sql) {
  await ensureIncomeSchema(sql);
  await sql.query("update accounts set pnl_group = 'operating_revenue' where code = '10000' and coalesce(pnl_group, '') = ''");
  await sql.query("update accounts set pnl_group = 'contra_revenue' where code = '10001' and coalesce(pnl_group, '') = ''");
  const rows = await sql.query<{ code: string; name: string }>("select code, name from accounts");
  const used = rows.map((row) => asStr(row.code));
  const ensureNamed = async (name: string, preferred: string) => {
    const found = rows.find((row) => asStr(row.name).trim().toLowerCase() === name.toLowerCase());
    if (found) {
      await sql.query(
        "update accounts set pnl_group = 'operating_revenue' where code = $1 and coalesce(pnl_group, '') = ''",
        [asStr(found.code)],
      );
      return asStr(found.code);
    }
    const code = pickUnusedRevenueCode(used, preferred);
    used.push(code);
    rows.push({ code, name });
    await sql.query(
      `insert into accounts (id, code, name, type, is_system, is_active, pnl_group)
       values ($1,$2,$3,'REVENUE', false, true, 'operating_revenue')`,
      [nid(), code, name],
    );
    return code;
  };
  return {
    job: await ensureNamed(JOB_REVENUE_NAME, PREFERRED_JOB_REVENUE),
    service: await ensureNamed(SERVICE_REVENUE_NAME, PREFERRED_SERVICE_REVENUE),
  };
}

async function readAccount(sql: Sql, code: string) {
  const rows = await sql.query<AccountRow>(
    "select id, code, name, type, is_active, pnl_group from accounts where lower(code) = lower($1) limit 1",
    [code],
  );
  return rows[0] || null;
}

function isParentBlocked(code: string) {
  return controlCodes().has(code);
}

export async function assertPostableAccount(sql: Sql, code: string, type: "REVENUE" | "EXPENSE", label: string) {
  const clean = String(code || "").trim();
  if (!clean) throw new Error(`${label} is required`);
  const row = await readAccount(sql, clean);
  if (!row) throw new Error(`${label} ${clean} was not found. Choose an account from the list.`);
  if (row.is_active === false) throw new Error(`${label} ${clean} is inactive. Choose an active account.`);
  if (String(row.type || "").toUpperCase() !== type) {
    throw new Error(type === "REVENUE" ? `${label} must be a revenue account` : `${label} must be an expense account`);
  }
  if (type === "REVENUE" && clean === "10001") throw new Error("Sales Returns cannot be used as an income account");
  if (isParentBlocked(asStr(row.code))) throw new Error(`${label} ${clean} is a control account and cannot be posted`);
  try {
    const children = await sql.query<{ n: number }>("select count(*)::int as n from accounts where parent_id = $1", [row.id]);
    if (Number(children[0]?.n || 0) > 0) throw new Error(`${label} ${clean} is a control account and cannot be posted`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/control account/i.test(msg)) throw err;
    if (!/parent_id|does not exist/i.test(msg)) throw err;
  }
  return asStr(row.code);
}

export async function assertJobSettingAccounts(sql: Sql, prefs: JobSettings) {
  await ensureOperatingRevenue(sql);
  await assertPostableAccount(sql, prefs.incomeAccount || SALES_ACCOUNT, "REVENUE", "Default income account");
  await assertPostableAccount(sql, prefs.expenseAccount, "EXPENSE", "Default expense account");
  await assertPostableAccount(sql, prefs.labourAccount, "EXPENSE", "Default labour account");
  await assertPostableAccount(sql, prefs.overheadAccount, "EXPENSE", "Default overhead account");
}

async function listByType(sql: Sql, type: "REVENUE" | "EXPENSE") {
  let rows: AccountRow[];
  try {
    rows = await sql.query<AccountRow>(
      `select a.id, a.code, a.name, a.type, a.is_active
       from accounts a
       where a.is_active = true and a.type = $1
         and not exists (select 1 from accounts c where c.parent_id = a.id)
       order by a.code`,
      [type],
    );
  } catch {
    rows = await sql.query<AccountRow>(
      "select id, code, name, type, is_active from accounts where is_active = true and type = $1 order by code",
      [type],
    );
  }
  return rows
    .filter((row) => !isParentBlocked(asStr(row.code)))
    .filter((row) => type !== "REVENUE" || asStr(row.code) !== "10001")
    .map((row) => ({ code: asStr(row.code), name: asStr(row.name) }));
}

export const listPostableAccounts = createServerFn({ method: "GET", name: "income-accounts.listPostableAccounts" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { appSql } = await import("@/lib/app-db");
    const sql = await appSql();
    const { requireActiveStaff } = await import("@/lib/staff");
    await requireActiveStaff(sql, context.userId);
    await ensureOperatingRevenue(sql);
    return {
      revenue: await listByType(sql, "REVENUE"),
      expense: await listByType(sql, "EXPENSE"),
    };
  });

type IncomeItem = {
  id?: string;
  itemId?: string | null;
  jobId?: string;
  incomeAccount?: string;
  incomeSource?: string;
  incomeExplicit?: boolean;
};

type StoredIncome = { id: string; jobId: string; incomeAccount: string; incomeSource: string };

export async function resolveSavedLineIncome(
  sql: Sql,
  items: IncomeItem[],
  stored: StoredIncome[],
  prefs: JobSettings,
) {
  await ensureOperatingRevenue(sql);
  const jobIds = [...new Set(items.map((item) => String(item.jobId || "").trim()).filter(Boolean))];
  const jobs = new Map<string, { income: string; jobNo: string }>();
  if (jobIds.length) {
    const placeholders = jobIds.map((_, index) => `$${index + 2}`).join(",");
    const rows = await sql.query<{ id: string; job_no: string; income_account: string | null }>(
      `select id, job_no, income_account from jobs where company_id = $1 and id in (${placeholders})`,
      ["company", ...jobIds],
    );
    for (const row of rows) jobs.set(asStr(row.id), { income: row.income_account ? asStr(row.income_account) : "", jobNo: asStr(row.job_no) });
  }
  for (const item of items) {
    const prev = item.id ? stored.find((row) => row.id === item.id) : undefined;
    const prevCode = prev ? (prev.incomeAccount || SALES_ACCOUNT) : "";
    const requested = String(item.incomeAccount || "").trim();
    const jobId = String(item.jobId || "").trim();
    const jobSame = Boolean(prev) && (prev?.jobId || "") === jobId;
    if (item.incomeExplicit && prev && prev.incomeSource === "explicit" && requested === prevCode) {
      item.incomeAccount = prevCode;
      item.incomeSource = "explicit";
      continue;
    }
    if (!item.incomeExplicit && prev && jobSame) {
      item.incomeAccount = prevCode;
      item.incomeSource = prev.incomeSource || "snapshot";
      continue;
    }
    if (item.incomeExplicit) {
      if (!requested) throw new Error("Choose an income account for this invoice line");
      const code = await assertPostableAccount(sql, requested, "REVENUE", "Line income account");
      item.incomeAccount = code;
      item.incomeSource = "explicit";
      continue;
    }
    const job = jobId ? jobs.get(jobId) : undefined;
    if (jobId && !job) throw new Error("Job is not in this company");
    const savedJobAccount = job?.income || "";
    if (savedJobAccount) {
      const row = await readAccount(sql, savedJobAccount);
      const active = Boolean(row) && row?.is_active !== false && String(row?.type || "").toUpperCase() === "REVENUE" && !isParentBlocked(savedJobAccount);
      if (!active) {
        throw new Error(`${job?.jobNo || "This job"} has an income account that is not active. Open the job and choose a valid income account, or pick a valid income account on the invoice line.`);
      }
    }
    const suggested = suggestLineIncome({
      itemId: item.itemId,
      jobId,
      jobAccount: savedJobAccount,
      jobDefault: prefs.incomeAccount || SALES_ACCOUNT,
    });
    if (suggested.source === "job_default" || suggested.source === "sales") {
      const code = await assertPostableAccount(sql, suggested.code, "REVENUE", suggested.source === "job_default" ? "Default income account" : "Sales account");
      item.incomeAccount = code;
      item.incomeSource = suggested.source;
      continue;
    }
    item.incomeAccount = suggested.code;
    item.incomeSource = suggested.source;
  }
}
