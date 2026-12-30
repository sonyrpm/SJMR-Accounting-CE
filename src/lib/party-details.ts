/** Optional party master data. Invoice/ASP validation remains separate from saving a master. */
export const PARTY_DETAIL_FIELDS = [
  ["legal_name", "Registered legal name"],
  ["registration_type", "Registration type (TL / EID / PAS / CD)"],
  ["registration_number", "Legal registration / trade licence number"],
  ["registration_authority", "Registration issuing authority"],
  ["tax_status", "Tax registration status"],
  ["tin", "Tax Identification Number (TIN)"],
  ["tax_scheme", "Tax scheme code"],
  ["electronic_address", "Electronic invoicing address / participant ID"],
  ["electronic_scheme", "Electronic address scheme / identifier"],
  ["address_line2", "Address line 2 / area"],
  ["building_number", "Building / premises number"],
  ["subdivision", "Emirate / state / country subdivision"],
  ["country_code", "Country code (for example AE)"],
  ["postal_code", "Postal code"],
  ["po_box", "PO Box"],
  ["contact_person", "Contact person"],
] as const;
export type PartyDetails = Record<(typeof PARTY_DETAIL_FIELDS)[number][0], string>;
export function readPartyDetails(raw?: unknown): PartyDetails {
  let value = raw;
  if (typeof value === "string") { try { value = JSON.parse(value); } catch { value = {}; } }
  const obj = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return Object.fromEntries(PARTY_DETAIL_FIELDS.map(([key]) => [key, typeof obj[key] === "string" ? obj[key].trim().slice(0, 1000) : ""])) as PartyDetails;
}

export function masterCreatePath(kind: "customer" | "vendor" | "item", name: string) {
  const screen = kind === "customer" ? "customers" : kind === "vendor" ? "vendors" : "inventory";
  return `/${screen}?${new URLSearchParams({ create: "1", name: name.trim() })}`;
}
