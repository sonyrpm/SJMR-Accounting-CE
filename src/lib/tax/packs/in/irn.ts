/**
 * India e-invoice (P7): the JSON file for the Invoice Registration Portal (IRP), schema version 1.1.
 * Pure: a plain input in, the file and a list of problems out. The user uploads the file on the portal; the program
 * never sends anything. The field names follow the published NIC e-invoice schema; check them against the current
 * schema on the portal before relying on a file (the schema changes now and then).
 * UTGST is written as SGST (the portal has no UTGST field). Only B2B supply is built: a sale to an unregistered buyer,
 * an export and a SEZ supply are refused with a reason.
 */
import { money } from "../../../money.ts";
import { parseGstin } from "./gstin.ts";
import { gstState } from "./states.ts";
import { irpSchemaProblems } from "./irn-schema.ts";

export type IrnParty = { gstin: string; name: string; address: string; city: string; pin: string; stateCode: string };

export type IrnItem = {
  description: string;
  isService: boolean;
  hsn: string;
  qty: number;
  /** Unit as kept in the books (NOS, KG ...); mapped to the portal's unit code. */
  unit: string;
  unitPrice: number;
  /** Quantity x unit price, before discount. */
  gross: number;
  discount: number;
  taxable: number;
  ratePct: number;
  igst: number;
  cgst: number;
  /** SGST or UTGST. */
  sgst: number;
};

export type IrnInput = {
  docType: "INV" | "CRN" | "DBN";
  number: string;
  /** yyyy-mm-dd */
  date: string;
  reverseCharge: boolean;
  seller: IrnParty;
  buyer: IrnParty & { placeOfSupply: string };
  items: IrnItem[];
  /** Round-off of the document total (can be negative). */
  roundOff: number;
  /** Credit / debit note: the invoice it refers to. */
  preceding?: { number: string; date: string };
};

const UNITS: Record<string, string> = {
  NOS: "NOS", NO: "NOS", PCS: "PCS", PC: "PCS", PIECE: "PCS", PIECES: "PCS", KG: "KGS", KGS: "KGS", GM: "GMS", GMS: "GMS", G: "GMS",
  LTR: "LTR", L: "LTR", LITRE: "LTR", LITER: "LTR", MTR: "MTR", M: "MTR", METER: "MTR", METRE: "MTR", BOX: "BOX", SET: "SET", SETS: "SET",
  PAC: "PAC", PACK: "PAC", DOZ: "DOZ", DOZEN: "DOZ", BAG: "BAG", BAGS: "BAG", ROLL: "ROL", ROLLS: "ROL", TON: "TON", TONS: "TON", SQM: "SQM", SQF: "SQF", UNIT: "UNT", UNITS: "UNT",
};

/** The portal's unit code for a unit kept in the books; OTH when it has no match. */
export function irnUnit(unit: unknown): string {
  return UNITS[String(unit ?? "").trim().toUpperCase()] || "OTH";
}

/** yyyy-mm-dd to dd/mm/yyyy. */
export function irnDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

const NUM = (n: number) => money(n);
const NUM3 = (n: number) => Math.round(n * 1000) / 1000;

/** Everything the portal would reject that the books can know in advance. Empty = the file can be built. */
export function irnProblems(input: IrnInput): string[] {
  const out: string[] = [];
  const seller = parseGstin(input.seller.gstin);
  if (!seller.ok) out.push(`Company GSTIN: ${seller.error}`);
  else if (input.seller.stateCode && seller.value.stateCode !== input.seller.stateCode) out.push("Company GSTIN does not belong to the company's State.");
  if (input.seller.name.trim().length < 3) out.push("Company legal name must be at least 3 characters (Settings, Company).");
  if (!input.seller.address.trim()) out.push("Company address is empty (Settings, Company).");
  if (input.seller.city.trim().length < 3) out.push("Company city must be at least 3 characters (Settings, Company).");
  if (!/^[1-9][0-9]{5}$/.test(input.seller.pin)) out.push("Company PIN code must be 6 digits (Settings, Company).");
  if (!gstState(input.seller.stateCode)) out.push("Company State is not set (Settings, Company).");
  const buyer = parseGstin(input.buyer.gstin);
  if (!input.buyer.gstin.trim()) out.push("The buyer has no GSTIN: an e-invoice is only for a sale to a registered business (B2B).");
  else if (!buyer.ok) out.push(`Buyer GSTIN: ${buyer.error}`);
  if (input.buyer.name.trim().length < 3) out.push("Buyer name must be at least 3 characters.");
  if (!input.buyer.address.trim()) out.push("Buyer address is empty (Customers).");
  if (input.buyer.city.trim().length < 3) out.push("Buyer city must be at least 3 characters (Customers).");
  if (!/^[1-9][0-9]{5}$/.test(input.buyer.pin)) out.push("Buyer PIN code must be 6 digits (Customers).");
  if (!gstState(input.buyer.stateCode)) out.push("Buyer State is not set (Customers).");
  else if (buyer.ok && input.buyer.stateCode !== buyer.value.stateCode) out.push("Buyer GSTIN does not belong to the buyer's State (the portal rejects this).");
  if (!gstState(input.buyer.placeOfSupply)) out.push("The place of supply of the document is not a GST state.");
  // portal rule for the document number: up to 16 letters, digits, / and -, not starting with 0, / or -
  if (!/^[A-Za-z1-9][A-Za-z0-9/-]{0,15}$/.test(input.number)) out.push(`Document number "${input.number}" is not accepted by the portal (1 to 16 letters, digits, / or -, not starting with 0, / or -).`);
  if (!irnDate(input.date)) out.push("Document date is missing.");
  if (!input.items.length) out.push("The document has no items.");
  input.items.forEach((item, i) => {
    const n = i + 1;
    if (!/^(\d{4}|\d{6}|\d{8})$/.test(item.hsn)) out.push(`Item ${n} (${item.description || "no description"}): HSN / SAC is missing or not 4, 6 or 8 digits.`);
    if (!item.description.trim()) out.push(`Item ${n}: description is empty.`);
    else if (item.description.trim().length < 3) out.push(`Item ${n} (${item.description}): the portal needs a description of at least 3 characters.`);
    if (!(item.qty > 0)) out.push(`Item ${n}: quantity must be more than zero.`);
    if (item.igst > 0 && (item.cgst > 0 || item.sgst > 0)) out.push(`Item ${n}: IGST and CGST / SGST on the same item.`);
  });
  const inter = input.seller.stateCode && input.buyer.placeOfSupply && input.seller.stateCode !== input.buyer.placeOfSupply;
  if (input.items.some((it) => it.igst > 0) && !inter) out.push("IGST charged but the place of supply is the company's own State.");
  if (input.items.some((it) => (it.cgst > 0 || it.sgst > 0)) && inter) out.push("CGST / SGST charged on a supply to another State.");
  if (input.docType !== "INV" && !input.preceding?.number) out.push("A credit or debit note needs the invoice it refers to (link it to an invoice).");
  return out;
}

/** The IRP JSON (version 1.1). Throws when there are problems; call irnProblems first to show them. */
export function buildIrnJson(input: IrnInput): Record<string, unknown> {
  const problems = irnProblems(input);
  if (problems.length) throw new Error(problems.join(" "));
  const items = input.items.map((it, i) => {
    const total = NUM(it.taxable + it.igst + it.cgst + it.sgst);
    return {
      SlNo: String(i + 1),
      PrdDesc: it.description.slice(0, 300),
      IsServc: it.isService ? "Y" : "N",
      HsnCd: it.hsn,
      Qty: NUM3(it.qty),
      Unit: irnUnit(it.unit),
      UnitPrice: NUM3(it.unitPrice),
      TotAmt: NUM(it.gross),
      Discount: NUM(it.discount),
      AssAmt: NUM(it.taxable),
      GstRt: Math.round(it.ratePct * 1000) / 1000,
      IgstAmt: NUM(it.igst),
      CgstAmt: NUM(it.cgst),
      SgstAmt: NUM(it.sgst),
      CesRt: 0,
      CesAmt: 0,
      TotItemVal: total,
    };
  });
  const sum = (pick: (it: IrnItem) => number) => NUM(input.items.reduce((a, it) => a + pick(it), 0));
  const assVal = sum((it) => it.taxable);
  const cg = sum((it) => it.cgst);
  const sg = sum((it) => it.sgst);
  const ig = sum((it) => it.igst);
  const roundOff = NUM(input.roundOff);
  const file: Record<string, unknown> = {
    Version: "1.1",
    TranDtls: { TaxSch: "GST", SupTyp: "B2B", RegRev: input.reverseCharge ? "Y" : "N", IgstOnIntra: "N" },
    DocDtls: { Typ: input.docType, No: input.number, Dt: irnDate(input.date) },
    SellerDtls: { Gstin: input.seller.gstin.toUpperCase(), LglNm: input.seller.name, Addr1: input.seller.address.slice(0, 100), Loc: input.seller.city, Pin: Number(input.seller.pin), Stcd: input.seller.stateCode },
    BuyerDtls: { Gstin: input.buyer.gstin.toUpperCase(), LglNm: input.buyer.name, Pos: input.buyer.placeOfSupply, Addr1: input.buyer.address.slice(0, 100), Loc: input.buyer.city, Pin: Number(input.buyer.pin), Stcd: input.buyer.stateCode },
    ItemList: items,
    ValDtls: { AssVal: assVal, CgstVal: cg, SgstVal: sg, IgstVal: ig, CesVal: 0, Discount: 0, OthChrg: 0, RndOffAmt: roundOff, TotInvVal: NUM(assVal + cg + sg + ig + roundOff) },
  };
  if (input.docType !== "INV" && input.preceding) {
    file.RefDtls = { PrecDocDtls: [{ InvNo: input.preceding.number, InvDt: irnDate(input.preceding.date) }] };
  }
  // the finished file is checked once more against the portal's published rules, independent of the code above
  const schema = irpSchemaProblems(file);
  if (schema.length) throw new Error(schema.join(" "));
  return file;
}
