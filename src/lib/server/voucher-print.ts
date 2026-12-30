import type { appSql } from "@/lib/app-db";
import { asDate, asNum, asStr } from "@/lib/app-db";
import { appendChequeToDescription } from "@/lib/cheque-desc";
import { voucherDefaultDescription, type VoucherDesign } from "@/lib/voucher-design";
import { money, moneyDecimals } from "@/lib/money";
import { supplierBillLabel } from "@/lib/supplier-bill";
import type { VoucherAllocation } from "@/lib/invoice-theme";

/** Read saved links only. Printing never allocates funds or changes document balances. */
export async function voucherPrintAllocations(
  sql: Awaited<ReturnType<typeof appSql>>,
  kind: "receipt" | "payment",
  row: Record<string, unknown>,
  identifiedOnly = false,
): Promise<VoucherAllocation[]> {
  const receipt = kind === "receipt";
  const rows = await sql.query<Record<string, unknown>>(
    receipt
      ? `select a.invoice_id as document_id, a.amount as allocated, i.invoice_no as document_no,
           i.invoice_date as document_date, i.total_amount as document_total, i.balance as document_balance, i.status as document_status
         from receipt_allocations a left join invoices i on i.id=a.invoice_id and i.customer_id=$2
         where a.receipt_id=$1 order by i.invoice_date, i.invoice_no, a.id`
      : `select a.purchase_id as document_id, a.amount as allocated, p.supplier_inv_no as document_no,
           p.purchase_date as document_date, p.total_amount as document_total, p.balance as document_balance, p.status as document_status
         from vendor_payment_allocations a left join purchases p on p.id=a.purchase_id and p.supplier_id=$2
         where a.payment_id=$1 order by p.purchase_date, p.supplier_inv_no, a.id`,
    [asStr(row.id), asStr(receipt ? row.customer_id : row.supplier_id)],
  );
  if (!rows.length) {
    const legacyId = receipt ? row.invoice_id : row.purchase_id;
    if (legacyId) {
      const docs = await sql.query<Record<string, unknown>>(
        receipt
          ? "select id as document_id, invoice_no as document_no, invoice_date as document_date, total_amount as document_total, balance as document_balance, status as document_status from invoices where id=$1 and customer_id=$2"
          : "select id as document_id, supplier_inv_no as document_no, purchase_date as document_date, total_amount as document_total, balance as document_balance, status as document_status from purchases where id=$1 and supplier_id=$2",
        [asStr(legacyId), asStr(receipt ? row.customer_id : row.supplier_id)],
      );
      rows.push({
        ...docs[0],
        document_id: legacyId,
        allocated: money(asNum(row.amount) + asNum(row.discount_amount)),
      });
    }
  }
  const snapshot = readVoucherBalances(row.print_balances);
  return rows.filter((r) => !identifiedOnly || String(r.document_no ?? "").trim()).map((r) => {
    const remainingBalance = savedBalance(snapshot, r);
    return {
      documentId: asStr(r.document_id),
      documentNo: r.document_no
        ? receipt
          ? asStr(r.document_no)
          : supplierBillLabel(r.document_no)
        : receipt
          ? "Linked invoice unavailable"
          : "Supplier invoice number unavailable",
      date: r.document_date ? asDate(r.document_date) : "",
      total: r.document_total == null ? null : asNum(r.document_total),
      allocated: asNum(r.allocated),
      remainingBalance,
      currentBalance: remainingBalance == null ? currentDocumentBalance(r) : undefined,
    };
  });
}

/** A document's balance saved at posting, while the same amount is still allocated to it. */
function savedBalance(snapshot: VoucherBalances | undefined, r: Record<string, unknown>) {
  const saved = r.document_date ? snapshot?.documents?.[asStr(r.document_id)] : undefined;
  return saved && Number.isFinite(saved.balance) && money(saved.allocated) === money(asNum(r.allocated)) ? saved.balance : undefined;
}

/** A same-party document's current balance is a print-only fallback, kept separate from the posting snapshot. */
function currentDocumentBalance(row: Record<string, unknown>) {
  if (["CANCELLED", "VOID", "REVERSED", "DRAFT"].includes(asStr(row.document_status).toUpperCase())) return undefined;
  const raw = row.document_balance;
  if (typeof raw !== "number" && !(typeof raw === "string" && raw.trim())) return undefined;
  const balance = Number(raw);
  return Number.isFinite(balance) ? balance : undefined;
}

type VoucherBalances = {
  party: number;
  partyBefore?: number;
  documents?: Record<string, { allocated: number; balance: number }>;
};

export function readVoucherBalances(value: unknown): VoucherBalances | undefined {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!value || typeof value !== "object" || !("party" in value) || typeof value.party !== "number") return undefined;
  return value as VoucherBalances;
}

/**
 * Fix 677: the party balance before and after posting that a voucher prints. The saved snapshot first; a receipt posted before
 * the snapshot existed uses its saved prev_balance (the customer balance read just before posting, the same moment the snapshot
 * takes): after = before - (amount + discount), the same sign as the snapshot. PDC receipts saved prev_balance without moving the
 * customer balance, and payments never saved one, so they have no figure (the print shows n/a).
 */
export function voucherPartyBalances(kind: "receipt" | "payment", row: Record<string, unknown>): { partyBefore?: number; partyBalance?: number } {
  const snapshot = readVoucherBalances(row.print_balances);
  if (snapshot) return { partyBalance: snapshot.party, partyBefore: snapshot.partyBefore };
  const pdc = asStr(row.payment_method).toUpperCase() === "PDC" || Boolean(asStr(row.pdc_status));
  if (kind !== "receipt" || pdc || row.prev_balance == null || row.prev_balance === "") return {};
  const before = money(asNum(row.prev_balance));
  return { partyBefore: before, partyBalance: money(before - asNum(row.amount) - asNum(row.discount_amount)) };
}

/** The voucher before an edit: kept when the edit does not change what the balances depend on. */
export type PreviousVoucherPosting = { snapshot: unknown; partyId: string; amount: number; discount: number };

function sameDocuments(a: VoucherBalances["documents"], b: Record<string, { allocated: number; balance: number }>) {
  const left = Object.entries(a || {});
  const right = Object.entries(b);
  if (left.length !== right.length) return false;
  return left.every(([id, doc]) => b[id] != null && money(b[id].allocated) === money(doc.allocated));
}

async function allocatedDocuments(sql: Awaited<ReturnType<typeof appSql>>, kind: "receipt" | "payment", id: string, partyId: string, linkedId: string | null, settlement: number) {
  const receipt = kind === "receipt";
  return sql.query<{ id: string; balance: number; allocated: number }>(
    receipt
      ? `select i.id, i.balance, a.amount as allocated from receipt_allocations a
           join invoices i on i.id=a.invoice_id and i.customer_id=$2 where a.receipt_id=$1
         union all select i.id, i.balance, $4 as allocated from invoices i where i.id=$3 and i.customer_id=$2
           and not exists (select 1 from receipt_allocations where receipt_id=$1)`
      : `select p.id, p.balance, a.amount as allocated from vendor_payment_allocations a
           join purchases p on p.id=a.purchase_id and p.supplier_id=$2 where a.payment_id=$1
         union all select p.id, p.balance, $4 as allocated from purchases p where p.id=$3 and p.supplier_id=$2
           and not exists (select 1 from vendor_payment_allocations where payment_id=$1)`,
    [id, partyId, linkedId, settlement],
  );
}

/**
 * Save balances from the posting transaction so later receipts, payments and bills do not change a reprint.
 * Fix 677: an edit keeps the original snapshot when the party, amount, discount and allocations are unchanged.
 */
export async function saveVoucherBalances(
  sql: Awaited<ReturnType<typeof appSql>>,
  kind: "receipt" | "payment",
  id: string,
  partyId: string,
  balance: number,
  linkedId: string | null,
  settlement: number,
  previous?: PreviousVoucherPosting,
  current?: { amount: number; discount: number },
) {
  const receipt = kind === "receipt";
  const rows = await allocatedDocuments(sql, kind, id, partyId, linkedId, settlement);
  const documents = Object.fromEntries(rows.map((row) => [row.id, { allocated: asNum(row.allocated), balance: asNum(row.balance) }]));
  const kept = previous ? readVoucherBalances(previous.snapshot) : undefined;
  const unchanged = Boolean(
    kept && previous && current &&
    previous.partyId === partyId &&
    money(previous.amount) === money(current.amount) &&
    money(previous.discount) === money(current.discount) &&
    sameDocuments(kept.documents, documents),
  );
  const snapshot: VoucherBalances = unchanged && kept
    ? kept
    : { party: balance, partyBefore: money(balance + settlement), documents };
  await sql.query(receipt ? "update receipts set print_balances=$1 where id=$2" : "update vendor_payments set print_balances=$1 where id=$2", [JSON.stringify(snapshot), id]);
  return snapshot;
}

/**
 * Fix 677: a voucher linked to invoices or bills after posting. The party balance did not move, so it stays. A link kept from
 * before (same document, same amount) keeps its balance at posting; a new or changed link records the document balance just after
 * this link. A voucher without a snapshot stays without one.
 */
export async function relinkVoucherBalances(sql: Awaited<ReturnType<typeof appSql>>, kind: "receipt" | "payment", id: string, partyId: string) {
  const receipt = kind === "receipt";
  const saved = await sql.query<{ print_balances: unknown }>(receipt ? "select print_balances from receipts where id=$1" : "select print_balances from vendor_payments where id=$1", [id]);
  const snapshot = readVoucherBalances(saved[0]?.print_balances);
  if (!snapshot) return;
  const rows = await allocatedDocuments(sql, kind, id, partyId, null, 0);
  const documents: Record<string, { allocated: number; balance: number }> = {};
  for (const row of rows) {
    const before = snapshot.documents?.[row.id];
    documents[row.id] = before && money(before.allocated) === money(asNum(row.allocated)) ? before : { allocated: asNum(row.allocated), balance: asNum(row.balance) };
  }
  await sql.query(receipt ? "update receipts set print_balances=$1 where id=$2" : "update vendor_payments set print_balances=$1 where id=$2", [JSON.stringify({ ...snapshot, documents }), id]);
}

/** Apply the template after the posting transaction has saved the real allocation and balance figures. */
export async function saveVoucherDefaultDescription(
  sql: Awaited<ReturnType<typeof appSql>>,
  kind: "receipt" | "payment",
  design: VoucherDesign | undefined,
  input: {
    id: string; no: string; party: string; partyId: string; linkedId: string | null;
    amount: number; discount: number; date: string; method: string; currency?: string;
    chequeNo: string; chequeDate: string; snapshot: VoucherBalances;
  },
) {
  const receipt = kind === "receipt";
  // Fix 715: with "Use default description" off in the voucher design, a blank new voucher still gets the plain wording the screens used.
  let text = `${receipt ? "Receipt" : "Payment"} ${input.no} — ${input.party}`.replace(/\s+/g, " ").trim();
  if (design?.useDefaultDescription) {
    const allocations = await voucherPrintAllocations(sql, kind, {
      id: input.id,
      [receipt ? "customer_id" : "supplier_id"]: input.partyId,
      [receipt ? "invoice_id" : "purchase_id"]: input.linkedId,
      amount: input.amount,
      discount_amount: input.discount,
      print_balances: input.snapshot,
    }, true);
    text = voucherDefaultDescription(design, input.party, input.no, input.method, {
      kind, allocations, date: input.date, amount: input.amount,
      currency: input.currency, decimals: moneyDecimals(), partyBalance: input.snapshot.party,
    });
  }
  if (!text) return "";
  const [first, ...rest] = text.split("\n");
  const description = [appendChequeToDescription(first, input.chequeNo, input.chequeDate), ...rest].join("\n");
  await sql.query(receipt ? "update receipts set description=$1 where id=$2" : "update vendor_payments set description=$1 where id=$2", [description, input.id]);
  return description;
}

/**
 * Fix 695: the description a voucher prints. A description saved with the voucher always wins. A voucher with none (posted before
 * "Use default description" was switched on, or while its template was empty) prints the design's template, built from the saved
 * allocations and posting balances, so Print, Save PDF, WhatsApp PDF and the Invoice Design preview all show the same wording.
 * Nothing is written: a reprint never changes the saved voucher.
 */
export async function voucherPrintDescription(
  sql: Awaited<ReturnType<typeof appSql>>,
  kind: "receipt" | "payment",
  design: VoucherDesign | undefined,
  row: Record<string, unknown>,
  input: { saved: string; no: string; party: string; date: string; method: string; currency?: string; chequeNo: string; chequeDate: string },
) {
  if (input.saved.trim() || !design?.useDefaultDescription) return input.saved;
  const allocations = await voucherPrintAllocations(sql, kind, row, true);
  const text = voucherDefaultDescription(design, input.party, input.no, input.method, {
    kind, allocations, date: input.date, amount: asNum(row.amount), currency: input.currency, decimals: moneyDecimals(),
    partyBalance: voucherPartyBalances(kind, row).partyBalance,
  });
  if (!text) return "";
  const [first, ...rest] = text.split("\n");
  return [appendChequeToDescription(first, input.chequeNo, input.chequeDate), ...rest].join("\n");
}
