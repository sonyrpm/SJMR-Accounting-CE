import { plainDiscount, whtTotal } from "@/lib/withholding";
import { AdjustmentPrint } from "@/components/adjustment-print";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { Button } from "@/components/ui";
import { SimpleReceiptPreviewTick } from "@/components/simple-receipt-preview-tick";
import { parseDocLayouts } from "@/lib/doc-layouts";
import { clampReceiptCopies, RECEIPT_MAX_COPIES, receiptCopySheets } from "@/lib/simple-receipt";
import { PrintAtOfficeButton } from "@/components/print-at-office";
import { PrintSheet, planPrintPages } from "@/components/print-sheet";
import { JournalPrintSheet, planJournalPages, type JournalPrintDoc } from "@/components/journal-print";
import { applyDesignDraft } from "@/lib/invoice-theme";
import { documentPdfData, generateDocumentPdf, PDF_MODULES } from "@/lib/pdf-service";
import { PreviewInternalCopy, PreviewWhatsApp } from "@/components/whatsapp-preview-send";
import { docLabel, draftText, firstWhatsAppNumber } from "@/lib/whatsapp-draft";
import { asPrintKind, isJournalKind, toSheet } from "@/lib/print-doc";
import { PRINT_PREVIEW_EVENT, type PrintPreviewDetail } from "@/lib/print-preview";
import { confirmDialogOpen } from "@/lib/dialog-keys";
import { getPrintDoc } from "@/lib/server/sales";
import { ensureDeliveryNote } from "@/lib/server/delivery";
import { useApp } from "@/lib/use-app";
import { deliveryBoxState, plannedDoNo, previewDeliveryDoc, waitSheetReady } from "@/lib/delivery-with-invoice";
import type { AlsoPrint } from "@/lib/pdf-service";
import { ReportPreview } from "@/components/report-preview";
import { REPORT_PREVIEW_EVENT, type ReportPreviewDetail } from "@/lib/report-export";
import { isIphone, printsAsPdf } from "@/lib/iphone";

export function PrintPreviewHost() {
  const [job, setJob] = useState<PrintPreviewDetail | null>(null);
  const [pdfBusy, setPdfBusy] = useState("");
  const [pdfRunning, setPdfRunning] = useState(false);
  const [adjustmentReady, setAdjustmentReady] = useState(false);
  const [report, setReport] = useState<ReportPreviewDetail | null>(null);
  // Fix 319: "Delivery note" (off every time the preview opens).
  const [withDo, setWithDo] = useState(false);
  const [doId, setDoId] = useState("");
  // Fix 769: receipt copies (starts at the company default every time the preview opens).
  const [copies, setCopies] = useState(0);
  const doRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();
  const { can } = useApp();

  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<PrintPreviewDetail>).detail;
      if (!d?.kind || !d?.id) return;
      setReport(null);
      setAdjustmentReady(false);
      setJob(d);
      setWithDo(false);
      setDoId("");
      setCopies(0);
      setPdfBusy("");
    };
    const onReport = (e: Event) => {
      const detail = (e as CustomEvent<ReportPreviewDetail>).detail;
      if (!detail?.html) return;
      setJob(null);
      setReport(detail);
    };
    window.addEventListener(PRINT_PREVIEW_EVENT, onOpen);
    window.addEventListener(REPORT_PREVIEW_EVENT, onReport);
    return () => {
      window.removeEventListener(PRINT_PREVIEW_EVENT, onOpen);
      window.removeEventListener(REPORT_PREVIEW_EVENT, onReport);
    };
  }, []);

  useEffect(() => {
    if (!job) return;
    const onKey = (e: KeyboardEvent) => {
      if (confirmDialogOpen()) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setJob(null);
      }
    };
    window.addEventListener("keydown", onKey);
    document.body.classList.add("sjmr-print-overlay", "print-preview-open");
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.classList.remove("sjmr-print-overlay", "print-preview-open");
      document.body.style.overflow = prev;
    };
  }, [job]);

  const q = useQuery({
    queryKey: ["print-overlay", job?.kind, job?.id],
    queryFn: () => getPrintDoc({ data: { kind: job!.kind, id: job!.id } }),
    enabled: Boolean(job) && job?.kind !== "adjustment",
    staleTime: 0,
    refetchOnMount: "always",
  });

  const doQuery = useQuery({
    queryKey: ["print-overlay", "delivery-note", doId],
    queryFn: () => getPrintDoc({ data: { kind: "delivery-note", id: doId } }),
    enabled: Boolean(job) && withDo && Boolean(doId),
    staleTime: 0,
    refetchOnMount: "always",
  });

  useEffect(() => {
    if (!job?.pdf || !q.data) return;
    const d = q.data.doc as Record<string, unknown>;
    const no = String(d.invoiceNo || d.proformaNo || d.receiptNo || d.creditNoteNo || d.debitNoteNo || d.paymentNo || d.poNo || d.quotationNo || d.doNo || d.jvNo || job.id);
    const name = String(d.customerName || d.supplierName || "");
    void generateDocumentPdf({
      kind: job.kind,
      id: job.id,
      docNo: no,
      partyName: name,
      pdfRoot: String(q.data.settings?.pdf_root_folder || q.data.settings?.invoice_pdf_folder || ""),
      open: true,
    }).then((res) => setPdfBusy(res.ok ? "PDF sent to this device." : res.error || "Could not save PDF."));
  }, [job?.pdf, job?.kind, job?.id, q.data]);

  if (report) return <ReportPreview title={report.title} html={report.html} onClose={() => setReport(null)} />;
  if (!job) return null;

  const data = q.data;
  const settings = data ? applyDesignDraft(data.settings) : null;
  const journalDoc = job && isJournalKind(job.kind) && data ? (data.doc as unknown as JournalPrintDoc) : null;
  const printKind = asPrintKind(job.kind);
  const sheet = data && !journalDoc ? toSheet(job.kind, data.doc as Record<string, unknown>) : null;
  const pageCount = journalDoc ? planJournalPages(journalDoc).length : settings && sheet ? planPrintPages(printKind, settings, sheet).length : 0;
  const ready = job.kind === "adjustment" ? adjustmentReady : Boolean(data && settings && (journalDoc || sheet));
  const docNo = journalDoc?.jvNo || sheet?.no || job.id;

  // Fix 319: the delivery note printed after the invoice.
  const invoiceDoc = job.kind === "invoice" && data ? (data.doc as Record<string, unknown>) : null;
  const doBox = deliveryBoxState({ kind: job.kind, status: String(invoiceDoc?.status || ""), canAdd: can("deliveryNotes", "add") });
  const doData = withDo && doId ? doQuery.data : null;
  const doSheet = withDo && invoiceDoc
    ? (doData ? toSheet("delivery-note", doData.doc as Record<string, unknown>) : doId ? null : toSheet("delivery-note", previewDeliveryDoc(invoiceDoc, plannedDoNo(String(invoiceDoc.invoiceNo || "")))))
    : null;
  // Fix 768: "Simple receipt" (receipts with a settlement discount only).
  const receiptDoc = job.kind === "receipt" && data ? (data.doc as Record<string, unknown>) : null;
  const simpleBox = Boolean(receiptDoc && plainDiscount(receiptDoc.discountAmount, whtTotal(Array.isArray(receiptDoc.withheld) ? receiptDoc.withheld : [])) > 0);
  // Fix 769: copy 1 as saved, copies 2..N the normal receipt. 0 = not chosen yet = the company's default.
  const copyCount = receiptDoc ? (copies >= 1 ? clampReceiptCopies(copies) : clampReceiptCopies(parseDocLayouts(settings?.invoice_doc_layouts).vouchers?.receipt?.copies)) : 1;
  const normalSheet = receiptDoc && sheet?.voucher?.simple ? { ...sheet, voucher: { ...sheet.voucher, simple: false } } : sheet;
  const extraCopies = receiptDoc && sheet && copyCount > 1 ? receiptCopySheets(copyCount, false).slice(1) : [];
  const copyAlso = (): AlsoPrint[] => (receiptDoc && copyCount > 1 ? Array.from({ length: copyCount - 1 }, () => ({ kind: job.kind, id: job.id, simple: false })) : []);
  const doNo = doSheet?.no || "";
  const doPages = withDo && settings && doSheet ? planPrintPages("delivery-note", settings, doSheet).length : 0;
  const allPages = pageCount * copyCount + doPages;
  const doReady = !withDo || Boolean(doSheet);

  /** Makes (or reuses) the delivery note and returns it for the print job. Throws: nothing is printed. */
  const prepareDo = async (): Promise<AlsoPrint[]> => {
    if (!withDo) return [];
    if (doBox.disabled) throw new Error(doBox.reason || "The delivery note cannot be printed.");
    const made = await ensureDeliveryNote({ data: { invoiceId: job.id } });
    if (!made?.id) throw new Error("The delivery note could not be made.");
    await queryClient.fetchQuery({
      queryKey: ["print-overlay", "delivery-note", made.id],
      queryFn: () => getPrintDoc({ data: { kind: "delivery-note", id: made.id } }),
      staleTime: 0,
    });
    setDoId(made.id);
    if (made.refreshed) setPdfBusy(`Delivery note ${made.doNo} was updated from the invoice.`);
    return [{ kind: "delivery-note", id: made.id }];
  };

  const savePdf = async (print = false) => {
    if (!ready || !doReady || pdfRunning) return;
    setPdfRunning(true);
    setPdfBusy(print ? "Preparing print…" : "Saving PDF…");
    try {
      const also = [...(await prepareDo()), ...(print ? copyAlso() : [])];
      const res = await generateDocumentPdf({
        kind: job.kind,
        id: job.id,
        docNo,
        partyName: sheet?.customerName || "",
        pdfRoot: String(settings?.pdf_root_folder || settings?.invoice_pdf_folder || ""),
        open: true,
        print,
        also,
        nameSuffix: also.length ? `+ DO` : "",
      });
      setPdfBusy(res.ok ? (isIphone() ? "The PDF is ready." : print ? "Print dialog opened." : "PDF sent to this device.") : res.error || "Could not save PDF.");
    } catch (error) {
      setPdfBusy(`Nothing was printed or saved. ${error instanceof Error ? error.message : "Could not process PDF."}`);
    } finally { setPdfRunning(false); }
  };
  // Fix 456: the same PDF as Save PDF (with the delivery note when ticked), handed to the Message center.
  const whatsappPdf = async () => {
    const also = await prepareDo();
    const res = await documentPdfData({ kind: job.kind, id: job.id, docNo, partyName: sheet?.customerName || "", also, nameSuffix: also.length ? "+ DO" : "" });
    if (!res.ok || !res.data) throw new Error(res.error || "The PDF could not be made.");
    const customer = String(partyDoc.customerName || "");
    const supplier = String(partyDoc.supplierName || "");
    return {
      name: res.filename || `${docNo}.pdf`, data: res.data, text: draftText(job.kind, docNo),
      filenameValues: {
        document_type: job.kind === "credit-note" ? "Credit Note" : PDF_MODULES[job.kind] || "Document",
        document_number: docNo, document_date: sheet?.date || journalDoc?.date,
        party_name: customer || supplier || sheet?.customerName,
        customer_name: customer, supplier_name: supplier, company_name: data?.settings?.company_name,
        invoice_number: job.kind === "invoice" ? docNo : "",
      },
    };
  };
  const partyDoc = (data?.doc || {}) as Record<string, unknown>;
  const partyNumber = firstWhatsAppNumber(String(partyDoc.customerPhone || ""), String(partyDoc.supplierPhone || ""), sheet?.customerPhone || "");

  const print = async () => {
    if (printsAsPdf()) { void savePdf(true); return; }
    // Fix 769: every extra receipt copy is drawn on the page, so the Windows print dialog prints them all.
    if (!withDo) { window.print(); return; }
    if (pdfRunning) return;
    setPdfRunning(true);
    setPdfBusy("Preparing the delivery note…");
    try {
      const [made] = await prepareDo();
      // The real delivery note (not the preview) must be on screen before the print dialog opens: never print half.
      const shown = await waitSheetReady(() => (doRef.current?.getAttribute("data-do-id") === made?.id ? doRef.current : null));
      if (!shown) throw new Error("The delivery note did not finish loading.");
      setPdfBusy("");
      window.print();
    } catch (error) {
      setPdfBusy(`Nothing was printed. ${error instanceof Error ? error.message : String(error)} Untick "Delivery note" to print the invoice only.`);
    } finally { setPdfRunning(false); }
  };

  return (
    <div className="print-preview-host print-preview-modal" role="dialog" aria-modal="true" aria-label="Print preview">
      <div className="print-preview-chrome no-print">
        <div>
          <div className="text-sm font-semibold text-fg">Print preview</div>
          <div className="text-xs text-muted">
            {docNo || "Document"}{withDo && doNo ? ` + ${doNo}` : ""} · {allPages || "…"} page{allPages === 1 ? "" : "s"} · same layout as Print and saved PDF
          </div>
          {pdfBusy ? <div className="mt-1 text-xs text-muted">{pdfBusy}</div> : null}
          {doBox.show && doBox.reason ? <div className="mt-1 text-xs text-muted">{doBox.reason}</div> : null}
          {withDo && !doId && doNo ? (
            <div className="mt-1 text-xs text-fg" data-do-note>
              Delivery note <b>{doNo}</b> is made from this invoice when you press Print or Save PDF (no stock or journal effect). If one is already made, the same one is used.
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {doBox.show ? (
            <label
              className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm ${withDo ? "border-primary bg-primary/10" : "border-border bg-surface"} ${doBox.disabled ? "opacity-60" : "cursor-pointer"}`}
              title={doBox.reason || "Print the delivery note after the invoice (same print and PDF)"}
            >
              <input
                type="checkbox"
                aria-label="Delivery note"
                checked={withDo}
                disabled={doBox.disabled || pdfRunning || !ready}
                onChange={(e) => { setWithDo(e.target.checked); setDoId(""); setPdfBusy(""); }}
              />
              Delivery note
            </label>
          ) : null}
          {simpleBox ? (
            <SimpleReceiptPreviewTick
              receiptId={job.id}
              checked={receiptDoc?.simpleReceipt === true}
              canEdit={can("receipts", "edit")}
              disabled={pdfRunning || !ready}
              onChanged={() => q.refetch()}
            />
          ) : null}
          {receiptDoc ? (
            <label className="flex items-center gap-2 rounded-md border border-border bg-surface px-3 py-2 text-sm" title="How many copies Print and Print at office make. Save PDF is always one page.">
              Copies
              <input
                type="number"
                aria-label="Copies"
                className="h-7 w-14 rounded border border-border bg-surface px-1 text-center"
                min={1}
                max={RECEIPT_MAX_COPIES}
                value={copyCount}
                disabled={pdfRunning || !ready}
                onChange={(e) => setCopies(clampReceiptCopies(e.target.value))}
              />
            </label>
          ) : null}
          <Button type="button" onClick={() => void print()} disabled={!ready || !doReady || pdfRunning}>
            Print
          </Button>
          <PrintAtOfficeButton kind={job.kind} id={job.id} docNo={docNo} disabled={!ready || !doReady} beforePrint={withDo ? prepareDo : receiptDoc && copyCount > 1 ? async () => copyAlso() : undefined} copiesFromPreview={receiptDoc ? copyCount : undefined} />
          <Button type="button" variant="secondary" onClick={() => void savePdf()} disabled={!ready || !doReady || pdfRunning}>
            Save PDF
          </Button>
          <PreviewWhatsApp makePdf={whatsappPdf} defaultNumber={partyNumber} label={docLabel(job.kind, docNo)} disabled={!ready || !doReady || pdfRunning} onDone={() => setJob(null)} />
          <PreviewInternalCopy kind={job.kind} id={job.id} docNo={docNo} partyName={String((data?.doc as Record<string, unknown> | undefined)?.customerName || "")} pdfRoot={String(data?.settings?.pdf_root_folder || data?.settings?.invoice_pdf_folder || "")} disabled={!ready || pdfRunning} />
          <Button type="button" variant="ghost" onClick={() => setJob(null)}>
            <X className="h-4 w-4" /> Close
          </Button>
        </div>
      </div>
      <div className="print-stage invoice-print-source print-preview-board">
        {job.kind === "adjustment" ? <AdjustmentPrint key={job.id} id={job.id} capture onReady={setAdjustmentReady} /> : q.isError ? (
          <div className="no-print rounded-md bg-surface px-4 py-8 text-sm text-fg">
            <p>{q.error instanceof Error ? q.error.message : "Could not open this document for printing."}</p>
            <Button type="button" className="mt-3" variant="secondary" onClick={() => void q.refetch()}>Retry</Button>
          </div>
        ) : !ready || !settings ? (
          <div className="no-print rounded-md bg-surface px-4 py-8 text-sm text-muted">Opening document…</div>
        ) : journalDoc ? (
          <JournalPrintSheet settings={settings} doc={journalDoc} />
        ) : sheet ? (
          <>
            <PrintSheet kind={printKind} settings={settings} doc={sheet} />
            {extraCopies.map((_, i) => normalSheet ? <div key={i} data-receipt-copy={i + 2}><PrintSheet kind={printKind} settings={settings} doc={normalSheet} /></div> : null)}
            {withDo ? (
              <div ref={doRef} data-do-sheet data-do-id={doData ? doId : ""}>
                {doSheet ? <PrintSheet kind="delivery-note" settings={settings} doc={doSheet} /> : (
                  <div className="no-print rounded-md bg-surface px-4 py-8 text-sm text-muted">
                    {doQuery.isError ? (doQuery.error instanceof Error ? doQuery.error.message : "Could not open the delivery note.") : "Opening delivery note…"}
                  </div>
                )}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
