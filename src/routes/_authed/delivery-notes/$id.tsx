import { Link, createFileRoute } from "@tanstack/react-router";
import { Printer } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { generateDocumentPdf } from "@/lib/pdf-service";
import { openPrintPreview } from "@/lib/print-preview";
import { registerDocumentActions } from "@/lib/shortcuts";

export const Route = createFileRoute("/_authed/delivery-notes/$id")({ component: Page });

function Page() {
  const { id } = Route.useParams();
  const [pdfError, setPdfError] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);
  useEffect(() => registerDocumentActions({ print: () => openPrintPreview("delivery-note", id) }), [id]);
  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-semibold">Delivery note</h1>
      <p className="text-sm text-muted">Print or PDF. Quantities only — no prices.</p>
      {pdfError ? <p className="text-sm text-danger">{pdfError}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => openPrintPreview("delivery-note", id)}>
          <Printer className="h-4 w-4" /> Print
        </Button>
        <Button
          variant="secondary"
          type="button"
          disabled={pdfBusy}
          onClick={() => {
            setPdfBusy(true);
            setPdfError("");
            void generateDocumentPdf({ kind: "delivery-note", id, docNo: id, open: true })
              .then((res) => {
                if (!res.ok) setPdfError(res.error || "Could not create PDF");
              })
              .finally(() => setPdfBusy(false));
          }}
        >
          {pdfBusy ? "PDF…" : "PDF"}
        </Button>
        <Link to="/delivery-notes">
          <Button variant="ghost" type="button">
            List
          </Button>
        </Link>
      </div>
    </div>
  );
}