import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asDate, asNum, asStr, withTx } from "@/lib/app-db";
import type { Sql } from "@/lib/db";
import type { Staff } from "@/lib/types";
import { nid } from "@/lib/ids";
import { money, moneyHalfUnit } from "@/lib/money";
import { isIsoDate } from "@/lib/fixed-asset";
import { hasPerm } from "@/lib/permissions";
import { requireActiveStaff, requireTick, writeAudit } from "@/lib/staff";
import { insideSave } from "@/lib/save-queue";
import { ensureLiveVoucherColumns, LIVE_VOUCHER_SQL } from "@/lib/journal";
import { getSettings } from "@/lib/server/helpers";
import { requireHiSec } from "@/lib/server/hi-sec";
import { cashLineDetails, moneyAccountKind } from "@/lib/server/cash-details";
import { pettyAccounts } from "@/lib/server/petty-controls";
import { saveJournal } from "@/lib/server/ledger";
import { saveReceipt } from "@/lib/server/sales";
import { savePurchase, saveVendorPayment } from "@/lib/server/purchases";
import { allowBankEntryChange, finishedBankTick } from "@/lib/bank-recon-guard";
import {
  BANK_LINES_MAX, BANK_REASON_MIN, leftToExplain, matchBank, newLines, reconFigures, ruleText, sameAmount, sameCheque,
  type BankEntry, type BankLine, type ReconFigures,
} from "@/lib/bank-recon";

/**
 * Fix 935: bank reconciliation. The lines of a bank statement (imported, or none) are compared with the live entries of one bank account.
 * A tick is a note beside an entry; the books change only when a missing entry is added, through the same saves as the normal screens.
 * One month per bank account is open at a time; when it is finished its ticks belong to it.
 */
type Row = Record<string, unknown>;
const day = (v: unknown) => asDate(v).slice(0, 10);
const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const NO_RIGHT = "You do not have the right Reconcile bank accounts. An administrator gives it in Users & access.";

export type BankAccount = { code: string; name: string; doneTo: string };
export type BankRecon = { id: string; end: string; closing: number; startDate: string; startBalance: number };
export type BankDoneMonth = { id: string; end: string; closing: number; by: string; at: string; last: boolean };
export type BankLineView = BankLine & { state: "ticked" | "same" | "maybe" | "none"; entryId: string; hint: string; pdc: { kind: "receivable" | "payable"; id: string; chequeNo: string; party: string } | null };
export type BankEntryView = BankEntry & { type: string; ticked: boolean; byHand: boolean };
export type BankReport = { account: string; accountCode: string; end: string; startDate: string; startBalance: number; ticked: number; figures: ReconFigures; open: Array<{ date: string; no: string; party: string; details: string; chequeNo: string; amount: number }>; by: string; at: string };
export type BankReconView = {
  accounts: BankAccount[];
  account: BankAccount | null;
  recon: BankRecon | null;
  /** For a new month: where it starts. `first` = nothing finished yet, so the start can be typed. */
  start: { date: string; balance: number; first: boolean };
  lines: BankLineView[];
  entries: BankEntryView[];
  figures: ReconFigures | null;
  left: number;
  ticked: number;
  changed: Array<{ date: string; amount: number; end: string }>;
  olderOpen: number;
  done: BankDoneMonth[];
  columns: Record<string, unknown> | null;
  rights: { expense: boolean; receipt: boolean; payment: boolean; bill: boolean; pdc: boolean };
  auto: boolean;
};

async function requireBankStaff(userId: string): Promise<{ sql: Sql; staff: Staff }> {
  if (typeof window !== "undefined") throw new Error("Bank reconciliation needs the main PC's current program. Update and start SJMR on the main PC, then reload this page.");
  const sql = await appSql();
  const staff = await requireActiveStaff(sql, userId);
  requireTick(staff, "bankRecon", NO_RIGHT);
  if (!(await getSettings(sql)).bank_recon_on) throw new Error("Bank reconciliation is switched off in Settings > Sales & purchases.");
  await ensureLiveVoucherColumns(sql);
  return { sql, staff };
}

async function bankAccounts(sql: Sql): Promise<BankAccount[]> {
  const rows = await sql.query<Row>(
    `select a.*, (select max(r.end_date)::text from bank_recons r where r.account_code = a.code and r.status = 'DONE') as done_to
       from accounts a where a.is_active = true and upper(a.type) = 'ASSET' order by a.code`,
  );
  return rows.filter((r) => asStr(r.account_kind) !== "heading" && moneyAccountKind(r) === "bank").map((r) => ({ code: asStr(r.code), name: asStr(r.name), doneTo: r.done_to ? day(r.done_to) : "" }));
}
async function needAccount(sql: Sql, code: string): Promise<BankAccount> {
  const hit = (await bankAccounts(sql)).find((a) => a.code === code);
  if (!hit) throw new Error("Choose an active bank account.");
  return hit;
}

const mapRecon = (r: Row): BankRecon => ({ id: asStr(r.id), end: day(r.end_date), closing: money(asNum(r.closing)), startDate: day(r.start_date), startBalance: money(asNum(r.start_balance)) });
async function openRecon(sql: Sql, code: string, lock = false): Promise<BankRecon | null> {
  const [r] = await sql.query<Row>(`select * from bank_recons where account_code = $1 and status = 'OPEN'${lock ? " for update" : ""}`, [code]);
  return r ? mapRecon(r) : null;
}
async function needRecon(sql: Sql, code: string): Promise<BankRecon> {
  const r = await openRecon(sql, code, true);
  if (!r) throw new Error("Enter the statement date and closing balance first.");
  return r;
}
async function bookBalance(sql: Sql, code: string, upTo: string): Promise<number> {
  const [r] = await sql.query<{ v: number }>(`select coalesce(sum(l.debit - l.credit), 0)::float8 as v from vouchers v join voucher_lines l on l.voucher_id = v.id where l.account_code = $1 and v.voucher_date <= $2 and ${LIVE_VOUCHER_SQL}`, [code, upTo]);
  return money(asNum(r?.v));
}

type Tick = { id: string; lineId: string; voucherId: string; sourceType: string; sourceId: string; date: string; amount: number; groupId: string; reconId: string; how: string };
type Repair = { moves: Array<{ tick: Tick; lineId: string; voucherId: string; date: string }>; dead: Tick[]; changed: Array<Tick & { end: string }>; live: Tick[] };

/**
 * A ticked entry that was edited is a new voucher in the books. The same document with the same amount keeps its tick; a changed amount,
 * date after the statement, or a deleted entry loses it in the open month, and is named in a finished month.
 */
async function readTicks(sql: Sql, code: string, end: string): Promise<Repair> {
  const rows = await sql.query<Row>(
    `select t.*, t.entry_date::text as day, r.end_date::text as recon_end, r.status as recon_status,
            exists(select 1 from voucher_lines l join vouchers v on v.id = l.voucher_id where l.id = t.line_id and ${LIVE_VOUCHER_SQL}) as live
       from bank_ticks t left join bank_recons r on r.id = t.recon_id where t.account_code = $1`,
    [code],
  );
  const out: Repair = { moves: [], dead: [], changed: [], live: [] };
  const taken = new Set(rows.map((r) => asStr(r.line_id)));
  for (const r of rows) {
    const tick: Tick = { id: asStr(r.id), lineId: asStr(r.line_id), voucherId: asStr(r.voucher_id), sourceType: asStr(r.source_type), sourceId: asStr(r.source_id), date: day(r.day), amount: money(asNum(r.amount)), groupId: asStr(r.group_id), reconId: asStr(r.recon_id), how: asStr(r.how) };
    const limit = tick.reconId ? day(r.recon_end) : end;
    if (r.live === true) { out.live.push(tick); continue; }
    const next = tick.sourceId ? (await sql.query<Row>(
      `select l.id, l.voucher_id, v.voucher_date::text as day, (l.debit - l.credit)::float8 as amount from vouchers v join voucher_lines l on l.voucher_id = v.id
        where l.account_code = $1 and coalesce(v.source_type, '') = $2 and (v.source_id = $3 or v.id = $3) and ${LIVE_VOUCHER_SQL} order by v.created_at desc, l.id`,
      [code, tick.sourceType, tick.sourceId],
    )).find((n) => !taken.has(asStr(n.id)) && sameAmount(asNum(n.amount), tick.amount) && day(n.day) <= limit) : undefined;
    if (next) {
      taken.add(asStr(next.id));
      out.moves.push({ tick, lineId: asStr(next.id), voucherId: asStr(next.voucher_id), date: day(next.day) });
      out.live.push({ ...tick, lineId: asStr(next.id), voucherId: asStr(next.voucher_id), date: day(next.day) });
    } else if (tick.reconId) out.changed.push({ ...tick, end: limit });
    else out.dead.push(tick);
  }
  // several entries for one bank line belong together: when one is gone the line is open again
  const broken = new Set(out.dead.map((t) => t.groupId).filter(Boolean));
  out.dead.push(...out.live.filter((t) => broken.has(t.groupId)));
  out.live = out.live.filter((t) => !broken.has(t.groupId));
  return out;
}
async function saveRepairs(sql: Sql, code: string, end: string): Promise<Tick[]> {
  const r = await readTicks(sql, code, end);
  const dead = new Set(r.dead.map((t) => t.id));
  for (const m of r.moves) if (!dead.has(m.tick.id)) await sql.query("update bank_ticks set line_id = $2, voucher_id = $3, entry_date = $4 where id = $1", [m.tick.id, m.lineId, m.voucherId, m.date]);
  if (dead.size) {
    await sql.query("delete from bank_ticks where id = any($1::text[]) and recon_id is null", [[...dead]]);
    await sql.query("update bank_lines set group_id = '' where account_code = $1 and recon_id is null and group_id <> '' and group_id = any($2::text[])", [code, [...new Set(r.dead.map((t) => t.groupId))]]);
  }
  return r.live;
}

const mapLine = (r: Row): BankLine => ({ id: asStr(r.id), date: day(r.day), text: asStr(r.descr), chequeNo: asStr(r.cheque_no), amount: money(asNum(r.amount)), groupId: asStr(r.group_id), refused: asStr(r.refused).split(",").filter(Boolean) });
const readLines = async (sql: Sql, code: string, after: string, end: string) =>
  (await sql.query<Row>("select *, line_date::text as day from bank_lines where account_code = $1 and recon_id is null and line_date > $2 and line_date <= $3 order by line_date, sort_order, id", [code, after, end])).map(mapLine);

/** The day the first reconciliation of this account started: older entries are normally on statements from before. */
async function firstStart(sql: Sql, code: string): Promise<string> {
  const [r] = await sql.query<{ d: string | null }>("select min(start_date)::text as d from bank_recons where account_code = $1", [code]);
  return r?.d ? day(r.d) : "";
}

/** The live entries of the account up to the statement date that are not in a finished month. */
async function readEntries(sql: Sql, code: string, end: string, first: string, ticks: Tick[], amounts: number[] | null): Promise<BankEntryView[]> {
  const done = ticks.filter((t) => t.reconId).map((t) => t.lineId), mine = new Map(ticks.filter((t) => !t.reconId).map((t) => [t.lineId, t]));
  const rows = (await sql.query<Row>(
    `select l.id, l.voucher_id, v.voucher_date::text as day, v.source_type, v.source_id, v.ref_no, v.jv_no, v.entry_no, l.debit, l.credit, coalesce(l.cheque_no, '') as cheque_no,
            coalesce(nullif(l.narration, ''), v.narration, '') as narration
       from vouchers v join voucher_lines l on l.voucher_id = v.id
      where l.account_code = $1 and v.voucher_date <= $2 and v.voucher_date > $3 and l.debit <> l.credit and not (l.id = any($4::text[])) and ${LIVE_VOUCHER_SQL}
      order by v.voucher_date, v.entry_no, v.created_at, l.id limit 20001`,
    [code, end, addDays(first, -400), done],
  ));
  if (rows.length > 20000) throw new Error("Too many entries for one statement. Finish shorter periods, for example month by month.");
  // the older ones only when they can be meant (same amount as an open line, or ticked), or when the person asks for them (`amounts` null)
  const shown = rows.filter((r) => day(r.day) > first || mine.has(asStr(r.id)) || !amounts || amounts.some((n) => sameAmount(n, asNum(r.debit) - asNum(r.credit))));
  const ids = [...new Set(shown.map((r) => asStr(r.voucher_id)))], sources = [...new Set(shown.map((r) => asStr(r.source_id)).filter(Boolean))];
  const cheques = new Map<string, string>();
  for (const table of ["receipts", "vendor_payments"]) {
    for (const r of ids.length ? await sql.query<Row>(`select id, cheque_no, pdc_status_jv_id from ${table} where coalesce(cheque_no, '') <> '' and (id = any($1::text[]) or pdc_status_jv_id = any($2::text[]))`, [sources, ids]) : []) {
      cheques.set(asStr(r.id), asStr(r.cheque_no));
      if (r.pdc_status_jv_id) cheques.set(asStr(r.pdc_status_jv_id), asStr(r.cheque_no));
    }
  }
  const details = await cashLineDetails(sql, shown.map((r) => ({ voucherId: asStr(r.voucher_id), code, narration: asStr(r.narration), debit: asNum(r.debit), credit: asNum(r.credit) })), "bank");
  return shown.map((r, i) => {
    const tick = mine.get(asStr(r.id));
    return {
      id: asStr(r.id), voucherId: asStr(r.voucher_id), date: day(r.day),
      no: asStr(r.jv_no) || asStr(r.ref_no) || `#${asNum(r.entry_no)}`,
      party: details[i].party, details: details[i].details || details[i].account, type: details[i].type,
      chequeNo: asStr(r.cheque_no) || cheques.get(asStr(r.source_id)) || cheques.get(asStr(r.voucher_id)) || "",
      amount: money(asNum(r.debit) - asNum(r.credit)), groupId: tick?.groupId || "", old: day(r.day) <= first, ticked: Boolean(tick), byHand: Boolean(tick && !tick.groupId),
    };
  });
}

async function doneMonths(sql: Sql, code: string): Promise<BankDoneMonth[]> {
  const rows = await sql.query<Row>("select id, end_date::text as day, closing, finished_by, finished_at from bank_recons where account_code = $1 and status = 'DONE' order by end_date desc limit 120", [code]);
  return rows.map((r, i) => ({ id: asStr(r.id), end: day(r.day), closing: money(asNum(r.closing)), by: asStr(r.finished_by), at: r.finished_at ? new Date(r.finished_at as string).toISOString() : "", last: i === 0 }));
}

async function newStart(sql: Sql, code: string, end: string): Promise<BankReconView["start"]> {
  const [last] = await sql.query<Row>("select end_date::text as day, closing from bank_recons where account_code = $1 and status = 'DONE' order by end_date desc limit 1", [code]);
  if (last) return { date: day(last.day), balance: money(asNum(last.closing)), first: false };
  const before = addDays(`${end.slice(0, 7)}-01`, -1);
  return { date: before, balance: await bookBalance(sql, code, before), first: true };
}

type State = { recon: BankRecon; lines: BankLine[]; entries: BankEntryView[]; ticks: Tick[]; ticked: number; figures: ReconFigures; first: string };
async function state(sql: Sql, code: string, recon: BankRecon, ticks: Tick[], older: boolean): Promise<State> {
  const first = await firstStart(sql, code) || recon.startDate;
  const open = new Set(ticks.map((t) => t.groupId).filter(Boolean));
  const lines = (await readLines(sql, code, recon.startDate, recon.end)).map((l) => (l.groupId && !open.has(l.groupId) ? { ...l, groupId: "" } : l));
  const entries = await readEntries(sql, code, recon.end, first, ticks, older ? null : lines.filter((l) => !l.groupId).map((l) => l.amount));
  const ticked = money(ticks.filter((t) => !t.reconId).reduce((n, t) => n + t.amount, 0));
  const figures = reconFigures({ book: await bookBalance(sql, code, recon.end), closing: recon.closing, start: recon.startBalance, ticked, open: entries.filter((e) => !e.ticked && !e.old) });
  return { recon, lines, entries, ticks, ticked, figures, first };
}

export const getBankRecon = createServerFn({ method: "GET", name: "bank-recon.getBankRecon" })
  .middleware([authMiddleware])
  .validator((d?: { account?: string; older?: boolean; end?: string }) => ({ account: text(d?.account, 40), older: d?.older === true, end: isIsoDate(d?.end || "") ? String(d?.end) : "" }))
  .handler(async ({ data, context }): Promise<BankReconView> => {
    const { sql, staff } = await requireBankStaff(context.userId);
    const settings = await getSettings(sql);
    const can = (module: Parameters<typeof hasPerm>[1]) => hasPerm(staff.permissions, module, "add", staff.role);
    const accounts = await bankAccounts(sql);
    const account = accounts.find((a) => a.code === data.account) || null;
    const out: BankReconView = {
      accounts, account, recon: null, start: { date: "", balance: 0, first: true }, lines: [], entries: [], figures: null, left: 0, ticked: 0, changed: [], olderOpen: 0, done: [], columns: null,
      rights: { expense: can("journals"), receipt: can("receipts"), payment: can("vendorPayments"), bill: can("purchases"), pdc: can("pdc") }, auto: settings.bank_auto_on !== false,
    };
    if (!account) return out;
    out.done = await doneMonths(sql, account.code);
    const [file] = await sql.query<{ value: string }>("select value from bank_rules where account_code = $1 and kind = 'FILE' limit 1", [account.code]);
    try { out.columns = file ? JSON.parse(file.value) : null; } catch { out.columns = null; }
    const recon = await openRecon(sql, account.code);
    const repair = await readTicks(sql, account.code, recon?.end || "");
    out.changed = repair.changed.map((t) => ({ date: t.date, amount: t.amount, end: t.end }));
    if (!recon) { out.start = await newStart(sql, account.code, data.end || new Date().toISOString().slice(0, 10)); return out; }
    const s = await state(sql, account.code, recon, repair.live, data.older);
    out.recon = recon;
    out.start = { date: recon.startDate, balance: recon.startBalance, first: !out.done.length };
    out.entries = s.entries;
    out.ticked = s.ticked;
    out.figures = s.figures;
    out.left = leftToExplain(recon.closing, recon.startBalance, s.ticked);
    out.olderOpen = s.entries.filter((e) => e.old && !e.ticked).length;
    const openLines = s.lines.filter((l) => !l.groupId), pairs = matchBank(openLines, s.entries.filter((e) => !e.ticked), settings.bank_auto_days ?? 5);
    const nothing = openLines.filter((l) => !pairs.has(l.id));
    const hints = await lineHints(sql, account.code, recon.end, nothing);
    const pdc = await waitingCheques(sql, openLines.filter((l) => pairs.get(l.id)?.result !== "same"));
    out.lines = s.lines.map((l) => {
      const pair = pairs.get(l.id);
      return { ...l, state: l.groupId ? "ticked" : pair?.result || "none", entryId: pair?.entryId || "", hint: hints.get(l.id) || "", pdc: pdc.get(l.id) || null };
    });
    return out;
  });

/** An entry with the same amount that is dated after the statement: the person sees why the line stays open. */
async function lineHints(sql: Sql, code: string, end: string, lines: BankLine[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!lines.length) return out;
  const rows = await sql.query<Row>(`select v.voucher_date::text as day, coalesce(nullif(v.jv_no, ''), v.ref_no, '') as no, (l.debit - l.credit)::float8 as amount from vouchers v join voucher_lines l on l.voucher_id = v.id
    where l.account_code = $1 and v.voucher_date > $2 and v.voucher_date <= $3 and ${LIVE_VOUCHER_SQL} order by v.voucher_date`, [code, end, addDays(end, 31)]);
  for (const l of lines) {
    const r = rows.find((x) => sameAmount(asNum(x.amount), l.amount));
    if (r) out.set(l.id, `${asStr(r.no)} has this amount but is dated ${day(r.day).split("-").reverse().join("/")}, after the statement.`);
  }
  return out;
}

/** A cheque on the statement that still waits in PDC Management. */
async function waitingCheques(sql: Sql, lines: BankLine[]) {
  const out = new Map<string, NonNullable<BankLineView["pdc"]>>();
  for (const [kind, table, party, id] of [["receivable", "receipts", "customers", "customer_id"], ["payable", "vendor_payments", "suppliers", "supplier_id"]] as const) {
    const want = lines.filter((l) => (kind === "receivable" ? l.amount > 0 : l.amount < 0));
    if (!want.length) continue;
    const rows = await sql.query<Row>(`select d.id, d.cheque_no, d.amount, p.name from ${table} d left join ${party} p on p.id = d.${id} where d.pdc_status = 'PENDING' and coalesce(d.cheque_no, '') <> ''`);
    for (const l of want) {
      const r = rows.find((x) => sameAmount(asNum(x.amount), Math.abs(l.amount)) && sameCheque(l, { chequeNo: asStr(x.cheque_no) }));
      if (r) out.set(l.id, { kind, id: asStr(r.id), chequeNo: asStr(r.cheque_no), party: asStr(r.name) });
    }
  }
  return out;
}

/** The small marks on other screens: up to which day each bank account is reconciled. Needs the right to see the accounts only. */
export const bankDoneTo = createServerFn({ method: "GET", name: "bank-recon.bankDoneTo" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Record<string, string>> => {
    const sql = await appSql();
    const staff = await requireActiveStaff(sql, context.userId);
    if (!hasPerm(staff.permissions, "accounts", "view", staff.role) || !(await getSettings(sql)).bank_recon_on) return {};
    return Object.fromEntries((await bankAccounts(sql)).filter((a) => a.doneTo).map((a) => [a.code, a.doneTo]));
  });

/** "On the bank statement 05/11/2026" on a receipt or payment. */
export const bankMark = createServerFn({ method: "GET", name: "bank-recon.bankMark" })
  .middleware([authMiddleware])
  .validator((d: { kind: "receipt" | "payment"; id: string }) => ({ kind: d?.kind === "payment" ? ("payment" as const) : ("receipt" as const), id: text(d?.id, 100) }))
  .handler(async ({ data, context }): Promise<{ date: string }> => {
    const sql = await appSql();
    const staff = await requireActiveStaff(sql, context.userId);
    if (!hasPerm(staff.permissions, data.kind === "receipt" ? "receipts" : "vendorPayments", "view", staff.role) || !(await getSettings(sql)).bank_recon_on) return { date: "" };
    const table = data.kind === "receipt" ? "receipts" : "vendor_payments";
    const [r] = await sql.query<{ d: string | null }>(
      `select coalesce(max(b.line_date), max(coalesce(r.end_date, t.entry_date)))::text as d from bank_ticks t
         left join bank_lines b on b.group_id = t.group_id and t.group_id <> '' left join bank_recons r on r.id = t.recon_id
        where (t.source_type = $2 and t.source_id = $1) or t.voucher_id = (select pdc_status_jv_id from ${table} where id = $1)`,
      [data.id, data.kind === "receipt" ? "Receipt" : "VendorPayment"],
    );
    return { date: r?.d ? day(r.d) : "" };
  });

/** Statement date and closing balance of the month that is being worked on. The first time also where it starts. */
export const startBankRecon = createServerFn({ method: "POST", name: "bank-recon.startBankRecon" })
  .middleware([authMiddleware])
  .validator((d: { account: string; end: string; closing: number; startDate?: string; startBalance?: number }) => d)
  .handler(async ({ data, context }) => {
    const { sql, staff } = await requireBankStaff(context.userId);
    const account = await needAccount(sql, text(data.account, 40));
    const end = String(data.end || ""), closing = Number(data.closing);
    if (!isIsoDate(end)) throw new Error("Enter the date of the statement.");
    if (!Number.isFinite(closing)) throw new Error("Enter the closing balance of the statement.");
    return withTx(sql, async () => {
      const recon = await openRecon(sql, account.code, true), start = await newStart(sql, account.code, end);
      if (start.first) {
        if (isIsoDate(data.startDate || "")) start.date = String(data.startDate);
        else if (recon) start.date = recon.startDate;
        if (data.startBalance !== undefined && data.startBalance !== null && Number.isFinite(Number(data.startBalance))) start.balance = money(data.startBalance);
        else start.balance = recon && recon.startDate === start.date ? recon.startBalance : await bookBalance(sql, account.code, start.date);
      }
      if (end <= start.date) throw new Error(`The statement date must be after ${start.date.split("-").reverse().join("/")}, where this month starts.`);
      if (recon) await sql.query("update bank_recons set end_date = $2, closing = $3, start_date = $4, start_balance = $5 where id = $1", [recon.id, end, money(closing), start.date, start.balance]);
      else await sql.query("insert into bank_recons (id, account_code, end_date, closing, start_date, start_balance, created_by) values ($1,$2,$3,$4,$5,$6,$7)", [nid(), account.code, end, money(closing), start.date, start.balance, staff.name]);
      // an earlier statement date: entries dated after it are not on this statement
      const gone = await sql.query<{ group_id: string }>("delete from bank_ticks where account_code = $1 and recon_id is null and entry_date > $2 returning group_id", [account.code, end]);
      const groups = gone.map((g) => g.group_id).filter(Boolean);
      if (groups.length) {
        await sql.query("delete from bank_ticks where account_code = $1 and recon_id is null and group_id = any($2::text[])", [account.code, groups]);
        await sql.query("update bank_lines set group_id = '' where account_code = $1 and recon_id is null and group_id = any($2::text[])", [account.code, groups]);
      }
      return { ok: true };
    });
  });

type NewLine = { date: string; text: string; chequeNo: string; amount: number; balance: number | null };
export const importBankLines = createServerFn({ method: "POST", name: "bank-recon.importBankLines" })
  .middleware([authMiddleware])
  .validator((d: { account: string; lines: NewLine[]; columns?: Record<string, unknown>; fileName?: string }) => d)
  .handler(async ({ data, context }) => {
    const { sql, staff } = await requireBankStaff(context.userId);
    const account = await needAccount(sql, text(data.account, 40));
    if (!Array.isArray(data.lines) || !data.lines.length) throw new Error("The file has no lines to import.");
    if (data.lines.length > BANK_LINES_MAX) throw new Error(`One file can have up to ${BANK_LINES_MAX} lines. Export a shorter period.`);
    const file = data.lines.map((l, i) => {
      const amount = money(Number(l.amount)), balance = l.balance === null || l.balance === undefined ? null : Number(l.balance);
      if (!isIsoDate(String(l.date || "")) || !Number.isFinite(Number(l.amount)) || Math.abs(amount) < moneyHalfUnit() || (balance !== null && !Number.isFinite(balance))) throw new Error(`Line ${i + 1} of the file has no clear date or amount.`);
      return { date: String(l.date), text: text(l.text, 300), chequeNo: text(l.chequeNo, 40), amount, balance: balance === null ? null : money(balance) };
    });
    return withTx(sql, async () => {
      // lines of a finished month, or from before the first start, are not needed
      const from = account.doneTo || (await openRecon(sql, account.code, true))?.startDate || "";
      const after = from ? file.filter((l) => l.date > from) : file;
      const here = (await sql.query<Row>("select line_date::text as day, descr, amount, balance from bank_lines where account_code = $1", [account.code]))
        .map((r) => ({ date: day(r.day), text: asStr(r.descr), amount: asNum(r.amount), balance: r.balance === null ? null : asNum(r.balance) }));
      const fresh = newLines(after, here), importId = nid();
      const [max] = await sql.query<{ n: number }>("select coalesce(max(sort_order), 0)::int as n from bank_lines where account_code = $1", [account.code]);
      for (const [i, l] of fresh.entries()) {
        await sql.query("insert into bank_lines (id, account_code, line_date, descr, cheque_no, amount, balance, import_id, sort_order) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [nid(), account.code, l.date, l.text, l.chequeNo, l.amount, l.balance, importId, asNum(max?.n) + i + 1]);
      }
      if (data.columns && typeof data.columns === "object") await saveRule(sql, account.code, "FILE", "", data.columns);
      await writeAudit(sql, staff, { action: "BANK_STATEMENT_IMPORT", entityType: "BankReconciliation", entityId: account.code, entityNo: account.name, notes: `${fresh.length} lines imported${data.fileName ? ` from ${text(data.fileName, 100)}` : ""}, ${file.length - fresh.length} left out (already here or in a finished month).` });
      const recon = await openRecon(sql, account.code);
      const ticked = recon && (await getSettings(sql)).bank_auto_on !== false ? await tickEqual(sql, staff, account.code, recon) : 0;
      return { added: fresh.length, here: after.length - fresh.length, finished: file.length - after.length, ticked };
    });
  });

async function saveRule(sql: Sql, account: string, kind: string, match: string, value: unknown) {
  await sql.query(`insert into bank_rules (id, account_code, kind, match_text, value) values ($1,$2,$3,$4,$5)
    on conflict (account_code, kind, match_text) do update set value = excluded.value, updated_at = now()`, [nid(), account, kind, match, JSON.stringify(value).slice(0, 4000)]);
}

async function putTicks(sql: Sql, staff: Staff, code: string, entries: Array<{ id: string }>, lineIds: string[], how: string) {
  const group = lineIds.length ? nid() : "";
  for (const e of entries) {
    const [v] = await sql.query<Row>(`select l.voucher_id, v.voucher_date::text as day, (l.debit - l.credit)::float8 as amount, coalesce(v.source_type, '') as source_type, coalesce(nullif(v.source_id, ''), v.id) as source_id
      from voucher_lines l join vouchers v on v.id = l.voucher_id where l.id = $1 and l.account_code = $2 and ${LIVE_VOUCHER_SQL}`, [e.id, code]);
    if (!v) throw new Error("This entry was changed or deleted meanwhile. Reload the page.");
    const put = await sql.query("insert into bank_ticks (id, account_code, voucher_id, line_id, source_type, source_id, entry_date, amount, group_id, how, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict (line_id) do nothing returning id",
      [nid(), code, asStr(v.voucher_id), e.id, asStr(v.source_type), asStr(v.source_id), day(v.day), money(asNum(v.amount)), group, how, staff.name]);
    if (!put.length) throw new Error("This entry is ticked already. Reload the page.");
  }
  if (lineIds.length) {
    const set = await sql.query("update bank_lines set group_id = $3 where account_code = $1 and recon_id is null and group_id = '' and id = any($2::text[]) returning id", [code, lineIds, group]);
    if (set.length !== lineIds.length) throw new Error("This bank line is ticked already. Reload the page.");
  }
}

/** Ticks every line that is surely the same entry. */
async function tickEqual(sql: Sql, staff: Staff, code: string, recon: BankRecon): Promise<number> {
  const ticks = await saveRepairs(sql, code, recon.end), s = await state(sql, code, recon, ticks, false);
  const pairs = matchBank(s.lines.filter((l) => !l.groupId), s.entries.filter((e) => !e.ticked), (await getSettings(sql)).bank_auto_days ?? 5);
  let n = 0;
  for (const [lineId, p] of pairs) if (p.result === "same") { await putTicks(sql, staff, code, [{ id: p.entryId }], [lineId], "auto"); n += 1; }
  return n;
}

export const tickEqualLines = createServerFn({ method: "POST", name: "bank-recon.tickEqualLines" })
  .middleware([authMiddleware])
  .validator((d: { account: string }) => d)
  .handler(async ({ data, context }) => {
    const { sql, staff } = await requireBankStaff(context.userId);
    const account = await needAccount(sql, text(data.account, 40));
    return withTx(sql, async () => ({ ticked: await tickEqual(sql, staff, account.code, await needRecon(sql, account.code)) }));
  });

/** One or several bank lines with one or several entries; both sides must add up to the same amount. Without lines: entries ticked by hand. */
export const tickBank = createServerFn({ method: "POST", name: "bank-recon.tickBank" })
  .middleware([authMiddleware])
  .validator((d: { account: string; lineIds?: string[]; entryIds: string[] }) => d)
  .handler(async ({ data, context }) => {
    const { sql, staff } = await requireBankStaff(context.userId);
    const account = await needAccount(sql, text(data.account, 40));
    const list = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map((x) => text(x, 100)).filter(Boolean))].slice(0, 200);
    const lineIds = list(data.lineIds), entryIds = list(data.entryIds);
    if (!entryIds.length) throw new Error("Choose the SJMR entry.");
    return withTx(sql, async () => {
      const recon = await needRecon(sql, account.code);
      await saveRepairs(sql, account.code, recon.end);
      const rows = await sql.query<Row>("select (l.debit - l.credit)::float8 as amount, v.voucher_date::text as day from voucher_lines l join vouchers v on v.id = l.voucher_id where l.id = any($1::text[]) and l.account_code = $2", [entryIds, account.code]);
      if (rows.some((r) => day(r.day) > recon.end)) throw new Error("This entry is dated after the statement.");
      if (lineIds.length) {
        const lines = await sql.query<Row>("select amount from bank_lines where id = any($1::text[]) and account_code = $2 and line_date <= $3", [lineIds, account.code, recon.end]);
        const bank = money(lines.reduce((n, r) => n + asNum(r.amount), 0)), books = money(rows.reduce((n, r) => n + asNum(r.amount), 0));
        if (lines.length !== lineIds.length || rows.length !== entryIds.length) throw new Error("This was changed meanwhile. Reload the page.");
        if (!sameAmount(bank, books)) throw new Error(`The chosen entries are ${books}, the bank line is ${bank}. They must be equal.`);
      }
      await putTicks(sql, staff, account.code, entryIds.map((id) => ({ id })), lineIds, lineIds.length ? "chosen" : "hand");
      return { ok: true };
    });
  });

export const untickBank = createServerFn({ method: "POST", name: "bank-recon.untickBank" })
  .middleware([authMiddleware])
  .validator((d: { account: string; groupId?: string; entryId?: string }) => d)
  .handler(async ({ data, context }) => {
    const { sql } = await requireBankStaff(context.userId);
    const code = text(data.account, 40), group = text(data.groupId, 100), entry = text(data.entryId, 100);
    if (!group && !entry) throw new Error("Choose the line.");
    return withTx(sql, async () => {
      await needRecon(sql, code);
      if (group) {
        await sql.query("delete from bank_ticks where account_code = $1 and recon_id is null and group_id = $2", [code, group]);
        await sql.query("update bank_lines set group_id = '' where account_code = $1 and recon_id is null and group_id = $2", [code, group]);
      } else await sql.query("delete from bank_ticks where account_code = $1 and recon_id is null and group_id = '' and line_id = $2", [code, entry]);
      return { ok: true };
    });
  });

/** "No": this entry is not proposed for this bank line again. */
export const refuseBankMatch = createServerFn({ method: "POST", name: "bank-recon.refuseBankMatch" })
  .middleware([authMiddleware])
  .validator((d: { account: string; lineId: string; entryId: string }) => d)
  .handler(async ({ data, context }) => {
    const { sql } = await requireBankStaff(context.userId);
    return withTx(sql, async () => {
      const [l] = await sql.query<{ refused: string }>("select refused from bank_lines where id = $1 and account_code = $2 and recon_id is null for update", [text(data.lineId, 100), text(data.account, 40)]);
      if (!l) throw new Error("This bank line was changed meanwhile. Reload the page.");
      const list = [...new Set([...l.refused.split(",").filter(Boolean), text(data.entryId, 100).replace(/,/g, "")])].slice(-50);
      await sql.query("update bank_lines set refused = $2 where id = $1", [text(data.lineId, 100), list.join(",")]);
      return { ok: true };
    });
  });

/** Lines of a wrong file: only the ones that are not ticked and not in a finished month. The books are not touched. */
export const removeBankLines = createServerFn({ method: "POST", name: "bank-recon.removeBankLines" })
  .middleware([authMiddleware])
  .validator((d: { account: string; lineIds: string[] }) => d)
  .handler(async ({ data, context }) => {
    const { sql, staff } = await requireBankStaff(context.userId);
    const code = text(data.account, 40), ids = (Array.isArray(data.lineIds) ? data.lineIds : []).map((x) => text(x, 100)).slice(0, BANK_LINES_MAX);
    return withTx(sql, async () => {
      const gone = await sql.query<Row>("delete from bank_lines where account_code = $1 and recon_id is null and group_id = '' and id = any($2::text[]) returning line_date::text as day, descr, amount", [code, ids]);
      if (gone.length) await writeAudit(sql, staff, { action: "BANK_LINES_REMOVED", entityType: "BankReconciliation", entityId: code, notes: `${gone.length} imported bank lines removed: ${gone.slice(0, 5).map((r) => `${day(r.day)} ${asStr(r.descr).slice(0, 40)} ${asNum(r.amount)}`).join("; ")}` });
      return { removed: gone.length };
    });
  });

export type BankAddOptions = {
  expenses: Array<{ code: string; name: string }>; incomes: Array<{ code: string; name: string }>; money: Array<{ code: string; name: string }>;
  services: Array<{ id: string; name: string; account: string }>; rates: Array<{ id: string; name: string; rate: number }>;
  suggestion: Record<string, unknown> | null;
};
export const bankAddOptions = createServerFn({ method: "GET", name: "bank-recon.bankAddOptions" })
  .middleware([authMiddleware])
  .validator((d: { account: string; lineId: string }) => ({ account: text(d?.account, 40), lineId: text(d?.lineId, 100) }))
  .handler(async ({ data, context }): Promise<BankAddOptions> => {
    const { sql } = await requireBankStaff(context.userId);
    const lists = await pettyAccounts(sql);
    const rows = await sql.query<Row>("select * from accounts where is_active = true order by code");
    const pick = (r: Row) => ({ code: asStr(r.code), name: asStr(r.name) });
    const usable = rows.filter((r) => asStr(r.account_kind) !== "heading");
    const spend = new Map([...lists.expenses, ...lists.spendAccounts].map((a) => [a.code, { code: a.code, name: a.name }]));
    const others = lists.spendAccounts.filter((a) => !lists.expenses.some((e) => e.code === a.code)).map((a) => ({ code: a.code, name: a.name }));
    const [line] = await sql.query<{ descr: string }>("select descr from bank_lines where id = $1 and account_code = $2", [data.lineId, data.account]);
    const key = line ? ruleText(line.descr) : "";
    const [rule] = key ? await sql.query<{ value: string }>("select value from bank_rules where account_code = $1 and kind = 'ADD' and match_text = $2", [data.account, key]) : [];
    const remembered = (): BankAddOptions["suggestion"] => { try { return rule ? JSON.parse(rule.value) : null; } catch { return null; } };
    return {
      expenses: [...spend.values()],
      incomes: [...usable.filter((r) => ["REVENUE", "INCOME"].includes(asStr(r.type).toUpperCase())).map(pick), ...others],
      money: usable.filter((r) => asStr(r.code) !== data.account && moneyAccountKind(r) !== "").map(pick),
      services: (await sql.query<Row>("select i.id, i.name, coalesce(a.name, i.expense_account, '') as account from items i left join accounts a on a.code = i.expense_account where i.is_service = true and coalesce(i.is_active, true) = true order by i.name limit 500")).map((r) => ({ id: asStr(r.id), name: asStr(r.name), account: asStr(r.account) })),
      rates: (await sql.query<Row>("select id, name, rate from tax_rates where is_active = true and rate > 0 order by rate, name")).map((r) => ({ id: asStr(r.id), name: asStr(r.name), rate: asNum(r.rate) })),
      suggestion: remembered(),
    };
  });

export type BankAdd = {
  account: string; lineId: string; kind: "expense" | "income" | "receipt" | "payment" | "transfer"; note?: string; remember?: boolean;
  /** expense, income: the ledger account; transfer: the other cash or bank account */
  code?: string;
  customerId?: string; invoiceId?: string; supplierId?: string; purchaseId?: string;
  /** an expense with tax is a purchase bill, so the tax return counts it */
  tax?: { supplierId: string; billNo: string; itemId: string; rateId: string; net: number };
  filedPeriodPin?: string;
  /** The person agreed that the money is more than is due (an advance). */
  advanceOk?: boolean;
};
/** Makes the missing entry through the normal save of that document (its rights, numbers, dates and tax rules), then ticks it. All or nothing. */
export const addFromBank = createServerFn({ method: "POST", name: "bank-recon.addFromBank" })
  .middleware([authMiddleware])
  .validator((d: BankAdd) => d)
  .handler(async ({ data, context }) => {
    const { sql, staff } = await requireBankStaff(context.userId);
    const account = await needAccount(sql, text(data.account, 40));
    return withTx(sql, async () => {
      const recon = await needRecon(sql, account.code);
      await saveRepairs(sql, account.code, recon.end);
      const [row] = await sql.query<Row>("select *, line_date::text as day from bank_lines where id = $1 and account_code = $2 and recon_id is null for update", [text(data.lineId, 100), account.code]);
      if (!row || asStr(row.group_id)) throw new Error("This bank line is ticked already. Reload the page.");
      const line = mapLine(row), amount = Math.abs(line.amount), into = line.amount > 0;
      if (line.date > recon.end) throw new Error("This bank line is after the statement date.");
      const note = text(data.note, 300) || line.text || "Bank statement";
      const pin = { filedPeriodPin: data.filedPeriodPin };
      const active = async (code: string) => {
        const [a] = await sql.query<{ code: string }>("select code from accounts where code = $1 and is_active = true", [code]);
        if (!a || code === account.code) throw new Error("Choose the account.");
        return code;
      };
      let made: { type: string; id: string; no: string };
      if (data.kind === "receipt" || data.kind === "payment") {
        if (into !== (data.kind === "receipt")) throw new Error(into ? "Money that came in cannot be a payment." : "Money that went out cannot be a receipt.");
        const party = data.kind === "receipt" ? { table: "customers", id: text(data.customerId, 100) } : { table: "suppliers", id: text(data.supplierId, 100) };
        const [due] = data.advanceOk === true ? await sql.query<{ balance: number }>(`select balance from ${party.table} where id = $1`, [party.id]) : [];
        const common = { ...(due ? { advanceAck: money(amount - asNum(due.balance)) } : {}), amount, paymentMethod: "BANK_TRANSFER", cashAccount: account.code, notes: note, autoNumber: true, ...pin };
        if (data.kind === "receipt") {
          const r = await insideSave(() => saveReceipt({ data: { ...common, customerId: text(data.customerId, 100), invoiceId: text(data.invoiceId, 100) || null, receiptDate: line.date } }));
          made = { type: "Receipt", id: r.id, no: r.receiptNo };
        } else {
          const r = await insideSave(() => saveVendorPayment({ data: { ...common, supplierId: text(data.supplierId, 100), purchaseId: text(data.purchaseId, 100) || null, paymentDate: line.date } }));
          made = { type: "VendorPayment", id: r.id, no: r.paymentNo };
        }
      } else if (data.kind === "expense" && data.tax) {
        if (into) throw new Error("Money that came in is not an expense.");
        const net = money(Number(data.tax.net)), vat = money(amount - net);
        if (!(net > 0) || vat < 0) throw new Error("Enter the amount before tax.");
        const itemId = text(data.tax.itemId, 100);
        const [item] = await sql.query<{ name: string }>("select name from items where id = $1 and is_service = true", [itemId]);
        if (!item) throw new Error("Choose the service item of this charge.");
        const r = await insideSave(() => savePurchase({ data: {
          supplierId: text(data.tax!.supplierId, 100), supplierInvNo: text(data.tax!.billNo, 100), purchaseDate: line.date, chargeType: "EXPENSE", vatKind: "STANDARD", taxRateId: text(data.tax!.rateId, 100), discount: 0,
          paymentMethod: "BANK_TRANSFER", settleNow: true, cashAccount: account.code, notes: note, ...pin,
          items: [{ itemId, description: item.name, quantity: 1, unitPrice: net, amount: net, vatAmount: vat }],
        } }));
        const paid = r as { paymentId?: string; paymentNo?: string };
        made = { type: "VendorPayment", id: String(paid.paymentId || ""), no: `${r.purchaseNo} / ${paid.paymentNo || ""}` };
      } else {
        if (data.kind === "expense" && into) throw new Error("Money that came in is not an expense.");
        if (data.kind === "income" && !into) throw new Error("Money that went out is not an income.");
        const code = await active(text(data.code, 40));
        const bank = { code: account.code, debit: into ? amount : 0, credit: into ? 0 : amount, narration: note }, other = { code, debit: into ? 0 : amount, credit: into ? amount : 0, narration: note };
        // the reference keeps two equal charges of one day apart
        const r = await insideSave(() => saveJournal({ data: { date: line.date, refNo: `BANK-${line.id.slice(-8).toUpperCase()}`, narration: note, lines: into ? [bank, other] : [other, bank], ...pin } }));
        made = { type: "Manual", id: String(r.id || ""), no: String(r.jvNo || "") };
      }
      const [entry] = await sql.query<{ id: string }>(`select l.id from vouchers v join voucher_lines l on l.voucher_id = v.id where l.account_code = $1 and coalesce(v.source_type, '') = $2 and (v.source_id = $3 or v.id = $3)
        and abs((l.debit - l.credit) - $4) < $5 and ${LIVE_VOUCHER_SQL} order by v.created_at desc limit 1`, [account.code, made.type, made.id, line.amount, moneyHalfUnit()]);
      if (!entry) throw new Error("The new entry does not have the amount of the bank line. Nothing was saved. Enter it on its own screen.");
      await putTicks(sql, staff, account.code, [{ id: entry.id }], [line.id], "added");
      const key = ruleText(line.text);
      if (data.remember === true && key) {
        await saveRule(sql, account.code, "ADD", key, {
          kind: data.kind, code: text(data.code, 40), customerId: text(data.customerId, 100), supplierId: text(data.supplierId, 100),
          ...(data.tax ? { tax: { supplierId: text(data.tax.supplierId, 100), itemId: text(data.tax.itemId, 100), rateId: text(data.tax.rateId, 100) } } : {}),
        });
      }
      return { no: made.no };
    });
  });

export const finishBankRecon = createServerFn({ method: "POST", name: "bank-recon.finishBankRecon" })
  .middleware([authMiddleware])
  .validator((d: { account: string }) => d)
  .handler(async ({ data, context }) => {
    const { sql, staff } = await requireBankStaff(context.userId);
    const account = await needAccount(sql, text(data.account, 40));
    return withTx(sql, async () => {
      const recon = await needRecon(sql, account.code), ticks = await saveRepairs(sql, account.code, recon.end);
      const s = await state(sql, account.code, recon, ticks, false);
      const waiting = s.lines.filter((l) => !l.groupId).length;
      if (waiting) throw new Error(`${waiting} bank ${waiting === 1 ? "line is" : "lines are"} not ticked yet.`);
      const left = leftToExplain(recon.closing, recon.startBalance, s.ticked);
      if (Math.abs(left) >= moneyHalfUnit()) throw new Error(`${left} is still to explain. Finish works when it is 0.`);
      const report: BankReport = {
        account: account.name, accountCode: account.code, end: recon.end, startDate: recon.startDate, startBalance: recon.startBalance, ticked: s.ticked, figures: s.figures,
        open: s.entries.filter((e) => !e.ticked && !e.old).map((e) => ({ date: e.date, no: e.no, party: e.party, details: e.details, chequeNo: e.chequeNo, amount: e.amount })), by: staff.name, at: new Date().toISOString(),
      };
      await sql.query("update bank_recons set status = 'DONE', report = $2, finished_by = $3, finished_at = now() where id = $1", [recon.id, JSON.stringify(report), staff.name]);
      await sql.query("update bank_ticks set recon_id = $2 where account_code = $1 and recon_id is null", [account.code, recon.id]);
      await sql.query("update bank_lines set recon_id = $2 where account_code = $1 and recon_id is null and group_id <> ''", [account.code, recon.id]);
      await writeAudit(sql, staff, { action: "BANK_RECON_FINISHED", entityType: "BankReconciliation", entityId: recon.id, entityNo: account.name, amount: recon.closing, notes: `Finished up to ${recon.end}. Balance in SJMR ${s.figures.book}, on the statement ${recon.closing}, ${report.open.length} open entries.` });
      return { id: recon.id };
    });
  });

export const bankReconReport = createServerFn({ method: "GET", name: "bank-recon.bankReconReport" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => ({ id: text(d?.id, 100) }))
  .handler(async ({ data, context }): Promise<BankReport> => {
    const { sql } = await requireBankStaff(context.userId);
    const [r] = await sql.query<{ report: string | null }>("select report from bank_recons where id = $1 and status = 'DONE'", [data.id]);
    if (!r?.report) throw new Error("This finished month was not found. Reload the page.");
    return JSON.parse(r.report) as BankReport;
  });

/** Opens the last finished month again. The month that was already started after it is put away; its imported lines stay. */
export const reopenBankRecon = createServerFn({ method: "POST", name: "bank-recon.reopenBankRecon" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string; reason: string }) => d)
  .handler(async ({ data, context }) => {
    const { sql, staff } = await requireBankStaff(context.userId);
    await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const reason = text(data.reason, 300);
    if (reason.length < BANK_REASON_MIN) throw new Error("Write why the month is opened again.");
    return withTx(sql, async () => {
      const [r] = await sql.query<Row>("select *, end_date::text as day from bank_recons where id = $1 and status = 'DONE' for update", [text(data.id, 100)]);
      if (!r) throw new Error("This finished month was not found. Reload the page.");
      const code = asStr(r.account_code);
      const [later] = await sql.query("select id from bank_recons where account_code = $1 and status = 'DONE' and end_date > $2 limit 1", [code, day(r.day)]);
      if (later) throw new Error("Only the last finished month can be opened again.");
      // the ticks made since then belong to the statement after this one; its imported lines stay and are compared again later
      await sql.query("delete from bank_recons where account_code = $1 and status = 'OPEN'", [code]);
      await sql.query("delete from bank_ticks where account_code = $1 and recon_id is null", [code]);
      await sql.query("update bank_lines set group_id = '' where account_code = $1 and recon_id is null and group_id <> ''", [code]);
      await sql.query("update bank_recons set status = 'OPEN', report = null, finished_by = null, finished_at = null where id = $1", [asStr(r.id)]);
      await sql.query("update bank_ticks set recon_id = null where recon_id = $1", [asStr(r.id)]);
      await sql.query("update bank_lines set recon_id = null where recon_id = $1", [asStr(r.id)]);
      await writeAudit(sql, staff, { action: "BANK_RECON_REOPENED", entityType: "BankReconciliation", entityId: asStr(r.id), entityNo: code, notes: `The month up to ${day(r.day)} was opened again. Reason: ${reason}` });
      return { account: code };
    });
  });

/** After the Hi-Sec PIN: one entry of a finished month may be changed or deleted within the next two minutes (bank-recon-guard.ts). */
export const allowBankChange = createServerFn({ method: "POST", name: "bank-recon.allowBankChange" })
  .middleware([authMiddleware])
  .validator((d: { voucherId: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireActiveStaff(sql, context.userId);
    await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const id = text(data.voucherId, 100), hit = await finishedBankTick(sql, id);
    if (hit) {
      const [v] = await sql.query<Row>("select coalesce(nullif(jv_no, ''), ref_no, '') as no from vouchers where id = $1", [id]);
      await writeAudit(sql, staff, { action: "BANK_RECON_ENTRY_CHANGE", entityType: "Voucher", entityId: id, entityNo: asStr(v?.no), notes: `Change allowed with the Hi-Sec PIN; the entry is in the bank reconciliation of ${hit.account} finished up to ${hit.end}.` });
      allowBankEntryChange(id);
    }
    return { ok: true };
  });
