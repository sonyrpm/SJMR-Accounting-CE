/** Fix 337: pure rules of the per-user signature. */
export const CREATOR_KINDS = ["invoice", "proforma", "receipt", "credit-note", "quotation", "delivery-note", "purchase", "purchase-order", "payment", "debit-note", "journal"] as const;
export type CreatorKind = (typeof CREATOR_KINDS)[number];

/** The document type under which the creator is remembered (the print kind itself), or null for a kind that has no creator. */
export function creatorKind(kind: string): CreatorKind | null {
  return (CREATOR_KINDS as readonly string[]).includes(kind) ? (kind as CreatorKind) : null;
}

export function signatureAllowedFor(kind: string): boolean {
  return creatorKind(kind) !== null;
}

/** A size or position typed in the "My signature" box: empty means "use the company value". */
export function signatureNumber(raw: string): number | null {
  const t = String(raw ?? "").trim();
  if (!t) return null;
  const n = Math.round(Number(t));
  return Number.isFinite(n) ? n : null;
}
