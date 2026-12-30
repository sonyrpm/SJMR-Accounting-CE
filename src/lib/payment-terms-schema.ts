/**
 * Fix 406: the payment-terms, credit-limit and due-date columns (migration 0113). Added here as well so a book opened
 * before the migration ran still saves; additive and nullable only. Existing rows are backfilled by the migration.
 */
import type { Sql } from "@/lib/db";
import { onceSchema } from "@/lib/schema-ready";
import { asNum, asStr } from "@/lib/app-db";
import { creditLimitNote, dueDateFor } from "@/lib/payment-terms";

export const PARTY_TERMS_COLUMNS = [
  "alter table customers add column if not exists payment_terms_days integer",
  "alter table customers add column if not exists payment_terms_label text",
  "alter table customers add column if not exists credit_limit double precision",
  "alter table suppliers add column if not exists payment_terms_days integer",
  "alter table suppliers add column if not exists payment_terms_label text",
  "alter table suppliers add column if not exists credit_limit double precision",
  "alter table invoices add column if not exists due_date date",
  "alter table purchases add column if not exists due_date date",
] as const;

export async function ensurePartyTermsSchema(sql: Sql) {
  await onceSchema(sql, "party-terms-0113", async () => {
    for (const statement of PARTY_TERMS_COLUMNS) await sql.query(statement);
  });
}

type PartyTerms = { name: string; days: number | null; limit: number | null; balance: number };

export async function partyTermsOf(sql: Sql, table: "customers" | "suppliers", id: string | null | undefined): Promise<PartyTerms | null> {
  if (!id) return null;
  await ensurePartyTermsSchema(sql);
  const row = (await sql.query<Record<string, unknown>>(`select name, payment_terms_days, credit_limit, balance from ${table} where id = $1`, [id]))[0];
  if (!row) return null;
  return {
    name: asStr(row.name),
    days: row.payment_terms_days == null || row.payment_terms_days === "" ? null : asNum(row.payment_terms_days),
    limit: row.credit_limit == null || row.credit_limit === "" ? null : asNum(row.credit_limit),
    balance: asNum(row.balance),
  };
}

/** Stamp the due date of a saved invoice / bill: the typed one, else from its terms text, else the party's credit days. */
export async function stampDueDate(
  sql: Sql,
  doc: { table: "invoices" | "purchases"; id: string; date: string; typed?: unknown; termsText?: string | null; partyDays?: number | null },
): Promise<string> {
  await ensurePartyTermsSchema(sql);
  const due = dueDateFor(doc.date, { typed: doc.typed, termsText: doc.termsText, partyDays: doc.partyDays });
  await sql.query(`update ${doc.table} set due_date = $1 where id = $2`, [due, doc.id]);
  return due;
}

/** The non-blocking credit-limit note after a save (reads the party balance as it is now). */
export async function creditWarningFor(sql: Sql, table: "customers" | "suppliers", id: string | null | undefined, decimals = 2): Promise<string> {
  const party = await partyTermsOf(sql, table, id);
  return party ? creditLimitNote(party.name, party.balance, party.limit, decimals) : "";
}
