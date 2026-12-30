import { taxIdLabel } from "@/lib/tax-id-label";
import { stockWorkingRows, type StockWorkings } from "./stock-workings.ts";
import { formatAmount } from "./amount-format.ts";
import { leafGroups } from "./chart-setup.ts";
import { money } from "./money.ts";
import { groupLabel, resolvePlacement, type ReportSection } from "./report-class.ts";
import { escapeHtml, printedMoney, safeLogoUrl } from "./statement-layout.ts";

/** Presentation only. One company today. This module does not post, migrate, or reread the ledger. */

const GROUP_ORDER = new Map(leafGroups().map((group, index) => [group.id, index]));
const TINY = 0.004;

export type DetailMode = "summary" | "detailed";

export type StatementLine = {
  id?: string;
  code: string;
  name: string;
  type: string;
  balance: number;
  reportGroup?: string | null;
  pnlGroup?: string | null;
  retainOverride?: boolean;
  parentId?: string | null;
  accountKind?: string | null;
  review?: boolean;
};

export type StatementCompanyInfo = {
  company_name?: string;
  company_name_ar?: string;
  address?: string;
  phone?: string;
  email?: string;
  vat_trn?: string;
  logo_url?: string | null;
  currency?: string;
};

export type StatementBooks = {
  reportBasis?: string;
  stockWorkings?: StockWorkings | null;
  from: string;
  to: string;
  company?: StatementCompanyInfo;
  exceptions?: Array<{ code: string; name: string; reason?: string }>;
  trading: {
    sales: StatementLine[];
    contra?: StatementLine[];
    cogs: StatementLine[];
    salesTotal: number;
    cogsTotal: number;
    gross: number;
  };
  pl: {
    expenses: StatementLine[];
    otherIncome: StatementLine[];
    expTotal: number;
    oth: number;
    net: number;
  };
  balance: {
    assets: StatementLine[];
    liabilities: StatementLine[];
    equity: StatementLine[];
    assetTotal: number;
    liabTotal: number;
    equityTotal: number;
    net: number;
  };
};

export type StatementRow = {
  key: string;
  kind: "section" | "group" | "account" | "subtotal" | "total" | "result" | "note" | "recon";
  code: string;
  label: string;
  amount: number | null;
  depth: number;
  band: string;
  groupKey: string;
  accountCode: string;
  hint: string;
  loss: boolean;
};

export type StatementModel = {
  kind: "pl" | "bs";
  mode: DetailMode;
  title: string;
  periodLabel: string;
  currencyLabel: string;
  currency: string;
  file: string;
  rows: StatementRow[];
  excel: Array<Array<string | number>>;
  article: string;
  html: string;
};

type BuildOpts = {
  mode?: DetailMode;
  /** Fix 444: show Opening stock + Purchases - Closing stock in Cost of sales (display only) */
  stockWorkings?: boolean;
  currency?: string;
  company?: StatementCompanyInfo;
  generatedAt?: string;
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function statementLongDate(iso: string): string {
  const [year, month, day] = String(iso || "").slice(0, 10).split("-");
  const name = MONTHS[Number(month) - 1];
  if (!year || !name || !day) return String(iso || "");
  return `${day} ${name} ${year}`;
}

export function statementAmount(value: number): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  return formatAmount(n);
}

export function contraDisplay(line: StatementLine): number {
  return line.type === "EXPENSE" ? -line.balance : line.balance;
}

function fileSlug(name: string) {
  const clean = String(name || "").normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return clean || "company";
}

function feedGroup(line: StatementLine, reviewOnly = false): { id: string; label: string } {
  if (reviewOnly || line.review) return { id: "review", label: "Unclassified — review" };
  const place = resolvePlacement({
    code: line.code,
    type: line.type,
    reportGroup: line.reportGroup,
    pnlGroup: line.pnlGroup,
    retainOverride: Boolean(String(line.pnlGroup || "").trim()),
  });
  if (!place.groupId) return { id: "review", label: "Unclassified — review" };
  return { id: place.groupId, label: groupLabel(place.groupId) || "Unclassified — review" };
}

function orderedLines(lines: StatementLine[]): Array<{ line: StatementLine; depth: number }> {
  const byId = new Map<string, StatementLine>();
  for (const line of lines) if (line.id) byId.set(line.id, line);
  const children = new Map<string, StatementLine[]>();
  const roots: StatementLine[] = [];
  for (const line of lines) {
    const parent = line.parentId ? byId.get(line.parentId) : undefined;
    if (parent && parent !== line) {
      const list = children.get(parent.id || "") || [];
      list.push(line);
      children.set(parent.id || "", list);
    } else roots.push(line);
  }
  const sort = (a: StatementLine, b: StatementLine) => a.code.localeCompare(b.code, "en", { numeric: true });
  const out: Array<{ line: StatementLine; depth: number }> = [];
  const seen = new Set<StatementLine>();
  const walk = (line: StatementLine, depth: number) => {
    if (seen.has(line)) return;
    seen.add(line);
    out.push({ line, depth });
    for (const child of (children.get(line.id || "") || []).slice().sort(sort)) walk(child, Math.min(depth + 1, 4));
  };
  for (const root of roots.slice().sort(sort)) walk(root, 0);
  for (const line of lines) if (!seen.has(line)) out.push({ line, depth: 0 });
  return out;
}

function grouped(
  lines: StatementLine[],
  display: (line: StatementLine) => number,
  reviewOnly = false,
  grouper?: (line: StatementLine) => { id: string; label: string },
) {
  const map = new Map<string, { id: string; label: string; lines: StatementLine[] }>();
  for (const line of lines) {
    const shown = display(line);
    if (Math.abs(shown) <= TINY && Math.abs(line.balance) <= TINY) continue;
    const feed = reviewOnly ? { id: "review", label: "Unclassified — review" } : (grouper || ((item) => feedGroup(item)))(line);
    const bucket = map.get(feed.id) || { id: feed.id, label: feed.label, lines: [] };
    bucket.lines.push(line);
    map.set(feed.id, bucket);
  }
  return [...map.values()].sort((a, b) => (GROUP_ORDER.get(a.id) ?? 999) - (GROUP_ORDER.get(b.id) ?? 999) || a.label.localeCompare(b.label));
}

function row(partial: Omit<StatementRow, "hint" | "loss" | "accountCode" | "groupKey" | "code"> & Partial<StatementRow>): StatementRow {
  return {
    code: "",
    hint: "",
    loss: false,
    accountCode: "",
    groupKey: "",
    ...partial,
  };
}

function pushGrouped(
  rows: StatementRow[],
  lines: StatementLine[],
  display: (line: StatementLine) => number,
  mode: DetailMode,
  band: string,
  sectionKey: string,
  depth: number,
  reviewOnly = false,
  grouper?: (line: StatementLine) => { id: string; label: string },
) {
  let shown = 0;
  for (const group of grouped(lines, display, reviewOnly, grouper)) {
    const ordered = orderedLines(group.lines);
    const total = money(ordered.reduce((sum, item) => sum + display(item.line), 0));
    shown = money(shown + total);
    const groupKey = `${sectionKey}:${group.id}`;
    if (mode === "summary") {
      rows.push(row({ key: groupKey, kind: "group", label: group.label, amount: total, depth: Math.min(depth + 1, 6), band, groupKey }));
      continue;
    }
    rows.push(row({ key: groupKey, kind: "group", label: group.label, amount: null, depth: Math.min(depth + 1, 6), band, groupKey }));
    for (const item of ordered) {
      const hint = item.line.accountKind === "accum-dep" ? "Accumulated depreciation" : item.line.review ? "Review" : "";
      rows.push(row({
        key: `${groupKey}:${item.line.id || item.line.code}`,
        kind: "account",
        code: item.line.code,
        label: item.line.name,
        amount: display(item.line),
        depth: Math.min(depth + 2 + item.depth, 6),
        band,
        groupKey,
        accountCode: item.line.code,
        hint,
      }));
    }
    rows.push(row({ key: `${groupKey}:sub`, kind: "subtotal", label: `Total ${group.label}`, amount: total, depth: Math.min(depth + 1, 6), band, groupKey }));
  }
  return shown;
}

function gapNote(rows: StatementRow[], official: number, shown: number, band: string) {
  const gap = money(official - shown);
  if (Math.abs(gap) <= 0.009) return;
  rows.push(row({
    key: `${band}:gap`,
    kind: "note",
    label: `Review: accounts shown differ from this total by ${statementAmount(gap)}. Nothing was adjusted.`,
    amount: gap,
    depth: 1,
    band,
  }));
}

export const FIN_CSS = `
.sjmr-fin { color: #14202b; font: 10.5pt/1.45 dirham, "Noto Sans", "Noto Naskh Arabic", Arial, Helvetica, sans-serif; }
.sjmr-fin .sjmr-mark { display: inline-block; vertical-align: baseline; }
.sjmr-fin * { box-sizing: border-box; }
.sjmr-fin .co { display: flex; gap: 12px; align-items: flex-start; margin: 0 0 8px; }
.sjmr-fin .co img { width: 48px; height: 48px; object-fit: contain; }
.sjmr-fin .co-name { margin: 0; font-size: 15pt; font-weight: 700; color: #0c1f2e; }
.sjmr-fin .co-ar { margin: 0; font-size: 12pt; font-family: "Noto Naskh Arabic", "Noto Sans", serif; }
.sjmr-fin .co-line { margin: 0; color: #5c6b75; font-size: 9pt; }
.sjmr-fin h1 { margin: 8px 0 0; font-size: 14pt; font-weight: 700; color: #0c1f2e; }
.sjmr-fin .period { margin: 2px 0 0; font-size: 11pt; }
.sjmr-fin .currency, .sjmr-fin .mode { margin: 0; color: #5c6b75; font-size: 9pt; }
.sjmr-fin table { width: 100%; border-collapse: collapse; margin-top: 10px; }
.sjmr-fin th { text-align: left; font-size: 8.5pt; font-weight: 700; color: #0c1f2e; border-bottom: 1.5px solid #0c1f2e; padding: 6px 8px; background: #f4f7f7; text-transform: none; letter-spacing: 0; }
.sjmr-fin th.num, .sjmr-fin td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.sjmr-fin td { padding: 4px 8px; border-bottom: 0.4pt solid #e6ebf0; vertical-align: top; }
.sjmr-fin td.code { white-space: nowrap; color: #3d4854; width: 7.2rem; }
.sjmr-fin td.name { white-space: normal; }
.sjmr-fin tr.section td { background: #e7f3f3; font-weight: 700; font-size: 11pt; color: #0c1f2e; border-bottom: 0; padding-top: 9px; }
.sjmr-fin tr.group td { font-weight: 700; color: #0b5f5e; }
.sjmr-fin tr.subtotal td { font-weight: 700; border-top: 0.6pt solid #b7c4c8; }
.sjmr-fin tr.total td { font-weight: 700; border-top: 1.75px solid #0c1f2e; border-bottom: 3px double #0c1f2e; font-size: 11pt; }
.sjmr-fin tr.result td { font-weight: 700; background: #e7f3f3; border-top: 1.5px solid #0e7c7b; border-bottom: 0; font-size: 11.5pt; }
.sjmr-fin tr.result.loss td { background: #f8efd6; }
.sjmr-fin tr.note td { color: #5c6b75; font-size: 8.5pt; border-bottom: 0; }
.sjmr-fin tr.recon td { color: #1b7a4e; font-size: 9pt; border-bottom: 0; }
.sjmr-fin tr.recon.bad td { color: #9a6b12; font-weight: 700; }
.sjmr-fin .hint { display: block; color: #5c6b75; font-size: 8pt; font-weight: 400; }
.sjmr-fin .foot { margin: 12px 0 0; color: #5c6b75; font-size: 8pt; }
.sjmr-fin .toggle { border: 0; background: transparent; color: #0e7c7b; font: inherit; font-weight: 700; padding: 0 6px 0 0; }
.sjmr-fin a { color: inherit; text-decoration: none; }
.sjmr-fin tr.section { break-after: avoid; page-break-after: avoid; }
.sjmr-fin tr { break-inside: avoid; page-break-inside: avoid; }
.sjmr-fin tr.total, .sjmr-fin tr.result, .sjmr-fin tr.subtotal { break-before: avoid; page-break-before: avoid; }
.sjmr-fin tr[data-depth="1"] td.name { padding-left: 18px; }
.sjmr-fin tr[data-depth="2"] td.name { padding-left: 32px; }
.sjmr-fin tr[data-depth="3"] td.name { padding-left: 46px; }
.sjmr-fin tr[data-depth="4"] td.name { padding-left: 60px; }
.sjmr-fin tr[data-depth="5"] td.name { padding-left: 74px; }
.sjmr-fin tr[data-depth="6"] td.name { padding-left: 88px; }
`;

const FONT_FACE = `
@font-face { font-family: dirham; src: url("/fonts/dirham.ttf") format("truetype"); font-weight: 400; font-style: normal; unicode-range: U+20C3; }
@font-face { font-family: "Noto Sans"; src: url("/fonts/NotoSans-Regular.ttf") format("truetype"); font-weight: 400; font-style: normal; }
@font-face { font-family: "Noto Sans"; src: url("/fonts/NotoSans-Bold.ttf") format("truetype"); font-weight: 700; font-style: normal; }
@font-face { font-family: "Noto Naskh Arabic"; src: url("/fonts/NotoNaskhArabic-Regular.ttf") format("truetype"); font-weight: 400; font-style: normal; }
`;

const PAGE_CSS = `
@page { size: A4 portrait; margin: 14mm 12mm 16mm; }
@page { @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 8pt; color: #5c6b75; font-family: "Noto Sans", Arial, sans-serif; } }
html, body { margin: 0; background: #fff; }
thead { display: table-header-group; }
`;

function companyHead(company: StatementCompanyInfo | undefined): string {
  const logo = safeLogoUrl(company?.logo_url);
  const lines = [company?.address, company?.phone, company?.email, company?.vat_trn ? `${taxIdLabel()} ${company.vat_trn}` : ""]
    .map((line) => String(line || "").trim())
    .filter(Boolean);
  const arabic = String(company?.company_name_ar || "").trim();
  return `<header class="co">${logo ? `<img src="${escapeHtml(logo)}" alt="" />` : ""}<div><p class="co-name">${escapeHtml(company?.company_name || "")}</p>${arabic ? `<p class="co-ar" lang="ar" dir="auto">${escapeHtml(arabic)}</p>` : ""}${lines.map((line) => `<p class="co-line">${escapeHtml(line)}</p>`).join("")}</div></header>`;
}

function renderArticle(input: {
  title: string;
  periodLabel: string;
  currencyLabel: string;
  currency: string;
  mode: DetailMode;
  company?: StatementCompanyInfo;
  rows: StatementRow[];
  generatedAt: string;
  continuation: string;
}) {
  const body = input.rows.map((item) => {
    const role = item.kind === "account" || item.kind === "group" ? "detail" : "total";
    const amount = item.amount == null ? "" : printedMoney(item.amount, input.currency, role);
    const loss = item.loss ? " loss" : "";
    const bad = item.kind === "recon" && item.amount != null && Math.abs(item.amount) > 0.009 ? " bad" : "";
    const hint = item.hint ? `<span class="hint">${escapeHtml(item.hint)}</span>` : "";
    return `<tr class="${item.kind}${loss}${bad}" data-depth="${item.depth}"><td class="code">${escapeHtml(item.code)}</td><td class="name">${escapeHtml(item.label)}${hint}</td><td class="num">${amount}</td></tr>`;
  }).join("");
  return `<article class="sjmr-fin">${companyHead(input.company)}<h1>${escapeHtml(input.title)}</h1><p class="period">${escapeHtml(input.periodLabel)}</p><p class="currency">${escapeHtml(input.currencyLabel)}</p><p class="mode">${input.mode === "summary" ? "Summary" : "Detailed"}</p><table><thead><tr class="cont"><th colspan="3">${escapeHtml(input.continuation)}</th></tr><tr><th>Account code</th><th>Particulars</th><th class="num">Amount (${escapeHtml(input.currency)})</th></tr></thead><tbody>${body}</tbody></table><p class="foot">Generated ${escapeHtml(input.generatedAt)}. Account codes, names and amounts are text.</p></article>`;
}

function finish(model: Omit<StatementModel, "excel" | "article" | "html"> & { company?: StatementCompanyInfo; generatedAt: string }): StatementModel {
  const continuation = `${model.title} · ${model.periodLabel} · ${model.currencyLabel}`;
  const article = renderArticle({ ...model, continuation });
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>${escapeHtml(model.title)}</title><style>${FONT_FACE}${PAGE_CSS}${FIN_CSS}</style></head><body>${article}</body></html>`;
  const excel = model.rows.map((item) => [item.code, item.label, item.amount == null ? "" : item.amount]);
  return { ...model, excel, article: `<style>${FIN_CSS}</style>${article}`, html };
}

function pushBand(
  rows: StatementRow[],
  lines: StatementLine[],
  title: string,
  band: string,
  mode: DetailMode,
  display: (line: StatementLine) => number,
  reviewOnly = false,
) {
  const visible = lines.filter((line) => Math.abs(display(line)) > TINY || Math.abs(line.balance) > TINY);
  if (!visible.length) return 0;
  rows.push(row({ key: band, kind: "section", label: title, amount: null, depth: 1, band }));
  return pushGrouped(rows, visible, display, mode, band, band, 1, reviewOnly);
}

export function buildProfitAndLoss(data: StatementBooks, opts: BuildOpts = {}): StatementModel {
  const mode = opts.mode || "detailed";
  const currency = opts.currency || opts.company?.currency || data.company?.currency || "AED";
  const company = opts.company || data.company;
  const rows: StatementRow[] = [];
  if (data.exceptions?.length) {
    rows.push(row({
      key: "exceptions",
      kind: "note",
      label: `Unclassified — review required: ${data.exceptions.map((item) => `${item.code} ${item.name}`).join(", ")}. Those balances stay in the totals and are not omitted.`,
      amount: null,
      depth: 0,
      band: "note",
    }));
  }
  const salesLines = [...data.trading.sales, ...(data.trading.contra || [])];
  const contraLines = new Set(data.trading.contra || []);
  rows.push(row({ key: "revenue", kind: "section", label: "Revenue", amount: null, depth: 0, band: "revenue" }));
  const salesShown = pushGrouped(
    rows,
    salesLines,
    (line) => contraLines.has(line) ? contraDisplay(line) : line.balance,
    mode,
    "revenue",
    "revenue",
    0,
    false,
    (line) => contraLines.has(line) ? { id: "sales-deductions", label: "Sales deductions" } : feedGroup(line),
  );
  const salesLabel = (data.trading.contra || []).some((line) => Math.abs(contraDisplay(line)) > TINY) ? "Net sales" : "Sales";
  rows.push(row({ key: "sales-total", kind: "subtotal", label: salesLabel, amount: data.trading.salesTotal, depth: 0, band: "revenue" }));
  gapNote(rows, data.trading.salesTotal, salesShown, "revenue");

  rows.push(row({ key: "cogs", kind: "section", label: "Cost of sales", amount: null, depth: 0, band: "cogs" }));
  const workings = opts.stockWorkings && data.stockWorkings && data.stockWorkings.cogsAccounts.length ? data.stockWorkings : null;
  const worked = new Set(workings?.cogsAccounts || []);
  let cogsShown = 0;
  if (workings) {
    const balance = data.trading.cogs.filter((line) => worked.has(line.code)).reduce((sum, line) => sum + line.balance, 0);
    for (const w of stockWorkingRows(workings, balance)) {
      rows.push(row({ key: w.key, kind: w.total ? "subtotal" : "account", label: w.label, amount: w.amount, depth: w.total ? 1 : 2, band: "cogs" }));
      if (!w.total) cogsShown += w.amount;
    }
  }
  cogsShown += pushGrouped(rows, data.trading.cogs.filter((line) => !worked.has(line.code)), (line) => line.balance, mode, "cogs", "cogs", 0);
  rows.push(row({ key: "cogs-total", kind: "subtotal", label: "Cost of sales", amount: data.trading.cogsTotal, depth: 0, band: "cogs" }));
  gapNote(rows, data.trading.cogsTotal, cogsShown, "cogs");
  const grossLoss = data.trading.gross < -TINY;
  rows.push(row({ key: "gross", kind: "result", label: grossLoss ? "Gross loss" : "Gross profit", amount: data.trading.gross, depth: 0, band: "gross", loss: grossLoss }));

  if (data.pl.otherIncome.some((line) => Math.abs(line.balance) > TINY) || Math.abs(data.pl.oth) > TINY) {
    rows.push(row({ key: "other", kind: "section", label: "Other income", amount: null, depth: 0, band: "other" }));
    const otherShown = pushGrouped(rows, data.pl.otherIncome, (line) => line.balance, mode, "other", "other", 0);
    rows.push(row({ key: "other-total", kind: "subtotal", label: "Other income", amount: data.pl.oth, depth: 0, band: "other" }));
    gapNote(rows, data.pl.oth, otherShown, "other");
  }
  if (data.pl.expenses.some((line) => Math.abs(line.balance) > TINY) || Math.abs(data.pl.expTotal) > TINY) {
    rows.push(row({ key: "expense", kind: "section", label: "Operating expenses", amount: null, depth: 0, band: "expense" }));
    const expShown = pushGrouped(rows, data.pl.expenses, (line) => line.balance, mode, "expense", "expense", 0);
    rows.push(row({ key: "expense-total", kind: "subtotal", label: "Operating expenses", amount: data.pl.expTotal, depth: 0, band: "expense" }));
    gapNote(rows, data.pl.expTotal, expShown, "expense");
  }
  const netLoss = data.pl.net < -TINY;
  rows.push(row({ key: "net", kind: "result", label: netLoss ? "Net loss" : "Net profit", amount: data.pl.net, depth: 0, band: "net", loss: netLoss }));

  const periodLabel = `For the period ${statementLongDate(data.from)} to ${statementLongDate(data.to)}${data.reportBasis ? " · Operating results, closing entries excluded" : ""}`;
  return finish({
    kind: "pl",
    mode,
    title: "Profit and loss",
    periodLabel,
    currencyLabel: `Amounts in ${currency}`,
    currency,
    file: `${fileSlug(company?.company_name || "")}-profit-and-loss-${String(data.from).slice(0, 10)}-to-${String(data.to).slice(0, 10)}.xls`,
    rows,
    company,
    generatedAt: opts.generatedAt || new Date().toLocaleString("en-GB"),
  });
}

const ASSET_BANDS: Array<{ id: ReportSection | "asset.review"; title: string; review?: boolean }> = [
  { id: "asset.current", title: "Current assets" },
  { id: "asset.noncurrent", title: "Non-current assets" },
  { id: "asset.other", title: "Other assets" },
  { id: "asset.review", title: "Unclassified assets — review", review: true },
];

const LIABILITY_BANDS: Array<{ id: ReportSection | "liability.review"; title: string; review?: boolean }> = [
  { id: "liability.current", title: "Current liabilities" },
  { id: "liability.noncurrent", title: "Non-current liabilities" },
  { id: "liability.review", title: "Unclassified liabilities — review", review: true },
];

function balanceBand(line: StatementLine, main: "asset" | "liability" | "equity"): string {
  const place = resolvePlacement({
    code: line.code,
    type: line.type,
    reportGroup: line.reportGroup,
    pnlGroup: line.pnlGroup,
    retainOverride: Boolean(String(line.pnlGroup || "").trim()),
  });
  if (main === "asset" && (place.section === "asset.current" || place.section === "asset.noncurrent" || place.section === "asset.other")) return place.section;
  if (main === "liability" && (place.section === "liability.current" || place.section === "liability.noncurrent")) return place.section;
  if (main === "equity" && place.section === "equity") return "equity";
  return `${main}.review`;
}

export function buildBalanceSheet(data: StatementBooks, opts: BuildOpts = {}): StatementModel {
  const mode = opts.mode || "detailed";
  const currency = opts.currency || opts.company?.currency || data.company?.currency || "AED";
  const company = opts.company || data.company;
  const rows: StatementRow[] = [];
  const own = (line: StatementLine) => line.balance;

  rows.push(row({ key: "assets", kind: "section", label: "Assets", amount: null, depth: 0, band: "asset" }));
  const assetBuckets = new Map<string, StatementLine[]>();
  for (const line of data.balance.assets) {
    if (Math.abs(line.balance) <= TINY) continue;
    const id = balanceBand(line, "asset");
    const list = assetBuckets.get(id) || [];
    list.push(line);
    assetBuckets.set(id, list);
  }
  let assetShown = 0;
  for (const band of ASSET_BANDS) {
    const lines = assetBuckets.get(band.id) || [];
    assetShown = money(assetShown + pushBand(rows, lines, band.title, band.id, mode, own, Boolean(band.review)));
  }
  rows.push(row({ key: "asset-total", kind: "total", label: "Total assets", amount: data.balance.assetTotal, depth: 0, band: "asset" }));
  gapNote(rows, data.balance.assetTotal, assetShown, "asset");

  rows.push(row({ key: "liabilities", kind: "section", label: "Liabilities", amount: null, depth: 0, band: "liability" }));
  const liabilityBuckets = new Map<string, StatementLine[]>();
  for (const line of data.balance.liabilities) {
    if (Math.abs(line.balance) <= TINY) continue;
    const id = balanceBand(line, "liability");
    const list = liabilityBuckets.get(id) || [];
    list.push(line);
    liabilityBuckets.set(id, list);
  }
  let liabilityShown = 0;
  for (const band of LIABILITY_BANDS) {
    liabilityShown = money(liabilityShown + pushBand(rows, liabilityBuckets.get(band.id) || [], band.title, band.id, mode, own, Boolean(band.review)));
  }
  rows.push(row({ key: "liability-total", kind: "total", label: "Total liabilities", amount: data.balance.liabTotal, depth: 0, band: "liability" }));
  gapNote(rows, data.balance.liabTotal, liabilityShown, "liability");

  rows.push(row({ key: "equity", kind: "section", label: "Equity", amount: null, depth: 0, band: "equity" }));
  const equityLines = data.balance.equity.filter((line) => Math.abs(line.balance) > TINY);
  const equityShown = pushGrouped(rows, equityLines, own, mode, "equity", "equity", 0, false);
  const yearLoss = data.balance.net < -TINY;
  rows.push(row({
    key: "current-year",
    kind: "account",
    label: data.reportBasis ? (yearLoss ? "Unclosed accumulated loss" : "Unclosed accumulated profit") : (yearLoss ? "Current year loss" : "Current year P&L"),
    amount: data.balance.net,
    depth: 2,
    band: "year",
    hint: "Income and expense posted on or before this date. Not a second copy of the selected profit and loss period.",
    loss: yearLoss,
  }));
  rows.push(row({ key: "equity-total", kind: "total", label: "Total equity", amount: data.balance.equityTotal, depth: 0, band: "equity" }));
  gapNote(rows, data.balance.equityTotal, money(equityShown + data.balance.net), "equity");

  const together = money(data.balance.liabTotal + data.balance.equityTotal);
  rows.push(row({ key: "le-total", kind: "total", label: "Total liabilities and equity", amount: together, depth: 0, band: "together" }));
  const difference = money(data.balance.assetTotal - together);
  const balanced = Math.abs(difference) <= 0.009;
  rows.push(row({
    key: "recon",
    kind: "recon",
    label: balanced ? "Total assets − total liabilities and equity · Balanced" : "Total assets − total liabilities and equity · Out of balance. No balancing entry was added.",
    amount: difference,
    depth: 0,
    band: "recon",
  }));

  return finish({
    kind: "bs",
    mode,
    title: "Balance sheet",
    periodLabel: `As at ${statementLongDate(data.to)}${data.reportBasis ? " · " + data.reportBasis : ""}`,
    currencyLabel: `Amounts in ${currency}`,
    currency,
    file: `${fileSlug(company?.company_name || "")}-balance-sheet-${String(data.to).slice(0, 10)}.xls`,
    rows,
    company,
    generatedAt: opts.generatedAt || new Date().toLocaleString("en-GB"),
  });
}

export function linedReportHtml(input: {
  title: string;
  period: string;
  currency: string;
  company?: StatementCompanyInfo;
  headers: string[];
  numeric: boolean[];
  rows: Array<Array<string | number | null>>;
  generatedAt?: string;
}) {
  const head = input.headers.map((header, index) => `<th class="${input.numeric[index] ? "num" : ""}">${escapeHtml(header)}</th>`).join("");
  const body = input.rows.map((line) => `<tr>${line.map((cell, index) => {
    const numeric = input.numeric[index] && typeof cell === "number";
    const label = line.filter((part) => typeof part === "string").join(" ");
    const role = /total|net profit|net loss|net income|gross profit|gross loss/i.test(label) ? "total" : "detail";
    const text = numeric ? printedMoney(cell, input.currency, role) : escapeHtml(cell ?? "");
    return `<td class="${input.numeric[index] ? "num" : index === 0 ? "code" : "name"}">${text}</td>`;
  }).join("")}</tr>`).join("");
  const generatedAt = input.generatedAt || new Date().toLocaleString("en-GB");
  const article = `<article class="sjmr-fin">${companyHead(input.company)}<h1>${escapeHtml(input.title)}</h1><p class="period">${escapeHtml(input.period)}</p><p class="currency">Amounts in ${escapeHtml(input.currency)}</p><table><thead><tr class="cont"><th colspan="${input.headers.length}">${escapeHtml(`${input.title} · ${input.period} · Amounts in ${input.currency}`)}</th></tr><tr>${head}</tr></thead><tbody>${body}</tbody></table><p class="foot">Generated ${escapeHtml(generatedAt)}. Account codes, names and amounts are text.</p></article>`;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>${escapeHtml(input.title)}</title><style>${FONT_FACE}${PAGE_CSS}${FIN_CSS}</style></head><body>${article}</body></html>`;
  return { article: `<style>${FIN_CSS}</style>${article}`, html };
}

export function statementAccountCodes(rows: StatementRow[]): string[] {
  return rows.filter((item) => item.kind === "account" && item.accountCode).map((item) => item.accountCode);
}

