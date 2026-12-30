/**
 * Shown instead of a GST invoice print when the saved tax details of the invoice are incomplete or do not add up
 * (Fix 88). The saved document stays viewable on its own screen; this page only stops an apparently complete final
 * GST invoice from being printed or saved as PDF with omitted components.
 */
import type { PrintDoc } from "@/lib/invoice-theme";

export function GstBlockedSheet({ doc }: { doc: PrintDoc }) {
  return (
    <article className="invoice-a4 invoice-page layout-gst-blocked gst-sheet" data-print-ready="1" data-page="1-1" data-page-count={1} dir="ltr" lang="en">
      <div className="g-frame" style={{ border: "0.5mm solid #b91c1c", padding: "12mm" }}>
        <h1 style={{ fontSize: "16pt", fontWeight: 700, color: "#b91c1c", marginBottom: "6mm" }}>GST invoice not printed</h1>
        <p style={{ fontSize: "10pt", marginBottom: "4mm" }}>
          Invoice {doc.no}: its saved GST details are incomplete or do not add up, so a final GST invoice cannot be printed or saved as PDF.
        </p>
        <ul style={{ fontSize: "9.5pt", lineHeight: 1.5, paddingLeft: "5mm", listStyle: "disc" }}>
          {(doc.integrityIssues || []).map((t) => <li key={t}>{t}</li>)}
        </ul>
        <p style={{ fontSize: "9pt", marginTop: "6mm", color: "#4b5563" }}>
          The invoice itself is unchanged and can still be viewed on screen. Ask the developer to check it; the books are not repaired automatically.
        </p>
      </div>
    </article>
  );
}
