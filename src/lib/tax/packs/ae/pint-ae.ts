/**
 * Fix 262: UAE e-invoice file (Peppol PINT AE, UBL 2.1 XML) for a tax invoice (380) and a tax credit note (381).
 * Pure: a plain description of the document goes in, the XML text and the reasons it cannot be built come out. No database,
 * no screen, nothing is sent. The layout follows the Ministry of Finance "UAE Electronic Invoice Mandatory Fields" V1.1
 * (28 Oct 2026) and the official PINT-AE examples; the arithmetic follows the official Schematron rules, which are run
 * against these files by a test that needs Java (see pint-ae.test.mjs). Fix 478: built for PINT AE 1.0.5 (mandatory 2026-12-03),
 * and until that day also valid under 1.0.4 (pint-ae-version.ts).
 *
 * Built: standard rated (S) and zero rated (Z) supplies, in AED, to a buyer that has a TRN. Not built (the reasons name
 * them): exempt, reverse charge, free zone, deemed supply, exports, margin scheme, summary, continuous supply, agent
 * billing, e-commerce, foreign currency, and a seller or buyer without a TRN.
 */
import { cleanTrn, ENDPOINT_EXPORT, ENDPOINT_NO_PARTICIPANT, ibanProblem, isExemptionReason, normalizeIban, tinOf, trnProblem } from "./einvoice-data.ts";
import { PINT_UNIT_CODES } from "./pint-ae-units.ts";
import { LEGAL_ID_TYPES, PINT_AE_105_FROM, PINT_AE_CUSTOMIZATION_ID, PINT_AE_PROFILE_ID, serviceCodeRequired, uaeDate, UAE_SUBDIVISIONS } from "./pint-ae-version.ts";
import { expectedVatFils, filsOf, filsText, rateRule, RULE_SLACK_FILS, totalMismatch, vatRuleReasons } from "./einvoice-vat.ts";

export type PintParty = {
  details?: import("../../../party-details.ts").PartyDetails;
  name: string;
  tradeName?: string;
  trn: string;
  address: string;
  city: string;
  /** Emirate code: AUH, AJM, DXB, FUJ, RAK, SHJ or UAQ. */
  emirate: string;
  /** Registration number and its type (TL, EID, PAS, CD): the seller's legal registration identifier. */
  legalId?: string;
  legalIdType?: string;
  /** Who issued it: the authority name for a trade licence (TL), the two letter country code for a passport (PAS). */
  legalIdIssuer?: string;
  email?: string;
  phone?: string;
  /** Fix 629: the two-letter country of the address ("AE" when empty). A buyer abroad has no emirate. */
  country?: string;
  /** Fix 629: the region / state of an address outside the UAE (optional). */
  subdivision?: string;
  /** Fix 629: the buyer's 10-digit TIN when it has no TRN (a business that is not VAT registered). */
  tin?: string;
  /** Fix 629: the buyer's own Peppol address from Customers ("0235:1234567890"); wins over the derived one. */
  endpoint?: string;
};

export type PintLine = {
  name: string;
  description: string;
  quantity: number;
  unitCode: string;
  /** Quantity times unit price, before the discount share of this line. */
  gross: number;
  /** The share of the document discount that falls on this line (0 when none). */
  discount: number;
  /** Tax on this line as saved in the books. */
  vat: number;
  ratePct: number;
  /** S standard rated, Z zero rated, E exempt (Fix 629). Reverse charge is refused before it gets here. */
  category: "S" | "Z" | "E";
  isService: boolean;
  /** For goods the HS code (4 to 10 digits); for a service the service accounting code (BTAE-17, scheme SAC). Fix 270. */
  hsCode?: string;
  /** True when the line has no item (hand-typed text). Such a line has no item type or code, so the file is refused (Fix 270). */
  typed?: boolean;
};

export type PintDoc = {
  kind: "invoice" | "credit-note";
  no: string;
  issueDate: string;
  /** hh:mm:ss in UAE time. */
  issueTime: string;
  dueDate: string;
  currency: string;
  note?: string;
  buyerReference?: string;
  /** UN/CEFACT 4461 code, one of 1, 10, 20, 21, 30, 49, 54, 55, 68. */
  paymentMeansCode: string;
  /** The seller's IBAN (IBT-084). The official rule IBR-192-AE needs it whenever the payment means code is 30 (credit transfer). */
  payeeIban?: string;
  paymentTerms?: string;
  seller: PintParty;
  /** Alternate UAE seller endpoint assigned by the test provider. VAT registration still comes from the seller. */
  sellerEndpointTin?: string;
  buyer: PintParty;
  lines: PintLine[];
  /** The rounding the invoice carries (payable amount minus the amount with tax), 0 when none. */
  roundOff: number;
  /** What the books say the document totals are, to prove the file adds up. */
  storedTotal: number;
  /** A credit note names the invoice it corrects and why (a code of the official list). */
  billingRef?: { no: string; date: string };
  creditReasonCode?: string;
  /** Fix 478: the UAE date the file is made (YYYY-MM-DD), which decides the PINT AE 1.0.4 / 1.0.5 rules; today when not given. */
  rulesOn?: string;
  /** Fix 629: the customer type for e-invoicing ('business', 'consumer' or "" = a TRN means business). */
  buyerType?: string;
  /** Fix 629: a zero-rated export (transaction type 00000001, buyer abroad). */
  exportSale?: boolean;
  /** Fix 629: the exemption reason code (DL8.46.1-4) of exempt lines. */
  exemptReason?: string;
};

/** Fix 629: invoice type 480 / credit note type 81 when every line is exempt (guidelines 18.3.1), else 380 / 381. */
export function documentTypeCode(doc: Pick<PintDoc, "kind" | "lines">): string {
  const allExempt = doc.lines.length > 0 && doc.lines.every((l) => l.category === "E");
  if (doc.kind === "invoice") return allExempt ? "480" : "380";
  return allExempt ? "81" : "381";
}

/** Fix 629: the buyer's Peppol address (scheme:id): its own, its TIN, else the predefined export / no-participant endpoint. */
export function buyerEndpoint(doc: Pick<PintDoc, "buyer" | "exportSale">): { scheme: string; id: string; predefined: boolean } {
  const own = /^(\d{4}):([A-Za-z0-9._-]{1,60})$/.exec(String(doc.buyer.endpoint || "").trim());
  if (own) return { scheme: own[1], id: own[2], predefined: own[2] === ENDPOINT_NO_PARTICIPANT || own[2] === ENDPOINT_EXPORT };
  const country = (doc.buyer.country || "AE").toUpperCase();
  if (country === "AE" && cleanTrn(doc.buyer.trn)) return { scheme: "0235", id: tinOf(doc.buyer.trn), predefined: false };
  if (country === "AE" && /^1\d{9}$/.test(String(doc.buyer.tin || ""))) return { scheme: "0235", id: String(doc.buyer.tin), predefined: false };
  return { scheme: "0235", id: doc.exportSale ? ENDPOINT_EXPORT : ENDPOINT_NO_PARTICIPANT, predefined: true };
}

export type PintResult = { xml: string; fileName: string; uuid: string; problems: string[]; totals: { net: number; tax: number; payable: number } };

export const EMIRATES: Record<string, string> = {
  "ABU DHABI": "AUH", AUH: "AUH", AZ: "AUH",
  AJMAN: "AJM", AJM: "AJM",
  DUBAI: "DXB", DXB: "DXB",
  FUJAIRAH: "FUJ", FUJEIRAH: "FUJ", FUJ: "FUJ",
  "RAS AL KHAIMAH": "RAK", "RAS AL-KHAIMAH": "RAK", RAK: "RAK", "R.A.K": "RAK",
  SHARJAH: "SHJ", SHJ: "SHJ",
  "UMM AL QUWAIN": "UAQ", "UMM AL-QUWAIN": "UAQ", "UMM AL QAIWAIN": "UAQ", UAQ: "UAQ",
};
export const EMIRATE_NAMES: Record<string, string> = { AUH: "Abu Dhabi", AJM: "Ajman", DXB: "Dubai", FUJ: "Fujairah", RAK: "Ras Al Khaimah", SHJ: "Sharjah", UAQ: "Umm Al Quwain" };

/** The emirate code for a name or code as people write it, or "" when it is none of the seven. */
export function emirateCode(text: unknown): string {
  const key = String(text ?? "").trim().toUpperCase().replace(/\s+/g, " ");
  return EMIRATES[key] || "";
}

/** The one emirate named in a free address text, or "" when none or several are named. */
export function emirateInAddress(address: unknown): string {
  const up = ` ${String(address ?? "").toUpperCase().replace(/[^A-Z ]+/g, " ").replace(/\s+/g, " ")} `;
  const found = new Set<string>();
  for (const [name, code] of Object.entries(EMIRATES)) {
    if (name.length < 4) continue;
    if (up.includes(` ${name.replace(/[^A-Z ]+/g, " ")} `)) found.add(code);
  }
  return found.size === 1 ? [...found][0] : "";
}

/** Payment means code (UN/CEFACT 4461, the codes the official list allows) for the way the books record the payment. */
export function paymentMeansCode(method: unknown, hasIban = false): string {
  // 30 (credit transfer) is allowed only with the seller's IBAN (IBR-192-AE, Fix 266); without one the instrument is "not defined" (1)
  const transfer = hasIban ? "30" : "1";
  switch (String(method ?? "").toUpperCase()) {
    case "CASH": return "10";
    case "CHEQUE": case "PDC": return "20";
    case "BANK_TRANSFER": case "BANK": case "TRANSFER": return transfer;
    case "CREDIT": return transfer;
    case "CARD": return "1"; // the books do not say debit or credit card, so the instrument is "not defined"
    default: return transfer;
  }
}

/** Due date: the issue date plus the days the payment terms name ("30 days", "NET 45"), else the issue date itself. */
export function dueDateFor(issueDate: string, terms: unknown): string {
  const text = String(terms ?? "").toUpperCase();
  const m = /(?:NET\s*)?(\d{1,3})\s*(?:DAYS?|D)\b/.exec(text) || /\bNET\s*(\d{1,3})\b/.exec(text);
  const days = m ? Math.min(365, parseInt(m[1], 10)) : 0;
  if (!days) return issueDate;
  const d = new Date(`${issueDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** hh:mm:ss in UAE time (UTC+4, no daylight saving) of a stored timestamp; "00:00:00" when it cannot be read. */
export function uaeTime(stamp: unknown): string {
  const d = stamp instanceof Date ? stamp : new Date(String(stamp ?? ""));
  if (Number.isNaN(d.getTime())) return "00:00:00";
  return new Date(d.getTime() + 4 * 3600 * 1000).toISOString().slice(11, 19);
}

// ---- a version 5 (name based) UUID: the same document always gets the same UUID, with no table to keep it in ----
function sha1(bytes: number[]): number[] {
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const len = bytes.length;
  const msg = bytes.slice();
  msg.push(0x80);
  while (msg.length % 64 !== 56) msg.push(0);
  const bits = len * 8;
  for (let i = 7; i >= 0; i--) msg.push(i >= 4 ? 0 : (bits >>> (i * 8)) & 0xff);
  const rol = (n: number, s: number) => ((n << s) | (n >>> (32 - s))) >>> 0;
  for (let off = 0; off < msg.length; off += 64) {
    const w: number[] = [];
    for (let i = 0; i < 16; i++) w[i] = ((msg[off + i * 4] << 24) | (msg[off + i * 4 + 1] << 16) | (msg[off + i * 4 + 2] << 8) | msg[off + i * 4 + 3]) >>> 0;
    for (let i = 16; i < 80; i++) w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) {
      let f: number, k: number;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const t = (rol(a, 5) + (f >>> 0) + e + k + w[i]) >>> 0;
      e = d; d = c; d = d >>> 0; c = rol(b, 30); b = a; a = t;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0; h[4] = (h[4] + e) >>> 0;
  }
  const out: number[] = [];
  for (const v of h) out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
  return out;
}
const NAMESPACE = "6ba7b8119dad11d180b400c04fd430c8"; // the RFC 4122 URL namespace
export function uuidV5(name: string): string {
  const ns = NAMESPACE.match(/../g)!.map((x) => parseInt(x, 16));
  const text = Array.from(new TextEncoder().encode(name));
  const hash = sha1([...ns, ...text]).slice(0, 16);
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ---- number and text helpers ----
const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const money2 = (n: number): string => r2(n).toFixed(2);
function plain(n: number, max: number): string {
  const s = n.toFixed(max);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}
/** Fix 269: an amount written with at least two decimals, like the official sample (250.00, 12.3456). */
export function amountText(n: number, maxDecimals: number): string {
  const s = plain(n, maxDecimals);
  if (!s.includes(".")) return `${s}.00`;
  return s.split(".")[1].length < 2 ? `${s}0` : s;
}
function esc(v: unknown): string {
  return Array.from(String(v ?? "")).filter((ch) => { const c = ch.charCodeAt(0); return !(c <= 8 || c === 11 || c === 12 || (c >= 14 && c <= 31)); }).join("").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Fix 470b: the slack of aligned-ibrp-s-09 in fils (u:slack(..., 0.02), inclusive). */
export const RATE_RULE_SLACK_FILS = Number(RULE_SLACK_FILS);

/**
 * Fix 470b: the rate rule of aligned-ibrp-s-09 in whole fils, worked out as the official Schematron does it in xs:decimal:
 * round(abs(taxable) x percent / 100, 2), .5 upwards, with the percent as written in the file. Exact BigInt maths
 * (einvoice-vat.ts), so 50.50 at 5% = 2.525 is 2.53 (a float product can land on 2.5249999... and give 2.52).
 */
export function rateRuleFils(taxable: number, ratePct: number): number {
  return Number(expectedVatFils(filsOf(taxable), ratePct));
}

/** Fix 470b: true when a standard-rate breakdown meets aligned-ibrp-s-09 (|abs(tax) - rule| <= 0.02 inclusive, exact). */
export function rateGroupWithinSlack(tax: number, taxable: number, ratePct: number): boolean {
  return rateRule(filsOf(tax), filsOf(taxable), ratePct).ok;
}

/** The reasons this document cannot be an e-invoice yet, in plain words. Empty when the file can be built. */
export function pintProblems(doc: PintDoc): string[] {
  const out: string[] = [];
  const rulesOn = doc.rulesOn || uaeDate();
  const noun = doc.kind === "invoice" ? "invoice" : "credit note";
  if (!doc.no.trim()) out.push(`The ${noun} has no number.`);
  if (!ISO_DATE.test(doc.issueDate)) out.push(`The ${noun} date is not a date.`);
  if (doc.currency !== "AED") out.push(`This ${noun} is in ${doc.currency || "no currency"}. Only AED e-invoices are built in this version.`);
  if (!doc.lines.length) out.push(`The ${noun} has no lines.`);
  if (doc.sellerEndpointTin !== undefined && !/^[0-9]{10}$/.test(doc.sellerEndpointTin)) {
    out.push("The seller’s test Peppol ID must have a 10-digit TIN.");
  }
  if (doc.kind === "invoice" && doc.paymentMeansCode === "30") {
    const bad = ibanProblem(doc.payeeIban);
    if (bad) out.push(`The payment is a credit transfer, which needs your IBAN: ${bad} Enter it in Settings > E-invoicing.`);
  }
  const sellerTrn = trnProblem(doc.seller.trn);
  if (sellerTrn) out.push(`Your company TRN: ${sellerTrn} Set it in Settings > Company profile.`);
  if (!doc.seller.name.trim()) out.push("Your company name is missing (Settings > Company profile).");
  if (!doc.seller.address.trim()) out.push("Your company address is missing (Settings > Company profile).");
  if (!doc.seller.city.trim()) out.push("Your company city is missing (Settings > Company profile).");
  if (!doc.seller.emirate) out.push("Your company emirate is not known. Use one of the seven emirates as the default place of supply, or write it in the company address.");
  else if (!UAE_SUBDIVISIONS.has(doc.seller.emirate)) out.push(`Your company emirate "${doc.seller.emirate}" is not one of the seven emirate codes (AUH, DXB, SHJ, UAQ, FUJ, AJM, RAK).`);
  if (!doc.seller.legalId?.trim() || !doc.seller.legalIdType) out.push("Your trade licence number and its type are missing (Settings > E-invoicing).");
  else if (!LEGAL_ID_TYPES.has(doc.seller.legalIdType)) out.push(`Your trade licence type "${doc.seller.legalIdType}" is not one of TL, EID, PAS or CD (Settings > E-invoicing).`);
  if (doc.seller.legalIdType === "TL" && !doc.seller.legalIdIssuer?.trim()) out.push("The authority that issued your trade licence is missing (Settings > E-invoicing).");
  if (doc.seller.legalIdType === "PAS" && !/^[A-Z]{2}$/.test(String(doc.seller.legalIdIssuer || "").trim().toUpperCase())) out.push("A passport needs the two letter country code that issued it (Settings > E-invoicing).");
  const who = doc.buyer.name || "The customer";
  const buyerCountry = (doc.buyer.country || "AE").toUpperCase();
  const abroad = buyerCountry !== "AE";
  const business = String(doc.buyerType || "").toLowerCase() === "business";
  const typeCode = documentTypeCode(doc);
  if (!/^[A-Z]{2}$/.test(buyerCountry)) out.push(`${who} is outside the UAE but its country is not known. Enter the two-letter country code in Customers > Party details > Country code.`);
  if (String(doc.buyerType || "").toLowerCase() === "consumer") out.push(`${who} is marked as a consumer (a person not in business). A consumer sale is not e-invoiced.`);
  if (doc.buyer.trn.trim()) {
    // a typed TRN must be a real one (a UAE buyer); a buyer abroad keeps its own tax number out of the file
    const buyerTrn = abroad ? "" : trnProblem(doc.buyer.trn);
    if (buyerTrn) out.push(`${who}: ${buyerTrn}`);
  } else if (!abroad && !business) {
    out.push(`${who} has no TRN. If it is a business (a company, trader or government body), set "Customer type (e-invoicing)" to Business in Customers; a consumer sale is not e-invoiced.`);
  } else if (!abroad) {
    // Fix 629: a business without a TRN: its own TIN or Peppol address, else the predefined endpoint with its registration number (ibr-135-ae)
    const ep = buyerEndpoint(doc);
    if (ep.predefined && !String(doc.buyer.legalId || "").trim()) out.push(`${who} has no TRN and no Peppol address, so the e-invoice must carry its trade licence (or other registration) number. Enter it in Customers > Party details > Legal registration number.`);
  }
  if (doc.buyer.tin && !/^1\d{9}$/.test(doc.buyer.tin)) out.push(`${who}: the TIN "${doc.buyer.tin}" must be 10 digits starting with 1 (Customers > Party details).`);
  if (doc.exportSale && !abroad) out.push(`${who} has a UAE address. An export e-invoice needs the buyer's country outside the UAE (Customers > Party details > Country code).`);
  if (!doc.exportSale && abroad && doc.lines.some((l) => l.category === "Z")) out.push(`${who} is outside the UAE and the invoice is zero rated: make it an export (the customer's tax treatment "Outside the GCC" or a GCC treatment, and its country code).`);
  if (doc.exportSale && doc.lines.some((l) => l.category !== "Z")) out.push(`An export e-invoice must be zero rated. Set the invoice VAT to Zero rated, or remove the customer's foreign country if this is not an export.`);
  if (!doc.buyer.name.trim()) out.push("The customer has no name.");
  if (!doc.buyer.address.trim()) out.push(`${who} has no address.`);
  if (!doc.buyer.city.trim()) out.push(`${who} has no city.`);
  if (abroad && !String(doc.buyer.subdivision || "").trim()) out.push(`${who} is outside the UAE: enter its region or state in Customers > Party details > Emirate / state / country subdivision.`);
  if (!abroad) {
    if (!doc.buyer.emirate) out.push(`${who} has no emirate (choose the place of supply of the customer or write the emirate in the address).`);
    else if (!UAE_SUBDIVISIONS.has(doc.buyer.emirate)) out.push(`${who}: the emirate "${doc.buyer.emirate}" is not one of the seven emirate codes (AUH, DXB, SHJ, UAQ, FUJ, AJM, RAK).`);
  }
  if (doc.lines.some((l) => l.category === "E") && !isExemptionReason(doc.exemptReason)) out.push("Exempt lines need an exemption reason code. Choose it in Settings > E-invoicing (Exemption reason).");
  // ibr-136-ae: a type 480 invoice / type 81 credit note names the buyer's legal registration
  if ((typeCode === "480" || typeCode === "81") && !(String(doc.buyer.legalId || "").trim() && doc.buyer.legalIdType)) out.push(`An exempt e-invoice must carry ${who}'s legal registration (trade licence) number and its type. Enter them in Customers > Party details.`);

  if (doc.buyer.legalId?.trim() && doc.buyer.legalIdType && !LEGAL_ID_TYPES.has(doc.buyer.legalIdType)) out.push(`${doc.buyer.name || "The customer"}: the registration type "${doc.buyer.legalIdType}" is not one of TL, EID, PAS or CD.`);
  doc.lines.forEach((l, i) => {
    const at = `Line ${i + 1}`;
    if (!l.name.trim()) out.push(`${at} has no item name.`);
    if (!(l.quantity > 0)) out.push(`${at} has no quantity.`);
    if (l.category === "S" && !(l.ratePct > 0)) out.push(`${at} is standard rated but has no tax rate.`);
    if (l.category === "E" && Math.abs(l.vat) > 0.0001) out.push(`${at} is exempt but carries VAT.`);
    if (!PINT_UNIT_CODES.has(String(l.unitCode || ""))) out.push(`${at} (${l.name || "no name"}) has the unit code "${l.unitCode}", which is not on the official list (UN/ECE Rec 20 / 21).`);
    if (l.typed) out.push(`${at} (${l.name || "no name"}) is hand-typed and has no item. Choose an item from the list, or add a service item with a service code (Items), then change the line.`);
    // Fix 478: PINT AE 1.0.5 removed ibr-185-ae, so the service code (BTAE-17) is needed only while 1.0.4 is still in force
    else if (l.isService && !String(l.hsCode || "").trim() && serviceCodeRequired(rulesOn)) out.push(`${at} (${l.name || "no name"}) is a service without a service code. Open the item in Items and fill "Service code (e-invoice)". From ${PINT_AE_105_FROM} (PINT AE 1.0.5) the service code is optional.`);
    else if (!l.isService && !String(l.hsCode || "").trim()) out.push(`${at} (${l.name || "no name"}) is goods without an HS code. Choose an item that has an HS code, or mark the item as a service.`);
  });
  if (doc.kind === "credit-note") {
    if (!doc.billingRef?.no) out.push("The credit note is not linked to an invoice. An e-credit note must name the invoice it corrects.");
    if (!doc.creditReasonCode) out.push("The credit note has no reason that matches the official list.");
  }
  if (!out.length) {
    // Fix 470b: the saved figures must agree exactly (the file carries them as saved); the VAT of each rate is checked exactly
    const off = totalMismatch(doc.lines, doc.roundOff, doc.storedTotal);
    if (off) out.push(`The lines add up to ${filsText(off.lines)} but the ${noun} total is ${filsText(off.total)}. Correct the document before making the file.`);
    out.push(...vatRuleReasons(doc.lines));
  }
  return out;
}

type Group = { category: "S" | "Z" | "E"; ratePct: number; taxable: number; tax: number };
function totalsOf(doc: PintDoc): { net: number; tax: number; inclusive: number; payable: number; groups: Group[] } {
  const groups = new Map<string, Group>();
  let net = 0;
  let tax = 0;
  for (const l of doc.lines) {
    const lineNet = r2(l.gross - l.discount);
    const lineTax = l.category !== "S" ? 0 : r2(l.vat);
    net = r2(net + lineNet);
    tax = r2(tax + lineTax);
    const rate = l.category !== "S" ? 0 : l.ratePct;
    const key = `${l.category}:${rate}`;
    const g = groups.get(key) || { category: l.category, ratePct: rate, taxable: 0, tax: 0 };
    g.taxable = r2(g.taxable + lineNet);
    g.tax = r2(g.tax + lineTax);
    groups.set(key, g);
  }
  const inclusive = r2(net + tax);
  return { net, tax, inclusive, payable: r2(inclusive + doc.roundOff), groups: [...groups.values()] };
}

function partyXml(p: PintParty, role: "seller" | "buyer", endpointTin = tinOf(p.trn), endpoint?: { scheme: string; id: string; predefined: boolean }): string {
  const country = (p.country || "AE").toUpperCase();
  const scheme = endpoint?.scheme || "0235";
  const endpointId = endpoint?.id || endpointTin;
  // Fix 629: a buyer at a predefined endpoint (no TRN) is named by its registration number (IBT-046, ibr-135-ae)
  const partyId = role === "buyer" && endpoint?.predefined && !cleanTrn(p.trn) && p.legalId?.trim()
    ? `
      <cac:PartyIdentification>
        <cbc:ID>${esc(p.legalId.trim())}</cbc:ID>
      </cac:PartyIdentification>`
    : "";
  const subentity = country === "AE" ? p.emirate : String(p.subdivision || "").trim();
  // the VAT registration of a UAE party only (ibr-132-ae); a buyer without a TRN or abroad has none in the file
  const taxScheme = role === "seller" || (country === "AE" && cleanTrn(p.trn))
    ? `
      <cac:PartyTaxScheme>
        <cbc:CompanyID>${esc(cleanTrn(p.trn))}</cbc:CompanyID>
        <cac:TaxScheme>
          <cbc:ID>VAT</cbc:ID>
        </cac:TaxScheme>
      </cac:PartyTaxScheme>`
    : "";
  const legal = role === "seller"
    ? `<cac:PartyLegalEntity>
        <cbc:RegistrationName>${esc(p.name)}</cbc:RegistrationName>
        <cbc:CompanyID schemeAgencyID="${esc(p.legalIdType)}"${p.legalIdIssuer?.trim() ? ` schemeAgencyName="${esc(p.legalIdIssuer.trim())}"` : ""}>${esc(p.legalId)}</cbc:CompanyID>
      </cac:PartyLegalEntity>`
    : `<cac:PartyLegalEntity>
        <cbc:RegistrationName>${esc(p.name)}</cbc:RegistrationName>${p.legalId?.trim() && p.legalIdType ? `
        <cbc:CompanyID schemeAgencyID="${esc(p.legalIdType)}"${p.legalIdIssuer?.trim() ? ` schemeAgencyName="${esc(p.legalIdIssuer.trim())}"` : ""}>${esc(p.legalId)}</cbc:CompanyID>` : ""}
      </cac:PartyLegalEntity>`;
  const contact = p.email || p.phone
    ? `
      <cac:Contact>${p.phone ? `
        <cbc:Telephone>${esc(p.phone)}</cbc:Telephone>` : ""}${p.email ? `
        <cbc:ElectronicMail>${esc(p.email)}</cbc:ElectronicMail>` : ""}
      </cac:Contact>`
    : "";
  return `<cac:Party>
      <cbc:EndpointID schemeID="${esc(scheme)}">${esc(endpointId)}</cbc:EndpointID>${partyId}${p.tradeName && p.tradeName !== p.name ? `
      <cac:PartyName>
        <cbc:Name>${esc(p.tradeName)}</cbc:Name>
      </cac:PartyName>` : ""}
      <cac:PostalAddress>
        <cbc:StreetName>${esc(p.address)}</cbc:StreetName>
        <cbc:CityName>${esc(p.city)}</cbc:CityName>${subentity ? `
        <cbc:CountrySubentity>${esc(subentity)}</cbc:CountrySubentity>` : ""}
        <cac:Country>
          <cbc:IdentificationCode>${esc(country)}</cbc:IdentificationCode>
        </cac:Country>
      </cac:PostalAddress>${taxScheme}
      ${legal}${contact}
    </cac:Party>`;
}

/** Build the file. When `problems` is not empty the xml is empty: nothing half-made is handed out. */
export function buildPintAe(doc: PintDoc): PintResult {
  const problems = pintProblems(doc);
  const safeNo = doc.no.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "document";
  const fileName = `${safeNo}-${doc.kind === "invoice" ? "e-invoice" : "e-credit-note"}.xml`;
  const uuid = uuidV5(`sjmr:${cleanTrn(doc.seller.trn)}:${doc.kind}:${doc.no}`);
  const t = totalsOf(doc);
  const totals = { net: t.net, tax: t.tax, payable: t.payable };
  if (problems.length) return { xml: "", fileName, uuid, problems, totals };

  const isInvoice = doc.kind === "invoice";
  const root = isInvoice ? "Invoice" : "CreditNote";
  const ns = isInvoice ? "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" : "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2";
  const cur = doc.currency;
  const amt = (tag: string, n: number, indent = "      "): string => `${indent}<cbc:${tag} currencyID="${cur}">${money2(n)}</cbc:${tag}>`;

  const subtotals = t.groups.map((g) => `      <cac:TaxSubtotal>
${amt("TaxableAmount", g.taxable, "        ")}
${amt("TaxAmount", g.tax, "        ")}
        <cac:TaxCategory>
          <cbc:ID>${g.category}</cbc:ID>${g.category === "E" ? "" : `
          <cbc:Percent>${plain(g.ratePct, 2)}</cbc:Percent>`}${g.category === "E" ? `
          <cbc:TaxExemptionReasonCode>${esc(String(doc.exemptReason || "").toUpperCase())}</cbc:TaxExemptionReasonCode>` : ""}
          <cac:TaxScheme>
            <cbc:ID>VAT</cbc:ID>
          </cac:TaxScheme>
        </cac:TaxCategory>
      </cac:TaxSubtotal>`).join("\n");

  const lines = doc.lines.map((l, i) => {
    const lineNet = r2(l.gross - l.discount);
    const lineTax = l.category !== "S" ? 0 : r2(l.vat);
    const rate = l.category !== "S" ? 0 : l.ratePct;
    const price = l.quantity > 0 ? l.gross / l.quantity : 0;
    const priceText = amountText(Math.round(price * 1e6) / 1e6, 6);
    const lineTag = isInvoice ? "InvoiceLine" : "CreditNoteLine";
    const qtyTag = isInvoice ? "InvoicedQuantity" : "CreditedQuantity";
    const discount = l.discount > 0 ? `
      <cac:AllowanceCharge>
        <cbc:ChargeIndicator>false</cbc:ChargeIndicator>
        <cbc:AllowanceChargeReasonCode>95</cbc:AllowanceChargeReasonCode>
        <cbc:AllowanceChargeReason>Discount</cbc:AllowanceChargeReason>
${amt("Amount", l.discount, "        ")}
      </cac:AllowanceCharge>` : "";
    return `  <cac:${lineTag}>
      <cbc:ID>${i + 1}</cbc:ID>
      <cbc:${qtyTag} unitCode="${esc(l.unitCode)}">${plain(l.quantity, 4)}</cbc:${qtyTag}>
${amt("LineExtensionAmount", lineNet)}${discount}
      <cac:Item>
        <cbc:Description>${esc(l.description || l.name)}</cbc:Description>
        <cbc:Name>${esc(l.name)}</cbc:Name>
${l.isService && l.hsCode ? `        <cac:AdditionalItemIdentification>
          <cbc:ID schemeID="SAC">${esc(l.hsCode)}</cbc:ID>
        </cac:AdditionalItemIdentification>
` : ""}        <cac:CommodityClassification>
          <cbc:CommodityCode>${l.isService ? "S" : "G"}</cbc:CommodityCode>${!l.isService && l.hsCode ? `
          <cbc:ItemClassificationCode listID="HS">${esc(l.hsCode)}</cbc:ItemClassificationCode>` : ""}
        </cac:CommodityClassification>
        <cac:ClassifiedTaxCategory>
          <cbc:ID>${l.category}</cbc:ID>${l.category === "E" ? "" : `
          <cbc:Percent>${plain(rate, 2)}</cbc:Percent>`}${l.category === "E" ? `
          <cbc:TaxExemptionReasonCode>${esc(String(doc.exemptReason || "").toUpperCase())}</cbc:TaxExemptionReasonCode>` : ""}
          <cac:TaxScheme>
            <cbc:ID>VAT</cbc:ID>
          </cac:TaxScheme>
        </cac:ClassifiedTaxCategory>
      </cac:Item>
      <cac:Price>
        <cbc:PriceAmount currencyID="${cur}">${priceText}</cbc:PriceAmount>
        <cbc:BaseQuantity unitCode="${esc(l.unitCode)}">1</cbc:BaseQuantity>
        <cac:AllowanceCharge>
          <cbc:ChargeIndicator>false</cbc:ChargeIndicator>
          <cbc:Amount currencyID="${cur}">${money2(0)}</cbc:Amount>
          <cbc:BaseAmount currencyID="${cur}">${priceText}</cbc:BaseAmount>
        </cac:AllowanceCharge>
      </cac:Price>
      <cac:ItemPriceExtension>
${amt("Amount", r2(lineNet + lineTax), "        ")}${l.category === "E" ? "" : `
        <cac:TaxTotal>
${amt("TaxAmount", lineTax, "          ")}
        </cac:TaxTotal>`}
      </cac:ItemPriceExtension>
    </cac:${lineTag}>`;
  }).join("\n");

  const rounding = Math.abs(doc.roundOff) > 0.0001 ? `\n${amt("PayableRoundingAmount", doc.roundOff)}` : "";
  const typeCode = documentTypeCode(doc);
  const header = isInvoice
    ? `    <cbc:InvoiceTypeCode>${typeCode}</cbc:InvoiceTypeCode>`
    : `    <cbc:CreditNoteTypeCode>${typeCode}</cbc:CreditNoteTypeCode>`;
  const dueDate = isInvoice ? `\n    <cbc:DueDate>${esc(doc.dueDate)}</cbc:DueDate>` : "";
  const billing = doc.billingRef
    ? `\n    <cac:BillingReference>
      <cac:InvoiceDocumentReference>
        <cbc:ID>${esc(doc.billingRef.no)}</cbc:ID>${ISO_DATE.test(doc.billingRef.date) ? `
        <cbc:IssueDate>${esc(doc.billingRef.date)}</cbc:IssueDate>` : ""}
      </cac:InvoiceDocumentReference>
    </cac:BillingReference>`
    : "";
  const discrepancy = !isInvoice && doc.creditReasonCode
    ? `\n    <cac:DiscrepancyResponse>
      <cbc:ResponseCode>${esc(doc.creditReasonCode)}</cbc:ResponseCode>
    </cac:DiscrepancyResponse>`
    : "";
  const payment = isInvoice
    ? `\n    <cac:PaymentMeans>
      <cbc:PaymentMeansCode>${esc(doc.paymentMeansCode)}</cbc:PaymentMeansCode>${doc.paymentMeansCode === "30" && doc.payeeIban ? `
      <cac:PayeeFinancialAccount>
        <cbc:ID>${esc(normalizeIban(doc.payeeIban))}</cbc:ID>
      </cac:PayeeFinancialAccount>` : ""}
    </cac:PaymentMeans>${doc.paymentTerms?.trim() ? `
    <cac:PaymentTerms>
      <cbc:Note>${esc(doc.paymentTerms.trim().slice(0, 300))}</cbc:Note>
    </cac:PaymentTerms>` : ""}`
    : "";

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<${root} xmlns="${ns}"
  xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
  xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:CustomizationID>${PINT_AE_CUSTOMIZATION_ID}</cbc:CustomizationID>
  <cbc:ProfileID>${PINT_AE_PROFILE_ID}</cbc:ProfileID>
  <cbc:ProfileExecutionID>${doc.exportSale ? "00000001" : "00000000"}</cbc:ProfileExecutionID>
  <cbc:ID>${esc(doc.no)}</cbc:ID>
  <cbc:UUID>${uuid}</cbc:UUID>
  <cbc:IssueDate>${esc(doc.issueDate)}</cbc:IssueDate>
  <cbc:IssueTime>${esc(doc.issueTime)}</cbc:IssueTime>${dueDate}
${header}${doc.note?.trim() ? `
  <cbc:Note>${esc(doc.note.trim().slice(0, 300))}</cbc:Note>` : ""}
  <cbc:DocumentCurrencyCode>${cur}</cbc:DocumentCurrencyCode>${doc.buyerReference?.trim() ? `
  <cbc:BuyerReference>${esc(doc.buyerReference.trim())}</cbc:BuyerReference>` : ""}${discrepancy}${billing}
  <cac:AccountingSupplierParty>
    ${partyXml(doc.seller, "seller", doc.sellerEndpointTin)}
  </cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>
    ${partyXml(doc.buyer, "buyer", undefined, buyerEndpoint(doc))}
  </cac:AccountingCustomerParty>${doc.exportSale ? `
  <cac:Delivery>
    <cac:DeliveryLocation>
      <cac:Address>
        <cbc:StreetName>${esc(doc.buyer.address)}</cbc:StreetName>
        <cbc:CityName>${esc(doc.buyer.city)}</cbc:CityName>
        <cbc:CountrySubentity>${esc(String(doc.buyer.subdivision || "").trim())}</cbc:CountrySubentity>
        <cac:Country>
          <cbc:IdentificationCode>${esc((doc.buyer.country || "").toUpperCase())}</cbc:IdentificationCode>
        </cac:Country>
      </cac:Address>
    </cac:DeliveryLocation>
  </cac:Delivery>` : ""}${payment}
  <cac:TaxTotal>
${amt("TaxAmount", t.tax, "    ")}
${subtotals}
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
${amt("LineExtensionAmount", t.net, "    ")}
${amt("TaxExclusiveAmount", t.net, "    ")}
${amt("TaxInclusiveAmount", t.inclusive, "    ")}${rounding.replace(/^\n {6}/, "\n    ")}
${amt("PayableAmount", t.payable, "    ")}
  </cac:LegalMonetaryTotal>
${lines}
</${root}>
`;
  return { xml, fileName, uuid, problems: [], totals };
}
