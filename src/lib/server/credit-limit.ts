import type { Sql } from "@/lib/db";
import type { Staff } from "@/lib/types";
import { asDate, asNum, asStr } from "@/lib/app-db";
import { hasPerm } from "@/lib/permissions";
import { writeAudit } from "@/lib/staff";
import { localTodayISO } from "@/lib/utils";
import { creditKey, creditOkOf, creditOverdueDays, creditProblem, creditReasonOk, creditRefusal, creditRuleOf, type CreditOverdue } from "@/lib/credit-limit";

/** Set only by the program itself (POS): what is received together with this invoice, from its final total. Never comes from a request. */
export const PAID_WITH_INVOICE = Symbol("received together with the invoice being saved");

export type CreditPass = { notes: string; customerId: string; name: string } | null;

async function rules(sql: Sql) {
  const row = (await sql.query<{ rule: string | null; late: string | null; days: string | null; cheques: string | null }>(
    `select to_jsonb(s)->>'credit_limit_rule' as rule, to_jsonb(s)->>'credit_overdue_on' as late,
            to_jsonb(s)->>'credit_overdue_days' as days, to_jsonb(s)->>'credit_count_cheques' as cheques from settings s where id = 'company'`,
  ))[0];
  return { rule: creditRuleOf(row?.rule), late: row?.late === "true", days: creditOverdueDays(row?.days), cheques: row?.cheques === "true" };
}

/** Post-dated cheques of the customer that the bank has not cleared yet. */
export async function openChequesOf(sql: Sql, customerId: string): Promise<number> {
  const rows = await sql.query<{ n: number }>(
    "select coalesce(sum(amount), 0)::float8 as n from receipts where customer_id = $1 and upper(coalesce(pdc_status, '')) = 'PENDING'",
    [customerId],
  );
  return asNum(rows[0]?.n);
}

/** The rule and the open cheques the invoice screen shows beside the balance. */
export async function creditFactsFor(sql: Sql, customerId: string): Promise<{ rule: "SHOW" | "WARN" | "STOP"; cheques: number }> {
  const r = await rules(sql);
  return { rule: r.rule, cheques: r.rule !== "SHOW" && r.cheques ? await openChequesOf(sql, customerId) : 0 };
}

/**
 * Called inside the transaction of a save, before the invoice is written and after its earlier effect was taken off the balance.
 * Returns null when nothing is to be said, the note for the audit trail when the person confirmed, and refuses otherwise.
 */
export async function creditLimitGate(
  sql: Sql,
  staff: Staff,
  a: { customerId: string; invoiceId?: string; adds: number; prior?: number; byCheque?: boolean; data: unknown },
): Promise<CreditPass> {
  const set = await rules(sql);
  if (set.rule === "SHOW" || (a.byCheque && !set.cheques)) return null;
  // The row is held until this save ends, so two invoices saved together cannot both use the same free limit.
  const c = (await sql.query<{ name: string; balance: number; credit_limit: number | null }>(
    "select name, balance, (to_jsonb(c)->>'credit_limit')::float8 as credit_limit from customers c where id = $1 for update",
    [a.customerId],
  ))[0];
  if (!c) return null;
  let overdue: CreditOverdue | null = null;
  if (set.late) {
    const o = (await sql.query<{ amount: number; n: number; days: number | null }>(
      `select coalesce(sum(balance), 0)::float8 as amount, count(*)::int as n, max($2::date - due)::int as days
         from (select i.balance, coalesce((to_jsonb(i)->>'due_date')::date, i.invoice_date::date) as due from invoices i
                where i.customer_id = $1 and i.id <> $4 and coalesce(i.status, '') not in ('CANCELLED', 'DRAFT', 'VOID', 'REVERSED') and coalesce(i.balance, 0) > 0.004) open
        where $2::date - due >= $3::int`,
      [a.customerId, asDate(localTodayISO()).slice(0, 10), set.days, a.invoiceId || ""],
    ))[0];
    overdue = { amount: asNum(o?.amount), count: asNum(o?.n), oldestDays: asNum(o?.days), allowedDays: set.days };
  }
  const problem = creditProblem({
    balance: asNum(c.balance),
    cheques: set.cheques ? await openChequesOf(sql, a.customerId) : 0,
    adds: a.adds,
    prior: a.prior,
    limit: c.credit_limit,
    overdue,
  });
  if (!problem) return null;
  const right = (module: Parameters<typeof hasPerm>[1], action: "view" | "add" = "view") => hasPerm(staff.permissions, module, action, staff.role);
  const may = right("creditOver");
  const key = creditKey(a.customerId, problem);
  const ok = creditOkOf(a.data);
  const name = asStr(c.name);
  if (!ok || ok.key !== key || (set.rule === "STOP" && (!may || !creditReasonOk(ok.reason)))) {
    const sees = right("customers");
    throw new Error(creditRefusal({
      key, rule: set.rule, may: set.rule === "WARN" || may, customerId: a.customerId, name,
      figures: sees ? problem.figures : null,
      overLimit: Boolean(problem.figures),
      overdue: problem.overdue && (sees ? problem.overdue : { ...problem.overdue, amount: 0 }),
      receipts: right("receipts", "add"),
    }));
  }
  const parts = [
    problem.figures ? `Saved above the credit limit: new balance ${problem.figures.after}, limit ${problem.figures.limit}, over by ${problem.figures.over}.` : "",
    problem.overdue ? `Overdue invoices: ${problem.overdue.amount}, oldest ${problem.overdue.oldestDays} days.` : "",
    ok.reason ? `Reason: ${ok.reason}` : "",
  ];
  return { notes: parts.filter(Boolean).join(" "), customerId: a.customerId, name };
}

/** The confirmed save goes into the audit trail, in the same transaction. */
export async function auditCreditPass(sql: Sql, staff: Staff, pass: CreditPass, doc: { id: string; no: string; amount: number }) {
  if (!pass) return;
  await writeAudit(sql, staff, {
    action: "CREDIT_LIMIT_OVERRIDE", entityType: "Invoice", entityId: doc.id, entityNo: doc.no,
    customerId: pass.customerId, customerName: pass.name, amount: doc.amount, notes: pass.notes,
  });
}
