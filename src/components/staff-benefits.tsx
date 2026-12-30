import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Chips, Figure, ROW_BUTTON, ScreenHead, Tag, useAct, why } from "@/components/screen-parts";
import { RowMenu } from "@/components/row-menu";
import { confirmChoice } from "@/components/confirm-dialog";
import { Alert, Button, Card, Field, FormDialog, Input, Select } from "@/components/ui";
import { formatAmount } from "@/lib/amount-format";
import { askHiSecPin } from "@/lib/hi-sec";
import { printHtml } from "@/lib/report-export";
import { finalSettlementHtml } from "@/lib/payroll-print";
import { LEAVE_KINDS, leaveDaysOf, leaveName, type LeaveKind } from "@/lib/staff-benefits";
import { deleteLeave, postProvision, previewProvision, saveLeave, saveLeaveTerms, settleEmployee, settlementFigures, staffBenefits, undoProvision, undoSettlement, type Settlement, type StaffRow } from "@/lib/server/staff-benefits";
import { useApp } from "@/lib/use-app";
import { formatDate, localTodayISO } from "@/lib/utils";

type Data = Awaited<ReturnType<typeof staffBenefits>>;
type Tab = "people" | "leave" | "provision" | "settled";
type Dialog = { kind: "leave" | "terms" | "settle"; person: StaffRow } | null;
const days = (n: number) => `${String(Math.round(n * 100) / 100)} ${n === 1 ? "day" : "days"}`;
const monthEnd = (today: string) => new Date(Date.parse(`${today.slice(0, 7)}-01T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

/** Fix 936: leave balances, end-of-service gratuity, the month provision and the final settlement. */
export function StaffBenefitsScreen() {
  const { settings, staff } = useApp(), { act, busy, notes, errNote, setErr } = useAct("staff-benefits");
  const query = useQuery({ queryKey: ["staff-benefits"], queryFn: () => staffBenefits() }), v = query.data;
  const [tab, setTab] = useState<Tab>("people"), [dialog, setDialog] = useState<Dialog>(null);
  const openDialog = (d: Dialog) => { setErr(""); setDialog(d); };
  if (!v) return <div className="space-y-3"><ScreenHead title="Leave & gratuity" />{query.isError ? <Alert tone="danger">{why(query.error, "This screen could not be loaded.")}</Alert> : <p className="text-sm text-muted">Loading…</p>}</div>;
  const people = v.people.filter((p) => p.active && !p.left), noJoin = people.filter((p) => !p.join);
  const sum = (f: (p: StaffRow) => number) => formatAmount(people.reduce((n, p) => n + f(p), 0));
  const print = (s: Settlement) => printHtml("Final Settlement", finalSettlementHtml(settings || {}, s), { onError: setErr });

  return (
    <div className="space-y-3" data-staff-benefits="">
      <ScreenHead title="Leave & gratuity" note={`Figures up to today, ${formatDate(v.today)}.`} />
      {notes}
      {noJoin.length ? <Alert tone="warn">No joining date: {noJoin.map((p) => p.name).slice(0, 5).join(", ")}. Open Joining date and leave in the menu of the person.</Alert> : null}
      <Chips value={tab} onChange={setTab} options={[{ id: "people", label: `People ${people.length}` }, { id: "leave", label: `Leave ${v.leaves.length}` }, { id: "provision", label: "Month provision" }, { id: "settled", label: `Settled ${v.settlements.length}` }]} />

      {tab === "people" ? (
        <Card className="divide-y divide-border overflow-hidden p-0 md:p-0">
          {people.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center gap-x-5 gap-y-1.5 px-3 py-2.5 text-sm" data-staff-row={p.id}>
              <span className="min-w-0 flex-1 basis-44 max-sm:basis-full"><span className="block break-words font-medium">{p.name}</span><span className="text-xs text-muted">{p.code}{p.join ? ` · joined ${formatDate(p.join)} · ${p.gratuity.years} years` : " · no joining date"}</span></span>
              <Figure label="Leave left" value={p.join ? days(p.leave.left) : "–"} tone={p.leave.left < 0 ? "bad" : undefined} />
              <Figure label="Leave pay" value={formatAmount(p.leave.pay)} />
              <Figure label="If leaving today" value={formatAmount(p.gratuity.due)} />
              <Figure label="Gratuity earned" value={formatAmount(p.gratuity.full)} />
              <span className="ml-auto flex items-center gap-1.5">
                {v.rights.leave ? <Button type="button" variant="secondary" className={ROW_BUTTON} disabled={busy} onClick={() => openDialog({ kind: "leave", person: p })}>Add leave</Button> : null}
                <RowMenu label={`Actions for ${p.name}`} items={[
                  v.rights.person ? { key: "terms", label: "Joining date and leave", onSelect: () => openDialog({ kind: "terms", person: p }) } : null,
                  v.rights.post ? { key: "settle", label: "Final settlement", onSelect: () => openDialog({ kind: "settle", person: p }) } : null,
                ]} />
              </span>
            </div>
          ))}
          {people.length ? <div className="flex flex-wrap justify-end gap-x-6 bg-sunken/60 px-3 py-2 text-sm font-semibold"><span className="mr-auto">Total</span><span>Leave pay {sum((p) => Math.max(0, p.leave.pay))}</span><span>If leaving today {sum((p) => p.gratuity.due)}</span><span>Earned {sum((p) => p.gratuity.full)}</span></div> : <p className="px-3 py-3 text-sm text-muted">No active employee. Add them in Payroll › Employees.</p>}
        </Card>
      ) : tab === "leave" ? (
        <Card className="divide-y divide-border overflow-hidden p-0 md:p-0">
          {v.leaves.map((l) => (
            <div key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 basis-40 break-words font-medium">{l.name}<span className="block text-xs font-normal text-muted">{formatDate(l.from)} to {formatDate(l.to)}{l.note ? ` · ${l.note}` : ""}</span></span>
              <Tag tone={l.kind === "UNPAID" ? "warn" : l.kind === "ANNUAL" ? "ok" : "quiet"}>{leaveName(l.kind)}</Tag><span className="w-20 text-right tabular-nums">{days(l.days)}</span>
              {v.rights.leave ? <Button type="button" variant="ghost" className={ROW_BUTTON} disabled={busy} onClick={async () => { if (await confirmChoice("Its days are also taken out of the timesheet.", { title: `Delete this leave of ${l.name}?`, confirmLabel: "Delete", cancelLabel: "Keep it", danger: true })) await act(() => deleteLeave({ data: { id: l.id } }), "The leave is deleted."); }}>Delete</Button> : null}
            </div>
          ))}
          {!v.leaves.length ? <p className="px-3 py-3 text-sm text-muted">No leave yet. Press Add leave beside a person. The days are written into the timesheet.</p> : null}
        </Card>
      ) : tab === "provision" ? (
        <Provision data={v} busy={busy} onPost={(upTo) => act(() => postProvision({ data: { upTo } }), `The provision up to ${formatDate(upTo)} is posted.`)} onUndo={async (id, upTo) => { const pin = await askHiSecPin(`Take the provision up to ${formatDate(upTo)} back?`, staff?.role); if (pin) await act(() => undoProvision({ data: { id, hiSecPin: pin } }), "The provision is taken back."); }} />
      ) : (
        <Card className="divide-y divide-border overflow-hidden p-0 md:p-0">
          {v.settlements.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 basis-40 break-words font-medium">{s.name}<span className="block text-xs font-normal text-muted">Last day {formatDate(s.lastDay)} · paid {formatDate(s.payDate)}</span></span>
              <Figure label="Gratuity" value={formatAmount(s.gratuity)} /><Figure label="Leave" value={formatAmount(s.leavePay)} /><Figure label="Paid" value={formatAmount(s.net)} />
              <span className="flex gap-1.5"><Button type="button" variant="secondary" className={ROW_BUTTON} onClick={() => print(s)}>Print</Button>
                {v.rights.undo ? <Button type="button" variant="ghost" className={ROW_BUTTON} disabled={busy} onClick={async () => { const pin = await askHiSecPin(`Take the final settlement of ${s.name} back? The journal is reversed and the employee is active again.`, staff?.role); if (pin) await act(() => undoSettlement({ data: { id: s.id, hiSecPin: pin } }), "The settlement is taken back."); }}>Take back</Button> : null}</span>
            </div>
          ))}
          {!v.settlements.length ? <p className="px-3 py-3 text-sm text-muted">Nobody is settled yet. Final settlement is in the menu of a person.</p> : null}
        </Card>
      )}

      {dialog?.kind === "leave" ? <LeaveDialog person={dialog.person} rules={v.rules} busy={busy} notes={errNote} onClose={() => setDialog(null)} onSave={async (d) => { if (await act(() => saveLeave({ data: { employeeId: dialog.person.id, ...d } }), (r) => `${days(r.days)} of leave for ${dialog.person.name}.`)) setDialog(null); }} /> : null}
      {dialog?.kind === "terms" ? <TermsDialog person={dialog.person} standard={v.rules.leaveDays} busy={busy} notes={errNote} onClose={() => setDialog(null)} onSave={async (d) => { if (await act(() => saveLeaveTerms({ data: { employeeId: dialog.person.id, ...d } }), `${dialog.person.name} is saved.`)) setDialog(null); }} /> : null}
      {dialog?.kind === "settle" ? <SettleDialog person={dialog.person} data={v} busy={busy} notes={errNote} onClose={() => setDialog(null)} onSave={async (d) => { if (await act(() => settleEmployee({ data: { employeeId: dialog.person.id, ...d } }), (r) => `${dialog.person.name} is settled. Paid ${formatAmount(r.net)}.`)) { setDialog(null); setTab("settled"); } }} /> : null}
    </div>
  );
}

function Provision({ data, busy, onPost, onUndo }: { data: Data; busy: boolean; onPost: (upTo: string) => Promise<unknown>; onUndo: (id: string, upTo: string) => Promise<void> }) {
  const last = data.provisions[0]?.upTo || "", start = monthEnd(data.today);
  const [upTo, setUpTo] = useState(start > last ? start : data.today);
  const view = useQuery({ queryKey: ["staff-benefits", "provision", upTo], enabled: /^\d{4}-\d{2}-\d{2}$/.test(upTo) && upTo > last, queryFn: () => previewProvision({ data: { upTo } }), retry: false }), p = view.data;
  const line = (name: string, x: { need: number; have: number; book: number }, debit: string, credit: string) => (
    <div className="grid grid-cols-2 gap-x-6 gap-y-1 px-3 py-2.5 text-sm sm:grid-cols-[1fr_repeat(3,8rem)]"><span className="col-span-2 sm:col-span-1"><span className="font-medium">{name}</span><span className="block text-xs text-muted">Debit {debit} · Credit {credit}</span></span>
      <Figure label="Needed" value={formatAmount(x.need)} /><Figure label="Already in the books" value={formatAmount(x.have)} /><Figure label="To book now" value={formatAmount(x.book)} /></div>
  );
  return (
    <div className="space-y-3" data-provision="">
      <p className="text-sm text-muted">Puts aside what the company owes its people up to a day. One journal brings the payable accounts to the right amount.</p>
      <div className="flex flex-wrap items-end gap-3"><Field label="Up to"><Input type="date" value={upTo} max={data.today} onChange={(e) => setUpTo(e.target.value)} /></Field>
        {data.rights.post ? <Button type="button" disabled={busy || !p || view.isFetching || (!p.gratuity.book && !p.leave.book)} onClick={() => void onPost(upTo)}>Post the journal</Button> : null}</div>
      {upTo && upTo <= last ? <Alert tone="warn">The provision up to {formatDate(last)} is posted. Choose a later day.</Alert> : view.isError ? <Alert tone="danger">{why(view.error, "The figures could not be worked out.")}</Alert> : null}
      {p && upTo > last ? (
        <Card className="divide-y divide-border overflow-hidden p-0 md:p-0">
          {line("Gratuity", p.gratuity, `${p.accounts.gratuityExpense.code} ${p.accounts.gratuityExpense.name}`, `${p.accounts.gratuityPayable.code} ${p.accounts.gratuityPayable.name}`)}
          {line("Leave salary", p.leave, `${p.accounts.leaveExpense.code} ${p.accounts.leaveExpense.name}`, `${p.accounts.leavePayable.code} ${p.accounts.leavePayable.name}`)}
          {Object.values(p.accounts).some((a) => a.isNew) ? <p className="px-3 py-2 text-xs text-muted">New accounts are added to the chart: {Object.values(p.accounts).filter((a) => a.isNew).map((a) => `${a.code} ${a.name}`).join(", ")}.</p> : null}
          {p.noJoin.length ? <p className="px-3 py-2 text-xs text-warn">Not counted, no joining date: {p.noJoin.join(", ")}.</p> : null}
        </Card>
      ) : null}
      {data.provisions.length ? (
        <div><h2 className="mb-1 font-semibold">Posted</h2><Card className="divide-y divide-border overflow-hidden p-0 md:p-0">
          {data.provisions.map((x) => <div key={x.id} className="flex flex-wrap items-center gap-x-5 gap-y-1 px-3 py-2 text-sm"><span className="flex-1 font-medium">Up to {formatDate(x.upTo)}<span className="block text-xs font-normal text-muted">{x.by}</span></span><Figure label="Gratuity" value={formatAmount(x.gratuity)} /><Figure label="Leave" value={formatAmount(x.leave)} />{x.last && data.rights.undo ? <Button type="button" variant="ghost" className={ROW_BUTTON} disabled={busy} onClick={() => void onUndo(x.id, x.upTo)}>Take back</Button> : null}</div>)}
        </Card></div>
      ) : null}
    </div>
  );
}

type Frame = { busy: boolean; notes: React.ReactNode; onClose: () => void };
function LeaveDialog({ person, rules, busy, notes, onClose, onSave }: Frame & { person: StaffRow; rules: Data["rules"]; onSave: (d: { kind: LeaveKind; from: string; to: string; note: string }) => Promise<void> }) {
  const [kind, setKind] = useState<LeaveKind>("ANNUAL"), [from, setFrom] = useState(""), [to, setTo] = useState(""), [note, setNote] = useState("");
  const n = from && to && to >= from ? leaveDaysOf(from, to, rules.leaveCount, new Set()) : 0;
  return (
    <FormDialog title={`Leave of ${person.name}`} busy={busy} onClose={onClose} footer={<Button type="button" disabled={busy || !n} onClick={() => void onSave({ kind, from, to, note })}>Save leave</Button>}>
      <div className="space-y-4">{notes}
        <Field label="Kind"><Select value={kind} onChange={(e) => setKind(e.target.value as LeaveKind)}>{LEAVE_KINDS.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</Select></Field>
        <div className="grid grid-cols-2 gap-3"><Field label="First day"><Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); if (!to || to < e.target.value) setTo(e.target.value); }} /></Field><Field label="Last day"><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field></div>
        <Field label="Note (optional)"><Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} /></Field>
        {n ? <p className="text-sm text-muted">{days(n)}{rules.leaveCount === "WORKING" ? " without Fridays (holidays are taken off when it is saved)" : ""}.{kind === "ANNUAL" ? ` Left now ${days(person.leave.left)}${from <= localTodayISO() ? `, after this ${days(person.leave.left - n)}` : ""}.` : kind === "UNPAID" ? " Unpaid days do not count for leave and gratuity." : ""}</p> : null}
      </div>
    </FormDialog>
  );
}

function TermsDialog({ person, standard, busy, notes, onClose, onSave }: Frame & { person: StaffRow; standard: number; onSave: (d: { days: string; opening: string; openingDate: string; join: string }) => Promise<void> }) {
  const [d, setD] = useState({ days: person.ownDays === null ? "" : String(person.ownDays), opening: String(person.opening || ""), openingDate: person.openingDate, join: person.join }), set = (x: Partial<typeof d>) => setD((p) => ({ ...p, ...x }));
  return (
    <FormDialog title={`Joining date and leave of ${person.name}`} busy={busy} onClose={onClose} footer={<Button type="button" disabled={busy} onClick={() => void onSave(d)}>Save</Button>}>
      <div className="space-y-4">{notes}
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Joining date"><Input type="date" value={d.join} onChange={(e) => set({ join: e.target.value })} /></Field><Field label="Leave days a year"><Input inputMode="decimal" value={d.days} placeholder={`${standard}, as the company`} onChange={(e) => set({ days: e.target.value })} /></Field></div>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Leave days left on a day"><Input inputMode="decimal" value={d.opening} placeholder="0" onChange={(e) => set({ opening: e.target.value })} /></Field><Field label="On this day"><Input type="date" value={d.openingDate} onChange={(e) => set({ openingDate: e.target.value })} /></Field></div>
        <p className="text-xs text-muted">Leave taken before SJMR: type how many days were left on a day. SJMR counts from the next day. Without it, leave is earned from the joining date.</p>
      </div>
    </FormDialog>
  );
}

function SettleDialog({ person, data, busy, notes, onClose, onSave }: Frame & { person: StaffRow; data: Data; onSave: (d: { lastDay: string; payDate: string; cashAccount: string; added: number; addedFor: string; taken: number; takenFor: string }) => Promise<void> }) {
  const [d, setD] = useState({ lastDay: data.today, payDate: data.today, cashAccount: data.accounts[0]?.code || "", added: "", addedFor: "", taken: "", takenFor: "" }), set = (x: Partial<typeof d>) => setD((p) => ({ ...p, ...x }));
  const f = useQuery({ queryKey: ["staff-benefits", "figures", person.id, d.lastDay], enabled: d.lastDay.length === 10, queryFn: () => settlementFigures({ data: { employeeId: person.id, lastDay: d.lastDay } }), retry: false }), p = f.data?.person;
  const plus = Number(d.added || 0), minus = Number(d.taken || 0), before = p ? p.gratuity.due + p.leave.pay + plus - minus : 0, advances = p ? Math.max(0, Math.min(p.advances, before)) : 0, net = before - advances;
  const row = (name: string, n: number, sub = "", strong = false) => <div className={`flex items-start justify-between gap-4 py-1.5 ${strong ? "font-semibold" : ""}`}><dt>{name}{sub ? <span className="block text-xs font-normal text-muted">{sub}</span> : null}</dt><dd className="tabular-nums">{formatAmount(n)}</dd></div>;
  return (
    <FormDialog title={`Final settlement of ${person.name}`} busy={busy} onClose={onClose} footer={<Button type="button" disabled={busy || !p || f.isFetching || net < 0 || !d.cashAccount} onClick={async () => { if (await confirmChoice(`${formatAmount(net)} is paid and ${person.name} is switched off.`, { title: "Post this settlement?", confirmLabel: "Post", cancelLabel: "Go back" })) await onSave({ ...d, added: plus, taken: minus }); }}>Post settlement</Button>}>
      <div className="space-y-4" data-settle="">{notes}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3"><Field label="Last working day"><Input type="date" value={d.lastDay} onChange={(e) => set({ lastDay: e.target.value })} /></Field><Field label="Paid on"><Input type="date" value={d.payDate} onChange={(e) => set({ payDate: e.target.value })} /></Field>
          <Field label="Paid from" className="col-span-2 sm:col-span-1"><Select value={d.cashAccount} onChange={(e) => set({ cashAccount: e.target.value })}>{data.accounts.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}</Select></Field></div>
        <div className="grid grid-cols-[1fr_7rem] gap-3"><Field label="Add, for what"><Input value={d.addedFor} maxLength={120} placeholder="Air ticket" onChange={(e) => set({ addedFor: e.target.value })} /></Field><Field label="Amount"><Input inputMode="decimal" value={d.added} onChange={(e) => set({ added: e.target.value })} /></Field>
          <Field label="Deduct, for what"><Input value={d.takenFor} maxLength={120} onChange={(e) => set({ takenFor: e.target.value })} /></Field><Field label="Amount"><Input inputMode="decimal" aria-label="Amount to deduct" value={d.taken} onChange={(e) => set({ taken: e.target.value })} /></Field></div>
        {f.isError ? <Alert tone="danger">{why(f.error, "The figures could not be worked out.")}</Alert> : null}
        {p ? (
          <dl className="divide-y divide-border/60 text-sm">
            {row("Gratuity", p.gratuity.due, p.gratuity.due ? `${p.gratuity.countedYears} years, ${p.gratuity.days} days of ${formatAmount(p.gratuity.dayPay)}${p.gratuity.capped ? ", up to the limit" : ""}` : `${p.gratuity.years} years of service: not due yet`)}
            {row("Leave", p.leave.pay, `${days(p.leave.left)} ${p.leave.left < 0 ? "taken too much" : "left"}`)}
            {plus ? row(d.addedFor || "Added", plus) : null}{minus ? row(d.takenFor || "Deducted", -minus) : null}{p.advances ? row("Advances and deductions still open", -advances) : null}
            {row("To pay", net, "", true)}
          </dl>
        ) : null}
        {p && Math.abs(p.salaryOpen) > 0.004 ? <Alert tone="warn">Salary of {formatAmount(p.salaryOpen)} is still open and not in this amount. Pay it in Payroll › Salary Payments. Post the last month in Payroll Runs first.</Alert> : <p className="text-xs text-muted">The last month’s salary is not part of this: post it in Payroll Runs and pay it in Salary Payments.</p>}
      </div>
    </FormDialog>
  );
}
