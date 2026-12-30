import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import { requireModule } from "@/lib/staff";
import { LIVE_VOUCHER_SQL, ensureLiveVoucherColumns } from "@/lib/journal";
import { money } from "@/lib/money";
import { dayAccounts, runningBalance, totalsByMethod, type BookLine, type BookLineWithBalance, type MethodTotal } from "@/lib/books-report";

export type BooksKind = "daybook" | "cashbook" | "receipts" | "payments" | "bankrec";
type Filter = { kind: BooksKind; from: string; to: string; account?: string; sourceType?: string; detail?: boolean };

export type DayVoucher = { id: string; date: string; entryNo: number; type: string; ref: string; narration: string; debit: number; credit: number; /** Fix 762: the main accounts, e.g. 'Dr Bank · Cr Accounts Receivable'. */ accounts: string };
export type DayLine = { voucherId: string; code: string; name: string; debit: number; credit: number; narration: string };
export type RegisterRow = { id: string; date: string; no: string; partyCode: string; party: string; method: string; account: string; chequeNo: string; amount: number; discount: number; /** Fix 957: tax kept back; discount is without it. */ withheld?: number; pdc: string };
export type BooksAnswer = {
  kind: BooksKind;
  from: string;
  to: string;
  day?: { vouchers: DayVoucher[]; lines: DayLine[]; sourceTypes: string[]; debit: number; credit: number };
  cash?: { accounts: Array<{ code: string; name: string }>; account: string; opening: number; lines: BookLineWithBalance[]; closing: number; debit: number; credit: number };
  register?: { rows: RegisterRow[]; byMethod: MethodTotal[]; amount: number; discount: number; withheld?: number };
  bank?: { accounts: Array<{ code: string; name: string }>; account: string; accountName: string; book: number; recent: BookLineWithBalance[] };
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_VOUCHERS = 20000;
const MAX_LINES = 60000;

type SqlLike = Awaited<ReturnType<typeof appSql>>;

async function cashAccounts(sql: SqlLike) {
  const rows = await sql.query<Record<string, unknown>>(
    `select code, name from accounts where upper(type) = 'ASSET' and (coalesce(report_group, '') = 'asset.current.cash' or coalesce(account_kind, '') in ('cash', 'bank')) order by code`,
  );
  return rows.map((r) => ({ code: asStr(r.code), name: asStr(r.name) }));
}

/** The posted lines of the given cash / bank accounts in a period, with the balance before it. */
async function accountMovement(sql: SqlLike, codes: string[], from: string, to: string, from2?: string) {
  const opening = codes.length
    ? asNum((await sql.query<Record<string, unknown>>(`select coalesce(sum(l.debit - l.credit), 0)::float8 as v from vouchers v join voucher_lines l on l.voucher_id = v.id where l.account_code = any($1::text[]) and v.voucher_date < $2 and ${LIVE_VOUCHER_SQL}`, [codes, from]))[0]?.v)
    : 0;
  const rows = codes.length
    ? await sql.query<Record<string, unknown>>(
      `select v.voucher_date::text as d, v.entry_no, l.account_code, coalesce(a.name, l.account_name, '') as aname, coalesce(v.source_type, '') as st, coalesce(nullif(l.narration, ''), v.narration, '') as narration, l.debit, l.credit
       from vouchers v join voucher_lines l on l.voucher_id = v.id left join accounts a on a.code = l.account_code
       where l.account_code = any($1::text[]) and v.voucher_date between $2 and $3 and ${LIVE_VOUCHER_SQL}
       order by v.voucher_date, v.entry_no, v.created_at, l.id limit ${MAX_LINES + 1}`,
      [codes, from2 || from, to],
    )
    : [];
  if (rows.length > MAX_LINES) throw new Error("Too many lines for one report. Choose fewer days or one account.");
  const lines: BookLine[] = rows.map((r) => ({ date: asStr(r.d).slice(0, 10), entryNo: asNum(r.entry_no), account: asStr(r.account_code), accountName: asStr(r.aname), type: asStr(r.st), narration: asStr(r.narration), debit: asNum(r.debit), credit: asNum(r.credit) }));
  return { opening, lines };
}

/**
 * Fix 759: Day book (every posted voucher of a period), Cash and bank book (receipts and payments with a running balance),
 * Receipts register, Payments register and the figures of the Bank reconciliation check. Read only.
 */
export const booksReport = createServerFn({ method: "GET", name: "books-report.booksReport" })
  .middleware([authMiddleware])
  .validator((d: Filter) => {
    const kind: BooksKind = (["daybook", "cashbook", "receipts", "payments", "bankrec"] as const).includes(d?.kind) ? d.kind : "daybook";
    if (!DAY.test(String(d?.from || "")) || !DAY.test(String(d?.to || "")) || d.from > d.to) throw new Error("Choose a From date that is not after the To date.");
    return { kind, from: d.from, to: d.to, account: String(d?.account || "").slice(0, 40), sourceType: String(d?.sourceType || "").slice(0, 60), detail: Boolean(d?.detail) };
  })
  .handler(async ({ data, context }): Promise<BooksAnswer> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    const out: BooksAnswer = { kind: data.kind, from: data.from, to: data.to };

    if (data.kind === "daybook") {
      await ensureLiveVoucherColumns(sql);
      const params: unknown[] = [data.from, data.to];
      let extra = "";
      if (data.sourceType) { params.push(data.sourceType === "(none)" ? "" : data.sourceType); extra = ` and coalesce(v.source_type, '') = $3`; }
      const rows = await sql.query<Record<string, unknown>>(
        `select v.id, v.entry_no, v.voucher_date::text as d, coalesce(v.source_type, v.voucher_type, '') as st, coalesce(v.ref_no, '') as ref, coalesce(v.narration, '') as narration,
                sum(l.debit)::float8 as debit, sum(l.credit)::float8 as credit,
                (array_agg(coalesce(a.name, l.account_name, l.account_code) order by l.debit desc, l.id))[1] as dr_name, count(*) filter (where l.debit > 0) as dr_n,
                (array_agg(coalesce(a.name, l.account_name, l.account_code) order by l.credit desc, l.id))[1] as cr_name, count(*) filter (where l.credit > 0) as cr_n
         from vouchers v join voucher_lines l on l.voucher_id = v.id left join accounts a on a.code = l.account_code
         where v.voucher_date between $1 and $2 and ${LIVE_VOUCHER_SQL}${extra}
         group by v.id, v.entry_no, v.voucher_date, v.source_type, v.voucher_type, v.ref_no, v.narration, v.created_at
         order by v.voucher_date, v.entry_no, v.created_at limit ${MAX_VOUCHERS + 1}`,
        params,
      );
      if (rows.length > MAX_VOUCHERS) throw new Error("Too many vouchers for one report. Choose fewer days.");
      const vouchers: DayVoucher[] = rows.map((r) => ({ id: asStr(r.id), date: asStr(r.d).slice(0, 10), entryNo: asNum(r.entry_no), type: asStr(r.st), ref: asStr(r.ref), narration: asStr(r.narration), debit: asNum(r.debit), credit: asNum(r.credit), accounts: dayAccounts(asStr(r.dr_name), asNum(r.dr_n), asStr(r.cr_name), asNum(r.cr_n)) }));
      const types = await sql.query<Record<string, unknown>>(`select distinct coalesce(v.source_type, '') as st from vouchers v where v.voucher_date between $1 and $2 and ${LIVE_VOUCHER_SQL} order by 1`, [data.from, data.to]);
      let lines: DayLine[] = [];
      if (data.detail && vouchers.length) {
        const ls = await sql.query<Record<string, unknown>>(
          `select l.voucher_id, l.account_code, coalesce(a.name, l.account_name, '') as aname, l.debit, l.credit, coalesce(l.narration, '') as narration
           from voucher_lines l join vouchers v on v.id = l.voucher_id left join accounts a on a.code = l.account_code
           where v.voucher_date between $1 and $2 and ${LIVE_VOUCHER_SQL}${extra} order by v.voucher_date, v.entry_no, v.created_at, l.id limit ${MAX_LINES + 1}`,
          params,
        );
        if (ls.length > MAX_LINES) throw new Error("Too many lines for one report. Choose fewer days or untick 'With lines'.");
        lines = ls.map((r) => ({ voucherId: asStr(r.voucher_id), code: asStr(r.account_code), name: asStr(r.aname), debit: asNum(r.debit), credit: asNum(r.credit), narration: asStr(r.narration) }));
      }
      out.day = {
        vouchers,
        lines,
        sourceTypes: types.map((r) => asStr(r.st) || "(none)"),
        debit: Math.round(vouchers.reduce((n, v) => n + v.debit, 0) * 100) / 100,
        credit: Math.round(vouchers.reduce((n, v) => n + v.credit, 0) * 100) / 100,
      };
      return out;
    }

    if (data.kind === "cashbook" || data.kind === "bankrec") {
      await ensureLiveVoucherColumns(sql);
      const accounts = await cashAccounts(sql);
      if (data.kind === "cashbook") {
        const chosen = data.account && data.account !== "all" ? accounts.filter((a) => a.code === data.account) : accounts;
        if (data.account && data.account !== "all" && !chosen.length) throw new Error("That account is not a cash or bank account.");
        const m = await accountMovement(sql, chosen.map((a) => a.code), data.from, data.to);
        const run = runningBalance(m.opening, m.lines);
        out.cash = { accounts, account: data.account && data.account !== "all" ? data.account : "all", opening: m.opening, lines: run.lines, closing: run.closing, debit: run.debit, credit: run.credit };
        return out;
      }
      const chosen = accounts.find((a) => a.code === data.account);
      if (!chosen) throw new Error("Choose the bank or cash account to check.");
      // the book balance is as at the end date; the movements shown are the last 45 days up to it
      const all = await accountMovement(sql, [chosen.code], "0001-01-01", data.to);
      const end = runningBalance(0, all.lines);
      const start = new Date(`${data.to}T00:00:00Z`);
      start.setUTCDate(start.getUTCDate() - 45);
      const since = start.toISOString().slice(0, 10);
      out.bank = { accounts, account: chosen.code, accountName: chosen.name, book: end.closing, recent: end.lines.filter((l) => l.date >= since) };
      return out;
    }

    const sales = data.kind === "receipts";
    const t = sales
      ? { tb: "receipts r", no: "r.receipt_no", d: "r.receipt_date", pt: "customers p", pid: "r.customer_id", pc: "p.customer_code", disc: "r.discount_amount" }
      : { tb: "vendor_payments r", no: "r.payment_no", d: "r.payment_date", pt: "suppliers p", pid: "r.supplier_id", pc: "p.supplier_code", disc: "r.discount_amount" };
    const rows = await sql.query<Record<string, unknown>>(
      `select r.id, ${t.d}::text as d, ${t.no} as no, coalesce(${t.pc}, '') as pcode, p.name as party, upper(coalesce(r.payment_method, '')) as method, coalesce(r.cash_account, '') as acct, coalesce(a.name, '') as aname,
              coalesce(r.cheque_no, '') as cheque, coalesce(r.amount, 0)::float8 as amount, (coalesce(${t.disc}, 0) - coalesce(r.wht_amount, 0))::float8 as discount, coalesce(r.wht_amount, 0)::float8 as withheld, ${sales ? "coalesce(r.pdc_status, '')" : "''"} as pdc
       from ${t.tb} join ${t.pt} on p.id = ${t.pid} left join accounts a on a.code = r.cash_account
       where ${t.d} between $1 and $2 order by ${t.d}, ${t.no}`,
      [data.from, data.to],
    );
    const list: RegisterRow[] = rows.map((r) => ({ id: asStr(r.id), date: asStr(r.d).slice(0, 10), no: asStr(r.no), partyCode: asStr(r.pcode), party: asStr(r.party), method: asStr(r.method), account: asStr(r.aname) || asStr(r.acct), chequeNo: asStr(r.cheque), amount: asNum(r.amount), discount: asNum(r.discount), withheld: asNum(r.withheld), pdc: asStr(r.pdc) }));
    out.register = {
      rows: list,
      byMethod: totalsByMethod(list),
      amount: Math.round(list.reduce((n, r) => n + r.amount, 0) * 100) / 100,
      discount: Math.round(list.reduce((n, r) => n + r.discount, 0) * 100) / 100,
      withheld: money(list.reduce((n, r) => n + (r.withheld || 0), 0)),
    };
    return out;
  });
