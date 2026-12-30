/**
 * Fix 641: Reports > Tax > "Tax summary and registers" of a General company (any country): summary by rate, notes, reverse charge,
 * tax not recoverable, net tax payable, split by part, and the sales and purchase registers. The same rows feed Print, PDF and Excel
 * (generalTaxPack).
 */
import { FIN_CSS, linedReportHtml, statementAmount, type StatementCompanyInfo } from "@/lib/financial-statement";
import type { ExcelSheet } from "@/lib/report-export";
import type { GeneralTaxReport, GenRegisterRow } from "@/lib/general-tax-report";
import { formatDate } from "@/lib/utils";
import { TAX_CATEGORY_LABEL, type TaxCategory } from "@/lib/tax-code";

/** Fix 646: "16%", or "0% Exempt", with the tax code when the row has one. */
const rateCell = (x: { ratePct: number; category?: string; code?: string }) => {
  const cat = x.category && x.category !== "standard" ? ` ${TAX_CATEGORY_LABEL[x.category as TaxCategory] || x.category}` : "";
  return `${x.code ? `${x.code} · ` : ""}${x.ratePct}%${cat}`;
};

const KIND: Record<GenRegisterRow["kind"], string> = { invoice: "Invoice", "credit-note": "Credit note", purchase: "Bill", "debit-note": "Debit note" };

function summaryRows(r: GeneralTaxReport): Array<[string, number]> {
  const t = r.totals;
  const n = r.taxName;
  const rows: Array<[string, number]> = [[`Sales (taxable value)`, t.salesTaxable], [`Output ${n} on sales`, t.outputTax]];
  if (t.creditNoteTax) rows.push([`Less output ${n} on credit notes`, -t.creditNoteTax]);
  if (t.reverseCharge) rows.push([`Output ${n} on reverse-charge bills`, t.reverseCharge]);
  rows.push([`Total output ${n}`, t.netOutput], [`Purchases (taxable value)`, t.purchaseTaxable], [`Input ${n} on bills (recoverable)`, t.inputTax]);
  if (t.debitNoteTax) rows.push([`Less input ${n} on debit notes`, -t.debitNoteTax]);
  if (t.reverseCharge) rows.push([`Input ${n} on reverse-charge bills${t.reverseInput !== t.reverseCharge ? " (recovered part)" : ""}`, t.reverseInput ?? t.reverseCharge]);
  rows.push([`Total input ${n}`, t.netInput], [t.payable >= 0 ? `Net ${n} payable` : `Net ${n} refundable`, t.payable]);
  // Fix 642: the same line as on the screen, in Print, PDF and Excel too (for information, not in the totals)
  if (t.notRecoverable) rows.push([`${n} not recoverable (added to the cost of the bills; information, not in the totals)`, t.notRecoverable]);
  return rows;
}

/** Fix 652: the report against the ledger, as rows (ledger, report, other entries) for output and input. */
function reconcileRows(r: GeneralTaxReport): Array<[string, number]> {
  const c = r.reconcile;
  if (!c) return [];
  const n = r.taxName;
  return [
    [`Output ${n} in the ledger`, c.ledgerOutput],
    [`Output ${n} in this report`, c.reportOutput],
    [`Other output entries (journals not from a document)`, c.otherOutput],
    [`Input ${n} in the ledger`, c.ledgerInput],
    [`Input ${n} in this report`, c.reportInput],
    [`Other input entries (journals not from a document)`, c.otherInput],
  ];
}
const diffHeaders = ["Date", "Type", "No.", "Side", "Document tax", "Posted", "Difference"];
const diffRow = (d: NonNullable<GeneralTaxReport["reconcile"]>["docs"][number]) => [formatDate(d.date), KIND[d.kind], d.no, d.side === "output" ? "Output" : "Input", d.expected, d.posted, d.diff];
const authorityRows = (r: GeneralTaxReport) => (r.byAuthority || []).map((a) => [a.authority, a.output, a.input, a.net]);

const regHeaders = (r: GeneralTaxReport) => ["Date", "Type", "No.", "Party", "Tax number", "Taxable", r.taxName, "Total"];
const regRow = (x: GenRegisterRow) => [formatDate(x.date), KIND[x.kind] + (x.vatKind === "REVERSE" ? " (reverse charge)" : x.recoverable ? "" : " (not recoverable)"), x.no, x.party, x.taxNo, x.taxable, x.tax, x.total];

export function generalTaxPack(r: GeneralTaxReport, company: StatementCompanyInfo, currency: string): { title: string; file: string; sheets: ExcelSheet[]; html: string; fullHtml: string; article: string } {
  const period = `${formatDate(r.from)} – ${formatDate(r.to)}`;
  const title = `${r.taxName} summary and registers`;
  const summary = summaryRows(r).map(([label, amount]) => [label, amount]);
  const rate = (rows: GeneralTaxReport["outputByRate"]) => rows.map((x) => [rateCell(x), x.taxable, x.tax]);
  const parts = r.parts.map((p) => [p.name, p.output, p.input, p.net]);
  const authorities = authorityRows(r);
  const recon = reconcileRows(r);
  const diffs = (r.reconcile?.docs || []).map(diffRow);
  const blocks = [
    linedReportHtml({ title, period, currency, company, headers: ["Item", "Amount"], numeric: [false, true], rows: summary }),
    linedReportHtml({ title: `Output ${r.taxName} by rate`, period, currency, headers: ["Rate", "Taxable", r.taxName], numeric: [false, true, true], rows: rate(r.outputByRate) }),
    linedReportHtml({ title: `Input ${r.taxName} by rate (recoverable)`, period, currency, headers: ["Rate", "Taxable", r.taxName], numeric: [false, true, true], rows: rate(r.inputByRate) }),
    ...(parts.length ? [linedReportHtml({ title: `${r.taxName} by part`, period, currency, headers: ["Part", "Output", "Input", "Net"], numeric: [false, true, true, true], rows: parts })] : []),
    ...(authorities.length ? [linedReportHtml({ title: `${r.taxName} by authority`, period, currency, headers: ["Authority", "Output", "Input", "Net"], numeric: [false, true, true, true], rows: authorities })] : []),
    ...(recon.length ? [linedReportHtml({ title: "Check against the ledger", period, currency, headers: ["Item", "Amount"], numeric: [false, true], rows: recon })] : []),
    ...(diffs.length ? [linedReportHtml({ title: "Documents whose journal differs", period, currency, headers: diffHeaders, numeric: [false, false, false, false, true, true, true], rows: diffs })] : []),
    linedReportHtml({ title: "Sales register", period, currency, headers: regHeaders(r), numeric: [false, false, false, false, false, true, true, true], rows: r.sales.map(regRow) }),
    linedReportHtml({ title: "Purchase register", period, currency, headers: regHeaders(r), numeric: [false, false, false, false, false, true, true, true], rows: r.purchases.map(regRow) }),
  ];
  const article = blocks.map((b) => b.article).join("");
  return {
    title: `${title} · ${period}`,
    file: `tax-summary-${r.from}-${r.to}.xls`,
    sheets: [
      { name: "Summary", title, subtitle: period, headers: ["Item", "Amount"], rows: summary },
      { name: "Output by rate", headers: ["Rate", "Taxable", r.taxName], rows: rate(r.outputByRate) },
      { name: "Input by rate", headers: ["Rate", "Taxable", r.taxName], rows: rate(r.inputByRate) },
      ...(parts.length ? [{ name: "By part", headers: ["Part", "Output", "Input", "Net"], rows: parts }] : []),
      ...(authorities.length ? [{ name: "By authority", headers: ["Authority", "Output", "Input", "Net"], rows: authorities }] : []),
      ...(recon.length ? [{ name: "Ledger check", headers: ["Item", "Amount"], rows: recon }] : []),
      ...(diffs.length ? [{ name: "Documents differ", headers: diffHeaders, rows: diffs }] : []),
      { name: "Sales register", headers: regHeaders(r), rows: r.sales.map(regRow) },
      { name: "Purchase register", headers: regHeaders(r), rows: r.purchases.map(regRow) },
    ],
    html: article,
    article,
    fullHtml: blocks[0].html.replace("</article>", `${blocks.slice(1).map((b) => b.article).join("")}</article>`),
  };
}

function Table({ head, rows, numericFrom }: { head: string[]; rows: Array<Array<string | number>>; numericFrom: number }) {
  return (
    <table>
      <thead><tr>{head.map((h, i) => <th key={h + i} className={i >= numericFrom ? "num" : ""}>{h}</th>)}</tr></thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i}>{row.map((c, j) => <td key={j} className={j >= numericFrom ? "num" : j === 0 ? "code" : "name"}>{typeof c === "number" ? statementAmount(c) : c}</td>)}</tr>
        ))}
        {!rows.length ? <tr><td colSpan={head.length} className="py-4 text-center text-muted">Nothing in these dates.</td></tr> : null}
      </tbody>
    </table>
  );
}

export function GeneralTaxReportView({ data, currency }: { data: GeneralTaxReport; currency: string }) {
  const n = data.taxName;
  return (
    <div className="space-y-4 overflow-x-auto rounded-md border border-border bg-surface p-4 sm:p-6" data-general-tax-report>
      <style>{FIN_CSS}</style>
      <article className="sjmr-fin space-y-5">
        <div>
          <h2 className="text-lg font-semibold">{n} summary</h2>
          <p className="text-sm text-muted">{formatDate(data.from)} – {formatDate(data.to)} · Amounts in {currency}</p>
        </div>
        <Table head={["Item", "Amount"]} rows={summaryRows(data)} numericFrom={1} />
        <h3 className="font-semibold">Output {n} by rate</h3>
        <Table head={["Rate", "Taxable", n]} rows={data.outputByRate.map((x) => [rateCell(x), x.taxable, x.tax])} numericFrom={1} />
        <h3 className="font-semibold">Input {n} by rate (recoverable)</h3>
        <Table head={["Rate", "Taxable", n]} rows={data.inputByRate.map((x) => [rateCell(x), x.taxable, x.tax])} numericFrom={1} />
        {data.parts.length ? (
          <>
            <h3 className="font-semibold">{n} by part (from the ledger)</h3>
            <Table head={["Part", "Output", "Input", "Net"]} rows={data.parts.map((p) => [p.name, p.output, p.input, p.net])} numericFrom={1} />
          </>
        ) : null}
        {data.byAuthority?.length ? (
          <>
            <h3 className="font-semibold">{n} by authority</h3>
            <Table head={["Authority", "Output", "Input", "Net"]} rows={authorityRows(data)} numericFrom={1} />
          </>
        ) : null}
        {data.reconcile ? (
          <div data-tax-reconcile>
            <h3 className="font-semibold">Check against the ledger</h3>
            <Table head={["Item", "Amount"]} rows={reconcileRows(data)} numericFrom={1} />
            {data.reconcile.docs.length ? (
              <>
                <p className="text-sm text-warn">These documents moved the tax accounts by another amount than their own tax. Open each one and check its journal.</p>
                <Table head={diffHeaders} rows={data.reconcile.docs.map(diffRow)} numericFrom={4} />
              </>
            ) : (
              <p className="text-sm text-muted">Every document in these dates posted its own tax.</p>
            )}
          </div>
        ) : null}
        <h3 className="font-semibold">Sales register</h3>
        <Table head={regHeaders(data)} rows={data.sales.map(regRow)} numericFrom={5} />
        <h3 className="font-semibold">Purchase register</h3>
        <Table head={regHeaders(data)} rows={data.purchases.map(regRow)} numericFrom={5} />
      </article>
    </div>
  );
}
