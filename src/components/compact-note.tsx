import type { ReactNode } from "react";
import { Card } from "@/components/ui";
import { PartyRow, useSaleFacts } from "@/components/sale-facts";
import { useIsPhone } from "@/components/phone-list";
import { useFormClassic } from "@/lib/form-layout";
import { useApp } from "@/lib/use-app";

/** Fix 858: credit and debit notes use the compact form of the PC (Fix 855); the Classic layout and the phone keep their own form. */
export function useCompactForm(): boolean {
  const classic = useFormClassic(), phone = useIsPhone();
  return !classic && !phone;
}

/** The frame of a compact note: title, number and total on the left of the buttons, everything else under it. */
export function CompactNote({ title, no, total, actions, wide = false, children }: { title: string; no: string; total: string; actions: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <div className={`rounded-xl bg-[#F5F7FA] p-3 sm:p-4${wide ? "" : " mx-auto"}`} data-compact="" data-compact-note="" data-wide={wide ? "" : undefined}>
      <div className="doc-head flex flex-wrap items-center justify-between gap-3 border-b border-border pb-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5"><h1 className="font-display text-xl font-semibold text-[#111827]">{title}</h1><p className="text-sm text-[#6B7280]">{no}</p></div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="mr-2 text-right leading-tight" aria-live="polite" data-form-total=""><div className="text-[11px] text-[#6B7280]">Total</div><div className="text-lg font-bold tabular-nums text-[#111827]">{total}</div></div>
          {actions}
        </div>
      </div>
      {children}
    </div>
  );
}

const NO_LINES: Array<{ itemId?: string | null }> = [];

/** Balance, overdue and credit limit of the chosen customer / vendor: the company switch and the rights of Fix 855. */
export function NotePartyRow({ partyId, vendor = false, children }: { partyId: string; vendor?: boolean; children?: ReactNode }) {
  const { settings, can } = useApp();
  const facts = useSaleFacts(settings?.sale_customer_row !== false, partyId, NO_LINES, vendor ? "purchase" : "sale");
  const sees = settings?.sale_customer_row !== false && can(vendor ? "vendors" : "customers", "view") && can("partyLists", "view");
  const hint = vendor ? (sees ? "Choose the vendor. What you owe and what is overdue show here." : "Choose the vendor.") : sees ? "Choose the customer. Balance and overdue show here." : "Choose the customer.";
  return (
    <div className="mt-2 flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-2" data-customer-row="">
      {facts.party ? <PartyRow facts={facts.party} vendor={vendor} /> : partyId ? null : <span className="text-xs text-muted">{hint}</span>}
      {children}
    </div>
  );
}

export function NoteTotals({ rows, label, total, note }: { rows: Array<[string, string]>; label: string; total: string; note?: string }) {
  return (
    <Card className="p-3 md:px-4 md:py-3" data-totals-card="">
      <dl className="space-y-1.5 text-sm">
        {rows.map(([name, value]) => <div key={name} className="flex justify-between"><dt className="text-[#6B7280]">{name}</dt><dd className="tabular-nums">{value}</dd></div>)}
        <div className="flex justify-between border-t border-border pt-2 text-lg font-bold text-[#111827]"><dt>{label}</dt><dd className="tabular-nums">{total}</dd></div>
      </dl>
      {note ? <p className="mt-2 text-[11px] text-[#6B7280]">{note}</p> : null}
    </Card>
  );
}
