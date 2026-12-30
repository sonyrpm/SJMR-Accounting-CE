import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { listPayrollRuns, startPayrollRun, deletePayrollRun } from "@/lib/server/payroll";
import { formatDate, formatMonthYear } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Alert, Badge, Button, Card, Field, Input } from "@/components/ui";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { TxnLink } from "@/components/doc-ref-link";
import { docWindowKey } from "@/lib/doc-ref";
import { openAppPath } from "@/lib/doc-window";
import { wantsNewWindow } from "@/lib/ui-prefs";
import { DataList, useListSort } from "@/components/data-list";
import { rowDeleteAllowed } from "@/lib/delete-visibility";
import { RowMenu } from "@/components/row-menu";

export const Route = createFileRoute("/_authed/payroll/")({ component: Page });

function monthBounds() {
  const d = new Date();
  const from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const to = `${from.slice(0, 8)}${String(last).padStart(2, "0")}`;
  return { from, to };
}

function Page() {
  const { can, settings } = useApp();
  const nav = useNavigate();
  const { sortKey, sortDir, onSort } = useListSort("payroll-runs");
  const list = useQuery({ queryKey: ["payroll-runs", sortKey, sortDir], queryFn: () => listPayrollRuns({ data: { sortBy: sortKey, sortDir } }) });
  const b = monthBounds();
  const [from, setFrom] = useState(b.from);
  const [to, setTo] = useState(b.to);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-semibold">Payroll runs</h1>
      <p className="text-sm text-muted">
        A full month is always 30 worked days — never 31. Posting creates Salaries Expense / Payable plus recoveries in one journal. Cash is paid separately on Salary Payments.
      </p>
      {can("payroll", "add") && (
        <Card className="grid gap-3 md:grid-cols-4">
          {err && <div className="md:col-span-4"><Alert tone="danger">{err}</Alert></div>}
          <Field label="Period from"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Period to"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <div className="flex items-end">
            <Button type="button" disabled={busy} onClick={async () => {
              setErr(""); setBusy(true);
              try {
                const r = await startPayrollRun({ data: { periodFrom: from, periodTo: to } });
                if (wantsNewWindow()) void openAppPath(`/payroll/${r.id}`, docWindowKey("PayrollRun", r.id), "Payroll run");
                else nav({ to: "/payroll/$id", params: { id: r.id } });
              } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
              finally { setBusy(false); }
            }}>{busy ? "Starting…" : "New run"}</Button>
          </div>
        </Card>
      )}
      {list.isError ? <p className="text-sm text-danger">{list.error instanceof Error ? list.error.message : "Could not load payroll runs"}</p> : null}
      <DataList
        listId="payroll"
        rows={list.data || []}
        phone={{
          date: (r) => r.periodFrom,
          title: (r) => (
            <TxnLink to="/payroll/$id" params={{ id: r.id }} href={`/payroll/${r.id}`} windowKey={docWindowKey("PayrollRun", r.id)} title="Open payroll run" className="text-primary hover:underline">{r.runNo}</TxnLink>
          ),
          amount: (r) => formatMonthYear(r.periodFrom),
          party: (r) => `${formatDate(r.periodFrom)} – ${formatDate(r.periodTo)}`,
          chip: (r) => ({ text: String(r.status || "").toUpperCase(), tone: r.status === "posted" ? "ok" : r.status === "reversed" ? "bad" : "none" }),
        }}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={list.isLoading ? "Loading payroll runs…" : "No payroll runs yet."}
        limitNote={(list.data || []).length >= 100 ? "Showing 100 payroll runs in this order. Sort is applied before this limit." : ""}
        columns={[
          {
            key: "doc",
            label: "Run",
            width: "9rem",
            sorts: [{ key: "doc", label: "Run" }],
            render: (r) => (
              <TxnLink to="/payroll/$id" params={{ id: r.id }} href={`/payroll/${r.id}`} windowKey={docWindowKey("PayrollRun", r.id)} title="Open payroll run" className="font-medium text-primary hover:underline">{r.runNo}</TxnLink>
            ),
          },
          { key: "month", label: "Month", width: "9rem", sorts: [{ key: "period", label: "Month" }], render: (r) => formatMonthYear(r.periodFrom) },
          { key: "period", label: "Period", sorts: [{ key: "period", label: "Period" }], render: (r) => <>{formatDate(r.periodFrom)} – {formatDate(r.periodTo)}</> },
          { key: "status", label: "Status", width: "8rem", sorts: [{ key: "status", label: "Status" }], render: (r) => <Badge tone={r.status === "posted" ? "success" : r.status === "reversed" ? "danger" : "muted"}>{r.status}</Badge> },
          {
            key: "actions",
            label: "Actions",
            align: "right",
            width: "8rem",
            render: (r) => (
              <RowMenu
                label={`Actions for payroll ${r.runNo}`}
                items={[
                  rowDeleteAllowed(can, settings, "payroll", r.status !== "posted")
                    ? {
                        key: "del",
                        label: "Delete",
                        destructive: true,
                        onSelect: async () => {
                          const pin = await confirmHiSecDelete(`Delete draft ${r.runNo}?`);
                          if (!pin) return;
                          try {
                            await deletePayrollRun({ data: { id: r.id, hiSecPin: pin } });
                            list.refetch();
                          } catch (e) {
                            setErr(e instanceof Error ? e.message : "Could not delete");
                          }
                        },
                      }
                    : null,
                ]}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
