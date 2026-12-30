/**
 * India GST: export and SEZ sales, kept simple for a small company (Fix 100).
 *  - "under LUT" = without payment of IGST: the sale is zero-rated, no tax is charged.
 *  - "with IGST" = on payment of IGST: IGST is charged (an export always goes to another country, so it is inter-state).
 *  - Export: place of supply "Foreign country (96)". SEZ: the SEZ unit's state; its GSTIN is required.
 * Switched on or off in Settings. Not built: shipping bill details, an SEZ sale inside the company's own state with IGST,
 * e-invoice files for these sales.
 */
import type { Sql } from "../../../db.ts";

export type SupplyType = "" | "EXPORT_LUT" | "EXPORT_IGST" | "SEZ_LUT" | "SEZ_IGST";

export const SUPPLY_LABELS: Record<Exclude<SupplyType, "">, string> = {
  EXPORT_LUT: "Export under LUT (no GST)",
  EXPORT_IGST: "Export with IGST",
  SEZ_LUT: "SEZ supply under LUT (no GST)",
  SEZ_IGST: "SEZ supply with IGST",
};

export const FOREIGN_CODE = "96";
export const FOREIGN_PLACE_ID = "place-in-96";
export const FOREIGN_PLACE_NAME = "Foreign country (export)";

export function normalizeSupplyType(value: unknown): SupplyType {
  const v = String(value ?? "").trim().toUpperCase();
  return v in SUPPLY_LABELS ? (v as SupplyType) : "";
}

export const isExportSupply = (t: string) => t.startsWith("EXPORT");
export const isSezSupply = (t: string) => t.startsWith("SEZ");
/** Under LUT: without payment of IGST. */
export const isWithoutPayment = (t: string) => t.endsWith("_LUT");

export function supplyLabel(t: string): string {
  return SUPPLY_LABELS[normalizeSupplyType(t) as Exclude<SupplyType, "">] || "";
}

/** The line Rule 46 wants on the invoice of such a supply. */
export function supplyDeclaration(t: string): string {
  switch (normalizeSupplyType(t)) {
    case "EXPORT_LUT": return "SUPPLY MEANT FOR EXPORT UNDER LETTER OF UNDERTAKING (LUT) WITHOUT PAYMENT OF IGST";
    case "EXPORT_IGST": return "SUPPLY MEANT FOR EXPORT ON PAYMENT OF IGST";
    case "SEZ_LUT": return "SUPPLY TO SEZ UNIT UNDER LETTER OF UNDERTAKING (LUT) WITHOUT PAYMENT OF IGST";
    case "SEZ_IGST": return "SUPPLY TO SEZ UNIT ON PAYMENT OF IGST";
    default: return "";
  }
}

/** The reason a document cannot be saved with this supply type, or "". Pure: the caller reads the facts from the books. */
export function supplyProblem(i: {
  type: SupplyType;
  /** The Settings switch. */
  enabled: boolean;
  /** The type the document already has (an old export invoice stays editable if the switch is turned off). */
  hadType: SupplyType;
  /** Tax kind after pricing: STANDARD, ZERO, EXEMPT, REVERSE. */
  kind: string;
  taxTotal: number;
  placeCode: string;
  companyState: string;
  buyerGstin: string;
  /** Settings switch (Fix 102): an SEZ supply with IGST inside the company's own state is allowed (IGST is charged). */
  sezSameState?: boolean;
}): string {
  const t = i.type;
  if (!t) return i.placeCode === FOREIGN_CODE ? "The place of supply 'Foreign country' is only for export sales: choose an export supply type." : "";
  if (!i.enabled && t !== i.hadType) return "Export and SEZ sales are switched off. Turn them on in Settings, Tax.";
  if (isWithoutPayment(t)) {
    if (i.kind !== "ZERO") return `${SUPPLY_LABELS[t]} must use the tax rate "Zero rated (export / SEZ)": no GST is charged under LUT.`;
  } else if (i.kind !== "STANDARD" || !(i.taxTotal > 0)) {
    return `${SUPPLY_LABELS[t]} charges IGST: choose a tax rate above 0.`;
  }
  if (isExportSupply(t)) {
    if (i.placeCode !== FOREIGN_CODE) return `An export uses the place of supply "${FOREIGN_PLACE_NAME} (96)".`;
    return "";
  }
  if (!i.placeCode || i.placeCode === FOREIGN_CODE) return "An SEZ sale uses the State of the SEZ unit as its place of supply.";
  if (!i.buyerGstin.trim()) return "An SEZ sale needs the buyer's GSTIN: enter it in Customers.";
  if (t === "SEZ_IGST" && i.placeCode === i.companyState && !i.sezSameState) {
    return "An SEZ sale with IGST inside your own state is switched off. Turn on \"SEZ with IGST inside own state\" in Settings, Tax.";
  }
  return "";
}

/** The Foreign country place, added on first use (a company's places are filled once; this one only exists when exports are used). */
export async function ensureForeignPlace(sql: Sql): Promise<void> {
  await sql.query(
    `insert into places_of_supply (id, name, code, is_active, sort_order)
     values ($1, $2, $3, true, 96)
     on conflict do nothing`,
    [FOREIGN_PLACE_ID, FOREIGN_PLACE_NAME, FOREIGN_CODE],
  );
}
