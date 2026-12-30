import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Button } from "@/components/ui";
import { confirmDialogOpen } from "@/lib/dialog-keys";
import { reportPdfData, saveReportPdf } from "@/lib/pdf-service";
import { PreviewWhatsApp } from "@/components/whatsapp-preview-send";
import { reportDraftText } from "@/lib/whatsapp-draft";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";
import { printsAsPdf } from "@/lib/iphone";

export function ReportPreview({ title, html, onClose }: { title: string; html: string; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [err, setErr] = useState("");
  const [pageCss, setPageCss] = useState("");
  const lock = useRef(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previousFocus = document.activeElement;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (confirmDialogOpen()) return;
      if (event.key === "Escape" && !lock.current) {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    const hadPreview = document.body.classList.contains("print-preview-open");
    document.body.classList.add("print-preview-open");
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      if (!hadPreview) document.body.classList.remove("print-preview-open");
      document.body.style.overflow = previous;
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
  }, []);

  useEffect(() => {
    let active = true;
    setReady(false);
    setErr("");
    try {
      const tooBig = printSizeVerdict(html);
      if (tooBig) throw new Error(tooBig);
      const host = contentRef.current;
      if (!host) return;
      // The report is part of the main page, so the same window.print() hook as invoices works on Android.
      // Shadow DOM keeps report body/table styles out of the accounting screen and preserves the report layout.
      const root = host.shadowRoot || host.attachShadow({ mode: "open" });
      const doc = new DOMParser().parseFromString(html, "text/html");
      doc.querySelectorAll("script, iframe, object, embed, base, meta[http-equiv]").forEach(node => node.remove());
      doc.querySelectorAll("*").forEach(node => {
        for (const attribute of [...node.attributes]) {
          if (/^on/i.test(attribute.name) || /^(?:javascript|vbscript):/i.test(attribute.value.trim())) node.removeAttribute(attribute.name);
        }
      });
      const styles = [...doc.querySelectorAll("style")];
      setPageCss(styles.map(node => (node.textContent || "").match(/@page[^{}]*\{[^{}]*\}/g)?.join("\n") || "").join("\n"));
      // @font-face rules do not work inside a shadow tree: the dirham sign (U+20C3) showed as an empty box on phones.
      // The same rules are put once into the page itself so the preview can use the fonts.
      const faces = styles.map(node => (node.textContent || "").match(/@font-face\s*\{[^{}]*\}/g)?.join("\n") || "").join("\n");
      if (faces) {
        let fontStyle = document.getElementById("sjmr-report-fonts");
        if (!fontStyle) {
          fontStyle = document.createElement("style");
          fontStyle.id = "sjmr-report-fonts";
          document.head.appendChild(fontStyle);
        }
        if (fontStyle.textContent !== faces) fontStyle.textContent = faces;
      }
      const reset = document.createElement("style");
      reset.textContent = ":host{display:block;background:white;color:#14202b;} body{margin:0;} @media print{:host{display:block!important;overflow:visible!important;} *{visibility:visible;} .no-print{display:none!important;}}";
      root.replaceChildren(reset, ...[...doc.head.querySelectorAll("style, link[rel='stylesheet']")].map(node => node.cloneNode(true)), doc.body.cloneNode(true));
      const assets = [...root.querySelectorAll("img")].map(img => img.complete ? Promise.resolve() : new Promise<void>(resolve => {
        img.addEventListener("load", () => resolve(), { once: true });
        img.addEventListener("error", () => resolve(), { once: true });
        window.setTimeout(resolve, 5000);
      }));
      void Promise.all([...assets, document.fonts.ready]).then(async () => {
        const blocked = await heavyJobBlocked();
        if (!active) return;
        if (blocked) setErr(blocked);
        else setReady(true);
      }).catch(error => { if (active) setErr(error instanceof Error ? error.message : "Could not prepare report."); });
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not prepare report preview.");
    }
    return () => { active = false; };
  }, [html]);

  const print = () => {
    if (!ready || lock.current) return;
    setErr("");
    // Keep this in the actual click, as in invoice preview. Never print a child frame or remove the report on a timer.
    try {
      if (printsAsPdf()) { void pdf(true); return; }
      window.print();
    } catch (error) { setErr(error instanceof Error ? error.message : "Could not print report."); }
  };

  const pdf = async (print = false) => {
    if (!ready || lock.current) return;
    lock.current = true;
    setBusy(true);
    setErr("");
    try {
      const blocked = printSizeVerdict(html) || await heavyJobBlocked();
      if (blocked) throw new Error(blocked);
      const result = await saveReportPdf({ filename: `${title}.pdf`, html, module: "Report", print });
      if (!result.ok) throw new Error(result.error || "Could not save PDF.");
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not save PDF.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  // Fix 456: the report PDF handed to the WhatsApp Message center (not sent).
  const whatsappPdf = async () => {
    const blocked = printSizeVerdict(html) || await heavyJobBlocked();
    if (blocked) throw new Error(blocked);
    const res = await reportPdfData({ filename: `${title}.pdf`, html, module: "Report" });
    if (!res.ok || !res.data) throw new Error(res.error || "The PDF could not be made.");
    return { name: res.filename || `${title}.pdf`, data: res.data, text: reportDraftText(title) };
  };

  return createPortal(
    <div className="print-preview-host print-preview-modal" role="dialog" aria-modal="true" aria-label={`${title} preview`}>
      <style>{`${pageCss}\n@media print { .sjmr-report-board { padding:0!important; margin:0!important; overflow:visible!important; width:auto!important; } .sjmr-report-content { width:auto!important; max-width:none!important; margin:0!important; } }`}</style>
      <div className="print-preview-chrome no-print">
        <div>
          <div className="text-sm font-semibold">Print preview</div>
          <div className="text-xs text-muted">{title}{!ready ? " · Preparing report…" : ""}</div>
          {err ? <div role="alert" className="mt-1 text-xs text-danger">{err}</div> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={!ready || busy} onClick={print}>Print</Button>
          <Button type="button" variant="secondary" disabled={!ready || busy} onClick={() => void pdf()}>{busy ? "Saving PDF…" : "Save PDF"}</Button>
          <PreviewWhatsApp makePdf={whatsappPdf} label={title} disabled={!ready || busy} onDone={onClose} />
          <button ref={closeRef} type="button" disabled={busy} className="inline-flex min-h-11 items-center gap-2 rounded-md px-3 text-sm" onClick={onClose}><X className="h-4 w-4" /> Close</button>
        </div>
      </div>
      <div className="sjmr-report-board overflow-auto p-4">
        <div ref={contentRef} className="sjmr-report-content mx-auto bg-white" style={{ width: "210mm", maxWidth: "100%" }} />
      </div>
    </div>, document.body,
  );
}
