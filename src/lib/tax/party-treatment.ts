/**
 * Fix 405: the tax treatment of a customer or supplier (VAT registered, outside the GCC, designated zone ...).
 * The list comes from the tax pack (meta.partyTreatments); a pack without one (India) has no treatment and nothing is shown.
 * A party saved without a treatment keeps today's behaviour: it is worked out from its tax number and country.
 */
import { packMeta } from "./meta.ts";
import { GCC, emirateCode, gccCode } from "./gcc-codes.ts";

export type PartyTreatment = { code: string; label: string };

/** The treatments a party of this regime can have; empty when the pack has none (or the regime is unknown). */
export function partyTreatmentChoices(regime: unknown): PartyTreatment[] {
  try {
    return [...(packMeta(regime).partyTreatments || [])];
  } catch {
    return [];
  }
}

/** A saved treatment, checked against the pack's list: "" when empty or not one of them. */
export function cleanPartyTreatment(regime: unknown, raw: unknown): string {
  const code = String(raw ?? "").trim().toLowerCase();
  return partyTreatmentChoices(regime).some((t) => t.code === code) ? code : "";
}

/**
 * What a party without a saved treatment is taken to be (the rule the Zoho export used before Fix 405): a tax number means
 * registered; the party's country (party details), else an emirate place means the company's country, else a GCC place name.
 * A designated zone is never guessed. "" when the pack has no treatments or the company is not in the GCC.
 */
export function inferPartyTreatment(regime: unknown, companyCountry: string, p: { trn: string; place: string; countryCode?: string }): string {
  if (!partyTreatmentChoices(regime).length) return "";
  const home = String(companyCountry || "").trim().toUpperCase() || "AE";
  if (!(GCC as readonly string[]).includes(home)) return "";
  const registered = !!String(p.trn || "").trim();
  let country = String(p.countryCode || "").trim().toUpperCase();
  if (!country) country = emirateCode(p.place) ? "AE" : gccCode(p.place) || home;
  if (country === home) return registered ? "vat_registered" : "vat_not_registered";
  if ((GCC as readonly string[]).includes(country)) return registered ? "gcc_vat_registered" : "gcc_vat_not_registered";
  return "non_gcc";
}

/** The treatment to use: the saved one when valid (a designated zone only for a company in the UAE), else the inferred one. */
export function partyTreatmentOf(
  regime: unknown,
  companyCountry: string,
  p: { treatment?: string | null; trn: string; place: string; countryCode?: string },
): { code: string; inferred: boolean } {
  const saved = cleanPartyTreatment(regime, p.treatment);
  const home = String(companyCountry || "").trim().toUpperCase() || "AE";
  if (saved && (!saved.startsWith("dz_") || home === "AE")) return { code: saved, inferred: false };
  return { code: inferPartyTreatment(regime, companyCountry, p), inferred: true };
}

export function partyTreatmentLabel(regime: unknown, code: string): string {
  return partyTreatmentChoices(regime).find((t) => t.code === code)?.label || "";
}
