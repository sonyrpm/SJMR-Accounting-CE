import { useRouter } from "@tanstack/react-router";
import { printHtml } from "@/lib/report-export";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Printer, X } from "lucide-react";
import { Alert, Button, Card, Field, Select } from "@/components/ui";
import { useApp } from "@/lib/use-app";
import { isChequeMethod } from "@/lib/cheque-desc";
import { loadChequePrint, markChequePrinted } from "@/lib/server/cheque-print";
import {
  CHEQUE_PRINT_EVENT,
  buildChequePdfHtml,
  chequeFeed,
  chequePageCss,
  chequePageSizeMm,
  chequePaperSource,
  chequePdfFileName,
  chequePrintMedia,
  chequeWordTokens,
  crossingKind,
  crossingStampMm,
  emptyChequeTemplate,
  formatChequeNumeric,
  mergeChequeTemplates,
  openChequePrint,
  renderedCheque,
  SAMPLE_CHEQUE,
  type ChequePrintDetail,
  type ChequePrintStartSide,
  type ChequeTemplate,
  type ChequePrintValues,
} from "@/lib/cheque-print";
import { confirmDialogOpen } from "@/lib/dialog-keys";
import { netSessionId } from "@/lib/local-auth";
import { saveDesktopPdfHtml } from "@/lib/pdf-service";
import { isIphone } from "@/lib/iphone";

declare global {
  interface Window {
    sjmrOffice?: {
      isClient?: boolean;
      printCheque?: (opts: {
        widthMm: number;
        heightMm: number;
        html?: string;
        landscape?: boolean;
        printerName?: string;
        paperSource?: string;
      }) => Promise<{ ok: boolean; error?: string; printer?: string }>;
      listPrinters?: () => Promise<{ ok?: boolean; printers?: { name: string; isDefault?: boolean }[] }>;
    };
  }
}


export function PrintChequeButton({
  paymentId,
  method,
  className,
}: {
  paymentId: string;
  method?: string;
  className?: string;
}) {
  const { can } = useApp();
  if (!paymentId || !isChequeMethod(method)) return null;
  if (!can("vendorPayments", "add") && !can("vendorPayments", "edit")) return null;
  return (
    <button
      type="button"
      className={className || "mr-2 text-xs text-primary"}
      onClick={() => openChequePrint({ paymentId })}
    >
      Print Cheque
    </button>
  );
}

function leafStyle(tpl: ChequeTemplate, printing: boolean): CSSProperties {
  const { w, h } = chequePageSizeMm(tpl);

  return {
    position: "relative",
    width: `${w}mm`,
    height: `${h}mm`,
    background: printing ? "transparent" : "#f7f3ea",
    border: printing ? "none" : "1px solid #c9c0b2",
    boxShadow: printing ? "none" : "0 8px 24px rgba(20,32,43,0.12)",
    overflow: "visible",
    color: "#0c1f2e",
  };
}

function fieldStyle(tpl: ChequeTemplate, key: keyof ChequeTemplate["fields"], rtl?: boolean): CSSProperties {
  const f = tpl.fields[key];
  const right = key === "amount" || key === "date";
  const wrap = (key === "payee" && tpl.payeeWrap) || key === "words";
  return {
    position: "absolute",
    left: `${f.x + tpl.shiftRightMm}mm`,
    top: `${f.y + tpl.shiftDownMm}mm`,
    width: `${f.w}mm`,
    fontFamily: `"${f.font || tpl.fontFamily}", "Noto Sans", sans-serif`,
    fontSize: `${f.size}px`,
    lineHeight: 1.2,
    whiteSpace: wrap ? "normal" : "nowrap",
    overflow: key === "crossing" || key === "words" ? "visible" : "hidden",
    direction: rtl ? "rtl" : "ltr",
    textAlign: right ? "right" : rtl ? "right" : "left",
    letterSpacing: 0,
    wordSpacing: "normal",
  };
}

export function ChequeLeaf({
  tpl,
  values,
  guides = false,
  printing = false,
}: {
  tpl: ChequeTemplate;
  values: ChequePrintValues;
  guides?: boolean;
  printing?: boolean;
}) {
  const drawn = renderedCheque(tpl, values);
  const kind = drawn.kind || crossingKind(tpl.crossing);
  const wordLines = drawn.wordLines.length ? drawn.wordLines : drawn.words ? [drawn.words] : [];
  const stamp = crossingStampMm(tpl.fields.crossing);
  return (
    <div className="cheque-leaf" style={leafStyle(tpl, printing)} data-print-ready="1">
      {guides ? (
        <div className="cheque-guide pointer-events-none absolute inset-0 opacity-40">
          <div className="absolute inset-x-3 top-1/2 border-t border-dashed border-[#8aa0ae]" />
          <div className="absolute inset-y-3 left-1/2 border-l border-dashed border-[#8aa0ae]" />
        </div>
      ) : null}
      {kind === "lines" || (kind === "diagonal" && drawn.lines.length) ? (
        <div
          className={kind === "lines" ? "cheque-crossing-diag cheque-crossing-lines" : "cheque-crossing-diag"}
          style={{
            ...fieldStyle(tpl, "crossing"),
            overflow: "visible",
            whiteSpace: "nowrap",
            textAlign: "center",
            height: "auto",
            width: `${stamp.w}mm`,
            fontSize: `${stamp.size}px`,
            color: "#0c1f2e",
          }}
        >
          <div className="cheque-crossing-diag-inner">
            {kind === "lines" ? (
              <>
                <div className="cheque-crossing-blank" aria-hidden="true">&nbsp;</div>
                <div className="cheque-crossing-blank" aria-hidden="true">&nbsp;</div>
              </>
            ) : (
              drawn.lines.map((line) => (
                <div key={line} className="cheque-crossing-text">{line}</div>
              ))
            )}
          </div>
        </div>
      ) : null}
      <div style={fieldStyle(tpl, "date")}>{drawn.date}</div>
      <div style={fieldStyle(tpl, "payee", tpl.payeeRtl)}>{drawn.payee}</div>
      <div style={fieldStyle(tpl, "amount")}>{drawn.amount}</div>
      <div
        className="cheque-words"
        style={{
          ...fieldStyle(tpl, "words"),
          whiteSpace: "normal",
          overflow: "visible",
          fontSize: `${drawn.wordsSize}px`,
          lineHeight: drawn.wordsLineHeight,
        }}
      >
        {wordLines.map((line, i) => (
          <div
            key={`ln-${i}`}
            className="cheque-words-line"
            style={{ lineHeight: drawn.wordsLineHeight }}
          >
            {chequeWordTokens(line).map((word, j) => (
              <span key={`w-${i}-${j}`} className="cheque-word">
                {word}
              </span>
            ))}
          </div>
        ))}
      </div>
      {drawn.memo ? <div style={fieldStyle(tpl, "memo")}>{drawn.memo}</div> : null}
    </div>
  );
}

export function ChequeFeedPreview({
  orientation,
  startSide = "amount",
}: {
  orientation: "landscape" | "portrait";
  startSide?: ChequePrintStartSide;
}) {
  const portrait = orientation === "portrait";
  const amountFirst = startSide !== "crossing";
  return (
    <div className="space-y-1">
      <div className="text-sm text-fg">
        Cheque Feed: <span className="font-medium">{portrait ? "Portrait" : "Landscape"}</span>
      </div>
      <div className="text-xs text-muted">
        Print start: {amountFirst ? "Amount / Signature side first" : "Crossing side first"}
      </div>
      <div
        className="flex items-center justify-center border border-[#d4d4d4] bg-white"
        style={{ width: 220, height: 220 }}
        aria-label={`Cheque feed ${portrait ? "portrait" : "landscape"}, ${amountFirst ? "amount side first" : "crossing side first"}`}
      >
        {portrait ? (
          <div className="flex flex-col items-center">
            <div className="text-[17px] font-bold leading-none text-black">Printer</div>
            <svg width="32" height="40" viewBox="0 0 32 40" aria-hidden="true" className="my-0.5">
              <path d="M16 38 V12" stroke="#e11d2a" strokeWidth="5" strokeLinecap="butt" />
              <path d="M5 18 L16 5 L27 18" fill="none" stroke="#e11d2a" strokeWidth="5" strokeLinejoin="miter" />
            </svg>
            <div className="text-[10px] font-semibold text-[#166534]">
              {amountFirst ? "Amount / Signature" : "Crossing"}
            </div>
            <div style={{ width: 30, height: 72, background: "#22c55e" }} />
            <div className="text-[10px] font-semibold text-[#166534]">
              {amountFirst ? "Crossing" : "Amount / Signature"}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            <div className="text-[10px] font-semibold text-[#166534]">
              {amountFirst ? "Crossing" : "Amount"}
            </div>
            <div style={{ width: 96, height: 30, background: "#22c55e" }} />
            <div className="text-[10px] font-semibold text-[#166534]">
              {amountFirst ? "Amount / Signature" : "Crossing"}
            </div>
            <svg width="40" height="32" viewBox="0 0 40 32" aria-hidden="true">
              <path d="M2 16 H28" stroke="#e11d2a" strokeWidth="5" />
              <path d="M22 5 L35 16 L22 27" fill="none" stroke="#e11d2a" strokeWidth="5" strokeLinejoin="miter" />
            </svg>
            <div className="text-[17px] font-bold text-black">Printer</div>
          </div>
        )}
      </div>
    </div>
  );
}

export function ChequePrintHost() {
  const router = useRouter();
  const [job, setJob] = useState<ChequePrintDetail | null>(null);
  const [templateId, setTemplateId] = useState("");
  const [templates, setTemplates] = useState<ChequeTemplate[]>([]);
  const [values, setValues] = useState<ChequePrintValues | null>(null);
  const [payment, setPayment] = useState<{ id: string; paymentNo: string; chequePrintedAt: string; status: string } | null>(null);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [askMark, setAskMark] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState("");
  const [printers, setPrinters] = useState<{ name: string; isDefault?: boolean }[]>([]);
  const [printerName, setPrinterName] = useState("");


  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<ChequePrintDetail>).detail;
      if (!d?.paymentId && !d?.sample && !d?.standalone) return;
      if (d.paymentId && !d.sample && !d.standalone) {
        // A payment's cheque is written and printed on the Write & Print screen (original engine).
        void router.navigate({ to: "/print-cheque", search: { paymentId: d.paymentId } });
        return;
      }
      const template = d.template
        ? { ...d.template, id: d.template.id || "preview", name: d.template.name || "New cheque template" }
        : undefined;
      setJob({ ...d, template, templateId: d.templateId || template?.id || "" });
      setTemplateId(d.templateId || template?.id || "");
      if (template) setTemplates((prev) => mergeChequeTemplates(prev, template));
      else if (d.sample) setTemplates((prev) => mergeChequeTemplates(prev, emptyChequeTemplate()));
      if (d.sample) setValues(d.values || SAMPLE_CHEQUE);
      if (d.standalone && d.values) setValues(d.values);
      setErr("");
      setOk("");
      setAskMark(false);
      setBusy(!d.sample);
    };
    window.addEventListener(CHEQUE_PRINT_EVENT, onOpen);
    return () => window.removeEventListener(CHEQUE_PRINT_EVENT, onOpen);
  }, [router]);

  useEffect(() => {
    if (!job) return;
    let live = true;
    if (job.sample) {
      const fallback = job.template
        ? { ...job.template, id: job.template.id || "preview" }
        : { ...emptyChequeTemplate(), id: "preview" };
      setTemplates((prev) => mergeChequeTemplates(prev, fallback));
      setValues(job.values || SAMPLE_CHEQUE);
      setTemplateId((id) => id || fallback.id);
      setPayment(null);
      setBusy(false);
    } else {
      setBusy(true);
    }
    loadChequePrint({ data: { paymentId: job.paymentId, templateId: job.templateId, sample: job.sample || job.standalone } })
      .then((r) => {
        if (!live) return;
        setTemplates(mergeChequeTemplates(r.templates, job.template));
        if (job.sample) {
          setValues(job.values || r.values || SAMPLE_CHEQUE);
          setTemplateId((id) => id || job.template?.id || r.templateId);
          return;
        }
        if (job.standalone) {
          setValues(job.values || r.values);
          setPayment(null);
          setTemplateId((id) => id || job.template?.id || r.templateId);
          return;
        }
        setValues(r.values);
        setPayment(r.payment);
        setTemplateId((id) => id || r.templateId);
      })
      .catch((e) => {
        if (job.sample || (job.standalone && job.values)) return;
        setErr(e instanceof Error ? e.message : "Could not open cheque");
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [job]);

  useEffect(() => {
    if (!job) return;
    let live = true;
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem("sjmr-cheque-printer") || "" : "";
    const apply = (list: { name: string; isDefault?: boolean }[]) => {
      if (!live) return;
      const clean = list.filter((p) => p.name);
      setPrinters(clean);
      const names = clean.map((p) => p.name);
      const def = clean.find((p) => p.isDefault)?.name || clean[0]?.name || "";
      setPrinterName((prev) => (prev && names.includes(prev) ? prev : names.includes(saved) ? saved : def));
    };
    fetch("/__desktop/printers", { headers: netSessionId() ? { "x-sjmr-net-session": netSessionId() } : {} })
      .then((r) => r.json())
      .then((b) => {
        if (Array.isArray(b?.printers) && b.printers.length) apply(b.printers);
        else throw new Error("no printers");
      })
      .catch(() => {
        const office = window.sjmrOffice;
        if (!office?.listPrinters) return;
        void office.listPrinters().then((r) => apply(r?.printers || [])).catch(() => undefined);
      });
    return () => {
      live = false;
    };
  }, [job]);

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
    document.body.classList.add("sjmr-print-overlay", "print-preview-open", "sjmr-cheque-print");
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.classList.remove("sjmr-print-overlay", "print-preview-open", "sjmr-cheque-print");
      document.body.style.overflow = prev;
    };
  }, [job]);

  const tpl = useMemo(() => {
    const listed = templates.find((t) => t.id === templateId) || templates[0];
    if (listed) return listed;
    if (job?.template) return { ...job.template, id: job.template.id || "preview" };
    if (job?.sample) return { ...emptyChequeTemplate(), id: "preview" };
    return undefined;
  }, [templates, templateId, job]);
  const shown = values || (job?.sample ? SAMPLE_CHEQUE : null);
  const feed = tpl ? chequeFeed(tpl) : "portrait";
  const tray = tpl ? chequePaperSource(tpl) : "Manual Feed";
  const pageMm = tpl ? chequePageSizeMm(tpl) : { w: 190, h: 85 };
  const media = tpl ? chequePrintMedia(tpl) : null;

  useEffect(() => {
    if (!job || !tpl) return;
    document.querySelectorAll("style[data-cheque-page]").forEach((n) => n.remove());
    const style = document.createElement("style");
    style.setAttribute("data-cheque-page", "1");
    style.textContent = chequePageCss(tpl);
    document.head.appendChild(style);
    return () => {
      style.remove();
    };
  }, [job, tpl]);

  function printChequeDocument(html: string, widthMm: number, heightMm: number) {
    if (isIphone() || typeof (window as unknown as { SjmrAndroid?: { print?: unknown } }).SjmrAndroid?.print === "function") {
      printHtml("Cheque", html, { onError: setErr });
      return;
    }

    document.getElementById("sjmr-cheque-print-host")?.remove();
    const host = document.createElement("div");
    host.id = "sjmr-cheque-print-host";
    host.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;pointer-events:none";
    const iframe = document.createElement("iframe");
    iframe.id = "sjmr-cheque-print-frame";
    iframe.tabIndex = -1;
    iframe.setAttribute("aria-hidden", "true");
    const pxW = Math.max(480, Math.round((Math.max(40, widthMm) / 25.4) * 96));
    const pxH = Math.max(220, Math.round((Math.max(30, heightMm) / 25.4) * 96));
    iframe.style.cssText = `width:${pxW}px;height:${pxH}px;border:0;pointer-events:none`;
    host.appendChild(iframe);
    document.body.appendChild(host);
    const frame = iframe.contentWindow;
    const drop = () => {
      iframe.remove();
      host.remove();
      const active = document.activeElement;
      if (active === iframe || active === document.body) window.focus();
    };
    if (!frame) {
      drop();
      setErr("Cheque print frame could not open.");
      return;
    }
    frame.document.open();
    frame.document.write(html);
    frame.document.close();
    const go = () => {
      const leaf = frame.document.querySelector(".cheque-leaf");
      const ink = leaf ? String(leaf.textContent || "").replace(/\s+/g, " ").trim() : "";
      if (!ink) {
        drop();
        setErr("Cheque leaf had no print content. Print cancelled.");
        return;
      }
      const onAfter = () => {
        frame.removeEventListener("afterprint", onAfter);
        drop();
        if (payment && !payment.chequePrintedAt) setAskMark(true);
      };
      frame.addEventListener("afterprint", onAfter);
      frame.focus();
      frame.print();
      window.setTimeout(() => {
        frame.removeEventListener("afterprint", onAfter);
        drop();
      }, 60000);
    };
    const fonts = frame.document.fonts;
    if (fonts && fonts.ready) void fonts.ready.then(() => window.setTimeout(go, 50));
    else window.setTimeout(go, 250);
  }

  function chequePrintHtml() {
    if (!tpl || !shown) return "";
    const leaf = document.querySelector(".cheque-print-host .cheque-leaf");
    if (!leaf) return "";
    const jobMedia = chequePrintMedia(tpl);
    return buildChequePdfHtml({
      widthMm: jobMedia.widthMm,
      heightMm: jobMedia.heightMm,
      leafWidthMm: jobMedia.leafWidthMm,
      leafHeightMm: jobMedia.leafHeightMm,
      rotateDeg: jobMedia.rotateDeg,
      title: "Cheque",
      leafHtml: leaf.outerHTML,
      css: collectDocumentCss(),
      origin: window.location.origin,
    });
  }

  function printCheque() {
    if (!tpl) return;
    const jobMedia = chequePrintMedia(tpl);
    const html = chequePrintHtml();
    if (!html) {
      setErr("Cheque leaf was not ready to print.");
      return;
    }
    const trayName = chequePaperSource(tpl);
    const payload = {
      widthMm: jobMedia.widthMm,
      heightMm: jobMedia.heightMm,
      landscape: jobMedia.landscape,
      printerName,
      paperSource: trayName,
      html,
    };
    setErr("");
    setOk("");
    setPdfBusy(`Sending ${jobMedia.widthMm} × ${jobMedia.heightMm} mm to the printer…`);
    void (async () => {
      const office = window.sjmrOffice;
      try {
        const sid = netSessionId();
        const res = await fetch("/__desktop/print-cheque", {
          method: "POST",
          headers: { "content-type": "application/json", ...(sid ? { "x-sjmr-net-session": sid } : {}) },
          body: JSON.stringify(payload),
        });
        const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; printer?: string };
        if (res.ok && body.ok === true) {
          const used = body.printer || printerName || "printer";
          if (printerName) try { localStorage.setItem("sjmr-cheque-printer", printerName); } catch { /* ignore */ }
          setPdfBusy(`Printed ${jobMedia.widthMm} × ${jobMedia.heightMm} mm on ${used} at 100% — not A4.`);
          if (payment && !payment.chequePrintedAt) setAskMark(true);
          return;
        }
      } catch {
        /* main PC printer path is optional — fall through */
      }
      if (office?.printCheque) {
        const r = await office.printCheque(payload);
        if (r?.ok) {
          if (printerName) try { localStorage.setItem("sjmr-cheque-printer", printerName); } catch { /* ignore */ }
          setPdfBusy(`Printed ${jobMedia.widthMm} × ${jobMedia.heightMm} mm on ${r.printer || printerName || "printer"} at 100% — not A4.`);
          if (payment && !payment.chequePrintedAt) setAskMark(true);
          return;
        }
        if (r && r.ok === false && r.error && /cancel/i.test(r.error)) {
          setPdfBusy("");
          return;
        }
      }
      setPdfBusy("");
      setOk(`Print list — page is ${jobMedia.widthMm} × ${jobMedia.heightMm} mm. Pick Save as PDF, or the cheque printer at Actual Size. Do not pick A4 or Fit to page.`);
      printChequeDocument(html, jobMedia.widthMm, jobMedia.heightMm);
    })();
  }

  function collectDocumentCss() {
    let css = "";
    for (const sheet of document.styleSheets) {
      try {
        css += [...sheet.cssRules].map((r) => r.cssText).join("\n") + "\n";
      } catch {
        /* ignore cross-origin */
      }
    }
    return css;
  }

  async function saveChequePdf() {
    if (!tpl || !shown) return;
    setPdfBusy("Saving PDF…");
    setErr("");
    setOk("");
    const leaf = document.querySelector(".cheque-print-host .cheque-leaf");
    if (!leaf) {
      setPdfBusy("");
      setErr("Cheque leaf was not ready for PDF.");
      return;
    }
    const jobMedia = chequePrintMedia(tpl);
    const filename = chequePdfFileName(shown.payee, shown.date, payment?.paymentNo);
    const html = buildChequePdfHtml({
      widthMm: jobMedia.widthMm,
      heightMm: jobMedia.heightMm,
      leafWidthMm: jobMedia.leafWidthMm,
      leafHeightMm: jobMedia.leafHeightMm,
      rotateDeg: jobMedia.rotateDeg,
      title: filename.replace(/\.pdf$/i, ""),
      leafHtml: leaf.outerHTML,
      css: collectDocumentCss(),
      origin: window.location.origin,
    });
    try {
      const body = await saveDesktopPdfHtml({
        filename,
        html,
        module: "Cheque",
        pageWidthMm: jobMedia.widthMm,
        pageHeightMm: jobMedia.heightMm,
      }, true);
      if (body.ok) {
        setPdfBusy(body.error || `PDF saved at ${jobMedia.widthMm} × ${jobMedia.heightMm} mm (1:1 cheque print job).`);
        if (payment && !payment.chequePrintedAt) setAskMark(true);
        return;
      }
    } catch {
      /* save on the main PC is optional — open the cheque-size print list */
    }
    setPdfBusy("");
    setOk(`Pick Save as PDF. The page is already ${jobMedia.widthMm} × ${jobMedia.heightMm} mm — not A4, not Fit to page.`);
    printChequeDocument(html, jobMedia.widthMm, jobMedia.heightMm);
  }


  async function markPrinted() {
    if (!payment) return;
    try {
      await markChequePrinted({ data: { paymentId: payment.id } });
      setPayment({ ...payment, chequePrintedAt: new Date().toISOString() });
      setAskMark(false);
      setOk("Marked as printed. PDC status is unchanged.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not mark printed");
    }
  }

  if (!job) return null;

  return (
    <div className="print-preview-host print-preview-modal cheque-print-host" role="dialog" aria-modal="true" aria-label="Print cheque">
      <div className="print-preview-chrome no-print">
        <div>
          <div className="text-sm font-semibold text-fg">Print cheque</div>
          <div className="text-xs text-muted">
            {payment
              ? `${payment.paymentNo} · PDC ${payment.status}`
              : job.standalone
                ? "Standalone print · no accounting entry and no PDC record"
                : "Calibration preview"}{" "}
            · positions come from the bank template. This does not post a journal.
          </div>
          {tpl && media ? (
            <div className="mt-1 text-xs text-muted">
              Print job {media.widthMm.toFixed(2)} × {media.heightMm.toFixed(2)} mm {media.feed === "portrait" ? "portrait" : "landscape"} — cheque leaf {pageMm.w.toFixed(2)} × {pageMm.h.toFixed(2)} mm template paper size{media.rotateDeg ? `, rotated ${media.rotateDeg}° for feed` : ""}, 100%, not A4. Feed{" "}
              {feed === "portrait" ? "Portrait" : "Landscape"} · Print start {media.printStartSide === "crossing" ? "Crossing side first" : "Amount / Signature side first"} · Tray {tray}
              {printerName ? ` · Printer ${printerName}` : ""}. Print sends this size to the printer — the browser paper list is not used.
            </div>
          ) : null}
          {ok ? <div className="mt-1 text-xs text-success">{ok}</div> : null}
          {pdfBusy ? <div className="mt-1 text-xs text-muted">{pdfBusy}</div> : null}
          {payment?.chequePrintedAt ? <div className="mt-1 text-xs text-muted">Already marked printed</div> : null}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Template">
            <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </Select>
          </Field>
          {printers.length ? (
            <Field label="Printer">
              <Select value={printerName} onChange={(e) => setPrinterName(e.target.value)}>
                {printers.map((p) => (
                  <option key={p.name} value={p.name}>{p.name}{p.isDefault ? " (default)" : ""}</option>
                ))}
              </Select>
            </Field>
          ) : null}
          <Button type="button" onClick={printCheque} disabled={!tpl || !shown || pdfBusy.startsWith("Sending")}>
            <Printer className="h-4 w-4" /> Print
          </Button>
          <Button type="button" variant="secondary" onClick={() => void saveChequePdf()} disabled={!tpl || !shown}>
            Save PDF
          </Button>
          {payment && !payment.chequePrintedAt ? (
            <Button type="button" variant="secondary" onClick={() => void markPrinted()}>Mark printed</Button>
          ) : null}
          <Button type="button" variant="ghost" onClick={() => setJob(null)}>
            <X className="h-4 w-4" /> Close
          </Button>
        </div>
      </div>
      <div className="print-stage print-preview-board cheque-print-board">
        {err ? <div className="no-print mb-3"><Alert tone="danger">{err}</Alert></div> : null}
        {!busy && !tpl && !templates.length && !job.sample ? (
          <div className="no-print"><Alert tone="danger">Create a cheque template first (Settings → Cheques), then print.</Alert></div>
        ) : null}
        {tpl && shown ? (
          <div className="cheque-preview-fit">
            <div className="no-print mb-3 rounded-md border border-border bg-surface px-3 py-2 text-sm text-fg" data-cheque-sample="1">
              {job.sample ? "Sample cheque — " : ""}
              <span className="font-semibold">{shown.payee}</span>
              {" · "}
              {formatChequeNumeric(shown.amount)}
              {shown.date ? ` · ${shown.date}` : ""}
              {shown.chequeNo ? ` · Chq ${shown.chequeNo}` : ""}
            </div>
            <ChequeLeaf tpl={tpl} values={shown} printing={false} />
          </div>
        ) : (
          <div className="no-print rounded-md bg-surface px-4 py-8 text-sm text-muted">Opening cheque…</div>
        )}
      </div>
      {askMark && payment ? (
        <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4">
          <Card className="w-full max-w-md space-y-3">
            <h2 className="font-semibold">Mark this cheque as printed?</h2>
            <p className="text-sm text-muted">
              This only records that the leaf was printed. It does not clear, bounce, or post a journal. Status stays {payment.status || "PENDING"}.
            </p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setAskMark(false)}>Not now</Button>
              <Button type="button" onClick={() => void markPrinted()}>Mark printed</Button>
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
