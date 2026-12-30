import type { SettlementReport } from "@/lib/server/staff-benefits";
import { formatCurrency, formatDate, formatMonthYear } from "@/lib/utils";
import { companyBlock, reportFrame, reportShell } from "@/lib/report-export";

function esc(s: string) {
  return s.replace(/&/g, "&" + "amp;").replace(/</g, "&" + "lt;").replace(/>/g, "&" + "gt;");
}

type Co = { company_name?: string; address?: string; phone?: string; vat_trn?: string; email?: string } | null | undefined;

export type SlipLine = {
  employeeName: string;
  employeeCode: string;
  runNo: string;
  periodFrom: string;
  periodTo: string;
  basicSalary: number;
  workedDays: number;
  otherAllowances: number;
  otAmount: number;
  bonus: number;
  deduction1Desc: string;
  deduction1Amount: number;
  deduction2Desc: string;
  deduction2Amount: number;
  finalSalary: number;
};

function slipBody(line: SlipLine) {
  const deds = [
    line.deduction1Amount ? ([line.deduction1Desc || "Deduction 1", line.deduction1Amount] as const) : null,
    line.deduction2Amount ? ([line.deduction2Desc || "Deduction 2", line.deduction2Amount] as const) : null,
  ].filter(Boolean) as Array<readonly [string, number]>;
  const dedTotal = deds.reduce((s, d) => s + d[1], 0);
  return `
    <p class="sub" style="text-align:center">${esc(line.employeeCode)} · ${esc(line.employeeName)} · ${esc(line.runNo)} · ${formatMonthYear(line.periodFrom)} · ${formatDate(line.periodFrom)} – ${formatDate(line.periodTo)}</p>
    <table>
      <tbody>
        <tr><td>Basic Salary</td><td class="num">${formatCurrency(line.basicSalary)}</td></tr>
        <tr><td>Worked Days</td><td class="num">${line.workedDays}</td></tr>
        <tr><td>Other Allowances</td><td class="num">${formatCurrency(line.otherAllowances)}</td></tr>
        <tr><td>OT Amount</td><td class="num">${formatCurrency(line.otAmount)}</td></tr>
        <tr><td>Bonus</td><td class="num">${formatCurrency(line.bonus)}</td></tr>
        ${deds.map(([n, a]) => `<tr><td>${esc(n)}</td><td class="num">${formatCurrency(a)}</td></tr>`).join("")}
        <tr class="totals"><td>Total deductions</td><td class="num">${formatCurrency(dedTotal)}</td></tr>
        <tr class="totals"><td>Final Salary</td><td class="num">${formatCurrency(line.finalSalary)}</td></tr>
      </tbody>
    </table>`;
}

export function salarySlipHtml(company: Co, line: SlipLine) {
  return reportShell(`Salary Slip`, companyBlock(company), slipBody(line));
}

export function salarySlipsBatchHtml(company: Co, lines: SlipLine[]) {
  const body = lines
    .map((l, i) => `<div style="${i < lines.length - 1 ? "page-break-after:always" : ""}">${slipBody(l)}</div>`)
    .join("");
  return reportShell("Salary Slips", companyBlock(company), body || "<p>No slips.</p>");
}

export function timesheetHtml(
  company: Co,
  data: {
    name: string;
    designation: string;
    from: string;
    to: string;
    days: Array<{ date: string; day: string; timeIn: string; timeOut: string; overtimeHours: number; remarks: string; dayType?: string }>;
    totalWorkDays: number;
    totalOtHours: number;
  },
) {
  const rows = data.days
    .map((d) => {
      const grey = d.dayType === "friday_off" || d.dayType === "holiday";
      return `<tr${grey ? ' class="off"' : ""}><td>${formatDate(d.date)}</td><td>${esc(d.day)}</td><td>${esc(d.timeIn || "—")}</td><td>${esc(d.timeOut || "—")}</td><td class="num">${d.overtimeHours.toFixed(2)}</td><td>${esc(d.remarks || "")}</td></tr>`;
    })
    .join("");
  const companyHtml = companyBlock(company);
  const css = `
@font-face { font-family: dirham; src: url("/fonts/dirham.ttf") format("truetype"); font-weight: 400; font-style: normal; unicode-range: U+20C3; }
@page { size: A4 portrait; margin: 8mm; }
* { box-sizing: border-box; }
html, body {
  margin: 0;
  height: 281mm;
  color: #14202b;
  font: 11px/1.35 dirham, "Noto Sans", Arial, Helvetica, sans-serif;
  print-color-adjust: exact;
  -webkit-print-color-adjust: exact;
}
.sheet {
  height: 281mm;
  max-height: 281mm;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  page-break-inside: avoid;
  page-break-after: avoid;
}
.report-head { display: flex; justify-content: space-between; gap: 12px; border-bottom: 2px solid #14202b; padding-bottom: 8px; margin-bottom: 8px; flex: 0 0 auto; }
.report-head h1 { margin: 0 0 2px; font-size: 16px; }
.report-head .sub { margin: 0; color: #5c6b75; font-size: 11px; }
.report-title { margin: 0 0 4px; font-size: 15px; text-align: center; text-transform: uppercase; letter-spacing: 0.08em; flex: 0 0 auto; }
.who { margin: 0 0 8px; text-align: center; color: #5c6b75; font-size: 11px; flex: 0 0 auto; }
.table-wrap { flex: 1 1 auto; min-height: 0; display: flex; }
table {
  width: 100%;
  height: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}
th, td { padding: 3px 6px; vertical-align: middle; }
th { text-align: left; font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; border-bottom: 1.5px solid #14202b; }
td { border-bottom: 1px solid #ddd6c8; font-size: 11px; }
tr.off td { background: #e8e8e8; }
.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
tfoot td { font-weight: 700; border-top: 1.5px solid #14202b; border-bottom: 0; }
.foot { margin-top: 6px; font-size: 9px; color: #5c6b75; flex: 0 0 auto; }
@media print {
  html, body, .sheet { height: 281mm; }
}
`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>Employee Timesheet</title><style>${css}</style></head><body>
<div class="sheet">
${companyHtml}
<h1 class="report-title">Employee Timesheet</h1>
<p class="who">${esc(data.name)} · ${esc(data.designation || "")} · ${formatDate(data.from)} – ${formatDate(data.to)}</p>
<div class="table-wrap">
<table>
  <thead><tr><th>Date</th><th>Day</th><th>Time In</th><th>Time Out</th><th>OT</th><th>Remarks</th></tr></thead>
  <tbody>${rows}</tbody>
  <tfoot><tr><td colspan="4">Total Days of Work ${data.totalWorkDays}</td><td class="num">${data.totalOtHours.toFixed(2)}</td><td>Total OT Hours</td></tr></tfoot>
</table>
</div>
<p class="foot">Printed ${new Date().toLocaleString("en-GB")} · Employee Timesheet · one A4 page</p>
</div>
</body></html>`;
}

export function advanceHistoryHtml(
  company: Co,
  data: {
    name: string;
    code: string;
    events: Array<{ date: string; time: string; type: string; description: string; amount: number; running: number }>;
  },
) {
  const rows = data.events
    .map(
      (e) =>
        `<tr><td>${formatDate(e.date)}</td><td>${esc(e.time)}</td><td>${esc(e.type)}</td><td>${esc(e.description)}</td><td class="num">${formatCurrency(e.amount)}</td><td class="num">${formatCurrency(e.running)}</td></tr>`,
    )
    .join("");
  const body = `
    <table>
      <thead><tr><th>Date</th><th>Time</th><th>Type</th><th>Description</th><th class="num">Amount</th><th class="num">Outstanding</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="6">No advances or deductions.</td></tr>`}</tbody>
    </table>`;
  // Fix 746: Report design chrome; the employee is the basis line
  return reportFrame("Advance Details", company, body, { basis: `${data.code} · ${data.name}` });
}

export function salaryStatementHtml(
  company: Co,
  data: {
    employee: { name: string; employeeCode: string; designation: string };
    runs: Array<{ runNo: string; from: string; to: string; status: string; workedDays: number; otHours: number; finalSalary: number }>;
    payments: Array<{ paymentNo: string; date: string; amount: number; method: string; runNo: string }>;
    earned: number;
    paid: number;
    outstanding: number;
  },
) {
  const runRows = data.runs
    .map(
      (r) =>
        `<tr><td>${esc(r.runNo)}</td><td>${formatMonthYear(r.from)}</td><td>${formatDate(r.from)} – ${formatDate(r.to)}</td><td>${esc(r.status)}</td><td class="num">${r.workedDays}</td><td class="num">${r.otHours.toFixed(2)}</td><td class="num">${formatCurrency(r.finalSalary)}</td></tr>`,
    )
    .join("");
  const payRows = data.payments
    .map(
      (p) =>
        `<tr><td>${formatDate(p.date)}</td><td>${esc(p.paymentNo)}</td><td>${esc(p.runNo || "—")}</td><td>${esc(p.method)}</td><td class="num">${formatCurrency(p.amount)}</td></tr>`,
    )
    .join("");
  const body = `
    <div class="kpis">
      <div class="kpi"><div class="l">Earned</div><div class="v">${formatCurrency(data.earned)}</div></div>
      <div class="kpi"><div class="l">Paid</div><div class="v">${formatCurrency(data.paid)}</div></div>
      <div class="kpi"><div class="l">Outstanding</div><div class="v">${formatCurrency(data.outstanding)}</div></div>
    </div>
    <h2>Payroll runs</h2>
    <table>
      <thead><tr><th>Run</th><th>Month</th><th>Period</th><th>Status</th><th class="num">Days</th><th class="num">OT</th><th class="num">Final</th></tr></thead>
      <tbody>${runRows || `<tr><td colspan="7">No payroll runs.</td></tr>`}</tbody>
    </table>
    <h2>Payments</h2>
    <table>
      <thead><tr><th>Date</th><th>No</th><th>Run</th><th>Method</th><th class="num">Amount</th></tr></thead>
      <tbody>${payRows || `<tr><td colspan="5">No payments.</td></tr>`}</tbody>
    </table>`;
  return reportFrame("Salary Statement", company, body, { basis: `${data.employee.employeeCode} · ${data.employee.name}${data.employee.designation ? ` · ${data.employee.designation}` : ""}` });
}

/** Fix 936: the final settlement of a person who leaves, with a line for both signatures. */
export function finalSettlementHtml(company: Co & { currency?: string }, s: { name: string; code: string; lastDay: string; payDate: string; net: number; report: SettlementReport }) {
  const r = s.report, g = r.gratuity;
  const row = (name: string, sub: string, n: number, strong = false) => `<tr>${strong ? "<th>" : "<td>"}${esc(name)}${strong ? "</th>" : "</td>"}<td>${esc(sub)}</td><${strong ? "th" : "td"} class="num">${formatCurrency(n)}</${strong ? "th" : "td"}></tr>`;
  const body = `
    <table><tbody>
      <tr><td>Joined</td><td>${formatDate(r.join)}</td><td>Last working day</td><td>${formatDate(s.lastDay)}</td></tr>
      <tr><td>Basic salary</td><td>${formatCurrency(r.basic)}</td><td>Allowances</td><td>${formatCurrency(r.allowances)}</td></tr>
    </tbody></table>
    <h2>Amounts</h2>
    <table>
      <thead><tr><th>For</th><th>How</th><th class="num">Amount</th></tr></thead>
      <tbody>
        ${row("Gratuity", g.due ? `${g.countedYears} years, ${g.days} days x ${formatCurrency(g.dayPay)}` : `${g.years} years of service, not due`, g.due)}
        ${row("Leave", `${r.leaveDays} days`, r.leavePay)}
        ${r.added ? row(r.addedFor, "Added", r.added) : ""}
        ${r.taken ? row(r.takenFor, "Deducted", -r.taken) : ""}
        ${r.advances ? row("Advances and deductions", "Taken back", -r.advances) : ""}
        ${row("Paid", `${formatDate(s.payDate)}, ${r.account}`, s.net, true)}
      </tbody>
    </table>
    <p>I received the amount above as full and final settlement.</p>
    <table><tbody><tr><td style="height:22mm;vertical-align:bottom">Employee: ${esc(s.name)}</td><td style="height:22mm;vertical-align:bottom">For the company: ${esc(r.by)}</td></tr></tbody></table>`;
  return reportFrame("Final Settlement", company, body, { basis: `${s.code} · ${s.name}`, currency: company?.currency });
}
