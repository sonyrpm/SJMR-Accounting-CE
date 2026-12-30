import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import { requireModule } from "@/lib/staff";
import { groupDueReport, type DueDoc, type DueFilter } from "@/lib/due-report";

function filterOf(data: DueFilter | undefined): DueFilter {
  return {
    partyIds: Array.isArray(data?.partyIds) ? data!.partyIds.map(String) : [],
    from: String(data?.from || ""),
    to: String(data?.to || ""),
    status: data?.status === "unpaid" || data?.status === "partial" ? data.status : "all",
    due: data?.due === "overdue" || data?.due === "notyet" ? data.due : "all",
    q: String(data?.q || ""),
  };
}

type SqlLike = Awaited<ReturnType<typeof appSql>>;

/**
 * Fix 706: leave out, in SQL, documents the due list always drops: a balance this small rounds to zero, so groupDueReport skips it
 * and does not count it as a discrepancy (it keeps balances that round above 0.009 and counts those below -0.009). Every other
 * document still goes through groupDueReport unchanged, so the report, its totals and its counts are the same.
 */
const OPEN_WITH_BALANCE = "status not in ('CANCELLED', 'DRAFT', 'VOID', 'REVERSED') and abs(coalesce(balance, 0)) > 0.004";

/**
 * Fix 406: saved due dates by document id. Read separately so a book opened before migration 0113 still shows its due list
 * (every due date is then unknown, as before).
 */
async function dueDatesOf(sql: SqlLike, table: "invoices" | "purchases"): Promise<Map<string, string>> {
  const has = await sql.query<Record<string, unknown>>(
    "select 1 from information_schema.columns where table_schema = current_schema() and table_name = $1 and column_name = 'due_date'",
    [table],
  );
  if (!has.length) return new Map();
  // Fix 706: only the open documents the due list can show (same filter as the rows below).
  const rows = await sql.query<Record<string, unknown>>(
    `select id, due_date::text as due_date from ${table} where due_date is not null and ${OPEN_WITH_BALANCE}`,
  );
  return new Map(rows.map((r) => [asStr(r.id), asStr(r.due_date).slice(0, 10)]));
}

/** Open (not cancelled / draft / void / reversed) invoices as due-list rows. Fix 123: the dashboard cards read the same rows. */
export async function loadDueInvoiceDocs(sql: SqlLike): Promise<DueDoc[]> {
  const rows = await sql.query<Record<string, unknown>>(
    `select i.id, i.invoice_no, i.invoice_date::text as invoice_date, i.total_amount, i.paid_amount, i.credit_amount, i.balance, i.status,
            c.id as party_id, coalesce(c.customer_code, '') as party_code, c.name as party_name
     from invoices i join customers c on c.id = i.customer_id
     where i.status not in ('CANCELLED', 'DRAFT', 'VOID', 'REVERSED') and abs(coalesce(i.balance, 0)) > 0.004`,
  );
  const due = await dueDatesOf(sql, "invoices");
  return rows.map((row) => ({
    id: asStr(row.id),
    partyId: asStr(row.party_id),
    partyCode: asStr(row.party_code),
    partyName: asStr(row.party_name),
    number: asStr(row.invoice_no),
    numberMissing: false,
    date: asStr(row.invoice_date).slice(0, 10),
    dueDate: due.get(asStr(row.id)) || null,
    total: asNum(row.total_amount),
    paid: asNum(row.paid_amount),
    credit: asNum(row.credit_amount),
    outstanding: asNum(row.balance),
    status: asStr(row.status),
  }));
}

/** Open purchase bills as due-list rows (same rows for the dashboard cards). */
export async function loadDueBillDocs(sql: SqlLike): Promise<DueDoc[]> {
  const rows = await sql.query<Record<string, unknown>>(
    `select p.id, p.supplier_inv_no, p.purchase_date::text as purchase_date, p.total_amount, p.paid_amount, coalesce(p.debit_amount, 0) as debit_amount, p.balance, p.status,
            s.id as party_id, coalesce(s.supplier_code, '') as party_code, s.name as party_name
     from purchases p join suppliers s on s.id = p.supplier_id
     where p.status not in ('CANCELLED', 'DRAFT', 'VOID', 'REVERSED') and abs(coalesce(p.balance, 0)) > 0.004`,
  );
  const due = await dueDatesOf(sql, "purchases");
  return rows.map((row) => {
    const number = asStr(row.supplier_inv_no).trim();
    return {
      id: asStr(row.id),
      partyId: asStr(row.party_id),
      partyCode: asStr(row.party_code),
      partyName: asStr(row.party_name),
      number: number || "Supplier number not recorded",
      numberMissing: !number,
      date: asStr(row.purchase_date).slice(0, 10),
      dueDate: due.get(asStr(row.id)) || null,
      total: asNum(row.total_amount),
      paid: asNum(row.paid_amount),
      credit: asNum(row.debit_amount),
      outstanding: asNum(row.balance),
      status: asStr(row.status),
    };
  });
}

export const dueInvoicesReport = createServerFn({ method: "GET", name: "due-reports.dueInvoicesReport" })
  .middleware([authMiddleware])
  .validator((d?: DueFilter) => filterOf(d))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    const docs = await loadDueInvoiceDocs(sql);
    const generatedAt = new Date().toISOString().slice(0, 16).replace("T", " ");
    return groupDueReport(docs, { ...data, asOf: generatedAt.slice(0, 10) }, generatedAt);
  });

export const dueBillsReport = createServerFn({ method: "GET", name: "due-reports.dueBillsReport" })
  .middleware([authMiddleware])
  .validator((d?: DueFilter) => filterOf(d))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    const docs = await loadDueBillDocs(sql);
    const generatedAt = new Date().toISOString().slice(0, 16).replace("T", " ");
    return groupDueReport(docs, { ...data, asOf: generatedAt.slice(0, 10) }, generatedAt);
  });
