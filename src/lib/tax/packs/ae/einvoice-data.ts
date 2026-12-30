/**
 * UAE e-invoicing (PINT AE), data rules that do not depend on the file layout: the tax registration number (TRN),
 * the tax identification number (TIN) inside it, the Peppol address built from it, and the unit codes (UN/ECE
 * Recommendation 20) that an e-invoice line uses. Pure: no database, no screen.
 * Source of the rules: the Ministry of Finance mandatory field list and the Peppol PINT AE rules (Fix 262). The file
 * itself is built in pint-ae.ts; this file only holds the identifier and unit rules it uses.
 */

/** Digits only, from whatever the user typed (spaces, dashes and a leading "TRN" are dropped). */
export function cleanTrn(value: unknown): string {
  return String(value ?? "").replace(/\D+/g, "");
}

/** Fix 926: the company's own TRN as it is saved: empty, or 15 digits (spaces, dashes and a leading "TRN" are dropped; a letter is refused). */
export function companyTrn(value: unknown): { ok: true; trn: string } | { ok: false; error: string } {
  const raw = String(value ?? "").trim();
  const trn = raw.replace(/^TRN[\s:.-]*/i, "").replace(/[\s-]/g, "");
  if (!trn || /^\d{15}$/.test(trn)) return { ok: true, trn };
  return { ok: false, error: `A UAE TRN has exactly 15 digits. "${raw}" was not saved. Leave the box empty if the company is not registered.` };
}

/** Empty text when the TRN is a plausible UAE TRN (15 digits); otherwise the reason. */
export function trnProblem(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "No TRN.";
  const digits = cleanTrn(raw);
  if (digits.length !== 15) return `A UAE TRN has 15 digits; "${raw}" has ${digits.length}.`;
  if (/^(\d)\1{14}$/.test(digits)) return "The TRN is the same digit repeated.";
  // The official PINT-AE rule (ibr-132-ae): 15 characters, starting with 1 and ending with 03.
  if (!/^1\d{12}03$/.test(digits)) return `"${raw}" does not look like a UAE TRN: the official rule is 15 digits, starting with 1 and ending with 03.`;
  return "";
}

/** The tax identification number: the first 10 digits of a valid TRN, else empty. */
export function tinOf(value: unknown): string {
  return trnProblem(value) ? "" : cleanTrn(value).slice(0, 10);
}

/** The Peppol participant address of a business: scheme 0235 and its TIN. Empty when the TRN is not valid. */
export function peppolId(value: unknown): string {
  const tin = tinOf(value);
  return tin ? `0235:${tin}` : "";
}

/** An IBAN as typed (spaces, dashes, lower case) in the form banks print it for the system: upper case, no separators. */
export function normalizeIban(value: unknown): string {
  return String(value ?? "").replace(/[\s-]+/g, "").toUpperCase();
}

/** Empty text when this is a valid UAE IBAN (AE, 2 check digits, 19 digit bank code and account, ISO 7064 mod 97); otherwise the reason. */
export function ibanProblem(value: unknown): string {
  const iban = normalizeIban(value);
  if (!iban) return "No IBAN.";
  if (!/^AE\d{21}$/.test(iban)) return `A UAE IBAN has 23 characters: AE and 21 digits ("${iban}" does not).`;
  const moved = iban.slice(4) + iban.slice(0, 4);
  let rest = 0;
  for (const ch of moved) {
    const part = ch >= "A" && ch <= "Z" ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of part) rest = (rest * 10 + Number(d)) % 97;
  }
  return rest === 1 ? "" : `"${iban}" is not a valid IBAN: the check digits do not match. Copy it again from the bank letter.`;
}

export type UnitCode = { code: string; name: string };

/** The common units, by the words people type. Codes are UN/ECE Recommendation 20 with the Rec 21 packaging extension as the official PINT AE list spells it (packaging codes carry an X: XBX = box, XCA = can; C62 = one / piece). Every code here is on the official list (pint-ae-units.ts; a test pins it). */
const UNITS: Record<string, UnitCode> = {};
function add(code: string, name: string, words: string[]) {
  for (const w of words) UNITS[w] = { code, name };
}
add("C62", "One (piece)", ["NOS", "NO", "NOS.", "PC", "PCS", "PCS.", "PIECE", "PIECES", "UNIT", "UNITS", "EA", "EACH", "ITEM", "ITEMS", "QTY", "NUMBER", "NUMBERS", "LOT", "JOB", "ONE"]);
add("KGM", "Kilogram", ["KG", "KGS", "KILO", "KILOS", "KILOGRAM", "KILOGRAMS"]);
add("GRM", "Gram", ["G", "GM", "GMS", "GRAM", "GRAMS"]);
add("TNE", "Tonne", ["TON", "TONS", "TONNE", "TONNES"]);
add("LTR", "Litre", ["L", "LTR", "LTRS", "LITRE", "LITRES", "LITER", "LITERS"]);
add("MLT", "Millilitre", ["ML", "MLS", "MILLILITRE", "MILLILITER"]);
add("GLL", "Gallon (US)", ["GAL", "GALLON", "GALLONS"]);
add("MTR", "Metre", ["M", "MTR", "MTRS", "METER", "METERS", "METRE", "METRES"]);
add("CMT", "Centimetre", ["CM", "CMS", "CENTIMETRE", "CENTIMETER"]);
add("MMT", "Millimetre", ["MM", "MILLIMETRE", "MILLIMETER"]);
add("KMT", "Kilometre", ["KM", "KMS", "KILOMETRE", "KILOMETER"]);
add("FOT", "Foot", ["FT", "FOOT", "FEET"]);
add("INH", "Inch", ["IN", "INCH", "INCHES"]);
add("YRD", "Yard", ["YD", "YDS", "YARD", "YARDS"]);
add("MTK", "Square metre", ["SQM", "SQ.M", "SQ M", "M2", "SQMT", "SQUARE METRE", "SQUARE METER"]);
add("FTK", "Square foot", ["SQFT", "SQ.FT", "SQ FT", "SFT", "SQF", "FT2"]);
add("MTQ", "Cubic metre", ["CBM", "CUM", "M3", "CUBIC METRE", "CUBIC METER"]);
add("XBX", "Box", ["BOX", "BOXES", "BX"]);
add("XCT", "Carton", ["CTN", "CTNS", "CARTON", "CARTONS", "CT"]);
add("XCS", "Case", ["CASE", "CASES", "CS"]);
add("XPK", "Pack", ["PACK", "PACKS", "PKT", "PKTS", "PACKET", "PACKETS", "PAC", "PK"]);
add("SET", "Set", ["SET", "SETS"]);
add("PR", "Pair", ["PAIR", "PAIRS", "PR"]);
add("DZN", "Dozen", ["DOZ", "DOZEN", "DOZENS", "DZ"]);
add("XBG", "Bag", ["BAG", "BAGS", "BG"]);
add("XRO", "Roll", ["ROLL", "ROLLS", "ROL", "RO"]);
add("XBE", "Bundle", ["BUNDLE", "BUNDLES", "BDL", "BE"]);
add("XPF", "Pallet", ["PALLET", "PALLETS", "PLT", "PF"]);
add("XDR", "Drum", ["DRUM", "DRUMS", "DR"]);
add("XBO", "Bottle", ["BOTTLE", "BOTTLES", "BTL", "BO"]);
add("XCA", "Can", ["CAN", "CANS", "TIN", "CA"]);
add("HUR", "Hour", ["HR", "HRS", "HOUR", "HOURS", "H"]);
add("DAY", "Day", ["DAY", "DAYS"]);
add("WEE", "Week", ["WEEK", "WEEKS"]);
add("MON", "Month", ["MONTH", "MONTHS", "MTH"]);
add("ANN", "Year", ["YEAR", "YEARS", "YR"]);
add("LS", "Lump sum", ["LS", "LUMP SUM", "LUMPSUM"]);

/** The unit code for a unit as it is kept in the books. `known` is false when the text has no match (C62 is used). */
export function unitCodeFor(unit: unknown): { code: string; name: string; known: boolean } {
  const key = String(unit ?? "").trim().toUpperCase();
  if (!key) return { code: "C62", name: "One (piece)", known: true };
  const hit = UNITS[key];
  return hit ? { ...hit, known: true } : { code: "C62", name: "One (piece)", known: false };
}

// ---------------------------------------------------------------- Fix 629: scope, exports and exempt supplies (MoF guidelines V2.1)

/** The official exemption reason codes (PINT AE 1.0.5 code list Aligned-TaxExemptionCodes, VAT Decree-Law Art. 46). */
export const EXEMPTION_REASONS = [
  { code: "DL8.46.1", label: "Certain financial services" },
  { code: "DL8.46.2", label: "Supply of residential units (lease or sale)" },
  { code: "DL8.46.3", label: "Bare land" },
  { code: "DL8.46.4", label: "Local passenger transport" },
] as const;
export const isExemptionReason = (code: unknown): boolean => EXEMPTION_REASONS.some((r) => r.code === String(code ?? "").trim().toUpperCase());

/** Predefined buyer endpoints (guidelines 18.3.3): a buyer outside the framework / without a participant id, and an export buyer not on Peppol. */
export const ENDPOINT_NO_PARTICIPANT = "9900000098";
export const ENDPOINT_EXPORT = "9900000099";

/** Customer type for e-invoicing: 'business' or 'consumer'; "" = not chosen (a TRN means business, none means consumer, as before). */
export type BuyerType = "business" | "consumer" | "";
export function cleanBuyerType(value: unknown): BuyerType {
  const v = String(value ?? "").trim().toLowerCase();
  return v === "business" || v === "consumer" ? v : "";
}

/**
 * Is a sale to this customer e-invoiced? Guidelines 6.2: only supplies to natural persons who are not in business are outside;
 * a customer's tax registration status does not change the obligation. A customer marked Business is e-invoiced with or without a
 * TRN; one marked Consumer never is; one not marked keeps the earlier rule (a TRN means business).
 */
export function buyerInScope(trn: unknown, buyerType: unknown): boolean {
  const type = cleanBuyerType(buyerType);
  if (type) return type === "business";
  return String(trn ?? "").trim() !== "";
}

/** The two-letter country of a customer: party details country code, else AE; "--" (unknown, abroad) for a GCC / outside-GCC treatment without a code. */
export function buyerCountry(countryCode: unknown, treatment: unknown): string {
  const code = String(countryCode ?? "").trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(code)) return code;
  const t = String(treatment ?? "").trim().toLowerCase();
  return t === "non_gcc" || t.startsWith("gcc_") ? "--" : "AE";
}

/** Fix 630: the official credit note reasons (PINT AE 1.0.5 code list CreditReason, VAT Decree-Law Art. 61(1)); BTAE-03. */
export const CREDIT_REASONS = [
  { code: "DL8.61.1.A", label: "The supply was cancelled" },
  { code: "DL8.61.1.B", label: "The tax treatment changed (the nature of the supply changed)" },
  { code: "DL8.61.1.C", label: "The agreed price was changed (for example a retention or bad debt relief)" },
  { code: "DL8.61.1.D", label: "Goods or services were returned (in full or in part)" },
  { code: "DL8.61.1.E", label: "Tax was charged or applied in error" },
  { code: "VD", label: "Volume discount" },
] as const;
export function cleanCreditReason(value: unknown): string {
  const code = String(value ?? "").trim().toUpperCase();
  return CREDIT_REASONS.some((r) => r.code === code) ? code : "";
}
