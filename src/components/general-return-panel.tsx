import { useEffect, useRef, useState } from "react";
import { Alert, Badge, Button, Card, Field, FormDialog, Input, Select } from "@/components/ui";
import { MoneySelect } from "@/components/money-accounts";
import { askHiSecPin } from "@/lib/hi-sec";
import { notInPayBox, returnJournal, returnPack } from "@/lib/general-return";
import { money, moneyHalfUnit } from "@/lib/money";
import { saveReportPdf } from "@/lib/pdf-service";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";
import { getGeneralReturn, listGeneralReturns, payGeneralReturn, sendGeneralReturn, undoGeneralReturn, type ReturnListRow, type ReturnView } from "@/lib/server/general-return";
import { boxValues } from "@/lib/tax/packs/gen/tax-return";
import { useApp } from "@/lib/use-app";
import { formatCurrency, formatDate } from "@/lib/utils";

type List = Awaited<ReturnType<typeof listGeneralReturns>>;
const STATE = { open: ["muted", "Not finished"], ready: ["primary", "Ready to send"], late: ["danger", "Late"], sent: ["success", "Sent"] } as const;
const newId = () => crypto.randomUUID();
const words = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
/** One line of a figure list. */
const Line = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => <div className={`flex justify-between gap-4 py-1 ${strong ? "border-t border-border font-semibold" : ""}`}><span className="min-w-0 break-words">{label}</span><span className="shrink-0 tabular-nums">{value}</span></div>;

function StateBadge({ row }: { row: Pick<ReturnListRow, "state" | "sent"> }) {
  const s = row.sent;
  if (s) return <Badge tone={s.status === "To pay" || s.status === "Partly paid" || s.status === "To get back" ? "warn" : "success"}>{s.status === "To pay" ? "Sent, to pay" : s.status === "Nothing to pay" ? "Sent" : s.status}</Badge>;
  return <Badge tone={STATE[row.state][0]}>{STATE[row.state][1]}</Badge>;
}

/** Fix 958: Reports > Tax > "Tax return" of a General company: the periods, one return, "I sent it", its payment and Undo. */
export function GeneralReturnPanel({ company, currency }: { company: string; currency: string }) {
  const { settings, staff, can } = useApp();
  const [list, setList] = useState<List | null>(null);
  const [view, setView] = useState<ReturnView | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [other, setOther] = useState<{ from: string; to: string } | null>(null);
  const [dialog, setDialog] = useState<"send" | "pay" | null>(null);
  const [undoing, setUndoing] = useState<{ paymentId: string; what: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [formErr, setFormErr] = useState("");
  const [form, setForm] = useState({ id: "", date: "", reference: "", filed: "", account: "", reason: "", amount: "", fund: "" });
  const lock = useRef(false);

  const loadList = () => listGeneralReturns().then(setList);
  useEffect(() => { loadList().catch((e) => setErr(words(e, "The tax returns could not be read."))); }, []);

  async function run<T>(work: () => Promise<T>, fail: (text: string) => void, fallback: string): Promise<T | undefined> {
    if (lock.current) return undefined;
    lock.current = true;
    setBusy(true);
    fail("");
    try { return await work(); } catch (e) { fail(words(e, fallback)); return undefined; } finally { lock.current = false; setBusy(false); }
  }
  const show = (from: string, to: string) => run(async () => { setNote(""); const v = await getGeneralReturn({ data: { from, to } }); setView(v); setTyped({}); setOther(null); }, setErr, "The return could not be worked out.");
  const back = () => { setView(null); setErr(""); setNote(""); void loadList().catch(() => undefined); };

  const canSend = Boolean(list?.canSend);
  const typedNumbers = Object.fromEntries(Object.entries(typed).map(([k, v]) => [k, Number(v) || 0]));
  const boxes = view ? (view.sent ? view.sent.boxes : boxValues(view.setup, (s) => view.values[s] ?? 0, typedNumbers, money)) : [];
  const pay = view ? (boxes.find((b) => b.no.toLowerCase() === view.setup.payBox.toLowerCase())?.value ?? 0) : 0;
  const filed = form.filed.trim() === "" ? pay : Number(form.filed);
  const diff = view ? money((Number.isFinite(filed) ? filed : 0) - view.expected) : 0;
  const differs = Math.abs(diff) >= moneyHalfUnit();

  function startSend() {
    if (!view) return;
    const d = money(pay - view.expected);
    const small = view.setup.whole && Math.abs(d) < view.setup.boxes.length;
    setForm({ ...form, id: newId(), date: view.today, reference: "", filed: String(pay), account: small ? view.roundOff : "", reason: small && Math.abs(d) >= moneyHalfUnit() ? "Whole numbers on the form" : "" });
    setFormErr("");
    setDialog("send");
  }
  function startPay() {
    if (!view?.sent) return;
    setForm({ ...form, id: newId(), date: view.today, reference: "", amount: String(Math.abs(view.sent.due)), fund: "" });
    setFormErr("");
    setDialog("pay");
  }
  const done = (v: ReturnView | undefined, text: string) => { if (!v) return; setView(v); setDialog(null); setNote(text); void loadList().catch(() => undefined); };
  const send = async () => view && done(await run(() => sendGeneralReturn({ data: { requestId: form.id, from: view.from, to: view.to, date: form.date, reference: form.reference, token: view.token, typed: typedNumbers, filed, ...(differs ? { diffAccount: form.account, reason: form.reason } : {}) } }), setFormErr, "The return could not be saved."), "The return is marked as sent and the period is locked.");
  const savePay = async () => view?.sent && done(await run(() => payGeneralReturn({ data: { requestId: form.id, id: view.sent!.id, date: form.date, amount: Number(form.amount), accountCode: form.fund, reference: form.reference } }), setFormErr, "The payment could not be saved."), "The payment is recorded.");

  const askUndo = (paymentId = "", what = "") => { setForm({ ...form, reason: "" }); setFormErr(""); setUndoing({ paymentId, what }); };
  async function undo() {
    if (!view?.sent || !undoing) return;
    if (form.reason.trim().length < 5) { setFormErr("Type the reason (at least 5 letters)."); return; }
    const { paymentId } = undoing;
    const pin = await askHiSecPin(paymentId ? "Undo this payment of a tax return." : "Undo this tax return.", staff?.role);
    if (!pin) return;
    const v = await run(() => undoGeneralReturn({ data: { id: view.sent!.id, ...(paymentId ? { paymentId } : {}), reason: form.reason, pin } }), setFormErr, "It could not be undone.");
    if (v === undefined) return;
    setUndoing(null);
    if (v) { setView(v); setNote(paymentId ? "The payment is undone." : "The return is undone. The period is open again."); } else back();
    void loadList().catch(() => undefined);
  }

  const output = (how: "print" | "pdf" | "excel") => run(async () => {
    if (!view) return;
    const s = view.sent;
    const state = s ? `Sent on ${formatDate(s.date)}` : "Not sent";
    const pack = returnPack({ from: view.from, to: view.to, taxName: view.taxName, boxes, payBox: view.setup.payBox, whole: view.setup.whole, state, notes: s ? [`Marked as sent on ${formatDate(s.date)}, reference ${s.reference}.`, ...(s.diff ? [`Amount on the form ${formatCurrency(s.filed)}, difference ${formatCurrency(s.diff)}: ${s.reason}.`] : [])] : ["This return is not marked as sent yet. SJMR does not send it: type the figures into the form of your tax office."] },
      currency, { company_name: settings?.company_name || company, address: settings?.address, phone: settings?.phone, email: settings?.email, vat_trn: settings?.vat_trn, logo_url: settings?.logo_url });
    if (how === "excel") { await downloadExcel(pack.file, pack.sheets); return; }
    const blocked = printSizeVerdict(pack.fullHtml) || await heavyJobBlocked();
    if (blocked) throw new Error(blocked);
    if (how === "print") { printHtml(pack.title, pack.fullHtml, { onError: setErr }); return; }
    const result = await saveReportPdf({ filename: `${pack.file}.pdf`, html: pack.fullHtml, module: "Report" });
    if (!result.ok) throw new Error(result.error || "Could not save PDF.");
  }, setErr, "The return could not be printed.");

  if (!view) {
    return (
      <Card className="space-y-3" data-return-list="">
        <div>
          <h2 className="text-lg font-semibold">Tax return</h2>
          <p className="text-sm text-muted">{company} · {currency}</p>
        </div>
        {err ? <Alert tone="danger">{err}</Alert> : null}
        {!list ? (err ? null : <p className="text-sm text-muted">Loading…</p>) : (
          <>
            {!list.ready ? (
              <div className="space-y-2 text-sm">
                <p>Choose how often you send a return and what its boxes show. SJMR then fills in the figures for each period.</p>
                {can("taxSettings", "edit") ? <a className="inline-flex min-h-11 items-center font-medium text-primary hover:underline" href="/settings#tax">Open Settings, Tax</a> : <p className="text-muted">An administrator does this in Settings, Tax, section Tax return.</p>}
              </div>
            ) : null}
            {list.rows.length ? (
              <ul className="divide-y divide-border border-y border-border">
                {list.rows.map((r) => (
                  <li key={`${r.from}-${r.to}`}>
                    <button type="button" disabled={busy} className="flex min-h-12 w-full flex-wrap items-center gap-x-4 gap-y-1 py-2 text-start text-sm hover:bg-sunken" onClick={() => void show(r.from, r.to)}>
                      <span className="min-w-0 flex-1 basis-52 font-medium">{formatDate(r.from)} to {formatDate(r.to)}<span className="block text-xs font-normal text-muted">{r.sent ? `Sent on ${formatDate(r.sent.date)}, ${r.sent.reference}` : r.due ? `Due on ${formatDate(r.due)}` : ""}</span></span>
                      {r.sent ? <span className="tabular-nums">{formatCurrency(r.sent.net)}</span> : null}
                      <StateBadge row={r} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {list.ready ? (other ? (
              <div className="flex flex-wrap items-end gap-2">
                <Field label="From"><Input type="date" value={other.from} onChange={(e) => setOther({ ...other, from: e.target.value })} /></Field>
                <Field label="To"><Input type="date" value={other.to} onChange={(e) => setOther({ ...other, to: e.target.value })} /></Field>
                <Button type="button" disabled={busy} onClick={() => void show(other.from, other.to)}>{busy ? "Working…" : "Open"}</Button>
                <Button type="button" variant="ghost" onClick={() => setOther(null)}>Cancel</Button>
              </div>
            ) : <Button type="button" variant="ghost" onClick={() => setOther({ from: "", to: "" })}>A return with other dates</Button>) : null}
          </>
        )}
      </Card>
    );
  }

  const s = view.sent;
  const missing = notInPayBox(view.setup, view.clear);
  const lines = s ? s.lines : returnJournal({ clear: view.clear, output: 0, input: 0, booked: view.booked, expected: view.expected }, view.payable, differs ? diff : 0, view.adjust.find((a) => a.code === form.account));
  const journal = (
    <table className="w-full text-sm [&_td]:py-1 [&_td]:pe-3 [&_th]:pe-3" data-return-journal>
      <thead className="text-xs text-muted"><tr><th className="text-start">Account</th><th className="text-end">Debit</th><th className="text-end">Credit</th></tr></thead>
      <tbody>{lines.map((l, i) => <tr key={i} className="border-t border-border"><td>{l.code} {l.name}</td><td className="text-end tabular-nums">{l.debit ? formatCurrency(l.debit) : ""}</td><td className="text-end tabular-nums">{l.credit ? formatCurrency(l.credit) : ""}</td></tr>)}</tbody>
    </table>
  );
  return (
    <Card className="space-y-4" data-return-view="">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="ghost" disabled={busy} onClick={back}>‹ All periods</Button>
        <span className="ms-auto flex flex-wrap gap-2">{(["print", "pdf", "excel"] as const).map((how) => <Button key={how} type="button" variant="secondary" disabled={busy} onClick={() => void output(how)}>{how === "print" ? "Print" : how === "pdf" ? "PDF" : "Excel"}</Button>)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-lg font-semibold">{view.taxName} return, {formatDate(view.from)} to {formatDate(view.to)}</h2>
        <StateBadge row={s ? { state: "sent", sent: s } : { state: view.to >= view.today ? "open" : view.due && view.due < view.today ? "late" : "ready", sent: null }} />
        <p className="w-full text-sm text-muted">{s ? `Sent on ${formatDate(s.date)}, reference ${s.reference}${s.journalNo ? `, journal ${s.journalNo}` : ""}.` : view.due ? `Due on ${formatDate(view.due)}. Amounts in ${currency}.` : `Amounts in ${currency}.`}</p>
      </div>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {note ? <Alert tone="success">{note}</Alert> : null}
      {!s ? view.blockers.map((b) => <Alert key={b} tone="warn">{b}</Alert>) : null}
      {!s ? view.warnings.map((w) => <Alert key={w} tone="warn">{w}</Alert>) : null}
      {s?.changed.length ? <Alert tone="warn"><span className="font-medium">The books changed after you sent this return.</span>{s.changed.map((c) => <span key={c.no} className="block">Box {c.no} {c.text}: sent {formatCurrency(c.sent)}, now {formatCurrency(c.now)}</span>)}</Alert> : null}
      <table className="w-full text-sm [&_td]:py-2 [&_td]:pe-3" data-return-boxes>
        <tbody>
          {boxes.map((b) => {
            const main = b.no.toLowerCase() === view.setup.payBox.toLowerCase();
            return (
              <tr key={b.no} data-box={b.no} className={`border-t border-border ${main ? "font-semibold" : ""}`}>
                <td className="w-12 align-top text-muted">{b.no}</td><td className="break-words">{b.text}</td>
                <td className="text-end tabular-nums">{b.src === "typed" && !s ? <Input type="number" step="any" className="ms-auto w-36 text-end" aria-label={`Box ${b.no} ${b.text}`} value={typed[b.no] ?? ""} onChange={(e) => setTyped({ ...typed, [b.no]: e.target.value })} /> : formatCurrency(b.value)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!s ? (
        <div className="space-y-3">
          <div className="max-w-md text-sm" data-return-check>
            <Line label={`Tax of this period in your books`} value={formatCurrency(view.booked)} />
            {view.expected !== view.booked ? <Line label="Less the credit from earlier returns" value={formatCurrency(-view.credit)} /> : null}
            <Line label={`Box ${view.setup.payBox} of the return`} value={formatCurrency(pay)} />
            {Math.abs(money(pay - view.expected)) >= moneyHalfUnit() ? <Line strong label="Difference" value={formatCurrency(money(pay - view.expected))} /> : <p className="pt-1 text-success">The return agrees with your books.</p>}
          </div>
          {Math.abs(money(pay - view.expected)) >= moneyHalfUnit() && !view.setup.whole ? <p className="text-sm text-warn" data-return-missing>{missing.length ? `Box ${view.setup.payBox} does not hold: ${missing.map((a) => `${a.code} ${a.name} ${formatCurrency(a.amount)}`).join(", ")}. Add it to your boxes in Settings, Tax.` : "Look for a tax that no box shows, or a journal on a tax account."} You can also give the difference an account when you mark the return as sent.</p> : null}
          {canSend ? <div className="flex flex-wrap items-center gap-3"><Button type="button" disabled={busy || view.blockers.length > 0} onClick={startSend}>I sent this return</Button><p className="min-w-0 flex-1 basis-60 text-xs text-muted">First type the figures into the form of your tax office. SJMR does not send anything.</p></div> : null}
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          <section className="text-sm">
            <h3 className="mb-1 font-semibold">{s.net < 0 ? "To get back" : "Payment"}</h3>
            <Line label="Amount on the form" value={formatCurrency(s.filed)} />
            {s.diff ? <Line label={`Difference to the books, account ${s.diffAccount}: ${s.reason}`} value={formatCurrency(s.diff)} /> : null}
            <Line label="Tax of this period" value={formatCurrency(s.net)} />
            {s.payments.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-x-4 border-t border-border py-1">
                <span className="min-w-0 break-words">{p.refund ? "Received" : "Paid"} on {formatDate(p.date)}, {p.reference}<span className="block text-xs text-muted">{p.account}</span></span>
                <span className="flex items-center gap-2 tabular-nums">{formatCurrency(p.amount)}{canSend ? <button type="button" disabled={busy} className="min-h-11 px-2 text-sm font-medium text-danger" aria-label={`Undo payment ${p.reference}`} onClick={() => askUndo(p.id, p.reference)}>Undo</button> : null}</span>
              </div>
            ))}
            <Line strong label={s.net < 0 ? "Still to get back or to use" : "Still to pay"} value={formatCurrency(Math.abs(s.due))} />
            {canSend ? <div className="flex flex-wrap gap-2 pt-2">
              {s.due ? <Button type="button" disabled={busy} onClick={startPay}>{s.net < 0 ? "We got the money back" : "Record the payment"}</Button> : null}
              {!s.payments.length ? <Button type="button" variant="ghost" disabled={busy} onClick={() => askUndo()}>Undo this return</Button> : null}
            </div> : null}
          </section>
          {lines.length ? <section className="min-w-0"><h3 className="mb-1 text-sm font-semibold">Journal{s.journalNo ? ` ${s.journalNo}` : ""}</h3>{journal}</section> : null}
        </div>
      )}
      {dialog === "send" ? (
        <FormDialog title="I sent this return" busy={busy} onClose={() => { if (!busy) setDialog(null); }} footer={<><Button type="button" variant="secondary" disabled={busy} onClick={() => setDialog(null)}>Cancel</Button><Button type="button" disabled={busy} onClick={() => void send()}>{busy ? "Saving…" : "Mark as sent"}</Button></>}>
          <div className="grid gap-3 text-sm">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Sent on"><Input type="date" max={view.today} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></Field>
              <Field label="Reference of the tax office"><Input maxLength={160} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></Field>
              <Field label={`Box ${view.setup.payBox} as you sent it`}><Input type="number" step="any" value={form.filed} onChange={(e) => setForm({ ...form, filed: e.target.value })} /></Field>
            </div>
            {differs ? (
              <div className="grid gap-3 rounded-lg border border-border p-3" data-return-diff>
                <p>Your books say {formatCurrency(view.expected)}. The difference is <b className="tabular-nums">{formatCurrency(diff)}</b>.</p>
                <Field label="Account for the difference"><Select value={form.account} onChange={(e) => setForm({ ...form, account: e.target.value })}><option value="">Choose an account</option>{view.adjust.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}</Select></Field>
                <Field label="Reason"><Input maxLength={300} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
              </div>
            ) : null}
            {lines.length ? <div><p className="mb-1 font-medium">This journal is posted</p>{journal}</div> : <p className="text-muted">The period has no tax: no journal is posted.</p>}
            <p className="text-xs text-muted">After this the period is locked. Changing its documents asks for the Hi-Sec PIN.</p>
            {formErr ? <Alert tone="danger">{formErr}</Alert> : null}
          </div>
        </FormDialog>
      ) : null}
      {undoing && s ? (
        <FormDialog title={undoing.paymentId ? `Undo payment ${undoing.what}` : "Undo this return"} busy={busy} onClose={() => { if (!busy) setUndoing(null); }} footer={<><Button type="button" variant="secondary" disabled={busy} onClick={() => setUndoing(null)}>Cancel</Button><Button type="button" variant="danger" disabled={busy} onClick={() => void undo()}>{busy ? "Working…" : "Undo"}</Button></>}>
          <div className="grid gap-3 text-sm">
            <p>{undoing.paymentId ? "Its journal is reversed. The return stays sent." : "Its journal is reversed and the period is open again. This does not change anything at your tax office."}</p>
            <Field label="Reason"><Input maxLength={300} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
            {formErr ? <Alert tone="danger">{formErr}</Alert> : null}
          </div>
        </FormDialog>
      ) : null}
      {dialog === "pay" && s ? (
        <FormDialog title={s.net < 0 ? "Money back from the tax office" : "Payment to the tax office"} busy={busy} onClose={() => { if (!busy) setDialog(null); }} footer={<><Button type="button" variant="secondary" disabled={busy} onClick={() => setDialog(null)}>Cancel</Button><Button type="button" disabled={busy} onClick={() => void savePay()}>{busy ? "Saving…" : "Save"}</Button></>}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={s.net < 0 ? "Received on" : "Paid on"}><Input type="date" max={view.today} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></Field>
            <Field label="Amount"><Input type="number" min={0} step="any" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
            <Field label={s.net < 0 ? "Received in" : "Paid from"}><MoneySelect method="" value={form.fund} onChange={(fund) => setForm({ ...form, fund })} /></Field>
            <Field label="Reference"><Input maxLength={160} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} /></Field>
            {formErr ? <div className="sm:col-span-2"><Alert tone="danger">{formErr}</Alert></div> : null}
          </div>
        </FormDialog>
      ) : null}
    </Card>
  );
}
