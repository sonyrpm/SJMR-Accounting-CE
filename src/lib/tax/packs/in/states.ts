/**
 * India GST state and union territory codes (the first two digits of a GSTIN and the "place of supply" code).
 * `utgst` marks the union territories without a legislature: they charge UTGST in place of SGST.
 * Code 25 (Daman and Diu) was merged into 26; it stays so that older GSTINs are still read.
 */
export type GstState = { code: string; name: string; utgst: boolean };

const row = (code: string, name: string, utgst = false): GstState => ({ code, name, utgst });

export const GST_STATES: GstState[] = [
  row("01", "Jammu and Kashmir"),
  row("02", "Himachal Pradesh"),
  row("03", "Punjab"),
  row("04", "Chandigarh", true),
  row("05", "Uttarakhand"),
  row("06", "Haryana"),
  row("07", "Delhi"),
  row("08", "Rajasthan"),
  row("09", "Uttar Pradesh"),
  row("10", "Bihar"),
  row("11", "Sikkim"),
  row("12", "Arunachal Pradesh"),
  row("13", "Nagaland"),
  row("14", "Manipur"),
  row("15", "Mizoram"),
  row("16", "Tripura"),
  row("17", "Meghalaya"),
  row("18", "Assam"),
  row("19", "West Bengal"),
  row("20", "Jharkhand"),
  row("21", "Odisha"),
  row("22", "Chhattisgarh"),
  row("23", "Madhya Pradesh"),
  row("24", "Gujarat"),
  row("25", "Daman and Diu", true),
  row("26", "Dadra and Nagar Haveli and Daman and Diu", true),
  row("27", "Maharashtra"),
  row("28", "Andhra Pradesh (before 2014 split)"),
  row("29", "Karnataka"),
  row("30", "Goa"),
  row("31", "Lakshadweep", true),
  row("32", "Kerala"),
  row("33", "Tamil Nadu"),
  row("34", "Puducherry"),
  row("35", "Andaman and Nicobar Islands", true),
  row("36", "Telangana"),
  row("37", "Andhra Pradesh"),
  row("38", "Ladakh", true),
  row("97", "Other Territory", true),
  row("99", "Centre Jurisdiction", true),
];

/** Codes that exist only to read old GSTINs: 25 (merged into 26) and 28 (Andhra Pradesh before the 2014 split). Not offered for new records. */
export const RETIRED_STATE_CODES = ["25", "28"];

/**
 * Place of supply of an export: code 96, "Foreign country". It is not a state: it is not in GST_STATES, so it is never offered as
 * a company or customer state and a GSTIN cannot start with it, but the tax calculation reads it (outside every state = IGST).
 */
export const FOREIGN_STATE: GstState = { code: "96", name: "Foreign country (export)", utgst: false };

const BY_CODE = new Map<string, GstState>([...GST_STATES, FOREIGN_STATE].map((state) => [state.code, state]));

export function gstState(code: unknown): GstState | null {
  return BY_CODE.get(String(code ?? "").trim()) || null;
}
