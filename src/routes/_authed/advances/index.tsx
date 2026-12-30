import { Money } from "@/components/money";
import { exportReportPdf } from "@/lib/report-pdf";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  advanceHistory,
  deleteAdvance,
  listAdvances,
  listEmployees,
  postAdvance,
  saveAdvance,
} from "@/lib/server/payroll";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { formatDate } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Alert, Badge, Button, Card, Field, Input, Select } from "@/components/ui";
import { DataList, useListSort } from "@/components/data-list";
import { rowDeleteAllowed } from "@/lib/delete-visibility";
import { RowMenu } from "@/components/row-menu";
import { advanceHistoryHtml } from "@/lib/payroll-print";
import { confirmTransactionSave } from "@/lib/confirm-transaction";
import { MoneySelect } from "@/components/money-accounts";

export const Route = createFileRoute("/_authed/advances/")({ component: Page });

function Page() {
  const { can, settings } = useApp();
  const { sortKey, sortDir, onSort } = useListSort("advances");
  const list = useQuery({ queryKey: ["advances", sortKey, sortDir], queryFn: () => listAdvances({ data: { sortBy: sortKey, sortDir } }) });
  const emps = useQuery({ queryKey: ["employees"], queryFn: () => listEmployees({ data: { q: "" } }) });
  const [employeeId, setEmployeeId] = useState("");
  const [type, setType] = useState("advance");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [entryDate, setEntryDate] = useState(new Date().toISOString().slice(0, 10));
  const [cash, setCash] = useState("");
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [busy, setBusy] = useState(false);

  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-semibold">Advances & deductions</h1>
      <p className="text-sm text-muted">
        Drafts do not hit the books and are not recovered on payroll. Posting an advance debits Employee Advances and credits Bank. Deductions have no cash JV until payroll recovers them.
      </p>
      {can("advances", "add") && (
        <Card className="grid gap-3 md:grid-cols-2">
          {err && <div className="md:col-span-2"><Alert tone="danger">{err}</Alert></div>}
          {ok && <div className="md:col-span-2"><Alert tone="success">{ok}</Alert></div>}
          <Field label="Employee">
            <Select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
              <option value="">Select</option>
              {(emps.data || []).map((e) => <option key={e.id} value={e.id}>{e.employeeCode} · {e.name}</option>)}
            </Select>
          </Field>
          <Field label="Type">
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="advance">Advance (cash out)</option>
              <option value="deduction">Deduction (non-cash)</option>
            </Select>
          </Field>
          <Field label="Amount"><Input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Date"><Input type="date" value={entryDate} onChange={(e) => setEntryDate(e.target.value)} /></Field>
          <Field label="Description" className="md:col-span-2"><Input value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
          {type === "advance" && (
            <Field label="Paid from">
              <MoneySelect method="CASH" value={cash} onChange={setCash} />
            </Field>
          )}
          <div className="flex gap-2 md:col-span-2">
            <Button type="button" disabled={busy} onClick={async () => {
              if (busy) return;
              setErr("");
              if (!employeeId) {
                setErr("Select an employee");
                return;
              }
              if (!(Number(amount) > 0)) {
                setErr("Enter an amount");
                return;
              }
              const ok = await confirmTransactionSave("advance");
              if (!ok) return;
              setBusy(true);
              try {
                const r = await saveAdvance({ data: { employeeId, type, amount: Number(amount), description, entryDate, cashAccount: cash } });
                setOk(`Draft ${r.advanceNo} saved`); list.refetch();
                setAmount(""); setDescription(""); // a second press cannot save the same draft again
              } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
              finally { setBusy(false); }
            }}>{busy ? "Saving…" : "Save draft"}</Button>
          </div>
        </Card>
      )}
      {list.isError ? <p className="text-sm text-danger">{list.error instanceof Error ? list.error.message : "Could not load advances"}</p> : null}
      <DataList
        listId="advances"
        rows={list.data || []}
        phone={{
          date: (a) => a.entryDate,
          title: (a) => a.advanceNo,
          amount: (a) => <Money value={a.amount} />,
          party: (a) => `${a.employeeCode} · ${a.employeeName}`,
          chip: (a) => ({ text: a.postingStatus === "posted" ? (Number(a.outstanding) > 0.005 ? "OUTSTANDING" : "SETTLED") : "DRAFT", tone: a.postingStatus !== "posted" ? "none" : Number(a.outstanding) > 0.005 ? "wait" : "ok" }),
          due: (a) => (a.postingStatus === "posted" && Number(a.outstanding) > 0.005 ? <>Outstanding <Money value={a.outstanding} /></> : null),
          note: (a) => String(a.type || ""),
        }}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={list.isLoading ? "Loading advances…" : "No advances yet. Save a draft first — it will not appear on payroll until posted."}
        limitNote={(list.data || []).length >= 200 ? "Showing 200 advances in this order. Outstanding is calculated, then sorted, before this limit." : ""}
        columns={[
          {
            key: "doc",
            label: "No",
            lock: true,
            pt: 110,
            minPt: 72,
            maxPt: 240,
            plain: (a) => a.advanceNo,
            sorts: [{ key: "doc", label: "No" }],
            render: (a) => a.advanceNo,
          },
          { key: "date", label: "Date", pt: 100, minPt: 72, maxPt: 240, plain: (a) => a.entryDate, sorts: [{ key: "date", label: "Date" }], render: (a) => formatDate(a.entryDate) },
          { key: "name", label: "Employee", flex: true, pt: 220, minPt: 140, plain: (a) => `${a.employeeCode} ${a.employeeName}`, sorts: [{ key: "employee", label: "Employee" }], title: (a) => `${a.employeeCode} · ${a.employeeName}`, render: (a) => <>{a.employeeCode} · {a.employeeName}</> },
          { key: "type", label: "Type", pt: 100, minPt: 72, maxPt: 240, sorts: [{ key: "type", label: "Type" }], render: (a) => a.type },
          { key: "amount", label: "Amount", align: "right", pt: 120, minPt: 72, maxPt: 240, sorts: [{ key: "amount", label: "Amount" }], render: (a) => <Money value={a.amount} /> },
          { key: "outstanding", label: "Outstanding", align: "right", pt: 120, minPt: 72, maxPt: 240, sorts: [{ key: "outstanding", label: "Outstanding" }], render: (a) => <Money value={a.outstanding} /> },
          { key: "status", label: "Status", pt: 120, minPt: 72, maxPt: 240, sorts: [{ key: "status", label: "Status" }], render: (a) => <Badge tone={a.postingStatus === "posted" ? "success" : "muted"}>{a.postingStatus}</Badge> },
          {
            key: "actions",
            label: "Actions",
            align: "right",
            lock: true,
            render: (a) => (
              <RowMenu
                label={`Actions for advance ${a.advanceNo}`}
                items={[
                  a.postingStatus === "draft" && can("advances", "add")
                    ? { key: "post", label: "Post", onSelect: async () => {
                      const ok = await confirmTransactionSave("advance");
                      if (!ok) return;
                      try { await postAdvance({ data: { id: a.id } }); list.refetch(); } catch (e) { alert(e instanceof Error ? e.message : "Failed"); }
                    } }
                    : null,
                  {
                    key: "pdf",
                    label: "PDF",
                    onSelect: async () => {
                      const h = await advanceHistory({ data: { employeeId: a.employeeId } });
                      exportReportPdf("Advance details", advanceHistoryHtml(settings, { name: h.employee.name, code: h.employee.employeeCode, events: h.events }), { onError: setErr });
                    },
                  },
                  rowDeleteAllowed(can, settings, "advances")
                    ? {
                        key: "del",
                        label: "Delete",
                        destructive: true,
                        onSelect: async () => {
                          const pin = await confirmHiSecDelete(`Delete ${a.advanceNo}?`);
                          if (!pin) return;
                          try { await deleteAdvance({ data: { id: a.id, hiSecPin: pin } }); list.refetch(); }
                          catch (e) { alert(e instanceof Error ? e.message : "Failed"); }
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
