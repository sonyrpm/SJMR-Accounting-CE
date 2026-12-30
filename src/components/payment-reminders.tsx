import { useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Chips, ROW_BUTTON, ScreenHead, Tag, useAct, why } from "@/components/screen-parts";
import { RowMenu } from "@/components/row-menu";
import { Alert, Button, Card, Field, FormDialog, Input, Textarea } from "@/components/ui";
import { formatAmount } from "@/lib/amount-format";
import { saveReportPdf } from "@/lib/pdf-service";
import { storedStatementChoice } from "@/lib/report-design";
import { statementReport } from "@/lib/server/ledger";
import { listReminders, noteReminder } from "@/lib/server/payment-reminders";
import { statementDocumentHtml } from "@/lib/statement-layout";
import { useApp } from "@/lib/use-app";
import { formatDate, formatDateTime, localTodayISO } from "@/lib/utils";

type Row = Awaited<ReturnType<typeof listReminders>>["rows"][number];
type Tab = "ready" | "waiting" | "history";
const CHANNEL: Record<string, string> = { MESSAGE: "message", WHATSAPP: "WhatsApp", EMAIL: "e-mail", PHONE: "telephone" };

/** Payment reminders: customers with overdue invoices. The program writes the message and the statement; a person sends them. */
export function PaymentRemindersScreen() {
  const { settings } = useApp(), { act, busy, notes, errNote, setErr } = useAct("payment-reminders");
  const query = useQuery({ queryKey: ["payment-reminders"], queryFn: () => listReminders() });
  const [tab, setTab] = useState<Tab>("ready"), [write, setWrite] = useState<Row | null>(null), [phone, setPhone] = useState<Row | null>(null);
  const rows = query.data?.rows || [], ready = rows.filter((r) => r.state === "ready"), waiting = rows.filter((r) => r.state !== "ready"), shown = tab === "ready" ? ready : waiting;
  const total = (list: Row[]) => formatAmount(list.reduce((n, r) => n + r.total, 0));

  /** The same customer statement as in Reports, from the first entry to today. */
  const statement = (row: Row) => act(async () => {
    const to = localTodayISO(), stmt = await statementReport({ data: { customerId: row.customerId, to } }), currency = settings?.currency || "AED";
    const html = statementDocumentHtml({
      title: "Customer statement", party: stmt.customer, from: stmt.lines[0]?.date || to, to, currency, opening: stmt.opening, closing: stmt.closing, lines: stmt.lines,
      company: { company_name: settings?.company_name, address: settings?.address, phone: settings?.phone, email: settings?.email, vat_trn: settings?.vat_trn, logo_url: settings?.logo_url, currency },
      columns: storedStatementChoice(window.localStorage), reportKey: "customer-statement",
    });
    const made = await saveReportPdf({ filename: `Statement-${row.code}-${row.name}-${to}.pdf`, html, module: "Statement" });
    if (!made.ok) throw new Error(made.error || "Could not create the statement PDF");
  }, `The statement of ${row.name} is saved as a PDF.`);

  return (
    <div className="space-y-3" data-payment-reminders="">
      <ScreenHead title="Payment reminders" note="Customers with overdue invoices. The program writes the message; you send it by WhatsApp, e-mail or SMS and mark it here." />
      {notes}
      {query.isError ? <Alert tone="danger">{why(query.error, "The list could not be loaded.")}</Alert> : null}
      <Chips value={tab} onChange={setTab} options={[{ id: "ready", label: `To remind ${ready.length}` }, { id: "waiting", label: `Waiting ${waiting.length}` }, { id: "history", label: "Sent" }]} />
      {tab === "history" ? (
        <Card className="divide-y divide-border overflow-hidden p-0 md:p-0">
          {(query.data?.history || []).map((h) => (
            <div key={h.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 basis-40 break-words font-medium">{h.customer}<span className="block text-xs font-normal text-muted">{formatDateTime(h.at)} · {h.by}{h.note ? ` · ${h.note}` : ""}</span></span>
              <span className="tabular-nums">{formatAmount(h.amount)}</span><Tag tone={h.ok ? "ok" : "bad"}>{h.ok ? `By ${CHANNEL[h.channel] || h.channel}` : "Not sent"}</Tag>
            </div>
          ))}
          {!query.data?.history.length ? <p className="px-3 py-3 text-sm text-muted">No reminder yet.</p> : null}
        </Card>
      ) : (
        <Card className="divide-y divide-border overflow-hidden p-0 md:p-0">
          {shown.map((r) => (
            <div key={r.customerId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm" data-reminder={r.customerId}>
              <span className="min-w-0 flex-1 basis-40"><span className="block break-words font-medium">{r.name}</span>
                <span className="text-xs text-muted">{r.invoices.length} {r.invoices.length === 1 ? "invoice" : "invoices"}, oldest {r.oldestDays} days{r.last ? ` · reminded ${formatDate(r.last.at)} by ${CHANNEL[r.last.channel] || r.last.channel}` : ""}</span></span>
              {r.state === "off" ? <Tag tone="quiet">No reminders</Tag> : null}
              <span className="font-semibold tabular-nums">{formatAmount(r.total)}</span>
              {r.state === "off" ? null : (
                <span className="flex gap-1.5 max-sm:w-full max-sm:[&>button]:flex-1">
                  <Button type="button" variant="secondary" className={ROW_BUTTON} disabled={busy} onClick={() => { setErr(""); setWrite(r); }}>Write message</Button>
                  <RowMenu label={`More for ${r.name}`} items={[{ key: "pdf", label: "Save the statement PDF", onSelect: () => void statement(r) }, { key: "phone", label: "I called this customer", onSelect: () => setPhone(r) }]} />
                </span>
              )}
            </div>
          ))}
          {!shown.length ? <p className="px-3 py-3 text-sm text-muted">{query.isLoading ? "Loading…" : tab === "ready" ? "Nobody has to be reminded now." : "Nobody is waiting."}</p> : <div className="flex justify-between bg-sunken/60 px-3 py-2 text-sm font-semibold"><span>{shown.length} {shown.length === 1 ? "customer" : "customers"}</span><span className="tabular-nums">{total(shown)}</span></div>}
        </Card>
      )}
      {write ? <WriteDialog row={write} busy={busy} notes={errNote} onClose={() => setWrite(null)} onSent={async (message) => {
        if (await act(() => noteReminder({ data: { customerId: write.customerId, channel: "MESSAGE", message } }), `Marked as sent to ${write.name}.`)) setWrite(null);
      }} /> : null}
      {phone ? <PhoneDialog name={phone.name} busy={busy} notes={errNote} onClose={() => setPhone(null)} onSave={async (note) => { if (await act(() => noteReminder({ data: { customerId: phone.customerId, channel: "PHONE", note } }), `Noted for ${phone.name}.`)) setPhone(null); }} /> : null}
    </div>
  );
}

function WriteDialog({ row, busy, notes, onClose, onSent }: { row: Row; busy: boolean; notes: ReactNode; onClose: () => void; onSent: (text: string) => Promise<void> }) {
  const [text, setText] = useState(row.message), [copied, setCopied] = useState<"" | "yes" | "no">(""), area = useRef<HTMLDivElement>(null);
  async function copy() {
    let done = false;
    try { await navigator.clipboard.writeText(text); done = true; } catch {
      // an office PC or phone opens the program over plain http, where only the older way of copying works
      const box = area.current?.querySelector("textarea");
      if (box) { box.focus(); box.select(); try { done = document.execCommand("copy"); } catch { /* the person copies by hand */ } }
    }
    setCopied(done ? "yes" : "no");
  }
  const to = [row.phone, row.email].filter(Boolean).join(" · ");
  return (
    <FormDialog title={`Remind ${row.name}`} busy={busy} onClose={onClose} footer={<>
      <Button type="button" variant="secondary" disabled={busy || !text.trim()} onClick={() => void copy()}>Copy message</Button>
      <Button type="button" disabled={busy || !text.trim()} onClick={() => void onSent(text)}>Mark as sent</Button>
    </>}>
      <div className="space-y-3" ref={area}>
        {notes}
        {to ? <p className="text-sm">{to}</p> : null}
        <Field label="Message"><Textarea className="min-h-64" maxLength={4000} value={text} onChange={(e) => { setText(e.target.value); setCopied(""); }} /></Field>
        <p className="text-sm text-muted" role="status">{copied === "yes" ? "Copied. Paste it into WhatsApp, e-mail or SMS, then press Mark as sent." : copied === "no" ? "This device did not allow copying. Select the text and copy it yourself." : "Copy the message, send it yourself, then press Mark as sent. The program sends nothing."}</p>
      </div>
    </FormDialog>
  );
}
function PhoneDialog({ name, busy, notes, onClose, onSave }: { name: string; busy: boolean; notes: ReactNode; onClose: () => void; onSave: (note: string) => Promise<void> }) {
  const [note, setNote] = useState("");
  return <FormDialog title={`Call with ${name}`} busy={busy} onClose={onClose} footer={<Button type="button" disabled={busy} onClick={() => void onSave(note)}>Save</Button>}><div className="space-y-3">{notes}<Field label="What was said (optional)"><Input value={note} maxLength={300} placeholder="Pays on Sunday" onChange={(e) => setNote(e.target.value)} /></Field></div></FormDialog>;
}
