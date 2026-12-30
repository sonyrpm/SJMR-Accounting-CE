import type { Sql } from "@/lib/db";
import { asNum, asStr } from "@/lib/app-db";
import { money, moneyHalfUnit } from "@/lib/money";
import { pdcHoldingSide } from "@/lib/pdc-accounts";

/**
 * The journal that opens, clears, bounces or cancels a cheque must really move the cheque holding account by at least the cheque
 * amount (an unrelated journal is refused). A journal that is reversed or replaced cannot be used. Books without a holding
 * account of that side cannot be judged and are left alone.
 */
export async function assertJournalMovesCheque(
  sql: Sql,
  a: { journalId: string; kind: "receivable" | "payable"; status: string; amount: number },
) {
  const header = await sql.query<Record<string, unknown>>("select * from vouchers where id = $1", [a.journalId]);
  const v = header[0];
  if (!v) throw new Error("Post the Manual JV first");
  if (asStr(v.reversed_by) || asStr(v.reversal_of) || ["REVERSED", "VOID", "CANCELLED"].includes(asStr(v.status).toUpperCase())) {
    throw new Error("That journal is reversed or replaced. Use the current journal of this cheque.");
  }
  const side = a.kind === "receivable" ? "in" : "out";
  const accounts = await sql.query<Record<string, unknown>>("select code, name, type, report_group, account_kind from accounts");
  const holding = new Set(
    accounts
      .filter((r) => pdcHoldingSide({ code: asStr(r.code), name: asStr(r.name), type: asStr(r.type), reportGroup: asStr(r.report_group), accountKind: asStr(r.account_kind) }) === side)
      .map((r) => asStr(r.code)),
  );
  if (!holding.size) return;
  const lines = await sql.query<{ account_code: string; debit: number; credit: number }>("select account_code, debit, credit from voucher_lines where voucher_id = $1", [a.journalId]);
  let debit = 0;
  let credit = 0;
  for (const l of lines) if (holding.has(asStr(l.account_code))) { debit += asNum(l.debit); credit += asNum(l.credit); }
  // Receivable cheque: the holding account (asset) is debited when it opens and credited when it leaves. Payable cheque: the opposite.
  const opening = a.status === "PENDING";
  const moved = side === "in" ? (opening ? debit - credit : credit - debit) : (opening ? credit - debit : debit - credit);
  if (moved < money(a.amount) - moneyHalfUnit()) {
    throw new Error(`That journal does not move the cheque holding account by the cheque amount (${money(a.amount).toFixed(2)}). Post the ${opening ? "opening" : "clearing"} journal for this cheque.`);
  }
}
