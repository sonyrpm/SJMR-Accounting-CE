import { Money } from "@/components/money";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { deleteEmployeePayment, employeePayables, listEmployeePayments, listEmployees, listPayrollRuns, saveEmployeePayment } from "@/lib/server/payroll";
import { formatCurrency, formatDate } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { MoneySelect } from "@/components/money-accounts";
import { DataList, useListSort } from "@/components/data-list";
import { rowDeleteAllowed } from "@/lib/delete-visibility";
import { RowMenu } from "@/components/row-menu";
import { confirmTransactionSave } from "@/lib/confirm-transaction";

export const Route = createFileRoute("/_authed/employee-payments/")({ component: Page });

function Page() {
  const { can, settings } = useApp();
  const { sortKey, sortDir, onSort } = useListSort("employee-payments");
  const list = useQuery({ queryKey: ["emp-payments", sortKey, sortDir], queryFn: () => listEmployeePayments({ data: { sortBy: sortKey, sortDir } }) });
  const emps = useQuery({ queryKey: ["employees"], queryFn: () => listEmployees({ data: { q: "" } }) });
  const runs = useQuery({ queryKey: ["payroll-runs"], queryFn: () => listPayrollRuns() });
  const [employeeId, setEmployeeId] = useState("");
  const [payrollRunId, setPayrollRunId] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [method, setMethod] = useState("BANK_TRANSFER");
  const [cash, setCash] = useState("");
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [due, setDue] = useState<{ outstanding: number; runOutstanding: number } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!employeeId) {
      setDue(null);
      return;
    }
    employeePayables({ data: { employeeId, payrollRunId: payrollRunId || undefined } })
      .then(setDue)
      .catch(() => setDue(null));
  }, [employeeId, payrollRunId]);

  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-semibold">Salary payments</h1>
      <p className="text-sm text-muted">
        Pays the employee — Dr Salaries Payable, Cr Bank/Cash. This is not a vendor payment and does not change supplier balances.
      </p>
      {can("employeePayments", "add") && (
        <Card className="grid gap-3 md:grid-cols-2">
          {err && <div className="md:col-span-2"><Alert tone="danger">{err}</Alert></div>}
          {ok && <div className="md:col-span-2"><Alert tone="success">{ok}</Alert></div>}
          <Field label="Employee">
            <Select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
              <option value="">Select employee</option>
              {(emps.data || []).map((e) => <option key={e.id} value={e.id}>{e.employeeCode} · {e.name}</option>)}
            </Select>
          </Field>
          <Field label="Payroll run (optional)">
            <Select value={payrollRunId} onChange={(e) => setPayrollRunId(e.target.value)}>
              <option value="">Unallocated</option>
              {(runs.data || []).filter((r) => r.status === "posted").map((r) => (
                <option key={r.id} value={r.id}>{r.runNo}</option>
              ))}
            </Select>
          </Field>
          {due && (
            <div className="md:col-span-2 rounded-md bg-sunken px-3 py-2 text-sm">
              Outstanding salary {formatCurrency(due.outstanding)}
              {payrollRunId ? ` · This run ${formatCurrency(due.runOutstanding)}` : ""}
            </div>
          )}
          <Field label="Amount"><Input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Method">
            <Select value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="BANK_TRANSFER">BANK_TRANSFER</option>
              <option value="CASH">CASH</option>
              <option value="CHEQUE">CHEQUE</option>
            </Select>
          </Field>
          <Field label="Bank / cash account">
            <MoneySelect method={method} value={cash} onChange={setCash} />
          </Field>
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
            const ok = await confirmTransactionSave("salary payment");
            if (!ok) return;
            setBusy(true);
            try {
              const r = await saveEmployeePayment({
                data: { employeeId, payrollRunId: payrollRunId || null, amount: Number(amount), paymentDate: date, paymentMethod: method, cashAccount: cash },
              });
              setOk(`Payment ${r.paymentNo} posted`); list.refetch();
              setAmount(""); // a second press cannot pay the same salary again
              if (employeeId) setDue(await employeePayables({ data: { employeeId, payrollRunId: payrollRunId || undefined } }));
            } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
            finally { setBusy(false); }
          }}>{busy ? "Saving…" : "Pay salary"}</Button>
        </Card>
      )}
      {list.isError ? <p className="text-sm text-danger">{list.error instanceof Error ? list.error.message : "Could not load salary payments"}</p> : null}
      <DataList
        listId="employee-payments"
        rows={list.data || []}
        phone={{
          date: (p) => p.paymentDate,
          title: (p) => p.paymentNo,
          amount: (p) => <Money value={p.amount} />,
          party: (p) => `${p.employeeCode} · ${p.employeeName}`,
          chip: () => ({ text: "PAID", tone: "ok" }),
          note: (p) => (p.runNo ? `Run ${p.runNo}` : ""),
        }}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={list.isLoading ? "Loading salary payments…" : "No salary payments yet. Post a payroll run first, then pay from here — not from vendor payments."}
        limitNote={(list.data || []).length >= 200 ? "Showing 200 salary payments in this order. Sort is applied before this limit." : ""}
        columns={[
          {
            key: "doc",
            label: "No",
            lock: true,
            pt: 110,
            minPt: 72,
            maxPt: 240,
            plain: (p) => p.paymentNo,
            sorts: [{ key: "doc", label: "No" }],
            render: (p) => p.paymentNo,
          },
          { key: "date", label: "Date", pt: 100, minPt: 72, maxPt: 240, plain: (p) => p.paymentDate, sorts: [{ key: "date", label: "Date" }], render: (p) => formatDate(p.paymentDate) },
          { key: "name", label: "Employee", flex: true, pt: 220, minPt: 140, plain: (p) => `${p.employeeCode} ${p.employeeName}`, sorts: [{ key: "employee", label: "Employee" }], title: (p) => `${p.employeeCode} · ${p.employeeName}`, render: (p) => <>{p.employeeCode} · {p.employeeName}</> },
          { key: "run", label: "Run", pt: 100, minPt: 72, maxPt: 240, sorts: [{ key: "run", label: "Run" }], render: (p) => p.runNo || "—" },
          { key: "amount", label: "Amount", align: "right", pt: 120, minPt: 72, maxPt: 240, sorts: [{ key: "amount", label: "Amount" }], render: (p) => <Money value={p.amount} /> },
          {
            key: "actions",
            label: "Actions",
            align: "right",
            lock: true,
            render: (p) => (
              <RowMenu
                label={`Actions for salary payment ${p.paymentNo}`}
                items={[
                  rowDeleteAllowed(can, settings, "employeePayments")
                    ? {
                        key: "del",
                        label: "Delete",
                        destructive: true,
                        onSelect: async () => {
                          const pin = await confirmHiSecDelete(`Delete ${p.paymentNo}?`);
                          if (!pin) return;
                          await deleteEmployeePayment({ data: { id: p.id, hiSecPin: pin } });
                          list.refetch();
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
