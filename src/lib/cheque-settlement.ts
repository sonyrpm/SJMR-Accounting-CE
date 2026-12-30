/**
 * Fix 221: a NEW sales invoice or purchase bill paid by cheque (PDC) is saved as a credit document and the program also makes
 * the real Receipt (sales) or Payment voucher (purchase) by cheque, linked to it, in the same save. So the cheque has its
 * cheque number, date and voucher number, sits in the PDC register and can be cleared or bounced there, exactly like a
 * receipt or payment typed by hand. This file holds the checks and the voucher request, nothing touches the books here.
 */
import { isChequeMethod, requireChequeDetails } from "@/lib/cheque-desc";

export type ChequeSide = "sales" | "purchase";

export type ChequeSettlement = {
  chequeNo: string;
  chequeDate: string;
  /** The PDC holding account chosen on the form (P.D.C Receivable for sales, P.D.C Payable for purchases). */
  account: string;
  bankName: string;
  /** Voucher number typed by hand, only used when the company types receipt / payment numbers by hand. */
  voucherNo: string;
};

/** True for a document that asks to be paid by cheque. Only a new document is converted; a saved one keeps its own way. */
export function wantsChequeSettlement(method: unknown, isNew: boolean): boolean {
  return isNew && isChequeMethod(String(method || ""));
}

/** What the form must send for a cheque, or the plain sentence that says what is missing. */
export function chequeSettlementInput(side: ChequeSide, data: Record<string, unknown>): ChequeSettlement | { error: string } {
  const chequeNo = String(data.chequeNo || "").trim();
  const chequeDate = String(data.chequeDate || "").trim();
  const missing = requireChequeDetails("PDC", chequeNo, chequeDate);
  if (missing) return { error: missing };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(chequeDate)) return { error: "Enter a valid Cheque Date." };
  const account = String(data.cashAccount || "").trim();
  if (!account) {
    return { error: side === "sales" ? "Choose the PDC account (P.D.C Receivable)." : "Choose the PDC account (P.D.C Payable)." };
  }
  return {
    chequeNo,
    chequeDate,
    account,
    bankName: String(data.bankName || "").trim(),
    voucherNo: String(data.voucherNo ?? (side === "sales" ? data.receiptNo : data.paymentNo) ?? "").trim(),
  };
}

/** The request handed to saveReceipt / saveVendorPayment: the whole document total, linked to the document. */
export function chequeVoucherRequest(
  side: ChequeSide,
  p: { partyId: string; documentId: string; documentNo: string; date: string; total: number; cheque: ChequeSettlement },
): Record<string, unknown> {
  const common = {
    amount: p.total,
    discountAmount: 0,
    paymentMethod: "PDC",
    cashAccount: p.cheque.account,
    chequeNo: p.cheque.chequeNo,
    chequeDate: p.cheque.chequeDate,
    bankName: p.cheque.bankName || undefined,
    notes: "",
  };
  return side === "sales"
    ? { ...common, customerId: p.partyId, invoiceId: p.documentId, receiptDate: p.date, description: `Invoice ${p.documentNo}`, receiptNo: p.cheque.voucherNo || undefined }
    : { ...common, supplierId: p.partyId, purchaseId: p.documentId, paymentDate: p.date, description: `Bill ${p.documentNo}`, paymentNo: p.cheque.voucherNo || undefined };
}
