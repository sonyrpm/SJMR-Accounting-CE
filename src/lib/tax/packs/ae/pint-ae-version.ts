/**
 * Fix 478: which PINT AE Billing release the e-invoice file is built for.
 *
 * PINT AE 1.0.5 (UAE Peppol Authority, released 2026-11-17, mandatory from 2026-12-03 - OpenPeppol Post Award
 * Documentation) keeps the specification identifier of 1.0.4: CustomizationID urn:peppol:pint:billing-1@ae-1 and
 * ProfileID urn:peppol:bis:billing are unchanged (the 1.0.5 examples and syntax binding carry the same values), so a
 * file cannot say which release it follows. Validators switch to the 1.0.5 Schematron on the mandatory date.
 *
 * The file is therefore made so that it passes BOTH releases until 2026-12-02, and the 1.0.5 rules decide from
 * 2026-12-03 (UAE date the file is made). The one place where this matters for the files built here is Change 6:
 * ibr-185-ae (a 'Services' item must carry a service accounting code, BTAE-17) is removed in 1.0.5, so a service
 * item without a service code is refused before 2026-12-03 and accepted from that day.
 */
export const PINT_AE_CUSTOMIZATION_ID = "urn:peppol:pint:billing-1@ae-1";
export const PINT_AE_PROFILE_ID = "urn:peppol:bis:billing";
/** The first UAE date on which PINT AE 1.0.5 is mandatory. */
export const PINT_AE_105_FROM = "2026-12-03";
export type PintAeVersion = "1.0.4" | "1.0.5";

/** The UAE date (UTC+4, no daylight saving) of a moment, as YYYY-MM-DD. */
export function uaeDate(now: number | Date = Date.now()): string {
  const ms = now instanceof Date ? now.getTime() : now;
  return new Date(ms + 4 * 3600 * 1000).toISOString().slice(0, 10);
}

/** The release whose rules a file made on this UAE date must pass (it also passes 1.0.4 when this says 1.0.4). */
export function pintAeVersionOn(date: string): PintAeVersion {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= PINT_AE_105_FROM ? "1.0.5" : "1.0.4";
}

/** Change 6 of 1.0.5: the service accounting code (BTAE-17) is optional from 1.0.5 on (ibr-185-ae removed). */
export function serviceCodeRequired(date: string): boolean {
  return pintAeVersionOn(date) === "1.0.4";
}

/** ibr-128-ae (1.0.5 Change 2, now on the Seller and Buyer addresses too): the seven emirate codes. */
export const UAE_SUBDIVISIONS = new Set(["AUH", "DXB", "SHJ", "UAQ", "FUJ", "AJM", "RAK"]);
/** The legal registration identifier types the rules accept (1.0.5 Change 18 dropped the undocumented CL). */
export const LEGAL_ID_TYPES = new Set(["TL", "EID", "PAS", "CD"]);
