/**
 * Fix 742: the company's own report design (Settings > Report design).
 * One saved JSON text per company (`settings.report_design`), read by the common report platform (print, PDF, preview, WhatsApp)
 * and by the styled Excel file. Pure rules only: no screen and no database code in this file.
 *
 * Order of precedence for the columns of a report: the choice made on the report screen of this PC (if any) beats the
 * report's own columns saved here, which beat the standard columns of that report.
 */
import { amountLocale } from "./amount-format.ts";
import {
  DEFAULT_STATEMENT_COLUMNS,
  STATEMENT_COLUMNS,
  normalizeStatementColumns,
  type StatementColumnId,
} from "./statement-columns.ts";

export type ColFmt = "auto" | "money" | "number" | "int" | "date" | "text";
export type ColAlign = "auto" | "left" | "right" | "center";

export type ColumnDef = { id: string; label: string; numeric: boolean; on: boolean; fmt?: ColFmt };
export type ReportSet = { label: string; columns: ColumnDef[] };

const STATEMENT_DEFS: ColumnDef[] = STATEMENT_COLUMNS.map((c) => ({
  id: c.id,
  label: c.label,
  numeric: c.numeric,
  on: DEFAULT_STATEMENT_COLUMNS.includes(c.id),
  fmt: c.id === "date" ? "date" : c.numeric ? "money" : "text",
}));

/** Reports whose columns can be set here. A report not in this list uses the company-wide design only. */
export const REPORT_SETS: Record<string, ReportSet> = {
  "customer-statement": { label: "Customer statement", columns: STATEMENT_DEFS },
  "supplier-statement": { label: "Supplier statement", columns: STATEMENT_DEFS },
  "account-statement": { label: "Account statement (ledger)", columns: STATEMENT_DEFS },
  "cash-bank-statement": {
    label: "Cash, bank and loan account statement",
    columns: [
      { id: "date", label: "Date", numeric: false, on: true, fmt: "date" },
      { id: "no", label: "Ref", numeric: false, on: true, fmt: "text" },
      { id: "narration", label: "Narration", numeric: false, on: true, fmt: "text" },
      { id: "debit", label: "Debit", numeric: true, on: true, fmt: "money" },
      { id: "credit", label: "Credit", numeric: true, on: true, fmt: "money" },
      { id: "balance", label: "Balance", numeric: true, on: true, fmt: "money" },
    ],
  },
};

type K = "t" | "d" | "m" | "n" | "i";
/** Short way to write a column: kind t text, d date, m amount, n number, i whole number. */
const cd = (id: string, label: string, kind: K = "t", on = true): ColumnDef => ({
  id,
  label,
  numeric: kind === "m" || kind === "n" || kind === "i",
  on,
  fmt: kind === "d" ? "date" : kind === "m" ? "money" : kind === "n" ? "number" : kind === "i" ? "int" : "text",
});
/** A number printed as the report writes it (a quantity, a rate in %), right aligned. */
const plainNumber = (id: string, label: string): ColumnDef => ({ id, label, numeric: true, on: true, fmt: "text" });
const rs = (label: string, columns: ColumnDef[]): ReportSet => ({ label, columns });

/** Fix 743: more reports whose columns can be set. The ids and order of GST tables follow the table the report builder makes. */
const MORE_SETS: Record<string, ReportSet> = {
  "sales-register": rs("Sales report by invoice", [cd("date", "Date", "d"), cd("no", "Invoice"), cd("code", "Code"), cd("party", "Customer"), cd("taxId", "Tax number"), cd("taxable", "Taxable", "m"), cd("vat", "VAT", "m"), cd("total", "Total", "m"), cd("paid", "Paid", "m"), cd("balance", "Balance", "m")]),
  "purchase-register": rs("Purchase report by invoice", [cd("date", "Date", "d"), cd("no", "Supplier invoice"), cd("code", "Code"), cd("party", "Supplier"), cd("taxId", "Tax number"), cd("taxable", "Taxable", "m"), cd("vat", "VAT", "m"), cd("total", "Total", "m"), cd("paid", "Paid", "m"), cd("balance", "Balance", "m")]),
  "due-sales": rs("Due invoices list", [cd("no", "Invoice No"), cd("date", "Date", "d"), cd("due", "Due", "d"), cd("total", "Total", "m"), cd("paid", "Settled / adjusted", "m"), cd("credit", "Credit", "m"), cd("outstanding", "Outstanding", "m"), cd("status", "Status")]),
  "due-purchases": rs("Due purchase bills", [cd("no", "Supplier invoice no"), cd("date", "Date", "d"), cd("due", "Due", "d"), cd("total", "Total", "m"), cd("paid", "Settled / adjusted", "m"), cd("credit", "Credit", "m"), cd("outstanding", "Outstanding", "m"), cd("status", "Status")]),
  "comparative-pl": rs("Comparative profit and loss", [cd("code", "Account code", "t", false), cd("label", "Particulars"), cd("current", "Current period", "m"), cd("previous", "Previous period", "m"), cd("change", "Change", "m"), plainNumber("pct", "Change %")]),
  "comparative-bs": rs("Comparative balance sheet", [cd("code", "Account code", "t", false), cd("label", "Particulars"), cd("current", "Current", "m"), cd("previous", "Previous", "m"), cd("change", "Change", "m"), plainNumber("pct", "Change %")]),
  "cash-flow": rs("Cash flow statement", [cd("label", "Particulars"), cd("amount", "Amount", "m")]),
  "analysis-sales": rs("Sales analysis", [cd("rank", "#", "i"), cd("code", "Code"), cd("name", "Customer"), cd("qty", "Quantity", "n"), cd("docs", "Documents", "i"), cd("net", "Net sales", "m"), cd("tax", "Tax", "m", false), cd("total", "Total with tax", "m", false), cd("notes", "Credit notes", "m"), cd("netAfter", "Net after notes", "m"), plainNumber("share", "Share %")]),
  "analysis-purchases": rs("Purchase analysis", [cd("rank", "#", "i"), cd("code", "Code"), cd("name", "Vendor"), cd("qty", "Quantity", "n"), cd("docs", "Documents", "i"), cd("net", "Net purchases", "m"), cd("tax", "Tax", "m", false), cd("total", "Total with tax", "m", false), cd("notes", "Debit notes", "m"), cd("netAfter", "Net after notes", "m"), plainNumber("share", "Share %")]),
  "day-book": rs("Day book", [cd("date", "Date", "d"), cd("no", "Voucher", "i"), cd("type", "Type"), cd("ref", "Reference", "t", false), cd("account", "Account"), cd("narration", "Narration"), cd("amount", "Amount", "m"), cd("debit", "Debit", "m"), cd("credit", "Credit", "m")]),
  "cash-book": rs("Cash and bank book", [cd("date", "Date", "d"), cd("no", "Voucher", "i"), cd("account", "Account"), cd("type", "Type", "t", false), cd("narration", "Narration"), cd("debit", "Received", "m"), cd("credit", "Paid", "m"), cd("balance", "Balance", "m")]),
  "receipts-register": rs("Receipts register", [cd("date", "Date", "d"), cd("no", "Receipt"), cd("partyCode", "Code", "t", false), cd("party", "Customer"), cd("method", "Method"), cd("account", "Account"), cd("chequeNo", "Cheque no", "t", false), cd("amount", "Amount", "m"), cd("discount", "Discount", "m", false), cd("withheld", "Tax kept back", "m"), cd("pdc", "Cheque status", "t", false)]),
  "payments-register": rs("Payments register", [cd("date", "Date", "d"), cd("no", "Payment"), cd("partyCode", "Code", "t", false), cd("party", "Vendor"), cd("method", "Method"), cd("account", "Account"), cd("chequeNo", "Cheque no", "t", false), cd("amount", "Amount", "m"), cd("discount", "Discount", "m", false), cd("withheld", "Tax kept back", "m")]),
  "gen-return": rs("Tax return", [cd("no", "Box"), cd("text", "Description"), cd("amount", "Amount", "m")]),
  "withholding": rs("Tax kept back", [cd("date", "Date", "d"), cd("no", "Voucher"), cd("party", "Customer / vendor"), cd("taxNo", "Tax number"), cd("documents", "Invoice / bill"), cd("tax", "Tax"), cd("settled", "Settled", "m"), cd("amount", "Kept back", "m"), cd("cert", "Certificate"), cd("certDate", "Certificate date", "d")]),
  "bank-statement": rs("Bank reconciliation statement", [cd("date", "Date", "d"), cd("no", "Voucher"), cd("party", "Particulars"), cd("details", "Details"), cd("chequeNo", "Cheque no"), cd("amount", "Amount", "m")]),
  "bank-rec": rs("Bank reconciliation check", [cd("date", "Date", "d"), cd("label", "Particulars"), cd("debit", "Debit", "m"), cd("credit", "Credit", "m"), cd("balance", "Balance", "m")]),
  "ageing-customers": rs("Customer ageing", [cd("code", "Code"), cd("party", "Customer"), cd("current", "Current", "m"), cd("d30", "1-30 days", "m"), cd("d60", "31-60 days", "m"), cd("d90", "61-90 days", "m"), cd("over90", "Over 90 days", "m"), cd("total", "Total", "m"), cd("oldest", "Oldest (days)", "i", false), cd("docs", "Documents", "i", false)]),
  "ageing-vendors": rs("Vendor ageing", [cd("code", "Code"), cd("party", "Vendor"), cd("current", "Current", "m"), cd("d30", "1-30 days", "m"), cd("d60", "31-60 days", "m"), cd("d90", "61-90 days", "m"), cd("over90", "Over 90 days", "m"), cd("total", "Total", "m"), cd("oldest", "Oldest (days)", "i", false), cd("docs", "Documents", "i", false)]),
  "income-expense": rs("Income and expense", [cd("code", "Account code"), cd("name", "Particulars"), cd("amount", "Amount", "m")]),
  "account-summary": rs("General account summary", [cd("code", "Account code"), cd("name", "Particulars"), cd("opening", "Opening", "m"), cd("debit", "Debit", "m"), cd("credit", "Credit", "m"), cd("closing", "Closing", "m")]),
  "vat-boxes": rs("VAT 201 detailed: boxes", [cd("box", "Box"), cd("label", "Description"), cd("amount", "Amount", "m"), cd("vat", "VAT", "m")]),
  "vat-documents": rs("VAT 201 detailed: document lists", [cd("date", "Date", "d"), cd("no", "Document"), cd("party", "Customer / supplier"), cd("taxId", "Tax number"), cd("ref", "Reference", "t", false), cd("taxable", "Taxable", "m"), cd("vat", "VAT", "m"), cd("total", "Total", "m")]),
  "gst-sales": rs("GST sales register", [cd("date", "Date", "d"), cd("type", "Type"), cd("number", "Number"), cd("customer", "Customer"), cd("gstin", "GSTIN"), cd("place", "Place of supply"), cd("supply", "Supply"), cd("taxable", "Taxable", "m"), cd("cgst", "CGST", "m"), cd("sgst", "SGST", "m"), cd("igst", "IGST", "m"), cd("tax", "Total tax", "m"), cd("total", "Total", "m")]),
  "gst-purchases": rs("GST purchase register", [cd("date", "Date", "d"), cd("type", "Type"), cd("number", "Number"), cd("supplier", "Supplier"), cd("gstin", "GSTIN"), cd("supply", "Supply"), cd("taxable", "Taxable", "m"), cd("cgst", "CGST", "m"), cd("sgst", "SGST", "m"), cd("igst", "IGST", "m"), cd("tax", "Total tax", "m"), cd("total", "Total", "m"), cd("itc", "ITC")]),
  "gst-rate": rs("GST rate-wise summary", [cd("rate", "GST rate"), cd("taxable", "Taxable", "m"), cd("cgst", "CGST", "m"), cd("sgst", "SGST", "m"), cd("igst", "IGST", "m"), cd("tax", "Total tax", "m")]),
  "gst-hsn": rs("HSN / SAC summary", [cd("hsn", "HSN / SAC"), cd("desc", "Description"), cd("unit", "Unit"), plainNumber("qty", "Quantity"), plainNumber("rate", "Rate"), cd("taxable", "Taxable", "m"), cd("cgst", "CGST", "m"), cd("sgst", "SGST", "m"), cd("igst", "IGST", "m"), cd("tax", "Total tax", "m"), cd("total", "Total value", "m")]),
  "gst-gstr1": rs("GSTR-1 summary", [cd("section", "Section"), cd("docs", "Documents", "i"), cd("taxable", "Taxable", "m"), cd("cgst", "CGST", "m"), cd("sgst", "SGST", "m"), cd("igst", "IGST", "m"), cd("tax", "Total tax", "m")]),
  "gst-gstr3b": rs("GSTR-3B summary", [cd("table", "Table"), cd("taxable", "Taxable", "m"), cd("cgst", "CGST", "m"), cd("sgst", "SGST", "m"), cd("igst", "IGST", "m")]),
  "gst-liability": rs("GST liability", [cd("item", "Item"), cd("cgst", "CGST", "m"), cd("sgst", "SGST", "m"), cd("igst", "IGST", "m"), cd("total", "Total", "m")]),
  "gst-itc": rs("Input tax credit register", [cd("date", "Date", "d"), cd("type", "Type"), cd("number", "Number"), cd("supplier", "Supplier"), cd("gstin", "GSTIN"), cd("taxable", "Taxable", "m"), cd("cgst", "CGST", "m"), cd("sgst", "SGST", "m"), cd("igst", "IGST", "m"), cd("tax", "Total tax", "m"), cd("allowed", "Credit allowed")]),
};
Object.assign(REPORT_SETS, MORE_SETS);
/** Fix 745: stock reports (columns follow the rows the stock report makes), job reports and payroll views. */
const q = plainNumber;
const STOCK_SETS: Record<string, ReportSet> = {
  "stock-summary": rs("Stock summary", [cd("code", "Code"), cd("name", "Name"), cd("category", "Category"), q("qty", "Qty"), cd("value", "Value", "m"), q("cost", "Carrying cost")]),
  "stock-valuation": rs("Stock valuation", [cd("code", "Code"), cd("name", "Name"), cd("category", "Category"), q("qty", "Qty"), cd("value", "Value", "m"), q("cost", "Carrying cost")]),
  "stock-ledger": rs("Stock ledger of an item", [cd("date", "Date", "d"), cd("source", "Source"), q("in", "In"), q("out", "Out"), cd("cost", "Cost", "m"), q("balQty", "Balance qty"), cd("balValue", "Balance value", "m")]),
  "stock-layers": rs("Stock layers (FIFO)", [cd("item", "Item"), cd("date", "Date", "d"), cd("source", "Source"), q("left", "Quantity left"), q("unitCost", "Unit cost"), cd("value", "Value", "m")]),
  "stock-average": rs("Moving average history", [cd("date", "Date", "d"), cd("item", "Item"), q("qty", "Quantity"), q("average", "Average"), cd("source", "Source")]),
  "stock-profit": rs("Stock profit by item", [cd("code", "Code"), cd("name", "Name"), q("soldQty", "Sold qty"), cd("sales", "Net sales", "m"), cd("cogs", "COGS", "m"), cd("gross", "Gross profit", "m")]),
  "stock-moves": rs("Stock movements", [cd("date", "Date", "d"), cd("item", "Item"), cd("type", "Type"), q("qty", "Quantity"), cd("cost", "Cost", "m"), cd("ref", "Reference")]),
  "stock-age": rs("Stock age", [cd("item", "Item"), cd("bucket", "Bucket"), q("qty", "Quantity"), cd("value", "Value", "m"), cd("basis", "Basis")]),
  "stock-low": rs("Low stock", [cd("code", "Code"), cd("name", "Name"), q("onHand", "On hand"), q("min", "Minimum"), q("short", "Short")]),
  "stock-reconcile": rs("Stock to ledger check", [cd("bridge", "Bridge"), cd("amount", "Amount", "m")]),
  "stock-detail": rs("Stock detail", [cd("code", "Code"), cd("item", "Item"), cd("unit", "Unit"), q("opening", "Opening qty"), q("qtyIn", "Qty in"), cd("buy", "Purchase amount", "m"), q("qtyOut", "Qty out"), cd("sell", "Sale amount", "m"), q("closing", "Closing qty")]),
  "stock-party": rs("Item report by party", [cd("party", "Party"), cd("type", "Type"), cd("code", "Code"), cd("item", "Item"), q("soldQty", "Sold qty"), cd("sell", "Sale amount", "m"), q("boughtQty", "Purchased qty"), cd("buy", "Purchase amount", "m")]),
  "stock-adjustments": rs("Inventory adjustment reports", [cd("ref", "Reference"), cd("date", "Date", "d"), cd("purpose", "Purpose"), cd("item", "Item"), cd("unit", "Unit"), q("entered", "Entered"), q("base", "Base change"), cd("qtyValue", "Quantity value", "m"), cd("residual", "Value residual", "m"), cd("account", "Account"), cd("status", "Status")]),
  "job-summary": rs("Job summary", [cd("job", "Job"), cd("customer", "Customer"), cd("status", "Status"), cd("revised", "Revised contract", "m"), cd("billed", "Billed", "m"), q("percent", "Billed %"), cd("unbilled", "Unbilled", "m"), cd("over", "Overbilled", "m"), cd("revenue", "Period revenue", "m"), cd("cost", "Period cost", "m"), cd("result", "Period result", "m"), cd("wip", "WIP as of To", "m"), cd("lifeRevenue", "Lifetime revenue", "m"), cd("lifeCost", "Lifetime cost", "m"), cd("lifeResult", "Lifetime result", "m")]),
  "job-ledger": rs("Job ledger", [cd("date", "Date", "d"), cd("job", "Job"), cd("type", "Type"), cd("no", "Document No."), cd("account", "Account"), cd("narration", "Narration"), cd("debit", "Debit", "m"), cd("credit", "Credit", "m"), cd("counts", "Counts as"), cd("balance", "Bucket balance", "m")]),
  "job-profit": rs("Job profitability", [cd("job", "Job"), cd("customer", "Customer"), cd("revenue", "Revenue", "m"), cd("cost", "Cost", "m"), cd("result", "Result", "m"), q("margin", "Margin %"), cd("review", "Review")]),
  "job-billing": rs("Job billing", [cd("job", "Job"), cd("customer", "Customer"), cd("method", "Billing method"), cd("original", "Original", "m"), cd("variations", "Variations", "m"), cd("revised", "Revised", "m"), cd("direct", "Direct", "m"), cd("percentage", "Percentage", "m"), cd("credits", "Credit notes", "m"), cd("billed", "Billed", "m"), q("percent", "Billed %"), cd("unbilled", "Unbilled", "m"), cd("over", "Overbilled", "m")]),
  "job-invoices": rs("Job invoices", [cd("date", "Date", "d"), cd("no", "Document No."), cd("customer", "Customer"), cd("job", "Job"), cd("method", "Billing method"), cd("className", "Classification"), cd("detail", "Description"), cd("net", "Net", "m"), cd("vat", "VAT on line", "m"), cd("status", "Status")]),
  "job-cost": rs("Job cost", [cd("job", "Job"), cd("account", "Account"), cd("source", "Source"), cd("amount", "Cost", "m")]),
  "job-wip": rs("Job work in progress", [cd("date", "Date", "d"), cd("job", "Job"), cd("no", "Document No."), cd("source", "Source"), cd("account", "Account"), cd("narration", "Narration"), cd("debit", "Debit", "m"), cd("credit", "Credit", "m"), cd("balance", "WIP balance", "m")]),
  "job-hours": rs("Job hours (memo)", [cd("date", "Date", "d"), cd("employee", "Employee"), cd("job", "Job"), q("hours", "Hours"), cd("rate", "Rate", "m"), cd("memo", "Memo amount", "m"), cd("notes", "Notes")]),
  "job-exceptions": rs("Job exceptions", [cd("job", "Job"), cd("kind", "Exception"), cd("detail", "Detail"), cd("amount", "Difference", "m")]),
  "payroll-summary": rs("Payroll summary", [cd("code", "Code"), cd("employee", "Employee"), cd("basic", "Basic", "m"), cd("allowances", "Allowances", "m"), cd("deductions", "Deductions", "m"), cd("gross", "Gross", "m"), cd("net", "Net", "m")]),
  "payroll-salary": rs("Employee salary", [cd("employee", "Employee"), cd("runNo", "Payroll"), cd("from", "From", "d"), cd("to", "To", "d"), cd("basic", "Basic", "m"), cd("allowances", "Allowances", "m"), cd("deductions", "Deductions", "m"), cd("net", "Net", "m")]),
  "payroll-payments": rs("Salary payments", [cd("date", "Date", "d"), cd("paymentNo", "Payment"), cd("employee", "Employee"), cd("gross", "Gross", "m"), cd("deductions", "Deductions", "m"), cd("net", "Net paid", "m"), cd("account", "Account"), cd("method", "Method")]),
  "payroll-deductions": rs("Payroll deductions", [cd("employee", "Employee"), cd("runNo", "Payroll"), cd("description", "Description"), cd("amount", "Amount", "m")]),
  "payroll-accounts": rs("Payroll accounts", [cd("code", "Code"), cd("name", "Account"), cd("debit", "Debit", "m"), cd("credit", "Credit", "m")]),
};
Object.assign(REPORT_SETS, STOCK_SETS);

/** Fix 746: the audit trail and the customer histories. */
const HISTORY_SETS: Record<string, ReportSet> = {
  "audit-trail": rs("Audit trail", [cd("when", "When"), cd("user", "User"), cd("action", "Action"), cd("type", "Type"), cd("no", "No"), cd("party", "Party"), cd("amount", "Amount", "m"), cd("notes", "Notes")]),
  "invoice-history": rs("Invoice history", [cd("no", "Invoice No"), cd("date", "Date", "d"), cd("customer", "Customer"), cd("total", "Total", "m"), cd("paid", "Paid", "m"), cd("balance", "Balance", "m"), cd("status", "Status")]),
  "receipt-history": rs("Receipt history", [cd("no", "Receipt No"), cd("date", "Date", "d"), cd("customer", "Customer"), cd("amount", "Amount", "m"), cd("method", "Payment Method"), cd("account", "Cash/Bank Account"), cd("reference", "Reference"), cd("status", "Status")]),
};
Object.assign(REPORT_SETS, HISTORY_SETS);


/** Fix 747: cheque list, inventory adjustment list and the sheets of the GST returns Excel file. */
const LIST_SETS: Record<string, ReportSet> = {
  "petty-cash": rs("Petty cash sheet", [cd("date", "Date", "d"), cd("time", "Time"), cd("description", "Description"), cd("calc", "Calculation"), cd("expense", "Expense"), cd("received", "Received", "m"), cd("paid", "Paid", "m"), cd("balance", "Balance", "m")]),
  "petty-expenses": rs("Petty cash by expense", [cd("expense", "Expense"), cd("entries", "Entries", "i"), cd("amount", "Amount", "m"), cd("share", "Share %")]),
  "pdc-list": rs("Post-dated cheques", [cd("chequeDate", "Cheque date", "d"), cd("chequeNo", "Cheque no"), cd("party", "Party"), cd("amount", "Amount", "m"), cd("cashAccount", "Cash / Bank"), cd("source", "Source"), cd("docNo", "Document"), cd("status", "Status")]),
  "adjustment-list": rs("Inventory adjustments", [cd("reference", "Reference"), cd("date", "Date", "d"), cd("purpose", "Purpose"), cd("account", "Account"), cd("items", "Items", "i"), cd("value", "Value", "m")]),
  "gstret-b2b": rs("GST returns: B2B sheet", [cd("gstin", "GSTIN"), cd("invoice", "Invoice"), cd("date", "Date", "d"), cd("value", "Value", "m"), cd("place", "Place of supply"), plainNumber("rate", "Rate"), cd("taxable", "Taxable", "m"), cd("igst", "IGST", "m"), cd("cgst", "CGST", "m"), cd("sgst", "SGST", "m")]),
  "gstret-exports": rs("GST returns: Exports sheet", [cd("type", "Type"), cd("invoice", "Invoice"), cd("date", "Date", "d"), cd("value", "Value", "m"), plainNumber("rate", "Rate"), cd("taxable", "Taxable", "m"), cd("igst", "IGST", "m")]),
  "gstret-b2cl": rs("GST returns: B2CL sheet", [cd("place", "Place of supply"), cd("invoice", "Invoice"), cd("date", "Date", "d"), cd("value", "Value", "m"), plainNumber("rate", "Rate"), cd("taxable", "Taxable", "m"), cd("igst", "IGST", "m")]),
  "gstret-b2cs": rs("GST returns: B2CS sheet", [cd("type", "Type"), cd("place", "Place of supply"), plainNumber("rate", "Rate"), cd("taxable", "Taxable", "m"), cd("igst", "IGST", "m"), cd("cgst", "CGST", "m"), cd("sgst", "SGST", "m")]),
  "gstret-cdn": rs("GST returns: credit and debit notes sheet", [cd("gstin", "GSTIN"), cd("type", "Type"), cd("note", "Note"), cd("date", "Date", "d"), cd("value", "Value", "m"), cd("place", "Place of supply"), plainNumber("rate", "Rate"), cd("taxable", "Taxable", "m"), cd("igst", "IGST", "m"), cd("cgst", "CGST", "m"), cd("sgst", "SGST", "m")]),
  "gstret-hsn": rs("GST returns: HSN sheet", [cd("hsn", "HSN / SAC"), cd("desc", "Description"), cd("unit", "Unit"), plainNumber("qty", "Quantity"), cd("value", "Total value", "m"), cd("taxable", "Taxable", "m"), plainNumber("rate", "Rate"), cd("igst", "IGST", "m"), cd("cgst", "CGST", "m"), cd("sgst", "SGST", "m")]),
  "gstret-3b": rs("GST returns: GSTR-3B sheet", [cd("table", "Table"), cd("taxable", "Taxable", "m"), cd("igst", "IGST", "m"), cd("cgst", "CGST", "m"), cd("sgst", "SGST", "m")]),
  "gstret-itc": rs("GST returns: ITC sheet", [cd("date", "Date", "d"), cd("bill", "Bill"), cd("supplier", "Supplier"), cd("gstin", "GSTIN"), cd("taxable", "Taxable", "m"), cd("igst", "IGST", "m"), cd("cgst", "CGST", "m"), cd("sgst", "SGST", "m"), cd("tax", "Total tax", "m"), cd("eligible", "Eligible")]),
};
Object.assign(REPORT_SETS, LIST_SETS);
/** Fix 749: the Excel sheets of the Auditor, Business Health, Year-End and the production register. */
const SHEET_SETS: Record<string, ReportSet> = {
  "auditor-findings": rs("Auditor: findings", [cd("severity", "Severity"), cd("check", "Check"), cd("type", "Type"), cd("id", "Document ID"), cd("reference", "Reference"), cd("detail", "Details")]),
  "auditor-coverage": rs("Auditor: coverage", [cd("section", "Section"), cd("status", "Status"), cd("rows", "Rows", "i"), cd("detail", "Details")]),
  "auditor-balances": rs("Auditor: live account balances", [cd("account", "Account"), cd("name", "Name"), cd("type", "Type"), cd("debit", "Debit", "m"), cd("credit", "Credit", "m"), cd("net", "Net debit less credit", "m")]),
  "auditor-journals": rs("Auditor: journal register", [cd("id", "ID"), cd("number", "Number"), cd("date", "Date", "d"), cd("source", "Source"), cd("sourceId", "Source ID"), cd("status", "Status"), cd("debit", "Debit", "m"), cd("credit", "Credit", "m"), cd("difference", "Difference", "m"), cd("reversalOf", "Reversal of"), cd("replacedBy", "Replaced by")]),
  "yearend-balances": rs("Year-End: trial balance", [cd("code", "Code"), cd("account", "Account"), cd("type", "Type"), cd("debit", "Debit", "m"), cd("credit", "Credit", "m")]),
  "yearend-journal": rs("Year-End: journal preview", [cd("account", "Account"), cd("debit", "Debit", "m"), cd("credit", "Credit", "m")]),
  "production-register": rs("Production register", [cd("document", "Document"), cd("action", "Action"), cd("status", "Status"), cd("date", "Date", "d"), cd("item", "Item"), plainNumber("qty", "Qty"), cd("material", "Material cost", "m"), cd("recovered", "Recovered cost", "m"), cd("loss", "Loss", "m"), cd("reference", "Reference")]),
  "health-trend": rs("Business Health: six-month trend", [cd("month", "Month"), cd("netSales", "Net sales", "m"), cd("gross", "Gross profit", "m"), cd("net", "Net profit", "m"), plainNumber("margin", "Gross margin %")]),
  "health-receivables": rs("Business Health: customers owe by age", [cd("age", "Age"), cd("amount", "Amount", "m"), cd("count", "Documents", "i")]),
  "health-payables": rs("Business Health: you owe by age", [cd("age", "Age"), cd("amount", "Amount", "m"), cd("count", "Documents", "i")]),
  "health-findings": rs("Business Health: what to look at", [cd("level", "Level"), cd("finding", "Finding"), cd("detail", "Detail"), cd("facts", "Facts")]),
  "health-outlook": rs("Business Health: next 30 days", [cd("date", "Date", "d"), cd("direction", "Direction"), cd("party", "Party"), cd("amount", "Amount", "m")]),
};
Object.assign(REPORT_SETS, SHEET_SETS);



export type ColumnSetting = { id: string; show: boolean; label?: string; width?: number; align?: ColAlign; fmt?: ColFmt };

export type ReportDesign = {
  v: 1;
  page: { paper: "A4" | "Letter"; orientation: "auto" | "portrait" | "landscape"; marginTopMm: number; marginSideMm: number; marginBottomMm: number };
  look: { accent: string; font: "noto" | "segoe" | "arial" | "tahoma" | "verdana" | "times"; sizePt: number; rows: "striped" | "plain" | "lined"; density: "normal" | "compact" | "roomy" };
  header: { logo: boolean; company: boolean; taxId: boolean; printedOn: boolean; printedBy: boolean; chips: boolean; tiles: boolean };
  footer: { text: string; pages: "x-of-y" | "x" | "none" };
  numbers: { decimals: "auto" | 0 | 1 | 2 | 3; style: "comma" | "space" | "plain" | "eu"; negative: "minus" | "brackets"; zero: "zero" | "blank" | "dash"; mark: "company" | "all" | "totals" | "none"; date: "dmy" | "dmy-short" | "ymd" | "mdy" };
  excel: { title: boolean; header: boolean; freeze: boolean; widths: boolean; formats: boolean; totals: boolean; filter: boolean };
  reports: Record<string, ColumnSetting[]>;
  /** Fix 748: the company's own saved looks (colour, font, row style, header and Excel switches) */
  saved?: SavedLook[];
};

export type SavedLook = { id: string; name: string; look: ReportDesign["look"]; header: ReportDesign["header"]; excel: ReportDesign["excel"] };

export const DEFAULT_FOOTER_TEXT = "{company} · {report} · {period}";

export const DEFAULT_REPORT_DESIGN: ReportDesign = {
  v: 1,
  page: { paper: "A4", orientation: "auto", marginTopMm: 14, marginSideMm: 13, marginBottomMm: 16 },
  look: { accent: "#0e7c7b", font: "noto", sizePt: 9.5, rows: "striped", density: "normal" },
  header: { logo: true, company: true, taxId: true, printedOn: true, printedBy: true, chips: true, tiles: true },
  footer: { text: DEFAULT_FOOTER_TEXT, pages: "x-of-y" },
  numbers: { decimals: "auto", style: "comma", negative: "minus", zero: "zero", mark: "company", date: "dmy" },
  excel: { title: true, header: true, freeze: true, widths: true, formats: true, totals: true, filter: true },
  reports: {},
};

const FONT_STACKS: Record<ReportDesign["look"]["font"], string> = {
  noto: '"Noto Sans", "Noto Naskh Arabic", Arial, Helvetica, sans-serif',
  segoe: '"Segoe UI", "Noto Sans", "Noto Naskh Arabic", Arial, sans-serif',
  arial: 'Arial, Helvetica, "Noto Naskh Arabic", sans-serif',
  tahoma: 'Tahoma, "Noto Sans", "Noto Naskh Arabic", Arial, sans-serif',
  verdana: 'Verdana, "Noto Sans", "Noto Naskh Arabic", Arial, sans-serif',
  times: '"Times New Roman", Times, "Noto Naskh Arabic", serif',
};
export const FONT_CHOICES: ReadonlyArray<{ id: ReportDesign["look"]["font"]; label: string }> = [
  { id: "noto", label: "Noto Sans (built in)" },
  { id: "segoe", label: "Segoe UI" },
  { id: "arial", label: "Arial" },
  { id: "tahoma", label: "Tahoma" },
  { id: "verdana", label: "Verdana" },
  { id: "times", label: "Times New Roman" },
];
export const fontStack = (font: ReportDesign["look"]["font"]) => FONT_STACKS[font] ?? FONT_STACKS.noto;

const pick = <T extends string | number>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(value as T) ? (value as T) : fallback);
const flag = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
const num = (value: unknown, min: number, max: number, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const FORMATS: readonly ColFmt[] = ["auto", "money", "number", "int", "date", "text"];
const ALIGNS: readonly ColAlign[] = ["auto", "left", "right", "center"];

/** A colour as #rrggbb; anything else gives the standard accent. */
export function safeAccent(value: unknown): string {
  const text = String(value ?? "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(text) ? text.toLowerCase() : DEFAULT_REPORT_DESIGN.look.accent;
}

/** Cleans one report's saved columns against the columns that report really has. Known ids only, no repeats, new columns at the end, at least one shown. */
export function normalizeColumnSettings(reportKey: string, saved: unknown): ColumnSetting[] | null {
  const set = REPORT_SETS[reportKey];
  if (!set || !Array.isArray(saved)) return null;
  const known = new Map(set.columns.map((c) => [c.id, c]));
  const out: ColumnSetting[] = [];
  for (const raw of saved) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const id = String(r.id ?? "");
    if (!known.has(id) || out.some((c) => c.id === id)) continue;
    const item: ColumnSetting = { id, show: flag(r.show, true) };
    const label = typeof r.label === "string" ? r.label.trim().slice(0, 40) : "";
    if (label && label !== known.get(id)!.label) item.label = label;
    if (r.width != null && r.width !== "") {
      const width = Number(r.width);
      if (Number.isFinite(width) && width >= 4 && width <= 60) item.width = Math.round(width * 10) / 10;
    }
    if (ALIGNS.includes(r.align as ColAlign) && r.align !== "auto") item.align = r.align as ColAlign;
    if (FORMATS.includes(r.fmt as ColFmt) && r.fmt !== "auto") item.fmt = r.fmt as ColFmt;
    out.push(item);
  }
  for (const c of set.columns) if (!out.some((x) => x.id === c.id)) out.push({ id: c.id, show: false });
  if (!out.some((c) => c.show)) {
    const first = out.find((c) => known.get(c.id)!.on) ?? out[0];
    if (first) first.show = true;
  }
  return out;
}

/** Same as normalizeReportDesign, used for the parts of a saved look. */
function normalizeReportDesignCore(input: unknown): ReportDesign {
  return normalizeReportDesign(input && typeof input === "object" ? { ...(input as object), saved: undefined } : input);
}

/** The saved text (or object) as a complete design: every missing or wrong value falls back to the standard one. */
export function normalizeReportDesign(input: unknown): ReportDesign {
  let raw: unknown = input;
  if (typeof input === "string") {
    try {
      raw = input.trim() ? JSON.parse(input) : null;
    } catch {
      raw = null;
    }
  }
  const d = DEFAULT_REPORT_DESIGN;
  const o = raw && typeof raw === "object" ? (raw as Record<string, Record<string, unknown>>) : {};
  const page = o.page ?? {};
  const look = o.look ?? {};
  const header = o.header ?? {};
  const footer = o.footer ?? {};
  const numbers = o.numbers ?? {};
  const excel = o.excel ?? {};
  const decimalsRaw = numbers.decimals === "auto" || numbers.decimals == null ? "auto" : Number(numbers.decimals);
  const reports: Record<string, ColumnSetting[]> = {};
  const savedReports = (raw as { reports?: unknown } | null)?.reports;
  if (savedReports && typeof savedReports === "object") {
    for (const key of Object.keys(savedReports as object)) {
      const cleaned = normalizeColumnSettings(key, (savedReports as Record<string, unknown>)[key]);
      if (cleaned) reports[key] = cleaned;
    }
  }
  const savedLooks = cleanSavedLooks((raw as { saved?: unknown } | null)?.saved);
  const footerText = typeof footer.text === "string" ? footer.text.slice(0, 200) : d.footer.text;
  return {
    v: 1,
    page: {
      paper: pick(page.paper, ["A4", "Letter"] as const, d.page.paper),
      orientation: pick(page.orientation, ["auto", "portrait", "landscape"] as const, d.page.orientation),
      marginTopMm: num(page.marginTopMm, 6, 30, d.page.marginTopMm),
      marginSideMm: num(page.marginSideMm, 6, 30, d.page.marginSideMm),
      marginBottomMm: num(page.marginBottomMm, 8, 30, d.page.marginBottomMm),
    },
    look: {
      accent: safeAccent(look.accent),
      font: pick(look.font, ["noto", "segoe", "arial", "tahoma", "verdana", "times"] as const, d.look.font),
      sizePt: num(look.sizePt, 7.5, 12, d.look.sizePt),
      rows: pick(look.rows, ["striped", "plain", "lined"] as const, d.look.rows),
      density: pick(look.density, ["normal", "compact", "roomy"] as const, d.look.density),
    },
    header: {
      logo: flag(header.logo, d.header.logo),
      company: flag(header.company, d.header.company),
      taxId: flag(header.taxId, d.header.taxId),
      printedOn: flag(header.printedOn, d.header.printedOn),
      printedBy: flag(header.printedBy, d.header.printedBy),
      chips: flag(header.chips, d.header.chips),
      tiles: flag(header.tiles, d.header.tiles),
    },
    footer: { text: footerText, pages: pick(footer.pages, ["x-of-y", "x", "none"] as const, d.footer.pages) },
    numbers: {
      decimals: decimalsRaw === "auto" ? "auto" : pick(decimalsRaw, [0, 1, 2, 3] as const, "auto" as never),
      style: pick(numbers.style, ["comma", "space", "plain", "eu"] as const, d.numbers.style),
      negative: pick(numbers.negative, ["minus", "brackets"] as const, d.numbers.negative),
      zero: pick(numbers.zero, ["zero", "blank", "dash"] as const, d.numbers.zero),
      mark: pick(numbers.mark, ["company", "all", "totals", "none"] as const, d.numbers.mark),
      date: pick(numbers.date, ["dmy", "dmy-short", "ymd", "mdy"] as const, d.numbers.date),
    },
    excel: {
      title: flag(excel.title, d.excel.title),
      header: flag(excel.header, d.excel.header),
      freeze: flag(excel.freeze, d.excel.freeze),
      widths: flag(excel.widths, d.excel.widths),
      formats: flag(excel.formats, d.excel.formats),
      totals: flag(excel.totals, d.excel.totals),
      filter: flag(excel.filter, d.excel.filter),
    },
    reports,
    ...(savedLooks.length ? { saved: savedLooks } : {}),
  };
}

export const MAX_SAVED_LOOKS = 8;

/** Own saved looks from a saved design: each one cleaned like a design's look, header and Excel switches; unique names, at most 8. */
function cleanSavedLooks(input: unknown): SavedLook[] {
  if (!Array.isArray(input)) return [];
  const out: SavedLook[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const name = String(r.name ?? "").trim().slice(0, 30);
    if (!name || out.some((x) => x.name.toLowerCase() === name.toLowerCase())) continue;
    // a look is cleaned by running it through the design rules
    const clean = normalizeReportDesignCore({ look: r.look, header: r.header, excel: r.excel });
    const id = String(r.id ?? "").replace(/[^a-z0-9-]/gi, "").slice(0, 24) || `look-${out.length + 1}`;
    out.push({ id: out.some((x) => x.id === id) ? `${id}-${out.length + 1}` : id, name, look: clean.look, header: clean.header, excel: clean.excel });
    if (out.length >= MAX_SAVED_LOOKS) break;
  }
  return out;
}

/** The text saved in the settings row. A design equal to the standard one is saved as an empty text. */
export function reportDesignToText(design: ReportDesign): string {
  const clean = normalizeReportDesign(design);
  return JSON.stringify(clean) === JSON.stringify(DEFAULT_REPORT_DESIGN) ? "" : JSON.stringify(clean);
}

// ---- Fix 747: look presets and copying the columns of one report to others ----------------------------------------------------

export type DesignPreset = { id: string; label: string; note: string; look: Partial<ReportDesign["look"]>; header?: Partial<ReportDesign["header"]>; excel?: Partial<ReportDesign["excel"]> };

/** Ready-made looks. A preset changes only the look, header and Excel switches; page, numbers, footer text and the columns stay as they are. */
export const DESIGN_PRESETS: readonly DesignPreset[] = [
  { id: "standard", label: "Standard", note: "Teal accent, striped rows.", look: { accent: "#0e7c7b", font: "noto", sizePt: 9.5, rows: "striped", density: "normal" } },
  { id: "formal", label: "Formal", note: "Navy, Times, ruled rows.", look: { accent: "#1f4e8c", font: "times", sizePt: 10, rows: "lined", density: "normal" } },
  { id: "compact", label: "Compact", note: "Small text and tight rows: more rows per page.", look: { accent: "#0e7c7b", font: "arial", sizePt: 8.5, rows: "lined", density: "compact" } },
  { id: "ink-saver", label: "Ink saver", note: "Grey, plain rows, no logo and no tiles.", look: { accent: "#333333", font: "arial", sizePt: 9.5, rows: "plain", density: "normal" }, header: { logo: false, tiles: false } },
  { id: "roomy", label: "Roomy", note: "Larger text and space, for short reports.", look: { accent: "#7a2e4f", font: "segoe", sizePt: 10.5, rows: "striped", density: "roomy" } },
];

/** The design with the look of a preset (everything else kept). */
export function applyDesignPreset(design: ReportDesign, presetId: string): ReportDesign {
  const preset = DESIGN_PRESETS.find((p) => p.id === presetId);
  if (!preset) return design;
  const base = presetId === "standard" ? { header: DEFAULT_REPORT_DESIGN.header, excel: DEFAULT_REPORT_DESIGN.excel } : { header: design.header, excel: design.excel };
  return normalizeReportDesign({
    ...design,
    look: { ...design.look, ...preset.look },
    header: { ...base.header, ...preset.header },
    excel: { ...base.excel, ...preset.excel },
  });
}

/** Save the design's current look under a name (the same name replaces the old one). Refused names / a full list return null. */
export function saveOwnLook(design: ReportDesign, name: string): ReportDesign | null {
  const clean = String(name ?? "").trim().slice(0, 30);
  if (!clean) return null;
  const list = [...(design.saved ?? [])];
  const at = list.findIndex((x) => x.name.toLowerCase() === clean.toLowerCase());
  if (at < 0 && list.length >= MAX_SAVED_LOOKS) return null;
  const item: SavedLook = { id: at >= 0 ? list[at]!.id : `look-${Date.now().toString(36)}`, name: clean, look: { ...design.look }, header: { ...design.header }, excel: { ...design.excel } };
  if (at >= 0) list[at] = item;
  else list.push(item);
  return normalizeReportDesign({ ...design, saved: list });
}

/** The design with the look of one of the company's own saved looks (page, numbers, footer text and columns kept). */
export function applyOwnLook(design: ReportDesign, id: string): ReportDesign {
  const found = (design.saved ?? []).find((x) => x.id === id);
  if (!found) return design;
  return normalizeReportDesign({ ...design, look: found.look, header: found.header, excel: found.excel });
}

export function deleteOwnLook(design: ReportDesign, id: string): ReportDesign {
  const rest = (design.saved ?? []).filter((x) => x.id !== id);
  return normalizeReportDesign({ ...design, saved: rest });
}

/** The columns a report shows now: the saved choice, else its standard columns. */
export function columnChoice(design: ReportDesign, reportKey: string): ColumnSetting[] {
  const set = REPORT_SETS[reportKey];
  if (!set) return [];
  const saved = design.reports[reportKey];
  if (saved) return saved.map((c) => ({ ...c }));
  return [...set.columns.filter((c) => c.on).map((c) => ({ id: c.id, show: true })), ...set.columns.filter((c) => !c.on).map((c) => ({ id: c.id, show: false }))];
}

/** How many columns two reports share (same id). Only these can be copied. */
export function sharedColumnCount(fromKey: string, toKey: string): number {
  const a = REPORT_SETS[fromKey];
  const b = REPORT_SETS[toKey];
  if (!a || !b || fromKey === toKey) return 0;
  const ids = new Set(a.columns.map((c) => c.id));
  return b.columns.filter((c) => ids.has(c.id)).length;
}

/**
 * Copy the column choices (shown, order, heading, width, alignment, format) of one report to others.
 * Only columns with the same id are copied; the other columns of the target keep their own choice and sit after the copied ones.
 * A target with no shared column is left alone.
 */
export function copyColumnChoices(design: ReportDesign, fromKey: string, toKeys: readonly string[]): { design: ReportDesign; copied: Record<string, number> } {
  const next = JSON.parse(JSON.stringify(design)) as ReportDesign;
  const copied: Record<string, number> = {};
  const source = columnChoice(design, fromKey);
  for (const toKey of toKeys) {
    if (sharedColumnCount(fromKey, toKey) === 0) continue;
    const own = columnChoice(design, toKey);
    const ownIds = new Set(own.map((c) => c.id));
    const fromOrder = source.filter((c) => ownIds.has(c.id)).map((c) => ({ ...c }));
    const copiedIds = new Set(fromOrder.map((c) => c.id));
    const rest = own.filter((c) => !copiedIds.has(c.id));
    next.reports[toKey] = [...fromOrder, ...rest];
    copied[toKey] = fromOrder.length;
  }
  // clean every changed report against its own columns (at least one shown, no repeats)
  for (const key of Object.keys(copied)) {
    const cleaned = normalizeColumnSettings(key, next.reports[key]);
    if (cleaned) next.reports[key] = cleaned;
    else delete next.reports[key];
  }
  return { design: next, copied };
}

// ---- the design of the open company (set once the window has read the settings) ----------------------------------------------

let active: ReportDesign = DEFAULT_REPORT_DESIGN;
let activeUser = "";

export function setActiveReportDesign(text: unknown): void {
  active = normalizeReportDesign(text);
}
export function activeReportDesign(): ReportDesign {
  return active;
}
/** The signed-in user's name, printed as "Printed by" on reports. */
export function setReportUser(name: unknown): void {
  activeUser = String(name ?? "").trim().slice(0, 60);
}
export function reportUser(): string {
  return activeUser;
}

// ---- columns -----------------------------------------------------------------------------------------------------------------

export type ResolvedColumn = { id: string; label: string; numeric: boolean; fmt: ColFmt; width?: number; align: Exclude<ColAlign, "auto"> };

/** The columns one report prints, in order: hidden ones left out, renamed headings, widths, alignment and format applied. */
export function resolveColumns(reportKey: string, design: ReportDesign = active, order?: readonly string[] | null): ResolvedColumn[] {
  const set = REPORT_SETS[reportKey];
  if (!set) return [];
  const defs = new Map(set.columns.map((c) => [c.id, c]));
  const saved = design.reports[reportKey];
  let list: ColumnSetting[];
  if (order && order.length) {
    // the choice made on the report screen of this PC: its ids and order, with the report's own headings / widths kept
    list = order.filter((id) => defs.has(id)).map((id) => saved?.find((c) => c.id === id) ?? { id, show: true });
    list = list.map((c) => ({ ...c, show: true }));
  } else if (saved) {
    list = saved.filter((c) => c.show);
  } else {
    list = set.columns.filter((c) => c.on).map((c) => ({ id: c.id, show: true }));
  }
  return list.map((c) => {
    const def = defs.get(c.id)!;
    const fmt: ColFmt = c.fmt ?? def.fmt ?? (def.numeric ? "money" : "text");
    const numeric = def.numeric || fmt === "money" || fmt === "number" || fmt === "int";
    const align: ResolvedColumn["align"] = c.align && c.align !== "auto" ? c.align : numeric ? "right" : "left";
    return { id: c.id, label: c.label || def.label, numeric, fmt, width: c.width, align };
  });
}

/** The standard statement columns of a report with the PC's own choice applied (ids in the statement's own naming). */
export function statementColumnsFor(reportKey: string, stored: StatementColumnId[] | null, design: ReportDesign = active): ResolvedColumn[] {
  return resolveColumns(reportKey, design, stored ? normalizeStatementColumns(stored) : null);
}

/** The ids the statement screen of the PC saved, or null when the PC has no own choice. */
export function storedStatementChoice(storage: Pick<Storage, "getItem"> | null | undefined, key = "sjmr.stmt-cols"): StatementColumnId[] | null {
  try {
    const raw = storage?.getItem(key);
    return raw ? normalizeStatementColumns(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

// ---- numbers and dates ------------------------------------------------------------------------------------------------------

/** The statement ids the print code uses ("type" is called "kind" in a row). */
export const rowKeyOf = (id: string) => (id === "type" ? "kind" : id);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function designDate(value: unknown, design: ReportDesign = active): string {
  const raw = String(value ?? "").slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return String(value ?? "");
  const [, y, mo, d] = m;
  switch (design.numbers.date) {
    case "dmy-short": return `${Number(d)} ${MONTHS[Number(mo) - 1] ?? mo} ${y}`;
    case "ymd": return `${y}-${mo}-${d}`;
    case "mdy": return `${mo}/${d}/${y}`;
    default: return `${d}/${mo}/${y}`;
  }
}

/**
 * A number as the design writes it. `decimals` is the books' own number of decimals; the design may choose 0 to 3.
 * Returns "" when the design hides a zero.
 */
export function designNumber(value: number, opts: { decimals: number; currency?: string | null; design?: ReportDesign; allowBlankZero?: boolean }): string {
  const design = opts.design ?? active;
  const d = design.numbers.decimals === "auto" ? opts.decimals : design.numbers.decimals;
  const rounded = Math.round((Number(value) || 0) * 10 ** d) / 10 ** d;
  if (rounded === 0 && opts.allowBlankZero !== false) {
    if (design.numbers.zero === "blank") return "";
    if (design.numbers.zero === "dash") return "–";
  }
  const base = new Intl.NumberFormat(amountLocale(opts.currency), { minimumFractionDigits: d, maximumFractionDigits: d }).format(Math.abs(rounded));
  const styled = applyStyle(base, design.numbers.style);
  if (rounded < 0) return design.numbers.negative === "brackets" ? `(${styled})` : `-${styled}`;
  return styled;
}

function applyStyle(text: string, style: ReportDesign["numbers"]["style"]): string {
  switch (style) {
    case "space": return text.replace(/,/g, " ");
    case "plain": return text.replace(/,/g, "");
    case "eu": return text.replace(/[,.]/g, (ch) => (ch === "," ? "." : ","));
    default: return text;
  }
}

/** Words in the footer text: {company} {report} {period} {user} {date}. Any other word stays as typed. */
export function expandFooter(text: string, parts: { company: string; report: string; period: string; user?: string; date?: string }): string {
  return text
    .replace(/\{company\}/g, parts.company)
    .replace(/\{report\}/g, parts.report)
    .replace(/\{period\}/g, parts.period)
    .replace(/\{user\}/g, parts.user ?? "")
    .replace(/\{date\}/g, parts.date ?? "")
    .replace(/\s*·\s*·\s*/g, " · ")
    .replace(/^[\s·]+|[\s·]+$/g, "");
}
