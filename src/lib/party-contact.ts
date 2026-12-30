type Contact = { phone1?: unknown; phone2?: unknown; phone?: unknown; mobile?: unknown; address?: unknown; city?: unknown };
const clean = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();

/** Mobile first for vendors; retain distinct primary/secondary customer numbers. */
export function partyPhones(row: Contact, separator = " / "): string {
  const seen = new Set<string>();
  return [row.mobile, row.phone1, row.phone, row.phone2].map(clean).filter(number => {
    const key = number.replace(/[\s()-]/g, "");
    if (!key || seen.has(key)) return false;
    seen.add(key); return true;
  }).join(separator);
}

/** Full printable address, with a city appended only when it is not already present. */
export function partyAddress(address: unknown, city: unknown): string {
  const text = String(address ?? "").trim(), place = clean(city);
  if (!place || clean(text).toLocaleLowerCase().includes(place.toLocaleLowerCase())) return text;
  return [text, place].filter(Boolean).join(", ");
}

export function partyContactHint(row: Contact): string {
  const address = clean(row.address), city = clean(row.city);
  const shownCity = city && !address.toLocaleLowerCase().includes(city.toLocaleLowerCase()) ? city : "";
  return [partyPhones(row), shownCity, address].filter(Boolean).join(" · ");
}

/** Ordinary item/account pickers keep their own hints. */
export function searchPartyHint(value: unknown): string | null {
  if (!value || typeof value !== "object" || !("customer_code" in value || "supplier_code" in value)) return null;
  return partyContactHint(value as Contact);
}
