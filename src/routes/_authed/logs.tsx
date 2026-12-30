import { ResizableListTable } from "@/components/list-column-resize";
import { exportReportPdf } from "@/lib/report-pdf";
import { createFileRoute } from "@tanstack/react-router";
import { FileSpreadsheet, Printer } from "lucide-react";
import { useEffect, useState } from "react";
import { listAudit } from "@/lib/server/masters";
import { formatCurrency, formatDate } from "@/lib/utils";
import { formatPcTime, usePcTimeZone } from "@/lib/pc-time";
import { Alert, Button, Card, Field, Input } from "@/components/ui";
import { DocRefLink } from "@/components/doc-ref-link";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { tablePack } from "@/lib/report-tables";
import { useApp } from "@/lib/use-app";
import { SortTh, useListSort } from "@/components/data-list";
import { AuditorDesk } from "@/components/auditor-desk";

export const Route = createFileRoute("/_authed/logs")({ component: Page });

function todayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function monthStart() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

function eventLabel(action: string) {
  const a = action.toUpperCase();
  if (a.includes("NO_CHANGE") || a.includes("NO ACCOUNTING")) return "Saved — no accounting change";
  if (a.startsWith("CREATE") || a === "CREATED" || a === "POSTED") return "Created";
  if (a.startsWith("UPDATE") || a === "EDITED" || a === "REPLACED") return "Edited";
  if (a.includes("DELETE") || a === "VOIDED" || a === "CANCELLED") return "Deleted";
  if (a.includes("REVERSE")) return "Reversed";
  return action.replaceAll("_", " ");
}

function Page() {
  return <AuditorDesk auditTrail={<AuditTrailPanel />} />;
}

function AuditTrailPanel() {
  const { settings } = useApp();
  const pcZone = usePcTimeZone();
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(todayLocal);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [data, setData] = useState<Awaited<ReturnType<typeof listAudit>> | null>(null);
  const { sortKey, sortDir, onSort } = useListSort("audit");

  async function run() {
    setErr("");
    setBusy(true);
    try {
      setData(await listAudit({ data: { from, to, q, sortBy: sortKey, sortDir } }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not run audit trail");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void run();
    // Date and search stay on Run. Sort reloads before the audit limit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortKey, sortDir]);

  const period = `${formatDate(from)} – ${formatDate(to)}`;
  const events = data?.events || [];
  const chains = data?.chains || [];
  const limitNote = events.length >= 500 ? "Showing 500 events in this order. Narrow the period or search to review further activity." : "";

  function pack() {
    const title = "Audit Trail";
    // Fix 746: the Activity table is built by the common report platform (columns set in Settings > Report design)
    const table = tablePack({
      reportKey: "audit-trail",
      title,
      basis: ["All activity. Journal version history is in Audit Trail Detail Report (Excel). Statements use the current amount.", limitNote].filter(Boolean).join(" "),
      period,
      company: { company_name: settings?.company_name, address: settings?.address, phone: settings?.phone, email: settings?.email, vat_trn: settings?.vat_trn, logo_url: settings?.logo_url },
      currency: settings?.currency || "AED",
      chips: q.trim() ? [`Search: ${q.trim()}`] : [],
      rows: events.map((r) => ({ when: formatPcTime(r.createdAt, pcZone), user: r.userName, action: eventLabel(r.action), type: r.entityType, no: r.entityNo, party: r.customerName, amount: r.amount, notes: r.notes })),
      tiles: [{ label: "Events", value: String(events.length) }],
      excel: { name: "Activity", title: "Activity", subtitle: `${period}${limitNote ? ` · ${limitNote}` : ""}`, file: "Audit-Trail" },
    });
    return {
      title,
      html: table.fullHtml,
      sheets: [
        {
          name: "Journal chain",
          title,
          subtitle: `${period}${limitNote ? ` · ${limitNote}` : ""}`,
          headers: ["Document", "Type", "Date", "Journal", "Kind", "Status", "Amount", "Current"],
          rows: chains.flatMap((c) =>
            c.journals.map((j) => [c.refNo, c.sourceType, j.date, `J-${j.entryNo}`, j.kind, j.status, j.amount, j.live ? "CURRENT" : ""]),
          ),
        },
        ...table.sheets,
      ],
    };
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-2xl font-semibold">Audit Trail</h1>
        <p className="text-sm text-muted">
          All activity (who saved what). Journal version history is not shown here — use Audit Trail Detail Report (Excel). Statements still use the current amount only.
        </p>
      </div>
      {err && <Alert tone="danger">{err}</Alert>}
      <Card className="grid gap-3 sm:grid-cols-4">
        <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Field label="Search" className="sm:col-span-2"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Document, user, action…" /></Field>
        <div className="flex flex-wrap gap-2 sm:col-span-4">
          <Button type="button" disabled={busy} onClick={() => void run()}>{busy ? "Running…" : "Run"}</Button>
          <Button type="button" variant="secondary" disabled={!data} onClick={() => printHtml(pack().title, pack().html)}>
            <Printer className="h-4 w-4" /> Print
          </Button>
          <Button type="button" variant="secondary" disabled={!data} onClick={() => exportReportPdf(pack().title, pack().html, { onError: setErr })}>
            PDF
          </Button>
          <Button type="button" variant="secondary" disabled={!data} onClick={() => downloadExcel("Audit-Trail", pack().sheets.filter((s) => s.name === "Activity"))}>
            <FileSpreadsheet className="h-4 w-4" /> Excel
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={!data || !chains.length}
            onClick={() =>
              downloadExcel("Audit-Trail-Detail", pack().sheets.filter((s) => s.name === "Journal chain"))
            }
          >
            <FileSpreadsheet className="h-4 w-4" /> Audit Trail Detail Report
          </Button>
        </div>
      </Card>

      <Card className="space-y-2">
        <h2 className="font-semibold">All activity</h2>
        <div className="sjmr-list">
        <ResizableListTable listId="audit-log" className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-muted">
            <tr>
              <SortTh label="When" col="date" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="User" col="user" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="Action" col="action" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="Document" col="doc" sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <SortTh label="Amount" col="amount" sortKey={sortKey} sortDir={sortDir} onSort={onSort} align="right" />
            </tr>
          </thead>
          <tbody>
            {events.length ? events.map((r) => (
              <tr key={r.id} className="border-t border-border">
                <td data-label="When" className="text-xs text-muted">{formatPcTime(r.createdAt, pcZone)}</td>
                <td data-label="User">{r.userName}</td>
                <td data-label="Action">{eventLabel(r.action)}</td>
                <td data-label="Document">
                  <span className="mr-1">{r.entityType}</span>
                  <DocRefLink kind={r.entityType} id={r.entityId} no={r.entityNo} />
                  {r.customerName ? <span className="ml-1 text-muted">{r.customerName}</span> : null}
                </td>
                <td data-label="Amount" className="is-money text-right">{r.amount != null ? formatCurrency(r.amount) : ""}</td>
              </tr>
            )) : <tr><td className="is-span py-3 text-muted" colSpan={5} data-label="">{busy ? "Loading…" : "No activity in this period."}</td></tr>}
          </tbody>
        </ResizableListTable>
        </div>
        {events.length >= 500 ? <p className="text-xs text-muted">Showing 500 events in this order. The period and search are applied before this limit. Print and Excel use this same order. This is not a running-balance report.</p> : null}
      </Card>
    </div>
  );
}
