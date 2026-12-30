import { formatCurrency, formatDate } from "@/lib/utils";
import { escapeHtml, type StatementCompany } from "@/lib/statement-layout";
import { formatAmount } from "@/lib/amount-format";
import { money } from "@/lib/money";
import { vat201CellText, type Vat201Box, type Vat201Cell } from "@/lib/vat201";
import { REPORT_PRINT_CSS, type ExcelSheet } from "@/lib/report-export";
import { activeReportDesign, expandFooter, fontStack, reportUser, type ReportDesign } from "@/lib/report-design";
import type { vat201Report } from "@/lib/server/vat201";

type Report = Awaited<ReturnType<typeof vat201Report>>;

/** Fix 743: the page, colour, font and footer follow Settings > Report design; the return layout itself stays as the FTA form. */
function vat201Css(design: ReportDesign, footerLeft: string): string {
  const ac = design.look.accent;
  const paper = design.page.paper;
  const pageNo = design.footer.pages === "none" ? "" : design.footer.pages === "x" ? `"Page " counter(page)` : `"Page " counter(page) " of " counter(pages)`;
  const boxFont = `font: 7pt ${fontStack(design.look.font)}; color: #627586;`;
  const left = footerLeft ? `@bottom-left { content: "${footerLeft.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]+/g, " ").replace(/[<>&]/g, (ch) => `\\${ch.charCodeAt(0).toString(16)} `)}"; ${boxFont} }` : "";
  const right = pageNo ? `@bottom-right { content: ${pageNo}; ${boxFont} }` : "";
  return `
@page vat201 {
  size: ${paper}; margin: ${design.page.marginTopMm}mm ${design.page.marginSideMm}mm ${design.page.marginBottomMm}mm;
  ${left} ${right}
}
.vat201-document { page: vat201; color: #253644; font: 8.6pt/1.3 dirham, ${fontStack(design.look.font)}; }
.vat201-document .vat201-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 6mm; border-bottom: .5pt solid #ced7dc; padding-bottom: 3mm; margin-bottom: 6mm; }
.vat201-document .vat201-company { flex: 1; min-width: 0; }
.vat201-document .vat201-company strong { display: block; font-size: 12pt; line-height: 1.25; }
.vat201-document .vat201-contact { margin-top: 2mm; color: #627586; font-size: 8pt; line-height: 1.4; }
.vat201-document .vat201-period { flex: 0 0 auto; max-width: 43%; background: #f5f7f8; padding: 2.5mm 3mm; border-radius: 1mm; text-align: right; font-size: 8pt; }
.vat201-document .vat201-period strong { display: block; color: ${ac}; font-size: 12pt; margin-bottom: 1mm; }
.vat201-document h1 { font-size: 18pt; margin: 0 0 2mm; line-height: 1.2; }
.vat201-document h2 { font-size: 11pt; text-transform: none; letter-spacing: normal; line-height: 1.3; margin: 0 0 3mm; }
.vat201-document p { margin: 0 0 3mm; }
.vat201-document .vat201-muted { color: #627586; font-size: 8pt; }
.vat201-document .vat201-group { margin-top: 5mm; }
.vat201-document table { width: 100%; table-layout: fixed; border-collapse: collapse; margin: 0; }
.vat201-document th, .vat201-document td { padding: 1.4mm 2mm; border-bottom: .35pt solid #ced7dc; vertical-align: middle; font-size: 8pt; line-height: 1.3; overflow-wrap: break-word; }
.vat201-document th { text-transform: none; letter-spacing: normal; background: #f0f4f6; color: #253644; font-weight: 700; border-top: .5pt solid #ced7dc; border-bottom: .65pt solid ${ac}; }
.vat201-document .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; overflow-wrap: normal; }
.vat201-document th.num { white-space: normal; }
.vat201-document .vat201-date, .vat201-document .vat201-box { white-space: nowrap; overflow-wrap: normal; }
.vat201-document .vat201-unavailable { color: #627586; font-size: 8pt; text-align: center; white-space: normal; }
.vat201-document .vat201-total td { font-weight: 700; border-top: .65pt solid ${ac}; }
.vat201-document .vat201-net { display: flex; justify-content: space-between; gap: 6mm; border: .5pt solid #ced7dc; border-radius: 1.5mm; padding: 3mm; margin: 6mm 0 4mm; break-inside: avoid; page-break-inside: avoid; }
.vat201-document .vat201-net h2 { color: ${ac}; font-size: 10pt; }
.vat201-document .vat201-net-lines { flex: 1; }
.vat201-document .vat201-net-line { display: flex; justify-content: space-between; gap: 5mm; margin-top: 2mm; }
.vat201-document .vat201-payable { text-align: right; align-self: center; }
.vat201-document .vat201-payable strong { display: block; font-size: 20pt; color: ${ac}; margin: 1mm 0; }
.vat201-document .vat201-detail, .vat201-document .vat201-review { break-before: page; page-break-before: always; }
.vat201-document thead { display: table-header-group; }
.vat201-document tr { break-inside: avoid; page-break-inside: avoid; }
.vat201-document .vat201-detail th, .vat201-document .vat201-detail td { padding-top: 1.15mm; padding-bottom: 1.15mm; }
.vat201-document th.vat201-schedule-head { padding: 0 0 3mm; border: 0; background: transparent; text-align: left; font-weight: normal; }
.vat201-document .vat201-schedule-head h2 { font-size: 15pt; margin-bottom: 2mm; }
.vat201-document .vat201-schedule-note { font-size: 8pt; color: #627586; padding-top: 4mm; }
.vat201-document .vat201-notes { font-size: 8pt; color: #627586; }
.vat201-document .vat201-notes p { margin-bottom: 2mm; }
`;
}

export function vat201Pack(data: Report, period: string, contact?: StatementCompany, design: ReportDesign = activeReportDesign()): { title: string; file: string; sheets: ExcelSheet[]; html: string; fullHtml: string; article: string } {
  const user = reportUser();
  const footerLeft = design.footer.text.trim() ? expandFooter(design.footer.text, { company: data.company.company_name || "", report: "UAE VAT 201 Return Report", period, user, date: new Date().toLocaleDateString("en-GB") }) : "";
  const printedLine = [design.header.printedOn ? `Printed on ${new Date().toLocaleString("en-GB")}` : "", design.header.printedBy && user ? `Printed by ${user}` : ""].filter(Boolean).join(" · ");
  const amount = (value: number) => escapeHtml(formatAmount(value, data.company.currency || "AED"));
  const currency = (value: number) => escapeHtml(formatCurrency(value, data.company.currency || "AED", "total"));
  const cell = (value: Vat201Cell) => value.kind === "amount" ? amount(value.value) : escapeHtml(vat201CellText(value));
  const companyHeader = () => `<header class="vat201-head"><div class="vat201-company"><strong>${escapeHtml(data.company.company_name)}</strong><div class="vat201-contact">${escapeHtml(data.company.address || "")}<br/>TRN ${escapeHtml(data.company.vat_trn)}${contact?.phone ? `<br/>${escapeHtml(contact.phone)}` : ""}${contact?.email ? ` · ${escapeHtml(contact.email)}` : ""}</div></div><div class="vat201-period"><strong>UAE VAT 201</strong>${escapeHtml(period)}${printedLine ? `<br/><span class="vat201-muted">${escapeHtml(printedLine)}</span>` : ""}</div></header>`;
  const rows = data.boxes.map((row) => [row.box, row.label, vat201CellText(row.amount), vat201CellText(row.vat), vat201CellText(row.adjustment)]);
  const boxRows = (boxes: Vat201Box[]) => boxes.map(row => {
    const unavailable = [row.amount, row.vat, row.adjustment].every(value => value.kind === "unavailable");
    return `<tr><td class="vat201-box">${escapeHtml(row.box)}</td><td>${escapeHtml(row.label)}</td>${unavailable ? `<td colspan="3" class="vat201-unavailable">${cell(row.amount)}</td>` : [row.amount, row.vat, row.adjustment].map(value => `<td class="${value.kind === "unavailable" ? "vat201-unavailable" : "num"}">${cell(value)}</td>`).join("")}</tr>`;
  }).join("");
  const boxTable = (boxes: Vat201Box[], input: boolean) => `<table><colgroup><col style="width:7%"/><col style="width:43%"/><col style="width:17%"/><col style="width:16%"/><col style="width:17%"/></colgroup><thead><tr><th>Box</th><th>Description</th><th class="num">Amount (AED)</th><th class="num">${input ? "Recoverable VAT" : "VAT"}<br/>(AED)</th><th class="num">Adjustment<br/>(AED)</th></tr></thead><tbody>${boxRows(boxes)}<tr class="vat201-total" aria-label="Box ${input ? "11" : "8"} total"><td class="vat201-box">${input ? "11" : "8"}</td><td>Total ${input ? "inputs" : "outputs"}</td><td class="num">${amount(input ? data.inputAmount : data.outputAmount)}</td><td class="num">${amount(input ? data.a3 : data.a1)}</td><td class="num">${amount(input ? data.a4 : data.a2)}</td></tr></tbody></table>`;
  const detailHeaders = ["Date", "Document", "Customer / Supplier", "Taxable (AED)", "VAT (AED)", "Total incl. VAT (AED)"];
  const details = data.boxes.filter(row => row.sources?.length).map(row => {
    const sourceRows = row.sources.map(source => [source.date, source.docNo, source.party, source.taxable, source.vat, money(source.taxable + source.vat)]);
    const taxable = money(row.sources.reduce((sum, source) => sum + source.taxable, 0));
    const vat = money(row.sources.reduce((sum, source) => sum + source.vat, 0));
    const total = money(row.sources.reduce((sum, source) => sum + money(source.taxable + source.vat), 0));
    return { box: row.box, label: row.label, rows: sourceRows, totals: ["Total", "", "", taxable, vat, total], party: row.box === "9" || row.box === "10" ? "Supplier" : "Customer" };
  });
  const detailHtml = details.map(section => `<section class="vat201-detail" data-box="${escapeHtml(section.box)}"><table><colgroup><col style="width:10.5%"/><col style="width:11%"/><col style="width:42.5%"/><col style="width:12%"/><col style="width:10.5%"/><col style="width:13.5%"/></colgroup><thead><tr><th colspan="6" class="vat201-schedule-head">${companyHeader()}<h2>Box ${escapeHtml(section.box)} · ${escapeHtml(section.label)}</h2><p class="vat201-muted">${escapeHtml(period)} · All amounts in AED</p></th></tr><tr>${detailHeaders.map((header, index) => `<th${index >= 3 ? ' class="num"' : ""}>${escapeHtml(index === 2 ? section.party : header)}</th>`).join("")}</tr></thead><tbody>${section.rows.map(row => `<tr>${row.map((value, index) => `<td${index >= 3 ? ' class="num"' : index === 0 ? ' class="vat201-date"' : ""}>${index >= 3 ? amount(Number(value)) : escapeHtml(index === 0 ? formatDate(String(value)) : String(value))}</td>`).join("")}</tr>`).join("")}<tr class="vat201-total"><td colspan="3">Total</td>${section.totals.slice(3).map(value => `<td class="num">${amount(Number(value))}</td>`).join("")}</tr></tbody></table><p class="vat201-schedule-note">${section.rows.length} documents · Reconciles to Box ${escapeHtml(section.box)} in the return summary.</p></section>`).join("");
  const reviewRows = data.review.map(row => `<tr><td class="vat201-date">${escapeHtml(formatDate(row.date))}</td><td>${escapeHtml(row.docNo)}</td><td>${escapeHtml(row.party)}</td><td>${escapeHtml(row.reason)}</td><td class="num">${amount(row.taxable)}</td><td class="num">${amount(row.vat)}</td></tr>`).join("");
  const title = `UAE VAT 201 Return Report · ${period}`;
  const html = `<style>${vat201Css(design, footerLeft)}</style><article class="vat201-document">${companyHeader()}<section class="vat201-summary"><h1>VAT return summary</h1><p class="vat201-muted">Reporting period ${escapeHtml(period)}</p><section class="vat201-group"><h2>VAT on Sales and All Other Outputs</h2>${boxTable(data.boxes.filter(row => row.box !== "9" && row.box !== "10"), false)}</section><section class="vat201-group"><h2>VAT on Expenses and All Other Inputs</h2>${boxTable(data.boxes.filter(row => row.box === "9" || row.box === "10"), true)}</section><section class="vat201-net"><div class="vat201-net-lines"><h2>NET VAT DUE</h2><div class="vat201-net-line"><span>Box 12 · Output VAT (A1 + A2)</span><b>${currency(data.a5)}</b></div><div class="vat201-net-line"><span>Box 13 · Recoverable VAT (A3 + A4)</span><b>${currency(data.a6)}</b></div></div><div class="vat201-payable"><span class="vat201-muted">Box 14 · A5 − A6</span><strong>${currency(data.a7)}</strong><b>${data.a7 < -0.004 ? "Reclaimable" : "Payable"}</b></div></section><div class="vat201-notes"><p>${escapeHtml(data.status)}. ${escapeHtml(data.rangeLabel)}</p><p>${escapeHtml(data.basis)}</p></div></section>${detailHtml}${data.review.length ? `<section class="vat201-review">${companyHeader()}<h2>Unclassified / Review Required</h2><p class="vat201-muted">These documents are excluded from the boxes. The company default place is not used.</p><table><thead><tr><th>Date</th><th>Document</th><th>Party</th><th>Reason</th><th class="num">Taxable (AED)</th><th class="num">VAT (AED)</th></tr></thead><tbody>${reviewRows}</tbody></table></section>` : ""}</article>`;
  return {
    title,
    file: `uae-vat-201-${data.from}-${data.to}.xls`,
    sheets: [
      {
        name: "VAT 201",
        title: "UAE VAT 201 Return Report",
        subtitle: `${data.status} · ${period}`,
        headers: ["Box", "Description", "Amount AED", "VAT AED", "Adjustment AED"],
        rows: [
          ...rows,
          ["8", "Total outputs", data.outputAmount, `A1 ${data.a1.toFixed(2)}`, `A2 ${data.a2.toFixed(2)}`],
          ["11", "Total inputs", data.inputAmount, `A3 ${data.a3.toFixed(2)}`, `A4 ${data.a4.toFixed(2)}`],
          ["12", "A5 = A1 + A2", data.a5, "", ""],
          ["13", "A6 = A3 + A4", data.a6, "", ""],
          ["14", "A7 = A5 - A6", data.a7, "", ""],
        ],
      },
      ...details.map(section => ({ name: `Box ${section.box} details`, title: `Box ${section.box} · ${section.label}`, subtitle: period, headers: detailHeaders.map((header, index) => index === 2 ? section.party : header), rows: [...section.rows, section.totals] })),
      {
        name: "Review",
        title: "Unclassified / Review Required",
        headers: ["Date", "Document", "Party", "Reason", "Taxable", "VAT"],
        rows: data.review.map((row) => [row.date, row.docNo, row.party, row.reason, row.taxable, row.vat]),
      },
    ],
    html,
    article: html,
    fullHtml: `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>${escapeHtml(title)}</title><style>${REPORT_PRINT_CSS}</style></head><body><div class="report-doc">${html}</div></body></html>`,
  };
}
