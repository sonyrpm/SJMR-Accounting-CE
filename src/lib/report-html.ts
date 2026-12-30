/**
 * HTML for the on-screen report packs, the print window and the PDF (Fix 93).
 * Every text value is escaped: customer, supplier and employee names, invoice numbers and tax numbers are typed by people,
 * and this HTML is put into the page (and into a same-origin print frame), so nothing here may pass markup through.
 */
import { formatCurrency } from "@/lib/utils";
import { escapeHtml } from "@/lib/statement-layout";

export function amt(n: number) {
  return n.toFixed(2);
}

export function tableHtml(headers: string[], rows: Array<Array<string | number>>, totals?: Array<string | number>) {
  const th = headers.map((h) => `<th${/total|vat|taxable|paid|balance|debit|credit|amount|cgst|sgst|igst|quantity/i.test(h) ? ' class="num"' : ""}>${escapeHtml(h)}</th>`).join("");
  const cell = (c: string | number) => (typeof c === "number" ? `<td class="num">${amt(c)}</td>` : `<td>${escapeHtml(c)}</td>`);
  const body = rows.map((r) => `<tr>${r.map(cell).join("")}</tr>`).join("");
  const foot = totals ? `<tr class="totals">${totals.map(cell).join("")}</tr>` : "";
  return `<table><thead><tr>${th}</tr></thead><tbody>${body}</tbody>${foot ? `<tfoot>${foot}</tfoot>` : ""}</table>`;
}

export function kpiHtml(items: [string, string][]) {
  return `<div class="kpis">${items.map(([l, v]) => `<div class="kpi"><div class="l">${escapeHtml(l)}</div><div class="v">${escapeHtml(v)}</div></div>`).join("")}</div>`;
}

export function boxRow(box: string, label: string, amount: number, vat: number, total = false) {
  return `<div class="box-row${total ? " total" : ""}"><span>Box ${escapeHtml(box)} · ${escapeHtml(label)}</span><span>${amount ? `${formatCurrency(amount)} · ` : ""}VAT ${formatCurrency(vat)}</span></div>`;
}
