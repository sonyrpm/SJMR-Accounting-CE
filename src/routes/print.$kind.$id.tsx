import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getPrintDoc } from "@/lib/server/sales";
import { PrintSheet, planPrintPages } from "@/components/print-sheet";
import { JournalPrintSheet, planJournalPages, type JournalPrintDoc } from "@/components/journal-print";
import { applyDesignDraft, DESIGN_EVENT } from "@/lib/invoice-theme";
import { asPrintKind, isJournalKind, toSheet } from "@/lib/print-doc";
import { peekLocalUser } from "@/lib/local-session";
import { AdjustmentPrint } from "@/components/adjustment-print";
import { Button } from "@/components/ui";
import { isIphone } from "@/lib/iphone";

export const Route = createFileRoute("/print/$kind/$id")({ component: PrintPage });

type AnyDoc = Record<string, unknown>;

function PrintPage() {
  const { kind, id } = Route.useParams();
  const [user, setUser] = useState<ReturnType<typeof peekLocalUser> | undefined>(undefined);
  const [draftTick, setDraftTick] = useState(0);
  const [pdfBusy, setPdfBusy] = useState("");
  const search = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : new URLSearchParams();
  const autoPdf = search.get("pdf") === "1" && search.get("save") !== "1";
  const capture = search.get("save") === "1";
  const titleHint = search.get("title") || "";
  useEffect(() => {
    setUser(peekLocalUser());
  }, []);
  useEffect(() => {
    const bump = () => setDraftTick((n) => n + 1);
    window.addEventListener("storage", bump);
    window.addEventListener(DESIGN_EVENT, bump);
    return () => {
      window.removeEventListener("storage", bump);
      window.removeEventListener(DESIGN_EVENT, bump);
    };
  }, []);
  const q = useQuery({
    queryKey: ["print", kind, id],
    queryFn: () => getPrintDoc({ data: { kind, id, ...(kind === "quotation" ? { draft: true } : {}) } }),
    enabled: Boolean(user) && kind !== "adjustment",
    staleTime: 0,
    refetchOnMount: "always",
  });
  useEffect(() => {
    if (autoPdf && q.data) {
      const timer = window.setTimeout(() => window.print(), 400);
      return () => window.clearTimeout(timer);
    }
  }, [autoPdf, q.data, kind]);
  useEffect(() => {
    if (titleHint) document.title = titleHint;
    else if (q.data) {
      const d = q.data.doc as AnyDoc;
      const no = String(d.invoiceNo || d.proformaNo || d.receiptNo || d.creditNoteNo || d.debitNoteNo || d.paymentNo || d.poNo || d.quotationNo || d.doNo || d.jvNo || "");
      const name = String(d.customerName || d.supplierName || "");
      if (no) document.title = name ? `${no}_${name}` : no;
    }
  }, [titleHint, q.data]);
  if (user === undefined) return <div className="p-8 text-muted">Opening document…</div>;
  if (!user) return <div className="p-8 text-muted">Sign in to print this document.</div>;
  if (kind === "adjustment") return <AdjustmentPrint id={id} capture={capture} />;
  const data = q.data;
  if (q.isError) return <div className="p-8 text-danger">{q.error instanceof Error ? q.error.message : "Could not load the document."}</div>;
  if (!data) return <div className="p-8 text-muted">Loading document…</div>;
  const settings = applyDesignDraft(data.settings);
  const journalDoc = isJournalKind(kind) ? (data.doc as unknown as JournalPrintDoc) : null;
  const baseSheet = journalDoc ? null : toSheet(kind, data.doc as AnyDoc);
  // Fix 769: ?simple=0 prints this receipt as the normal receipt (copies 2 and more of a receipt print job).
  const sheet = baseSheet && search.get("simple") === "0" && baseSheet.voucher?.simple ? { ...baseSheet, voucher: { ...baseSheet.voucher, simple: false } } : baseSheet;
  const printKind = asPrintKind(kind);
  const pagePlan = journalDoc ? planJournalPages(journalDoc) : sheet ? planPrintPages(printKind, settings, sheet) : [];
  const pageCount = pagePlan.length;

  const savePdf = async () => {
    const d = q.data?.doc as AnyDoc | undefined;
    const no = String(d?.invoiceNo || d?.proformaNo || d?.receiptNo || d?.creditNoteNo || d?.debitNoteNo || d?.paymentNo || d?.poNo || d?.quotationNo || d?.doNo || d?.jvNo || id);
    const name = String(d?.customerName || d?.supplierName || "");
    setPdfBusy("Saving PDF…");
    try {
      const m = await import("@/lib/invoice-pdf");
      const res = await m.generateDocumentPdf({
        kind,
        id,
        docNo: no,
        partyName: name,
        pdfRoot: settings.invoice_pdf_folder || "",
        open: true,
      });
      setPdfBusy(res.ok ? "PDF opened." : res.error || "Could not save PDF.");
    } catch (e) {
      setPdfBusy(e instanceof Error ? e.message : "Could not save PDF.");
    }
  };

  return (
    <div className="print-stage invoice-print-source">
      {capture ? null : (
        <div className="print-preview-chrome no-print">
          <div>
            <div className="text-sm font-semibold text-fg">Print preview</div>
            <div className="text-xs text-muted">
              {journalDoc?.jvNo || sheet?.no || "Document"} · {pageCount} page{pageCount === 1 ? "" : "s"} · same layout as print and saved PDF
            </div>
            {pdfBusy ? <div className="mt-1 text-xs text-muted">{pdfBusy}</div> : null}
          </div>
          <div className="flex gap-2">
            <Button type="button" onClick={() => (isIphone() ? void savePdf() : window.print())}>
              Print
            </Button>
            <Button type="button" variant="secondary" onClick={() => void savePdf()}>
              Save PDF
            </Button>
          </div>
        </div>
      )}
      <div className={capture ? "print-stage" : "print-preview-board"}>
        {journalDoc ? (
          <JournalPrintSheet settings={settings} doc={journalDoc} />
        ) : sheet ? (
          <PrintSheet key={`${settings.invoice_design}-${draftTick}-${printKind}`} kind={printKind} settings={settings} doc={sheet} />
        ) : null}
      </div>
    </div>
  );
}
