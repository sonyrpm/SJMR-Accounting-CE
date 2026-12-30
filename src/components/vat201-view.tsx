import { LongRows } from "@/components/data-list";
import { ResizableListTable } from "@/components/list-column-resize";
import { VatSubmissionActions } from "@/components/vat-submission-actions";
import { DocRefLink } from "@/components/doc-ref-link";
import { Card } from "@/components/ui";
import type { vat201Report } from "@/lib/server/vat201";
import { formatCurrency as formatCompanyCurrency, formatDate } from "@/lib/utils";
import { uaeReportCurrency } from "@/lib/tax/uae-only";
import { formatAmount } from "@/lib/amount-format";
import { money } from "@/lib/money";
import { vat201Pack } from "@/lib/vat201-pack";
import { vat201CellText, type Vat201Box, type Vat201Cell } from "@/lib/vat201";

const formatCurrency = (amount: number | string) => formatCompanyCurrency(amount, uaeReportCurrency());

type Report = Awaited<ReturnType<typeof vat201Report>>;

function kindLabel(kind: string) {
  if (kind === "invoice") return "Invoice";
  if (kind === "credit-note") return "Credit Note";
  if (kind === "purchase") return "Purchase";
  return "Debit Note";
}

function cell(value: Vat201Cell) {
  const text = vat201CellText(value);
  return <td className={`py-1 text-right ${value.kind === "unavailable" ? "text-xs text-muted" : "tabular-nums"}`}>{text}</td>;
}

export function Vat201View({ data }: { data: Report }) {
  const outputBoxes = new Set(["1a", "1b", "1c", "1d", "1e", "1f", "1g", "2", "3", "4", "5", "6", "7"]);
  const sales = data.boxes.filter((row) => outputBoxes.has(row.box));
  const inputs = data.boxes.filter((row) => row.box === "9" || row.box === "10");
  return (
    <div className="space-y-4">
      <Card className="space-y-1">
        <h2 className="text-lg font-semibold">UAE VAT 201 Return Report</h2>
        <VatSubmissionActions from={data.from} to={data.to} />
        <p className="text-sm font-medium text-danger">{data.status}</p>
        <p className="text-sm">{data.company.company_name}</p>
        <p className="text-sm">TRN: {data.company.vat_trn}</p>
        <p className="text-sm">{data.company.address}</p>
        <p className="text-sm">VAT Return Period: {formatDate(data.from)} To {formatDate(data.to)}</p>
        <p className="text-xs text-muted">{data.rangeLabel} {data.basis}</p>
        <p className="text-xs text-muted">Boxes 2, 6 and 7 are not calculated in these books. Adjustment is 0.00 only where no classified adjustment exists. The report is a draft. Use VAT submission / VAT payment above to post the accounting journals after the actual filing / payment.</p>
      </Card>
      <Card className="overflow-x-auto">
        <h3 className="mb-2 font-semibold">VAT on Sales and All Other Outputs</h3>
        <BoxTable rows={sales} vatLabel="VAT Amount (AED)" />
        <div className="mt-2 text-sm">Box 8 total amount {formatCurrency(data.outputAmount)} · A1 {formatCurrency(data.a1)} · A2 {formatCurrency(data.a2)}</div>
      </Card>
      <Card className="overflow-x-auto">
        <h3 className="mb-2 font-semibold">VAT on Expenses and All Other Inputs</h3>
        <BoxTable rows={inputs} vatLabel="Recoverable VAT Amount (AED)" />
        <div className="mt-2 text-sm">Box 11 total amount {formatCurrency(data.inputAmount)} · A3 {formatCurrency(data.a3)} · A4 {formatCurrency(data.a4)}</div>
      </Card>
      <Card className="space-y-1">
        <h3 className="font-semibold">Net VAT Due</h3>
        <p>Box 12 · A5 = A1 + A2 · {formatCurrency(data.a5)}</p>
        <p>Box 13 · A6 = A3 + A4 · {formatCurrency(data.a6)}</p>
        <p className="font-semibold">Box 14 · A7 = A5 − A6 · {formatCurrency(data.a7)} {data.a7 < -0.004 ? "(reclaimable)" : "(payable)"}</p>
      </Card>
      {data.review.length ? (
        <Card className="overflow-x-auto">
          <h3 className="mb-2 font-semibold">Unclassified / Review Required</h3>
          <p className="mb-2 text-xs text-muted">These documents are excluded from the boxes. The company default place is not used.</p>
          <ResizableListTable listId="vat-review" className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted">
              <tr><th>Date</th><th>Document</th><th>Party</th><th>Reason</th><th className="text-right">Taxable</th><th className="text-right">VAT</th></tr>
            </thead>
            <tbody>
              <LongRows rows={data.review} colSpan={6}>{(row) => (
                <tr key={`${row.kind}-${row.id}`} className="border-t border-border">
                  <td className="py-1">{formatDate(row.date)}</td>
                  <td><DocRefLink kind={kindLabel(row.kind)} id={row.id} no={row.docNo} /></td>
                  <td>{row.party}</td>
                  <td>{row.reason}</td>
                  <td className="text-right tabular-nums">{row.taxable.toFixed(2)}</td>
                  <td className="text-right tabular-nums">{row.vat.toFixed(2)}</td>
                </tr>
              )}</LongRows>
            </tbody>
          </ResizableListTable>
        </Card>
      ) : null}
      {data.checks?.length ? (
        <Card className="overflow-x-auto">
          <h3 className="mb-2 font-semibold">Check tax treatment</h3>
          <p className="mb-2 text-xs text-muted">These documents stay in their boxes. Their tax category does not fit the tax treatment chosen on the customer or supplier.</p>
          <ResizableListTable listId="vat-excluded-documents" className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted">
              <tr><th>Date</th><th>Document</th><th>Party</th><th>Reason</th><th className="text-right">Taxable</th><th className="text-right">VAT</th></tr>
            </thead>
            <tbody>
              <LongRows rows={data.checks} colSpan={6}>{(row) => (
                <tr key={`check-${row.kind}-${row.id}`} className="border-t border-border">
                  <td className="py-1">{formatDate(row.date)}</td>
                  <td><DocRefLink kind={kindLabel(row.kind)} id={row.id} no={row.docNo} /></td>
                  <td>{row.party}</td>
                  <td>{row.reason}</td>
                  <td className="text-right tabular-nums">{row.taxable.toFixed(2)}</td>
                  <td className="text-right tabular-nums">{row.vat.toFixed(2)}</td>
                </tr>
              )}</LongRows>
            </tbody>
          </ResizableListTable>
        </Card>
      ) : null}
      {data.boxes.filter((row) => row.sources.length).map((row) => (
        <Card key={row.box} className="overflow-x-auto">
          <h3 className="mb-2 font-semibold">Box {row.box} · {row.label}</h3>
          <ResizableListTable listId="vat201-documents" className="w-full text-sm" style={{ minWidth: 720 }}>
            <colgroup>
              <col style={{ width: "11%" }} /><col style={{ width: "11%" }} /><col style={{ width: "39%" }} />
              <col style={{ width: "13%" }} /><col style={{ width: "11%" }} /><col style={{ width: "15%" }} />
            </colgroup>
            <thead className="bg-primary/5 text-left text-xs text-muted">
              <tr><th className="px-2 py-2">Date</th><th className="px-2 py-2">Document</th><th className="px-2 py-2">{row.box === "9" || row.box === "10" ? "Supplier" : "Customer"}</th><th className="px-2 py-2 text-right">Taxable (AED)</th><th className="px-2 py-2 text-right">VAT (AED)</th><th className="px-2 py-2 text-right">Total incl. VAT (AED)</th></tr>
            </thead>
            <tbody>
              <LongRows rows={row.sources} colSpan={6}>{(source) => (
                <tr key={`${row.box}-${source.kind}-${source.id}`} className="border-t border-border">
                  <td className="whitespace-nowrap px-2 py-1">{formatDate(source.date)}</td>
                  <td className="px-2"><DocRefLink kind={kindLabel(source.kind)} id={source.id} no={source.docNo} /></td>
                  <td className="px-2">{source.party}</td>
                  <td className="px-2 text-right tabular-nums">{formatAmount(source.taxable, uaeReportCurrency())}</td>
                  <td className="px-2 text-right tabular-nums">{formatAmount(source.vat, uaeReportCurrency())}</td>
                  <td className="px-2 text-right tabular-nums">{formatAmount(money(source.taxable + source.vat), uaeReportCurrency())}</td>
                </tr>
              )}</LongRows>
            </tbody>
            <tfoot>
              <tr className="border-t border-border font-semibold">
                <td colSpan={3} className="px-2 py-2">Total</td>
                <td className="px-2 text-right tabular-nums">{formatAmount(money(row.sources.reduce((sum, source) => sum + source.taxable, 0)), uaeReportCurrency())}</td>
                <td className="px-2 text-right tabular-nums">{formatAmount(money(row.sources.reduce((sum, source) => sum + source.vat, 0)), uaeReportCurrency())}</td>
                <td className="px-2 text-right tabular-nums">{formatAmount(money(row.sources.reduce((sum, source) => sum + money(source.taxable + source.vat), 0)), uaeReportCurrency())}</td>
              </tr>
            </tfoot>
          </ResizableListTable>
        </Card>
      ))}
    </div>
  );
}

function BoxTable({ rows, vatLabel }: { rows: Vat201Box[]; vatLabel: string }) {
  return (
    <ResizableListTable listId="vat201-boxes" className="w-full text-sm">
      <thead className="text-left text-xs uppercase text-muted">
        <tr><th>Box#</th><th>Description</th><th className="text-right">Amount (AED)</th><th className="text-right">{vatLabel}</th><th className="text-right">Adjustment (AED)</th></tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.box} className="border-t border-border">
            <td className="py-1">{row.box}</td>
            <td>{row.label}</td>
            {cell(row.amount)}
            {cell(row.vat)}
            {cell(row.adjustment)}
          </tr>
        ))}
      </tbody>
    </ResizableListTable>
  );
}

/** Kept here for the screens that already import it; the builder is in `@/lib/vat201-pack` (escaped, and testable). */
export { vat201Pack };
