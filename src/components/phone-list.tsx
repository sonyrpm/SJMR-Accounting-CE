import { Fragment, useEffect, useState, type ReactNode } from "react";
import { DOC_FILTERS, groupByDay, groupByKey, type DocFilter, type GroupKey, type PhoneTone } from "@/lib/phone-list";

/**
 * Fix 285: the phone view of a document list: one compact card per document (number, amount, party, status chip), grouped by day,
 * with filter chips and a total above. Shown below 640 px only (CSS `.sjmr-phone-only`); the table stays for desktop and tablet.
 * Tapping a card (anywhere but the number) opens the same actions as the row's three-dot menu, as a bottom sheet.
 */
export type PhoneSpec<T> = {
  /** The document number, usually a link that opens the document. */
  title: (row: T) => ReactNode;
  /** The amount, right aligned at the top of the card. */
  amount: (row: T) => ReactNode;
  /** The customer or vendor. */
  party: (row: T) => string;
  /** yyyy-mm-dd, for the day groups (not needed when `group` is given). */
  date?: (row: T) => string;
  /** Fix 289: another grouping, for example the first letter of a name (customers and vendors). */
  group?: (row: T) => GroupKey;
  /** What the rows are called in the group header: default document / documents. */
  noun?: { one: string; many: string };
  chip?: (row: T) => { text: string; tone: PhoneTone } | null;
  /** Right of the party, beside the chip: for example "Due 1,575.00". */
  due?: (row: T) => ReactNode;
  /** A small grey line: the payment method, a note. */
  note?: (row: T) => string;
  /** Colour of the left edge. Defaults to the chip's tone. */
  edge?: (row: T) => PhoneTone;
  /** The row's actions (the same node as the table's Actions column). */
  actions?: (row: T) => ReactNode;
};

const EDGE: Record<PhoneTone, string> = { ok: "ph-edge-ok", wait: "ph-edge-wait", bad: "ph-edge-bad", none: "ph-edge-none" };

function openActions(event: React.MouseEvent<HTMLElement>) {
  const target = event.target as HTMLElement | null;
  if (!target || target.closest("a, button, input, [data-row-menu]")) return;
  const trigger = event.currentTarget.querySelector<HTMLButtonElement>("[data-row-menu-trigger]");
  trigger?.click();
}

export function PhoneCards<T extends { id: string }>({ rows, spec, today, empty, found }: { rows: T[]; spec: PhoneSpec<T>; today: string; empty: string; /** Fix 941: where a searched word was found, when the card does not show it. */ found?: (row: T) => string }) {
  // Fix 955: the cards are only for a phone. On a PC they were drawn too, hidden, for every row: 1,200 customers = 1,200 cards nobody saw.
  if (!useIsPhone()) return null;
  if (!rows.length) return <p className="ph-empty">{empty}</p>;
  const groups = spec.group ? groupByKey(rows, spec.group) : groupByDay(rows, spec.date || (() => ""), today);
  const noun = spec.noun || { one: "document", many: "documents" };
  return (
    <div className="ph-list" data-phone-list="">
      {groups.map((group) => (
        <Fragment key={`${group.key}-${group.rows[0]?.id}`}>
          {group.label ? (
            <div className="ph-day">
              <span>{group.label}</span>
              <span>{group.rows.length} {group.rows.length === 1 ? noun.one : noun.many}</span>
            </div>
          ) : null}
          {group.rows.map((row) => {
            const chip = spec.chip?.(row) || null;
            const tone = spec.edge?.(row) || chip?.tone || "none";
            const note = spec.note?.(row);
            const where = found?.(row);
            return (
              <div key={row.id} className={`ph-card ${EDGE[tone]}`} data-phone-card="" onClick={openActions}>
                <div className="ph-title">{spec.title(row)}</div>
                <div className="ph-amount">{spec.amount(row)}</div>
                <div className="ph-party">{spec.party(row)}</div>
                <div className="ph-side">
                  {chip ? <span className={`ph-chip ph-chip-${chip.tone}`}>{chip.text}</span> : null}
                  {spec.due ? <span className="ph-due">{spec.due(row)}</span> : null}
                </div>
                {note ? <div className="ph-note">{note}</div> : null}
                {where ? <div className="ph-note" data-found="">{where}</div> : null}
                {spec.actions ? <div className="ph-actions">{spec.actions(row)}</div> : null}
              </div>
            );
          })}
        </Fragment>
      ))}
    </div>
  );
}

/** The filter chips (with counts) and the two total tiles above the cards. */
export function PhoneFilterBar({
  filter,
  onFilter,
  counts,
  tiles,
  chips,
}: {
  filter: string;
  onFilter: (next: never) => void;
  counts?: Record<DocFilter, number>;
  /** Fix 289: other chips than All / Unpaid / Overdue / Paid. */
  chips?: Array<{ key: string; label: string; count: number }>;
  tiles: Array<{ label: string; value: ReactNode; warn?: boolean }>;
}) {
  return (
    <div className="ph-filter sjmr-phone-only" data-phone-filter="">
      <div className="ph-chips" role="tablist" aria-label="Filter">
        {(chips || DOC_FILTERS.map((item) => ({ key: item.key, label: item.label, count: counts ? counts[item.key] : 0 }))).map((item) => (
          <button key={item.key} type="button" role="tab" aria-selected={filter === item.key} className={`ph-fchip ${filter === item.key ? "on" : ""}`} onClick={() => onFilter(item.key as never)}>
            {item.label}
            <small>{item.count}</small>
          </button>
        ))}
      </div>
      <div className="ph-tiles">
        {tiles.map((tile) => (
          <div key={tile.label} className={`ph-tile ${tile.warn ? "warn" : ""}`}>
            <span>{tile.label}</span>
            <b>{tile.value}</b>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Fix 290: true on a phone-sized window (below 640 px). Follows a resize or a turn of the phone. False where the browser cannot say. */
export function useIsPhone(): boolean {
  const query = "(max-width: 640px)";
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    const on = () => setPhone(media.matches);
    on();
    media.addEventListener("change", on);
    return () => media.removeEventListener("change", on);
  }, []);
  return phone;
}
