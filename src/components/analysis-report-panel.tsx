import { LongRows } from "@/components/data-list";
import { useEffect, useRef, useState } from "react";
import { analysisReport, type AnalysisAnswer } from "@/lib/server/analysis-report";
import { formatCurrency, localTodayISO } from "@/lib/utils";
import { Button, Card, Field, Input } from "@/components/ui";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { useApp } from "@/lib/use-app";
import { analysisReportPack } from "@/lib/analysis-report-pack";
import { saveReportPdf } from "@/lib/pdf-service";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";
import { type AnalysisBy, type AnalysisOrder, type AnalysisSide } from "@/lib/analysis-report";

/** Fix 758: Sales analysis and Purchase analysis (by customer / vendor, item, month, sales person) with Top-N. Read only. */
export function AnalysisReportPanel({ side, company, currency }: { side: AnalysisSide; company: string; currency: string }) {
  const { settings } = useApp();
  const today = localTodayISO();
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const [by, setBy] = useState<AnalysisBy>("party");
  const [order, setOrder] = useState<AnalysisOrder>("largest");
  const [top, setTop] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [outputBusy, setOutputBusy] = useState(false);
  const outputLock = useRef(false);
  const [data, setData] = useState<AnalysisAnswer | null>(null);
  const sales = side === "sales";
  const title = sales ? "Sales Analysis" : "Purchase Analysis";
  const nameLabel = by === "party" ? (sales ? "Customer" : "Vendor") : by === "item" ? "Item" : by === "month" ? "Month" : "Sales person";

  async function run() {
    setBusy(true);
    setErr("");
    try {
      setData(await analysisReport({ data: { side, by, from, to, order, top } }));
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
      const pack = analysisReportPack(data, currency, {
        company_name: settings?.company_name || company,
        address: settings?.address,
        phone: settings?.phone,
        email: settings?.email,
        vat_trn: settings?.vat_trn,
        logo_url: settings?.logo_url,
      });
      if (kind === "excel") { await downloadExcel(pack.file, pack.sheets); return; }
      const blocked = printSizeVerdict(pack.fullHtml) || await heavyJobBlocked();
      if (blocked) throw new Error(blocked);
      if (kind === "print") printHtml(pack.title, pack.fullHtml, { onError: setErr });
      else {
        const result = await saveReportPdf({ filename: `${pack.file}.pdf`, html: pack.fullHtml, module: "Report" });
        if (!result.ok) throw new Error(result.error || "Could not save PDF.");
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not export report.");
    } finally { outputLock.current = false; setOutputBusy(false); }
  }

  useEffect(() => {
    if (by === "person" && !sales) setBy("party");
  }, [by, sales]);

  const select = "h-11 rounded-md border border-border bg-surface px-3 text-sm";
  const hasQty = data?.by === "item";
  const hasTax = data?.by !== "item";
  return (
    <Card className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-sm text-muted">{company} · {currency} · Amounts without tax, less {sales ? "credit" : "debit"} notes of the same period. Read only.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Field label="Group by">
          <select className={select} value={by} onChange={(e) => setBy(e.target.value as AnalysisBy)}>
            <option value="party">{sales ? "Customer" : "Vendor"}</option>
            <option value="item">Item</option>
            <option value="month">Month</option>
            {sales ? <option value="person">Sales person</option> : null}
          </select>
        </Field>
        <Field label="Show">
          <select className={select} value={top} onChange={(e) => setTop(Number(e.target.value))}>
            <option value={0}>Everyone</option>
            <option value={5}>Top 5</option>
            <option value={10}>Top 10</option>
            <option value={20}>Top 20</option>
            <option value={50}>Top 50</option>
          </select>
        </Field>
        <Field label="Order">
          <select className={select} value={order} onChange={(e) => setOrder(e.target.value as AnalysisOrder)}>
            <option value="largest">Largest first</option>
            <option value="name">Name</option>
          </select>
        </Field>
        <Button type="button" className="self-end" disabled={busy} onClick={() => void run()}>{busy ? "Running…" : "Run"}</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!data || busy || outputBusy} onClick={() => void output("print")}>Print</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!data || busy || outputBusy} onClick={() => void output("pdf")}>PDF</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!data || busy || outputBusy} onClick={() => void output("excel")}>Excel</Button>
      </div>
      {err ? <p className="text-sm text-danger">{err}</p> : null}
      {data && data.rows.length === 0 ? <p className="text-sm text-muted">{sales ? "No invoices" : "No purchase bills"} in this period.</p> : null}
      {data && data.rows.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted">
              <tr>
                <th>#</th><th>{nameLabel}</th>{hasQty ? <th className="text-right">Quantity</th> : null}<th className="text-right">Docs</th>
                <th className="text-right">Net</th>{hasTax ? <th className="text-right">Tax</th> : null}
                <th className="text-right">{sales ? "Credit notes" : "Debit notes"}</th><th className="text-right">Net after notes</th><th className="text-right">Share</th>
              </tr>
            </thead>
            <tbody>
              <LongRows rows={data.rows} colSpan={7 + (hasQty ? 1 : 0) + (hasTax ? 1 : 0)}>{(r) => (
                <tr key={r.key} className="border-t border-border">
                  <td className="text-muted">{r.rank ?? ""}</td>
                  <td>{r.code ? `${r.code} · ` : ""}{r.name}</td>
                  {hasQty ? <td className="text-right tabular-nums">{r.qty || ""}</td> : null}
                  <td className="text-right tabular-nums">{r.docs || ""}</td>
                  <td className="text-right tabular-nums">{formatCurrency(r.net)}</td>
                  {hasTax ? <td className="text-right tabular-nums">{formatCurrency(r.tax)}</td> : null}
                  <td className="text-right tabular-nums">{r.notes ? formatCurrency(-r.notes) : ""}</td>
                  <td className="text-right tabular-nums font-medium">{formatCurrency(r.netAfter)}</td>
                  <td className="text-right tabular-nums">{r.share == null ? "" : `${r.share}%`}</td>
                </tr>
              )}</LongRows>
            </tbody>
            <tfoot>
              <tr className="border-t border-border font-semibold">
                <td />
                <td>Total · {data.totals.docs} documents</td>
                {hasQty ? <td className="text-right tabular-nums">{data.totals.qty || ""}</td> : null}
                <td />
                <td className="text-right tabular-nums">{formatCurrency(data.totals.net)}</td>
                {hasTax ? <td className="text-right tabular-nums">{formatCurrency(data.totals.tax)}</td> : null}
                <td className="text-right tabular-nums">{data.totals.notes ? formatCurrency(-data.totals.notes) : ""}</td>
                <td className="text-right tabular-nums">{formatCurrency(data.totals.netAfter)}</td>
                <td className="text-right tabular-nums">100%</td>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : null}
    </Card>
  );
}
