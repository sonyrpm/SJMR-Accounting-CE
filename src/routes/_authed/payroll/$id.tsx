import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { advanceHistory, deletePayrollRun, getPayrollRun, postPayrollRun, reversePayrollRun, savePayrollDraft } from "@/lib/server/payroll";
import { computePayrollLine } from "@/lib/payroll-math";
import { formatCurrency, formatDate, formatMonthYear } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Alert, Badge, Button, Card, Input } from "@/components/ui";
import { printHtml } from "@/lib/report-export";
import { advanceHistoryHtml, salarySlipHtml, salarySlipsBatchHtml } from "@/lib/payroll-print";
import { confirmChoice } from "@/components/confirm-dialog";
import { confirmTransactionSave } from "@/lib/confirm-transaction";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { DocMissingNotice } from "@/components/doc-ref-link";

export const Route = createFileRoute("/_authed/payroll/$id")({ component: Page });

type Line = {
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  basicSalary: number;
  otherAllowances: number;
  workedDays: number;
  otRate: number;
  otHours: number;
  otAmount: number;
  bonus: number;
  deduction1Desc: string;
  deduction1Amount: number;
  deduction2Desc: string;
  deduction2Amount: number;
  totalAdvance?: number;
  finalSalary: number;
};

function Page() {
  const { id } = Route.useParams();
  const { can, settings } = useApp();
  const q = useQuery({ queryKey: ["payroll", id], queryFn: () => getPayrollRun({ data: { id } }), retry: false });
  const [lines, setLines] = useState<Line[]>([]);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (q.data) setLines(q.data.lines); }, [q.data]);
  const posted = q.data?.status === "posted";
  const reversed = q.data?.status === "reversed";
  const paidLock = Boolean(q.data?.locked);
  const locked = posted || reversed;

  function setLine(i: number, patch: Partial<Line>) {
    if (patch.workedDays != null && patch.workedDays > 30) {
      setErr("Worked Days cannot exceed 30. A full month is always 30, even in a 31-day calendar month.");
      return;
    }
    setErr("");
    setLines((prev) => {
      const next = [...prev];
      const row = { ...next[i], ...patch };
      try {
        const calc = computePayrollLine(row);
        row.otAmount = calc.otAmount;
        row.finalSalary = calc.finalSalary;
        row.workedDays = calc.workedDays;
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Invalid line");
        return prev;
      }
      next[i] = row;
      return next;
    });
  }

  function payload() {
    return lines.map((l) => ({
      employeeId: l.employeeId,
      basicSalary: l.basicSalary,
      otherAllowances: l.otherAllowances,
      workedDays: l.workedDays,
      otRate: l.otRate,
      otHours: l.otHours,
      bonus: l.bonus,
      deduction1Desc: l.deduction1Desc,
      deduction1Amount: l.deduction1Amount,
      deduction2Desc: l.deduction2Desc,
      deduction2Amount: l.deduction2Amount,
    }));
  }

  function slipPayload(l: Line) {
    if (!q.data) throw new Error("missing run");
    return {
      employeeName: l.employeeName, employeeCode: l.employeeCode, runNo: q.data.runNo,
      periodFrom: q.data.periodFrom, periodTo: q.data.periodTo,
      basicSalary: l.basicSalary, workedDays: l.workedDays, otherAllowances: l.otherAllowances,
      otAmount: l.otAmount, bonus: l.bonus, deduction1Desc: l.deduction1Desc, deduction1Amount: l.deduction1Amount,
      deduction2Desc: l.deduction2Desc, deduction2Amount: l.deduction2Amount, finalSalary: l.finalSalary,
    };
  }

  function printSlip(l: Line) {
    if (!q.data) return;
    printHtml("Salary slip", salarySlipHtml(settings, slipPayload(l)));
  }

  async function printAdvances(employeeId: string) {
    const h = await advanceHistory({ data: { employeeId } });
    printHtml("Advance details", advanceHistoryHtml(settings, {
      name: h.employee.name, code: h.employee.employeeCode, events: h.events,
    }));
  }

  if (q.isError) {
    return (
      <DocMissingNotice
        kind="PayrollRun"
        message={q.error instanceof Error ? q.error.message : ""}
        backTo="/payroll"
        backLabel="Payroll runs"
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link to="/payroll" className="text-xs text-primary">All runs</Link>
          <h1 className="font-display text-2xl font-semibold">{q.data?.runNo || "Payroll"}</h1>
          <p className="text-sm text-muted">
            {q.data ? `${formatMonthYear(q.data.periodFrom)} · ${formatDate(q.data.periodFrom)} – ${formatDate(q.data.periodTo)}` : ""}{" "}
            {q.data && <Badge tone={posted ? "success" : reversed ? "danger" : "muted"}>{q.data.status}</Badge>}
            {paidLock ? " · salary payments posted — reverse those first" : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {!locked && can("payroll", "edit") && (
            <Button variant="secondary" type="button" onClick={async () => {
              setErr("");
              const ok = await confirmTransactionSave("payroll draft");
              if (!ok) return;
              try { await savePayrollDraft({ data: { id, lines: payload() } }); setOk("Draft saved"); }
              catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
            }}>Save draft</Button>
          )}
          {!locked && can("payroll", "add") && (
            <Button type="button" disabled={busy} onClick={async () => {
              if (busy) return;
              setErr("");
              const ok = await confirmTransactionSave("payroll");
              if (!ok) return;
              setBusy(true);
              try {
                await savePayrollDraft({ data: { id, lines: payload() } });
                await postPayrollRun({ data: { id, lines: payload() } });
                setOk("Posted — journal created. Pay cash from Salary Payments.");
                q.refetch();
              } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
              finally { setBusy(false); }
            }}>{busy ? "Posting…" : "Post payroll"}</Button>
          )}
          {posted && can("payroll", "delete") && (
            <Button variant="danger" type="button" disabled={paidLock} onClick={async () => {
              const ok = await confirmChoice("Reverse this run? Recovers advances back to outstanding and posts a reversing JV.", {
                title: "Reverse payroll",
                confirmLabel: "Reverse",
                cancelLabel: "Cancel",
                danger: true,
              });
              if (!ok) return;
              try { await reversePayrollRun({ data: { id } }); q.refetch(); }
              catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
            }}>{paidLock ? "Locked (paid)" : "Reverse"}</Button>
          )}
          {posted && can("employeePayments", "view") && <Link to="/employee-payments" className="self-center text-sm font-semibold text-primary">Open salary payments</Link>}
          {posted && (
            <Button variant="secondary" type="button" onClick={() => {
              printHtml("Salary slips", salarySlipsBatchHtml(settings, lines.map(slipPayload)));
            }}>All slips</Button>
          )}
          {can("payroll", "delete") && (
            <Button variant="danger" type="button" onClick={async () => {
              const pin = await confirmHiSecDelete(`Delete ${q.data?.runNo}?`);
              if (!pin) return;
              try {
                await deletePayrollRun({ data: { id, hiSecPin: pin } });
                window.location.href = "/payroll";
              } catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
            }}>{q.data?.status === "draft" ? "Delete draft" : "Delete"}</Button>
          )}
        </div>
      </div>
      {err && <Alert tone="danger">{err}</Alert>}
      {ok && <Alert tone="success">{ok}</Alert>}
      <Card className="overflow-x-auto p-0">
        <table className="w-full text-xs">
          <thead className="text-left uppercase text-muted">
            <tr>
              <th className="px-2 py-2">Employee</th>
              <th>Basic</th><th>Days ≤30</th><th>Allow.</th><th>OT rate</th><th>OT hrs</th>
              <th>OT Total</th><th>Bonus</th><th>Deduction 1</th><th>Deduction 2</th>
              <th>Total Deduction</th><th>Total Advance</th><th>Total Worked Days</th><th>Final</th><th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.employeeId} className="border-t border-border align-top">
                <td className="px-2 py-2 whitespace-nowrap">{l.employeeCode}<div className="text-muted">{l.employeeName}</div></td>
                <td><Input className="h-8 w-20" type="number" disabled={locked} value={l.basicSalary} onChange={(e) => setLine(i, { basicSalary: Number(e.target.value) })} /></td>
                <td><Input className="h-8 w-16" type="number" max={30} min={0} disabled={locked} value={l.workedDays} onChange={(e) => setLine(i, { workedDays: Number(e.target.value) })} /></td>
                <td><Input className="h-8 w-20" type="number" disabled={locked} value={l.otherAllowances} onChange={(e) => setLine(i, { otherAllowances: Number(e.target.value) })} /></td>
                <td><Input className="h-8 w-16" type="number" disabled={locked} value={l.otRate} onChange={(e) => setLine(i, { otRate: Number(e.target.value) })} /></td>
                <td><Input className="h-8 w-16" type="number" disabled={locked} value={l.otHours} onChange={(e) => setLine(i, { otHours: Number(e.target.value) })} /></td>
                <td className="tabular-nums pt-2">{formatCurrency(l.otAmount)}</td>
                <td><Input className="h-8 w-20" type="number" disabled={locked} value={l.bonus} onChange={(e) => setLine(i, { bonus: Number(e.target.value) })} /></td>
                <td>
                  <Input className="mb-1 h-8" disabled={locked} value={l.deduction1Desc} onChange={(e) => setLine(i, { deduction1Desc: e.target.value })} />
                  <Input className="h-8 w-24" type="number" disabled={locked} value={l.deduction1Amount} onChange={(e) => setLine(i, { deduction1Amount: Number(e.target.value) })} />
                </td>
                <td>
                  <Input className="mb-1 h-8" disabled={locked} value={l.deduction2Desc} onChange={(e) => setLine(i, { deduction2Desc: e.target.value })} />
                  <Input className="h-8 w-24" type="number" disabled={locked} value={l.deduction2Amount} onChange={(e) => setLine(i, { deduction2Amount: Number(e.target.value) })} />
                </td>
                <td className="pt-2 tabular-nums">{formatCurrency((l.deduction1Amount || 0) + (l.deduction2Amount || 0))}</td>
                <td className="pt-2 tabular-nums">{formatCurrency(l.totalAdvance || 0)}</td>
                <td className="pt-2 tabular-nums">{l.workedDays}</td>
                <td className="pt-2 font-semibold tabular-nums">{formatCurrency(l.finalSalary)}</td>
                <td className="pt-2">
                  <button type="button" className="block text-xs text-primary" onClick={() => printSlip(l)}>Slip</button>
                  <button type="button" className="block text-xs text-primary" onClick={() => printAdvances(l.employeeId)}>Advances</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}