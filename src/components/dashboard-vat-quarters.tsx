import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getDashboardVatQuarters, saveDashboardVatPeriods, markDashboardVatSubmitted } from "@/lib/server/dashboard-tasks";
import { nextPeriods, quarterPeriods, type VatPeriodConfig } from "@/lib/vat-periods";
import { shiftDays, shiftMonths } from "@/lib/dashboard-reminders";
import { formatCurrency as formatCompanyCurrency } from "@/lib/utils";
import { uaeReportCurrency } from "@/lib/tax/uae-only";
import { Alert, Button, Card, Field, Input } from "@/components/ui";
import { Money } from "@/components/money";
import { VatSubmissionActions } from "@/components/vat-submission-actions";

const formatCurrency = (amount: number | string) => formatCompanyCurrency(amount, uaeReportCurrency());

const query = () => ({ queryKey: ["dashboard-vat-quarters"], queryFn: () => getDashboardVatQuarters(), staleTime: 30000 });

export function DashboardVatSettings() {
  const qc = useQueryClient(), q = useQuery(query());
  const [draft, setDraft] = useState<VatPeriodConfig | null>(null);
  const dirty = useRef(false);
  const [error, setError] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => { if (q.data && !dirty.current) setDraft(q.data.config); }, [q.data]);
  if (q.isError) return <Alert tone="danger">{q.error instanceof Error ? q.error.message : "Could not load VAT periods."}</Alert>;
  if (!draft || !q.data) return <p className="text-sm text-muted">Loading VAT quarter settings…</p>;
  const canEdit = q.data.canConfigure;
  let periods;
  try { periods = quarterPeriods(draft, q.data.today); } catch { periods = { current: q.data.current, previous: q.data.previous }; }
  const moved = draft.moveWhenPaid && q.data.finished?.key === periods.previous.key;
  if (moved) periods = nextPeriods(draft, periods);
  const set = (patch: Partial<VatPeriodConfig>) => { dirty.current = true; setDraft({ ...draft, ...patch }); };
  return <Card className="space-y-4">
    <div><h2 className="font-semibold">UAE VAT quarters</h2><p className="mt-1 text-xs text-muted">Company-wide periods. These cards show the same net VAT as the VAT201 draft report. Confirm dates against EmaraTax, especially any holiday deadline extension.</p></div>
    {error && <Alert tone="danger">{error}</Alert>}{message && <p role="status" className="text-sm text-primary">{message}</p>}
    {!canEdit && <p className="text-xs text-muted">You need Settings edit permission to change company periods.</p>}
    <fieldset disabled={!canEdit || busy} className="space-y-3">
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={draft.auto} onChange={e => set({ auto: e.target.checked })} />Identify the current period automatically</label>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Months in one period"><Input type="number" min={1} max={12} value={draft.months} onChange={e => set({ months: Math.max(1,Math.min(12,Math.trunc(Number(e.target.value) || 3))) })} /></Field>
        <Field label="Filing due: days after period end"><Input type="number" min={0} max={90} value={draft.dueDays} onChange={e => set({ dueDays: Number(e.target.value) })} /></Field>
      </div>
      {draft.auto ? <>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Known previous period start"><Input type="date" readOnly value={shiftMonths(draft.anchorFrom,-draft.months)} /></Field><Field label="Known previous period end"><Input type="date" required value={draft.previousTo} onChange={e => { const previousTo = e.target.value; if (previousTo) set({ previousTo, anchorFrom: shiftDays(previousTo, 1) }); }} /></Field></div>
        <Field label="Automatic cycle starts (day after previous period)"><Input type="date" readOnly value={draft.anchorFrom} /></Field>
        <p className="text-xs text-muted">The known period anchors the cycle. Current and previous dates roll forward automatically by the selected number of months. Earlier unsubmitted periods stay in the filing reminders.</p>
      </> : <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Current period: from"><Input type="date" required value={draft.currentFrom} onChange={e => set({ currentFrom: e.target.value })} /></Field><Field label="Current period: to"><Input type="date" required value={draft.currentTo} onChange={e => set({ currentTo: e.target.value })} /></Field>
        <Field label="Previous period: from"><Input type="date" required value={draft.previousFrom} onChange={e => set({ previousFrom: e.target.value })} /></Field><Field label="Previous period: to"><Input type="date" required value={draft.previousTo} onChange={e => set({ previousTo: e.target.value })} /></Field>
      </div>}
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={draft.moveWhenPaid} onChange={e => set({ moveWhenPaid: e.target.checked })} />Move both cards to the next period when VAT is submitted and paid</label>
      <div className="rounded border border-border p-3 text-xs">{moved && <p className="mb-1 text-primary">{q.data.finished!.from} → {q.data.finished!.to} is finished, so both cards moved on.</p>}<p>Current: {periods.current.from} → {periods.current.to}</p><p className="mt-1">Previous: {periods.previous.from} → {periods.previous.to}</p></div>
      <div className="grid gap-3 sm:grid-cols-2">{(["current", "previous"] as const).map(side => <Field key={side} label={`${side === "current" ? "Current" : "Previous"} filing due date (override)`}><Input type="date" value={periods[side].due} onChange={e => set({ dueOverrides: { ...draft.dueOverrides, [periods[side].key]: e.target.value } })} /></Field>)}</div>
      <label className="flex gap-2 text-sm"><input type="checkbox" checked={draft.reminders} onChange={e => set({ reminders: e.target.checked })} />Remind me to submit unfiled VAT periods</label>
      <Field label="Start filing reminders this many days before due date"><Input type="number" min={0} max={30} value={draft.reminderDays} onChange={e => set({ reminderDays: Number(e.target.value) })} /></Field>
      <p className="text-xs text-muted">Filing reminders appear once daily while SJMR is open and signed in, starting after the period closes. Popup and sound follow your personal Reminder settings. Red means a period has ended; “Overdue” means its filing due date has also passed.</p>
      <Button type="button" onClick={() => { setBusy(true); setError(""); setMessage(""); void saveDashboardVatPeriods({ data: draft }).then(() => { dirty.current = false; setMessage("VAT quarter settings saved."); return qc.invalidateQueries({ queryKey: ["dashboard-vat-quarters"] }); }).catch(e => setError(e instanceof Error ? e.message : "VAT settings were not saved.")).finally(() => setBusy(false)); }}>Save VAT period settings</Button>
    </fieldset>
  </Card>;
}

export function DashboardVatQuarter({ side, title }: { side: "current" | "previous"; title: string }) {
  const qc = useQueryClient();
  const q = useQuery({ ...query(), refetchInterval: 60000 });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [filing, setFiling] = useState<{ key: string; label: string; reopen: boolean } | null>(null);
  const [confirmed, setConfirmed] = useState(false), [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const p = q.data?.[side], today = q.data?.today || "", done = q.data?.finished;
  // after a finished period the cards hold the next pair, so the standard names would be wrong; a name of your own stays
  const heading = done && title === "Previous Quart. VAT" ? (p?.expired ? title : "Current Quart. VAT") : done && title === "Current Quart. VAT" && p && p.from > today ? "Next Quart. VAT" : title;
  const ask = (key: string, label: string, reopen = false) => { setFiling({ key, label, reopen }); setConfirmed(false); setReference(""); setError(""); };
  return <Card className="h-full space-y-2">
    <div className="flex items-center justify-between gap-2"><h2 className="text-xs font-semibold uppercase tracking-wide text-muted">{heading}</h2>{q.data?.canConfigure && <button type="button" className="text-xs text-primary" aria-label={`${title} settings`} onClick={() => setSettingsOpen(true)}>Settings</button>}</div>
    {q.isError ? <Alert tone="danger">{q.error instanceof Error ? q.error.message : "Could not load VAT."}<button type="button" className="ml-2 underline" onClick={() => { void q.refetch(); }}>Retry</button></Alert> : !p ? <p className="text-sm text-muted">Loading VAT…</p> : <>
      <p className={`text-2xl font-semibold tabular-nums ${p.submitted ? "text-primary" : p.expired ? "text-danger" : ""}`}><Money value={p.amount} role="screen" /></p>
      <p className={`text-xs ${p.expired && !p.submitted ? "text-danger" : "text-muted"}`}>{p.from} → {p.to}{done && !p.expired ? p.from > today ? " · not started" : " · running" : ""}</p>
      <p className={`text-xs ${p.overdue ? "font-semibold text-danger" : "text-muted"}`}>{p.posting ? `Submitted ${p.posting.date}` : p.submitted ? `Submitted ${new Date(p.submitted.submittedAt).toLocaleDateString()}` : p.overdue ? `Submit VAT · OVERDUE since ${p.due}` : `Filing due ${p.due}`}</p>
      {p.registrationMissing && <p className="text-xs text-muted">Tax registration number not set. Add it in Company settings before filing.</p>}
      {p.amount < 0 && <p className="text-xs text-muted">VAT credit / refundable balance</p>}
      {p.reviewCount > 0 && <p className="text-xs text-danger">VAT201 draft: {p.reviewCount} document(s) require review.</p>}
      {p.changedAfterSubmission && <p className="text-xs font-semibold text-danger">Books changed after submission. Review the VAT201 report. Current report: {formatCurrency(p.reportAmount)}.</p>}
      {p.submitted && !p.posting && <p className="text-xs text-muted">Submitted amount {formatCurrency(p.submitted.amount)}{p.submitted.reference ? ` · ${p.submitted.reference}` : ""}</p>}
      {p.posting && <div className="space-y-1 border-t border-border pt-2"><p className={`text-xs font-semibold ${p.posting.due>0&&p.due<q.data!.today?"text-danger":"text-primary"}`}>{p.posting.status}</p><p className="text-xs text-muted">Filed VAT {formatCurrency(p.posting.filedNet)} · Paid {formatCurrency(p.posting.paid)}</p>{p.posting.adjustments!==0&&<p className="text-xs text-muted">Fine / rounding adjustments {formatCurrency(p.posting.adjustments)}</p>}{Math.abs(p.reportAmount-p.posting.filedNet)>0.004&&<p className="text-xs text-muted">Filed amount differs from current draft {formatCurrency(p.reportAmount)}. Review the historical snapshot / precision; this alone is not a new FTA charge.</p>}{p.posting.net>0&&<p className={`text-sm font-semibold ${p.posting.due>0&&p.due<q.data!.today?"text-danger":""}`}>Payment due {formatCurrency(p.posting.due)}</p>}{p.posting.remaining>p.posting.due&&<p className="text-xs text-muted">Cash due is limited by the FTA ledger after credits / other payments; reconcile the control account.</p>}</div>}
      {q.data?.canSubmit && p.expired && <VatSubmissionActions from={p.from} to={p.to} compact showSubmission={!p.posting} showPayment={Boolean(p.posting)} />}
      {q.data?.canSubmit && p.submitted && !p.posting && <button type="button" className="text-xs text-primary" onClick={() => ask(p.key, `${p.from} to ${p.to}`, true)}>Reopen filing status (tracking only)</button>}
      {side === "previous" && done && <div className="space-y-1 border-t border-border pt-2 text-xs text-muted">
        <p><span className="font-semibold text-primary">Finished</span> {done.from} → {done.to} · {done.posting ? `${done.posting.status} · ${formatCurrency(done.posting.filedNet)}` : `Submitted ${formatCurrency(done.submitted!.amount)}`}</p>
        {done.changedAfterSubmission && <p className="font-semibold text-danger">Books changed after submission. Review the VAT201 report. Current report: {formatCurrency(done.reportAmount)}.</p>}
        {q.data?.canSubmit && !done.posting && <button type="button" className="text-primary" onClick={() => ask(done.key, `${done.from} to ${done.to}`, true)}>Reopen filing status (tracking only)</button>}
      </div>}
      {side === "previous" && Boolean(q.data?.pending.some(x => x.key !== p.key)) && <details><summary className="cursor-pointer text-xs text-danger">Earlier unsubmitted periods</summary><div className="mt-2 space-y-2">{q.data?.pending.filter(x => x.key !== p.key).map(x => <div key={x.key} className="text-xs"><p>{x.from} → {x.to} · due {x.due}</p>{q.data?.canSubmit && <VatSubmissionActions from={x.from} to={x.to} compact showPayment={false} />}</div>)}</div></details>}
      <p className="text-[10px] text-muted">VAT201 · linked submission and payment journals</p>
    </>}
    {(settingsOpen || filing) && <div className="no-print fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-4"><div role="dialog" aria-modal="true" aria-label={settingsOpen ? "VAT quarter settings" : "VAT submission status"} className="max-h-[90dvh] w-full max-w-xl space-y-3 overflow-y-auto rounded-xl border border-border bg-surface p-5 shadow-xl">
      <button type="button" disabled={busy} className="float-right text-sm text-muted" onClick={() => { setSettingsOpen(false); setFiling(null); }}>Close</button>
      {settingsOpen ? <DashboardVatSettings /> : filing && <form className="space-y-3" onSubmit={e => { e.preventDefault(); setBusy(true); setError(""); void markDashboardVatSubmitted({ data: { periodKey: filing.key, reference, confirmed, reopen: filing.reopen } }).then(async () => { await qc.invalidateQueries({ queryKey: ["dashboard-vat-quarters"] }); setFiling(null); }).catch(e => setError(e instanceof Error ? e.message : "The filing status was not saved.")).finally(() => setBusy(false)); }}>
        <h2 className="font-semibold">{filing.reopen ? "Reopen filing status" : "Mark VAT submitted"}</h2><p className="text-sm">{filing.label}</p>
        <p className="text-sm text-muted">{filing.reopen ? "This restores the dashboard amount and filing reminders for the period." : "Use this only after filing the return in EmaraTax. The card will show zero and keep a record of the report amount."} This action does not submit a return to the FTA or change the VAT ledger.</p>
        {!filing.reopen && <Field label="Submission reference (optional)"><Input maxLength={160} value={reference} onChange={e => setReference(e.target.value)} /></Field>}
        <label className="flex gap-2 text-sm"><input type="checkbox" checked={confirmed} required onChange={e => setConfirmed(e.target.checked)} />{filing.reopen ? "I confirm this status should be reopened." : "I confirm this return has already been submitted."}</label>
        {error && <Alert tone="danger">{error}</Alert>}<Button type="submit" disabled={busy || !confirmed}>{filing.reopen ? "Reopen" : "Confirm submitted"}</Button>
      </form>}
    </div></div>}
  </Card>;
}
