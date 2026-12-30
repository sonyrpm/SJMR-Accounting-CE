import { guardFinishedBankEntry } from "@/lib/bank-recon-guard";
import { assertYearOpen } from "@/lib/year-open";
import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { asDate, asNum, beginSavepoint, releaseSavepoint, rollbackSavepoint } from "@/lib/app-db";
import { matchMoneyAccount } from "@/lib/account-kind";
import { choosePdcPostingCode, type PdcAccountRow } from "@/lib/pdc-accounts";
import { invoiceRoundPosting, purchaseRoundPosting } from "@/lib/round-off";
import { money, moneyDecimals, moneyHalfUnit, historicalMoney } from "@/lib/money";
import { isUniqueViolation } from "@/lib/server/helpers";
import { asPayMethod, asVatKind, isImmediatePay, type ChargeType } from "@/lib/vat";
import { formatChequeRef } from "@/lib/voucher-no";
import { isMissingJobColumnError } from "@/lib/job-engine";
import { sqlScope } from "@/lib/schema-ready";
import { taxAccount } from "@/lib/tax/accounts";
import { activeRegime, generalTax, packMeta, taxNameOf } from "@/lib/tax/meta";
import { allocateByWeights, taxLinesFor } from "@/lib/tax/gst-split";
import { savedExtrasOf } from "@/lib/general-extras";
import { GEN_PART_ACCOUNTS, partAccountsOf } from "@/lib/tax/packs/gen/profile";
import { isDocumentSource } from "@/lib/party-attribution";
import type { TaxComponentTotal } from "@/lib/tax/types";

/**
 * Fix 639: tax line wording. UAE (and India, whose GST lines are named elsewhere) keep the exact old text; a General company's lines
 * say its own tax name and no fixed rate ("Output Sales tax" instead of "Output VAT 5%").
 */
function taxNarration(text: string): string {
  if (activeRegime() !== "GEN") return text;
  return text.replace(/ 5%/, "").replace(/VAT/, taxNameOf());
}

/**
 * Fix 640: the tax line(s) of an amount on the main output / input tax account. A General company whose tax is split into parts posts
 * one line per part on that part's account (shares from its setup, whole minor units, the sum is exactly the amount); every other
 * company gets the one line as before.
 */
function taxLine(code: string, side: "debit" | "credit", amount: number, narration: string): JournalLineInput[] {
  const parts = activeRegime() === "GEN" ? generalTax().parts : [];
  const direction = code === AC.VAT_OUTPUT ? "output" : code === AC.VAT_INPUT ? "input" : "";
  if (parts.length < 2 || !direction) return [side === "debit" ? { code, debit: amount, narration } : { code, credit: amount, narration }];
  const amounts = allocateByWeights(amount, parts.map((p) => p.sharePct));
  const accounts = partAccountsOf(generalTax()); // Fix 648: the accounts the administrator chose for parts 2 and 3
  return parts
    .map((p, i) => ({ code: accounts[i][direction], amount: amounts[i], narration: `${narration} (${p.name})` }))
    .filter((row) => row.amount > 0)
    .map((row) => (side === "debit" ? { code: row.code, debit: row.amount, narration: row.narration } : { code: row.code, credit: row.amount, narration: row.narration }));
}

/** Fix 642: the document a credit / debit note belongs to. Its tax is reversed on the same accounts it was posted on. */
export type NoteTaxLink = { sourceType: "Invoice" | "Purchase"; sourceId: string; noteTable: "credit_notes" | "debit_notes"; noteFk: "invoice_id" | "purchase_id"; noteId: string;
  /** Fix 956: the returned lines' own part of each extra tax (its account; 0 = none of it), when every returned line is known. */
  extras?: Array<{ code: string; amount: number }> };

/**
 * Fix 642: the tax lines of a credit / debit note of a General company. The tax goes back to the accounts the linked invoice / bill
 * posted it on, in proportion to what is still left on each of them after earlier notes (a full note clears every account exactly),
 * whatever the parts setup says today. No link, or nothing posted on a tax account: the normal split of today's setup.
 * Fix 956: a note of known lines takes each extra tax by those lines (link.extras), not in proportion; the last note still clears all.
 */
async function noteTaxLines(sql: Sql, link: NoteTaxLink | null | undefined, code: string, side: "debit" | "credit", amount: number, narration: string): Promise<JournalLineInput[]> {
  if (activeRegime() !== "GEN" || !link?.sourceId) return taxLine(code, side, amount, narration);
  const direction = code === AC.VAT_OUTPUT ? "output" : code === AC.VAT_INPUT ? "input" : "";
  if (!direction) return taxLine(code, side, amount, narration);
  // Fix 647 / 648: also the parts' chosen accounts and the extra taxes' accounts (a full note clears every one the document used)
  const now = generalTax();
  // Fix 956: and the accounts this document itself used (a levy taken out of the setup or moved to another account since)
  const own = savedExtrasOf((await sql.query<{ g: string | null }>(`select to_jsonb(d) ->> 'gen_extra_tax' as g from ${link.sourceType === "Invoice" ? "invoices" : "purchases"} d where id = $1`, [link.sourceId]))[0]?.g);
  const codes = [...new Set([code, ...own.map((x) => x[direction]), ...GEN_PART_ACCOUNTS.map((p) => p[direction]), ...partAccountsOf(now).map((p) => p[direction]), ...now.extras.map((x) => x[direction])])];
  const sum = async (where: string, params: unknown[]) =>
    sql.query<{ code: string; dr: number; cr: number }>(
      `select a.code, coalesce(sum(l.debit), 0)::float8 as dr, coalesce(sum(l.credit), 0)::float8 as cr
         from voucher_lines l join vouchers v on v.id = l.voucher_id join accounts a on a.id = l.account_id
        where a.code = any($1::text[]) and ${LIVE_VOUCHER_SQL} and ${where}
        group by a.code`,
      [codes, ...params],
    );
  const posted = await sum("v.source_type = $2 and v.source_id = $3", [link.sourceType, link.sourceId]);
  const earlier = await sum(
    `v.source_type = $2 and v.source_id in (select id from ${link.noteTable} where ${link.noteFk} = $3 and id <> $4)`,
    [link.noteTable === "credit_notes" ? "CreditNote" : "DebitNote", link.sourceId, link.noteId],
  );
  // the document posted the tax on the other side of the note; the earlier notes on the same side as this one
  const signed = (r: { dr: number; cr: number } | undefined, docSide: boolean) => {
    if (!r) return 0;
    const dr = Number(r.dr) || 0;
    const cr = Number(r.cr) || 0;
    return (side === "debit") === docSide ? cr - dr : dr - cr;
  };
  const rows = codes.map((c) => {
    const p = signed(posted.find((r) => r.code === c), true);
    const e = -signed(earlier.find((r) => r.code === c), true);
    return { code: c, posted: p, left: p - e };
  });
  const unit = moneyHalfUnit();
  let weights = rows.map((r) => (r.left > unit ? r.left : 0));
  if (!weights.some((w) => w > 0)) weights = rows.map((r) => (r.posted > unit ? r.posted : 0));
  if (!weights.some((w) => w > 0)) return taxLine(code, side, amount, narration);
  let amounts = allocateByWeights(amount, weights);
  const open = money(rows.reduce((a, r) => a + Math.max(0, r.left), 0));
  if (link.extras?.length && Math.abs(open - money(amount)) > unit) {
    const exact = new Map<string, number>();
    for (const x of link.extras) exact.set(x.code, money((exact.get(x.code) || 0) + x.amount));
    const rest = money(amount - [...exact.values()].reduce((a, b) => a + b, 0));
    const usual = rows.map((r) => (exact.has(r.code) || !(r.left > unit) ? 0 : r.left));
    const room = money(usual.reduce((a, b) => a + b, 0));
    if (rest > -unit && rest <= room + unit && rows.every((r) => (exact.get(r.code) || 0) <= Math.max(0, r.left) + unit)) {
      const main = rest > 0 ? allocateByWeights(rest, usual) : usual.map(() => 0);
      amounts = rows.map((r, i) => exact.get(r.code) ?? main[i] ?? 0);
    }
  }
  const parts = generalTax().parts;
  return rows
    .map((r, i) => {
      const at = partAccountsOf(now).findIndex((p) => p[direction] === r.code);
      const extra = own.find((x) => x[direction] === r.code) ?? now.extras.find((x) => x[direction] === r.code);
      const name = extra ? ` (${extra.name})` : at >= 0 && parts[at] && parts.length >= 2 ? ` (${parts[at].name})` : "";
      return { code: r.code, amount: amounts[i], narration: `${narration}${name}` };
    })
    .filter((r) => r.amount > 0)
    .map((r) => (side === "debit" ? { code: r.code, debit: r.amount, narration: r.narration } : { code: r.code, credit: r.amount, narration: r.narration }));
}

export const AC = {
  CASH: "1002",
  BANK: "1001",
  AR: "2000",
  INVENTORY: "3000",
  FIXED: "4000",
  /** The open company's input / output tax accounts (they depend on its tax rules, so they are read when used). */
  get VAT_INPUT() {
    return taxAccount("tax.input.VAT");
  },
  AP: "5000",
  get VAT_OUTPUT() {
    return taxAccount("tax.output.VAT");
  },
  SALES: "10000",
  SALES_RETURNS: "10001",
  COGS: "12000",
  PURCHASES: "12000",
  DISCOUNT_ALLOWED: "11016",
  DISCOUNT_RECEIVED: "10004",
  PDC_RECV: "1005",
  PDC_PAY: "6003",
  CAPITAL: "9000-1",
  SALARY_EXP: "11003",
  SALARY_PAY: "5001",
  EMP_ADVANCES: "2001",
  DED_RECOVERED: "10005",
  ROUND_OFF: "11046",
  PURCHASE_RETURNS: "12002",
  FREIGHT: "12003",
} as const;

const CODE_TYPE: Record<string, "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE"> = {
  "1000": "ASSET",
  "1001": "ASSET",
  "1002": "ASSET",
  "1003": "ASSET",
  "1004": "ASSET",
  "1005": "ASSET",
  "1006": "ASSET",
  "2000": "ASSET",
  "3000": "ASSET",
  "4000": "ASSET",
  "5000": "LIABILITY",
  "6003": "LIABILITY",
  "2100": "LIABILITY",
  "2200": "LIABILITY",
  "10000": "REVENUE",
  "10001": "REVENUE",
  "10002": "REVENUE",
  "10004": "REVENUE",
  "10005": "REVENUE",
  "4100": "REVENUE",
  "12000": "EXPENSE",
  "11016": "EXPENSE",
  "11046": "EXPENSE",
  "12002": "EXPENSE",
  "12003": "EXPENSE",
  "2001": "ASSET",
  "5001": "LIABILITY",
  "11003": "EXPENSE",
  "5100": "EXPENSE",
  "5200": "EXPENSE",
  "5300": "EXPENSE",
  "9000": "EQUITY",
  "9000-1": "EQUITY",
  "9006": "EQUITY",
};

export function inferAccountType(
  code: string,
): "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE" {
  if (code === taxAccount("tax.input.VAT")) return "ASSET";
  if (code === taxAccount("tax.output.VAT")) return "LIABILITY";
  if (CODE_TYPE[code]) return CODE_TYPE[code];
  if (
    /^100\d\d$/.test(code) ||
    code.startsWith("10000") ||
    code.startsWith("10001") ||
    code.startsWith("10002") ||
    code.startsWith("10003") ||
    code.startsWith("10004") ||
    code.startsWith("10005") ||
    code.startsWith("95") ||
    code.startsWith("41") ||
    code.startsWith("42") ||
    code.startsWith("43")
  )
    return "REVENUE";
  if (
    code.startsWith("11") ||
    code.startsWith("12") ||
    code.startsWith("51") ||
    code.startsWith("52") ||
    code.startsWith("53")
  )
    return "EXPENSE";
  if (
    code.startsWith("5") ||
    code.startsWith("6") ||
    code.startsWith("7") ||
    code.startsWith("8") ||
    code.startsWith("21") ||
    code.startsWith("22") ||
    code.startsWith("23")
  )
    return "LIABILITY";
  if (code.startsWith("9")) return "EQUITY";
  return "ASSET";
}

export type JournalLineInput = {
  code: string;
  debit?: number;
  credit?: number;
  narration?: string;
  partyType?: "customer" | "supplier" | "employee" | "";
  partyId?: string;
  partyName?: string;
  chequeNo?: string;
  chequeDate?: string;
  jobId?: string | null;
};

export async function resolveAccount(sql: Sql, code: string) {
  const found = await sql.query<{ id: string; code: string; name: string }>(
    "select id, code, name from accounts where code = $1",
    [code],
  );
  if (found[0]) return found[0];
  throw new Error(`Account code ${code} does not exist.`);
}

async function nextEntryNo(sql: Sql): Promise<number> {
  const rows = await sql.query<{ next_voucher_no: number }>(
    "select next_voucher_no from settings where id = 'company'",
  );
  return asNum(rows[0]?.next_voucher_no) || 1;
}

function assertBalanced(
  prepared: Array<{ debit: number; credit: number }>,
  totalDebit: number,
  totalCredit: number,
  precision = moneyDecimals(),
) {
  // Debit must equal credit after rounding to fils. No automatic balancing line is ever added:
  // a legitimate document round-off is posted by the document itself (invoiceRoundPosting / purchaseRoundPosting).
  const diff = historicalMoney(totalDebit - totalCredit, precision);
  if (Math.abs(diff) >= 0.5 / 10 ** precision) {
    throw new Error(
      `Journal not balanced: Dr ${money(totalDebit).toFixed(moneyDecimals())} ≠ Cr ${money(totalCredit).toFixed(moneyDecimals())}. Amounts were not changed.`,
    );
  }
  void prepared;
}

/**
 * Fix 280: a journal is saved completely or not at all, whoever calls this. Inside a save that already has a transaction this is a
 * savepoint; called on its own (fixed asset opening and depreciation did that) it opens the transaction itself. Before, such a call
 * committed the voucher header first and wrote the lines one by one, so a break between two lines left a one-sided journal.
 * The database itself is asked whether a transaction is open (beginSavepoint), so this does not depend on who started it.
 */
export async function postJournalEntry(sql: Sql, opts: Parameters<typeof postJournalEntryRows>[1]) {
  const mode = await beginSavepoint(sql, "sp_journal_whole");
  let posted: Awaited<ReturnType<typeof postJournalEntryRows>>;
  try {
    posted = await postJournalEntryRows(sql, opts);
  } catch (err) {
    await rollbackSavepoint(sql, "sp_journal_whole", mode);
    throw err;
  }
  await releaseSavepoint(sql, "sp_journal_whole", mode);
  if (mode === "tx") {
    // this call owned the transaction: make sure the commit really kept the journal (a spoiled transaction commits as a rollback)
    const kept = await sql.query<{ id: string }>("select id from vouchers where id = $1", [posted.id]);
    if (!kept[0]) throw new Error("The journal could not be saved. Nothing was posted.");
  }
  return posted;
}

async function postJournalEntryRows(
  sql: Sql,
  opts: {
    date?: string;
    voucherType?: string;
    refNo?: string;
    narration?: string;
    sourceType?: string;
    sourceId?: string;
    createdBy?: string | null;
    reversalOf?: string | null;
    reversalReason?: string | null;
    reversalPrecision?: number;
    historicalPrecision?: number;
    lines: JournalLineInput[];
  },
) {
  await assertYearOpen(sql, opts.date, "a journal");
  const precision = opts.reversalOf && opts.reversalPrecision != null ? opts.reversalPrecision : opts.historicalPrecision ?? moneyDecimals();
  const round = (value: unknown) => historicalMoney(value, precision);
  const half = 0.5 / 10 ** precision;
  const prepared: Array<{
    accountId: string;
    accountCode: string;
    accountName: string;
    debit: number;
    credit: number;
    narration: string | null;
    partyType: string | null;
    partyId: string | null;
    partyName: string | null;
    chequeNo: string | null;
    chequeDate: string | null;
    jobId: string | null;
  }> = [];
  let totalDebit = 0;
  let totalCredit = 0;

  for (const line of opts.lines) {
    const debit = round(line.debit || 0);
    const credit = round(line.credit || 0);
    if (debit < half && credit < half) continue;
    const acc = await resolveAccount(sql, line.code);
    const needsParty = acc.code === AC.AR || acc.code === AC.AP;
    const manual = !opts.sourceType || opts.sourceType === "Manual";
    const partyType = needsParty
      ? acc.code === AC.AR
        ? "customer"
        : "supplier"
      : line.partyType || null;
    const partyId = needsParty ? String(line.partyId || "").trim() : "";
    if (needsParty && manual && !partyId) {
      throw new Error(
        acc.code === AC.AR
          ? "Select a customer Name on the Accounts Receivable line"
          : "Select a supplier Name on the Accounts Payable line",
      );
    }
    prepared.push({
      accountId: acc.id,
      accountCode: acc.code,
      accountName: acc.name,
      debit,
      credit,
      narration: line.narration || null,
      partyType: partyId ? partyType : null,
      partyId: partyId || null,
      partyName: partyId ? line.partyName || null : null,
      chequeNo: String(line.chequeNo || "").trim() || null,
      chequeDate: String(line.chequeDate || "").trim() || null,
      jobId: String(line.jobId || "").trim() || null,
    });
    totalDebit += debit;
    totalCredit += credit;
  }

  totalDebit = round(totalDebit);
  totalCredit = round(totalCredit);
  assertBalanced(prepared, totalDebit, totalCredit, precision);

  if (prepared.length < 2) {
    throw new Error("Journal needs at least two lines");
  }

  const id = nid();
  const date = opts.date || new Date().toISOString().slice(0, 10);
  let entryNo = 0;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    entryNo = Math.max(await nextEntryNo(sql), entryNo ? entryNo + 1 : 0);
    let spMode: "sp" | "tx" = "sp";
    try {
      spMode = await beginSavepoint(sql, "sp_voucher_no");
      const voucherParams = [
          id,
          entryNo,
          date,
          opts.voucherType || "JOURNAL",
          opts.refNo || null,
          opts.narration || null,
          opts.sourceType || null,
          opts.sourceId || null,
          opts.createdBy || null,
          opts.reversalOf || null,
        ];
      try {
        await sql.query(
          `insert into vouchers
        (id, entry_no, voucher_date, voucher_type, ref_no, narration, source_type, source_id, created_by, reversal_of)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          voucherParams,
        );
      } catch {
        await sql.query(
          `insert into vouchers
        (id, entry_no, voucher_date, voucher_type, ref_no, narration, source_type, source_id, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          voucherParams.slice(0, 9),
        );
      }
      try {
        await releaseSavepoint(sql, "sp_voucher_no", spMode);
      } catch {
        /* ignore */
      }
      try {
        await sql.query("update settings set next_voucher_no = greatest(next_voucher_no, $1) where id = 'company'", [
          entryNo + 1,
        ]);
      } catch {
        await sql.query("update settings set next_voucher_no = $1 where id = 'company'", [entryNo + 1]);
      }
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      try {
        await rollbackSavepoint(sql, "sp_voucher_no", spMode);
      } catch {
        /* ignore */
      }
      if (!isUniqueViolation(err)) throw err;
    }
  }
  if (lastErr) throw lastErr instanceof Error ? lastErr : new Error("Journal number is in use. Please save again.");
  for (const line of prepared) {
    if (line.debit < half && line.credit < half) continue;
    const lineId = nid();
    try {
      await sql.query(
        `insert into voucher_lines
          (id, voucher_id, account_id, account_code, account_name, debit, credit, narration, party_type, party_id, party_name, cheque_no, cheque_date)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          lineId,
          id,
          line.accountId,
          line.accountCode,
          line.accountName,
          line.debit,
          line.credit,
          line.narration,
          line.partyType,
          line.partyId,
          line.partyName,
          line.chequeNo,
          line.chequeDate,
        ],
      );
    } catch {
      try {
        await sql.query(
          `insert into voucher_lines
            (id, voucher_id, account_id, account_code, account_name, debit, credit, narration, party_type, party_id, party_name)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            lineId,
            id,
            line.accountId,
            line.accountCode,
            line.accountName,
            line.debit,
            line.credit,
            line.narration,
            line.partyType,
            line.partyId,
            line.partyName,
          ],
        );
      } catch {
        await sql.query(
          `insert into voucher_lines
            (id, voucher_id, account_id, account_code, account_name, debit, credit, narration)
           values ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            lineId,
            id,
            line.accountId,
            line.accountCode,
            line.accountName,
            line.debit,
            line.credit,
            line.narration,
          ],
        );
      }
    }
    if (line.jobId) {
      try {
        await sql.query("update voucher_lines set job_id = $1 where id = $2", [line.jobId, lineId]);
      } catch (err) {
        // eslint-disable-next-line preserve-caught-error -- no cause: isUniqueViolation() reads err.cause, so save-path retry loops would mistake this for a number clash
        if (!isMissingJobColumnError(err)) throw new Error("The journal could not store the job. Nothing was posted.");
        await sql.query("alter table voucher_lines add column if not exists job_id text");
        await sql.query("update voucher_lines set job_id = $1 where id = $2", [line.jobId, lineId]);
      }
      const stored = await sql.query<{ job_id: string | null }>("select job_id from voucher_lines where id = $1", [lineId]);
      if (String(stored[0]?.job_id || "") !== String(line.jobId)) {
        throw new Error("The journal could not store the job. Nothing was posted.");
      }
    }
    // Document journals never move the stored party balance (the document save keeps it). Their AR/AP lines may carry party
    // tags (filled by the books repair from the source document), so a reversal of such a journal must not move it either.
    if (!(opts.reversalOf && isDocumentSource(opts.sourceType))) await applyPartyBalance(sql, line, 1);
  }
  await stampJournalMeta(sql, id, opts);
  await linkSourceJournal(sql, opts.sourceType, opts.sourceId, id, opts.voucherType, opts.reversalOf);
  return { id, entryNo };
}

export const LIVE_VOUCHER_SQL = `coalesce(v.reversed_by, '') = '' and coalesce(v.reversal_of, '') = '' and coalesce(v.voucher_type, '') not in ('REVERSAL', 'PAYROLL_REV') and coalesce(v.status, 'POSTED') not in ('REVERSED', 'VOID', 'CANCELLED') and coalesce(v.journal_kind, '') <> 'REVERSAL'`;

const liveVoucherReady = new WeakMap<object, Promise<void>>();

/** Additive columns the live-voucher predicate needs. One promise per books connection. */
export function ensureLiveVoucherColumns(sql: Sql): Promise<void> {
  const key = sqlScope(sql as object);
  let pending = liveVoucherReady.get(key);
  if (!pending) {
    pending = (async () => {
      const stmts = [
        "alter table vouchers add column if not exists reversed_by text",
        "alter table vouchers add column if not exists reversal_of text",
        "alter table vouchers add column if not exists status text",
        "alter table vouchers add column if not exists journal_kind text",
        "alter table vouchers add column if not exists voucher_type text",
        "alter table vouchers add column if not exists jv_no text",
      ];
      for (const text of stmts) await sql.query(text);
    })().catch((err) => {
      liveVoucherReady.delete(key);
      throw err instanceof Error ? err : new Error("The books could not prepare live voucher columns. No balance was calculated.");
    });
    liveVoucherReady.set(key, pending);
  }
  return pending;
}

export const LIVE_REPORT_ERROR = "This report could not apply the live voucher filter, so no balance was calculated.";

const SOURCE_JOURNAL_TABLE: Record<string, string> = {
  Invoice: "invoices",
  Receipt: "receipts",
  CreditNote: "credit_notes",
  Purchase: "purchases",
  VendorPayment: "vendor_payments",
  DebitNote: "debit_notes",
  EmployeeAdvance: "employee_advances",
  PayrollRun: "payroll_runs",
  EmployeePayment: "employee_payments",
};

async function linkSourceJournal(sql: Sql, sourceType: string | undefined, sourceId: string | undefined, journalId: string, voucherType?: string, reversalOf?: string | null) {
  if (!sourceType || !sourceId) return;
  if (voucherType === "REVERSAL" || voucherType === "PAYROLL_REV" || reversalOf) return;
  const table = SOURCE_JOURNAL_TABLE[sourceType];
  if (!table) return;
  // Fix 280: inside a transaction a failed statement would spoil the whole save, so this optional link has its own savepoint
  const mode = await beginSavepoint(sql, "sp_journal_link");
  try {
    await sql.query(`update ${table} set journal_id = $1 where id = $2`, [journalId, sourceId]);
    await releaseSavepoint(sql, "sp_journal_link", mode);
  } catch {
    /* column not on older books */
    await rollbackSavepoint(sql, "sp_journal_link", mode);
  }
}

async function applyPartyBalance(
  sql: Sql,
  line: { accountCode: string; debit: number; credit: number; partyType?: string | null; partyId?: string | null },
  sign: 1 | -1,
) {
  const partyId = String(line.partyId || "").trim();
  if (!partyId) return;
  const net = money(line.debit - line.credit);
  if (Math.abs(net) < moneyHalfUnit()) return;
  if (line.accountCode === AC.AR || line.partyType === "customer") {
    await sql.query("update customers set balance = balance + $1 where id = $2", [money(sign * net), partyId]);
    return;
  }
  if (line.accountCode === AC.AP || line.partyType === "supplier") {
    await sql.query("update suppliers set balance = balance + $1 where id = $2", [money(sign * -net), partyId]);
  }
}

export async function reversePartyBalances(sql: Sql, voucherId: string) {
  const lines = await sql.query<Record<string, unknown>>(
    "select account_code, debit, credit, party_type, party_id from voucher_lines where voucher_id = $1",
    [voucherId],
  );
  for (const line of lines) {
    await applyPartyBalance(
      sql,
      {
        accountCode: String(line.account_code || ""),
        debit: asNum(line.debit),
        credit: asNum(line.credit),
        partyType: line.party_type ? String(line.party_type) : null,
        partyId: line.party_id ? String(line.party_id) : null,
      },
      -1,
    );
  }
}

export function isManualJournal(sourceType?: string | null) {
  const s = String(sourceType || "").trim();
  return !s || s === "Manual";
}

async function ensureReversalColumns(sql: Sql) {
  try {
    await sql.query("alter table vouchers add column if not exists reversal_of text");
    await sql.query("alter table vouchers add column if not exists reversed_by text");
    await sql.query("alter table vouchers add column if not exists status text");
    await sql.query("alter table vouchers add column if not exists journal_kind text");
    await sql.query("alter table vouchers add column if not exists version integer");
    await sql.query("alter table vouchers add column if not exists replacement_of text");
    await sql.query("alter table vouchers add column if not exists replaced_by text");
    await sql.query("alter table vouchers add column if not exists reversal_reason text");
  } catch {
    /* older snapshot */
  }
}

async function stampJournalMeta(
  sql: Sql,
  id: string,
  opts: {
    voucherType?: string;
    sourceType?: string;
    sourceId?: string;
    reversalOf?: string | null;
    reversalReason?: string | null;
  },
) {
  await ensureReversalColumns(sql);
  const isReversal = Boolean(opts.reversalOf) || opts.voucherType === "REVERSAL" || opts.voucherType === "PAYROLL_REV";
  let kind = isReversal ? "REVERSAL" : "ORIGINAL";
  let version = 1;
  let replacementOf: string | null = null;
  if (!isReversal && opts.sourceType && opts.sourceId) {
    try {
      const prior = await sql.query<{ id: string; version: number }>(
        `select id, coalesce(version, 1)::int as version
         from vouchers
         where source_type = $1 and source_id = $2 and id <> $3
           and coalesce(reversal_of, '') = ''
           and coalesce(voucher_type, '') not in ('REVERSAL', 'PAYROLL_REV')
           and coalesce(journal_kind, '') <> 'REVERSAL'
         order by coalesce(version, 1) desc, entry_no desc
         limit 1`,
        [opts.sourceType, opts.sourceId, id],
      );
      if (prior[0]) {
        kind = "REPLACEMENT";
        version = asNum(prior[0].version) + 1;
        const reversed = await sql.query<{ id: string }>(
          `select id from vouchers
           where source_type = $1 and source_id = $2 and id <> $3
             and coalesce(reversed_by, '') <> ''
             and coalesce(replaced_by, '') = ''
           order by entry_no desc limit 1`,
          [opts.sourceType, opts.sourceId, id],
        );
        replacementOf = reversed[0]?.id || prior[0].id;
      }
    } catch {
      /* columns missing */
    }
  }
  try {
    await sql.query(
      `update vouchers
       set status = 'POSTED', journal_kind = $1, version = $2, replacement_of = $3, reversal_reason = $4
       where id = $5`,
      [kind, version, replacementOf, isReversal ? opts.reversalReason || "Reversal of posted journal" : null, id],
    );
  } catch {
    /* columns missing on older books */
  }
  if (replacementOf) {
    try {
      await sql.query("update vouchers set replaced_by = $1 where id = $2", [id, replacementOf]);
    } catch {
      /* ignore */
    }
  }
}

/** Keep the original posted journal and post a balancing reversal. Live reports ignore the old version. */
export async function reversePostedJournal(sql: Sql, voucherId: string) {
  await ensureReversalColumns(sql);
  const header = await sql.query<Record<string, unknown>>(
    "select * from vouchers where id = $1",
    [voucherId],
  );
  const v = header[0];
  if (!v) throw new Error("Journal not found");
  await guardFinishedBankEntry(sql, voucherId); // Fix 935: an entry of a finished bank reconciliation asks the Hi-Sec PIN first
  if (String(v.reversed_by || "").trim() || String(v.status || "") === "REVERSED") throw new Error("This journal is already reversed");
  if (String(v.reversal_of || "").trim() || String(v.journal_kind || "") === "REVERSAL") throw new Error("A reversal journal cannot be reversed again");
  let lines: Record<string, unknown>[];
  try {
    lines = await sql.query<Record<string, unknown>>(
      "select account_code, debit, credit, narration, party_type, party_id, party_name from voucher_lines where voucher_id = $1",
      [voucherId],
    );
  } catch {
    lines = await sql.query<Record<string, unknown>>(
      "select account_code, debit, credit, narration from voucher_lines where voucher_id = $1",
      [voucherId],
    );
  }
  if (!lines.length) throw new Error("Journal has no lines to reverse");
  let reversalPrecision = moneyDecimals();
  for (const line of lines) for (const value of [asNum(line.debit), asNum(line.credit)]) {
    let p = 0;
    while (p < 6 && Math.abs(historicalMoney(value,p) - value) > 0.000000001) p += 1;
    reversalPrecision = Math.max(reversalPrecision,p);
  }
  const reversal = await postJournalEntry(sql, {
    reversalPrecision,
    date: asDate(v.voucher_date).slice(0, 10) || undefined,
    voucherType: "REVERSAL",
    refNo: v.ref_no ? String(v.ref_no) : undefined,
    narration: `Reversal of ${String(v.voucher_type || "JOURNAL")} #${v.entry_no}${v.narration ? " — " + String(v.narration) : ""}`,
    sourceType: v.source_type ? String(v.source_type) : undefined,
    sourceId: v.source_id ? String(v.source_id) : undefined,
    createdBy: v.created_by ? String(v.created_by) : undefined,
    reversalOf: voucherId,
    reversalReason: "Posted journal replaced by a later version of the same document",
    lines: lines.map((line) => ({
      code: String(line.account_code || ""),
      debit: asNum(line.credit),
      credit: asNum(line.debit),
      narration: line.narration ? String(line.narration) : "Reversal",
      partyType: line.party_type ? (String(line.party_type) as JournalLineInput["partyType"]) : "",
      partyId: line.party_id ? String(line.party_id) : "",
      partyName: line.party_name ? String(line.party_name) : "",
    })),
  });
  try {
    await sql.query("update vouchers set reversed_by = $1, status = 'REVERSED' where id = $2", [reversal.id, voucherId]);
  } catch {
    try {
      await sql.query("update vouchers set reversed_by = $1 where id = $2", [reversal.id, voucherId]);
    } catch {
      /* column missing on very old books — reversal journal still posted */
    }
  }
  return reversal;
}

export async function reverseJournalBySource(sql: Sql, sourceType: string, sourceId: string) {
  await ensureReversalColumns(sql);
  let existing: Array<{ id: string }>;
  try {
    existing = await sql.query<{ id: string }>(
      `select id from vouchers
       where source_type = $1 and source_id = $2
         and coalesce(reversal_of, '') = ''
         and coalesce(reversed_by, '') = ''
       order by created_at asc, entry_no asc`,
      [sourceType, sourceId],
    );
  } catch {
    existing = await sql.query<{ id: string }>(
      "select id from vouchers where source_type = $1 and source_id = $2",
      [sourceType, sourceId],
    );
  }
  for (const v of existing) {
    await reversePostedJournal(sql, v.id);
  }
  return existing.length;
}

export async function resolveCashCode(
  sql: Sql,
  cashAccount?: string | null,
  method?: string | null,
  side: "in" | "out" = "in",
): Promise<string> {
  const m = asPayMethod(method || "CASH");
  if (m === "CHEQUE") {
    const fallback = side === "out" ? AC.PDC_PAY : AC.PDC_RECV;
    let rows: PdcAccountRow[];
    try {
      const found = await sql.query<{ code: string; name: string; type: string; report_group: string | null; account_kind: string | null; is_active: boolean | null }>(
        "select code, name, type, report_group, account_kind, is_active from accounts",
      );
      rows = found.map((row) => ({
        code: String(row.code || ""),
        name: String(row.name || ""),
        type: String(row.type || ""),
        reportGroup: String(row.report_group || ""),
        accountKind: String(row.account_kind || ""),
        active: row.is_active !== false,
      }));
    } catch {
      return fallback;
    }
    return choosePdcPostingCode(side, cashAccount, rows);
  }
  const want = m === "BANK_TRANSFER" || m === "CARD" ? "bank" : "cash";
  const rows = await sql.query<{ code: string; name: string; account_kind: string | null; is_active: boolean | null }>(
    "select code, name, account_kind, is_active from accounts",
  );
  const hit = matchMoneyAccount(
    cashAccount || "",
    rows.map((row) => ({
      code: String(row.code || ""),
      name: String(row.name || ""),
      kind: String(row.account_kind || ""),
      active: row.is_active !== false,
    })),
    want,
  );
  if ("error" in hit) throw new Error(hit.error);
  return hit.code;
}

export async function itemCogs(sql: Sql, items: Array<{ itemId?: string | null; quantity: number }>): Promise<number> {
  let cogs = 0;
  for (const it of items) {
    if (!it.itemId || it.quantity <= 0) continue;
    const row = await sql.query<{ cost_price: number; is_service: boolean }>(
      "select cost_price, is_service from items where id = $1",
      [it.itemId],
    );
    if (!row[0] || row[0].is_service) continue;
    cogs += money(asNum(row[0].cost_price) * it.quantity);
  }
  return money(cogs);
}

function cogsPair(cogs: number, jobId?: string | null): JournalLineInput[] {
  if (cogs <= moneyHalfUnit()) return [];
  return [
    { code: AC.COGS, debit: cogs, narration: "Cost of goods sold", jobId: jobId || null },
    { code: AC.INVENTORY, credit: cogs, narration: "Inventory" },
  ];
}

function splitByJob(
  code: string,
  total: number,
  narration: string,
  side: "debit" | "credit",
  shares: Array<{ jobId?: string | null; amount: number }>,
): JournalLineInput[] {
  const tagged = shares.filter((s) => String(s.jobId || "").trim() && Math.abs(s.amount) > moneyHalfUnit());
  if (!tagged.length) {
    return [side === "credit" ? { code, credit: total, narration } : { code, debit: total, narration }];
  }
  const lines: JournalLineInput[] = tagged.map((s) =>
    side === "credit"
      ? { code, credit: money(s.amount), narration, jobId: String(s.jobId) }
      : { code, debit: money(s.amount), narration, jobId: String(s.jobId) },
  );
  const used = money(lines.reduce((sum, line) => sum + (side === "credit" ? line.credit || 0 : line.debit || 0), 0));
  const rest = money(total - used);
  if (rest > moneyHalfUnit()) {
    lines.push(side === "credit" ? { code, credit: rest, narration } : { code, debit: rest, narration });
  } else if (rest < -moneyHalfUnit()) {
    // Job shares rounded above the total: take the fils back from the last job line so the side still equals total.
    const last = lines[lines.length - 1];
    if (side === "credit") last.credit = money((last.credit || 0) + rest);
    else last.debit = money((last.debit || 0) + rest);
  }
  return lines;
}

/** Tax lines of a country whose tax has components (India): one line per component account. */
function componentTaxLines(split: TaxComponentTotal[], direction: "OUTPUT" | "INPUT", as: "debit" | "credit", label: string): JournalLineInput[] {
  return taxLinesFor(split, (dir, component) => taxAccount(`tax.${dir === "OUTPUT" ? "output" : "input"}.${component}`), { direction, as, label }) as JournalLineInput[];
}

/** A country whose tax has components never posts its tax on one account: the split must be given (Fix 89). */
function requireSplit(what: string) {
  if (packMeta("").components) throw new Error(`The tax components of this ${what} are missing, so it cannot be posted on a single tax account. Nothing was saved.`);
}

function assertSplitMatches(split: TaxComponentTotal[], direction: "OUTPUT" | "INPUT", vat: number, what: string) {
  const sum = money(split.filter((c) => c.direction === direction).reduce((a, c) => a + c.amount, 0));
  if (Math.abs(sum - vat) > 0.0001) throw new Error(`The tax components of this ${what} (${sum}) do not add up to its tax (${vat}). Nothing was saved.`);
}

export async function postInvoiceJournal(
  sql: Sql,
  inv: {
    id: string;
    invoiceNo: string;
    invoiceDate: string;
    subtotal: number;
    discount: number;
    vatAmount: number;
    totalAmount: number;
    customerName?: string;
    createdBy?: string | null;
    paymentMethod?: string | null;
    cashAccount?: string | null;
    vatKind?: string | null;
    cogs?: number;
    jobShares?: Array<{ jobId?: string | null; net: number; cogs?: number }>;
    revenueLines?: Array<{ account?: string | null; jobId?: string | null; amount: number }>;
    totalBeforeRoundOff?: number | null;
    roundOffAmount?: number | null;
    /** Fix 404: the document's round-off account (income or expense). Absent: 11046. */
    roundOffAccountCode?: string | null;
    /** Tax by component (India GST). Absent: one tax line on the pack's main tax account, as before. */
    taxSplit?: TaxComponentTotal[];
    /** Fix 647 (General company): the extra taxes inside vatAmount, each posted on its own output account. */
    genExtras?: Array<{ name: string; output: string; amount: number }>;
  },
) {
  const vat = money(inv.vatAmount);
  const total = money(inv.totalAmount);
  const roundOff = money(inv.roundOffAmount || 0);
  const hasRound = Math.abs(roundOff) > moneyHalfUnit();
  const before = hasRound ? money(inv.totalBeforeRoundOff ?? money(total - roundOff)) : total;
  const rounded = hasRound ? invoiceRoundPosting(before, vat, roundOff) : null;
  const taxable = rounded ? rounded.taxable : (money(total - vat) || money(inv.subtotal - (inv.discount || 0)));
  const party = rounded ? rounded.party : (total || money(taxable + vat));
  if (total <= 0 && taxable <= 0) return null;
  const kind = asVatKind(inv.vatKind);
  const cash = isImmediatePay(inv.paymentMethod);
  const debitCode = cash ? await resolveCashCode(sql, inv.cashAccount, inv.paymentMethod, "in") : AC.AR;
  const shares = (inv.jobShares || []).filter((s) => String(s.jobId || "").trim());
  const revenue = (inv.revenueLines || [])
    .map((line) => ({
      code: String(line.account || AC.SALES).trim() || AC.SALES,
      jobId: String(line.jobId || "").trim(),
      amount: money(line.amount),
    }))
    .filter((line) => line.amount > (moneyHalfUnit() * 0.8));
  const revenueTotal = money(revenue.reduce((sum, line) => sum + line.amount, 0));
  if (revenue.length && Math.abs(revenueTotal - taxable) > 0.02) {
    throw new Error("Invoice revenue does not reconcile to the taxable total");
  }
  // Discount split across income accounts can leave a fils remainder; it belongs to the largest revenue line.
  const revenueRemainder = money(taxable - revenueTotal);
  if (revenue.length && Math.abs(revenueRemainder) >= moneyHalfUnit()) {
    const largest = revenue.reduce((best, line) => (line.amount > best.amount ? line : best), revenue[0]);
    largest.amount = money(largest.amount + revenueRemainder);
  }
  const salesLines: JournalLineInput[] = revenue.length
    ? revenue.map((line) => ({
        code: line.code,
        credit: line.amount,
        narration: kind === "REVERSE" ? "Reverse-charge supplies" : "Sales",
        jobId: line.jobId || null,
      }))
    : splitByJob(
        AC.SALES,
        taxable,
        kind === "REVERSE" ? "Reverse-charge supplies" : "Sales",
        "credit",
        shares.map((s) => ({ jobId: s.jobId, amount: s.net })),
      );
  const lines: JournalLineInput[] = [
    { code: debitCode, debit: party, narration: cash ? "Cash sale" : "Accounts Receivable" },
    ...salesLines,
  ];
  if (vat > moneyHalfUnit()) {
    if (inv.taxSplit?.length) {
      assertSplitMatches(inv.taxSplit, "OUTPUT", vat, "invoice");
      lines.push(...componentTaxLines(inv.taxSplit, "OUTPUT", "credit", "Output"));
    } else {
      requireSplit("invoice");
      const extras = (inv.genExtras || []).filter((x) => money(x.amount) > 0);
      const main = money(vat - extras.reduce((a, x) => a + money(x.amount), 0));
      if (main < -moneyHalfUnit()) throw new Error("The extra taxes are more than the invoice tax. Nothing was saved.");
      if (main > moneyHalfUnit()) lines.push(...taxLine(AC.VAT_OUTPUT, "credit", main, taxNarration("Output VAT 5%")));
      for (const x of extras) lines.push({ code: x.output, credit: money(x.amount), narration: `Output ${x.name}` });
    }
  }
  if (rounded && rounded.roDebit > moneyHalfUnit()) {
    lines.push({ code: inv.roundOffAccountCode || AC.ROUND_OFF, debit: rounded.roDebit, narration: `Invoice total round-off −${rounded.roDebit.toFixed(moneyDecimals())} — ${inv.invoiceNo}` });
  }
  if (rounded && rounded.roCredit > moneyHalfUnit()) {
    lines.push({ code: inv.roundOffAccountCode || AC.ROUND_OFF, credit: rounded.roCredit, narration: `Invoice total round-off ${rounded.roCredit.toFixed(moneyDecimals())} — ${inv.invoiceNo}` });
  }
  if (shares.some((s) => (s.cogs || 0) > moneyHalfUnit())) {
    for (const share of shares) {
      if ((share.cogs || 0) > moneyHalfUnit()) lines.push({ code: AC.COGS, debit: money(share.cogs || 0), narration: "Cost of goods sold", jobId: share.jobId });
    }
    const untaggedCogs = money((inv.cogs || 0) - shares.reduce((sum, s) => sum + (s.cogs || 0), 0));
    if (untaggedCogs > moneyHalfUnit()) lines.push({ code: AC.COGS, debit: untaggedCogs, narration: "Cost of goods sold" });
    if ((inv.cogs || 0) > moneyHalfUnit()) lines.push({ code: AC.INVENTORY, credit: money(inv.cogs || 0), narration: "Inventory" });
  } else {
    lines.push(...cogsPair(money(inv.cogs || 0)));
  }
  return postJournalEntry(sql, {
    date: inv.invoiceDate,
    voucherType: "SALES",
    refNo: inv.invoiceNo,
    narration: `${cash ? "Cash sale" : "Tax Invoice"} ${inv.invoiceNo}${inv.customerName ? " — " + inv.customerName : ""}`,
    sourceType: "Invoice",
    sourceId: inv.id,
    createdBy: inv.createdBy,
    lines,
  });
}

const keptBack = (list?: ReadonlyArray<{ amount: number }>) => money((list || []).reduce((n, w) => n + w.amount, 0));

export async function postReceiptJournal(
  sql: Sql,
  rec: {
    id: string;
    receiptNo: string;
    receiptDate: string;
    amount: number;
    discountAmount?: number;
    /** Fix 957: the part of discountAmount that is tax kept back, each tax on its own account. */
    withheld?: ReadonlyArray<{ code: string; name: string; amount: number }>;
    paymentMethod?: string;
    cashAccount?: string | null;
    customerName?: string;
    createdBy?: string | null;
    chequeNo?: string | null;
    chequeDate?: string | null;
  },
) {
  const amount = money(rec.amount);
  const discount = money(rec.discountAmount || 0);
  const settle = money(amount + discount);
  if (settle <= 0) return null;
  const cashCode = await resolveCashCode(sql, rec.cashAccount, rec.paymentMethod, "in");
  const lines: JournalLineInput[] = [];
  if (amount > moneyHalfUnit()) lines.push({ code: cashCode, debit: amount, narration: "Cash/Bank received" });
  const plain = money(discount - keptBack(rec.withheld));
  if (plain > moneyHalfUnit()) lines.push({ code: AC.DISCOUNT_ALLOWED, debit: plain, narration: "Sales Discount" });
  for (const w of rec.withheld || []) if (w.amount > 0) lines.push({ code: w.code, debit: w.amount, narration: `${w.name} kept back by the customer` });
  lines.push({ code: AC.AR, credit: settle, narration: "Accounts Receivable" });
  const chequeRef = formatChequeRef(rec.receiptNo, rec.chequeNo, rec.chequeDate);
  return postJournalEntry(sql, {
    date: rec.receiptDate,
    voucherType: "RECEIPT",
    refNo: rec.receiptNo,
    narration: `${chequeRef}${rec.customerName ? " — " + rec.customerName : ""}`,
    sourceType: "Receipt",
    sourceId: rec.id,
    createdBy: rec.createdBy,
    lines,
  });
}

export async function postVendorPaymentJournal(
  sql: Sql,
  pay: {
    id: string;
    paymentNo: string;
    paymentDate: string;
    amount: number;
    discountAmount?: number;
    /** Fix 957: the part of discountAmount that is tax kept back, each tax on its own account. */
    withheld?: ReadonlyArray<{ code: string; name: string; amount: number }>;
    paymentMethod?: string;
    cashAccount?: string | null;
    supplierName?: string;
    createdBy?: string | null;
    chequeNo?: string | null;
    chequeDate?: string | null;
  },
) {
  const amount = money(pay.amount);
  const discount = money(pay.discountAmount || 0);
  const settle = money(amount + discount);
  if (settle <= 0) return null;
  const cashCode = await resolveCashCode(sql, pay.cashAccount, pay.paymentMethod, "out");
  const lines: JournalLineInput[] = [{ code: AC.AP, debit: settle, narration: "Accounts Payable" }];
  if (amount > moneyHalfUnit()) lines.push({ code: cashCode, credit: amount, narration: "Cash/Bank paid" });
  const plain = money(discount - keptBack(pay.withheld));
  if (plain > moneyHalfUnit()) lines.push({ code: AC.DISCOUNT_RECEIVED, credit: plain, narration: "Discount received" });
  for (const w of pay.withheld || []) if (w.amount > 0) lines.push({ code: w.code, credit: w.amount, narration: `${w.name} kept back from the vendor` });
  const chequeRef = formatChequeRef(pay.paymentNo, pay.chequeNo, pay.chequeDate);
  return postJournalEntry(sql, {
    date: pay.paymentDate,
    voucherType: "PAYMENT",
    refNo: pay.paymentNo,
    narration: `${chequeRef}${pay.supplierName ? " — " + pay.supplierName : ""}`,
    sourceType: "VendorPayment",
    sourceId: pay.id,
    createdBy: pay.createdBy,
    lines,
  });
}

function purchaseDebitCode(charge: ChargeType) {
  if (charge === "ASSET") return AC.FIXED;
  if (charge === "EXPENSE") return AC.PURCHASES;
  return AC.INVENTORY;
}

export async function postPurchaseJournal(
  sql: Sql,
  pur: {
    id: string;
    purchaseNo: string;
    pettyExpenseCode?: string;
    purchaseDate: string;
    subtotal: number;
    discount?: number;
    vatAmount: number;
    totalAmount: number;
    supplierName?: string;
    createdBy?: string | null;
    paymentMethod?: string | null;
    cashAccount?: string | null;
    vatKind?: string | null;
    chargeType?: string | null;
    items?: Array<{ itemId?: string | null; amount: number; jobId?: string | null }>;
    totalBeforeRoundOff?: number | null;
    roundOffAmount?: number | null;
    /** Fix 404: the document's round-off account (income or expense). Absent: 11046. */
    roundOffAccountCode?: string | null;
    /** Tax by component (India GST). Absent: one tax line on the pack's main tax account, as before. */
    taxSplit?: TaxComponentTotal[];
    /**
     * Fix 645 (General company, reverse charge, part of the input tax recovered): the tax that is not recovered. The caller has already
     * added it to the cost lines and the subtotal; the supplier is still owed the price only and only the rest is input tax.
     */
    rcCostShare?: number;
    /** Fix 647 (General company): the extra taxes inside vatAmount (standard bill), each posted on its own input account. */
    genExtras?: Array<{ name: string; input: string; amount: number }>;
  },
) {
  const kind = asVatKind(pur.vatKind);
  const vat = money(pur.vatAmount);
  const rcShare = kind === "REVERSE" ? money(pur.rcCostShare || 0) : 0;
  const taxable = money(pur.subtotal - (pur.discount || 0));
  const supplierTaxable = money(taxable - rcShare);
  const cash = isImmediatePay(pur.paymentMethod);
  const roundOff = money(pur.roundOffAmount || 0);
  const hasRound = Math.abs(roundOff) > moneyHalfUnit();
  const baseKind = kind === "STANDARD" ? "STANDARD" : kind === "REVERSE" ? "REVERSE" : kind === "EXEMPT" ? "EXEMPT" : "ZERO";
  const rounded = hasRound ? purchaseRoundPosting(supplierTaxable, vat, roundOff, baseKind) : null;
  if (rounded && pur.totalBeforeRoundOff != null && Math.abs(money(pur.totalBeforeRoundOff) - rounded.base) > 0.02) {
    throw new Error("Purchase total does not reconcile before round-off");
  }
  const apTotal = rounded
    ? rounded.party
    : (kind === "REVERSE" || kind === "ZERO" || kind === "EXEMPT" ? supplierTaxable : money(taxable + (kind === "STANDARD" ? vat : 0)) || money(pur.totalAmount));
  if (apTotal <= 0 && taxable <= 0) return null;
  const billDebit = pur.pettyExpenseCode || purchaseDebitCode((pur.chargeType as ChargeType) || "STOCK");
  const creditCode = cash ? await resolveCashCode(sql, pur.cashAccount, pur.paymentMethod, "out") : AC.AP;
  const expenseByCode = new Map<string, number>();
  const expenseByJob = new Map<string, { code: string; jobId: string; amount: number }>();
  const stockByJob = new Map<string, number>();
  let stockAmount = 0;
  const rows = pur.items || [];
  const anyJob = rows.some((row) => String(row.jobId || "").trim());
  if (rows.length && ((pur.chargeType as ChargeType) || "STOCK") === "STOCK") {
    for (const it of rows) {
      const amt = money(it.amount);
      if (amt <= 0) continue;
      const jobId = String(it.jobId || "").trim();
      if (!it.itemId) {
        stockAmount += amt;
        if (anyJob) stockByJob.set(jobId, money((stockByJob.get(jobId) || 0) + amt));
        continue;
      }
      let found: Array<{ expense_account?: string | null; is_service?: boolean; item_kind?: string | null }>;
      try {
        found = await sql.query(
          "select expense_account, is_service, item_kind from items where id = $1",
          [it.itemId],
        );
      } catch {
        try {
          found = await sql.query("select is_service from items where id = $1", [it.itemId]);
        } catch {
          found = [];
        }
      }
      const kindName = String(found[0]?.item_kind || (found[0]?.is_service ? "SERVICE" : "INVENTORY")).toUpperCase();
      const exp = String(found[0]?.expense_account || (kindName === "SERVICE" ? AC.PURCHASES : "")).trim();
      if (kindName === "SERVICE" && !exp) throw new Error("Choose an expense account for this service before posting the purchase.");
      if ((kindName === "EXPENSE" || kindName === "SERVICE") && exp) {
        if (kindName === "SERVICE") {
          const expense = await sql.query<{type:string;is_active:boolean}>("select type,is_active from accounts where code=$1",[exp]);
          if (!expense[0] || expense[0].type !== "EXPENSE" || expense[0].is_active === false) throw new Error("The service purchase account must be an active expense account.");
        }
        expenseByCode.set(exp, money((expenseByCode.get(exp) || 0) + amt));
        if (anyJob) {
          const key = `${exp}|${jobId}`;
          const prev = expenseByJob.get(key);
          expenseByJob.set(key, { code: exp, jobId, amount: money((prev?.amount || 0) + amt) });
        }
      } else {
        stockAmount += amt;
        if (anyJob) stockByJob.set(jobId, money((stockByJob.get(jobId) || 0) + amt));
      }
    }
    const assigned = money([...expenseByCode.values()].reduce((s, n) => s + n, 0) + stockAmount);
    const leftover = money(taxable - assigned);
    if (Math.abs(leftover) > moneyHalfUnit()) {
      const absorbed = money(stockAmount + leftover);
      if (absorbed >= -moneyHalfUnit() || !expenseByCode.size) {
        stockAmount = absorbed;
        if (anyJob) addBillLeftover(stockByJob, leftover);
      } else {
        // The header discount is bigger than the stock lines can take (a stock bill made only of expense items):
        // stock goes to nothing and the rest of the discount comes off the largest expense line, so the bill still balances.
        const top = [...expenseByCode.entries()].sort((a, b) => b[1] - a[1])[0];
        stockAmount = 0;
        stockByJob.clear();
        expenseByCode.set(top[0], money(top[1] + absorbed));
        if (anyJob) {
          const bucket = [...expenseByJob.values()].filter((b) => b.code === top[0]).sort((a, b) => b.amount - a.amount)[0];
          if (bucket) bucket.amount = money(bucket.amount + absorbed);
        }
      }
    }
  } else {
    stockAmount = taxable;
    if (anyJob) {
      for (const it of rows) {
        const jobId = String(it.jobId || "").trim();
        stockByJob.set(jobId, money((stockByJob.get(jobId) || 0) + money(it.amount)));
      }
      const assigned = money([...stockByJob.values()].reduce((s, n) => s + n, 0));
      const leftover = money(taxable - assigned);
      if (Math.abs(leftover) > moneyHalfUnit()) addBillLeftover(stockByJob, leftover);
    }
  }
  const lines: JournalLineInput[] = [];
  const stockNarration = billDebit === AC.FIXED ? "Fixed asset" : billDebit === AC.INVENTORY ? "Inventory" : "Purchases / COGS";
  if (anyJob && (stockByJob.size || expenseByJob.size)) {
    for (const [jobId, amt] of stockByJob) {
      if (amt > moneyHalfUnit()) lines.push({ code: billDebit, debit: amt, narration: stockNarration, jobId: jobId || null });
    }
    for (const bucket of expenseByJob.values()) {
      if (bucket.amount > moneyHalfUnit()) lines.push({ code: bucket.code, debit: bucket.amount, narration: "Non-stock / expense", jobId: bucket.jobId || null });
    }
  } else {
    if (stockAmount > moneyHalfUnit()) {
      lines.push({ code: billDebit, debit: stockAmount, narration: stockNarration });
    }
    for (const [code, amt] of expenseByCode) {
      if (amt > moneyHalfUnit()) lines.push({ code, debit: amt, narration: "Non-stock / expense" });
    }
  }
  if (!lines.length) {
    lines.push({
      code: billDebit,
      debit: taxable,
      narration: pur.pettyExpenseCode ? "Petty cash expense" : billDebit === AC.FIXED ? "Fixed asset" : billDebit === AC.INVENTORY ? "Inventory" : "Purchases / COGS",
    });
  }
  if (kind === "REVERSE" && vat > moneyHalfUnit()) {
    if (pur.taxSplit?.length) {
      assertSplitMatches(pur.taxSplit, "INPUT", vat, "purchase");
      assertSplitMatches(pur.taxSplit, "OUTPUT", vat, "purchase");
      lines.push(...componentTaxLines(pur.taxSplit, "INPUT", "debit", "Input"));
    } else {
      requireSplit("purchase");
      const recoveredRc = money(vat - rcShare);
      if (recoveredRc > moneyHalfUnit()) lines.push(...taxLine(AC.VAT_INPUT, "debit", recoveredRc, taxNarration("Input VAT reverse charge")));
    }
    lines.push({ code: creditCode, credit: rounded ? apTotal : supplierTaxable, narration: cash ? "Cash purchase" : "Accounts Payable" });
    if (pur.taxSplit?.length) lines.push(...componentTaxLines(pur.taxSplit, "OUTPUT", "credit", "Output reverse charge"));
    else {
      requireSplit("purchase");
      lines.push(...taxLine(AC.VAT_OUTPUT, "credit", vat, taxNarration("Output VAT reverse charge")));
    }
  } else {
    if (vat > moneyHalfUnit() && kind === "STANDARD") {
      if (pur.taxSplit?.length) {
        assertSplitMatches(pur.taxSplit, "INPUT", vat, "purchase");
        lines.push(...componentTaxLines(pur.taxSplit, "INPUT", "debit", "Input"));
      } else {
        requireSplit("purchase");
        const extras = (pur.genExtras || []).filter((x) => money(x.amount) > 0);
        const main = money(vat - extras.reduce((a, x) => a + money(x.amount), 0));
        if (main < -moneyHalfUnit()) throw new Error("The extra taxes are more than the bill tax. Nothing was saved.");
        if (main > moneyHalfUnit()) lines.push(...taxLine(AC.VAT_INPUT, "debit", main, taxNarration("Input VAT 5%")));
        for (const x of extras) lines.push({ code: x.input, debit: money(x.amount), narration: `Input ${x.name}` });
      }
    }
    lines.push({ code: creditCode, credit: apTotal, narration: cash ? "Cash purchase" : "Accounts Payable" });
  }
  if (rounded && rounded.roDebit > moneyHalfUnit()) {
    lines.push({ code: pur.roundOffAccountCode || AC.ROUND_OFF, debit: rounded.roDebit, narration: `Bill total round-off ${rounded.roDebit.toFixed(moneyDecimals())} — ${pur.purchaseNo}` });
  }
  if (rounded && rounded.roCredit > moneyHalfUnit()) {
    lines.push({ code: pur.roundOffAccountCode || AC.ROUND_OFF, credit: rounded.roCredit, narration: `Bill total round-off −${rounded.roCredit.toFixed(moneyDecimals())} — ${pur.purchaseNo}` });
  }
  return postJournalEntry(sql, {
    date: pur.purchaseDate,
    voucherType: "PURCHASE",
    refNo: pur.purchaseNo,
    narration: `${cash ? "Cash purchase" : "Purchase"} ${pur.purchaseNo}${pur.supplierName ? " — " + pur.supplierName : ""}`,
    sourceType: "Purchase",
    sourceId: pur.id,
    createdBy: pur.createdBy,
    lines,
  });
}

/** Bill rounding remainder: a plus goes to the untagged line; a minus comes off the largest job line, never a negative line. */
function addBillLeftover(stockByJob: Map<string, number>, leftover: number) {
  if (leftover > 0 || !stockByJob.size) {
    stockByJob.set("", money((stockByJob.get("") || 0) + leftover));
    return;
  }
  let key = "";
  let best = -Infinity;
  for (const [jobId, amt] of stockByJob) {
    if (amt > best) {
      best = amt;
      key = jobId;
    }
  }
  stockByJob.set(key, money(best + leftover));
}

export async function postCreditNoteJournal(
  sql: Sql,
  cn: {
    id: string;
    creditNoteNo: string;
    creditDate: string;
    amount: number;
    vatAmount: number;
    customerName?: string;
    createdBy?: string | null;
    cogs?: number;
    jobId?: string | null;
    jobShares?: Array<{ jobId?: string | null; net: number; cogs?: number }>;
    revenueLines?: Array<{ account?: string | null; jobId?: string | null; amount: number }>;
    roundOffAmount?: number | null;
    /** Fix 404: the linked invoice's round-off account. Absent: 11046. */
    roundOffAccountCode?: string | null;
    /** Tax by component (India GST), the same components as the linked invoice. Absent: one line as before. */
    taxSplit?: TaxComponentTotal[];
    /** Fix 642 (General company): the invoice the note belongs to; its tax is reversed on the accounts the invoice used. */
    taxLink?: NoteTaxLink | null;
  },
) {
  const total = money(cn.amount);
  const vat = money(cn.vatAmount || 0);
  const roundOff = money(cn.roundOffAmount || 0);
  const net = money(total - roundOff - vat);
  if (total <= 0) return null;
  const shareRows = cn.jobShares?.length
    ? cn.jobShares
    : [{ jobId: cn.jobId || "", net, cogs: money(cn.cogs || 0) }];
  const netAmount = net > 0 ? net : total;
  const revenue = (cn.revenueLines || [])
    .map((line) => ({
      code: String(line.account || "").trim(),
      jobId: String(line.jobId || "").trim(),
      amount: money(line.amount),
    }))
    .filter((line) => line.code && line.amount > (moneyHalfUnit() * 0.8));
  const revenueTotal = money(revenue.reduce((sum, line) => sum + line.amount, 0));
  if (revenue.length && Math.abs(revenueTotal - netAmount) > 0.02) {
    throw new Error("Credit note revenue does not reconcile to the taxable total");
  }
  const returnRemainder = money(netAmount - revenueTotal);
  if (revenue.length && Math.abs(returnRemainder) >= moneyHalfUnit()) {
    const largest = revenue.reduce((best, line) => (line.amount > best.amount ? line : best), revenue[0]);
    largest.amount = money(largest.amount + returnRemainder);
  }
  const lines: JournalLineInput[] = revenue.length
    ? revenue.map((line) => ({
        code: line.code,
        debit: line.amount,
        narration: "Sales return",
        jobId: line.jobId || null,
      }))
    : splitByJob(
        AC.SALES_RETURNS,
        netAmount,
        "Sales returns",
        "debit",
        shareRows.map((share) => ({ jobId: share.jobId, amount: share.net })),
      );
  if (vat > moneyHalfUnit()) {
    if (cn.taxSplit?.length) {
      assertSplitMatches(cn.taxSplit, "OUTPUT", vat, "credit note");
      lines.push(...componentTaxLines(cn.taxSplit, "OUTPUT", "debit", "Output reversal"));
    } else {
      requireSplit("credit note");
      lines.push(...await noteTaxLines(sql, cn.taxLink, AC.VAT_OUTPUT, "debit", vat, taxNarration("Output VAT reversal")));
    }
  }
  if (roundOff > moneyHalfUnit()) lines.push({ code: cn.roundOffAccountCode || AC.ROUND_OFF, debit: roundOff, narration: `Invoice total round-off reversal ${roundOff.toFixed(moneyDecimals())} — ${cn.creditNoteNo}` });
  if (roundOff < -moneyHalfUnit()) lines.push({ code: cn.roundOffAccountCode || AC.ROUND_OFF, credit: money(-roundOff), narration: `Invoice total round-off reversal −${money(-roundOff).toFixed(moneyDecimals())} — ${cn.creditNoteNo}` });
  lines.push({ code: AC.AR, credit: total, narration: "Accounts Receivable" });
  const cogs = money(shareRows.reduce((sum, share) => sum + money(share.cogs || 0), 0));
  if (cogs > moneyHalfUnit()) {
    lines.push({ code: AC.INVENTORY, debit: cogs, narration: "Stock returned" });
    for (const share of shareRows) {
      const part = money(share.cogs || 0);
      if (part > moneyHalfUnit()) lines.push({ code: AC.COGS, credit: part, narration: "COGS reversal", jobId: share.jobId || null });
    }
  }
  return postJournalEntry(sql, {
    date: cn.creditDate,
    voucherType: "CREDIT_NOTE",
    refNo: cn.creditNoteNo,
    narration: `Credit Note ${cn.creditNoteNo}${cn.customerName ? " — " + cn.customerName : ""}`,
    sourceType: "CreditNote",
    sourceId: cn.id,
    createdBy: cn.createdBy,
    lines,
  });
}

export async function postDebitNoteJournal(
  sql: Sql,
  dn: {
    id: string;
    debitNoteNo: string;
    debitDate: string;
    amount: number;
    vatAmount: number;
    supplierName?: string;
    createdBy?: string | null;
    chargeType?: string | null;
    jobId?: string | null;
    jobShares?: Array<{ jobId?: string | null; net: number; cogs?: number }>;
    roundOffAmount?: number | null;
    /** Fix 404: the linked bill's round-off account. Absent: 11046. */
    roundOffAccountCode?: string | null;
    /** Tax by component (India GST), the same components as the linked bill. Absent: one line as before. */
    taxSplit?: TaxComponentTotal[];
    /** Fix 642 (General company): the bill the note belongs to; its tax is reversed on the accounts the bill used. */
    taxLink?: NoteTaxLink | null;
    /** Fix 102 (UAE, Settings switch): reverse-charge VAT of the bill that this note takes back; posted as an input / output pair. */
    rcVatAmount?: number;
    /** Fix 654 (General company): the part of rcVatAmount that comes off the input tax; the rest comes off the cost. Absent: all. */
    rcRecoveredAmount?: number;
    /**
     * Fix 114: cost of the stock that left the layers for this note. The inventory account is credited with this cost, and the
     * difference to the note value goes to Purchase Returns, so the inventory ledger and the stock valuation stay equal.
     * Absent (a note that is not linked to a bill): the whole net is credited to inventory as before.
     */
    stockValue?: number;
  },
) {
  const total = money(dn.amount);
  const vat = money(dn.vatAmount || 0);
  const roundOff = money(dn.roundOffAmount || 0);
  const net = money(total - roundOff - vat);
  if (total <= 0) return null;
  const creditCode = purchaseDebitCode((dn.chargeType as ChargeType) || "STOCK");
  const shareRows = dn.jobShares?.length ? dn.jobShares : [{ jobId: dn.jobId || "", net, cogs: 0 }];
  const lines: JournalLineInput[] = [
    { code: AC.AP, debit: total, narration: "Accounts Payable" },
    ...splitByJob(
      creditCode,
      net > 0 ? net : total,
      "Purchase return",
      "credit",
      shareRows.map((share) => ({ jobId: share.jobId, amount: share.net })),
    ),
  ];
  if (vat > moneyHalfUnit()) {
    if (dn.taxSplit?.length) {
      assertSplitMatches(dn.taxSplit, "INPUT", vat, "debit note");
      lines.push(...componentTaxLines(dn.taxSplit, "INPUT", "credit", "Input reversal"));
    } else {
      requireSplit("debit note");
      lines.push(...await noteTaxLines(sql, dn.taxLink, AC.VAT_INPUT, "credit", vat, taxNarration("Input VAT reversal")));
    }
  }
  if (creditCode === AC.INVENTORY && dn.stockValue !== undefined && dn.stockValue !== null && net > 0) {
    const gap = money(net - money(dn.stockValue));
    if (gap > moneyHalfUnit()) {
      lines.push({ code: AC.INVENTORY, debit: gap, narration: "Purchase return — cost of stock returned" });
      lines.push({ code: AC.PURCHASE_RETURNS, credit: gap, narration: "Purchase return — difference to cost" });
    } else if (gap < -moneyHalfUnit()) {
      lines.push({ code: AC.INVENTORY, credit: money(-gap), narration: "Purchase return — cost of stock returned" });
      lines.push({ code: AC.PURCHASE_RETURNS, debit: money(-gap), narration: "Purchase return — difference to cost" });
    }
  }
  const rcVat = money(dn.rcVatAmount || 0);
  if (rcVat > moneyHalfUnit()) {
    // the bill posted Dr Input VAT / Cr Output VAT for the reverse charge; the note takes back the same share, so the pair stays equal
    lines.push(...await noteTaxLines(sql, dn.taxLink, AC.VAT_OUTPUT, "debit", rcVat, taxNarration("Output VAT reverse charge reversal")));
    const rcInput = dn.rcRecoveredAmount == null ? rcVat : Math.max(0, Math.min(rcVat, money(dn.rcRecoveredAmount)));
    if (rcInput > moneyHalfUnit()) lines.push(...await noteTaxLines(sql, dn.taxLink, AC.VAT_INPUT, "credit", rcInput, taxNarration("Input VAT reverse charge reversal")));
    const rcCost = money(rcVat - rcInput);
    if (rcCost > moneyHalfUnit()) lines.push({ code: creditCode, credit: rcCost, narration: taxNarration("Reverse charge tax not recovered, reversal"), ...(dn.jobId ? { jobId: dn.jobId } : {}) });
  }
  if (roundOff > moneyHalfUnit()) lines.push({ code: dn.roundOffAccountCode || AC.ROUND_OFF, credit: roundOff, narration: `Bill total round-off reversal ${roundOff.toFixed(moneyDecimals())} — ${dn.debitNoteNo}` });
  if (roundOff < -moneyHalfUnit()) lines.push({ code: dn.roundOffAccountCode || AC.ROUND_OFF, debit: money(-roundOff), narration: `Bill total round-off reversal −${money(-roundOff).toFixed(moneyDecimals())} — ${dn.debitNoteNo}` });
  return postJournalEntry(sql, {
    date: dn.debitDate,
    voucherType: "DEBIT_NOTE",
    refNo: dn.debitNoteNo,
    narration: `Debit Note ${dn.debitNoteNo}${dn.supplierName ? " — " + dn.supplierName : ""}`,
    sourceType: "DebitNote",
    sourceId: dn.id,
    createdBy: dn.createdBy,
    lines,
  });
}
