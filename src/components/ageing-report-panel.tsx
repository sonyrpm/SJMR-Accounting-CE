import { LongRows } from "@/components/data-list";
import { useEffect, useRef, useState } from "react";
import { ageingReport } from "@/lib/server/ageing-report";
import { formatCurrency } from "@/lib/utils";
import { Button, Card, Field, Input } from "@/components/ui";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { useApp } from "@/lib/use-app";
import { ageingReportPack } from "@/lib/ageing-report-pack";
import { saveReportPdf } from "@/lib/pdf-service";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";
import { AGE_BANDS, AGE_LABELS, type AgeBasis, type AgeSort, type AgeingReport } from "@/lib/ageing-report";

/** Fix 756: Customer ageing and Vendor ageing (open documents in age bands, per party). Read only. */
export function AgeingReportPanel({ side, company, currency }: { side: "customers" | "vendors"; company: string; currency: string }) {
  const { settings } = useApp();
  const [basis, setBasis] = useState<AgeBasis>("due");
  const [sort, setSort] = useState<AgeSort>("name");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [outputBusy, setOutputBusy] = useState(false);
  const outputLock = useRef(false);
  const [data, setData] = useState<AgeingReport | null>(null);
  const title = side === "customers" ? "Customer Ageing" : "Vendor Ageing";
  const partyWord = side === "customers" ? "Customer" : "Vendor";

  async function run() {
    setBusy(true);
    setErr("");
    try {
      setData(await ageingReport({ data: { side, basis, sort, q } }));
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Could not run report");
    } finally {
      setBusy(false);
    }
  }

  async function output(kind: "print" | "pdf" | "excel") {
    if (!data || busy || outputLock.current) return;
    outputLock.current = true;
    setOutputBusy(true);
    setErr("");
    try {
      const pack = ageingReportPack(data, side, currency, {
        company_name: settings?.company_name || company,
        address: settings?.address,
        phone: settings?.phone,
        email: settings?.email,
        vat_trn: settings?.vat_trn,
        logo_url: settings?.logo_url,
      });
      if (kind === "excel") { await downloadExcel(pack.file, pack.sheets); return; }
      const html = pack.fullHtml;
      const blocked = printSizeVerdict(html) || await heavyJobBlocked();
      if (blocked) throw new Error(blocked);
      if (kind === "print") printHtml(pack.title, html, { onError: setErr });
      else {
        const result = await saveReportPdf({ filename: `${pack.file}.pdf`, html, module: "Report" });
        if (!result.ok) throw new Error(result.error || "Could not save PDF.");
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not export report.");
    } finally { outputLock.current = false; setOutputBusy(false); }
  }

  useEffect(() => {
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the report opens (and when the side changes)
  }, [side]);

  const select = "h-11 rounded-md border border-border bg-surface px-3 text-sm";
  return (
    <Card className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-sm text-muted">{company} · {currency} · {data ? `As at ${data.asOf}` : "Open documents as at today"}. Open documents at their current balance; a past date is not rebuilt.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Field label="Age counted from">
          <select className={select} value={basis} onChange={(e) => setBasis(e.target.value as AgeBasis)}>
            <option value="due">Due date (document date when none)</option>
            <option value="document">Document date</option>
          </select>
        </Field>
        <Field label="Order by">
          <select className={select} value={sort} onChange={(e) => setSort(e.target.value as AgeSort)}>
            <option value="name">{partyWord} name</option>
            <option value="total">Largest total</option>
            <option value="oldest">Oldest first</option>
          </select>
        </Field>
        <Field label="Search"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`${partyWord} name or code`} /></Field>
        <Button type="button" className="self-end" disabled={busy} onClick={() => void run()}>{busy ? "Running…" : "Refresh"}</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!data || busy || outputBusy} onClick={() => void output("print")}>Print</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!data || busy || outputBusy} onClick={() => void output("pdf")}>PDF</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!data || busy || outputBusy} onClick={() => void output("excel")}>Excel</Button>
      </div>
      {err ? <p className="text-sm text-danger">{err}</p> : null}
      {data ? <p className="text-xs text-muted">{data.note}</p> : null}
      {data && data.discrepancyCount > 0 ? <p className="text-sm text-danger">{data.discrepancyCount} over-settled document{data.discrepancyCount === 1 ? "" : "s"} left out of the totals. Open the document to review it. Nothing was changed.</p> : null}
      {data && data.rows.length === 0 ? <p className="text-sm text-muted">{side === "customers" ? "No outstanding invoices" : "No outstanding purchase bills"}</p> : null}
      {data && data.rows.length > 0 ? (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Tile label="Total outstanding" value={formatCurrency(data.totals.total)} />
            <Tile label="Past due" value={formatCurrency(data.overdue)} tone={data.overdue > 0 ? "warn" : undefined} />
            <Tile label="Past due share" value={`${data.overduePct}%`} />
            <Tile label={AGE_LABELS.over90} value={formatCurrency(data.totals.over90)} tone={data.totals.over90 > 0 ? "bad" : undefined} />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase text-muted">
                <tr>
                  <th>{partyWord}</th>
                  {AGE_BANDS.map((b) => <th key={b} className="text-right">{AGE_LABELS[b]}</th>)}
                  <th className="text-right">Total</th>
                  <th className="text-right">Oldest (days)</th>
                </tr>
              </thead>
              <tbody>
                <LongRows rows={data.rows} colSpan={AGE_BANDS.length + 3}>{(row) => (
                  <tr key={row.partyId} className="border-t border-border">
                    <td>{row.partyCode ? `${row.partyCode} · ` : ""}{row.partyName}</td>
                    {AGE_BANDS.map((b) => <td key={b} className="text-right tabular-nums">{row[b] ? formatCurrency(row[b]) : ""}</td>)}
                    <td className="text-right tabular-nums font-medium">{formatCurrency(row.total)}</td>
                    <td className="text-right tabular-nums">{row.oldestDays > 0 ? row.oldestDays : ""}</td>
                  </tr>
                )}</LongRows>
              </tbody>
              <tfoot>
                <tr className="border-t border-border font-semibold">
                  <td>Total · {data.partyCount} {side === "customers" ? "customers" : "vendors"} · {data.documentCount} documents</td>
                  {AGE_BANDS.map((b) => <td key={b} className="text-right tabular-nums">{formatCurrency(data.totals[b])}</td>)}
                  <td className="text-right tabular-nums">{formatCurrency(data.totals.total)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      ) : null}
    </Card>
  );
}

function Tile({ label, value, tone }: { label: string; value: string; tone?: "warn" | "bad" }) {
  const color = tone === "bad" ? "text-danger" : tone === "warn" ? "text-amber-600" : "";
  return (
    <div className="rounded-md border border-border p-2">
      <div className="text-xs text-muted">{label}</div>
      <div className={`text-base font-semibold tabular-nums ${color}`}>{value}</div>
    </div>
  );
}
