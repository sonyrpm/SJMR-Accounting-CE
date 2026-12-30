import { ResizableListTable } from "@/components/list-column-resize";
import { exportReportPdf } from "@/lib/report-pdf";
import { createFileRoute, useSearch } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import {
  deleteHoliday,
  listEmployees,
  listHolidays,
  loadTimesheet,
  saveHoliday,
  saveTimesheetDays,
} from "@/lib/server/payroll";
import { confirmChoice } from "@/components/confirm-dialog";
import { confirmTransactionSave } from "@/lib/confirm-transaction";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import {
  calcTimesheetDay,
  defaultRemarks,
  hoursToMinutes,
  isCopyExcludedDay,
  minutesToHours,
  timesheetWorkedDays,
  type DayType,
} from "@/lib/payroll-math";
import { formatDate } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { timesheetHtml } from "@/lib/payroll-print";
import { rowDeleteAllowed } from "@/lib/delete-visibility";
import { RowMenu } from "@/components/row-menu";
import { childSearchFlag } from "@/lib/ui-prefs";

export const Route = createFileRoute("/_authed/timesheets/")({
  component: Page,
  validateSearch: (s: Record<string, unknown>) => ({
    employeeId: String(s.employeeId || ""),
    child: childSearchFlag(s.child),
  }),
});

function monthBounds() {
  const d = new Date();
  const from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const to = `${from.slice(0, 8)}${String(last).padStart(2, "0")}`;
  return { from, to };
}

const TIME_INPUT = "mb-0 h-8 w-[8.5rem] min-w-[8.5rem]";

type SheetDay = NonNullable<Awaited<ReturnType<typeof loadTimesheet>>["days"]>[number];
type CopyKey = "dutyFrom" | "dutyTo" | "restFrom" | "restTo" | "timeIn" | "timeOut" | "deductionHours";

function CopyAllBtn({ onClick, label = "Copy all" }: { onClick: () => void; label?: string }) {
  return (
    <button
      type="button"
      className="mt-0.5 block text-[10px] font-medium uppercase tracking-wide text-primary hover:underline"
      onClick={onClick}
    >
      {label}
    </button>
  );
}

function TimeField({
  value,
  onChange,
  navKey,
  row,
  onEnterNav,
}: {
  value: string;
  onChange: (v: string) => void;
  navKey?: "in" | "out";
  row?: number;
  onEnterNav?: boolean;
}) {
  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (!onEnterNav || !navKey || row == null || e.key !== "Enter") return;
    e.preventDefault();
    const next = document.querySelector<HTMLInputElement>(`input[data-ts="${navKey}-${row + 1}"]`);
    next?.focus();
    next?.select();
  }
  return (
    <Input
      className={TIME_INPUT}
      type="time"
      lang="en-US"
      step={60}
      value={value}
      data-ts={navKey && row != null ? `${navKey}-${row}` : undefined}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
    />
  );
}

function Page() {
  const { can, settings } = useApp();
  const search = useSearch({ from: "/_authed/timesheets/" });
  const bounds = useMemo(monthBounds, []);
  const [employeeId, setEmployeeId] = useState(search.employeeId || "");
  const [from, setFrom] = useState(bounds.from);
  const [to, setTo] = useState(bounds.to);
  const [holName, setHolName] = useState("");
  const [holDate, setHolDate] = useState("");
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [noOvertime, setNoOvertime] = useState(false);
  const emps = useQuery({ queryKey: ["employees"], queryFn: () => listEmployees({ data: { q: "" } }) });
  const hols = useQuery({ queryKey: ["holidays"], queryFn: () => listHolidays() });
  const sheet = useQuery({
    queryKey: ["timesheet", employeeId, from, to],
    queryFn: () => loadTimesheet({ data: { employeeId, from, to } }),
    enabled: Boolean(employeeId),
  });
  const [days, setDays] = useState<SheetDay[]>([]);
  useEffect(() => {
    if (sheet.data) {
      setDays(sheet.data.days);
      setNoOvertime(Boolean(sheet.data.employee.noOvertime));
    }
  }, [sheet.data]);
  useEffect(() => {
    if (search.employeeId) setEmployeeId(search.employeeId);
  }, [search.employeeId]);

  function recalc(row: SheetDay, noOt = noOvertime): SheetDay {
    const calc = calcTimesheetDay({
      timeIn: row.timeIn,
      timeOut: row.timeOut,
      restFrom: row.restFrom,
      restTo: row.restTo,
      noRest: row.noRest,
      deductionHours: row.deductionHours,
      normalHours: row.normalHours,
      dayType: row.dayType,
      noOvertime: noOt,
    });
    return { ...row, workedHours: calc.workedHours, overtimeHours: calc.overtimeHours };
  }

  function bump(i: number, patch: Record<string, unknown>) {
    setDays((prev) => {
      const next = [...prev];
      next[i] = recalc({ ...next[i], ...patch });
      return next;
    });
  }

  function copyColumn(key: CopyKey) {
    setDays((prev) => {
      if (!prev.length) return prev;
      const src = prev[0][key];
      return prev.map((d, i) => {
        if (i === 0) return d;
        if (isCopyExcludedDay(d.dayType as DayType)) return d;
        return recalc({ ...d, [key]: src });
      });
    });
  }

  function clearColumn(key: "timeIn" | "timeOut") {
    setDays((prev) => prev.map((d) => (isCopyExcludedDay(d.dayType as DayType) ? d : recalc({ ...d, [key]: "" }))));
  }

  function applyNoOvertime(on: boolean) {
    setNoOvertime(on);
    setDays((prev) =>
      prev.map((d) => {
        const officeFill = on && d.dayType === "normal";
        const next = {
          ...d,
          dutyFrom: officeFill && (!d.dutyFrom || d.dutyFrom === "08:00") ? "08:00" : d.dutyFrom,
          dutyTo: officeFill && (d.dutyTo === "19:00" || !d.dutyTo) ? "18:00" : d.dutyTo,
          timeIn: officeFill && !d.timeIn ? "08:00" : d.timeIn,
          timeOut: officeFill && !d.timeOut ? "18:00" : d.timeOut,
        };
        return recalc(next, on);
      }),
    );
  }

  const hint = timesheetWorkedDays(days);
  const totals = {
    work: hint.workDays,
    ot: minutesToHours(days.reduce((s, d) => s + hoursToMinutes(d.overtimeHours), 0)),
    payable: hint.payableDays,
  };
  const febHint = days.length > 0 && days.every((d) => d.date.slice(5, 7) === "02") && totals.work === 30;

  return (
    <div className="space-y-4">
      <h1 className="font-display text-2xl font-semibold">Timesheets</h1>
      <p className="text-sm text-muted">
        OT is worked time above normal hours, using actual break taken. Skipping rest increases OT. Copy-all fills the
        column from the first day, skipping Friday and holiday rows. Payroll still takes Worked Days / OT Hours as
        manual entry — this screen does not rewrite posted payroll.
      </p>
      {err && <Alert tone="danger">{err}</Alert>}
      {ok && <Alert tone="success">{ok}</Alert>}
      <Card className="space-y-3">
        <div className="grid gap-3 md:grid-cols-4">
        <Field label="Employee">
          <Select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
            <option value="">Select</option>
            {(emps.data || []).map((e) => (
              <option key={e.id} value={e.id}>
                {e.employeeCode} · {e.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="From">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="To">
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <label className="flex items-start gap-2 self-end pb-2 text-sm">
          <input
            type="checkbox"
            className="mt-1 size-4 shrink-0"
            checked={noOvertime}
            disabled={!employeeId}
            onChange={(e) => applyNoOvertime(e.target.checked)}
          />
          <span>
            No overtime
            <span className="block text-[11px] leading-snug text-muted">Office staff — present/absent only. Default In/Out 8:00 AM–6:00 PM.</span>
          </span>
        </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {can("timesheets", "edit") && (
            <Button
              type="button"
              onClick={async () => {
                if (!employeeId) return;
                setErr("");
                const ok = await confirmTransactionSave("timesheet");
                if (!ok) return;
                try {
                  await saveTimesheetDays({ data: { employeeId, days, noOvertime } });
                  setOk("Timesheet saved");
                  sheet.refetch();
                } catch (e) {
                  setErr(e instanceof Error ? e.message : "Failed");
                }
              }}
            >
              Save period
            </Button>
          )}
          <Button
            variant="secondary"
            type="button"
            onClick={() => {
              if (!sheet.data) return;
              exportReportPdf(
                "Timesheet",
                timesheetHtml(settings, {
                  name: sheet.data.employee.name,
                  designation: sheet.data.employee.designation,
                  from,
                  to,
                  days,
                  totalWorkDays: totals.work,
                  totalOtHours: totals.ot,
                }),
                { onError: setErr },
              );
            }}
          >
            PDF
          </Button>
          {can("timesheets", "edit") && (
            <Button
              variant="secondary"
              type="button"
              onClick={async () => {
                if (!employeeId) return;
                const ok = await confirmChoice("Clear all saved In/Out times for this period? This cannot be undone until you save again.", {
                  title: "Clear timesheet",
                  confirmLabel: "Clear",
                  cancelLabel: "Cancel",
                  danger: true,
                });
                if (!ok) return;
                const next = days.map((d) => recalc({ ...d, timeIn: "", timeOut: "" }));
                setDays(next);
                try {
                  await saveTimesheetDays({ data: { employeeId, days: next, noOvertime } });
                  setOk("Timesheet In/Out cleared");
                  sheet.refetch();
                } catch (e) {
                  setErr(e instanceof Error ? e.message : "Failed");
                }
              }}
            >
              Clear saved timesheet
            </Button>
          )}
        </div>
      </Card>
      <Card className="space-y-3">
        <h2 className="font-semibold">Company holidays</h2>
        <ul className="divide-y divide-border rounded-md border border-border">
          {(hols.data || []).length === 0 && <li className="px-3 py-2 text-sm text-muted">No holidays yet.</li>}
          {(hols.data || []).map((h) => (
            <li key={h.id} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-[7.5rem] tabular-nums">{formatDate(h.date)}</span>
              <span className="flex-1">{h.name}</span>
              {rowDeleteAllowed(can, settings, "timesheets") ? (
                <RowMenu
                  label={`Actions for holiday ${h.name}`}
                  items={[{
                    key: "remove",
                    label: "Remove",
                    destructive: true,
                    onSelect: async () => {
                      const pin = await confirmHiSecDelete(`Remove holiday ${h.name}?`);
                      if (!pin) return;
                      await deleteHoliday({ data: { id: h.id, hiSecPin: pin } });
                      hols.refetch();
                      if (employeeId) sheet.refetch();
                    },
                  }]}
                />
              ) : null}
            </li>
          ))}
        </ul>
        {can("timesheets", "add") && (
          <div className="grid items-end gap-3 md:grid-cols-[1fr_1fr_auto]">
            <Field label="Holiday date">
              <Input type="date" value={holDate} onChange={(e) => setHolDate(e.target.value)} />
            </Field>
            <Field label="Name">
              <Input value={holName} onChange={(e) => setHolName(e.target.value)} placeholder="Eid Al Fitr" />
            </Field>
            <Button
              type="button"
              onClick={async () => {
                await saveHoliday({ data: { date: holDate, name: holName } });
                setHolName("");
                hols.refetch();
                if (employeeId) sheet.refetch();
              }}
            >
              Add holiday
            </Button>
          </div>
        )}
      </Card>
      {employeeId && (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface">
          <ResizableListTable listId="timesheets" className="w-full text-xs">
            <thead className="text-left uppercase text-muted">
              <tr>
                <th className="px-2 py-2">Date</th>
                <th>Day</th>
                <th className="align-bottom">
                  Duty From
                  <CopyAllBtn onClick={() => copyColumn("dutyFrom")} />
                </th>
                <th className="align-bottom">
                  Duty To
                  <CopyAllBtn onClick={() => copyColumn("dutyTo")} />
                </th>
                <th className="align-bottom">
                  Rest From
                  <CopyAllBtn onClick={() => copyColumn("restFrom")} />
                </th>
                <th className="align-bottom">
                  Rest To
                  <CopyAllBtn onClick={() => copyColumn("restTo")} />
                </th>
                <th className="align-bottom">
                  In
                  <CopyAllBtn onClick={() => copyColumn("timeIn")} />
                  <CopyAllBtn onClick={() => clearColumn("timeIn")} label="Clear all" />
                </th>
                <th className="align-bottom">
                  Out
                  <CopyAllBtn onClick={() => copyColumn("timeOut")} />
                  <CopyAllBtn onClick={() => clearColumn("timeOut")} label="Clear all" />
                </th>
                <th>No rest</th>
                <th className="align-bottom">
                  Ded Hrs
                  <CopyAllBtn onClick={() => copyColumn("deductionHours")} />
                </th>
                <th>Worked</th>
                <th>OT</th>
                <th>Type</th>
                <th>Remarks</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d, i) => (
                <tr
                  key={d.date}
                  className={
                    isCopyExcludedDay(d.dayType as DayType)
                      ? "border-t border-border bg-zinc-200/80"
                      : "border-t border-border"
                  }
                >
                  <td className="px-2 py-1 whitespace-nowrap">{formatDate(d.date)}</td>
                  <td>{d.day.slice(0, 3)}</td>
                  <td>
                    <TimeField value={d.dutyFrom} onChange={(v) => bump(i, { dutyFrom: v })} />
                  </td>
                  <td>
                    <TimeField value={d.dutyTo} onChange={(v) => bump(i, { dutyTo: v })} />
                  </td>
                  <td>
                    <TimeField value={d.restFrom} onChange={(v) => bump(i, { restFrom: v })} />
                  </td>
                  <td>
                    <TimeField value={d.restTo} onChange={(v) => bump(i, { restTo: v })} />
                  </td>
                  <td>
                    <TimeField value={d.timeIn} onChange={(v) => bump(i, { timeIn: v })} navKey="in" row={i} onEnterNav />
                  </td>
                  <td>
                    <TimeField value={d.timeOut} onChange={(v) => bump(i, { timeOut: v })} navKey="out" row={i} onEnterNav />
                  </td>
                  <td className="text-center">
                    <input
                      type="checkbox"
                      checked={d.noRest}
                      onChange={(e) => bump(i, { noRest: e.target.checked, deductionHours: e.target.checked ? 1 : 0 })}
                    />
                  </td>
                  <td>
                    <Input
                      className="h-8 w-16"
                      type="number"
                      step="1"
                      value={d.deductionHours}
                      onChange={(e) => bump(i, { deductionHours: Number(e.target.value) })}
                    />
                  </td>
                  <td className="tabular-nums">{d.workedHours.toFixed(2)}</td>
                  <td className="tabular-nums font-medium">{noOvertime ? "—" : d.overtimeHours.toFixed(2)}</td>
                  <td>
                    <Select
                      className="h-8"
                      value={d.dayType}
                      onChange={(e) => {
                        const dayType = e.target.value as DayType;
                        bump(i, { dayType, remarks: defaultRemarks(dayType) });
                      }}
                    >
                      <option value="normal">normal</option>
                      <option value="friday_off">friday_off</option>
                      <option value="holiday">holiday</option>
                      <option value="leave_paid">leave_paid</option>
                      <option value="leave_unpaid">leave_unpaid</option>
                      <option value="absent">absent</option>
                    </Select>
                  </td>
                  <td>
                    <Input className="h-8 w-40 max-w-[10rem]" value={d.remarks} onChange={(e) => bump(i, { remarks: e.target.value })} />
                  </td>
                </tr>
              ))}
            </tbody>
          </ResizableListTable>
          <div className="border-t border-border px-3 py-2 text-sm">
            Total Days of Work {totals.work} · Total OT Hours {noOvertime ? "0.00 (not calculated)" : totals.ot.toFixed(2)}
            {` · Payable-days hint (capped 30): ${totals.payable}`}
            {febHint ? " · February: all working days present, counted as 30" : ""}
          </div>
        </div>
      )}
    </div>
  );
}
