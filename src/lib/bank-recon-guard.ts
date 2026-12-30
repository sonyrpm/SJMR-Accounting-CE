import type { Sql } from "@/lib/db";
import { asDate, asStr } from "@/lib/app-db";
import { bankDoneMessage } from "@/lib/bank-recon";

/**
 * Fix 935: an entry that is ticked in a finished bank reconciliation is reversed or deleted only after the Hi-Sec PIN. Every edit and
 * delete of a posted entry goes through `reversePostedJournal`, which asks here first. The window shows the question, checks the PIN with
 * `bank-recon.allowBankChange` and sends the same save again; the permission is for this one voucher and ends after two minutes.
 */
const holder = globalThis as typeof globalThis & { __sjmrBankChange?: Map<string, number> };
const allowed = () => (holder.__sjmrBankChange ??= new Map());

export function allowBankEntryChange(voucherId: string) {
  const now = Date.now();
  for (const [id, until] of allowed()) if (until < now) allowed().delete(id);
  allowed().set(voucherId, now + 120_000);
}

export async function finishedBankTick(sql: Sql, voucherId: string): Promise<{ end: string; account: string } | null> {
  const there = await sql.query<{ t: string | null }>("select to_regclass('bank_ticks')::text as t");
  if (!there[0]?.t) return null;
  const rows = await sql.query<Record<string, unknown>>(
    `select r.end_date::text as end_date, coalesce(a.name, t.account_code) as account
       from bank_ticks t join bank_recons r on r.id = t.recon_id and r.status = 'DONE' left join accounts a on a.code = t.account_code
      where t.voucher_id = $1 order by r.end_date desc limit 1`,
    [voucherId],
  );
  return rows[0] ? { end: asDate(rows[0].end_date).slice(0, 10), account: asStr(rows[0].account) } : null;
}

export async function guardFinishedBankEntry(sql: Sql, voucherId: string): Promise<void> {
  if ((allowed().get(voucherId) || 0) >= Date.now()) return;
  const hit = await finishedBankTick(sql, voucherId);
  if (!hit) return;
  const set = await sql.query<{ on: string | null; protect: string | null }>("select to_jsonb(s)->>'bank_recon_on' as on, to_jsonb(s)->>'bank_protect_on' as protect from settings s where id = 'company'");
  if (set[0]?.on !== "true" || set[0]?.protect === "false") return;
  throw new Error(bankDoneMessage({ voucherId, ...hit }));
}
