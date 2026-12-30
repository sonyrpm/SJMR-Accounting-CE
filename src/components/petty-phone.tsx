import { useMemo, useState } from "react";
import { Lock } from "lucide-react";
import { Button, FormDialog, Input } from "@/components/ui";
import { cardTitle, dayGroups, dayLabel, lockReason } from "@/lib/petty-phone";

/** Fix 812: phone-only parts of the Petty cash screen (Android app). The PC screen does not use this file. */

type Choice = { code: string; name: string };
type Group = { id: string; name: string; items: unknown[] };
export type PhoneRow = {
  id: string; date: string; time: string; kind: "RECEIVED" | "PAID" | "RETURNED"; description: string; amount: number; balance: number;
  expenseLabel: string; calcText: string; postId: string; jvNo: string; purchaseId?: string; billNumber?: string; cohSentAt: string;
  lines?: Array<{ code: string; amount: number; calc?: string; note?: string }>;
};

/** The account box on the phone: the name first, the code at the right. A tap opens the full-screen picker. */
export function AccountField({ value, accounts, placeholder, disabled, onOpen }: { value: string; accounts: Choice[]; placeholder: string; disabled?: boolean; onOpen: () => void }) {
  const picked = accounts.find((a) => a.code === value);
  return <button type="button" disabled={disabled} onClick={onOpen} aria-label={picked ? `Account: ${picked.name}. Change` : placeholder} data-petty-account-field=""
    className="flex min-h-12 w-full items-center justify-between gap-2 rounded-lg border border-border-strong bg-surface px-3 text-left text-base disabled:opacity-50">
    <span className={picked ? "" : "text-muted"}>{picked ? picked.name : placeholder}</span>
    <span className="shrink-0 text-sm text-muted">{picked ? picked.code : ""} ›</span>
  </button>;
}

/** Full-screen account picker for the phone: search by name or code, Recent and Groups first, then expenses and other accounts. */
export function PhoneAccountPicker({ accounts, expenses, recent, groups, value, onPick, onGroup, onClose }: {
  accounts: Choice[]; expenses: Choice[]; recent: Choice[]; groups: Group[]; value: string;
  onPick: (code: string) => void; onGroup?: (id: string) => void; onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const term = q.trim().toLowerCase();
  const match = (a: Choice) => !term || a.name.toLowerCase().includes(term) || a.code.toLowerCase().includes(term);
  const expenseCodes = useMemo(() => new Set(expenses.map((a) => a.code)), [expenses]);
  const sections: Array<[string, Choice[]]> = term
    ? [["Results", accounts.filter(match)]]
    : !expenseCodes.size ? [["Recent on this sheet", recent.filter((a) => accounts.some((x) => x.code === a.code))], ["Accounts", accounts]]
      : [["Recent on this sheet", recent.filter((a) => accounts.some((x) => x.code === a.code))], ["Expenses", accounts.filter((a) => expenseCodes.has(a.code))], ["Current, loan and other accounts", accounts.filter((a) => !expenseCodes.has(a.code))]];
  const row = (a: Choice) => <button key={a.code} type="button" onClick={() => onPick(a.code)} aria-pressed={a.code === value}
    className={`flex min-h-14 w-full items-center justify-between gap-3 border-b border-border px-1 text-left text-base ${a.code === value ? "font-semibold text-primary" : ""}`} data-petty-pick={a.code}>
    <span>{a.name}</span><span className="shrink-0 text-sm tabular-nums text-muted">{a.code}{a.code === value ? " ✓" : ""}</span>
  </button>;
  return <FormDialog title="Choose account" onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>Cancel</Button>}>
    <div className="space-y-2" data-petty-picker="">
      <Input type="search" aria-label="Search accounts" placeholder="Search name or code" value={q} autoFocus onChange={(e) => setQ(e.target.value)} className="min-h-12 text-base" />
      {!term && onGroup && groups.length > 0 && <div><div className="pt-2 text-xs font-semibold text-muted">Groups (opens a split)</div>
        <div className="flex flex-wrap gap-2 pt-1">{groups.map((g) => <Button key={g.id} variant="secondary" className="rounded-full" onClick={() => onGroup(g.id)}>{g.name} · {g.items.length}</Button>)}</div></div>}
      {sections.filter(([, list]) => list.length).map(([title, list]) => <div key={title}><div className="pt-2 text-xs font-semibold text-muted">{title}</div>{list.map(row)}</div>)}
      {term && !sections[0][1].length && <p className="py-4 text-sm text-muted">No account matches "{q.trim()}".</p>}
    </div>
  </FormDialog>;
}

/** Entries on the phone: newest first, grouped by day, green plus for money in and red minus for money out. A tap opens the entry's actions. */
export function PettyDayCards<R extends PhoneRow>({ rows, carried, locked, num, onOpen, below, cohPending }: { rows: R[]; carried: number; locked: boolean; num: (n: number) => string; onOpen: (r: R) => void; below?: (r: R) => React.ReactNode; cohPending?: (r: R) => boolean }) {
  const days = dayGroups(rows);
  return <div className="space-y-1" data-petty-cards="">
    {days.map((d) => <div key={d.date}>
      <div className="flex justify-between px-1 pb-1 pt-3 text-sm font-semibold text-muted"><span>{dayLabel(d.date)}</span><span className="tabular-nums">{d.net >= 0 ? "+" : "−"}{num(Math.abs(d.net))}</span></div>
      <div className="space-y-2">{d.rows.map((r) => {
        const into = r.kind === "RECEIVED", reason = lockReason(r, locked), title = cardTitle(r);
        return <div key={r.id}><button type="button" onClick={() => onOpen(r)} data-petty-card={r.id} aria-label={`${title}, ${into ? "plus" : "minus"} ${num(r.amount)}. Show actions`}
          className="flex min-h-16 w-full items-center gap-3 rounded-xl border border-border bg-surface px-3 py-2 text-left">
          <span aria-hidden="true" className={`grid h-9 w-9 shrink-0 place-items-center rounded-full text-lg font-bold ${into ? "bg-success-bg text-success" : "bg-sunken text-danger"}`}>{into ? "+" : "−"}</span>
          <span className="min-w-0 flex-1">
            <span className="block break-words text-[15px] font-semibold">{title}</span>
            <span className="block text-[13px] text-muted">{[title.startsWith("Cash ") && !r.description?.trim() ? "" : r.expenseLabel === title ? "" : r.expenseLabel, r.calcText].filter(Boolean).join(" · ")}
              {reason && <span className="ml-1 inline-flex items-center gap-1 rounded bg-sunken px-1.5 text-xs text-fg"><Lock size={11} aria-hidden="true" />{r.postId ? `Posted ${r.jvNo}` : r.purchaseId ? `Bill ${r.billNumber || ""}`.trim() : r.cohSentAt ? "COH ✓" : "Locked"}</span>}
              {cohPending?.(r) && <span className="ml-1 rounded bg-warn-bg px-1.5 text-xs font-semibold text-warn" data-petty-coh-unsent="">Not sent to COH</span>}</span>
          </span>
          <span className="shrink-0 text-right"><span className={`block text-base font-bold tabular-nums ${into ? "text-success" : "text-danger"}`}>{into ? "+" : "−"}{num(r.amount)}</span>
            <span className={`block text-xs tabular-nums ${r.balance < 0 ? "text-danger" : "text-muted"}`}>{num(r.balance)}</span></span>
        </button>{below?.(r)}</div>;
      })}</div>
    </div>)}
    <div className="flex justify-between rounded-xl border border-border px-3 py-3 text-sm"><span className="text-muted">Brought forward</span><b className="tabular-nums">{num(carried)}</b></div>
  </div>;
}

/** What a tap on an entry offers on the phone. Edit, Copy and Delete follow the same rules as the PC row buttons. */
export function EntryActions<R extends PhoneRow>({ row, locked, busy, num, canCopy, onClose, onEdit, onCopy, onDelete, onOpenBill, onDeleteBill, extra, lineName }: {
  row: R; locked: boolean; busy: boolean; num: (n: number) => string; canCopy: boolean; onClose: () => void; onEdit: (r: R) => void; onCopy: (r: R) => void; onDelete: (r: R) => void;
  onOpenBill: (id: string) => void; onDeleteBill?: (r: R) => void; extra?: React.ReactNode; lineName?: (code: string) => string;
}) {
  const [confirm, setConfirm] = useState(false);
  const into = row.kind === "RECEIVED", reason = lockReason(row, locked), free = !reason;
  const title = cardTitle(row);
  return <FormDialog title={title} busy={busy} onClose={onClose} footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
    <div className="space-y-3" data-petty-actions="">
      <div className="flex justify-between gap-3"><div className="text-sm text-muted">{dayLabel(row.date)}{row.time ? ` · ${row.time}` : ""}{row.expenseLabel ? ` · ${row.expenseLabel}` : ""}{row.calcText ? <div className="tabular-nums">{row.calcText}</div> : null}</div>
        <b className={`text-xl tabular-nums ${into ? "text-success" : "text-danger"}`}>{into ? "+" : "−"}{num(row.amount)}</b></div>
      {/* Fix 844: each split line with its own sum, as on the printed statement: "Petrol 133.00 (12+55+66)". */}
      {row.kind === "PAID" && (row.lines?.length || 0) > 1 && <ul className="divide-y divide-border rounded-lg border border-border text-sm" data-petty-lines="">
        {row.lines!.map((l, i) => <li key={i} className="flex items-baseline justify-between gap-3 px-3 py-2">
          <span className="min-w-0 break-words">{l.note?.trim() || lineName?.(l.code) || l.code}{l.calc ? <span className="ml-1 text-xs text-muted tabular-nums">({l.calc})</span> : null}</span>
          <b className="shrink-0 tabular-nums">{num(l.amount)}</b></li>)}
      </ul>}
      {reason && <p className="flex items-center gap-2 rounded-lg bg-sunken p-3 text-sm"><Lock size={15} aria-hidden="true" />{reason}</p>}
      <div className="grid gap-2">
        {free && <Button variant="secondary" className="min-h-12 justify-start" onClick={() => onEdit(row)}>Edit entry</Button>}
        {canCopy && row.kind === "PAID" && <Button variant="secondary" className="min-h-12 justify-start" onClick={() => onCopy(row)}>Copy as a new entry</Button>}
        {row.purchaseId && <Button variant="secondary" className="min-h-12 justify-start" onClick={() => onOpenBill(row.purchaseId as string)}>Open purchase bill{row.billNumber ? ` ${row.billNumber}` : ""}</Button>}
        {row.purchaseId && onDeleteBill && !locked && !row.postId && <Button variant="secondary" className="min-h-12 justify-start text-danger" disabled={busy} onClick={() => onDeleteBill(row)}>Delete purchase bill</Button>}
        {extra}
        {free && !confirm && <Button variant="secondary" className="min-h-12 justify-start text-danger" onClick={() => setConfirm(true)}>Delete entry</Button>}
        {free && confirm && <div className="space-y-2 rounded-lg border border-border bg-sunken p-3 text-sm" role="alert">
          <b>Delete this entry?</b>
          <div className="flex gap-2"><Button variant="secondary" className="flex-1" onClick={() => setConfirm(false)}>Keep it</Button><Button variant="danger" className="flex-1" disabled={busy} onClick={() => onDelete(row)}>Delete</Button></div>
        </div>}
      </div>
    </div>
  </FormDialog>;
}
