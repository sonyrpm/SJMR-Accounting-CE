import { useEffect, useRef, useState, type ReactNode } from "react";
import { Card, Field } from "@/components/ui";
import { Money } from "@/components/money";
import { NewDocButton } from "@/components/new-doc-button";
import { PartyRow, useSaleFacts } from "@/components/sale-facts";
import { useIsPhone } from "@/components/phone-list";
import { useBooksChangedTick } from "@/lib/books-changed-client";
import { listAccounts } from "@/lib/server/ledger";
import { useFormClassic } from "@/lib/form-layout";
import { useApp } from "@/lib/use-app";
import { formatDate } from "@/lib/utils";

/** The boxes of a receipt or payment. The page makes them once; the layouts below only place them. */
export type MoneyFields = {
  date: ReactNode;
  /** Manual number box, or nothing */
  manualNo?: ReactNode;
  /** Classic layout: the next number with its explanation */
  numberHint?: ReactNode;
  amount: ReactNode;
  discount: ReactNode;
  /** Fix 957: tax kept back from this payment, or nothing */
  withheld?: ReactNode;
  method: ReactNode;
  account?: ReactNode;
  accountHint?: ReactNode;
  chequeNo?: ReactNode;
  chequeDate?: ReactNode;
};

type FrameProps = {
  title: string;
  /** The number beside the title of the compact layout */
  no?: string;
  subtitle?: string;
  totalLabel: string;
  total: string;
  save: ReactNode;
  actions?: ReactNode;
  /** A saved voucher keeps Print, WhatsApp and the others at the top of the phone screen */
  saved?: boolean;
  /** Just saved on the "new" screen: nothing here can be saved again, so nothing can be typed either (Fix 863). */
  locked?: boolean;
  alerts?: ReactNode;
  partyTitle: string;
  party: ReactNode;
  /** Balance, overdue and last voucher under the party (compact) */
  facts?: ReactNode;
  /** Classic layout: the balance line under the party */
  balance?: ReactNode;
  fields: MoneyFields;
  allocations?: ReactNode;
  description: ReactNode;
  descriptionNote: string;
  notes?: ReactNode;
  /** The links of a saved voucher to its documents */
  links?: ReactNode;
  rows: Array<{ label: string; value: string }>;
  after?: { label: string; value: string } | null;
  /** Address of the blank form; shows the New button. */
  newTo?: string;
};

/** Shared receipt and payment presentation. It does not post or calculate. Fix 863: compact on the PC and on the phone; Settings > classic form layout keeps the old one. */
export function MoneyDocFrame(props: FrameProps) {
  const classic = useFormClassic(), phone = useIsPhone();
  return classic ? <ClassicMoney {...props} /> : phone ? <PhoneMoney {...props} /> : <CompactMoney {...props} />;
}

function Description({ note, children }: { note: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div data-money-description="">
      <button type="button" aria-expanded={open} className="flex min-h-8 w-full items-center gap-2 text-left text-sm" onClick={() => setOpen((v) => !v)}>
        <span className="font-medium text-primary">{open ? "▾" : "▸"} Description</span>
        {open ? null : <span className="min-w-0 flex-1 truncate text-xs text-muted">{note}</span>}
      </button>
      {open ? <div className="mt-1">{children}</div> : null}
    </div>
  );
}

function AfterRow({ after }: { after?: { label: string; value: string } | null }) {
  return after ? <div className="flex items-center justify-between gap-3 border-t border-border pt-2 text-base font-bold" data-balance-after=""><span>{after.label}</span><span className="tabular-nums">{after.value}</span></div> : null;
}

function CompactMoney({ locked, title, no, totalLabel, total, save, actions, alerts, partyTitle, party, facts, fields: f, allocations, description, descriptionNote, notes, links, rows, after, newTo }: FrameProps) {
  const cheque = Boolean(f.chequeNo);
  return (
    <div className="mx-auto rounded-xl bg-[#F5F7FA] p-3 sm:p-4" data-money-entry="1" data-compact="" data-money-compact="">
      <div className="doc-head flex flex-wrap items-center justify-between gap-3 border-b border-border pb-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5"><h1 className="font-display text-xl font-semibold text-[#111827]">{title}</h1>{no ? <p className="text-sm text-[#6B7280]" title="The next number. The number is given when you save.">{no}</p> : null}</div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="mr-2 text-right leading-tight" aria-live="polite" data-form-total=""><div className="text-[11px] text-[#6B7280]">{totalLabel}</div><div className="text-lg font-bold tabular-nums text-[#111827]">{total}</div></div>
          {save}{actions}{newTo ? <NewDocButton to={newTo} /> : null}
        </div>
      </div>
      {alerts}
      <fieldset disabled={locked} className="min-w-0 space-y-3 border-0 p-0">
      <Card className="p-3 md:px-4 md:py-3" data-money-head="">
        <div className={`grid items-end gap-3 ${f.manualNo ? "grid-cols-[minmax(0,1fr)_9rem_10rem_10rem]" : "grid-cols-[minmax(0,1fr)_10rem_10rem]"}`}>
          <div className="min-w-0"><span className="mb-1 block text-xs font-medium text-muted">{partyTitle}</span>{party}</div>
          {f.manualNo}{f.date}<div data-money-amount="">{f.amount}</div>
        </div>
        <div className={`mt-2.5 grid items-end gap-3 ${cheque ? "grid-cols-[10rem_minmax(0,1fr)_9rem_10rem_10rem]" : "grid-cols-[10rem_minmax(0,1fr)_10rem_10rem]"}`}>
          {f.method}<div className="min-w-0">{f.account}</div>{cheque ? <>{f.chequeNo}{f.chequeDate}</> : null}{f.discount}
        </div>
        {f.accountHint ? <p className="mt-1.5 text-xs text-muted">{f.accountHint}</p> : null}
        {f.withheld ? <div className="mt-2">{f.withheld}</div> : null}
        <div className="mt-2 flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-2" data-customer-row="">{facts}{f.numberHint ? <div className="ml-auto text-right">{f.numberHint}</div> : null}</div>
      </Card>
      {allocations || links ? <Card className="p-3 md:px-4 md:py-3">{allocations}{links}</Card> : null}
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Card className="space-y-2 p-3 md:px-4 md:py-3">{notes}<Description note={descriptionNote}>{description}</Description></Card>
        <Card className="space-y-1.5 p-3 text-sm md:px-4 md:py-3" data-totals-card="">
          {rows.map((row) => <div key={row.label} className="flex items-center justify-between gap-3"><span className="text-[#6B7280]">{row.label}</span><span className="tabular-nums">{row.value}</span></div>)}
          <AfterRow after={after} />
        </Card>
      </div>
      </fieldset>
    </div>
  );
}

function PhoneMoney({ locked, title, no, totalLabel, total, save, actions, saved, alerts, partyTitle, party, facts, fields: f, allocations, description, descriptionNote, notes, links, rows, after, newTo }: FrameProps) {
  const [more, setMore] = useState(false);
  const buttons = <div className="flex gap-2 overflow-x-auto pb-1 [&>*]:shrink-0">{actions}{newTo ? <NewDocButton to={newTo} /> : null}</div>;
  return (
    <div className="space-y-3 pb-24" data-money-entry="1" data-money-phone="">
      <div className="flex items-baseline gap-2"><h1 className="font-display text-xl font-semibold text-[#111827]">{title}</h1>{no ? <p className="text-sm text-muted">{no}</p> : null}</div>
      {saved ? buttons : null}
      {alerts}
      <fieldset disabled={locked} className="min-w-0 space-y-3 border-0 p-0">
      <Card className="space-y-2 p-3"><span className="block text-xs font-medium text-muted">{partyTitle}</span>{party}<div className="flex flex-wrap items-center gap-2" data-customer-row="">{facts}</div></Card>
      <Card className="space-y-3 p-3">
        <div data-money-amount="">{f.amount}</div>
        <div className="grid grid-cols-2 gap-3">{f.method}{f.date}</div>
        {f.account}
        {f.accountHint ? <p className="!mt-1 text-xs text-muted">{f.accountHint}</p> : null}
        {f.chequeNo ? <div className="grid grid-cols-2 gap-3">{f.chequeNo}{f.chequeDate}</div> : null}
        {f.manualNo}{f.numberHint}{f.withheld}
        <button type="button" aria-expanded={more} className="min-h-9 text-sm font-medium text-primary" onClick={() => setMore((v) => !v)}>{more ? "▾" : "▸"} Discount, {notes ? "notes, " : ""}description</button>
        {more ? <div className="space-y-3">{f.discount}{notes}<Description note={descriptionNote}>{description}</Description></div> : null}
      </Card>
      {allocations || links ? <Card className="p-3">{allocations}{links}</Card> : null}
      <Card className="space-y-1.5 p-3 text-sm">{rows.map((row) => <div key={row.label} className="flex items-center justify-between gap-3"><span className="text-muted">{row.label}</span><span className="tabular-nums">{row.value}</span></div>)}</Card>
      </fieldset>
      {saved ? null : buttons}
      <div className="no-print fixed inset-x-0 bottom-0 z-30 !m-0 flex items-center justify-between gap-4 border-t border-border bg-surface px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]" data-phone-bar="" aria-live="polite">
        <span><span className="block text-xs text-muted">{after ? after.label : totalLabel}</span><b className="text-lg tabular-nums">{after ? after.value : total}</b></span>
        <span className="[&>button]:min-h-12 [&>button]:min-w-36 [&>button]:text-base">{save}</span>
      </div>
    </div>
  );
}

function ClassicMoney({ locked, title, subtitle, totalLabel, total, save, actions, alerts, partyTitle, party, balance, fields: f, allocations, description, notes, links, rows, newTo }: FrameProps) {
  return (
    <div className="mx-auto max-w-6xl space-y-4 rounded-xl bg-[#F5F7FA] p-3 sm:p-4" data-money-entry="1">
      <div className="doc-head sticky top-0 z-30 -mx-3 flex flex-col gap-3 border-b border-border bg-[#F5F7FA]/95 px-3 py-2 backdrop-blur sm:-mx-4 sm:flex-row sm:items-center sm:justify-between sm:px-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#111827]">{title}</h1>
          {subtitle ? <p className="text-sm text-[#6B7280]">{subtitle}</p> : null}
        </div>
        <div className="doc-head-actions flex flex-wrap items-center gap-2">{save}{actions}{newTo ? <NewDocButton to={newTo} /> : null}</div>
      </div>
      {alerts}
      <fieldset disabled={locked} className="min-w-0 space-y-4 border-0 p-0">
      <div className="grid items-start gap-4 lg:grid-cols-5">
        <Card className="order-1 space-y-3 lg:col-span-3">
          <h2 className="text-sm font-semibold">{partyTitle}</h2>
          <Field label={partyTitle}>{party}</Field>{balance}
        </Card>
        <Card className="order-2 grid gap-3 sm:grid-cols-2 lg:col-span-2">
          {f.date}{f.manualNo || (f.numberHint ? <div className="sm:col-span-2">{f.numberHint}</div> : null)}
          {f.amount}{f.discount}{f.method}
          {f.account ? <div>{f.account}{f.accountHint ? <span className="mt-1 block text-xs text-muted">{f.accountHint}</span> : null}</div> : null}
          {f.chequeNo}{f.chequeDate}{f.withheld ? <div className="sm:col-span-2">{f.withheld}</div> : null}
        </Card>
      </div>
      {allocations ? <Card className="overflow-x-auto">{allocations}</Card> : null}
      <div className="grid items-start gap-4 lg:grid-cols-5">
        <Card className="space-y-3 lg:col-span-3"><h2 className="text-sm font-semibold">Notes</h2>{description}{notes}{links}</Card>
        <Card className="space-y-2 text-sm lg:col-span-2"><MoneyTotals rows={[{ label: totalLabel, value: total }, ...rows]} /></Card>
      </div>
      </fieldset>
    </div>
  );
}

export function MoneyTotals({ rows }: { rows: Array<{ label: string; value: string }> }) {
  return (
    <div className="space-y-2">
      <h2 className="text-sm font-semibold text-[#111827]">Summary</h2>
      {rows.map((row) => (
        <div key={row.label} className="flex items-center justify-between gap-3">
          <span className="text-[#6B7280]">{row.label}</span>
          <span className="tabular-nums font-medium text-[#111827]">{row.value}</span>
        </div>
      ))}
    </div>
  );
}

const NO_LINES: Array<{ itemId?: string | null }> = [];

/** Balance, overdue, credit limit and the last receipt / payment (the rights and the company switch of Fix 855); without them the plain balance, as before. */
export function MoneyFacts({ partyId, vendor = false, balance }: { partyId: string; vendor?: boolean; balance: number }) {
  const { settings } = useApp();
  const party = useSaleFacts(settings?.sale_customer_row !== false, partyId, NO_LINES, vendor ? "purchase" : "sale", true).party;
  if (!partyId) return <span className="text-xs text-muted">Choose the {vendor ? "vendor" : "customer"}. Balance and open {vendor ? "bills" : "invoices"} show here.</span>;
  if (!party) return <span className="rounded-lg bg-sunken/60 px-2 py-1 text-xs">Balance <b className="font-semibold"><Money value={balance} /></b></span>;
  return <><PartyRow facts={party} vendor={vendor} />{party.last ? <span className="text-xs text-muted">Last {vendor ? "payment" : "receipt"} <Money value={party.last.amount} /> on {formatDate(party.last.date)}</span> : null}</>;
}

/** The ledger balance of the chosen cash or bank account; nothing while none is chosen or without the right to see the accounts. */
export function useAccountBalance(account: string): number | null {
  const tick = useBooksChangedTick();
  const [found, setFound] = useState<{ for: string; balance: number | null }>({ for: "", balance: null });
  useEffect(() => {
    const key = account.trim().toLowerCase();
    if (!key) return;
    let live = true;
    listAccounts({ data: { q: account.trim() } })
      .then((rows) => { if (live) setFound({ for: account, balance: rows.find((a) => a.code.toLowerCase() === key || a.name.toLowerCase() === key)?.balance ?? null }); })
      .catch(() => { if (live) setFound({ for: account, balance: null }); });
    return () => { live = false; };
  }, [account, tick]);
  return found.for === account ? found.balance : null;
}

/** The chosen customer or vendor as one line with "Change"; the search box while nobody is chosen. `fixed` = a saved voucher, its party cannot change. */
export function PartyPick({ chosen = false, name, info, fixed = false, children }: { chosen?: boolean; name: string; info?: string; fixed?: boolean; children?: ReactNode }) {
  const classic = useFormClassic();
  const [picking, setPicking] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => { if (chosen) setPicking(false); }, [chosen, name]);
  useEffect(() => { if (picking) holder.current?.querySelector("input")?.focus(); }, [picking]);
  if (!fixed && (classic || picking || !chosen || !name)) return <div ref={holder}>{children}</div>;
  return (
    <div className="flex min-h-10 items-center gap-2 rounded-md border border-border bg-white px-3 text-sm" data-party-box="">
      <span className="min-w-0 flex-1 truncate" title={[name, info].filter(Boolean).join(" · ")}><b className="font-semibold">{name}</b>{info ? <span className="text-muted"> · {info}</span> : null}</span>
      {fixed ? null : <button type="button" className="shrink-0 text-xs font-medium text-primary hover:underline" onClick={() => setPicking(true)}>Change</button>}
    </div>
  );
}

/** Code, phone and city beside the name. */
export const partyInfo = (code: unknown, hint: string) => [String(code || ""), hint].filter(Boolean).join(" · ");
