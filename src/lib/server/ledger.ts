import { guardFiledPeriod } from "@/lib/server/filed-period";
import { financialStockDetailSql, financialSummarySql } from "@/lib/financial-sums";
import { buildStockWorkings } from "@/lib/stock-workings";
import { carryForwardBridge, fiscalPeriod, previousDay } from "@/lib/year-end";
import { yearConfig } from "@/lib/year-end-engine";
import { taxJournalIds, taxJournalFilter, correctTaxJournal } from "@/lib/tax-return-records";
import { isDocumentSource, SOURCE_DOCS } from "@/lib/party-attribution";
import { behalfNote, behalfUsers, recordDeveloperAction, resolveBehalf, type BehalfInput } from "@/lib/on-behalf";
import { assertJournalYearOpen, canManageAdminJournals, canEditLockedTransactions, importedJournalSource, journalIsHistory, powerJournalAllowed, sourceEditTarget } from "@/lib/locked-edit";
import { assertUaeBooks } from "@/lib/tax/uae-only";
import { moduleInLicence, requireLicenceScreen } from "@/lib/module-flags";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { sqlListOrder } from "@/lib/list-order";
import { PETTY_RANGE_REF } from "@/lib/petty-cash";
import { guardMonthlyJournal, guardPettyRangeJournal, protectPettyJournal } from "./petty-controls";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx, asBool, asDate, asNum, asStr } from "@/lib/app-db";
import { leafGroups, reportGroupFor } from "@/lib/chart-setup";
import { accountCodeAllowed, reportGroupForKind, typeForKind } from "@/lib/account-kind";
import { childCodeAllowed, isCategoryParentCode, isRollupParent, nextChildCode, parentCycle, parentRejection } from "@/lib/fixed-asset-tree";
import {
  assertOpeningPair,
  assertResidual,
  ensureFixedAssetColumns,
  isIsoDate,
  postFixedAssetDepreciation,
  postFixedAssetOpening,
  previewDirectDepreciationReclass,
} from "@/lib/fixed-asset";
import { nid } from "@/lib/ids";
import { supplierBillLabel } from "@/lib/supplier-bill";
import { supplierLabelsByPurchaseId } from "@/lib/server/supplier-labels";
import { money, moneyDecimals, moneyHalfUnit } from "@/lib/money";
import { inferAccountType, isManualJournal, postJournalEntry, reversePostedJournal, LIVE_VOUCHER_SQL, ensureLiveVoucherColumns, LIVE_REPORT_ERROR } from "@/lib/journal";
import { presentStatement, resolvePlacement, groupFitsType, groupLabel } from "@/lib/report-class";
import { requireActiveStaff, requireModule, requireTick, writeAudit } from "@/lib/staff";
import { isPdcHoldingAccount } from "@/lib/pdc-accounts";
import { requireHiSec } from "@/lib/server/hi-sec";
import { capturePdcFromManualJournal, completePdcTransition, lockPdcTransition } from "@/lib/server/pdc";
import { getSettings, sameDate, sameMoney, sameText, withDocSave, allocateJvNo } from "./helpers";
import { assertOpenJobs, jobAccess } from "./jobs";

async function accountCodeOnJournal(sql: Awaited<ReturnType<typeof appSql>>, code: string): Promise<boolean> {
  const rows = await sql.query<{ n: number }>("select count(*)::int as n from voucher_lines where account_code = $1", [code]);
  return asNum(rows[0]?.n) > 0;
}

async function referencedAccountCodes(sql: Awaited<ReturnType<typeof appSql>>, like: string): Promise<string[]> {
  const rows = await sql.query<{ code: string }>("select distinct account_code as code from voucher_lines where account_code like $1", [like]);
  return rows.map((row) => asStr(row.code)).filter(Boolean);
}
import { paidAtOnceLine, partyStatementAmounts, periodStatement, statementDetail, type PartySide, type PartyStmtLine } from "@/lib/party-statement";
import { isImmediatePay } from "@/lib/vat";
import { finishSubAccounts, type RawPartySums } from "@/lib/ledger-sub-accounts";
import { clampLedgerPage, ledgerHideMode, ledgerSigned, walkLedger, LEDGER_PAGE_SIZE } from "@/lib/ledger-page";
import type { Sql } from "@/lib/db";

export const listAccounts = createServerFn({ method: "GET", name: "ledger.listAccounts" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string }) => ({ q: String(d?.q ?? "") }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "accounts", "view");
    await ensureLiveVoucherColumns(sql);
    await ensureFixedAssetColumns(sql);
    const q = data.q.trim();
    // Fix 701: total the live journal lines per account code first, then join the totals to the chart. Joining every line to its
    // account and grouping afterwards took 2.3 s on books with 230,000 lines; this takes about 0.45 s. Same totals and line counts.
    const liveJoin = `left join (
            select l.account_code, sum(l.debit) as debit, sum(l.credit) as credit, count(l.id)::int as line_count
            from voucher_lines l
            join vouchers v on v.id = l.voucher_id
            where ${LIVE_VOUCHER_SQL}
            group by l.account_code
          ) vl on vl.account_code = a.code`;
    let rows: Record<string, unknown>[];
    try {
      rows = q
        ? await sql.query<Record<string, unknown>>(
            `select a.*, coalesce(vl.debit,0) as debit, coalesce(vl.credit,0) as credit,
                    coalesce(vl.line_count,0)::int as line_count
             from accounts a
             ${liveJoin}
             where a.code ilike $1 or a.name ilike $1
             order by a.code`,
            [`%${q}%`],
          )
        : await sql.query<Record<string, unknown>>(
            `select a.*, coalesce(vl.debit,0) as debit, coalesce(vl.credit,0) as credit,
                    coalesce(vl.line_count,0)::int as line_count
             from accounts a
             ${liveJoin}
             order by a.code`,
          );
    } catch (err) {
      throw new Error(err instanceof Error && err.message.includes("live voucher") ? err.message : LIVE_REPORT_ERROR, { cause: err });
    }
    const mapped = rows.map((r) => {
      const type = asStr(r.type);
      const debit = asNum(r.debit);
      const credit = asNum(r.credit);
      const balance = type === "ASSET" || type === "EXPENSE" ? debit - credit : credit - debit;
      return {
        id: asStr(r.id),
        code: asStr(r.code),
        name: asStr(r.name),
        type,
        isSystem: asBool(r.is_system),
        isActive: asBool(r.is_active),
        debit,
        credit,
        balance,
        used: asNum(r.line_count) > 0,
        chequeTemplateId: r.cheque_template_id ? asStr(r.cheque_template_id) : "",
        reportGroup: r.report_group ? asStr(r.report_group) : "",
        description: r.description ? asStr(r.description) : "",
        accountKind: r.account_kind ? asStr(r.account_kind) : "",
        bankName: r.bank_name ? asStr(r.bank_name) : "",
        bankNo: r.bank_no ? asStr(r.bank_no) : "",
        bankIban: r.bank_iban ? asStr(r.bank_iban) : "",
        bankSwift: r.bank_swift ? asStr(r.bank_swift) : "",
        assetRef: r.asset_ref ? asStr(r.asset_ref) : "",
        faQty: r.fa_qty == null || r.fa_qty === "" ? 0 : asNum(r.fa_qty),
        faRate: r.fa_rate == null || r.fa_rate === "" ? 0 : asNum(r.fa_rate),
        faAsof: r.fa_asof ? asDate(r.fa_asof) : "",
        parentId: r.parent_id ? asStr(r.parent_id) : "",
        pnlGroup: r.pnl_group ? asStr(r.pnl_group) : "",
        contraAccountId: r.contra_account_id ? asStr(r.contra_account_id) : "",
        faResidual: r.fa_residual == null || r.fa_residual === "" ? 0 : asNum(r.fa_residual),
      };
    });
    const byId = new Map(mapped.map((row) => [row.id, row]));
    return mapped.map((row) => {
      const contra = row.contraAccountId ? byId.get(row.contraAccountId) : undefined;
      const contraBalance = contra ? contra.balance : 0;
      const accumulated = row.accountKind === "fixed-asset" ? money(-contraBalance) : 0;
      const nbv = row.accountKind === "fixed-asset" ? money(row.balance + contraBalance) : row.balance;
      const available = row.accountKind === "fixed-asset" ? money(Math.max(0, nbv - row.faResidual)) : 0;
      return { ...row, contraCode: contra?.code || "", contraBalance, accumulated, nbv, available };
    });
  });

/**
 * Fix 860: the cash, bank and PDC accounts for the "Cash / bank" box of invoices, bills, receipts and payments: code and name only,
 * no balance and no bank number, so every active user gets the list. (The box read the whole chart of accounts, which needs its own
 * right, so "Paid now" stayed grey for a Sales user.)
 */
export const listMoneyAccounts = createServerFn({ method: "GET", name: "ledger.listMoneyAccounts" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireActiveStaff(sql, context.userId);
    const rows = await sql.query<Record<string, unknown>>("select a.* from accounts a order by a.code");
    return rows
      .map((r) => ({
        code: asStr(r.code), name: asStr(r.name), type: asStr(r.type), isActive: asBool(r.is_active),
        accountKind: r.account_kind ? asStr(r.account_kind) : "", reportGroup: r.report_group ? asStr(r.report_group) : "",
      }))
      .filter((row) => row.isActive && (row.accountKind === "cash" || row.accountKind === "bank" || isPdcHoldingAccount(row)));
  });

/**
 * Fix 752: whose line is it. A tagged line belongs to its tag; the Accounts Receivable / Accounts Payable line of a
 * document journal (invoice, receipt, credit note, bill, payment, debit note) has no tag and belongs to the party of
 * its source document (same rule as the Party balance review, party-attribution.ts). Only used for the sub-accounts view.
 * All text here is fixed (table and column names from SOURCE_DOCS), never user input.
 */
function partyAttribution(code: string, on: boolean): { joins: string; pid: string } {
  const plain = { joins: "", pid: "l.party_id" };
  if (!on) return plain;
  const specs = SOURCE_DOCS.filter((d) => d.code === code);
  if (!specs.length) return plain;
  const joins = specs
    .map((d, i) => `left join ${d.table} sd${i} on l.party_id is null and v.source_id::text = sd${i}.id::text and v.source_type in (${d.sourceTypes.map((t) => `'${t}'`).join(", ")})`)
    .join("\n         ");
  return { joins, pid: `coalesce(l.party_id::text, ${specs.map((d, i) => `sd${i}.${d.field}::text`).join(", ")})` };
}

export const accountLedger = createServerFn({ method: "GET", name: "ledger.accountLedger" })
  .middleware([authMiddleware])
  .validator((d: { code: string; from?: string; to?: string; tbMode?: "ledger" | "financialYear"; closeView?: "post" | "pre"; operating?: boolean; page?: number; pageSize?: number; subAccounts?: boolean }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "accounts", "view");
    await ensureLiveVoucherColumns(sql);
    const acc = await sql.query<Record<string, unknown>>("select * from accounts where code = $1", [data.code]);
    if (!acc[0]) throw new Error("Account not found");
    const from = data.from || "2000-01-01";
    const to = data.to || new Date().toISOString().slice(0, 10);
    const fiscal=await yearConfig(sql);
    const fy=fiscal.confirmed&&fiscal.first_date&&to>=fiscal.first_date?fiscalPeriod(to,fiscal):null;
    if(data.tbMode==="financialYear"&&(!fy||from<fy.start||from>to)) throw new Error("Choose dates in one configured financial year.");
    const closingPredicate="(coalesce(v.source_type,'') in ('YEAR_END_CLOSE','YEAR_END_REOPEN') or exists(select 1 from year_end_legacy y where y.journal_id=v.id and y.treatment='CLOSING'))";
    const live = `and ${LIVE_VOUCHER_SQL}`;
    const who = partyAttribution(data.code, Boolean(data.subAccounts));
    if (Math.floor(Number(data.page) || 0) > 0) {
      const paged = await loadAccountLedgerPage(sql, data, acc[0], from, to, fy, fiscal, closingPredicate, live, who);
      if (!data.subAccounts) return paged;
      const sub = await loadSubAccounts(sql, data, asStr(acc[0].type), from, to, fy, closingPredicate, live, { opening: paged.opening, debit: paged.periodDebit, credit: paged.periodCredit });
      return { ...paged, subAccounts: sub };
    }
    let openRows: Array<{ debit: number; credit: number }>;
    let lines: Record<string, unknown>[];
    try {
      openRows = await sql.query<{ debit: number; credit: number }>(
        `select coalesce(sum(l.debit),0)::float as debit, coalesce(sum(l.credit),0)::float as credit
         from voucher_lines l join vouchers v on v.id = l.voucher_id
         where l.account_code = $1 and v.voucher_date < $2 ${live}`,
        [data.code, from],
      );
      lines = await sql.query<Record<string, unknown>>(
        `select v.id, v.voucher_date, v.entry_no, v.narration, v.source_type, v.source_id, v.ref_no, v.jv_no, ${closingPredicate} as year_closing,
                l.debit, l.credit, l.narration as line_narration, ${who.pid} as party_id,
                cu.name as customer_name, su.name as supplier_name
         from voucher_lines l join vouchers v on v.id = l.voucher_id
         ${who.joins}
         left join customers cu on cu.id::text = ${who.pid}
         left join suppliers su on su.id::text = ${who.pid}
         where l.account_code = $1 and v.voucher_date >= $2 and v.voucher_date <= $3 ${live}
         order by v.voucher_date, v.created_at, v.entry_no, l.id`,
        [data.code, from, to],
      );
    } catch {
      try {
        openRows = await sql.query<{ debit: number; credit: number }>(
          `select coalesce(sum(l.debit),0)::float as debit, coalesce(sum(l.credit),0)::float as credit
           from voucher_lines l join vouchers v on v.id = l.voucher_id
           where l.account_code = $1 and v.voucher_date < $2 ${live}`,
          [data.code, from],
        );
        lines = await sql.query<Record<string, unknown>>(
          `select v.id, v.voucher_date, v.entry_no, v.narration, v.source_type, v.source_id, v.ref_no, ${closingPredicate} as year_closing,
                  l.debit, l.credit, l.narration as line_narration
           from voucher_lines l join vouchers v on v.id = l.voucher_id
           where l.account_code = $1 and v.voucher_date >= $2 and v.voucher_date <= $3 ${live}
           order by v.voucher_date, v.created_at, v.entry_no, l.id`,
          [data.code, from, to],
        );
      } catch {
        throw new Error(LIVE_REPORT_ERROR);
      }
    }
    const type = asStr(acc[0].type);
    let excludedOpening=0;
    if(data.closeView==="pre"&&fy) {
      const omitted=await sql.query<{net:number}>(`select coalesce(sum(l.debit-l.credit),0)::float as net from vouchers v join voucher_lines l on l.voucher_id=v.id where l.account_code=$1 and v.voucher_date>=$2 and v.voucher_date<$3 and ${LIVE_VOUCHER_SQL} and ${closingPredicate}`,[data.code,fy.start,from]);
      excludedOpening=Number(omitted[0].net);
      lines=lines.filter(l=>!(l.year_closing&&asStr(l.voucher_date).slice(0,10)>=fy.start));
    }
    let adjustment=0;
    if(data.tbMode==="financialYear"&&fy) {
      const prior=await sql.query<{code:string;name:string;type:string;debit:number;credit:number}>(`select a.code,a.name,a.type,sum(l.debit)::float as debit,sum(l.credit)::float as credit from vouchers v join voucher_lines l on l.voucher_id=v.id join accounts a on a.code=l.account_code where v.voucher_date<$1 and ${LIVE_VOUCHER_SQL} and a.type in ('REVENUE','EXPENSE') group by a.code,a.name,a.type`,[fy.start]);
      if(prior.length&&!(await sql.query("select code from accounts where code=$1 and type='EQUITY'",[fiscal.equity_code])).length) throw new Error('Retained-earnings mapping is required.');
      adjustment=carryForwardBridge(prior,fiscal.equity_code).find(r=>r.code===data.code)?.adjustment||0;
    }
    if(data.operating) lines=lines.filter(l=>!l.year_closing);
    const openDebit = data.operating ? 0 : asNum(openRows[0]?.debit) - excludedOpening + adjustment;
    const openCredit = data.operating ? 0 : asNum(openRows[0]?.credit);
    const opening = type === "ASSET" || type === "EXPENSE" ? openDebit - openCredit : openCredit - openDebit;
    let run = opening;
    const mapped = lines.map((r) => {
      const debit = asNum(r.debit);
      const credit = asNum(r.credit);
      run += type === "ASSET" || type === "EXPENSE" ? debit - credit : credit - debit;
      return {
        date: asStr(r.voucher_date).slice(0, 10),
        no: asStr(r.jv_no || r.ref_no || r.source_id || r.entry_no),
        source: asStr(r.source_type) === "vyb migration" ? "Journal" : r.source_type ? asStr(r.source_type) : "",
        sourceId: r.source_id ? asStr(r.source_id) : "",
        voucherId: r.id ? asStr(r.id) : "",
        sourceNo: r.ref_no ? asStr(r.ref_no) : asStr(r.source_id || ""),
        narration: asStr(r.line_narration || r.narration || ""),
        partyId: r.party_id ? asStr(r.party_id) : "",
        partySide: r.customer_name ? "customer" : r.supplier_name ? "supplier" : "",
        partyName: r.customer_name ? asStr(r.customer_name) : r.supplier_name ? asStr(r.supplier_name) : "",
        debit,
        credit,
        balance: money(run),
      };
    });
    const purchaseIds = mapped.filter((line) => line.source === "Purchase" && line.sourceId).map((line) => line.sourceId);
    const purchaseLabels = await supplierLabelsByPurchaseId(sql, purchaseIds);
    const linesOut = mapped.map((line) => {
      const label = line.source === "Purchase" ? purchaseLabels.get(line.sourceId) : "";
      if (!label) return line;
      return { ...line, sourceNo: label, no: line.no === line.sourceNo ? label : line.no };
    });
    const whole = {
      from,
      to,
      account: { code: asStr(acc[0].code), name: asStr(acc[0].name), type },
      opening: money(opening),
      openingRaw: opening,
      provisionalAdjustment: money(adjustment),
      accountingBasis: data.operating ? "Operating period movements — closing entries excluded, opening zero" : `${data.tbMode === "financialYear" ? "Financial-Year · report-only prior-year opening bridge" : "Actual ledger"} · ${data.closeView === "pre" ? "Pre-close" : "Post-close"}`,
      closing: money(run),
      lines: linesOut,
    };
    if (!data.subAccounts) return whole;
    const periodDebit = linesOut.reduce((n, l) => n + l.debit, 0);
    const periodCredit = linesOut.reduce((n, l) => n + l.credit, 0);
    const sub = await loadSubAccounts(sql, data, type, from, to, fy, closingPredicate, live, { opening: whole.opening, debit: periodDebit, credit: periodCredit });
    return { ...whole, subAccounts: sub };
  });

/**
 * Fix 752: the customers / vendors (party tags) behind a ledger account. The per-party sums use the same
 * date, live-voucher and closing-entry rules as the ledger; the rows plus a "No sub-account" row add up to the account.
 */
async function loadSubAccounts(
  sql: Sql,
  data: { code: string; tbMode?: "ledger" | "financialYear"; closeView?: "post" | "pre"; operating?: boolean },
  type: string,
  from: string,
  to: string,
  fy: { start: string } | null,
  closingPredicate: string,
  live: string,
  account: { opening: number; debit: number; credit: number },
) {
  const hide = ledgerHideMode({ operating: data.operating, preClose: data.closeView === "pre" && Boolean(fy) });
  const hidePeriod = hide === "operating" ? ` and not ${closingPredicate}` : hide === "pre" ? ` and not (${closingPredicate} and v.voucher_date >= $4)` : "";
  const hideOpen = hide === "pre" ? ` and not (${closingPredicate} and v.voucher_date >= $4)` : "";
  const who = partyAttribution(data.code, true);
  const params: unknown[] = hide === "pre" ? [data.code, from, to, fy!.start] : [data.code, from, to];
  const openCond = data.operating ? "false" : `v.voucher_date < $2${hideOpen}`;
  let rows: Array<Record<string, unknown>>;
  try {
    rows = await sql.query<Record<string, unknown>>(
      `select ${who.pid} as party_id, cu.name as customer_name, su.name as supplier_name,
              coalesce(sum(case when ${openCond} then l.debit end),0)::float as open_debit,
              coalesce(sum(case when ${openCond} then l.credit end),0)::float as open_credit,
              coalesce(sum(case when v.voucher_date >= $2 and v.voucher_date <= $3${hidePeriod} then l.debit end),0)::float as debit,
              coalesce(sum(case when v.voucher_date >= $2 and v.voucher_date <= $3${hidePeriod} then l.credit end),0)::float as credit
       from voucher_lines l join vouchers v on v.id = l.voucher_id
       ${who.joins}
       left join customers cu on cu.id::text = ${who.pid}
       left join suppliers su on su.id::text = ${who.pid}
       where l.account_code = $1 and ${who.pid} is not null and v.voucher_date <= $3 ${live}
       group by ${who.pid}, cu.name, su.name`,
      params,
    );
  } catch {
    throw new Error(LIVE_REPORT_ERROR);
  }
  const parties: RawPartySums[] = rows.map((r) => ({
    partyId: asStr(r.party_id),
    side: r.customer_name ? "customer" : "supplier",
    name: r.customer_name ? asStr(r.customer_name) : r.supplier_name ? asStr(r.supplier_name) : "",
    openDebit: asNum(r.open_debit),
    openCredit: asNum(r.open_credit),
    debit: asNum(r.debit),
    credit: asNum(r.credit),
  }));
  return finishSubAccounts(type, parties, account);
}

async function loadAccountLedgerPage(
  sql: Sql,
  data: { code: string; from?: string; to?: string; tbMode?: "ledger" | "financialYear"; closeView?: "post" | "pre"; operating?: boolean; page?: number; pageSize?: number; subAccounts?: boolean },
  account: Record<string, unknown>,
  from: string,
  to: string,
  fy: { start: string } | null,
  fiscal: { equity_code: string },
  closingPredicate: string,
  live: string,
  who: { joins: string; pid: string } = { joins: "", pid: "l.party_id" },
) {
  const type = asStr(account.type);
  let openRows: Array<{ debit: number; credit: number }>;
  try {
    openRows = await sql.query<{ debit: number; credit: number }>(
      `select coalesce(sum(l.debit),0)::float as debit, coalesce(sum(l.credit),0)::float as credit
       from voucher_lines l join vouchers v on v.id = l.voucher_id
       where l.account_code = $1 and v.voucher_date < $2 ${live}`,
      [data.code, from],
    );
  } catch {
    throw new Error(LIVE_REPORT_ERROR);
  }
  let excludedOpening = 0;
  if (data.closeView === "pre" && fy) {
    const omitted = await sql.query<{ net: number }>(
      `select coalesce(sum(l.debit-l.credit),0)::float as net from vouchers v join voucher_lines l on l.voucher_id=v.id where l.account_code=$1 and v.voucher_date>=$2 and v.voucher_date<$3 and ${LIVE_VOUCHER_SQL} and ${closingPredicate}`,
      [data.code, fy.start, from],
    );
    excludedOpening = Number(omitted[0]?.net) || 0;
  }
  let adjustment = 0;
  if (data.tbMode === "financialYear" && fy) {
    const prior = await sql.query<{ code: string; name: string; type: string; debit: number; credit: number }>(
      `select a.code,a.name,a.type,sum(l.debit)::float as debit,sum(l.credit)::float as credit from vouchers v join voucher_lines l on l.voucher_id=v.id join accounts a on a.code=l.account_code where v.voucher_date<$1 and ${LIVE_VOUCHER_SQL} and a.type in ('REVENUE','EXPENSE') group by a.code,a.name,a.type`,
      [fy.start],
    );
    if (prior.length && !(await sql.query("select code from accounts where code=$1 and type='EQUITY'", [fiscal.equity_code])).length) throw new Error("Retained-earnings mapping is required.");
    adjustment = carryForwardBridge(prior, fiscal.equity_code).find((row) => row.code === data.code)?.adjustment || 0;
  }
  const openDebit = data.operating ? 0 : asNum(openRows[0]?.debit) - excludedOpening + adjustment;
  const openCredit = data.operating ? 0 : asNum(openRows[0]?.credit);
  const openingRaw = type === "ASSET" || type === "EXPENSE" ? openDebit - openCredit : openCredit - openDebit;
  const hide = ledgerHideMode({ operating: data.operating, preClose: data.closeView === "pre" && Boolean(fy) });
  const hideSql = hide === "operating"
    ? ` and not ${closingPredicate}`
    : hide === "pre"
      ? ` and not (${closingPredicate} and v.voucher_date >= $4)`
      : "";
  const where = `l.account_code = $1 and v.voucher_date >= $2 and v.voucher_date <= $3 ${live}${hideSql}`;
  const filterParams = hide === "pre" ? [data.code, from, to, fy!.start] : [data.code, from, to];
  const totals = (await sql.query<{ n: number; debit: number; credit: number }>(
    `select count(*)::int as n, coalesce(sum(l.debit),0)::float as debit, coalesce(sum(l.credit),0)::float as credit
     from voucher_lines l join vouchers v on v.id = l.voucher_id where ${where}`,
    filterParams,
  ).catch(() => {
    throw new Error(LIVE_REPORT_ERROR);
  }))[0];
  const count = asNum(totals?.n);
  const pageSize = Math.min(LEDGER_PAGE_SIZE, Math.max(1, Math.floor(Number(data.pageSize) || LEDGER_PAGE_SIZE)));
  const clamped = clampLedgerPage(count, Number(data.page) || 1, pageSize);
  const limitAt = filterParams.length + 1;
  const listParams = [...filterParams, pageSize, clamped.offset];
  const order = "order by v.voucher_date, v.created_at, v.entry_no, l.id";
  const rich = `select v.id, v.voucher_date, v.entry_no, v.narration, v.source_type, v.source_id, v.ref_no, v.jv_no,
              l.debit, l.credit, l.narration as line_narration, ${who.pid} as party_id,
              cu.name as customer_name, su.name as supplier_name
       from voucher_lines l join vouchers v on v.id = l.voucher_id
       ${who.joins}
       left join customers cu on cu.id::text = ${who.pid}
       left join suppliers su on su.id::text = ${who.pid}
       where ${where} ${order} limit $${limitAt} offset $${limitAt + 1}`;
  const plain = `select v.id, v.voucher_date, v.entry_no, v.narration, v.source_type, v.source_id, v.ref_no,
              l.debit, l.credit, l.narration as line_narration
       from voucher_lines l join vouchers v on v.id = l.voucher_id
       where ${where} ${order} limit $${limitAt} offset $${limitAt + 1}`;
  let rows: Record<string, unknown>[];
  try {
    rows = await sql.query<Record<string, unknown>>(rich, listParams);
  } catch {
    try {
      rows = await sql.query<Record<string, unknown>>(plain, listParams);
    } catch {
      throw new Error(LIVE_REPORT_ERROR);
    }
  }
  let prefixDebit = 0;
  let prefixCredit = 0;
  if (clamped.offset > 0) {
    try {
      const prior = await sql.query<{ debit: number; credit: number }>(
        `select coalesce(sum(debit),0)::float as debit, coalesce(sum(credit),0)::float as credit from (
           select l.debit, l.credit from voucher_lines l join vouchers v on v.id = l.voucher_id
           where ${where} ${order} limit $${limitAt}
         ) earlier`,
        [...filterParams, clamped.offset],
      );
      prefixDebit = asNum(prior[0]?.debit);
      prefixCredit = asNum(prior[0]?.credit);
    } catch {
      throw new Error(LIVE_REPORT_ERROR);
    }
  }
  const walked = walkLedger(type, openingRaw + ledgerSigned(type, prefixDebit, prefixCredit), rows.map((row) => ({
    id: row.id,
    voucher_date: row.voucher_date,
    entry_no: row.entry_no,
    narration: row.narration,
    source_type: row.source_type,
    source_id: row.source_id,
    ref_no: row.ref_no,
    jv_no: row.jv_no,
    line_narration: row.line_narration,
    party_id: row.party_id,
    customer_name: row.customer_name,
    supplier_name: row.supplier_name,
    debit: asNum(row.debit),
    credit: asNum(row.credit),
  })));
  const mapped = walked.lines.map((row) => ({
    date: asStr(row.voucher_date).slice(0, 10),
    no: asStr(row.jv_no || row.ref_no || row.source_id || row.entry_no),
    source: asStr(row.source_type) === "vyb migration" ? "Journal" : row.source_type ? asStr(row.source_type) : "",
    sourceId: row.source_id ? asStr(row.source_id) : "",
    voucherId: row.id ? asStr(row.id) : "",
    sourceNo: row.ref_no ? asStr(row.ref_no) : asStr(row.source_id || ""),
    narration: asStr(row.line_narration || row.narration || ""),
    partyId: row.party_id ? asStr(row.party_id) : "",
    partySide: row.customer_name ? "customer" : row.supplier_name ? "supplier" : "",
    partyName: row.customer_name ? asStr(row.customer_name) : row.supplier_name ? asStr(row.supplier_name) : "",
    debit: row.debit,
    credit: row.credit,
    balance: row.balance,
  }));
  const purchaseIds = mapped.filter((line) => line.source === "Purchase" && line.sourceId).map((line) => line.sourceId);
  const purchaseLabels = await supplierLabelsByPurchaseId(sql, purchaseIds);
  const linesOut = mapped.map((line) => {
    const label = line.source === "Purchase" ? purchaseLabels.get(line.sourceId) : "";
    if (!label) return line;
    return { ...line, sourceNo: label, no: line.no === line.sourceNo ? label : line.no };
  });
  const periodDebit = asNum(totals?.debit);
  const periodCredit = asNum(totals?.credit);
  return {
    from,
    to,
    account: { code: asStr(account.code), name: asStr(account.name), type },
    opening: money(openingRaw),
    pageOpening: money(openingRaw + ledgerSigned(type, prefixDebit, prefixCredit)),
    provisionalAdjustment: money(adjustment),
    accountingBasis: data.operating ? "Operating period movements — closing entries excluded, opening zero" : `${data.tbMode === "financialYear" ? "Financial-Year · report-only prior-year opening bridge" : "Actual ledger"} · ${data.closeView === "pre" ? "Pre-close" : "Post-close"}`,
    closing: money(openingRaw + ledgerSigned(type, periodDebit, periodCredit)),
    lines: linesOut,
    page: clamped.page,
    pageSize,
    count,
    pages: clamped.pages,
    periodDebit: money(periodDebit),
    periodCredit: money(periodCredit),
  };
}

async function stampAutoJv(sql: Sql, voucherId: string) {
  if (!voucherId) return "";
  try {
    const jvNo = await allocateJvNo(sql);
    await sql.query("update vouchers set jv_no = $1 where id = $2", [jvNo, voucherId]);
    return jvNo;
  } catch {
    return "";
  }
}

async function storeReportGroup(sql: Sql, code: string, type: string, chosen?: string) {
  const allowed = new Set(leafGroups().map((row) => row.id));
  const group = chosen && allowed.has(chosen) ? chosen : "";
  if (!group) {
    await sql.query(
      "update accounts set report_group = $1 where code = $2 and coalesce(report_group, '') = ''",
      [reportGroupFor(code, type), code],
    ).catch(() => undefined);
    return;
  }
  await sql.query("update accounts set report_group = $1 where code = $2", [group, code]).catch(() => undefined);
}

export const saveAccount = createServerFn({ method: "POST", name: "ledger.saveAccount" })
  .middleware([authMiddleware])
  .validator((d: {
    id?: string;
    code: string;
    name: string;
    type: string;
    chequeTemplateId?: string;
    reportGroup?: string;
    clearPnlGroup?: boolean;
    accountKind?: string;
    bankName?: string;
    bankNo?: string;
    bankIban?: string;
    bankSwift?: string;
  }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "accounts", data.id ? "edit" : "add");
    const code = data.code.trim();
    const name = data.name.trim();
    if (!code || !name) throw new Error("Code and name required");
    const kind = String(data.accountKind || "").trim();
    const forcedType = typeForKind(kind);
    const type = forcedType || data.type || inferAccountType(code);
    if (kind && forcedType && type !== forcedType) throw new Error("That account class does not match the account type.");
    const bank = [data.bankName || "", data.bankNo || "", data.bankIban || "", data.bankSwift || ""].map((value) => String(value || "").trim().slice(0, 80));
    const chosenGroup = String(data.reportGroup || "").trim();
    let savedCode = code;
    let savedType = type;
    if (data.id) {
      const current = await sql.query<{ code: string; type: string }>("select code, type from accounts where id = $1", [data.id]);
      if (!current[0]) throw new Error("Account not found");
      const used = await sql.query<{ n: number }>(
        "select count(*)::int as n from voucher_lines where account_code = $1",
        [current[0].code],
      );
      const locked = asNum(used[0]?.n) > 0;
      if (locked && kind && forcedType && forcedType !== current[0].type) {
        throw new Error("A posted account cannot move between asset and liability.");
      }
      if (locked) {
        await sql.query(`update accounts set name=$1, updated_at=now() where id=$2`, [name, data.id]);
      } else {
        const clash = await sql.query<{ id: string }>(
          "select id from accounts where code = $1 and id <> $2",
          [code, data.id],
        );
        if (clash[0]) throw new Error("Account code already exists");
        if (code !== current[0].code && await accountCodeOnJournal(sql, code)) {
          throw new Error("That code is still used on a journal. It cannot be given to a new account.");
        }
        if (kind && kind !== "heading" && kind !== "accum-dep") {
          const taken = await sql.query<{ code: string }>("select code from accounts where id <> $1", [data.id]);
          if (!accountCodeAllowed(kind, code, taken.map((row) => row.code))) {
            throw new Error("That code is outside the free range for this account class.");
          }
        }
        await sql.query(
          `update accounts set code=$1, name=$2, type=$3, updated_at=now() where id=$4`,
          [code, name, locked ? current[0].type : type, data.id],
        );
      }
      if (kind) await sql.query("update accounts set account_kind = $1 where id = $2", [kind, data.id]).catch(() => undefined);
      await sql.query(
        "update accounts set bank_name = $1, bank_no = $2, bank_iban = $3, bank_swift = $4 where id = $5",
        [...bank, data.id],
      ).catch(() => undefined);
      if ("chequeTemplateId" in data) {
        await sql.query("update accounts set cheque_template_id = $1 where id = $2", [
          data.chequeTemplateId || null,
          data.id,
        ]).catch(() => undefined);
      }
      const savedCodeLocked = locked ? current[0].code : code;
      const savedTypeLocked = locked ? current[0].type : type;
      savedCode = savedCodeLocked;
      savedType = savedTypeLocked;
      if (chosenGroup && !groupFitsType(chosenGroup, savedTypeLocked)) {
        const head = groupLabel(chosenGroup) || chosenGroup;
        throw new Error(`${head} is not a ${savedTypeLocked.toLowerCase()} head. Choose a group that matches this account type.`);
      }
      await storeReportGroup(sql, savedCodeLocked, savedTypeLocked, data.reportGroup || reportGroupForKind(kind));
      if (data.clearPnlGroup) {
        await sql.query("update accounts set pnl_group = '' where code = $1", [savedCodeLocked]).catch(() => undefined);
      }
    } else {
      const existing = await sql.query<{ id: string }>("select id from accounts where code = $1", [code]);
      if (existing[0]) throw new Error("Account code already exists");
      if (await accountCodeOnJournal(sql, code)) {
        throw new Error("That code is still used on a journal. It cannot be given to a new account.");
      }
      if (kind && kind !== "heading") {
        const taken = await sql.query<{ code: string }>("select code from accounts");
        if (!accountCodeAllowed(kind, code, taken.map((row) => row.code))) {
          throw new Error("That code is outside the free range for this account class.");
        }
      }
      if (chosenGroup && !groupFitsType(chosenGroup, type)) {
        const head = groupLabel(chosenGroup) || chosenGroup;
        throw new Error(`${head} is not a ${type.toLowerCase()} head. Choose a group that matches this account type.`);
      }
      await sql.query(
        `insert into accounts (id, code, name, type, is_system, is_active, account_kind, bank_name, bank_no, bank_iban, bank_swift)
         values ($1,$2,$3,$4,false,true,$5,$6,$7,$8,$9)`,
        [nid(), code, name, type, kind, ...bank],
      );
      if ("chequeTemplateId" in data) {
        await sql.query("update accounts set cheque_template_id = $1 where code = $2", [
          data.chequeTemplateId || null,
          code,
        ]).catch(() => undefined);
      }
      await storeReportGroup(sql, code, type, data.reportGroup || reportGroupForKind(kind));
    }
    const kept = data.clearPnlGroup
      ? ""
      : (await sql.query<{ pnl_group: string | null }>("select pnl_group from accounts where code = $1", [savedCode]).catch(() => []))[0]?.pnl_group || "";
    const place = resolvePlacement({
      code: savedCode,
      type: savedType,
      reportGroup: chosenGroup || reportGroupFor(savedCode, savedType),
      pnlGroup: kept,
      retainOverride: !data.clearPnlGroup && Boolean(kept),
    });
    await writeAudit(sql, staff, { action: data.id ? "UPDATE_ACCOUNT" : "CREATE_ACCOUNT", entityType: "Account", entityNo: savedCode, newData: { reportGroup: place.groupId, section: place.section } });
    return { ok: true, code: savedCode, reportGroup: place.groupId, section: place.section, label: place.label };
  });

export const saveFixedAsset = createServerFn({ method: "POST", name: "ledger.saveFixedAsset" })
  .middleware([authMiddleware])
  .validator((d: {
    id?: string;
    code: string;
    name: string;
    assetRef?: string;
    qty?: number;
    rate?: number;
    asOf?: string;
    parentId?: string;
    manualCode?: boolean;
    residual?: number;
  }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "accounts", data.id ? "edit" : "add");
    const name = String(data.name || "").trim();
    const code = String(data.code || "").trim();
    const assetRef = String(data.assetRef || "").trim().slice(0, 40);
    const residual = assertResidual(data.residual ?? 0);
    if (!name) throw new Error("Name is required.");
    const requestedParent = String(data.parentId || "").trim();
    const manualCode = data.manualCode === true;
    const pair = assertOpeningPair(data.qty, data.rate);
    const asOf = String(data.asOf || "").slice(0, 10);
    if (pair.amount > moneyHalfUnit() && !isIsoDate(asOf)) throw new Error("Choose the opening date.");
    await ensureFixedAssetColumns(sql);
    const parents = await sql.query<{ id: string; code: string; account_kind: string | null; is_active: boolean | null; parent_id: string | null }>(
      "select id, code, account_kind, is_active, parent_id from accounts",
    );
    const parentOf = new Map(parents.map((row) => [asStr(row.id), row.parent_id ? asStr(row.parent_id) : ""]));
    function parentRow(parentId: string) {
      const row = parents.find((item) => item.id === parentId);
      if (!row) return null;
      return {
        id: row.id,
        code: asStr(row.code),
        kind: String(row.account_kind || ""),
        active: row.is_active !== false,
        parentId: row.parent_id ? asStr(row.parent_id) : "",
      };
    }
    let id = String(data.id || "").trim();
      if (id) {
        const current = await sql.query<{ code: string; account_kind: string | null; fa_qty: number | null; fa_rate: number | null; fa_asof: string | null; parent_id: string | null }>(
          "select code, account_kind, fa_qty, fa_rate, fa_asof, parent_id from accounts where id = $1",
          [id],
        );
        if (!current[0]) throw new Error("Account not found");
        if (String(current[0].account_kind || "") !== "fixed-asset") throw new Error("Only a fixed asset can store an opening balance here.");
        const used = await sql.query<{ n: number }>("select count(*)::int as n from voucher_lines where account_code = $1", [current[0].code]);
        const children = await sql.query<{ n: number }>("select count(*)::int as n from accounts where parent_id = $1", [id]);
        const locked = asNum(used[0]?.n) > 0;
        const rollup = isRollupParent(current[0].code, asNum(children[0]?.n));
        if (rollup && pair.amount > moneyHalfUnit() && !(locked && Math.abs(asNum(current[0].fa_qty) * money(current[0].fa_rate) - pair.amount) < 0.02)) {
          throw new Error("Enter the opening on the individual asset, not on the parent. The parent keeps its own legacy balance.");
        }
        const storedQty = asNum(current[0].fa_qty);
        const storedRate = money(current[0].fa_rate);
        const storedDate = current[0].fa_asof ? asDate(current[0].fa_asof) : "";
        const sameOpening = Math.abs(storedQty - pair.qty) < 0.0001 && Math.abs(storedRate - pair.rate) < 0.009 && storedDate === (pair.amount > moneyHalfUnit() ? asOf : storedDate);
        if (locked && !sameOpening) {
          throw new Error("The opening journal is already on the ledger. It was not changed.");
        }
        const currentParent = current[0].parent_id ? asStr(current[0].parent_id) : "";
        if (requestedParent && requestedParent !== currentParent) {
          if (locked && currentParent) throw new Error("This asset already has a parent and ledger entries. It was not moved.");
          const chosen = parentRow(requestedParent);
          const reason = parentRejection(chosen, id);
          if (reason) throw new Error(reason);
          if (chosen && parentCycle(id, chosen.id, parentOf)) throw new Error("That parent would create a loop.");
          await sql.query("update accounts set parent_id = $1 where id = $2", [requestedParent, id]);
        }
        await sql.query("update accounts set name = $1, asset_ref = $2, fa_residual = $3, updated_at = now() where id = $4", [name, assetRef, residual, id]);
        if (!locked && !isCategoryParentCode(current[0].code)) {
          if (code && code !== current[0].code) {
            const taken = parents.map((row) => row.code).filter((value) => value !== current[0].code);
            const parentCode = parentRow(requestedParent || currentParent)?.code || "";
            const allowed = parentCode
              ? childCodeAllowed(parentCode, code, taken)
              : accountCodeAllowed("fixed-asset", code, taken);
            if (!allowed) throw new Error("That code is not free for this asset.");
            await sql.query("update accounts set code = $1 where id = $2", [code, id]);
          }
          if (!rollup) {
            await sql.query(
              "update accounts set fa_qty = $1, fa_rate = $2, fa_asof = $3 where id = $4",
              [pair.qty, pair.rate, asOf || null, id],
            );
          }
        }
        const savedCode = locked || isCategoryParentCode(current[0].code) ? current[0].code : (code || current[0].code);
        let posted = { posted: false as boolean, amount: pair.amount, entryNo: 0, voucherId: "", jvNo: "" };
        if (!locked && !rollup && pair.amount > moneyHalfUnit()) {
          const journal = await postFixedAssetOpening(sql, {
            accountId: id,
            code: savedCode,
            name,
            date: asOf,
            qty: pair.qty,
            rate: pair.rate,
            createdBy: staff.user_id,
          });
          posted = { ...journal, jvNo: journal.voucherId ? await stampAutoJv(sql, journal.voucherId) : "" };
        }
        await writeAudit(sql, staff, { action: "UPDATE_ACCOUNT", entityType: "Fixed asset", entityId: id, entityNo: savedCode, amount: posted.amount });
        return { ok: true, posted: posted.posted, amount: posted.amount, entryNo: posted.entryNo, jvNo: posted.jvNo };
      }
      const chosen = parentRow(requestedParent);
      const reason = parentRejection(chosen);
      if (reason) throw new Error(reason);
      const journalCodes = await referencedAccountCodes(sql, `${chosen!.code}-%`);
      const takenCodes = [...parents.map((row) => asStr(row.code)), ...journalCodes];
      const childCode = manualCode ? code : nextChildCode(chosen!.code, takenCodes);
      if (!childCode || !childCodeAllowed(chosen!.code, childCode, takenCodes)) {
        throw new Error(manualCode ? "That code is not free under the selected parent." : "No child code is free under the selected parent.");
      }
      if (parents.some((row) => asStr(row.code) === childCode)) throw new Error("That asset code was just used. Choose the parent again.");
      id = nid();
      await sql.query(
        `insert into accounts (id, code, name, type, is_system, is_active, account_kind, report_group, asset_ref, fa_qty, fa_rate, fa_asof, parent_id)
         values ($1,$2,$3,'ASSET',false,true,'fixed-asset','asset.fixed',$4,$5,$6,$7,$8)`,
        [id, childCode, name, assetRef, pair.qty, pair.rate, asOf || null, chosen!.id],
      );
      await sql.query("update accounts set fa_residual = $1 where id = $2", [residual, id]);
      try {
        const journal = await postFixedAssetOpening(sql, {
          accountId: id,
          code: childCode,
          name,
          date: asOf,
          qty: pair.qty,
          rate: pair.rate,
          createdBy: staff.user_id,
        });
        const jvNo = journal.voucherId ? await stampAutoJv(sql, journal.voucherId) : "";
        await writeAudit(sql, staff, { action: "CREATE_ACCOUNT", entityType: "Fixed asset", entityId: id, entityNo: childCode, amount: journal.amount });
        return { ok: true, posted: journal.posted, amount: journal.amount, entryNo: journal.entryNo, jvNo, code: childCode };
      } catch (err) {
        await sql.query("delete from accounts where id = $1 and not exists (select 1 from voucher_lines where account_code = $2)", [id, childCode]).catch(() => undefined);
        throw err;
      }
  });

export const depreciateFixedAsset = createServerFn({ method: "POST", name: "ledger.depreciateFixedAsset" })
  .middleware([authMiddleware])
  .validator((d: { id: string; date: string; amount: number; requestId?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "accounts", "edit");
    const id = String(data.id || "").trim();
    if (!id) throw new Error("Choose a fixed asset.");
    const rows = await sql.query<{ id: string; code: string; name: string; account_kind: string | null }>(
      "select id, code, name, account_kind from accounts where id = $1",
      [id],
    );
    const asset = rows[0];
    if (!asset) throw new Error("Account not found");
    if (String(asset.account_kind || "") !== "fixed-asset") throw new Error("Depreciation is only for a fixed asset.");
    const children = await sql.query<{ n: number }>("select count(*)::int as n from accounts where parent_id = $1", [asset.id]);
    if (isRollupParent(asset.code, asNum(children[0]?.n))) {
      throw new Error("Depreciate the individual asset. The parent account is a roll-up and was not depreciated.");
    }
    const posted = await postFixedAssetDepreciation(sql, {
      accountId: asset.id,
      code: asset.code,
      name: asset.name,
      date: String(data.date || "").slice(0, 10),
      amount: data.amount,
      createdBy: staff.user_id,
      requestId: String(data.requestId || "").trim(),
    });
    const jvNo = posted.repeated ? "" : await stampAutoJv(sql, posted.voucherId);
    if (!posted.repeated) {
      await writeAudit(sql, staff, {
        action: "DEPRECIATE_ASSET",
        entityType: "Fixed asset",
        entityId: asset.id,
        entityNo: asset.code,
        amount: posted.amount,
        notes: jvNo || String(posted.entryNo),
      });
    }
    return { ...posted, jvNo };
  });

export const previewAssetReclass = createServerFn({ method: "GET", name: "ledger.previewAssetReclass" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "accounts", "view");
    const preview = await previewDirectDepreciationReclass(sql);
    return {
      eligible: preview.rows.filter((row) => row.status === "eligible").length,
      already: preview.rows.filter((row) => row.status === "already").length,
      unresolved: preview.unresolved,
      rows: preview.rows.slice(0, 40),
    };
  });

export const deleteAccount = createServerFn({ method: "POST", name: "ledger.deleteAccount" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    await requireModule(sql, context.userId, "accounts", "delete");
    const row = await sql.query<{ is_system: boolean; code: string }>("select is_system, code from accounts where id = $1", [data.id]);
    if (!row[0]) throw new Error("Not found");
    const used = await sql.query<{ n: number }>("select count(*)::int as n from voucher_lines where account_code = $1", [row[0].code]);
    if (asNum(used[0]?.n) > 0) throw new Error("Account is locked by journal activity");
    await sql.query("delete from accounts where id = $1", [data.id]);
    return { ok: true };
  });

export const listJournals = createServerFn({ method: "GET", name: "ledger.listJournals" })
  .middleware([authMiddleware])
  .validator((d?: { sortBy?: string; sortDir?: string; q?: string; from?: string; to?: string; kind?: string; accountCode?: string; offset?: number; limit?: number }) => ({
    sortBy: String(d?.sortBy ?? ""),
    sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const,
    q: String(d?.q ?? "").trim().slice(0, 80),
    from: /^\d{4}-\d{2}-\d{2}$/.test(String(d?.from || "")) ? String(d?.from) : "",
    to: /^\d{4}-\d{2}-\d{2}$/.test(String(d?.to || "")) ? String(d?.to) : "",
    kind: d?.kind === "manual" || d?.kind === "auto" || d?.kind === "tax" ? d.kind : "all" as const,
    accountCode: String(d?.accountCode || "").trim().slice(0, 60),
    offset: Number.isFinite(d?.offset) ? Math.max(0, Math.min(1000000, Math.floor(d!.offset!))) : 0,
    limit: Number.isFinite(d?.limit) ? Math.max(1, Math.min(201, Math.floor(d!.limit!))) : 200,
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const actor = await requireModule(sql, context.userId, "journals", "view");
    await ensureLiveVoucherColumns(sql);
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      doc: { sql: "v.entry_no", kind: "number" },
      jv: { sql: "v.jv_no", kind: "doc" },
      date: { sql: "v.voucher_date", kind: "date" },
      type: { sql: "v.voucher_type", kind: "text" },
      ref: { sql: "v.ref_no", kind: "text" },
      narration: { sql: "v.narration", kind: "text" },
      user: { sql: "v.created_by", kind: "text" },
      debit: { sql: "sum(l.debit)", kind: "number" },
      credit: { sql: "sum(l.credit)", kind: "number" },
    }, "v.voucher_date desc nulls last, v.entry_no desc nulls last, v.id");
    const params: unknown[] = [];
    const where: string[] = [];
    if (data.from) {
      params.push(data.from);
      where.push(`v.voucher_date::date >= $${params.length}::date`);
    }
    if (data.to) {
      params.push(data.to);
      where.push(`v.voucher_date::date <= $${params.length}::date`);
    }
    if (data.kind !== "all") {
      const tax = await taxJournalFilter(sql, `$${params.length + 1}`);
      params.push(tax.name);
      if (data.kind === "tax") where.push(tax.condition);
      else {
        where.push(`not ${tax.condition}`);
        where.push(data.kind === "manual" ? `(coalesce(v.source_type, '') in ('', 'Manual'))` : `(coalesce(v.source_type, '') not in ('', 'Manual'))`);
      }
    }
    if (data.accountCode) {
      params.push(data.accountCode);
      where.push(`exists(select 1 from voucher_lines fl where fl.voucher_id=v.id and fl.account_code=$${params.length})`);
    }
    const whereSql = where.length ? ` and ${where.join(" and ")}` : "";
    const haystack = `concat_ws(' ', v.entry_no::text, v.voucher_date::text, to_char(v.voucher_date::date, 'DD/MM/YYYY'), v.voucher_type, v.source_type, v.ref_no, v.narration, to_jsonb(v)->>'jv_no', to_jsonb(v)->>'created_by', coalesce(sum(l.debit),0)::text, coalesce(sum(l.credit),0)::text, string_agg(concat_ws(' ', l.account_code, l.account_name, to_jsonb(l)->>'party_name', l.narration), ' '))`;
    const terms = data.q.split(/\s+/).filter(Boolean).slice(0, 10);
    const clauses = terms.map(term => {
      const normalized = /^[-+]?\d[\d,]*\.\d+$/.test(term) ? term.replaceAll(",", "") : term;
      params.push(`%${normalized.replace(/[\\%_]/g, "\\$&")}%`);
      return `${haystack} ilike $${params.length}`;
    });
    const having = clauses.length ? ` having (${clauses.join(" and ")})` : "";
    const havingPlain = having;
    let rows: Record<string, unknown>[];
    try {
      rows = await sql.query<Record<string, unknown>>(
        `select v.id, v.entry_no, v.voucher_date, v.voucher_type, v.ref_no, v.narration, v.source_type, v.source_id,
                v.jv_no, v.created_by, v.created_at,
                coalesce(v.reversed_by, '') as reversed_by, coalesce(v.reversal_of, '') as reversal_of,
                coalesce(sum(l.debit),0) as debit, coalesce(sum(l.credit),0) as credit
         from vouchers v left join voucher_lines l on l.voucher_id = v.id
         where ${LIVE_VOUCHER_SQL}${whereSql}
         group by v.id${having} order by ${order} limit ${data.limit} offset ${data.offset}`,
        params,
      );
    } catch {
      try {
        rows = await sql.query<Record<string, unknown>>(
          `select v.id, v.entry_no, v.voucher_date, v.voucher_type, v.ref_no, v.narration, v.source_type, v.source_id,
                  coalesce(sum(l.debit),0) as debit, coalesce(sum(l.credit),0) as credit
           from vouchers v left join voucher_lines l on l.voucher_id = v.id
           where ${LIVE_VOUCHER_SQL}${whereSql}
           group by v.id${havingPlain} order by ${order} limit ${data.limit} offset ${data.offset}`,
          params,
        );
      } catch {
        throw new Error(LIVE_REPORT_ERROR);
      }
    }
    const taxIds = await taxJournalIds(sql, rows.map(r => asStr(r.id)));
    const lockedEditAllowed = canEditLockedTransactions(actor.role, await getSettings(sql));
    const power = powerJournalAllowed(actor.role);
    const taxAllowed = canManageAdminJournals(actor.role, await getSettings(sql), moduleInLicence("adminJournalEdit"));
    const adminAllowed = actor.role !== "ADMIN" || taxAllowed;
    const listed = rows.map((r) => {
      const reversed = Boolean(asStr(r.reversed_by));
      const isReversal = Boolean(asStr(r.reversal_of)) || asStr(r.voucher_type) === "REVERSAL";
      return {
        id: asStr(r.id),
        entryNo: asNum(r.entry_no),
        jvNo: r.jv_no ? asStr(r.jv_no) : "",
        date: asStr(r.voucher_date).slice(0, 10),
        type: asStr(r.voucher_type),
        refNo: r.ref_no ? asStr(r.ref_no) : "",
        narration: r.narration ? asStr(r.narration) : "",
        sourceType: r.source_type ? asStr(r.source_type) : "",
        createdBy: r.created_by ? asStr(r.created_by) : "",
        createdAt: r.created_at ? asStr(r.created_at) : "",
        taxManaged: taxIds.has(asStr(r.id)),
        locked: taxIds.has(asStr(r.id)) || !isManualJournal(r.source_type ? asStr(r.source_type) : ""),
        editable: !asStr(r.ref_no).startsWith(PETTY_RANGE_REF) && adminAllowed && !reversed && !isReversal && (power || (taxIds.has(asStr(r.id)) ? taxAllowed : isManualJournal(asStr(r.source_type)) || (lockedEditAllowed && (importedJournalSource(r.source_type) || Boolean(sourceEditTarget(r.source_type, r.source_id)))))),
        deletable: adminAllowed && !reversed && !isReversal && (power || (taxIds.has(asStr(r.id)) ? taxAllowed : (isManualJournal(r.source_type ? asStr(r.source_type) : "") || (lockedEditAllowed && importedJournalSource(r.source_type))))),
        debit: asNum(r.debit),
        credit: asNum(r.credit),
        live: !reversed && !isReversal,
        reversed,
        isReversal,
      };
    });
    const purchaseRefs = [...new Set(listed.filter((row) => row.sourceType === "Purchase" && row.refNo).map((row) => row.refNo))];
    if (!purchaseRefs.length) return listed;
    const ph = purchaseRefs.map((_, i) => `$${i + 1}`).join(",");
    const bills = await sql.query<Record<string, unknown>>(
      `select purchase_no, supplier_inv_no from purchases where purchase_no in (${ph})`,
      purchaseRefs,
    ).catch(() => []);
    const purchaseLabels = new Map(bills.map((bill) => [asStr(bill.purchase_no), supplierBillLabel(bill.supplier_inv_no)]));
    return listed.map((row) => {
      const label = row.sourceType === "Purchase" ? purchaseLabels.get(row.refNo) : "";
      return label ? { ...row, refNo: label } : row;
    });
  });

export const getJournal = createServerFn({ method: "GET", name: "ledger.getJournal" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const actor = await requireModule(sql, context.userId, "journals", "view");
    const v = await sql.query<Record<string, unknown>>("select * from vouchers where id = $1", [data.id]);
    if (!v[0]) throw new Error("Not found");
    const lines = await sql.query<Record<string, unknown>>(
      "select * from voucher_lines where voucher_id = $1 order by debit desc, credit desc",
      [data.id],
    );
    const settings = await getSettings(sql);
    let refNo = v[0].ref_no ? asStr(v[0].ref_no) : "";
    const sourceType = v[0].source_type ? asStr(v[0].source_type) : "";
    if (sourceType === "Purchase" && refNo) {
      const bills = await sql.query<Record<string, unknown>>(
        "select supplier_inv_no from purchases where purchase_no = $1 limit 1",
        [refNo],
      ).catch(() => []);
      if (bills[0]) refNo = supplierBillLabel(bills[0].supplier_inv_no);
    }
    const taxManaged = (await taxJournalIds(sql,[data.id])).has(data.id);
    const lockedEditAllowed = canEditLockedTransactions(actor.role, settings);
    const historical = journalIsHistory(v[0]);
    const taxAllowed = canManageAdminJournals(actor.role, settings, moduleInLicence("adminJournalEdit"));
    const adminAllowed = actor.role !== "ADMIN" || taxAllowed;
    const sourceEditPath = !historical && lockedEditAllowed && !taxManaged ? sourceEditTarget(sourceType, v[0].source_id) : "";
    return {
      taxManaged,
      id: asStr(v[0].id),
      entryNo: asNum(v[0].entry_no),
      jvNo: v[0].jv_no ? asStr(v[0].jv_no) : "",
      date: asStr(v[0].voucher_date).slice(0, 10),
      type: asStr(v[0].voucher_type),
      refNo,
      narration: v[0].narration ? asStr(v[0].narration) : "",
      sourceType,
      createdBy: v[0].created_by ? asStr(v[0].created_by) : "",
      createdAt: v[0].created_at ? asStr(v[0].created_at) : "",
      currency: settings.currency || "AED",
      locked: historical || taxManaged || !isManualJournal(sourceType),
      editable: !asStr(v[0].ref_no).startsWith(PETTY_RANGE_REF) && adminAllowed && !historical && (powerJournalAllowed(actor.role) || (taxManaged ? taxAllowed : isManualJournal(sourceType) || (lockedEditAllowed && (importedJournalSource(sourceType) || Boolean(sourceEditPath))))),
      deletable: adminAllowed && !historical && (powerJournalAllowed(actor.role) || (taxManaged ? taxAllowed : (isManualJournal(sourceType) || (lockedEditAllowed && importedJournalSource(sourceType))))),
      power: powerJournalAllowed(actor.role),
      sourceEditPath,
      debit: money(lines.reduce((s, r) => s + asNum(r.debit), 0)),
      credit: money(lines.reduce((s, r) => s + asNum(r.credit), 0)),
      lines: lines.map((r) => ({
        id: asStr(r.id),
        code: asStr(r.account_code),
        name: asStr(r.account_name),
        debit: asNum(r.debit),
        credit: asNum(r.credit),
        narration: r.narration ? asStr(r.narration) : "",
        partyType: r.party_type ? asStr(r.party_type) : "",
        partyId: r.party_id ? asStr(r.party_id) : "",
        partyName: r.party_name ? asStr(r.party_name) : "",
        chequeNo: r.cheque_no ? asStr(r.cheque_no) : "",
        chequeDate: r.cheque_date ? asStr(r.cheque_date).slice(0, 10) : "",
        jobId: r.job_id ? asStr(r.job_id) : "",
      })),
    };
  });

export const saveJournal = createServerFn({ method: "POST", name: "ledger.saveJournal" })
  .middleware([authMiddleware])
  .validator((d: {
    id?: string;
    date: string;
    refNo?: string;
    narration?: string;
    lines: Array<{
      code: string;
      debit: number;
      credit: number;
      narration?: string;
      partyType?: string;
      partyId?: string;
      partyName?: string;
      chequeNo?: string;
      chequeDate?: string;
      jobId?: string;
    }>;
    pdc?: { kind: "receivable" | "payable"; id: string; status: string };
    behalf?: BehalfInput;
  }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const editId = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "journals", editId ? "edit" : "add");
    const journalSettings = await getSettings(sql);
    if (editId && staff.role === "ADMIN" && !canManageAdminJournals(staff.role, journalSettings, moduleInLicence("adminJournalEdit"))) throw new Error("Journal editing is not enabled for Admin. Ask Developer to enable journal editing and deletion.");
    // The Developer changes a journal on behalf of a real user: that user is the only name the books show (audit says "on behalf of").
    const behalf = editId || data.behalf?.userId ? await resolveBehalf(sql, staff, data.behalf) : null;
    const actor = behalf?.actor || staff;
    if (editId && (await taxJournalIds(sql,[editId])).has(editId)) {
      if (!canManageAdminJournals(staff.role, journalSettings, moduleInLicence("adminJournalEdit"))) throw new Error("Tax journal editing is not enabled for this user.");
      const corrected = await correctTaxJournal(sql,staff,{...data,id:editId});
      if ("id" in corrected) return corrected;
      throw new Error("VAT journal was not replaced.");
    }
    for (const line of data.lines || []) {
      if ((line.debit || 0) < -0.004 || (line.credit || 0) < -0.004) {
        throw new Error("Debit and credit cannot be negative");
      }
      if ((line.debit || 0) > 0.004 && (line.credit || 0) > 0.004) {
        throw new Error("A line cannot have both debit and credit");
      }
    }
    const lines = (data.lines || []).filter((l) => (l.debit || 0) > 0.004 || (l.credit || 0) > 0.004);
    if (lines.length < 2) throw new Error("At least two lines required");
    const dr = money(lines.reduce((s, l) => s + (l.debit || 0), 0));
    const cr = money(lines.reduce((s, l) => s + (l.credit || 0), 0));
    if (Math.abs(money(dr - cr)) >= moneyHalfUnit()) throw new Error(`Journal not balanced (Dr ${dr.toFixed(moneyDecimals())} / Cr ${cr.toFixed(moneyDecimals())}). Debit must equal credit.`);
    const posted = await withDocSave(
      editId ? `journal:${editId}` : `journal-new:${data.date}:${dr}:${cr}:${String(data.refNo || "")}`,
      () => withTx(sql, async () => {
      const reference = String(data.refNo || "").trim();
      const pettyMonth = /^PETTY-(\d{4}-\d{2})$/.exec(reference);
      if (pettyMonth) await guardMonthlyJournal(sql, context.userId, pettyMonth[1], data.date, lines);
      let pettyEntries: string[] = [];
      if (reference.startsWith(PETTY_RANGE_REF)) {
        requireLicenceScreen("expenseEntry", "Expense Entry");
        requireTick(staff, "pettyCash", "Petty cash permission required.");
        if (editId || data.pdc || reference !== data.refNo) throw new Error("Open a new journal from the petty cash date-range review.");
        await ensureLiveVoucherColumns(sql);
        pettyEntries = await guardPettyRangeJournal(sql, context.userId, reference, data.date, lines);
      }
      if (data.pdc) {
        if (editId) throw new Error("A cheque transition cannot replace an existing journal.");
        const transition = await lockPdcTransition(sql, context.userId, data.pdc);
        if (transition.journalId) {
          await completePdcTransition(sql, context.userId, { ...data.pdc, jvId: transition.journalId });
          const done = (await sql.query<Record<string, unknown>>("select id, entry_no, jv_no from vouchers where id = $1", [transition.journalId]))[0];
          return { id: asStr(done.id), entryNo: asNum(done.entry_no), jvNo: asStr(done.jv_no) };
        }
      }
      let jvNo: string;
      let chainId = "";
      let oldSnapshot: unknown = null;
      let previousJobIds: string[] = [];
      let replacementSource = "Manual";
      // Fix 315 (audit): a journal dated in a filed VAT / GST period asks the Hi-Sec PIN like the documents do
      // (an edited journal is checked after the "locked journal" refusal below).
      if (!editId) await guardFiledPeriod(sql, context.userId, staff, { dates: [data.date], saved: { table: "vouchers", column: "voucher_date", id: editId }, pin: (data as { filedPeriodPin?: unknown }).filedPeriodPin, what: "journal" });
      if (editId) {
        const existing = await sql.query<Record<string, unknown>>("select * from vouchers where id = $1", [editId]);
        if (!existing[0]) throw new Error("Journal not found");
        await protectPettyJournal(sql,editId,asStr(existing[0].ref_no),true);
        const source = asStr(existing[0].source_type);
        if (journalIsHistory(existing[0])) throw new Error("Journal history cannot be edited. Open the current transaction.");
        if (!isManualJournal(source)) {
          if (!powerJournalAllowed(staff.role) && (!importedJournalSource(source) || !canEditLockedTransactions(staff.role, await getSettings(sql)))) throw new Error("This journal is locked. Edit the original transaction from its own screen.");
          replacementSource = source;
        }
        await guardFiledPeriod(sql, context.userId, staff, { dates: [data.date], saved: { table: "vouchers", column: "voucher_date", id: editId }, pin: (data as { filedPeriodPin?: unknown }).filedPeriodPin, what: "journal" });
        let oldLines: Record<string, unknown>[];
        try {
          oldLines = await sql.query<Record<string, unknown>>(
            "select account_code, debit, credit, party_id, narration, cheque_no, cheque_date, job_id from voucher_lines where voucher_id = $1 order by id",
            [editId],
          );
        } catch {
          oldLines = await sql.query<Record<string, unknown>>(
            "select account_code, debit, credit, party_id, narration from voucher_lines where voucher_id = $1 order by id",
            [editId],
          );
        }
        jvNo = existing[0].jv_no ? asStr(existing[0].jv_no) : importedJournalSource(source) ? asStr(existing[0].ref_no) || String(asNum(existing[0].entry_no)) : "";
        chainId = existing[0].source_id ? asStr(existing[0].source_id) : editId;
        oldSnapshot = {
          jvNo,
          date: asStr(existing[0].voucher_date).slice(0, 10),
          refNo: existing[0].ref_no ? asStr(existing[0].ref_no) : "",
          narration: existing[0].narration ? asStr(existing[0].narration) : "",
          lines: oldLines.map((row) => ({
            code: asStr(row.account_code),
            debit: asNum(row.debit),
            credit: asNum(row.credit),
            narration: row.narration ? asStr(row.narration) : "",
          })),
        };
        if (!existing[0].source_id) {
          try {
            await sql.query("update vouchers set source_id = $1 where id = $2", [chainId, editId]);
          } catch {
            /* older books */
          }
        }
        const noAccountingChange =
          sameDate(existing[0].voucher_date, data.date) &&
          sameText(existing[0].ref_no, data.refNo) &&
          sameText(existing[0].narration, data.narration) &&
          oldLines.length === lines.length &&
          oldLines.every((row, i) => {
            const next = lines[i];
            return (
              sameText(row.account_code, next.code) &&
              sameMoney(row.debit, next.debit) &&
              sameMoney(row.credit, next.credit) &&
              sameText(row.party_id, next.partyId) &&
              sameText(row.narration, next.narration) &&
              sameText(row.cheque_no, next.chequeNo) &&
              sameDate(row.cheque_date, next.chequeDate) &&
              sameText(row.job_id, next.jobId)
            );
          });
        if (noAccountingChange) {
          return { id: editId, entryNo: asNum(existing[0].entry_no), jvNo };
        }
        if (!jvNo) {
          jvNo = await allocateJvNo(sql);
          try {
            await sql.query("update vouchers set jv_no = $1 where id = $2", [jvNo, editId]);
          } catch {
            /* older books */
          }
        }
        previousJobIds = oldLines.map((row) => (row.job_id ? asStr(row.job_id) : ""));
        await assertJournalYearOpen(sql, existing[0].voucher_date);
        await assertJournalYearOpen(sql, data.date);
        await reversePostedJournal(sql, editId);
      } else {
        jvNo = await allocateJvNo(sql);
      }
      const access = await jobAccess(sql);
      if (!access.active) {
        lines.forEach((line, i) => {
          line.jobId = editId ? previousJobIds[i] || "" : "";
        });
      } else {
        const prev = new Set(previousJobIds.filter(Boolean));
        const fresh = lines.map((line) => String(line.jobId || "")).filter((id) => id && !prev.has(id));
        if (fresh.length) await assertOpenJobs(sql, fresh);
      }
      const v = await postJournalEntry(sql, {
        date: data.date,
        voucherType: "JOURNAL",
        refNo: data.refNo,
        narration: data.narration,
        sourceType: replacementSource,
        sourceId: chainId || undefined,
        createdBy: actor.name,
        lines: lines.map((l) => ({
          code: l.code,
          debit: l.debit,
          credit: l.credit,
          narration: l.narration,
          // A journal made by an invoice, bill, receipt or note keeps its AR / AP line untagged: the document holds the party balance (Fix 137).
          partyType: isDocumentSource(replacementSource) ? "" : l.partyType === "supplier" ? "supplier" : l.partyType === "customer" ? "customer" : "",
          partyId: isDocumentSource(replacementSource) ? "" : l.partyId,
          partyName: isDocumentSource(replacementSource) ? "" : l.partyName,
          chequeNo: l.chequeNo,
          chequeDate: l.chequeDate,
          jobId: l.jobId || null,
        })),
      });
      try {
        await sql.query("update vouchers set jv_no = $1 where id = $2", [jvNo, v.id]);
      } catch {
        /* older books without jv_no */
      }
      try {
        await sql.query("update vouchers set source_id = coalesce(nullif(source_id, ''), $1) where id = $1", [v.id]);
      } catch {
        /* older books */
      }
      if (chainId && chainId !== v.id) {
        try {
          await sql.query("update vouchers set source_id = $1 where id = $2", [chainId, v.id]);
        } catch {
          /* ignore */
        }
      }
      if (pettyEntries.length) {
        await sql.query("update petty_cash_entries set post_id=$1, updated_at=now() where id=any($2::text[]) and post_id is null", [v.id, pettyEntries]);
      }
      if (data.pdc) {
        await completePdcTransition(sql, context.userId, { ...data.pdc, jvId: v.id });
      } else {
        await capturePdcFromManualJournal(sql, {
          voucherId: v.id,
          previousVoucherId: editId || undefined,
          date: data.date,
          jvNo,
          narration: data.narration,
          createdBy: actor.name,
          lines,
        });
      }
      await writeAudit(sql, actor, {
        action: editId ? "UPDATE_JOURNAL" : "CREATE_JOURNAL",
        entityType: "Voucher",
        entityId: v?.id,
        entityNo: jvNo,
        amount: dr,
        notes: (editId ? `Edited ${jvNo}${replacementSource === "Manual" ? "" : `. ${replacementSource} journal replaced; the source document was not changed.`}` : `Created ${jvNo}`) + behalfNote(behalf),
        oldData: oldSnapshot,
        newData: {
          jvNo,
          date: data.date,
          refNo: data.refNo || "",
          narration: data.narration || "",
          lines: lines.map((l) => ({ code: l.code, debit: l.debit, credit: l.credit, narration: l.narration || "" })),
        },
      });
      await recordDeveloperAction(sql, behalf, {
        action: editId ? "UPDATE_JOURNAL" : "CREATE_JOURNAL",
        entityType: "Voucher",
        entityId: v?.id,
        entityNo: jvNo,
        detail: { source: replacementSource, replaced: editId || null },
      });
      return { id: v.id, entryNo: v.entryNo, jvNo };
    }),
      editId ? { fingerprint: JSON.stringify(data) } : { replay: false },
    );
    if (!posted) throw new Error("Could not post journal");
    return { id: posted.id, entryNo: posted.entryNo, jvNo: posted.jvNo || "" };
  });

export const deleteJournal = createServerFn({ method: "POST", name: "ledger.deleteJournal" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string; behalf?: BehalfInput;pettyReason?:string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    const staff = await requireModule(sql, context.userId, "journals", "delete");
    const behalf = await resolveBehalf(sql, staff, data.behalf);
    const actor = behalf?.actor || staff;
    const power = powerJournalAllowed(staff.role);
    const journalSettings = await getSettings(sql);
    const taxManaged = (await taxJournalIds(sql, [data.id])).has(data.id);
    if (staff.role === "ADMIN" && !canManageAdminJournals(staff.role, journalSettings, moduleInLicence("adminJournalEdit"))) throw new Error("Journal deletion is not enabled for Admin. Ask Developer to enable journal editing and deletion.");
    if (taxManaged && !canManageAdminJournals(staff.role, journalSettings, moduleInLicence("adminJournalEdit"))) {
      throw new Error("Locked tax journals cannot be deleted by this user.");
    }
    if (taxManaged) {
      // A VAT return, payment or adjustment journal: its tax-return record is voided together with the journal (never left active).
      const exists = await sql.query<Record<string, unknown>>("select * from vouchers where id = $1", [data.id]);
      if (!exists[0]) throw new Error("Journal not found");
      if (journalIsHistory(exists[0])) throw new Error("Journal history cannot be deleted.");
      await correctTaxJournal(sql, { ...actor, role: staff.role }, { id: data.id, date: asStr(exists[0].voucher_date).slice(0, 10), lines: [] }, true, behalfNote(behalf));
      await recordDeveloperAction(sql, behalf, { action: "DELETE_JOURNAL", entityType: "Voucher", entityId: data.id, detail: { taxJournal: true } });
      return { ok: true };
    }
    await withTx(sql, async () => {
      const existing = await sql.query<Record<string, unknown>>("select * from vouchers where id = $1 for update", [data.id]);
      if (!existing[0]) throw new Error("Journal not found");
      if (journalIsHistory(existing[0])) throw new Error("Journal history cannot be deleted.");
      const reference = asStr(existing[0].ref_no);
      const pettyRange = reference.startsWith(PETTY_RANGE_REF);
      if (pettyRange || /^PETTY-\d{4}-\d{2}$/.test(reference)) {
        const reason=String(data.pettyReason||"").trim().slice(0,250);
        if (reason.length < 5) throw new Error(pettyRange
          ? "Give a reason for reversing this petty cash journal."
          : "Give a reason for reopening this petty cash month.");
        await writeAudit(sql,staff,{action:pettyRange?"PETTY_RANGE_REOPEN":"PETTY_MONTH_REOPEN",entityType:"PettyCashPost",entityId:data.id,notes:reference+" · "+reason});
      }
      await protectPettyJournal(sql,data.id,asStr(existing[0].ref_no),false);
      const sourceType = existing[0].source_type ? asStr(existing[0].source_type) : "";
      if (!isManualJournal(sourceType) && !power && !(importedJournalSource(sourceType) && canEditLockedTransactions(staff.role, await getSettings(sql)))) {
        throw new Error("This journal is locked by another transaction");
      }
      const oldLines = await sql.query<Record<string, unknown>>(
        "select account_code, account_name, debit, credit, narration from voucher_lines where voucher_id = $1 order by id",
        [data.id],
      );
      const jvNo = existing[0].jv_no ? asStr(existing[0].jv_no) : `JV-${asNum(existing[0].entry_no)}`;
      const origDate = asStr(existing[0].voucher_date).slice(0, 10);
      await assertJournalYearOpen(sql, existing[0].voucher_date);
      await reversePostedJournal(sql, data.id);
      if (pettyRange) {
        await sql.query("update petty_cash_entries set post_id=null, updated_at=now() where kind='PAID' and post_id=$1", [data.id]);
      }
      await writeAudit(sql, actor, {
        action: "DELETE_JOURNAL",
        entityType: "Voucher",
        entityId: data.id,
        entityNo: jvNo,
        amount: money(oldLines.reduce((s, r) => s + asNum(r.debit), 0)),
        notes: `Deleted ${jvNo} dated ${origDate}. Accounting reversed; JV number is not reused.${isManualJournal(sourceType) ? "" : ` ${sourceType} journal deleted; the source document was not changed.`}${behalfNote(behalf)}`,
        oldData: {
          jvNo,
          date: origDate,
          refNo: existing[0].ref_no ? asStr(existing[0].ref_no) : "",
          narration: existing[0].narration ? asStr(existing[0].narration) : "",
          createdBy: existing[0].created_by ? asStr(existing[0].created_by) : "",
          lines: oldLines.map((r) => ({
            code: asStr(r.account_code),
            name: asStr(r.account_name),
            debit: asNum(r.debit),
            credit: asNum(r.credit),
            narration: r.narration ? asStr(r.narration) : "",
          })),
        },
      });
      await recordDeveloperAction(sql, behalf, { action: "DELETE_JOURNAL", entityType: "Voucher", entityId: data.id, entityNo: jvNo, detail: { source: sourceType || "Manual" } });
    });
    return { ok: true };
  });

export const listBehalfUsers = createServerFn({ method: "GET", name: "ledger.listBehalfUsers" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "journals", "edit");
    if (!powerJournalAllowed(staff.role)) throw new Error("Only the Developer chooses a user to act for.");
    return behalfUsers(sql);
  });

export const listJournalParties = createServerFn({ method: "GET", name: "ledger.listJournalParties" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "journals", "view");
    const customers = await sql.query<{ id: string; customer_code: string; name: string }>(
      "select id, customer_code, name from customers where is_active = true order by name",
    );
    const suppliers = await sql.query<{ id: string; supplier_code: string; name: string }>(
      "select id, supplier_code, name from suppliers where is_active = true order by name",
    );
    return {
      customers: customers.map((c) => ({ id: c.id, code: c.customer_code, name: c.name })),
      suppliers: suppliers.map((s) => ({ id: s.id, code: s.supplier_code, name: s.name })),
    };
  });

async function companyHeader(sql: Sql) {
  const s = await getSettings(sql);
  return {
    company_name: s.company_name,
    company_name_ar: s.company_name_ar,
    address: s.address,
    phone: s.phone,
    email: s.email,
    vat_trn: s.vat_trn,
    software_name: s.software_name,
  };
}

const REPORT_PAGE_SIZE = 200;

function reportWindow(page: number | undefined, count: number) {
  if (page == null || !Number.isFinite(Number(page)) || Math.floor(Number(page)) < 1) return null;
  const pages = Math.max(1, Math.ceil(count / REPORT_PAGE_SIZE));
  const current = Math.min(pages, Math.floor(Number(page)));
  return { page: current, pages, offset: (current - 1) * REPORT_PAGE_SIZE, size: REPORT_PAGE_SIZE };
}

export const salesReport = createServerFn({ method: "GET", name: "ledger.salesReport" })
  .middleware([authMiddleware])
  .validator((d: { from: string; to: string; page?: number }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    const company = await companyHeader(sql);
    const invoiceSelect =
      // Fix 708: only the columns this report shows (was i.*, every invoice column including stored e-invoice XML and notes)
      `select i.id, i.invoice_no, i.invoice_date, i.customer_id, i.subtotal, i.vat_amount, i.total_amount, i.paid_amount, i.balance, i.status,
              c.customer_code, c.name as customer_name, c.trn as customer_trn
       from invoices i join customers c on c.id = i.customer_id
       where i.invoice_date between $1 and $2 and i.status <> 'CANCELLED'
       order by i.invoice_date, i.created_at, i.invoice_no`;
    const receiptSelect = `select r.id, r.receipt_no, r.receipt_date, r.amount, r.payment_method, c.name as customer_name from receipts r join customers c on c.id = r.customer_id
       where r.receipt_date between $1 and $2 order by r.receipt_date, r.created_at`;
    const paging = data.page != null && Number.isFinite(Number(data.page)) && Math.floor(Number(data.page)) >= 1;
    const sumRow = paging
      ? (await sql.query<{ n: number; taxable: number; vat: number; sales: number; paid: number; outstanding: number }>(
        `select count(*)::int as n, coalesce(sum(i.subtotal),0)::float as taxable, coalesce(sum(i.vat_amount),0)::float as vat,
                coalesce(sum(i.total_amount),0)::float as sales, coalesce(sum(i.paid_amount),0)::float as paid, coalesce(sum(i.balance),0)::float as outstanding
         from invoices i join customers c on c.id = i.customer_id
         where i.invoice_date between $1 and $2 and i.status <> 'CANCELLED'`,
        [data.from, data.to],
      ))[0]
      : null;
    const sheet = paging ? reportWindow(data.page, asNum(sumRow?.n)) : null;
    const invoices = await sql.query<Record<string, unknown>>(
      sheet ? `${invoiceSelect} limit $3 offset $4` : invoiceSelect,
      sheet ? [data.from, data.to, sheet.size, sheet.offset] : [data.from, data.to],
    );
    const receipts = sheet ? [] : await sql.query<Record<string, unknown>>(receiptSelect, [data.from, data.to]);
    const receiptTotal = sheet
      ? asNum((await sql.query<{ amount: number }>(
        "select coalesce(sum(r.amount),0)::float as amount from receipts r join customers c on c.id = r.customer_id where r.receipt_date between $1 and $2",
        [data.from, data.to],
      ))[0]?.amount)
      : receipts.reduce((sum, row) => sum + asNum(row.amount), 0);
    const list = invoices.map((r) => ({
      id: asStr(r.id),
      no: asStr(r.invoice_no),
      date: asStr(r.invoice_date).slice(0, 10),
      customerId: asStr(r.customer_id),
      customer: asStr(r.customer_name),
      code: asStr(r.customer_code),
      trn: r.customer_trn ? asStr(r.customer_trn) : "",
      subtotal: asNum(r.subtotal),
      vat: asNum(r.vat_amount),
      total: asNum(r.total_amount),
      paid: asNum(r.paid_amount),
      balance: asNum(r.balance),
      status: asStr(r.status),
    }));
    return {
      from: data.from,
      to: data.to,
      company,
      invoices: list,
      receipts: receipts.map((r) => ({
        id: asStr(r.id),
        no: asStr(r.receipt_no),
        date: asStr(r.receipt_date).slice(0, 10),
        customer: asStr(r.customer_name),
        amount: asNum(r.amount),
        method: asStr(r.payment_method),
      })),
      totals: {
        sales: sheet ? asNum(sumRow?.sales) : list.reduce((s, r) => s + r.total, 0),
        taxable: sheet ? asNum(sumRow?.taxable) : list.reduce((s, r) => s + r.subtotal, 0),
        vat: sheet ? asNum(sumRow?.vat) : list.reduce((s, r) => s + r.vat, 0),
        paid: sheet ? asNum(sumRow?.paid) : list.reduce((s, r) => s + r.paid, 0),
        outstanding: sheet ? asNum(sumRow?.outstanding) : list.reduce((s, r) => s + r.balance, 0),
        receipts: receiptTotal,
        count: sheet ? asNum(sumRow?.n) : list.length,
      },
      page: sheet?.page ?? 1,
      pages: sheet?.pages ?? 1,
      pageSize: sheet?.size ?? REPORT_PAGE_SIZE,
    };
  });

export type PurchaseBillType = "all" | "petty-cash" | "normal";

export const purchaseReport = createServerFn({ method: "GET", name: "ledger.purchaseReport" })
  .middleware([authMiddleware])
  .validator((d: { from: string; to: string; page?: number; billType?: PurchaseBillType }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    const company = await companyHeader(sql);
    const billType: PurchaseBillType = data.billType === "petty-cash" || data.billType === "normal" ? data.billType : "all";
    const pettyCashLink = "exists (select 1 from petty_cash_entries e where e.purchase_id = p.id and e.purchase_bill = true)";
    const billFilter = billType === "petty-cash" ? ` and ${pettyCashLink}` : billType === "normal" ? ` and not ${pettyCashLink}` : "";
    const billSelect =
      // Fix 708: only the columns this report shows (was p.*)
      `select p.id, p.supplier_inv_no, p.purchase_date, p.supplier_id, p.subtotal, p.vat_amount, p.total_amount, p.paid_amount, p.balance, p.status,
              s.supplier_code, s.name as supplier_name, s.trn as supplier_trn
       from purchases p join suppliers s on s.id = p.supplier_id
       where p.purchase_date between $1 and $2 and p.status <> 'CANCELLED'${billFilter}
       order by p.purchase_date, p.created_at, p.purchase_no`;
    const paymentSelect = `select vp.id, vp.payment_no, vp.payment_date, vp.amount, vp.payment_method, s.name as supplier_name from vendor_payments vp join suppliers s on s.id = vp.supplier_id
       where vp.payment_date between $1 and $2 order by vp.payment_date, vp.created_at`;
    const paging = data.page != null && Number.isFinite(Number(data.page)) && Math.floor(Number(data.page)) >= 1;
    const sumRow = paging
      ? (await sql.query<{ n: number; taxable: number; vat: number; purchases: number; paid: number; outstanding: number }>(
        `select count(*)::int as n, coalesce(sum(p.subtotal),0)::float as taxable, coalesce(sum(p.vat_amount),0)::float as vat,
                coalesce(sum(p.total_amount),0)::float as purchases, coalesce(sum(p.paid_amount),0)::float as paid, coalesce(sum(p.balance),0)::float as outstanding
         from purchases p join suppliers s on s.id = p.supplier_id
         where p.purchase_date between $1 and $2 and p.status <> 'CANCELLED'${billFilter}`,
        [data.from, data.to],
      ))[0]
      : null;
    const sheet = paging ? reportWindow(data.page, asNum(sumRow?.n)) : null;
    const bills = await sql.query<Record<string, unknown>>(
      sheet ? `${billSelect} limit $3 offset $4` : billSelect,
      sheet ? [data.from, data.to, sheet.size, sheet.offset] : [data.from, data.to],
    );
    const payments = sheet ? [] : await sql.query<Record<string, unknown>>(paymentSelect, [data.from, data.to]);
    const paymentTotal = sheet
      ? asNum((await sql.query<{ amount: number }>(
        "select coalesce(sum(vp.amount),0)::float as amount from vendor_payments vp join suppliers s on s.id = vp.supplier_id where vp.payment_date between $1 and $2",
        [data.from, data.to],
      ))[0]?.amount)
      : payments.reduce((sum, row) => sum + asNum(row.amount), 0);
    const list = bills.map((r) => ({
      id: asStr(r.id),
      no: supplierBillLabel(r.supplier_inv_no),
      date: asStr(r.purchase_date).slice(0, 10),
      supplierId: asStr(r.supplier_id),
      supplier: asStr(r.supplier_name),
      code: asStr(r.supplier_code),
      trn: r.supplier_trn ? asStr(r.supplier_trn) : "",
      supplierInv: supplierBillLabel(r.supplier_inv_no),
      subtotal: asNum(r.subtotal),
      vat: asNum(r.vat_amount),
      total: asNum(r.total_amount),
      paid: asNum(r.paid_amount),
      balance: asNum(r.balance),
      status: asStr(r.status),
    }));
    return {
      from: data.from,
      to: data.to,
      billType,
      company,
      bills: list,
      payments: payments.map((r) => ({
        id: asStr(r.id),
        no: asStr(r.payment_no),
        date: asStr(r.payment_date).slice(0, 10),
        supplier: asStr(r.supplier_name),
        amount: asNum(r.amount),
        method: asStr(r.payment_method),
      })),
      totals: {
        purchases: sheet ? asNum(sumRow?.purchases) : list.reduce((s, r) => s + r.total, 0),
        taxable: sheet ? asNum(sumRow?.taxable) : list.reduce((s, r) => s + r.subtotal, 0),
        vat: sheet ? asNum(sumRow?.vat) : list.reduce((s, r) => s + r.vat, 0),
        paid: sheet ? asNum(sumRow?.paid) : list.reduce((s, r) => s + r.paid, 0),
        outstanding: sheet ? asNum(sumRow?.outstanding) : list.reduce((s, r) => s + r.balance, 0),
        payments: paymentTotal,
        count: sheet ? asNum(sumRow?.n) : list.length,
      },
      page: sheet?.page ?? 1,
      pages: sheet?.pages ?? 1,
      pageSize: sheet?.size ?? REPORT_PAGE_SIZE,
    };
  });

type StmtLine = PartyStmtLine;

/** Invoices, receipts, bills and notes already have their own statement rows.
 * A party journal is added here, including a migration journal. Reversals and
 * replaced versions are excluded so an edit shows the current amount once.
 */
async function manualPartyLines(sql: Sql, partyId: string, side: PartySide): Promise<StmtLine[]> {
  await ensureLiveVoucherColumns(sql);
  const live = `select v.id, v.voucher_date as date,
      coalesce(nullif(btrim(v.jv_no), ''), nullif(btrim(v.ref_no), ''), v.entry_no::text) as no,
      coalesce(v.narration, '') as narration,
      coalesce(sum(l.debit),0) as debit, coalesce(sum(l.credit),0) as credit, min(v.created_at)::text as created
    from voucher_lines l
    join vouchers v on v.id = l.voucher_id
    where l.party_id = $1
      and (coalesce(btrim(v.source_type), '') = '' or v.source_type in ('Manual', 'vyb migration', 'QuickBooks'))
      and ${LIVE_VOUCHER_SQL}
    group by v.id, v.voucher_date, v.jv_no, v.ref_no, v.entry_no, v.narration`;
  const livePlain = `select v.id, v.voucher_date as date,
      coalesce(nullif(btrim(v.ref_no), ''), v.entry_no::text) as no,
      coalesce(v.narration, '') as narration,
      coalesce(sum(l.debit),0) as debit, coalesce(sum(l.credit),0) as credit, min(v.created_at)::text as created
    from voucher_lines l
    join vouchers v on v.id = l.voucher_id
    where l.party_id = $1
      and (coalesce(btrim(v.source_type), '') = '' or v.source_type in ('Manual', 'vyb migration', 'QuickBooks'))
      and ${LIVE_VOUCHER_SQL}
    group by v.id, v.voucher_date, v.ref_no, v.entry_no, v.narration`;
  let rows: Record<string, unknown>[];
  try {
    rows = await sql.query<Record<string, unknown>>(live, [partyId]);
  } catch {
    try {
      rows = await sql.query<Record<string, unknown>>(livePlain, [partyId]);
    } catch {
      throw new Error(LIVE_REPORT_ERROR);
    }
  }
  const out: StmtLine[] = [];
  for (const r of rows) {
    const amounts = partyStatementAmounts(side, asNum(r.debit), asNum(r.credit));
    if (!amounts) continue;
    const id = asStr(r.id);
    out.push({
      id,
      voucherId: id,
      source: "Manual",
      no: asStr(r.no) || "JV",
      date: asStr(r.date).slice(0, 10),
      debit: amounts.debit,
      credit: amounts.credit,
      kind: "Journal",
      created: asStr(r.created),
      detail: statementDetail(r.narration),
    });
  }
  return out;
}

export const statementReport = createServerFn({ method: "GET", name: "ledger.statementReport" })
  .middleware([authMiddleware])
  .validator((d: { customerId: string; from?: string; to?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    const company = await companyHeader(sql);
    const cust = await sql.query<Record<string, unknown>>("select * from customers where id = $1", [data.customerId]);
    if (!cust[0]) throw new Error("Customer not found");
    const invoices = await sql.query<Record<string, unknown>>(
      `select id, invoice_no as no, invoice_date as date, total_amount as debit, 0 as credit, 'Invoice' as kind, payment_method, created_at::text as created
       from invoices where customer_id = $1 and status <> 'CANCELLED'`,
      [data.customerId],
    );
    const receipts = await sql.query<Record<string, unknown>>(
      `select id, receipt_no as no, receipt_date as date, 0 as debit, amount + discount_amount as credit, 'Receipt' as kind, created_at::text as created
       from receipts where customer_id = $1`,
      [data.customerId],
    );
    const credits = await sql.query<Record<string, unknown>>(
      `select id, credit_note_no as no, credit_date as date, 0 as debit, amount as credit, 'Credit Note' as kind, created_at::text as created
       from credit_notes where customer_id = $1`,
      [data.customerId],
    );
    const raw: StmtLine[] = [...invoices, ...receipts, ...credits].map((r) => ({
      id: asStr(r.id),
      no: asStr(r.no),
      date: asStr(r.date).slice(0, 10),
      debit: asNum(r.debit),
      credit: asNum(r.credit),
      kind: asStr(r.kind),
      created: asStr(r.created),
    }));
    // Fix 228: a cash / bank / card sale was paid at once and never touched the customer balance.
    for (const r of invoices) {
      const paid = paidAtOnceLine({ id: r.id, no: r.no, date: r.date, total: r.debit, method: r.payment_method, created: r.created }, "Paid at sale", isImmediatePay);
      if (paid) raw.push(paid);
    }
    raw.push(...(await manualPartyLines(sql, data.customerId, "customer")));
    const { opening, closing, lines } = periodStatement(raw, data.from, data.to);
    return {
      from: data.from || "",
      to: data.to || "",
      company,
      party: "customer" as const,
      customer: {
        id: asStr(cust[0].id),
        code: asStr(cust[0].customer_code),
        name: asStr(cust[0].name),
        phone: cust[0].phone1 ? asStr(cust[0].phone1) : "",
        trn: cust[0].trn ? asStr(cust[0].trn) : "",
        address: cust[0].address ? asStr(cust[0].address) : "",
        balance: asNum(cust[0].balance),
      },
      opening,
      closing,
      lines,
    };
  });

export const supplierStatement = createServerFn({ method: "GET", name: "ledger.supplierStatement" })
  .middleware([authMiddleware])
  .validator((d: { supplierId: string; from?: string; to?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    const company = await companyHeader(sql);
    const sup = await sql.query<Record<string, unknown>>("select * from suppliers where id = $1", [data.supplierId]);
    if (!sup[0]) throw new Error("Supplier not found");
    const bills = await sql.query<Record<string, unknown>>(
      `select id,
              case when nullif(btrim(supplier_inv_no), '') is null then 'Not recorded' else btrim(supplier_inv_no) end as no,
              purchase_date as date, total_amount as debit, 0 as credit, 'Purchase' as kind, payment_method, created_at::text as created
       from purchases where supplier_id = $1 and status <> 'CANCELLED'`,
      [data.supplierId],
    );
    const pays = await sql.query<Record<string, unknown>>(
      `select id, payment_no as no, payment_date as date, 0 as debit, amount + discount_amount as credit, 'Payment' as kind, created_at::text as created
       from vendor_payments where supplier_id = $1`,
      [data.supplierId],
    );
    let notes: Record<string, unknown>[];
    try {
      notes = await sql.query<Record<string, unknown>>(
        `select id, debit_note_no as no, debit_date as date, 0 as debit, amount as credit, 'Debit Note' as kind, created_at::text as created
         from debit_notes where supplier_id = $1`,
        [data.supplierId],
      );
    } catch {
      notes = [];
    }
    const raw: StmtLine[] = [...bills, ...pays, ...notes].map((r) => ({
      id: asStr(r.id),
      no: asStr(r.no),
      date: asStr(r.date).slice(0, 10),
      debit: asNum(r.debit),
      credit: asNum(r.credit),
      kind: asStr(r.kind),
      created: asStr(r.created),
    }));
    // Fix 228: a cash / bank / card purchase was paid at once and never touched the vendor balance.
    for (const r of bills) {
      const paid = paidAtOnceLine({ id: r.id, no: r.no, date: r.date, total: r.debit, method: r.payment_method, created: r.created }, "Paid at purchase", isImmediatePay);
      if (paid) raw.push(paid);
    }
    raw.push(...(await manualPartyLines(sql, data.supplierId, "supplier")));
    const { opening, closing, lines } = periodStatement(raw, data.from, data.to);
    return {
      from: data.from || "",
      to: data.to || "",
      company,
      party: "supplier" as const,
      supplier: {
        id: asStr(sup[0].id),
        code: asStr(sup[0].supplier_code),
        name: asStr(sup[0].name),
        phone: sup[0].phone ? asStr(sup[0].phone) : "",
        trn: sup[0].trn ? asStr(sup[0].trn) : "",
        address: sup[0].address ? asStr(sup[0].address) : "",
        balance: asNum(sup[0].balance),
      },
      opening,
      closing,
      lines,
    };
  });

export const vatReport = createServerFn({ method: "GET", name: "ledger.vatReport" })
  .middleware([authMiddleware])
  .validator((d: { from: string; to: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    assertUaeBooks("The VAT report");
    const company = await companyHeader(sql);
    const sales = await sql.query<Record<string, unknown>>(
      `select i.id, i.invoice_no as no, i.invoice_date as date, i.subtotal, i.vat_amount, i.total_amount, i.status,
              coalesce(i.vat_kind,'STANDARD') as vat_kind,
              c.id as party_id, c.name as party, c.customer_code as code, c.trn
       from invoices i join customers c on c.id = i.customer_id
       where i.invoice_date between $1 and $2 and i.status <> 'CANCELLED'
       order by i.invoice_date, i.created_at, i.invoice_no`,
      [data.from, data.to],
    );
    const credits = await sql.query<Record<string, unknown>>(
      `select cn.id, cn.credit_note_no as no, cn.credit_date as date, cn.amount as total_amount, cn.vat_amount,
              (cn.amount - cn.vat_amount) as subtotal,
              c.id as party_id, c.name as party, c.customer_code as code, c.trn
       from credit_notes cn join customers c on c.id = cn.customer_id
       where cn.credit_date between $1 and $2
       order by cn.credit_date, cn.created_at, cn.credit_note_no`,
      [data.from, data.to],
    );
    const purchases = await sql.query<Record<string, unknown>>(
      `select p.id,
              case when nullif(btrim(p.supplier_inv_no), '') is null then 'Not recorded' else btrim(p.supplier_inv_no) end as no,
              p.purchase_date as date, p.subtotal, p.vat_amount, p.total_amount,
              coalesce(p.vat_kind,'STANDARD') as vat_kind,
              s.id as party_id, s.name as party, s.supplier_code as code, s.trn, p.supplier_inv_no
       from purchases p join suppliers s on s.id = p.supplier_id
       where p.purchase_date between $1 and $2 and p.status <> 'CANCELLED'
       order by p.purchase_date, p.created_at, p.purchase_no`,
      [data.from, data.to],
    );
    let debitNotes: Record<string, unknown>[];
    try {
      debitNotes = await sql.query<Record<string, unknown>>(
        `select dn.id, dn.debit_note_no as no, dn.debit_date as date, dn.amount as total_amount, dn.vat_amount,
                s.id as party_id, (dn.amount - dn.vat_amount) as subtotal, s.name as party, s.supplier_code as code, s.trn
         from debit_notes dn join suppliers s on s.id = dn.supplier_id
         where dn.debit_date between $1 and $2
         order by dn.debit_date, dn.created_at, dn.debit_note_no`,
        [data.from, data.to],
      );
    } catch {
      debitNotes = [];
    }
    const mapDoc = (r: Record<string, unknown>, kind: string) => ({
      kind,
      id: asStr(r.id),
      no: asStr(r.no),
      date: asStr(r.date).slice(0, 10),
      partyId: asStr(r.party_id),
      party: asStr(r.party),
      code: asStr(r.code),
      trn: r.trn ? asStr(r.trn) : "",
      ref: r.supplier_inv_no ? asStr(r.supplier_inv_no) : "",
      vatKind: asStr(r.vat_kind || "STANDARD"),
      taxable: asNum(r.subtotal),
      vat: asNum(r.vat_amount),
      total: asNum(r.total_amount),
    });
    const salesList = sales.map((r) => mapDoc(r, "Invoice"));
    const cnList = credits.map((r) => mapDoc(r, "Credit Note"));
    const purList = purchases.map((r) => mapDoc(r, "Purchase"));
    const dnList = debitNotes.map((r) => mapDoc(r, "Debit Note"));
    const stdSales = salesList.filter((r) => r.vatKind === "STANDARD" || (r.vatKind !== "ZERO" && r.vatKind !== "EXEMPT" && r.vatKind !== "REVERSE"));
    const zeroSales = salesList.filter((r) => r.vatKind === "ZERO");
    const exemptSales = salesList.filter((r) => r.vatKind === "EXEMPT");
    const rcSales = salesList.filter((r) => r.vatKind === "REVERSE");
    const stdPurch = purList.filter((r) => r.vatKind !== "REVERSE" && r.vatKind !== "ZERO" && r.vatKind !== "EXEMPT");
    const rcPurch = purList.filter((r) => r.vatKind === "REVERSE");
    const rcOutput = money(rcPurch.reduce((s, r) => s + r.vat, 0) + rcSales.reduce((s, r) => s + r.vat, 0));
    const outputVat = money(stdSales.reduce((s, r) => s + r.vat, 0) + rcOutput - cnList.reduce((s, r) => s + r.vat, 0));
    const inputVatStd = money(stdPurch.reduce((s, r) => s + r.vat, 0) - dnList.reduce((s, r) => s + r.vat, 0));
    const inputVatRc = money(rcPurch.reduce((s, r) => s + r.vat, 0));
    const inputVat = money(inputVatStd + inputVatRc);
    const boxes = {
      box1Amount: money(stdSales.reduce((s, r) => s + r.taxable, 0)),
      box1Vat: money(stdSales.reduce((s, r) => s + r.vat, 0)),
      box3Amount: money(rcPurch.reduce((s, r) => s + r.taxable, 0) + rcSales.reduce((s, r) => s + r.taxable, 0)),
      box3Vat: rcOutput,
      box4Amount: money(zeroSales.reduce((s, r) => s + r.taxable, 0)),
      box4Vat: 0,
      box5Amount: money(exemptSales.reduce((s, r) => s + r.taxable, 0)),
      box5Vat: 0,
      box7Amount: money(cnList.reduce((s, r) => s + r.taxable, 0)),
      box7Vat: money(cnList.reduce((s, r) => s + r.vat, 0)),
      box9Output: outputVat,
      box10Amount: money(stdPurch.reduce((s, r) => s + r.taxable, 0)),
      box10Vat: inputVatStd,
      box11Amount: money(rcPurch.reduce((s, r) => s + r.taxable, 0)),
      box11Vat: inputVatRc,
      box12Input: inputVat,
      netPayable: money(outputVat - inputVat),
    };
    return {
      from: data.from,
      to: data.to,
      company,
      sales: salesList,
      creditNotes: cnList,
      purchases: purList,
      debitNotes: dnList,
      boxes,
      outputVat,
      inputVat,
      netPayable: boxes.netPayable,
    };
  });

export const financialReport = createServerFn({ method: "GET", name: "ledger.financialReport" })
  .middleware([authMiddleware])
  .validator((d: { from: string; to: string; tbMode?: "ledger" | "financialYear"; closeView?: "post" | "pre"; stockDetail?: boolean }) => ({ ...d, stockDetail: Boolean(d?.stockDetail) }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    await ensureLiveVoucherColumns(sql);
    const company = await companyHeader(sql);
    const fiscal = await yearConfig(sql);
    const fy = fiscal.confirmed && fiscal.first_date && data.to >= fiscal.first_date ? fiscalPeriod(data.to, fiscal) : null;
    if (data.tbMode === "financialYear" && (!fy || data.from < fy.start || data.from > data.to)) throw new Error("Financial-Year Trial Balance requires a confirmed calendar and dates within one financial year.");
    if (data.closeView === "pre" && !fy) throw new Error("Confirm the financial calendar before selecting Pre-close.");
    const accounts = await sql.query<Record<string, unknown>>("select * from accounts order by code");
    const asOf = data.to;
    const preClose = Boolean(data.closeView === "pre" && fy);
    type FinSum = {
      code: string; line_name: string;
      asof_debit: number; asof_credit: number;
      period_debit: number; period_credit: number;
      op_debit: number; op_credit: number;
      open_debit: number; open_credit: number;
      prior_debit: number; prior_credit: number;
    };
    let sums: FinSum[];
    try {
      sums = await sql.query<FinSum>(financialSummarySql(LIVE_VOUCHER_SQL), [
        asOf,
        data.from,
        preClose,
        fy?.start || data.from,
        fy?.start || "9999-12-31",
      ]);
    } catch {
      throw new Error(LIVE_REPORT_ERROR);
    }
    type Bal = { id: string; code: string; name: string; type: string; debit: number; credit: number; balance: number; pnlGroup: string; reportGroup: string; parentId: string; accountKind: string };
    const asOfMap = new Map<string, Bal>();
    const periodMap = new Map<string, Bal>();
    const operatingMap = new Map<string, Bal>();
    const openingMap = new Map<string, Bal>();
    for (const a of accounts) {
      const base = {
        id: asStr(a.id),
        code: asStr(a.code),
        name: asStr(a.name),
        type: asStr(a.type),
        debit: 0,
        credit: 0,
        balance: 0,
        pnlGroup: a.pnl_group ? asStr(a.pnl_group) : "",
        reportGroup: a.report_group ? asStr(a.report_group) : "",
        parentId: a.parent_id ? asStr(a.parent_id) : "",
        accountKind: a.account_kind ? asStr(a.account_kind) : "",
      };
      asOfMap.set(base.code, { ...base });
      periodMap.set(base.code, { ...base });
      operatingMap.set(base.code, { ...base });
      openingMap.set(base.code, { ...base });
    }
    function fill(map: Map<string, Bal>, code: string, name: string, type: string, debit: number, credit: number) {
      let row = map.get(code);
      if (!row) {
        row = { id: "", code, name: name || code, type: type || inferAccountType(code), debit: 0, credit: 0, balance: 0, pnlGroup: "", reportGroup: "", parentId: "", accountKind: "" };
        map.set(code, row);
      }
      row.debit = debit;
      row.credit = credit;
    }
    for (const s of sums) {
      const code = asStr(s.code);
      const name = asStr(s.line_name) || code;
      const type = inferAccountType(code);
      const put = (map: Map<string, Bal>, debit: number, credit: number) => {
        if (!map.has(code) && debit === 0 && credit === 0) return;
        fill(map, code, name, type, debit, credit);
      };
      put(asOfMap, asNum(s.asof_debit), asNum(s.asof_credit));
      put(periodMap, asNum(s.period_debit), asNum(s.period_credit));
      put(operatingMap, asNum(s.op_debit), asNum(s.op_credit));
      put(openingMap, asNum(s.open_debit), asNum(s.open_credit));
    }
    function natural(row: Bal) {
      return row.type === "ASSET" || row.type === "EXPENSE" ? row.debit - row.credit : row.credit - row.debit;
    }
    for (const row of asOfMap.values()) row.balance = natural(row);
    for (const row of periodMap.values()) row.balance = natural(row);
    for (const row of operatingMap.values()) row.balance = natural(row);
    for (const row of openingMap.values()) row.balance = natural(row);
    const prior = new Map<string, Bal>();
    if (data.tbMode === "financialYear" && fy) {
      for (const s of sums) {
        const debit = asNum(s.prior_debit);
        const credit = asNum(s.prior_credit);
        if (debit === 0 && credit === 0) continue;
        const chart = asOfMap.get(asStr(s.code));
        prior.set(asStr(s.code), {
          id: "", code: asStr(s.code), name: asStr(s.line_name) || chart?.name || asStr(s.code), type: chart?.type || "",
          debit, credit, balance: 0, pnlGroup: "", reportGroup: "", parentId: "", accountKind: "",
        });
      }
    }
    const bridge = data.tbMode === "financialYear" ? carryForwardBridge([...prior.values()], fiscal.equity_code) : [];
    if (bridge.length && !accounts.some(a => asStr(a.code) === fiscal.equity_code && a.type === "EQUITY")) throw new Error("Choose a retained-earnings equity account before using provisional financial-year presentation.");
    const bridgeMap = new Map(bridge.map(r => [r.code, r.adjustment]));
    const summary = [...periodMap.values()].map((row) => {
      const sign = row.type === "ASSET" || row.type === "EXPENSE" ? 1 : -1;
      const opening = (openingMap.get(row.code)?.balance || 0) + sign * (bridgeMap.get(row.code) || 0);
      const closing = row.type === "ASSET" || row.type === "EXPENSE"
        ? opening + row.debit - row.credit
        : opening + row.credit - row.debit;
      const place = resolvePlacement({
        code: row.code,
        type: row.type,
        reportGroup: row.reportGroup,
        pnlGroup: row.pnlGroup,
        retainOverride: Boolean(row.pnlGroup),
      });
      return { code: row.code, name: row.name, type: row.type, opening, debit: row.debit, credit: row.credit, closing, section: place.section, review: place.section === "unclassified" };
    }).filter((row) => Math.abs(row.opening) > 0.004 || row.debit > 0.004 || row.credit > 0.004);
    const period = [...operatingMap.values()];
    const asOfList = [...asOfMap.values()];
    const presented = presentStatement(period.map((row) => ({
      code: row.code,
      name: row.name,
      type: row.type,
      balance: row.balance,
      reportGroup: row.reportGroup,
      pnlGroup: row.pnlGroup,
      retainOverride: Boolean(row.pnlGroup),
    })));
    function withIdentity<T extends { code: string }>(rows: T[]) {
      return rows.map((row) => {
        const src = periodMap.get(row.code);
        return { ...row, id: src?.id || "", parentId: src?.parentId || "", accountKind: src?.accountKind || "" };
      });
    }
    const sales = withIdentity(presented.sales);
    const cogs = withIdentity(presented.cogs);
    const expenses = withIdentity(presented.expenses);
    const otherIncome = withIdentity(presented.otherIncome);
    const salesTotal = presented.salesTotal;
    const cogsTotal = presented.cogsTotal;
    const gross = presented.gross;
    const expTotal = presented.expTotal;
    const oth = presented.oth;
    const net = presented.net;
    const ytdRev = asOfList.filter((a) => a.type === "REVENUE").reduce((s, a) => s + a.balance, 0);
    const ytdExp = asOfList.filter((a) => a.type === "EXPENSE").reduce((s, a) => s + a.balance, 0);
    const ytdNet = money(ytdRev - ytdExp);
    const assets = asOfList.filter((a) => a.type === "ASSET" && Math.abs(a.balance) > 0.004);
    const liabilities = asOfList.filter((a) => a.type === "LIABILITY" && Math.abs(a.balance) > 0.004);
    const equity = asOfList.filter((a) => a.type === "EQUITY" && Math.abs(a.balance) > 0.004);
    const debtors = await sql.query<{ id: string; code: string; name: string; balance: number }>(
      "select id, customer_code as code, name, balance from customers where abs(balance) > 0.004 order by name",
    );
    const creditors = await sql.query<{ id: string; code: string; name: string; balance: number }>(
      "select id, supplier_code as code, name, balance from suppliers where abs(balance) > 0.004 order by name",
    );
    // Fix 444: stock workings for the P&L switch (display only, from the Inventory account)
    const inventoryCodes = new Set(accounts.filter((a) => asStr(a.report_group) === "asset.current.inventory").map((a) => asStr(a.code)));
    let stockLines: Array<{ journal_id: string; voucher_date: string; source_type: string; account_code: string; account_name: string; debit: number; credit: number }> = [];
    if (data.stockDetail && inventoryCodes.size) {
      try {
        stockLines = await sql.query(financialStockDetailSql(LIVE_VOUCHER_SQL), [
          asOf,
          data.from,
          preClose,
          fy?.start || data.from,
          [...inventoryCodes],
        ]);
      } catch {
        throw new Error(LIVE_REPORT_ERROR);
      }
    }
    const stockWorkings = data.stockDetail
      ? buildStockWorkings(
        stockLines.map((l) => ({ voucherId: asStr(l.journal_id), date: asStr(l.voucher_date), sourceType: asStr(l.source_type), code: asStr(l.account_code), name: asStr(l.account_name), debit: asNum(l.debit), credit: asNum(l.credit) })),
        inventoryCodes,
        new Set(cogs.map((row) => row.code)),
        data.from,
        data.to,
      )
      : null;
    return {
      from: data.from,
      to: data.to,
      company,
      stockWorkings,
      trading: { sales, contra: withIdentity(presented.contra), cogs, salesTotal, cogsTotal, gross },
      exceptions: presented.exceptions,
      summary,
      reportBasis: data.closeView === "pre" ? "Pre-close — selected year closing entries excluded" : "Actual posted balances",
      fiscal: { mode: data.tbMode || "ledger", view: data.closeView || "post", year: fy, bridge, equityCode: fiscal.equity_code, bridgeFrom: fiscal.first_date || "", bridgeTo: fy ? previousDay(fy.start) : "" },
      operatingSummary: [...operatingMap.values()].map(r => ({code:r.code,name:r.name,type:r.type,opening:0,debit:r.debit,credit:r.credit,closing:r.balance,review:resolvePlacement({code:r.code,type:r.type,reportGroup:r.reportGroup,pnlGroup:r.pnlGroup,retainOverride:Boolean(r.pnlGroup)}).section === "unclassified"})),
      pl: { expenses, otherIncome, expTotal, oth, net, gross },
      debtors: debtors.map((d) => ({ id: String(d.id), code: String(d.code || ""), name: String(d.name), balance: Number(d.balance) })),
      creditors: creditors.map((d) => ({ id: String(d.id), code: String(d.code || ""), name: String(d.name), balance: Number(d.balance) })),
      balance: {
        assets,
        liabilities,
        equity,
        assetTotal: assets.reduce((s, a) => s + a.balance, 0),
        liabTotal: liabilities.reduce((s, a) => s + a.balance, 0),
        equityTotal: equity.reduce((s, a) => s + a.balance, 0) + ytdNet,
        net: ytdNet,
        periodNet: net,
      },
    };
  });

