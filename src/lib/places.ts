export const UAE_PLACES = [
  { id: "place-auh", name: "Abu Dhabi", code: "AUH", sort: 1 },
  { id: "place-dxb", name: "Dubai", code: "DXB", sort: 2 },
  { id: "place-shj", name: "Sharjah", code: "SHJ", sort: 3 },
  { id: "place-ajm", name: "Ajman", code: "AJM", sort: 4 },
  { id: "place-uaq", name: "Umm Al Quwain", code: "UAQ", sort: 5 },
  { id: "place-rak", name: "Ras Al Khaimah", code: "RAK", sort: 6 },
  { id: "place-fuj", name: "Fujairah", code: "FUJ", sort: 7 },
] as const;

export function placeDeleteMessage(used: number): string {
  return `This Place of Supply is used on ${used} documents. Deactivate it instead of deleting.`;
}

export function validatePlace(
  input: { name?: unknown; code?: unknown },
  existing: Array<{ id?: string; name: string; code?: string | null }>,
  ignoreId?: string,
): { ok: true; value: { name: string; code: string } } | { ok: false; reason: string } {
  const name = String(input.name || "").trim();
  if (!name) return { ok: false, reason: "Name is required" };
  if (name.length > 100) return { ok: false, reason: "Name must be 100 characters or less" };
  const code = String(input.code || "").trim().toUpperCase();
  if (code.length > 20) return { ok: false, reason: "Code must be 20 characters or less" };
  const nameDup = existing.find((row) => row.id !== ignoreId && row.name.trim().toLowerCase() === name.toLowerCase());
  if (nameDup) return { ok: false, reason: "A place with this name already exists" };
  if (code) {
    const codeDup = existing.find((row) => row.id !== ignoreId && String(row.code || "").trim().toUpperCase() === code);
    if (codeDup) return { ok: false, reason: "A place with this code already exists" };
  }
  return { ok: true, value: { name, code } };
}

export const INVOICE_PLACE_REQUIRED = "Set a default Place of Supply before saving this invoice";

/**
 * Place stored on a sales invoice. Print checkboxes are not inputs.
 * None is an empty company default, not an emirate and not an invoice value.
 */
export function resolveInvoicePlaceSave(input: {
  isNew: boolean;
  storedId?: string | null;
  requestedId?: string | null;
  sent: boolean;
  customerPlaceId?: string | null;
  defaultId?: string | null;
}): { id: string; write: boolean; blocked: boolean } {
  const stored = String(input.storedId || "").trim();
  const requested = String(input.requestedId || "").trim();
  const customer = String(input.customerPlaceId || "").trim();
  const fallback = String(input.defaultId || "").trim();
  if (!fallback) return { id: stored, write: false, blocked: true };
  if (!input.isNew) {
    if (input.sent && requested && requested !== stored) return { id: requested, write: true, blocked: false };
    return { id: stored, write: false, blocked: false };
  }
  if (input.sent && requested) return { id: requested, write: true, blocked: false };
  return { id: customer || fallback, write: true, blocked: false };
}

/** New-invoice field. An existing invoice or a manual choice is left as it is. */
export function invoicePlaceFromCustomer(input: {
  existing: boolean;
  manual: boolean;
  currentId: string;
  customerPlaceId?: string | null;
  defaultId?: string | null;
}): string {
  if (input.existing || input.manual) return input.currentId;
  return String(input.customerPlaceId || "").trim() || String(input.defaultId || "").trim() || input.currentId;
}
