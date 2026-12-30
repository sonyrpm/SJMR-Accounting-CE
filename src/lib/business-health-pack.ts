import { escapeHtml } from "@/lib/statement-layout";
import { kpiHtml, tableHtml } from "@/lib/report-html";
import { reportFrame, type ExcelSheet } from "@/lib/report-export";
import { designSheet } from "@/lib/list-packs";
import type { BusinessHealth } from "@/lib/server/business-health";
import { BAND_LABELS } from "@/lib/business-health";

/**
 * Fix 230: print / PDF and Excel of the Business Health report. Same figures as the screen, every text escaped.
 * One A4 page of the summary, the findings and the age bands; the Excel file carries every table.
 */

type Ctx = { company?: { company_name?: string; address?: string; phone?: string; vat_trn?: string; email?: string } | null; currency: string; taxWord: string; fmt: (n: number) => string };

const pct = (n: number | null) => (n === null ? "—" : `${n.toFixed(1)}%`);
const days = (n: number | null) => (n === null ? "—" : `${n} days`);
const change = (now: number, prev: number | null) => (prev && Math.abs(prev) > 0.004 ? `${now >= prev ? "+" : "−"}${Math.abs(Math.round(((now - prev) / Math.abs(prev)) * 1000) / 10)}%` : "—");

export function healthTitle(d: BusinessHealth) {
  return `Business Health ${d.from} to ${d.to}`;
}

export function healthPrintHtml(d: BusinessHealth, ctx: Ctx): string {
  const f = d.figures;
  const s = d.verdict;
  const kpis = kpiHtml([
    [`Net sales (${ctx.currency})`, `${ctx.fmt(f.netSales)} · ${change(f.netSales, f.prevNetSales)}`],
    ["Gross margin", `${pct(f.grossMargin)} (was ${pct(f.prevGrossMargin)})`],
    [`Net profit (${ctx.currency})`, `${ctx.fmt(f.netProfit)} · ${change(f.netProfit, f.prevNetProfit)}`],
    [`Cash & bank (${ctx.currency})`, ctx.fmt(f.cash)],
    [`Customers owe (${ctx.currency})`, `${ctx.fmt(f.receivables.total)} · ${ctx.fmt(f.receivables.overdue)} older than 30 days`],
    [`You owe suppliers (${ctx.currency})`, ctx.fmt(f.payables.total)],
    [`Stock at cost (${ctx.currency})`, `${ctx.fmt(f.inventory)} · ${ctx.fmt(f.slowStockValue)} slow`],
    [`${ctx.taxWord} payable (${ctx.currency})`, ctx.fmt(d.taxPayable)],
  ]);
  // amounts are already written by the screen's formatter, so the cells are right-aligned here
  const ageRow = (cells: string[], cls = "") => `<tr${cls}>${cells.map((c, i) => `<td${i ? ' class="num"' : ""}>${escapeHtml(c)}</td>`).join("")}</tr>`;
  const age = (title: string, a: BusinessHealth["receivables"]) =>
    `<h2>${escapeHtml(title)}</h2><table><thead><tr><th>Age</th><th class="num">Amount</th><th class="num">Documents</th></tr></thead><tbody>${a.bands.map((b) => ageRow([b.label, ctx.fmt(b.amount), String(b.count)])).join("")}</tbody><tfoot>${ageRow(["Total", ctx.fmt(a.total), String(a.docCount)], ' class="totals"')}</tfoot></table>`;
  const findings = d.findings.map((x) => `<div class="box-row"><span><b>${escapeHtml(x.title)}</b><br/><span class="muted">${escapeHtml(x.text)}</span></span><span>${escapeHtml(x.level === "ok" ? "OK" : x.level === "info" ? "Review" : x.level === "warn" ? "Watch" : "Problem")}</span></div>`).join("");
  const body = `
    <p><b>${escapeHtml(s.headline)}</b><br/><span class="muted">${escapeHtml(s.text)}</span></p>
    <p class="muted">${escapeHtml(d.from)} to ${escapeHtml(d.to)}, compared with ${escapeHtml(d.prevFrom)} to ${escapeHtml(d.prevTo)}. Net sales and profit exclude tax.</p>
    ${kpis}
    <h2>Working capital (last 90 days)</h2>
    ${tableHtml(["Measure", "Value"], [["Customers pay in", days(d.wc.dso)], ["You pay suppliers in", days(d.wc.dpo)], ["Stock sits for", days(d.wc.dio)], ["Cash conversion cycle", days(d.wc.ccc)], ["Current ratio", d.wc.currentRatio === null ? "—" : String(d.wc.currentRatio)], ["Cash covers costs for", days(d.wc.cashCoverDays)]])}
    <h2>What to look at</h2>${findings}
    ${age("Who owes you, by age of the invoice", d.receivables)}
    ${age("Who you owe, by age of the bill", d.payables)}
    <p class="muted">${d.notes.map(escapeHtml).join(" ")}</p>`;
  // Fix 746: the colour bar, company block, Printed on / by and footer come from Settings > Report design
  return reportFrame(healthTitle(d), ctx.company, body, { currency: ctx.currency, period: `${d.from} – ${d.to}` });
}

export function healthSheets(d: BusinessHealth, ctx: Ctx): ExcelSheet[] {
  const f = d.figures;
  const sub = `${d.from} to ${d.to} compared with ${d.prevFrom} to ${d.prevTo}. Currency ${ctx.currency}.`;
  return [
    {
      name: "Summary",
      title: "Business Health",
      subtitle: sub,
      headers: ["Measure", "This period", "Previous period"],
      rows: [
        ["Net sales", f.netSales, f.prevNetSales ?? ""],
        ["Cost of sales", f.cogs, f.prevCogs ?? ""],
        ["Gross margin %", f.grossMargin ?? "", f.prevGrossMargin ?? ""],
        ["Net profit", f.netProfit, f.prevNetProfit ?? ""],
        ["Cash & bank", f.cash, ""],
        ["Customers owe", f.receivables.total, ""],
        ["Customers owe, older than 30 days", f.receivables.overdue, ""],
        ["You owe suppliers", f.payables.total, ""],
        ["Stock at cost", f.inventory, ""],
        ["Stock with no sale in 90 days", f.slowStockValue, ""],
        [`${ctx.taxWord} payable`, d.taxPayable, ""],
        ["Days customers take to pay", f.wc.dso ?? "", ""],
        ["Days you take to pay suppliers", f.wc.dpo ?? "", ""],
        ["Days stock sits", f.wc.dio ?? "", ""],
        ["Cash conversion cycle (days)", f.wc.ccc ?? "", ""],
        ["Current ratio", f.wc.currentRatio ?? "", ""],
        ["Days of costs covered by cash", f.wc.cashCoverDays ?? "", ""],
      ],
    },
    designSheet("health-trend", ["month", "netSales", "gross", "net", "margin"], d.trend.map((t) => [t.label, t.netSales, t.gross, t.net, t.margin ?? ""]), { name: "Trend", title: "Six-month trend", subtitle: sub, company: ctx.company?.company_name }),
    designSheet("health-receivables", ["age", "amount", "count"], d.receivables.bands.map((b, i) => [BAND_LABELS[i] || b.label, b.amount, b.count]), { name: "Receivables", title: "Customers owe, by age", subtitle: "Age counted from the invoice date.", company: ctx.company?.company_name }),
    designSheet("health-payables", ["age", "amount", "count"], d.payables.bands.map((b, i) => [BAND_LABELS[i] || b.label, b.amount, b.count]), { name: "Payables", title: "You owe, by age", subtitle: "Age counted from the bill date.", company: ctx.company?.company_name }),
    designSheet("health-findings", ["level", "finding", "detail", "facts"], d.findings.map((x) => [x.level, x.title, x.text, x.evidence.join(" · ")]), { name: "Findings", title: "What to look at", subtitle: sub, company: ctx.company?.company_name }),
    designSheet("health-outlook", ["date", "direction", "party", "amount"], [...d.outlook.payable.map((x) => [x.date, "Payable cheque", x.party, -x.amount]), ...d.outlook.receivable.map((x) => [x.date, "Receivable cheque", x.party, x.amount])], { name: "Next 30 days", title: "Next 30 days, recorded items only", subtitle: `${d.outlook.from} to ${d.outlook.to}. Cheques already entered in the books; not a forecast.`, company: ctx.company?.company_name }),
  ];
}
