import { guardFinishedBankEntry } from "@/lib/bank-recon-guard";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asBool, asDate, asStr, withTx } from "@/lib/app-db";
import { knownAccountKind } from "@/lib/account-kind";
import { requireModule as requireStaffModule, writeAudit } from "@/lib/staff";
import { requireLicenceScreen } from "@/lib/module-flags";

/** Fix 764: Expense Entry has its own licence box; every action asks it first. */
async function requireModule(...args: Parameters<typeof requireStaffModule>): ReturnType<typeof requireStaffModule> {
  requireLicenceScreen("expenseEntry", "Expense Entry");
  return requireStaffModule(...args);
}
import { requireHiSec } from "@/lib/server/hi-sec";
import { pettyAccounts } from "@/lib/server/petty-controls";
import { saveJournal } from "@/lib/server/ledger";
import { LIVE_VOUCHER_SQL } from "@/lib/journal";
import { assertJournalYearOpen } from "@/lib/locked-edit";
import { findFiledPeriod } from "@/lib/filed-period";
import { taxJournalIds } from "@/lib/tax-return-records";
import { insideSave } from "@/lib/save-queue";
import { withDocSave } from "@/lib/server/helpers";
import { isIsoDate } from "@/lib/fixed-asset";
import { money } from "@/lib/money";
import { nid } from "@/lib/ids";
import type { ExpenseGroup, ExpenseItem, ExpensePayment } from "@/lib/expense-entry";

function mainPcOnly() {
  if (typeof window !== "undefined") throw new Error("Expense entry needs the main PC's current server commands. Update and start SJMR on the main PC, then reload this form.");
}
function text(value: unknown, max = 500) { return String(value ?? "").trim().slice(0, max); }
function amount(value: unknown, allowZero = false) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || (!allowZero && money(n) <= 0)) throw new Error("Enter a valid positive amount for each included expense and payment.");
  return money(n);
}
async function choices(sql: Awaited<ReturnType<typeof appSql>>) {
  const rows = await sql.query<{ code: string; name: string; type: string; account_kind?: string; is_active?: boolean }>("select code,name,type,account_kind,is_active from accounts where is_active = true order by name,code");
  const expenses = rows.filter(a => a.type === "EXPENSE" && a.account_kind !== "heading").map(a => ({ code: a.code, name: a.name }));
  // Fix 810: after the expenses, the other ledgers that petty cash payments may use (current accounts, loans and so on). Same list as Petty cash (Fix 807).
  const listed = new Set(expenses.map(a => a.code));
  const others = (await pettyAccounts(sql)).spendAccounts.filter(a => !listed.has(a.code));
  return {
    expenses: [...expenses, ...others],
    cash: rows.filter(a => a.type === "ASSET" && ["cash", "bank"].includes(a.account_kind || knownAccountKind(a.code, a.type))).map(a => ({ code: a.code, name: a.name })),
  };
}
/** Fix 817: the payment accounts of a saved expense that were already sent to COH Excel. */
function cohSentAccounts(value: unknown): Record<string, string> {
  let map: unknown = value;
  if (typeof value === "string") { try { map = JSON.parse(value); } catch { map = {}; } }
  if (!map || typeof map !== "object" || Array.isArray(map)) return {};
  return Object.fromEntries(Object.entries(map as Record<string, unknown>).filter(([, at]) => at).map(([code, at]) => [code, String(at)]));
}
/** Fix 817: a saved expense may be edited or deleted only while its journal is live and nothing of it was sent to COH Excel. */
async function editableExpense(sql: Awaited<ReturnType<typeof appSql>>, requestId: string, cohCorrected = false) {
  const [row] = await sql.query<Record<string, unknown>>(`select r.id, r.journal_id, r.coh_exports, (${LIVE_VOUCHER_SQL}) as live
    from expense_entry_requests r join vouchers v on v.id=r.journal_id where r.id=$1`, [requestId]);
  if (!row) throw new Error("This saved expense was not found. Reload the form.");
  if (!asBool(row.live)) throw new Error("This expense was already deleted or reversed.");
  if (!cohCorrected && Object.keys(cohSentAccounts(row.coh_exports)).length) throw new Error("This expense was sent to COH Excel, so it cannot be changed here. Correct the COH Excel first.");
  return { journalId: asStr(row.journal_id) };
}
/**
 * Fix 817 (owner's choice, 19 Dec 2026): Expense Entry and Petty cash vouchers are deleted FULLY, not reversed. The voucher (and the
 * reversal that cancelled it) is erased from vouchers / voucher_lines; the audit log keeps every line; the JV number is not used again.
 * Only in an open year and outside a filed tax period, never a tax journal, a party line, a voucher still linked to a petty cash entry,
 * or an expense already sent to COH Excel. Only manual journals made by these two screens qualify.
 */
const ERASABLE_ORIGIN_SQL = `coalesce(trim(o.source_type), '') in ('', 'Manual') and (
    o.ref_no like 'PETTY-%'
    or o.id in (select v.id from expense_entry_requests r join vouchers v on v.id = r.journal_id)
    or o.id in (select v.source_id from expense_entry_requests r join vouchers v on v.id = r.journal_id where v.source_id is not null)
    or (o.source_id is not null and o.source_id in (select v.source_id from expense_entry_requests r join vouchers v on v.id = r.journal_id where v.source_id is not null)))`;
export async function eraseVouchers(sql: Awaited<ReturnType<typeof appSql>>, staff: Parameters<typeof writeAudit>[1], ids: string[], notes: string, cohCorrection = "") {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return;
  const rows = await sql.query<Record<string, unknown>>("select * from vouchers where id = any($1::text[]) for update", [unique]);
  if (rows.length !== unique.length) throw new Error("This voucher was not found. Reload the form.");
  for (const row of rows) {
    await assertJournalYearOpen(sql, row.voucher_date);
    const filed = await findFiledPeriod(sql, [row.voucher_date]);
    if (filed) throw new Error(`${asStr(row.jv_no) || "This voucher"} is in a filed tax period (${filed.from} to ${filed.to}). It cannot be deleted fully.`);
  }
  if ((await taxJournalIds(sql, unique)).size) throw new Error("A tax journal cannot be deleted here.");
  const lines = await sql.query<Record<string, unknown>>("select voucher_id, account_code, account_name, debit, credit, narration, party_id from voucher_lines where voucher_id = any($1::text[]) order by voucher_id, id", [unique]);
  if (lines.some(l => asStr(l.party_id))) throw new Error("This voucher has a customer or supplier line. Delete it in General Journal.");
  const linked = await sql.query("select id from petty_cash_entries where voucher_id = any($1::text[]) or post_id = any($1::text[]) limit 1", [unique]).catch(() => []);
  for (const id of unique) await guardFinishedBankEntry(sql, id); // Fix 935
  if (linked.length) throw new Error("A petty cash entry still uses this voucher. Change or delete the entry in Petty cash first.");
  const sent = await sql.query<Record<string, unknown>>("select coh_exports from expense_entry_requests where journal_id = any($1::text[])", [unique]);
  const wasSent = sent.some(r => Object.keys(cohSentAccounts(r.coh_exports)).length);
  if (wasSent && !cohCorrection) throw new Error("This expense was sent to COH Excel. An administrator can delete it after correcting the COH Excel row (Delete after COH correction).");
  await writeAudit(sql, staff, {
    action: "ERASE_JOURNAL", entityType: "Voucher", entityId: unique[0], entityNo: rows.map(r => asStr(r.jv_no)).filter(Boolean).join(", "),
    amount: money(lines.filter(l => asStr(l.voucher_id) === unique[0]).reduce((n, l) => n + (Number(l.debit) || 0), 0)),
    notes: `${notes} Deleted fully (no reversal kept). The JV number is not used again.${wasSent ? ` COH Excel correction confirmed by the administrator. Reason: ${cohCorrection}` : ""}`,
    oldData: { vouchers: rows.map(r => ({ id: asStr(r.id), jvNo: asStr(r.jv_no), date: asDate(r.voucher_date), refNo: asStr(r.ref_no), narration: asStr(r.narration),
      lines: lines.filter(l => asStr(l.voucher_id) === asStr(r.id)).map(l => ({ code: asStr(l.account_code), name: asStr(l.account_name), debit: Number(l.debit) || 0, credit: Number(l.credit) || 0, narration: asStr(l.narration) })) })) },
  });
  await sql.query("update vouchers set reversed_by = null where reversed_by = any($1::text[]) and not (id = any($1::text[]))", [unique]).catch(() => undefined);
  await sql.query("delete from expense_entry_requests where journal_id = any($1::text[])", [unique]);
  await sql.query("delete from voucher_lines where voucher_id = any($1::text[])", [unique]);
  await sql.query("delete from vouchers where id = any($1::text[])", [unique]);
}
/** Fix 820: an expense already sent to COH Excel may be deleted only by an administrator who confirms the COH Excel row was corrected and gives a reason (as Petty cash, Fix 803). */
function cohCorrectionReason(data: { excelCorrected?: boolean; reason?: string }, staff: { role?: unknown }) {
  if (data.excelCorrected !== true) return "";
  if (!["ADMIN", "SUPERADMIN"].includes(String(staff.role))) throw new Error("An administrator must correct expenses sent to COH Excel.");
  const reason = text(data.reason, 300);
  if (reason.length < 3) throw new Error("Enter a reason for deleting the expense sent to COH Excel.");
  return reason;
}
/** The reversal voucher of each given voucher (a pair goes together). */
export async function withReversals(sql: Awaited<ReturnType<typeof appSql>>, ids: string[]) {
  const rows = await sql.query<{ id: string; reversed_by: string | null }>("select id, reversed_by from vouchers where id = any($1::text[]) or reversal_of = any($1::text[])", [ids]).catch(() => []);
  return [...new Set([...ids, ...rows.flatMap(r => [asStr(r.id), asStr(r.reversed_by)])].filter(Boolean))];
}
function group(row: Record<string, unknown>): ExpenseGroup {
  return { id: asStr(row.id), name: asStr(row.name), rememberAmounts: asBool(row.remember_amounts), items: JSON.parse(asStr(row.items) || "[]") };
}

export const getExpenseEntry = createServerFn({ method: "GET", name: "expense-entry.getExpenseEntry" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    mainPcOnly();
    const sql = await appSql();
    await requireModule(sql, context.userId, "journals", "view");
    const accounts = await choices(sql);
    const groups = await sql.query<Record<string, unknown>>("select * from expense_entry_groups order by lower(name),id");
    const preferences = await sql.query<{cash_account:string}>("select cash_account from expense_entry_preferences where user_id=$1", [context.userId]);
    const savedDefault = asStr(preferences[0]?.cash_account);
    // Fix 811: this user's last 10 expense accounts (shown first in an empty box) and the latest 50 saved expense vouchers (with Open).
    const listed = new Set(accounts.expenses.map(a => a.code));
    const recentRows = await sql.query<{ account_code: string }>(`select l.account_code from expense_entry_requests r join voucher_lines l on l.voucher_id=r.journal_id
      where r.user_id=$1 and l.debit>0 group by l.account_code order by max(r.created_at) desc limit 30`, [context.userId]);
    const recent = recentRows.map(r => asStr(r.account_code)).filter(code => listed.has(code)).slice(0, 10);
    const savedRows = await sql.query<Record<string, unknown>>(`select v.id, v.jv_no, v.voucher_date, v.narration, r.id as request_id, r.fingerprint, r.coh_exports, r.created_at, (${LIVE_VOUCHER_SQL}) as live,
        coalesce((select sum(l.debit) from voucher_lines l where l.voucher_id=v.id),0) as total
      from expense_entry_requests r join vouchers v on v.id=r.journal_id where ${LIVE_VOUCHER_SQL} order by r.created_at desc limit 50`);
    const cashName = new Map(accounts.cash.map(a => [a.code, a.name]));
    // Fix 817: a deleted (reversed) expense leaves the list. Each saved expense also carries its paid-from accounts with their COH Excel state, and the saved form (for Edit).
    const saved = savedRows.map(r => {
      let draft: { date?: string; refNo?: string; narration?: string; items?: ExpenseItem[]; payments?: ExpensePayment[] } = {};
      try { draft = JSON.parse(asStr(r.fingerprint) || "{}"); } catch { draft = {}; }
      const sent = cohSentAccounts(r.coh_exports);
      const payments = (Array.isArray(draft.payments) ? draft.payments : []).map(p => ({ code: asStr(p.code), name: cashName.get(asStr(p.code)) || asStr(p.code), amount: money(Number(p.amount) || 0), sentAt: sent[asStr(p.code)] || "" }));
      return { id: asStr(r.id), requestId: asStr(r.request_id), jvNo: asStr(r.jv_no), date: asDate(r.voucher_date), narration: asStr(r.narration), total: money(Number(r.total) || 0), live: asBool(r.live), payments,
        draft: { date: asStr(draft.date), refNo: asStr(draft.refNo), narration: asStr(draft.narration), items: Array.isArray(draft.items) ? draft.items : [] } };
    });
    // Fix 817: Expense Entry and Petty cash vouchers that were reversed earlier (for example deleted in General Journal), each with its reversal: they can be deleted fully.
    const reversedRows = await sql.query<Record<string, unknown>>(`select o.id, coalesce(o.jv_no, 'JV-' || o.entry_no) as jv_no, o.voucher_date, o.narration, o.ref_no, coalesce(rv.jv_no, 'JV-' || rv.entry_no) as reversal_jv_no,
        coalesce((select sum(l.debit) from voucher_lines l where l.voucher_id=o.id),0) as total,
        exists(select 1 from expense_entry_requests q where q.journal_id = o.id and q.coh_exports is not null and q.coh_exports::text not in ('{}', 'null')) as coh_sent
      from vouchers o join vouchers rv on rv.id = o.reversed_by
      where coalesce(o.voucher_type,'') <> 'REVERSAL' and coalesce(o.reversal_of,'') = '' and ${ERASABLE_ORIGIN_SQL}
      order by o.voucher_date desc, o.entry_no desc limit 100`).catch(() => []);
    const reversed = reversedRows.map(r => ({ id: asStr(r.id), jvNo: asStr(r.jv_no), reversalJvNo: asStr(r.reversal_jv_no), date: asDate(r.voucher_date), narration: asStr(r.narration),
      total: money(Number(r.total) || 0), source: asStr(r.ref_no).startsWith("PETTY-") ? "Petty cash" : "Expense entry", cohSent: Boolean(r.coh_sent) }));
    return { ...accounts, groups: groups.map(group), defaultCashAccount: accounts.cash.some(a => a.code === savedDefault) ? savedDefault : "", recent, saved, reversed };
  });

export const saveExpenseDefault = createServerFn({ method: "POST", name: "expense-entry.saveExpenseDefault" })
  .middleware([authMiddleware])
  .validator((d: { code: string }) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "journals", "add");
    const code = text(data.code, 50);
    if (code && !(await choices(sql)).cash.some(a => a.code === code)) throw new Error("Select an active cash or bank account as the default.");
    return withTx(sql, async () => {
      const old = await sql.query("select cash_account from expense_entry_preferences where user_id=$1 for update", [context.userId]);
      await sql.query("insert into expense_entry_preferences(user_id,cash_account) values($1,$2) on conflict(user_id) do update set cash_account=excluded.cash_account,updated_at=now()", [context.userId, code]);
      await writeAudit(sql, staff, { action: "SET_EXPENSE_DEFAULT", entityType: "ExpensePreference", entityId: context.userId, oldData: old[0], newData: { cashAccount: code } });
      return { code };
    });
  });

export const saveExpenseGroup = createServerFn({ method: "POST", name: "expense-entry.saveExpenseGroup" })
  .middleware([authMiddleware])
  .validator((d: { id?: string; name: string; rememberAmounts?: boolean; items: Array<{ code: string; amount?: number; narration?: string }> }) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql(), id = text(data.id, 100), name = text(data.name, 100).replace(/\s+/g, " ");
    const staff = await requireModule(sql, context.userId, "journals", id ? "edit" : "add");
    if (!name || !Array.isArray(data.items) || !data.items.length || data.items.length > 100) throw new Error("Give the group a name and select 1 to 100 expense lines.");
    const allowed = new Set((await choices(sql)).expenses.map(a => a.code));
    const items = data.items.map(l => {
      const code = text(l.code, 50);
      if (!allowed.has(code)) throw new Error("Select an active expense or account for every group line.");
      return { code, amount: data.rememberAmounts ? amount(l.amount ?? 0, true) : 0, narration: text(l.narration) };
    });
    return withTx(sql, async () => {
      const old = id ? await sql.query<Record<string, unknown>>("select * from expense_entry_groups where id=$1 for update", [id]) : [];
      if (id && !old.length) throw new Error("This expense group no longer exists. Reload the form.");
      const duplicate = await sql.query("select id from expense_entry_groups where lower(trim(name))=lower($1) and id<>$2", [name, id]);
      if (duplicate.length) throw new Error("An expense group with this name already exists.");
      const key = id || nid();
      if (id) await sql.query("update expense_entry_groups set name=$1,items=$2,remember_amounts=$3,updated_by=$4,updated_at=now() where id=$5", [name, JSON.stringify(items), Boolean(data.rememberAmounts), staff.name, key]);
      else await sql.query("insert into expense_entry_groups(id,name,items,remember_amounts,updated_by) values($1,$2,$3,$4,$5)", [key, name, JSON.stringify(items), Boolean(data.rememberAmounts), staff.name]);
      await writeAudit(sql, staff, { action: id ? "UPDATE_EXPENSE_GROUP" : "CREATE_EXPENSE_GROUP", entityType: "ExpenseGroup", entityId: key, notes: name, oldData: old[0], newData: { name, items, rememberAmounts: Boolean(data.rememberAmounts) } });
      return { id: key };
    });
  });

export const deleteExpenseGroup = createServerFn({ method: "POST", name: "expense-entry.deleteExpenseGroup" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "journals", "delete");
    await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    return withTx(sql, async () => {
      const old = await sql.query<Record<string, unknown>>("select * from expense_entry_groups where id=$1 for update", [data.id]);
      if (!old.length) throw new Error("Expense group not found.");
      await sql.query("delete from expense_entry_groups where id=$1", [data.id]);
      await writeAudit(sql, staff, { action: "DELETE_EXPENSE_GROUP", entityType: "ExpenseGroup", entityId: data.id, notes: asStr(old[0].name), oldData: old[0] });
      return { ok: true };
    });
  });

export const saveExpense = createServerFn({ method: "POST", name: "expense-entry.saveExpense" })
  .middleware([authMiddleware])
  .validator((d: { requestId: string; date: string; refNo?: string; narration?: string; items: ExpenseItem[]; payments: ExpensePayment[]; edit?: boolean }) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    await requireModule(sql, context.userId, "journals", "add");
    const requestId = text(data.requestId, 100);
    if (!/^[a-zA-Z0-9-]{16,100}$/.test(requestId)) throw new Error("Open a new expense form to create a safe save reference.");
    if (!isIsoDate(data.date)) throw new Error("Choose a valid expense date.");
    if (!Array.isArray(data.items) || !data.items.length || data.items.length > 100 || !Array.isArray(data.payments) || !data.payments.length || data.payments.length > 100) throw new Error("Select expenses and at least one payment account (maximum 100 lines each).");
    const accounts = await choices(sql), expenses = new Set(accounts.expenses.map(a => a.code)), cash = new Set(accounts.cash.map(a => a.code));
    const items = data.items.map(l => {
      const code = text(l.code, 50);
      if (!expenses.has(code)) throw new Error("Select an active expense or account for every included line.");
      return { code, amount: amount(l.amount), narration: text(l.narration), jobId: text(l.jobId, 100), payee: text(l.payee, 150), receiptNo: text(l.receiptNo, 100) };
    });
    const seen = new Set<string>();
    const payments = data.payments.map(p => {
      const code = text(p.code, 50);
      if (!cash.has(code)) throw new Error("Payment must use an active cash or bank account.");
      if (seen.has(code)) throw new Error("Use each cash or bank account only once.");
      seen.add(code); return { code, amount: amount(p.amount) };
    });
    if (items.some(l => seen.has(l.code))) throw new Error("An expense line cannot use the same account as Paid from. Choose another account.");
    const total = money(items.reduce((n, l) => n + l.amount, 0)), paid = money(payments.reduce((n, p) => n + p.amount, 0));
    if (total !== paid) throw new Error("Payment total must equal the expense total. Nothing was saved.");
    const payload = { date: data.date, refNo: text(data.refNo, 150), narration: text(data.narration), items, payments }, fingerprint = JSON.stringify(payload);
    const journal = {
      filedPeriodPin: (data as { filedPeriodPin?: unknown }).filedPeriodPin,
      date: payload.date, refNo: payload.refNo, narration: payload.narration || "Expense entry",
      lines: [
        ...items.map(l => ({ code: l.code, debit: l.amount, credit: 0, jobId: l.jobId, narration: [l.narration, l.payee ? `Paid to: ${l.payee}` : "", l.receiptNo ? `Receipt: ${l.receiptNo}` : ""].filter(Boolean).join(" · ") })),
        ...payments.map(p => ({ code: p.code, debit: 0, credit: p.amount, narration: "Expense payment" })),
      ],
    };
    // Fix 817: Edit saves the same expense again through the General Journal edit (its permission, settings and audit), then keeps the new form for the next edit.
    if (data.edit === true) {
      const staff = await requireModule(sql, context.userId, "journals", "edit");
      return withDocSave(`expense-entry-edit:${requestId}`, () => withTx(sql, async () => {
        const { journalId } = await editableExpense(sql, requestId);
        const saved = await insideSave(() => saveJournal({ data: { ...journal, id: journalId } }));
        await sql.query("update expense_entry_requests set fingerprint=$2, journal_id=$3 where id=$1", [requestId, fingerprint, saved.id || journalId]);
        // The owner wants no reversals kept: the replaced version and the reversal the edit made are deleted fully (the new version keeps the JV number).
        if (saved.id && saved.id !== journalId) await eraseVouchers(sql, staff, await withReversals(sql, [journalId]), `Expense ${saved.jvNo || ""} edited in Expense Entry: old version removed.`);
        return saved;
      }), { replay: false });
    }
    return withDocSave(`expense-entry:${requestId}`, () => withTx(sql, async () => {
      const prior = await sql.query<{ user_id: string; fingerprint: string; journal_id: string; jv_no: string; entry_no: number }>("select r.*,v.jv_no,v.entry_no from expense_entry_requests r join vouchers v on v.id=r.journal_id where r.id=$1", [requestId]);
      if (prior[0]) {
        if (prior[0].user_id !== context.userId || prior[0].fingerprint !== fingerprint) throw new Error("This save reference was already completed with different data. Check General journal before starting another expense.");
        return { id: prior[0].journal_id, jvNo: prior[0].jv_no, entryNo: prior[0].entry_no };
      }
      const saved = await insideSave(() => saveJournal({ data: journal }));
      await sql.query("insert into expense_entry_requests(id,user_id,fingerprint,journal_id) values($1,$2,$3,$4)", [requestId, context.userId, fingerprint, saved.id]);
      return saved;
    }), { replay: false });
  });


/** Fix 817: Delete removes a saved expense fully (no reversal): Hi-Sec PIN and General Journal delete permission; see eraseVouchers for the limits. */
export const deleteExpense = createServerFn({ method: "POST", name: "expense-entry.deleteExpense" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string; excelCorrected?: boolean; reason?: string }) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const staff = await requireModule(sql, context.userId, "journals", "delete");
    const requestId = text(data.id, 100);
    const correction = cohCorrectionReason(data, staff);
    return insideSave(() => withTx(sql, async () => {
      const { journalId } = await editableExpense(sql, requestId, Boolean(correction));
      const [chain] = await sql.query<{ source_id: string | null }>("select source_id from vouchers where id = $1", [journalId]);
      const older = chain?.source_id ? (await sql.query<{ id: string }>("select id from vouchers where (source_id = $1 or id = $1) and id <> $2", [chain.source_id, journalId])).map(r => r.id) : [];
      await eraseVouchers(sql, staff, await withReversals(sql, [journalId, ...older]), "Expense deleted in Expense Entry.", correction);
      return { ok: true };
    }));
  });

/** Fix 817: deletes fully an Expense Entry or Petty cash voucher that was reversed earlier, together with its reversal. */
export const eraseReversedVoucher = createServerFn({ method: "POST", name: "expense-entry.eraseReversedVoucher" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string; excelCorrected?: boolean; reason?: string }) => d)
  .handler(async ({ data, context }) => {
    mainPcOnly();
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const staff = await requireModule(sql, context.userId, "journals", "delete");
    const id = text(data.id, 100);
    const correction = cohCorrectionReason(data, staff);
    return insideSave(() => withTx(sql, async () => {
      const [row] = await sql.query<Record<string, unknown>>(`select o.id, o.reversed_by from vouchers o where o.id = $1 and coalesce(o.reversed_by,'') <> ''
        and coalesce(o.voucher_type,'') <> 'REVERSAL' and coalesce(o.reversal_of,'') = '' and ${ERASABLE_ORIGIN_SQL}`, [id]);
      if (!row) throw new Error("Only a reversed Expense Entry or Petty cash voucher can be deleted fully here.");
      await eraseVouchers(sql, staff, [asStr(row.id), asStr(row.reversed_by)], "Reversed Expense Entry / Petty cash voucher deleted with its reversal.", correction);
      return { ok: true };
    }));
  });
