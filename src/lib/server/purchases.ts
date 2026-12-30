import { checkWithheld, parseWhtLines, whtColumns, whtOfRow } from "@/lib/withholding";
import { parseDocLayouts } from "@/lib/doc-layouts";
import { partyAddress, partyPhones } from "@/lib/party-contact";
import { recordCreator } from "@/lib/server/user-signature";
import { relinkVoucherBalances, saveVoucherBalances, saveVoucherDefaultDescription, voucherPartyBalances, voucherPrintAllocations, voucherPrintDescription, type PreviousVoucherPosting } from "./voucher-print";
import { assertYearOpen } from "@/lib/year-open";
import { guardFiledPeriod } from "@/lib/server/filed-period";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { sqlListOrder } from "@/lib/list-order";
import { foundInRow, foundLines, lineSearch, listSearchSql, partyFoundSql } from "@/lib/list-search";
import { applyLineTaxes, applyTaxDefaults, assertTaxCodesUsable, resolveDocumentVat, stampItemTax, stampVatRate } from "./tax-rates";
import { deleteDocumentTax, deleteNoteTax, refreshDocumentTax, saveNoteTax } from "@/lib/tax/document-tax";
import { assertDocumentsReleased } from "@/lib/tax/released";
import { activeRegime, generalTax } from "@/lib/tax/meta";
import { noteTaxPlan, purchaseTaxOpts, usesComponentTax } from "@/lib/gst-context";
import { blockedBillCost, blockedCreditProblem, blockedUnitCost, partialRecovery, rcReturnRecovered } from "@/lib/tax/itc-blocked";
import { canEditLockedTransactions, assertUnlockedDocumentDelete } from "@/lib/locked-edit";
import { stampPlace } from "./places";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx, asNum, asStr, asDate, asBool } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { boundedNoteVat, money, moneyHalfUnit } from "@/lib/money";
import { billOutstanding } from "@/lib/bill-balance";
import { noteLinkProblem } from "@/lib/note-limits";
import { noteExtraShare, resolveNoteVat, returnedLines, stampNoteExtras } from "@/lib/server/note-vat";
import { noteVatNotice } from "@/lib/note-vat";
import { localTodayISO } from "@/lib/utils";
import { savePettyEntry } from "./petty-cash";
import { readControl, readOptions, saveControl, checkPettyPeriod } from "./petty-controls";
import { pettyBillNote } from "@/lib/petty-cash";
import { BILL_PAYMENT, requireBillPayment, requireModule, requireTick, writeAudit } from "@/lib/staff";
import { requireHiSec } from "@/lib/server/hi-sec";
import { REVERSE_NOT_WITH_NO_RECOVERY } from "@/lib/tax/packs/gen/profile";
import { genExtrasOf, saveExtraBreaks, stampGenExtras } from "./line-taxes";
import { postDebitNoteJournal, postPurchaseJournal, postVendorPaymentJournal, reverseJournalBySource } from "@/lib/journal";
import { ensureRoundOffAccount, stampRoundOff } from "@/lib/round-off-schema";
import { normalizeRoundOffPolicy, resolveDocumentRoundOff, shareForReturn, type RoundRequest, type StoredRound } from "@/lib/round-off";
import { applyStockIn, reverseStockRef, returnToVendor } from "@/lib/stock";
import { allocateStockCosts } from "@/lib/stock-cost";
import { asChargeType, asPayMethod, docStatus, isImmediatePay } from "@/lib/vat";
import { getSettings, lineRows, insertRetryingDocNo, insertManualVoucherNo, isUniqueViolation, noteUsedDocNo, planDocumentNumber, sameDate, sameMoney, sameText, withDocSave } from "./helpers";
import { supplierBillLabel } from "@/lib/supplier-bill";
import { appendChequeToDescription, isChequeMethod, requireChequeDetails } from "@/lib/cheque-desc";
import { insideSave } from "@/lib/save-queue";
import { chequeSettlementInput, chequeVoucherRequest, wantsChequeSettlement, type ChequeSettlement } from "@/lib/cheque-settlement";
import { formatVoucherNo, isCashVoucherNo, isManualNumbering, replaceLeadingDocRef, resolveEditedVoucherNo } from "@/lib/voucher-no";
import { assertChequeNotFinished, assertPdcEditable, stampNewPdc } from "./pdc";
import { allocationCapMessage, allocationTotal, normalizeAllocations, type AllocLine } from "@/lib/allocations";
import { linkPaidEffect, unexplainedSettlement, type LinkDecision } from "@/lib/settlement-link";
import { partyAdvanceWarning } from "@/lib/party-overpay";
import { ensureAllocationEffects } from "@/lib/server/alloc-schema";
import { assertOpenJobs, jobAccess } from "@/lib/server/jobs";
import { allocateNoteShares, changedJobIds, closedJobDrift, isMissingJobColumnError, preserveFrozenJobs, type JobLineRef } from "@/lib/job-engine";
import { jobIsOpen } from "@/lib/job-settings";
import { stampDocUnit } from "@/lib/server/item-catalog";
import { assertResolved, resolveDocumentLines, writeLineUnit, type SavedUnitSnap } from "@/lib/server/item-units";
import { unitsEquivalent } from "@/lib/item-units";
import { dueDateFor } from "@/lib/payment-terms";
import { listShowSql, readListShow } from "@/lib/list-show";
import { creditWarningFor, partyTermsOf, stampDueDate } from "@/lib/payment-terms-schema";

async function closedPurchaseJobIds(sql: Awaited<ReturnType<typeof appSql>>, ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return [];
  const placeholders = unique.map((_, index) => `$${index + 2}`).join(",");
  const rows = await sql.query<{ id: string; status: string }>(
    `select id, status from jobs where company_id = $1 and id in (${placeholders})`,
    ["company", ...unique],
  );
  return rows.filter((row) => !jobIsOpen(asStr(row.status))).map((row) => asStr(row.id));
}

async function debitJobSplit(
  sql: Awaited<ReturnType<typeof appSql>>,
  purchaseId: string | null,
  net: number,
  fallbackJob: string,
) {
  if (!purchaseId) return { jobId: fallbackJob, shares: [{ jobId: fallbackJob, net, cogs: 0 }] };
  let rows: Record<string, unknown>[];
  try {
    rows = await sql.query<Record<string, unknown>>(
      "select job_id, amount from purchase_items where purchase_id = $1",
      [purchaseId],
    );
  } catch (err) {
    if (!isMissingJobColumnError(err)) throw err;
    return { jobId: fallbackJob, shares: [{ jobId: fallbackJob, net, cogs: 0 }] };
  }
  const shares = allocateNoteShares(
    rows.map((row) => ({ jobId: row.job_id ? asStr(row.job_id) : "", amount: asNum(row.amount) })),
    net,
    0,
  );
  const ids = [...new Set(shares.map((share) => share.jobId).filter(Boolean))];
  return { jobId: ids.length === 1 ? ids[0] : "", shares };
}

export const listPurchaseOrders = createServerFn({ method: "GET", name: "purchases.listPurchaseOrders" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; sortBy?: string; sortDir?: string; recentSupplierId?: string }) => ({ q: String(d?.q ?? ""), sortBy: String(d?.sortBy ?? ""), sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const, recentSupplierId: String(d?.recentSupplierId || "").trim() }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "purchaseOrders", "view");
    const q = data.q.trim();
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      doc: { sql: "p.po_no", kind: "doc" },
      date: { sql: "p.po_date", kind: "date" },
      vendor: { sql: "s.name", kind: "text" },
      total: { sql: "p.total_amount", kind: "number" },
      status: { sql: "p.status", kind: "status" },
    }, "p.po_date desc nulls last, p.id asc");
    const search = listSearchSql(q, {
      text: ["p.po_no", "p.status", "p.notes"], dates: ["p.po_date"], amounts: ["p.total_amount"], party: { kind: "supplier", id: "p.supplier_id" },
    });
    const rows = data.recentSupplierId
      ? await sql.query<Record<string, unknown>>(
          `select p.*, s.supplier_code, s.name as supplier_name from purchase_orders p join suppliers s on s.id = p.supplier_id
           where p.supplier_id = $1 and coalesce(p.status, '') not in ('CANCELLED', 'VOID', 'REVERSED')
           order by p.po_date desc, p.created_at desc, p.id desc limit 5`, [data.recentSupplierId])
      : await sql.query<Record<string, unknown>>(
          `select p.*, s.supplier_code, s.name as supplier_name${q ? `, ${partyFoundSql("s")}` : ""} from purchase_orders p join suppliers s on s.id = p.supplier_id
           ${search.clause ? `where ${search.clause}` : ""} order by ${order} limit 200`, search.params);
    return rows.map((r) => ({
      found: foundInRow(q, r, [["Notes", r.notes]]),
      id: asStr(r.id), poNo: asStr(r.po_no), poDate: asStr(r.po_date).slice(0, 10),
      supplierId: asStr(r.supplier_id), supplierCode: asStr(r.supplier_code), supplierName: asStr(r.supplier_name),
      subtotal: asNum(r.subtotal), vatAmount: asNum(r.vat_amount), totalAmount: asNum(r.total_amount),
      status: asStr(r.status), notes: r.notes ? asStr(r.notes) : "",
    }));
  });

export const getPurchaseOrder = createServerFn({ method: "GET", name: "purchases.getPurchaseOrder" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "purchaseOrders", "view");
    const rows = await sql.query<Record<string, unknown>>(
      `select p.*, s.supplier_code, s.name as supplier_name from purchase_orders p join suppliers s on s.id = p.supplier_id where p.id = $1`,
      [data.id],
    );
    if (!rows[0]) throw new Error("PO not found");
    const items = await sql.query<Record<string, unknown>>(
      `select pi.*, catalog.name as item_name from purchase_order_items pi left join items catalog on catalog.id = pi.item_id where pi.po_id = $1 order by pi.sort_order`, [data.id]);
    return {
      id: asStr(rows[0].id), poNo: asStr(rows[0].po_no), poDate: asStr(rows[0].po_date).slice(0, 10),
      supplierId: asStr(rows[0].supplier_id), supplierCode: asStr(rows[0].supplier_code), supplierName: asStr(rows[0].supplier_name),
      expectedDate: rows[0].expected_date ? asStr(rows[0].expected_date).slice(0, 10) : "",
      subtotal: asNum(rows[0].subtotal), discount: asNum(rows[0].discount), vatAmount: asNum(rows[0].vat_amount),
      totalAmount: asNum(rows[0].total_amount), status: asStr(rows[0].status), notes: rows[0].notes ? asStr(rows[0].notes) : "",
      items: items.map((r) => ({
        id: asStr(r.id), itemId: r.item_id ? asStr(r.item_id) : null, description: asStr(r.description), itemName: asStr(r.item_name),
        extraDesc: r.extra_desc ? asStr(r.extra_desc) : "", quantity: asNum(r.quantity),
        unitPrice: asNum(r.unit_price), amount: asNum(r.amount), vatAmount: asNum(r.vat_amount),
        unit: r.unit_label ? asStr(r.unit_label) : "",
        unitFactor: r.unit_factor == null || r.unit_factor === "" ? null : asNum(r.unit_factor),
      })),
    };
  });

export const savePurchaseOrder = createServerFn({ method: "POST", name: "purchases.savePurchaseOrder" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const editId = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "purchaseOrders", editId ? "edit" : "add");
    const supplierId = String(data.supplierId || "");
    if (!supplierId) throw new Error("Vendor is required");
    const items = lineRows(Array.isArray(data.items) ? (data.items as never[]) : []);
    if (!items.length) throw new Error("Add at least one line");
    const discount = money(data.discount);
    const chosen = await resolveDocumentVat(sql, "purchases", editId, String(data.taxRateId || ""), String(data.vatKind || ""), data.reverseRatePct == null || data.reverseRatePct === "" ? undefined : Number(data.reverseRatePct));
    const priced = await applyLineTaxes(sql, items, chosen, discount, "purchase", await purchaseTaxOpts(sql, supplierId, String(data.poDate || localTodayISO())));
    const subtotal = money(priced.subtotal);
    const vatAmount = priced.vatAmount;
    const totalAmount = priced.totalAmount;
    const date = String(data.poDate || localTodayISO());
    return withTx(sql, async () => {
      let id = editId;
      let poNo = String(data.poNo || "");
      let savedUnits: SavedUnitSnap[] = [];
      if (editId) {
        try {
          const rows = await sql.query<Record<string, unknown>>(
            "select id, unit_label, unit_factor from purchase_order_items where po_id = $1",
            [editId],
          );
          savedUnits = rows.map((row) => ({
            id: asStr(row.id),
            unit: row.unit_label ? asStr(row.unit_label) : "",
            factor: row.unit_factor == null || row.unit_factor === "" ? null : asNum(row.unit_factor),
          }));
        } catch {
          savedUnits = [];
        }
      }
      const snaps = assertResolved(await resolveDocumentLines(
        sql,
        items.map((it) => ({ id: it.id, itemId: it.itemId, quantity: it.quantity, unitCode: it.unitCode })),
        savedUnits,
      ));
      if (!id) {
        id = nid();
        const assigned = await insertRetryingDocNo(
          sql,
          {
            nextField: "next_purchase_order_no",
            prefixField: "purchase_order_prefix",
            defaultPrefix: "PO/",
            preferredNo: poNo,
            label: "Purchase order",
            docDate: date,
          },
          async (docNo) => {
            poNo = docNo;
            await sql.query(
              `insert into purchase_orders (id, po_no, po_date, supplier_id, expected_date, subtotal, discount, vat_amount, total_amount, status, notes)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'SENT',$10)`,
              [id, docNo, date, supplierId, data.expectedDate || null, subtotal, discount, vatAmount, totalAmount, data.notes || null],
            );
            if (!editId) await recordCreator(sql, "purchase-order", id, staff);
          },
        );
        poNo = assigned.no;
      } else {
        const existing = await sql.query<{ po_no: string }>("select po_no from purchase_orders where id = $1", [id]);
        if (!existing[0]) throw new Error("PO not found");
        poNo = existing[0].po_no;
        await sql.query("delete from purchase_order_items where po_id = $1", [id]);
        await sql.query(
          `update purchase_orders set po_date=$1, supplier_id=$2, expected_date=$3, subtotal=$4, discount=$5, vat_amount=$6, total_amount=$7, notes=$8, updated_at=now() where id=$9`,
          [date, supplierId, data.expectedDate || null, subtotal, discount, vatAmount, totalAmount, data.notes || null, id],
        );
      }
      for (const [index, it] of items.entries()) {
        const lineId = nid();
        await sql.query(
          `insert into purchase_order_items (id, po_id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, sort_order)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [lineId, id, it.itemId, it.description, it.extraDesc, it.quantity, it.unitPrice, it.amount, it.vatAmount, it.sort],
        );
        await stampDocUnit(sql, "purchase_order_items", lineId, it.itemId);
        await writeLineUnit(sql, "purchase_order_items", lineId, snaps[index]);
      }
      return { id, poNo };
    });
  });

const BILL_LINES = { table: "purchase_items", owner: "purchase_id" } as const;

export const listPurchases = createServerFn({ method: "GET", name: "purchases.listPurchases" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; sortBy?: string; sortDir?: string; supplierId?: string; show?: string; today?: string }) => ({
    q: String(d?.q ?? ""),
    sortBy: String(d?.sortBy ?? ""),
    sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const,
    supplierId: String(d?.supplierId ?? "").trim(),
    ...readListShow(d?.show, d?.today),
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "purchases", "view");
    const q = data.q.trim();
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      bill: { sql: "coalesce(p.supplier_inv_no, '')", kind: "text" },
      date: { sql: "p.purchase_date", kind: "date" },
      vendor: { sql: "s.name", kind: "text" },
      total: { sql: "p.total_amount", kind: "number" },
      status: { sql: "p.status", kind: "status" },
    }, "p.purchase_date desc nulls last, p.id asc");
    const party = { kind: "supplier", id: "p.supplier_id" } as const;
    const rich = listSearchSql(q, {
      text: ["p.supplier_inv_no", "p.status", "p.notes"], dates: ["p.purchase_date"], amounts: ["p.total_amount", "p.balance", "p.vat_amount"], party,
      more: lineSearch(BILL_LINES, "p.id"),
    });
    const where = rich.clause ? `where ${rich.clause}` : "";
    const scopeSupplier = (baseWhere: string, baseParams: unknown[]) => {
      const scoped = data.supplierId ? [...baseParams, data.supplierId] : baseParams;
      const bits = [data.supplierId ? `p.supplier_id = $${scoped.length}` : "", listShowSql(data, "p", "purchase_date")].filter(Boolean).join(" and ");
      if (!bits) return { where: baseWhere, params: scoped };
      return { where: baseWhere ? `${baseWhere} and ${bits}` : `where ${bits}`, params: scoped };
    };
    const richScope = scopeSupplier(where, rich.params);
    let rows: Record<string, unknown>[];
    try {
      rows = await sql.query<Record<string, unknown>>(
        `select p.*, s.supplier_code, s.name as supplier_name${q ? `, ${partyFoundSql("s")}` : ""} from purchases p join suppliers s on s.id = p.supplier_id
         ${richScope.where} order by ${order} limit 200`,
        richScope.params,
      );
    } catch {
      const simple = listSearchSql(q, {
        text: ["p.supplier_inv_no", "p.status"], party,
        more: (word) => `p.id in (select pi.purchase_id from purchase_items pi where pi.description ilike ${word} escape '\\')`,
      });
      const simpleScope = scopeSupplier(simple.clause ? `where ${simple.clause}` : "", simple.params);
      rows = await sql.query<Record<string, unknown>>(
        `select p.*, s.supplier_code, s.name as supplier_name${q ? `, ${partyFoundSql("s")}` : ""} from purchases p join suppliers s on s.id = p.supplier_id
         ${simpleScope.where} order by ${order} limit 200`,
        simpleScope.params,
      );
    }
    const items = await foundLines(sql, BILL_LINES, rows.map((r) => asStr(r.id)), q);
    return rows.map((r) => ({
      found: [...foundInRow(q, r, [["Notes", r.notes]]), ...(items.get(asStr(r.id)) || [])],
      id: asStr(r.id), purchaseNo: asStr(r.purchase_no), purchaseDate: asStr(r.purchase_date).slice(0, 10),
      supplierId: asStr(r.supplier_id), supplierCode: asStr(r.supplier_code), supplierName: asStr(r.supplier_name),
      supplierInvNo: r.supplier_inv_no ? asStr(r.supplier_inv_no) : "",
      subtotal: asNum(r.subtotal), vatAmount: asNum(r.vat_amount), totalAmount: asNum(r.total_amount),
      paidAmount: asNum(r.paid_amount), balance: asNum(r.balance), status: asStr(r.status),
      paymentMethod: asStr(r.payment_method || "CREDIT"), vatKind: asStr(r.vat_kind || "STANDARD"),
      chargeType: asStr(r.charge_type || "STOCK"),
      purchaseOrderId: r.purchase_order_id ? asStr(r.purchase_order_id) : null,
    }));
  });

export const getPurchase = createServerFn({ method: "GET", name: "purchases.getPurchase" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "purchases", "view");
    const rows = await sql.query<Record<string, unknown>>(
      `select p.*, s.supplier_code, s.name as supplier_name from purchases p join suppliers s on s.id = p.supplier_id where p.id = $1`,
      [data.id],
    );
    if (!rows[0]) throw new Error("Purchase not found");
    const items = await sql.query<Record<string, unknown>>(
      `select pi.*, catalog.name as item_name from purchase_items pi left join items catalog on catalog.id = pi.item_id where pi.purchase_id = $1 order by pi.sort_order`, [data.id]);
    const payments = await sql.query<Record<string, unknown>>(
      `select id, payment_no, payment_method, cheque_no, cheque_date, pdc_status from vendor_payments
       where purchase_id = $1 order by created_at, id`,
      [data.id],
    ).catch(() => [] as Record<string, unknown>[]);
    const cheque = payments.find((payment) => isChequeMethod(asStr(payment.payment_method).trim()));
    const chequePayment = cheque
      ? { id: asStr(cheque.id), paymentNo: asStr(cheque.payment_no), chequeNo: asStr(cheque.cheque_no), chequeDate: asStr(cheque.cheque_date).slice(0, 10), status: asStr(cheque.pdc_status) }
      : null;
    return {
      chequePayment,
      paymentVoucherNos: payments.map((payment) => asStr(payment.payment_no)),
      status: asStr(rows[0].status),
      id: asStr(rows[0].id), purchaseNo: asStr(rows[0].purchase_no), purchaseDate: asStr(rows[0].purchase_date).slice(0, 10),
      supplierId: asStr(rows[0].supplier_id), supplierCode: asStr(rows[0].supplier_code), supplierName: asStr(rows[0].supplier_name),
      supplierInvNo: rows[0].supplier_inv_no ? asStr(rows[0].supplier_inv_no) : "",
      dueDate: rows[0].due_date ? asStr(rows[0].due_date).slice(0, 10) : "",
      purchaseOrderId: rows[0].purchase_order_id ? asStr(rows[0].purchase_order_id) : "",
      subtotal: asNum(rows[0].subtotal), discount: asNum(rows[0].discount), vatAmount: asNum(rows[0].vat_amount),
      totalAmount: asNum(rows[0].total_amount), notes: rows[0].notes ? asStr(rows[0].notes) : "",
      paymentMethod: asStr(rows[0].payment_method || "CREDIT"), vatKind: asStr(rows[0].vat_kind || "STANDARD"),
      chargeType: asStr(rows[0].charge_type || "STOCK"), cashAccount: rows[0].cash_account ? asStr(rows[0].cash_account) : "",
      vatRatePct: rows[0].vat_rate_pct == null || rows[0].vat_rate_pct === "" ? null : asNum(rows[0].vat_rate_pct),
      taxRateId: rows[0].tax_rate_id ? asStr(rows[0].tax_rate_id) : "",
      itcBlocked: rows[0].itc_blocked === true,
      roundOffEnabled: rows[0].round_off_enabled === true,
      roundOffAppliedBy: asStr(rows[0].round_off_applied_by || "NONE"),
      roundOffMethod: asStr(rows[0].round_off_method || "OFF"),
      roundOffIncrement: rows[0].round_off_increment == null || rows[0].round_off_increment === "" ? null : asNum(rows[0].round_off_increment),
      roundOffAmount: asNum(rows[0].round_off_amount),
      totalBeforeRoundOff: rows[0].total_before_round_off == null || rows[0].total_before_round_off === "" ? null : asNum(rows[0].total_before_round_off),
      items: items.map((r) => ({
        id: asStr(r.id), itemId: r.item_id ? asStr(r.item_id) : null, description: asStr(r.description), itemName: asStr(r.item_name),
        extraDesc: r.extra_desc ? asStr(r.extra_desc) : "", quantity: asNum(r.quantity),
        unitPrice: asNum(r.unit_price), amount: asNum(r.amount), vatAmount: asNum(r.vat_amount),
        taxRateId: r.tax_rate_id ? asStr(r.tax_rate_id) : "",
        jobId: r.job_id ? asStr(r.job_id) : "",
        unit: r.unit_label ? asStr(r.unit_label) : "",
        unitFactor: r.unit_factor == null || r.unit_factor === "" ? null : asNum(r.unit_factor),
      })),
    };
  });

export const findSupplierInvoice = createServerFn({ method: "GET", name: "purchases.findSupplierInvoice" })
  .middleware([authMiddleware])
  .validator((d: { supplierId: string; supplierInvNo: string; excludeId?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "purchases", "view");
    const no = String(data.supplierInvNo || "").trim();
    if (!no || !data.supplierId) return { exists: false, purchaseNo: "", supplierInvNo: "", date: "" };
    const rows = await sql.query<{ supplier_inv_no: string; purchase_date: string }>(
      `select supplier_inv_no, purchase_date from purchases
       where supplier_id = $1 and lower(btrim(coalesce(supplier_inv_no, ''))) = lower($2)
         and ($3 = '' or id <> $3) and status <> 'CANCELLED'
       order by purchase_date desc limit 1`,
      [data.supplierId, no, data.excludeId || ""],
    );
    const hit = rows[0];
    return {
      exists: Boolean(hit),
      purchaseNo: "",
      supplierInvNo: hit ? asStr(hit.supplier_inv_no) : "",
      date: hit ? asStr(hit.purchase_date).slice(0, 10) : "",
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

export const savePurchase = createServerFn({ method: "POST", name: "purchases.savePurchase" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    assertDocumentsReleased("Saving a purchase bill");
    const editId = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "purchases", editId ? "edit" : "add");
    const supplierId = String(data.supplierId || "");
    if (!supplierId) throw new Error("Vendor is required");
    const supplierInvNo = String(data.supplierInvNo || "").trim();
    if (!supplierInvNo) throw new Error("Supplier invoice number is required");
    let items = lineRows(Array.isArray(data.items) ? (data.items as never[]) : []);
    if (!items.length) throw new Error("Add at least one line");
    const discount = money(data.discount);
    const chargeType = asChargeType(data.chargeType);
    // Paid now posts a credit bill and its linked payment voucher in the same transaction.
    const chequeBill = wantsChequeSettlement(data.paymentMethod, !editId);
    const requestedMethod = asPayMethod(data.paymentMethod);
    const settleNow = !editId && data.settleNow === true && isImmediatePay(requestedMethod);
    const voucherBill = chequeBill || settleNow;
    let chequePlan: ChequeSettlement | null = null;
    if (chequeBill) {
      const planned = chequeSettlementInput("purchase", data);
      if ("error" in planned) throw new Error(planned.error);
      chequePlan = planned;
    }
    // Fix 862: the bill's own payment needs no Vendor payments right (petty cash bills keep asking it)
    const ownPayment = voucherBill && !data.pettyEntryId && !data.quickPetty;
    if (ownPayment) await requireBillPayment(sql, context.userId);
    else if (voucherBill) await requireModule(sql, context.userId, "vendorPayments", "add");
    const paymentMethod = voucherBill ? asPayMethod("CREDIT") : requestedMethod;
    const cashAccount = voucherBill ? "" : String(data.cashAccount || "");
    const chosen = await resolveDocumentVat(sql, "purchases", editId, String(data.taxRateId || ""), String(data.vatKind || ""), data.reverseRatePct == null || data.reverseRatePct === "" ? undefined : Number(data.reverseRatePct));
    if (!editId) await applyTaxDefaults(sql, "purchases", String(data.supplierId || ""), items); // Fix 650: vendor / item default codes (General), new bills only
    // Fix 646: a General company's tax codes must be valid on the bill date and meant for purchases
    await assertTaxCodesUsable(sql, "purchases", String(data.purchaseDate || localTodayISO()), [chosen.taxRateId, ...items.map((it) => (it as { taxRateId?: string | null }).taxRateId)]);
    const priced = await applyLineTaxes(sql, items, chosen, discount, "purchase", { ...await purchaseTaxOpts(sql, String(data.supplierId || ""), String(data.purchaseDate || localTodayISO())), saved: { table: "purchases", id: editId } });
    const subtotal = money(priced.subtotal);
    const vatKind = priced.kind;
    const vatAmount = priced.vatAmount;
    // India GST: "Input credit not allowed" (Section 17(5)). The GST then goes into the cost of the bill, not to Input GST.
    // Fix 640: a General company: input tax never recoverable = every taxed bill is blocked; chosen per bill = the bill's choice.
    const genRecovery = activeRegime() === "GEN" ? generalTax().inputRecovery : "";
    // Fix 642: a reverse-charge bill would claim the input tax back; refused while input tax is never recoverable (older setups)
    if (genRecovery === "no" && vatKind === "REVERSE") throw new Error(REVERSE_NOT_WITH_NO_RECOVERY);
    const blockedAsked = genRecovery === "no" ? vatKind === "STANDARD" && vatAmount > 0 : data.itcBlocked === true && (usesComponentTax() || genRecovery === "bill");
    const blockedWhy = blockedCreditProblem(blockedAsked, vatKind, vatAmount);
    if (blockedWhy && blockedWhy !== "NOT_APPLICABLE") throw new Error(blockedWhy);
    const itcBlocked = blockedAsked && !blockedWhy;
    // Fix 645: a General company that recovers only part of its input tax: that share of the tax of a taxed bill (also reverse
    // charge) is input tax, the rest goes into the cost of the lines. Stored on the bill so reports and notes use the same share.
    const recoverPct = genRecovery === "partial" && !itcBlocked && vatAmount > 0 && (vatKind === "STANDARD" || vatKind === "REVERSE") ? generalTax().recoverPct : null;
    const beforeRound = priced.totalAmount;
    let totalAmount = beforeRound;
    if (totalAmount < -0.0001) throw new Error("Bill total cannot be negative");
    const date = String(data.purchaseDate || localTodayISO());
    await assertYearOpen(sql, date, "a purchase", { table: "purchases", column: "purchase_date", id: editId });
    const poId = data.purchaseOrderId ? String(data.purchaseOrderId) : null;
    // Fix 406: the bill's due date (typed, else the vendor's credit days); checked before anything is written.
    const supplierTerms = await partyTermsOf(sql, "suppliers", supplierId);
    const dueDate = dueDateFor(date, { typed: (data as { dueDate?: unknown }).dueDate, partyDays: supplierTerms?.days });
    await ensureRoundOffAccount(sql, false);
    const settingsForBill = await getSettings(sql);
    const roundPolicy = normalizeRoundOffPolicy(settingsForBill.round_off_policy);
    return withDocSave(
      editId ? `purchase:${editId}` : `purchase-new:${supplierId}:${date}:${totalAmount}:${paymentMethod}`,
      () => withTx(sql, async () => {
      await guardFiledPeriod(sql, context.userId, staff, { dates: [date], saved: { table: "purchases", column: "purchase_date", id: editId }, pin: (data as { filedPeriodPin?: unknown }).filedPeriodPin, what: "purchase bill" });
      const access = await jobAccess(sql);
      if (!editId && !access.active) for (const it of items) it.jobId = ""; // Fix 862: Job Work is off, a new bill has no job
      let id = editId;
      let pettyEntryId = String(data.pettyEntryId || "");
      const quick = data.quickPetty as {personId:string;code:string;paid:number;tax:number;net:number;receipt?:string;confirmed?:boolean} | undefined;
      if(editId && await readControl(sql,"quick:"+editId))throw new Error("A quick petty cash bill is linked to its payment. Reverse the bill before replacing it.");
      let purchaseNo = String(data.purchaseNo || "");
      let paid = 0;
      let debited = 0;
      let stored: JobLineRef[] = [];
      let unitSnaps: SavedUnitSnap[] = [];
      let decision = resolveDocumentRoundOff({
        policy: roundPolicy,
        side: "purchases",
        before: beforeRound,
        request: { enabled: false },
        existing: null,
      });
      if (id) {
        const existing = await sql.query<Record<string, unknown>>("select * from purchases where id = $1", [id]);
        if (!existing[0]) throw new Error("Purchase not found");
        decision = resolveDocumentRoundOff({
          policy: roundPolicy,
          side: "purchases",
          before: beforeRound,
          request: roundRequest(data),
          existing: storedRound(existing[0]),
        });
        totalAmount = decision.final;
        purchaseNo = asStr(existing[0].purchase_no);
        paid = asNum(existing[0].paid_amount);
        debited = asNum(existing[0].debit_amount);
        if (!sameText(existing[0].supplier_id, supplierId) || !sameText(existing[0].payment_method, paymentMethod)) {
          const editSettings = await getSettings(sql);
          if (editSettings.purchase_edit_lock !== false && !canEditLockedTransactions(staff.role, editSettings)) {
            throw new Error("Vendor and payment method are locked for saved bills. Turn off the saved-bill lock in Settings to edit an unsettled bill.");
          }
          let settled = (!isImmediatePay(asStr(existing[0].payment_method)) && Math.abs(paid) > 0.0001) || Math.abs(debited) > 0.0001;
          for (const table of ["vendor_payments", "vendor_payment_allocations", "debit_notes"]) {
            if (settled) break;
            const present = await sql.query<{ t: string | null }>("select to_regclass($1)::text as t", [table]);
            if (!present[0]?.t) continue;
            const linked = await sql.query<{ n: number }>(`select count(*)::int as n from ${table} where purchase_id = $1`, [id]);
            settled = asNum(linked[0]?.n) > 0;
          }
          if (settled) throw new Error("This bill has a payment or debit note. Its vendor and payment method cannot be changed. Remove or re-link the related settlements first.");
        }
        let oldLines: Record<string, unknown>[] = [];
        try {
          oldLines = await sql.query<Record<string, unknown>>(
            "select id, item_id, description, extra_desc, quantity, unit_price, amount, job_id from purchase_items where purchase_id = $1 order by sort_order, id",
            [id],
          );
        } catch (err) {
          if (!isMissingJobColumnError(err)) throw err;
          oldLines = await sql.query<Record<string, unknown>>(
            "select id, item_id, description, extra_desc, quantity, unit_price, amount from purchase_items where purchase_id = $1 order by sort_order, id",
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
        try {
          const unitRows = await sql.query<Record<string, unknown>>(
            "select id, unit_label, unit_factor from purchase_items where purchase_id = $1",
            [id],
          );
          unitSnaps = unitRows.map((row) => ({
            id: asStr(row.id),
            unit: row.unit_label ? asStr(row.unit_label) : "",
            factor: row.unit_factor == null || row.unit_factor === "" ? null : asNum(row.unit_factor),
          }));
        } catch {
          unitSnaps = [];
        }
        if (!access.active) items = preserveFrozenJobs(stored, items);
        const closed = await closedPurchaseJobIds(sql, [...stored, ...items].map((line) => String(line.jobId || "")));
        const drift = closedJobDrift(stored, items, closed);
        if (drift) throw new Error(drift);
        if (access.active) {
          const moved = changedJobIds(stored, items);
          if (moved.length) await assertOpenJobs(sql, moved);
        }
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
              unitsEquivalent(snap?.unit, next.unitCode) &&
              sameText(row.job_id, next.jobId)
            );
          });
        const noAccountingChange =
          linesSame &&
          sameDate(existing[0].purchase_date, date) &&
          sameText(existing[0].supplier_id, supplierId) &&
          sameMoney(existing[0].discount, discount) &&
          sameMoney(existing[0].vat_amount, vatAmount) &&
          sameMoney(existing[0].total_amount, totalAmount) &&
          sameMoney(existing[0].round_off_amount, decision.amount) &&
          sameText(existing[0].round_off_method, decision.method) &&
          (existing[0].round_off_enabled === true) === decision.enabled &&
          sameText(existing[0].payment_method, paymentMethod) &&
          sameText(existing[0].vat_kind, vatKind) &&
          sameText(existing[0].charge_type, chargeType) &&
          sameText(existing[0].cash_account, cashAccount) &&
          (existing[0].itc_blocked === true) === itcBlocked &&
          (existing[0].itc_recover_pct == null ? null : Number(existing[0].itc_recover_pct)) === recoverPct;
        if (noAccountingChange) {
          await sql.query(
            `update purchases set notes=$1, supplier_inv_no=$2, updated_at=now() where id=$3`,
            [data.notes || null, supplierInvNo, id],
          );
          await saveExtraBreaks(sql, "purchase_items", oldLines, items);
          await stampVatRate(sql, "purchases", id, chosen.percent, chosen.taxRateId);
          await stampDueDate(sql, { table: "purchases", id, date, typed: dueDate });
          return { id, purchaseNo };
        }
        await reverseJournalBySource(sql, "Purchase", id);
        await reverseStockRef(sql, purchaseNo, "Purchase", id);
        if (!isImmediatePay(asStr(existing[0].payment_method))) {
          await sql.query("update suppliers set balance = balance - $1 where id = $2", [
            asNum(existing[0].balance),
            asStr(existing[0].supplier_id),
          ]);
        }
        await sql.query("delete from purchase_items where purchase_id = $1", [id]);
      }
      if (!id) {
        decision = resolveDocumentRoundOff({
          policy: roundPolicy,
          side: "purchases",
          before: beforeRound,
          request: roundRequest(data),
          existing: null,
        });
      }
      totalAmount = decision.final;
      if(quick){
        const options=await readOptions(sql);
        if(!options.quickBills || editId || pettyEntryId || !settleNow || requestedMethod!=="CASH" || chargeType!=="EXPENSE" ||
           discount || items.length!==1 || items[0].itemId || items[0].jobId || items[0].quantity!==1 || !items[0].description.trim() ||
           !quick.code || !quick.personId || vatKind==="REVERSE" || poId)throw new Error("Choose one expense and a cash payment for this quick bill.");
        if(quick.paid!==totalAmount || quick.net!==subtotal || quick.tax!==vatAmount || money(subtotal+vatAmount)!==beforeRound)
          throw new Error("The bill does not match the calculated supplier tax and total. Check the rate and round-off or use Purchase Bills.");
        if(options.billAttachment&&!quick.receipt)throw new Error("Attach the supplier invoice.");
        await requireModule(sql,context.userId,"vendors","view");
        const [vendor]=await sql.query("select id from suppliers where id=$1 and is_active=true for update",[supplierId]);
        if(!vendor)throw new Error("Choose an active supplier.");
        if((await sql.query("select id from purchases where supplier_id=$1 and lower(trim(supplier_inv_no))=lower($2) limit 1",[supplierId,supplierInvNo])).length)
          throw new Error("This supplier invoice has already been recorded.");
        const entry=await insideSave(()=>savePettyEntry({data:{personId:quick.personId,date,kind:"PAID",description:items[0].description,
          amount:totalAmount,lines:[{code:quick.code,amount:totalAmount}],createBill:true,billNumber:supplierInvNo,receipt:quick.receipt,confirmed:quick.confirmed===true}}));
        pettyEntryId=entry.id;
      }
      let pettyNote = "";
      if (pettyEntryId) {
        requireTick(staff, "pettyCash", "Petty cash permission required.");
        const [entry] = await sql.query<Record<string,unknown>>("select e.*, s.petty_cash_account from petty_cash_entries e cross join settings s where e.id=$1 and s.id='company' for update of e", [pettyEntryId]);
        if (!entry || entry.excluded_reason || entry.purchase_id || entry.post_id || entry.kind !== "PAID" || (!asBool(entry.purchase_bill) && !asBool(entry.bill_pending))) throw new Error("This petty cash expense is unavailable or already billed.");
        await checkPettyPeriod(sql, asDate(entry.entry_date).slice(0,7));
        if (editId || !settleNow || requestedMethod!=="CASH" || date!==asDate(entry.entry_date).slice(0,10) || !entry.petty_cash_account || entry.petty_cash_account !== data.cashAccount || money(asNum(entry.amount)) !== totalAmount) throw new Error("Use the expense date, amount and Petty cash payment account.");
        if (!editId) {
          const [who] = await sql.query<{name:string}>("select name from petty_cash_people where id=$1", [asStr(entry.person_id)]);
          const now = new Date(), hm = `${String(now.getHours()).padStart(2,"0")}:${String(now.getMinutes()).padStart(2,"0")}`;
          pettyNote = pettyBillNote(who?.name || "", asDate(entry.entry_date).slice(0,10), asStr(entry.entry_time), localTodayISO(), hm);
        }
      }
      if (editId) {
        const [linked] = await sql.query<{amount:number}>("select amount from petty_cash_entries where purchase_id=$1", [editId]);
        if (linked && money(Number(linked.amount)) !== totalAmount) throw new Error("The bill must match the linked petty cash expense.");
      }
      if (totalAmount < -0.0001) throw new Error("Bill total cannot be negative");
      await ensureRoundOffAccount(sql, Math.abs(decision.amount) > moneyHalfUnit(), decision.accountCode);
      const cash = isImmediatePay(paymentMethod);
      if (cash) {
        paid = totalAmount;
        debited = 0;
      }
      const balance = cash ? 0 : money(totalAmount - paid - debited);
      const status = cash ? "PAID" : docStatus(totalAmount, paid, debited);
      if (!id) {
        id = nid();
        const assigned = await insertRetryingDocNo(
          sql,
          {
            nextField: "next_purchase_no",
            prefixField: "purchase_prefix",
            defaultPrefix: "PUR/",
            preferredNo: purchaseNo,
            label: "Purchase bill",
            docDate: date,
          },
          async (docNo) => {
            purchaseNo = docNo;
            await sql.query(
              `insert into purchases (id, purchase_no, purchase_date, supplier_id, supplier_inv_no, purchase_order_id, subtotal, discount, vat_amount, total_amount, paid_amount, balance, status, notes, payment_method, vat_kind, charge_type, debit_amount, cash_account)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
              [id, docNo, date, supplierId, supplierInvNo, poId, subtotal, discount, vatAmount, totalAmount, paid, balance, status, [String(data.notes || "").trim(), pettyNote].filter(Boolean).join("\n") || null, paymentMethod, vatKind, chargeType, debited, cashAccount || null],
            );
            if (!editId) await recordCreator(sql, "purchase", id, staff);
          },
        );
        purchaseNo = assigned.no;
        if (poId) {
          const po = await sql.query<{ status: string }>("select status from purchase_orders where id = $1", [poId]);
          if (!po[0]) throw new Error("Purchase order not found");
          if (asStr(po[0].status) === "CLOSED" || asStr(po[0].status) === "CONVERTED") {
            throw new Error("This purchase order is already converted");
          }
          await sql.query("update purchase_orders set status = 'CLOSED', updated_at = now() where id = $1", [poId]);
        }
      } else {
        await sql.query(
          `update purchases set purchase_date=$1, supplier_id=$2, supplier_inv_no=$3, subtotal=$4, discount=$5, vat_amount=$6, total_amount=$7, paid_amount=$8, balance=$9, notes=$10, payment_method=$11, vat_kind=$12, charge_type=$13, debit_amount=$14, cash_account=$15, status=$16, updated_at=now() where id=$17`,
          [date, supplierId, supplierInvNo, subtotal, discount, vatAmount, totalAmount, paid, balance, data.notes || null, paymentMethod, vatKind, chargeType, debited, cashAccount || null, status, id],
        );
      }
      if (usesComponentTax() || activeRegime() === "GEN") await sql.query("update purchases set itc_blocked = $1 where id = $2", [itcBlocked, id]);
      if (activeRegime() === "GEN") {
        await sql.query("alter table purchases add column if not exists itc_recover_pct numeric").catch(() => undefined);
        await sql.query("update purchases set itc_recover_pct = $1 where id = $2", [recoverPct, id]);
      }
      const partial = recoverPct != null ? partialRecovery(vatAmount, recoverPct, items.map((it) => ({ amount: it.amount, vatAmount: it.vatAmount }))) : null;
      // Fix 647: the extra taxes of the bill; when only part of the input tax is recovered, each extra tax keeps that share
      const billExtras = genExtrasOf(priced).map((x) => ({ name: x.name, input: x.input, amount: recoverPct != null ? money((x.amount * recoverPct) / 100) : x.amount }));
      if (!cash) {
        await sql.query("update suppliers set balance = balance + $1 where id = $2", [balance, supplierId]);
      }
      const appliedJobs = items.map((it) => it.jobId).filter(Boolean);
      if (access.active && appliedJobs.length) {
        const moved = changedJobIds(stored, items);
        if (moved.length) await assertOpenJobs(sql, moved);
      }
      const snaps = assertResolved(await resolveDocumentLines(
        sql,
        items.map((it) => ({ id: it.id, itemId: it.itemId, quantity: it.quantity, unitCode: it.unitCode })),
        unitSnaps,
      ));
      const stockUnits = allocateStockCosts(
        items.map((it) => ({
          qty: it.quantity,
          amount: it.amount,
          stock: chargeType === "STOCK" && Boolean(it.itemId) && it.quantity > 0,
        })),
        discount,
      );
      for (const [index, it] of items.entries()) {
        const snap = snaps[index];
        const lineId = nid();
        try {
          await sql.query(
            `insert into purchase_items (id, purchase_id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, sort_order, job_id)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [lineId, id, it.itemId, it.description, it.extraDesc, it.quantity, it.unitPrice, it.amount, it.vatAmount, it.sort, it.jobId || null],
          );
        } catch (err) {
          if (!isMissingJobColumnError(err)) throw err;
          if (it.jobId) {
            await sql.query("alter table purchase_items add column if not exists job_id text");
            await sql.query(
              `insert into purchase_items (id, purchase_id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, sort_order, job_id)
               values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
              [lineId, id, it.itemId, it.description, it.extraDesc, it.quantity, it.unitPrice, it.amount, it.vatAmount, it.sort, it.jobId || null],
            );
          } else {
            await sql.query(
              `insert into purchase_items (id, purchase_id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, sort_order)
               values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
              [lineId, id, it.itemId, it.description, it.extraDesc, it.quantity, it.unitPrice, it.amount, it.vatAmount, it.sort],
            );
          }
        }
        await stampDocUnit(sql, "purchase_items", lineId, it.itemId);
        await writeLineUnit(sql, "purchase_items", lineId, snap);
        await stampItemTax(sql, "purchase_items", lineId, it);
        if (chargeType === "STOCK" && it.itemId && snap.baseQty > 0) {
          const enteredCost = discount > moneyHalfUnit() ? stockUnits[index] ?? it.unitPrice : it.unitPrice;
          const costed = itcBlocked
            ? blockedUnitCost(enteredCost, it.vatAmount || 0, it.quantity)
            : partial ? blockedUnitCost(enteredCost, partial.shares[index] || 0, it.quantity) : enteredCost;
          const unitCost = snap.factor > 0 ? costed / snap.factor : costed;
          await applyStockIn(sql, it.itemId, snap.baseQty, unitCost, purchaseNo, date, "Purchase", true, { sourceType: "Purchase", sourceId: id, settleShortage: true });
        }
      }
      const sup = await sql.query<{ name: string }>("select name from suppliers where id = $1", [supplierId]);
      const cost = itcBlocked
        ? blockedBillCost({ subtotal, vatAmount, items: items.map((it) => ({ itemId: it.itemId, amount: it.amount, vatAmount: it.vatAmount, jobId: it.jobId || null })) })
        : partial
          ? {
              subtotal: money(subtotal + partial.notRecovered),
              // standard bill: only the recovered tax is input tax; reverse charge: the journal takes the share off the input side
              vatAmount: vatKind === "REVERSE" ? vatAmount : partial.recovered,
              items: items.map((it, i) => ({ itemId: it.itemId, amount: money(it.amount + (partial.shares[i] || 0)), jobId: it.jobId || null })),
            }
          : null;
      await postPurchaseJournal(sql, {
        id, purchaseNo, pettyExpenseCode:quick?.code, purchaseDate: date, subtotal: cost ? cost.subtotal : subtotal, discount, vatAmount: cost ? cost.vatAmount : vatAmount, totalAmount,
        supplierName: sup[0]?.name, createdBy: staff.name,
        paymentMethod, cashAccount, vatKind, chargeType,
        items: cost ? cost.items : items.map((it) => ({ itemId: it.itemId, amount: it.amount, jobId: it.jobId || null })),
        totalBeforeRoundOff: decision.before,
        roundOffAmount: decision.amount,
        roundOffAccountCode: decision.accountCode,
        taxSplit: cost ? undefined : priced.components,
        rcCostShare: partial && vatKind === "REVERSE" ? partial.notRecovered : undefined,
        // Fix 647: extra taxes on their own input accounts; a blocked bill has none to post, a partly recovered one posts its share
        genExtras: itcBlocked ? [] : billExtras,
      });
      await stampGenExtras(sql, "purchases", id, genExtrasOf(priced));
      await stampRoundOff(sql, "purchases", id, decision);
      await writeAudit(sql, staff, { action: editId ? "UPDATE_PURCHASE" : "CREATE_PURCHASE", entityType: "Purchase", entityId: id, entityNo: purchaseNo, amount: totalAmount });
      await stampVatRate(sql, "purchases", id, chosen.percent, chosen.taxRateId);
      await refreshDocumentTax(sql, "purchase", id);
      await stampDueDate(sql, { table: "purchases", id, date, typed: dueDate });
      // Fix 406: over the vendor's credit limit only warns; the bill is saved.
      const creditWarning = cash || settleNow ? "" : await creditWarningFor(sql, "suppliers", supplierId);
      const warn = creditWarning ? { creditWarning } : {};
      if (voucherBill) {
        if (totalAmount <= moneyHalfUnit()) throw new Error(chequeBill ? "A cheque needs a bill total above zero." : "Paid now needs a bill total above zero.");
        const payment = chequePlan
          ? chequeVoucherRequest("purchase", { partyId: supplierId, documentId: id, documentNo: purchaseNo, date, total: totalAmount, cheque: chequePlan })
          : {
              supplierId, purchaseId: id, paymentDate: date, amount: totalAmount,
              paymentMethod: requestedMethod, cashAccount: data.cashAccount, paymentNo: data.paymentNo,
              description: `Bill ${purchaseNo}`,
              ...(pettyNote ? { notes: pettyNote } : {}),
            };
        if(quick){
          const [supplier]=await sql.query<{name:string;trn:string}>("select name,trn from suppliers where id=$1",[supplierId]);
          await saveControl(sql,"quick:"+id,{name:supplier.name,trn:supplier.trn||"",code:quick.code,entry:pettyEntryId});
        }
        const pay = await insideSave(() => saveVendorPayment({
          data: {
            ...payment,
            description: parseDocLayouts(settingsForBill.invoice_doc_layouts).vouchers?.payment?.useDefaultDescription ? "" : payment.description,
            filedPeriodPin: data.filedPeriodPin,
            ...(ownPayment ? { [BILL_PAYMENT]: true } : {}),
          },
        }));
        if (pettyEntryId) {
          await sql.query("update petty_cash_entries set purchase_bill=true,bill_pending=false,purchase_id=$1,payment_id=$2,bill_number=$3,updated_at=now() where id=$4", [id,pay.id,supplierInvNo,pettyEntryId]);
          await writeAudit(sql, staff, {action:"PETTY_BILL_LINK", entityType:"PettyCashEntry",entityId:pettyEntryId,notes:purchaseNo});
        }
        return { id, purchaseNo, paymentId: pay.id, paymentNo: pay.paymentNo, ...warn };
      }
      return { id, purchaseNo, ...warn };
    }),
      editId ? { fingerprint: JSON.stringify(data) } : { replay: false },
    );
  });

/** Fix 802: the work of deleting a purchase bill, shared by the Delete action and the petty cash "delete bill and payment" action. */
async function removePurchase(sql: Awaited<ReturnType<typeof appSql>>, staff: Awaited<ReturnType<typeof requireModule>>, id: string) {
  const data = { id };
  const existing = await sql.query<Record<string, unknown>>("select * from purchases where id = $1", [data.id]);
  if (!existing[0]) throw new Error("Purchase not found");
  await assertUnlockedDocumentDelete(sql, "purchase", data.id);
  const pays = await sql.query<{ n: number }>("select count(*)::int as n from vendor_payments where purchase_id = $1", [data.id]);
  if (asNum(pays[0]?.n) > 0) throw new Error("Delete payments allocated to this bill first");
  await reverseJournalBySource(sql, "Purchase", data.id);
  await reverseStockRef(sql, asStr(existing[0].purchase_no), "Purchase", data.id);
  if (!isImmediatePay(asStr(existing[0].payment_method))) {
    await sql.query("update suppliers set balance = balance - $1 where id = $2", [
      asNum(existing[0].balance),
      asStr(existing[0].supplier_id),
    ]);
  }
  await sql.query("delete from purchase_items where purchase_id = $1", [data.id]);
  const [linked] = await sql.query<{entry_date:string;id:string}>("select id,entry_date from petty_cash_entries where purchase_id=$1 for update", [data.id]);
  if (linked) {
    await checkPettyPeriod(sql, asDate(linked.entry_date).slice(0,7));
    await sql.query("delete from petty_cash_controls where id=$1",["quick:"+data.id]);
    await sql.query("update petty_cash_entries set purchase_id=null,payment_id=null,purchase_bill=false,bill_pending=true,updated_at=now() where id=$1", [linked.id]);
    await writeAudit(sql, staff, {action:"PETTY_BILL_UNLINK",entityType:"PettyCashEntry",entityId:linked.id,notes:"Bill deleted. Expense restored to monthly journal."});
  }
  await sql.query("delete from purchases where id = $1", [data.id]);
  await deleteDocumentTax(sql, "purchase", data.id);
  await writeAudit(sql, staff, { action: "DELETE_PURCHASE", entityType: "Purchase", entityId: data.id, entityNo: asStr(existing[0].purchase_no) });

}

export const deletePurchase = createServerFn({ method: "POST", name: "purchases.deletePurchase" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    const staff = await requireModule(sql, context.userId, "purchases", "delete");
    await withTx(sql, async () => { await removePurchase(sql, staff, data.id); });
    return { ok: true };
  });

async function paymentBillLabels(sql: Awaited<ReturnType<typeof appSql>>, rows: Record<string, unknown>[]) {
  const map = new Map<string, string[]>();
  const ids = rows.map((row) => asStr(row.id)).filter(Boolean);
  if (ids.length) {
    try {
      const ph = ids.map((_, i) => `$${i + 1}`).join(",");
      const alloc = await sql.query<Record<string, unknown>>(
        `select a.payment_id, b.supplier_inv_no
         from vendor_payment_allocations a
         join purchases b on b.id = a.purchase_id
         where a.payment_id in (${ph})
         order by a.id`,
        ids,
      );
      for (const row of alloc) {
        const id = asStr(row.payment_id);
        const list = map.get(id) || [];
        list.push(supplierBillLabel(row.supplier_inv_no));
        map.set(id, list);
      }
    } catch {
      /* older books may not have the allocation table yet */
    }
  }
  for (const row of rows) {
    const id = asStr(row.id);
    if (map.has(id) || !row.purchase_id) continue;
    map.set(id, [supplierBillLabel(row.supplier_inv_no)]);
  }
  return map;
}

export const listVendorPayments = createServerFn({ method: "GET", name: "purchases.listVendorPayments" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; sortBy?: string; sortDir?: string; listSupplier?: string }) => ({
    q: String(d?.q ?? ""),
    sortBy: String(d?.sortBy ?? ""),
    sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const,
    listSupplier: String(d?.listSupplier ?? "").trim(),
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "vendorPayments", "view");
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      doc: { sql: "p.payment_no", kind: "doc" },
      date: { sql: "p.payment_date", kind: "date" },
      vendor: { sql: "s.name", kind: "text" },
      amount: { sql: "p.amount", kind: "number" },
      discount: { sql: "p.discount_amount", kind: "number" },
    }, "p.payment_date desc nulls last, coalesce(nullif(regexp_replace(coalesce(p.payment_no::text, ''), '[^0-9]', '', 'g'), '')::numeric, 0) desc, p.id asc");
    const found = listSearchSql(data.q, {
      text: ["p.payment_no", "pu.supplier_inv_no", "p.cheque_no", "p.notes", "p.payment_method", "to_jsonb(p)->>'description'", "to_jsonb(p)->>'bank_name'"],
      dates: ["p.payment_date", "p.cheque_date"], amounts: ["p.amount"], party: { kind: "supplier", id: "p.supplier_id" },
    });
    const payParams = data.listSupplier ? [...found.params, data.listSupplier] : found.params;
    const supplierBit = data.listSupplier ? `p.supplier_id = $${payParams.length}` : "";
    const payWhere = [found.clause, supplierBit].filter(Boolean).join(" and ");
    const rows = await sql.query<Record<string, unknown>>(
      `select p.*, s.supplier_code, s.name as supplier_name, pu.supplier_inv_no${data.q.trim() ? `, ${partyFoundSql("s")}` : ""}
       from vendor_payments p join suppliers s on s.id = p.supplier_id
       left join purchases pu on pu.id = p.purchase_id
       ${payWhere ? `where ${payWhere}` : ""}
       order by ${order} limit 200`,
      payParams,
    );
    const labels = await paymentBillLabels(sql, rows);
    return rows.map((r) => ({
      found: foundInRow(data.q, r, [["Description", r.description], ["Notes", r.notes], ["Bank", r.bank_name], ["Cheque no.", r.cheque_no]]),
      id: asStr(r.id), paymentNo: asStr(r.payment_no), paymentDate: asStr(r.payment_date).slice(0, 10),
      supplierId: asStr(r.supplier_id), supplierCode: asStr(r.supplier_code), supplierName: asStr(r.supplier_name),
      purchaseId: r.purchase_id ? asStr(r.purchase_id) : null,
      purchaseNo: r.purchase_no ? asStr(r.purchase_no) : null,
      supplierInvNo: (labels.get(asStr(r.id)) || []).join(", "),
      amount: asNum(r.amount), discountAmount: asNum(r.discount_amount), whtAmount: asNum(r.wht_amount), paymentMethod: asStr(r.payment_method),
      cashAccount: r.cash_account ? asStr(r.cash_account) : "", notes: r.notes ? asStr(r.notes) : "",
      chequeNo: r.cheque_no ? asStr(r.cheque_no) : "",
      chequeDate: r.cheque_date ? asStr(r.cheque_date).slice(0, 10) : "",
      description: r.description ? asStr(r.description) : "",
      cohExportedAt: r.coh_exported_at ? String(r.coh_exported_at) : "",
      chequePrintedAt: r.cheque_printed_at ? String(r.cheque_printed_at) : "",
      pdcStatus: r.pdc_status ? asStr(r.pdc_status) : "",
    }));
  });

async function paymentAllocRows(sql: Awaited<ReturnType<typeof appSql>>, paymentId: string): Promise<AllocLine[]> {
  try {
    const rows = await sql.query<Record<string, unknown>>(
      "select purchase_id, amount from vendor_payment_allocations where payment_id = $1 order by id",
      [paymentId],
    );
    return rows.map((r) => ({ id: asStr(r.purchase_id), amount: money(r.amount) })).filter((r) => r.id && r.amount > 0);
  } catch {
    return [];
  }
}

async function settlePurchasePaid(sql: Awaited<ReturnType<typeof appSql>>, purchaseId: string, delta: number) {
  const p = await sql.query<Record<string, unknown>>("select * from purchases where id = $1", [purchaseId]);
  if (!p[0]) return;
  const next = billOutstanding(p[0].total_amount, asNum(p[0].paid_amount) + delta, p[0].debit_amount);
  await sql.query("update purchases set paid_amount=$1, balance=$2, status=$3 where id=$4", [
    next.paid, next.balance, next.status, purchaseId,
  ]);
}

export async function reversePaymentAlloc(
  sql: Awaited<ReturnType<typeof appSql>>,
  paymentId: string,
  legacyPurchaseId: string,
  legacySettle: number,
) {
  const rows = await paymentAllocRows(sql, paymentId);
  if (rows.length) {
    await ensureAllocationEffects(sql);
    const effects = await sql.query<Record<string, unknown>>(
      "select purchase_id, coalesce(paid_effect, amount) as paid_effect from vendor_payment_allocations where payment_id = $1",
      [paymentId],
    );
    for (const row of effects) {
      const effect = money(row.paid_effect);
      if (effect > 0.009) await settlePurchasePaid(sql, asStr(row.purchase_id), -effect);
    }
    await sql.query("delete from vendor_payment_allocations where payment_id = $1", [paymentId]);
    return;
  }
  if (!legacyPurchaseId) return;
  const p = await sql.query<Record<string, unknown>>("select * from purchases where id = $1", [legacyPurchaseId]);
  if (!p[0]) return;
  const next = billOutstanding(p[0].total_amount, asNum(p[0].paid_amount) - legacySettle, p[0].debit_amount);
  await sql.query("update purchases set paid_amount=$1, balance=$2, status=$3 where id=$4", [
    next.paid, next.balance, next.status, legacyPurchaseId,
  ]);
}

async function applyPaymentAlloc(
  sql: Awaited<ReturnType<typeof appSql>>,
  paymentId: string,
  supplierId: string,
  lines: AllocLine[],
  received: number,
  discount: number,
) {
  const cap = allocationCapMessage(allocationTotal(lines), received, discount);
  if (cap) throw new Error(cap);
  await ensureAllocationEffects(sql);
  for (const line of lines) {
    const bill = await sql.query<Record<string, unknown>>(
      "select id, supplier_id, balance, status, supplier_inv_no from purchases where id = $1",
      [line.id],
    );
    if (!bill[0]) throw new Error("Bill not found");
    if (asStr(bill[0].supplier_id) !== supplierId) throw new Error("Bill does not belong to this vendor");
    const status = asStr(bill[0].status);
    if (status === "CANCELLED" || status === "VOID" || status === "REVERSED") throw new Error("That bill cannot be allocated");
    if (line.amount - money(bill[0].balance) > 0.009) {
      throw new Error(`Allocate amount exceeds outstanding on ${supplierBillLabel(bill[0].supplier_inv_no)}`);
    }
    await settlePurchasePaid(sql, line.id, line.amount);
    await sql.query(
      "insert into vendor_payment_allocations (id, payment_id, purchase_id, amount, paid_effect) values ($1,$2,$3,$4,$5)",
      [nid(), paymentId, line.id, line.amount, line.amount],
    );
  }
}

export const updatePaymentAllocations = createServerFn({ method: "POST", name: "purchases.updatePaymentAllocations" })
  .middleware([authMiddleware])
  .validator((d: { paymentId?: string; allocations?: unknown; reconcile?: string; operationId?: string }) => ({
    paymentId: String(d?.paymentId || ""),
    allocations: normalizeAllocations(d?.allocations),
    reconcile: (d?.reconcile === "explain" || d?.reconcile === "apply" ? d.reconcile : "") as LinkDecision,
    operationId: String(d?.operationId || ""),
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "vendorPayments", "edit");
    if (!data.paymentId) throw new Error("Payment is required");
    return withDocSave(
      `payment-links:${data.paymentId}:${data.operationId || "save"}`,
      () => withTx(sql, async () => {
        await ensureAllocationEffects(sql);
        await protectPettyPayment(sql,data.paymentId);
        const rows = await sql.query<Record<string, unknown>>("select * from vendor_payments where id = $1 for update", [data.paymentId]);
        if (!rows[0]) throw new Error("Payment not found");
        const payment = rows[0];
        const supplierId = asStr(payment.supplier_id);
        const amount = money(payment.amount);
        const discount = money(payment.discount_amount);
        const cap = allocationCapMessage(allocationTotal(data.allocations), amount, discount);
        if (cap) throw new Error(cap);
        const old = await sql.query<Record<string, unknown>>(
          "select purchase_id, amount, coalesce(paid_effect, amount) as paid_effect from vendor_payment_allocations where payment_id = $1",
          [data.paymentId],
        );
        const previous = new Map<string, number>();
        for (const row of old) previous.set(asStr(row.purchase_id), money(row.paid_effect));
        if (!old.length && payment.purchase_id) previous.set(asStr(payment.purchase_id), money(amount + discount));
        for (const [purchaseId, effect] of previous) {
          if (effect > 0.009) await settlePurchasePaid(sql, purchaseId, -effect);
        }
        await sql.query("delete from vendor_payment_allocations where payment_id = $1", [data.paymentId]);
        for (const line of data.allocations) {
          const billRows = await sql.query<Record<string, unknown>>("select * from purchases where id = $1 for update", [line.id]);
          const bill = billRows[0];
          if (!bill) throw new Error("Bill not found");
          if (asStr(bill.supplier_id) !== supplierId) throw new Error("Bill does not belong to this vendor");
          const status = asStr(bill.status);
          if (status === "CANCELLED" || status === "VOID" || status === "REVERSED") throw new Error("That bill cannot be allocated");
          const others = await sql.query<Record<string, unknown>>(
            "select amount, coalesce(paid_effect, amount) as paid_effect from vendor_payment_allocations where purchase_id = $1",
            [line.id],
          );
          const applied = money(others.reduce((sum, row) => sum + (money(row.paid_effect) > 0.009 ? money(row.paid_effect) : 0), 0));
          const explained = money(others.reduce((sum, row) => sum + (money(row.paid_effect) <= 0.009 ? money(row.amount) : 0), 0));
          const unexplained = unexplainedSettlement({
            paid: asNum(bill.paid_amount),
            credit: asNum(bill.debit_amount),
            appliedEffects: applied,
            explainedLinks: explained,
          });
          const plan = linkPaidEffect({ nextAmount: line.amount, unexplained, decision: data.reconcile });
          if ("error" in plan) throw new Error(plan.error);
          if (plan.paidEffect > 0.009 && line.amount - money(bill.balance) > 0.009) {
            throw new Error(`Allocate amount exceeds outstanding on ${supplierBillLabel(bill.supplier_inv_no)}`);
          }
          if (plan.paidEffect > 0.009) await settlePurchasePaid(sql, line.id, plan.paidEffect);
          await sql.query(
            "insert into vendor_payment_allocations (id, payment_id, purchase_id, amount, paid_effect) values ($1,$2,$3,$4,$5)",
            [nid(), data.paymentId, line.id, line.amount, plan.paidEffect],
          );
        }
        await sql.query("update vendor_payments set purchase_id = $1 where id = $2", [
          data.allocations.length === 1 ? data.allocations[0].id : null,
          data.paymentId,
        ]);
        await relinkVoucherBalances(sql, "payment", data.paymentId, supplierId);
        await writeAudit(sql, staff, {
          action: "LINK_PAYMENT",
          entityType: "VendorPayment",
          entityId: data.paymentId,
          entityNo: asStr(payment.payment_no),
          amount,
          notes: "Allocation links only. Cash, journal and supplier balance were not reposted.",
        });
        return { id: data.paymentId, paymentNo: asStr(payment.payment_no), allocations: data.allocations };
      }),
      { fingerprint: JSON.stringify({ allocations: data.allocations, reconcile: data.reconcile }) },
    );
  });

async function protectPettyPayment(sql: Awaited<ReturnType<typeof appSql>>, id:string) {
  const [linked] = await sql.query("select id from petty_cash_entries where payment_id=$1 for update",[id]);
  if (linked) throw new Error("This payment belongs to a petty cash expense. Delete the payment and bill before replacing them.");
}

export const saveVendorPayment = createServerFn({ method: "POST", name: "purchases.saveVendorPayment" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const editId = data.id ? String(data.id) : "";
    const ownBill = !editId && (data as Record<symbol, unknown>)[BILL_PAYMENT] === true;
    const staff = ownBill ? await requireBillPayment(sql, context.userId) : await requireModule(sql, context.userId, "vendorPayments", editId ? "edit" : "add");
    const supplierId = String(data.supplierId || "");
    if (!supplierId) throw new Error("Vendor is required");
    const amount = money(data.amount);
    const discountAmount = money(data.discountAmount);
    if (amount <= 0 && discountAmount <= 0) throw new Error("Amount must be greater than zero");
    const settle = money(amount + discountAmount);
    // Fix 957: tax kept back; it is a part of discountAmount (everything settled without cash). An older window that does not send it keeps the saved one.
    const savedWht = editId ? await sql.query<Record<string, unknown>>("select to_jsonb(d)->>'wht_lines' as wht_lines, to_jsonb(d)->>'wht_certs' as wht_certs from vendor_payments d where id = $1", [editId]) : [];
    const wht = checkWithheld(data.withheld === undefined ? whtOfRow(savedWht[0] || {}).withheld.map((l) => ({ id: l.id, amount: l.amount, cert: l.cert, certDate: l.certDate })) : data.withheld,
      activeRegime() === "GEN" ? generalTax().withholding : [], "purchases", parseWhtLines(savedWht[0]?.wht_lines), discountAmount);
    if (!wht.ok) throw new Error(wht.error);
    const whtSaved = whtColumns(wht.lines, wht.certs);
    const date = String(data.paymentDate || localTodayISO());
    await assertYearOpen(sql, date, "a payment", { table: "vendor_payments", column: "payment_date", id: editId });
    const allocInput = Array.isArray(data.allocations) ? normalizeAllocations(data.allocations) : null;
    const purchaseId = allocInput
      ? (allocInput.length === 1 ? allocInput[0].id : null)
      : (data.purchaseId ? String(data.purchaseId) : null);
    const allocKey = allocInput ? allocInput.map((a) => `${a.id}:${a.amount}`).join(",") : "";
    const payMethod = String(data.paymentMethod || "CASH");
    const cashAccount = String(data.cashAccount || "").trim();
    if ((payMethod === "CASH" || payMethod === "PDC") && !cashAccount) {
      throw new Error("Choose a cash account. Add cash accounts under Banking > Cash.");
    }
    if (payMethod === "BANK_TRANSFER" && amount > 0 && !cashAccount) throw new Error("Choose a bank account.");
    const chequeNeed = requireChequeDetails(payMethod, String(data.chequeNo || ""), String(data.chequeDate || ""));
    if (chequeNeed) throw new Error(chequeNeed);
    const chequeNo = isChequeMethod(payMethod) ? String(data.chequeNo || "").trim() : "";
    const chequeDate = isChequeMethod(payMethod) ? String(data.chequeDate || "").trim() : "";
    // Fix 715: a blank description stays blank here (the default is built after posting) instead of becoming a bare cheque suffix
    const description = String(data.description || "").trim()
      ? appendChequeToDescription(String(data.description || ""), chequeNo, chequeDate)
      : "";
    const settings = await getSettings(sql);
    const printDesign = parseDocLayouts(settings.invoice_doc_layouts).vouchers?.payment;
    const payPrefix = settings.vendor_payment_prefix || "PV-";
    const manualNo = isManualNumbering(settings.vendor_payment_numbering);
    return withDocSave(
      editId ? `vendor-payment:${editId}` : `vendor-payment-new:${supplierId}:${date}:${amount}:${discountAmount}:${purchaseId || ""}:${allocKey}:${payMethod}:${cashAccount}`,
      () => withTx(sql, async () => {
      // Fix 315 (audit): a payment dated in a filed VAT / GST period asks the Hi-Sec PIN like the documents do.
      await guardFiledPeriod(sql, context.userId, staff, { dates: [date], saved: { table: "vendor_payments", column: "payment_date", id: editId }, pin: (data as { filedPeriodPin?: unknown }).filedPeriodPin, what: "payment" });
      let paymentNo = "";
      let previousPosting: PreviousVoucherPosting | undefined;
      if (editId) {
        await protectPettyPayment(sql,editId);
        const old = await sql.query<Record<string, unknown>>("select * from vendor_payments where id = $1", [editId]);
        if (!old[0]) throw new Error("Payment not found");
        const keptNo = asStr(old[0].payment_no);
        if (data.originalPaymentNo != null && String(data.originalPaymentNo).trim() && String(data.originalPaymentNo).trim() !== keptNo) {
          throw new Error("This payment was changed by someone else. Reload it before saving.");
        }
        if (manualNo) {
          const widthUsed = (await planDocumentNumber(sql, "vendorPayment")).widthUsed;
          const resolved = resolveEditedVoucherNo({
            stored: keptNo,
            submitted: data.paymentNo === undefined ? null : data.paymentNo,
            prefix: payPrefix,
            width: widthUsed,
          });
          if (resolved.blank) throw new Error("Payment number is required.");
          paymentNo = resolved.no;
        } else {
          paymentNo = keptNo;
        }
        const oldAlloc = await paymentAllocRows(sql, editId);
        const allocSame = allocInput
          ? JSON.stringify(oldAlloc) === JSON.stringify(allocInput)
          : sameText(old[0].purchase_id, purchaseId);
        const noAccountingChange =
          sameDate(old[0].payment_date, date) &&
          sameText(old[0].supplier_id, supplierId) &&
          allocSame &&
          sameMoney(old[0].amount, amount) &&
          sameMoney(old[0].discount_amount, discountAmount) &&
          sameText(old[0].payment_method, payMethod) &&
          sameText(old[0].cash_account, cashAccount) &&
          JSON.stringify(parseWhtLines(old[0].wht_lines)) === JSON.stringify(wht.lines);
        if (noAccountingChange && sameText(old[0].payment_no, paymentNo)) {
          const chequeChanged = !sameText(old[0].cheque_no, chequeNo) || !sameDate(old[0].cheque_date, chequeDate);
          await sql.query(
            `update vendor_payments set notes=$1, cheque_no=$2, bank_name=$3, cheque_date=$4, description=$5, wht_certs=$7${chequeChanged ? ", coh_exported_at=null" : ""} where id=$6`,
            [data.notes || null, chequeNo || null, data.bankName || null, chequeDate || null, description || null, editId, whtSaved.certs],
          );
          return { id: editId, paymentNo: keptNo };
        }
        if (noAccountingChange) {
          try {
            await sql.query(
              `update vendor_payments set payment_no=$1, notes=$2, cheque_no=$3, bank_name=$4, cheque_date=$5, description=$6, wht_certs=$8 where id=$7`,
              [
                paymentNo,
                data.notes || null,
                chequeNo || null,
                data.bankName || null,
                chequeDate || null,
                replaceLeadingDocRef(description, "Payment", keptNo, paymentNo) || null,
                editId,
                whtSaved.certs,
              ],
            );
          } catch (err) {
            // eslint-disable-next-line preserve-caught-error -- no cause: isUniqueViolation() reads err.cause, so save-path retry loops would mistake this for a number clash
            if (isUniqueViolation(err) && !isCashVoucherNo(paymentNo)) throw new Error("This payment number is already used.");
            throw err;
          }
          await sql.query(
            `update vouchers set ref_no = $1,
              narration = case when narration = $2 or left(narration, char_length($2)) = $2
                then $1 || substr(narration, char_length($2) + 1) else narration end
             where source_type = 'VendorPayment' and source_id = $3
               and coalesce(reversal_of, '') = '' and coalesce(reversed_by, '') = ''`,
            [paymentNo, keptNo, editId],
          );
          await noteUsedDocNo(sql, "next_vendor_payment_no", payPrefix, paymentNo);
          await writeAudit(sql, staff, {
            action: "NUMBER_CHANGED",
            entityType: "VendorPayment",
            entityId: editId,
            entityNo: paymentNo,
            amount: money(asNum(old[0].amount)),
            notes: "Number only. Journal amounts were not reversed.",
            oldData: { paymentNo: keptNo },
            newData: { paymentNo },
          });
          return { id: editId, paymentNo };
        }
        await assertPdcEditable(old[0], true);
        previousPosting = { snapshot: old[0].print_balances, partyId: asStr(old[0].supplier_id), amount: asNum(old[0].amount), discount: asNum(old[0].discount_amount) };
        const oldSettle = money(asNum(old[0].amount) + asNum(old[0].discount_amount));
        await reverseJournalBySource(sql, "VendorPayment", editId);
        await sql.query("update suppliers set balance = balance + $1 where id = $2", [oldSettle, asStr(old[0].supplier_id)]);
        await reversePaymentAlloc(sql, editId, old[0].purchase_id ? asStr(old[0].purchase_id) : "", oldSettle);
        await sql.query("delete from vendor_payments where id = $1", [editId]);
      }
      const id = editId || nid();
      const supplier = await sql.query<Record<string, unknown>>("select name, balance from suppliers where id = $1", [supplierId]);
      if (!supplier[0]) throw new Error("Vendor not found");
      const insertPay = async (docNo: string) => {
        paymentNo = docNo;
        await sql.query(
          `insert into vendor_payments (id, payment_no, payment_date, supplier_id, purchase_id, amount, discount_amount, payment_method, cash_account, cheque_no, bank_name, notes, created_by, cheque_date, description, wht_amount, wht_lines, wht_certs)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
          [id, docNo, date, supplierId, purchaseId, amount, discountAmount, payMethod,
            cashAccount, chequeNo || null, data.bankName || null, data.notes || null, staff.name,
            chequeDate || null, description || null, whtSaved.amount, whtSaved.lines, whtSaved.certs],
        );
        if (!editId) await recordCreator(sql, "payment", id, staff);
      };
      const series = !editId && purchaseId && await readControl(sql,"quick:"+purchaseId) ? await readOptions(sql) : null;
      if(series?.billSeries){
        const prefix=(series.billPrefix||"PCPV-")+(series.billYear?date.slice(0,4)+"-":"");
        if(prefix.toUpperCase()===String(payPrefix).toUpperCase())throw new Error("Choose a separate petty cash payment prefix.");
        const key="series:"+prefix;
        await sql.query("insert into petty_cash_controls(id,value) values($1,'1') on conflict(id) do nothing",[key]);
        const [counter]=await sql.query<{value:string}>("select value from petty_cash_controls where id=$1 for update",[key]);
        let next=Math.max(series.billStart||1,Number(counter.value));
        for(let attempt=0;attempt<100;attempt++){
          const no=prefix+String(next++).padStart(series.billDigits||4,"0");
          if((await sql.query("select id from vendor_payments where payment_no=$1",[no])).length)continue;
          await insertManualVoucherNo({no,label:"payment"},insertPay);
          await saveControl(sql,key,next);
          break;
        }
        if(!paymentNo)throw new Error("Set a higher next petty cash payment number.");
      }else if (editId) {
        await insertManualVoucherNo({ no: paymentNo, label: "payment" }, insertPay);
        await noteUsedDocNo(sql, "next_vendor_payment_no", payPrefix, paymentNo);
      } else if (manualNo) {
        const formatted = formatVoucherNo(String(data.paymentNo ?? ""), payPrefix, (await planDocumentNumber(sql, "vendorPayment")).widthUsed);
        if (!formatted) throw new Error("Payment number is required.");
        await insertManualVoucherNo({ no: formatted, label: "payment" }, insertPay);
        await noteUsedDocNo(sql, "next_vendor_payment_no", payPrefix, formatted);
      } else {
        const assigned = await insertRetryingDocNo(
          sql,
          {
            nextField: "next_vendor_payment_no",
            prefixField: "vendor_payment_prefix",
            defaultPrefix: "PV/",
            preferredNo: "",
            label: "Vendor payment",
            docDate: date,
          },
          insertPay,
        );
        paymentNo = assigned.no;
      }
      const advance = partyAdvanceWarning({
        side: "supplier",
        partyName: asStr(supplier[0].name),
        currentDue: asNum(supplier[0].balance),
        cash: amount,
        discount: discountAmount,
        withheld: whtSaved.amount,
        previousEffect: 0,
      });
      if (advance && Math.abs(money(data.advanceAck) - advance.advance) > 0.02) throw new Error(advance.message);
      const balanceAfter = await sql.query<{ balance: number }>("update suppliers set balance = balance - $1 where id = $2 returning balance", [settle, supplierId]);
      if (allocInput) await applyPaymentAlloc(sql, id, supplierId, allocInput, amount, discountAmount);
      else if (purchaseId) {
        const p = await sql.query<Record<string, unknown>>("select * from purchases where id = $1", [purchaseId]);
        if (p[0]) {
          const next = billOutstanding(p[0].total_amount, asNum(p[0].paid_amount) + settle, p[0].debit_amount);
          await sql.query("update purchases set paid_amount=$1, balance=$2, status=$3 where id=$4", [
            next.paid, next.balance, next.status, purchaseId,
          ]);
        }
      }
      const sup = await sql.query<{ name: string }>("select name from suppliers where id = $1", [supplierId]);
      const snapshot = await saveVoucherBalances(sql, "payment", id, supplierId, asNum(balanceAfter[0].balance), purchaseId, settle, previousPosting, { amount, discount: discountAmount });
      const generatedDescription = !editId && !String(data.description || "").trim()
        ? await saveVoucherDefaultDescription(sql, "payment", printDesign, {
          id, no: paymentNo, party: asStr(supplier[0].name), partyId: supplierId, linkedId: purchaseId,
          amount, discount: discountAmount, date, method: payMethod, currency: settings.currency, chequeNo, chequeDate, snapshot,
        })
        : "";
      await postVendorPaymentJournal(sql, {
        id, paymentNo, paymentDate: date, amount, discountAmount, withheld: wht.lines,
        paymentMethod: payMethod,
        cashAccount,
        supplierName: sup[0]?.name, createdBy: staff.name,
        chequeNo, chequeDate,
      });
      await stampNewPdc(sql, "vendor_payments", id, payMethod);
      await writeAudit(sql, staff, {
        action: editId ? "UPDATE_VENDOR_PAYMENT" : "CREATE_VENDOR_PAYMENT",
        entityType: "VendorPayment", entityId: id, entityNo: paymentNo, amount,
      });
      return { id, paymentNo, ...(generatedDescription ? { description: generatedDescription } : {}) };
    }),
      editId ? { fingerprint: JSON.stringify(data) } : { replay: false },
    );
  });

export const supplierPurchases = createServerFn({ method: "GET", name: "purchases.supplierPurchases" })
  .middleware([authMiddleware])
  .validator((d: { supplierId: string; allocationIds?: string[] }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "purchases", "view");
    // Allocation forms need every outstanding document plus any settled links being edited.
    const linked = data.allocationIds;
    const rows = await sql.query<Record<string, unknown>>(
      `select id, purchase_no, supplier_inv_no, purchase_date, total_amount, balance, status, subtotal, discount, vat_amount, vat_kind, to_jsonb(p)->>'due_date' as due_date from purchases p
       where supplier_id = $1 and status <> 'CANCELLED' ${linked ? "and (balance > $3 or id = any($2::text[]))" : ""}
       order by purchase_date desc, id desc ${linked ? "" : "limit 50"}`,
      linked ? [data.supplierId, linked, moneyHalfUnit()] : [data.supplierId],
    );
    return rows.map((r) => ({
      id: asStr(r.id),
      purchaseNo: asStr(r.purchase_no),
      supplierInvNo: r.supplier_inv_no ? asStr(r.supplier_inv_no) : "",
      date: asStr(r.purchase_date).slice(0, 10), dueDate: asStr(r.due_date).slice(0, 10),
      total: asNum(r.total_amount), balance: asNum(r.balance), status: asStr(r.status),
      // a reverse-charge bill does not ask the vendor for the tax, so there is none in what is paid
      net: money(asNum(r.subtotal) - asNum(r.discount)), tax: asStr(r.vat_kind) === "REVERSE" ? 0 : asNum(r.vat_amount),
    }));
  });

export const getVendorPayment = createServerFn({ method: "GET", name: "purchases.getVendorPayment" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "vendorPayments", "view");
    const rows = await sql.query<Record<string, unknown>>(
      `select p.*, s.supplier_code, s.name as supplier_name, s.balance as supplier_balance, pu.supplier_inv_no
       from vendor_payments p join suppliers s on s.id = p.supplier_id
       left join purchases pu on pu.id = p.purchase_id where p.id = $1`,
      [data.id],
    );
    if (!rows[0]) throw new Error("Payment not found");
    const r = rows[0];
    const labels = await paymentBillLabels(sql, [r]);
    return {
      id: asStr(r.id),
      paymentNo: asStr(r.payment_no),
      paymentDate: asStr(r.payment_date).slice(0, 10),
      supplierId: asStr(r.supplier_id),
      supplierCode: asStr(r.supplier_code),
      supplierName: asStr(r.supplier_name),
      supplierBalance: asNum(r.supplier_balance),
      purchaseId: r.purchase_id ? asStr(r.purchase_id) : null,
      purchaseNo: r.purchase_no ? asStr(r.purchase_no) : null,
      supplierInvNo: (labels.get(asStr(r.id)) || []).join(", "),
      amount: asNum(r.amount),
      discountAmount: asNum(r.discount_amount),
      ...whtOfRow(r),
      paymentMethod: asStr(r.payment_method),
      cashAccount: r.cash_account ? asStr(r.cash_account) : "",
      notes: r.notes ? asStr(r.notes) : "",
      chequeNo: r.cheque_no ? asStr(r.cheque_no) : "",
      chequeDate: r.cheque_date ? asStr(r.cheque_date).slice(0, 10) : "",
      description: r.description ? asStr(r.description) : "",
      cohExportedAt: r.coh_exported_at ? String(r.coh_exported_at) : "",
      chequePrintedAt: r.cheque_printed_at ? String(r.cheque_printed_at) : "",
      allocations: await paymentAllocRows(sql, data.id),
    };
  });

export const deletePurchaseOrder = createServerFn({ method: "POST", name: "purchases.deletePurchaseOrder" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    await requireModule(sql, context.userId, "purchaseOrders", "delete");
    await withTx(sql, async () => {
      const existing = await sql.query<{ id: string; po_no: string }>("select id, po_no from purchase_orders where id = $1", [data.id]);
      if (!existing[0]) throw new Error("PO not found");
      await sql.query("delete from purchase_order_items where po_id = $1", [data.id]);
      await sql.query("delete from purchase_orders where id = $1", [data.id]);
    });
    return { ok: true };
  });

/** Fix 802: the work of deleting a vendor payment, shared by the Delete action and the petty cash "delete bill and payment" action. */
async function removeVendorPayment(sql: Awaited<ReturnType<typeof appSql>>, staff: Awaited<ReturnType<typeof requireModule>>, id: string) {
  const data = { id };
  const existing = await sql.query<Record<string, unknown>>("select * from vendor_payments where id = $1", [data.id]);
  if (!existing[0]) throw new Error("Payment not found");
  assertChequeNotFinished(existing[0]);
  const settle = money(asNum(existing[0].amount) + asNum(existing[0].discount_amount));
  await reverseJournalBySource(sql, "VendorPayment", data.id);
  await sql.query("update suppliers set balance = balance + $1 where id = $2", [settle, asStr(existing[0].supplier_id)]);
  const purchaseId = existing[0].purchase_id ? asStr(existing[0].purchase_id) : "";
  await reversePaymentAlloc(sql, data.id, purchaseId, settle);
  const [linked] = await sql.query<{entry_date:string}>("select entry_date from petty_cash_entries where payment_id=$1 for update", [data.id]);
  if (linked) {
    await checkPettyPeriod(sql, asDate(linked.entry_date).slice(0,7));
    await sql.query("update petty_cash_entries set payment_id=null,updated_at=now() where payment_id=$1",[data.id]);
  }
  await sql.query("delete from vendor_payments where id = $1", [data.id]);
  await writeAudit(sql, staff, { action: "DELETE_VENDOR_PAYMENT", entityType: "VendorPayment", entityId: data.id, entityNo: asStr(existing[0].payment_no), amount: settle });

}

export const deleteVendorPayment = createServerFn({ method: "POST", name: "purchases.deleteVendorPayment" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    const staff = await requireModule(sql, context.userId, "vendorPayments", "delete");
    await withTx(sql, async () => { await removeVendorPayment(sql, staff, data.id); });
    return { ok: true };
  });

/**
 * Fix 802: deletes the purchase bill of a petty cash expense together with its payment, in one step and with the Hi-Sec PIN.
 * The expense stays on the person's sheet and goes back to the monthly journal (deletePurchase does that). Needs the Petty cash tick
 * and the delete rights for purchase bills and vendor payments, like deleting them one by one.
 */
export const deletePettyBill = createServerFn({ method: "POST", name: "purchases.deletePettyBill" })
  .middleware([authMiddleware])
  .validator((d: { entryId: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const pin = String(data.hiSecPin || "");
    await requireHiSec(sql, context.userId, pin);
    const staff = await requireModule(sql, context.userId, "purchases", "delete");
    requireTick(staff, "pettyCash", "Petty cash permission required.");
    return withTx(sql, async () => {
      const [entry] = await sql.query<Record<string, unknown>>("select id, purchase_id, payment_id, post_id from petty_cash_entries where id = $1 for update", [String(data.entryId || "")]);
      if (!entry || !entry.purchase_id) throw new Error("This expense has no purchase bill.");
      if (entry.post_id) throw new Error("This expense is already posted to the accounts. Reverse the month journal first.");
      if (entry.payment_id) await removeVendorPayment(sql, staff, asStr(entry.payment_id));
      await removePurchase(sql, staff, asStr(entry.purchase_id));
      await writeAudit(sql, staff, { action: "PETTY_BILL_DELETED", entityType: "PettyCashEntry", entityId: asStr(entry.id), notes: "Purchase bill and its payment deleted together. The expense is back in the monthly journal." });
      return { ok: true };
    });
  });

export const listDebitNotes = createServerFn({ method: "GET", name: "purchases.listDebitNotes" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; sortBy?: string; sortDir?: string }) => ({ q: String(d?.q ?? ""), sortBy: String(d?.sortBy ?? ""), sortDir: d?.sortDir === "asc" ? "asc" as const : "desc" as const }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "debitNotes", "view");
    const q = data.q.trim();
    const order = sqlListOrder(data.sortBy, data.sortDir, {
      doc: { sql: "dn.debit_note_no", kind: "doc" },
      date: { sql: "dn.debit_date", kind: "date" },
      vendor: { sql: "s.name", kind: "text" },
      bill: { sql: "coalesce(p.supplier_inv_no, '')", kind: "text" },
      amount: { sql: "dn.amount", kind: "number" },
    }, "dn.debit_date desc nulls last, dn.id asc");
    const search = listSearchSql(q, {
      text: ["dn.debit_note_no", "p.supplier_inv_no", "to_jsonb(dn)->>'reason'"],
      dates: ["dn.debit_date"], amounts: ["dn.amount"], party: { kind: "supplier", id: "dn.supplier_id" },
    });
    const rows = await sql.query<Record<string, unknown>>(
      `select dn.*, s.supplier_code, s.name as supplier_name, p.supplier_inv_no${q ? `, ${partyFoundSql("s")}` : ""}
       from debit_notes dn join suppliers s on s.id = dn.supplier_id
       left join purchases p on p.id = dn.purchase_id
       ${search.clause ? `where ${search.clause}` : ""} order by ${order} limit 200`, search.params);
    return rows.map((r) => ({
      found: foundInRow(q, r, [["Reason", r.reason]]),
      id: asStr(r.id), debitNoteNo: asStr(r.debit_note_no), debitDate: asStr(r.debit_date).slice(0, 10),
      supplierId: asStr(r.supplier_id), supplierCode: asStr(r.supplier_code), supplierName: asStr(r.supplier_name),
      purchaseId: r.purchase_id ? asStr(r.purchase_id) : null,
      purchaseNo: r.purchase_no ? asStr(r.purchase_no) : null,
      supplierInvNo: r.purchase_id ? supplierBillLabel(r.supplier_inv_no) : "",
      amount: asNum(r.amount), vatAmount: asNum(r.vat_amount), reason: r.reason ? asStr(r.reason) : "",
    }));
  });

export const getDebitNote = createServerFn({ method: "GET", name: "purchases.getDebitNote" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "debitNotes", "view");
    const rows = await sql.query<Record<string, unknown>>(
      `select dn.*, s.supplier_code, s.name as supplier_name, p.supplier_inv_no
       from debit_notes dn join suppliers s on s.id = dn.supplier_id
       left join purchases p on p.id = dn.purchase_id where dn.id = $1`,
      [data.id],
    );
    if (!rows[0]) throw new Error("Debit note not found");
    const r = rows[0];
    return {
      id: asStr(r.id),
      debitNoteNo: asStr(r.debit_note_no),
      debitDate: asStr(r.debit_date).slice(0, 10),
      supplierId: asStr(r.supplier_id),
      supplierCode: asStr(r.supplier_code),
      supplierName: asStr(r.supplier_name),
      purchaseId: r.purchase_id ? asStr(r.purchase_id) : null,
      purchaseNo: r.purchase_no ? asStr(r.purchase_no) : null,
      supplierInvNo: r.purchase_id ? supplierBillLabel(r.supplier_inv_no) : "",
      amount: asNum(r.amount),
      vatAmount: asNum(r.vat_amount),
      reason: r.reason ? asStr(r.reason) : "",
      notes: r.notes ? asStr(r.notes) : "",
      chargeType: asStr(r.charge_type || "STOCK"),
      placeOfSupplyId: r.place_of_supply_id ? asStr(r.place_of_supply_id) : "",
      placeOfSupplyName: r.place_of_supply_name ? asStr(r.place_of_supply_name) : "",
    };
  });

export const saveDebitNote = createServerFn({ method: "POST", name: "purchases.saveDebitNote" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    assertDocumentsReleased("Saving a debit note");
    const editId = data.id ? String(data.id) : "";
    const staff = await requireModule(sql, context.userId, "debitNotes", editId ? "edit" : "add");
    const supplierId = String(data.supplierId || "");
    const amount = money(data.amount);
    if (!supplierId || amount <= 0) throw new Error("Vendor and amount required");
    const purchaseId = data.purchaseId ? String(data.purchaseId) : null;
    let linkedKind = "";
    let linkedCharge = "";
    if (purchaseId) {
      const linked = await sql.query<Record<string, unknown>>("select vat_kind, charge_type from purchases where id = $1", [purchaseId]).catch(() => []);
      linkedKind = String(linked[0]?.vat_kind || "");
      linkedCharge = String(linked[0]?.charge_type || "");
    }
    const serverVat = await resolveNoteVat(sql, {
      side: "purchase", editId, linkedId: purchaseId, amount, browserVat: data.vatAmount, returned: returnedLines(data.items),
      gst: usesComponentTax() ? { supplierId } : undefined,
    });
    const vatAmount = boundedNoteVat(amount, serverVat, linkedKind);
    const vatNotice = usesComponentTax() ? noteVatNotice(data.vatAmount, vatAmount, "debit note") : "";
    // UAE, Settings switch "Reverse-charge debit notes reverse the VAT pair" (Fix 102): the share of the bill's reverse-charge VAT this note takes back.
    // Fix 654 (General company): a return on a reverse-charge bill always takes back its share of the pair, without the UAE switch;
    // only the bill's recovered share comes off the input tax, the rest comes off the cost (the bill added it there).
    let rcVat = 0;
    let rcRecovered = 0;
    const generalRc = activeRegime() === "GEN";
    if (purchaseId && !usesComponentTax() && linkedKind.toUpperCase() === "REVERSE") {
      const sw = generalRc ? [{ rc_debit_pair: true }] : await sql.query<{ rc_debit_pair: boolean | null }>("select rc_debit_pair from settings where id = 'company'").catch(() => []);
      if (sw[0]?.rc_debit_pair === true) {
        const bill = (await sql.query<Record<string, unknown>>(
          "select subtotal, discount, vat_amount, coalesce((to_jsonb(p)->>'itc_blocked')::boolean, false) as blocked, (to_jsonb(p)->>'itc_recover_pct')::float8 as pct from purchases p where id = $1",
          [purchaseId],
        ).catch(() => []))[0];
        const base = money(asNum(bill?.subtotal) - asNum(bill?.discount));
        const billVat = money(asNum(bill?.vat_amount));
        const others = (await sql.query<{ n: number; r: number }>(
          "select coalesce(sum(rc_vat_amount), 0) as n, coalesce(sum(coalesce((to_jsonb(d)->>'rc_recovered_amount')::float8, rc_vat_amount)), 0) as r from debit_notes d where purchase_id = $1 and id <> $2",
          [purchaseId, editId || ""],
        ).catch(() => []))[0];
        if (base > 0 && billVat > 0) rcVat = Math.max(0, Math.min(money((amount * billVat) / base), money(billVat - asNum(others?.n))));
        rcRecovered = rcVat;
        if (generalRc && rcVat > 0) {
          const pct = bill?.blocked === true ? 0 : bill?.pct == null ? null : Number(bill.pct);
          rcRecovered = pct == null ? rcVat : rcReturnRecovered({ billTax: billVat, pct, before: asNum(others?.n), beforeRecovered: asNum(others?.r), share: rcVat });
        }
      }
    }
    // A debit note returns what the bill bought: stock, expense or asset follows the bill, not the request.
    const chargeType = asChargeType(linkedCharge || data.chargeType);
    const date = String(data.debitDate || localTodayISO());
    await assertYearOpen(sql, date, "a debit note", { table: "debit_notes", column: "debit_date", id: editId });
    return withDocSave(
      editId ? `debit-note:${editId}` : `debit-note-new:${supplierId}:${date}:${amount}:${vatAmount}:${purchaseId || ""}:${chargeType}`,
      () => withTx(sql, async () => {
      await guardFiledPeriod(sql, context.userId, staff, { dates: [date], saved: { table: "debit_notes", column: "debit_date", id: editId }, pin: (data as { filedPeriodPin?: unknown }).filedPeriodPin, what: "debit note" });
      let keptNoteJob = "";
      if (editId) {
        const old = await sql.query<Record<string, unknown>>("select * from debit_notes where id = $1", [editId]);
        if (!old[0]) throw new Error("Debit note not found");
        keptNoteJob = old[0].job_id ? asStr(old[0].job_id) : "";
        if (!data.debitNoteNo) data.debitNoteNo = asStr(old[0].debit_note_no);
        const noAccountingChange =
          sameDate(old[0].debit_date, date) &&
          sameText(old[0].supplier_id, supplierId) &&
          sameText(old[0].purchase_id, purchaseId) &&
          sameMoney(old[0].amount, amount) &&
          sameMoney(old[0].vat_amount, vatAmount) &&
          sameMoney(asNum(old[0].rc_vat_amount), rcVat) &&
          sameMoney(old[0].rc_recovered_amount == null ? rcVat : asNum(old[0].rc_recovered_amount), rcRecovered) &&
          sameText(old[0].charge_type, chargeType);
        if (noAccountingChange) {
          await sql.query(
            `update debit_notes set reason=$1, notes=$2 where id=$3`,
            [data.reason || null, data.notes || null, editId],
          );
          if ("placeOfSupplyId" in data) await stampPlace(sql, "debit_notes", editId, String(data.placeOfSupplyId || ""));
          return { id: editId, debitNoteNo: asStr(old[0].debit_note_no) };
        }
        await reverseJournalBySource(sql, "DebitNote", editId);
        await reverseStockRef(sql, asStr(old[0].debit_note_no), "Debit note", editId);
        await sql.query("update suppliers set balance = balance + $1 where id = $2", [asNum(old[0].amount), asStr(old[0].supplier_id)]);
        if (old[0].purchase_id) {
          const bill = await sql.query<Record<string, unknown>>("select * from purchases where id = $1", [asStr(old[0].purchase_id)]);
          if (bill[0]) {
            const deb = money(Math.max(0, asNum(bill[0].debit_amount) - asNum(old[0].amount)));
            const paid = asNum(bill[0].paid_amount);
            const total = asNum(bill[0].total_amount);
            const bal = money(total - paid - deb);
            await sql.query("update purchases set debit_amount=$1, balance=$2, status=$3 where id=$4", [
              deb, bal, docStatus(total, paid, deb), asStr(old[0].purchase_id),
            ]);
          }
        }
        await sql.query("delete from debit_notes where id = $1", [editId]);
      }
      if (purchaseId) {
        const doc = await sql.query<Record<string, unknown>>("select purchase_no, supplier_inv_no, supplier_id, total_amount from purchases where id = $1", [purchaseId]);
        const noted = await sql.query<Record<string, unknown>>("select coalesce(sum(amount), 0) as n from debit_notes where purchase_id = $1", [purchaseId]);
        if (doc[0]) {
          const problem = noteLinkProblem({
            kind: "debit", noteParty: supplierId, docParty: asStr(doc[0].supplier_id), docNo: asStr(doc[0].purchase_no || doc[0].supplier_inv_no),
            docTotal: asNum(doc[0].total_amount), alreadyNoted: asNum(noted[0]?.n), amount,
          });
          if (problem) throw new Error(problem);
        }
      }
      const id = editId || nid();
      let debitNoteNo = String(data.debitNoteNo || "");
      if (editId) {
        await sql.query(
          `insert into debit_notes (id, debit_note_no, debit_date, supplier_id, purchase_id, amount, vat_amount, reason, notes, charge_type)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [id, debitNoteNo, date, supplierId, purchaseId, amount, vatAmount, data.reason || null, data.notes || null, chargeType],
        );
        if (!editId) await recordCreator(sql, "debit-note", id, staff);
      } else {
        const assigned = await insertRetryingDocNo(
          sql,
          {
            nextField: "next_debit_note_no",
            prefixField: "debit_note_prefix",
            defaultPrefix: "DN/",
            preferredNo: debitNoteNo,
            label: "Debit note",
            docDate: date,
          },
          async (docNo) => {
            debitNoteNo = docNo;
            await sql.query(
              `insert into debit_notes (id, debit_note_no, debit_date, supplier_id, purchase_id, amount, vat_amount, reason, notes, charge_type)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
              [id, docNo, date, supplierId, purchaseId, amount, vatAmount, data.reason || null, data.notes || null, chargeType],
            );
            if (!editId) await recordCreator(sql, "debit-note", id, staff);
          },
        );
        debitNoteNo = assigned.no;
      }
      if ("placeOfSupplyId" in data) await stampPlace(sql, "debit_notes", id, String(data.placeOfSupplyId || ""));
      await sql.query("update suppliers set balance = balance - $1 where id = $2", [amount, supplierId]);
      let roundShare = 0;
      let roundCode = "";
      if (purchaseId) {
        await ensureRoundOffAccount(sql, false);
        const billRound = await sql.query<Record<string, unknown>>(
          "select total_amount, round_off_amount, round_off_account_code from purchases where id = $1",
          [purchaseId],
        );
        const used = await sql.query<Record<string, unknown>>(
          "select coalesce(sum(amount), 0) as amount, coalesce(sum(round_off_amount), 0) as round from debit_notes where purchase_id = $1",
          [purchaseId],
        );
        roundShare = shareForReturn(
          asNum(billRound[0]?.round_off_amount),
          asNum(billRound[0]?.total_amount),
          amount,
          money(asNum(used[0]?.amount) - amount),
          asNum(used[0]?.round),
        );
        await sql.query("update debit_notes set round_off_amount = $1 where id = $2", [roundShare, id]);
        roundCode = asStr(billRound[0]?.round_off_account_code || "");
      }
      const returnNet = money(amount - vatAmount - roundShare);
      let stockValue: number | undefined;
      // India GST: a note on a bill whose input credit was blocked returns the GST with the cost, not through Input GST.
      const billBlocked = (usesComponentTax() || activeRegime() === "GEN") && purchaseId
        ? ((await sql.query<{ itc_blocked: boolean | null }>("select itc_blocked from purchases where id = $1", [purchaseId]))[0]?.itc_blocked === true)
        : false;
      if (purchaseId) {
        const bill = await sql.query<Record<string, unknown>>("select * from purchases where id = $1", [purchaseId]);
        if (bill[0]) {
          const deb = money(asNum(bill[0].debit_amount) + amount);
          const paid = asNum(bill[0].paid_amount);
          const total = asNum(bill[0].total_amount);
          const bal = money(total - paid - deb);
          await sql.query("update purchases set debit_amount=$1, balance=$2, status=$3 where id=$4", [
            deb, bal, docStatus(total, paid, deb), purchaseId,
          ]);
        }
        if (chargeType === "STOCK") {
          // Fix 350: only the returned items leave stock (quantities from the note, not the last bill line). A note with no returned
          // items is a price correction: no stock moves and the whole value goes to Purchase Returns, so the inventory ledger stays
          // equal to the stock valuation.
          const returned = returnedLines(data.items);
          stockValue = returned.length
            ? await returnToVendor(sql, purchaseId, returnNet, debitNoteNo, date, id, returned.map((r) => ({ itemId: r.itemId, quantity: r.quantity })))
            : 0;
          if (!Number.isFinite(stockValue)) throw new Error("The stock value of this return could not be worked out. Nothing was saved.");
        }
      }
      const sup = await sql.query<{ name: string }>("select name from suppliers where id = $1", [supplierId]);
      const access = await jobAccess(sql);
      const fallbackJob = purchaseId ? "" : (access.active ? String(data.jobId || "") : keptNoteJob);
      // Fix 645: a note on a bill whose input tax was only partly recovered gives back that share as input tax, the rest with the cost
      const billPct = activeRegime() === "GEN" && purchaseId && !billBlocked
        ? await sql.query<{ p: number | null }>("select (to_jsonb(p)->>'itc_recover_pct')::float8 as p from purchases p where id = $1", [purchaseId]).then((r) => (r[0]?.p == null ? null : Number(r[0].p)))
        : null;
      const notePosted = billBlocked ? 0 : billPct != null ? money((vatAmount * billPct) / 100) : vatAmount;
      const split = await debitJobSplit(sql, purchaseId, money(returnNet + vatAmount - notePosted), fallbackJob);
      const notePlan = await noteTaxPlan(sql, { side: "purchase", linkedId: purchaseId, amount, net: returnNet, returned: returnedLines(data.items), vat: vatAmount, supplierId });
      await postDebitNoteJournal(sql, {
        id, debitNoteNo, debitDate: date, amount, vatAmount: notePosted, supplierName: sup[0]?.name, createdBy: staff.name, chargeType,
        jobId: split.jobId,
        jobShares: split.shares,
        roundOffAmount: roundShare,
        roundOffAccountCode: roundCode || null,
        taxSplit: billBlocked || billPct != null ? undefined : notePlan?.components,
        rcVatAmount: rcVat,
        rcRecoveredAmount: rcRecovered,
        stockValue,
        taxLink: purchaseId ? {
          sourceType: "Purchase", sourceId: purchaseId, noteTable: "debit_notes", noteFk: "purchase_id", noteId: id,
          extras: billBlocked ? undefined : await noteExtraShare(sql, { side: "purchase", linkedId: purchaseId, vat: vatAmount, returned: returnedLines(data.items), pct: billPct }), // Fix 956
        } : null,
      });
      await stampNoteExtras(sql, "purchase", id, billBlocked || billPct != null ? null : purchaseId);
      if (rcVat > 0) await sql.query("update debit_notes set rc_vat_amount = $1 where id = $2", [rcVat, id]);
      if (rcVat > 0 && generalRc) {
        await sql.query("alter table debit_notes add column if not exists rc_recovered_amount double precision").catch(() => undefined);
        await sql.query("update debit_notes set rc_recovered_amount = $1 where id = $2", [rcRecovered, id]);
      }
      await saveNoteTax(sql, "debit_note", id, notePlan?.legacy ? notePlan.components : notePlan?.rows, returnNet, "", !billBlocked);
      try {
        await sql.query("update debit_notes set job_id = $1 where id = $2", [split.jobId || null, id]);
      } catch (err) {
        if (!isMissingJobColumnError(err)) throw err;
        if (split.jobId) {
          await sql.query("alter table debit_notes add column if not exists job_id text");
          await sql.query("update debit_notes set job_id = $1 where id = $2", [split.jobId, id]);
        }
      }
      await writeAudit(sql, staff, {
        action: editId ? "UPDATE_DEBIT_NOTE" : "CREATE_DEBIT_NOTE",
        entityType: "DebitNote", entityId: id, entityNo: debitNoteNo, amount,
      });
      return { id, debitNoteNo, ...(vatNotice ? { vatNotice } : {}) };
    }),
      editId ? { fingerprint: JSON.stringify(data) } : { replay: false },
    );
  });

export const deleteDebitNote = createServerFn({ method: "POST", name: "purchases.deleteDebitNote" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireHiSec(sql, context.userId, String((data as { hiSecPin?: string; password?: string }).hiSecPin || (data as { password?: string }).password || ""));
    const staff = await requireModule(sql, context.userId, "debitNotes", "delete");
    await withTx(sql, async () => {
      const existing = await sql.query<Record<string, unknown>>("select * from debit_notes where id = $1", [data.id]);
      if (!existing[0]) throw new Error("Debit note not found");
      const amount = asNum(existing[0].amount);
      await reverseJournalBySource(sql, "DebitNote", data.id);
      await reverseStockRef(sql, asStr(existing[0].debit_note_no), "Debit note", data.id);
      await sql.query("update suppliers set balance = balance + $1 where id = $2", [amount, asStr(existing[0].supplier_id)]);
      const purchaseId = existing[0].purchase_id ? asStr(existing[0].purchase_id) : "";
      if (purchaseId) {
        const bill = await sql.query<Record<string, unknown>>("select * from purchases where id = $1", [purchaseId]);
        if (bill[0]) {
          const deb = money(Math.max(0, asNum(bill[0].debit_amount) - amount));
          const paid = asNum(bill[0].paid_amount);
          const total = asNum(bill[0].total_amount);
          const bal = money(total - paid - deb);
          await sql.query("update purchases set debit_amount=$1, balance=$2, status=$3 where id=$4", [
            deb, bal, docStatus(total, paid, deb), purchaseId,
          ]);
        }
      }
      await sql.query("delete from debit_notes where id = $1", [data.id]);
      await deleteNoteTax(sql, "debit_note", data.id);
      await writeAudit(sql, staff, { action: "DELETE_DEBIT_NOTE", entityType: "DebitNote", entityId: data.id, entityNo: asStr(existing[0].debit_note_no), amount });
    });
    return { ok: true };
  });

export async function loadPurchasePrint(
  sql: Awaited<ReturnType<typeof appSql>>,
  userId: string,
  kind: string,
  id: string,
  settings: Awaited<ReturnType<typeof getSettings>>,
) {
  if (kind === "purchase-order") {
    await requireModule(sql, userId, "purchaseOrders", "view");
    const rows = await sql.query<Record<string, unknown>>(
      `select p.*, s.supplier_code, s.name as supplier_name, s.phone, to_jsonb(s)->>'phone2' as phone2, to_jsonb(s)->>'mobile' as mobile, s.trn, s.address, to_jsonb(s)->>'city' as party_city
       from purchase_orders p join suppliers s on s.id = p.supplier_id where p.id = $1`,
      [id],
    );
    if (!rows[0]) throw new Error("PO not found");
    const items = await sql.query<Record<string, unknown>>(
      `select * from purchase_order_items where po_id = $1 order by sort_order`,
      [id],
    );
    const r = rows[0];
    return {
      kind: "purchase-order" as const,
      settings,
      doc: {
        poNo: asStr(r.po_no),
        poDate: asStr(r.po_date).slice(0, 10),
        supplierName: asStr(r.supplier_name),
        supplierCode: asStr(r.supplier_code),
        supplierPhone: partyPhones(r),
        supplierTrn: r.trn ? asStr(r.trn) : "",
        supplierAddress: partyAddress(r.address, r.party_city),
        subtotal: asNum(r.subtotal),
        discount: asNum(r.discount),
        vatAmount: asNum(r.vat_amount),
        totalAmount: asNum(r.total_amount),
        notes: r.notes ? asStr(r.notes) : "",
        items: items.map((it) => ({
          description: asStr(it.description),
          extraDesc: it.extra_desc ? asStr(it.extra_desc) : "",
          quantity: asNum(it.quantity),
          unitPrice: asNum(it.unit_price),
          amount: asNum(it.amount),
          vatAmount: asNum(it.vat_amount),
        })),
      },
    };
  }
  if (kind === "debit-note") {
    await requireModule(sql, userId, "debitNotes", "view");
    const rows = await sql.query<Record<string, unknown>>(
      `select dn.*, s.supplier_code, s.name as supplier_name, s.phone, to_jsonb(s)->>'phone2' as phone2, to_jsonb(s)->>'mobile' as mobile, s.trn, s.address, to_jsonb(s)->>'city' as party_city, p.supplier_inv_no
       from debit_notes dn join suppliers s on s.id = dn.supplier_id
       left join purchases p on p.id = dn.purchase_id where dn.id = $1`,
      [id],
    );
    if (!rows[0]) throw new Error("Debit note not found");
    const r = rows[0];
    return {
      kind: "debit-note" as const,
      settings,
      doc: {
        debitNoteNo: asStr(r.debit_note_no),
        debitDate: asStr(r.debit_date).slice(0, 10),
        supplierName: asStr(r.supplier_name),
        supplierCode: asStr(r.supplier_code),
        supplierPhone: partyPhones(r),
        supplierTrn: r.trn ? asStr(r.trn) : "",
        supplierAddress: partyAddress(r.address, r.party_city),
        supplierInvNo: r.purchase_id ? supplierBillLabel(r.supplier_inv_no) : "",
        amount: asNum(r.amount),
        vatAmount: asNum(r.vat_amount),
        roundOffAmount: asNum(r.round_off_amount),
        reason: r.reason ? asStr(r.reason) : "",
        notes: r.notes ? asStr(r.notes) : "",
      },
    };
  }
  if (kind === "purchase") {
    await requireModule(sql, userId, "purchases", "view");
    const rows = await sql.query<Record<string, unknown>>(
      `select p.*, s.supplier_code, s.name as supplier_name, s.phone, to_jsonb(s)->>'phone2' as phone2, to_jsonb(s)->>'mobile' as mobile, s.trn, s.address, to_jsonb(s)->>'city' as party_city
       from purchases p join suppliers s on s.id = p.supplier_id where p.id = $1`,
      [id],
    );
    if (!rows[0]) throw new Error("Purchase not found");
    const items = await sql.query<Record<string, unknown>>(
      "select * from purchase_items where purchase_id = $1 order by sort_order",
      [id],
    );
    const r = rows[0];
    return {
      kind: "purchase" as const,
      settings,
      doc: {
        invoiceNo: supplierBillLabel(r.supplier_inv_no),
        invoiceDate: asStr(r.purchase_date).slice(0, 10),
        customerName: asStr(r.supplier_name),
        customerCode: asStr(r.supplier_code),
        customerPhone: partyPhones(r, ", "),
        customerTrn: r.trn ? asStr(r.trn) : "",
        customerAddress: partyAddress(r.address, r.party_city),
        subtotal: asNum(r.subtotal),
        discount: asNum(r.discount),
        vatAmount: asNum(r.vat_amount),
        totalAmount: asNum(r.total_amount),
        roundOffAmount: asNum(r.round_off_amount),
        totalBeforeRoundOff: r.total_before_round_off == null || r.total_before_round_off === "" ? null : asNum(r.total_before_round_off),
        notes: r.notes ? asStr(r.notes) : "",
        items: items.map((it) => ({
          description: asStr(it.description),
          extraDesc: it.extra_desc ? asStr(it.extra_desc) : "",
          quantity: asNum(it.quantity),
          unitPrice: asNum(it.unit_price),
          amount: asNum(it.amount),
          vatAmount: asNum(it.vat_amount),
        })),
      },
    };
  }
  await requireModule(sql, userId, "vendorPayments", "view");
  const rows = await sql.query<Record<string, unknown>>(
    `select p.*, s.supplier_code, s.name as supplier_name, s.phone, to_jsonb(s)->>'phone2' as phone2, to_jsonb(s)->>'mobile' as mobile, s.trn, s.address, to_jsonb(s)->>'city' as party_city, pu.supplier_inv_no
     from vendor_payments p join suppliers s on s.id = p.supplier_id
     left join purchases pu on pu.id = p.purchase_id where p.id = $1`,
    [id],
  );
  if (!rows[0]) throw new Error("Payment not found");
  const r = rows[0];
  const labels = await paymentBillLabels(sql, [r]);
  return {
    kind: "payment" as const,
    settings,
    doc: {
      paymentNo: asStr(r.payment_no),
      paymentDate: asStr(r.payment_date).slice(0, 10),
      supplierName: asStr(r.supplier_name),
      supplierCode: asStr(r.supplier_code),
      supplierPhone: partyPhones(r),
      supplierTrn: r.trn ? asStr(r.trn) : "",
      supplierAddress: partyAddress(r.address, r.party_city),
      billLabels: labels.get(asStr(r.id)) || [],
      allocations: await voucherPrintAllocations(sql, "payment", r),
      ...voucherPartyBalances("payment", r),
      description: await voucherPrintDescription(sql, "payment", parseDocLayouts(settings.invoice_doc_layouts).vouchers?.payment, r, {
        saved: r.description ? asStr(r.description) : "", no: asStr(r.payment_no), party: asStr(r.supplier_name), date: asStr(r.payment_date).slice(0, 10),
        method: asStr(r.payment_method), currency: settings.currency,
        chequeNo: r.cheque_no ? asStr(r.cheque_no) : "", chequeDate: r.cheque_date ? asStr(r.cheque_date).slice(0, 10) : "",
      }),
      amount: asNum(r.amount),
      discountAmount: asNum(r.discount_amount),
      withheld: whtOfRow(r).withheld,
      paymentMethod: asStr(r.payment_method),
      cashAccount: r.cash_account ? asStr(r.cash_account) : "",
      chequeNo: r.cheque_no ? asStr(r.cheque_no) : "",
      chequeDate: r.cheque_date ? asStr(r.cheque_date).slice(0, 10) : "",
      notes: r.notes ? asStr(r.notes) : "",
      preparedBy: r.created_by ? asStr(r.created_by) : "",
      preparedAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at ? String(r.created_at) : "",
    },
  };
}

