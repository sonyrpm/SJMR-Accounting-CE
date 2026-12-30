/**
 * Fix 742: the common report platform. One HTML builder for every report that is not a financial statement (P&L, Balance
 * Sheet, Trial Balance and the General Tax report keep their own layout, and documents keep Invoice Design).
 * The same HTML is used for the preview, print, PDF and the WhatsApp copy, so they always match.
 * The look comes from the company's report design (`report-design.ts`).
 */
import { formatAmount } from "@/lib/amount-format";
import { formatCurrency } from "@/lib/utils";
import { currencyDisplay, type MoneyRole } from "@/lib/currency-display";
import { moneyDecimals } from "@/lib/money";
import { taxIdLabel } from "@/lib/tax-id-label";
import {
  activeReportDesign,
  designDate,
  designNumber,
  expandFooter,
  fontStack,
  reportUser,
  type ColAlign,
  type ColFmt,
  type ReportDesign,
} from "@/lib/report-design";

export type StatementCompany = {
  company_name?: string;
  address?: string;
  phone?: string;
  email?: string;
  vat_trn?: string;
  logo_url?: string | null;
  currency?: string;
};

export type ReportColumn = {
  key: string;
  label: string;
  numeric?: boolean;
  /** width in percent of the table (Fix 742); empty = automatic */
  width?: number;
  align?: Exclude<ColAlign, "auto">;
  fmt?: ColFmt;
};

/**
 * A row is a record of cell values. Special keys: `moneyRole` ("total" draws the mark of a total), `rowKind`
 * ("section" = a heading row, "subtotal" = bold with a line above, "muted" = grey, "open" = opening / brought-forward row).
 */
export type ReportRow = Record<string, string | number | null | undefined>;

export type ReportSection = {
  title: string;
  note?: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  totals?: ReportRow | null;
};

export type ReportTile = { label: string; value: string | number; /** a number shown as money with the company's mark */ money?: boolean; tone?: "pos" | "neg" };

export type ReportDocument = {
  title: string;
  basis: string;
  landscape?: boolean;
  from?: string;
  to?: string;
  /** period text shown under the title; made from from / to when empty */
  period?: string;
  currency?: string;
  filters?: string;
  company: StatementCompany;
  identity?: Array<{ label: string; value: string }>;
  columns: ReportColumn[];
  rows: ReportRow[];
  totals?: ReportRow | null;
  notes?: string[];
  sections?: ReportSection[];
  /** Fix 752: tables drawn above the main table (the sub-account summary of a ledger) */
  beforeSections?: ReportSection[];
  generatedAt?: string;
  /** key of the report in Settings > Report design (names the report in the footer too) */
  reportKey?: string;
  /** key figures above the table */
  tiles?: ReportTile[];
  /** one small tag per filter (customer, status, sort ...) */
  chips?: string[];
  /** the signed-in user, printed as "Printed by" (the window's own user when empty) */
  printedBy?: string;
  /** Fix 746: a report that is not one table (Business Health, Year-End, a build sheet) gives its own escaped HTML body; no main table is drawn */
  bodyHtml?: string;
};

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&" + "amp;")
    .replace(/</g, "&" + "lt;")
    .replace(/>/g, "&" + "gt;")
    .replace(/"/g, "&" + "quot;");
}

export function safeLogoUrl(url: string | null | undefined): string {
  const value = String(url || "").trim();
  if (!value || /[\s"'<>]/.test(value)) return "";
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  if (/^https?:\/\//i.test(value)) return value;
  if (/^data:image\/(png|jpeg|jpg|gif|webp);base64,/i.test(value)) return value;
  return "";
}

/** An amount with the company's currency mark in front (the old rule; the design's number style is applied by `designMoney`). */
export function printedMoney(value: number, currency: string, role: MoneyRole): string {
  const code = currency || "AED";
  const amount = formatAmount(value, code);
  const shown = formatCurrency(value, code, role);
  if (shown === amount) return escapeHtml(amount);
  const sign = shown.slice(0, shown.length - amount.length).trim();
  if (!sign) return escapeHtml(shown);
  const size = (0.9 * currencyDisplay().scalePct / 100).toFixed(3);
  return `<span class="sjmr-mark" style="font-size:${size}em;line-height:1;font-weight:400">${escapeHtml(sign)}</span> ${escapeHtml(amount)}`;
}

/** An amount as the design writes it: number style, decimals, zero, negatives and the mark rule. */
export function designMoney(value: number, currency: string, role: MoneyRole, design: ReportDesign): string {
  const code = currency || "AED";
  const amount = designNumber(value, { decimals: moneyDecimals(), currency: code, design });
  if (amount === "" || amount === "–") return escapeHtml(amount);
  const policy = design.numbers.mark;
  const show = policy === "company" || policy === "all" || (policy === "totals" && role === "total");
  if (!show) return escapeHtml(amount);
  const effective: MoneyRole = policy === "all" ? "total" : role;
  const base = formatAmount(Math.abs(value), code);
  const shown = formatCurrency(Math.abs(value), code, effective);
  const sign = shown.length > base.length && shown.endsWith(base) ? shown.slice(0, shown.length - base.length).trim() : "";
  if (!sign) return escapeHtml(amount);
  const size = (0.9 * currencyDisplay().scalePct / 100).toFixed(3);
  return `<span class="sjmr-mark" style="font-size:${size}em;line-height:1;font-weight:400">${escapeHtml(sign)}</span> ${escapeHtml(amount)}`;
}

export const FONT_FACE = `
@font-face { font-family: dirham; src: url("/fonts/dirham.ttf") format("truetype"); font-weight: 400; font-style: normal; unicode-range: U+20C3; }
@font-face { font-family: "Noto Sans"; src: url("/fonts/NotoSans-Regular.ttf") format("truetype"); font-weight: 400; font-style: normal; }
@font-face { font-family: "Noto Sans"; src: url("/fonts/NotoSans-Bold.ttf") format("truetype"); font-weight: 700; font-style: normal; }
@font-face { font-family: "Noto Naskh Arabic"; src: url("/fonts/NotoNaskhArabic-Regular.ttf") format("truetype"); font-weight: 400; font-style: normal; }
`;

const PAPER_MM = { A4: { w: 210, h: 297 }, Letter: { w: 216, h: 279 } } as const;

/** A text as a CSS string (the footer text goes into `content`). */
function cssString(text: string): string {
  // < > & are written as CSS escapes, so a company name can never close the style element or start markup
  return `"${String(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]+/g, " ").replace(/[<>&]/g, (ch) => `\\${ch.charCodeAt(0).toString(16)} `)}"`;
}

export function reportIsLandscape(doc: Pick<ReportDocument, "landscape" | "columns">, design: ReportDesign): boolean {
  if (design.page.orientation === "landscape") return true;
  if (design.page.orientation === "portrait") return false;
  return Boolean(doc.landscape) || doc.columns.length > 8;
}

const DENSITY_PAD = { compact: "2.5px 7px", normal: "4px 8px", roomy: "6.5px 9px" } as const;

/** The rules of the report itself (also put inside the on-screen copy). */
export function platformBodyCss(design: ReportDesign): string {
  const ac = design.look.accent;
  const pad = DENSITY_PAD[design.look.density];
  const stripe = design.look.rows === "striped" ? `.sjmr-rp tbody tr:nth-child(even) td { background: color-mix(in srgb, var(--ac) 5%, #fff); }` : "";
  const lined = design.look.rows === "lined" ? `.sjmr-rp td { border-bottom: 0.5pt solid #c9d0d8; }` : "";
  const plain = design.look.rows === "plain" ? `.sjmr-rp td { border-bottom: 0; }` : "";
  return `.sjmr-rp, .sjmr-rp * { box-sizing: border-box; }
.sjmr-rp { --ac: ${ac}; max-width: 100%; color: #1c2430; font: ${design.look.sizePt}pt/1.4 dirham, ${fontStack(design.look.font)}; -webkit-print-color-adjust: exact; print-color-adjust: exact; text-transform: none; letter-spacing: 0; }
.sjmr-rp .rp-bar { height: 5px; background: var(--ac); margin: 0 0 9px; border-radius: 1px; }
.sjmr-rp .rp-head { display: flex; justify-content: space-between; gap: 16px; align-items: flex-start; margin: 0 0 8px; }
.sjmr-rp .co { display: flex; gap: 11px; align-items: flex-start; }
.sjmr-rp .co img { width: 50px; height: 50px; object-fit: contain; }
.sjmr-rp .co-name { margin: 0 0 1px; font-size: 13pt; font-weight: 700; color: #0c1f2e; }
.sjmr-rp .co-line { margin: 0; color: #4d5966; font-size: 8.5pt; }
.sjmr-rp .printed { text-align: right; color: #5c6b75; font-size: 8pt; line-height: 1.5; white-space: nowrap; }
.sjmr-rp .printed b { color: #1c2430; font-weight: 600; }
.sjmr-rp h1 { margin: 6px 0 2px; font-size: 16pt; font-weight: 700; letter-spacing: 0; text-transform: none; color: #0c1f2e; }
.sjmr-rp .sub { margin: 0 0 6px; color: #4d5966; font-size: 9pt; }
.sjmr-rp .chips { display: flex; flex-wrap: wrap; gap: 5px; margin: 0 0 8px; }
.sjmr-rp .chip { background: color-mix(in srgb, var(--ac) 10%, #fff); color: #0c1f2e; border: 0.5pt solid color-mix(in srgb, var(--ac) 35%, #fff); border-radius: 9px; padding: 1px 8px; font-size: 8pt; }
.sjmr-rp .tiles { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 0 0 10px; }
.sjmr-rp .tile { border: 0.5pt solid #d5dbe3; border-top: 2.5pt solid var(--ac); border-radius: 3px; padding: 5px 9px; break-inside: avoid; }
.sjmr-rp .tile .l { color: #5c6b75; font-size: 7.5pt; text-transform: uppercase; letter-spacing: 0.04em; }
.sjmr-rp .tile .v { font-size: 12pt; font-weight: 700; font-variant-numeric: tabular-nums; color: #0c1f2e; }
.sjmr-rp .tile.neg .v { color: #b3261e; }
.sjmr-rp .tile.pos .v { color: #1b6e3d; }
.sjmr-rp .who { display: grid; grid-template-columns: 1fr 1fr; gap: 3px 18px; margin: 0 0 10px; padding: 7px 10px; border: 0.5pt solid #d5dbe3; background: color-mix(in srgb, var(--ac) 3%, #fff); border-radius: 3px; font-size: 9pt; }
.sjmr-rp .who span { color: #5c6b75; }
.sjmr-rp .who b { font-weight: 650; }
.sjmr-rp .note { margin: 0 0 7px; color: #4d5966; font-size: 8.5pt; }
.sjmr-rp h2 { margin: 12px 0 5px; font-size: 10.5pt; font-weight: 700; color: var(--ac); }
.sjmr-rp table { width: 100%; border-collapse: collapse; margin: 0 0 12px; }
.sjmr-rp th { text-align: left; font-size: 8.3pt; font-weight: 650; color: #fff; background: var(--ac); padding: ${pad}; }
.sjmr-rp td { padding: ${pad}; border-bottom: 0.4pt solid #e3e8ee; vertical-align: top; font-weight: 400; }
.sjmr-rp th.num, .sjmr-rp td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.sjmr-rp th.ctr, .sjmr-rp td.ctr { text-align: center; }
.sjmr-rp .sjmr-mark { display: inline-block; vertical-align: baseline; }
.sjmr-rp tr.open td, .sjmr-rp tr.muted td { color: #4d5966; font-style: italic; }
.sjmr-rp tr.section td { background: color-mix(in srgb, var(--ac) 12%, #fff); font-weight: 700; color: #0c1f2e; }
.sjmr-rp tr.subtotal td { font-weight: 700; border-top: 0.6pt solid #8b97a3; }
.sjmr-rp tfoot td { border-bottom: 0; border-top: 0.6pt solid #0c1f2e; font-weight: 700; padding-top: 6px; background: color-mix(in srgb, var(--ac) 7%, #fff); box-shadow: inset 0 -2px 0 -1px #0c1f2e; }
.sjmr-rp tfoot tr:last-child td { border-bottom: 2.25pt double #0c1f2e; }
.sjmr-rp .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 0 0 10px; }
.sjmr-rp .kpi { border: 0.5pt solid #d5dbe3; border-top: 2.5pt solid var(--ac); border-radius: 3px; padding: 5px 9px; break-inside: avoid; }
.sjmr-rp .kpi .l { color: #5c6b75; font-size: 7.5pt; text-transform: uppercase; letter-spacing: 0.04em; }
.sjmr-rp .kpi .v { font-size: 11pt; font-weight: 700; font-variant-numeric: tabular-nums; color: #0c1f2e; }
.sjmr-rp .box-row { display: flex; justify-content: space-between; gap: 12px; padding: 5px 0; border-bottom: 0.4pt solid #e3e8ee; break-inside: avoid; }
.sjmr-rp .box-row.total { font-weight: 700; border-top: 0.6pt solid #0c1f2e; margin-top: 4px; }
.sjmr-rp .muted { color: #5c6b75; }
.sjmr-rp tr.totals td { font-weight: 700; border-top: 0.6pt solid #0c1f2e; }
.sjmr-rp ul { margin: 0 0 8px; padding-left: 18px; }
.sjmr-rp .foot { margin-top: 8px; color: #6b7784; font-size: 7.5pt; }
${stripe}${lined}${plain}
.sjmr-rp thead { display: table-header-group; }
.sjmr-rp tr, .sjmr-rp td, .sjmr-rp th { break-inside: avoid; page-break-inside: avoid; }
`;
}

/** The page rules and fonts of the whole page (print, PDF, preview). */
export function platformCss(doc: Pick<ReportDocument, "landscape" | "columns">, design: ReportDesign, footerLeft: string): string {
  const landscape = reportIsLandscape(doc, design);
  const p = design.page;
  const size = `${p.paper} ${landscape ? "landscape" : "portrait"}`;
  const pageNo = design.footer.pages === "none" ? "" : design.footer.pages === "x" ? `"Page " counter(page)` : `"Page " counter(page) " of " counter(pages)`;
  const boxFont = `font: 7.5pt ${fontStack(design.look.font)}; color: #6b7784;`;
  const left = footerLeft ? `@bottom-left { content: ${cssString(footerLeft)}; ${boxFont} }` : "";
  const right = pageNo ? `@bottom-right { content: ${pageNo}; ${boxFont} }` : "";
  return `${FONT_FACE}
@page { size: ${size}; margin: ${p.marginTopMm}mm ${p.marginSideMm}mm ${p.marginBottomMm}mm; }
${left || right ? `@page { ${left} ${right} }` : ""}
html, body { margin: 0; padding: 0; background: #fff; }
${platformBodyCss(design)}`;
}

function companyHtml(company: StatementCompany, design: ReportDesign): string {
  if (!design.header.company && !design.header.logo) return "";
  const logo = design.header.logo ? safeLogoUrl(company.logo_url) : "";
  const lines = design.header.company
    ? [company.address, company.phone, company.email, design.header.taxId && company.vat_trn ? `${taxIdLabel()} ${company.vat_trn}` : ""].map((line) => String(line || "").trim()).filter(Boolean)
    : [];
  const name = design.header.company ? `<p class="co-name">${escapeHtml(company.company_name || "")}</p>` : "";
  return `<div class="co">${logo ? `<img src="${escapeHtml(logo)}" alt="" />` : ""}<div>${name}${lines.map((line) => `<p class="co-line">${escapeHtml(line)}</p>`).join("")}</div></div>`;
}

function cellHtml(column: ReportColumn, raw: unknown, row: ReportRow, currency: string, design: ReportDesign, role: MoneyRole): string {
  const fmt: ColFmt = column.fmt ?? (column.numeric ? "money" : "text");
  if (raw == null || raw === "") return "";
  if (fmt === "money") {
    const n = typeof raw === "number" ? raw : Number(raw);
    return Number.isFinite(n) ? designMoney(n, currency, row.moneyRole === "total" ? "total" : role, design) : escapeHtml(raw);
  }
  if (fmt === "number" || fmt === "int") {
    const n = typeof raw === "number" ? raw : Number(raw);
    return Number.isFinite(n) ? escapeHtml(designNumber(n, { decimals: fmt === "int" ? 0 : moneyDecimals(), currency, design: { ...design, numbers: { ...design.numbers, decimals: fmt === "int" ? 0 : design.numbers.decimals } } })) : escapeHtml(raw);
  }
  if (fmt === "date") return escapeHtml(designDate(raw, design));
  return escapeHtml(raw);
}

function alignClass(column: ReportColumn): string {
  if (column.align === "center") return "ctr";
  if (column.align === "right") return "num";
  if (column.align === "left") return "";
  return column.numeric ? "num" : "";
}

function tableHtml(columns: ReportColumn[], rows: ReportRow[], totals: ReportRow | null | undefined, currency: string, design: ReportDesign): string {
  const head = columns
    .map((column) => `<th class="${alignClass(column)}"${column.width ? ` style="width:${column.width}%"` : ""}>${escapeHtml(column.label)}</th>`)
    .join("");
  const body = rows
    .map((row) => {
      const kind = typeof row.rowKind === "string" ? row.rowKind : "";
      if (kind === "section") {
        const first = columns[0];
        return `<tr class="section"><td colspan="${columns.length}">${escapeHtml(first ? row[first.key] : "")}</td></tr>`;
      }
      const cells = columns.map((column) => `<td class="${alignClass(column)}">${cellHtml(column, row[column.key], row, currency, design, "detail")}</td>`).join("");
      return `<tr${kind ? ` class="${escapeHtml(kind)}"` : ""}>${cells}</tr>`;
    })
    .join("");
  const foot = totals
    ? `<tfoot><tr>${columns.map((column) => `<td class="${alignClass(column)}">${cellHtml(column, totals[column.key], totals, currency, design, "total")}</td>`).join("")}</tr></tfoot>`
    : "";
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table>`;
}

function tilesHtml(tiles: ReportTile[], currency: string, design: ReportDesign): string {
  return `<div class="tiles">${tiles
    .map((tile) => {
      const value = tile.money && typeof tile.value === "number" ? designMoney(tile.value, currency, "total", design) : escapeHtml(tile.value);
      return `<div class="tile${tile.tone ? ` ${tile.tone}` : ""}"><div class="l">${escapeHtml(tile.label)}</div><div class="v">${value}</div></div>`;
    })
    .join("")}</div>`;
}

export function reportPeriod(doc: Pick<ReportDocument, "from" | "to" | "period">, design: ReportDesign): string {
  if (doc.period) return doc.period;
  if (doc.from && doc.to) return `${designDate(doc.from, design)} – ${designDate(doc.to, design)}`;
  return "";
}

/** The inner article (no page rules): used for the on-screen copy. */
export function platformArticleHtml(doc: ReportDocument, design: ReportDesign = activeReportDesign(), opts: { inlineCss?: boolean } = {}): string {
  const currency = doc.currency || doc.company.currency || "AED";
  const user = doc.printedBy ?? reportUser();
  const when = doc.generatedAt || new Date().toLocaleString("en-GB");
  const period = reportPeriod(doc, design);
  const printed = design.header.printedOn || (design.header.printedBy && user)
    ? `<div class="printed">${design.header.printedOn ? `Printed on <b>${escapeHtml(when)}</b>` : ""}${design.header.printedOn && design.header.printedBy && user ? "<br/>" : ""}${design.header.printedBy && user ? `Printed by <b>${escapeHtml(user)}</b>` : ""}</div>`
    : "";
  const head = companyHtml(doc.company, design);
  const identity = (doc.identity || [])
    .filter((row) => String(row.value || "").trim())
    .map((row) => `<div><span>${escapeHtml(row.label)}</span> <b>${escapeHtml(row.value)}</b></div>`)
    .join("");
  const chips = design.header.chips ? (doc.chips?.length ? doc.chips : doc.filters ? [doc.filters] : []) : [];
  const notes = (doc.notes || []).map((note) => `<p class="note">${escapeHtml(note)}</p>`).join("");
  const sections = (doc.sections || [])
    .map((section) => `<h2>${escapeHtml(section.title)}</h2>${section.note ? `<p class="note">${escapeHtml(section.note)}</p>` : ""}${tableHtml(section.columns, section.rows, section.totals, currency, design)}`)
    .join("");
  const before = (doc.beforeSections || [])
    .map((section) => `<h2>${escapeHtml(section.title)}</h2>${section.note ? `<p class="note">${escapeHtml(section.note)}</p>` : ""}${tableHtml(section.columns, section.rows, section.totals, currency, design)}`)
    .join("");
  const subParts = [period, currency ? `Currency ${currency}` : ""].filter(Boolean).join(" · ");
  const inline = opts.inlineCss ? `<style>${platformBodyCss(design)}</style>` : "";
  return `${inline}<article class="sjmr-rp"><div class="rp-bar"></div><div class="rp-head">${head || "<div></div>"}${printed}</div><h1>${escapeHtml(doc.title)}</h1>${subParts ? `<p class="sub">${escapeHtml(subParts)}</p>` : ""}${doc.basis ? `<p class="note">${escapeHtml(doc.basis)}</p>` : ""}${chips.length ? `<div class="chips">${chips.map((c) => `<span class="chip">${escapeHtml(c)}</span>`).join("")}</div>` : ""}${design.header.tiles && doc.tiles?.length ? tilesHtml(doc.tiles, currency, design) : ""}${identity ? `<div class="who">${identity}</div>` : ""}${notes}${before}${doc.bodyHtml != null ? doc.bodyHtml : tableHtml(doc.columns, doc.rows, doc.totals, currency, design)}${sections}</article>`;
}

/** The whole HTML page (print, PDF, preview, WhatsApp). */
export function platformDocumentHtml(doc: ReportDocument, design: ReportDesign = activeReportDesign()): string {
  const period = reportPeriod(doc, design);
  const footerLeft = design.footer.text.trim()
    ? expandFooter(design.footer.text, { company: doc.company.company_name || "", report: doc.title, period, user: doc.printedBy ?? reportUser(), date: new Date().toLocaleDateString("en-GB") })
    : "";
  const css = platformCss(doc, design, footerLeft);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>${escapeHtml(doc.title)}</title><style>${css}</style></head><body>${platformArticleHtml(doc, design)}</body></html>`;
}

/** For tests and the design screen: the paper size in millimetres of a design. */
export function paperSizeMm(design: ReportDesign, landscape: boolean): { w: number; h: number } {
  const p = PAPER_MM[design.page.paper];
  return landscape ? { w: p.h, h: p.w } : { w: p.w, h: p.h };
}
