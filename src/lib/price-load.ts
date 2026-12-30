export type HistoryDest = "invoice" | "quotation" | "proforma" | "bill" | "order";

export function isSalesHistory(kind: HistoryDest): boolean {
  return kind === "invoice" || kind === "quotation" || kind === "proforma";
}

export function historyButtonLabel(kind: HistoryDest): string {
  return isSalesHistory(kind) ? "Customer Item History" : "Vendor Item History";
}

export function historyLoadLabel(kind: HistoryDest): string {
  if (kind === "invoice") return "Load to Tax Invoice";
  if (kind === "quotation") return "Load to Quotation";
  if (kind === "proforma") return "Load to Proforma";
  if (kind === "order") return "Load to Purchase Order";
  return "Load to Purchase Bill";
}

export function historyNewPath(kind: HistoryDest): "/invoices/new" | "/quotations/new" | "/proformas/new" | "/purchases/new" | "/purchase-orders/new" {
  if (kind === "quotation") return "/quotations/new";
  if (kind === "proforma") return "/proformas/new";
  if (kind === "order") return "/purchase-orders/new";
  if (kind === "bill") return "/purchases/new";
  return "/invoices/new";
}

export function partyPrompt(kind: HistoryDest): string {
  return isSalesHistory(kind) ? "Select a customer first." : "Select a vendor first.";
}

/** Quantity to load onto a new line. Not a change to the old document. */
export function parseLoadQuantity(raw: string): { ok: true; value: number } | { ok: false; message: string } {
  const text = String(raw ?? "").trim();
  if (!text) return { ok: false, message: "Enter a quantity to load." };
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) return { ok: false, message: "Quantity must be greater than zero." };
  return { ok: true, value };
}
