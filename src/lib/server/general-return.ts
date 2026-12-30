/**
 * Fix 958 (General companies): the tax return with the company's own boxes. SJMR works out the boxes; the person types them into the form
 * of the tax office and marks the return as sent here. That posts one journal (every tax account of the period is emptied, the rest goes
 * to the account of the tax to pay) and the period is filed: a later change of its documents asks for the Hi-Sec PIN (filed-period.ts).
 * The records are the tax return tables every country uses (tax_return_settlements, tax_return_payments).
 */
import { appSql, asNum, asStr, withTx } from "@/lib/app-db";
import { knownAccountKind } from "@/lib/account-kind";
import { authMiddleware } from "@/lib/auth/middleware";
import type { Sql } from "@/lib/db";
import { returnJournal, returnSourceValue, returnSums, sentStatus, type LinkedTax, type ReturnAccount, type ReturnLine, type SentStatus } from "@/lib/general-return";
import type { GenLine } from "@/lib/general-tax-report";
import { savedExtrasOf } from "@/lib/general-extras";
import { AC, LIVE_VOUCHER_SQL, postJournalEntry, reversePostedJournal } from "@/lib/journal";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { money, moneyDecimals, moneyHalfUnit } from "@/lib/money";
import { requireHiSec } from "@/lib/server/hi-sec";
import { loadGeneralTaxReport, NOT_A_RETURN_SQL } from "@/lib/server/general-tax";
import { requireModule, writeAudit } from "@/lib/staff";
import { taxCodeOf } from "@/lib/tax-code";
import { readGeneralSetup } from "@/lib/general-tax-setup";
import { addDays, boxValues, returnPeriods, type GeneralReturn, type ReturnValue } from "@/lib/tax/packs/gen/tax-return";
import { formatDate, localTodayISO } from "@/lib/utils";
import { ensureTaxReturnTables } from "../../../desktop/feature-schema.mjs";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const NOT_SET = "The tax return is not set up. An administrator does it in Settings > Tax, section Tax return.";
const dayOf = (v: unknown) => (v instanceof Date ? v.toISOString() : asStr(v)).slice(0, 10);
const realDay = (d: string) => DAY.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const fixed = (n: number) => n.toFixed(moneyDecimals());

export type SentReturn = {
  id: string; from: string; to: string; date: string; reference: string; filed: number; net: number; paid: number; due: number; status: SentStatus;
};
export type ReturnListRow = { from: string; to: string; due: string; state: "open" | "ready" | "late" | "sent"; sent: SentReturn | null };
export type ReturnPaymentRow = { id: string; date: string; amount: number; refund: boolean; account: string; reference: string };
export type ReturnView = {
  from: string; to: string; due: string; taxName: string; today: string;
  setup: Pick<GeneralReturn, "boxes" | "payBox" | "whole">;
  /** Value of every source the boxes use: the screen adds the typed figures and works out the rest. */
  values: Record<string, number>;
  booked: number; expected: number; credit: number;
  clear: Array<{ code: string; name: string; side: "output" | "input"; amount: number }>;
  payable: { code: string; name: string };
  /** Accounts a difference between the form and the books can go to. */
  adjust: Array<{ code: string; name: string }>;
  roundOff: string;
  warnings: string[]; blockers: string[];
  token: string;
  sent: (SentReturn & { boxes: ReturnValue[]; lines: ReturnLine[]; diff: number; diffAccount: string; reason: string; journalNo: string; payments: ReturnPaymentRow[]; changed: Array<{ no: string; text: string; sent: number; now: number }> }) | null;
};

async function requireReturnBooks(userId: string, action: "view" | "edit") {
  const sql = await appSql();
  const staff = await requireModule(sql, userId, "reports", action);
  const now = await readGeneralSetup(sql);
  if (now.regime !== "GEN") throw new Error("This tax return is only for a General company.");
  await ensureTaxReturnTables(sql);
  return { sql, staff, tax: now.value };
}

const num = (v: unknown) => asNum(v as number);
/** What the account of the tax to pay holds: + we owe, - the tax office owes us. */
async function ledgerOf(sql: Sql, code: string): Promise<number> {
  const r = await sql.query<{ n: number }>(`select coalesce(sum(l.credit - l.debit), 0)::float8 as n from voucher_lines l join vouchers v on v.id = l.voucher_id where l.account_code = $1 and ${LIVE_VOUCHER_SQL}`, [code]);
  return money(num(r[0]?.n));
}

async function sentRows(sql: Sql): Promise<Array<SentReturn & { row: Record<string, unknown> }>> {
  const rows = await sql.query<Record<string, unknown>>(
    `select s.*, s.from_date::text as f, s.to_date::text as t, s.posting_date::text as d,
            coalesce((select sum(case when p.is_refund then -p.amount else p.amount end) from tax_return_payments p where p.settlement_id = s.id and p.voided_at is null), 0)::float8 as paid
       from tax_return_settlements s where s.voided_at is null and s.regime = 'GEN' order by s.from_date desc`,
  );
  const ledger = new Map<string, number>();
  const out = [];
  for (const row of rows) {
    const code = asStr(row.authority_code);
    if (!ledger.has(code)) ledger.set(code, await ledgerOf(sql, code));
    const net = money(num(row.net_amount));
    const paid = money(num(row.paid));
    out.push({ id: asStr(row.id), from: dayOf(row.f), to: dayOf(row.t), date: dayOf(row.d), reference: asStr(row.reference), filed: num(row.filed_net ?? row.net_amount), net, paid, ...sentStatus(net, paid, ledger.get(code)!), row });
  }
  return out;
}

const plain = ({ id, from, to, date, reference, filed, net, paid, due, status }: SentReturn): SentReturn => ({ id, from, to, date, reference, filed, net, paid, due, status });

/** Every period since the first one with its state, newest first. Sent returns with other dates are listed too. */
export const listGeneralReturns = createServerFn({ method: "GET", name: "general-return.listGeneralReturns" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ ready: boolean; canSend: boolean; taxName: string; today: string; rows: ReturnListRow[] }> => {
    const { sql, staff, tax } = await requireReturnBooks(context.userId, "view");
    const today = localTodayISO();
    const sent = await sentRows(sql);
    const r = tax.taxReturn;
    const rows: ReturnListRow[] = [];
    if (r) {
      let first = r.since;
      if (!first) {
        const d = await sql.query<{ d: string | null }>(
          `select min(d)::text as d from (select min(invoice_date) as d from invoices union all select min(purchase_date) from purchases union all select min(credit_date) from credit_notes union all select min(debit_date) from debit_notes) x`,
        );
        first = dayOf(d[0]?.d) || today;
      }
      for (const p of returnPeriods(r, first, today)) {
        const hit = sent.find((s) => s.from === p.from && s.to === p.to);
        if (!hit && sent.some((s) => s.from <= p.to && s.to >= p.from)) continue; // covered by a return with other dates
        rows.push({ ...p, state: hit ? "sent" : p.to >= today ? "open" : p.due < today ? "late" : "ready", sent: hit ? plain(hit) : null });
      }
    }
    for (const s of sent) if (!rows.some((x) => x.sent?.id === s.id)) rows.push({ from: s.from, to: s.to, due: "", state: "sent", sent: plain(s) });
    rows.sort((a, b) => b.from.localeCompare(a.from));
    const canSend = await requireModule(sql, context.userId, "reports", "edit").then(() => true, () => false);
    return { ready: Boolean(r), canSend: canSend && Boolean(staff), taxName: tax.taxName, today, rows };
  });

type Books = { accounts: ReturnAccount[]; credit: number; payable: { code: string; name: string }; closings: Array<{ no: string; date: string; net: number }> };

/** The tax accounts for the period and what is left from before it, and the credit at the tax office. */
async function readBooks(sql: Sql, codes: { out: string[]; in: string[] }, payableCode: string, from: string, to: string): Promise<Books> {
  // only accounts that are tax accounts: a usual code the company uses for something else (a loan ...) is never touched
  const chart = await sql.query<{ code: string; name: string; type: string; g: string }>("select code, name, type, coalesce(report_group, '') as g from accounts where code = any($1::text[])", [[...codes.out, ...codes.in, payableCode]]);
  const names = new Map(chart.map((a) => [asStr(a.code), asStr(a.name)]));
  const taxOnly = (list: string[], type: string, group: string) => list.filter((c) => chart.some((a) => asStr(a.code) === c && asStr(a.type) === type && asStr(a.g) === group));
  const out = taxOnly(codes.out, "LIABILITY", "liability.current.tax");
  const all = [...out, ...taxOnly(codes.in, "ASSET", "asset.current.tax")].filter((c) => c !== payableCode);
  // a journal by hand that only moves these accounts closed an earlier period: it is no tax of this one
  const closing = await sql.query<Record<string, unknown>>(
    `select v.id, v.entry_no, v.jv_no, v.voucher_date::text as d, coalesce(sum(case when l.account_code = $2 then l.credit - l.debit end), 0)::float8 as net
       from vouchers v join voucher_lines l on l.voucher_id = v.id
      where ${LIVE_VOUCHER_SQL} and ${NOT_A_RETURN_SQL} and coalesce(v.source_type, '') in ('', 'Manual')
      group by v.id, v.entry_no, v.jv_no, v.voucher_date
     having bool_and(l.account_code = any($1::text[]) or l.account_code = $2) and bool_or(l.account_code = $2) and bool_or(l.account_code = any($1::text[]))
      order by v.voucher_date`,
    [all, payableCode],
  );
  const closingIds = closing.map((c) => asStr(c.id));
  const moved = await sql.query<{ code: string; inside: number; before: number }>(
    `select l.account_code as code,
            coalesce(sum(case when ${NOT_A_RETURN_SQL} and not (v.id = any($4::text[])) and v.voucher_date between $2 and $3 then l.credit - l.debit end), 0)::float8 as inside,
            coalesce(sum(case when (${NOT_A_RETURN_SQL} and not (v.id = any($4::text[])) and v.voucher_date < $2) or v.id = any($4::text[])
                                or (v.source_type = 'TaxReturnSettlement' and exists (select 1 from tax_return_settlements s where s.id = v.source_id and s.voided_at is null and s.to_date < $2)) then l.credit - l.debit end), 0)::float8 as before
       from voucher_lines l join vouchers v on v.id = l.voucher_id
      where l.account_code = any($1::text[]) and ${LIVE_VOUCHER_SQL} group by l.account_code`,
    [all, from, to, closingIds],
  );
  const accounts = all.map((code): ReturnAccount => {
    const m = moved.find((x) => asStr(x.code) === code);
    const side = out.includes(code) ? ("output" as const) : ("input" as const);
    const sign = side === "output" ? 1 : -1;
    return { code, name: names.get(code) || code, side, moved: money(sign * num(m?.inside)) + 0, earlier: money(sign * num(m?.before)) + 0 };
  });
  return {
    accounts, credit: money(Math.max(0, -(await ledgerOf(sql, payableCode)))), payable: { code: payableCode, name: names.get(payableCode) || "" },
    closings: closing.map((c) => ({ no: c.jv_no ? asStr(c.jv_no) : `#${asStr(c.entry_no)}`, date: dayOf(c.d), net: money(num(c.net)) })),
  };
}

/** The notes of the period: the tax of the document each belongs to, and the returned items of a credit note with their tax code. */
async function noteFacts(sql: Sql, saleLinks: string[], buyLinks: string[], noteIds: string[]): Promise<{ linked: LinkedTax; noteLines: GenLine[] }> {
  const linked: LinkedTax = {};
  for (const [table, ids] of [["invoices", saleLinks], ["purchases", buyLinks]] as const) {
    if (!ids.length) continue;
    const rows = await sql.query<Record<string, unknown>>(`select d.id, d.vat_amount, to_jsonb(d)->>'gen_extra_tax' as x from ${table} d where d.id = any($1::text[])`, [ids]);
    for (const r of rows) linked[asStr(r.id)] = { tax: num(r.vat_amount), extras: money(savedExtrasOf(r.x).reduce((n, x) => n + x.amount, 0)) };
  }
  const items = noteIds.length
    ? await sql.query<Record<string, unknown>>(
        `select n.credit_note_id as doc, n.amount, n.vat_amount, coalesce((to_jsonb(l)->>'tax_rate_value')::float8, (to_jsonb(h)->>'vat_rate_pct')::float8, 0) as rate, upper(coalesce(to_jsonb(h)->>'vat_kind', '')) as kind, to_jsonb(t) as code_row, l.id as line
           from credit_note_items n left join invoice_items l on l.id = n.invoice_item_id left join invoices h on h.id = l.invoice_id
           left join tax_rates t on t.id = coalesce(nullif(to_jsonb(l)->>'tax_rate_id', ''), nullif(to_jsonb(h)->>'tax_rate_id', ''))
          where n.credit_note_id = any($1::text[]) order by n.credit_note_id, n.sort_order`,
        [noteIds],
      )
    : [];
  const unknown = new Set(items.filter((r) => !r.line).map((r) => asStr(r.doc))); // a line that is gone: the whole invoice gives the rates
  const noteLines = items.filter((r) => !unknown.has(asStr(r.doc))).map((r): GenLine => {
    const c = r.code_row && typeof r.code_row === "object" ? taxCodeOf(r.code_row as Record<string, unknown>) : null;
    const pct = num(r.rate);
    return { docId: asStr(r.doc), ratePct: pct, amount: num(r.amount), tax: num(r.vat_amount), category: c?.category ?? (pct > 0 ? "standard" : asStr(r.kind) === "EXEMPT" ? "exempt" : "zero"), code: c?.code || "" };
  });
  return { linked, noteLines };
}

type Snapshot = { boxes?: ReturnValue[]; payBox?: string; whole?: boolean; typed?: Record<string, number>; lines?: ReturnLine[]; diff?: number; diffAccount?: string; reason?: string; taxName?: string };
const snapshotOf = (v: unknown): Snapshot => { try { const o = JSON.parse(asStr(v)); return o && typeof o === "object" ? (o as Snapshot) : {}; } catch { return {}; } };
/** Typed figures, only of the boxes that are typed. */
function typedOf(v: unknown, boxes: ReadonlyArray<{ no: string; src: string }>): Record<string, number> {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const b of boxes) {
    if (b.src !== "typed") continue;
    const n = Number(o[b.no] || 0);
    if (!Number.isFinite(n) || Math.abs(n) > 1e12 || Math.abs(money(n) - n) > 1e-8) throw new Error(`Box ${b.no}: type an amount.`);
    out[b.no] = n;
  }
  return out;
}

async function view(sql: Sql, from: string, to: string): Promise<ReturnView> {
  if (!realDay(from) || !realDay(to) || from > to) throw new Error("Choose the period of the return.");
  const today = localTodayISO();
  const all = await sentRows(sql);
  const mine = all.find((s) => s.from === from && s.to === to) ?? null;
  const data = await loadGeneralTaxReport(sql, from, to);
  const saved = mine ? snapshotOf(mine.row.snapshot) : null;
  const active = data.setup.taxReturn;
  if (!saved && !active) throw new Error(NOT_SET);
  const setup = saved ? { boxes: saved.boxes ?? [], payBox: saved.payBox ?? "", whole: saved.whole === true } : { boxes: active!.boxes, payBox: active!.payBox, whole: active!.whole };
  const payableCode = mine ? asStr(mine.row.authority_code) : active!.account;
  const books = await readBooks(sql, { out: data.outCodes, in: data.inCodes }, payableCode, from, to);
  const links = (kind: string) => [...new Set([...data.report.sales, ...data.report.purchases].filter((d) => d.kind === kind && d.linkId).map((d) => d.linkId!))];
  const facts = await noteFacts(sql, links("credit-note"), links("debit-note"), data.report.sales.filter((d) => d.kind === "credit-note").map((d) => d.id));
  const value = returnSourceValue({ report: data.report, saleLines: data.saleLines, purchaseLines: data.purchaseLines, ...facts, accounts: books.accounts, credit: books.credit });
  const values = Object.fromEntries([...new Set(setup.boxes.map((b) => b.src))].filter((s) => s !== "calc" && s !== "typed").map((s) => [s, value(s)]));
  const sums = returnSums(setup, books.accounts, books.credit);
  const chart = await sql.query<{ code: string; name: string }>("select code, name from accounts where is_active = true and type in ('EXPENSE', 'REVENUE') order by code");
  const warnings: string[] = [];
  const blockers: string[] = [];
  const base = {
    from, to, due: active ? (returnPeriods(active, from, from, 1).find((p) => p.from === from && p.to === to)?.due ?? "") : "", taxName: saved?.taxName || data.setup.taxName, today,
    setup, values, booked: sums.booked, expected: sums.expected, credit: books.credit, clear: sums.clear, payable: books.payable,
    adjust: chart.map((a) => ({ code: asStr(a.code), name: asStr(a.name) })), roundOff: chart.some((a) => asStr(a.code) === AC.ROUND_OFF) ? AC.ROUND_OFF : "", warnings, blockers,
  };
  if (mine && saved) {
    const now = boxValues(setup, value, saved.typed ?? {}, money);
    const payments = await sql.query<Record<string, unknown>>("select p.*, p.payment_date::text as d, a.name from tax_return_payments p left join accounts a on a.code = p.account_code where p.settlement_id = $1 and p.voided_at is null order by p.payment_date, p.created_at", [mine.id]);
    const v = mine.row.journal_id ? (await sql.query<Record<string, unknown>>("select entry_no, jv_no from vouchers where id = $1", [mine.row.journal_id]))[0] : null;
    return {
      ...base, token: "",
      sent: {
        ...plain(mine), boxes: saved.boxes ?? [], lines: saved.lines ?? [], diff: saved.diff ?? 0, diffAccount: saved.diffAccount ?? "", reason: saved.reason ?? "", journalNo: v ? (v.jv_no ? asStr(v.jv_no) : `#${asStr(v.entry_no)}`) : "",
        payments: payments.map((p) => ({ id: asStr(p.id), date: dayOf(p.d), amount: num(p.amount), refund: p.is_refund === true, account: `${asStr(p.account_code)} ${asStr(p.name)}`.trim(), reference: asStr(p.reference) })),
        // the credit changes when it is used or paid back: it says nothing about the documents of the period
        changed: (saved.boxes ?? []).flatMap((b, i) => (b.src === "credit" || b.src === "calc" || !now[i] || Math.abs(now[i].value - b.value) < moneyHalfUnit() ? [] : [{ no: b.no, text: b.text, sent: b.value, now: now[i].value }])),
      },
    };
  }
  if (to >= today) blockers.push(`This period ends on ${formatDate(to)}. You can send the return after that day.`);
  const over = all.filter((s) => s.from <= to && s.to >= from);
  if (over.length) blockers.push(`A return for ${formatDate(over[0].from)} to ${formatDate(over[0].to)} was already sent. It holds days of this period.`);
  const earlier = value("earlier");
  const usesEarlier = setup.boxes.some((b) => b.src === "earlier");
  const after = books.closings.filter((c) => c.date >= from);
  const moved = money(books.accounts.reduce((n, a) => n + (a.side === "output" ? a.moved : -a.moved), 0));
  if (after.length && Math.abs(moved) >= moneyHalfUnit() && Math.abs(earlier + moved) < moneyHalfUnit()) {
    blockers.push(`Journal ${after.map((c) => c.no).join(", ")} already moved the tax of this period. Delete that journal, then send the return here.`);
  } else if (!usesEarlier && Math.abs(earlier) >= moneyHalfUnit()) {
    warnings.push(`The tax accounts still hold ${fixed(earlier)} from before ${formatDate(from)}. It is not in this return. If it belongs to a return you already sent, move it to account ${payableCode} with a journal.`);
  }
  const diffs = data.report.reconcile?.docs ?? [];
  if (diffs.length) warnings.push(`${diffs.length === 1 ? "One document has" : `${diffs.length} documents have`} a journal with another tax than the document (${diffs.slice(0, 3).map((d) => d.no).join(", ")}). See Tax summary and registers.`);
  if (active!.since && from > active!.since) {
    const missing = returnPeriods(active!, active!.since, addDays(from, -1)).filter((p) => p.to < from && !all.some((s) => s.from <= p.to && s.to >= p.from));
    if (missing.length) warnings.push(`${missing.length === 1 ? "An earlier period is" : `${missing.length} earlier periods are`} not sent yet, the oldest is ${formatDate(missing[missing.length - 1].from)} to ${formatDate(missing[missing.length - 1].to)}.`);
  }
  return { ...base, token: JSON.stringify([from, to, setup, values, sums.clear, sums.expected, payableCode]), sent: null };
}

export const getGeneralReturn = createServerFn({ method: "GET", name: "general-return.getGeneralReturn" })
  .middleware([authMiddleware])
  .validator((d: { from?: string; to?: string }) => ({ from: String(d?.from || ""), to: String(d?.to || "") }))
  .handler(async ({ data, context }): Promise<ReturnView> => {
    const { sql } = await requireReturnBooks(context.userId, "view");
    return view(sql, data.from, data.to);
  });

function requestId(value: unknown): string {
  const id = String(value || "");
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(id)) throw new Error("Open the form again before saving.");
  return id;
}
function reference(value: unknown, what: string): string {
  const s = String(value || "").trim();
  if (!s || s.length > 160) throw new Error(`Type ${what} (up to 160 letters).`);
  return s;
}
function pastDay(value: unknown): string {
  const d = String(value || "");
  if (!realDay(d)) throw new Error("Choose a date.");
  if (d > localTodayISO()) throw new Error("The date cannot be after today.");
  return d;
}

export type SendReturn = { requestId: string; from: string; to: string; date: string; reference: string; token: string; typed?: Record<string, number>; filed?: number; diffAccount?: string; reason?: string };

/** Marks a return as sent and posts its journal. Nothing is sent to a tax office. */
export const sendGeneralReturn = createServerFn({ method: "POST", name: "general-return.sendGeneralReturn" })
  .middleware([authMiddleware])
  .validator((d: SendReturn) => d)
  .handler(async ({ data, context }): Promise<ReturnView> => {
    const { sql, staff } = await requireReturnBooks(context.userId, "edit");
    const id = requestId(data.requestId);
    const ref = reference(data.reference, "the reference of the tax office");
    const date = pastDay(data.date);
    await withTx(sql, async () => {
      await sql.query("select id from settings where id = 'company' for update");
      const [old] = await sql.query<Record<string, unknown>>("select voided_at, from_date::text as f, to_date::text as t from tax_return_settlements where request_key = $1", [id]);
      if (old) {
        if (old.voided_at || dayOf(old.f) !== data.from || dayOf(old.t) !== data.to) throw new Error("This form was already used. Open the return again.");
        return; // the same press sent twice
      }
      const v = await view(sql, data.from, data.to);
      if (v.sent) throw new Error("This return was already sent.");
      if (v.blockers.length) throw new Error(v.blockers.join(" "));
      if (v.token !== data.token) throw new Error("The books changed since you opened this return. Open it again and check the figures.");
      if (date < data.to) throw new Error("The return is sent after its period ends. Check the date.");
      const typed = typedOf(data.typed, v.setup.boxes);
      const boxes = boxValues(v.setup, (s) => v.values[s] ?? 0, typed, money);
      const asked = boxes.find((b) => b.no.toLowerCase() === v.setup.payBox.toLowerCase())?.value ?? 0;
      const filed = data.filed == null ? asked : Number(data.filed);
      if (!Number.isFinite(filed) || Math.abs(money(filed) - filed) > 1e-8) throw new Error("Type the amount on the return you sent.");
      const diff = money(filed - v.expected);
      const reason = String(data.reason || "").trim().slice(0, 300);
      const account = v.adjust.find((a) => a.code === data.diffAccount);
      if (Math.abs(diff) >= moneyHalfUnit()) {
        if (!account) throw new Error(`The return says ${fixed(filed)}, the books say ${fixed(v.expected)}. Choose the account for the difference of ${fixed(diff)}.`);
        if (reason.length < 5) throw new Error("Type the reason of the difference.");
      }
      const sums = { clear: v.clear, output: money(v.clear.filter((a) => a.side === "output").reduce((n, a) => n + a.amount, 0)), input: money(v.clear.filter((a) => a.side === "input").reduce((n, a) => n + a.amount, 0)), booked: v.booked, expected: v.expected };
      const lines = returnJournal(sums, v.payable, diff, account);
      const net = money(v.booked + diff);
      const [prior] = await sql.query<{ id: string }>("select id from tax_return_settlements where regime = 'GEN' and from_date = $1 and to_date = $2 and voided_at is not null", [data.from, data.to]);
      const recordId = prior?.id || id;
      const journal = lines.length
        ? await postJournalEntry(sql, { date, voucherType: "JOURNAL", refNo: ref, narration: `${v.taxName} return ${data.from} to ${data.to} · ${ref}${reason ? ` · difference: ${reason}` : ""}`, sourceType: "TaxReturnSettlement", sourceId: recordId, createdBy: context.userId, lines: lines.map((l) => ({ code: l.code, debit: l.debit, credit: l.credit })) })
        : null;
      const snapshot: Snapshot = { boxes, payBox: v.setup.payBox, whole: v.setup.whole, typed, lines, diff: Math.abs(diff) >= moneyHalfUnit() ? diff : 0, diffAccount: Math.abs(diff) >= moneyHalfUnit() ? account!.code : "", reason, taxName: v.taxName };
      const outCode = v.clear.find((a) => a.side === "output")?.code || "6014";
      const inCode = v.clear.find((a) => a.side === "input")?.code || "2010";
      await sql.query(
        `insert into tax_return_settlements (id, regime, from_date, to_date, posting_date, reference, output_amount, input_amount, net_amount, output_code, input_code, authority_code, journal_id, snapshot, created_by, filed_net, request_key)
         values ($1, 'GEN', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         on conflict (id) do update set posting_date = excluded.posting_date, reference = excluded.reference, output_amount = excluded.output_amount, input_amount = excluded.input_amount, net_amount = excluded.net_amount, output_code = excluded.output_code,
           input_code = excluded.input_code, authority_code = excluded.authority_code, journal_id = excluded.journal_id, snapshot = excluded.snapshot, created_by = excluded.created_by, filed_net = excluded.filed_net, request_key = excluded.request_key,
           voided_at = null, revision = tax_return_settlements.revision + 1`,
        [recordId, data.from, data.to, date, ref, sums.output, sums.input, net, outCode, inCode, v.payable.code, journal?.id || null, JSON.stringify(snapshot), context.userId, filed, id],
      );
      await writeAudit(sql, staff, { action: "TAX_RETURN_SUBMISSION", entityType: "TaxReturnSettlement", entityId: recordId, entityNo: ref, amount: net, newData: { period: [data.from, data.to], journalId: journal?.id || null, filed, difference: diff }, notes: `Tax return ${data.from} to ${data.to} marked as sent (${ref}). To pay ${fixed(net)}.${reason ? ` Difference ${fixed(diff)}: ${reason}.` : ""}` });
    });
    return view(sql, data.from, data.to);
  });

export type PayReturn = { requestId: string; id: string; date: string; amount: number; accountCode: string; reference: string };

/** Records a payment to the tax office, or money it paid back (when the return was a minus). */
export const payGeneralReturn = createServerFn({ method: "POST", name: "general-return.payGeneralReturn" })
  .middleware([authMiddleware])
  .validator((d: PayReturn) => d)
  .handler(async ({ data, context }): Promise<ReturnView> => {
    const { sql, staff } = await requireReturnBooks(context.userId, "edit");
    const id = requestId(data.requestId);
    const ref = reference(data.reference, "the reference of the payment");
    const date = pastDay(data.date);
    const amount = money(Number(data.amount));
    if (!Number.isFinite(Number(data.amount)) || amount <= 0 || Math.abs(amount - Number(data.amount)) > 1e-8) throw new Error("Type the amount that was paid.");
    const period = await withTx(sql, async () => {
      await sql.query("select id from settings where id = 'company' for update");
      const s = (await sentRows(sql)).find((x) => x.id === data.id);
      if (!s) throw new Error("This return is not marked as sent any more. Open the list again.");
      const [old] = await sql.query<Record<string, unknown>>("select settlement_id, voided_at from tax_return_payments where request_key = $1", [id]);
      if (old) {
        if (old.voided_at || asStr(old.settlement_id) !== s.id) throw new Error("This form was already used. Open the return again.");
        return s;
      }
      const refund = s.net < 0;
      const due = Math.abs(s.due);
      if (amount > money(due + moneyHalfUnit() / 2)) throw new Error(due ? `Only ${fixed(due)} is left to ${refund ? "get back" : "pay"} for this return.` : `Nothing is left to ${refund ? "get back" : "pay"} for this return.`);
      const code = asStr(s.row.authority_code);
      const [fund] = await sql.query<Record<string, unknown>>("select code, type, is_active, coalesce(account_kind, '') as kind from accounts where code = $1", [String(data.accountCode || "")]);
      if (!fund || fund.is_active !== true || asStr(fund.type) !== "ASSET" || !["cash", "bank"].includes(asStr(fund.kind) || knownAccountKind(asStr(fund.code), asStr(fund.type)))) throw new Error("Choose the cash or bank account.");
      const [twice] = await sql.query<Record<string, unknown>>("select id, voided_at from tax_return_payments where authority_code = $1 and reference = $2", [code, ref]);
      if (twice && !twice.voided_at) throw new Error("A payment with this reference is already recorded.");
      const recordId = twice ? asStr(twice.id) : id;
      const lines = refund ? [{ code: asStr(fund.code), debit: amount }, { code, credit: amount }] : [{ code, debit: amount }, { code: asStr(fund.code), credit: amount }];
      const journal = await postJournalEntry(sql, { date, voucherType: refund ? "RECEIPT" : "PAYMENT", refNo: ref, narration: `${refund ? "Paid back by" : "Paid to"} the tax office · return ${s.from} to ${s.to} · ${ref}`, sourceType: "TaxReturnPayment", sourceId: recordId, createdBy: context.userId, lines });
      await sql.query(
        `insert into tax_return_payments (id, settlement_id, payment_date, amount, account_code, authority_code, reference, journal_id, created_by, request_key, is_refund) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         on conflict (id) do update set settlement_id = excluded.settlement_id, payment_date = excluded.payment_date, amount = excluded.amount, account_code = excluded.account_code, journal_id = excluded.journal_id, created_by = excluded.created_by,
           request_key = excluded.request_key, is_refund = excluded.is_refund, voided_at = null, revision = tax_return_payments.revision + 1`,
        [recordId, s.id, date, amount, asStr(fund.code), code, ref, journal.id, context.userId, id, refund],
      );
      await writeAudit(sql, staff, { action: refund ? "TAX_RETURN_REFUND" : "TAX_RETURN_PAYMENT", entityType: "TaxReturnPayment", entityId: recordId, entityNo: ref, amount, newData: { settlementId: s.id, journalId: journal.id, account: asStr(fund.code), date } });
      return s;
    });
    return view(sql, period.from, period.to);
  });

/** Takes back a sent return, or one payment of it: its journal is reversed (never deleted) and the period is open again. */
export const undoGeneralReturn = createServerFn({ method: "POST", name: "general-return.undoGeneralReturn" })
  .middleware([authMiddleware])
  .validator((d: { id: string; paymentId?: string; reason: string; pin?: string }) => d)
  .handler(async ({ data, context }): Promise<ReturnView | null> => {
    const { sql, staff, tax } = await requireReturnBooks(context.userId, "edit");
    const reason = String(data.reason || "").trim().slice(0, 300);
    if (reason.length < 5) throw new Error("Type the reason (at least 5 letters).");
    await requireHiSec(sql, context.userId, String(data.pin || ""));
    const period = await withTx(sql, async () => {
      await sql.query("select id from settings where id = 'company' for update");
      const s = (await sentRows(sql)).find((x) => x.id === data.id);
      if (!s) throw new Error("This return is not marked as sent any more. Open the list again.");
      if (data.paymentId) {
        const [p] = await sql.query<Record<string, unknown>>("select * from tax_return_payments where id = $1 and settlement_id = $2 and voided_at is null", [data.paymentId, s.id]);
        if (!p) throw new Error("This payment was already undone.");
        await reversePostedJournal(sql, asStr(p.journal_id));
        await sql.query("update tax_return_payments set voided_at = now(), revision = revision + 1 where id = $1", [p.id]);
        await writeAudit(sql, staff, { action: "TAX_RETURN_PAYMENT_UNDONE", entityType: "TaxReturnPayment", entityId: asStr(p.id), entityNo: asStr(p.reference), amount: num(p.amount), notes: `${reason}. The journal was reversed.` });
        return s;
      }
      const live = await sql.query("select id from tax_return_payments where settlement_id = $1 and voided_at is null", [s.id]);
      if (live.length) throw new Error("Undo the payments of this return first.");
      if (s.row.journal_id) await reversePostedJournal(sql, asStr(s.row.journal_id));
      await sql.query("update tax_return_settlements set voided_at = now(), revision = revision + 1 where id = $1", [s.id]);
      await writeAudit(sql, staff, { action: "TAX_RETURN_UNDONE", entityType: "TaxReturnSettlement", entityId: s.id, entityNo: s.reference, amount: s.net, notes: `Return ${s.from} to ${s.to}: ${reason}. The journal was reversed, the period is open again.` });
      return s;
    });
    // without a setup there is nothing to show for a period that is open again
    return data.paymentId || tax.taxReturn ? view(sql, period.from, period.to) : null;
  });
