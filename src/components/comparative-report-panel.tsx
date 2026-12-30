import { useRef, useState } from "react";
import { financialReport } from "@/lib/server/ledger";
import { formatCurrency, localTodayISO } from "@/lib/utils";
import { Button, Card, Field, Input } from "@/components/ui";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { useApp } from "@/lib/use-app";
import { saveReportPdf } from "@/lib/pdf-service";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";
import { buildBalanceSheet, buildProfitAndLoss, type DetailMode } from "@/lib/financial-statement";
import { buildCashFlow, compareStatements, dayBefore, previousRange, type CashFlow, type CompareMode, type ComparativeRow } from "@/lib/comparative-report";
import { cashFlowPack, comparativePack } from "@/lib/comparative-report-pack";

type Fin = Awaited<ReturnType<typeof financialReport>>;
type Kind = "pl" | "bs" | "cash-flow";
type Pack = { title: string; file: string; sheets: Parameters<typeof downloadExcel>[1]; fullHtml: string };

/** Fix 757: Comparative P&L, Comparative Balance Sheet and Cash flow statement. Read only; the figures are the existing statements. */
export function ComparativeReportPanel({ kind, company, currency }: { kind: Kind; company: string; currency: string }) {
  const { settings } = useApp();
  const today = localTodayISO();
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const [mode, setMode] = useState<CompareMode>("year");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [detail, setDetail] = useState<DetailMode>("summary");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [outputBusy, setOutputBusy] = useState(false);
  const outputLock = useRef(false);
  const [rows, setRows] = useState<ComparativeRow[] | null>(null);
  const [flow, setFlow] = useState<CashFlow | null>(null);
  const [pack, setPack] = useState<Pack | null>(null);
  const [labels, setLabels] = useState({ current: "", previous: "" });

  const title = kind === "pl" ? "Comparative Profit and Loss" : kind === "bs" ? "Comparative Balance Sheet" : "Cash Flow Statement";
  const companyInfo = { company_name: settings?.company_name || company, address: settings?.address, phone: settings?.phone, email: settings?.email, vat_trn: settings?.vat_trn, logo_url: settings?.logo_url, currency };

  async function run() {
    setBusy(true);
    setErr("");
    try {
      if (!from || !to || from > to) throw new Error("Choose a From date that is not after the To date.");
      if (kind === "cash-flow") {
        const closing = (await financialReport({ data: { from, to } })) as Fin;
        const d = dayBefore(from);
        const opening = (await financialReport({ data: { from: d, to: d } })) as Fin;
        const result = buildCashFlow(opening as never, closing as never, closing as never);
        setFlow(result);
        setRows(null);
        const p = cashFlowPack(result, currency, companyInfo);
        setPack(p as Pack);
      } else {
        const prev = previousRange(from, to, mode, custom);
        if (!prev.from || !prev.to || prev.from > prev.to) throw new Error("Choose valid dates for the period to compare with.");
        const cur = (await financialReport({ data: { from, to } })) as Fin;
        const old = (await financialReport({ data: { from: prev.from, to: prev.to } })) as Fin;
        const build = kind === "pl" ? buildProfitAndLoss : buildBalanceSheet;
        const a = build(cur as never, { mode: detail, currency, company: companyInfo });
        const b = build(old as never, { mode: detail, currency, company: companyInfo });
        const merged = compareStatements(a, b);
        setRows(merged);
        setFlow(null);
        setLabels({ current: a.periodLabel.split(" · ")[0]!, previous: b.periodLabel.split(" · ")[0]! });
        setPack(comparativePack(kind, merged, a, b, currency, companyInfo) as Pack);
      }
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Could not run report");
    } finally {
      setBusy(false);
    }
  }

  async function output(how: "print" | "pdf" | "excel") {
    if (!pack || busy || outputLock.current) return;
    outputLock.current = true;
    setOutputBusy(true);
    setErr("");
    try {
      if (how === "excel") { await downloadExcel(pack.file, pack.sheets); return; }
      const blocked = printSizeVerdict(pack.fullHtml) || await heavyJobBlocked();
      if (blocked) throw new Error(blocked);
      if (how === "print") printHtml(pack.title, pack.fullHtml, { onError: setErr });
      else {
        const result = await saveReportPdf({ filename: `${pack.file}.pdf`, html: pack.fullHtml, module: "Report" });
        if (!result.ok) throw new Error(result.error || "Could not save PDF.");
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not export report.");
    } finally { outputLock.current = false; setOutputBusy(false); }
  }

  const select = "h-11 rounded-md border border-border bg-surface px-3 text-sm";
  const bold = (k: string) => k === "subtotal" || k === "total" || k === "result";
  return (
    <Card className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-sm text-muted">{company} · {currency} · {kind === "bs" ? "Balance sheet at the end date of each period" : kind === "pl" ? "Each period from the posted ledger" : "Indirect method from the posted ledger"}. The existing Profit and Loss and Balance Sheet reports are not changed.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Field label={kind === "bs" ? "Period from (for profit)" : "From"}><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label={kind === "bs" ? "As at" : "To"}><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        {kind !== "cash-flow" ? (
          <>
            <Field label="Compare with">
              <select className={select} value={mode} onChange={(e) => setMode(e.target.value as CompareMode)}>
                <option value="year">Same period last year</option>
                <option value="previous">Period just before</option>
                <option value="custom">Dates I choose</option>
              </select>
            </Field>
            {mode === "custom" ? (
              <>
                <Field label="Compare from"><Input type="date" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} /></Field>
                <Field label="Compare to"><Input type="date" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} /></Field>
              </>
            ) : null}
            <Field label="Detail">
              <select className={select} value={detail} onChange={(e) => setDetail(e.target.value as DetailMode)}>
                <option value="summary">Summary</option>
                <option value="detailed">Detailed</option>
              </select>
            </Field>
          </>
        ) : null}
        <Button type="button" className="self-end" disabled={busy} onClick={() => void run()}>{busy ? "Running…" : "Run"}</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!pack || busy || outputBusy} onClick={() => void output("print")}>Print</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!pack || busy || outputBusy} onClick={() => void output("pdf")}>PDF</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!pack || busy || outputBusy} onClick={() => void output("excel")}>Excel</Button>
      </div>
      {err ? <p className="text-sm text-danger">{err}</p> : null}
      {rows ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted">
              <tr><th>Particulars</th><th className="text-right">{labels.current}</th><th className="text-right">{labels.previous}</th><th className="text-right">Change</th><th className="text-right">%</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className={`border-t border-border ${bold(r.kind) ? "font-semibold" : ""} ${r.kind === "section" ? "bg-surface/60" : ""}`}>
                  <td style={{ paddingLeft: `${Math.max(0, r.depth - 1) * 16}px` }}>{r.label}</td>
                  <td className="text-right tabular-nums">{r.current == null ? "" : formatCurrency(r.current)}</td>
                  <td className="text-right tabular-nums">{r.previous == null ? "" : formatCurrency(r.previous)}</td>
                  <td className="text-right tabular-nums">{r.change == null || r.kind === "section" ? "" : formatCurrency(r.change)}</td>
                  <td className="text-right tabular-nums">{r.pct == null ? "" : `${r.pct}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {flow ? (
        <div className="overflow-x-auto">
          <table className="w-full max-w-3xl text-sm">
            <tbody>
              {flow.rows.map((r) => (
                <tr key={r.key} className={`border-t border-border ${r.kind === "section" ? "bg-surface/60 font-semibold" : r.kind === "subtotal" || r.kind === "total" ? "font-semibold" : ""} ${r.kind === "note" ? "text-danger" : ""}`}>
                  <td style={{ paddingLeft: `${r.depth * 16 + (r.kind === "account" ? 16 : 0)}px` }}>{r.label}</td>
                  <td className="text-right tabular-nums">{r.amount == null ? "" : formatCurrency(r.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Card>
  );
}
