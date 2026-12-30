import { positionReceivedStamp } from "@/components/received-stamp";
import { netSessionId } from "@/lib/local-auth";
import { withWait } from "@/lib/wait-note";
import { isIphone, offerFile } from "@/lib/iphone";

export const PDF_PARENT = "PDF_SJMR";

export const PDF_MODULES: Record<string, string> = {
  invoice: "Invoice",
  proforma: "Proforma",
  quotation: "Quotation",
  "delivery-note": "DeliveryNote",
  "credit-note": "CreditNote",
  "debit-note": "DebitNote",
  receipt: "Receipt",
  payment: "Payment",
  "purchase-order": "PurchaseOrder",
  purchase: "Bill",
  journal: "Journal Voucher",
  timesheet: "Timesheet",
  adjustment: "Inventory Adjustment",
};

function safePart(raw: string, fallback: string) {
  const s = String(raw || "")
    .replace(/[<>:"/\\|?*]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/g, "");
  return (s || fallback).slice(0, 60);
}

export function pdfFileName(kind: string, docNo: string, partyName?: string) {
  const module = PDF_MODULES[kind] || "Document";
  const no = safePart(docNo, "No");
  const party = safePart(partyName || "", "");
  return party ? `${module}-${no}-${party}.pdf` : `${module}-${no}.pdf`;
}

/** The printed pages (.invoice-a4) of a loaded print frame, images inlined. Throws when the frame is not ready. */
async function captureBody(doc: Document, origin: string) {
  const nodes = [...doc.querySelectorAll(".invoice-print-source .invoice-a4")];
  const picked = nodes.length ? nodes : [...doc.querySelectorAll(".invoice-a4")];
  const articles = picked.filter((node) => {
    const el = node as HTMLElement;
    if (el.closest(".no-print, .print-preview-chrome, .invoice-preview-wrap")) return false;
    if (el.hasAttribute("hidden")) return false;
    if (/display\s*:\s*none/i.test(el.getAttribute("style") || "")) return false;
    return true;
  }).map((n) => n.cloneNode(true) as HTMLElement);
  const article = articles[0] || null;
  if (articles.length) {
    const imgs = articles.flatMap((el) => [...el.querySelectorAll("img")]);
    await Promise.all(
      imgs.map(async (img) => {
        const src = img.getAttribute("src");
        if (!src || src.startsWith("data:")) return;
        try {
          const res = await fetch(new URL(src, origin).href);
          const blob = await res.blob();
          const data = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ""));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
          });
          img.setAttribute("src", data);
        } catch {
          /* keep src */
        }
      }),
    );
  }
  const body = articles.map((el) => el.outerHTML).join("");
  if (!body || !article?.getAttribute("data-print-ready")) {
    throw new Error("Document was not ready for PDF");
  }
  return body;
}

function frameCssRules(doc: Document) {
  const rules: string[] = [];
  for (const s of [...doc.styleSheets]) {
    try {
      for (const r of [...s.cssRules]) rules.push(r.cssText);
    } catch {
      /* ignore */
    }
  }
  return rules;
}

/** Fix 319: pages of a further document printed after the first one in the same file, with its own style rules. */
export type ExtraPages = { body: string; rules: string[] };

async function captureExtraPages(doc: Document, origin: string): Promise<ExtraPages> {
  return { body: await captureBody(doc, origin), rules: frameCssRules(doc) };
}

async function capturePrintHtml(doc: Document, origin: string, extra: ExtraPages[] = []) {
  const rules = frameCssRules(doc);
  const seen = new Set(rules);
  for (const part of extra) {
    for (const rule of part.rules) {
      if (seen.has(rule)) continue;
      seen.add(rule);
      rules.push(rule);
    }
  }
  const css = rules.join("\n");
  const body = [await captureBody(doc, origin), ...extra.map((part) => part.body)].join("");
  const bareOrigin = String(origin || "").replace(/\/$/, "");
  const printCss = css.replace(/body\s+\*\s*\{\s*visibility\s*:\s*hidden\s*;?\s*\}/gi, "");
  const baseTag = bareOrigin ? `<base href="${bareOrigin}/">` : "";
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">${baseTag}<title>${doc.title}</title>
<style>
${printCss}
html, body { margin: 0; background: #fff; color: #14202b; }
@page { size: A4 portrait; margin: 0; }
@media print {
  html, body, body *, .print-stage, .invoice-print-source, .invoice-a4, .invoice-a4 * {
    visibility: visible !important;
  }
  .no-print, .print-preview-chrome { display: none !important; }
  .invoice-print-source, .print-stage, .print-preview-board {
    display: block !important;
    position: static !important;
    transform: none !important;
    width: 210mm;
    padding: 0 !important;
    background: #fff !important;
    color: #14202b !important;
  }
  .invoice-a4.invoice-page + .invoice-a4.invoice-page { margin-top: 0 !important; }
  .invoice-a4 {
    box-sizing: border-box !important;
    width: 210mm !important;
    min-height: 297mm !important;
    height: 297mm !important;
    max-height: 297mm !important;
    display: block !important;
    position: relative !important;
    box-shadow: none !important;
    transform: none !important;
    background: #fff !important;
    color: #14202b !important;
    padding: 8mm 11mm 8mm !important;
    overflow: hidden !important;
  }
  .invoice-a4.marks-sized {
    height: auto !important;
    max-height: none !important;
    overflow: visible !important;
  }
  .invoice-a4.invoice-page.marks-nudged:not(.invoice-half) {
    overflow: visible !important;
  }
  .invoice-a4 *:not(th) {
    background-color: transparent !important;
  }
  .sign-stamp, .sign-autograph {
    background: transparent !important;
    background-color: transparent !important;
    opacity: 1 !important;
  }
  .invoice-a4.marks-sized .sign-stamp,
  .invoice-a4.marks-sized .sign-autograph {
    align-self: flex-end !important;
    margin-bottom: 0 !important;
    object-fit: contain !important;
    object-position: center bottom !important;
  }
  .invoice-a4-table thead th,
  .invoice-a4-table th {
    background: var(--inv-th-color, var(--inv-accent)) !important;
    background-color: var(--inv-th-color, var(--inv-accent)) !important;
  }
  .invoice-a4.layout-boxed .invoice-a4-table th {
    background: #111 !important;
    background-color: #111 !important;
  }
  .invoice-a4.adjustment-sheet {
    height: auto !important;
    max-height: none !important;
    overflow: visible !important;
    break-inside: auto !important;
    page-break-inside: auto !important;
  }
  .invoice-a4.invoice-page:not(.invoice-half) {
    page-break-after: always !important;
    break-after: page !important;
    page-break-inside: avoid !important;
    break-inside: avoid !important;
  }
  .invoice-a4.invoice-page:not(.invoice-half):last-child {
    page-break-after: auto !important;
    break-after: auto !important;
  }
  .invoice-a4.invoice-half {
    min-height: 138mm !important;
    max-height: none !important;
    height: auto !important;
    overflow: visible !important;
    padding-bottom: 32mm !important;
  }
  .invoice-a4-table {
    display: table !important;
    width: 100% !important;
    page-break-inside: auto !important;
    break-inside: auto !important;
    height: auto !important;
  }
  .invoice-a4-table tbody tr {
    page-break-inside: avoid !important;
    break-inside: avoid !important;
    height: auto !important;
  }
  .invoice-a4-table tbody tr.invoice-a4-fill,
  .invoice-a4-table tbody tr.invoice-a4-fill td {
    height: var(--inv-fill-h, 0mm) !important;
    min-height: var(--inv-fill-h, 0mm) !important;
    padding: 0 !important;
    line-height: 0 !important;
    font-size: 0 !important;
    border-top: 0 !important;
    border-bottom: 0 !important;
  }
  .invoice-table-fill {
    display: block !important;
    width: 100% !important;
    overflow: hidden !important;
    line-height: 0 !important;
    font-size: 0 !important;
  }
  .invoice-a4-table tbody td { vertical-align: top !important; line-height: 1.5 !important; }
  .invoice-a4-table tbody td.num { text-align: right; }
  .invoice-a4-table tfoot { display: table-row-group !important; }
  .invoice-a4-table tfoot td.foot-flex-cell {
    padding-top: 3px !important;
    padding-bottom: 3px !important;
    padding-inline-start: 6px !important;
    vertical-align: middle !important;
    overflow: hidden !important;
  }
  .invoice-a4-table tfoot td.foot-bank-cell {
    vertical-align: top !important;
    text-align: start !important;
    padding: 5px 8px 6px !important;
    font-weight: 400 !important;
  }
  .invoice-a4-table tfoot tr:first-child td {
    border-top: 1px solid #0c1f2e !important;
  }
  .invoice-a4-table tfoot .invoice-foot-grand td.foot-flex-cell {
    border-top: 1px solid #111 !important;
  }
  .invoice-a4-table tfoot .inv-totals-row {
    justify-content: flex-end !important;
    min-width: 0 !important;
  }
  .invoice-a4-table tfoot .inv-totals-label {
    flex: 1 1 0% !important;
    min-width: 0 !important;
    overflow: hidden !important;
  }
  .invoice-a4-table tfoot .inv-totals-money {
    flex: 0 0 auto !important;
    margin-inline-start: auto !important;
    min-width: 0 !important;
  }
  .invoice-a4-table tfoot .inv-money { width: auto !important; gap: 0.5em !important; }
  .invoice-a4-table tfoot .inv-dh { width: 0.756em !important; max-width: 0.819em !important; height: 0.735em !important; }
  .invoice-a4-table tfoot .inv-amt { width: auto !important; min-width: 0 !important; }
  thead { display: table-header-group !important; }
  .invoice-a4-table.header-override { table-layout: fixed !important; }
  .invoice-a4-table.header-override thead th {
    font-size: var(--inv-fs-th, 10pt) !important;
    padding: var(--inv-th-pad, 4px) !important;
    overflow: hidden !important;
    text-overflow: ellipsis !important;
    white-space: nowrap !important;
    font-family: Arial, Dubai, sans-serif !important;
    background: var(--inv-th-color, #e8e8e8) !important;
    color: var(--inv-th-text, #000000) !important;
    text-transform: none !important;
  }
  .invoice-a4-table.header-override thead th .inv-bi-stack {
    display: flex !important;
    flex-direction: column !important;
    align-items: center !important;
    white-space: normal !important;
  }
  .invoice-a4.lang-both .invoice-a4-table.header-override thead th { white-space: normal !important; }
  .invoice-a4-table.header-override thead th .inv-bi-ar,
  .invoice-a4-table.header-override thead th .invoice-ar { font-size: 0.9em !important; }
  .invoice-a4-foot {
    position: relative !important;
    left: auto !important;
    right: auto !important;
    bottom: auto !important;
    top: auto !important;
    margin-top: 4mm !important;
  }
  .invoice-bottom,
  .invoice-extra-boxes {
    border: 1px solid #0c1f2e !important;
    box-shadow: inset 0 0 0 1px #0c1f2e !important;
    outline: 1px solid #0c1f2e !important;
  }
  .invoice-a4.layout-tally .invoice-bottom,
  .invoice-a4.layout-tally2 .invoice-bottom,
  .invoice-a4.layout-boxed .invoice-bottom,
  .invoice-a4.layout-arabic .invoice-bottom,
  .invoice-a4.layout-uae .invoice-bottom,
  .invoice-a4.layout-tally .invoice-extra-boxes,
  .invoice-a4.layout-tally2 .invoice-extra-boxes,
  .invoice-a4.layout-boxed .invoice-extra-boxes,
  .invoice-a4.layout-arabic .invoice-extra-boxes,
  .invoice-a4.layout-uae .invoice-extra-boxes {
    border: 1.5px solid #111 !important;
    box-shadow: none !important;
    outline: none !important;
  }
  .invoice-a4.layout-tally .invoice-bottom + .invoice-extra-boxes,
  .invoice-a4.layout-tally2 .invoice-bottom + .invoice-extra-boxes,
  .invoice-a4.layout-boxed .invoice-bottom + .invoice-extra-boxes,
  .invoice-a4.layout-arabic .invoice-bottom + .invoice-extra-boxes,
  .invoice-a4.layout-uae .invoice-bottom + .invoice-extra-boxes {
    border-top: 0 !important;
  }
  .invoice-extra-boxes > .invoice-extra-box + .invoice-extra-box {
    border-inline-start: 1px solid #0c1f2e !important;
  }
}
</style></head><body><div class="print-stage invoice-print-source">${body}</div></body></html>`;
  return body.includes('data-received-stamp="1"') ? positionPdfStamps(html, doc) : html;
}

/** Freeze stamp coordinates against the final PDF rules, not the screen preview rules. */
async function positionPdfStamps(html: string, owner: Document): Promise<string> {
  const host = owner.createElement("div"), frame = owner.createElement("iframe");
  host.style.cssText = "position:fixed;left:-20000px;top:0;width:0;height:0;overflow:hidden;pointer-events:none";
  frame.style.cssText = "display:block!important;width:794px;height:1123px;border:0";
  frame.tabIndex = -1;
  frame.setAttribute("aria-hidden", "true");
  frame.sandbox.add("allow-same-origin");
  host.append(frame);
  let timer = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      timer = window.setTimeout(() => reject(new Error("PDF stamp layout timed out. Please try again.")), 10000);
      frame.onload = () => resolve();
      // The renderer disables JavaScript. Apply print rules here before copying the final coordinates.
      frame.srcdoc = html.replace(/@media\s+print\b/g, "@media all");
      owner.body.append(host);
    });
    window.clearTimeout(timer);
    const measured = frame.contentDocument;
    if (!measured) throw new Error("Could not prepare the PDF stamp layout.");
    await Promise.all([waitImages(measured), Promise.race([measured.fonts.ready, new Promise(resolve => window.setTimeout(resolve, 5000))])]);
    const result = new DOMParser().parseFromString(html, "text/html");
    const targets = [...result.querySelectorAll<SVGSVGElement>("[data-received-stamp]")];
    const stamps = [...measured.querySelectorAll<SVGSVGElement>("[data-received-stamp]")];
    if (targets.length !== stamps.length) throw new Error("PDF stamp layout was incomplete.");
    for (let i = 0; i < stamps.length; i++) {
      if (!positionReceivedStamp(stamps[i])) throw new Error("The received stamp could not be positioned. Reopen the print preview and try again.");
      targets[i].setAttribute("style", stamps[i].getAttribute("style") || "");
    }
    return "<!DOCTYPE html>" + result.documentElement.outerHTML;
  } finally { window.clearTimeout(timer); frame.onload = null; host.remove(); }
}

function waitImages(doc: Document) {
  return Promise.all(
    [...doc.images].map(
      (img) =>
        new Promise<void>((resolve) => {
          if (img.complete) {
            resolve();
            return;
          }
          img.onload = () => resolve();
          img.onerror = () => resolve();
          window.setTimeout(() => resolve(), 2500);
        }),
    ),
  );
}

/** Fix 946: done as soon as nothing on the page has changed for QUIET_MS (a fixed 400 ms wait before; 400 ms is now the longest). */
const QUIET_MS = 60;
const QUIET_MAX_MS = 400;
function pageQuiet(doc: Document): Promise<void> {
  return new Promise((resolve) => {
    let timer = 0, longest = 0;
    const again = () => { window.clearTimeout(timer); timer = window.setTimeout(done, QUIET_MS); };
    const watch = doc.body && typeof MutationObserver === "function" ? new MutationObserver(again) : null;
    const done = () => { window.clearTimeout(timer); window.clearTimeout(longest); watch?.disconnect(); resolve(); };
    watch?.observe(doc.body, { childList: true, attributes: true, characterData: true, subtree: true });
    longest = window.setTimeout(done, QUIET_MAX_MS);
    again();
  });
}

export function loadPrintFrame(url: string): Promise<{ doc: Document; close: () => void }> {
  return new Promise((resolve, reject) => {
    // Each export owns its frame; another document export must not remove it.
    const host = document.createElement("div");
    host.setAttribute("data-sjmr-print-frame", "1");
    host.style.cssText =
      "position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;pointer-events:none;z-index:-1";
    const frame = document.createElement("iframe");
    frame.tabIndex = -1;
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "width:794px;height:1123px;border:0;pointer-events:none";
    host.appendChild(frame);
    let settled = false;
    const close = () => {
      window.clearInterval(tick);
      frame.onload = null;
      host.remove();
      const active = document.activeElement;
      if (active === frame) (active as HTMLElement).blur();
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      close();
      reject(err);
    };
    const tick = window.setInterval(() => {
      try {
        const doc = frame.contentDocument;
        const ready = doc?.querySelector(".invoice-a4[data-print-ready='1']");
        if (ready && !settled) {
          settled = true;
          window.clearInterval(tick);
          const fonts = Promise.race([doc!.fonts?.ready || Promise.resolve(), new Promise(resolve => window.setTimeout(resolve, 5000))]);
          void Promise.all([waitImages(doc!), fonts]).then(() => pageQuiet(doc!)).then(() => {
            resolve({ doc: doc!, close });
          }).catch(error => { settled = false; fail(error instanceof Error ? error : new Error("Could not prepare document assets")); });
        } else if (Date.now() - started > 20000) {
          // Fix 63: say what the hidden page was showing (for example "Sign in to this company first"), not just "timed out".
          const shown = String(doc?.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 140);
          fail(new Error(shown ? `Document preview timed out: ${shown}` : "Document preview timed out"));
        }
      } catch {
        if (Date.now() - started > 20000) fail(new Error("Document preview blocked"));
      }
    }, 25);
    const started = Date.now();
    frame.src = url;
    document.body.appendChild(host);
  });
}

export type PdfResult = { ok: boolean; path?: string; error?: string; filename?: string; opened?: boolean; whatsappPdfRef?: string };

async function hostPdfToken() {
  const office = (window as unknown as { sjmrOffice?: { hostPdfToken?: () => Promise<string> } }).sjmrOffice;
  if (!office || typeof office.hostPdfToken !== "function") return "";
  try {
    const token = await office.hostPdfToken();
    return typeof token === "string" ? token : "";
  } catch {
    return "";
  }
}

async function deliverPdfToThisDevice(filename: string, base64: string, print = false) {
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    return false;
  }
  if (binary.length < 5 || binary.slice(0, 4) !== "%PDF") return false;
  const android = (window as unknown as { SjmrAndroid?: {
    saveFile?: (data: string, mime: string, name: string) => unknown;
    printPdf?: (data: string, mime: string, name: string) => unknown;
  } }).SjmrAndroid;
  if (typeof android?.saveFile === "function") {
    if (binary.length > 24 * 1024 * 1024) throw new Error("This PDF exceeds the Android 24 MB export limit. Use the desktop app.");
    const send = print ? android.printPdf : android.saveFile;
    if (typeof send !== "function") throw new Error("Update the SJMR Android app to print this PDF.");
    const result = await send(base64, "application/pdf", filename || "document.pdf") as { ok?: boolean; error?: string } | undefined;
    if (result?.ok === false) throw new Error(result.error || "Android could not complete the file operation.");
    return true;
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const blob = new Blob([bytes], { type: "application/pdf" });
  if (isIphone()) { offerFile(blob, filename || "document.pdf", { print }); return true; }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename || "document.pdf";
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  return true;
}

async function postDesktopPdf(body: Record<string, unknown>, explicit: boolean, print = false): Promise<PdfResult> {
  try {
    const token = await hostPdfToken();
    const sid = netSessionId();
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) headers["x-sjmr-host-token"] = token;
    if (sid) headers["x-sjmr-net-session"] = sid;
    const res = await withWait("Making the PDF…", () => fetch("/__desktop/save-pdf", {
      method: "POST",
      headers,
      body: JSON.stringify({ ...body, open: explicit && Boolean(token) }),
    }));
    const payload = (await res.json().catch(() => ({}))) as PdfResult & { pdfBase64?: string; error?: string; filename?: string; opened?: boolean };
    if (!res.ok || payload.ok === false) return { ok: false, error: payload.error || "Could not create PDF" };
    const filename = payload.filename || String(body.filename || "document.pdf");
    if (explicit && !payload.opened) {
      if (!payload.pdfBase64 || !(await deliverPdfToThisDevice(filename, payload.pdfBase64, print))) {
        return { ok: false, error: "The PDF was created but this device could not open it.", filename };
      }
    }
    return { ok: true, path: payload.path, filename, opened: Boolean(payload.opened), error: payload.error, whatsappPdfRef: payload.whatsappPdfRef };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not deliver PDF to this device." };
  }
}

/** Fix 319: a document printed together with further documents after it (for example an invoice and its delivery note). */
export type AlsoPrint = { kind: string; id: string; /** Fix 769: print this receipt as the normal receipt (with its discount lines) even when saved as simple. */ simple?: boolean };

function printFrameUrl(kind: string, id: string, title = "", simple?: boolean) {
  const t = title ? `&title=${encodeURIComponent(title)}` : "";
  const s = simple === false ? "&simple=0" : "";
  return `/print/${encodeURIComponent(kind || "invoice")}/${encodeURIComponent(id)}?save=1${t}${s}`;
}

/** One HTML file: the document's pages, then the pages of every `also` document. Any frame that fails = nothing (throws). */
export async function documentHtml(kind: string, id: string, title = "", also: AlsoPrint[] = []) {
  return withWait("Preparing the pages…", () => readDocumentPages(kind, id, title, also));
}

async function readDocumentPages(kind: string, id: string, title: string, also: AlsoPrint[]) {
  // Fix 946: the pages of every document are opened at the same time, not one after another. All are closed again, also when one fails.
  const urls = [printFrameUrl(kind, id, title), ...also.map((part) => printFrameUrl(part.kind, part.id, "", part.simple))];
  const opened = await Promise.allSettled(urls.map((url) => loadPrintFrame(url)));
  try {
    const pages = opened.map((frame) => { if (frame.status === "rejected") throw frame.reason; return frame.value; });
    const extra: ExtraPages[] = [];
    for (const page of pages.slice(1)) extra.push(await captureExtraPages(page.doc, window.location.origin));
    return await capturePrintHtml(pages[0].doc, window.location.origin, extra);
  } finally {
    for (const frame of opened) if (frame.status === "fulfilled") frame.value.close();
  }
}

export async function printAtOffice(opts: { kind: string; id: string; docNo: string; printer?: string; copies?: number; html?: string; also?: AlsoPrint[] }): Promise<{ ok: boolean; error?: string; printer?: string; pages?: number; copies?: number }> {
  try {
    let html = opts.html || "";
    if (!html) html = await documentHtml(opts.kind || "invoice", opts.id, "", opts.also || []);
    const sid = netSessionId();
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (sid) headers["x-sjmr-net-session"] = sid;
    try {
      const superSession = sessionStorage.getItem("sjmr.superadmin-session") || "";
      if (superSession) headers["x-sjmr-superadmin-session"] = superSession;
    } catch {
      /* no extra session */
    }
    const res = await withWait("Sending to the office printer…", () => fetch("/__desktop/print-office", {
      method: "POST",
      headers,
      body: JSON.stringify({ kind: opts.kind, docNo: opts.docNo, html, printer: opts.printer || "", copies: opts.copies }),
    }));
    const payload = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; printer?: string; pages?: number; copies?: number };
    if (!res.ok || payload.ok === false) return { ok: false, error: payload.error || "Could not print" };
    return { ok: true, printer: payload.printer, pages: payload.pages, copies: payload.copies };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not print" };
  }
}

/** Already-built HTML, including cheques. Callers pass any extra page fields. */
export async function saveDesktopPdfHtml(body: Record<string, unknown>, open?: boolean): Promise<PdfResult> {
  return postDesktopPdf(body, open !== false);
}

/**
 * Fix 946: a document form or a print preview was opened, so a PDF is likely soon: the main PC starts its PDF browser now, not after Save.
 * At most once a minute from one window.
 */
let warmedAt = 0;
export function warmPdfSoon() {
  if (Date.now() - warmedAt < 60_000) return;
  warmPdfServer(true);
}

/** The screens where a document is written or shown: /invoices/new, /receipts/<id> ... (not the lists). */
export const PDF_SOON_PATH = /^\/(invoices|quotations|proformas|receipts|credit-notes|debit-notes|delivery-notes|purchases|purchase-orders|vendor-payments)\/[^/]+/;

/** Fix 167: tells the main PC a PDF is coming so its PDF browser starts while this window captures the page. Never waits, never fails. */
function warmPdfServer(soon = false) {
  warmedAt = Date.now();
  void (async () => {
    try {
      const token = await hostPdfToken();
      const sid = netSessionId();
      const headers: Record<string, string> = {};
      if (token) headers["x-sjmr-host-token"] = token;
      if (sid) headers["x-sjmr-net-session"] = sid;
      await fetch(`/__desktop/pdf-warm${soon ? "?soon=1" : ""}`, { method: "POST", headers, body: "{}" });
    } catch {
      /* the PDF still works, only slower */
    }
  })();
}

export async function generateDocumentPdf(opts: {
  kind: string;
  id: string;
  docNo: string;
  partyName?: string;
  pdfRoot?: string;
  open?: boolean;
  print?: boolean;
  whatsappInvoice?: boolean;
  /** Fix 319: further documents put into the same PDF after this one. */
  also?: AlsoPrint[];
  /** Fix 319: text added to the file name (for example "+ DO-2026-102"). */
  nameSuffix?: string;
}): Promise<PdfResult> {
  try {
    const kind = opts.kind || "invoice";
    warmPdfServer();
    const started = Date.now();
    const filename = pdfFileName(kind, opts.nameSuffix ? `${opts.docNo} ${opts.nameSuffix}` : opts.docNo, opts.partyName);
    const asked = fetch("/sjmr-desktop.json")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    const html = await documentHtml(kind, opts.id, filename.replace(/\.pdf$/i, ""), opts.also || []);
    const desktop = await asked;
    if (!desktop?.installed) {
      return { ok: false, error: "PDF save is available on the Windows program on the main PC." };
    }
    return postDesktopPdf({
      filename,
      html,
      module: PDF_MODULES[kind] || "Invoice",
      pdfRoot: opts.pdfRoot || "",
      open: opts.open !== false,
      windowMs: Date.now() - started,
      ...(opts.whatsappInvoice ? { whatsappInvoice: true } : {}),
    }, opts.open !== false, Boolean(opts.print));
  } catch (err) {
    console.error("PDF generation failed", err);
    return { ok: false, error: err instanceof Error ? err.message : "Could not create PDF" };
  }
}

/** History and other report HTML. Uses the same desktop PDF renderer as invoices. Print stays separate. */
export async function saveReportPdf(opts: { filename: string; html: string; module?: string; print?: boolean }): Promise<PdfResult> {
  try {
    const desktop = await fetch("/sjmr-desktop.json")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (!desktop?.installed) {
      return { ok: false, error: "PDF save runs in the Windows program. Use Print here, or open this history on the main PC." };
    }
    warmPdfServer();
    const filename = String(opts.filename || "report.pdf").replace(/[<>:"/\\|?*]/g, "_");
    return postDesktopPdf({
      filename: filename.toLowerCase().endsWith(".pdf") ? filename : `${filename}.pdf`,
      html: opts.html,
      module: opts.module || "Report",
    }, true, Boolean(opts.print));
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not create PDF" };
  }
}

/** Fix 454: makes a report PDF on the main PC and returns its bytes (base64) without opening it here, for example to attach it in WhatsApp. */
export async function reportPdfData(opts: { filename: string; html: string; module?: string }): Promise<{ ok: boolean; filename?: string; data?: string; error?: string }> {
  try {
    const desktop = await fetch("/sjmr-desktop.json")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (!desktop?.installed) return { ok: false, error: "The statement PDF is made by the Windows program on the main PC." };
    warmPdfServer();
    const token = await hostPdfToken();
    const sid = netSessionId();
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) headers["x-sjmr-host-token"] = token;
    if (sid) headers["x-sjmr-net-session"] = sid;
    const raw = String(opts.filename || "report.pdf").replace(/[<>:"/\\|?*]/g, "_");
    const filename = raw.toLowerCase().endsWith(".pdf") ? raw : `${raw}.pdf`;
    const res = await withWait("Making the PDF…", () => fetch("/__desktop/save-pdf", {
      method: "POST",
      headers,
      body: JSON.stringify({ filename, html: opts.html, module: opts.module || "Report", open: false }),
    }));
    const payload = (await res.json().catch(() => ({}))) as { ok?: boolean; pdfBase64?: string; filename?: string; error?: string };
    if (!res.ok || payload.ok === false || !payload.pdfBase64) return { ok: false, error: payload.error || "Could not create the PDF" };
    return { ok: true, filename, data: payload.pdfBase64 };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not create the PDF" };
  }
}

/** Fix 456: the document's PDF (same pages as Save PDF, with any `also` documents) as base64, not opened here. */
export async function documentPdfData(opts: { kind: string; id: string; docNo: string; partyName?: string; also?: AlsoPrint[]; nameSuffix?: string }): Promise<{ ok: boolean; filename?: string; data?: string; error?: string }> {
  try {
    const kind = opts.kind || "invoice";
    warmPdfServer();
    const filename = pdfFileName(kind, opts.nameSuffix ? `${opts.docNo} ${opts.nameSuffix}` : opts.docNo, opts.partyName);
    const html = await documentHtml(kind, opts.id, filename.replace(/\.pdf$/i, ""), opts.also || []);
    return await reportPdfData({ filename, html, module: PDF_MODULES[kind] || "Invoice" });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not create the PDF" };
  }
}

/** @deprecated use generateDocumentPdf */
export async function saveAndOpenInvoicePdf(opts: {
  invoiceNo: string;
  customerName?: string;
  id: string;
  folder?: string;
  kind?: string;
  open?: boolean;
}): Promise<boolean> {
  const res = await generateDocumentPdf({
    kind: opts.kind || "invoice",
    id: opts.id,
    docNo: opts.invoiceNo,
    partyName: opts.customerName,
    pdfRoot: opts.folder,
    open: opts.open,
  });
  return res.ok;
}
