import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { parseWhtLines, whtTotal } from "@/lib/withholding";
import { sqlListOrder } from "@/lib/list-order";
import { foundInRow, listSearchSql, partyFoundSql } from "@/lib/list-search";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr, withTx } from "@/lib/app-db";
import { money } from "@/lib/money";
import { nid } from "@/lib/ids";
import { requireModule, writeAudit, ensureStaff } from "@/lib/staff";
import { parsePermissions } from "@/lib/permissions";
import { isChequeMethod, isPdcCashAccount, requireChequeDetails } from "@/lib/cheque-desc";
import { choosePdcPostingCode, isPdcHoldingAccount, type PdcAccountRow } from "@/lib/pdc-accounts";
import { assertJournalMovesCheque } from "@/lib/pdc-journal";
import { AC, reverseJournalBySource, reversePostedJournal } from "@/lib/journal";
import { requireHiSec } from "@/lib/server/hi-sec";
import { getSettings, insertRetryingDocNo, withDocSave } from "./helpers";

export type PdcKind = "receivable" | "payable";
export type PdcStatus = "DRAFT" | "PENDING" | "CLEARED" | "BOUNCED" | "CANCELLED";

const PDC_METHODS_SQL = `upper(btrim(payment_method)) in ('PDC','CHEQUE')`;

function asStatus(raw: unknown): PdcStatus {
  const s = String(raw || "PENDING").toUpperCase();
  if (s === "DRAFT" || s === "UNPOSTED") return "DRAFT";
  if (s === "CLEARED" || s === "BOUNCED" || s === "CANCELLED") return s;
  return "PENDING";
}

async function requirePdcAdd(sql: Awaited<ReturnType<typeof appSql>>, userId: string) {
  const staff = await ensureStaff(sql, userId);
  const explicit = parsePermissions(staff.permissions).pdc;
  if (explicit || staff.role === "SUPERADMIN" || staff.role === "ADMIN") {
    return requireModule(sql, userId, "pdc", "add");
  }
  return requireModule(sql, userId, "journals", "add");
}

async function canViewPdc(sql: Awaited<ReturnType<typeof appSql>>, userId: string) {
  const staff = await ensureStaff(sql, userId);
  const explicit = parsePermissions(staff.permissions).pdc;
  if (explicit || staff.role === "SUPERADMIN" || staff.role === "ADMIN") {
    await requireModule(sql, userId, "pdc", "view");
    return;
  }
  try {
    await requireModule(sql, userId, "journals", "view");
    return;
  } catch {
    /* receipts or payments view is enough to watch the register */
  }
  try {
    await requireModule(sql, userId, "receipts", "view");
    return;
  } catch {
    await requireModule(sql, userId, "vendorPayments", "view");
  }
}

async function resolveClearingBankCode(sql: Awaited<ReturnType<typeof appSql>>, cashAccount?: string | null) {
  const label = String(cashAccount || "").trim().toLowerCase();
  if (label && !isPdcCashAccount(label)) {
    if (/wio/.test(label)) return "1006";
    if (/adcb|unb/.test(label)) return AC.BANK;
    if (/petty/.test(label)) return "1004";
    const found = await sql.query<{ code: string; name: string; type: string; report_group: string | null; account_kind: string | null }>(
      `select code, name, type, report_group, account_kind from accounts where is_active = true and (lower(name) like $1 or lower(code) = $2) order by code limit 1`,
      [`%${label}%`, label],
    );
    const hit = found[0];
    if (hit?.code && !isPdcHoldingAccount({
      code: hit.code,
      name: hit.name,
      type: hit.type,
      reportGroup: hit.report_group || "",
      accountKind: hit.account_kind || "",
    })) return hit.code;
  }
  return AC.BANK;
}

async function documentHoldingCode(sql: Awaited<ReturnType<typeof appSql>>, cashAccount: string | null | undefined, side: "in" | "out") {
  const fallback = side === "out" ? AC.PDC_PAY : AC.PDC_RECV;
  try {
    const found = await sql.query<{ code: string; name: string; type: string; report_group: string | null; account_kind: string | null; is_active: boolean | null }>(
      "select code, name, type, report_group, account_kind, is_active from accounts",
    );
    const rows: PdcAccountRow[] = found.map((row) => ({
      code: String(row.code || ""),
      name: String(row.name || ""),
      type: String(row.type || ""),
      reportGroup: String(row.report_group || ""),
      accountKind: String(row.account_kind || ""),
      active: row.is_active !== false,
    }));
    return choosePdcPostingCode(side, cashAccount, rows);
  } catch {
    return fallback;
  }
}

function statusSql(alias = "") {
  const col = alias ? `${alias}.pdc_status` : "pdc_status";
  return `coalesce(nullif(${col}, ''), 'PENDING')`;
}

function bounceOffset(row: Record<string, unknown>, kind: PdcKind, partyId: string, partyName: string) {
  const offset = asStr(row.pdc_offset_code).trim();
  if (kind === "receivable") {
    const code = offset || AC.AR;
    const party = code === AC.AR;
    return {
      code,
      partyType: party ? "customer" : "",
      partyId: party ? partyId : "",
      partyName: party ? partyName : "",
    };
  }
  const code = offset || AC.AP;
  const party = code === AC.AP;
  return {
    code,
    partyType: party ? "supplier" : "",
    partyId: party ? partyId : "",
    partyName: party ? partyName : "",
  };
}

/** A cheque that is already cleared, bounced or cancelled has its own journal. Deleting its receipt / payment from the normal screen would reverse the first journal twice. */
export function assertChequeNotFinished(row: Record<string, unknown>) {
  if (!isChequeMethod(asStr(row.payment_method))) return;
  const status = asStatus(row.pdc_status);
  if (status === "CLEARED" || status === "BOUNCED" || status === "CANCELLED") {
    throw new Error(`This cheque is ${status.toLowerCase()}. Reverse its journal first; do not delete it here.`);
  }
}

/** Discount given with the cheque. A manual PDC (opened by a journal) has none. */
function chequeDiscount(row: Record<string, unknown>) {
  if (asStr(row.pdc_offset_code).trim() || asStr(row.pdc_open_jv_id).trim()) return 0;
  return money(asNum(row.discount_amount));
}

/** Fix 957: what the cheque settled without cash: the taxes kept back on their own accounts, the rest is the settlement discount. */
function nonCashParts(row: Record<string, unknown>, discount: number): Array<{ code: string; name: string; amount: number }> {
  const taxes = discount > 0 ? parseWhtLines(row.wht_lines) : [];
  const plain = money(discount - whtTotal(taxes));
  return [...(plain > 0 ? [{ code: "", name: "", amount: plain }] : []), ...taxes.map((l) => ({ code: l.code, name: l.name, amount: l.amount }))];
}

/** The invoices / bills this cheque settled are reopened when the cheque dies (bounce or cancel). Same code as deleting the receipt / payment. */
async function reopenSettled(sql: Awaited<ReturnType<typeof appSql>>, kind: PdcKind, row: Record<string, unknown>) {
  const settle = money(asNum(row.amount) + chequeDiscount(row));
  if (kind === "receivable") {
    const { reverseReceiptAlloc } = await import("./sales");
    await reverseReceiptAlloc(sql, asStr(row.id), row.invoice_id ? asStr(row.invoice_id) : "", settle);
    return;
  }
  const { reversePaymentAlloc } = await import("./purchases");
  await reversePaymentAlloc(sql, asStr(row.id), row.purchase_id ? asStr(row.purchase_id) : "", settle);
}

function openManualPrefill(opts: {
  kind: PdcKind;
  id: string;
  docNo: string;
  chequeNo: string;
  chequeDate: string;
  partyId: string;
  partyName: string;
  amount: number;
  offsetCode: string;
  notes?: string;
}) {
  const amount = money(opts.amount);
  const chq = opts.chequeNo;
  const offset = opts.offsetCode;
  const useAr = opts.kind === "receivable" && offset === AC.AR;
  const useAp = opts.kind === "payable" && offset === AC.AP;
  const partyType = useAr ? "customer" : useAp ? "supplier" : "";
  const partyId = partyType ? opts.partyId : "";
  const partyName = partyType ? opts.partyName : "";
  const lines =
    opts.kind === "receivable"
      ? [
          { code: AC.PDC_RECV, debit: amount, credit: 0, narration: "P.D.C Receivable", partyType: "", partyId: "", partyName: "", chequeNo: chq, chequeDate: opts.chequeDate },
          { code: offset, debit: 0, credit: amount, narration: opts.partyName, partyType, partyId, partyName },
        ]
      : [
          { code: offset, debit: amount, credit: 0, narration: opts.partyName, partyType, partyId, partyName },
          { code: AC.PDC_PAY, debit: 0, credit: amount, narration: "P.D.C Payable", partyType: "", partyId: "", partyName: "", chequeNo: chq, chequeDate: opts.chequeDate },
        ];
  return {
    date: opts.chequeDate || new Date().toISOString().slice(0, 10),
    refNo: chq ? `CHQ ${chq}` : opts.docNo,
    narration: `Manual PDC ${opts.kind} ${opts.docNo}${chq ? " chq " + chq : ""} — ${opts.partyName}${opts.notes ? " — " + opts.notes : ""}`,
    lines,
    pdc: { kind: opts.kind, id: opts.id, status: "PENDING" as const },
  };
}

export async function loadPdcSummary(sql: Awaited<ReturnType<typeof appSql>>, alertDays = 3) {
  const today = new Date().toISOString().slice(0, 10);
  const days = Math.max(0, Math.min(60, Number(alertDays) || 3));
  const soon = new Date();
  soon.setDate(soon.getDate() + days);
  const soonStr = soon.toISOString().slice(0, 10);
  const pending = `${PDC_METHODS_SQL} and ${statusSql()} = 'PENDING'`;
  let dueSoon = 0;
  let overdue = 0;
  let receivableNext: Array<{ id: string; chequeDate: string; partyName: string; amount: number }> = [];
  let payableNext: Array<{ id: string; chequeDate: string; partyName: string; amount: number }> = [];
  try {
    const recDue = await sql.query<{ n: number }>(
      `select count(*)::int as n from receipts where ${pending} and cheque_date is not null and cheque_date >= $1 and cheque_date <= $2`,
      [today, soonStr],
    );
    const recOver = await sql.query<{ n: number }>(
      `select count(*)::int as n from receipts where ${pending} and cheque_date is not null and cheque_date < $1`,
      [today],
    );
    const payDue = await sql.query<{ n: number }>(
      `select count(*)::int as n from vendor_payments where ${pending} and cheque_date is not null and cheque_date >= $1 and cheque_date <= $2`,
      [today, soonStr],
    );
    const payOver = await sql.query<{ n: number }>(
      `select count(*)::int as n from vendor_payments where ${pending} and cheque_date is not null and cheque_date < $1`,
      [today],
    );
    dueSoon = asNum(recDue[0]?.n) + asNum(payDue[0]?.n);
    overdue = asNum(recOver[0]?.n) + asNum(payOver[0]?.n);
    const rec = await sql.query<Record<string, unknown>>(
      `select r.id, r.cheque_date, r.amount, coalesce(c.name, r.description, r.notes, r.pdc_offset_code) as party_name
       from receipts r left join customers c on c.id = r.customer_id
       where ${pending.replaceAll("payment_method", "r.payment_method").replaceAll("pdc_status", "r.pdc_status")}
       order by r.cheque_date asc nulls last, r.receipt_date asc
       limit 5`,
    );
    const pay = await sql.query<Record<string, unknown>>(
      `select p.id, p.cheque_date, p.amount, coalesce(s.name, p.description, p.notes, p.pdc_offset_code) as party_name
       from vendor_payments p left join suppliers s on s.id = p.supplier_id
       where ${pending.replaceAll("payment_method", "p.payment_method").replaceAll("pdc_status", "p.pdc_status")}
       order by p.cheque_date asc nulls last, p.payment_date asc
       limit 5`,
    );
    receivableNext = rec.map((r) => ({
      id: asStr(r.id),
      chequeDate: asStr(r.cheque_date).slice(0, 10),
      partyName: asStr(r.party_name),
      amount: asNum(r.amount),
    }));
    payableNext = pay.map((r) => ({
      id: asStr(r.id),
      chequeDate: asStr(r.cheque_date).slice(0, 10),
      partyName: asStr(r.party_name),
      amount: asNum(r.amount),
    }));
  } catch {
    /* books without pdc_status still list method=PDC/CHEQUE */
    try {
      const rec = await sql.query<Record<string, unknown>>(
        `select r.id, r.cheque_date, r.amount, coalesce(c.name, r.description, r.notes) as party_name
         from receipts r left join customers c on c.id = r.customer_id
         where upper(btrim(r.payment_method)) in ('PDC','CHEQUE')
         order by r.cheque_date asc nulls last limit 5`,
      );
      receivableNext = rec.map((r) => ({
        id: asStr(r.id),
        chequeDate: asStr(r.cheque_date).slice(0, 10),
        partyName: asStr(r.party_name),
        amount: asNum(r.amount),
      }));
    } catch {
      /* ignore */
    }
  }
  return { dueSoon, overdue, receivableNext, payableNext, alertDays: days };
}

export const listPdc = createServerFn({ method: "GET", name: "pdc.listPdc" })
  .middleware([authMiddleware])
  .validator((d: { kind: PdcKind; view?: string; q?: string; from?: string; to?: string; bank?: string; sortBy?: string; sortDir?: string }) => ({
    ...d,
    sortBy: String(d?.sortBy || ""),
    sortDir: d?.sortDir === "desc" ? "desc" as const : "asc" as const,
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await canViewPdc(sql, context.userId);
    const settings = await getSettings(sql);
    const today = new Date().toISOString().slice(0, 10);
    const rawDays = settings.pdc_alert_days;
    const days = Math.max(0, Math.min(366, rawDays == null ? 3 : Number(rawDays)));
    const soon = new Date();
    soon.setDate(soon.getDate() + days);
    const soonStr = soon.toISOString().slice(0, 10);
    const view = String(data.view || "pending");
    const q = String(data.q || "").trim();
    const bank = String(data.bank || "").trim();
    const extra: string[] = [];
    const params: unknown[] = [];
    const push = (sqlText: string, value: unknown) => {
      params.push(value);
      extra.push(sqlText.replace("?", `$${params.length}`));
    };
    if (view === "pending") extra.push(`${statusSql("t")} = 'PENDING'`);
    else if (view === "cleared") extra.push(`${statusSql("t")} = 'CLEARED'`);
    else if (view === "bounced") extra.push(`${statusSql("t")} in ('BOUNCED','CANCELLED')`);
    else if (view === "unposted") extra.push(`${statusSql("t")} = 'DRAFT'`);
    else if (view === "dueSoon") {
      extra.push(`${statusSql("t")} = 'PENDING'`);
      extra.push(`t.cheque_date is not null`);
      push("t.cheque_date >= ?", today);
      push("t.cheque_date <= ?", soonStr);
    } else if (view === "overdue") {
      extra.push(`${statusSql("t")} = 'PENDING'`);
      extra.push(`t.cheque_date is not null`);
      push("t.cheque_date < ?", today);
    }
    if (data.from) push("t.cheque_date >= ?", data.from);
    if (data.to) push("t.cheque_date <= ?", data.to);
    if (bank) push("coalesce(t.cash_account,'') ilike ?", `%${bank}%`);
    if (q) {
      const receivable = data.kind === "receivable";
      const search = listSearchSql(q, {
        text: [receivable ? "t.receipt_no" : "t.payment_no", "t.cheque_no", "t.description", "t.cash_account", receivable ? "i.invoice_no" : "p.supplier_inv_no"],
        dates: ["t.cheque_date", receivable ? "t.receipt_date" : "t.payment_date"], amounts: ["t.amount"],
        party: receivable ? { kind: "customer", id: "t.customer_id" } : { kind: "supplier", id: "t.supplier_id" },
      }, params.length);
      params.push(...search.params);
      extra.push(`(${search.clause})`);
    }
    const whereExtra = extra.length ? ` and ${extra.join(" and ")}` : "";
    const docCol = data.kind === "receivable" ? "t.receipt_no" : "t.payment_no";
    const dateCol = data.kind === "receivable" ? "t.receipt_date" : "t.payment_date";
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      date: { sql: "t.cheque_date", kind: "date" },
      cheque: { sql: "t.cheque_no", kind: "text" },
      party: { sql: data.kind === "receivable" ? "c.name" : "s.name", kind: "text" },
      amount: { sql: "t.amount", kind: "number" },
      bank: { sql: "t.cash_account", kind: "text" },
      doc: { sql: docCol, kind: "doc" },
      status: { sql: "t.pdc_status", kind: "status" },
      source: { sql: data.kind === "receivable" ? "i.invoice_no" : "coalesce(p.supplier_inv_no, '')", kind: "text" },
    }, `t.cheque_date asc nulls last, ${dateCol} desc nulls last`);
    let rows: Record<string, unknown>[];
    try {
      if (data.kind === "receivable") {
        rows = await sql.query<Record<string, unknown>>(
          `select t.id, t.receipt_no as doc_no, t.receipt_date as doc_date, t.amount, t.cheque_no, t.cheque_date,
                  t.cash_account, t.payment_method, t.pdc_status, t.pdc_status_jv_id, t.customer_id as party_id,
                  t.pdc_offset_code, t.pdc_open_jv_id, t.description,
                  coalesce(c.name, t.description, t.notes, t.pdc_offset_code) as party_name, i.invoice_no as source_no, i.id as source_id${q ? `, ${partyFoundSql("c")}` : ""}
           from receipts t
           left join customers c on c.id = t.customer_id
           left join invoices i on i.id = t.invoice_id
           where ${PDC_METHODS_SQL.replaceAll("payment_method", "t.payment_method")} ${whereExtra}
           order by ${order}
           limit 400`,
          params,
        );
      } else {
        rows = await sql.query<Record<string, unknown>>(
          `select t.id, t.payment_no as doc_no, t.payment_date as doc_date, t.amount, t.cheque_no, t.cheque_date,
                  t.cash_account, t.payment_method, t.pdc_status, t.pdc_status_jv_id, t.supplier_id as party_id,
                  t.pdc_offset_code, t.pdc_open_jv_id, t.description,
                  coalesce(s.name, t.description, t.notes, t.pdc_offset_code) as party_name, case when p.id is null then null when nullif(btrim(p.supplier_inv_no), '') is null then 'Not recorded' else btrim(p.supplier_inv_no) end as source_no, p.id as source_id${q ? `, ${partyFoundSql("s")}` : ""}, t.cheque_printed_at
           from vendor_payments t
           left join suppliers s on s.id = t.supplier_id
           left join purchases p on p.id = t.purchase_id
           where ${PDC_METHODS_SQL.replaceAll("payment_method", "t.payment_method")} ${whereExtra}
           order by ${order}
           limit 400`,
          params,
        );
      }
    } catch {
      try {
        if (data.kind === "receivable") {
          rows = await sql.query<Record<string, unknown>>(
            `select t.id, t.receipt_no as doc_no, t.receipt_date as doc_date, t.amount, t.cheque_no, t.cheque_date,
                    t.cash_account, t.payment_method, t.pdc_status, t.pdc_status_jv_id, t.customer_id as party_id,
                    t.pdc_offset_code, t.description,
                    coalesce(c.name, t.description, t.notes) as party_name, i.invoice_no as source_no, i.id as source_id${q ? `, ${partyFoundSql("c")}` : ""}
             from receipts t
             left join customers c on c.id = t.customer_id
             left join invoices i on i.id = t.invoice_id
             where ${PDC_METHODS_SQL.replaceAll("payment_method", "t.payment_method")} ${whereExtra}
             order by ${order}
             limit 400`,
            params,
          );
        } else {
          rows = await sql.query<Record<string, unknown>>(
            `select t.id, t.payment_no as doc_no, t.payment_date as doc_date, t.amount, t.cheque_no, t.cheque_date,
                    t.cash_account, t.payment_method, t.pdc_status, t.pdc_status_jv_id, t.supplier_id as party_id,
                    t.pdc_offset_code, t.description,
                    coalesce(s.name, t.description, t.notes) as party_name, case when p.id is null then null when nullif(btrim(p.supplier_inv_no), '') is null then 'Not recorded' else btrim(p.supplier_inv_no) end as source_no, p.id as source_id${q ? `, ${partyFoundSql("s")}` : ""}
             from vendor_payments t
             left join suppliers s on s.id = t.supplier_id
             left join purchases p on p.id = t.purchase_id
             where ${PDC_METHODS_SQL.replaceAll("payment_method", "t.payment_method")} ${whereExtra}
             order by ${order}
             limit 400`,
            params,
          );
        }
      } catch {
        rows = [];
      }
    }
    return {
      kind: data.kind,
      alertDays: days,
      today,
      rows: rows.map((r) => ({
        found: foundInRow(q, r, [["Description", r.description]]),
        id: asStr(r.id),
        docNo: asStr(r.doc_no),
        docDate: asStr(r.doc_date).slice(0, 10),
        chequeNo: r.cheque_no ? asStr(r.cheque_no) : "",
        chequeDate: r.cheque_date ? asStr(r.cheque_date).slice(0, 10) : "",
        partyId: asStr(r.party_id),
        partyName: asStr(r.party_name),
        amount: asNum(r.amount),
        cashAccount: r.cash_account ? asStr(r.cash_account) : "",
        sourceNo: r.source_no ? asStr(r.source_no) : asStr(r.description) || (asStr(r.pdc_open_jv_id) ? "Manual JV" : asStr(r.pdc_offset_code) ? "Manual" : ""),
        sourceId: r.source_id ? asStr(r.source_id) : "",
        status: asStatus(r.pdc_status),
        jvId: r.pdc_status_jv_id ? asStr(r.pdc_status_jv_id) : "",
        chequePrintedAt: r.cheque_printed_at ? String(r.cheque_printed_at) : "",
        manual: Boolean(asStr(r.pdc_offset_code) || asStr(r.pdc_open_jv_id)),
      })),
    };
  });

export const pdcDraftJournal = createServerFn({ method: "POST", name: "pdc.pdcDraftJournal" })
  .middleware([authMiddleware])
  .validator((d: { kind: PdcKind; id: string; action: "CLEARED" | "BOUNCED" | "CANCELLED"; clearAccount?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requirePdcAdd(sql, context.userId);
    const action = data.action;
    if (data.kind === "receivable") {
      const rows = await sql.query<Record<string, unknown>>(
        `select r.*, coalesce(c.name, r.description, r.notes, r.pdc_offset_code) as party_name
         from receipts r left join customers c on c.id = r.customer_id where r.id = $1`,
        [data.id],
      );
      const r = rows[0];
      if (!r) throw new Error("Receipt not found");
      if (!isChequeMethod(asStr(r.payment_method))) throw new Error("This receipt is not a PDC");
      if (asStatus(r.pdc_status) !== "PENDING") throw new Error("This PDC is no longer pending");
      const amount = money(asNum(r.amount));
      const chq = asStr(r.cheque_no);
      const partyName = asStr(r.party_name);
      const partyId = asStr(r.customer_id);
      const docNo = asStr(r.receipt_no);
      const holding = await documentHoldingCode(sql, asStr(r.cash_account), "in");
      if (action === "CLEARED") {
        const bank = await resolveClearingBankCode(sql, data.clearAccount || asStr(r.cash_account));
        return {
          date: new Date().toISOString().slice(0, 10),
          refNo: chq ? `CHQ ${chq}` : docNo,
          narration: `PDC cleared ${docNo}${chq ? " chq " + chq : ""} — ${partyName}`,
          lines: [
            { code: bank, debit: amount, credit: 0, narration: `Bank — PDC ${docNo}`, partyType: "", partyId: "", partyName: "" },
            { code: holding, debit: 0, credit: amount, narration: "P.D.C Receivable", partyType: "", partyId: "", partyName: "" },
          ],
          pdc: { kind: data.kind, id: data.id, status: action },
        };
      }
      const bounce = bounceOffset(r, "receivable", partyId, partyName);
      const discount = chequeDiscount(r);
      return {
        date: new Date().toISOString().slice(0, 10),
        refNo: chq ? `CHQ ${chq}` : docNo,
        narration: `PDC ${action.toLowerCase()} ${docNo}${chq ? " chq " + chq : ""} — ${partyName}`,
        lines: [
          { code: bounce.code, debit: money(amount + discount), credit: 0, narration: bounce.partyType ? "Restore customer balance" : "Reverse PDC open", partyType: bounce.partyType, partyId: bounce.partyId, partyName: bounce.partyName },
          { code: holding, debit: 0, credit: amount, narration: "P.D.C Receivable reversed", partyType: "", partyId: "", partyName: "" },
          ...nonCashParts(r, discount).map((x) => ({ code: x.code || AC.DISCOUNT_ALLOWED, debit: 0, credit: x.amount, narration: x.name ? `${x.name} kept back, reversed` : "Sales Discount reversed", partyType: "", partyId: "", partyName: "" })),
        ],
        pdc: { kind: data.kind, id: data.id, status: action },
      };
    }
    const rows = await sql.query<Record<string, unknown>>(
      `select p.*, coalesce(s.name, p.description, p.notes, p.pdc_offset_code) as party_name
       from vendor_payments p left join suppliers s on s.id = p.supplier_id where p.id = $1`,
      [data.id],
    );
    const r = rows[0];
    if (!r) throw new Error("Payment not found");
    if (!isChequeMethod(asStr(r.payment_method))) throw new Error("This payment is not a PDC");
    if (asStatus(r.pdc_status) !== "PENDING") throw new Error("This PDC is no longer pending");
    const amount = money(asNum(r.amount));
    const chq = asStr(r.cheque_no);
    const partyName = asStr(r.party_name);
    const partyId = asStr(r.supplier_id);
    const docNo = asStr(r.payment_no);
    const holding = await documentHoldingCode(sql, asStr(r.cash_account), "out");
    if (action === "CLEARED") {
      const bank = await resolveClearingBankCode(sql, data.clearAccount || asStr(r.cash_account));
      return {
        date: new Date().toISOString().slice(0, 10),
        refNo: chq ? `CHQ ${chq}` : docNo,
        narration: `PDC cleared ${docNo}${chq ? " chq " + chq : ""} — ${partyName}`,
        lines: [
          { code: holding, debit: amount, credit: 0, narration: "P.D.C Payable", partyType: "", partyId: "", partyName: "" },
          { code: bank, debit: 0, credit: amount, narration: `Bank — PDC ${docNo}`, partyType: "", partyId: "", partyName: "" },
        ],
        pdc: { kind: data.kind, id: data.id, status: action },
      };
    }
    const bounce = bounceOffset(r, "payable", partyId, partyName);
    const discount = chequeDiscount(r);
    return {
      date: new Date().toISOString().slice(0, 10),
      refNo: chq ? `CHQ ${chq}` : docNo,
      narration: `PDC ${action.toLowerCase()} ${docNo}${chq ? " chq " + chq : ""} — ${partyName}`,
      lines: [
        { code: holding, debit: amount, credit: 0, narration: "P.D.C Payable reversed", partyType: "", partyId: "", partyName: "" },
        ...nonCashParts(r, discount).map((x) => ({ code: x.code || AC.DISCOUNT_RECEIVED, debit: x.amount, credit: 0, narration: x.name ? `${x.name} kept back, reversed` : "Discount received reversed", partyType: "", partyId: "", partyName: "" })),
        { code: bounce.code, debit: 0, credit: money(amount + discount), narration: bounce.partyType ? "Restore vendor balance" : "Reverse PDC open", partyType: bounce.partyType, partyId: bounce.partyId, partyName: bounce.partyName },
      ],
      pdc: { kind: data.kind, id: data.id, status: action },
    };
  });

/** Lock the cheque before its journal is posted, so another window cannot post the same transition. */
export async function lockPdcTransition(sql: Awaited<ReturnType<typeof appSql>>, userId: string, data: { kind: PdcKind; id: string; status: string }) {
  if (!["receivable", "payable"].includes(data.kind) || !["PENDING", "CLEARED", "BOUNCED", "CANCELLED"].includes(data.status) || !data.id) throw new Error("Invalid cheque transition");
  const staff = await requirePdcAdd(sql, userId);
  const table = data.kind === "receivable" ? "receipts" : "vendor_payments";
  const rows = await sql.query<Record<string, unknown>>(`select * from ${table} where id = $1 for update`, [data.id]);
  const row = rows[0];
  if (!row) throw new Error("PDC not found");
  if (!isChequeMethod(asStr(row.payment_method))) throw new Error("This document is not a PDC");
  const current = asStatus(row.pdc_status);
  const journalId = asStr(data.status === "PENDING" ? row.pdc_open_jv_id : row.pdc_status_jv_id);
  if (current === data.status && journalId) return { staff, table, row, journalId };
  if (current !== (data.status === "PENDING" ? "DRAFT" : "PENDING")) throw new Error(data.status === "PENDING" ? "This PDC is not waiting for its opening journal" : "This PDC is no longer pending");
  return { staff, table, row, journalId: "" };
}

/** Runs inside the caller's transaction, including when the journal has just been posted. */
export async function completePdcTransition(sql: Awaited<ReturnType<typeof appSql>>, userId: string, data: { kind: PdcKind; id: string; status: string; jvId: string }) {
  const { staff, table, row, journalId } = await lockPdcTransition(sql, userId, data);
  if (journalId && journalId !== data.jvId) throw new Error("This PDC is no longer pending");
  // Serialize two different cheques trying to consume the same existing journal.
  await sql.query("select id from vouchers where id = $1 for update", [data.jvId]);
  let allocated = 0;
  if (data.status === "PENDING" && !journalId) {
    const used = await sql.query<{ amount: number }>(`select coalesce(sum(amount),0) as amount from ${table} where (pdc_open_jv_id = $1 or journal_id = $1 or id in (select source_id from vouchers where id = $1 and source_type = $3)) and id <> $2`, [data.jvId, data.id, data.kind === "receivable" ? "Receipt" : "VendorPayment"]);
    allocated = asNum(used[0]?.amount);
  }
  await assertJournalMovesCheque(sql, { journalId: data.jvId, kind: data.kind, status: data.status, amount: money(asNum(row.amount) + allocated) });
  if (data.status !== "PENDING") {
    for (const other of ["receipts", "vendor_payments"]) {
      const used = await sql.query<{ id: string }>(`select id from ${other} where pdc_status_jv_id = $1 and ($2::boolean or id <> $3) limit 1`, [data.jvId, other !== table, data.id]);
      if (used.length) throw new Error("That journal is already linked to another cheque. Post this cheque's own clearing journal.");
    }
  }
  if (journalId) return { ok: true };
  if (data.status === "PENDING") {
    const moved = await sql.query<{ id: string }>(
      `update ${table} set pdc_status = 'PENDING', pdc_status_at = now(), pdc_open_jv_id = $1 where id = $2 and pdc_status = 'DRAFT' returning id`,
      [data.jvId, data.id],
    );
    if (!moved[0]) throw new Error("This PDC is not waiting for its opening journal");
    await sql.query(`update ${table} set journal_id = coalesce(journal_id, $1) where id = $2`, [data.jvId, data.id]);
  } else {
    const moved = await sql.query<{ id: string }>(
      `update ${table} set pdc_status = $1, pdc_status_at = now(), pdc_status_jv_id = $2 where id = $3 and pdc_status = 'PENDING' returning id`,
      [data.status, data.jvId, data.id],
    );
    if (!moved[0]) throw new Error("This PDC is no longer pending");
    if (data.status === "BOUNCED" || data.status === "CANCELLED") await reopenSettled(sql, data.kind, row);
  }
  await writeAudit(sql, staff, {
    action: data.status === "PENDING" ? "PDC_OPENED" : `PDC_${data.status}`,
    entityType: data.kind === "receivable" ? "Receipt" : "VendorPayment",
    entityId: data.id,
    entityNo: asStr(row.receipt_no || row.payment_no),
    amount: asNum(row.amount),
    notes: `Status ${data.status} after Manual JV ${data.jvId}`,
  });
  return { ok: true };
}

export const markPdcStatus = createServerFn({ method: "POST", name: "pdc.markPdcStatus" })
  .middleware([authMiddleware])
  .validator((d: { kind: PdcKind; id: string; status: "PENDING" | "CLEARED" | "BOUNCED" | "CANCELLED"; jvId: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    return withTx(sql, () => completePdcTransition(sql, context.userId, data));
  });

export async function stampNewPdc(sql: Awaited<ReturnType<typeof appSql>>, table: "receipts" | "vendor_payments", id: string, method: string, preserved?: string) {
  if (table !== "receipts" && table !== "vendor_payments") return;
  try {
    if (!isChequeMethod(method)) {
      await sql.query(`update ${table} set pdc_status = '' where id = $1`, [id]);
      return;
    }
    const existing = await sql.query<{ pdc_status: string }>(`select pdc_status from ${table} where id = $1`, [id]).catch(() => []);
    if (asStatus(existing[0]?.pdc_status) === "DRAFT") return;
    const status = preserved && preserved !== "PENDING" && preserved !== "" && preserved !== "DRAFT" ? preserved : "PENDING";
    await sql.query(`update ${table} set pdc_status = $1 where id = $2`, [status, id]);
  } catch {
    /* column missing on older books */
  }
}

export async function assertPdcEditable(row: Record<string, unknown>, accountingChange: boolean) {
  if (!accountingChange) return;
  if (!isChequeMethod(asStr(row.payment_method))) return;
  const status = asStatus(row.pdc_status);
  if (status === "DRAFT") {
    throw new Error("This PDC is unposted. Review and Post the Manual JV first; do not save it as a Receipt or Payment.");
  }
  if (status !== "PENDING") {
    throw new Error(`This PDC is ${status.toLowerCase()}. Post a Manual JV to correct it; do not re-save the voucher.`);
  }
}

export const pdcManualOptions = createServerFn({ method: "GET", name: "pdc.pdcManualOptions" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requirePdcAdd(sql, context.userId);
    const customers = await sql.query<{ id: string; customer_code: string; name: string; balance: number | null }>(
      "select id, customer_code, name, balance from customers where is_active = true order by name",
    ).catch(() => [] as Array<{ id: string; customer_code: string; name: string; balance: number | null }>);
    const suppliers = await sql.query<{ id: string; supplier_code: string; name: string; balance: number | null }>(
      "select id, supplier_code, name, balance from suppliers where is_active = true order by name",
    ).catch(() => [] as Array<{ id: string; supplier_code: string; name: string; balance: number | null }>);
    const accounts = await sql.query<{ code: string; name: string; type: string }>(
      "select code, name, type from accounts where is_active = true order by code",
    ).catch(() => [] as Array<{ code: string; name: string; type: string }>);
    return {
      customers: customers.map((c) => ({ id: c.id, code: c.customer_code, name: c.name, balance: asNum(c.balance) })),
      suppliers: suppliers.map((s) => ({ id: s.id, code: s.supplier_code, name: s.name, balance: asNum(s.balance) })),
      accounts: accounts.map((a) => ({ code: a.code, name: a.name, type: a.type })),
    };
  });

export const createManualPdc = createServerFn({ method: "POST", name: "pdc.createManualPdc" })
  .middleware([authMiddleware])
  .validator((d: {
    kind: PdcKind;
    partyId: string;
    amount: number;
    chequeNo: string;
    chequeDate: string;
    offsetCode: string;
    cashAccount?: string;
    notes?: string;
  }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requirePdcAdd(sql, context.userId);
    const partyId = String(data.partyId || "").trim();
    const offsetCode = String(data.offsetCode || "").trim();
    const chequeNo = String(data.chequeNo || "").trim();
    const chequeDate = String(data.chequeDate || "").trim();
    const cashAccount = String(data.cashAccount || "").trim();
    const notes = String(data.notes || "").trim();
    const amount = money(data.amount);
    if (!partyId) throw new Error(data.kind === "receivable" ? "Choose a customer" : "Choose a vendor");
    if (amount <= 0) throw new Error("Amount must be greater than zero");
    const chqErr = requireChequeDetails("PDC", chequeNo, chequeDate);
    if (chqErr) throw new Error(chqErr);
    if (!offsetCode) throw new Error("Choose the other account for the journal");
    if (data.kind === "receivable" && offsetCode === AC.PDC_RECV) {
      throw new Error("Credit account cannot be 1005 P.D.C Receivable");
    }
    if (data.kind === "payable" && offsetCode === AC.PDC_PAY) {
      throw new Error("Debit account cannot be 6003 P.D.C Payable");
    }
    const acc = await sql.query<{ code: string; name: string }>(
      "select code, name from accounts where code = $1 and is_active = true",
      [offsetCode],
    );
    if (!acc[0]) throw new Error("The other account was not found or is inactive");
    return withDocSave(`pdc-manual:${data.kind}:${partyId}:${amount}:${chequeNo}:${chequeDate}`, () =>
      withTx(sql, async () => {
        if (data.kind === "receivable") {
          const cust = await sql.query<{ id: string; name: string; balance: number }>(
            "select id, name, balance from customers where id = $1",
            [partyId],
          );
          if (!cust[0]) throw new Error("Customer not found");
          const id = nid();
          let docNo = "";
          await insertRetryingDocNo(
            sql,
            {
              nextField: "next_receipt_no",
              prefixField: "receipt_prefix",
              defaultPrefix: "RV-",
              padWidth: 5,
              preferredNo: "",
              label: "Receipt",
            },
            async (no) => {
              docNo = no;
              await sql.query(
                `insert into receipts (id, receipt_no, receipt_date, customer_id, invoice_id, amount, discount_amount, payment_method, cash_account, cheque_no, cheque_date, bank_name, notes, prev_balance, created_by, description, pdc_status, pdc_offset_code)
                 values ($1,$2,$3,$4,null,$5,0,'PDC',$6,$7,$8,$9,$10,$11,$12,$13,'DRAFT',$14)`,
                [
                  id,
                  no,
                  chequeDate,
                  partyId,
                  amount,
                  cashAccount || null,
                  chequeNo,
                  chequeDate,
                  cashAccount || null,
                  notes || null,
                  asNum(cust[0].balance),
                  staff.name,
                  notes || `Manual PDC — ${cust[0].name}`,
                  offsetCode,
                ],
              );
            },
          );
          await writeAudit(sql, staff, {
            action: "PDC_MANUAL_DRAFT",
            entityType: "Receipt",
            entityId: id,
            entityNo: docNo,
            amount,
            notes: `Unposted manual PDC receivable. Opening JV not posted. Offset ${offsetCode}`,
          });
          return openManualPrefill({
            kind: "receivable",
            id,
            docNo,
            chequeNo,
            chequeDate,
            partyId,
            partyName: cust[0].name,
            amount,
            offsetCode,
            notes,
          });
        }
        const sup = await sql.query<{ id: string; name: string }>("select id, name from suppliers where id = $1", [partyId]);
        if (!sup[0]) throw new Error("Vendor not found");
        const id = nid();
        let docNo = "";
        await insertRetryingDocNo(
          sql,
          {
            nextField: "next_vendor_payment_no",
            prefixField: "vendor_payment_prefix",
            defaultPrefix: "PV/",
            padWidth: 4,
            preferredNo: "",
            label: "Vendor payment",
          },
          async (no) => {
            docNo = no;
            await sql.query(
              `insert into vendor_payments (id, payment_no, payment_date, supplier_id, purchase_id, amount, discount_amount, payment_method, cash_account, cheque_no, bank_name, notes, created_by, cheque_date, description, pdc_status, pdc_offset_code)
               values ($1,$2,$3,$4,null,$5,0,'PDC',$6,$7,$8,$9,$10,$11,$12,'DRAFT',$13)`,
              [
                id,
                no,
                chequeDate,
                partyId,
                amount,
                cashAccount || null,
                chequeNo,
                cashAccount || null,
                notes || null,
                staff.name,
                chequeDate,
                notes || `Manual PDC — ${sup[0].name}`,
                offsetCode,
              ],
            );
          },
        );
        await writeAudit(sql, staff, {
          action: "PDC_MANUAL_DRAFT",
          entityType: "VendorPayment",
          entityId: id,
          entityNo: docNo,
          amount,
          notes: `Unposted manual PDC payable. Opening JV not posted. Offset ${offsetCode}`,
        });
        return openManualPrefill({
          kind: "payable",
          id,
          docNo,
          chequeNo,
          chequeDate,
          partyId,
          partyName: sup[0].name,
          amount,
          offsetCode,
          notes,
        });
      }),
    );
  });

export const pdcOpenDraftJournal = createServerFn({ method: "POST", name: "pdc.pdcOpenDraftJournal" })
  .middleware([authMiddleware])
  .validator((d: { kind: PdcKind; id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requirePdcAdd(sql, context.userId);
    if (data.kind === "receivable") {
      const rows = await sql.query<Record<string, unknown>>(
        `select r.*, coalesce(c.name, r.description, r.notes, r.pdc_offset_code) as party_name
         from receipts r left join customers c on c.id = r.customer_id where r.id = $1`,
        [data.id],
      );
      const r = rows[0];
      if (!r) throw new Error("Receipt not found");
      if (asStatus(r.pdc_status) !== "DRAFT") throw new Error("This PDC is not unposted");
      const offset = asStr(r.pdc_offset_code).trim() || AC.AR;
      return openManualPrefill({
        kind: "receivable",
        id: data.id,
        docNo: asStr(r.receipt_no),
        chequeNo: asStr(r.cheque_no),
        chequeDate: asStr(r.cheque_date).slice(0, 10),
        partyId: asStr(r.customer_id),
        partyName: asStr(r.party_name),
        amount: asNum(r.amount),
        offsetCode: offset,
        notes: asStr(r.notes || r.description),
      });
    }
    const rows = await sql.query<Record<string, unknown>>(
      `select p.*, coalesce(s.name, p.description, p.notes, p.pdc_offset_code) as party_name
       from vendor_payments p left join suppliers s on s.id = p.supplier_id where p.id = $1`,
      [data.id],
    );
    const r = rows[0];
    if (!r) throw new Error("Payment not found");
    if (asStatus(r.pdc_status) !== "DRAFT") throw new Error("This PDC is not unposted");
    const offset = asStr(r.pdc_offset_code).trim() || AC.AP;
    return openManualPrefill({
      kind: "payable",
      id: data.id,
      docNo: asStr(r.payment_no),
      chequeNo: asStr(r.cheque_no),
      chequeDate: asStr(r.cheque_date).slice(0, 10),
      partyId: asStr(r.supplier_id),
      partyName: asStr(r.party_name),
      amount: asNum(r.amount),
      offsetCode: offset,
      notes: asStr(r.notes || r.description),
    });
  });

export async function capturePdcFromManualJournal(
  sql: Awaited<ReturnType<typeof appSql>>,
  opts: {
    voucherId: string;
    previousVoucherId?: string;
    date: string;
    jvNo?: string;
    narration?: string;
    createdBy?: string;
    lines: Array<{
      code: string;
      debit?: number;
      credit?: number;
      narration?: string;
      partyType?: string;
      partyId?: string;
      partyName?: string;
      chequeNo?: string;
      chequeDate?: string;
    }>;
  },
) {
  const lines = opts.lines || [];
  const recv = lines.filter((l) => String(l.code) === AC.PDC_RECV && money(l.debit || 0) > 0.004);
  const pay = lines.filter((l) => String(l.code) === AC.PDC_PAY && money(l.credit || 0) > 0.004);
  if (opts.previousVoucherId && opts.previousVoucherId !== opts.voucherId) {
    await sql.query("update receipts set pdc_open_jv_id = $1 where pdc_open_jv_id = $2", [opts.voucherId, opts.previousVoucherId]).catch(() => undefined);
    await sql.query("update vendor_payments set pdc_open_jv_id = $1 where pdc_open_jv_id = $2", [opts.voucherId, opts.previousVoucherId]).catch(() => undefined);
  }
  if (!recv.length && !pay.length) return;

  const counterpart = (holding: (typeof lines)[number]) => {
    const debit = money(holding.debit || 0);
    const credit = money(holding.credit || 0);
    const others = lines.filter((l) => l !== holding && String(l.code) !== String(holding.code));
    const match =
      debit > 0.004
        ? others.find((l) => Math.abs(money(l.credit || 0) - debit) < 0.05)
        : others.find((l) => Math.abs(money(l.debit || 0) - credit) < 0.05);
    return match || others[0] || null;
  };
  const accountName = async (code: string) => {
    if (!code) return "";
    const found = await sql.query<{ name: string }>("select name from accounts where code = $1", [code]).catch(() => [] as Array<{ name: string }>);
    return asStr(found[0]?.name) || code;
  };
  const arParty = lines.find((l) => String(l.code) === AC.AR && String(l.partyId || "").trim());
  const apParty = lines.find((l) => String(l.code) === AC.AP && String(l.partyId || "").trim());

  const existingRecv = await sql.query<Record<string, unknown>>("select * from receipts where pdc_open_jv_id = $1", [opts.voucherId]).catch(() => [] as Record<string, unknown>[]);
  const existingPay = await sql.query<Record<string, unknown>>("select * from vendor_payments where pdc_open_jv_id = $1", [opts.voucherId]).catch(() => [] as Record<string, unknown>[]);
  const usedRecv = new Set<string>();
  const usedPay = new Set<string>();

  const pickExisting = (pool: Record<string, unknown>[], used: Set<string>, chequeNo: string) => {
    const byChq = pool.find((r) => !used.has(asStr(r.id)) && asStr(r.cheque_no) === chequeNo);
    if (byChq) return byChq;
    return pool.find((r) => !used.has(asStr(r.id))) || null;
  };

  for (const line of recv) {
    const chequeNo = String(line.chequeNo || "").trim();
    const chequeDate = String(line.chequeDate || "").trim() || opts.date;
    const chqErr = requireChequeDetails("PDC", chequeNo, chequeDate);
    if (chqErr) throw new Error(chqErr);
    const amount = money(line.debit || 0);
    const other = counterpart(line);
    const offsetCode = other ? String(other.code || "").trim() : "";
    const offsetName = other ? String(other.narration || "").trim() || (await accountName(offsetCode)) : String(opts.narration || "Manual JV");
    const customerId = String(line.partyId || arParty?.partyId || "").trim() || null;
    const match = pickExisting(existingRecv, usedRecv, chequeNo);
    if (match) {
      usedRecv.add(asStr(match.id));
      await sql.query(
        `update receipts
         set amount = $1, cheque_no = $2, cheque_date = $3, receipt_date = $3, pdc_offset_code = $4,
             description = $5, notes = $6, customer_id = $7, pdc_status = 'PENDING', pdc_open_jv_id = $8
         where id = $9`,
        [amount, chequeNo, chequeDate, offsetCode, offsetName, opts.narration || offsetName, customerId, opts.voucherId, asStr(match.id)],
      );
      continue;
    }
    const id = nid();
    await insertRetryingDocNo(
      sql,
      {
        nextField: "next_receipt_no",
        prefixField: "receipt_prefix",
        defaultPrefix: "RV-",
        padWidth: 5,
        preferredNo: "",
        label: "Receipt",
      },
      async (no) => {
        await sql.query(
          `insert into receipts (id, receipt_no, receipt_date, customer_id, invoice_id, amount, discount_amount, payment_method, cash_account, cheque_no, cheque_date, bank_name, notes, prev_balance, created_by, description, pdc_status, pdc_offset_code, pdc_open_jv_id)
           values ($1,$2,$3,$4,null,$5,0,'PDC',null,$6,$7,null,$8,0,$9,$10,'PENDING',$11,$12)`,
          [id, no, chequeDate, customerId, amount, chequeNo, chequeDate, opts.narration || offsetName, opts.createdBy || null, offsetName, offsetCode, opts.voucherId],
        );
      },
    );
  }

  for (const line of pay) {
    const chequeNo = String(line.chequeNo || "").trim();
    const chequeDate = String(line.chequeDate || "").trim() || opts.date;
    const chqErr = requireChequeDetails("PDC", chequeNo, chequeDate);
    if (chqErr) throw new Error(chqErr);
    const amount = money(line.credit || 0);
    const other = counterpart(line);
    const offsetCode = other ? String(other.code || "").trim() : "";
    const offsetName = other ? String(other.narration || "").trim() || (await accountName(offsetCode)) : String(opts.narration || "Manual JV");
    const supplierId = String(line.partyId || apParty?.partyId || "").trim() || null;
    const match = pickExisting(existingPay, usedPay, chequeNo);
    if (match) {
      usedPay.add(asStr(match.id));
      await sql.query(
        `update vendor_payments
         set amount = $1, cheque_no = $2, cheque_date = $3, payment_date = $3, pdc_offset_code = $4,
             description = $5, notes = $6, supplier_id = $7, pdc_status = 'PENDING', pdc_open_jv_id = $8
         where id = $9`,
        [amount, chequeNo, chequeDate, offsetCode, offsetName, opts.narration || offsetName, supplierId, opts.voucherId, asStr(match.id)],
      );
      continue;
    }
    const id = nid();
    await insertRetryingDocNo(
      sql,
      {
        nextField: "next_vendor_payment_no",
        prefixField: "vendor_payment_prefix",
        defaultPrefix: "PV/",
        padWidth: 4,
        preferredNo: "",
        label: "Vendor payment",
      },
      async (no) => {
        await sql.query(
          `insert into vendor_payments (id, payment_no, payment_date, supplier_id, purchase_id, amount, discount_amount, payment_method, cash_account, cheque_no, bank_name, notes, created_by, cheque_date, description, pdc_status, pdc_offset_code, pdc_open_jv_id)
           values ($1,$2,$3,$4,null,$5,0,'PDC',null,$6,null,$7,$8,$9,$10,'PENDING',$11,$12)`,
          [id, no, chequeDate, supplierId, amount, chequeNo, opts.narration || offsetName, opts.createdBy || null, chequeDate, offsetName, offsetCode, opts.voucherId],
        );
      },
    );
  }
}

export const discardDraftPdc = createServerFn({ method: "POST", name: "pdc.discardDraftPdc" })
  .middleware([authMiddleware])
  .validator((d: { kind: PdcKind; id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const table = data.kind === "receivable" ? "receipts" : "vendor_payments";
    const rows = await sql.query<Record<string, unknown>>(`select * from ${table} where id = $1`, [data.id]);
    if (!rows[0]) throw new Error("PDC not found");
    if (asStatus(rows[0].pdc_status) !== "DRAFT") throw new Error("Only an unposted manual PDC can be discarded");
    if (rows[0].pdc_open_jv_id || rows[0].pdc_status_jv_id) {
      throw new Error("This draft is linked to a journal and cannot be discarded");
    }
    await sql.query(`delete from ${table} where id = $1`, [data.id]);
    await writeAudit(sql, staff, {
      action: "PDC_DRAFT_DISCARD",
      entityType: data.kind === "receivable" ? "Receipt" : "VendorPayment",
      entityId: data.id,
      entityNo: asStr(rows[0].receipt_no || rows[0].payment_no),
      amount: asNum(rows[0].amount),
      notes: "Unposted PDC deleted. No journal was posted.",
    });
    return { ok: true };
  });

export const deletePdc = createServerFn({ method: "POST", name: "pdc.deletePdc" })
  .middleware([authMiddleware])
  .validator((d: { kind: PdcKind; id: string; hiSecPin: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const table = data.kind === "receivable" ? "receipts" : "vendor_payments";
    await withTx(sql, async () => {
      const rows = await sql.query<Record<string, unknown>>(`select * from ${table} where id = $1`, [data.id]);
      const row = rows[0];
      if (!row) throw new Error("PDC not found");
      if (!isChequeMethod(asStr(row.payment_method))) throw new Error("This document is not a PDC");
      const status = asStatus(row.pdc_status);
      if (status === "CLEARED" || status === "BOUNCED" || status === "CANCELLED") {
        throw new Error(`This cheque is ${status.toLowerCase()}. Reverse that journal first; do not delete it from PDC Management.`);
      }
      const amount = money(asNum(row.amount));
      const docNo = asStr(row.receipt_no || row.payment_no);
      if (status === "DRAFT") {
        if (row.pdc_open_jv_id || row.pdc_status_jv_id) {
          throw new Error("This draft is linked to a journal and cannot be discarded");
        }
        await sql.query(`delete from ${table} where id = $1`, [data.id]);
        await writeAudit(sql, staff, {
          action: "PDC_DRAFT_DISCARD",
          entityType: data.kind === "receivable" ? "Receipt" : "VendorPayment",
          entityId: data.id,
          entityNo: docNo,
          amount,
          notes: "Unposted PDC deleted. No journal was posted.",
        });
        return;
      }
      const openJv = asStr(row.pdc_open_jv_id);
      if (openJv) {
        await reversePostedJournal(sql, openJv);
      } else if (data.kind === "receivable") {
        await reverseJournalBySource(sql, "Receipt", data.id);
        const settle = money(amount + chequeDiscount(row));
        const customerId = asStr(row.customer_id);
        if (customerId) await sql.query("update customers set balance = balance + $1 where id = $2", [settle, customerId]);
        await reopenSettled(sql, "receivable", row);
      } else {
        await reverseJournalBySource(sql, "VendorPayment", data.id);
        const settle = money(amount + chequeDiscount(row));
        const supplierId = asStr(row.supplier_id);
        if (supplierId) await sql.query("update suppliers set balance = balance + $1 where id = $2", [settle, supplierId]);
        await reopenSettled(sql, "payable", row);
      }
      await sql.query(`delete from ${table} where id = $1`, [data.id]);
      await writeAudit(sql, staff, {
        action: "DELETE_PDC",
        entityType: data.kind === "receivable" ? "Receipt" : "VendorPayment",
        entityId: data.id,
        entityNo: docNo,
        amount,
        notes: openJv ? `PDC deleted. Opening journal ${openJv} reversed.` : "PDC deleted and source journal reversed.",
      });
    });
    return { ok: true };
  });
