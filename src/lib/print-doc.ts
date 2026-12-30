import { whtText } from "@/lib/withholding";
import { money } from "./money.ts";
import { hasGstExtra, normalizeGstExtra, type GstExtra } from "./gst-extra.ts";
import { quotationDetails, quotationItemText } from "./quotation.ts";
import type { PrintKind } from "@/components/print-sheet";
import type { PrintDoc, VoucherAllocation } from "@/lib/invoice-theme";
import { printDueDateField } from "./print-due-date.ts";

type AnyDoc = Record<string, unknown>;

export function asPrintKind(kind: string): PrintKind {
  if (kind === "proforma") return "proforma";
  if (kind === "credit-note") return "credit-note";
  if (kind === "debit-note") return "debit-note";
  if (kind === "receipt") return "receipt";
  if (kind === "payment") return "payment";
  if (kind === "purchase-order") return "purchase-order";
  if (kind === "purchase") return "purchase";
  if (kind === "quotation") return "quotation";
  if (kind === "delivery-note") return "delivery-note";
  return "invoice";
}

export function isJournalKind(kind: string) {
  return kind === "journal";
}

function lineVatRate(doc: AnyDoc, it: Record<string, unknown>): number | null {
  if (it.vatRate === null) return null;
  if (it.vatRate != null && it.vatRate !== "" && Number.isFinite(Number(it.vatRate))) return Number(it.vatRate);
  const kind = String(doc.vatKind || "STANDARD").toUpperCase();
  if (kind === "EXEMPT") return null;
  if (kind === "ZERO") return 0;
  if (doc.vatRatePct != null && doc.vatRatePct !== "" && Number.isFinite(Number(doc.vatRatePct))) return Number(doc.vatRatePct);
  return 5;
}

function placeField(doc: AnyDoc): { placeOfSupplyName?: string; placeOfSupplyCode?: string } {
  const name = String(doc.placeOfSupplyName || "").trim();
  const code = String(doc.placeOfSupplyCode || "").trim();
  return name ? { placeOfSupplyName: name, ...(code ? { placeOfSupplyCode: code } : {}) } : {};
}

function roundFields(doc: AnyDoc): { roundOffAmount?: number; totalBeforeRoundOff?: number } {
  const amount = Number(doc.roundOffAmount || 0);
  if (!Number.isFinite(amount) || Math.abs(amount) < 0.0001) {
    if (doc.totalBeforeRoundOff == null || doc.totalBeforeRoundOff === "") return {};
  }
  const before = doc.totalBeforeRoundOff == null || doc.totalBeforeRoundOff === "" ? undefined : Number(doc.totalBeforeRoundOff);
  return { roundOffAmount: amount, ...(before == null ? {} : { totalBeforeRoundOff: before }) };
}

function vatRateField(doc: AnyDoc): { vatRatePct?: number } {
  const raw = doc.vatRatePct;
  if (raw == null || raw === "" || !Number.isFinite(Number(raw))) return {};
  const n = Number(raw);
  if (Math.abs(n - 5) < 0.0001) return {};
  return { vatRatePct: n };
}

/** India GST invoices show the item's HSN / SAC under its description. Nothing is added when the item has none. */
function withItemTaxCode(extra: string, code: unknown): string {
  const c = String(code || "").trim();
  if (!c) return extra;
  return extra ? `${extra} · HSN/SAC ${c}` : `HSN/SAC ${c}`;
}

/** Tax by component of an India GST invoice ("CGST 9%" ...); the print shows these in place of the single VAT row. */
/** Fix 651: the issue snapshot of a General company's invoice / credit note travels to the print. */
function snapshotField(doc: AnyDoc): { issueSnapshot?: string } {
  return typeof doc.issueSnapshot === "string" && doc.issueSnapshot ? { issueSnapshot: doc.issueSnapshot } : {};
}

function taxLinesField(doc: AnyDoc): { taxLines?: { label: string; amount: number }[] } {
  if (!Array.isArray(doc.taxLines) || !doc.taxLines.length) return {};
  return { taxLines: (doc.taxLines as Array<Record<string, unknown>>).map((t) => ({ label: String(t.label || ""), amount: Number(t.amount || 0) })) };
}

function taxPartsField(parts: unknown[]) {
  return (parts as Array<Record<string, unknown>>).map((p) => ({
    component: String(p.component || ""),
    rate: p.rate == null ? null : Number(p.rate),
    taxable: Number(p.taxable || 0),
    amount: Number(p.amount || 0),
  }));
}

function mapItems(doc: AnyDoc) {
  return Array.isArray(doc.items)
    ? (doc.items as Array<Record<string, unknown>>).map((it) => ({
        description: String(it.description || ""),
        extraDesc: [withItemTaxCode(String(it.extraDesc || ""), it.hsnCode), it.taxReason].filter(Boolean).join(" · "),
        ...(it.hsnCode ? { hsnCode: String(it.hsnCode) } : {}),
        ...(Array.isArray(it.taxParts) && it.taxParts.length ? { taxParts: taxPartsField(it.taxParts) } : {}),
        code: String(it.code || it.itemCode || ""),
        unit: String(it.unit || "").trim(),
        vatRate: lineVatRate(doc, it),
        quantity: Number(it.quantity || 0),
        unitPrice: Number(it.unitPrice || 0),
        amount: Number(it.amount || 0),
        vatAmount: Number(it.vatAmount || 0),
      }))
    : [];
}

type WhtPrint = { name: string; pct: number; amount: number; cert?: string };
function voucherDetails(doc: AnyDoc): NonNullable<PrintDoc["voucher"]> {
  return {
    method: String(doc.paymentMethod || "CASH"), account: String(doc.cashAccount || ""),
    chequeNo: String(doc.chequeNo || ""), chequeDate: String(doc.chequeDate || ""),
    bankName: String(doc.bankName || ""), description: String(doc.description || ""),
    partyBefore: typeof doc.partyBefore === "number" ? doc.partyBefore : undefined,
    partyBalance: typeof doc.partyBalance === "number" ? doc.partyBalance : undefined,
    ...(doc.simpleReceipt === true ? { simple: true } : {}),
    ...(Array.isArray(doc.withheld) && doc.withheld.length ? { withheld: (doc.withheld as WhtPrint[]).map((w) => ({ name: whtText(w), amount: Number(w.amount) || 0, cert: String(w.cert || "") })) } : {}),
    ...(doc.preparedBy ? { preparedBy: String(doc.preparedBy) } : {}),
    ...(doc.preparedAt ? { preparedAt: String(doc.preparedAt) } : {}),
    allocations: Array.isArray(doc.allocations) ? (doc.allocations as VoucherAllocation[]) : [],
  };
}

/** Fix 954: a General document carries its tax rows, its rate and the heading of the tax column from the server (withGeneralTax). */
export function toSheet(kind: string, doc: AnyDoc): PrintDoc {
  const sheet = sheetOf(kind, doc);
  const tax = doc.genTax as { ratePct: number; taxLines: { label: string; amount: number }[]; head?: string; plain?: boolean } | undefined;
  if (!tax) return sheet;
  return { ...sheet, vatRatePct: tax.ratePct, taxLines: tax.plain && kind !== "quotation" ? undefined : tax.taxLines, ...(tax.head ? { taxHead: tax.head } : {}), ...(kind === "debit-note" ? { items: sheet.items.map((it) => ({ ...it, vatRate: tax.head ? null : tax.ratePct })) } : {}) };
}

function sheetOf(kind: string, doc: AnyDoc): PrintDoc {
  const source = kind === "quotation" && Array.isArray(doc.items) ? { ...doc, items: (doc.items as AnyDoc[]).map(it => ({ ...it,
    ...quotationItemText(String(it.itemName || ""), String(it.description || ""), String(it.extraDesc || "")),
  })) } : doc;
  const items = mapItems(source);
  if (kind === "proforma") {
    return {
      no: String(doc.proformaNo || ""),
      date: String(doc.proformaDate || ""),
      terms: String(doc.terms || ""),
      customerName: String(doc.customerName || ""),
      customerCode: String(doc.customerCode || ""),
      customerPhone: String(doc.customerPhone || ""),
      customerTrn: String(doc.customerTrn || ""),
      customerAddress: String(doc.customerAddress || ""),
      subtotal: Number(doc.subtotal || 0),
      discount: Number(doc.discount || 0),
      vatAmount: Number(doc.vatAmount || 0),
      totalAmount: Number(doc.totalAmount || 0),
      notes: String(doc.notes || ""),
      ...roundFields(doc),
      ...placeField(doc),
      ...vatRateField(doc),
      items,
    };
  }
  if (kind === "quotation") {
    return {
      quotation: quotationDetails(doc.quotation),
      validUntil: String(doc.validUntil || ""),
      preparedBy: String(doc.preparedBy || ""),
      ...taxLinesField(doc),
      no: String(doc.quotationNo || ""),
      date: String(doc.quotationDate || ""),
      terms: String(doc.terms || ""),
      customerName: String(doc.customerName || ""),
      customerCode: String(doc.customerCode || ""),
      customerPhone: String(doc.customerPhone || ""),
      customerTrn: String(doc.customerTrn || ""),
      customerAddress: String(doc.customerAddress || ""),
      subtotal: Number(doc.subtotal || 0),
      discount: Number(doc.discount || 0),
      vatAmount: Number(doc.vatAmount || 0),
      totalAmount: Number(doc.totalAmount || 0),
      notes: String(doc.notes || ""),
      ...placeField(doc),
      ...vatRateField(doc),
      items,
    };
  }
  if (kind === "delivery-note") {
    return {
      no: String(doc.doNo || ""),
      date: String(doc.doDate || ""),
      terms: "",
      doNo: String(doc.doNo || ""),
      poNo: String(doc.poNo || ""),
      invoiceNo: String(doc.invoiceNo || ""),
      customerName: String(doc.customerName || ""),
      customerCode: String(doc.customerCode || ""),
      customerPhone: String(doc.customerPhone || ""),
      customerTrn: String(doc.customerTrn || ""),
      customerAddress: String(doc.customerAddress || ""),
      subtotal: 0,
      discount: 0,
      vatAmount: 0,
      totalAmount: 0,
      notes: String(doc.notes || ""),
      ...placeField(doc),
      items,
    };
  }
  if (kind === "receipt") {
    const amount = Number(doc.amount || 0);
    const discount = Number(doc.discountAmount || 0);
    const method = String(doc.paymentMethod || "CASH");
    const invoiceNo = String(doc.invoiceNo || "");
    return {
      voucher: voucherDetails(doc),
      no: String(doc.receiptNo || ""),
      date: String(doc.receiptDate || ""),
      terms: method,
      customerName: String(doc.customerName || ""),
      customerCode: String(doc.customerCode || ""),
      customerPhone: String(doc.customerPhone || ""),
      customerTrn: String(doc.customerTrn || ""),
      customerAddress: String(doc.customerAddress || ""),
      subtotal: amount + discount,
      discount,
      vatAmount: 0,
      totalAmount: amount,
      notes: String(doc.notes || ""),
      items: [
        {
          description: `Receipt${invoiceNo ? ` — ${invoiceNo}` : ""} (${method})`,
          quantity: 1,
          unitPrice: amount,
          amount,
          vatAmount: 0,
        },
      ],
    };
  }
  if (kind === "credit-note") {
    const amount = Number(doc.amount || 0);
    const vat = Number(doc.vatAmount || 0);
    const roundOff = Number(doc.roundOffAmount || 0);
    const net = amount - vat - roundOff;
    const lines = mapItems(doc).filter((line) => line.description && line.quantity > 0);
    const reason = String(doc.reason || "").trim();
    const items = lines.length
      ? lines
      : [{ description: reason || "Credit note", quantity: 1, unitPrice: net, amount: net, vatAmount: vat, extraDesc: "", code: "", unit: "", vatRate: lineVatRate(doc, {}) }];
    return {
      no: String(doc.creditNoteNo || ""),
      date: String(doc.creditDate || ""),
      terms: reason,
      invoiceNo: String(doc.invoiceNo || ""),
      invoiceDate: String(doc.invoiceDate || ""),
      ...(doc.invoiceTotal == null || doc.invoiceTotal === "" ? {} : { invoiceTotal: Number(doc.invoiceTotal) }),
      ...(doc.invoiceSupplyValue == null ? {} : { invoiceSupplyValue: Number(doc.invoiceSupplyValue), supplyDifference: Number(doc.supplyDifference || 0) }),
      customerName: String(doc.customerName || ""),
      customerCode: String(doc.customerCode || ""),
      customerPhone: String(doc.customerPhone || ""),
      customerTrn: String(doc.customerTrn || ""),
      customerAddress: String(doc.customerAddress || ""),
      subtotal: items.reduce((sum, line) => sum + Number(line.amount || 0), 0),
      discount: 0,
      vatAmount: vat,
      totalAmount: amount,
      notes: String(doc.notes || ""),
      ...roundFields(doc),
      ...placeField(doc),
      ...taxLinesField(doc),
      ...snapshotField(doc),
      items,
    };
  }
  if (kind === "debit-note") {
    const amount = Number(doc.amount || 0);
    const vat = Number(doc.vatAmount || 0);
    const roundOff = Number(doc.roundOffAmount || 0);
    const net = amount - vat - roundOff;
    return {
      no: String(doc.debitNoteNo || ""),
      date: String(doc.debitDate || ""),
      terms: String(doc.reason || ""),
      customerName: String(doc.supplierName || ""),
      customerCode: String(doc.supplierCode || ""),
      customerPhone: String(doc.supplierPhone || ""),
      customerTrn: String(doc.supplierTrn || ""),
      customerAddress: String(doc.supplierAddress || ""),
      subtotal: net,
      discount: 0,
      vatAmount: vat,
      totalAmount: amount,
      notes: [doc.supplierInvNo ? `Bill ${doc.supplierInvNo}` : "", doc.notes].filter(Boolean).join(" · "),
      ...roundFields(doc),
      ...placeField(doc),
      items: [
        {
          description: String(doc.reason || "Debit note"),
          quantity: 1,
          unitPrice: net,
          amount: net,
          vatAmount: vat,
        },
      ],
    };
  }
  if (kind === "purchase-order") {
    return {
      no: String(doc.poNo || ""),
      date: String(doc.poDate || ""),
      terms: String(doc.terms || ""),
      customerName: String(doc.supplierName || ""),
      customerCode: String(doc.supplierCode || ""),
      customerPhone: String(doc.supplierPhone || ""),
      customerTrn: String(doc.supplierTrn || ""),
      customerAddress: String(doc.supplierAddress || ""),
      subtotal: Number(doc.subtotal || 0),
      discount: Number(doc.discount || 0),
      vatAmount: Number(doc.vatAmount || 0),
      totalAmount: Number(doc.totalAmount || 0),
      notes: String(doc.notes || ""),
      items,
    };
  }
  if (kind === "payment") {
    const amount = Number(doc.amount || 0);
    const discount = Number(doc.discountAmount || 0);
    const method = String(doc.paymentMethod || "CASH");
    const labels = Array.isArray(doc.billLabels) ? doc.billLabels.map((n) => String(n || "").trim()).filter(Boolean) : [];
    const bill = labels.join(", ");
    return {
      voucher: voucherDetails(doc),
      no: String(doc.paymentNo || ""),
      date: String(doc.paymentDate || ""),
      terms: method,
      customerName: String(doc.supplierName || ""),
      customerCode: String(doc.supplierCode || ""),
      customerPhone: String(doc.supplierPhone || ""),
      customerTrn: String(doc.supplierTrn || ""),
      customerAddress: String(doc.supplierAddress || ""),
      subtotal: amount + discount,
      discount,
      vatAmount: 0,
      totalAmount: amount,
      notes: String(doc.notes || ""),
      items: [
        {
          description: `Payment${bill ? ` — ${bill}` : ""} (${method})`,
          quantity: 1,
          unitPrice: amount,
          amount,
          vatAmount: 0,
        },
      ],
    };
  }
  return {
    receivedInFull: kind === "invoice" && Boolean(doc.id) && String(doc.status || "").toUpperCase() === "PAID"
      && [doc.totalAmount, doc.paidAmount, doc.balance].every(v => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)))
      && money(Number(doc.totalAmount)) > 0 && money(Number(doc.paidAmount)) >= money(Number(doc.totalAmount)) && money(Number(doc.balance)) === 0,
    paidOn: kind === "invoice" ? String(doc.paidOn || "") : undefined,
    no: String(doc.invoiceNo || ""),
    date: String(doc.invoiceDate || ""),
    terms: String(doc.paymentTerms || doc.terms || "AS AGREED"),
    doNo: String(doc.doNo || ""),
    poNo: String(doc.poNo || ""),
    customerName: String(doc.customerName || ""),
    customerCode: String(doc.customerCode || ""),
    customerPhone: String(doc.customerPhone || ""),
    customerTrn: String(doc.customerTrn || ""),
    customerAddress: String(doc.customerAddress || ""),
    subtotal: Number(doc.subtotal || 0),
    discount: Number(doc.discount || 0),
    vatAmount: Number(doc.vatAmount || 0),
    totalAmount: Number(doc.totalAmount || 0),
    notes: String(doc.notes || ""),
    ...roundFields(doc),
    ...placeField(doc),
    ...vatRateField(doc),
    ...taxLinesField(doc),
    ...snapshotField(doc),
    ...(String(doc.vatKind || "").toUpperCase() === "REVERSE" ? { reverseCharge: true } : {}),
    ...(doc.supplyType ? { supplyType: String(doc.supplyType) } : {}),
    ...(doc.gstExtra && hasGstExtra(doc.gstExtra as Partial<GstExtra>) ? { gstExtra: normalizeGstExtra(doc.gstExtra) } : {}),
    ...(Array.isArray(doc.gstIntegrity) && doc.gstIntegrity.length ? { integrityIssues: (doc.gstIntegrity as unknown[]).map(String) } : {}),
    ...(doc.createdAt ? { createdAt: String(doc.createdAt) } : {}),
    ...(kind === "invoice" && printDueDateField(doc.dueDate) ? { dueDate: printDueDateField(doc.dueDate) } : {}),
    items,
  };
}

