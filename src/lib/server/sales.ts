import { parseDocLayouts } from "@/lib/doc-layouts";
import { partyAddress, partyPhones } from "@/lib/party-contact";
import { quotationReference } from "@/lib/quotation-reference";
import { quotationReferenceOn } from "@/lib/server/quotation-reference-setting";
import { quotationFromRow, quotationTaxLines } from "@/lib/quotation";
import { relinkVoucherBalances, saveVoucherBalances, saveVoucherDefaultDescription, voucherPartyBalances, voucherPrintAllocations, voucherPrintDescription, type PreviousVoucherPosting } from "./voucher-print";
import { assertYearOpen } from "@/lib/year-open";
import { guardFiledPeriod } from "@/lib/server/filed-period";
import { assertEInvoiceNotSent, assertItemLines, einvoiceSwitchOn } from "@/lib/server/einvoice-lock";
import { recordCreator, settingsForDocument } from "@/lib/server/user-signature";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { assertUnlockedDocumentDelete } from "@/lib/locked-edit";
import { sqlListOrder } from "@/lib/list-order";
import { foundInRow, foundLines, ilikeAnd, lineSearch, listSearchSql, partyFoundSql, searchTerms } from "@/lib/list-search";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx, asNum, asStr, asDate } from "@/lib/app-db";
import { onceSchema } from "@/lib/schema-ready";
import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { boundedNoteVat, money, moneyHalfUnit } from "@/lib/money";
import { checkWithheld, parseWhtLines, plainDiscount, whtColumns, whtOfRow, whtTotal } from "@/lib/withholding";
import { savedSimpleReceipt, simpleReceiptApplies } from "@/lib/simple-receipt";
import { customerCoversSettle, customerTooLowMessage, isSmallLeftover, planSmallSettle, smallBalanceLimit } from "@/lib/small-balance";
import { creditedInvoiceLines, noteExtraShare, resolveNoteVat, returnedLines, stampNoteExtras } from "@/lib/server/note-vat";
import { noteVatNotice } from "@/lib/note-vat";
import { stampTaxFree, taxFreeCustomer } from "@/lib/server/tax-free";
import { localTodayISO } from "@/lib/utils";
import { INVOICE_RECEIPT, requireInvoiceReceipt, requireModule, writeAudit } from "@/lib/staff";
import { requireHiSec } from "@/lib/server/hi-sec";
import {
  AC,
  postCreditNoteJournal,
  postInvoiceJournal,
  postJournalEntry,
  postReceiptJournal,
  reverseJournalBySource,
} from "@/lib/journal";
import { applyStockOut, reverseStockRef, returnFromInvoice } from "@/lib/stock";
import { asPayMethod, docStatus, isImmediatePay } from "@/lib/vat";
import { allocateJvNo, getSettings, lineRows, insertRetryingDocNo, insertManualVoucherNo, isUniqueViolation, noteUsedDocNo, planDocumentNumber, sameDate, sameMoney, sameText, withDocSave } from "./helpers";
import { appendChequeToDescription, isChequeMethod, requireChequeDetails } from "@/lib/cheque-desc";
import { insideSave } from "@/lib/save-queue";
import { chequeSettlementInput, chequeVoucherRequest, wantsChequeSettlement, type ChequeSettlement } from "@/lib/cheque-settlement";
import { formatVoucherNo, isCashVoucherNo, isManualNumbering, replaceLeadingDocRef, resolveEditedVoucherNo } from "@/lib/voucher-no";
import { isSuperAdminId } from "@/lib/super-admin";
import { noteLinkProblem } from "@/lib/note-limits";
import { assertChequeNotFinished, assertPdcEditable, stampNewPdc } from "./pdc";
import { allocationCapMessage, allocationTotal, normalizeAllocations, type AllocLine } from "@/lib/allocations";
import { linkPaidEffect, unexplainedSettlement, type LinkDecision } from "@/lib/settlement-link";
import { partyAdvanceWarning } from "@/lib/party-overpay";
import { ensureAllocationEffects } from "@/lib/server/alloc-schema";
import { adjustJobBillingForCredit, archiveJobBillingForCredit, assertInvoiceJobCustomers, assertOpenJobs, commitJobBilling, jobAccess, restoreJobBilling, reverseJobBillingForInvoice } from "@/lib/server/jobs";
import { allocateNoteShares, changedJobIds, closedJobDrift, isMissingJobColumnError, preserveFrozenJobs, scaleJobShares, type JobLineRef } from "@/lib/job-engine";
import { jobIsOpen } from "@/lib/job-settings";
import { stampDocUnit } from "@/lib/server/item-catalog";
import { assertResolved, resolveDocumentLines, writeLineUnit, type SavedUnitSnap } from "@/lib/server/item-units";
import { unitsEquivalent } from "@/lib/item-units";
import { applyLineTaxes, applyTaxDefaults, assertTaxCodesUsable, resolveDocumentVat, stampItemTax, stampTaxNote, stampVatRate } from "./tax-rates";
import { genExtrasOf, stampGenExtras } from "./line-taxes";
import { stampIssueSnapshot, withGeneralTax } from "./general-print";
import { savedExtrasOf } from "@/lib/general-extras";
import { repairStoredLinePrices, saveExtraBreaks, stampDiscountIncl, stampInclRate } from "./line-taxes";
import { inclRateOf, inclusiveLineNets } from "@/lib/incl-vat-split";
import { deleteDocumentTax, deleteNoteTax, refreshDocumentTax, saveNoteTax } from "@/lib/tax/document-tax";
import { assertDocumentsReleased } from "@/lib/tax/released";
import { documentIssues } from "@/lib/tax/gst-integrity-db";
import { issueText } from "@/lib/tax/gst-integrity";
import { loadGstExtra } from "@/lib/server/gst-extra";
import { gstPrintExtras, notePlaceId, noteTaxPlan, saleTaxOpts, usesComponentTax, storedSaleSplit, placeStateCode, documentPlaceId, companyStateCode } from "@/lib/gst-context";
import { allocateByWeights } from "@/lib/tax/gst-split";
import { normalizeSupplyType, supplyProblem, type SupplyType } from "@/lib/tax/packs/in/export-supply";
import { copyPlace, stampPlace } from "./places";
import { ensurePlaces } from "@/lib/places-schema";
import { allocateCreditByAccount, groupRevenueCredits, SALES_ACCOUNT } from "@/lib/income-accounts";
import { ensureIncomeSchema, resolveSavedLineIncome } from "@/lib/server/income-accounts";
import { ensureRoundOffAccount, stampRoundOff } from "@/lib/round-off-schema";
import { normalizeRoundOffPolicy, resolveDocumentRoundOff, shareForReturn, type RoundRequest, type StoredRound } from "@/lib/round-off";
import { resolveInvoicePlaceSave, INVOICE_PLACE_REQUIRED } from "@/lib/places";
import { activeRegime, generalTax } from "@/lib/tax/meta";
import { proformaInvoiceVat } from "@/lib/tax-options";
import { assertCustomerChangeAllowed } from "@/lib/invoice-customer-lock";
import { auditCreditPass, creditLimitGate, PAID_WITH_INVOICE, type CreditPass } from "@/lib/server/credit-limit";
import { belowPaidError, belowPaidPolicy, invoiceCustomerEffect, invoiceExcessCredit, storedCustomerEffect } from "@/lib/invoice-below-paid";
import type { CreditReturnSource } from "@/lib/credit-note-entry";
import { dueDateFor } from "@/lib/payment-terms";
import { listShowSql, readListShow } from "@/lib/list-show";
import { creditWarningFor, partyTermsOf, stampDueDate } from "@/lib/payment-terms-schema";
import { auditEinvoiceSavedInvalid, einvoiceSaveCheckOn, einvoiceSaveGate } from "@/lib/server/einvoice-save-check";
import { creditVatLines, invoiceVatLines } from "@/lib/tax/packs/ae/pint-ae-sql";

async function closedJobIds(sql: Awaited<ReturnType<typeof appSql>>, ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return [];
  const placeholders = unique.map((_, index) => `$${index + 2}`).join(",");
  const rows = await sql.query<{ id: string; status: string }>(
    `select id, status from jobs where company_id = $1 and id in (${placeholders})`,
    ["company", ...unique],
  );
  return rows.filter((row) => !jobIsOpen(asStr(row.status))).map((row) => asStr(row.id));
}

async function activeDefaultPlaceId(sql: Awaited<ReturnType<typeof appSql>>) {
  await ensurePlaces(sql);
  const defaults = await sql.query<{ id: string }>(
    "select id from places_of_supply where is_default = true and coalesce(is_active, true) = true order by sort_order, name limit 1",
  ).catch(() => [] as { id: string }[]);
  return defaults[0] ? asStr(defaults[0].id) : "";
}

async function persistInvoicePlace(
  sql: Awaited<ReturnType<typeof appSql>>,
  invoiceId: string,
  isNew: boolean,
  storedId: string,
  data: Record<string, unknown>,
) {
  const fallback = await activeDefaultPlaceId(sql);
  const sent = Object.prototype.hasOwnProperty.call(data, "placeOfSupplyId");
  let customerPlace = "";
  if (isNew && data.customerId) {
    const rows = await sql.query<{ place_of_supply_id: string | null }>(
      "select place_of_supply_id from customers where id = $1",
      [String(data.customerId)],
    ).catch(() => [] as { place_of_supply_id: string | null }[]);
    customerPlace = rows[0]?.place_of_supply_id ? asStr(rows[0].place_of_supply_id) : "";
  }
  const decision = resolveInvoicePlaceSave({
    isNew,
    storedId,
    requestedId: sent ? String(data.placeOfSupplyId || "") : "",
    sent,
    customerPlaceId: customerPlace,
    defaultId: fallback,
  });
  // Fix 639: a General company has no places of supply (no emirates or states), so none is required.
  if (decision.blocked && !(await isGeneralBooks(sql))) throw new Error(INVOICE_PLACE_REQUIRED);
  if (!decision.write || !decision.id) return;
  await stampPlace(sql, "invoices", invoiceId, decision.id);
}

/** Fix 658: a General company needs no place of supply. Read from the books themselves, not only the window's remembered regime. */
async function isGeneralBooks(sql: Awaited<ReturnType<typeof appSql>>): Promise<boolean> {
  if (activeRegime() === "GEN") return true;
  const rows = await sql.query<{ r: string | null }>("select tax_regime as r from settings where id = 'company'").catch(() => [] as { r: string | null }[]);
  return String(rows[0]?.r || "").trim().toUpperCase() === "GEN";
}

async function creditJobSplit(
  sql: Awaited<ReturnType<typeof appSql>>,
  invoiceId: string | null,
  net: number,
  cogs: number,
  fallbackJob: string,
) {
  if (!invoiceId) {
    return {
      jobId: fallbackJob,
      shares: [{ jobId: fallbackJob, net, cogs }],
      revenue: [],
    };
  }
  let rows: Record<string, unknown>[];
  try {
    rows = await sql.query<Record<string, unknown>>(
      "select job_id, amount from invoice_items where invoice_id = $1",
      [invoiceId],
    );
  } catch (err) {
    if (!isMissingJobColumnError(err)) throw err;
    return { jobId: fallbackJob, shares: [{ jobId: fallbackJob, net, cogs }], revenue: [] };
  }
  const shares = allocateNoteShares(
    rows.map((row) => ({ jobId: row.job_id ? asStr(row.job_id) : "", amount: asNum(row.amount) })),
    net,
    cogs,
  );
  const ids = [...new Set(shares.map((share) => share.jobId).filter(Boolean))];
  let revenue: Array<{ account: string; jobId: string; amount: number }>;
  try {
    const detailed = await sql.query<Record<string, unknown>>(
      "select job_id, amount, income_account from invoice_items where invoice_id = $1",
      [invoiceId],
    );
    revenue = allocateCreditByAccount(
      detailed.map((row) => ({
        jobId: row.job_id ? asStr(row.job_id) : "",
        account: row.income_account ? asStr(row.income_account) : SALES_ACCOUNT,
        amount: asNum(row.amount),
      })),
      net,
    );
  } catch (err) {
    if (!isMissingJobColumnError(err) && !/income_account/i.test(err instanceof Error ? err.message : String(err))) throw err;
    revenue = allocateCreditByAccount(
      rows.map((row) => ({ jobId: row.job_id ? asStr(row.job_id) : "", account: SALES_ACCOUNT, amount: asNum(row.amount) })),
      net,
    );
  }
  return { jobId: ids.length === 1 ? ids[0] : "", shares, revenue };
}

function isoStamp(value: unknown): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

function mapInvoice(row: Record<string, unknown>) {
  return {
    id: asStr(row.id),
    createdAt: isoStamp(row.created_at),
    invoiceNo: asStr(row.invoice_no),
    invoiceDate: asStr(row.invoice_date).slice(0, 10),
    customerId: asStr(row.customer_id),
    doNo: row.do_no ? asStr(row.do_no) : "",
    doDate: row.do_date ? asStr(row.do_date).slice(0, 10) : "",
    poNo: row.po_no ? asStr(row.po_no) : "",
    terms: asStr(row.terms),
    salesPerson: row.sales_person ? asStr(row.sales_person) : "",
    subtotal: asNum(row.subtotal),
    discount: asNum(row.discount),
    discountIncl: inclRateOf(row.discount_incl), // Fix 487: the discount as typed incl. VAT (null = ordinary)
    vatAmount: asNum(row.vat_amount),
    totalAmount: asNum(row.total_amount),
    paidAmount: asNum(row.paid_amount),
    balance: asNum(row.balance),
    status: asStr(row.status),
    notes: row.notes ? asStr(row.notes) : "",
    paymentTerms: row.payment_terms ? asStr(row.payment_terms) : "",
    dueDate: row.due_date ? asStr(row.due_date).slice(0, 10) : "",
    paymentMethod: asStr(row.payment_method || "CREDIT"),
    vatKind: asStr(row.vat_kind || "STANDARD"),
    vatRatePct: row.vat_rate_pct == null || row.vat_rate_pct === "" ? null : asNum(row.vat_rate_pct),
    taxRateId: row.tax_rate_id ? asStr(row.tax_rate_id) : "",
    placeOfSupplyId: row.place_of_supply_id ? asStr(row.place_of_supply_id) : "",
    placeOfSupplyName: row.place_of_supply_name ? asStr(row.place_of_supply_name) : "",
    supplyType: asStr(row.supply_type),
    cashAccount: row.cash_account ? asStr(row.cash_account) : "",
    creditAmount: asNum(row.credit_amount),
    customerCode: row.customer_code ? asStr(row.customer_code) : "",
    customerName: row.customer_name ? asStr(row.customer_name) : "",
    customerNameAr: row.customer_name_ar ? asStr(row.customer_name_ar) : "",
    customerPhone: partyPhones(row, ", "),
    customerTrn: row.trn ? asStr(row.trn) : "",
    customerAddress: partyAddress(row.address, row.party_city),
    proformaId: row.proforma_id ? asStr(row.proforma_id) : "",
    proformaNo: row.proforma_no_src ? asStr(row.proforma_no_src) : "",
    roundOffEnabled: row.round_off_enabled === true,
    roundOffAppliedBy: asStr(row.round_off_applied_by || "NONE"),
    roundOffMethod: asStr(row.round_off_method || "OFF"),
    roundOffIncrement: row.round_off_increment == null || row.round_off_increment === "" ? null : asNum(row.round_off_increment),
    roundOffAmount: asNum(row.round_off_amount),
    totalBeforeRoundOff: row.total_before_round_off == null || row.total_before_round_off === "" ? null : asNum(row.total_before_round_off),
  };
}

async function loadInvoiceItems(sql: Awaited<ReturnType<typeof appSql>>, invoiceId: string) {
  const rows = await sql.query<Record<string, unknown>>(
    `select ii.*, it.name_ar as item_name_ar, it.code as item_code, coalesce(nullif(ii.unit_label, ''), it.unit) as item_unit, to_jsonb(it)->>'hsn_code' as item_hsn
     from invoice_items ii
     left join items it on it.id = ii.item_id
     where ii.invoice_id = $1
     order by ii.sort_order`,
    [invoiceId],
  );
  return rows.map((r) => ({
    id: asStr(r.id),
    itemId: r.item_id ? asStr(r.item_id) : null,
    description: asStr(r.description),
    extraDesc: r.extra_desc ? asStr(r.extra_desc) : "",
    nameAr: r.item_name_ar ? asStr(r.item_name_ar) : "",
    code: r.item_code ? asStr(r.item_code) : "",
    unit: r.item_unit ? asStr(r.item_unit) : "",
    // Fix 440: the item's HS code (UAE extra column); India overwrites it with its own HSN / SAC lookup
    hsnCode: r.item_hsn ? asStr(r.item_hsn) : "",
    unitFactor: r.unit_factor == null || r.unit_factor === "" ? null : asNum(r.unit_factor),
    quantity: asNum(r.quantity),
    unitPrice: asNum(r.unit_price),
    /** Fix 487: the rate incl. VAT the line was typed with (null = an ordinary line). */
    unitPriceIncl: inclRateOf(r.unit_price_incl),
    amount: asNum(r.amount),
    vatAmount: asNum(r.vat_amount),
    taxRateId: r.tax_rate_id ? asStr(r.tax_rate_id) : "",
    jobId: r.job_id ? asStr(r.job_id) : "",
    incomeAccount: r.income_account ? asStr(r.income_account) : "",
    incomeSource: r.income_source ? asStr(r.income_source) : "",
  }));
}

async function loadInvoiceDocBase(sql: Awaited<ReturnType<typeof appSql>>, id: string) {
  const rows = await sql.query<Record<string, unknown>>(
    `select i.*, c.customer_code, c.name as customer_name, c.name_ar as customer_name_ar, c.phone1, c.phone2, c.trn, c.address, to_jsonb(c)->>'city' as party_city, c.balance as customer_balance
     from invoices i join customers c on c.id = i.customer_id where i.id = $1`,
    [id],
  );
  if (!rows[0]) throw new Error("Invoice not found");
  const items = await loadInvoiceItems(sql, id);
  if (usesComponentTax()) {
    // India GST: the print shows the tax by component and the HSN / SAC of each item.
    const extra = await gstPrintExtras(sql, id, items.map((it) => it.itemId));
    // Fix 88: a final GST print needs complete, reconciled tax details; otherwise the print shows why it is blocked.
    const gstIntegrity = (await documentIssues(sql, "invoice", id)).map(issueText);
    return {
      ...mapInvoice(rows[0]),
      gstIntegrity,
      items: items.map((it) => ({ ...it, hsnCode: (it.itemId && extra.hsnByItem[it.itemId]) || "", taxParts: extra.partsByLine[it.id] || [] })),
      taxLines: extra.taxLines,
      placeOfSupplyCode: extra.placeCode,
      gstExtra: await loadGstExtra(sql, "invoice", id),
      customerBalance: asNum(rows[0].customer_balance),
    };
  }
  if (activeRegime() === "GEN") {
    // Fix 651: the issue snapshot for reprints
    const head = rows[0];
    return {
      ...mapInvoice(head),
      items,
      customerBalance: asNum(head.customer_balance),
      ...(head.issue_snapshot ? { issueSnapshot: asStr(head.issue_snapshot) } : {}),
    };
  }
  return { ...mapInvoice(rows[0]), items, customerBalance: asNum(rows[0].customer_balance) };
}

/** Fix 673: the date the paid stamp prints = the date of the last receipt that settled the invoice (receipts that bounced or were cancelled do not count); an invoice paid at the sale has no receipt, so its own date is used. */
async function loadInvoiceDoc(sql: Awaited<ReturnType<typeof appSql>>, id: string) {
  const doc = await loadInvoiceDocBase(sql, id);
  if (String((doc as { status?: unknown }).status || "").toUpperCase() !== "PAID") return doc;
  const rows = await sql.query<{ last_date: unknown }>(
    `select max(r.receipt_date) as last_date from receipts r
     where (r.invoice_id = $1 or r.id in (select receipt_id from receipt_allocations where invoice_id = $1))
       and coalesce(r.pdc_status, '') not in ('BOUNCED', 'CANCELLED')`,
    [id],
  ).catch(() => [] as { last_date: unknown }[]);
  const last = rows[0]?.last_date ? asDate(rows[0].last_date) : "";
  return { ...doc, paidOn: last || String((doc as { invoiceDate?: unknown }).invoiceDate || "") };
}

async function loadProformaDoc(sql: Awaited<ReturnType<typeof appSql>>, id: string) {
  const rows = await sql.query<Record<string, unknown>>(
    `select p.*, c.customer_code, c.name as customer_name, c.name_ar as customer_name_ar, c.phone1, c.phone2, c.trn, c.address, to_jsonb(c)->>'city' as party_city
     from proformas p join customers c on c.id = p.customer_id where p.id = $1`,
    [id],
  );
  if (!rows[0]) throw new Error("Proforma not found");
  const items = await sql.query<Record<string, unknown>>(
    `select pi.*, it.name_ar as item_name_ar, it.code as item_code, coalesce(nullif(pi.unit_label, ''), it.unit) as item_unit
     from proforma_items pi
     left join items it on it.id = pi.item_id
     where pi.proforma_id = $1
     order by pi.sort_order`,
    [id],
  );
  return {
    id: asStr(rows[0].id),
    proformaNo: asStr(rows[0].proforma_no),
    proformaDate: asStr(rows[0].proforma_date).slice(0, 10),
    customerId: asStr(rows[0].customer_id),
    customerCode: asStr(rows[0].customer_code),
    customerName: asStr(rows[0].customer_name),
    customerNameAr: rows[0].customer_name_ar ? asStr(rows[0].customer_name_ar) : "",
    customerPhone: partyPhones(rows[0]),
    customerTrn: rows[0].trn ? asStr(rows[0].trn) : "",
    customerAddress: partyAddress(rows[0].address, rows[0].party_city),
    terms: asStr(rows[0].terms),
    salesPerson: rows[0].sales_person ? asStr(rows[0].sales_person) : "",
    subtotal: asNum(rows[0].subtotal),
    discount: asNum(rows[0].discount),
    discountIncl: inclRateOf(rows[0].discount_incl), // Fix 487
    vatAmount: asNum(rows[0].vat_amount),
    totalAmount: asNum(rows[0].total_amount),
    notes: rows[0].notes ? asStr(rows[0].notes) : "",
    status: asStr(rows[0].status),
    vatRatePct: rows[0].vat_rate_pct == null || rows[0].vat_rate_pct === "" ? null : asNum(rows[0].vat_rate_pct),
    taxRateId: rows[0].tax_rate_id ? asStr(rows[0].tax_rate_id) : "",
    placeOfSupplyId: rows[0].place_of_supply_id ? asStr(rows[0].place_of_supply_id) : "",
    placeOfSupplyName: rows[0].place_of_supply_name ? asStr(rows[0].place_of_supply_name) : "",
    supplyType: asStr(rows[0].supply_type),
    items: items.map((r) => ({
      id: asStr(r.id),
      itemId: r.item_id ? asStr(r.item_id) : null,
      description: asStr(r.description),
      extraDesc: r.extra_desc ? asStr(r.extra_desc) : "",
      nameAr: r.item_name_ar ? asStr(r.item_name_ar) : "",
      quantity: asNum(r.quantity),
      unitPrice: asNum(r.unit_price),
      unitPriceIncl: inclRateOf(r.unit_price_incl), // Fix 487
      amount: asNum(r.amount),
      vatAmount: asNum(r.vat_amount),
      taxRateId: r.tax_rate_id ? asStr(r.tax_rate_id) : "",
      code: r.item_code ? asStr(r.item_code) : "",
      unit: r.item_unit ? asStr(r.item_unit) : "",
      unitFactor: r.unit_factor == null || r.unit_factor === "" ? null : asNum(r.unit_factor),
    })),
  };
}

async function loadUnitSnaps(sql: Awaited<ReturnType<typeof appSql>>, table: "invoice_items" | "proforma_items" | "quotation_items", parentColumn: string, parentId: string): Promise<SavedUnitSnap[]> {
  try {
    const rows = await sql.query<Record<string, unknown>>(
      `select id, unit_label, unit_factor from ${table} where ${parentColumn} = $1`,
      [parentId],
    );
    return rows.map((row) => ({
      id: asStr(row.id),
      unit: row.unit_label ? asStr(row.unit_label) : "",
      factor: row.unit_factor == null || row.unit_factor === "" ? null : asNum(row.unit_factor),
    }));
  } catch {
    return [];
  }
}

async function applyInvoiceLines(
  sql: Awaited<ReturnType<typeof appSql>>,
  id: string,
  invoiceNo: string,
  invoiceDate: string,
  items: ReturnType<typeof lineRows>,
  opts?: { blockNegative?: boolean; saved?: SavedUnitSnap[] },
) {
  const snaps = assertResolved(await resolveDocumentLines(
    sql,
    items.map((it) => ({ id: it.id, itemId: it.itemId, quantity: it.quantity, unitCode: it.unitCode })),
    opts?.saved || [],
  ));
  let cogs = 0;
  const shares: Array<{ jobId: string; net: number; cogs: number }> = [];
  // Stock sold above what is on hand is a shortage: its cost of sales is provisional until stock arrives (Fix 120).
  const provisional: Array<{ name: string; qty: number }> = [];
  for (const [index, it] of items.entries()) {
    const snap = snaps[index];
    let lineCogs = 0;
    if (it.itemId && snap.baseQty > 0) {
      lineCogs = await applyStockOut(sql, it.itemId, snap.baseQty, invoiceNo, invoiceDate, "Tax invoice", {
        blockNegative: Boolean(opts?.blockNegative),
        sourceType: "Tax invoice",
        sourceId: id,
        trackShortage: true,
        onShortage: (short) => {
          provisional.push({ name: it.description || "Item", qty: short.qty });
        },
      });
      cogs += lineCogs;
    }
    const lineId = nid();
    const params = [lineId, id, it.itemId, it.description, it.extraDesc, it.quantity, it.unitPrice, it.amount, it.vatAmount, it.sort, it.jobId || null, it.incomeAccount || null, it.incomeSource || null, snap.unit || null, snap.factor, snap.baseQty, it.taxRateId || null, it.taxName || null, it.taxPercent ?? null];
    try {
      await sql.query(
        `insert into invoice_items (
          id, invoice_id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, sort_order, job_id, income_account, income_source,
          unit_label, unit_factor, base_qty, tax_rate_id, tax_rate_name, tax_rate_value
        ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        params,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!isMissingJobColumnError(err) && !/income_account|income_source|unit_label|unit_factor|base_qty|tax_rate_/i.test(msg)) throw err;
      await ensureIncomeSchema(sql);
      await sql.query("alter table invoice_items add column if not exists job_id text");
      await sql.query(
        `insert into invoice_items (id, invoice_id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, sort_order, job_id, income_account, income_source)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        params.slice(0, 13),
      );
      await stampDocUnit(sql, "invoice_items", lineId, it.itemId);
      await writeLineUnit(sql, "invoice_items", lineId, snap);
      await stampItemTax(sql, "invoice_items", lineId, it);
    }
    await stampTaxNote(sql, "invoice_items", lineId, it.taxNote); // Fix 650: the reason for a hand-chosen tax code
    await stampInclRate(sql, "invoice_items", lineId, it.unitPriceIncl);
    shares.push({ jobId: it.jobId || "", net: it.amount, cogs: money(lineCogs) });
  }
  return { cogs: money(cogs), shares, provisional };
}

/**
 * Fix 705: indexes for the Invoices list. The first matches its default order (newest date, then newest entry), so the newest
 * 200 invoices are read straight from the index instead of sorting every invoice; the other two serve the lock lookup.
 * Only speed-ups: if one cannot be made (an older or locked database), the list works exactly as before.
 */
async function ensureInvoiceListIndexes(sql: Sql) {
  for (const ddl of [
    "create index if not exists invoices_list_order_idx on invoices (invoice_date desc nulls last, created_at desc nulls last, id)",
    "create index if not exists receipts_invoice_idx on receipts (invoice_id)",
    "create index if not exists credit_notes_invoice_idx on credit_notes (invoice_id)",
  ]) {
    await sql.query(ddl).catch(() => undefined);
  }
}

const INVOICE_LINES = { table: "invoice_items", owner: "invoice_id" } as const;

export const listInvoices = createServerFn({ method: "GET", name: "sales.listInvoices" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; sortBy?: string; sortDir?: string; customerId?: string; show?: string; today?: string }) => ({
    q: String(d?.q ?? ""),
    sortBy: String(d?.sortBy ?? ""),
    sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const,
    customerId: String(d?.customerId ?? "").trim(),
    ...readListShow(d?.show, d?.today),
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "view");
    await onceSchema(sql, "invoice-list-indexes", () => ensureInvoiceListIndexes(sql));
    const found = data.q.trim() ? `, ${partyFoundSql("c")}` : "";
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      invoice: { sql: "i.invoice_no", kind: "doc" },
      date: { sql: "i.invoice_date", kind: "date" },
      customer: { sql: "c.name", kind: "text" },
      total: { sql: "i.total_amount", kind: "number" },
      balance: { sql: "i.balance", kind: "number" },
      status: { sql: "i.status", kind: "status" },
    }, "i.invoice_date desc nulls last, i.created_at desc nulls last, i.id asc");
    // Fix 941: also the customer's city, address, emirate, contact person and phone digits
    const party = { kind: "customer", id: "i.customer_id" } as const;
    const rich = listSearchSql(data.q, {
      text: ["i.invoice_no", "i.status", "i.notes", "p.proforma_no", "to_jsonb(i)->>'do_no'", "to_jsonb(i)->>'po_no'"],
      dates: ["i.invoice_date"], amounts: ["i.total_amount", "i.balance"], party, more: lineSearch(INVOICE_LINES, "i.id"), // Fix 942: also by item
    });
    const plain = listSearchSql(data.q, { text: ["i.invoice_no", "i.status"], dates: ["i.invoice_date"], amounts: ["i.total_amount"], party });
    const withCustomer = (found: { clause: string; params: unknown[] }) => {
      const params = data.customerId ? [...found.params, data.customerId] : found.params;
      const bits = [found.clause, data.customerId ? `i.customer_id = $${params.length}` : "", listShowSql(data, "i", "invoice_date")];
      return { clause: bits.filter(Boolean).join(" and "), params };
    };
    const richScoped = withCustomer(rich);
    const plainScoped = withCustomer(plain);
    let rows: Record<string, unknown>[];
    try {
      rows = await sql.query<Record<string, unknown>>(
        `select i.*, c.customer_code, c.name as customer_name, c.phone1, p.proforma_no as proforma_no_src${found}
         from invoices i join customers c on c.id = i.customer_id
         left join proformas p on p.id = i.proforma_id
         ${richScoped.clause ? `where ${richScoped.clause}` : ""}
         order by ${order} limit 200`,
        richScoped.params,
      );
    } catch {
      rows = await sql.query<Record<string, unknown>>(
        `select i.*, c.customer_code, c.name as customer_name, c.phone1${found}
         from invoices i join customers c on c.id = i.customer_id
         ${plainScoped.clause ? `where ${plainScoped.clause}` : ""}
         order by ${order} limit 200`,
        plainScoped.params,
      );
    }
    const items = await foundLines(sql, INVOICE_LINES, rows.map((row) => asStr(row.id)), data.q);
    const einvoiceOn = await einvoiceSwitchOn(sql);
    let lastId = "";
    const locked = new Set<string>();
    try {
      const last = await sql.query<{ id: string }>(
        "select id from invoices order by created_at desc, invoice_no desc limit 1",
      );
      lastId = last[0] ? asStr(last[0].id) : "";
      // Fix 705: look up locks only for the invoices on this page (up to 200), not every receipt and credit note in the books.
      const shownIds = rows.map((row) => asStr(row.id));
      const locks = shownIds.length ? await sql.query<{ invoice_id: string }>(
        `select invoice_id from receipts where invoice_id = any($1::text[])
         union
         select invoice_id from credit_notes where invoice_id = any($1::text[])`,
        [shownIds],
      ) : [];
      for (const r of locks) locked.add(asStr(r.invoice_id));
    } catch {
      /* flags stay empty; deleteInvoice still enforces */
    }
    return rows.map((row) => {
      const invoice = mapInvoice(row);
      return {
        ...invoice,
        einvoice: {
          provider: asStr(row.einvoice_provider),
          status: asStr(row.einvoice_status),
          taxStatus: asStr(row.einvoice_tax_status),
          accepted: Boolean(row.einvoice_entry_id),
          locked: einvoiceOn && Boolean(row.einvoice_sent_at),
        },
        lockedByTransaction: locked.has(invoice.id),
        isLastInvoice: Boolean(lastId) && invoice.id === lastId,
        found: [...foundInRow(data.q, row, [["Notes", row.notes], ["Proforma", row.proforma_no_src], ["DO number", row.do_no], ["PO number", row.po_no]]), ...(items.get(asStr(row.id)) || [])],
      };
    });
  });

export const getInvoice = createServerFn({ method: "GET", name: "sales.getInvoice" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "view");
    const doc = await loadInvoiceDoc(sql, data.id);
    const settings = await getSettings(sql);
    const receipts = await sql.query<{ receipt_no: string }>(
      "select receipt_no from receipts where invoice_id = $1 order by receipt_date, id",
      [data.id],
    );
    return { ...doc, settings, receiptVoucherNos: receipts.map((row) => row.receipt_no) };
  });

/** Read-only copy payload. Does not insert, number, or post. */
export const invoiceCopySource = createServerFn({ method: "GET", name: "sales.invoiceCopySource" })
  .middleware([authMiddleware])
  .validator((d: { id: string; customerId?: string }) => ({
    id: String(d?.id || "").trim(),
    customerId: String(d?.customerId || "").trim(),
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "view");
    if (!data.id) throw new Error("Invoice not found");
    const doc = await loadInvoiceDoc(sql, data.id);
    if (data.customerId && data.customerId !== doc.customerId) {
      throw new Error("This invoice belongs to a different customer.");
    }
    return {
      sourceId: doc.id,
      sourceNo: doc.invoiceNo,
      customerId: doc.customerId,
      customerCode: doc.customerCode,
      customerName: doc.customerName,
      customerPhone: doc.customerPhone,
      customerTrn: doc.customerTrn,
      customerAddress: doc.customerAddress,
      taxRateId: doc.taxRateId,
      vatKind: doc.vatKind,
      vatRatePct: doc.vatRatePct,
      discount: doc.discount,
      terms: doc.terms,
      paymentTerms: doc.paymentTerms,
      salesPerson: doc.salesPerson,
      items: doc.items.map((it) => ({
        itemId: it.itemId,
        description: it.description,
        extraDesc: it.extraDesc,
        unit: it.unit,
        quantity: it.quantity,
        unitPrice: it.unitPrice,
        unitPriceIncl: it.unitPriceIncl, // Fix 487
        taxRateId: it.taxRateId,
        jobId: it.jobId,
        incomeAccount: it.incomeAccount,
        incomeSource: it.incomeSource,
      })),
    };
  });

function roundRequest(data: Record<string, unknown>): RoundRequest | null {
  if (!data.roundOff || typeof data.roundOff !== "object") return null;
  const row = data.roundOff as Record<string, unknown>;
  return {
    enabled: row.enabled === true,
    method: String(row.method || ""),
    increment: row.increment == null || row.increment === "" ? null : Number(row.increment),
    amount: Number(row.amount || 0),
  };
}

function storedRound(row: Record<string, unknown>): StoredRound {
  return {
    enabled: row.round_off_enabled === true,
    appliedBy: asStr(row.round_off_applied_by || ""),
    method: asStr(row.round_off_method || "OFF"),
    increment: row.round_off_increment == null || row.round_off_increment === "" ? null : asNum(row.round_off_increment),
    amount: asNum(row.round_off_amount),
    before: row.total_before_round_off == null || row.total_before_round_off === "" ? null : asNum(row.total_before_round_off),
    final: asNum(row.total_amount),
    accountCode: asStr(row.round_off_account_code || ""),
  };
}

/** invoices.excess_credit (added by books repair / migration 0059): credit kept for the customer when an invoice is edited below the amount received. */
let excessColumnSeen = false;
async function excessCreditReady(sql: Awaited<ReturnType<typeof appSql>>): Promise<boolean> {
  if (excessColumnSeen) return true;
  try {
    await sql.query("select excess_credit from invoices limit 0");
    excessColumnSeen = true;
    return true;
  } catch {
    return false;
  }
}

export const saveInvoice = createServerFn({ method: "POST", name: "sales.saveInvoice" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    assertDocumentsReleased("Saving a tax invoice");
    const editId = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "invoices", editId ? "edit" : "add");
    await ensureIncomeSchema(sql);
    const customerId = String(data.customerId || "");
    if (!customerId) throw new Error("Please select a customer");
    let items = lineRows(Array.isArray(data.items) ? (data.items as never[]) : []);
    if (!items.length) throw new Error("Please add at least one item with description");
    await assertItemLines(sql, items); // Fix 270: with e-invoicing on, every line is an item from the list
    if (!(await activeDefaultPlaceId(sql)) && !(await isGeneralBooks(sql))) throw new Error(INVOICE_PLACE_REQUIRED);

    let subtotal = money(items.reduce((s, i) => s + i.amount, 0));
    let discount = money(data.discount);
    const chosen = await resolveDocumentVat(sql, "invoices", editId, String(data.taxRateId || ""), String(data.vatKind || ""));
    // Fix 956 (General): an invoice without tax for a tax-free customer: no line takes a taxed code from the customer or the item
    const taxFree = chosen.kind === "EXEMPT" ? await taxFreeCustomer(sql, customerId, String(data.invoiceDate || localTodayISO())) : null;
    if (taxFree && !editId) for (const item of items) item.taxRateId = "";
    if (!editId && !taxFree) await applyTaxDefaults(sql, "sales", customerId, items); // Fix 650: customer / item default codes (General), new invoices only
    // Fix 646: a General company's tax codes must be valid on the invoice date and meant for sales
    await assertTaxCodesUsable(sql, "sales", String(data.invoiceDate || localTodayISO()), [chosen.taxRateId, ...items.map((it) => (it as { taxRateId?: string | null }).taxRateId)]);
    const priced = await applyLineTaxes(sql, items, chosen, discount, "sale", { ...await saleTaxOpts(sql, "invoices", editId, data, customerId, String(data.invoiceDate || localTodayISO())), saved: { table: "invoices", id: editId }, discountIncl: data.discountIncl });
    if (priced.inclusive) {
      // Fix 487: VAT-inclusive lines - the net amounts and the net discount come from the agreed gross (incl-vat-split.ts)
      subtotal = priced.subtotal;
      discount = priced.netDiscount;
    }
    const vatKind = priced.kind;
    const vatAmount = priced.vatAmount;
    // India GST: export / SEZ supply type (Fix 100). An edit that does not send it keeps the stored one.
    let supplyType: SupplyType = "";
    if (usesComponentTax()) {
      const storedSupply = editId
        ? normalizeSupplyType((await sql.query<{ supply_type: string | null }>("select supply_type from invoices where id = $1", [editId]).catch(() => []))[0]?.supply_type)
        : "";
      supplyType = Object.prototype.hasOwnProperty.call(data, "supplyType") ? normalizeSupplyType(data.supplyType) : storedSupply;
      const placeCode = await placeStateCode(sql, await documentPlaceId(sql, "invoices", editId, data, customerId));
      const buyer = await sql.query<{ trn: string | null }>("select trn from customers where id = $1", [customerId]);
      const switchRow = await sql.query<{ gst_export_enabled: boolean | null; gst_sez_same_state: boolean | null }>("select gst_export_enabled, gst_sez_same_state from settings where id = 'company'").catch(() => []);
      const problem = supplyProblem({
        type: supplyType, enabled: switchRow[0]?.gst_export_enabled === true, hadType: storedSupply, kind: vatKind, taxTotal: vatAmount,
        placeCode, companyState: await companyStateCode(sql), buyerGstin: asStr(buyer[0]?.trn), sezSameState: switchRow[0]?.gst_sez_same_state === true,
      });
      if (problem) throw new Error(problem);
    }
    const beforeRound = priced.totalAmount;
    let totalAmount = beforeRound;
    if (totalAmount < -0.0001) throw new Error("Invoice total cannot be negative");
    const invoiceDate = String(data.invoiceDate || localTodayISO());
    await assertYearOpen(sql, invoiceDate, "an invoice", { table: "invoices", column: "invoice_date", id: editId });
    // Paid now posts a credit invoice and its linked receipt in the same transaction, like the cheque flow.
    const chequeSale = wantsChequeSettlement(data.paymentMethod, !editId);
    const requestedMethod = asPayMethod(data.paymentMethod);
    const settleNow = !editId && data.settleNow === true && isImmediatePay(requestedMethod);
    const voucherSale = chequeSale || settleNow;
    let chequePlan: ChequeSettlement | null = null;
    if (chequeSale) {
      const planned = chequeSettlementInput("sales", data);
      if ("error" in planned) throw new Error(planned.error);
      chequePlan = planned;
    }
    if (voucherSale) await requireInvoiceReceipt(sql, context.userId); // Fix 860: no Receipts right needed for the invoice's own receipt
    const cashAccount = voucherSale ? "" : String(data.cashAccount || "");
    const paymentTerms = String(data.paymentTerms || data.terms || "AS AGREED");
    // Fix 406: the due date (typed, else from the terms text, else the customer's credit days); checked before anything is written.
    const customerTerms = await partyTermsOf(sql, "customers", customerId);
    const dueDate = dueDateFor(invoiceDate, { typed: (data as { dueDate?: unknown }).dueDate, termsText: paymentTerms, partyDays: customerTerms?.days });
    const settingsStock = await getSettings(sql);
    await ensureRoundOffAccount(sql, false);
    const roundPolicy = normalizeRoundOffPolicy(settingsStock.round_off_policy);
    const belowPolicy = belowPaidPolicy(settingsStock.invoice_below_paid);
    const excessReady = await excessCreditReady(sql);
    // Fix 470b: the e-invoice VAT check on the figures about to be saved (before anything is written); a confirmed save goes on
    const einvoiceKind = String(vatKind || "STANDARD").toUpperCase();
    const einvoicePass = await einvoiceSaveGate({
      applies: einvoiceKind !== "EXEMPT" && einvoiceKind !== "REVERSE" && await einvoiceSaveCheckOn(sql, customerId),
      userId: context.userId,
      figures: {
        kind: "invoice",
        documentId: editId,
        lines: items.map((it) => ({ itemId: String(it.itemId || ""), quantity: it.quantity, unitPrice: it.unitPrice, discount: 0, ratePct: Number(it.taxPercent || 0), vatAmount: it.vatAmount, amount: it.amount })),
        headerDiscount: discount,
        roundOff: roundRequest(data),
        totals: { subtotal, vat: vatAmount, total: beforeRound },
      },
      vatLines: invoiceVatLines(items.map((it) => ({ amount: it.amount, vat: it.vatAmount, ratePct: einvoiceKind === "ZERO" ? 0 : Number(it.taxPercent || 0) })), discount, einvoiceKind),
      data,
    });

    return withDocSave(
      editId ? `invoice:${editId}` : `invoice-new:${customerId}:${invoiceDate}:${totalAmount}:${asPayMethod(data.paymentMethod)}`,
      () => withTx(sql, async () => {
      await assertEInvoiceNotSent(sql, "invoice", editId); // Fix 265: a sent e-invoice cannot be edited
      await guardFiledPeriod(sql, context.userId, staff, { dates: [invoiceDate], saved: { table: "invoices", column: "invoice_date", id: editId }, pin: (data as { filedPeriodPin?: unknown }).filedPeriodPin, what: "invoice" });
      const access = await jobAccess(sql);
      let id = editId;
      let invoiceNo = String(data.invoiceNo || "");
      let paymentMethod = voucherSale ? asPayMethod("CREDIT") : requestedMethod;
      let paid = 0;
      let credited = 0;
      let priorEffect = { customerId: "", amount: 0 }; // Fix 934: what this invoice put on the balance before the edit
      let priorBill: { jobId: string; percent: number; amount: number } | null = null;
      let stored: JobLineRef[] = [];
      let unitSnaps: SavedUnitSnap[] = [];
      let storedPlace = "";
      let priorCustomer = "";
      let decision = resolveDocumentRoundOff({
        policy: roundPolicy,
        side: "sales",
        before: beforeRound,
        request: { enabled: false },
        existing: null,
      });
      if (id) {
        const existing = await sql.query<Record<string, unknown>>("select * from invoices where id = $1", [id]);
        priorCustomer = asStr(existing[0]?.customer_id);
        if (!existing[0]) throw new Error("Invoice not found");
        storedPlace = existing[0].place_of_supply_id ? asStr(existing[0].place_of_supply_id) : "";
        if (asStr(existing[0].status) === "CANCELLED") throw new Error("Cancelled invoice cannot be edited");
        decision = resolveDocumentRoundOff({
          policy: roundPolicy,
          side: "sales",
          before: beforeRound,
          request: roundRequest(data),
          existing: storedRound(existing[0]),
        });
        totalAmount = decision.final;
        if (totalAmount < -0.0001) throw new Error("Invoice total cannot be negative");
        await ensureRoundOffAccount(sql, Math.abs(decision.amount) > moneyHalfUnit(), decision.accountCode);
        invoiceNo = asStr(existing[0].invoice_no);
        paid = asNum(existing[0].paid_amount);
        credited = asNum(existing[0].credit_amount);
        await assertCustomerChangeAllowed(sql, {
          invoiceId: id,
          fromCustomerId: asStr(existing[0].customer_id),
          toCustomerId: customerId,
          paid,
          credited,
        });
        if (paid > moneyHalfUnit() || credited > moneyHalfUnit()) paymentMethod = asPayMethod(existing[0].payment_method);
        if (!isImmediatePay(paymentMethod)) {
          const blocked = belowPaidError(belowPolicy, totalAmount, paid, credited);
          if (blocked) throw new Error(blocked);
        }
        let oldLines: Record<string, unknown>[] = [];
        try {
          oldLines = await sql.query<Record<string, unknown>>(
            "select id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, job_id, income_account, income_source, to_jsonb(x)->'unit_price_incl' as unit_price_incl from invoice_items x where invoice_id = $1 order by sort_order, id",
            [id],
          );
        } catch (err) {
          if (!isMissingJobColumnError(err)) throw err;
          oldLines = await sql.query<Record<string, unknown>>(
            "select id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, to_jsonb(x)->'unit_price_incl' as unit_price_incl from invoice_items x where invoice_id = $1 order by sort_order, id",
            [id],
          );
        }
        stored = oldLines.map((row) => ({
          id: asStr(row.id),
          itemId: row.item_id ? asStr(row.item_id) : "",
          description: asStr(row.description),
          extraDesc: row.extra_desc ? asStr(row.extra_desc) : "",
          quantity: asNum(row.quantity),
          unitPrice: asNum(row.unit_price),
          amount: asNum(row.amount),
          jobId: row.job_id ? asStr(row.job_id) : "",
        }));
        unitSnaps = await loadUnitSnaps(sql, "invoice_items", "invoice_id", id);
        if (!access.active) items = preserveFrozenJobs(stored, items);
        const closed = await closedJobIds(sql, [...stored, ...items].map((line) => String(line.jobId || "")));
        const drift = closedJobDrift(stored, items, closed);
        if (drift) throw new Error(drift);
        if (access.active) {
          await assertInvoiceJobCustomers(sql, context.userId, customerId, [
            ...items.map((it) => it.jobId),
            String(data.billingJobId || ""),
          ]);
          const moved = changedJobIds(stored, items);
          if (moved.length) await assertOpenJobs(sql, moved);
        }
        await resolveSavedLineIncome(sql, items, oldLines.map((row) => ({
          id: asStr(row.id),
          jobId: row.job_id ? asStr(row.job_id) : "",
          incomeAccount: row.income_account ? asStr(row.income_account) : "",
          incomeSource: row.income_source ? asStr(row.income_source) : "",
        })), access.prefs);
        const inclusivePricingChanged = priced.inclSchema && (
          inclRateOf(existing[0].discount_incl) !== priced.discountIncl ||
          oldLines.some((row, index) => inclRateOf(row.unit_price_incl) !== inclRateOf(items[index]?.unitPriceIncl))
        );
        const linesSame =
          oldLines.length === items.length &&
          oldLines.every((row, i) => {
            const next = items[i];
            const snap = unitSnaps.find((row) => row.id === asStr(oldLines[i].id));
            return (
              sameText(row.item_id, next.itemId) &&
              sameText(row.description, next.description) &&
              sameText(row.extra_desc, next.extraDesc) &&
              sameMoney(row.quantity, next.quantity) &&
              sameMoney(row.unit_price, next.unitPrice) &&
              (!inclusivePricingChanged || (sameMoney(row.amount, next.amount) && sameMoney(row.vat_amount, next.vatAmount))) &&
              unitsEquivalent(snap?.unit, next.unitCode) &&
              sameText(row.job_id, next.jobId) &&
              sameText(row.income_account || SALES_ACCOUNT, next.incomeAccount || SALES_ACCOUNT)
            );
          });
        const noAccountingChange =
          linesSame &&
          sameDate(existing[0].invoice_date, invoiceDate) &&
          sameText(existing[0].customer_id, customerId) &&
          sameMoney(existing[0].discount, discount) &&
          sameMoney(existing[0].vat_amount, vatAmount) &&
          sameMoney(existing[0].total_amount, totalAmount) &&
          sameMoney(existing[0].round_off_amount, decision.amount) &&
          sameText(existing[0].round_off_method, decision.method) &&
          (existing[0].round_off_enabled === true) === decision.enabled &&
          sameText(existing[0].payment_method, paymentMethod) &&
          sameText(existing[0].vat_kind, vatKind) &&
          sameText(existing[0].cash_account, cashAccount);
        if (noAccountingChange) {
          await sql.query(
            `update invoices set do_no=$1, do_date=$2, po_no=$3, terms=$4, sales_person=$5, notes=$6, payment_terms=$7, updated_at=now() where id=$8`,
            [
              data.doNo || null, data.doDate || null, data.poNo || null, paymentTerms,
              data.salesPerson || null, data.notes || null, paymentTerms, id,
            ],
          );
          await writeAudit(sql, staff, {
            action: "UPDATE_INVOICE", entityType: "Invoice", entityId: id, entityNo: invoiceNo,
            notes: "Saved with no accounting change",
          });
          await stampVatRate(sql, "invoices", id, chosen.percent, chosen.taxRateId);
          await persistInvoicePlace(sql, id, false, storedPlace, data);
          if (usesComponentTax()) await sql.query("update invoices set supply_type = $1 where id = $2", [supplyType || null, id]);
          await stampDueDate(sql, { table: "invoices", id, date: invoiceDate, typed: dueDate });
          if (inclusivePricingChanged) {
            if (inclRateOf(existing[0].discount_incl) !== priced.discountIncl) {
              await stampDiscountIncl(sql, "invoices", id, priced.discountIncl, true);
            }
            for (const [index, row] of oldLines.entries()) {
              const rate = inclRateOf(items[index].unitPriceIncl);
              if (inclRateOf(row.unit_price_incl) !== rate) {
                await stampInclRate(sql, "invoice_items", asStr(row.id), rate, true);
              }
            }
          }
          await repairStoredLinePrices(sql, "invoice_items", oldLines, items);
          await saveExtraBreaks(sql, "invoice_items", oldLines, items);
          await auditEinvoiceSavedInvalid(sql, staff, einvoicePass, { kind: "invoice", id, no: invoiceNo, amount: totalAmount });
          return { id, invoiceNo };
        }
        await reverseJournalBySource(sql, "Invoice", id);
        if (access.active) {
          try {
            const postedBill = await sql.query<Record<string, unknown>>(
              `select job_id, billing_percentage, billing_amount from job_billing
               where invoice_id = $1 and status = 'posted' and company_id = 'company'
                 and billing_percentage > 0 and coalesce(credit_note_id, '') = ''
               order by sequence_no desc limit 1`,
              [id],
            );
            if (postedBill[0] && asNum(postedBill[0].billing_percentage) > 0) {
              priorBill = {
                jobId: asStr(postedBill[0].job_id),
                percent: asNum(postedBill[0].billing_percentage),
                amount: asNum(postedBill[0].billing_amount),
              };
            }
          } catch (err) {
            if (!isMissingJobColumnError(err) && !/job_billing/i.test(err instanceof Error ? err.message : String(err))) throw err;
            priorBill = null;
          }
          await reverseJobBillingForInvoice(sql, id);
        }
        await reverseStockRef(sql, invoiceNo, "Tax invoice", id);
        if (!isImmediatePay(asStr(existing[0].payment_method))) {
          priorEffect = { customerId: asStr(existing[0].customer_id), amount: storedCustomerEffect(existing[0].balance, existing[0].excess_credit) };
          await sql.query("update customers set balance = balance - $1 where id = $2", [priorEffect.amount, priorEffect.customerId]);
        }
        await sql.query("delete from invoice_items where invoice_id = $1", [id]);
      }
      if (!id) {
        decision = resolveDocumentRoundOff({
          policy: roundPolicy,
          side: "sales",
          before: beforeRound,
          request: roundRequest(data),
          existing: null,
        });
      }
      totalAmount = decision.final;
      if (totalAmount < -0.0001) throw new Error("Invoice total cannot be negative");
      await ensureRoundOffAccount(sql, Math.abs(decision.amount) > moneyHalfUnit(), decision.accountCode);

      const cash = isImmediatePay(paymentMethod);
      if (cash) {
        paid = totalAmount;
        credited = 0;
      }
      const balance = cash ? 0 : money(Math.max(0, totalAmount - paid - credited));
      const status = cash ? "PAID" : docStatus(totalAmount, paid, credited);
      // Fix 934: ask or stop when this invoice takes the customer above the credit limit (an invoice paid at once adds nothing)
      let creditPass: CreditPass = null;
      if (!cash && !settleNow) {
        const paidWith = (data as { [PAID_WITH_INVOICE]?: (total: number) => number })[PAID_WITH_INVOICE];
        creditPass = await creditLimitGate(sql, staff, {
          customerId, invoiceId: id, byCheque: chequeSale, data,
          adds: invoiceCustomerEffect(totalAmount, paid, credited) - (paidWith ? paidWith(totalAmount) : 0),
          prior: priorEffect.customerId === customerId ? priorEffect.amount : 0,
        });
      }

      if (!editId && !access.active) for (const it of items) it.jobId = ""; // Fix 862: Job Work is off, a new invoice has no job
      if (!editId && access.active) {
        await assertInvoiceJobCustomers(sql, context.userId, customerId, [
          ...items.map((it) => it.jobId),
          String(data.billingJobId || ""),
        ]);
        const moved = changedJobIds([], items);
        if (moved.length) await assertOpenJobs(sql, moved);
      }
      if (!editId) await resolveSavedLineIncome(sql, items, [], access.prefs);

      if (!id) {
        id = nid();
        const assigned = await insertRetryingDocNo(
          sql,
          {
            nextField: "next_invoice_no",
            prefixField: "invoice_prefix",
            defaultPrefix: `${new Date().getFullYear()}/`,
            preferredNo: invoiceNo,
            label: "Invoice",
            docDate: invoiceDate,
          },
          async (docNo) => {
            invoiceNo = docNo;
            await sql.query(
              `insert into invoices (
            id, invoice_no, invoice_date, customer_id, do_no, do_date, po_no, terms, sales_person,
            subtotal, discount, vat_amount, total_amount, paid_amount, balance, status, notes, payment_terms, created_by,
            payment_method, vat_kind, credit_amount, cash_account
          ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
              [
                id, docNo, invoiceDate, customerId, data.doNo || null, data.doDate || null, data.poNo || null,
                paymentTerms, data.salesPerson || null, subtotal, discount, vatAmount, totalAmount,
                paid, balance, status, data.notes || null, paymentTerms, staff.name,
                paymentMethod, vatKind, credited, cashAccount || null,
              ],
            );
            if (!editId) await recordCreator(sql, "invoice", id, staff);
          },
        );
        invoiceNo = assigned.no;
        const proformaId = data.proformaId ? String(data.proformaId) : "";
        if (proformaId) {
          const pf = await sql.query<{ status: string }>("select status from proformas where id = $1", [proformaId]);
          if (!pf[0]) throw new Error("Proforma not found");
          if (asStr(pf[0].status) === "CONVERTED") throw new Error("This proforma is already converted");
          await sql.query("update invoices set proforma_id = $1 where id = $2", [proformaId, id]);
          await sql.query("update proformas set status = 'CONVERTED', converted_to_invoice_id = $1 where id = $2", [id, proformaId]);
        }
        // Fix 854: straight from a quotation, without a proforma. One statement decides, so two people cannot invoice the same quotation.
        const quotationId = data.quotationId ? String(data.quotationId) : "";
        if (quotationId) {
          if (proformaId) throw new Error("Choose a proforma or a quotation, not both");
          const took = await sql.query<{ id: string }>(
            "update quotations set status = 'CONVERTED', converted_to_invoice_id = $1, updated_at = now() where id = $2 and status not in ('CONVERTED', 'CANCELLED') returning id",
            [id, quotationId],
          );
          if (!took[0]) {
            const qt = await sql.query<{ status: string }>("select status from quotations where id = $1", [quotationId]);
            throw new Error(!qt[0] ? "Quotation not found" : asStr(qt[0].status) === "CONVERTED" ? "This quotation is already converted" : "This quotation is cancelled");
          }
          await sql.query("update invoices set quotation_id = $1 where id = $2", [quotationId, id]);
        }
      } else {
        await sql.query(
          `update invoices set invoice_date=$1, customer_id=$2, do_no=$3, do_date=$4, po_no=$5, terms=$6, sales_person=$7,
             subtotal=$8, discount=$9, vat_amount=$10, total_amount=$11, paid_amount=$12, balance=$13, notes=$14, payment_terms=$15,
             status=$16, payment_method=$17, vat_kind=$18, credit_amount=$19, cash_account=$20, updated_at=now()
           where id=$21`,
          [
            invoiceDate, customerId, data.doNo || null, data.doDate || null, data.poNo || null, paymentTerms,
            data.salesPerson || null, subtotal, discount, vatAmount, totalAmount, paid, balance,
            data.notes || null, paymentTerms, status, paymentMethod, vatKind, credited, cashAccount || null, id,
          ],
        );
      }

      const keptCredit = cash ? 0 : invoiceExcessCredit(totalAmount, paid, credited);
      if (!cash) {
        await sql.query("update customers set balance = balance + $1 where id = $2", [invoiceCustomerEffect(totalAmount, paid, credited), customerId]);
      }
      if (!excessReady && keptCredit > moneyHalfUnit()) throw new Error("These books need an update before customer credit can be kept. Close and open the app, then save again.");
      if (excessReady) await sql.query("update invoices set excess_credit = $1 where id = $2", [keptCredit, id]);
      await stampDiscountIncl(sql, "invoices", id, priced.discountIncl, priced.inclSchema); // Fix 487

      const applied = await applyInvoiceLines(sql, id, invoiceNo, invoiceDate, items, {
        blockNegative: settingsStock.negative_stock_block,
        saved: unitSnaps,
      });
      const cust = await sql.query<{ name: string }>("select name from customers where id = $1", [customerId]);
      if (access.active) {
        const moved = changedJobIds(stored, items);
        if (moved.length) await assertOpenJobs(sql, moved);
      }
      const taxableNet = money(subtotal - discount);
      const revenueLines = groupRevenueCredits(
        items.map((it) => ({ account: it.incomeAccount || SALES_ACCOUNT, jobId: it.jobId || "", amount: it.amount })),
        discount,
      );
      const jobIds = items.map((it) => it.jobId).filter(Boolean);
      const shares = jobIds.length
        ? scaleJobShares(
            applied.shares.filter((s) => s.jobId).map((s) => ({ jobId: s.jobId, amount: s.net, cogs: s.cogs })),
            taxableNet,
          ).map((s) => ({ jobId: s.jobId, net: s.amount, cogs: s.cogs }))
        : undefined;
      await postInvoiceJournal(sql, {
        id, invoiceNo, invoiceDate, subtotal, discount, vatAmount, totalAmount,
        customerName: cust[0]?.name, createdBy: staff.name,
        paymentMethod, cashAccount, vatKind, cogs: applied.cogs,
        jobShares: shares,
        revenueLines,
        totalBeforeRoundOff: decision.before,
        roundOffAmount: decision.amount,
        roundOffAccountCode: decision.accountCode,
        taxSplit: priced.components,
        genExtras: genExtrasOf(priced), // Fix 647
      });
      await stampGenExtras(sql, "invoices", id, genExtrasOf(priced));
      await stampTaxFree(sql, id, { note: taxFree?.note || "", exempt: vatKind === "EXEMPT", keep: priorCustomer === customerId }); // Fix 956
      await stampIssueSnapshot(sql, "invoices", id); // Fix 651
      await stampRoundOff(sql, "invoices", id, decision);
      const billJob = String(data.billingJobId || "").trim();
      const billPct = Number(data.billingPercent || 0);
      let jobBillReplaced = false;
      if (access.active && billJob && billPct > 0) {
        await commitJobBilling(sql, {
          jobId: billJob,
          invoiceId: id,
          percent: billPct,
          invoiceNet: taxableNet,
          date: invoiceDate,
          prefs: access.prefs,
        });
        jobBillReplaced = true;
      } else if (access.active && priorBill && Math.abs(taxableNet - priorBill.amount) <= Math.max(access.prefs.roundTo, 0.05) + 0.05) {
        await restoreJobBilling(sql, {
          jobId: priorBill.jobId,
          invoiceId: id,
          percent: priorBill.percent,
          amount: priorBill.amount,
          date: invoiceDate,
          prefs: access.prefs,
        });
        jobBillReplaced = true;
      }
      if (access.active && priorBill && !jobBillReplaced) {
        throw new Error("This invoice has percentage billing that does not match the new net. The edit was not saved.");
      }
      await writeAudit(sql, staff, {
        action: editId ? "UPDATE_INVOICE" : "CREATE_INVOICE",
        entityType: "Invoice", entityId: id, entityNo: invoiceNo,
        customerId, customerName: cust[0]?.name, amount: totalAmount,
        newData: {
          income: items.map((line) => ({ account: line.incomeAccount || SALES_ACCOUNT, source: line.incomeSource || "", jobId: line.jobId || "" })),
          roundOff: { before: decision.before, amount: decision.amount, final: decision.final, method: decision.method, increment: decision.increment },
          ...(keptCredit > moneyHalfUnit() ? { customerCredit: keptCredit } : {}),
        },
      });
      await auditEinvoiceSavedInvalid(sql, staff, einvoicePass, { kind: "invoice", id, no: invoiceNo, amount: totalAmount });
      await auditCreditPass(sql, staff, creditPass, { id, no: invoiceNo, amount: totalAmount });
      await stampVatRate(sql, "invoices", id, chosen.percent, chosen.taxRateId);
      await persistInvoicePlace(sql, id, !editId, storedPlace, data);
      if (usesComponentTax()) await sql.query("update invoices set supply_type = $1 where id = $2", [supplyType || null, id]);
      await refreshDocumentTax(sql, "invoice", id);
      await stampDueDate(sql, { table: "invoices", id, date: invoiceDate, typed: dueDate });
      // Fix 406: over the credit limit is told after the save (not again when the person was asked before it, Fix 934).
      const creditWarning = cash || settleNow || creditPass ? "" : await creditWarningFor(sql, "customers", customerId);
      const warn = creditWarning ? { creditWarning } : {};
      const saved = applied.provisional.length ? { id, invoiceNo, provisional: applied.provisional } : { id, invoiceNo };
      if (voucherSale) {
        if (totalAmount <= moneyHalfUnit()) throw new Error(chequeSale ? "A cheque needs an invoice total above zero." : "Paid now needs an invoice total above zero.");
        const receipt = chequePlan
          ? chequeVoucherRequest("sales", { partyId: customerId, documentId: id, documentNo: invoiceNo, date: invoiceDate, total: totalAmount, cheque: chequePlan })
          : {
              customerId, invoiceId: id, receiptDate: invoiceDate, amount: totalAmount,
              paymentMethod: requestedMethod, cashAccount: data.cashAccount, receiptNo: data.receiptNo,
              description: `Invoice ${invoiceNo}`,
            };
        const rec = await insideSave(() => saveReceipt({
          data: {
            ...receipt,
            description: parseDocLayouts(settingsStock.invoice_doc_layouts).vouchers?.receipt?.useDefaultDescription ? "" : receipt.description,
            filedPeriodPin: data.filedPeriodPin,
            [INVOICE_RECEIPT]: true,
          },
        }));
        if (settleNow) {
          await sql.query("update invoices set paid_now_receipt_id = $1 where id = $2", [rec.id, id]);
        }
        return { ...saved, receiptId: rec.id, receiptNo: rec.receiptNo, ...warn };
      }
      return { ...saved, ...warn };
    }),
      editId ? { fingerprint: JSON.stringify(data) } : { replay: false },
    );
  });

export const deleteInvoice = createServerFn({ method: "POST", name: "sales.deleteInvoice" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    const staff = await requireModule(sql, context.userId, "invoices", "delete");
    await withTx(sql, async () => {
      const existing = await sql.query<Record<string, unknown>>("select * from invoices where id = $1", [data.id]);
      if (!existing[0]) throw new Error("Invoice not found");
      await assertUnlockedDocumentDelete(sql, "invoice", data.id);
      await assertEInvoiceNotSent(sql, "invoice", data.id); // Fix 265
      const recs = await sql.query<{ n: number }>("select count(*)::int as n from receipts where invoice_id = $1", [data.id]);
      if (asNum(recs[0]?.n) > 0) throw new Error("Delete receipts allocated to this invoice first");
      const cns = await sql.query<{ n: number }>("select count(*)::int as n from credit_notes where invoice_id = $1", [data.id]);
      if (asNum(cns[0]?.n) > 0) throw new Error("Delete credit notes for this invoice first");
      if (!isSuperAdminId(staff.user_id)) {
        const last = await sql.query<{ id: string }>(
          "select id from invoices order by created_at desc, invoice_no desc limit 1",
        );
        if (!last[0] || asStr(last[0].id) !== data.id) {
          throw new Error("Only the last invoice can be deleted. SuperAdmin can delete older invoices that are not locked by a transaction.");
        }
      }
      await sql.query(
        "delete from delivery_note_items where delivery_note_id in (select id from delivery_notes where invoice_id = $1)",
        [data.id],
      );
      await sql.query("delete from delivery_notes where invoice_id = $1", [data.id]);
      await reverseJournalBySource(sql, "Invoice", data.id);
      const removedBilling = await reverseJobBillingForInvoice(sql, data.id);
      await reverseStockRef(sql, asStr(existing[0].invoice_no), "Tax invoice", data.id);
      if (!isImmediatePay(asStr(existing[0].payment_method))) {
        await sql.query("update customers set balance = balance - $1 where id = $2", [
          storedCustomerEffect(existing[0].balance, existing[0].excess_credit),
          asStr(existing[0].customer_id),
        ]);
      }
      await sql.query("delete from invoice_items where invoice_id = $1", [data.id]);
      await sql.query("delete from invoices where id = $1", [data.id]);
      // Fix 854: the quotation this invoice was made from can be used again
      await sql.query("update quotations set status = 'DRAFT', converted_to_invoice_id = null, updated_at = now() where converted_to_invoice_id = $1 and status = 'CONVERTED'", [data.id]);
      // Fix 855: the proforma this invoice was made from can be used again
      await sql.query("update proformas set status = 'ISSUED', converted_to_invoice_id = null where converted_to_invoice_id = $1 and status = 'CONVERTED'", [data.id]);
      await deleteDocumentTax(sql, "invoice", data.id);
      await writeAudit(sql, staff, {
        action: "DELETE_INVOICE", entityType: "Invoice", entityId: data.id,
        entityNo: asStr(existing[0].invoice_no),
        notes: removedBilling.length ? `Active job billing removed: ${removedBilling.join(", ")}` : "",
      });
    });
    return { ok: true };
  });

export const deleteProforma = createServerFn({ method: "POST", name: "sales.deleteProforma" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    const staff = await requireModule(sql, context.userId, "proformas", "delete");
    await withTx(sql, async () => {
      const existing = await sql.query<Record<string, unknown>>("select * from proformas where id = $1", [data.id]);
      if (!existing[0]) throw new Error("Proforma not found");
      if (asStr(existing[0].status) === "CONVERTED") throw new Error("Converted proforma cannot be deleted");
      await sql.query("delete from proforma_items where proforma_id = $1", [data.id]);
      await sql.query("delete from proformas where id = $1", [data.id]);
      await writeAudit(sql, staff, { action: "DELETE_PROFORMA", entityType: "Proforma", entityId: data.id, entityNo: asStr(existing[0].proforma_no) });
    });
    return { ok: true };
  });

export const listProformas = createServerFn({ method: "GET", name: "sales.listProformas" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; sortBy?: string; sortDir?: string }) => ({ q: String(d?.q ?? ""), sortBy: String(d?.sortBy ?? ""), sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "proformas", "view");
    const q = data.q.trim();
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      doc: { sql: "p.proforma_no", kind: "doc" },
      date: { sql: "p.proforma_date", kind: "date" },
      customer: { sql: "c.name", kind: "text" },
      total: { sql: "p.total_amount", kind: "number" },
      status: { sql: "p.status", kind: "status" },
    }, "p.proforma_date desc nulls last, p.id asc");
    const party = { kind: "customer", id: "p.customer_id" } as const;
    const found = q ? `, ${partyFoundSql("c")}` : "";
    const base = { dates: ["p.proforma_date"], amounts: ["p.total_amount"], party };
    const rich = listSearchSql(q, { ...base, text: ["p.proforma_no", "p.status", "to_jsonb(p)->>'notes'", "q.quotation_no"] });
    const plain = listSearchSql(q, { ...base, text: ["p.proforma_no", "p.status"] });
    let rows: Record<string, unknown>[];
    try {
      rows = await sql.query<Record<string, unknown>>(
        `select p.*, c.customer_code, c.name as customer_name, q.quotation_no as quotation_no_src${found}
         from proformas p join customers c on c.id = p.customer_id
         left join quotations q on q.id = p.quotation_id
         ${rich.clause ? `where ${rich.clause}` : ""} order by ${order} limit 200`, rich.params);
    } catch {
      rows = await sql.query<Record<string, unknown>>(
        `select p.*, c.customer_code, c.name as customer_name${found} from proformas p join customers c on c.id = p.customer_id
         ${plain.clause ? `where ${plain.clause}` : ""} order by ${order} limit 200`, plain.params);
    }
    return rows.map((r) => ({
      found: foundInRow(q, r, [["Notes", r.notes], ["Quotation", r.quotation_no_src]]),
      id: asStr(r.id), proformaNo: asStr(r.proforma_no), proformaDate: asStr(r.proforma_date).slice(0, 10),
      customerId: asStr(r.customer_id), customerCode: asStr(r.customer_code), customerName: asStr(r.customer_name),
      subtotal: asNum(r.subtotal), vatAmount: asNum(r.vat_amount), totalAmount: asNum(r.total_amount),
      paidAmount: asNum(r.paid_amount), balance: asNum(r.balance), status: asStr(r.status),
      convertedToInvoiceId: r.converted_to_invoice_id ? asStr(r.converted_to_invoice_id) : null,
      quotationId: r.quotation_id ? asStr(r.quotation_id) : null,
      quotationNo: r.quotation_no_src ? asStr(r.quotation_no_src) : null,
    }));
  });

export const getProforma = createServerFn({ method: "GET", name: "sales.getProforma" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "proformas", "view");
    return loadProformaDoc(sql, data.id);
  });

export const saveProforma = createServerFn({ method: "POST", name: "sales.saveProforma" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const editId = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "proformas", editId ? "edit" : "add");
    const customerId = String(data.customerId || "");
    if (!customerId) throw new Error("Please select a customer");
    const items = lineRows(Array.isArray(data.items) ? (data.items as never[]) : []);
    if (!items.length) throw new Error("Add at least one line");
    if (!editId && data.quotationId && items[0] && (await quotationReferenceOn(sql))) {
      const source = await sql.query<{quotation_no:string;quotation_date:string}>("select quotation_no,quotation_date::text from quotations where id=$1", [String(data.quotationId)]);
      if (!source[0]) throw new Error("Source quotation not found");
      items[0].extraDesc = quotationReference(items[0].extraDesc,source[0].quotation_no,source[0].quotation_date);
    }
    const typedDiscount = money(data.discount);
    const chosen = await resolveDocumentVat(sql, "proformas", editId, String(data.taxRateId || ""), String(data.vatKind || ""));
    const priced = await applyLineTaxes(sql, items, chosen, typedDiscount, "sale", { ...await saleTaxOpts(sql, "proformas", editId, data, customerId, String(data.proformaDate || localTodayISO())), saved: { table: "proformas", id: editId }, discountIncl: data.discountIncl });
    const discount = priced.inclusive ? priced.netDiscount : typedDiscount; // Fix 487
    const subtotal = money(items.reduce((s, i) => s + i.amount, 0));
    const vatAmount = priced.vatAmount;
    const totalAmount = priced.totalAmount;
    const date = String(data.proformaDate || localTodayISO());
    return withTx(sql, async () => {
      let id = editId;
      let proformaNo = String(data.proformaNo || "");
      const unitSnaps = editId ? await loadUnitSnaps(sql, "proforma_items", "proforma_id", editId) : [];
      const snaps = assertResolved(await resolveDocumentLines(
        sql,
        items.map((it) => ({ id: it.id, itemId: it.itemId, quantity: it.quantity, unitCode: it.unitCode })),
        unitSnaps,
      ));
      if (!id) {
        id = nid();
        const assigned = await insertRetryingDocNo(
          sql,
          {
            nextField: "next_proforma_no",
            prefixField: "proforma_prefix",
            defaultPrefix: "PRO/",
            preferredNo: proformaNo,
            label: "Proforma",
            docDate: date,
          },
          async (docNo) => {
            proformaNo = docNo;
            await sql.query(
              `insert into proformas (id, proforma_no, proforma_date, customer_id, terms, sales_person, subtotal, discount, vat_amount, total_amount, paid_amount, balance, status, notes, created_by)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,0,$10,'ISSUED',$11,$12)`,
              [id, docNo, date, customerId, data.terms || "AS AGREED", data.salesPerson || null, subtotal, discount, vatAmount, totalAmount, data.notes || null, staff.name],
            );
            if (!editId) await recordCreator(sql, "proforma", id, staff);
          },
        );
        proformaNo = assigned.no;
        const quotationId = data.quotationId ? String(data.quotationId) : "";
        if (quotationId) {
          const qt = await sql.query<{ status: string }>("select status from quotations where id = $1", [quotationId]);
          if (!qt[0]) throw new Error("Quotation not found");
          if (asStr(qt[0].status) === "CONVERTED") throw new Error("This quotation is already converted");
          try {
            await sql.query("update proformas set quotation_id = $1 where id = $2", [quotationId, id]);
          } catch {
            /* older books without column */
          }
          await sql.query(
            "update quotations set status = 'CONVERTED', converted_to_proforma_id = $1, updated_at = now() where id = $2",
            [id, quotationId],
          );
        }
      } else {
        const existing = await sql.query<{ proforma_no: string }>("select proforma_no from proformas where id = $1", [id]);
        if (!existing[0]) throw new Error("Proforma not found");
        proformaNo = existing[0].proforma_no;
        await sql.query("delete from proforma_items where proforma_id = $1", [id]);
        await sql.query(
          `update proformas set proforma_date=$1, customer_id=$2, terms=$3, sales_person=$4, subtotal=$5, discount=$6, vat_amount=$7, total_amount=$8, balance=$8, notes=$9, updated_at=now() where id=$10`,
          [date, customerId, data.terms || "AS AGREED", data.salesPerson || null, subtotal, discount, vatAmount, totalAmount, data.notes || null, id],
        );
      }
      for (const [index, it] of items.entries()) {
        const lineId = nid();
        await sql.query(
          `insert into proforma_items (id, proforma_id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, sort_order)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [lineId, id, it.itemId, it.description, it.extraDesc, it.quantity, it.unitPrice, it.amount, it.vatAmount, it.sort],
        );
        await stampDocUnit(sql, "proforma_items", lineId, it.itemId);
        await writeLineUnit(sql, "proforma_items", lineId, snaps[index]);
        await stampItemTax(sql, "proforma_items", lineId, it);
        await stampInclRate(sql, "proforma_items", lineId, it.unitPriceIncl);
      }
      await stampVatRate(sql, "proformas", id, chosen.percent, chosen.taxRateId);
      await stampGenExtras(sql, "proformas", id, genExtrasOf(priced)); // Fix 647
      await stampDiscountIncl(sql, "proformas", id, priced.discountIncl, priced.inclSchema); // Fix 487
      if ("placeOfSupplyId" in data) await stampPlace(sql, "proformas", id, String(data.placeOfSupplyId || ""));
      return { id, proformaNo };
    });
  });

export const convertProforma = createServerFn({ method: "POST", name: "sales.convertProforma" })
  .middleware([authMiddleware])
  .validator((d: { id: string; creditLimitOk?: { key: string; reason: string } }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    assertDocumentsReleased("Converting a proforma to a tax invoice");
    const staff = await requireModule(sql, context.userId, "invoices", "add");
    return withTx(sql, async () => {
      const p = await sql.query<Record<string, unknown>>("select * from proformas where id = $1", [data.id]);
      if (!p[0]) throw new Error("Proforma not found");
      if (asStr(p[0].status) === "CONVERTED") throw new Error("This proforma is already converted");
      const items = await sql.query<Record<string, unknown>>("select * from proforma_items where proforma_id = $1 order by sort_order", [data.id]);
      await assertItemLines(sql, items.map((it) => ({ itemId: it.item_id ? asStr(it.item_id) : null, description: asStr(it.description) }))); // Fix 270
      const taxId = p[0].tax_rate_id ? asStr(p[0].tax_rate_id) : "";
      let rateRow: { name: string; rate: number } | null = null;
      if (taxId) {
        const found = await sql.query<{ name: string; rate: number }>("select name, rate from tax_rates where id = $1", [taxId]);
        if (found[0]) rateRow = found[0];
      }
      const vatChoice = proformaInvoiceVat(p[0], rateRow);
      const vatKind = vatChoice.kind;
      const id = nid();
      let invoiceNo: string;
      const total = asNum(p[0].total_amount);
      const date = localTodayISO();
      const assigned = await insertRetryingDocNo(
        sql,
        {
          nextField: "next_invoice_no",
          prefixField: "invoice_prefix",
          defaultPrefix: `${new Date().getFullYear()}/`,
          label: "Invoice",
          docDate: date,
        },
        async (docNo) => {
          invoiceNo = docNo;
          await sql.query(
            `insert into invoices (id, invoice_no, invoice_date, customer_id, terms, sales_person, subtotal, discount, vat_amount, total_amount, paid_amount, balance, status, notes, created_by, payment_method, vat_kind)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,0,$10,'ISSUED',$11,$12,'CREDIT',$13)`,
            [id, docNo, date, p[0].customer_id, p[0].terms, p[0].sales_person, p[0].subtotal, p[0].discount, p[0].vat_amount, total, p[0].notes, staff.name, vatKind],
          );
          await recordCreator(sql, "invoice", id, staff);
        },
      );
      invoiceNo = assigned.no;
      const storedPct = vatChoice.storedPct;
      await stampVatRate(sql, "invoices", id, storedPct, p[0].tax_rate_id ? asStr(p[0].tax_rate_id) : null);
      // Fix 647: the invoice keeps the proforma's extra taxes (they are inside its stored tax)
      const proformaExtras = savedExtrasOf(p[0].gen_extra_tax);
      await stampGenExtras(sql, "invoices", id, proformaExtras);
      await stampTaxFree(sql, id, { note: vatKind === "EXEMPT" ? (await taxFreeCustomer(sql, asStr(p[0].customer_id), date))?.note || "" : "", exempt: vatKind === "EXEMPT" }); // Fix 956
      await stampIssueSnapshot(sql, "invoices", id); // Fix 651
      await copyPlace(sql, "proformas", String(data.id), "invoices", id);
      // A proforma may have no place of supply; the invoice then gets the customer's or the company default, as a new invoice does.
      const placed = await sql.query<{ place_of_supply_id: string | null }>("select place_of_supply_id from invoices where id = $1", [id]).catch(() => [] as { place_of_supply_id: string | null }[]);
      if (!placed[0]?.place_of_supply_id) await persistInvoicePlace(sql, id, true, "", { customerId: asStr(p[0].customer_id) });
      // Fix 406: the converted invoice's due date (from the proforma's terms, else the customer's credit days).
      const convertTerms = await partyTermsOf(sql, "customers", asStr(p[0].customer_id));
      await stampDueDate(sql, { table: "invoices", id, date, termsText: asStr(p[0].terms), partyDays: convertTerms?.days });
      const mapped = items.map((it, idx) => ({
        id: asStr(it.id),
        itemId: it.item_id ? asStr(it.item_id) : null,
        description: asStr(it.description),
        extraDesc: it.extra_desc ? asStr(it.extra_desc) : null,
        quantity: asNum(it.quantity),
        unitPrice: asNum(it.unit_price),
        amount: asNum(it.amount),
        vatAmount: asNum(it.vat_amount),
        sort: idx,
        jobId: "",
        taxRateId: it.tax_rate_id ? asStr(it.tax_rate_id) : "",
        taxName: it.tax_rate_name ? asStr(it.tax_rate_name) : "",
        taxPercent: it.tax_rate_value == null || it.tax_rate_value === "" ? 0 : asNum(it.tax_rate_value),
        incomeAccount: SALES_ACCOUNT,
        incomeSource: "sales",
        incomeExplicit: false,
        unitCode: it.unit_label ? asStr(it.unit_label) : "",
        unitPriceIncl: inclRateOf(it.unit_price_incl), // Fix 487: the invoice keeps the proforma's figures and its rate incl. VAT
        taxNote: "",
      }));
      const settingsStock = await getSettings(sql);
      if (mapped.some((m) => m.unitPriceIncl !== null) || inclRateOf(p[0].discount_incl) !== null) {
        await stampDiscountIncl(sql, "invoices", id, inclRateOf(p[0].discount_incl), true);
      }
      const applied = await applyInvoiceLines(sql, id, invoiceNo, date, mapped, {
        blockNegative: settingsStock.negative_stock_block,
        saved: items.map((it) => ({
          id: asStr(it.id),
          unit: it.unit_label ? asStr(it.unit_label) : "",
          factor: it.unit_factor == null || it.unit_factor === "" ? null : asNum(it.unit_factor),
        })),
      });
      // Fix 934: a converted proforma is an invoice on credit too (its final total, after the round off of the company)
      const creditTotal = resolveDocumentRoundOff({ policy: normalizeRoundOffPolicy(settingsStock.round_off_policy), side: "sales", before: total, request: null, existing: null }).final;
      const creditPass = await creditLimitGate(sql, staff, { customerId: asStr(p[0].customer_id), invoiceId: id, adds: creditTotal, data });
      await auditCreditPass(sql, staff, creditPass, { id, no: invoiceNo, amount: creditTotal });
      await sql.query("update customers set balance = balance + $1 where id = $2", [total, p[0].customer_id]);
      await sql.query("update proformas set status = 'CONVERTED', converted_to_invoice_id = $1 where id = $2", [id, data.id]);
      try {
        await sql.query("update invoices set proforma_id = $1 where id = $2", [data.id, id]);
      } catch {
        /* older books without column */
      }
      const cust = await sql.query<{ name: string }>("select name from customers where id = $1", [p[0].customer_id]);
      await ensureRoundOffAccount(sql, false);
      const convertPolicy = normalizeRoundOffPolicy((await getSettings(sql)).round_off_policy);
      const convertRound = resolveDocumentRoundOff({
        policy: convertPolicy,
        side: "sales",
        before: total,
        request: null,
        existing: null,
      });
      await ensureRoundOffAccount(sql, Math.abs(convertRound.amount) > moneyHalfUnit(), convertRound.accountCode);
      if (Math.abs(convertRound.amount) > moneyHalfUnit()) {
        await sql.query("update invoices set total_amount = $1, balance = $1 where id = $2", [convertRound.final, id]);
        await sql.query("update customers set balance = balance - $1 + $2 where id = $3", [total, convertRound.final, p[0].customer_id]);
      }
      await stampRoundOff(sql, "invoices", id, convertRound);
      await postInvoiceJournal(sql, {
        id, invoiceNo, invoiceDate: date, subtotal: asNum(p[0].subtotal), discount: asNum(p[0].discount),
        vatAmount: asNum(p[0].vat_amount), totalAmount: convertRound.final, customerName: cust[0]?.name, createdBy: staff.name,
        paymentMethod: "CREDIT", vatKind, cogs: applied.cogs,
        totalBeforeRoundOff: convertRound.before, roundOffAmount: convertRound.amount, roundOffAccountCode: convertRound.accountCode,
        taxSplit: await storedSaleSplit(sql, {
          placeId: p[0].place_of_supply_id ? asStr(p[0].place_of_supply_id) : "", date, kind: vatKind,
          discount: asNum(p[0].discount), lines: mapped.map((m) => ({ amount: m.amount, ratePct: m.taxPercent })), storedVat: asNum(p[0].vat_amount),
        }),
        genExtras: proformaExtras,
      });
      await refreshDocumentTax(sql, "invoice", id);
      return { id, invoiceNo };
    });
  });

export const listReceipts = createServerFn({ method: "GET", name: "sales.listReceipts" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; sortBy?: string; sortDir?: string; customerId?: string }) => ({
    q: String(d?.q ?? ""),
    sortBy: String(d?.sortBy ?? ""),
    sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const,
    customerId: String(d?.customerId ?? "").trim(),
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "receipts", "view");
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      doc: { sql: "r.receipt_no", kind: "doc" },
      date: { sql: "r.receipt_date", kind: "date" },
      customer: { sql: "c.name", kind: "text" },
      amount: { sql: "r.amount", kind: "number" },
      discount: { sql: "r.discount_amount", kind: "number" },
      method: { sql: "r.payment_method", kind: "text" },
    }, "r.receipt_date desc nulls last, coalesce(nullif(regexp_replace(coalesce(r.receipt_no::text, ''), '[^0-9]', '', 'g'), '')::numeric, 0) desc, r.id asc");
    const found = listSearchSql(data.q, {
      text: ["r.receipt_no", "r.cheque_no", "i.invoice_no", "r.payment_method", "r.description", "to_jsonb(r)->>'notes'", "to_jsonb(r)->>'bank_name'"],
      dates: ["r.receipt_date", "r.cheque_date"], amounts: ["r.amount"], party: { kind: "customer", id: "r.customer_id" },
    });
    const params = data.customerId ? [...found.params, data.customerId] : found.params;
    const customerBit = data.customerId ? `r.customer_id = $${params.length}` : "";
    const clause = [found.clause, customerBit].filter(Boolean).join(" and ");
    const rows = await sql.query<Record<string, unknown>>(
      `select r.*, c.customer_code, c.name as customer_name, i.invoice_no${data.q.trim() ? `, ${partyFoundSql("c")}` : ""}
       from receipts r join customers c on c.id = r.customer_id
       left join invoices i on i.id = r.invoice_id
       ${clause ? `where ${clause}` : ""}
       order by ${order} limit 200`,
      params,
    );
    return rows.map((r) => ({
      found: foundInRow(data.q, r, [["Description", r.description], ["Notes", r.notes], ["Bank", r.bank_name], ["Cheque no.", r.cheque_no], ["Invoice", r.invoice_no]]),
      id: asStr(r.id), receiptNo: asStr(r.receipt_no), receiptDate: asDate(r.receipt_date),
      customerId: asStr(r.customer_id), customerCode: asStr(r.customer_code), customerName: asStr(r.customer_name),
      invoiceId: r.invoice_id ? asStr(r.invoice_id) : null, invoiceNo: r.invoice_no ? asStr(r.invoice_no) : null,
      amount: asNum(r.amount), discountAmount: asNum(r.discount_amount), whtAmount: asNum(r.wht_amount), paymentMethod: asStr(r.payment_method),
      cashAccount: r.cash_account ? asStr(r.cash_account) : "", chequeNo: r.cheque_no ? asStr(r.cheque_no) : "",
      chequeDate: r.cheque_date ? asDate(r.cheque_date) : "",
      description: r.description ? asStr(r.description) : "",
      notes: r.notes ? asStr(r.notes) : "", prevBalance: asNum(r.prev_balance),
      cohExportedAt: r.coh_exported_at ? String(r.coh_exported_at) : "",
      pdcStatus: r.pdc_status ? asStr(r.pdc_status) : "",
    }));
  });

export const getReceipt = createServerFn({ method: "GET", name: "sales.getReceipt" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "receipts", "view");
    const rows = await sql.query<Record<string, unknown>>(
      `select r.*, c.customer_code, c.name as customer_name, c.balance as customer_balance, i.invoice_no
       from receipts r join customers c on c.id = r.customer_id
       left join invoices i on i.id = r.invoice_id
       where r.id = $1`,
      [data.id],
    );
    if (!rows[0]) throw new Error("Receipt not found");
    const r = rows[0];
    return {
      id: asStr(r.id),
      receiptNo: asStr(r.receipt_no),
      receiptDate: asDate(r.receipt_date),
      customerId: asStr(r.customer_id),
      customerCode: asStr(r.customer_code),
      customerName: asStr(r.customer_name),
      customerBalance: asNum(r.customer_balance),
      invoiceId: r.invoice_id ? asStr(r.invoice_id) : null,
      invoiceNo: r.invoice_no ? asStr(r.invoice_no) : null,
      amount: asNum(r.amount),
      discountAmount: asNum(r.discount_amount),
      ...whtOfRow(r),
      paymentMethod: asStr(r.payment_method),
      cashAccount: r.cash_account ? asStr(r.cash_account) : "",
      chequeNo: r.cheque_no ? asStr(r.cheque_no) : "",
      chequeDate: r.cheque_date ? asDate(r.cheque_date) : "",
      bankName: r.bank_name ? asStr(r.bank_name) : "",
      description: r.description ? asStr(r.description) : "",
      notes: r.notes ? asStr(r.notes) : "",
      prevBalance: asNum(r.prev_balance),
      cohExportedAt: r.coh_exported_at ? String(r.coh_exported_at) : "",
      simpleReceipt: r.simple_receipt === true,
      allocations: await receiptAllocRows(sql, data.id),
    };
  });

async function settleInvoicePaid(sql: Awaited<ReturnType<typeof appSql>>, invoiceId: string, settleDelta: number) {
  const inv = await sql.query<Record<string, unknown>>("select * from invoices where id = $1", [invoiceId]);
  if (!inv[0] || isImmediatePay(asStr(inv[0].payment_method))) return;
  const paid = money(Math.max(0, asNum(inv[0].paid_amount) + settleDelta));
  const cred = asNum(inv[0].credit_amount);
  const total = asNum(inv[0].total_amount);
  const bal = money(Math.max(0, total - paid - cred));
  await sql.query("update invoices set paid_amount=$1, balance=$2, status=$3 where id=$4", [
    paid, bal, docStatus(total, paid, cred), invoiceId,
  ]);
  await keepExcessCredit(sql, inv[0], invoiceId, total, paid, cred);
}

/** Rows saved with excess_credit keep it equal to the amount settled above the total. */
async function keepExcessCredit(sql: Awaited<ReturnType<typeof appSql>>, row: Record<string, unknown>, invoiceId: string, total: number, paid: number, cred: number) {
  if (row.excess_credit == null) return;
  await sql.query("update invoices set excess_credit=$1 where id=$2", [invoiceExcessCredit(total, paid, cred), invoiceId]);
}

async function settleInvoiceCredit(sql: Awaited<ReturnType<typeof appSql>>, invoiceId: string, creditDelta: number) {
  const inv = await sql.query<Record<string, unknown>>("select * from invoices where id = $1", [invoiceId]);
  if (!inv[0] || isImmediatePay(asStr(inv[0].payment_method))) return;
  const cred = money(Math.max(0, asNum(inv[0].credit_amount) + creditDelta));
  const paid = asNum(inv[0].paid_amount);
  const total = asNum(inv[0].total_amount);
  const bal = money(Math.max(0, total - paid - cred));
  await sql.query("update invoices set credit_amount=$1, balance=$2, status=$3 where id=$4", [
    cred, bal, docStatus(total, paid, cred), invoiceId,
  ]);
  await keepExcessCredit(sql, inv[0], invoiceId, total, paid, cred);
}

async function receiptAllocRows(sql: Awaited<ReturnType<typeof appSql>>, receiptId: string): Promise<AllocLine[]> {
  try {
    const rows = await sql.query<Record<string, unknown>>(
      "select invoice_id, amount from receipt_allocations where receipt_id = $1 order by id",
      [receiptId],
    );
    return rows.map((r) => ({ id: asStr(r.invoice_id), amount: money(r.amount) })).filter((r) => r.id && r.amount > 0);
  } catch {
    return [];
  }
}

export async function reverseReceiptAlloc(
  sql: Awaited<ReturnType<typeof appSql>>,
  receiptId: string,
  legacyInvoiceId: string,
  legacySettle: number,
) {
  const rows = await receiptAllocRows(sql, receiptId);
  if (rows.length) {
    await ensureAllocationEffects(sql);
    const effects = await sql.query<Record<string, unknown>>(
      "select invoice_id, coalesce(paid_effect, amount) as paid_effect from receipt_allocations where receipt_id = $1",
      [receiptId],
    );
    for (const row of effects) {
      const effect = money(row.paid_effect);
      if (effect > 0.009) await settleInvoicePaid(sql, asStr(row.invoice_id), -effect);
    }
    await sql.query("delete from receipt_allocations where receipt_id = $1", [receiptId]);
    return;
  }
  if (legacyInvoiceId) await settleInvoicePaid(sql, legacyInvoiceId, -legacySettle);
}

async function applyReceiptAlloc(
  sql: Awaited<ReturnType<typeof appSql>>,
  receiptId: string,
  customerId: string,
  lines: AllocLine[],
  received: number,
  discount: number,
) {
  const cap = allocationCapMessage(allocationTotal(lines), received, discount);
  if (cap) throw new Error(cap);
  await ensureAllocationEffects(sql);
  for (const line of lines) {
    const inv = await sql.query<Record<string, unknown>>(
      "select id, customer_id, balance, status, invoice_no from invoices where id = $1",
      [line.id],
    );
    if (!inv[0]) throw new Error("Invoice not found");
    if (asStr(inv[0].customer_id) !== customerId) throw new Error("Invoice does not belong to this customer");
    const status = asStr(inv[0].status);
    if (status === "CANCELLED" || status === "VOID" || status === "REVERSED") throw new Error("That invoice cannot be allocated");
    if (line.amount - money(inv[0].balance) > 0.009) {
      throw new Error(`Allocate amount exceeds outstanding on ${asStr(inv[0].invoice_no)}`);
    }
    await settleInvoicePaid(sql, line.id, line.amount);
    await sql.query(
      "insert into receipt_allocations (id, receipt_id, invoice_id, amount, paid_effect) values ($1,$2,$3,$4,$5)",
      [nid(), receiptId, line.id, line.amount, line.amount],
    );
  }
}

export const updateReceiptAllocations = createServerFn({ method: "POST", name: "sales.updateReceiptAllocations" })
  .middleware([authMiddleware])
  .validator((d: { receiptId?: string; allocations?: unknown; reconcile?: string; operationId?: string }) => ({
    receiptId: String(d?.receiptId || ""),
    allocations: normalizeAllocations(d?.allocations),
    reconcile: (d?.reconcile === "explain" || d?.reconcile === "apply" ? d.reconcile : "") as LinkDecision,
    operationId: String(d?.operationId || ""),
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "receipts", "edit");
    if (!data.receiptId) throw new Error("Receipt is required");
    return withDocSave(
      `receipt-links:${data.receiptId}:${data.operationId || "save"}`,
      () => withTx(sql, async () => {
        await ensureAllocationEffects(sql);
        const rows = await sql.query<Record<string, unknown>>("select * from receipts where id = $1 for update", [data.receiptId]);
        if (!rows[0]) throw new Error("Receipt not found");
        const receipt = rows[0];
        const customerId = asStr(receipt.customer_id);
        const amount = money(receipt.amount);
        const discount = money(receipt.discount_amount);
        const cap = allocationCapMessage(allocationTotal(data.allocations), amount, discount);
        if (cap) throw new Error(cap);
        const old = await sql.query<Record<string, unknown>>(
          "select invoice_id, amount, coalesce(paid_effect, amount) as paid_effect from receipt_allocations where receipt_id = $1",
          [data.receiptId],
        );
        const previous = new Map<string, { amount: number; effect: number }>();
        for (const row of old) previous.set(asStr(row.invoice_id), { amount: money(row.amount), effect: money(row.paid_effect) });
        if (!old.length && receipt.invoice_id) {
          previous.set(asStr(receipt.invoice_id), { amount: money(amount + discount), effect: money(amount + discount) });
        }
        for (const [invoiceId, prev] of previous) {
          if (prev.effect > 0.009) await settleInvoicePaid(sql, invoiceId, -prev.effect);
        }
        await sql.query("delete from receipt_allocations where receipt_id = $1", [data.receiptId]);
        for (const line of data.allocations) {
          const invRows = await sql.query<Record<string, unknown>>("select * from invoices where id = $1 for update", [line.id]);
          const inv = invRows[0];
          if (!inv) throw new Error("Invoice not found");
          if (asStr(inv.customer_id) !== customerId) throw new Error("Invoice does not belong to this customer");
          const status = asStr(inv.status);
          if (status === "CANCELLED" || status === "VOID" || status === "REVERSED") throw new Error("That invoice cannot be allocated");
          const others = await sql.query<Record<string, unknown>>(
            "select amount, coalesce(paid_effect, amount) as paid_effect from receipt_allocations where invoice_id = $1",
            [line.id],
          );
          const applied = money(others.reduce((sum, row) => sum + (money(row.paid_effect) > 0.009 ? money(row.paid_effect) : 0), 0));
          const explained = money(others.reduce((sum, row) => sum + (money(row.paid_effect) <= 0.009 ? money(row.amount) : 0), 0));
          const unexplained = unexplainedSettlement({
            paid: asNum(inv.paid_amount),
            credit: asNum(inv.credit_amount),
            appliedEffects: applied,
            explainedLinks: explained,
          });
          const plan = linkPaidEffect({ nextAmount: line.amount, unexplained, decision: data.reconcile });
          if ("error" in plan) throw new Error(plan.error);
          if (plan.paidEffect > 0.009 && line.amount - money(inv.balance) > 0.009) {
            throw new Error(`Allocate amount exceeds outstanding on ${asStr(inv.invoice_no)}`);
          }
          if (plan.paidEffect > 0.009) await settleInvoicePaid(sql, line.id, plan.paidEffect);
          await sql.query(
            "insert into receipt_allocations (id, receipt_id, invoice_id, amount, paid_effect) values ($1,$2,$3,$4,$5)",
            [nid(), data.receiptId, line.id, line.amount, plan.paidEffect],
          );
        }
        await sql.query("update receipts set invoice_id = $1 where id = $2", [
          data.allocations.length === 1 ? data.allocations[0].id : null,
          data.receiptId,
        ]);
        await relinkVoucherBalances(sql, "receipt", data.receiptId, customerId);
        await writeAudit(sql, staff, {
          action: "LINK_RECEIPT",
          entityType: "Receipt",
          entityId: data.receiptId,
          entityNo: asStr(receipt.receipt_no),
          amount,
          notes: "Allocation links only. Cash, journal and customer balance were not reposted.",
        });
        return { id: data.receiptId, receiptNo: asStr(receipt.receipt_no), allocations: data.allocations };
      }),
      { fingerprint: JSON.stringify({ allocations: data.allocations, reconcile: data.reconcile }) },
    );
  });

export const saveReceipt = createServerFn({ method: "POST", name: "sales.saveReceipt" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const editId = data.id ? String(data.id) : "";
    const ownInvoice = !editId && (data as Record<symbol, unknown>)[INVOICE_RECEIPT] === true;
    const staff = ownInvoice ? await requireInvoiceReceipt(sql, context.userId) : await requireModule(sql, context.userId, "receipts", editId ? "edit" : "add");
    const customerId = String(data.customerId || "");
    if (!customerId) throw new Error("Customer is required");
    const amount = money(data.amount);
    let discountAmount = money(data.discountAmount);
    if (amount <= 0 && discountAmount <= 0) throw new Error("Amount must be greater than zero");
    let settle = money(amount + discountAmount);
    // Fix 957: tax kept back; it is a part of discountAmount (everything settled without cash). An older window that does not send it keeps the saved one.
    const savedWht = editId ? await sql.query<Record<string, unknown>>("select to_jsonb(d)->>'wht_lines' as wht_lines, to_jsonb(d)->>'wht_certs' as wht_certs from receipts d where id = $1", [editId]) : [];
    const wht = checkWithheld(data.withheld === undefined ? whtOfRow(savedWht[0] || {}).withheld.map((l) => ({ id: l.id, amount: l.amount, cert: l.cert, certDate: l.certDate })) : data.withheld,
      activeRegime() === "GEN" ? generalTax().withholding : [], "sales", parseWhtLines(savedWht[0]?.wht_lines), discountAmount);
    if (!wht.ok) throw new Error(wht.error);
    const whtSaved = whtColumns(wht.lines, wht.certs);
    const date = String(data.receiptDate || localTodayISO());
    await assertYearOpen(sql, date, "a receipt", { table: "receipts", column: "receipt_date", id: editId });
    let allocInput = Array.isArray(data.allocations) ? normalizeAllocations(data.allocations) : null;
    const invoiceId = allocInput
      ? (allocInput.length === 1 ? allocInput[0].id : null)
      : (data.invoiceId ? String(data.invoiceId) : null);
    const allocKey = allocInput ? allocInput.map((a) => `${a.id}:${a.amount}`).join(",") : "";
    const cashAccount = String(data.cashAccount || "").trim();
    const paymentMethod = String(data.paymentMethod || "CASH");
    if ((paymentMethod === "CASH" || paymentMethod === "PDC") && !cashAccount) {
      throw new Error(paymentMethod === "PDC"
        ? "Choose the PDC account (P.D.C Receivable)."
        : "Choose a cash account. Add cash accounts under Banking > Cash.");
    }
    if (paymentMethod === "BANK_TRANSFER" && amount > 0 && !cashAccount) throw new Error("Choose a bank account.");
    const chequeNeed = requireChequeDetails(paymentMethod, String(data.chequeNo || ""), String(data.chequeDate || ""));
    if (chequeNeed) throw new Error(chequeNeed);
    const chequeNo = isChequeMethod(paymentMethod) ? String(data.chequeNo || "").trim() : "";
    const chequeDate = isChequeMethod(paymentMethod) ? String(data.chequeDate || "").trim() : "";
    // Fix 715: a blank description stays blank here (the default is built after posting) instead of becoming a bare cheque suffix
    const description = String(data.description || "").trim()
      ? appendChequeToDescription(String(data.description || ""), chequeNo, chequeDate)
      : "";
    const settings = await getSettings(sql);
    const printDesign = parseDocLayouts(settings.invoice_doc_layouts).vouchers?.receipt;
    const receiptPrefix = settings.receipt_prefix || "RV-";
    // Fix 114: the POS settlement receipt always takes the next number itself, even when the company types receipt numbers by hand
    const posAuto = !editId && (data as { autoNumber?: boolean }).autoNumber === true;
    const manualNo = isManualNumbering(settings.receipt_numbering) && !posAuto;
    return withDocSave(
      editId ? `receipt:${editId}` : `receipt-new:${customerId}:${date}:${amount}:${discountAmount}:${invoiceId || ""}:${allocKey}:${paymentMethod}:${cashAccount}`,
      () => withTx(sql, async () => {
      // Fix 315 (audit): a receipt dated in a filed VAT / GST period asks the Hi-Sec PIN like the documents do.
      await guardFiledPeriod(sql, context.userId, staff, { dates: [date], saved: { table: "receipts", column: "receipt_date", id: editId }, pin: (data as { filedPeriodPin?: unknown }).filedPeriodPin, what: "receipt" });
      let receiptBefore: Record<string, unknown> | null = null;
      let previousPosting: PreviousVoucherPosting | undefined;
      let previousSimple = false;
      let receiptNo = "";
      if (editId) {
        const old = await sql.query<Record<string, unknown>>("select * from receipts where id = $1", [editId]);
        if (!old[0]) throw new Error("Receipt not found");
        const keptNo = asStr(old[0].receipt_no);
        if (data.originalReceiptNo != null && String(data.originalReceiptNo).trim() && String(data.originalReceiptNo).trim() !== keptNo) {
          throw new Error("This receipt was changed by someone else. Reload it before saving.");
        }
        if (manualNo) {
          const widthUsed = (await planDocumentNumber(sql, "receipt")).widthUsed;
          const resolved = resolveEditedVoucherNo({
            stored: keptNo,
            submitted: data.receiptNo === undefined ? null : data.receiptNo,
            prefix: receiptPrefix,
            width: widthUsed,
          });
          if (resolved.blank) throw new Error("Receipt number is required.");
          receiptNo = resolved.no;
        } else {
          receiptNo = keptNo;
        }
        const oldAlloc = await receiptAllocRows(sql, editId);
        const allocSame = allocInput
          ? JSON.stringify(oldAlloc) === JSON.stringify(allocInput)
          : sameText(old[0].invoice_id, invoiceId);
        const noAccountingChange =
          sameDate(old[0].receipt_date, date) &&
          sameText(old[0].customer_id, customerId) &&
          allocSame &&
          sameMoney(old[0].amount, amount) &&
          sameMoney(old[0].discount_amount, discountAmount) &&
          sameText(old[0].payment_method, paymentMethod) &&
          sameText(old[0].cash_account, cashAccount) &&
          JSON.stringify(parseWhtLines(old[0].wht_lines)) === JSON.stringify(wht.lines);
        if (noAccountingChange && sameText(old[0].receipt_no, receiptNo)) {
          const chequeChanged = !sameText(old[0].cheque_no, chequeNo) || !sameDate(old[0].cheque_date, chequeDate);
          await sql.query(
            `update receipts set notes=$1, cheque_no=$2, cheque_date=$3, bank_name=$4, description=$5, simple_receipt=$7, wht_certs=$8${chequeChanged ? ", coh_exported_at=null" : ""} where id=$6`,
            [data.notes || null, chequeNo || null, chequeDate || null, data.bankName || null, description || null, editId,
              savedSimpleReceipt(data.simpleReceipt, old[0].simple_receipt === true, plainDiscount(discountAmount, whtSaved.amount)), whtSaved.certs],
          );
          await writeAudit(sql, staff, {
            action: "SAVE_NO_CHANGE",
            entityType: "Receipt",
            entityId: editId,
            entityNo: keptNo,
            amount: money(asNum(old[0].amount)),
            notes: "No accounting changes",
            oldData: { amount: asNum(old[0].amount) },
            newData: { amount: asNum(old[0].amount) },
          });
          return { id: editId, receiptNo: keptNo };
        }
        if (noAccountingChange) {
          try {
            await sql.query(
              `update receipts set receipt_no=$1, notes=$2, cheque_no=$3, cheque_date=$4, bank_name=$5, description=$6, simple_receipt=$8, wht_certs=$9 where id=$7`,
              [
                receiptNo,
                data.notes || null,
                chequeNo || null,
                chequeDate || null,
                data.bankName || null,
                replaceLeadingDocRef(description, "Receipt", keptNo, receiptNo) || null,
                editId,
                savedSimpleReceipt(data.simpleReceipt, old[0].simple_receipt === true, plainDiscount(discountAmount, whtSaved.amount)),
                whtSaved.certs,
              ],
            );
          } catch (err) {
            // eslint-disable-next-line preserve-caught-error -- no cause: isUniqueViolation() reads err.cause, so save-path retry loops would mistake this for a number clash
            if (isUniqueViolation(err) && !isCashVoucherNo(receiptNo)) throw new Error("This receipt number is already used.");
            throw err;
          }
          await sql.query(
            `update vouchers set ref_no = $1,
              narration = case when narration = $2 or left(narration, char_length($2)) = $2
                then $1 || substr(narration, char_length($2) + 1) else narration end
             where source_type = 'Receipt' and source_id = $3
               and coalesce(reversal_of, '') = '' and coalesce(reversed_by, '') = ''`,
            [receiptNo, keptNo, editId],
          );
          await noteUsedDocNo(sql, "next_receipt_no", receiptPrefix, receiptNo);
          await writeAudit(sql, staff, {
            action: "NUMBER_CHANGED",
            entityType: "Receipt",
            entityId: editId,
            entityNo: receiptNo,
            amount: money(asNum(old[0].amount)),
            notes: "Number only. Journal amounts were not reversed.",
            oldData: { receiptNo: keptNo },
            newData: { receiptNo },
          });
          return { id: editId, receiptNo };
        }
        previousSimple = old[0].simple_receipt === true;
        await assertPdcEditable(old[0], true);
        previousPosting = { snapshot: old[0].print_balances, partyId: asStr(old[0].customer_id), amount: asNum(old[0].amount), discount: asNum(old[0].discount_amount) };
        receiptBefore = {
          amount: asNum(old[0].amount),
          discount: asNum(old[0].discount_amount),
          date: asStr(old[0].receipt_date).slice(0, 10),
          customerId: asStr(old[0].customer_id),
          paymentMethod: asStr(old[0].payment_method),
          cashAccount: asStr(old[0].cash_account || ""),
        };
        const oldSettle = money(asNum(old[0].amount) + asNum(old[0].discount_amount));
        await reverseJournalBySource(sql, "Receipt", editId);
        await sql.query("update customers set balance = balance + $1 where id = $2", [oldSettle, asStr(old[0].customer_id)]);
        await reverseReceiptAlloc(sql, editId, old[0].invoice_id ? asStr(old[0].invoice_id) : "", oldSettle);
        await sql.query("delete from receipts where id = $1", [editId]);
      }
      const customer = await sql.query<Record<string, unknown>>("select * from customers where id = $1", [customerId]);
      if (!customer[0]) throw new Error("Customer not found");
      const advance = partyAdvanceWarning({
        side: "customer",
        partyName: asStr(customer[0].name),
        currentDue: asNum(customer[0].balance),
        cash: amount,
        discount: discountAmount,
        withheld: whtSaved.amount,
        previousEffect: 0,
      });
      if (advance && Math.abs(money(data.advanceAck) - advance.advance) > 0.02) throw new Error(advance.message);
      // Fix 258: with the setting on, a leftover up to the limit that this receipt would leave on an invoice is settled
      // as a small discount, so the invoice shows PAID with 0.00 and the customer balance is exact.
      let receiptNotes = data.notes ? String(data.notes) : "";
      if (settings.small_balance_settle && amount > 0) {
        const limit = smallBalanceLimit(settings.small_balance_limit);
        let extra = 0;
        const balances = new Map<string, number>();
        for (const line of allocInput || []) {
          const row = await sql.query<Record<string, unknown>>("select balance, payment_method, customer_id from invoices where id = $1", [line.id]);
          if (row[0] && asStr(row[0].customer_id) === customerId && !isImmediatePay(asStr(row[0].payment_method))) balances.set(line.id, money(asNum(row[0].balance)));
        }
        if (allocInput) {
          const plan = planSmallSettle(allocInput, balances, limit);
          if (plan.extra > 0) {
            allocInput = plan.lines;
            extra = plan.extra;
          }
        } else if (invoiceId) {
          const row = await sql.query<Record<string, unknown>>("select balance, payment_method, customer_id from invoices where id = $1", [invoiceId]);
          if (row[0] && asStr(row[0].customer_id) === customerId && !isImmediatePay(asStr(row[0].payment_method))) {
            const left = money(asNum(row[0].balance) - settle);
            if (isSmallLeftover(left, limit)) extra = left;
          }
        }
        if (extra > 0) {
          discountAmount = money(discountAmount + extra);
          settle = money(amount + discountAmount);
          receiptNotes = `${receiptNotes ? receiptNotes + " | " : ""}Small balance ${extra.toFixed(2)} settled as discount`;
        }
      }
      // Fix 768: a NEW receipt starts with the customer's remembered "Simple receipt" choice (made in the print preview).
      if (!editId) previousSimple = customer[0].simple_receipt === true;
      const prevBalance = asNum(customer[0].balance);
      const id = editId || nid();
      const insertReceipt = async (docNo: string) => {
        receiptNo = docNo;
        await sql.query(
          `insert into receipts (id, receipt_no, receipt_date, customer_id, invoice_id, amount, discount_amount, payment_method, cash_account, cheque_no, cheque_date, bank_name, notes, prev_balance, created_by, description, simple_receipt, wht_amount, wht_lines, wht_certs)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
          [id, docNo, date, customerId, invoiceId, amount, discountAmount, paymentMethod,
            cashAccount, chequeNo || null, chequeDate || null, data.bankName || null,
            receiptNotes || null, prevBalance, staff.name, description || null,
            savedSimpleReceipt(data.simpleReceipt, previousSimple, plainDiscount(discountAmount, whtSaved.amount)), whtSaved.amount, whtSaved.lines, whtSaved.certs],
        );
        if (!editId) await recordCreator(sql, "receipt", id, staff);
      };
      if (editId) {
        await insertManualVoucherNo({ no: receiptNo, label: "receipt" }, insertReceipt);
        await noteUsedDocNo(sql, "next_receipt_no", receiptPrefix, receiptNo);
      } else if (manualNo) {
        const formatted = formatVoucherNo(String(data.receiptNo ?? ""), receiptPrefix, (await planDocumentNumber(sql, "receipt")).widthUsed);
        if (!formatted) throw new Error("Receipt number is required.");
        await insertManualVoucherNo({ no: formatted, label: "receipt" }, insertReceipt);
        await noteUsedDocNo(sql, "next_receipt_no", receiptPrefix, formatted);
      } else {
        const assigned = await insertRetryingDocNo(
          sql,
          {
            nextField: "next_receipt_no",
            prefixField: "receipt_prefix",
            defaultPrefix: "RV-",
            padWidth: posAuto ? (await planDocumentNumber(sql, "receipt")).widthUsed || 5 : 5,
            preferredNo: "",
            label: "Receipt",
            docDate: date,
          },
          insertReceipt,
        );
        receiptNo = assigned.no;
      }
      const balanceAfter = await sql.query<{ balance: number }>("update customers set balance = balance - $1 where id = $2 returning balance", [settle, customerId]);
      if (allocInput) await applyReceiptAlloc(sql, id, customerId, allocInput, amount, discountAmount);
      else if (invoiceId) await settleInvoicePaid(sql, invoiceId, settle);
      const snapshot = await saveVoucherBalances(sql, "receipt", id, customerId, asNum(balanceAfter[0].balance), invoiceId, settle, previousPosting, { amount, discount: discountAmount });
      const generatedDescription = !editId && !String(data.description || "").trim()
        ? await saveVoucherDefaultDescription(sql, "receipt", printDesign, {
          id, no: receiptNo, party: asStr(customer[0].name), partyId: customerId, linkedId: invoiceId,
          amount, discount: discountAmount, date, method: paymentMethod, currency: settings.currency, chequeNo, chequeDate, snapshot,
        })
        : "";
      await postReceiptJournal(sql, {
        id, receiptNo, receiptDate: date, amount, discountAmount, withheld: wht.lines,
        paymentMethod, cashAccount, customerName: asStr(customer[0].name), createdBy: staff.name,
        chequeNo, chequeDate,
      });
      await stampNewPdc(sql, "receipts", id, paymentMethod);
      await writeAudit(sql, staff, {
        action: editId ? "EDITED" : "CREATED",
        entityType: "Receipt",
        entityId: id,
        entityNo: receiptNo,
        customerId,
        customerName: asStr(customer[0].name),
        amount,
        notes: editId ? "Amount corrected by user" : "",
        oldData: receiptBefore,
        newData: {
          amount,
          discount: discountAmount,
          date,
          customerId,
          paymentMethod,
          cashAccount,
          simpleReceipt: savedSimpleReceipt(data.simpleReceipt, previousSimple, plainDiscount(discountAmount, whtSaved.amount)),
          ...(wht.lines.length ? { withheld: wht.lines } : {}),
        },
      });
      return { id, receiptNo, ...(generatedDescription ? { description: generatedDescription } : {}) };
    }),
      editId ? { fingerprint: JSON.stringify(data) } : { replay: false },
    );
  });

/**
 * Fix 768: the "Simple receipt" tick in the print preview. Saves the choice with the receipt (so Print, PDF, WhatsApp follow it)
 * and remembers it on the customer: the customer's next receipt starts with it. Nothing in the books changes.
 */
export const setReceiptSimple = createServerFn({ method: "POST", name: "sales.setReceiptSimple" })
  .middleware([authMiddleware])
  .validator((d: { id?: string; simple?: boolean }) => ({ id: String(d?.id || ""), simple: d?.simple === true }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "receipts", "edit");
    if (!data.id) throw new Error("Receipt is required");
    return withTx(sql, async () => {
      const rows = await sql.query<Record<string, unknown>>("select * from receipts where id = $1 for update", [data.id]);
      const r = rows[0];
      if (!r) throw new Error("Receipt not found");
      if (!simpleReceiptApplies(plainDiscount(r.discount_amount, whtTotal(parseWhtLines(r.wht_lines))))) throw new Error("This receipt has no settlement discount, so there is nothing to hide.");
      if ((r.simple_receipt === true) !== data.simple) {
        await sql.query("update receipts set simple_receipt = $1 where id = $2", [data.simple, data.id]);
      }
      const customerId = asStr(r.customer_id);
      if (customerId) await sql.query("update customers set simple_receipt = $1 where id = $2 and simple_receipt is distinct from $1", [data.simple, customerId]);
      await writeAudit(sql, staff, {
        action: "RECEIPT_SIMPLE_PRINT", entityType: "Receipt", entityId: data.id, entityNo: asStr(r.receipt_no),
        customerId, amount: asNum(r.amount),
        notes: data.simple ? "Prints Total settlement only" : "Prints the settlement discount",
        newData: { simpleReceipt: data.simple },
      });
      return { id: data.id, simple: data.simple };
    });
  });

/**
 * Fix 258: unpaid invoices whose balance is not more than the small-balance limit (0.01 left after a receipt).
 * The Settings screen settles each one through the normal receipt save (discount only, no cash), so every one gets a
 * receipt number, a journal and an audit row. Read only here.
 */
export const listSmallBalances = createServerFn({ method: "GET", name: "sales.listSmallBalances" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "receipts", "add");
    const settings = await getSettings(sql);
    const limit = smallBalanceLimit(settings.small_balance_limit);
    const rows = await sql.query<Record<string, unknown>>(
      `select i.id, i.invoice_no, i.invoice_date, i.customer_id, c.name as customer_name, i.balance, c.balance as customer_balance
         from invoices i join customers c on c.id = i.customer_id
        where i.balance > ${moneyHalfUnit()} and i.balance <= $1
          and upper(coalesce(i.status, '')) in ('ISSUED', 'PARTIALLY_PAID', 'PARTIAL')
          and upper(coalesce(i.payment_method, 'CREDIT')) not in ('CASH', 'BANK_TRANSFER', 'CARD')
        order by i.invoice_date, i.invoice_no`,
      [limit + 0.0001],
    );
    // Fix 268: customers below zero that already had a small balance settled (a read-only list to look at, nothing is changed)
    const negatives = await sql.query<Record<string, unknown>>(
      `select c.id, c.customer_code, c.name, c.balance from customers c
        where c.balance < -0.004 and exists (select 1 from audit_logs a where a.action = 'SMALL_BALANCE_SETTLED' and a.customer_id = c.id)
        order by c.balance, c.name limit 100`,
    );
    return {
      limit,
      rows: rows.map((r) => {
        const balance = money(asNum(r.balance));
        const customerBalance = money(asNum(r.customer_balance));
        return { id: asStr(r.id), invoiceNo: asStr(r.invoice_no), date: asStr(r.invoice_date).slice(0, 10), customerId: asStr(r.customer_id), customerName: asStr(r.customer_name), balance, customerBalance, blocked: !customerCoversSettle(customerBalance, balance) };
      }),
      negatives: negatives.map((r) => ({ id: asStr(r.id), code: asStr(r.customer_code), name: asStr(r.name), balance: money(asNum(r.balance)) })),
    };
  });

/**
 * Fix 259: settles ONE small leftover (balance up to the small-balance limit) as a normal journal voucher with its own JV
 * number: Dr Discount Allowed / Cr Accounts Receivable (customer), then the invoice is marked paid for that amount. No
 * receipt is made, so no RV number is used. The customer statement shows the journal row.
 */
export const settleSmallBalance = createServerFn({ method: "POST", name: "sales.settleSmallBalance" })
  .middleware([authMiddleware])
  .validator((d: { invoiceId?: string }) => ({ invoiceId: String(d?.invoiceId || "") }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "receipts", "add");
    if (!data.invoiceId) throw new Error("Invoice is required");
    const settings = await getSettings(sql);
    const limit = smallBalanceLimit(settings.small_balance_limit);
    const date = localTodayISO();
    await assertYearOpen(sql, date, "a small balance settlement");
    return withTx(sql, async () => {
      const rows = await sql.query<Record<string, unknown>>(
        "select i.*, c.name as customer_name from invoices i join customers c on c.id = i.customer_id where i.id = $1 for update of i",
        [data.invoiceId],
      );
      const inv = rows[0];
      if (!inv) throw new Error("Invoice not found");
      const status = asStr(inv.status).toUpperCase();
      if (status === "CANCELLED" || status === "VOID" || status === "REVERSED" || status === "DRAFT") throw new Error("That invoice cannot be settled");
      if (isImmediatePay(asStr(inv.payment_method))) throw new Error("That invoice was paid at once");
      const left = money(asNum(inv.balance));
      if (!isSmallLeftover(left, limit)) throw new Error(`The balance of ${asStr(inv.invoice_no)} is not a small balance (limit ${limit.toFixed(2)}).`);
      // Fix 268: the customer's own balance must cover it, or a journal / receipt already cleared it and settling would push the customer below zero
      const customerRow = (await sql.query<Record<string, unknown>>("select balance from customers where id = $1 for update", [asStr(inv.customer_id)]))[0];
      const customerBalance = money(asNum(customerRow?.balance));
      if (!customerCoversSettle(customerBalance, left)) throw new Error(customerTooLowMessage(asStr(inv.customer_name), customerBalance, asStr(inv.invoice_no), left));
      const jvNo = await allocateJvNo(sql);
      const v = await postJournalEntry(sql, {
        date,
        voucherType: "JOURNAL",
        refNo: jvNo,
        narration: "Round off",
        sourceType: "Manual",
        createdBy: staff.name,
        lines: [
          { code: AC.DISCOUNT_ALLOWED, debit: left, narration: "Round off" },
          { code: AC.AR, credit: left, narration: "Round off", partyType: "customer", partyId: asStr(inv.customer_id), partyName: asStr(inv.customer_name) },
        ],
      });
      try {
        await sql.query("update vouchers set jv_no = $1, source_id = coalesce(nullif(source_id, ''), $2) where id = $2", [jvNo, v.id]);
      } catch {
        await sql.query("update vouchers set jv_no = $1 where id = $2", [jvNo, v.id]).catch(() => undefined);
      }
      await settleInvoicePaid(sql, data.invoiceId, left);
      await writeAudit(sql, staff, {
        action: "SMALL_BALANCE_SETTLED",
        entityType: "Invoice",
        entityId: data.invoiceId,
        entityNo: asStr(inv.invoice_no),
        customerId: asStr(inv.customer_id),
        customerName: asStr(inv.customer_name),
        amount: left,
        notes: `Settled as discount by journal ${jvNo}`,
      });
      return { id: v.id, jvNo, invoiceNo: asStr(inv.invoice_no), amount: left };
    });
  });

export const listCreditNotes = createServerFn({ method: "GET", name: "sales.listCreditNotes" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; sortBy?: string; sortDir?: string }) => ({ q: String(d?.q ?? ""), sortBy: String(d?.sortBy ?? ""), sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "creditNotes", "view");
    const q = data.q.trim();
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      doc: { sql: "cn.credit_note_no", kind: "doc" },
      date: { sql: "cn.credit_date", kind: "date" },
      customer: { sql: "c.name", kind: "text" },
      invoice: { sql: "i.invoice_no", kind: "doc" },
      amount: { sql: "cn.amount", kind: "number" },
    }, "cn.credit_date desc nulls last, cn.id asc");
    const search = listSearchSql(q, {
      text: ["cn.credit_note_no", "i.invoice_no", "to_jsonb(cn)->>'reason'"],
      dates: ["cn.credit_date"], amounts: ["cn.amount"], party: { kind: "customer", id: "cn.customer_id" },
    });
    const rows = await sql.query<Record<string, unknown>>(
      `select cn.*, c.customer_code, c.name as customer_name, i.invoice_no${q ? `, ${partyFoundSql("c")}` : ""}
       from credit_notes cn join customers c on c.id = cn.customer_id
       left join invoices i on i.id = cn.invoice_id
       ${search.clause ? `where ${search.clause}` : ""} order by ${order} limit 200`, search.params);
    return rows.map((r) => ({
      found: foundInRow(q, r, [["Reason", r.reason]]),
      id: asStr(r.id), creditNoteNo: asStr(r.credit_note_no), creditDate: asDate(r.credit_date),
      customerId: asStr(r.customer_id), customerCode: asStr(r.customer_code), customerName: asStr(r.customer_name),
      invoiceId: r.invoice_id ? asStr(r.invoice_id) : null, invoiceNo: r.invoice_no ? asStr(r.invoice_no) : null,
      amount: asNum(r.amount), vatAmount: asNum(r.vat_amount), reason: r.reason ? asStr(r.reason) : "",
    }));
  });

type CreditLine = {
  itemId: string;
  invoiceItemId: string;
  description: string;
  extraDesc: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  vatAmount: number;
  sort: number;
};

/** The returned lines the screen sends. Empty when this is an amount-only credit. */
function creditLinesOf(raw: unknown): CreditLine[] {
  if (!Array.isArray(raw)) return [];
  const out: CreditLine[] = [];
  raw.forEach((row, index) => {
    if (!row || typeof row !== "object") return;
    const rec = row as Record<string, unknown>;
    const quantity = Number(rec.quantity);
    if (quantity < 0) throw new Error("Credit note return quantities cannot be negative.");
    if (!Number.isFinite(quantity) || [rec.unitPrice, rec.amount, rec.vatAmount].some((v) => v != null && !Number.isFinite(Number(v)))) {
      throw new Error("Credit note quantities and amounts must be finite numbers.");
    }
    const description = String(rec.description || "").trim();
    if (!description || quantity <= 0) return;
    const unitPrice = money(rec.unitPrice);
    const amount = rec.amount == null || rec.amount === "" ? money(quantity * unitPrice) : money(rec.amount);
    out.push({
      itemId: String(rec.itemId || ""),
      invoiceItemId: String(rec.invoiceItemId || ""),
      description,
      extraDesc: String(rec.extraDesc || "").trim(),
      quantity,
      unitPrice,
      amount,
      vatAmount: money(rec.vatAmount),
      sort: index,
    });
  });
  return out;
}

async function ensureCreditNoteItems(sql: Awaited<ReturnType<typeof appSql>>) {
  await sql.query(
    `create table if not exists credit_note_items (
      id text primary key,
      credit_note_id text not null,
      invoice_item_id text,
      item_id text,
      description text not null,
      extra_desc text,
      quantity double precision not null default 0,
      unit_price double precision not null default 0,
      amount double precision not null default 0,
      vat_amount double precision not null default 0,
      sort_order integer not null default 0
    )`,
  );
}

/** Same shape as an invoice line: one saved row per returned item. An amount-only note keeps one reason line. */
async function replaceCreditNoteItems(
  sql: Awaited<ReturnType<typeof appSql>>,
  id: string,
  lines: CreditLine[],
  fallback: { description: string; net: number; vat: number },
) {
  await ensureCreditNoteItems(sql);
  await sql.query("delete from credit_note_items where credit_note_id = $1", [id]);
  const rows = lines.length
    ? lines
    : [{
        itemId: "",
        invoiceItemId: "",
        description: fallback.description || "Credit note",
        extraDesc: "",
        quantity: 1,
        unitPrice: money(fallback.net),
        amount: money(fallback.net),
        vatAmount: money(fallback.vat),
        sort: 0,
      }];
  for (const line of rows) {
    await sql.query(
      `insert into credit_note_items
        (id, credit_note_id, invoice_item_id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, sort_order)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [nid(), id, line.invoiceItemId || null, line.itemId || null, line.description, line.extraDesc || null, line.quantity, line.unitPrice, line.amount, line.vatAmount, line.sort],
    );
  }
}

async function loadCreditNoteItems(sql: Awaited<ReturnType<typeof appSql>>, id: string) {
  await ensureCreditNoteItems(sql);
  const rows = await sql.query<Record<string, unknown>>(
    `select cni.*, it.code as item_code, it.unit as item_unit, it.hsn_code, it.name_ar as item_name_ar
     from credit_note_items cni
     left join items it on it.id = cni.item_id
     where cni.credit_note_id = $1
     order by cni.sort_order, cni.id`,
    [id],
  ).catch(async () => sql.query<Record<string, unknown>>(
    `select * from credit_note_items where credit_note_id = $1 order by sort_order, id`,
    [id],
  ));
  return rows.map((r) => ({
    id: asStr(r.id),
    itemId: r.item_id ? asStr(r.item_id) : "",
    invoiceItemId: r.invoice_item_id ? asStr(r.invoice_item_id) : "",
    description: asStr(r.description),
    extraDesc: r.extra_desc ? asStr(r.extra_desc) : "",
    nameAr: r.item_name_ar ? asStr(r.item_name_ar) : "",
    code: r.item_code ? asStr(r.item_code) : "",
    unit: r.item_unit ? asStr(r.item_unit) : "",
    hsnCode: r.hsn_code ? asStr(r.hsn_code) : "",
    quantity: asNum(r.quantity),
    unitPrice: asNum(r.unit_price),
    amount: asNum(r.amount),
    vatAmount: asNum(r.vat_amount),
  }));
}

export const creditNoteInvoices = createServerFn({ method: "GET", name: "sales.creditNoteInvoices" })
  .middleware([authMiddleware])
  .validator((d: { customerId: string; q?: string; page?: number }) => ({ customerId: String(d.customerId || "").trim(), q: String(d.q || "").slice(0, 200), page: Math.max(0, Math.min(10000, Math.floor(Number(d.page) || 0))) }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "creditNotes", "view");
    if (!data.customerId) throw new Error("Select a customer first.");
    const found = ilikeAnd(searchTerms(data.q), ["i.invoice_no", "i.invoice_date::text", "i.total_amount::text"]);
    const params: unknown[] = [...found.params, data.customerId, data.page * 50];
    const rows = await sql.query<Record<string, unknown>>(
      `select i.id, i.invoice_no, i.invoice_date, i.total_amount,
        coalesce((select sum(cn.amount) from credit_notes cn where cn.invoice_id=i.id),0) as credited
       from invoices i where i.customer_id=$${params.length - 1} and i.status <> 'CANCELLED'
       ${found.clause ? `and (${found.clause})` : ""}
       order by i.invoice_date desc, i.created_at desc, i.id limit 51 offset $${params.length}`, params,
    );
    return { rows: rows.slice(0, 50).map(row => ({ id: asStr(row.id), invoiceNo: asStr(row.invoice_no), date: asDate(row.invoice_date), total: asNum(row.total_amount), credited: money(row.credited), availableCredit: money(Math.max(0, asNum(row.total_amount) - asNum(row.credited))) })), hasMore: rows.length > 50 };
  });

export const creditNoteReturnSource = createServerFn({ method: "GET", name: "sales.creditNoteReturnSource" })
  .middleware([authMiddleware])
  .validator((d: { customerId: string; invoiceId: string; editId?: string }) => ({ customerId: String(d.customerId || "").trim(), invoiceId: String(d.invoiceId || "").trim(), editId: String(d.editId || "").trim() }))
  .handler(async ({ data, context }): Promise<CreditReturnSource> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "creditNotes", "view");
    const heads = await sql.query<Record<string, unknown>>("select * from invoices where id=$1 and customer_id=$2 and status <> 'CANCELLED'", [data.invoiceId, data.customerId]);
    if (!heads[0]) throw new Error("This invoice is not available for the selected customer.");
    if (data.editId) {
      const note = await sql.query("select id from credit_notes where id=$1 and invoice_id=$2 and customer_id=$3", [data.editId, data.invoiceId, data.customerId]);
      if (!note.length) throw new Error("The credit note does not belong to this invoice.");
    }
    const head = heads[0];
    const prior = await sql.query<Record<string, unknown>>("select coalesce(sum(amount),0) as amount, coalesce(sum(round_off_amount),0) as round from credit_notes where invoice_id=$1 and id<>$2", [data.invoiceId, data.editId]);
    const creditedLines = await creditedInvoiceLines(sql, data.invoiceId, data.editId);
    const byLine = new Map([...creditedLines].map(([id, line]) => [id, line.quantity]));
    const raw = await sql.query<Record<string, unknown>>("select * from invoice_items where invoice_id=$1 order by sort_order, id", [data.invoiceId]);
    // Older notes may have stock returns but no saved item rows. Allocate those base units once,
    // in the same order as returnFromInvoice, after subtracting returns already identified by line.
    const stock = await sql.query<Record<string, unknown>>(`select sm.item_id, sum(sm.quantity) as quantity from stock_movements sm
      join credit_notes cn on (sm.source_id=cn.id or (coalesce(sm.source_id,'')='' and sm.reference=cn.credit_note_no))
      where cn.invoice_id=$1 and cn.id<>$2 and sm.type='IN' and coalesce(sm.source_type,'') in ('','Credit note') group by sm.item_id`, [data.invoiceId, data.editId]);
    const legacy = new Map(stock.map(row => [asStr(row.item_id), asNum(row.quantity)]));
    for (const row of raw) {
      const item = asStr(row.item_id), factor = asNum(row.unit_factor) > 0 ? asNum(row.unit_factor) : 1;
      legacy.set(item, Math.max(0, (legacy.get(item) || 0) - (byLine.get(asStr(row.id)) || 0) * factor));
    }
    const oldByLine = new Map<string, number>();
    for (const row of [...raw].reverse()) {
      const item = asStr(row.item_id), factor = asNum(row.unit_factor) > 0 ? asNum(row.unit_factor) : 1;
      const taken = Math.min(Math.max(0, asNum(row.quantity) - (byLine.get(asStr(row.id)) || 0)), (legacy.get(item) || 0) / factor);
      oldByLine.set(asStr(row.id), taken); legacy.set(item, Math.max(0, (legacy.get(item) || 0) - taken * factor));
    }
    const subtotal = asNum(head.subtotal), discount = asNum(head.discount);
    const lineJobs = [...new Set(raw.map(row => asStr(row.job_id)).filter(Boolean))];
    // Fix 487: an invoice with VAT-inclusive lines gives each line its exact share of the discount (the books' split), so a full
    // return gives back exactly the invoice's net and VAT; other invoices keep the earlier pro-rata figures.
    const inclusiveDoc = raw.some(row => inclRateOf(row.unit_price_incl) !== null);
    const afterDiscount = inclusiveDoc ? inclusiveLineNets(raw.map(row => asNum(row.amount)), discount) : null;
    return {
      id: asStr(head.id), invoiceNo: asStr(head.invoice_no), date: asDate(head.invoice_date), total: money(head.total_amount), credited: money(prior[0]?.amount),
      availableCredit: money(Math.max(0, asNum(head.total_amount) - asNum(prior[0]?.amount))), roundOffAmount: money(head.round_off_amount), creditedRoundOff: money(prior[0]?.round),
      placeOfSupplyId: asStr(head.place_of_supply_id), jobId: lineJobs.length === 1 ? lineJobs[0] : asStr(head.job_id), vatKind: asStr(head.vat_kind), vatRatePct: head.vat_rate_pct == null ? null : asNum(head.vat_rate_pct),
      lines: raw.map((row, index) => {
        const quantity = asNum(row.quantity), returnedQuantity = (byLine.get(asStr(row.id)) || 0) + (oldByLine.get(asStr(row.id)) || 0);
        return { id: asStr(row.id), itemId: asStr(row.item_id), description: asStr(row.description), extraDesc: asStr(row.extra_desc), unit: asStr(row.unit_label), quantity, returnedQuantity,
          availableQuantity: Math.max(0, quantity - returnedQuantity), unitPrice: asNum(row.unit_price),
          amount: afterDiscount ? afterDiscount[index] : subtotal > 0 ? money(asNum(row.amount) * (subtotal - discount) / subtotal) : money(row.amount), vatAmount: money(row.vat_amount),
          inclusive: inclRateOf(row.unit_price_incl) !== null, credited: creditedLines.get(asStr(row.id)) };
      }),
    };
  });

export const getCreditNote = createServerFn({ method: "GET", name: "sales.getCreditNote" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "creditNotes", "view");
    const rows = await sql.query<Record<string, unknown>>(
      `select cn.*, c.customer_code, c.name as customer_name, c.phone1, c.phone2, c.trn, c.address, to_jsonb(c)->>'city' as party_city, i.invoice_no, i.invoice_date
       from credit_notes cn join customers c on c.id = cn.customer_id
       left join invoices i on i.id = cn.invoice_id
       where cn.id = $1`,
      [data.id],
    );
    if (!rows[0]) throw new Error("Credit note not found");
    const r = rows[0];
    const items = await loadCreditNoteItems(sql, data.id);
    return {
      id: asStr(r.id),
      creditNoteNo: asStr(r.credit_note_no),
      creditDate: asDate(r.credit_date),
      roundOffAmount: asNum(r.round_off_amount),
      customerId: asStr(r.customer_id),
      customerCode: asStr(r.customer_code),
      customerName: asStr(r.customer_name),
      customerPhone: partyPhones(r),
      customerTrn: r.trn ? asStr(r.trn) : "",
      customerAddress: partyAddress(r.address, r.party_city),
      invoiceId: r.invoice_id ? asStr(r.invoice_id) : null,
      invoiceNo: r.invoice_no ? asStr(r.invoice_no) : null,
      invoiceDate: r.invoice_date ? asDate(r.invoice_date) : "",
      amount: asNum(r.amount),
      vatAmount: asNum(r.vat_amount),
      reason: r.reason ? asStr(r.reason) : "",
      notes: r.notes ? asStr(r.notes) : "",
      placeOfSupplyId: r.place_of_supply_id ? asStr(r.place_of_supply_id) : "",
      placeOfSupplyName: r.place_of_supply_name ? asStr(r.place_of_supply_name) : "",
      items,
    };
  });

export const saveCreditNote = createServerFn({ method: "POST", name: "sales.saveCreditNote" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    assertDocumentsReleased("Saving a credit note");
    const editId = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "creditNotes", editId ? "edit" : "add");
    if (editId) await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const customerId = String(data.customerId || "");
    const amount = money(data.amount);
    if (!customerId || amount <= 0) throw new Error("Customer and amount required");
    const reason = String(data.reason || "").trim();
    if (!reason) throw new Error("A credit note needs a short reason, such as goods returned or a price reduction.");
    const savedLines = editId ? creditLinesOf(await loadCreditNoteItems(sql, editId)) : [];
    const lines = data.items === undefined ? savedLines : creditLinesOf(data.items);
    if (Array.isArray(data.items) && !lines.length && (data.items.length || savedLines.some((line) => line.itemId || line.invoiceItemId))) throw new Error("Select a positive returned quantity.");
    const returned = lines.some((line) => line.itemId || line.invoiceItemId)
      ? lines.filter((line) => line.itemId || line.invoiceItemId).map((line) => ({ itemId: line.itemId, invoiceItemId: line.invoiceItemId, quantity: line.quantity }))
      : returnedLines(data.items);
    const invoiceId = data.invoiceId ? String(data.invoiceId) : null;
    const date = String(data.creditDate || localTodayISO());
    await assertYearOpen(sql, date, "a credit note", { table: "credit_notes", column: "credit_date", id: editId });
    return withDocSave(
      editId ? `credit-note:${editId}` : `credit-note-new:${customerId}:${date}:${amount}:${invoiceId || ""}`,
      () => withTx(sql, async () => {
      await assertEInvoiceNotSent(sql, "credit-note", editId); // Fix 265: a sent e-credit note cannot be edited
      await guardFiledPeriod(sql, context.userId, staff, { dates: [date], saved: { table: "credit_notes", column: "credit_date", id: editId }, pin: (data as { filedPeriodPin?: unknown }).filedPeriodPin, what: "credit note" });
      // Serialize linked returns while reading the amounts already credited.
      const linked = invoiceId ? (await sql.query<{ vat_kind: string }>("select vat_kind from invoices where id = $1 for update", [invoiceId]))[0] : undefined;
      const linkedKind = linked?.vat_kind || "";
      const serverVat = await resolveNoteVat(sql, {
        side: "sale", editId, linkedId: invoiceId, amount, browserVat: data.vatAmount, returned,
        preserveStored: JSON.stringify(savedLines) === JSON.stringify(lines),
        gst: usesComponentTax() ? { placeId: await notePlaceId(sql, "credit_notes", editId, customerId) } : undefined,
      });
      const vatAmount = boundedNoteVat(amount, serverVat, linkedKind);
      const vatNotice = usesComponentTax() ? noteVatNotice(data.vatAmount, vatAmount, "credit note") : "";
      let keptNoteJob = "";
      let keptCreatedAt: unknown = null;
      let keptSnapshot: unknown = null;
      if (editId) {
        const old = await sql.query<Record<string, unknown>>("select * from credit_notes where id = $1", [editId]);
        if (!old[0]) throw new Error("Credit note not found");
        if (!("notes" in data)) data.notes = old[0].notes;
        if (!("placeOfSupplyId" in data)) data.placeOfSupplyId = old[0].place_of_supply_id || "";
        keptNoteJob = old[0].job_id ? asStr(old[0].job_id) : "";
        keptCreatedAt = old[0].created_at;
        keptSnapshot = old[0].issue_snapshot ?? null;
        if (!data.creditNoteNo) data.creditNoteNo = asStr(old[0].credit_note_no);
        const noAccountingChange =
          sameDate(old[0].credit_date, date) &&
          sameText(old[0].customer_id, customerId) &&
          sameText(old[0].invoice_id, invoiceId) &&
          sameMoney(old[0].amount, amount) &&
          sameMoney(old[0].vat_amount, vatAmount) &&
          JSON.stringify(savedLines) === JSON.stringify(lines);
        if (noAccountingChange) {
          await sql.query(
            `update credit_notes set reason=$1, notes=$2 where id=$3`,
            [reason, "notes" in data ? data.notes || null : old[0].notes, editId],
          );
          if ("placeOfSupplyId" in data) await stampPlace(sql, "credit_notes", editId, String(data.placeOfSupplyId || ""));
          await writeAudit(sql, staff, {
            action: "UPDATE_CREDIT_NOTE", entityType: "CreditNote", entityId: editId,
            entityNo: asStr(old[0].credit_note_no), amount,
          });
          return { id: editId, creditNoteNo: asStr(old[0].credit_note_no) };
        }
        const oldAmt = money(asNum(old[0].amount));
        await reverseJournalBySource(sql, "CreditNote", editId);
        await reverseStockRef(sql, asStr(old[0].credit_note_no), "Credit note", editId);
        await sql.query("update customers set balance = balance + $1 where id = $2", [oldAmt, asStr(old[0].customer_id)]);
        if (old[0].invoice_id) await settleInvoiceCredit(sql, asStr(old[0].invoice_id), -oldAmt);
        await ensureCreditNoteItems(sql);
        await sql.query("delete from credit_note_items where credit_note_id = $1", [editId]);
        await sql.query("delete from credit_notes where id = $1", [editId]);
      }
      if (invoiceId) {
        const doc = await sql.query<Record<string, unknown>>("select invoice_no, customer_id, total_amount, status from invoices where id = $1", [invoiceId]);
        if (!doc[0] || asStr(doc[0].status) === "CANCELLED") throw new Error("The linked invoice is no longer available. Choose an active invoice.");
        const noted = await sql.query<Record<string, unknown>>("select coalesce(sum(amount), 0) as n from credit_notes where invoice_id = $1", [invoiceId]);
        const remainingCredit = money(Math.max(0, asNum(doc[0].total_amount) - asNum(noted[0]?.n)));
        if (amount - remainingCredit > moneyHalfUnit()) throw new Error(`The credit notes would add up to more than the invoice. Only ${remainingCredit} is left to credit.`);
        if (doc[0]) {
          const problem = noteLinkProblem({
            kind: "credit", noteParty: customerId, docParty: asStr(doc[0].customer_id), docNo: asStr(doc[0].invoice_no),
            docTotal: asNum(doc[0].total_amount), alreadyNoted: asNum(noted[0]?.n), amount,
          });
          if (problem) throw new Error(problem);
        }
      }
      const id = editId || nid();
      let creditNoteNo = String(data.creditNoteNo || "");
      if (editId) {
        await sql.query(
          `insert into credit_notes (id, credit_note_no, credit_date, customer_id, invoice_id, amount, vat_amount, reason, notes, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,coalesce($10::timestamptz,now()))`,
          [id, creditNoteNo, date, customerId, invoiceId, amount, vatAmount, reason, data.notes || null, keptCreatedAt],
        );
        if (!editId) await recordCreator(sql, "credit-note", id, staff);
      } else {
        const assigned = await insertRetryingDocNo(
          sql,
          {
            nextField: "next_credit_note_no",
            prefixField: "credit_note_prefix",
            defaultPrefix: "CN/",
            preferredNo: creditNoteNo,
            label: "Credit note",
            docDate: date,
          },
          async (docNo) => {
            creditNoteNo = docNo;
            await sql.query(
              `insert into credit_notes (id, credit_note_no, credit_date, customer_id, invoice_id, amount, vat_amount, reason, notes)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
              [id, docNo, date, customerId, invoiceId, amount, vatAmount, reason, data.notes || null],
            );
            if (!editId) await recordCreator(sql, "credit-note", id, staff);
          },
        );
        creditNoteNo = assigned.no;
      }
      await stampIssueSnapshot(sql, "credit_notes", id, keptSnapshot); // Fix 651: an edit keeps the first snapshot
      if ("placeOfSupplyId" in data) await stampPlace(sql, "credit_notes", id, String(data.placeOfSupplyId || ""));
      else if (invoiceId) await copyPlace(sql, "invoices", invoiceId, "credit_notes", id);
      await sql.query("update customers set balance = balance - $1 where id = $2", [amount, customerId]);
      if (invoiceId) await settleInvoiceCredit(sql, invoiceId, amount);
      let roundShare = 0;
      let roundCode = "";
      if (invoiceId) {
        await ensureRoundOffAccount(sql, false);
        const inv = await sql.query<Record<string, unknown>>(
          "select total_amount, round_off_amount, round_off_account_code from invoices where id = $1",
          [invoiceId],
        );
        const used = await sql.query<Record<string, unknown>>(
          "select coalesce(sum(amount), 0) as amount, coalesce(sum(round_off_amount), 0) as round from credit_notes where invoice_id = $1",
          [invoiceId],
        );
        roundShare = shareForReturn(
          asNum(inv[0]?.round_off_amount),
          asNum(inv[0]?.total_amount),
          amount,
          money(asNum(used[0]?.amount) - amount),
          asNum(used[0]?.round),
        );
        await sql.query("update credit_notes set round_off_amount = $1 where id = $2", [roundShare, id]);
        roundCode = asStr(inv[0]?.round_off_account_code || "");
      }
      const creditNet = money(amount - vatAmount - roundShare);
      if (lines.length && !lines.some((line) => line.itemId || line.invoiceItemId)) {
        lines.splice(0, lines.length, { itemId: "", invoiceItemId: "", description: reason, extraDesc: "", quantity: 1, unitPrice: creditNet, amount: creditNet, vatAmount, sort: 0 });
      }
      if (lines.length) {
        const net = money(lines.reduce((sum, line) => sum + line.amount, 0));
        const tax = money(lines.reduce((sum, line) => sum + line.vatAmount, 0));
        const tolerance = moneyHalfUnit() * 2 * Math.max(1, lines.length);
        if (lines.some((line) => line.amount < 0 || line.vatAmount < 0) || Math.abs(tax - vatAmount) > tolerance || Math.abs(money(net + tax + roundShare) - amount) > tolerance) {
          throw new Error("The credit amount must match the returned items, tax and round-off. Change the return quantities before saving.");
        }
        if (invoiceId) {
          const source = await sql.query<Record<string, unknown>>("select id, item_id, quantity from invoice_items where invoice_id = $1", [invoiceId]);
          const used = await sql.query<Record<string, unknown>>(
            `select cni.invoice_item_id, sum(cni.quantity) as quantity from credit_note_items cni
             join credit_notes cn on cn.id = cni.credit_note_id
             where cn.invoice_id = $1 and cn.id <> $2 group by cni.invoice_item_id`, [invoiceId, id],
          );
          const taken = new Map(used.map((row) => [asStr(row.invoice_item_id), asNum(row.quantity)]));
          for (const line of lines) {
            if (!line.invoiceItemId && !line.itemId) continue;
            const match = line.invoiceItemId
              ? source.find((row) => asStr(row.id) === line.invoiceItemId && asStr(row.item_id) === line.itemId)
              : source.filter((row) => asStr(row.item_id) === line.itemId).length === 1
                ? source.find((row) => asStr(row.item_id) === line.itemId) : undefined;
            if (!match) throw new Error("A returned item does not match the linked invoice. Reopen the credit note and select its invoice items.");
            line.invoiceItemId = asStr(match.id);
            const qty = (taken.get(line.invoiceItemId) || 0) + line.quantity;
            if (qty > asNum(match.quantity) + 0.0000001) throw new Error("The returned quantity exceeds the quantity remaining on the invoice.");
            taken.set(line.invoiceItemId, qty);
          }
        }
        // Only a minor-unit tax/rounding remainder may be fitted; never change the selected quantities.
        lines[lines.length - 1].amount = money(lines[lines.length - 1].amount + creditNet - net);
        lines[lines.length - 1].vatAmount = money(lines[lines.length - 1].vatAmount + vatAmount - tax);
      }
      // Fix 470b: the e-invoice VAT check on the lines exactly as they are about to be saved (an amount-only note is one line of
      // net and VAT, as replaceCreditNoteItems writes it). A refusal here rolls the whole save back: nothing is saved.
      const einvoiceRows = lines.length ? lines : [{ itemId: "", quantity: 1, unitPrice: creditNet, amount: creditNet, vatAmount }];
      const linkedRate = invoiceId
        ? (await sql.query<{ vat_rate_pct: number | null }>("select vat_rate_pct from invoices where id = $1", [invoiceId]).catch(() => []))[0]?.vat_rate_pct ?? null
        : null;
      const einvoiceLines = creditVatLines(einvoiceRows.map((line) => ({ amount: line.amount, vat: line.vatAmount })), linkedRate == null ? null : Number(linkedRate));
      const einvoicePass = await einvoiceSaveGate({
        applies: linkedKind.toUpperCase() !== "EXEMPT" && linkedKind.toUpperCase() !== "REVERSE" && await einvoiceSaveCheckOn(sql, customerId),
        userId: context.userId,
        figures: {
          kind: "credit-note",
          documentId: editId,
          lines: einvoiceRows.map((line, i) => ({ itemId: String(line.itemId || ""), quantity: line.quantity, unitPrice: line.unitPrice, discount: 0, ratePct: einvoiceLines[i].ratePct, vatAmount: line.vatAmount, amount: line.amount })),
          headerDiscount: 0,
          roundOff: roundShare,
          totals: { subtotal: creditNet, vat: vatAmount, total: amount },
        },
        vatLines: einvoiceLines,
        data,
      });
      await auditEinvoiceSavedInvalid(sql, staff, einvoicePass, { kind: "credit-note", id, no: creditNoteNo, amount });
      let cogs = 0;
      if (invoiceId) {
        const explicit = lines
          .filter((line) => line.itemId && line.quantity > 0)
          .map((line) => ({ itemId: line.itemId, invoiceItemId: line.invoiceItemId, quantity: line.quantity }));
        // Fix 350: only returned items move stock. An amount-only note (a price correction, no returned lines) never puts stock back
        // and never reverses cost of sales; before, it restocked fractional quantities from the last invoice line.
        if (explicit.length) {
          cogs = await returnFromInvoice(sql, invoiceId, creditNet, creditNoteNo, date, explicit, id);
        }
      }
      const cust = await sql.query<{ name: string }>("select name from customers where id = $1", [customerId]);
      const access = await jobAccess(sql);
      const fallbackJob = invoiceId ? "" : (access.active ? String(data.jobId || "") : keptNoteJob);
      const split = await creditJobSplit(sql, invoiceId, creditNet, cogs, fallbackJob);
      // India: the components worked out once, posted, and stored on the note (document_tax) in this same transaction.
      const notePlan = await noteTaxPlan(sql, {
        side: "sale", linkedId: invoiceId, amount, net: creditNet, returned, vat: vatAmount,
        placeId: await notePlaceId(sql, "credit_notes", id, customerId),
      });
      await postCreditNoteJournal(sql, {
        id, creditNoteNo, creditDate: date, amount, vatAmount, customerName: cust[0]?.name, createdBy: staff.name, cogs,
        jobId: split.jobId,
        jobShares: split.shares,
        revenueLines: invoiceId ? split.revenue : undefined,
        roundOffAmount: roundShare,
        roundOffAccountCode: roundCode || null,
        taxSplit: notePlan?.components,
        taxLink: invoiceId ? {
          sourceType: "Invoice", sourceId: invoiceId, noteTable: "credit_notes", noteFk: "invoice_id", noteId: id,
          extras: await noteExtraShare(sql, { side: "sale", linkedId: invoiceId, vat: vatAmount, returned }), // Fix 956
        } : null,
      });
      await stampNoteExtras(sql, "sale", id, invoiceId);
      await saveNoteTax(sql, "credit_note", id, notePlan?.legacy ? notePlan.components : notePlan?.rows, creditNet);
      await replaceCreditNoteItems(sql, id, lines, { description: reason, net: creditNet, vat: vatAmount });
      try {
        await sql.query("update credit_notes set job_id = $1 where id = $2", [split.jobId || null, id]);
      } catch (err) {
        if (!isMissingJobColumnError(err)) throw err;
        if (split.jobId) {
          await sql.query("alter table credit_notes add column if not exists job_id text");
          await sql.query("update credit_notes set job_id = $1 where id = $2", [split.jobId, id]);
        }
      }
      if (invoiceId) {
        await adjustJobBillingForCredit(sql, {
          invoiceId,
          creditNoteId: id,
          creditNet,
          date,
        });
      }
      await writeAudit(sql, staff, {
        action: editId ? "UPDATE_CREDIT_NOTE" : "CREATE_CREDIT_NOTE",
        entityType: "CreditNote", entityId: id, entityNo: creditNoteNo, amount,
      });
      return { id, creditNoteNo, ...(vatNotice ? { vatNotice } : {}) };
    }),
      editId ? { fingerprint: JSON.stringify(data) } : { replay: false },
    );
  });

export const deleteReceipt = createServerFn({ method: "POST", name: "sales.deleteReceipt" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    const staff = await requireModule(sql, context.userId, "receipts", "delete");
    await withTx(sql, async () => {
      const existing = await sql.query<Record<string, unknown>>("select * from receipts where id = $1", [data.id]);
      if (!existing[0]) throw new Error("Receipt not found");
      assertChequeNotFinished(existing[0]);
      const settle = money(asNum(existing[0].amount) + asNum(existing[0].discount_amount));
      await reverseJournalBySource(sql, "Receipt", data.id);
      await sql.query("update customers set balance = balance + $1 where id = $2", [settle, asStr(existing[0].customer_id)]);
      const invoiceId = existing[0].invoice_id ? asStr(existing[0].invoice_id) : "";
      await reverseReceiptAlloc(sql, data.id, invoiceId, settle);
      await sql.query("delete from receipts where id = $1", [data.id]);
      await writeAudit(sql, staff, { action: "DELETE_RECEIPT", entityType: "Receipt", entityId: data.id, entityNo: asStr(existing[0].receipt_no), amount: settle });
    });
    return { ok: true };
  });

export const deleteCreditNote = createServerFn({ method: "POST", name: "sales.deleteCreditNote" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    const staff = await requireModule(sql, context.userId, "creditNotes", "delete");
    await withTx(sql, async () => {
      const existing = await sql.query<Record<string, unknown>>("select * from credit_notes where id = $1", [data.id]);
      if (!existing[0]) throw new Error("Credit note not found");
      await assertEInvoiceNotSent(sql, "credit-note", data.id); // Fix 265
      const amount = asNum(existing[0].amount);
      await reverseJournalBySource(sql, "CreditNote", data.id);
      const removedBilling = await archiveJobBillingForCredit(sql, data.id);
      await reverseStockRef(sql, asStr(existing[0].credit_note_no), "Credit note", data.id);
      await sql.query("update customers set balance = balance + $1 where id = $2", [amount, asStr(existing[0].customer_id)]);
      const invoiceId = existing[0].invoice_id ? asStr(existing[0].invoice_id) : "";
      if (invoiceId) await settleInvoiceCredit(sql, invoiceId, -amount);
      await ensureCreditNoteItems(sql);
      await sql.query("delete from credit_note_items where credit_note_id = $1", [data.id]);
      await sql.query("delete from credit_notes where id = $1", [data.id]);
      await deleteNoteTax(sql, "credit_note", data.id);
      await writeAudit(sql, staff, {
        action: "DELETE_CREDIT_NOTE",
        entityType: "CreditNote",
        entityId: data.id,
        entityNo: asStr(existing[0].credit_note_no),
        amount,
        notes: removedBilling.length ? `Active job billing removed: ${removedBilling.join(", ")}` : "",
      });
    });
    return { ok: true };
  });

export const customerInvoices = createServerFn({ method: "GET", name: "sales.customerInvoices" })
  .middleware([authMiddleware])
  .validator((d: { customerId: string; allocationIds?: string[] }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "view");
    // Allocation forms need every outstanding document plus any settled links being edited.
    const linked = data.allocationIds;
    const rows = await sql.query<Record<string, unknown>>(
      `select id, invoice_no, invoice_date, total_amount, balance, status, subtotal, discount, vat_amount, to_jsonb(i)->>'due_date' as due_date from invoices i
       where customer_id = $1 and status <> 'CANCELLED' ${linked ? "and (balance > $3 or id = any($2::text[]))" : ""}
       order by invoice_date desc, id desc ${linked ? "" : "limit 50"}`,
      linked ? [data.customerId, linked, moneyHalfUnit()] : [data.customerId],
    );
    return rows.map((r) => ({
      id: asStr(r.id), invoiceNo: asStr(r.invoice_no), date: asStr(r.invoice_date).slice(0, 10), dueDate: asStr(r.due_date).slice(0, 10),
      total: asNum(r.total_amount), balance: asNum(r.balance), status: asStr(r.status),
      net: money(asNum(r.subtotal) - asNum(r.discount)), tax: asNum(r.vat_amount),
    }));
  });

export const getPrintDoc = createServerFn({ method: "GET", name: "sales.getPrintDoc" })
  .middleware([authMiddleware])
  .validator((d: { kind: string; id: string; draft?: boolean }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const print = await loadPrintDoc(sql, data, context);
    // Fix 954: a General company prints each line's own rate and one tax row per rate, on every document
    return { ...print, doc: await withGeneralTax(sql, data.kind, data.id, print.doc) } as typeof print;
  });

async function loadPrintDoc(sql: Awaited<ReturnType<typeof appSql>>, data: { kind: string; id: string; draft?: boolean }, context: { userId: string }) {
    const kind = data.kind;
    const settings = await settingsForDocument(sql, kind, data.id, await getSettings(sql));
    if (kind === "proforma") {
      await requireModule(sql, context.userId, "proformas", "view");
      return { kind: "proforma" as const, settings, doc: await loadProformaDoc(sql, data.id) };
    }
    if (kind === "invoice") {
      await requireModule(sql, context.userId, "invoices", "view");
      return { kind: "invoice" as const, settings, doc: await loadInvoiceDoc(sql, data.id) };
    }
    if (kind === "receipt") {
      await requireModule(sql, context.userId, "receipts", "view");
      const rows = await sql.query<Record<string, unknown>>(
        `select r.*, c.customer_code, c.name as customer_name, c.phone1, c.phone2, c.trn, c.address, to_jsonb(c)->>'city' as party_city, i.invoice_no
         from receipts r join customers c on c.id = r.customer_id
         left join invoices i on i.id = r.invoice_id where r.id = $1`,
        [data.id],
      );
      if (!rows[0]) throw new Error("Receipt not found");
      const r = rows[0];
      return {
        kind: "receipt" as const,
        settings,
        doc: {
          receiptNo: asStr(r.receipt_no),
          receiptDate: asDate(r.receipt_date),
          customerName: asStr(r.customer_name),
          customerCode: asStr(r.customer_code),
          customerPhone: partyPhones(r),
          customerTrn: r.trn ? asStr(r.trn) : "",
          customerAddress: partyAddress(r.address, r.party_city),
          invoiceNo: r.invoice_no ? asStr(r.invoice_no) : "",
          allocations: await voucherPrintAllocations(sql, "receipt", r),
          ...voucherPartyBalances("receipt", r),
          description: await voucherPrintDescription(sql, "receipt", parseDocLayouts(settings.invoice_doc_layouts).vouchers?.receipt, r, {
            saved: r.description ? asStr(r.description) : "", no: asStr(r.receipt_no), party: asStr(r.customer_name), date: asDate(r.receipt_date),
            method: asStr(r.payment_method), currency: settings.currency,
            chequeNo: r.cheque_no ? asStr(r.cheque_no) : "", chequeDate: r.cheque_date ? asDate(r.cheque_date) : "",
          }),
          bankName: r.bank_name ? asStr(r.bank_name) : "",
          amount: asNum(r.amount),
          discountAmount: asNum(r.discount_amount),
          withheld: whtOfRow(r).withheld,
          paymentMethod: asStr(r.payment_method),
          cashAccount: r.cash_account ? asStr(r.cash_account) : "",
          chequeNo: r.cheque_no ? asStr(r.cheque_no) : "",
          chequeDate: r.cheque_date ? asDate(r.cheque_date) : "",
          notes: r.notes ? asStr(r.notes) : "",
          prevBalance: asNum(r.prev_balance),
          simpleReceipt: r.simple_receipt === true,
          preparedBy: r.created_by ? asStr(r.created_by) : "",
          preparedAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at ? String(r.created_at) : "",
        },
      };
    }
    if (kind === "credit-note") {
      await requireModule(sql, context.userId, "creditNotes", "view");
      const rows = await sql.query<Record<string, unknown>>(
        `select cn.*, c.customer_code, c.name as customer_name, c.phone1, c.phone2, c.trn, c.address, to_jsonb(c)->>'city' as party_city, i.invoice_no, i.invoice_date, i.total_amount as invoice_total,
                i.vat_amount as invoice_vat, i.round_off_amount as invoice_round
         from credit_notes cn join customers c on c.id = cn.customer_id
         left join invoices i on i.id = cn.invoice_id where cn.id = $1`,
        [data.id],
      );
      if (!rows[0]) throw new Error("Credit note not found");
      const r = rows[0];
      const items = await loadCreditNoteItems(sql, data.id);
      const earlier = r.invoice_id ? await sql.query<{ net: number }>(
        `select coalesce(sum(amount - vat_amount - coalesce(round_off_amount,0)),0) as net from credit_notes
         where invoice_id = $1 and id <> $2 and (created_at, id) < ($3::timestamptz, $2)`,
        [asStr(r.invoice_id), data.id, r.created_at],
      ) : [];
      let placeCode = "";
      if (r.place_of_supply_id) {
        const place = await sql.query<{ code: string | null }>(
          "select code from places_of_supply where id = $1",
          [asStr(r.place_of_supply_id)],
        ).catch(() => [] as { code: string | null }[]);
        placeCode = place[0]?.code ? asStr(place[0].code) : "";
      }
      let taxLines: { label: string; amount: number }[] = [];
      const taxParts: Record<string, { component: string; rate: number | null; taxable: number; amount: number }[]> = {};
      if (usesComponentTax()) {
        const taxRows = await sql.query<{ component: string; rate: number | null; amount: number }>(
          "select component, rate, amount from document_tax where doc_type = 'credit_note' and doc_id = $1 and line_id is null and direction = 'OUTPUT' order by component",
          [data.id],
        ).catch(() => []);
        const order = ["CGST", "SGST", "UTGST", "IGST"];
        taxLines = taxRows
          .filter((row) => Number(row.amount) > 0)
          .sort((a, b) => order.indexOf(asStr(a.component)) - order.indexOf(asStr(b.component)))
          .map((row) => {
            const rate = row.rate == null ? "" : ` ${Math.round(Number(row.rate) * 100) / 100}%`;
            return { label: `${asStr(row.component)}${rate}`, amount: Number(row.amount) };
          });
        const linkedTax = r.invoice_id ? await gstPrintExtras(sql, asStr(r.invoice_id), items.map((it) => it.itemId)) : null;
        for (const row of taxRows) {
          const weights = items.map((it) => {
            const source = linkedTax?.partsByLine[it.invoiceItemId] || [];
            return source.some((part) => part.component === asStr(row.component) && (row.rate == null || part.rate === Number(row.rate))) ? it.vatAmount : 0;
          });
          const amounts = allocateByWeights(Number(row.amount), weights.some((weight) => weight > 0) ? weights : items.map((it) => it.amount));
          items.forEach((it, index) => {
            if (!(amounts[index] > 0)) return;
            (taxParts[it.id] ||= []).push({ component: asStr(row.component), rate: row.rate == null ? null : Number(row.rate), taxable: it.amount, amount: amounts[index] });
          });
        }
      }
      return {
        kind: "credit-note" as const,
        settings,
        doc: {
          creditNoteNo: asStr(r.credit_note_no),
          creditDate: asDate(r.credit_date),
          customerName: asStr(r.customer_name),
          customerCode: asStr(r.customer_code),
          customerPhone: partyPhones(r),
          customerTrn: r.trn ? asStr(r.trn) : "",
          customerAddress: partyAddress(r.address, r.party_city),
          invoiceNo: r.invoice_no ? asStr(r.invoice_no) : "",
          invoiceDate: r.invoice_date ? asDate(r.invoice_date) : "",
          invoiceTotal: r.invoice_total == null || r.invoice_total === "" ? undefined : asNum(r.invoice_total),
          invoiceSupplyValue: r.invoice_id ? money(asNum(r.invoice_total) - asNum(r.invoice_vat) - asNum(r.invoice_round) - asNum(earlier[0]?.net)) : undefined,
          supplyDifference: money(asNum(r.amount) - asNum(r.vat_amount) - asNum(r.round_off_amount)),
          amount: asNum(r.amount),
          vatAmount: asNum(r.vat_amount),
          roundOffAmount: asNum(r.round_off_amount),
          reason: r.reason ? asStr(r.reason) : "",
          notes: r.notes ? asStr(r.notes) : "",
          placeOfSupplyName: r.place_of_supply_name ? asStr(r.place_of_supply_name) : "",
          placeOfSupplyCode: placeCode,
          taxLines,
          ...(r.issue_snapshot ? { issueSnapshot: asStr(r.issue_snapshot) } : {}),
          items: items.map((it) => ({
            ...it,
            ...(taxParts[it.id]?.length ? { taxParts: taxParts[it.id] } : {}),
            vatRate: it.amount > 0.0001 ? Math.round((it.vatAmount / it.amount) * 10000) / 100 : 0,
          })),
        },
      };
    }
    if (kind === "quotation") {
      // Fix 344: the draft view skips the final-export checks, so only a user who may edit quotations gets it
      await requireModule(sql, context.userId, "quotations", data.draft ? "edit" : "view");
      const rows = await sql.query<Record<string, unknown>>(
        `select q.*, tr.name as tax_rate_name, c.customer_code, c.name as customer_name, c.phone1, c.phone2, c.trn, c.address, to_jsonb(c)->>'city' as party_city
         from quotations q left join customers c on c.id = q.customer_id left join tax_rates tr on tr.id = q.tax_rate_id where q.id = $1`,
        [data.id],
      );
      if (!rows[0]) throw new Error("Quotation not found");
      const items = await sql.query<Record<string, unknown>>(
        `select qi.*, it.name as item_name, it.code as item_code, coalesce(nullif(qi.unit_label, ''), it.unit) as item_unit
         from quotation_items qi left join items it on it.id = qi.item_id
         where qi.quotation_id = $1 order by qi.sort_order`,
        [data.id],
      );
      const r = rows[0];
      if (!data.draft && r.tax_pending) throw new Error("Complete tax details before final quotation export");
      const quotation = quotationFromRow(r);
      return {
        kind: "quotation" as const,
        settings,
        doc: {
          quotation,
          validUntil: r.valid_until ? asStr(r.valid_until).slice(0, 10) : "",
          preparedBy: r.sales_person ? asStr(r.sales_person) : "",
          vatRatePct: r.vat_rate_pct == null ? null : asNum(r.vat_rate_pct),
          taxLines: quotationTaxLines(r.tax_summary, asNum(r.vat_amount), asStr(r.tax_rate_name)),
          quotationNo: asStr(r.quotation_no),
          quotationDate: asStr(r.quotation_date).slice(0, 10),
          customerName: asStr(r.customer_name),
          customerCode: asStr(r.customer_code),
          customerPhone: partyPhones(r),
          customerTrn: r.trn ? asStr(r.trn) : "",
          customerAddress: partyAddress(r.address, r.party_city),
          terms: asStr(r.terms),
          subtotal: asNum(r.subtotal),
          discount: asNum(r.discount),
          vatAmount: asNum(r.vat_amount),
          totalAmount: asNum(r.total_amount),
          notes: r.notes ? asStr(r.notes) : "",
          items: items.map((it) => ({
            itemName: asStr(it.item_name),
            description: asStr(it.description),
            extraDesc: it.extra_desc ? asStr(it.extra_desc) : "",
            quantity: asNum(it.quantity),
            unitPrice: asNum(it.unit_price),
            amount: asNum(it.amount),
            vatAmount: asNum(it.vat_amount),
            vatRate: it.tax_rate_value == null ? null : asNum(it.tax_rate_value),
            code: it.item_code ? asStr(it.item_code) : it.code ? asStr(it.code) : "",
            unit: it.item_unit ? asStr(it.item_unit) : it.unit ? asStr(it.unit) : "",
          })),
        },
      };
    }
    if (kind === "delivery-note") {
      await requireModule(sql, context.userId, "deliveryNotes", "view"); // Fix 324: the delivery-note right, not the invoice right
      const rows = await sql.query<Record<string, unknown>>(
        `select d.*, c.customer_code, c.name as customer_name, c.phone1, c.phone2, c.trn, c.address, to_jsonb(c)->>'city' as party_city, i.invoice_no, i.po_no
         from delivery_notes d join customers c on c.id = d.customer_id
         left join invoices i on i.id = d.invoice_id where d.id = $1`,
        [data.id],
      );
      if (!rows[0]) throw new Error("Delivery note not found");
      let items = await sql.query<Record<string, unknown>>(
        "select * from delivery_note_items where delivery_note_id = $1 order by sort_order",
        [data.id],
      );
      if (!items.length && rows[0].invoice_id) {
        items = await sql.query<Record<string, unknown>>(
          "select description, extra_desc, quantity, unit_label, unit_factor, base_qty from invoice_items where invoice_id = $1 order by sort_order",
          [asStr(rows[0].invoice_id)],
        );
      }
      const r = rows[0];
      return {
        kind: "delivery-note" as const,
        settings,
        doc: {
          doNo: asStr(r.do_no),
          doDate: asStr(r.do_date).slice(0, 10),
          invoiceNo: r.invoice_no ? asStr(r.invoice_no) : "",
          poNo: r.po_no ? asStr(r.po_no) : "",
          placeOfSupplyName: r.place_of_supply_name ? asStr(r.place_of_supply_name) : "",
          customerName: asStr(r.customer_name),
          customerCode: asStr(r.customer_code),
          customerPhone: partyPhones(r),
          customerTrn: r.trn ? asStr(r.trn) : "",
          customerAddress: partyAddress(r.address, r.party_city),
          notes: r.notes ? asStr(r.notes) : "",
          items: items.map((it) => ({
            description: asStr(it.description),
            extraDesc: it.extra_desc ? asStr(it.extra_desc) : "",
            quantity: asNum(it.quantity),
            unit: asStr(it.unit_label),
            unitLabel: it.unit_label ? asStr(it.unit_label) : null,
            unitFactor: it.unit_factor == null ? null : asNum(it.unit_factor),
            baseQty: it.base_qty == null ? null : asNum(it.base_qty),
            unitPrice: 0,
            amount: 0,
            vatAmount: 0,
          })),
        },
      };
    }
    if (kind === "purchase" || kind === "purchase-order" || kind === "payment" || kind === "debit-note") {
      const { loadPurchasePrint } = await import("./purchases");
      return loadPurchasePrint(sql, context.userId, kind, data.id, settings);
    }
    if (kind === "journal") {
      await requireModule(sql, context.userId, "journals", "view");
      const v = await sql.query<Record<string, unknown>>("select * from vouchers where id = $1", [data.id]);
      if (!v[0]) throw new Error("Journal not found");
      const lines = await sql.query<Record<string, unknown>>(
        "select * from voucher_lines where voucher_id = $1 order by debit desc, credit desc",
        [data.id],
      );
      const debit = lines.reduce((s, r) => s + asNum(r.debit), 0);
      const credit = lines.reduce((s, r) => s + asNum(r.credit), 0);
      return {
        kind: "journal" as const,
        settings,
        doc: {
          jvNo: v[0].jv_no ? asStr(v[0].jv_no) : `JV-${asNum(v[0].entry_no)}`,
          date: asStr(v[0].voucher_date).slice(0, 10),
          refNo: v[0].ref_no ? asStr(v[0].ref_no) : "",
          narration: v[0].narration ? asStr(v[0].narration) : "",
          createdBy: v[0].created_by ? asStr(v[0].created_by) : "",
          createdAt: v[0].created_at ? asStr(v[0].created_at) : "",
          currency: settings.currency || "AED",
          debit,
          credit,
          lines: lines.map((r) => ({
            code: asStr(r.account_code),
            name: asStr(r.account_name),
            partyName: r.party_name ? asStr(r.party_name) : "",
            narration: r.narration ? asStr(r.narration) : "",
            debit: asNum(r.debit),
            credit: asNum(r.credit),
          })),
        },
      };
    }
    throw new Error("Unknown document type");
}

