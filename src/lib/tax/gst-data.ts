/**
 * India GST return data loader (Fix 88): loads the saved documents of a period and validates the whole scope first.
 * Lives outside the server-function module so tests can run it against a real database. No alias-only imports.
 */
import type { Sql } from "../db.ts";
import { money } from "../money.ts";
import { allocateByWeights } from "./gst-split.ts";
import { noteLinesFromGroups, noteLinesFromItems, noteLinesWithStored, type NoteItemRow, type NoteGroup, type GstLine, type GstPurchaseDoc, type GstSaleDoc } from "./packs/in/gstr.ts";
import { documentIssues, GstBlockedError, scopeIssues } from "./gst-integrity-db.ts";
import type { IntegrityIssue } from "./gst-integrity.ts";

const asStr = (v: unknown): string => (v == null ? "" : String(v));
const asNum = (v: unknown): number => (v == null || v === "" ? 0 : Number(v) || 0);

export const OUT_OF_RETURNS = ["CANCELLED", "VOID", "REVERSED"];

export const isoDay = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? "").slice(0, 10));

type LineRow = Record<string, unknown>;

/** Fix 351: the returned items of credit notes (empty for an amount-only note, or books without the table). */
export async function noteItemRows(sql: Sql, noteIds: string[]): Promise<Map<string, NoteItemRow[]>> {
  const out = new Map<string, NoteItemRow[]>();
  if (!noteIds.length) return out;
  // the table is made on first use: books that never had a credit note with items simply have none (checked, not guessed from an error)
  const exists = await sql.query<{ t: string | null }>("select to_regclass('credit_note_items')::text as t");
  if (!exists[0]?.t) return out;
  const rows = await sql.query<Record<string, unknown>>(
    "select credit_note_id, invoice_item_id, item_id, amount, vat_amount, quantity from credit_note_items where credit_note_id = any($1) order by sort_order, id",
    [noteIds],
  );
  for (const r of rows) {
    if (!(asNum(r.quantity) > 0)) continue;
    const id = asStr(r.credit_note_id);
    out.set(id, [...(out.get(id) || []), { invoiceItemId: asStr(r.invoice_item_id), itemId: asStr(r.item_id), amount: asNum(r.amount), vatAmount: asNum(r.vat_amount) }]);
  }
  return out;
}

/** The lines of saved invoices with their tax by component (from document_tax). */
export async function invoiceLines(sql: Sql, invoiceIds: string[]): Promise<Map<string, GstLine[]>> {
  const out = new Map<string, GstLine[]>();
  if (!invoiceIds.length) return out;
  const rows = await sql.query<LineRow>(
    `select ii.invoice_id, ii.id as line_id, ii.item_id, ii.description, ii.quantity, ii.amount, coalesce(nullif(ii.unit_label, ''), it.unit) as unit,
            it.hsn_code, dt.component, dt.rate, dt.taxable as dt_taxable, dt.amount as dt_amount
     , inv.discount as inv_discount
     from invoice_items ii
     join invoices inv on inv.id = ii.invoice_id
     left join items it on it.id = ii.item_id
     left join document_tax dt on dt.line_id = ii.id and dt.doc_type = 'invoice' and dt.doc_id = ii.invoice_id and dt.direction = 'OUTPUT'
     where ii.invoice_id = any($1)
     order by ii.invoice_id, ii.sort_order, ii.id`,
    [invoiceIds],
  );
  const lines = new Map<string, GstLine & { _hasTax: boolean; _raw: number }>();
  const order: string[] = [];
  const discountOf = new Map<string, number>();
  for (const r of rows) {
    const key = asStr(r.line_id);
    let line = lines.get(key);
    if (!line) {
      line = {
        hsn: asStr(r.hsn_code), description: asStr(r.description), unit: asStr(r.unit), qty: asNum(r.quantity),
        ratePct: 0, taxable: asNum(r.amount), igst: 0, cgst: 0, sgst: 0, _hasTax: false, _raw: asNum(r.amount),
        lineId: key, itemId: asStr(r.item_id),
      };
      lines.set(key, line);
      order.push(key);
      (line as GstLine & { _inv?: string })._inv = asStr(r.invoice_id);
      discountOf.set(asStr(r.invoice_id), asNum(r.inv_discount));
    }
    if (r.component) {
      const comp = asStr(r.component);
      const amt = asNum(r.dt_amount);
      line.taxable = asNum(r.dt_taxable);
      line.ratePct = Math.round((line.ratePct + asNum(r.rate)) * 1000) / 1000;
      if (comp === "IGST") line.igst = money(line.igst + amt);
      else if (comp === "CGST") line.cgst = money(line.cgst + amt);
      else line.sgst = money(line.sgst + amt);
      line._hasTax = true;
    }
  }
  // Fix 89: a line with no tax rows (rate 0, exempt, nil rated) carries its share of the document discount like the taxed lines do
  const byInvoice = new Map<string, string[]>();
  for (const key of order) {
    const inv = (lines.get(key) as GstLine & { _inv?: string })._inv || "";
    byInvoice.set(inv, [...(byInvoice.get(inv) || []), key]);
  }
  for (const [inv, keys] of byInvoice) {
    const discount = discountOf.get(inv) || 0;
    if (!(discount > 0) || keys.every((k) => lines.get(k)!._hasTax)) continue;
    const share = allocateByWeights(discount, keys.map((k) => lines.get(k)!._raw));
    keys.forEach((k, i) => {
      const l = lines.get(k)!;
      if (!l._hasTax) l.taxable = money(l.taxable - share[i]);
    });
  }
  for (const key of order) {
    const line = lines.get(key)!;
    const inv = (line as GstLine & { _inv?: string })._inv || "";
    const { _hasTax, _raw, ...plain } = line as GstLine & { _hasTax: boolean; _raw: number; _inv?: string };
    void _hasTax;
    void _raw;
    delete (plain as { _inv?: string })._inv;
    const list = out.get(inv) || [];
    list.push(plain);
    out.set(inv, list);
  }
  return out;
}

export type NoteStored = { igst: number; cgst: number; sgst: number; groups?: NoteGroup[] };

/**
 * Stored components (header rows) of credit / debit notes, by note id. A note saved with rate groups (Fix 89) also gives its
 * groups: rate = the total GST rate (IGST rate, or CGST + SGST rates), taxable and the tax of each component.
 */
export async function noteComponents(sql: Sql, docType: "credit_note" | "debit_note", ids: string[]): Promise<Map<string, NoteStored>> {
  const out = new Map<string, NoteStored>();
  if (!ids.length) return out;
  const rows = await sql.query<Record<string, unknown>>(
    "select doc_id, component, rate, taxable, amount from document_tax where doc_type = $1 and doc_id = any($2) and line_id is null",
    [docType, ids],
  );
  const byDoc = new Map<string, Record<string, unknown>[]>();
  for (const r of rows) byDoc.set(asStr(r.doc_id), [...(byDoc.get(asStr(r.doc_id)) || []), r]);
  for (const [id, list] of byDoc) {
    const cur: NoteStored = { igst: 0, cgst: 0, sgst: 0 };
    for (const r of list) {
      const comp = asStr(r.component);
      const amt = asNum(r.amount);
      if (comp === "IGST") cur.igst = money(cur.igst + amt);
      else if (comp === "CGST") cur.cgst = money(cur.cgst + amt);
      else cur.sgst = money(cur.sgst + amt);
    }
    if (list.every((r) => r.rate != null)) {
      const groups = new Map<string, NoteGroup>();
      for (const r of list) {
        const comp = asStr(r.component);
        const family = comp === "IGST" ? "I" : "C";
        const key = `${family}${asNum(r.rate)}`;
        const g = groups.get(key) || { ratePct: comp === "IGST" ? asNum(r.rate) : asNum(r.rate) * 2, taxable: asNum(r.taxable), igst: 0, cgst: 0, sgst: 0 };
        const amt = asNum(r.amount);
        if (comp === "IGST") g.igst = money(g.igst + amt);
        else if (comp === "CGST") g.cgst = money(g.cgst + amt);
        else g.sgst = money(g.sgst + amt);
        groups.set(key, g);
      }
      cur.groups = [...groups.values()];
    }
    out.set(id, cur);
  }
  return out;
}

/**
 * Everything the return builders read. The whole selected scope is validated first (Fix 88): any blocking issue throws
 * GstBlockedError, so no payload is built from incomplete tax details, and nothing is silently left out.
 */
export async function loadGstData(sql: Sql, from: string, to: string) {
  const scope = await scopeIssues(sql, from, to);
  const issues: IntegrityIssue[] = [...scope.issues];
  const settings = (await sql.query<Record<string, unknown>>("select company_name, legal_name, vat_trn, state_code, address, city, pincode from settings where id = 'company'"))[0] || {};
  const company = {
    name: asStr(settings.legal_name) || asStr(settings.company_name),
    gstin: asStr(settings.vat_trn).toUpperCase(),
    stateCode: asStr(settings.state_code),
    address: asStr(settings.address),
    city: asStr(settings.city),
    pincode: asStr(settings.pincode),
  };
  const invRows = await sql.query<Record<string, unknown>>(
    `select i.id, i.invoice_no, i.invoice_date, i.total_amount, coalesce(i.vat_kind, 'STANDARD') as vat_kind, i.supply_type, i.status, p.code as pos,
            c.trn, c.name
     from invoices i join customers c on c.id = i.customer_id left join places_of_supply p on p.id = i.place_of_supply_id
     where i.invoice_date between $1 and $2 order by i.invoice_date, i.invoice_no`,
    [from, to],
  );
  // the same documents the integrity check skips (cancelled, void, reversed)
  const live = invRows.filter((r) => !OUT_OF_RETURNS.includes(asStr(r.status).toUpperCase()));
  const lineMap = await invoiceLines(sql, live.map((r) => asStr(r.id)));
  const sales: GstSaleDoc[] = live.map((r) => ({
    kind: "INV",
    number: asStr(r.invoice_no),
    date: isoDay(r.invoice_date),
    value: asNum(r.total_amount),
    buyerGstin: asStr(r.trn).toUpperCase(),
    buyerName: asStr(r.name),
    placeOfSupply: asStr(r.pos) || company.stateCode,
    reverseCharge: asStr(r.vat_kind) === "REVERSE",
    taxKind: asStr(r.vat_kind) || "STANDARD",
    supplyType: asStr(r.supply_type) || undefined,
    lines: lineMap.get(asStr(r.id)) || [],
  }));
  const cnRows = await sql.query<Record<string, unknown>>(
    `select cn.id, cn.credit_note_no, cn.credit_date, cn.amount, cn.vat_amount, cn.round_off_amount, cn.invoice_id, p.code as pos, c.trn, c.name,
            i.invoice_no as inv_no, i.invoice_date as inv_date, i.total_amount as inv_total, i.supply_type, coalesce(i.vat_kind, 'STANDARD') as vat_kind
     from credit_notes cn join customers c on c.id = cn.customer_id left join places_of_supply p on p.id = cn.place_of_supply_id
     left join invoices i on i.id = cn.invoice_id
     where cn.credit_date between $1 and $2 order by cn.credit_date, cn.credit_note_no`,
    [from, to],
  );
  const linkedIds = [...new Set(cnRows.map((r) => asStr(r.invoice_id)).filter(Boolean))];
  // linked invoices outside the selected period are validated too, because their lines are used
  const inScope = new Set(live.map((r) => asStr(r.id)));
  for (const id of linkedIds) if (!inScope.has(id)) issues.push(...(await documentIssues(sql, "invoice", id)));
  const linkedLines = await invoiceLines(sql, linkedIds);
  const stored = await noteComponents(sql, "credit_note", cnRows.map((r) => asStr(r.id)));
  const itemRows = await noteItemRows(sql, cnRows.map((r) => asStr(r.id)));
  const warnings: string[] = [];
  for (const r of cnRows) {
    const total = asNum(r.amount);
    const vat = asNum(r.vat_amount);
    const net = money(total - vat - asNum(r.round_off_amount));
    const base = linkedLines.get(asStr(r.invoice_id)) || [];
    const comps = stored.get(asStr(r.id)) || { igst: 0, cgst: 0, sgst: 0 };
    const rows = itemRows.get(asStr(r.id)) || [];
    // Fix 351: a note that returned items reports each item under its own HSN; anything that cannot be matched exactly keeps the older spread
    const lines = (rows.length && noteLinesFromItems(base, rows, net, comps)) || (comps.groups ? noteLinesFromGroups(base, comps.groups) : noteLinesWithStored(base, net, comps));
    if (!lines.length) {
      issues.push({ docType: "credit_note", id: asStr(r.id), number: asStr(r.credit_note_no), code: "CLASSIFICATION", reason: "It is not linked to an invoice with tax detail, so its HSN and rate cannot be reported. It was not left out silently: the output is blocked." });
    }
    sales.push({
      kind: "CRN", number: asStr(r.credit_note_no), date: isoDay(r.credit_date), value: total,
      buyerGstin: asStr(r.trn).toUpperCase(), buyerName: asStr(r.name), placeOfSupply: asStr(r.pos) || company.stateCode,
      reverseCharge: asStr(r.vat_kind) === "REVERSE", taxKind: asStr(r.vat_kind) || "STANDARD", supplyType: asStr(r.supply_type) || undefined, lines,
      preceding: r.invoice_id ? { number: asStr(r.inv_no), date: isoDay(r.inv_date), value: asNum(r.inv_total) } : undefined,
    });
  }
  const purRows = await sql.query<Record<string, unknown>>(
    `select p.id, p.supplier_inv_no, p.purchase_no, p.purchase_date, p.subtotal, p.discount, coalesce(p.vat_kind, 'STANDARD') as vat_kind, p.status,
            s.trn, s.name, sp.code as state
     from purchases p join suppliers s on s.id = p.supplier_id left join places_of_supply sp on sp.id = s.place_of_supply_id
     where p.purchase_date between $1 and $2 and upper(coalesce(p.status, '')) not in ('CANCELLED', 'VOID', 'REVERSED') order by p.purchase_date, p.purchase_no`,
    [from, to],
  );
  const taxRows = purRows.length
    ? await sql.query<Record<string, unknown>>(
        "select doc_id, component, direction, amount, recoverable from document_tax where doc_type = 'purchase' and line_id is null and doc_id = any($1)",
        [purRows.map((r) => asStr(r.id))],
      )
    : [];
  const purchases: GstPurchaseDoc[] = purRows.map((r) => {
    const mine = taxRows.filter((t) => asStr(t.doc_id) === asStr(r.id) && asStr(t.direction) === "INPUT");
    const sum = (c: string) => money(mine.filter((t) => asStr(t.component) === c).reduce((a, t) => a + asNum(t.amount), 0));
    const igst = sum("IGST");
    const cgst = sum("CGST");
    const sgst = money(sum("SGST") + sum("UTGST"));
    const kind = asStr(r.vat_kind) || "STANDARD";
    const reverseRows = taxRows.filter((t) => asStr(t.doc_id) === asStr(r.id) && asStr(t.direction) === "OUTPUT");
    const taxable = money(asNum(r.subtotal) - asNum(r.discount));
    return {
      kind: "BILL", number: asStr(r.supplier_inv_no) || asStr(r.purchase_no), date: isoDay(r.purchase_date),
      supplierGstin: asStr(r.trn).toUpperCase(), supplierName: asStr(r.name), supplierState: asStr(r.state), taxKind: kind,
      taxable, igst: kind === "REVERSE" && !mine.length ? sum("IGST") : igst, cgst, sgst, value: money(taxable + (kind === "REVERSE" ? 0 : igst + cgst + sgst)),
      recoverable: mine.length ? mine.every((t) => t.recoverable !== false) : reverseRows.length > 0,
    };
  });
  const dnRows = await sql.query<Record<string, unknown>>(
    `select dn.id, dn.debit_note_no, dn.debit_date, dn.amount, dn.vat_amount, dn.round_off_amount, dn.purchase_id, s.trn, s.name, sp.code as state,
            coalesce(lp.itc_blocked, false) as bill_blocked
     from debit_notes dn join suppliers s on s.id = dn.supplier_id left join places_of_supply sp on sp.id = s.place_of_supply_id
          left join purchases lp on lp.id = dn.purchase_id
     where dn.debit_date between $1 and $2 order by dn.debit_date`,
    [from, to],
  );
  const dnStored = await noteComponents(sql, "debit_note", dnRows.map((r) => asStr(r.id)));
  for (const r of dnRows) {
    const vat = asNum(r.vat_amount);
    const total = asNum(r.amount);
    const net = money(total - vat - asNum(r.round_off_amount));
    const comps = dnStored.get(asStr(r.id)) || { igst: 0, cgst: 0, sgst: 0 };
    purchases.push({
      kind: "DBN", number: asStr(r.debit_note_no), date: isoDay(r.debit_date), supplierGstin: asStr(r.trn).toUpperCase(), supplierName: asStr(r.name),
      supplierState: asStr(r.state), taxKind: "STANDARD", taxable: net, igst: comps.igst, cgst: comps.cgst, sgst: comps.sgst, value: total, recoverable: r.bill_blocked !== true,
    });
  }
  const noHsn = sales.filter((d) => d.kind === "INV" && d.taxKind === "STANDARD" && d.lines.some((l) => !l.hsn.trim())).map((d) => d.number);
  if (noHsn.length) warnings.push(`${noHsn.length} invoice(s) have a line with no HSN / SAC code (${noHsn.slice(0, 5).join(", ")}${noHsn.length > 5 ? ", ..." : ""}): the HSN table shows it under a blank code. Add the code to the item before filing if your turnover needs it.`);
  if (issues.length) throw new GstBlockedError(issues);
  const cancelled = invRows.length - live.length;
  return { company, sales, purchases, cancelled, warnings };
}

