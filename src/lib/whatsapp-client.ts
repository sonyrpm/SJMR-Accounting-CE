// Community Edition: WhatsApp is part of the paid edition. After a save, only the "also save PDF" choice still runs.
import { generateDocumentPdf } from "@/lib/pdf-service";

export type WaDocType = "invoice" | "receipt" | "credit_note" | "quotation" | "proforma" | "purchase" | "payment";

const PDF_KIND: Record<WaDocType, string> = {
  invoice: "invoice",
  receipt: "receipt",
  credit_note: "credit-note",
  quotation: "quotation",
  proforma: "proforma",
  purchase: "purchase",
  payment: "payment",
};

/** After the document is already saved. Never throws. Does not post or change the document. Saves the PDF when asked. */
export async function queuePostedWhatsApp(opts: {
  docType: WaDocType;
  id: string;
  docNo: string;
  partyName?: string;
  pdfRoot?: string;
  event?: "posted" | "edited";
  alsoSavePdf?: boolean;
}): Promise<string> {
  if (!opts.alsoSavePdf) return "";
  try {
    const pdf = await generateDocumentPdf({ kind: PDF_KIND[opts.docType], id: opts.id, docNo: opts.docNo, partyName: opts.partyName, pdfRoot: opts.pdfRoot, open: false });
    return pdf.ok ? "" : `PDF: ${pdf.error || "Could not create PDF"}`;
  } catch {
    return "";
  }
}

export function appendWhatsAppNote(saved: string, extra: string) {
  const note = extra.trim();
  if (!note || !saved || saved.includes(note)) return saved;
  return `${saved}. ${note}`;
}
