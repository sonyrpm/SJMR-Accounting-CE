/**
 * Rules for the tax number, state and item tax code of the company, its customers, suppliers and items.
 * A pack without party states (UAE) keeps today's behaviour exactly: the tax number is stored as typed and nothing else is checked.
 * India: the GSTIN must be valid, its first two digits are the state, and a state that is also chosen must be the same.
 */
import { packMeta } from "./meta.ts";
import { parseGstin } from "./packs/in/gstin.ts";
import { GST_STATES, RETIRED_STATE_CODES, gstState } from "./packs/in/states.ts";

export type TaxIdResult = { ok: true; taxId: string; stateCode: string } | { ok: false; error: string };

/** The tax number of a party or company. Empty is allowed everywhere (an unregistered customer has none). */
export function checkTaxId(regime: unknown, raw: unknown): TaxIdResult {
  const meta = packMeta(regime);
  const text = String(raw ?? "");
  if (!meta.partyState) return { ok: true, taxId: text, stateCode: "" };
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, taxId: "", stateCode: "" };
  const parsed = parseGstin(trimmed);
  if (!parsed.ok) return { ok: false, error: `${meta.taxIdLabel}: ${parsed.error}` };
  return { ok: true, taxId: parsed.value.gstin, stateCode: parsed.value.stateCode };
}

/**
 * Fix 830: a tax number read from an import file. Same as checkTaxId, plus the pack's digit count: a number written only in digits
 * (spaces and dashes allowed) must have that many; one with letters (a foreign tax number) is kept as typed.
 */
export function checkImportTaxId(regime: unknown, raw: unknown): TaxIdResult {
  const base = checkTaxId(regime, raw);
  const meta = packMeta(regime);
  if (!base.ok || !meta.taxIdDigits) return base;
  const text = String(raw ?? "").trim();
  if (!/^[\d\s-]+$/.test(text)) return { ok: true, taxId: text, stateCode: base.stateCode };
  const digits = text.replace(/\D/g, "");
  if (/^0+$/.test(digits)) return { ok: true, taxId: "", stateCode: "" };
  if (digits.length !== meta.taxIdDigits) return { ok: false, error: `${meta.taxIdLabel} ${text} has ${digits.length} digits; a ${meta.taxIdLabel} has ${meta.taxIdDigits}.` };
  return { ok: true, taxId: digits, stateCode: base.stateCode };
}

/** Item tax code (HSN for goods, SAC for services): digits only, 4, 6 or 8 long. Empty is allowed. */
export function checkItemTaxCode(regime: unknown, raw: unknown): { ok: true; code: string } | { ok: false; error: string } {
  const meta = packMeta(regime);
  if (!meta.itemTaxCodeLabel) return { ok: true, code: "" };
  const code = String(raw ?? "").replace(/\s+/g, "");
  if (!code) return { ok: true, code: "" };
  if (!/^(\d{4}|\d{6}|\d{8})$/.test(code)) return { ok: false, error: `${meta.itemTaxCodeLabel} must be 4, 6 or 8 digits.` };
  return { ok: true, code };
}

/** The state named by the tax number and the state chosen must be the same one. `chosen` is a GST state code or empty. */
export function sameStateOrProblem(regime: unknown, taxId: string, chosen: string, chosenName = ""): string {
  const meta = packMeta(regime);
  if (!meta.partyState || !taxId || !chosen) return "";
  const parsed = parseGstin(taxId);
  if (!parsed.ok || parsed.value.stateCode === chosen) return "";
  const fromId = gstState(parsed.value.stateCode)?.name ?? parsed.value.stateCode;
  return `${meta.taxIdLabel} ${parsed.value.gstin} belongs to ${fromId} (${parsed.value.stateCode}), but the state is ${chosenName || gstState(chosen)?.name || chosen} (${chosen}).`;
}

/** The company: its tax number and state. A valid number fills a missing state; a wrong or unknown state is refused. */
export function checkCompanyTax(regime: unknown, input: { taxId: unknown; stateCode: unknown }): { ok: true; taxId: string; stateCode: string } | { ok: false; error: string } {
  const meta = packMeta(regime);
  const id = checkTaxId(regime, input.taxId);
  if (!id.ok) return id;
  if (!meta.partyState) return { ok: true, taxId: id.taxId, stateCode: "" };
  let state = String(input.stateCode ?? "").trim();
  if (state && (!gstState(state) || state === "96")) return { ok: false, error: `State code ${state} is not a GST state code.` };
  const clash = sameStateOrProblem(regime, id.taxId, state);
  if (clash) return { ok: false, error: clash };
  if (!state) state = id.stateCode;
  return { ok: true, taxId: id.taxId, stateCode: state };
}

/** The states a company, customer or supplier of this regime can choose from (empty for a pack without party states). */
export function stateChoices(regime: unknown): { code: string; name: string }[] {
  if (!packMeta(regime).partyState) return [];
  return GST_STATES.filter((s) => !RETIRED_STATE_CODES.includes(s.code)).map((s) => ({ code: s.code, name: s.name }));
}

/** Label of the tax number for a regime, "TRN" when the regime is unknown (screens never throw for a label). */
export function taxIdLabelOf(regime: unknown): string {
  try {
    return packMeta(regime).taxIdLabel;
  } catch {
    return "TRN";
  }
}

/** Screens: does the open company's pack carry party states and an item tax code? Safe for an unknown regime. */
export function packFeatures(regime: unknown): { taxIdLabel: string; partyState: boolean; itemTaxCodeLabel: string } {
  try {
    const m = packMeta(regime);
    return { taxIdLabel: m.taxIdLabel, partyState: m.partyState, itemTaxCodeLabel: m.itemTaxCodeLabel };
  } catch {
    return { taxIdLabel: "TRN", partyState: false, itemTaxCodeLabel: "" };
  }
}

/** Postal code for a pack with party states (India: 6 digits, not starting with 0). Empty is allowed. Others: stored as typed. */
export function checkPostalCode(regime: unknown, raw: unknown): { ok: true; code: string } | { ok: false; error: string } {
  const text = String(raw ?? "").trim();
  if (!packMeta(regime).partyState) return { ok: true, code: text };
  const code = text.replace(/\s+/g, "");
  if (!code) return { ok: true, code: "" };
  if (!/^[1-9][0-9]{5}$/.test(code)) return { ok: false, error: "PIN code must be 6 digits and not start with 0." };
  return { ok: true, code };
}
