/**
 * Fix 747: the plain lists (post-dated cheques, inventory adjustments) and the sheets of the GST returns Excel file
 * on the common report platform. The columns, headings, formats and the look come from Settings > Report design.
 */
import { activeReportDesign, designDate, type ReportDesign } from "@/lib/report-design";
import { rowsFromGrid, tableColumns, tablePack, tableSheet, type TableRow } from "@/lib/report-tables";
import { designMoney, escapeHtml, type StatementCompany } from "@/lib/report-platform";
import type { ExcelSheet } from "@/lib/report-export";

export type PdcListRow = {
  id?: string;
  chequeDate?: string | null;
  chequeNo?: string | null;
  partyName?: string | null;
  amount: number;
  cashAccount?: string | null;
  sourceNo?: string | null;
  docNo?: string | null;
  status: string;
};

const PDC_VIEWS: Record<string, string> = {
  pending: "Pending",
  dueSoon: "Due soon",
  overdue: "Overdue",
  cleared: "Cleared",
  bounced: "Bounced / cancelled",
  unposted: "Unposted (manual)",
  all: "All",
};

/** The cheque list of the screen: print, PDF and Excel come from the same rows. */
export function pdcListPack(
  rows: PdcListRow[],
  opts: { kind: "receivable" | "payable"; view: string; from?: string; to?: string; bank?: string; currency: string; company: StatementCompany; design?: ReportDesign },
) {
  const title = opts.kind === "receivable" ? "PDC Receivable" : "PDC Payable";
  const viewName = PDC_VIEWS[opts.view] ?? opts.view;
  const period = [opts.from, opts.to].filter(Boolean).join(" to ") || "All cheque dates";
  const list: TableRow[] = rows.map((r) => ({
    chequeDate: r.chequeDate || "",
    chequeNo: r.chequeNo || "",
    party: r.partyName || "",
    amount: r.amount,
    cashAccount: r.cashAccount || "",
    source: r.sourceNo || "",
    docNo: r.docNo || "",
    status: r.status === "DRAFT" ? "Unposted" : r.status,
  }));
  const total = rows.reduce((sum, r) => sum + (Number.isFinite(r.amount) ? r.amount : 0), 0);
  return tablePack({
    reportKey: "pdc-list",
    title: `${title} · ${viewName}`,
    period,
    basis: opts.bank ? `Bank / cash ${opts.bank}` : "",
    company: opts.company,
    currency: opts.currency,
    rows: list,
    totals: { party: `${rows.length} cheque${rows.length === 1 ? "" : "s"}`, amount: total },
    tiles: [{ label: "Cheques", value: String(rows.length) }, { label: "Total amount", value: total, money: true }],
    chips: [viewName],
    excel: { name: "PDC", title: `${title} · ${viewName}`, subtitle: period, file: `PDC-${opts.kind}-${opts.view}` },
    design: opts.design,
  });
}

export type AdjustmentListRow = { reference: string; date: string; purpose: string; accountCode: string; items: number; valueChange: number };

/** The posted inventory adjustments shown on the History tab. */
export function adjustmentListPack(rows: AdjustmentListRow[], opts: { currency: string; company: StatementCompany; design?: ReportDesign }) {
  const list: TableRow[] = rows.map((r) => ({ reference: r.reference, date: r.date, purpose: r.purpose, account: r.accountCode, items: r.items, value: r.valueChange }));
  const total = rows.reduce((sum, r) => sum + (Number.isFinite(r.valueChange) ? r.valueChange : 0), 0);
  return tablePack({
    reportKey: "adjustment-list",
    title: "Inventory adjustments",
    period: "Posted adjustments",
    company: opts.company,
    currency: opts.currency,
    rows: list,
    totals: { purpose: `${rows.length} adjustment${rows.length === 1 ? "" : "s"}`, value: total },
    tiles: [{ label: "Adjustments", value: String(rows.length) }, { label: "Value change", value: total, money: true }],
    excel: { name: "Adjustments", title: "Inventory adjustments", subtitle: "Posted adjustments", file: "inventory-adjustments" },
    design: opts.design,
  });
}

type Cell = string | number;
type Part = { name: string; key: string; ids: readonly string[]; grid: Cell[][] };

/** The minimal shape of the prepared GST data this file reads (the screen passes its own typed result). */
export type GstSheetsInput = {
  g1: {
    b2b: Array<{ ctin: string; inv: Array<{ inum: string; idt: string; val: number; pos: string; itms: Array<{ itm_det: { rt: number; txval: number; iamt: number; camt: number; samt: number } }> }> }>;
    exp: Array<{ exp_typ: string; inv: Array<{ inum: string; idt: string; val: number; itms: Array<{ rt: number; txval: number; iamt: number }> }> }>;
    b2cl: Array<{ pos: string; inv: Array<{ inum: string; idt: string; val: number; itms: Array<{ itm_det: { rt: number; txval: number; iamt: number } }> }> }>;
    b2cs: Array<{ sply_ty: string; pos: string; rt: number; txval: number; iamt: number; camt: number; samt: number }>;
    cdnr: Array<{ ctin: string; nt: Array<{ ntty: string; nt_num: string; nt_dt: string; val: number; pos: string; itms: Array<{ itm_det: { rt: number; txval: number; iamt: number; camt: number; samt: number } }> }> }>;
    cdnur: Array<{ ntty: string; nt_num: string; nt_dt: string; val: number; pos: string; itms: Array<{ itm_det: { rt: number; txval: number; iamt: number; camt: number; samt: number } }> }>;
    hsn: Array<{ hsn_sc: string; desc: string; uqc: string; qty: number; val: number; txval: number; rt: number; iamt: number; camt: number; samt: number }>;
  };
  g3: {
    outward: { txval: number; iamt: number; camt: number; samt: number };
    zeroRated: { txval: number; iamt: number };
    nilExempt: { txval: number };
    reverse: { txval: number; iamt: number; camt: number; samt: number };
    itc: {
      rcm: { iamt: number; camt: number; samt: number };
      other: { txval: number; iamt: number; camt: number; samt: number };
      reversed: { iamt: number; camt: number; samt: number };
      ineligible: { iamt: number; camt: number; samt: number };
      net: { iamt: number; camt: number; samt: number };
    };
  };
  itc: Array<{ date: string; number: string; supplier: string; gstin: string; taxable: number; igst: number; cgst: number; sgst: number; total: number; eligible: string | number | boolean }>;
};

/** The same figures the screen shows, as positional rows per sheet (each in the order of its column set). */
function gstParts(input: GstSheetsInput, stateName: (code: string) => string): Part[] {
  const { g1, g3 } = input;
  const cdn: Cell[][] = [
    ...g1.cdnr.flatMap((p) => p.nt.flatMap((n) => n.itms.map((t) => [p.ctin, n.ntty, n.nt_num, n.nt_dt, n.val, stateName(n.pos), t.itm_det.rt, t.itm_det.txval, t.itm_det.iamt, t.itm_det.camt, t.itm_det.samt] as Cell[]))),
    ...g1.cdnur.flatMap((n) => n.itms.map((t) => ["", n.ntty, n.nt_num, n.nt_dt, n.val, stateName(n.pos), t.itm_det.rt, t.itm_det.txval, t.itm_det.iamt, t.itm_det.camt, t.itm_det.samt] as Cell[])),
  ];
  return [
    { name: "B2B", key: "gstret-b2b", ids: ["gstin", "invoice", "date", "value", "place", "rate", "taxable", "igst", "cgst", "sgst"], grid: g1.b2b.flatMap((p) => p.inv.flatMap((i) => i.itms.map((t) => [p.ctin, i.inum, i.idt, i.val, stateName(i.pos), t.itm_det.rt, t.itm_det.txval, t.itm_det.iamt, t.itm_det.camt, t.itm_det.samt] as Cell[]))) },
    { name: "Exports", key: "gstret-exports", ids: ["type", "invoice", "date", "value", "rate", "taxable", "igst"], grid: g1.exp.flatMap((e) => e.inv.flatMap((i) => i.itms.map((t) => [e.exp_typ, i.inum, i.idt, i.val, t.rt, t.txval, t.iamt] as Cell[]))) },
    { name: "B2CL", key: "gstret-b2cl", ids: ["place", "invoice", "date", "value", "rate", "taxable", "igst"], grid: g1.b2cl.flatMap((p) => p.inv.flatMap((i) => i.itms.map((t) => [stateName(p.pos), i.inum, i.idt, i.val, t.itm_det.rt, t.itm_det.txval, t.itm_det.iamt] as Cell[]))) },
    { name: "B2CS", key: "gstret-b2cs", ids: ["type", "place", "rate", "taxable", "igst", "cgst", "sgst"], grid: g1.b2cs.map((x) => [x.sply_ty, stateName(x.pos), x.rt, x.txval, x.iamt, x.camt, x.samt] as Cell[]) },
    { name: "CDN", key: "gstret-cdn", ids: ["gstin", "type", "note", "date", "value", "place", "rate", "taxable", "igst", "cgst", "sgst"], grid: cdn },
    { name: "HSN", key: "gstret-hsn", ids: ["hsn", "desc", "unit", "qty", "value", "taxable", "rate", "igst", "cgst", "sgst"], grid: g1.hsn.map((h) => [h.hsn_sc, h.desc, h.uqc, h.qty, h.val, h.txval, h.rt, h.iamt, h.camt, h.samt] as Cell[]) },
    {
      name: "GSTR-3B", key: "gstret-3b", ids: ["table", "taxable", "igst", "cgst", "sgst"], grid: [
        ["3.1(a) Outward taxable", g3.outward.txval, g3.outward.iamt, g3.outward.camt, g3.outward.samt],
        ["3.1(b) Zero rated (export / SEZ)", g3.zeroRated.txval, g3.zeroRated.iamt, 0, 0],
        ["3.1(c) Nil rated / exempt", g3.nilExempt.txval, 0, 0, 0],
        ["3.1(d) Reverse charge", g3.reverse.txval, g3.reverse.iamt, g3.reverse.camt, g3.reverse.samt],
        ["4 ITC on reverse charge", 0, g3.itc.rcm.iamt, g3.itc.rcm.camt, g3.itc.rcm.samt],
        ["4 ITC all other", g3.itc.other.txval, g3.itc.other.iamt, g3.itc.other.camt, g3.itc.other.samt],
        ["4(B) ITC reversed", 0, g3.itc.reversed.iamt, g3.itc.reversed.camt, g3.itc.reversed.samt],
        ["4(D) ITC not allowed (blocked)", 0, g3.itc.ineligible.iamt, g3.itc.ineligible.camt, g3.itc.ineligible.samt],
        ["4 Net ITC", 0, g3.itc.net.iamt, g3.itc.net.camt, g3.itc.net.samt],
      ],
    },
    { name: "ITC", key: "gstret-itc", ids: ["date", "bill", "supplier", "gstin", "taxable", "igst", "cgst", "sgst", "tax", "eligible"], grid: input.itc.map((x) => [x.date, x.number, x.supplier, x.gstin, x.taxable, x.igst, x.cgst, x.sgst, x.total, typeof x.eligible === "boolean" ? (x.eligible ? "Yes" : "No") : x.eligible] as Cell[]) },
  ];
}

/** The sheets of the GST returns Excel file: columns follow Settings > Report design, the figures are the screen's. */
export function gstReturnSheets(
  input: GstSheetsInput,
  opts: { period: string; company: StatementCompany; stateName: (code: string) => string; design?: ReportDesign },
): ExcelSheet[] {
  const design = opts.design ?? activeReportDesign();
  return gstParts(input, opts.stateName).map((part) => {
    const columns = tableColumns(part.key, design);
    return tableSheet(columns, rowsFromGrid(part.ids, part.grid), null, { name: part.name, title: `GST returns · ${part.name}`, subtitle: opts.period, company: opts.company.company_name });
  });
}

/**
 * Fix 749: one Excel sheet of a table report whose rows are positional (the order of `ids`).
 * Columns, headings, formats and the look come from Settings > Report design (`reportKey` in REPORT_SETS).
 */
export function designSheet(
  reportKey: string,
  ids: readonly string[],
  grid: Cell[][],
  head: { name: string; title?: string; subtitle?: string; company?: string; design?: ReportDesign },
): ExcelSheet {
  const columns = tableColumns(reportKey, head.design ?? activeReportDesign());
  return tableSheet(columns, rowsFromGrid(ids, grid), null, { name: head.name, title: head.title, subtitle: head.subtitle, company: head.company });
}

/** The job ledger of the Jobs screen: print, PDF and Excel follow the `job-ledger` column set. */
export function jobLedgerPack(
  data: {
    title: string; basis: string; filters?: string; currency: string; company: StatementCompany;
    columns: Array<{ key: string }>; rows: TableRow[]; totals?: TableRow | null; notes?: string[]; sections?: import("@/lib/report-platform").ReportSection[]; from?: string; to?: string;
  },
  design?: ReportDesign,
) {
  return tablePack({
    reportKey: "job-ledger",
    title: data.title,
    basis: [data.basis, data.filters].filter(Boolean).join(" · "),
    from: data.from,
    to: data.to,
    company: data.company,
    currency: data.currency,
    landscape: true,
    rows: data.rows,
    totals: data.totals,
    notes: data.notes,
    sections: data.sections,
    onlyColumns: data.columns.map((c) => c.key),
    excel: { name: "Job ledger", title: data.title, subtitle: data.basis, file: "job-ledger" },
    design,
  });
}

export type PettySheetRow = { date: string; time?: string; description: string; calc: string; expense: string; received: number; paid: number; balance: number; label?: boolean; split?: { name: string; note?: string; amount: number; calc?: string }[];
  /** Fix 841: what the row is, so an empty description can be filled in and the expense summary can group it. */
  kind?: "RECEIVED" | "PAID" | "RETURNED"; source?: string; bill?: string; lines?: { name: string; amount: number }[] };

/** Fix 841: the description printed when none was typed. */
export function pettyAutoDescription(r: Pick<PettySheetRow, "kind" | "source" | "bill" | "split">): string {
  if (r.kind === "RECEIVED") return r.source ? `Cash received from ${r.source}` : "Cash received";
  if (r.kind === "RETURNED") return r.source ? `Cash returned to ${r.source}` : "Cash returned";
  if (r.kind === "PAID") {
    if (r.bill) return `Purchase bill ${r.bill}`;
    if (r.split && r.split.length > 1) return `Expenses · ${r.split.length} items`;
    return "Cash paid";
  }
  return "";
}

/** Fix 841: money paid out in the month by expense (returns of cash on their own row); the total equals Paid. */
export function pettyExpenseSummary(rows: PettySheetRow[]): Array<{ name: string; items: number; amount: number; share: number }> {
  const map = new Map<string, { items: number; amount: number }>();
  const add = (name: string, amount: number) => {
    const key = name.trim() || "Other";
    const cur = map.get(key) || { items: 0, amount: 0 };
    cur.items += 1;
    cur.amount = Math.round((cur.amount + amount) * 1000) / 1000;
    map.set(key, cur);
  };
  for (const r of rows) {
    if (!(r.paid > 0)) continue;
    const lines = (r.lines || []).filter((l) => l.amount);
    const sum = lines.reduce((s, l) => s + l.amount, 0);
    if (r.kind === "PAID" && lines.length && Math.abs(sum - r.paid) < 0.0005) for (const l of lines) add(l.name, l.amount);
    else add(r.kind === "RETURNED" ? (r.source ? `Returned to ${r.source}` : "Cash returned") : r.expense || "Other", r.paid);
  }
  const total = [...map.values()].reduce((s, v) => s + v.amount, 0);
  return [...map.entries()].map(([name, v]) => ({ name, items: v.items, amount: v.amount, share: total ? (v.amount * 100) / total : 0 }))
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
}

/**
 * Fix 787: one person's petty cash sheet for a month. Print, PDF and Excel come from the same rows; the Calculation column can be
 * left out here (`withCalc: false`) or hidden for good in Settings > Report design.
 */
// Scope the light palette to petty cash, including embedded previews.
const pettyStyle = `<style data-petty-light>
.sjmr-rp.pc-report{background:white;color:#172e43;color-scheme:light;--ink:#142e45;--sea:#086e72;--rule:#cedae1}
.pc-report .rp-bar{display:none}
.pc-report .rp-head{align-items:center;border-bottom:1.6pt solid var(--sea);padding-bottom:10px;margin-bottom:13px}
.pc-report .co{min-width:0;overflow-wrap:anywhere;gap:16px;align-items:center}
.pc-report .co img{height:74px;width:68px}
.pc-report .co-name{text-wrap:balance;font-size:13pt;line-height:1.3;margin-bottom:4px;color:var(--ink)}
.pc-report .co-line{display:inline-block;max-width:100%;font-size:8.5pt}
.pc-report .co-line{margin-right:12px}
.pc-report .printed{line-height:1.8}
.pc-report .pc-title{display:flex;justify-content:space-between;align-items:baseline;gap:12px}
.pc-report h1{font-size:21pt;letter-spacing:-.035em;line-height:1.2;margin:0 0 8px;color:var(--ink)}
.pc-report .pc-title strong{font-size:13pt;color:var(--sea)}
.pc-report .pc-info{display:grid;grid-template-columns:1.25fr 1.65fr .65fr 1fr;gap:12px;margin:7px 0 13px}
.pc-report .pc-info div:last-child{text-align:right}
.pc-report .pc-info dt,.pc-report table.pc-sum th,.pc-report .tile .l{font-size:8pt;letter-spacing:.065em;text-transform:uppercase;color:#50687b;font-weight:600}
.pc-report .pc-info dd{margin:4px 0 0;font-size:10pt;font-weight:600;overflow-wrap:anywhere}
.pc-report .tiles{grid-template-columns:repeat(3,1fr);gap:0;margin:20px 0}
.pc-report .tile{border:0;border-radius:0;background:#f3f6f9;padding:14px 16px}
.pc-report .tile .v{font-size:15pt}
.pc-report .tile:last-child,.pc-report .tile:last-child .v{background:#e3f3f1;color:#065c60}
.pc-report table thead{display:table-header-group}
.pc-report table tfoot{display:table-row-group;break-inside:avoid}
.pc-report table tr{break-inside:avoid}
.pc-report table th,.pc-report table td{border:0;border-bottom:.5pt solid var(--rule);padding:10px 6px}
.pc-report table th,.pc-report table tfoot td{background:#eff4f7;color:var(--ink);box-shadow:none}
.pc-report table td{font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.pc-report table tbody tr:nth-child(even) td{background:#fafcfd}
.pc-report table tfoot tr:last-child td{border-bottom:1pt solid var(--sea)}
.pc-report table.pc-sum{margin:0 0 16px;break-inside:avoid}
.pc-report table.pc-sum th,.pc-report table.pc-sum td{background:#f2f6f9;text-align:left;border:0;padding:9px 0 0 12px}
.pc-report table.pc-sum td{padding:2px 4px 9px 12px;font-size:13pt;line-height:1.2;font-weight:700}
.pc-report table.pc-sum tr>*:last-child{background:#e0f3ef;color:#075d60}
.pc-report .pc-log{font-size:12pt;color:var(--ink);margin:0 0 10px;break-after:avoid}
.pc-report table.pc-main td,.pc-report table.pc-main th{padding:6px 3px}
.pc-report table.pc-main tbody:has(tr:nth-child(11)) td{padding-block:5px}
.pc-report table.pc-main tbody tr:last-child{break-after:avoid}
.pc-report table.pc-main th{font-size:8.2pt}
.pc-report table.pc-main td.num,.pc-report table.pc-main th.num{white-space:normal;overflow-wrap:anywhere}
.pc-report table.pc-main tr.open td{background:white;font-style:normal;color:#516a7b}
.pc-report table.pc-main tfoot td{background:white;border-top:1pt solid #a3b7c2}
.pc-report table.pc-main tr.carry td{padding:7px 4px;color:#075d60;background:#eaf6f4;border-top:0}
.pc-report table.pc-main tr.pc-payment{break-after:avoid}
.pc-report table.pc-main tr.pc-payment td{border-bottom:0;background:#f3f8fa}
.pc-report table.pc-main.pc-compact tbody tr td{padding-block:3px;border-bottom:.5pt solid var(--rule)}
.pc-report table.pc-main.pc-compact tbody tr:not(.open) td:not(.num){white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pc-report table.pc-main tr:not(.open) td[colspan="2"]:not(.num){font-size:8pt;letter-spacing:-.015em}
.pc-report .pc-count{color:var(--sea);font-weight:600}
.pc-report table.pc-main tr.pc-breakdown td{padding:0 3px 7px;background:#f3f8fa}
.pc-report .pc-items{display:flex;flex-wrap:wrap;gap:4px 0;border-left:2px solid #66ada9;font-size:8.5pt}
.pc-report .pc-item{display:flex;align-items:baseline;justify-content:space-between;gap:4px;flex:0 1 auto;min-width:0;max-width:100%;padding:1px 4px;break-inside:avoid}
.pc-report .pc-item+.pc-item{border-left:.5pt solid #ccdce1}
.pc-report .pc-item>div{min-width:0;overflow-wrap:anywhere}
.pc-report .pc-item span{color:#56707f}
.pc-report .pc-item i{font-style:normal;color:#56707f;font-size:7.8pt;margin-left:3px}
.pc-report td.num.pc-neg{color:#c62828;font-weight:700}
.pc-report .pc-auto{display:block}
.pc-report table.pc-main td[colspan="2"] .pc-auto{font-size:9.5pt;letter-spacing:0}
.pc-report .pc-sub{display:block;font-size:7.8pt;color:#56707f;overflow-wrap:anywhere}
.pc-report .pc-warn{color:#c62828;font-size:8.5pt;margin:6px 0 0}
.pc-report h2.pc-sumhead{font-size:12pt;color:var(--ink);margin:16px 0 6px;break-after:avoid}
.pc-report table.pc-exp{width:62%;table-layout:auto;break-inside:avoid}
.pc-report table.pc-exp th,.pc-report table.pc-exp td{padding:5px 6px}
.pc-report table.pc-exp :is(th,td):not(:first-child){text-align:right;white-space:nowrap}
.pc-report table.pc-exp tr.tot td{font-weight:700;border-top:1pt solid #a3b7c2;background:white}
.pc-report .pc-item b{font-weight:600;flex-shrink:0;max-width:55%}
.pc-report table.pc-bills tr>:is(:nth-child(4),:nth-child(5),:nth-child(6)){text-align:right}
.pc-report + section.sjmr-rp table :is(th,td){background:white;border:none;padding:0 0 6px;color:#263e52}
.pc-report + section.sjmr-rp table th{font-size:12pt;color:#142e45}
.pc-report + section.sjmr-rp table tr:last-child td{font-size:8.5pt;padding-right:12px}
.pc-report + section.sjmr-rp table tr:last-child td:before{content:"";display:block;border-top:.7pt solid #8199a8;width:92%;margin:55px 0 7px}
</style>`;

export function lightPettyReport(html: string) {
  const marked = html.replace('<article class="sjmr-rp">', '<article class="sjmr-rp pc-report">');
  return marked.includes("</head>") ? marked.replace("</head>", pettyStyle + "</head>") : marked + pettyStyle;
}

export function pettyCashPack(
  sheet: { range?: {from:string; to:string}; personName: string; month: string; monthLabel: string; carried: number; rows: PettySheetRow[]; received: number; paid: number; closing: number; posted?: string },
  opts: { compact?: boolean; withCalc: boolean; currency: string; company: StatementCompany; design?: ReportDesign; summary?: boolean },
) {
  const design = opts.design ?? activeReportDesign();
  const range = sheet.range;
  const openingLabel = range ? `Opening balance on ${designDate(range.from, design)}` : `Balance brought forward from ${monthName(sheet.month, -1)}`;
  const closingLabel = range ? `Closing balance on ${designDate(range.to, design)}` : `Closing balance carried forward to ${monthName(sheet.month, 1)}`;
  const list: TableRow[] = [
    { date: "", time: "", description: openingLabel, calc: "", expense: "", received: "", paid: "", balance: sheet.carried, rowKind: "open" },
    ...sheet.rows.map((r, i) => ({ rowKind: r.split && r.split.length > 1 ? `pc-split-${i}` : `pc-row-${i}`, date: r.date, time: r.time || "", description: r.description, calc: r.calc, expense: r.kind === "RECEIVED" || r.kind === "RETURNED" ? "" : r.expense, received: r.received || "", paid: r.paid || "", balance: r.balance })),
  ];
  // Keep the statement columns stable across months, including blank times and calculations.
  const ids = ["date", "time", "description", ...(opts.withCalc ? ["calc"] : []), "expense", "received", "paid", "balance"];
  const extra = opts.withCalc && sheet.rows.some(r=>!r.description?.trim() && r.calc?.length > 23) ? 5 : 0;
  const weight: Record<string, number> = { date: 12, time: 7, description: 18 + extra, calc: 12, expense: 22 - extra, received: 12, paid: 12, balance: 12 };
  const sum = ids.reduce((t, id) => t + weight[id], 0);
  const widths = Object.fromEntries(ids.map((id) => [id, Math.round((weight[id] * 1000) / sum) / 10]));
  const pack = tablePack({
    reportKey: "petty-cash",
    title: "Petty cash statement",
    period: `${sheet.personName} · ${sheet.monthLabel}`,
    basis: range ? "Date range" : sheet.posted ? `Posted to the accounts as ${sheet.posted}` : "Not posted to the accounts",
    company: opts.company,
    currency: opts.currency,
    rows: list,
    totals: { description: `Total for ${sheet.monthLabel}`, received: sheet.received, paid: sheet.paid, balance: sheet.closing },
    onlyColumns: ids,
    widths,
    excel: { name: "Petty cash", title: `Petty cash · ${sheet.personName}`, subtitle: sheet.monthLabel, file: `Petty-cash-${sheet.personName.replace(/[^A-Za-z0-9]+/g, "-")}-${range ? range.from + "-" + range.to : sheet.month}` },
    design: opts.design,
  });
  // Fix 824: long sums and descriptions wrap inside their own column, the dates and amounts stay on one line,
  // and the Month total prints once at the end instead of at the foot of every page.
  const shown = pack.columns.map((c) => c.id);

  const money = (n: number) => designMoney(n, opts.currency, "total", design);
  const wrap = ["description", "calc", "expense"].filter((id) => shown.includes(id)).map((id) => `.sjmr-rp table.pc-main td:nth-child(${shown.indexOf(id) + 1})`);
  const style = `<style data-petty-print="">.pc-report table.pc-main,.pc-report table.pc-sum{table-layout:fixed}${wrap.length ? `${wrap.join(",")}{overflow-wrap:anywhere;word-break:normal}` : ""}`
    + `${shown.includes("date") ? `.pc-report table.pc-main tbody tr:not(.open) td:nth-child(${shown.indexOf("date") + 1}){white-space:nowrap}` : ""}</style>`;
  const [y, m] = sheet.month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const info = `<div class="pc-title"><h1>Petty cash statement</h1><strong>${escapeHtml(sheet.monthLabel)}</strong></div><dl class="pc-info">`
    + [["Cash holder", sheet.personName], ["Period", `${designDate(range?.from ?? `${sheet.month}-01`, design)} to ${designDate(range?.to ?? `${sheet.month}-${String(last).padStart(2, "0")}`, design)}`],
      ["Currency", opts.currency], ["Status", range ? "Date range" : sheet.posted ? `Posted ${sheet.posted}` : "Not posted"]]
      .map(([a, b]) => `<div><dt>${escapeHtml(a)}</dt><dd>${escapeHtml(b)}</dd></div>`).join("") + "</dl>";
  const summary = `<table class="pc-sum"><thead><tr><th>Brought forward</th><th>Received</th><th>Paid</th><th>Closing balance</th></tr></thead>`
    + `<tbody><tr><td>${money(sheet.carried)}</td><td>${money(sheet.received)}</td><td>${money(sheet.paid)}</td><td>${money(sheet.closing)}</td></tr></tbody></table>`;
  const carry = `<tr class="carry"><td colspan="${shown.length - 1}">${escapeHtml(closingLabel)} (${escapeHtml(opts.currency)})</td><td class="num">${money(sheet.closing)}</td></tr>`;
  // Merge only the label cells in the standard column order. Custom layouts keep their original cells.
  const firstAmount = shown.indexOf("received");
  const standard = firstAmount > 0 && shown.slice(firstAmount).join() === "received,paid,balance" && shown.includes("description");
  // Use saved line amounts, never infer them from calculation text or repeat the payment.
  const transaction = (kind:string,cells:string,index = -1) => {
    const row = sheet.rows[index];
    const columns = cells.split("</td>");
    const description = shown.indexOf("description"), calc = shown.indexOf("calc"), balance = shown.indexOf("balance");
    // Fix 841: a minus balance is red, so the reviewer sees money spent before it was received.
    if (row && balance >= 0 && row.balance < 0) columns[balance] = columns[balance].replace(/^<td class="num"/, '<td class="num pc-neg"');
    const empty = description >= 0 && /^<td[^>]*>$/.test(columns[description]);
    // Fix 841: no description typed: print what the row is; a received or returned row names the cash account under it.
    const auto = row && empty ? pettyAutoDescription(row) : "";
    if (empty && calc >= 0 && Math.abs(description - calc) === 1 && !/^<td[^>]*>$/.test(columns[calc])) {
      const sum = columns[calc].replace(/^<td[^>]*>/, "");
      const merged = auto ? `<td colspan="2"><span class="pc-auto">${escapeHtml(auto)}</span><span class="pc-sub">${sum}</span>` : columns[calc].replace("<td ", '<td colspan="2" ');
      columns.splice(Math.min(description, calc), 2, merged);
    } else if (auto) {
      columns[description] = `${columns[description]}${escapeHtml(auto)}`;
    }
    return `<tr class="${kind}">${columns.join("</td>")}</tr>`;
  };
  const splitRow = (_original: string, index: string, cells: string) => {
    const items = sheet.rows[Number(index)]?.split;
    const expense = shown.indexOf("expense");
    if (!items || expense < 0) return transaction("pc-entry",cells,Number(index));
    const columns = cells.split("</td>");
    columns[expense] = `<td class="pc-count">Split · ${items.length} items`;
    const payment = transaction("pc-payment", columns.join("</td>"),Number(index));
    if (opts.compact) return payment;
    const lines = items.map((item) => {
      const note = item.note?.trim();
      const sum = item.calc?.trim();
      return `<div class="pc-item"><div>${escapeHtml(note || item.name)}</div><b>${designMoney(item.amount, opts.currency, "detail", design)}</b>${sum ? `<i>(${escapeHtml(sum)})</i>` : ""}</div>`;
    }).join("");
    // Keep the breakdown within the contiguous non-money columns around Expense, even after reordering.
    const textColumn = (index: number) => ["date", "time", "description", "calc", "expense"].includes(shown[index]);
    let start = expense, end = expense + 1;
    while (textColumn(start - 1)) start--;
    while (textColumn(end)) end++;
    const before = "<td></td>".repeat(start);
    const after = "<td></td>".repeat(shown.length - end);
    return `${payment}<tr class="pc-breakdown">${before}<td colspan="${end - start}"><div class="pc-items">${lines}</div></td>${after}</tr>`;
  };
  // Fix 841: one warning line when the balance went below zero, and the money paid out by expense.
  const firstNeg = sheet.rows.find((r) => r.balance < 0);
  const warn = firstNeg ? `<p class="pc-warn">The balance went below zero on ${escapeHtml(designDate(firstNeg.date, design))}${firstNeg.time ? ` at ${escapeHtml(firstNeg.time)}` : ""}: money was spent before it was received.</p>` : "";
  // The Excel file is the same for the compact and the full statement; only the printed page leaves the summary out when compact.
  const excelSpend = opts.summary === false ? [] : pettyExpenseSummary(sheet.rows);
  const spend = opts.compact ? [] : excelSpend;
  const spendTotal = spend.reduce((s, r) => s + r.amount, 0);
  const spendTable = spend.length ? `<h2 class="pc-sumhead">Expense summary</h2><table class="pc-exp"><thead><tr><th>Expense</th><th>Items</th><th>Amount</th><th>Share</th></tr></thead><tbody>`
    + spend.map((r) => `<tr><td>${escapeHtml(r.name)}</td><td>${r.items}</td><td>${designMoney(r.amount, opts.currency, "detail", design)}</td><td>${Math.round(r.share)}%</td></tr>`).join("")
    + `<tr class="tot"><td>Total paid</td><td>${spend.reduce((s, r) => s + r.items, 0)}</td><td>${designMoney(spendTotal, opts.currency, "detail", design)}</td><td>100%</td></tr></tbody></table>` : "";
  const afterTable = warn + spendTable;
  // Fix 842: the same summary as a second Excel sheet, so the PDF and the Excel file match.
  const excelTotal = excelSpend.reduce((s, r) => s + r.amount, 0);
  if (excelSpend.length) pack.sheets.push(designSheet("petty-expenses", ["expense", "entries", "amount", "share"],
    [...excelSpend.map((r) => [r.name, r.items, r.amount, Math.round(r.share * 10) / 10] as Cell[]), ["Total paid", excelSpend.reduce((s, r) => s + r.items, 0), excelTotal, 100]],
    { name: "Expense summary", title: `Expense summary · ${sheet.personName}`, subtitle: sheet.monthLabel, company: opts.company.company_name, design }));
  const restyle = (html: string) => html
    .replace(/<h1>[\s\S]*?<\/h1>(<p class="sub">[\s\S]*?<\/p>)?(<p class="note">[\s\S]*?<\/p>)?/, () => `${info}${summary}<h2 class="pc-log">Transactions</h2>`)
    .replace(/<table>(<thead>)/, opts.compact ? '<table class="pc-main pc-compact">$1' : '<table class="pc-main">$1')
    .replace(/<tr class="pc-row-(\d+)">([\s\S]*?)<\/tr>/g, (_,index:string,cells:string)=>transaction("pc-entry",cells,Number(index)))
    .replace(/<tr class="pc-split-(\d+)">([\s\S]*?)<\/tr>/g, splitRow)
    .replace(/(<tr class="open">|<tfoot><tr>)([\s\S]*?)(?=<\/tr>)/g, (row, start, cells) => {
      if (!standard) return row;
      const label = start.includes("open") ? openingLabel : `Total for ${sheet.monthLabel}`;
      return `${start}<td colspan="${firstAmount}">${escapeHtml(label)}</td>${cells.split("</td>").slice(firstAmount).join("</td>")}`;
    })
    .replace(/<\/tfoot>/, () => `${carry}</tfoot>`)
    .replace(/(<\/tfoot><\/table>)/, (end) => `${end}${afterTable}`);
  pack.fullHtml = lightPettyReport(restyle(pack.fullHtml).replace(/<\/head>/i, `${style}</head>`));
  pack.html = lightPettyReport(`${style}${restyle(pack.html)}`);
  pack.article = pack.html;
  return pack;
}
/** Fix 826: "December 2026" for the month, or the month before (-1) or after (1). */
function monthName(month: string, offset = 0) {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return month;
  return new Date(Date.UTC(y, m - 1 + offset, 1)).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** Fix 789: one person's month, expense by expense (print, PDF and Excel). */
export function pettyExpensePack(
  sheet: { personName: string; month: string; monthLabel: string; received: number; paid: number; closing: number; posted?: string; rows: Array<{ name: string; entries: number; amount: number; share: number }> },
  opts: { currency: string; company: StatementCompany; design?: ReportDesign },
) {
  const list: TableRow[] = sheet.rows.map((r) => ({ expense: r.name, entries: r.entries, amount: r.amount, share: r.share.toFixed(1) }));
  const pack = tablePack({
    reportKey: "petty-expenses",
    title: `Petty cash by expense · ${sheet.personName}`,
    period: sheet.monthLabel,
    basis: sheet.posted ? `Posted to the accounts as ${sheet.posted}` : "Not posted to the accounts",
    company: opts.company,
    currency: opts.currency,
    rows: list,
    totals: { expense: "Total spent", entries: sheet.rows.reduce((s, r) => s + r.entries, 0), amount: sheet.paid },
    tiles: [
      { label: "Spent", value: sheet.paid, money: true },
      { label: "Received", value: sheet.received, money: true },
      { label: "Balance", value: sheet.closing, money: true },
    ],
    excel: { name: "By expense", title: `Petty cash by expense · ${sheet.personName}`, subtitle: sheet.monthLabel, file: `Petty-cash-by-expense-${sheet.personName.replace(/[^A-Za-z0-9]+/g, "-")}-${sheet.month}` },
    design: opts.design,
  });
  pack.fullHtml = lightPettyReport(pack.fullHtml);
  pack.html = pack.article = lightPettyReport(pack.html);
  return pack;
}
