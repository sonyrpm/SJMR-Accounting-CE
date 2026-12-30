/** Shared document-reference mapping used by Reports, statements, PDC and Audit Trail. */

export type DocKind =
  | "Invoice"
  | "Receipt"
  | "Purchase"
  | "VendorPayment"
  | "CreditNote"
  | "DebitNote"
  | "Journal"
  | "Quotation"
  | "Proforma"
  | "DeliveryNote"
  | "PurchaseOrder"
  | "PayrollRun"
  | "EmployeePayment"
  | "EmployeeAdvance";

export type DocRefHref =
  | { kind: DocKind; to: "/invoices/$id"; id: string }
  | { kind: DocKind; to: "/receipts/$id"; id: string }
  | { kind: DocKind; to: "/purchases/$id"; id: string }
  | { kind: DocKind; to: "/vendor-payments/$id"; id: string }
  | { kind: DocKind; to: "/credit-notes/$id"; id: string }
  | { kind: DocKind; to: "/debit-notes/$id"; id: string }
  | { kind: DocKind; to: "/journals"; id: string }
  | { kind: DocKind; to: "/quotations/$id"; id: string }
  | { kind: DocKind; to: "/proformas/$id"; id: string }
  | { kind: DocKind; to: "/delivery-notes/$id"; id: string }
  | { kind: DocKind; to: "/purchase-orders/$id"; id: string }
  | { kind: DocKind; to: "/payroll/$id"; id: string }
  | { kind: DocKind; to: "/employee-payments"; id: string }
  | { kind: DocKind; to: "/advances"; id: string };

const KIND_ALIASES: Record<string, DocKind> = {
  invoice: "Invoice",
  invoices: "Invoice",
  "tax invoice": "Invoice",
  "sales invoice": "Invoice",
  receipt: "Receipt",
  receipts: "Receipt",
  purchase: "Purchase",
  purchases: "Purchase",
  bill: "Purchase",
  "purchase bill": "Purchase",
  "purchase invoice": "Purchase",
  vendorpayment: "VendorPayment",
  "vendor payment": "VendorPayment",
  "vendor payments": "VendorPayment",
  payment: "VendorPayment",
  payments: "VendorPayment",
  pay: "VendorPayment",
  creditnote: "CreditNote",
  "credit note": "CreditNote",
  "credit notes": "CreditNote",
  debitnote: "DebitNote",
  "debit note": "DebitNote",
  "debit notes": "DebitNote",
  journal: "Journal",
  journals: "Journal",
  jv: "Journal",
  voucher: "Journal",
  manual: "Journal",
  "manual journal": "Journal",
  manualjournal: "Journal",
  opening: "Journal",
  openingstock: "Journal",
  quotation: "Quotation",
  quotations: "Quotation",
  quote: "Quotation",
  proforma: "Proforma",
  proformas: "Proforma",
  "proforma invoice": "Proforma",
  deliverynote: "DeliveryNote",
  "delivery note": "DeliveryNote",
  "delivery notes": "DeliveryNote",
  purchaseorder: "PurchaseOrder",
  "purchase order": "PurchaseOrder",
  po: "PurchaseOrder",
  payrollrun: "PayrollRun",
  payroll: "PayrollRun",
  "payroll run": "PayrollRun",
  employeepayment: "EmployeePayment",
  "employee payment": "EmployeePayment",
  "salary payment": "EmployeePayment",
  employeeadvance: "EmployeeAdvance",
  "employee advance": "EmployeeAdvance",
  advance: "EmployeeAdvance",
};

const KIND_ROUTE: Record<DocKind, DocRefHref["to"]> = {
  Invoice: "/invoices/$id",
  Receipt: "/receipts/$id",
  Purchase: "/purchases/$id",
  VendorPayment: "/vendor-payments/$id",
  CreditNote: "/credit-notes/$id",
  DebitNote: "/debit-notes/$id",
  Journal: "/journals",
  Quotation: "/quotations/$id",
  Proforma: "/proformas/$id",
  DeliveryNote: "/delivery-notes/$id",
  PurchaseOrder: "/purchase-orders/$id",
  PayrollRun: "/payroll/$id",
  EmployeePayment: "/employee-payments",
  EmployeeAdvance: "/advances",
};

const KIND_LABEL: Record<DocKind, string> = {
  Invoice: "invoice",
  Receipt: "receipt",
  Purchase: "purchase bill",
  VendorPayment: "payment",
  CreditNote: "credit note",
  DebitNote: "debit note",
  Journal: "journal",
  Quotation: "quotation",
  Proforma: "proforma",
  DeliveryNote: "delivery note",
  PurchaseOrder: "purchase order",
  PayrollRun: "payroll run",
  EmployeePayment: "salary payment",
  EmployeeAdvance: "advance",
};

export function docKindLabel(kind?: string | null) {
  const k = canonicalizeDocKind(kind);
  return k ? KIND_LABEL[k] : "document";
}

export function missingDocMessage(kind?: string | null, no?: string | null) {
  const label = docKindLabel(kind);
  const shown = String(no || "").trim();
  return shown
    ? `This ${label} (${shown}) was not found. It may have been deleted.`
    : `This ${label} was not found. It may have been deleted.`;
}

export function canonicalizeDocKind(kind?: string | null): DocKind | undefined {
  const raw = String(kind || "").trim();
  if (!raw) return undefined;
  const compact = raw.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (KIND_ALIASES[compact]) return KIND_ALIASES[compact];
  const squeezed = compact.replace(/\s+/g, "");
  if (KIND_ALIASES[squeezed]) return KIND_ALIASES[squeezed];
  return undefined;
}

export function guessDocKind(no?: string | null): DocKind | undefined {
  const n = String(no || "").trim();
  if (!n) return undefined;
  if (/^JV[-/\s]?\d/i.test(n) || /^J-\d/i.test(n)) return "Journal";
  if (/^(REC|RV)[-/\s]/i.test(n)) return "Receipt";
  if (/^(PAY|PV)[-/\s]/i.test(n)) return "VendorPayment";
  if (/^CN[-/\s]/i.test(n)) return "CreditNote";
  if (/^DN[-/\s]/i.test(n)) return "DebitNote";
  if (/^PRO[-/\s]/i.test(n)) return "Proforma";
  if (/^(QT|QUO)[-/\s]/i.test(n)) return "Quotation";
  if (/^PO[-/\s]/i.test(n)) return "PurchaseOrder";
  if (/^DO[-/\s]/i.test(n)) return "DeliveryNote";
  if (/^PR[-/\s]/i.test(n)) return "PayrollRun";
  if (/^\d{4}\/\d+/i.test(n)) return "Invoice";
  return undefined;
}

export function resolveDocKind(kind?: string | null, no?: string | null): DocKind | undefined {
  return canonicalizeDocKind(kind) || guessDocKind(no);
}

export function isLinkableDocNo(no?: string | null) {
  const t = String(no || "").trim();
  if (!t || t === "—" || t === "-") return false;
  if (/^manual(\s+jv)?$/i.test(t)) return false;
  return true;
}

export function docRefPath(href: DocRefHref): string {
  const id = encodeURIComponent(href.id);
  if (href.to === "/journals") return `/journals?open=${id}`;
  if (href.to === "/employee-payments" || href.to === "/advances") return href.to;
  return href.to.replace("$id", id);
}

/** Stable window name so a second click focuses the same transaction. */
export function docWindowKey(kind: string, id: string): string {
  const clean = `${kind}-${id}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 72);
  return `sjmr_${clean}`;
}

export function reportDrillPath(opts: {
  tab: "ledger" | "cust" | "supp";
  code?: string;
  customer?: string;
  supplier?: string;
  from?: string;
  to?: string;
}): string {
  const q = new URLSearchParams();
  q.set("tab", opts.tab);
  if (opts.code) q.set("code", opts.code);
  if (opts.customer) q.set("customer", opts.customer);
  if (opts.supplier) q.set("supplier", opts.supplier);
  if (opts.from) q.set("from", opts.from);
  if (opts.to) q.set("to", opts.to);
  return `/reports?${q.toString()}`;
}

export function docRefHref(opts: { kind?: string | null; id?: string | null; no?: string | null }): DocRefHref | undefined {
  const id = String(opts.id || "").trim();
  if (!id) return undefined;
  const kind = resolveDocKind(opts.kind, opts.no);
  if (!kind) return undefined;
  const to = KIND_ROUTE[kind];
  return { kind, to, id } as DocRefHref;
}

export const DOC_LOOKUP: Record<DocKind, { table: string; noCol: string }> = {
  Invoice: { table: "invoices", noCol: "invoice_no" },
  Receipt: { table: "receipts", noCol: "receipt_no" },
  Purchase: { table: "purchases", noCol: "purchase_no" },
  VendorPayment: { table: "vendor_payments", noCol: "payment_no" },
  CreditNote: { table: "credit_notes", noCol: "credit_note_no" },
  DebitNote: { table: "debit_notes", noCol: "debit_note_no" },
  Journal: { table: "vouchers", noCol: "jv_no" },
  Quotation: { table: "quotations", noCol: "quotation_no" },
  Proforma: { table: "proformas", noCol: "proforma_no" },
  DeliveryNote: { table: "delivery_notes", noCol: "do_no" },
  PurchaseOrder: { table: "purchase_orders", noCol: "po_no" },
  PayrollRun: { table: "payroll_runs", noCol: "run_no" },
  EmployeePayment: { table: "employee_payments", noCol: "payment_no" },
  EmployeeAdvance: { table: "employee_advances", noCol: "id" },
};
