import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import { requireModule } from "@/lib/staff";
import type { Sql } from "@/lib/db";
import { money } from "@/lib/money";
import { usesComponentTax } from "@/lib/gst-context";
import { buildGstReportSet } from "@/lib/tax/packs/in/gst-reports";
import { buildGstr1, buildGstr3b, buildItcRows, noteLinesFromGroups, noteLinesFromItems, noteLinesWithStored } from "@/lib/tax/packs/in/gstr";
import { invoiceLines, isoDay, loadGstData, noteComponents, noteItemRows } from "@/lib/tax/gst-data";
import { documentIssues, GstBlockedError } from "@/lib/tax/gst-integrity-db";
import { issueText, type IntegrityIssue } from "@/lib/tax/gst-integrity";
import { buildIrnJson, irnProblems, type IrnInput, type IrnItem } from "@/lib/tax/packs/in/irn";
import { buildEwayFile, ewayFileProblems, ewayFileSchemaProblems, type EwayTransport } from "@/lib/tax/packs/in/eway-file";

const NOT_INDIA = "GST returns and e-invoice files are only for an India GST company.";

function requireIndia() {
  if (!usesComponentTax()) throw new Error(NOT_INDIA);
}

export { GstBlockedError } from "@/lib/tax/gst-integrity-db";

export const gstReturns = createServerFn({ method: "GET", name: "gst-returns.gstReturns" })
  .middleware([authMiddleware])
  .validator((d: { from: string; to: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "gstReturns", "view");
    requireIndia();
    const from = String(data.from || "");
    const to = String(data.to || "");
    if (!from || !to || from > to) throw new Error("Choose a valid date range");
    let loaded: Awaited<ReturnType<typeof loadGstData>>;
    try {
      loaded = await loadGstData(sql, from, to);
    } catch (err) {
      // blocked: structured issues, no filing payload at all
      if (err instanceof GstBlockedError) return { blocked: true as const, from, to, message: err.message, issues: err.issues.map((i) => ({ ...i, text: issueText(i) })) };
      throw err;
    }
    if (!loaded.company.gstin) throw new Error("Enter the company GSTIN in Settings, Company first.");
    const gstr1 = buildGstr1({ gstin: loaded.company.gstin, stateCode: loaded.company.stateCode, from, to, docs: loaded.sales, cancelledInvoices: loaded.cancelled });
    const gstr3b = buildGstr3b({ stateCode: loaded.company.stateCode, from, to, sales: loaded.sales, purchases: loaded.purchases });
    return {
      blocked: false as const,
      company: loaded.company, from, to, gstr1, gstr3b, itc: buildItcRows(loaded.purchases),
      warnings: [...loaded.warnings, ...gstr1.warnings, ...gstr3b.warnings],
      counts: { invoices: loaded.sales.filter((s) => s.kind === "INV").length, creditNotes: loaded.sales.filter((s) => s.kind === "CRN").length, bills: loaded.purchases.filter((p) => p.kind === "BILL").length, debitNotes: loaded.purchases.filter((p) => p.kind === "DBN").length },
    };
  });

/** The GST reports of the Reports screen: the same validated documents and builders as the returns, shown as registers and summaries. */
export const gstReports = createServerFn({ method: "GET", name: "gst-returns.gstReports" })
  .middleware([authMiddleware])
  .validator((d: { from: string; to: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "gstReturns", "view");
    requireIndia();
    const from = String(data.from || "");
    const to = String(data.to || "");
    if (!from || !to || from > to) throw new Error("Choose a valid date range");
    let loaded: Awaited<ReturnType<typeof loadGstData>>;
    try {
      loaded = await loadGstData(sql, from, to);
    } catch (err) {
      if (err instanceof GstBlockedError) return { blocked: true as const, from, to, message: err.message, issues: err.issues.map((i) => ({ ...i, text: issueText(i) })) };
      throw err;
    }
    const gstr1 = buildGstr1({ gstin: loaded.company.gstin, stateCode: loaded.company.stateCode, from, to, docs: loaded.sales, cancelledInvoices: loaded.cancelled });
    const gstr3b = buildGstr3b({ stateCode: loaded.company.stateCode, from, to, sales: loaded.sales, purchases: loaded.purchases });
    return {
      blocked: false as const,
      from, to, company: loaded.company,
      warnings: [...loaded.warnings, ...gstr1.warnings, ...gstr3b.warnings],
      reports: buildGstReportSet({ sales: loaded.sales, purchases: loaded.purchases, gstr1, gstr3b }),
    };
  });

/** The e-invoice file of a saved invoice or credit note, or the reasons it cannot be built. */
export const irnFile = createServerFn({ method: "GET", name: "gst-returns.irnFile" })
  .middleware([authMiddleware])
  .validator((d: { kind: "invoice" | "credit-note"; id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, data.kind === "invoice" ? "invoices" : "creditNotes", "view");
    requireIndia();
    const built = await buildIrnForDoc(sql, data);
    return { fileName: built.fileName, problems: built.problems, json: built.json, blocked: built.blocked };
  });

/** The e-way bill file (manual upload on the e-way bill portal) of a saved invoice. Needs no IRN. */
export const ewayFile = createServerFn({ method: "GET", name: "gst-returns.ewayFile" })
  .middleware([authMiddleware])
  .validator((d: { id: string } & EwayTransport) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "view");
    requireIndia();
    const built = await buildIrnForDoc(sql, { kind: "invoice", id: data.id });
    const doc = built.doc;
    const total = doc ? Number(((doc.ValDtls as Record<string, unknown>) || {}).TotInvVal) || 0 : 0;
    const problems = built.doc ? ewayFileProblems(doc, data, total) : built.problems;
    const safe = built.number.replace(/[^A-Za-z0-9._-]+/g, "-");
    if (problems.length || !doc) return { fileName: `${safe}-ewaybill.json`, problems, json: "", warnings: [] as string[] };
    const file = buildEwayFile(doc, data);
    const schema = ewayFileSchemaProblems(file);
    if (schema.length) return { fileName: `${safe}-ewaybill.json`, problems: schema, json: "", warnings: [] as string[] };
    const warnings: string[] = [];
    if (total <= 50000) warnings.push("The invoice value is ₹50,000 or less: an e-way bill is not required for it unless the law of your state says so.");
    if (!String((file.billLists as Array<Record<string, unknown>>)[0].vehicleNo || "") && Number(data.mode || 1) === 1) warnings.push("No vehicle number: fill Part B (vehicle) on the portal before the goods move.");
    return { fileName: `${safe}-ewaybill.json`, problems: [] as string[], json: JSON.stringify(file, null, 2), warnings };
  });

/** Fix 362: the e-invoice of one saved India document: the file text for the download and the object the portal API takes. */
export async function buildIrnForDoc(sql: Sql, data: { kind: "invoice" | "credit-note"; id: string }): Promise<{ fileName: string; problems: string[]; json: string; blocked: boolean; doc: Record<string, unknown> | null; number: string }> {
  {
    const company = (await sql.query<Record<string, unknown>>("select company_name, legal_name, vat_trn, state_code, address, city, pincode from settings where id = 'company'"))[0] || {};
    const seller = {
      gstin: asStr(company.vat_trn), name: asStr(company.legal_name) || asStr(company.company_name), address: asStr(company.address),
      city: asStr(company.city), pin: asStr(company.pincode), stateCode: asStr(company.state_code),
    };
    const isInvoice = data.kind === "invoice";
    const head = (await sql.query<Record<string, unknown>>(
      isInvoice
        ? `select i.id, i.invoice_no as no, i.invoice_date as date, i.round_off_amount, i.total_amount as total, coalesce(i.vat_kind, 'STANDARD') as vat_kind, i.customer_id, p.code as pos
           from invoices i left join places_of_supply p on p.id = i.place_of_supply_id where i.id = $1`
        : `select cn.id, cn.credit_note_no as no, cn.credit_date as date, cn.round_off_amount, cn.amount, cn.vat_amount, cn.invoice_id, cn.customer_id, p.code as pos
           from credit_notes cn left join places_of_supply p on p.id = cn.place_of_supply_id where cn.id = $1`,
      [data.id],
    ))[0];
    if (!head) throw new Error("Document not found");
    // Fix 88: the document (and, for a note, its linked invoice) is validated on its own, whether or not the returns page was opened.
    const integrity: IntegrityIssue[] = [...(await documentIssues(sql, isInvoice ? "invoice" : "credit_note", asStr(head.id)))];
    if (!isInvoice && head.invoice_id) integrity.push(...(await documentIssues(sql, "invoice", asStr(head.invoice_id))));
    // Fix 100: export and SEZ e-invoices have their own schema parts (shipping, country); they are not built.
    const supplyOf = (await sql.query<Record<string, unknown>>("select supply_type from invoices where id = $1", [isInvoice ? asStr(head.id) : asStr(head.invoice_id)]).catch(() => []))[0];
    if (asStr(supplyOf?.supply_type)) {
      const name = asStr(head.no).replace(/[^A-Za-z0-9._-]+/g, "-");
      return { fileName: `${name}-einvoice.json`, problems: ["Export and SEZ e-invoices are not built in this program. Use the portal for this document."], json: "", blocked: true, doc: null, number: asStr(head.no) };
    }
    if (integrity.length) {
      const name = asStr(head.no).replace(/[^A-Za-z0-9._-]+/g, "-");
      return { fileName: `${name}-einvoice.json`, problems: integrity.map(issueText), json: "", blocked: true, doc: null, number: asStr(head.no) };
    }
    const cust = (await sql.query<Record<string, unknown>>(
      "select c.name, c.trn, c.address, c.city, c.pincode, p.code as state from customers c left join places_of_supply p on p.id = c.place_of_supply_id where c.id = $1",
      [asStr(head.customer_id)],
    ))[0] || {};
    const invoiceId = isInvoice ? asStr(head.id) : asStr(head.invoice_id);
    const preceding = !isInvoice && invoiceId
      ? (await sql.query<Record<string, unknown>>("select invoice_no, invoice_date, coalesce(vat_kind, 'STANDARD') as vat_kind from invoices where id = $1", [invoiceId]))[0]
      : undefined;
    let items: IrnItem[];
    const itemRows = invoiceId
      ? await sql.query<Record<string, unknown>>(
          `select ii.id, ii.description, ii.quantity, ii.unit_price, ii.amount, coalesce(nullif(ii.unit_label, ''), it.unit) as unit, it.hsn_code, it.is_service
           from invoice_items ii left join items it on it.id = ii.item_id where ii.invoice_id = $1 order by ii.sort_order, ii.id`,
          [invoiceId],
        )
      : [];
    const lineMap = await invoiceLines(sql, invoiceId ? [invoiceId] : []);
    const lines = lineMap.get(invoiceId) || [];
    const raw = itemRows.map((r, i) => {
      const l = lines[i];
      const taxable = l ? l.taxable : asNum(r.amount);
      return {
        description: asStr(r.description), isService: r.is_service === true, hsn: asStr(r.hsn_code), qty: asNum(r.quantity), unit: asStr(r.unit),
        unitPrice: asNum(r.unit_price), gross: asNum(r.amount), discount: money(asNum(r.amount) - taxable), taxable,
        ratePct: l ? l.ratePct : 0, igst: l ? l.igst : 0, cgst: l ? l.cgst : 0, sgst: l ? l.sgst : 0,
      } as IrnItem;
    });
    let roundOff = asNum(head.round_off_amount);
    if (isInvoice) items = raw;
    else {
      const vat = asNum(head.vat_amount);
      const net = money(asNum(head.amount) - vat - roundOff);
      const storedParts = await noteComponents(sql, "credit_note", [asStr(head.id)]);
      const stored = storedParts.get(asStr(head.id)) || { igst: 0, cgst: 0, sgst: 0 };
      const returned = (await noteItemRows(sql, [asStr(head.id)])).get(asStr(head.id)) || [];
      const noteLines = (returned.length && noteLinesFromItems(lines, returned, net, stored)) || (stored.groups ? noteLinesFromGroups(lines, stored.groups) : noteLinesWithStored(lines, net, stored));
      items = noteLines.map((l, i) => {
        const src = raw[raw.findIndex((x) => x.hsn === l.hsn && x.ratePct === l.ratePct)] || raw[i] || raw[0];
        return {
          description: l.description, isService: src?.isService ?? false, hsn: l.hsn, qty: 1, unit: src?.unit || "NOS", unitPrice: l.taxable, gross: l.taxable,
          discount: 0, taxable: l.taxable, ratePct: l.ratePct, igst: l.igst, cgst: l.cgst, sgst: l.sgst,
        };
      });
      roundOff = 0;
    }
    const input: IrnInput = {
      docType: isInvoice ? "INV" : "CRN",
      number: asStr(head.no),
      date: isoDay(head.date),
      reverseCharge: false,
      seller,
      buyer: {
        gstin: asStr(cust.trn), name: asStr(cust.name), address: asStr(cust.address), city: asStr(cust.city), pin: asStr(cust.pincode),
        stateCode: asStr(cust.state) || asStr(head.pos), placeOfSupply: asStr(head.pos) || asStr(cust.state),
      },
      items,
      roundOff,
      preceding: preceding ? { number: asStr(preceding.invoice_no), date: isoDay(preceding.invoice_date) } : undefined,
    };
    const problems = irnProblems(input);
    // Fix 89: zero-rated (export / SEZ), exempt and reverse-charge supplies need other IRP fields that are not built
    const docKind = asStr(isInvoice ? head.vat_kind : preceding?.vat_kind || "STANDARD").toUpperCase();
    if (docKind !== "STANDARD") problems.push(`This document is ${docKind.toLowerCase()}: export / SEZ, exempt and reverse-charge e-invoices are not built into this file yet.`);
    // the file's own totals must equal the saved document total, not only its generated item list
    // (a credit note's e-invoice carries no round-off line, so its own round-off share is taken off the saved total)
    const savedTotal = isInvoice ? asNum(head.total) : money(asNum(head.amount) - asNum(head.round_off_amount));
    const fileTotal = money(items.reduce((a, it) => a + it.taxable + it.igst + it.cgst + it.sgst, 0) + (isInvoice ? roundOff : 0));
    if (fileTotal !== savedTotal) {
      problems.push(`The e-invoice total ${fileTotal.toFixed(2)} does not match the saved document total ${savedTotal.toFixed(2)}. No file was created.`);
    }
    const safeName = asStr(head.no).replace(/[^A-Za-z0-9._-]+/g, "-");
    if (problems.length) return { fileName: `${safeName}-einvoice.json`, problems, json: "", blocked: false, doc: null, number: asStr(head.no) };
    let doc: Record<string, unknown>;
    try { doc = buildIrnJson(input); } catch (err) {
      return { fileName: `${safeName}-einvoice.json`, problems: [err instanceof Error ? err.message : "The e-invoice file failed the portal rules check."], json: "", blocked: false, doc: null, number: asStr(head.no) };
    }
    return { fileName: `${safeName}-einvoice.json`, problems: [] as string[], blocked: false, json: JSON.stringify([doc], null, 2), doc, number: asStr(head.no) };
  }
}
