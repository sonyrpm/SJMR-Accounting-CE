import type { Sql } from "@/lib/db";
import { monthEnd, PETTY_RANGE_REF, type PettyDateRange, type PettyOptions } from "@/lib/petty-cash";
import { money } from "@/lib/money";
import { isIsoDate } from "@/lib/fixed-asset-math";
import { knownAccountKind } from "@/lib/account-kind";
import { taxAccountCodes } from "@/lib/tax/accounts";
import { AC, LIVE_VOUCHER_SQL } from "@/lib/journal";

export async function pettyAccounts(sql: Sql) {
  const rows = await sql.query<{ code: string; name: string; type: string; account_kind: string; parent: boolean }>(
    `select a.code, a.name, a.type, a.account_kind,
        exists(select 1 from accounts child where child.parent_id = a.id) as parent
     from accounts a where a.is_active = true order by a.name, a.code`,
  );
  const [settings] = await sql.query<{ petty_cash_account: string }>(
    "select petty_cash_account from settings where id='company'",
  );
  // These ledgers are managed by their own journals or subledgers.
  const protectedCodes = new Set<string>([
    AC.AR, AC.AP, AC.INVENTORY, AC.FIXED, AC.PDC_RECV, AC.PDC_PAY, AC.EMP_ADVANCES, AC.SALARY_PAY,
    "1000", "1007", "11000", "4004", "6004", "6015", "9000", "9004", "9006", ...taxAccountCodes(),
  ]);
  const kindOf = (row: typeof rows[number]) => row.account_kind || knownAccountKind(row.code, row.type);
  const spendable = rows.filter(row => !row.parent && !protectedCodes.has(row.code) &&
    row.code !== settings?.petty_cash_account && !["heading", "fixed-asset", "accum-dep"].includes(kindOf(row)));
  const brief = ({ code, name }: typeof rows[number]) => ({ code, name });
  return {
    expenses: spendable.filter(row => row.type === "EXPENSE").map(brief),
    spendAccounts: spendable.map(brief),
    cash: rows.filter(row => row.type === "ASSET" && ["cash", "bank"].includes(kindOf(row))).map(brief),
  };
}

export async function readControl(sql: Sql, id: string) {
  const [row] = await sql.query<{ value: string }>(
    "select value from petty_cash_controls where id=$1",
    [id],
  );
  return row ? JSON.parse(row.value) : null;
}
export async function readOptions(sql: Sql): Promise<PettyOptions> {
  return (await readControl(sql, "options")) || {};
}
export async function saveControl(sql: Sql, id: string, value: unknown) {
  await sql.query(
    "insert into petty_cash_controls(id,value) values($1,$2) on conflict(id) do update set value=excluded.value",
    [id, JSON.stringify(value)],
  );
}
export async function protectPettyJournal(
  sql: Sql,
  id: string,
  reference: string,
  editing: boolean,
) {
  if (reference.startsWith(PETTY_RANGE_REF)) {
    if (editing) throw new Error("Reverse this petty cash journal before posting the expenses again.");
    return;
  }
  if (/^PETTY-\d{4}-\d{2}$/.test(reference)) {
    if (editing && (await readOptions(sql)).approval)
      throw new Error("Reverse the petty cash journal and review the month again.");
    if (!editing)
      await sql.query("delete from petty_cash_controls where id=$1", [
        "approved:" + reference.slice(6),
      ]);
    return;
  }
  if (!/^(PC-|PETTY-)/.test(reference)) return;
  const [linked] = await sql.query(
    "select id from petty_cash_people where opening_voucher=$1 union all select id from petty_cash_entries where voucher_id=$1 limit 1",
    [id],
  );
  if (linked)
    throw new Error(
      "This journal belongs to a petty cash entry. Use the petty cash sheet to correct it.",
    );
}

export async function checkPettyPeriod(sql: Sql, month: string) {
  const live = await sql.query(
    `select v.id from vouchers v where v.ref_no=$1 and ${LIVE_VOUCHER_SQL}`,
    ["PETTY-" + month],
  );
  if (live.length) throw new Error("The petty cash month is locked. Reverse its journal first.");
}
export function validatePettyRange(range: PettyDateRange) {
  if (!isIsoDate(range.from) || !isIsoDate(range.to) || range.from > range.to) {
    throw new Error("Choose a valid From and To date.");
  }
  return range;
}

export function pettyApprovalKey(month: string, range?: PettyDateRange) {
  return range ? `approved:range:${range.from}:${range.to}` : "approved:" + month;
}

export async function closedPettyRange(sql: Sql, { from, to }: PettyDateRange) {
  const [closed] = await sql.query<{ month: string }>(
    `select month from petty_cash_posts where month between $1 and $2 and undone_at is null
     union all
     select substring(v.ref_no from 7) as month from vouchers v
     where v.ref_no ~ '^PETTY-[0-9]{4}-[0-9]{2}$' and v.ref_no between 'PETTY-' || $1 and 'PETTY-' || $2
       and ${LIVE_VOUCHER_SQL}
     order by month limit 1`,
    [from.slice(0, 7), to.slice(0, 7)],
  );
  return closed?.month;
}

export async function approvalSnapshot(sql: Sql, month: string, range?: PettyDateRange) {
  const rows = await sql.query<{
    id: string;
    lines: string;
    purchase_bill: boolean;
    excluded_reason: string;
    purchase_id: string;
    payment_id: string;
  }>(
    `
    select id,person_id,entry_date,entry_time,kind,amount,description,lines,excluded_reason,bill_pending,purchase_bill,bill_number,purchase_id,payment_id,receipt_file
          ${range ? ", calc, md5(e::text) as revision" : ""}
    from petty_cash_entries e where kind='PAID' and entry_date between $1 and $2 and post_id is null order by id`,
    range ? [range.from, range.to] : [month + "-01", monthEnd(month)],
  );
  const [settings] = await sql.query<{ petty_cash_account: string }>(
    "select petty_cash_account from settings where id='company'",
  );
  const account = settings?.petty_cash_account;
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (row.purchase_id && !row.payment_id)
      throw new Error("Resolve the missing purchase payment before closing the month.");
    if (row.purchase_bill || row.excluded_reason) continue;
    for (const line of JSON.parse(row.lines))
      totals.set(line.code, money((totals.get(line.code) || 0) + Number(line.amount)));
  }
  const total = money([...totals.values()].reduce((sum, value) => sum + value, 0));
  const signature = JSON.stringify([account, rows]);
  return { account, totals, total, signature, rows };
}

export async function guardMonthlyJournal(
  sql: Sql,
  userId: string,
  month: string,
  date: string,
  lines: { code: string; debit?: number; credit?: number }[],
) {
  const options = await readOptions(sql);
  // A bill may have settled after the journal window opened. Lock the expense
  // rows until posting finishes so the same payment cannot enter both paths.
  const rows = await sql.query<{
    purchase_id: string | null;
    excluded_reason: string;
    purchase_bill: boolean;
    post_id: string | null;
  }>(
    "select purchase_id,excluded_reason,purchase_bill,post_id from petty_cash_entries where kind='PAID' and to_char(entry_date,'YYYY-MM')=$1 order by id for update",
    [month],
  );
  if (!options.approval && !rows.length) return;
  const current = await approvalSnapshot(sql, month);
  const accounts = await pettyAccounts(sql);
  checkPettyAccounts(current, accounts);
  const expenseCodes = new Set(accounts.expenses.map(account => account.code));
  const ordinaryJournal = [...current.totals.keys(), ...lines.filter(line => Number(line.debit) > 0).map(line => line.code)]
    .every(code => expenseCodes.has(code));
  if (!options.approval && ordinaryJournal &&
      !rows.some(row => row.purchase_id || row.purchase_bill || row.excluded_reason || row.post_id)) return;

  await checkPettyPeriod(sql, month);
  if (options.approval) {
    const approval = await readControl(sql, "approved:" + month);
    if (!approval || approval.signature !== current.signature)
      throw new Error("Manager approval is required for the current expenses.");
    if (approval.userId === userId)
      throw new Error("A different user must post the approved journal.");
  }
  checkPettyJournalAmounts(current, lines);
  if (date.slice(0, 7) !== month) throw new Error("Use the month from the petty cash review.");
}

function checkPettyAccounts(
  plan: Awaited<ReturnType<typeof approvalSnapshot>>,
  accounts: Awaited<ReturnType<typeof pettyAccounts>>,
) {
  if (!accounts.cash.some(account => account.code === plan.account)) {
    throw new Error("Choose an active Petty Cash account before posting.");
  }
  const allowed = new Set(accounts.spendAccounts.map(account => account.code));
  if ([...plan.totals.keys()].some(code => !allowed.has(code))) {
    throw new Error("A selected account can no longer receive petty cash postings. Reopen the review.");
  }
}

function checkPettyJournalAmounts(
  current: Awaited<ReturnType<typeof approvalSnapshot>>,
  lines: { code: string; debit?: number; credit?: number }[],
) {
  const amounts = new Map(current.totals);
  for (const line of lines) {
    if (line.code === current.account && money(Number(line.credit)) === current.total) continue;
    if (line.credit || money(Number(line.debit)) !== amounts.get(line.code))
      throw new Error("Expenses changed. Reopen the petty cash review.");
    amounts.delete(line.code);
  }
  if (amounts.size || lines.length !== current.totals.size + 1)
    throw new Error("Use the amounts from the petty cash review.");
}

export async function pettyRangeReference(range: PettyDateRange, signature: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(signature));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  return `${PETTY_RANGE_REF}${range.from}:${range.to}:${hash}`;
}

export async function guardPettyRangeJournal(
  sql: Sql,
  userId: string,
  reference: string,
  date: string,
  lines: { code: string; debit?: number; credit?: number }[],
) {
  const [, from, to, digest] = reference.split(":");
  const range = validatePettyRange({ from, to });
  if (date !== to || !/^[0-9a-f]{64}$/.test(digest || "")) {
    throw new Error("Reopen the petty cash review and use its journal date and reference.");
  }
  // Share the monthly journal's row lock order. A concurrent bill link, expense edit
  // or overlapping post must finish before we compare the reviewed rows.
  await sql.query(
    "select id from petty_cash_entries where kind='PAID' and entry_date between $1 and $2 order by id for update",
    [from, to],
  );
  if (await closedPettyRange(sql, range)) throw new Error("The range includes a posted month. Choose dates in open months.");
  const current = await approvalSnapshot(sql, "", range);
  if (!current.total || reference !== await pettyRangeReference(range, current.signature)) {
    throw new Error("Expenses changed or were already posted. Reopen the petty cash review.");
  }
  if ((await readOptions(sql)).approval) {
    const approval = await readControl(sql, pettyApprovalKey("", range));
    if (!approval || approval.signature !== current.signature) throw new Error("Manager approval is required for the current expenses.");
    if (approval.userId === userId) throw new Error("A different user must post the approved journal.");
  }
  checkPettyAccounts(current, await pettyAccounts(sql));
  checkPettyJournalAmounts(current, lines);
  return current.rows.filter(row => !row.purchase_bill && !row.excluded_reason).map(row => row.id);
}
