import { ResizableListTable } from "@/components/list-column-resize";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { rowMatchesQuery } from "@/lib/list-columns";
import { deleteEmployee, employeeSalaryStatement, getEmployee, listEmployees, saveEmployee, advanceHistory } from "@/lib/server/payroll";
import { confirmChoice } from "@/components/confirm-dialog";
import { confirmHiSecDelete, askHiSecPin } from "@/lib/hi-sec";
import { listAccounts } from "@/lib/server/ledger";
import { formatCurrency } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Alert, Badge, Button, Card, Field, Input, Select } from "@/components/ui";
import { printHtml } from "@/lib/report-export";
import { advanceHistoryHtml, salaryStatementHtml } from "@/lib/payroll-print";
import { ExcelExportButton } from "@/components/excel-export-button";
import { useListSort } from "@/components/data-list";
import { rowDeleteAllowed } from "@/lib/delete-visibility";
import { RowMenu } from "@/components/row-menu";
import { PhoneCards } from "@/components/phone-list";
import { nameInitial } from "@/lib/phone-list";
import { localTodayISO } from "@/lib/utils";
import { openAppPath } from "@/lib/doc-window";
import { compareList, type SortKind } from "@/lib/list-order";

export const Route = createFileRoute("/_authed/employees/")({ component: Page });

const empty = {
  employeeCode: "",
  name: "",
  designation: "",
  basicSalary: "3000",
  otherAllowances: "0",
  otRate: "20",
  bankName: "ADCB",
  iban: "",
  joinDate: "",
  status: "active",
  expenseAccountCode: "11003",
  payableAccountCode: "5001",
  advancesAccountCode: "2001",
  dutyFrom: "08:00",
  dutyTo: "19:00",
  restFrom: "13:00",
  restTo: "15:00",
  normalHours: "9",
  defaultDeductionHours: "0",
  noOvertime: false,
};

function Page() {
  const { can, settings, staff } = useApp();
  const list = useQuery({ queryKey: ["employees"], queryFn: () => listEmployees({ data: { q: "" } }) });
  const accounts = useQuery({ queryKey: ["coa"], queryFn: () => listAccounts({ data: { q: "" } }) });
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState("");
  const [glLocked, setGlLocked] = useState(false);
  const [form, setForm] = useState(empty);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: string) => setForm((p) => ({ ...p, [k]: v }));
  const accs = accounts.data || [];
  const [eq, setEq] = useState("");
  const { sortKey, sortDir, onSort } = useListSort("employees");
  const staffRows = useMemo(() => {
    let rows = list.data || [];
    if (eq.trim()) rows = rows.filter((e) => rowMatchesQuery([e.employeeCode, e.name, e.designation, e.status, e.joinDate, e.bankName, e.iban, e.basicSalary].join(" | "), eq));
    const key = sortKey || "code";
    const dir = sortKey ? sortDir : "asc";
    const pendingOf = (e: (typeof rows)[number]) => ("salaryPending" in e ? Number((e as { salaryPending?: number }).salaryPending) : 0) || 0;
    const kind: SortKind = key === "code" ? "doc" : key === "basic" || key === "pending" ? "number" : key === "status" ? "status" : "text";
    const read = (e: (typeof rows)[number]) => key === "name" ? e.name : key === "desig" ? e.designation : key === "basic" ? Number(e.basicSalary) || 0 : key === "pending" ? pendingOf(e) : key === "status" ? e.status : e.employeeCode;
    return [...rows].sort((a, b) => compareList(read(a), read(b), kind, dir) || a.id.localeCompare(b.id));
  }, [list.data, eq, sortKey, sortDir]);
  const sortHead = (key: string, label: string, right = false) => {
    const active = sortKey === key;
    return (
      <th className={right ? "text-right" : ""} aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
        <button type="button" className="sjmr-sort" aria-pressed={active} onClick={() => onSort(key)}>
          {label}{active ? (sortDir === "asc" ? " ↑" : " ↓") : ""}
        </button>
      </th>
    );
  };

  const rowMenu = (e: (typeof staffRows)[number]) => (
      <RowMenu
        label={`Actions for employee ${e.employeeCode}`}
        items={[
          can("employees", "edit")
            ? {
                key: "edit",
                label: "Edit",
                onSelect: async () => {
                  setEditId(e.id);
                  const full = await getEmployee({ data: { id: e.id } });
                  setGlLocked(full.glLocked);
                  setForm({
                    employeeCode: e.employeeCode, name: e.name, designation: e.designation,
                    basicSalary: String(e.basicSalary), otherAllowances: String(e.otherAllowances),
                    otRate: String(e.otRate), bankName: e.bankName, iban: e.iban, joinDate: e.joinDate,
                    status: e.status, expenseAccountCode: e.expenseAccountCode, payableAccountCode: e.payableAccountCode,
                    advancesAccountCode: e.advancesAccountCode, dutyFrom: e.dutyFrom, dutyTo: e.dutyTo,
                    restFrom: e.restFrom, restTo: e.restTo, normalHours: String(e.normalHours),
                    defaultDeductionHours: String(e.defaultDeductionHours ?? 0),
                    noOvertime: Boolean(e.noOvertime),
                  });
                  setOpen(true); setErr("");
                },
              }
            : null,
          can("employees", "edit") && e.status === "active"
            ? { key: "off", label: "Deactivate", onSelect: async () => { await saveEmployee({ data: { ...e, status: "inactive" } }); list.refetch(); } }
            : null,
          { key: "ts", label: "Timesheet", onSelect: () => openAppPath(`/timesheets?employeeId=${encodeURIComponent(e.id)}`, `sjmr_ts_${e.id}`, "Timesheet", true) },
          {
            key: "adv",
            label: "Advances",
            onSelect: async () => {
              const h = await advanceHistory({ data: { employeeId: e.id } });
              printHtml("Advance details", advanceHistoryHtml(settings, { name: h.employee.name, code: h.employee.employeeCode, events: h.events }));
            },
          },
          staff?.role === "ADMIN" || staff?.role === "SUPERADMIN"
            ? {
                key: "rep",
                label: "Report",
                onSelect: async () => {
                  let pin = "";
                  if (staff?.role !== "SUPERADMIN") {
                    const asked = await askHiSecPin("Enter the Hi-Sec PIN to open the salary statement.");
                    if (!asked) return;
                    pin = asked;
                  }
                  try {
                    const s = await employeeSalaryStatement({ data: { employeeId: e.id, hiSecPin: pin } });
                    printHtml("Salary statement", salaryStatementHtml(settings, s));
                  } catch (err) {
                    alert(err instanceof Error ? err.message : "Failed");
                  }
                },
              }
            : null,
          rowDeleteAllowed(can, settings, "employees")
            ? {
                key: "del",
                label: "Delete",
                destructive: true,
                onSelect: async () => {
                  const pin = await confirmHiSecDelete(`Delete ${e.name}? Blocked if they have payroll or advances.`);
                  if (!pin) return;
                  try { await deleteEmployee({ data: { id: e.id, hiSecPin: pin } }); list.refetch(); }
                  catch (err) { alert(err instanceof Error ? err.message : "Failed"); }
                },
              }
            : null,
        ]}
      />
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold">Employees</h1>
          <p className="text-sm text-muted">Master records for payroll. GL accounts lock after the first posted run or advance.</p>
        </div>
        {can("employees", "add") && (
          <Button type="button" onClick={() => { setEditId(""); setGlLocked(false); setForm(empty); setOpen(true); setErr(""); }}>
            New employee
          </Button>
        )}
        <ExcelExportButton screen="employees" />
      </div>
      <Input className="max-w-md" value={eq} onChange={(e) => setEq(e.target.value)} placeholder="Search name, code, designation, bank, IBAN, join date" />
      <div className="sjmr-phone-only">
        <PhoneCards
          rows={staffRows}
          today={localTodayISO()}
          empty={list.isLoading ? "Loading employees…" : "No employees yet."}
          spec={{
            date: () => "",
            group: (e) => {
              const letter = nameInitial(e.name);
              return { key: letter, label: letter };
            },
            noun: { one: "employee", many: "employees" },
            title: (e) => e.name,
            amount: (e) => formatCurrency(e.basicSalary),
            party: (e) => [e.employeeCode, e.designation].filter(Boolean).join(" · "),
            chip: (e) => ({ text: e.status === "active" ? "ACTIVE" : "INACTIVE", tone: e.status === "active" ? "ok" : "none" }),
            due: (e) => {
              const pending = ("salaryPending" in e ? Number((e as { salaryPending?: number }).salaryPending) : 0) || 0;
              return pending > 0.005 ? <>Pending {formatCurrency(pending)}</> : null;
            },
            actions: (e) => rowMenu(e),
          }}
        />
      </div>
      <div className="sjmr-list sjmr-has-phone rounded-xl border border-border bg-surface">
        <ResizableListTable listId="employees" className="w-full text-sm">
          <colgroup>
            <col style={{ width: "7rem" }} />
            <col />
            <col style={{ width: "10rem" }} />
            <col style={{ width: "8rem" }} />
            <col style={{ width: "9rem" }} />
            <col style={{ width: "7rem" }} />
            <col style={{ width: "16rem" }} />
          </colgroup>
          <thead className="text-left text-xs uppercase text-muted">
            <tr>
              {sortHead("code", "Code")}
              {sortHead("name", "Name")}
              {sortHead("desig", "Designation")}
              {sortHead("basic", "Basic", true)}
              {sortHead("pending", "Salary pending", true)}
              {sortHead("status", "Status")}
              <th />
            </tr>
          </thead>
          <tbody>
            {staffRows.map((e) => (
              <tr key={e.id} className="border-t border-border">
                <td data-label="Code" className="font-mono text-xs">{e.employeeCode}</td>
                <td data-label="Name" className="is-name" title={e.name}>{e.name}</td>
                <td data-label="Designation" className="text-muted">{e.designation}</td>
                <td data-label="Basic" className="is-money text-right">{formatCurrency(e.basicSalary)}</td>
                <td data-label="Salary pending" className="is-money text-right">{formatCurrency(("salaryPending" in e ? Number((e as { salaryPending?: number }).salaryPending) : 0) || 0)}</td>
                <td data-label="Status"><Badge tone={e.status === "active" ? "success" : "muted"}>{e.status}</Badge></td>
                <td data-label="Actions" className="is-actions">
                  {rowMenu(e)}
                </td>
              </tr>
            ))}
            {!staffRows.length && (
              <tr><td className="is-span text-muted" colSpan={7} data-label="">{list.isLoading ? "Loading employees…" : "No employees yet."}</td></tr>
            )}
          </tbody>
        </ResizableListTable>
      </div>
      {open && (
        <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4">
          <Card className="max-h-[92vh] w-full max-w-2xl space-y-3 overflow-y-auto">
            <h2 className="font-semibold">{editId ? "Edit employee" : "New employee"}</h2>
            {err && <Alert tone="danger">{err}</Alert>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Employee code"><Input value={form.employeeCode} onChange={(e) => set("employeeCode", e.target.value)} placeholder="Auto if blank" /></Field>
              <Field label="Name"><Input value={form.name} onChange={(e) => set("name", e.target.value)} /></Field>
              <Field label="Designation"><Input value={form.designation} onChange={(e) => set("designation", e.target.value)} /></Field>
              <Field label="Join date"><Input type="date" value={form.joinDate} onChange={(e) => set("joinDate", e.target.value)} /></Field>
              <Field label="Basic salary"><Input type="number" value={form.basicSalary} onChange={(e) => set("basicSalary", e.target.value)} /></Field>
              <Field label="Other allowances"><Input type="number" value={form.otherAllowances} onChange={(e) => set("otherAllowances", e.target.value)} /></Field>
              <Field label="OT rate / hour"><Input type="number" value={form.otRate} onChange={(e) => set("otRate", e.target.value)} /></Field>
              <Field label="Status">
                <Select value={form.status} onChange={(e) => set("status", e.target.value)}>
                  <option value="active">active</option>
                  <option value="inactive">inactive</option>
                </Select>
              </Field>
              <Field label="Bank name"><Input value={form.bankName} onChange={(e) => set("bankName", e.target.value)} /></Field>
              <Field label="IBAN / account"><Input value={form.iban} onChange={(e) => set("iban", e.target.value)} /></Field>
              <Field label="Duty from"><Input type="time" lang="en-US" step={60} value={form.dutyFrom} onChange={(e) => set("dutyFrom", e.target.value)} /></Field>
              <Field label="Duty to"><Input type="time" lang="en-US" step={60} value={form.dutyTo} onChange={(e) => set("dutyTo", e.target.value)} /></Field>
              <Field label="Rest from"><Input type="time" lang="en-US" step={60} value={form.restFrom} onChange={(e) => set("restFrom", e.target.value)} /></Field>
              <Field label="Rest to"><Input type="time" lang="en-US" step={60} value={form.restTo} onChange={(e) => set("restTo", e.target.value)} /></Field>
              <Field label="Normal working hours"><Input type="number" step="0.25" value={form.normalHours} onChange={(e) => set("normalHours", e.target.value)} /></Field>
              <Field label="Default deduction hours"><Input type="number" step="0.25" value={form.defaultDeductionHours} onChange={(e) => set("defaultDeductionHours", e.target.value)} /></Field>
              <label className="flex items-start gap-2 sm:col-span-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1 size-4"
                  checked={form.noOvertime}
                  onChange={(e) => {
                    const on = e.target.checked;
                    setForm((p) => ({
                      ...p,
                      noOvertime: on,
                      dutyFrom: p.dutyFrom || "08:00",
                      dutyTo: on ? (p.dutyTo === "19:00" || !editId ? "18:00" : p.dutyTo) : p.dutyTo === "18:00" ? "19:00" : p.dutyTo,
                      normalHours: on && p.normalHours === "9" ? "8" : !on && p.normalHours === "8" ? "9" : p.normalHours,
                    }));
                  }}
                />
                <span>
                  No overtime (office staff)
                  <span className="block text-[11px] text-muted">Present or absent only — overtime is not calculated. Default day 8:00 AM to 6:00 PM.</span>
                </span>
              </label>
              <Field label="Expense account">
                <Select value={form.expenseAccountCode} disabled={glLocked} onChange={(e) => set("expenseAccountCode", e.target.value)}>
                  {accs.filter((a) => a.type === "EXPENSE").map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}
                </Select>
              </Field>
              <Field label="Payable account">
                <Select value={form.payableAccountCode} disabled={glLocked} onChange={(e) => set("payableAccountCode", e.target.value)}>
                  {accs.filter((a) => a.type === "LIABILITY").map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}
                </Select>
              </Field>
              <Field label="Advances account" className="sm:col-span-2">
                <Select value={form.advancesAccountCode} disabled={glLocked} onChange={(e) => set("advancesAccountCode", e.target.value)}>
                  {accs.filter((a) => a.type === "ASSET").map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}
                </Select>
                {glLocked && <p className="mt-1 text-[11px] text-muted">GL accounts are locked after a posted payroll or advance.</p>}
              </Field>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" type="button" onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="button" disabled={busy} onClick={async () => {
                setErr("");
                setBusy(true);
                try {
                  const payload = {
                    id: editId || undefined,
                    employeeCode: form.employeeCode, name: form.name, designation: form.designation,
                    basicSalary: Number(form.basicSalary), otherAllowances: Number(form.otherAllowances),
                    otRate: Number(form.otRate), bankName: form.bankName, iban: form.iban, joinDate: form.joinDate,
                    status: form.status, expenseAccountCode: form.expenseAccountCode,
                    payableAccountCode: form.payableAccountCode, advancesAccountCode: form.advancesAccountCode,
                    dutyFrom: form.dutyFrom, dutyTo: form.dutyTo, restFrom: form.restFrom, restTo: form.restTo,
                    normalHours: Number(form.normalHours), defaultDeductionHours: Number(form.defaultDeductionHours),
                    noOvertime: Boolean(form.noOvertime),
                  };
                  try {
                    await saveEmployee({ data: payload });
                  } catch (e) {
                    const msg = e instanceof Error ? e.message : "Failed";
                    if (msg.includes("already exists") && msg.includes("named")) {
                      const ok = await confirmChoice(`${msg} Save anyway?`, {
                        title: "Save",
                        confirmLabel: "Save anyway",
                        cancelLabel: "Cancel",
                      });
                      if (!ok) throw e;
                      await saveEmployee({ data: { ...payload, allowDuplicateName: true } });
                    } else {
                      throw e;
                    }
                  }
                  setOpen(false); list.refetch();
                } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
                finally { setBusy(false); }
              }}>{busy ? "Saving…" : "Save"}</Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
