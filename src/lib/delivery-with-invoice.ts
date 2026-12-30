/**
 * Fix 319: Print preview option "Delivery note" (tax invoices only, off every time the preview opens).
 * Ticked: the delivery note of the invoice (made from it, or the one already made) prints after the invoice,
 * in the same print job and the same PDF file. The note is made only when Print, Print at office or Save PDF is pressed.
 */
type AnyDoc = Record<string, unknown>;

export type DeliveryBox = { show: boolean; disabled: boolean; reason: string };

/** Whether the box shows, and why it cannot be ticked. */
export function deliveryBoxState(opts: { kind: string; status?: string; canAdd: boolean }): DeliveryBox {
  if (opts.kind !== "invoice") return { show: false, disabled: true, reason: "" };
  const status = String(opts.status || "").toUpperCase();
  if (status === "CANCELLED" || status === "VOID" || status === "REVERSED") {
    return { show: true, disabled: true, reason: `This invoice is ${status.toLowerCase()}: no delivery note.` };
  }
  if (!opts.canAdd) return { show: true, disabled: true, reason: "You do not have the right to add delivery notes." };
  return { show: true, disabled: false, reason: "" };
}

/** The number a new delivery note of this invoice gets (same rule as the server). */
export function plannedDoNo(invoiceNo: string) {
  return `DO-${String(invoiceNo || "").trim()}`;
}

/** Preview of the delivery note before it is made: the invoice's customer and lines, no money. */
export function previewDeliveryDoc(invoice: AnyDoc, doNo: string): AnyDoc {
  const items = Array.isArray(invoice.items) ? (invoice.items as AnyDoc[]) : [];
  return {
    doNo,
    doDate: String(invoice.invoiceDate || ""),
    invoiceNo: String(invoice.invoiceNo || ""),
    poNo: String(invoice.poNo || ""),
    placeOfSupplyName: String(invoice.placeOfSupplyName || ""),
    customerName: String(invoice.customerName || ""),
    customerCode: String(invoice.customerCode || ""),
    customerPhone: String(invoice.customerPhone || ""),
    customerTrn: String(invoice.customerTrn || ""),
    customerAddress: String(invoice.customerAddress || ""),
    notes: "",
    items: items.map((it) => ({
      description: String(it.description || ""),
      extraDesc: String(it.extraDesc || ""),
      quantity: Number(it.quantity || 0),
      unit: String(it.unit || it.unitLabel || ""),
      unitPrice: 0,
      amount: 0,
      vatAmount: 0,
    })),
  };
}

/** Wait until a rendered sheet inside `root` says it is ready to print (data-print-ready), at most `ms`. */
export async function waitSheetReady(root: () => Element | null, ms = 10000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const el = root();
    if (el?.querySelector(".invoice-a4[data-print-ready='1']")) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
