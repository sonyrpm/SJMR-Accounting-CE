import { LongBlocks, LongRows } from "@/components/data-list";
import { ResizableListTable } from "@/components/list-column-resize";
import { useEffect, useRef, useState } from "react";
import { dueBillsReport, dueInvoicesReport } from "@/lib/server/due-reports";
import { formatCurrency, formatDate } from "@/lib/utils";
import { Button, Card, Field, Input } from "@/components/ui";
import { DocRefLink } from "@/components/doc-ref-link";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { useApp } from "@/lib/use-app";
import { dueReportPack } from "@/lib/due-report-pack";
import { saveReportPdf } from "@/lib/pdf-service";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";
import type { DueReport } from "@/lib/due-report";

export function DueReportPanel({ side, company, currency, initial }: { side: "sales" | "purchases"; company: string; currency: string; initial?: { from: string; to: string } }) {
  const { settings } = useApp();
  const [from, setFrom] = useState(initial?.from || "");
  const [to, setTo] = useState(initial?.to || "");
  const [status, setStatus] = useState<"all" | "unpaid" | "partial">("all");
  const [due, setDue] = useState<"all" | "overdue" | "notyet">("all");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [outputBusy, setOutputBusy] = useState(false);
  const outputLock = useRef(false);
  const [data, setData] = useState<DueReport | null>(null);
  const title = side === "sales" ? "Due Invoices List" : "Due Purchase Bills";
  const numberLabel = side === "sales" ? "Invoice No" : "Supplier Invoice No";

  async function run(opened?: { from: string; to: string }) {
    setBusy(true);
    setErr("");
    try {
      const filter = { from: opened ? opened.from : from, to: opened ? opened.to : to, status, due, q };
      setData(side === "sales" ? await dueInvoicesReport({ data: filter }) : await dueBillsReport({ data: filter }));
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
      const pack = dueReportPack(data, side, currency, {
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

  // Opened from a dashboard card: show the result straight away.
  useEffect(() => {
    if (initial) void run(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the panel opens
  }, [side]);

  return (
    <Card className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-sm text-muted">{company} · {currency} · {data?.basis || "Current outstanding"} · Historical outstanding-as-of is not implemented. Due dates are not stored, so overdue filters exclude documents with an unknown due date.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Field label="Document from"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Document to"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Field label="Status">
          <select className="h-11 rounded-md border border-border bg-surface px-3 text-sm" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="all">All outstanding</option>
            <option value="unpaid">Unpaid</option>
            <option value="partial">Partially paid</option>
          </select>
        </Field>
        <Field label="Due status">
          <select className="h-11 rounded-md border border-border bg-surface px-3 text-sm" value={due} onChange={(e) => setDue(e.target.value as typeof due)}>
            <option value="all">All outstanding</option>
            <option value="overdue">Overdue only</option>
            <option value="notyet">Not yet overdue</option>
          </select>
        </Field>
        <Field label="Search"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Number, party or date" /></Field>
        <Button type="button" className="self-end" disabled={busy} onClick={() => void run()}>{busy ? "Running…" : "Refresh"}</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!data || busy || outputBusy} onClick={() => void output("print")}>Print</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!data || busy || outputBusy} onClick={() => void output("pdf")}>PDF</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!data || busy || outputBusy} onClick={() => void output("excel")}>Excel</Button>
      </div>
      {err ? <p className="text-sm text-danger">{err}</p> : null}
      {data && data.documentCount === 0 ? <p className="text-sm text-muted">{side === "sales" ? "No outstanding invoices" : "No outstanding purchase bills"}</p> : null}
      {data && data.discrepancyCount > 0 ? <p className="text-sm text-danger">{data.discrepancyCount} over-settled document{data.discrepancyCount === 1 ? "" : "s"} excluded from the due total. Open the document to review it. Nothing was changed.</p> : null}
      {data && data.unknownDueCount > 0 ? <p className="text-xs text-muted">{data.unknownDueCount} document{data.unknownDueCount === 1 ? "" : "s"} have no due date. They stay in All outstanding and are left out of Overdue / Not yet overdue.</p> : null}
      {data ? <LongBlocks rows={data.groups} noun={side === "sales" ? "customers" : "vendors"}>{(group) => (
        <div key={group.partyId} className="space-y-1">
          <h3 className="text-sm font-semibold">{group.partyCode ? `${group.partyCode} · ` : ""}{group.partyName}</h3>
          <ResizableListTable listId="due-report" className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted">
              <tr>
                <th>{numberLabel}</th><th>Date</th><th>Due</th><th className="text-right">Total</th><th className="text-right">Settled/Adjusted</th><th className="text-right">Credit</th><th className="text-right">Outstanding</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              <LongRows rows={group.rows} colSpan={8}>{(row) => (
                <tr key={row.id} className="border-t border-border">
                  <td><DocRefLink kind={side === "sales" ? "Invoice" : "Purchase"} id={row.id} no={row.number} /></td>
                  <td>{formatDate(row.date)}</td>
                  <td>{row.dueDate ? formatDate(row.dueDate) : "—"}</td>
                  <td className="text-right tabular-nums">{formatCurrency(row.total)}</td>
                  <td className="text-right tabular-nums">{formatCurrency(row.paid)}</td>
                  <td className="text-right tabular-nums">{formatCurrency(row.credit)}</td>
                  <td className="text-right tabular-nums font-medium">{formatCurrency(row.outstanding)}</td>
                  <td>{row.status}</td>
                </tr>
              )}</LongRows>
            </tbody>
            <tfoot>
              <tr className="border-t border-border font-medium">
                <td colSpan={3}>{group.count} document{group.count === 1 ? "" : "s"}</td>
                <td className="text-right tabular-nums">{formatCurrency(group.total)}</td>
                <td className="text-right tabular-nums">{formatCurrency(group.paid)}</td>
                <td className="text-right tabular-nums">{formatCurrency(group.credit)}</td>
                <td className="text-right tabular-nums">{formatCurrency(group.outstanding)}</td>
                <td />
              </tr>
            </tfoot>
          </ResizableListTable>
        </div>
      )}</LongBlocks> : null}
      {data && data.documentCount > 0 ? (
        <p className="text-sm font-semibold">Grand · {data.partyCount} parties · {data.documentCount} documents · Outstanding {formatCurrency(data.outstanding)}. This is open documents only, not the whole customer or supplier control balance.</p>
      ) : null}
    </Card>
  );
}
