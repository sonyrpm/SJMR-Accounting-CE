import type { ReactNode } from "react";
import { Money } from "@/components/money";
import { statusTone } from "@/components/ui";
import { DOC_FILTERS, daysOld, isOverdueDoc, type DocFields, type DocFilter } from "@/lib/phone-list";
import { statusLabel } from "@/lib/list-show";

/**
 * Fix 859: the parts of the list screens on a PC. The phone keeps its own cards and chips (`phone-list.tsx`), so the filter here is
 * hidden below 640 px.
 */

/** All / Unpaid / Overdue / Paid beside the search box. `counts` is left out when the list is full, because it would count only the rows shown. */
export function ListFilter({ filter, onFilter, counts, noun }: { filter: DocFilter; onFilter: (next: DocFilter) => void; counts?: Record<DocFilter, number>; noun: string }) {
  return (
    <div className="sjmr-list-filter sjmr-has-phone" role="group" aria-label={`Show ${noun}`}>
      {DOC_FILTERS.map((item) => (
        <button
          key={item.key}
          type="button"
          aria-pressed={filter === item.key}
          data-late={item.key === "overdue" && counts && counts.overdue > 0 ? "" : undefined}
          onClick={() => onFilter(item.key)}
        >
          {item.label}
          {counts ? <small>{counts[item.key]}</small> : null}
        </button>
      ))}
    </div>
  );
}

/** A document's status: a badge only for what still needs something, quiet text with a dot when it is done, and the age in red when it is overdue. */
export function ListStatus({ status, late, today, children }: { status: string; late?: DocFields; today?: string; children?: ReactNode }) {
  const tone = statusTone(status.trim().replace(/\s+/g, "_"));
  const days = late && today && isOverdueDoc(late, today) ? daysOld(late.date, today) : 0;
  return (
    <span className="sjmr-list-status">
      <span data-tone={tone}>{statusLabel(status)}</span>
      {days ? <span className="sjmr-list-late" title={`Unpaid for ${days} days`}>{days} days</span> : null}
      {children}
    </span>
  );
}

/** What is still to be paid: bold when there is something, a dash when there is nothing. */
export function BalanceDue({ value }: { value: number }) {
  if (Math.abs(Number(value) || 0) <= 0.005) return <span className="text-muted" aria-label="Nothing due">–</span>;
  return <span className="font-semibold"><Money value={value} /></span>;
}
