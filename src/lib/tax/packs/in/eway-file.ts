/**
 * India e-way bill file for the e-way bill portal (manual upload: Generate in bulk / JSON upload). Built from the same
 * e-invoice document the program already checks, plus the transport details. Needs no IRN, so a company that must make
 * e-way bills but is not required to e-invoice can use it. Pure: input in, file and problems out.
 * Field names follow the e-way bill API (version 1.0.x); the portal checks the file again when it is uploaded.
 */
import { parseGstin } from "./gstin.ts";

type Rec = Record<string, unknown>;
export type EwayTransport = {
  mode: string;
  distance: number | string;
  vehicleNo?: string;
  vehicleType?: string;
  transporterId?: string;
  transporterName?: string;
  docNo?: string;
  /** yyyy-mm-dd */
  docDate?: string;
};

const VEHICLE = /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}$/;
const dmy = (iso: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || "")); return m ? `${m[3]}/${m[2]}/${m[1]}` : ""; };
const cut = (v: unknown, max: number) => String(v ?? "").replace(/[^\x20-\x7e]/g, " ").replace(/[\\"]/g, "").trim().slice(0, max);
const n2 = (n: number) => Math.round(n * 100) / 100;

/** Reasons the file cannot be made. Empty = fine. `doc` is the e-invoice document (IRP shape) of the invoice. */
export function ewayFileProblems(doc: Rec | null, t: EwayTransport, totalIncludingTax: number): string[] {
  const out: string[] = [];
  if (!doc) return ["The invoice file could not be prepared. Fix the problems listed for the invoice first."];
  const mode = String(t.mode || "1");
  if (!["1", "2", "3", "4"].includes(mode)) out.push("Choose the transport mode: Road, Rail, Air or Ship.");
  const dist = Number(t.distance);
  if (!Number.isInteger(dist) || dist < 0 || dist > 4000) out.push("The distance is a whole number of kilometres from 0 to 4000 (0 = the portal works it out from the PIN codes).");
  const veh = cut(t.vehicleNo, 20).toUpperCase().replace(/[\s-]/g, "");
  const trans = cut(t.transporterId, 15).toUpperCase();
  if (trans && !parseGstin(trans).ok) out.push("The transporter GSTIN is not in the GSTIN format.");
  if (mode === "1") {
    if (veh && !VEHICLE.test(veh)) out.push("The vehicle number looks like KL07CD1234.");
  } else if (!cut(t.docNo, 15) || !dmy(String(t.docDate || ""))) out.push("For rail, air or ship give the transport document number and its date.");
  if (!(totalIncludingTax > 0)) out.push("The invoice total must be more than zero.");
  return out;
}

/** The e-way bill upload file ({version, billLists}). Part B (vehicle) may be left empty and filled on the portal. */
export function buildEwayFile(doc: Rec, t: EwayTransport): Record<string, unknown> {
  const sell = doc.SellerDtls as Rec;
  const buy = doc.BuyerDtls as Rec;
  const d = doc.DocDtls as Rec;
  const v = doc.ValDtls as Rec;
  const items = (doc.ItemList as Rec[]).map((it) => {
    const rate = Number(it.GstRt) || 0;
    const inter = Number(it.IgstAmt) > 0;
    const hasTax = Number(it.IgstAmt) + Number(it.CgstAmt) + Number(it.SgstAmt) > 0;
    return {
      productName: cut(it.PrdDesc, 100),
      productDesc: cut(it.PrdDesc, 100),
      hsnCode: Number(it.HsnCd),
      quantity: Number(it.Qty),
      qtyUnit: String(it.Unit),
      taxableAmount: n2(Number(it.AssAmt)),
      sgstRate: hasTax && !inter ? rate / 2 : 0,
      cgstRate: hasTax && !inter ? rate / 2 : 0,
      igstRate: inter ? rate : 0,
      cessRate: 0,
    };
  });
  const mode = String(t.mode || "1");
  const veh = cut(t.vehicleNo, 20).toUpperCase().replace(/[\s-]/g, "");
  const bill: Record<string, unknown> = {
    userGstin: String(sell.Gstin),
    supplyType: "O",
    subSupplyType: 1,
    subSupplyDesc: "",
    docType: "INV",
    docNo: String(d.No),
    docDate: String(d.Dt),
    transType: 1,
    fromGstin: String(sell.Gstin),
    fromTrdName: cut(sell.LglNm, 100),
    fromAddr1: cut(sell.Addr1, 120),
    fromAddr2: "",
    fromPlace: cut(sell.Loc, 50),
    fromPincode: Number(sell.Pin),
    actFromStateCode: Number(sell.Stcd),
    fromStateCode: Number(sell.Stcd),
    toGstin: String(buy.Gstin),
    toTrdName: cut(buy.LglNm, 100),
    toAddr1: cut(buy.Addr1, 120),
    toAddr2: "",
    toPlace: cut(buy.Loc, 50),
    toPincode: Number(buy.Pin),
    actToStateCode: Number(buy.Stcd),
    toStateCode: Number(buy.Stcd),
    totalValue: n2(Number(v.AssVal)),
    cgstValue: n2(Number(v.CgstVal)),
    sgstValue: n2(Number(v.SgstVal)),
    igstValue: n2(Number(v.IgstVal)),
    cessValue: 0,
    totInvValue: n2(Number(v.TotInvVal)),
    transMode: Number(mode),
    transDistance: Number(t.distance) || 0,
    itemList: items,
  };
  if (mode === "1" && veh) { bill.vehicleNo = veh; bill.vehicleType = t.vehicleType === "O" ? "O" : "R"; }
  const tid = cut(t.transporterId, 15).toUpperCase();
  if (tid) bill.transporterId = tid;
  const tname = cut(t.transporterName, 100);
  if (tname) bill.transporterName = tname;
  if (cut(t.docNo, 15)) bill.transDocNo = cut(t.docNo, 15);
  if (dmy(String(t.docDate || ""))) bill.transDocDate = dmy(String(t.docDate));
  return { version: "1.0.0621", billLists: [bill] };
}

/** Independent check of the finished file against the e-way bill rules (lengths, ranges, patterns, sums). */
export function ewayFileSchemaProblems(file: unknown): string[] {
  const out: string[] = [];
  const f = (file && typeof file === "object" ? file : {}) as Rec;
  const bills = Array.isArray(f.billLists) ? (f.billLists as Rec[]) : [];
  if (!bills.length) return ["The file has no bill."];
  const GST = /^[0-9]{2}[0-9A-Z]{13}$/;
  bills.forEach((b, i) => {
    const w = `Bill ${i + 1}`;
    const s = (k: string) => String(b[k] ?? "");
    const num = (k: string) => (typeof b[k] === "number" ? (b[k] as number) : NaN);
    if (!GST.test(s("userGstin")) || !GST.test(s("fromGstin")) || !GST.test(s("toGstin"))) out.push(`${w}: a GSTIN is not valid.`);
    if (b.supplyType !== "O" && b.supplyType !== "I") out.push(`${w}: supply type must be O or I.`);
    if (!/^(0[1-9]|[12][0-9]|3[01])\/(0[1-9]|1[0-2])\/(19|20)[0-9]{2}$/.test(s("docDate"))) out.push(`${w}: document date must be dd/mm/yyyy.`);
    if (!/^[A-Za-z0-9/-]{1,16}$/.test(s("docNo"))) out.push(`${w}: document number must be 1 to 16 letters, digits, / or -.`);
    for (const k of ["fromPincode", "toPincode"]) { const v = num(k); if (!Number.isInteger(v) || v < 100000 || v > 999999) out.push(`${w}: ${k} must be a 6-digit number.`); }
    for (const k of ["fromStateCode", "toStateCode", "actFromStateCode", "actToStateCode"]) { const v = num(k); if (!Number.isInteger(v) || v < 1 || v > 99) out.push(`${w}: ${k} must be a state code.`); }
    if (s("fromTrdName").length < 1 || s("toTrdName").length < 1) out.push(`${w}: trade names are required.`);
    if (!Number.isInteger(num("transDistance")) || num("transDistance") < 0 || num("transDistance") > 4000) out.push(`${w}: distance must be 0 to 4000.`);
    if (![1, 2, 3, 4].includes(num("transMode"))) out.push(`${w}: transport mode must be 1 to 4.`);
    if (b.vehicleNo !== undefined && !VEHICLE.test(s("vehicleNo"))) out.push(`${w}: vehicle number format.`);
    const list = Array.isArray(b.itemList) ? (b.itemList as Rec[]) : [];
    if (!list.length || list.length > 250) out.push(`${w}: 1 to 250 items are needed.`);
    let taxable = 0;
    list.forEach((it, j) => {
      const n = `${w} item ${j + 1}`;
      if (typeof it.productName !== "string" || !it.productName.trim()) out.push(`${n}: product name is empty.`);
      if (!Number.isInteger(it.hsnCode) || String(it.hsnCode).length < 4 || String(it.hsnCode).length > 8) out.push(`${n}: HSN must be 4 to 8 digits.`);
      if (typeof it.qtyUnit !== "string" || it.qtyUnit.length < 3) out.push(`${n}: unit code is missing.`);
      if (!(Number(it.quantity) > 0)) out.push(`${n}: quantity must be more than zero.`);
      taxable += Number(it.taxableAmount) || 0;
      if (Number(it.igstRate) > 0 && (Number(it.cgstRate) > 0 || Number(it.sgstRate) > 0)) out.push(`${n}: IGST and CGST / SGST together.`);
    });
    if (Math.abs(taxable - num("totalValue")) > 1) out.push(`${w}: total value does not equal the items.`);
    if (Math.abs(num("totalValue") + num("cgstValue") + num("sgstValue") + num("igstValue") + num("cessValue") - num("totInvValue")) > 1) out.push(`${w}: invoice value does not equal value + taxes.`);
  });
  return out;
}
