import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { confirmChoice } from "@/components/confirm-dialog";
import { Chips, ROW_BUTTON, ScreenHead, Tag, useAct, why } from "@/components/screen-parts";
import { RowMenu } from "@/components/row-menu";
import { Alert, Button, Card, Field, FormDialog, Input, Select, Textarea } from "@/components/ui";
import { formatAmount } from "@/lib/amount-format";
import { openAppPathReported } from "@/lib/doc-window";
import { docWindowKey } from "@/lib/doc-ref";
import { fillWords, isDay, nextDate, scheduleWords, type RepeatPayload, type RepeatUnit } from "@/lib/repeat-invoices";
import { deleteRepeatInvoice, listRepeatInvoices, makeRepeatInvoice, repeatFromInvoice, saveRepeatInvoice, type RepeatPlan } from "@/lib/server/repeat-invoices";
import { useApp } from "@/lib/use-app";
import { formatDate, localTodayISO } from "@/lib/utils";

type Draft = { id: string; customerId: string; customerName: string; title: string; every: number; unit: RepeatUnit; next: string; end: string; active: boolean; payload: RepeatPayload; from: string; sourceNo: string };
type Tab = "due" | "plans";

/** Fix 936: invoices that come again. Due ones are made with one press; each is a normal invoice and can be opened and printed. */
export function RepeatInvoicesScreen({ from, onFromDone }: { from: string; onFromDone: () => void }) {
  const { can } = useApp(), { act, busy, notes, errNote, setErr } = useAct("repeat-invoices");
  const query = useQuery({ queryKey: ["repeat-invoices", "list"], queryFn: () => listRepeatInvoices() });
  const [tab, setTab] = useState<Tab>("due"), [edit, setEdit] = useState<Draft | null>(null), [when, setWhen] = useState<"due" | "today">("due"), [progress, setProgress] = useState("");
  const plans = query.data?.plans || [], today = query.data?.today || localTodayISO();
  const due = plans.flatMap((p) => p.due.map((d) => ({ plan: p, due: d }))).sort((a, b) => a.due.localeCompare(b.due) || a.plan.customerName.localeCompare(b.plan.customerName));

  useEffect(() => {
    if (!from) return;
    let live = true;
    repeatFromInvoice({ data: { invoiceId: from } }).then((s) => {
      if (live) setEdit({ id: "", customerId: s.customerId, customerName: s.customerName, title: "", every: 1, unit: "MONTH", next: nextDate(s.date, 1, "MONTH", localTodayISO() > s.date ? localTodayISO() : s.date), end: "", active: true, payload: s.payload, from, sourceNo: s.no });
    }).catch((e) => { if (live) setErr(why(e, "This invoice could not be read.")); }).finally(() => { if (live) onFromDone(); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each invoice that is sent here
  }, [from]);

  const make = (id: string, day: string, skip = false) => makeRepeatInvoice({ data: { id, due: day, ...(skip ? { skip: true } : when === "today" ? { date: today } : {}) } });
  /** One after the other: a question (credit limit, PIN) belongs to one invoice, and a refused one does not stop the others. */
  async function makeAll() {
    await act(async () => {
      let done = 0; const refused: string[] = [], stopped = new Set<string>();
      for (const [n, d] of due.entries()) {
        if (stopped.has(d.plan.id)) continue; // its next dates wait for this one
        setProgress(`${n + 1} of ${due.length}`);
        try { await make(d.plan.id, d.due); done += 1; } catch (e) { stopped.add(d.plan.id); refused.push(`${d.plan.customerName}: ${why(e)}`); }
      }
      if (refused.length) throw new Error(`${done} made, ${refused.length} not made. ${refused.slice(0, 5).join(" ")}`);
      return done;
    }, (n) => `${n} ${n === 1 ? "invoice is" : "invoices are"} made.`);
    setProgress("");
  }
  const editPlan = (p: RepeatPlan) => { setErr(""); setEdit({ id: p.id, customerId: p.customerId, customerName: p.customerName, title: p.title, every: p.every, unit: p.unit, next: p.next, end: p.end, active: p.active, payload: p.payload, from: "", sourceNo: "" }); };
  const openInvoice = (id: string) => openAppPathReported(`/invoices/${id}`, docWindowKey("Invoice", id), "Invoice", setErr);

  return (
    <div className="space-y-3" data-repeat-invoices="">
      <ScreenHead title="Repeating invoices" note="To add one, open a saved invoice and choose Repeat This Invoice in its menu.">
        {due.length && can("invoices", "add") ? <Button type="button" disabled={busy} onClick={() => void makeAll()}>{busy && progress ? `Making ${progress}` : `Make ${due.length} ${due.length === 1 ? "invoice" : "invoices"}`}</Button> : null}
      </ScreenHead>
      {notes}
      {query.isError ? <Alert tone="danger">{why(query.error, "The plans could not be loaded.")}</Alert> : null}
      <Chips value={tab} onChange={setTab} options={[{ id: "due", label: `Due now ${due.length}` }, { id: "plans", label: `All plans ${plans.length}` }]} />
      {tab === "due" ? (
        <>
          {due.length ? <label className="flex flex-wrap items-center gap-2 text-sm">Date on the invoice <Select className="w-auto" value={when} onChange={(e) => setWhen(e.target.value as "due" | "today")}><option value="due">The day it was due</option><option value="today">Today, {formatDate(today)}</option></Select></label> : null}
          <Card className="divide-y divide-border overflow-hidden p-0 md:p-0">
            {due.map(({ plan, due: d }) => {
              const first = plan.due[0] === d;
              return (
                <div key={`${plan.id}-${d}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm" data-repeat-due="">
                  <span className="w-20 shrink-0 tabular-nums">{formatDate(d)}</span>
                  <span className="min-w-0 flex-1 basis-40"><span className="block break-words font-medium">{plan.customerName}</span><span className="text-xs text-muted">{plan.title || fillWords(plan.payload.items[0].description, d, plan.every, plan.unit)}</span></span>
                  <span className="ml-auto text-right"><span className="block font-semibold tabular-nums">{formatAmount(plan.net)}</span><span className="text-xs text-muted">before tax</span></span>
                  {can("invoices", "add") ? (
                    <span className="flex gap-1.5 max-sm:w-full max-sm:[&>button]:flex-1">
                      <Button type="button" variant="ghost" className={ROW_BUTTON} disabled={busy || !first} onClick={async () => { if (await confirmChoice(`No invoice is made for ${formatDate(d)}. The next one stays.`, { title: "Leave this one out?", confirmLabel: "Leave out", cancelLabel: "Go back" })) await act(() => make(plan.id, d, true), "Left out."); }}>Leave out</Button>
                      <Button type="button" variant="secondary" className={ROW_BUTTON} disabled={busy || !first} title={first ? "" : "The older one of this plan comes first"} onClick={() => void act(() => make(plan.id, d), (r) => `Invoice ${r.invoiceNo} is made.`)}>Make</Button>
                    </span>
                  ) : null}
                </div>
              );
            })}
            {!due.length ? <p className="px-3 py-3 text-sm text-muted">{query.isLoading ? "Loading…" : "Nothing is due. The next invoices appear here on their day."}</p> : null}
          </Card>
        </>
      ) : (
        <Card className="divide-y divide-border overflow-hidden p-0 md:p-0">
          {plans.map((p) => (
            <div key={p.id} className="px-3 py-2 text-sm" data-repeat-plan="">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1"><span className="font-medium">{p.customerName}</span>{p.title ? <span className="text-muted"> · {p.title}</span> : null}
                  <div className="text-xs text-muted">{scheduleWords(p.every, p.unit, p.start)} · {p.active ? `next ${formatDate(p.next)}` : "stopped"}{p.end ? ` · up to ${formatDate(p.end)}` : ""}</div></div>
                <div className="text-right"><div className="font-semibold tabular-nums">{formatAmount(p.net)}</div>{p.active ? p.due.length ? <Tag tone="warn">{p.due.length} due</Tag> : <Tag tone="ok">On</Tag> : <Tag tone="quiet">Stopped</Tag>}</div>
                <RowMenu label={`Actions for ${p.customerName}`} items={[
                  can("invoices", "edit") ? { key: "edit", label: "Change", onSelect: () => editPlan(p) } : null,
                  can("invoices", "delete") ? { key: "del", label: "Delete plan", destructive: true, onSelect: async () => { if (await confirmChoice("The invoices it made stay.", { title: `Delete the plan of ${p.customerName}?`, confirmLabel: "Delete", cancelLabel: "Keep it", danger: true })) await act(() => deleteRepeatInvoice({ data: { id: p.id } }), "The plan is deleted."); } } : null,
                ]} />
              </div>
              {p.runs.length ? <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">{p.runs.slice(0, 6).map((r) => (r.invoiceId && !r.gone ? <button key={r.due} type="button" className="text-primary" onClick={() => void openInvoice(r.invoiceId)}>{r.no}</button> : <span key={r.due}>{r.gone ? `${r.no} deleted` : `${formatDate(r.due)} left out`}</span>))}</div> : null}
            </div>
          ))}
          {!plans.length ? <p className="px-3 py-3 text-sm text-muted">{query.isLoading ? "Loading…" : "No plan yet. Open a saved invoice and choose Repeat This Invoice in its menu."}</p> : null}
        </Card>
      )}
      {edit ? <PlanDialog draft={edit} busy={busy} notes={errNote} onClose={() => setEdit(null)} onSave={async (d) => {
        const r = await act(() => saveRepeatInvoice({ data: { id: d.id, customerId: d.customerId, title: d.title, every: d.every, unit: d.unit, next: d.next, end: d.end, active: d.active, payload: d.payload, sourceInvoiceId: d.from } }), `The plan of ${d.customerName} is saved.`);
        if (r) { setEdit(null); setTab(d.id || d.next > today ? "plans" : "due"); }
      }} /> : null}
    </div>
  );
}

function PlanDialog({ draft, busy, notes, onClose, onSave }: { draft: Draft; busy: boolean; notes: React.ReactNode; onClose: () => void; onSave: (d: Draft) => Promise<void> }) {
  const [d, setD] = useState(draft), set = (x: Partial<Draft>) => setD((p) => ({ ...p, ...x }));
  const [numbers, setNumbers] = useState(draft.payload.items.map((i) => ({ q: String(i.quantity), p: String(i.unitPriceIncl ?? i.unitPrice) })));
  const good = isDay(d.next) && d.every >= 1 && (!d.end || d.end >= d.next) && numbers.every((n) => Number(n.q) > 0 && n.p.trim() !== "" && Number(n.p) >= 0);
  const second = good ? nextDate(d.next, d.every, d.unit, d.next) : "";
  function save() {
    const items = d.payload.items.map((i, n) => {
      const quantity = Number(numbers[n].q), price = Number(numbers[n].p), same = price === (i.unitPriceIncl ?? i.unitPrice);
      // a price with VAT in it keeps its share; the save works the exact figures out again
      return { ...i, quantity, ...(same ? {} : i.unitPriceIncl ? { unitPriceIncl: price, unitPrice: (i.unitPrice * price) / i.unitPriceIncl } : { unitPrice: price }) };
    });
    void onSave({ ...d, payload: { ...d.payload, items } });
  }
  return (
    <FormDialog title={d.id ? `Plan of ${d.customerName}` : `Repeat invoice ${d.sourceNo}`} busy={busy} onClose={onClose} footer={<Button type="button" disabled={busy || !good} onClick={save}>Save plan</Button>}>
      <div className="space-y-4" data-repeat-dialog="">
        {notes}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Customer"><Input value={d.customerName} readOnly /></Field>
          <Field label="Name of the plan (optional)"><Input value={d.title} maxLength={120} placeholder="Yearly service contract" onChange={(e) => set({ title: e.target.value })} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Field label="Every"><Input type="number" min={1} max={36} value={String(d.every || "")} onChange={(e) => set({ every: Math.floor(Number(e.target.value)) || 0 })} /></Field>
          <Field label="Period"><Select value={d.unit} onChange={(e) => set({ unit: e.target.value as RepeatUnit })}><option value="WEEK">{d.every === 1 ? "Week" : "Weeks"}</option><option value="MONTH">{d.every === 1 ? "Month" : "Months"}</option><option value="YEAR">{d.every === 1 ? "Year" : "Years"}</option></Select></Field>
          <Field label="Next invoice on"><Input type="date" value={d.next} onChange={(e) => set({ next: e.target.value })} /></Field>
          <Field label="Last day (optional)"><Input type="date" value={d.end} onChange={(e) => set({ end: e.target.value })} /></Field>
        </div>
        {good ? <p className="text-xs text-muted">{scheduleWords(d.every, d.unit, d.next)}: {formatDate(d.next)}, {formatDate(second)}, {formatDate(nextDate(d.next, d.every, d.unit, second))} and so on.</p> : null}
        <div className="divide-y divide-border rounded-lg border border-border">
          {d.payload.items.map((i, n) => (
            <div key={n} className="grid grid-cols-2 gap-2 p-2.5 sm:grid-cols-[1fr_6rem_8rem]">
              <Field label="Description" className="col-span-2 sm:col-span-1"><Textarea className="min-h-11" rows={1} value={i.description} onChange={(e) => set({ payload: { ...d.payload, items: d.payload.items.map((x, k) => (k === n ? { ...x, description: e.target.value } : x)) } })} /></Field>
              <Field label={`Quantity${i.unit ? ` (${i.unit})` : ""}`}><Input inputMode="decimal" value={numbers[n].q} onChange={(e) => setNumbers((p) => p.map((x, k) => (k === n ? { ...x, q: e.target.value } : x)))} /></Field>
              <Field label={i.unitPriceIncl ? "Price with tax" : "Price"}><Input inputMode="decimal" value={numbers[n].p} onChange={(e) => setNumbers((p) => p.map((x, k) => (k === n ? { ...x, p: e.target.value } : x)))} /></Field>
            </div>
          ))}
        </div>
        <p className="text-xs text-muted">Write {"{month}"}, {"{period}"} or {"{year}"} in a description and each invoice shows its own, for example {isDay(d.next) ? `“Rent ${fillWords("{month}", d.next, d.every || 1, d.unit)}”` : "“Rent January 2027”"}.</p>
        {d.id ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={d.active} onChange={(e) => set({ active: e.target.checked })} /> On (untick to stop it for now)</label> : null}
      </div>
    </FormDialog>
  );
}
