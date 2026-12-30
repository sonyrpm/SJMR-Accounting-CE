import { useState } from "react";
import { ResizableListTable } from "@/components/list-column-resize";
import { allocationCapMessage, allocationTotal, daysSince, fillOldest, unallocatedRemainder, type AllocLine } from "@/lib/allocations";
import { formatAmount } from "@/lib/amount-format";
import { useFormClassic } from "@/lib/form-layout";
import { money } from "@/lib/money";
import { formatCurrency, formatDate, localTodayISO } from "@/lib/utils";
import { Button, Input } from "@/components/ui";
import { useIsPhone } from "@/components/phone-list";

export type AllocDoc = { id: string; no: string; date: string; dueDate?: string; balance: number };

export function AllocList({
  title,
  docs,
  lines,
  onChange,
  received,
  discount,
  saved,
  documentType = "documents",
  now = "Allocate",
  typed = false,
}: {
  title: string;
  docs: AllocDoc[];
  lines: AllocLine[];
  onChange: (next: AllocLine[]) => void;
  received: number;
  discount: number;
  saved?: Record<string, number>;
  documentType?: "invoices" | "bills" | "documents";
  /** Heading of the amount column in the compact layout (Fix 863). */
  now?: string;
  /** Fix 864: a new voucher with a typed amount: that amount never changes, the ticked documents are paid out of it. */
  typed?: boolean;
}) {
  const phone = useIsPhone(), classic = useFormClassic();
  const outstanding = docs.filter((d) => d.balance > 0.005 || (saved?.[d.id] || 0) > 0.005);
  const open = classic ? outstanding : outstanding.sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no, undefined, { numeric: true })); // Fix 863: the oldest on top
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const matches = open.filter(doc => doc.no.toLowerCase().includes(search.trim().toLowerCase()));
  const current = Math.min(page, Math.max(0, Math.ceil(matches.length / 50) - 1));
  const visible = matches.slice(current * 50, (current + 1) * 50);
  const total = allocationTotal(lines);
  const cap = allocationCapMessage(total, received, discount);
  const left = unallocatedRemainder(total, received, discount);
  const selected = new Map(lines.map((l) => [l.id, l.amount]));
  const pool = money(received + discount);
  const [full, setFull] = useState(-1); // the money that was used up when one more document was asked for
  const fullNote = typed && full === pool && total >= pool ? <p role="status" className="text-sm text-muted">The amount is fully used. To pay more, type a larger amount, or empty it and the ticks add it up.</p> : null;
  /** What this document may still take of the typed money. */
  const leftFor = (doc: AllocDoc) => Math.max(0, money(pool - total + (selected.get(doc.id) || 0)));

  const roomFor = (doc: AllocDoc) => {
    const already = saved?.[doc.id] || 0;
    return Math.max(0, money(doc.balance + already));
  };

  const toggle = (doc: AllocDoc, on: boolean) => {
    if (!on) {
      onChange(lines.filter((l) => l.id !== doc.id));
      return;
    }
    const room = roomFor(doc), amount = typed ? Math.min(room, leftFor(doc)) : room;
    if (amount < room) setFull(pool);
    if (amount > 0) onChange([...lines.filter((l) => l.id !== doc.id), { id: doc.id, amount }]);
  };

  const setAmount = (doc: AllocDoc, raw: string) => {
    const room = roomFor(doc);
    let amount = Number(raw);
    if (!Number.isFinite(amount) || amount < 0) amount = 0;
    if (amount > room) amount = room;
    if (typed && amount > leftFor(doc)) { amount = leftFor(doc); setFull(pool); }
    onChange(lines.map((l) => (l.id === doc.id ? { ...l, amount: money(amount) } : l)));
  };

  if (!open.length) {
    return <p className="text-sm text-muted">No outstanding {documentType}. {formatCurrency(received)} stays on account.</p>;
  }

  if (!classic) {
    const fill = () => onChange(fillOldest(open.map((doc) => ({ id: doc.id, date: doc.date, no: doc.no, room: roomFor(doc) })), pool));
    const today = localTodayISO(), room = money(open.reduce((sum, doc) => sum + roomFor(doc), 0));
    const age = (doc: AllocDoc) => { const n = daysSince(doc.date, today); return { text: n ? `${n} ${n === 1 ? "day" : "days"}` : "Today", late: (doc.dueDate || doc.date) < today }; };
    const link = "text-sm font-medium text-primary hover:underline disabled:text-muted disabled:no-underline disabled:opacity-60";
    const box = (doc: AllocDoc, className: string) => (
      <Input className={`${className} text-right tabular-nums`} type="number" min={0} max={roomFor(doc)} step="0.01" disabled={!selected.has(doc.id)} aria-label={`Amount for ${doc.no}`}
        value={selected.has(doc.id) ? String(selected.get(doc.id) ?? "") : ""} onChange={(e) => setAmount(doc, e.target.value)} />
    );
    return (
      <div className="space-y-2" data-open-docs="">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <h2 className="text-sm font-semibold">{title}</h2><span className="hidden text-xs text-muted sm:inline">{open.length} open</span><span className="flex-1" />
          <button type="button" className={link} disabled={pool <= 0} title={pool > 0 ? "Puts the amount on the oldest documents first" : "Type the amount first"} onClick={fill}>Oldest first</button>
          <button type="button" className={link} onClick={() => { if (typed && pool < room) { setFull(pool); fill(); } else onChange(open.map((doc) => ({ id: doc.id, amount: roomFor(doc) })).filter((line) => line.amount > 0)); }}>Tick all</button>
          <button type="button" className={link} disabled={!lines.length} onClick={() => onChange([])}>Clear</button>
        </div>
        {(open.length > 50 || search) && <div className="flex flex-wrap items-center gap-2 text-sm">
          <Input type="search" aria-label="Search document number" placeholder="Search document number" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} />
          <Button type="button" variant="secondary" disabled={!current} onClick={() => setPage(current - 1)}>Previous</Button>
          <span>{matches.length ? `${current * 50 + 1}–${current * 50 + visible.length} of ${matches.length}` : "No matches"}</span>
          <Button type="button" variant="secondary" disabled={(current + 1) * 50 >= matches.length} onClick={() => setPage(current + 1)}>Next</Button>
        </div>}
        {phone ? (
          <div data-alloc-cards="">
            {visible.map((doc) => { const a = age(doc); return (
              <div key={doc.id} className="flex items-center gap-3 border-t border-border py-2">
                <label className="flex min-h-11 min-w-0 flex-1 items-center gap-3">
                  <input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--color-primary)]" checked={selected.has(doc.id)} onChange={(e) => toggle(doc, e.target.checked)} />
                  <span className="min-w-0"><span className="block truncate font-semibold">{doc.no}</span><span className={`block text-xs tabular-nums ${a.late ? "text-danger" : "text-muted"}`}>{a.text} · {formatAmount(roomFor(doc))}</span></span>
                </label>
                {box(doc, "h-11 w-28 text-base")}
              </div>
            ); })}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <ResizableListTable listId="open-documents" className="w-full text-sm">
              <thead className="text-left text-xs text-muted">
                <tr className="border-b border-border"><th className="w-10" /><th className="px-2 pb-1.5">Number</th><th className="px-2 pb-1.5">Date</th><th className="px-2 pb-1.5">Age</th><th className="px-2 pb-1.5 text-right">Outstanding</th><th className="px-2 pb-1.5 text-right">{now}</th><th className="px-2 pb-1.5 text-right">Left</th></tr>
              </thead>
              <tbody>
                {visible.map((doc) => { const a = age(doc), left = money(roomFor(doc) - (selected.get(doc.id) || 0)); return (
                  <tr key={doc.id} className="border-b border-border">
                    <td className="px-2 py-1"><input type="checkbox" aria-label={`Use ${doc.no}`} className="h-4 w-4 accent-[var(--color-primary)]" checked={selected.has(doc.id)} onChange={(e) => toggle(doc, e.target.checked)} /></td>
                    <td className="px-2 py-1 font-medium">{doc.no}</td>
                    <td className="px-2 py-1 tabular-nums">{formatDate(doc.date)}</td>
                    <td className={`px-2 py-1 ${a.late ? "text-danger" : "text-muted"}`} title={a.late ? "Past the due date" : undefined}>{a.text}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{formatAmount(roomFor(doc))}</td>
                    <td className="px-2 py-1 text-right">{box(doc, "ml-auto h-8 min-h-8 w-28")}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{left > 0 ? formatAmount(left) : <span className="text-muted">–</span>}</td>
                  </tr>
                ); })}
              </tbody>
              <tfoot><tr className="font-semibold"><td /><td className="px-2 pt-2 text-muted" colSpan={3}>Total</td><td className="px-2 pt-2 text-right tabular-nums">{formatAmount(room)}</td><td className="px-2 pt-2 text-right tabular-nums" data-now-total="">{formatAmount(total)}</td><td className="px-2 pt-2 text-right tabular-nums">{formatAmount(money(room - total))}</td></tr></tfoot>
            </ResizableListTable>
          </div>
        )}
        {cap ? <p className="text-sm text-danger">{cap}</p> : fullNote}
      </div>
    );
  }

  return (
    <div className="space-y-2 sm:col-span-2">
      <div className="text-sm font-medium">{title}</div>
      <p className="text-xs text-muted">Tick a row to fill its outstanding balance. Reduce the amount for a partial payment. Leave every row unticked for an advance / unallocated voucher.</p>
      {(open.length > 50 || search) && <div className="flex flex-wrap items-center gap-2 text-sm">
        <Input type="search" aria-label="Search document number" placeholder="Search document number" value={search}
          onChange={e => { setSearch(e.target.value); setPage(0); }} />
        <Button type="button" variant="secondary" disabled={!current} onClick={() => setPage(current - 1)}>Previous</Button>
        <span>{matches.length ? `${current * 50 + 1}–${current * 50 + visible.length} of ${matches.length}` : "No matches"}</span>
        <Button type="button" variant="secondary" disabled={(current + 1) * 50 >= matches.length} onClick={() => setPage(current + 1)}>Next</Button>
      </div>}
      {phone ? (
        <div className="space-y-2" data-alloc-cards="">
          {visible.map((doc) => {
            const on = selected.has(doc.id);
            const room = roomFor(doc);
            return (
              <div key={doc.id} className={`ph-alloc ${on ? "on" : ""}`}>
                <label className="ph-alloc-head">
                  <input type="checkbox" checked={on} onChange={(e) => toggle(doc, e.target.checked)} />
                  <span className="font-semibold">{doc.no}</span>
                  <span className="ml-auto text-xs text-muted">{formatDate(doc.date)}</span>
                </label>
                <div className="ph-alloc-row">
                  <span>Outstanding</span>
                  <b className="tabular-nums">{formatCurrency(room)}</b>
                </div>
                <div className="ph-alloc-row">
                  <span>Allocate</span>
                  <Input
                    className="h-10 w-36 text-right text-base"
                    type="number"
                    min={0}
                    max={room}
                    step="0.01"
                    disabled={!on}
                    aria-label={`Amount to allocate to ${doc.no}`}
                    value={on ? String(selected.get(doc.id) ?? "") : ""}
                    onChange={(e) => setAmount(doc, e.target.value)}
                  />
                </div>
              </div>
            );
          })}
        </div>
      ) : (
      <div className="overflow-x-auto rounded-lg border border-border">
        <ResizableListTable listId="allocations" className="w-full text-sm">
          <thead className="bg-sunken text-left text-xs uppercase text-muted">
            <tr>
              <th className="px-2 py-2" />
              <th className="px-2 py-2">No.</th>
              <th className="px-2 py-2">Date</th>
              <th className="px-2 py-2 text-right">Outstanding</th>
              <th className="px-2 py-2 text-right">Allocate</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((doc) => {
              const on = selected.has(doc.id);
              const room = roomFor(doc);
              return (
                <tr key={doc.id} className="border-t border-border">
                  <td className="px-2 py-2">
                    <input type="checkbox" checked={on} onChange={(e) => toggle(doc, e.target.checked)} />
                  </td>
                  <td className="px-2 py-2 font-medium">{doc.no}</td>
                  <td className="px-2 py-2 text-muted">{formatDate(doc.date)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{formatCurrency(room)}</td>
                  <td className="px-2 py-2 text-right">
                    <Input
                      className="ml-auto h-9 w-28 text-right"
                      type="number"
                      min={0}
                      max={room}
                      step="0.01"
                      disabled={!on}
                      value={on ? String(selected.get(doc.id) ?? "") : ""}
                      onChange={(e) => setAmount(doc, e.target.value)}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </ResizableListTable>
      </div>
      )}
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        <span>Applied to {documentType} <span className="tabular-nums font-medium">{formatCurrency(total)}</span></span>
        {discount > 0 && <span>Settlement discount {formatCurrency(discount)}</span>}
        <span>Remaining on account <span className="tabular-nums font-medium">{formatCurrency(left)}</span></span>
      </div>
      {cap ? <p className="text-sm text-danger">{cap}</p> : fullNote}
    </div>
  );
}
