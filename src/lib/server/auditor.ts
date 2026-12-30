import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql } from "@/lib/app-db";
import { requireModule } from "@/lib/staff";
import { hasPerm, type ModuleKey } from "@/lib/permissions";
import { isModuleEnabled } from "@/lib/module-flags";
import { checkAuditTables, netLineVatRounding, type AuditTables, type AuditCoverage } from "@/lib/auditor-check";
import { isQuickBooksFigure, quickBooksDocKeys } from "@/lib/auditor-check";
import { checkTaxTables, TAX_CHECK_TABLES } from "@/lib/tax/check";
import { scopeIssues } from "@/lib/tax/gst-integrity-db";
import { issueText } from "@/lib/tax/gst-integrity";
import { resolveRegime } from "@/lib/tax/meta";
import { usesComponentTax } from "@/lib/gst-context";
import { idKeyedTables, stableRowOrder } from "@/lib/id-keyed-tables";
import { joinTableParts, tablePartsSql, type TablePart } from "@/lib/table-parts";

const INPUTS: { table: string; columns: string; module: ModuleKey; label: string }[] = [
  { table: "vouchers", columns: "id entry_no voucher_date source_type source_id status voucher_type journal_kind reversal_of reversed_by replaced_by", module: "journals", label: "All journal headers and reversal links" },
  { table: "voucher_lines", columns: "id voucher_id account_code account_name party_id party_type debit credit", module: "journals", label: "All journal lines and double entry" },
  { table: "accounts", columns: "id code name type report_group account_kind", module: "accounts", label: "Chart of accounts and Trial Balance" },
  { table: "invoices", columns: "id invoice_no invoice_date customer_id status subtotal discount vat_amount total_amount vat_kind vat_rate_pct round_off_amount paid_amount credit_amount balance payment_method notes", module: "invoices", label: "Sales invoices" },
  { table: "invoice_items", columns: "id invoice_id amount vat_amount tax_rate_value sort_order description quantity unit_price", module: "invoices", label: "Sales invoice tax lines" },
  { table: "purchases", columns: "id purchase_no supplier_inv_no purchase_date supplier_id status subtotal discount vat_amount total_amount vat_kind vat_rate_pct round_off_amount paid_amount debit_amount balance payment_method itc_blocked notes", module: "purchases", label: "Purchase bills" },
  { table: "purchase_items", columns: "id purchase_id amount vat_amount tax_rate_value sort_order description", module: "purchases", label: "Purchase tax lines" },
  { table: "customers", columns: "id customer_code balance", module: "customers", label: "Customer references" },
  { table: "suppliers", columns: "id supplier_code balance", module: "vendors", label: "Vendor references" },
  { table: "receipts", columns: "id receipt_no customer_id status amount discount_amount pdc_status pdc_status_jv_id cheque_no", module: "receipts", label: "Customer receipts" },
  { table: "receipt_allocations", columns: "id receipt_id invoice_id amount", module: "receipts", label: "Receipt allocations" },
  { table: "vendor_payments", columns: "id payment_no supplier_id status amount discount_amount pdc_status pdc_status_jv_id cheque_no", module: "vendorPayments", label: "Vendor payments" },
  { table: "vendor_payment_allocations", columns: "id payment_id purchase_id amount", module: "vendorPayments", label: "Vendor payment allocations" },
  { table: "credit_notes", columns: "id credit_note_no invoice_id customer_id status amount vat_amount round_off_amount notes", module: "creditNotes", label: "Customer credit notes" },
  { table: "debit_notes", columns: "id debit_note_no purchase_id supplier_id status amount vat_amount round_off_amount notes", module: "debitNotes", label: "Vendor debit notes" },
  { table: "proformas", columns: "id proforma_no proforma_date subtotal discount vat_amount total_amount vat_rate_pct", module: "proformas", label: "Proforma tax headers" },
  { table: "proforma_items", columns: "id proforma_id amount vat_amount tax_rate_value sort_order description", module: "proformas", label: "Proforma tax lines" },
  { table: "quotations", columns: "id quotation_no quotation_date subtotal discount vat_amount total_amount vat_rate_pct", module: "quotations", label: "Quotation tax headers" },
  { table: "quotation_items", columns: "id quotation_id amount vat_amount tax_rate_value sort_order description", module: "quotations", label: "Quotation tax lines" },
  { table: "items", columns: "id code stock_qty", module: "inventory", label: "Negative inventory quantities" },
  { table: "stock_movements", columns: "id item_id", module: "inventory", label: "Stock movement item references" },
  { table: "tax_return_settlements", columns: "id journal_id voided_at settlement_id reference", module: "reports", label: "Tax submission journal links" },
  { table: "tax_return_payments", columns: "id journal_id voided_at settlement_id reference", module: "reports", label: "Tax payment journal links" },
  { table: "tax_return_adjustments", columns: "id journal_id voided_at settlement_id reference", module: "reports", label: "Tax adjustment journal links" },
];

/** Areas this audit has no check for. A clean result says nothing about them. */
export const NOT_CHECKED_AREAS: Array<{ name: string; detail: string }> = [
  { name: "Payroll: source amounts against journals", detail: "Salary, advances and payments are included in the Trial Balance only; their amounts are not compared with the payroll records." },
  { name: "Job costing and job billing", detail: "Job cost and billing reconciliation is not part of this audit." },
  { name: "Fixed assets and depreciation schedules", detail: "Asset registers and depreciation are not recomputed here." },
  { name: "Year-end closing history", detail: "Closing journals and period locks are not verified here (use Year-End Closing)." },
  { name: "Detailed stock valuation", detail: "Only negative quantities and orphan movements are checked; FIFO / average cost and the stock ledger value are not." },
];

/** All source rows come from one SELECT / database snapshot. No ensure-schema, save or repair calls. */
export const runFullAudit = createServerFn({ method: "GET", name: "auditor.runFullAudit" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "logs", "view");
    await requireModule(sql, context.userId, "reports", "view");
    const schema = await sql.query<{ table_name: string; columns: string[] }>(
      `select c.relname as table_name, array_agg(a.attname::text) as columns
         from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
         join pg_catalog.pg_attribute a on a.attrelid = c.oid
        where n.nspname = 'public' and c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped
        group by c.relname`,
    );
    const available = new Map(schema.map(r => [r.table_name, new Set(r.columns)]));
    const coverage: AuditCoverage[] = [];
    const selected: typeof INPUTS = [];
    for (const input of INPUTS) {
      const allowed = hasPerm(staff.permissions, input.module, "view", staff.role) && (staff.role === "SUPERADMIN" || isModuleEnabled(undefined, input.module));
      if (!allowed) coverage.push({ name: input.label, status: "restricted", rows: 0, detail: "Existing permission or licence does not allow this section." });
      else if (!available.has(input.table)) coverage.push({ name: input.label, status: "unavailable", rows: 0, detail: `Required table ${input.table} is not available in these books.` });
      else { selected.push(input); coverage.push({ name: input.label, status: "checked", rows: 0, detail: "Read in the same database snapshot." }); }
    }
    // Only fields used by the audit enter its single snapshot. Keep the full tables, including history, out of JSON.
    const idKeyed = await idKeyedTables(sql);
    const names: string[] = [];
    const aggregate = (name: string, columns: string, condition = "") => {
      const projected = columns.split(" ").filter(column => available.get(name)?.has(column)).join(", ");
      if (!projected) throw new Error(`Audit snapshot cannot read columns for ${name}.`);
      const order = idKeyed.has(name) && available.get(name)?.has("id") ? "r.id" : stableRowOrder("r", name, idKeyed);
      names.push(name);
      return tablePartsSql(name, `select ${projected} from ${name} ${condition}`, order);
    };
    const fields = selected.map(input => aggregate(input.table, input.columns));
    const ae = resolveRegime(undefined) === "AE";
    if (ae && available.has("credit_note_items") && selected.some(input => input.table === "credit_notes")) {
      fields.push(aggregate("credit_note_items", "id credit_note_id amount vat_amount sort_order"));
    }
    // Include only tax details whose source module this user may view, in the same snapshot as its journal.
    const taxTypes = [{ table: "invoices", type: "invoice" }, { table: "purchases", type: "purchase" }].filter(d => selected.some(input => input.table === d.table)).map(d => `'${d.type}'`);
    if (usesComponentTax() && available.has("document_tax") && taxTypes.length) {
      fields.push(aggregate("document_tax", "id doc_type doc_id line_id component direction recoverable amount", `where line_id is null and doc_type in (${taxTypes.join(",")})`));
    }
    // Fix 925: still one statement = one snapshot, but in parts. The first row only carries the time.
    const rows = await sql.query<TablePart & { generated_at?: string }>(
      ["select '' as table_name, 0 as part, '[]'::jsonb as data, current_timestamp::text as generated_at", ...fields.map((field) => `select p.*, null::text from (${field}) p`)].join(" union all "),
    );
    const generatedAt = rows.find((row) => row.table_name === "")?.generated_at;
    if (!generatedAt) throw new Error("The audit snapshot could not be read. No check result was produced.");
    let tables: AuditTables;
    try { tables = joinTableParts(rows.filter((row) => row.table_name !== ""), names) as AuditTables; }
    catch (err) { throw new Error(`The audit snapshot could not be read. No check result was produced. ${err instanceof Error ? err.message : ""}`.trim(), { cause: err }); }
    for (let i = 0; i < INPUTS.length; i++) if (coverage[i].status === "checked") {
      const data = tables[INPUTS[i].table];
      if (!Array.isArray(data)) throw new Error(`Audit snapshot is incomplete: ${INPUTS[i].table}.`);
      coverage[i].rows = data.length;
    }
    const result = checkAuditTables(tables, coverage, generatedAt);
    const payrollSources: Record<string, ModuleKey> = { EmployeeAdvance: "advances", PayrollRun: "payroll", EmployeePayment: "employeePayments" };
    const hiddenJournals = new Set((tables.vouchers || []).filter(v => {
      const module = payrollSources[String(v.source_type)];
      return module && !(hasPerm(staff.permissions, module, "view", staff.role) && (staff.role === "SUPERADMIN" || isModuleEnabled(undefined, module)));
    }).map(v => String(v.id)));
    if (hiddenJournals.size) {
      result.journals = result.journals.filter(j => !hiddenJournals.has(j.id));
      result.findings = result.findings.map(f => hiddenJournals.has(f.id) ? { ...f, id: "", reference: "Restricted journal", detail: "A restricted payroll journal needs review by an authorized user." } : f);
      result.coverage.push({ name: "Restricted payroll journal details", status: "restricted", rows: hiddenJournals.size, detail: "Aggregate accounting controls include these journals; individual journal details and source links are hidden by existing payroll permissions." });
    }
    if (TAX_CHECK_TABLES.every(name => Array.isArray(tables[name]))) {
      const tax = checkTaxTables(tables, { aeEInvoiceAmounts: ae });
      result.coverage.push({ name: "Saved document tax versus existing tax engine and journals", status: "checked", rows: tax.documents, detail: `${tax.regime} · ${tax.packVersion}. ${tax.summary.reduce((sum, s) => sum + s.skipped, 0)} documents skipped by the existing tax checker; review its scope.` });
      if (tax.einvoiceAmounts) {
        const { checked, unavailable } = tax.einvoiceAmounts;
        result.coverage.push({ name: "UAE PINT AE monetary rules", status: "checked", rows: checked, detail: "Issued invoices and itemised linked credit notes. Checks the saved amounts, VAT by rate and exact payable against the e-invoice rules. Party data, XML validation and provider submission are checked on the individual document." });
        if (unavailable) result.coverage.push({ name: "UAE PINT AE monetary inputs missing", status: "unavailable", rows: unavailable, detail: "Some documents did not have the saved lines or invoice link needed for the e-invoice amount check." });
      }
      const supplierNumbers = new Map((tables.purchases || []).map(p => [String(p.id), String(p.supplier_inv_no || "").trim() || "Supplier number not recorded"]));
      const netted = netLineVatRounding(tax.differences);
      if (netted.cancelled) result.coverage.push({ name: "Line VAT rounding that cancels within its document", status: "checked", rows: netted.cancelled, detail: "Line VAT differences of 0.01 that net to zero inside a document whose VAT total matches the engine are not listed as findings." });
      const qbDocs = quickBooksDocKeys(tables);
      for (const d of netted.kept) result.findings.push({ severity: d.severity === "material" && !isQuickBooksFigure(d, qbDocs) ? "error" : "warning", check: isQuickBooksFigure(d, qbDocs) ? `Tax: ${d.field} (QuickBooks rounding / own figure)` : `Tax: ${d.field}`, type: d.docType, id: d.docId, reference: d.docType === "purchase" ? supplierNumbers.get(d.docId) || "Supplier number not recorded" : d.docNo, detail: d.stored == null && d.expected == null ? d.note : `${d.note} Stored ${String(d.stored)}; expected ${String(d.expected)}.` });
      if (tax.summary.some(s => s.skipped > 0)) result.coverage.push({ name: "Tax documents skipped by the engine", status: "unavailable", rows: tax.summary.reduce((sum,s) => sum + s.skipped, 0), detail: "These documents were not recalculated; review legacy tax data." });
    } else result.coverage.push({ name: "Saved document tax versus tax engine", status: "unavailable", rows: 0, detail: "Tax verification needs all its source tables and their existing permissions. No missing input was treated as an empty table." });
    // India GST: the saved tax rows of every document against its components, places of supply and totals (the same check the returns use).
    if (usesComponentTax()) {
      try {
        const gst = await scopeIssues(sql, "1900-01-01", "2999-12-31");
        for (const i of gst.issues) result.findings.push({ severity: "error", check: "GST: saved tax detail", type: i.docType, id: i.id, reference: i.number, detail: issueText(i) });
        result.coverage.push({ name: "India GST tax detail of documents", status: "checked", rows: gst.checked, detail: "Component totals, tax type against place of supply, lines against header and totals (GST integrity check)." });
      } catch (err) {
        result.coverage.push({ name: "India GST tax detail of documents", status: "unavailable", rows: 0, detail: err instanceof Error ? err.message : "The GST check could not run." });
      }
    }
    for (const area of NOT_CHECKED_AREAS) result.coverage.push({ name: area.name, status: "notChecked", rows: 0, detail: area.detail });
    result.errors = result.findings.filter(f => f.severity === "error").length;
    result.warnings = result.findings.length - result.errors;
    result.incomplete = result.coverage.filter(c => c.status !== "checked" && c.status !== "notChecked").length;
    result.notCovered = result.coverage.filter(c => c.status === "notChecked").length;
    result.status = result.incomplete ? "Incomplete — review coverage" : result.errors ? "Errors found" : result.warnings ? "Review warnings" : "No issues found by these checks";
    return result;
  });
