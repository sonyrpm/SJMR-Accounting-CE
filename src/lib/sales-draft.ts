const KEY = "sjmr-sales-draft";

export type SalesDraft = {
  kind: string;
  form: Record<string, unknown>;
  placeManual: boolean;
};

export function stashSalesDraft(draft: SalesDraft) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(draft));
  } catch {
    /* storage blocked */
  }
}

export function readSalesDraft(kind: string): SalesDraft | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SalesDraft;
    if (!parsed || parsed.kind !== kind || !parsed.form) return null;
    // Fix 658: the draft is kept only for one trip to the Place of Supply settings. Read once, then gone, so a discarded
    // invoice does not come back on the next New invoice.
    sessionStorage.removeItem(KEY);
    return parsed;
  } catch {
    return null;
  }
}

export function clearSalesDraft() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
