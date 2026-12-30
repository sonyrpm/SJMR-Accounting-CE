import type { CSSProperties } from "react";
import { parseDocLayouts, type VoucherLayoutKind } from "@/lib/doc-layouts";
import { DEFAULT_VOUCHER_COLUMNS, voucherColumnsForDesign, voucherExtraFieldOn, voucherFieldOn, type VoucherColumn, type VoucherDesign } from "@/lib/voucher-design";
import type { Setting } from "@/lib/types";
import { plainDiscount, whtTotal } from "@/lib/withholding";
import { asAccent, asLang, currencyMarkUrl, parsePrintOpts, type PrintDoc } from "@/lib/invoice-theme";
import { CurrencyMark } from "@/components/currency-mark";
import { currencyDisplay, symbolVisible, type MoneyRole } from "@/lib/currency-display";
import { invoiceDecimals, amountLocale } from "@/lib/amount-format";
import { money, moneyDecimals } from "@/lib/money";
import { paginatePrintItems, ptToMm } from "@/lib/print-paginate";
import { footerActive, footerLine, pageExtrasAttrs, pageExtrasBottomMm, pageExtrasFontFactor, pageExtrasSideMm, pageExtrasTopMm, parsePageExtras, type PageExtras } from "@/lib/page-extras";
import { spellNumber, spellNumberAr } from "@/lib/spell-number";
import { knownCurrency } from "@/lib/currency";
import { formatDate } from "@/lib/utils";
import { printTaxIdLabel } from "@/lib/general-print";
import { packFeatures } from "@/lib/tax/party-tax";
import { SIGN_DEFAULT_PT, STAMP_DEFAULT_PT, clampMarkPt, clampOffsetPt, clampOffsetYPt, marksAreCustom } from "@/lib/mark-size";

type VoucherRow = {
  description: string;
  lineWeight?: number;
  date: string;
  total: number | null;
  allocated: number | null;
  remainingBalance?: number;
  currentBalance?: number;
  note?: boolean;
};
/** Fix 677: the voucher sheet is A4 with 12 mm padding; side margins (page extras) make the table narrower. */
const VOUCHER_TABLE_MM = 210 - 24;
const VOUCHER_FONT_PT = 10;
const COLUMN_WIDTH: Record<VoucherColumn, number> = { document: 39, date: 17, total: 20, amount: 24, balance: 22 };
// Fix 772: the professional look puts a PAID / PART chip beside the invoice balance, so that column is wider
const COLUMN_WIDTH_PRO: Record<VoucherColumn, number> = { ...COLUMN_WIDTH, document: 38, balance: 30 };

/** Note rows (description, notes) print at 9 pt. */
const VOUCHER_NOTE_PT = 9;

/** Letters on one printed line of a box this many millimetres wide (about 0.55 em a letter, a little cell padding). */
function lettersPerLine(widthMm: number, fontFactor: number, pt = VOUCHER_FONT_PT) {
  const letterMm = (ptToMm(pt) * 0.55) / (fontFactor > 0 ? fontFactor : 1);
  return Math.max(12, Math.floor(Math.max(10, widthMm - 4) / letterMm));
}

function linesFor(text: string, perLine: number) {
  return Math.max(1, Math.ceil(text.length / perLine));
}

/** Fix 957: the settlement discount alone. doc.discount is everything settled without cash, also the tax kept back. */
const voucherDiscount = (doc: PrintDoc) => plainDiscount(doc.discount, whtTotal(doc.voucher?.withheld || []));

/** Fix 766: a receipt with a discount that was saved as a simple receipt prints Total settlement only. */
export function simpleVoucher(doc: PrintDoc) {
  return doc.voucher?.simple === true && voucherDiscount(doc) > 0;
}

function voucherRows(doc: PrintDoc, minimal: boolean, design: VoucherDesign | undefined, columns: VoucherColumn[] = DEFAULT_VOUCHER_COLUMNS, px?: PageExtras, pro = false): VoucherRow[] {
  const rows: VoucherRow[] = (minimal ? [] : doc.voucher?.allocations || []).map((a) => ({
    description: a.documentNo,
    date: a.date,
    total: a.total,
    allocated: a.allocated,
    remainingBalance: a.remainingBalance,
    currentBalance: a.currentBalance,
  }));
  const allocated = money(rows.reduce((s, a) => s + Number(a.allocated || 0), 0));
  const remainder = money(Math.max(0, doc.totalAmount + doc.discount - allocated));
  if (!minimal && (remainder > 0 || (!rows.length && !design?.hideZero)))
    rows.push({ description: "Against account", date: "", total: null, allocated: remainder });
  for (const text of [design?.fields?.description !== false && doc.voucher?.description, design?.fields?.notes !== false && doc.notes]) {
    if (!text) continue;
    // Small paragraphs paginate with the allocations rather than overflowing a fixed footer.
    for (const part of text.match(/[^\n]{1,180}(?:\s|$)|[^\n]{1,180}/g) || [])
      rows.push({ description: part.trim(), date: "", total: null, allocated: null, note: true });
  }
  // Fix 677: each row counts the lines it really prints. A note spans the whole table (about 90 letters a line); an invoice row
  // wraps only inside the document column. The generic count assumed a 60 mm column for every row, so a long narration took
  // several half-empty pages.
  const tableMm = VOUCHER_TABLE_MM - (px ? pageExtrasSideMm(px) : 0);
  const factor = px ? pageExtrasFontFactor(px) : 1;
  const widths = pro ? COLUMN_WIDTH_PRO : COLUMN_WIDTH;
  const total = columns.reduce((n, key) => n + widths[key], 0) || 1;
  const docMm = columns.includes("document") ? (tableMm * widths.document) / total : tableMm;
  const notePer = lettersPerLine(tableMm, factor, VOUCHER_NOTE_PT);
  const docPer = lettersPerLine(docMm, factor);
  // a 9 pt note line is about 0.9 of a 10 pt row line, so its weight is scaled (the page plan rows are 10 pt)
  const showBalance = columns.includes("balance");
  for (const row of rows) {
    const showsCurrentBalance = showBalance && row.remainingBalance == null && row.currentBalance != null;
    row.lineWeight = row.note
      ? Math.max(1, 0.9 * linesFor(row.description, notePer) + 0.1)
      : Math.max(linesFor(row.description, docPer), showsCurrentBalance ? 2 : 1);
  }
  return rows;
}

function voucherMarkPt(settings: Setting) {
  const stampPt = clampMarkPt(settings.stamp_size_pt, STAMP_DEFAULT_PT);
  const signPt = clampMarkPt(settings.signature_size_pt, SIGN_DEFAULT_PT);
  const stampY = clampOffsetYPt(settings.stamp_offset_y_pt);
  const signY = clampOffsetYPt(settings.signature_offset_y_pt);
  return { stampPt, signPt, stampY, signY };
}

/** Extra page room when the stamp or signature is taller than the normal voucher slot. */
function voucherMarkExtraMm(settings: Setting) {
  const { stampPt, signPt, stampY, signY } = voucherMarkPt(settings);
  const used = Math.max(stampPt + Math.max(0, stampY), signPt + Math.max(0, signY));
  const base = Math.max(STAMP_DEFAULT_PT, (25 * 72) / 25.4);
  return Math.max(0, ((used - base) * 25.4) / 72);
}

function voucherMarkStyle(heightPt: number, x: number, y: number, sign: boolean, custom: boolean, overStamp = true): CSSProperties {
  return {
    height: `${heightPt}pt`,
    width: "auto",
    maxHeight: "none",
    maxWidth: sign ? "42mm" : "48mm",
    objectFit: "contain",
    objectPosition: "center bottom",
    background: "transparent",
    alignSelf: "flex-end",
    // The invoice pulls the signature 8 mm over the stamp, so about half of it sits on the stamp.
    ...(sign ? { ...(overStamp ? { marginInlineStart: "-8mm" } : {}), marginBottom: custom ? 0 : "1mm" } : {}),
    ...(x || y ? { transform: `translate(${x}pt, ${-y}pt)` } : {}),
  };
}

function voucherDesign(settings: Setting, kind: VoucherLayoutKind) {
  const layouts = parseDocLayouts(settings.invoice_doc_layouts);
  const opted = layouts.vouchers?.[kind];
  const design = opted?.enabled ? opted : undefined;
  const columns = voucherColumnsForDesign(opted);
  const minimal = layouts.minimalVouchers?.[kind] === true;
  // Fix 772: the professional look is its own switch, so it works with or without the custom design
  // Fix 772: "Print Arabic" can be switched off per voucher; the voucher then prints English only whatever the company language is
  const lang = opted?.english === true ? "en" : asLang(settings.invoice_lang);
  // Fix 784: a payment voucher without its own signature picture uses the one uploaded for receipts
  const signatureUrl = opted?.signatureUrl || (kind === "payment" ? layouts.vouchers?.receipt?.signatureUrl : undefined);
  return { design, opted, signatureUrl, columns, minimal, hideTable: minimal || !columns.length, professional: opted?.professional === true, lang,
    taxIds: voucherExtraFieldOn(opted, "showTaxIds"), preparedBy: voucherExtraFieldOn(opted, "showPreparedBy"),
    preparedByStandalone: opted?.showPreparedBy === true, approved: opted?.approvedBy === true };
}

/** Fix 677: summary rows beyond the three the last-page reserve was measured with (allocated, against account, amount). */
function voucherExtraSummaryMm(settings: Setting, doc: PrintDoc, design: VoucherDesign | undefined, minimal: boolean, lang: string) {
  const opts = parsePrintOpts(settings.invoice_print_opts);
  const fields = design?.fields;
  // Fix 766: a simple receipt has no discount rows
  // Fix 957: each tax kept back is a row (its certificate may need a second line); they bring the Total settlement row with them
  const held = doc.voucher?.withheld || [];
  let rows = (voucherDiscount(doc) > 0 && !simpleVoucher(doc) ? 1 : 0) + held.reduce((n, w) => n + (w.cert ? 2 : 1), 0);
  if (rows > 0) rows += 1;
  if (!minimal && voucherFieldOn(fields, "partyBefore", opts)) rows += 1;
  if (!minimal && voucherFieldOn(fields, "partyBalance", opts)) rows += 1;
  const bothWords = lang === "both" && voucherFieldOn(fields, "words", opts);
  return rows * 7.5 + (bothWords ? 14 : 0);
}

export function planVoucherPages(settings: Setting, doc: PrintDoc, kind: VoucherLayoutKind = "receipt") {
  const opts = parsePrintOpts(settings.invoice_print_opts);
  const headerText = [
    settings.company_name,
    settings.address,
    settings.phone,
    settings.email,
    doc.customerName,
    doc.customerAddress,
    doc.customerPhone,
    doc.voucher?.account,
    doc.voucher?.bankName,
  ]
    .filter(Boolean)
    .join(" ");
  const { design, hideTable, columns, minimal, professional, lang, taxIds, preparedBy } = voucherDesign(settings, kind);
  const px = parsePageExtras(opts.pageExtras);
  const rows = voucherRows(doc, hideTable, design, columns, px, professional);
  const bottomMm = pageExtrasBottomMm(px);
  const pages = paginatePrintItems(rows, {
    itemFontPt: 10,
    totalsFontPt: 11,
    halfPage: false,
    boxed: false,
    showLogo: voucherFieldOn(design?.fields, "logo", opts),
    showBank: false,
    showTerms: false,
    repeatHeader: true,
    voucher: true,
    hideMoney: false,
    topMm: 4 + pageExtrasTopMm(px),
    expandTable: false,
    inlineExtra: true,
    minLastRows: 1,
    // Fix 677: measured in Chromium print (short, long, Arabic and bilingual headers): the generic header already counts the
    // first 24 mm, so the old extra 24 mm put every voucher page about 25 mm short
    metaExtraMm: Math.ceil(headerText.length / 65) * 5 + (professional ? 24 + (lang === "both" ? 14 : 0) : taxIds ? 5 : 0),
    calibMm: 8,
    footMm: {
      // Fix 677: 86 mm = the measured plain last-page foot (81.5 mm: words, three totals rows, signatures, page number) + 4.5 mm
      last: 86 + voucherMarkExtraMm(settings) + (design?.showFooter && design.footer ? 12 : 0) + voucherExtraSummaryMm(settings, doc, design, minimal, lang) + (professional || preparedBy ? 5 : 0) + bottomMm,
      cont: 10 + bottomMm,
    },
  });
  if (pages.reduce((n, p) => n + p.items.length, 0) !== rows.length)
    throw new Error(
      "This voucher exceeds the print page limit. Reduce the allocation range before exporting.",
    );
  return pages;
}

/** Receipt/payment stationery: saved allocation details, never invoice tax or payment terms. */
export function VoucherPrintSheet({
  kind,
  settings,
  doc,
}: {
  kind: "receipt" | "payment";
  settings: Setting;
  doc: PrintDoc;
}) {
  const receipt = kind === "receipt";
  const { design, opted, signatureUrl, columns, minimal, hideTable, professional: pro, lang, taxIds, preparedBy, preparedByStandalone, approved } = voucherDesign(settings, kind);
  const fields = design?.fields;
  const opts = parsePrintOpts(settings.invoice_print_opts);
  const on = (key: Parameters<typeof voucherFieldOn>[1]) => voucherFieldOn(fields, key, opts);
  // Fix 677: an Arabic voucher reads right to left; bilingual and English stay left to right
  const dir = lang === "ar" ? "rtl" : "ltr";
  const px = parsePageExtras(opts.pageExtras);
  const pxAttrs = pageExtrasAttrs(px);
  const footerPageNo = footerActive(px) && px.pageNo;
  const words = (n: number) => {
    const code = knownCurrency(currency);
    if (lang === "ar") return [spellNumberAr(n, code)];
    if (lang === "both") return [spellNumber(n, code), spellNumberAr(n, code)];
    return [spellNumber(n, code)];
  };
  const label = (en: string, ar: string) =>
    lang === "en" ? en : lang === "ar" ? ar : `${en} / ${ar}`;
  const currency = settings.currency || "";
  const mark = currencyMarkUrl(settings.currency_symbol, settings.currency);
  const display = currencyDisplay();
  // Fix 778: the currency name under the date is only printed when no currency mark appears next to the amounts (mark "none" or hidden).
  const captionOn = Boolean(currency) && (!mark || (!symbolVisible("detail", display) && !symbolVisible("total", display)));
  const decimals = invoiceDecimals(settings.invoice_decimals, moneyDecimals());
  const amount = (n: number) =>
    Number(n).toLocaleString(amountLocale(currency), {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  const moneyCell = (n: number, role: MoneyRole) => (
    <span className="inv-money" dir="ltr">
      {symbolVisible(role, display) ? <CurrencyMark mark={mark} imageClass="inv-dh" textClass="inv-dh-text" scale={display.scalePct / 100} /> : null}
      <span>{amount(n)}</span>
    </span>
  );
  const pages = planVoucherPages(settings, doc, kind);
  const marks = voucherMarkPt(settings);
  const stampX = clampOffsetPt(settings.stamp_offset_pt);
  const signX = clampOffsetPt(settings.signature_offset_pt);
  const slotMm = Math.max(25, (Math.max(marks.stampPt, marks.signPt) * 25.4) / 72);
  const marksCustom = marksAreCustom(marks.stampPt, marks.signPt);
  const allocated = money((doc.voucher?.allocations || []).reduce((s, a) => s + a.allocated, 0));
  const settlement = money(doc.totalAmount + doc.discount);
  const simple = receipt && simpleVoucher(doc);
  const withheld = doc.voucher?.withheld || [];
  const plain = voucherDiscount(doc);
  // Fix 783: these read the saved voucher design even while 'Enable custom design' is off.
  // Fix 769: stamp and signature each switch on / off in the voucher design; stamp only and signature only both work.
  const showStamp = Boolean(settings.show_stamp_on_pdf !== false && settings.stamp_url && opted?.showStamp !== false);
  const signSrc = (settings.signature_user_own ? settings.signature_url : signatureUrl || settings.signature_url) ?? undefined;
  const showSign = Boolean(signSrc && opted?.showSignature !== false);
  const markOn = receipt && simple && opted?.customerCopy === true;
  const onAccount = money(Math.max(0, settlement - allocated));
  const note = (en: string, ar: string) => <span className="voucher-label">{label(en, ar)}</span>;
  const detail = (en: string, ar: string, value: string) =>
    value ? (
      <div className="voucher-detail">
        {note(en, ar)}
        <span dir="auto">{value}</span>
      </div>
    ) : null;
  const approvedBox = (
    <div data-approved-by>
      <div className="voucher-sign-slot" />
      <div className="voucher-sign-label" dir="auto">{label("Approved by", "اعتمد من")}</div>
    </div>
  );
  const notAvailable = <span className="voucher-na">{label("n/a", "غير متوفر")}</span>;
  // Fix 772: professional look helpers
  const taxIdLabel = printTaxIdLabel(settings) ?? packFeatures(String(settings.tax_regime || "")).taxIdLabel;
  const taxIdLabelAr = taxIdLabel === "TRN" ? "الرقم الضريبي" : taxIdLabel;
  const partyTaxId = taxIds && doc.customerTrn ? `${label(taxIdLabel, taxIdLabelAr)} ${doc.customerTrn}` : "";
  const hideZeroRows = design?.hideZero === true || pro;
  const preparedText = (() => {
    const by = doc.voucher?.preparedBy;
    if (!by) return "";
    const at = doc.voucher?.preparedAt ? new Date(doc.voucher.preparedAt) : null;
    if (!at || Number.isNaN(at.getTime())) return by;
    const two = (n: number) => String(n).padStart(2, "0");
    const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
    return `${by} · ${formatDate(day)} ${two(at.getHours())}:${two(at.getMinutes())}`;
  })();
  const preparedLine = preparedBy && preparedText
    ? <div className="voucher-prepared" dir="auto">{label("Prepared by", "أعدّه")}: {preparedText}</div>
    : null;
  const detailPairs: [string, string, string][] = [
    fields?.method !== false ? ["Method", "طريقة الدفع", doc.voucher?.method || doc.terms || ""] : ["", "", ""],
    fields?.account !== false ? ["Cash / bank account", "حساب النقد / البنك", doc.voucher?.account || ""] : ["", "", ""],
    fields?.bank !== false ? ["Bank", "البنك", doc.voucher?.bankName || ""] : ["", "", ""],
    fields?.chequeNo !== false ? ["Cheque no.", "رقم الشيك", doc.voucher?.chequeNo || ""] : ["", "", ""],
    fields?.chequeDate !== false ? ["Cheque date", "تاريخ الشيك", doc.voucher?.chequeDate ? formatDate(doc.voucher.chequeDate) : ""] : ["", "", ""],
  ];
  const headers: Record<VoucherColumn, [string, string]> = {
    document: [receipt ? "Invoice No" : "Supplier Invoice No", receipt ? "رقم الفاتورة" : "رقم فاتورة المورد"],
    date: ["Invoice Date", "تاريخ الفاتورة"],
    total: ["Invoice Total", "إجمالي الفاتورة"],
    // Fix 771: a payment voucher pays money out, so its amount column is not "Received"
    amount: receipt ? ["Receipt Amount", "مبلغ الإيصال"] : ["Payment Amount", "مبلغ الدفع"],
    balance: ["Invoice Balance", "رصيد الفاتورة"],
  };
  const columnWidth = pro ? COLUMN_WIDTH_PRO : COLUMN_WIDTH;
  const totalColumnWidth = columns.reduce((n, key) => n + columnWidth[key], 0);
  const showNote = (row: VoucherRow) => row.description === "Against account" ? label("Against account", "على الحساب") : row.description;
  const cellValue = (col: VoucherColumn, row: VoucherRow) => {
    if (col === "document") return showNote(row);
    if (col === "date") return row.date ? formatDate(row.date) : "—";
    const number = col === "total" ? row.total : col === "balance" ? row.remainingBalance : row.allocated;
    if (col === "balance" && number == null) {
      if (row.currentBalance != null) return <>{moneyCell(row.currentBalance, "detail")}<span className="voucher-current-balance">{label("Current", "الحالي")}</span></>;
      if (row.date) return notAvailable;
    }
    if (pro && col === "balance" && row.remainingBalance != null) {
      const open = Number(row.remainingBalance) > 0.004;
      const chip = open ? (lang === "ar" ? "مدفوع جزئياً" : "PART PAID") : lang === "ar" ? "مدفوع" : "PAID";
      return <span className="voucher-bal">{moneyCell(row.remainingBalance, "detail")}<span className={`voucher-chip ${open ? "part" : "paid"}`}>{chip}</span></span>;
    }
    return number == null ? "—" : moneyCell(number, "detail");
  };
  const numberColumn = (col: VoucherColumn) => col === "total" || col === "amount" || col === "balance";
  return (
    <>
      <style>{`
      .invoice-a4.invoice-page.voucher-sheet{position:relative;box-sizing:border-box;width:210mm;min-height:297mm;height:auto;--inv-pad-inline:12mm;color:#152334;background:#fff;font:10pt/1.4 'Noto Sans',Arial,sans-serif;overflow:visible!important;--voucher-accent:#174264;}
      /* Fix 677: page extras margins and footer line; :not(.gst-sheet) outranks the invoice margin rule */
      .invoice-a4.invoice-page.voucher-sheet:not(.gst-sheet){padding:calc(12mm + var(--px-top, 0mm)) calc(12mm + var(--px-right, 0mm)) calc(12mm + var(--px-bottom, 0mm) + var(--px-footer, 0mm)) calc(12mm + var(--px-left, 0mm))!important;}
      .voucher-sheet *{box-sizing:border-box;}
      .voucher-sheet .voucher-head{display:flex;justify-content:space-between;gap:8mm;border-bottom:1px solid #b5b5b5;padding-bottom:5mm;margin-bottom:5mm;}
      .voucher-sheet .voucher-brand{display:flex;align-items:flex-start;gap:4mm;max-width:112mm;}
      .voucher-sheet .voucher-logo{width:22mm;height:23mm;object-fit:contain;}
      .voucher-sheet .voucher-company{font-size:15pt;font-weight:700;line-height:1.2;margin-bottom:2mm;overflow-wrap:anywhere;}
      .voucher-sheet .voucher-contact{font-size:9pt;white-space:pre-line;overflow-wrap:anywhere;}
      .voucher-sheet .voucher-heading{text-align:end;max-width:70mm;overflow-wrap:anywhere;}
      .voucher-sheet h1{font-size:17pt;font-weight:700;line-height:1.2;margin:0 0 2mm;color:var(--voucher-accent);}
      .voucher-sheet .voucher-caption{font-size:9pt;color:#526174;}
      .voucher-sheet .voucher-parties{display:grid;grid-template-columns:1.15fr 1fr;gap:7mm;margin-bottom:5mm;}
      .voucher-sheet .voucher-label{display:block;font-size:8pt;color:#526174;margin-bottom:1mm;}
      .voucher-sheet .voucher-party-name{font-size:12pt;font-weight:700;overflow-wrap:anywhere;}
      .voucher-sheet .voucher-detail{display:grid;grid-template-columns:38mm minmax(0,1fr);gap:2mm;padding:1mm 0;border-bottom:1px solid #e3e8ef;overflow-wrap:anywhere;}
      .voucher-sheet .voucher-detail .voucher-label{margin:0;align-self:center;}
      .voucher-sheet table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:10pt;}
      .voucher-sheet th{background:#f2f2f2;color:#222;text-align:start;font-size:8.5pt;vertical-align:top;padding:2.5mm 2mm;border-bottom:1px solid #b5b5b5;}
      .voucher-sheet td{padding:1.3mm 2mm;border-bottom:1px solid #dce3eb;vertical-align:top;overflow-wrap:anywhere;}
      .voucher-sheet .voucher-num{text-align:end;font-variant-numeric:tabular-nums;}
      .voucher-sheet .inv-money{display:inline-flex;align-items:center;justify-content:flex-end;gap:.35em;width:auto;white-space:nowrap;}
      .voucher-sheet .inv-dh{width:auto;height:calc(.9em * var(--mark-scale, 1));max-width:none;object-fit:contain;display:block;}
      .voucher-sheet .voucher-notes{border-bottom:1px solid #dce3eb;padding:2mm 0;overflow-wrap:anywhere;}
      .voucher-sheet .voucher-notes p{margin:0 0 1mm;}
      .voucher-sheet .voucher-note{font-size:9pt;color:#526174;white-space:pre-wrap;}
      .voucher-sheet .voucher-summary{display:grid;grid-template-columns:minmax(0,1fr) 78mm;gap:8mm;margin-top:6mm;break-inside:avoid;}
      .voucher-sheet .voucher-words{font-size:10pt;overflow-wrap:anywhere;}
      .voucher-sheet .voucher-sum-row{display:flex;justify-content:space-between;gap:4mm;padding:1.2mm 0;}
      .voucher-sheet .voucher-sum-row strong{white-space:nowrap;}
      .voucher-sheet .voucher-grand{font-size:12pt;border-top:1px solid #b5b5b5;margin-top:2mm;padding-top:2mm;}
      .voucher-sheet .voucher-customer-mark{position:absolute;top:7mm;inset-inline-end:10mm;border:1.4px solid #8d9dad;color:#526174;border-radius:1.5mm;padding:1mm 3mm;font-size:9pt;font-weight:700;letter-spacing:.06em;text-transform:uppercase;opacity:.9;pointer-events:none;z-index:2;}
      .voucher-sheet .voucher-signatures{display:grid;grid-template-columns:1fr 1fr;gap:14mm;margin-top:8mm;break-inside:avoid;}
      .voucher-sheet .voucher-sign-slot{height:25mm;display:flex;justify-content:center;align-items:flex-end;gap:6px;}
      .voucher-sheet .voucher-sign-slot img{max-height:24mm;max-width:40mm;object-fit:contain;}
      .voucher-sheet .voucher-sign-label{border-top:1px solid #8d9dad;padding-top:2mm;text-align:center;font-size:9pt;overflow-wrap:anywhere;}
      .voucher-sheet .voucher-page{margin-top:5mm;font-size:8pt;color:#637184;text-align:end;}
      .voucher-sheet .voucher-na{color:#637184;font-style:italic;}
      .voucher-sheet .voucher-current-balance{display:block;color:#526174;font-size:8pt;}
      .voucher-sheet.px-letterhead .voucher-brand{visibility:hidden!important;}
      .voucher-sheet.px-font-head :is(.voucher-company, h1, th){font-family:var(--px-font-head)!important;}
      .voucher-sheet .px-footer{left:calc(12mm + var(--px-left, 0mm));right:calc(12mm + var(--px-right, 0mm));}
      /* Fix 772: professional look (off by default) */
            .voucher-sheet .voucher-amountbox{display:flex;justify-content:space-between;align-items:center;gap:6mm;background:#f4f4f4;border:1px solid #dcdcdc;border-radius:2mm;padding:3.5mm 5mm;margin-bottom:4mm;}
      .voucher-sheet .voucher-amountbox-amt{text-align:end;}
      .voucher-sheet .voucher-big{font-size:20pt;font-weight:700;color:var(--voucher-accent);}
      .voucher-sheet .voucher-strip{display:flex;flex-wrap:wrap;gap:3mm 9mm;border-bottom:1px solid #e3e8ef;padding:0 0 4mm;margin-bottom:4mm;}
      .voucher-sheet .voucher-strip .voucher-label{margin-bottom:.5mm;text-transform:uppercase;letter-spacing:.04em;}
      .voucher-sheet .voucher-strip b{display:block;font-size:10.5pt;overflow-wrap:anywhere;}
      .voucher-sheet .voucher-big{display:flex;align-items:baseline;justify-content:flex-end;gap:2mm;}
      .voucher-sheet .voucher-big-cur{font-size:12pt;font-weight:600;}
      .voucher-sheet.voucher-pro .voucher-words{align-self:start;background:#f4f4f4;border-inline-start:1.2mm solid #b5b5b5;padding:2.5mm 4mm;}
      .voucher-sheet .voucher-bal{display:inline-flex;align-items:center;justify-content:flex-end;gap:2mm;white-space:nowrap;}
      .voucher-sheet .voucher-chip{display:inline-block;font-size:7pt;font-weight:700;border-radius:3mm;padding:.3mm 2mm;white-space:nowrap;}
      .voucher-sheet .voucher-chip.paid{background:#dff3e4;color:#17692e;}
      .voucher-sheet .voucher-chip.part{background:#fdf0d5;color:#8a5a00;}
      .voucher-sheet .voucher-prepared{font-size:8pt;color:#526174;margin-top:1mm;text-align:center;overflow-wrap:anywhere;}
      .voucher-sheet .voucher-pro-foot{position:absolute;left:calc(12mm + var(--px-left, 0mm));right:calc(12mm + var(--px-right, 0mm));bottom:calc(5mm + var(--px-bottom, 0mm) + var(--px-footer, 0mm));display:flex;justify-content:space-between;gap:6mm;border-top:1px solid #e3e8ef;padding-top:1.5mm;font-size:8pt;color:#637184;}
      .voucher-sheet th .voucher-th-en{display:block;font-weight:700;line-height:1.25;}
      .voucher-sheet th .voucher-th-ar{display:block;font-size:8pt;font-weight:600;line-height:1.3;text-align:end;unicode-bidi:isolate;}
      .voucher-sheet th.voucher-num .voucher-th-ar{text-align:start;}
      /* Fix 777: one calm look: no bar at the top of the page, every shade is light grey, headings keep the English name on one line with the Arabic name under it */
      .voucher-sheet th .voucher-th-en,.voucher-sheet th .voucher-th-ar{white-space:nowrap;}
      .voucher-sheet th .voucher-th-en{font-size:8pt;}
      .voucher-sheet th .voucher-th-ar{font-size:7.5pt;}
      @media print{.invoice-a4.invoice-page.voucher-sheet{height:auto!important;min-height:297mm!important;break-after:page;page-break-after:always;}.invoice-a4.invoice-page.voucher-sheet:last-child{break-after:auto;page-break-after:auto;}.voucher-sheet thead{display:table-header-group;}.voucher-sheet tr{break-inside:avoid;}}
    `}</style>
      {pages.map((page, index) => (
        <article
          className={`invoice-a4 invoice-page voucher-sheet${pro ? " voucher-pro" : ""}${pxAttrs.className}`}
          dir={dir}
          lang={lang === "ar" ? "ar" : undefined}
          data-print-ready={doc.no ? "1" : "0"}
          data-page={`${index + 1}-${pages.length}`}
          data-page-count={pages.length}
          key={index}
          style={{ ...pxAttrs.style, "--voucher-accent": asAccent(settings.invoice_accent) } as CSSProperties}
        >
          {markOn ? (
            <div className="voucher-customer-mark" data-customer-copy dir="auto">
              {opted?.customerCopyText || label("Customer copy", "نسخة العميل")}
            </div>
          ) : null}
          <header className="voucher-head">
            <div className="voucher-brand">
              {on("logo") && settings.logo_url ? (
                <img className="voucher-logo" src={settings.logo_url} alt="" />
              ) : null}
              <div>
                {on("companyName") ? (
                  <div className="voucher-company">{settings.company_name}</div>
                ) : null}
                {on("companyAddress") && settings.address ? (
                  <div className="voucher-contact">{settings.address}</div>
                ) : null}
                {on("companyPhone") && settings.phone ? (
                  <div className="voucher-contact">{settings.phone}</div>
                ) : null}
                {on("companyEmail") && settings.email ? (
                  <div className="voucher-contact">{settings.email}</div>
                ) : null}
                {taxIds && settings.vat_trn ? (
                  <div className="voucher-contact">{label(taxIdLabel, taxIdLabelAr)}: <span dir="ltr">{settings.vat_trn}</span></div>
                ) : null}
              </div>
            </div>
            <div className="voucher-heading">
              {/* Fix 772: the longer bilingual title stays on one line */}
              <h1 style={lang === "both" ? { fontSize: "14pt", whiteSpace: "nowrap" } : undefined}>{receipt ? label("RECEIPT VOUCHER", "سند قبض") : label("PAYMENT VOUCHER", "سند صرف")}</h1>
              <div>
                <strong>{doc.no}</strong>
              </div>
              <div>{formatDate(doc.date)}</div>
              {captionOn ? <div className="voucher-caption">{currency}</div> : null}
            </div>
          </header>
          {pro ? (
            <>
              <section className="voucher-amountbox">
                <div>
                  {note(receipt ? "Received from" : "Paid to", receipt ? "استلمنا من" : "دفعنا إلى")}
                  <div className="voucher-party-name" dir="auto">{doc.customerName}</div>
                  {(fields?.partyCode !== false && doc.customerCode) || partyTaxId ? (
                    <div className="voucher-caption" dir="auto">
                      {[fields?.partyCode !== false ? doc.customerCode : "", partyTaxId].filter(Boolean).join(" · ")}
                    </div>
                  ) : null}
                  {fields?.partyAddress !== false && doc.customerAddress ? <div className="voucher-contact" dir="auto">{doc.customerAddress}</div> : null}
                  {fields?.partyPhone !== false && doc.customerPhone ? <div className="voucher-contact">{doc.customerPhone}</div> : null}
                </div>
                <div className="voucher-amountbox-amt">
                  {note(simple ? "Total settlement" : receipt ? "Amount received" : "Amount paid", simple ? "إجمالي التسوية" : receipt ? "المبلغ المستلم" : "المبلغ المدفوع")}
                  <div className="voucher-big">{symbolVisible("total", display) ? null : <span className="voucher-big-cur">{currency}</span>}{moneyCell(simple ? settlement : doc.totalAmount, "total")}</div>
                </div>
              </section>
              {detailPairs.some(([, , value]) => value) ? (
                <section className="voucher-strip">
                  {detailPairs.filter(([, , value]) => value).map(([en, ar, value]) => (
                    <div key={en}>{note(en, ar)}<b dir="auto">{value}</b></div>
                  ))}
                </section>
              ) : null}
            </>
          ) : (
  <section className="voucher-parties">
              <div>
                {note(receipt ? "Received from" : "Paid to", receipt ? "استلمنا من" : "دفعنا إلى")}
                <div className="voucher-party-name" dir="auto">
                  {doc.customerName}
                </div>
                {fields?.partyCode !== false && doc.customerCode ? <div className="voucher-caption">{doc.customerCode}</div> : null}
                {partyTaxId ? <div className="voucher-caption" dir="auto">{partyTaxId}</div> : null}
                {fields?.partyAddress !== false && doc.customerAddress ? (
                  <div className="voucher-contact" dir="auto">
                    {doc.customerAddress}
                  </div>
                ) : null}
                {fields?.partyPhone !== false && doc.customerPhone ? (
                  <div className="voucher-contact">{doc.customerPhone}</div>
                ) : null}
              </div>
              <div>
                {fields?.method !== false && detail("Method", "طريقة الدفع", doc.voucher?.method || doc.terms || "")}
                {fields?.account !== false && detail("Cash / bank account", "حساب النقد / البنك", doc.voucher?.account || "")}
                {fields?.bank !== false && detail("Bank", "البنك", doc.voucher?.bankName || "")}
                {fields?.chequeNo !== false && detail("Cheque no.", "رقم الشيك", doc.voucher?.chequeNo || "")}
                {fields?.chequeDate !== false && detail(
                  "Cheque date",
                  "تاريخ الشيك",
                  doc.voucher?.chequeDate ? formatDate(doc.voucher.chequeDate) : "",
                )}
              </div>
            </section>
          )}
          {hideTable ? (
            page.items.length > 0 && <section className="voucher-notes" aria-label={label("Description", "البيان")}>
              {page.items.map((row, i) => <p className="voucher-note" dir="auto" key={i}>{row.description}</p>)}
            </section>
          ) : <table>
            <colgroup>
              {columns.map((col) => <col key={col} style={{ width: `${100 * columnWidth[col] / totalColumnWidth}%` }} />)}
            </colgroup>
            <thead>
              <tr>
                {columns.map((col) => {
                  const en = design?.labels?.[col]?.en || headers[col][0];
                  const ar = design?.labels?.[col]?.ar || headers[col][1];
                  // Fix 774: with both languages the English name sits on the first line and the Arabic name under it, each cell aligned like its column
                  return (
                    <th key={col} className={numberColumn(col) ? "voucher-num" : undefined}>
                      {lang === "both" ? (<><span className="voucher-th-en">{en}</span><span className="voucher-th-ar" dir="rtl">{ar}</span></>) : label(en, ar)}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {page.items.map((row, i) => row.note ? (
                <tr key={i}><td colSpan={columns.length} className="voucher-note" dir="auto">{row.description}</td></tr>
              ) : (
                <tr key={i}>
                  {columns.map((col) => <td key={col} className={numberColumn(col) ? "voucher-num" : undefined}>{cellValue(col, row)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>}
          {page.isLast ? (
            <>
              <section className="voucher-summary">
                <div className="voucher-words">
                  {on("words") ? (
                    <>
                      {note("Amount in words", "المبلغ كتابة")}
                      {words(simple ? settlement : doc.totalAmount).map((text, i) => <div key={i} dir={i === 1 || lang === "ar" ? "rtl" : "ltr"}>{text}</div>)}
                    </>
                  ) : null}
                  {!minimal && plain > 0 && !simple ? (
                    <p className="voucher-caption">
                      {label(
                        "Includes settlement discount.",
                        "يشمل خصم التسوية.",
                      )}
                    </p>
                  ) : null}
                </div>
                <div>
                  {(plain > 0 && !simple) || withheld.length ? (
                    <>
                      {plain > 0 && !simple ? <div className="voucher-sum-row">
                        <span>{label("Settlement discount", "خصم التسوية")}</span>
                        <strong>{moneyCell(plain, "total")}</strong>
                      </div> : null}
                      {withheld.map((w) => (
                        <div className="voucher-sum-row" key={w.name} data-voucher-withheld="">
                          <span>{label(`${w.name} kept back`, `${w.name} (محتجزة)`)}{w.cert ? <span className="voucher-caption" style={{ display: "block" }}>{label("Certificate", "شهادة")} {w.cert}</span> : null}</span>
                          <strong>{moneyCell(w.amount, "total")}</strong>
                        </div>
                      ))}
                      {simple ? null : <div className="voucher-sum-row">
                        <span>{label("Total settlement", "إجمالي التسوية")}</span>
                        <strong>{moneyCell(settlement, "total")}</strong>
                      </div>}
                    </>
                  ) : null}
                  {!minimal && fields?.allocated !== false && (!hideZeroRows || allocated !== 0) && (
                    <div className="voucher-sum-row">
                      <span>{label("Against invoices", "على الفواتير")}</span>
                      <strong>{moneyCell(allocated, "total")}</strong>
                    </div>
                  )}
                  {!minimal && fields?.onAccount !== false && (!hideZeroRows || onAccount !== 0) && (
                    <div className="voucher-sum-row">
                      <span>{label("Against account", "على الحساب")}</span>
                      <strong>{moneyCell(onAccount, "total")}</strong>
                    </div>
                  )}
                  {!minimal && on("partyBefore") && !(pro && doc.voucher?.partyBefore == null) && (
                    <div className="voucher-sum-row">
                      <span>{label(receipt ? "Customer balance before posting" : "Supplier balance before posting", receipt ? "رصيد العميل قبل الترحيل" : "رصيد المورد قبل الترحيل")}</span>
                      <strong>{doc.voucher?.partyBefore != null ? moneyCell(doc.voucher.partyBefore, "total") : notAvailable}</strong>
                    </div>
                  )}
                  {!minimal && on("partyBalance") && !(pro && doc.voucher?.partyBalance == null) && (
                    <div className="voucher-sum-row">
                      <span>{label(receipt ? "Customer balance after posting" : "Supplier balance after posting", receipt ? "رصيد العميل بعد الترحيل" : "رصيد المورد بعد الترحيل")}</span>
                      <strong>{doc.voucher?.partyBalance != null ? moneyCell(doc.voucher.partyBalance, "total") : notAvailable}</strong>
                    </div>
                  )}
                  <div className="voucher-sum-row voucher-grand">
                    <span>
                      {simple
                        ? label("Total settlement", "إجمالي التسوية")
                        : label(
                          receipt ? "Amount received" : "Amount paid",
                          receipt ? "المبلغ المستلم" : "المبلغ المدفوع",
                        )}
                    </span>
                    <strong>{moneyCell(simple ? settlement : doc.totalAmount, "total")}</strong>
                  </div>
                </div>
              </section>
              {!pro && design?.showFooter && design.footer && <p className="voucher-note">{design.footer}</p>}
              {/* Fix 773: a receipt has no customer signature; its "Approved by" box takes that place (left). A payment voucher keeps
                  "Received by" and puts "Approved by" in the middle. */}
              <section className="voucher-signatures" style={approved && !receipt ? { gridTemplateColumns: "1fr 1fr 1fr", gap: "8mm" } : undefined}>
                {receipt ? (
                  approved ? approvedBox : <div />
                ) : opts.signCustomer ? (
                  <div>
                    <div className="voucher-sign-slot" />
                    <div className="voucher-sign-label">{label("Received by", "المستلم")}</div>
                  </div>
                ) : (
                  <div />
                )}
                {approved && !receipt ? approvedBox : null}
                {opts.signCompany ? (
                  <div>
                    <div className="voucher-sign-slot" style={{ height: `${slotMm}mm`, minHeight: `${slotMm}mm` }}>
                      {showStamp ? (
                        <img src={settings.stamp_url ?? undefined} alt="" style={voucherMarkStyle(marks.stampPt, stampX, marks.stampY, false, marksCustom)} />
                      ) : null}
                      {showSign ? <img src={signSrc} alt="" style={voucherMarkStyle(marks.signPt, signX, marks.signY, true, marksCustom, showStamp)} /> : null}
                    </div>
                    <div className="voucher-sign-label">
                      {opts.signText || label("Authorized signature", "التوقيع المعتمد")}
                    </div>
                    {preparedLine}
                  </div>
                ) : null}
              </section>
              {!opts.signCompany && preparedByStandalone ? preparedLine : null}
            </>
          ) : (
            <p className="voucher-caption">
              {label("Continued on next page", "يتبع في الصفحة التالية")}
            </p>
          )}
          {pro ? (
            <div className="voucher-pro-foot">
              <span dir="auto">
                {design?.showFooter && design.footer
                  ? design.footer
                  : receipt
                    ? label("Thank you for your payment. This is a computer generated receipt.", "شكراً لكم على الدفع. هذا إيصال صادر من الحاسوب.")
                    : label("This is a computer generated payment voucher.", "هذا سند صرف صادر من الحاسوب.")}
              </span>
              {footerPageNo ? null : <span>{label("Page", "صفحة")} {index + 1} / {pages.length}</span>}
            </div>
          ) : footerPageNo ? null : (
            <div className="voucher-page">
              {label("Page", "صفحة")} {index + 1} / {pages.length}
            </div>
          )}
          {footerLine(px, index + 1, pages.length) ? <div className="px-footer" dir="ltr">{footerLine(px, index + 1, pages.length)}</div> : null}
        </article>
      ))}
    </>
  );
}
