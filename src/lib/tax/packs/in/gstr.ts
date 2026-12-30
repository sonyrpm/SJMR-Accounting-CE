/**
 * India return data (P8): GSTR-1 sections, the HSN summary, GSTR-3B totals and the input tax credit list, built from
 * plain document rows. Pure. These are working files for the return: the program prepares figures and never files.
 * Credit notes reduce, debit notes add (outward); a purchase debit note reduces the input credit.
 * Rules used (check against the current law and the portal before filing):
 *  - B2B: sale to a registered buyer (GSTIN).
 *  - B2CL: inter-state sale to an unregistered buyer, invoice value above 1,00,000.
 *  - B2CS: every other sale to an unregistered buyer, summed by place of supply and rate.
 *  - Export and SEZ invoices carry a supply type (Fix 100): exports go to 6A, SEZ to B2B (SEWP / SEWOP); shipping bill details are not built.
 */
import { money } from "../../../money.ts";
import { allocateByWeights } from "../../gst-split.ts";
import { irnUnit } from "./irn.ts";

export const B2CL_LIMIT = 100000;

export type GstLine = {
  hsn: string; description: string; unit: string; qty: number; ratePct: number; taxable: number; igst: number; cgst: number; sgst: number;
  /** Fix 351: the saved invoice line and item this line comes from (set by the loader; lets a note's returned items find their own HSN). */
  lineId?: string; itemId?: string;
};

export type GstSaleDoc = {
  kind: "INV" | "CRN" | "DBN";
  number: string;
  /** yyyy-mm-dd */
  date: string;
  value: number;
  buyerGstin: string;
  buyerName: string;
  placeOfSupply: string;
  reverseCharge: boolean;
  /** STANDARD, ZERO (export / SEZ / zero-rated), EXEMPT (also nil rated), REVERSE */
  taxKind: string;
  /** Export / SEZ type of the invoice (EXPORT_LUT, EXPORT_IGST, SEZ_LUT, SEZ_IGST); a note carries the one of its invoice. */
  supplyType?: string;
  lines: GstLine[];
  /** A note: the invoice it corrects. */
  preceding?: { number: string; date: string; value: number };
};

export type GstPurchaseDoc = {
  kind: "BILL" | "DBN";
  number: string;
  date: string;
  supplierGstin: string;
  supplierName: string;
  supplierState: string;
  taxKind: string;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  value: number;
  recoverable: boolean;
};

const dmy = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  return m ? `${m[3]}-${m[2]}-${m[1]}` : "";
};
const r = (n: number) => money(n);
const sign = (kind: string) => (kind === "CRN" ? -1 : 1);

type Rate = { rt: number; txval: number; iamt: number; camt: number; samt: number; csamt: number };

function byRate(lines: GstLine[], s = 1): Rate[] {
  const map = new Map<number, Rate>();
  for (const l of lines) {
    const rt = Math.round(l.ratePct * 1000) / 1000;
    const cur = map.get(rt) || { rt, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
    cur.txval = r(cur.txval + s * l.taxable);
    cur.iamt = r(cur.iamt + s * l.igst);
    cur.camt = r(cur.camt + s * l.cgst);
    cur.samt = r(cur.samt + s * l.sgst);
    map.set(rt, cur);
  }
  return [...map.values()].sort((a, b) => a.rt - b.rt);
}

const itms = (lines: GstLine[]) => byRate(lines).map((x, i) => ({ num: i + 1, itm_det: { rt: x.rt, txval: x.txval, iamt: x.iamt, camt: x.camt, samt: x.samt, csamt: 0 } }));

export type Gstr1 = {
  period: { from: string; to: string };
  gstin: string;
  b2b: { ctin: string; inv: { inum: string; idt: string; val: number; pos: string; rchrg: "Y" | "N"; inv_typ: "R" | "SEWP" | "SEWOP"; itms: ReturnType<typeof itms> }[] }[];
  /** 6A exports: with payment of tax (WPAY) or under LUT (WOPAY) */
  exp: { exp_typ: "WPAY" | "WOPAY"; inv: { inum: string; idt: string; val: number; sbpcode?: string; sbnum?: string; sbdt?: string; itms: { txval: number; rt: number; iamt: number }[] }[] }[];
  b2cl: { pos: string; inv: { inum: string; idt: string; val: number; itms: ReturnType<typeof itms> }[] }[];
  b2cs: { sply_ty: "INTRA" | "INTER"; pos: string; typ: "OE"; rt: number; txval: number; iamt: number; camt: number; samt: number; csamt: number }[];
  cdnr: { ctin: string; nt: { ntty: "C" | "D"; nt_num: string; nt_dt: string; val: number; pos: string; rchrg: "Y" | "N"; inv_typ: "R" | "SEWP" | "SEWOP"; itms: ReturnType<typeof itms> }[] }[];
  cdnur: { typ: "B2CL" | "EXPWP" | "EXPWOP"; ntty: "C" | "D"; nt_num: string; nt_dt: string; val: number; pos: string; itms: ReturnType<typeof itms> }[];
  hsn: { num: number; hsn_sc: string; desc: string; uqc: string; qty: number; val: number; txval: number; iamt: number; camt: number; samt: number; csamt: number; rt: number }[];
  nil: { sply_ty: "INTRB2B" | "INTRAB2B" | "INTRB2C" | "INTRAB2C"; expt_amt: number; nil_amt: number; ngsup_amt: number }[];
  docs: { from: string; to: string; total: number; cancelled: number };
  warnings: string[];
};

export function buildGstr1(input: { gstin: string; stateCode: string; from: string; to: string; docs: GstSaleDoc[]; cancelledInvoices?: number }): Gstr1 {
  const out: Gstr1 = {
    period: { from: input.from, to: input.to }, gstin: input.gstin,
    b2b: [], exp: [], b2cl: [], b2cs: [], cdnr: [], cdnur: [], hsn: [], nil: [],
    docs: { from: "", to: "", total: 0, cancelled: input.cancelledInvoices || 0 },
    warnings: [],
  };
  const b2b = new Map<string, Gstr1["b2b"][number]>();
  const b2cl = new Map<string, Gstr1["b2cl"][number]>();
  const cdnr = new Map<string, Gstr1["cdnr"][number]>();
  const b2cs = new Map<string, Gstr1["b2cs"][number]>();
  const hsn = new Map<string, Gstr1["hsn"][number]>();
  const nil = new Map<string, { expt: number; nil: number }>();
  const invoices = input.docs.filter((d) => d.kind === "INV").map((d) => d.number).sort();
  if (invoices.length) {
    out.docs.from = invoices[0];
    out.docs.to = invoices[invoices.length - 1];
    out.docs.total = invoices.length;
  }
  let zeroRated = 0;
  let reverseSales = 0;
  const exp = new Map<"WPAY" | "WOPAY", Gstr1["exp"][number]>();
  let supplyNotes = 0;
  for (const d of input.docs) {
    const s = sign(d.kind);
    const registered = Boolean(d.buyerGstin.trim());
    const inter = d.placeOfSupply !== input.stateCode;
    // HSN summary (notes adjust it)
    for (const l of d.lines) {
      // Fix 351: a service code (SAC, starts with 99) has no quantity unit: the portal takes UQC NA and no quantity.
      const service = /^99/.test(l.hsn);
      const key = `${l.hsn}|${service ? "NA" : l.unit}|${l.ratePct}`;
      const cur = hsn.get(key) || { num: 0, hsn_sc: l.hsn, desc: l.description.slice(0, 30), uqc: service ? "NA" : irnUnit(l.unit), qty: 0, val: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0, rt: l.ratePct };
      cur.qty = service ? 0 : Math.round((cur.qty + s * l.qty) * 1000) / 1000;
      cur.txval = r(cur.txval + s * l.taxable);
      cur.iamt = r(cur.iamt + s * l.igst);
      cur.camt = r(cur.camt + s * l.cgst);
      cur.samt = r(cur.samt + s * l.sgst);
      cur.val = r(cur.val + s * (l.taxable + l.igst + l.cgst + l.sgst));
      hsn.set(key, cur);
    }
    if (d.supplyType) {
      // Export / SEZ (Fix 100). Exports go to 6A; SEZ supplies are B2B invoices of type SEWP / SEWOP.
      const withPay = d.supplyType.endsWith("_IGST");
      if (d.kind !== "INV") {
        // a note against an export goes to the unregistered notes table (EXPWP / EXPWOP); against an SEZ invoice to the registered notes with the SEZ type
        const ntty = d.kind === "CRN" ? "C" : "D";
        if (d.supplyType.startsWith("EXPORT")) {
          out.cdnur.push({ typ: withPay ? "EXPWP" : "EXPWOP", ntty, nt_num: d.number, nt_dt: dmy(d.date), val: r(d.value), pos: d.placeOfSupply, itms: itms(d.lines) });
        } else if (registered) {
          const row = cdnr.get(d.buyerGstin) || { ctin: d.buyerGstin, nt: [] };
          row.nt.push({ ntty, nt_num: d.number, nt_dt: dmy(d.date), val: r(d.value), pos: d.placeOfSupply, rchrg: "N", inv_typ: withPay ? "SEWP" : "SEWOP", itms: itms(d.lines) });
          cdnr.set(d.buyerGstin, row);
        } else {
          supplyNotes += 1;
        }
        continue;
      }
      if (d.supplyType.startsWith("EXPORT")) {
        const key = withPay ? "WPAY" : "WOPAY";
        const row = exp.get(key) || { exp_typ: key, inv: [] };
        row.inv.push({ inum: d.number, idt: dmy(d.date), val: r(d.value), itms: byRate(d.lines, 1).map((x) => ({ txval: x.txval, rt: x.rt, iamt: x.iamt })) });
        exp.set(key, row);
      } else if (registered) {
        const row = b2b.get(d.buyerGstin) || { ctin: d.buyerGstin, inv: [] };
        row.inv.push({ inum: d.number, idt: dmy(d.date), val: r(d.value), pos: d.placeOfSupply, rchrg: "N", inv_typ: withPay ? "SEWP" : "SEWOP", itms: itms(d.lines) });
        b2b.set(d.buyerGstin, row);
      } else {
        out.warnings.push(`SEZ invoice ${d.number} has no buyer GSTIN, so it is not in the file.`);
      }
      continue;
    }
    if (d.taxKind === "ZERO") {
      zeroRated += 1;
      continue;
    }
    if (d.reverseCharge && d.taxKind !== "ZERO") {
      // a sale whose tax the buyer pays (reverse charge): reported with the reverse-charge flag, never as nil rated. The books
      // hold no tax rate for it, so the rate is 0 here and the user enters it.
      reverseSales += 1;
      if (registered && d.kind === "INV") {
        const row = b2b.get(d.buyerGstin) || { ctin: d.buyerGstin, inv: [] };
        row.inv.push({ inum: d.number, idt: dmy(d.date), val: r(d.value), pos: d.placeOfSupply, rchrg: "Y", inv_typ: "R", itms: itms(d.lines) });
        b2b.set(d.buyerGstin, row);
      } else if (registered) {
        const row = cdnr.get(d.buyerGstin) || { ctin: d.buyerGstin, nt: [] };
        row.nt.push({ ntty: d.kind === "CRN" ? "C" : "D", nt_num: d.number, nt_dt: dmy(d.date), val: r(d.value), pos: d.placeOfSupply, rchrg: "Y", inv_typ: "R", itms: itms(d.lines) });
        cdnr.set(d.buyerGstin, row);
      }
      continue;
    }
    if (d.taxKind === "EXEMPT" || (d.lines.length && d.lines.every((l) => l.ratePct === 0))) {
      const key = `${inter ? "INTR" : "INTRA"}${registered ? "B2B" : "B2C"}`;
      const cur = nil.get(key) || { expt: 0, nil: 0 };
      const amount = d.lines.reduce((a, l) => a + l.taxable, 0) * s;
      if (d.taxKind === "EXEMPT") cur.expt = r(cur.expt + amount);
      else cur.nil = r(cur.nil + amount);
      nil.set(key, cur);
      continue;
    }
    if (d.kind === "INV") {
      if (registered) {
        const row = b2b.get(d.buyerGstin) || { ctin: d.buyerGstin, inv: [] };
        row.inv.push({ inum: d.number, idt: dmy(d.date), val: r(d.value), pos: d.placeOfSupply, rchrg: d.reverseCharge ? "Y" : "N", inv_typ: "R", itms: itms(d.lines) });
        b2b.set(d.buyerGstin, row);
      } else if (inter && d.value > B2CL_LIMIT) {
        const row = b2cl.get(d.placeOfSupply) || { pos: d.placeOfSupply, inv: [] };
        row.inv.push({ inum: d.number, idt: dmy(d.date), val: r(d.value), itms: itms(d.lines) });
        b2cl.set(d.placeOfSupply, row);
      } else {
        addB2cs(b2cs, d, inter, 1);
      }
    } else {
      const ntty = d.kind === "CRN" ? "C" : "D";
      if (registered) {
        const row = cdnr.get(d.buyerGstin) || { ctin: d.buyerGstin, nt: [] };
        row.nt.push({ ntty, nt_num: d.number, nt_dt: dmy(d.date), val: r(d.value), pos: d.placeOfSupply, rchrg: d.reverseCharge ? "Y" : "N", inv_typ: "R", itms: itms(d.lines) });
        cdnr.set(d.buyerGstin, row);
      } else if (inter && (d.preceding?.value ?? 0) > B2CL_LIMIT) {
        out.cdnur.push({ typ: "B2CL", ntty, nt_num: d.number, nt_dt: dmy(d.date), val: r(d.value), pos: d.placeOfSupply, itms: itms(d.lines) });
      } else {
        addB2cs(b2cs, d, inter, d.kind === "CRN" ? -1 : 1);
      }
    }
  }
  out.b2b = [...b2b.values()];
  out.b2cl = [...b2cl.values()];
  out.cdnr = [...cdnr.values()];
  out.b2cs = [...b2cs.values()].filter((x) => x.txval !== 0 || x.iamt !== 0 || x.camt !== 0 || x.samt !== 0).sort((a, b) => (a.pos + a.rt).localeCompare(b.pos + b.rt));
  out.hsn = [...hsn.values()].map((x, i) => ({ ...x, num: i + 1 }));
  out.nil = [...nil.entries()].map(([k, v]) => ({ sply_ty: k as "INTRB2B", expt_amt: v.expt, nil_amt: v.nil, ngsup_amt: 0 }));
  if (reverseSales) out.warnings.push(`${reverseSales} sale(s) are on reverse charge (the buyer pays the tax): they are listed with the reverse-charge flag and rate 0. Enter the rate of each in the portal.`);
  out.exp = [...exp.values()];
  if (supplyNotes) out.warnings.push(`${supplyNotes} SEZ credit / debit note(s) have no buyer GSTIN, so they are not in the file: enter them in the portal yourself.`);
  if (zeroRated) out.warnings.push(`${zeroRated} zero-rated document(s) are not built into this file: enter them in the exports section yourself. (Mark an export or SEZ invoice with its supply type to have it listed.)`);
  return out;
}

function addB2cs(map: Map<string, Gstr1["b2cs"][number]>, d: GstSaleDoc, inter: boolean, s: number) {
  for (const x of byRate(d.lines, s)) {
    const key = `${inter ? "INTER" : "INTRA"}|${d.placeOfSupply}|${x.rt}`;
    const cur = map.get(key) || { sply_ty: inter ? "INTER" : "INTRA", pos: d.placeOfSupply, typ: "OE" as const, rt: x.rt, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
    cur.txval = r(cur.txval + x.txval);
    cur.iamt = r(cur.iamt + x.iamt);
    cur.camt = r(cur.camt + x.camt);
    cur.samt = r(cur.samt + x.samt);
    map.set(key, cur);
  }
}

type Tax3 = { txval: number; iamt: number; camt: number; samt: number; csamt: number };
const zero3 = (): Tax3 => ({ txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 });

export type Gstr3b = {
  period: { from: string; to: string };
  /** 3.1 (a) outward taxable supplies other than zero rated, nil rated and exempt */
  outward: Tax3;
  /** 3.1 (b) zero rated */
  zeroRated: Tax3;
  /** 3.1 (c) nil rated and exempt */
  nilExempt: Tax3;
  /** 3.1 (d) inward supplies liable to reverse charge */
  reverse: Tax3;
  /** 3.2 inter-state supplies to unregistered persons, by place of supply */
  unregistered: { pos: string; txval: number; iamt: number }[];
  /** 4 input tax credit */
  itc: { rcm: Tax3; other: Tax3; reversed: Tax3; /** 4(D): credit that is not allowed (blocked, Section 17(5)); it is inside `other` and taken off again here */ ineligible: Tax3; net: Tax3 };
  /** 5 inward supplies that are exempt, nil rated or non-GST */
  inwardExempt: { inter: number; intra: number };
  /** Tax to pay before ITC (3.1 a + d output) and after */
  payable: { igst: number; cgst: number; sgst: number };
  warnings: string[];
};

export function buildGstr3b(input: { stateCode: string; from: string; to: string; sales: GstSaleDoc[]; purchases: GstPurchaseDoc[] }): Gstr3b {
  const o = zero3();
  const z = zero3();
  const n = zero3();
  const rev = zero3();
  const un = new Map<string, { pos: string; txval: number; iamt: number }>();
  const warnings: string[] = [];
  for (const d of input.sales) {
    const s = d.kind === "CRN" ? -1 : 1;
    const taxable = d.lines.reduce((a, l) => a + l.taxable, 0) * s;
    const igst = d.lines.reduce((a, l) => a + l.igst, 0) * s;
    const cgst = d.lines.reduce((a, l) => a + l.cgst, 0) * s;
    const sgst = d.lines.reduce((a, l) => a + l.sgst, 0) * s;
    if (d.reverseCharge && d.taxKind !== "ZERO") continue; // the buyer pays the tax: not in 3.1(a) or (c)
    if (d.supplyType) {
      // 3.1(b): export / SEZ supplies, with the IGST paid when the supply is not under LUT
      z.txval = r(z.txval + taxable);
      z.iamt = r(z.iamt + igst);
    } else if (d.taxKind === "ZERO") z.txval = r(z.txval + taxable);
    else if (d.taxKind === "EXEMPT" || d.lines.every((l) => l.ratePct === 0)) n.txval = r(n.txval + taxable);
    else {
      o.txval = r(o.txval + taxable);
      o.iamt = r(o.iamt + igst);
      o.camt = r(o.camt + cgst);
      o.samt = r(o.samt + sgst);
      if (!d.buyerGstin.trim() && d.placeOfSupply !== input.stateCode) {
        const cur = un.get(d.placeOfSupply) || { pos: d.placeOfSupply, txval: 0, iamt: 0 };
        cur.txval = r(cur.txval + taxable);
        cur.iamt = r(cur.iamt + igst);
        un.set(d.placeOfSupply, cur);
      }
    }
  }
  const rcm = zero3();
  const other = zero3();
  const reversed = zero3();
  const ineligible = zero3();
  const ex = { inter: 0, intra: 0 };
  for (const p of input.purchases) {
    const s = p.kind === "DBN" ? -1 : 1;
    if (p.taxKind === "REVERSE") {
      rev.txval = r(rev.txval + s * p.taxable);
      rev.iamt = r(rev.iamt + s * p.igst);
      rev.camt = r(rev.camt + s * p.cgst);
      rev.samt = r(rev.samt + s * p.sgst);
      if (p.recoverable) {
        rcm.iamt = r(rcm.iamt + s * p.igst);
        rcm.camt = r(rcm.camt + s * p.cgst);
        rcm.samt = r(rcm.samt + s * p.sgst);
      }
      continue;
    }
    if (p.taxKind === "EXEMPT" || p.taxKind === "ZERO" || (p.igst === 0 && p.cgst === 0 && p.sgst === 0)) {
      if (p.supplierState && p.supplierState !== input.stateCode) ex.inter = r(ex.inter + s * p.taxable);
      else ex.intra = r(ex.intra + s * p.taxable);
      continue;
    }
    if (!p.recoverable) {
      // Blocked credit: shown in 4(A) with every other inward supply and taken off in 4(D), so it never reaches the net credit.
      ineligible.iamt = r(ineligible.iamt + s * p.igst);
      ineligible.camt = r(ineligible.camt + s * p.cgst);
      ineligible.samt = r(ineligible.samt + s * p.sgst);
    }
    other.txval = r(other.txval + s * p.taxable);
    other.iamt = r(other.iamt + s * p.igst);
    other.camt = r(other.camt + s * p.cgst);
    other.samt = r(other.samt + s * p.sgst);
  }
  const net: Tax3 = {
    txval: 0,
    iamt: r(rcm.iamt + other.iamt - reversed.iamt - ineligible.iamt),
    camt: r(rcm.camt + other.camt - reversed.camt - ineligible.camt),
    samt: r(rcm.samt + other.samt - reversed.samt - ineligible.samt),
    csamt: 0,
  };
  if (input.purchases.some((p) => p.kind === "DBN")) warnings.push("Purchase debit notes reduce the input credit in this summary; check the 4(B) reversal rules for your case.");
  return {
    period: { from: input.from, to: input.to },
    outward: o, zeroRated: z, nilExempt: n, reverse: rev,
    unregistered: [...un.values()].filter((x) => x.txval !== 0),
    itc: { rcm, other, reversed, ineligible, net },
    inwardExempt: ex,
    payable: { igst: r(o.iamt + z.iamt + rev.iamt), cgst: r(o.camt + rev.camt), sgst: r(o.samt + rev.samt) },
    warnings,
  };
}

/** The input tax credit list: one row per purchase with its tax by component, and the credit that can be claimed. */
export function buildItcRows(purchases: GstPurchaseDoc[]) {
  return purchases
    .filter((p) => p.igst !== 0 || p.cgst !== 0 || p.sgst !== 0)
    .map((p) => {
      const s = p.kind === "DBN" ? -1 : 1;
      return {
        date: p.date, number: p.number, supplier: p.supplierName, gstin: p.supplierGstin, kind: p.kind,
        taxable: r(s * p.taxable), igst: r(s * p.igst), cgst: r(s * p.cgst), sgst: r(s * p.sgst),
        total: r(s * (p.igst + p.cgst + p.sgst)), eligible: p.recoverable && p.taxKind !== "REVERSE" ? "Yes" : p.taxKind === "REVERSE" ? "Reverse charge" : "No (blocked)",
      };
    });
}

/**
 * The lines of a credit / debit note that has no lines of its own: the linked invoice's lines in proportion to their
 * taxable value; the note's tax follows each line's own components. Sums are exact (nothing is lost to rounding).
 */
export function noteLinesFromInvoice(invoiceLines: GstLine[], net: number, vat: number): GstLine[] {
  const base = invoiceLines.filter((l) => l.taxable > 0);
  if (!base.length) return [];
  const taxable = allocateByWeights(net, base.map((l) => l.taxable));
  const lineTax = base.map((l) => l.igst + l.cgst + l.sgst);
  const tax = lineTax.every((t) => t === 0) ? base.map(() => 0) : allocateByWeights(vat, lineTax);
  return base.map((l, i) => {
    const t = lineTax[i];
    const parts = t > 0 ? allocateByWeights(tax[i], [l.igst, l.cgst, l.sgst]) : [0, 0, 0];
    return { hsn: l.hsn, description: l.description, unit: l.unit, qty: 0, ratePct: l.ratePct, taxable: taxable[i], igst: parts[0], cgst: parts[1], sgst: parts[2] };
  });
}

/**
 * Lines of a credit note when the note's own components were stored with it (Fix 88): the linked invoice supplies the HSN,
 * rate and weights; the note's stored IGST / CGST / SGST totals are spread over those lines by each line's own amount of
 * that component, so the lines add up to exactly what was posted. No linked tax lines = no lines (the caller blocks).
 */
export function noteLinesWithStored(invoiceLines: GstLine[], net: number, stored: { igst: number; cgst: number; sgst: number }): GstLine[] {
  const base = invoiceLines.filter((l) => l.taxable > 0);
  if (!base.length) return [];
  const taxable = allocateByWeights(net, base.map((l) => l.taxable));
  const spread = (total: number, pick: (l: GstLine) => number): number[] => {
    if (!(total > 0)) return base.map(() => 0);
    const weights = base.map(pick);
    return allocateByWeights(total, weights.every((w) => w === 0) ? base.map((l) => l.taxable) : weights);
  };
  const igst = spread(stored.igst, (l) => l.igst);
  const cgst = spread(stored.cgst, (l) => l.cgst);
  const sgst = spread(stored.sgst, (l) => l.sgst);
  return base.map((l, i) => ({ hsn: l.hsn, description: l.description, unit: l.unit, qty: 0, ratePct: l.ratePct, taxable: taxable[i], igst: igst[i], cgst: cgst[i], sgst: sgst[i] }));
}

/** A returned item of a credit note as saved in `credit_note_items` (net amount and the GST on it). */
export type NoteItemRow = { invoiceItemId: string; itemId: string; amount: number; vatAmount: number };

/**
 * Fix 351: lines of a credit note that returned items. Each returned item takes the HSN and rate of ITS OWN invoice line (by saved
 * line id, else by item when only one invoice line has that item), and its GST is split like that line's components. Without
 * this the note is spread over every invoice line of the same rate, so a laptop return moved value to the pens' HSN row.
 * null = cannot be done exactly (an item without a match, a line without tax, or totals that differ from what was posted):
 * the caller then keeps the older spread, so nothing is ever reported that the books do not hold.
 */
export function noteLinesFromItems(invoiceLines: GstLine[], rows: NoteItemRow[], net: number, stored: { igst: number; cgst: number; sgst: number }): GstLine[] | null {
  if (!rows.length) return null;
  const out: GstLine[] = [];
  for (const row of rows) {
    let l = row.invoiceItemId ? invoiceLines.find((b) => b.lineId === row.invoiceItemId) : undefined;
    if (!l && row.itemId) {
      const same = invoiceLines.filter((b) => b.itemId === row.itemId);
      if (same.length === 1) l = same[0];
    }
    if (!l) return null;
    const taxable = money(row.amount);
    const tax = money(row.vatAmount);
    const t = l.igst + l.cgst + l.sgst;
    let igst = 0, cgst = 0, sgst = 0;
    if (tax > 0) {
      if (!(t > 0)) return null;
      igst = money((tax * l.igst) / t);
      cgst = money((tax * l.cgst) / t);
      sgst = money(tax - igst - cgst);
    }
    out.push({ hsn: l.hsn, description: l.description, unit: l.unit, qty: 0, ratePct: l.ratePct, taxable, igst, cgst, sgst });
  }
  const sum = (pick: (l: GstLine) => number) => money(out.reduce((a, l) => a + pick(l), 0));
  const tol = 0.011 * out.length;
  if (Math.abs(sum((l) => l.taxable) - net) > tol) return null;
  if (Math.abs(sum((l) => l.igst) - stored.igst) > tol || Math.abs(sum((l) => l.cgst) - stored.cgst) > tol || Math.abs(sum((l) => l.sgst) - stored.sgst) > tol) return null;
  return out;
}

/** A credit note's tax by rate group (Fix 89): ratePct = the total GST rate, taxable and the tax of each component. */
export type NoteGroup = { ratePct: number; taxable: number; igst: number; cgst: number; sgst: number };

/**
 * Lines of a credit note saved with rate groups: each group's figures are spread over the linked invoice's lines of the SAME
 * rate (HSN and description come from them), in proportion to their taxable value. A group whose rate is not on the invoice
 * gives no lines at all, so the caller blocks instead of reporting a rate the invoice never had.
 */
export function noteLinesFromGroups(invoiceLines: GstLine[], groups: NoteGroup[]): GstLine[] {
  const base = invoiceLines.filter((l) => l.taxable > 0);
  const out: GstLine[] = [];
  for (const g of groups) {
    const cands = base.filter((l) => Math.abs(l.ratePct - g.ratePct) < 0.0005);
    if (!cands.length) return [];
    const w = cands.map((l) => l.taxable);
    const taxable = allocateByWeights(g.taxable, w);
    const igst = allocateByWeights(g.igst, w);
    const cgst = allocateByWeights(g.cgst, w);
    const sgst = allocateByWeights(g.sgst, w);
    cands.forEach((l, i) => out.push({ hsn: l.hsn, description: l.description, unit: l.unit, qty: 0, ratePct: l.ratePct, taxable: taxable[i], igst: igst[i], cgst: cgst[i], sgst: sgst[i] }));
  }
  return out;
}
