/**
 * Fix 646: the tax codes of a General company. A row of the rate list (tax_rates) is a tax code version: its code, the label printed
 * for customers, its category (standard, reduced, zero-rated, exempt, out of scope), where it may be used (sales, purchases, both),
 * the authority it is paid to, an exemption reason and the dates it is valid. Two active versions of one code may not overlap.
 * Pure: the server checks and stores; documents use `taxCodeProblem` on their date and side.
 */

export const TAX_CATEGORIES = ["standard", "reduced", "zero", "exempt", "out_of_scope"] as const;
export type TaxCategory = (typeof TAX_CATEGORIES)[number];
export const TAX_CATEGORY_LABEL: Record<TaxCategory, string> = {
  standard: "Standard",
  reduced: "Reduced",
  zero: "Zero-rated",
  exempt: "Exempt",
  out_of_scope: "Out of scope",
};

export const TAX_SCOPES = ["both", "sales", "purchases"] as const;
export type TaxScope = (typeof TAX_SCOPES)[number];
export const TAX_SCOPE_LABEL: Record<TaxScope, string> = { both: "Sales and purchases", sales: "Sales only", purchases: "Purchases only" };

export type TaxCodeFields = {
  code: string;
  label: string;
  category: TaxCategory;
  scope: TaxScope;
  authority: string;
  exemptReason: string;
  /** ISO date or "" (no limit). */
  validFrom: string;
  validTo: string;
};

export type TaxCodeRow = TaxCodeFields & { id: string; name: string; rate: number; isActive: boolean };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function text(v: unknown, max: number): string {
  return Array.from(String(v ?? ""))
    .filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127)
    .join("")
    .trim()
    .slice(0, max + 1);
}

/** The category a rate has when none was chosen (older rows): above 0 = standard, 0 = exempt when its name says so, else zero-rated. */
export function defaultCategory(name: string, rate: number): TaxCategory {
  if (rate > 0) return "standard";
  return /exempt/i.test(name) ? "exempt" : /out.?of.?scope/i.test(name) ? "out_of_scope" : "zero";
}

/** A stored row read with safe defaults (no code = the rate's name). */
export function taxCodeOf(row: Record<string, unknown>): TaxCodeFields {
  const name = String(row.name ?? "");
  const rate = Number(row.rate) || 0;
  const cat = String(row.category ?? "") as TaxCategory;
  const scope = String(row.scope ?? "") as TaxScope;
  const day = (v: unknown) => {
    const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? "").slice(0, 10);
    return DAY.test(s) ? s : "";
  };
  return {
    code: String(row.code ?? "").trim() || name,
    label: String(row.label ?? "").trim(),
    category: TAX_CATEGORIES.includes(cat) ? cat : defaultCategory(name, rate),
    scope: TAX_SCOPES.includes(scope) ? scope : "both",
    authority: String(row.authority ?? "").trim(),
    exemptReason: String(row.exempt_reason ?? row.exemptReason ?? "").trim(),
    validFrom: day(row.valid_from ?? row.validFrom),
    validTo: day(row.valid_to ?? row.validTo),
  };
}

/** The VAT kind a document gets from a category (zero-rated and exempt / out of scope stay apart in the register). */
export function kindForCategory(category: TaxCategory): "STANDARD" | "ZERO" | "EXEMPT" {
  return category === "zero" ? "ZERO" : category === "exempt" || category === "out_of_scope" ? "EXEMPT" : "STANDARD";
}

const overlap = (a: { validFrom: string; validTo: string }, b: { validFrom: string; validTo: string }) =>
  (a.validFrom || "0000-01-01") <= (b.validTo || "9999-12-31") && (b.validFrom || "0000-01-01") <= (a.validTo || "9999-12-31");

/**
 * Checks the tax-code fields of a rate typed in Settings. `others` = the other rows (their code fields read with taxCodeOf).
 * Returns the clean fields or one plain reason.
 */
export function checkTaxCode(
  input: Record<string, unknown>,
  rate: { name: string; rate: number; isActive: boolean; id?: string },
  others: TaxCodeRow[],
): { ok: true; value: TaxCodeFields } | { ok: false; reason: string } {
  const code = text(input.code, 20) || rate.name;
  if (code.length > 20) return { ok: false, reason: "The tax code can have up to 20 characters." };
  const label = text(input.label, 40);
  if (label.length > 40) return { ok: false, reason: "The label for customers can have up to 40 characters." };
  const authority = text(input.authority, 40);
  if (authority.length > 40) return { ok: false, reason: "The authority can have up to 40 characters." };
  const exemptReason = text(input.exemptReason, 120);
  if (exemptReason.length > 120) return { ok: false, reason: "The exemption reason can have up to 120 characters." };
  const category = String(input.category || defaultCategory(rate.name, rate.rate)) as TaxCategory;
  if (!TAX_CATEGORIES.includes(category)) return { ok: false, reason: "Choose the category of the tax code." };
  const scope = String(input.scope || "both") as TaxScope;
  if (!TAX_SCOPES.includes(scope)) return { ok: false, reason: "Choose where the tax code may be used." };
  if ((category === "standard" || category === "reduced") && !(rate.rate > 0)) return { ok: false, reason: `A ${TAX_CATEGORY_LABEL[category].toLowerCase()} tax code needs a rate above 0%.` };
  if ((category === "zero" || category === "exempt" || category === "out_of_scope") && rate.rate !== 0) return { ok: false, reason: `A ${TAX_CATEGORY_LABEL[category].toLowerCase()} tax code has a rate of 0%.` };
  if (exemptReason && !(category === "zero" || category === "exempt" || category === "out_of_scope")) return { ok: false, reason: "An exemption reason belongs to a zero-rated, exempt or out-of-scope code." };
  const validFrom = String(input.validFrom ?? "").trim();
  const validTo = String(input.validTo ?? "").trim();
  if (validFrom && !DAY.test(validFrom)) return { ok: false, reason: "Valid from is not a date." };
  if (validTo && !DAY.test(validTo)) return { ok: false, reason: "Valid to is not a date." };
  if (validFrom && validTo && validFrom > validTo) return { ok: false, reason: "Valid from is after Valid to." };
  const value: TaxCodeFields = { code, label, category, scope, authority, exemptReason, validFrom, validTo };
  if (rate.isActive) {
    const clash = others.find((o) => o.id !== rate.id && o.isActive && o.code.toLowerCase() === code.toLowerCase() && overlap(o, value));
    if (clash) return { ok: false, reason: `Tax code ${code} already has an active version (${clash.name}) for these dates. Give the versions dates that do not overlap.` };
  }
  return { ok: true, value };
}

/** Why a tax code cannot be used on a document of this side and date, or "". */
export function taxCodeProblem(row: TaxCodeRow, side: "sales" | "purchases", date: string): string {
  const what = row.code || row.name;
  if (row.scope !== "both" && row.scope !== side) return `Tax code ${what} is for ${row.scope === "sales" ? "sales" : "purchases"} only.`;
  if (DAY.test(date)) {
    if (row.validFrom && date < row.validFrom) return `Tax code ${what} is valid from ${row.validFrom}; this document is dated ${date}.`;
    if (row.validTo && date > row.validTo) return `Tax code ${what} was valid until ${row.validTo}; this document is dated ${date}.`;
  }
  return "";
}
