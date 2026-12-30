/**
 * India GST reports for the Reports screen. Pure: it only arranges figures that the GST return builders
 * (`gstr.ts`) already worked out from the validated documents, so a report can never disagree with a return.
 */
import { supplyLabel } from "./export-supply.ts";
import { money } from "../../../money.ts";
import type { Gstr1, Gstr3b, GstPurchaseDoc, GstSaleDoc } from "./gstr.ts";
import { buildItcRows } from "./gstr.ts";

export type GstTable = { headers: string[]; rows: (string | number)[][]; total?: (string | number)[] };

const r = (n: number) => money(n);
const sum = (rows: (string | number)[][], col: number) => r(rows.reduce((a, row) => a + (Number(row[col]) || 0), 0));
const KIND_TEXT: Record<string, string> = { INV: "Invoice", CRN: "Credit note", DBN: "Debit note", BILL: "Bill" };
const supplyText = (k: string) => (k === "REVERSE" ? "Reverse charge" : k === "ZERO" ? "Zero rated" : k === "EXEMPT" ? "Exempt / nil" : "Taxable");

function withTotal(headers: string[], rows: (string | number)[][], sumCols: number[]): GstTable {
  const total = headers.map((_, i) => (i === 0 ? "Total" : sumCols.includes(i) ? sum(rows, i) : ""));
  return { headers, rows, total };
}

/** Every sale, invoice-wise. Credit notes carry a minus sign so the totals are net. */
export function salesRegister(sales: GstSaleDoc[]): GstTable {
  const headers = ["Date", "Type", "Number", "Customer", "GSTIN", "Place of supply", "Supply", "Taxable", "CGST", "SGST", "IGST", "Total tax", "Total"];
  const rows = sales.map((d) => {
    const s = d.kind === "CRN" ? -1 : 1;
    const t = (f: "taxable" | "cgst" | "sgst" | "igst") => r(s * d.lines.reduce((a, l) => a + l[f], 0));
    const taxable = t("taxable"), cgst = t("cgst"), sgst = t("sgst"), igst = t("igst");
    return [d.date, KIND_TEXT[d.kind] || d.kind, d.number, d.buyerName, d.buyerGstin, d.placeOfSupply, d.supplyType ? supplyLabel(d.supplyType) : supplyText(d.taxKind), taxable, cgst, sgst, igst, r(cgst + sgst + igst), r(s * d.value)];
  });
  return withTotal(headers, rows, [7, 8, 9, 10, 11, 12]);
}

/** Every purchase bill and debit note, with the input tax credit that can be claimed. */
export function purchaseRegister(purchases: GstPurchaseDoc[]): GstTable {
  const headers = ["Date", "Type", "Number", "Supplier", "GSTIN", "Supply", "Taxable", "CGST", "SGST", "IGST", "Total tax", "Total", "ITC"];
  const rows = purchases.map((p) => {
    const s = p.kind === "DBN" ? -1 : 1;
    const eligible = p.recoverable && p.taxKind !== "REVERSE" ? "Yes" : p.taxKind === "REVERSE" ? "Reverse charge" : "No (blocked)";
    return [p.date, p.kind === "DBN" ? "Debit note" : "Bill", p.number, p.supplierName, p.supplierGstin, supplyText(p.taxKind), r(s * p.taxable), r(s * p.cgst), r(s * p.sgst), r(s * p.igst), r(s * (p.cgst + p.sgst + p.igst)), r(s * p.value), eligible];
  });
  return withTotal(headers, rows, [6, 7, 8, 9, 10, 11]);
}

/** Outward supplies by GST rate (credit notes taken off). */
export function rateSummary(sales: GstSaleDoc[]): GstTable {
  const map = new Map<number, { taxable: number; cgst: number; sgst: number; igst: number }>();
  for (const d of sales) {
    const s = d.kind === "CRN" ? -1 : 1;
    for (const l of d.lines) {
      const rt = Math.round(l.ratePct * 1000) / 1000;
      const cur = map.get(rt) || { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
      cur.taxable = r(cur.taxable + s * l.taxable);
      cur.cgst = r(cur.cgst + s * l.cgst);
      cur.sgst = r(cur.sgst + s * l.sgst);
      cur.igst = r(cur.igst + s * l.igst);
      map.set(rt, cur);
    }
  }
  const rows = [...map.entries()].sort((a, b) => a[0] - b[0]).map(([rt, v]) => [`${rt}%`, v.taxable, v.cgst, v.sgst, v.igst, r(v.cgst + v.sgst + v.igst)]);
  return withTotal(["GST rate", "Taxable", "CGST", "SGST", "IGST", "Total tax"], rows, [1, 2, 3, 4, 5]);
}

/** HSN / SAC summary exactly as it goes into GSTR-1. */
export function hsnSummary(g1: Gstr1): GstTable {
  const rows = g1.hsn.map((h) => [h.hsn_sc || "(blank)", h.desc, h.uqc, h.qty, h.rt, h.txval, h.camt, h.samt, h.iamt, r(h.camt + h.samt + h.iamt), h.val]);
  return withTotal(["HSN / SAC", "Description", "Unit", "Quantity", "Rate", "Taxable", "CGST", "SGST", "IGST", "Total tax", "Total value"], rows, [5, 6, 7, 8, 9, 10]);
}

/** GSTR-1 by section: how many documents, taxable value and tax. */
export function gstr1Summary(g1: Gstr1): GstTable {
  const tax = (itms: { itm_det: { txval: number; iamt: number; camt: number; samt: number } }[]) => ({
    taxable: r(itms.reduce((a, i) => a + i.itm_det.txval, 0)),
    cgst: r(itms.reduce((a, i) => a + i.itm_det.camt, 0)),
    sgst: r(itms.reduce((a, i) => a + i.itm_det.samt, 0)),
    igst: r(itms.reduce((a, i) => a + i.itm_det.iamt, 0)),
  });
  const line = (name: string, count: number, t: { taxable: number; cgst: number; sgst: number; igst: number }) => [name, count, t.taxable, t.cgst, t.sgst, t.igst, r(t.cgst + t.sgst + t.igst)];
  const b2bInv = g1.b2b.flatMap((p) => p.inv);
  const b2clInv = g1.b2cl.flatMap((p) => p.inv);
  const cdn = [...g1.cdnr.flatMap((p) => p.nt), ...g1.cdnur];
  const sum4 = (parts: { taxable: number; cgst: number; sgst: number; igst: number }[]) => ({
    taxable: r(parts.reduce((a, p) => a + p.taxable, 0)), cgst: r(parts.reduce((a, p) => a + p.cgst, 0)),
    sgst: r(parts.reduce((a, p) => a + p.sgst, 0)), igst: r(parts.reduce((a, p) => a + p.igst, 0)),
  });
  const cdnTax = sum4(cdn.map((n) => { const t = tax(n.itms); return n.ntty === "C" ? { taxable: -t.taxable, cgst: -t.cgst, sgst: -t.sgst, igst: -t.igst } : t; }));
  const rows = [
    line("4A B2B invoices (registered buyers)", b2bInv.length, sum4(b2bInv.map((i) => tax(i.itms)))),
    line("5 B2C large (inter-state, above 1,00,000)", b2clInv.length, sum4(b2clInv.map((i) => tax(i.itms)))),
    line("7 B2C small (other unregistered)", g1.b2cs.length, sum4(g1.b2cs.map((x) => ({ taxable: x.txval, cgst: x.camt, sgst: x.samt, igst: x.iamt })))),
    line("6A Exports", g1.exp.flatMap((e) => e.inv).length, sum4(g1.exp.flatMap((e) => e.inv).map((i) => ({ taxable: r(i.itms.reduce((a, t) => a + t.txval, 0)), cgst: 0, sgst: 0, igst: r(i.itms.reduce((a, t) => a + t.iamt, 0)) })))),
    line("9B Credit / debit notes (net)", cdn.length, cdnTax),
  ];
  return withTotal(["Section", "Documents", "Taxable", "CGST", "SGST", "IGST", "Total tax"], rows, [1, 2, 3, 4, 5, 6]);
}

/** GSTR-3B tables 3.1, 4 and the tax to pay. */
export function gstr3bSummary(g3: Gstr3b): GstTable {
  const row = (name: string, t: { txval: number; iamt: number; camt: number; samt: number }) => [name, t.txval, t.camt, t.samt, t.iamt];
  const z = { txval: 0 };
  return {
    headers: ["Table", "Taxable", "CGST", "SGST", "IGST"],
    rows: [
      row("3.1(a) Outward taxable supplies", g3.outward),
      row("3.1(b) Zero rated", { ...g3.zeroRated, camt: 0, samt: 0 }),
      row("3.1(c) Nil rated / exempt", { ...g3.nilExempt, iamt: 0, camt: 0, samt: 0 }),
      row("3.1(d) Inward, reverse charge", g3.reverse),
      row("4 ITC: reverse charge", { ...z, ...g3.itc.rcm }),
      row("4 ITC: all other", g3.itc.other),
      row("4(B) ITC reversed", { ...z, ...g3.itc.reversed }),
      row("4(D) ITC not allowed (blocked)", { ...z, ...g3.itc.ineligible }),
      row("Net ITC", { ...z, ...g3.itc.net }),
    ],
  };
}

/** Output tax against input tax credit, by component. Set-off between components is applied when filing. */
export function liabilitySummary(g3: Gstr3b): GstTable {
  const out = g3.payable;
  const itc = g3.itc.net;
  const rows = [
    ["Output tax (3.1 a + reverse charge d)", out.cgst, out.sgst, out.igst, r(out.cgst + out.sgst + out.igst)],
    ["Less: net input tax credit", itc.camt, itc.samt, itc.iamt, r(itc.camt + itc.samt + itc.iamt)],
    ["Net tax (a minus sign is a credit carried forward)", r(out.cgst - itc.camt), r(out.sgst - itc.samt), r(out.igst - itc.iamt), r(out.cgst + out.sgst + out.igst - itc.camt - itc.samt - itc.iamt)],
  ];
  return { headers: ["", "CGST", "SGST", "IGST", "Total"], rows };
}

/** The input tax credit register. */
export function itcRegister(purchases: GstPurchaseDoc[]): GstTable {
  const rows = buildItcRows(purchases).map((x) => [x.date, x.kind === "DBN" ? "Debit note" : "Bill", x.number, x.supplier, x.gstin, x.taxable, x.cgst, x.sgst, x.igst, x.total, x.eligible]);
  return withTotal(["Date", "Type", "Number", "Supplier", "GSTIN", "Taxable", "CGST", "SGST", "IGST", "Total tax", "Credit allowed"], rows, [5, 6, 7, 8, 9]);
}

export type GstReportSet = {
  salesRegister: GstTable;
  purchaseRegister: GstTable;
  rateSummary: GstTable;
  hsnSummary: GstTable;
  gstr1Summary: GstTable;
  gstr3bSummary: GstTable;
  liability: GstTable;
  itc: GstTable;
};

export function buildGstReportSet(input: { sales: GstSaleDoc[]; purchases: GstPurchaseDoc[]; gstr1: Gstr1; gstr3b: Gstr3b }): GstReportSet {
  return {
    salesRegister: salesRegister(input.sales),
    purchaseRegister: purchaseRegister(input.purchases),
    rateSummary: rateSummary(input.sales),
    hsnSummary: hsnSummary(input.gstr1),
    gstr1Summary: gstr1Summary(input.gstr1),
    gstr3bSummary: gstr3bSummary(input.gstr3b),
    liability: liabilitySummary(input.gstr3b),
    itc: itcRegister(input.purchases),
  };
}
