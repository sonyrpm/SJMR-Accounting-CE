import { flushSync } from "react-dom";
import { startTransition, useEffect, useState, type ReactNode } from "react";
import { ColumnPicker, useListColumns } from "@/components/column-layout";
import { ListColumnGrip } from "@/components/list-column-resize";
import { clampPt, hiddenMatchTerms, ptToPx } from "@/lib/list-columns";
import { foundNote, type FoundField } from "@/lib/list-search";
import { PhoneCards, type PhoneSpec } from "@/components/phone-list";
import { Money } from "@/components/money";
import { listTotal } from "@/lib/list-show";
import { isActionColumn } from "@/lib/list-columns";
import { localTodayISO } from "@/lib/utils";

export type ListSortDir = "asc" | "desc";

export type DataCol<T> = {
  key: string;
  label: string;
  align?: "left" | "right";
  width?: string;
  pt?: number;
  minPt?: number;
  maxPt?: number;
  /** Fix 859: see ColLayout. */
  oldPt?: number;
  flex?: boolean;
  lock?: boolean;
  hidden?: boolean;
  migrateFrom?: string;
  plain?: (row: T) => string;
  /** One button, or several (for example Invoice and Date in the same column). */
  sorts?: Array<{ key: string; label: string }>;
  title?: (row: T) => string;
  /** Fix 859: the amount this row adds to the total line under the list; null when it does not count (cancelled). */
  total?: (row: T) => number | null;
  render: (row: T) => ReactNode;
};

export function useListSort(id: string) {
  const storageKey = `sjmr-list-sort:${id}`;
  const [sort, setSort] = useState<{ key: string; dir: ListSortDir }>(() => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (!raw) return { key: "", dir: "desc" };
      const parsed = JSON.parse(raw) as { key?: string; dir?: string };
      if (parsed && typeof parsed.key === "string" && (parsed.dir === "asc" || parsed.dir === "desc")) {
        return { key: parsed.key, dir: parsed.dir };
      }
    } catch {
      /* private mode */
    }
    return { key: "", dir: "desc" };
  });
  const onSort = (key: string) => {
    setSort((cur) => {
      const next: { key: string; dir: ListSortDir } =
        cur.key === key ? { key, dir: cur.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" };
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };
  const clear = () => {
    setSort({ key: "", dir: "desc" });
    try {
      sessionStorage.removeItem(storageKey);
    } catch {
      /* ignore */
    }
  };
  return { sortKey: sort.key, sortDir: sort.dir, onSort, clear };
}

export function SortTh({
  label,
  col,
  sortKey,
  sortDir,
  onSort,
  align,
}: {
  label: string;
  col: string;
  sortKey: string;
  sortDir: ListSortDir;
  onSort: (key: string) => void;
  align?: "left" | "right";
}) {
  const active = sortKey === col;
  return (
    <th className={align === "right" ? "text-right" : ""} aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" className="sjmr-sort" aria-pressed={active} onClick={() => onSort(col)}>
        {label}
        {active ? (sortDir === "asc" ? " ↑" : " ↓") : ""}
      </button>
    </th>
  );
}

/** Fix 710: table rows drawn at a time in DataList and MasterList. */
export const DRAW_STEP = 300;
/** Fix 955: a list opens with these rows (more than a screen); the others up to DRAW_STEP follow by themselves right after. */
export const FIRST_DRAW = 60;
/** Fix 925: a list that appears while the print picture is taken (inside another list) draws all its rows too. */
let printingNow = false;

/**
 * Fix 710: draw the first rows now and the rest as the list is scrolled, by a button, or all at once before printing. Search,
 * sort, counts, totals and selection still use every row; only the table rows that are drawn change (10,000 customers drew
 * 10,000 table rows on open). A new search (resetKey) starts again from the top.
 */
export function useDrawRows<T>(rows: T[], resetKey: unknown, step = DRAW_STEP) {
  const [drawLimit, setDrawLimit] = useState(Math.min(FIRST_DRAW, step));
  const [printing, setPrinting] = useState(() => printingNow);
  useEffect(() => setDrawLimit((cur) => Math.min(cur, step)), [resetKey, step]);
  const filling = drawLimit < step && rows.length > drawLimit;
  useEffect(() => {
    if (!filling) return;
    // Work that a click interrupts: leaving the list at once never waits for its other rows.
    const fill = () => startTransition(() => setDrawLimit((cur) => Math.max(cur, step)));
    if (typeof window.requestIdleCallback !== "function") {
      const timer = window.setTimeout(fill, 100);
      return () => window.clearTimeout(timer);
    }
    const idle = window.requestIdleCallback(fill, { timeout: 1000 });
    return () => window.cancelIdleCallback(idle);
  }, [filling, step]);
  useEffect(() => {
    if (typeof window === "undefined") return;
    // The browser can take the print snapshot as soon as beforeprint returns.
    const all = () => { printingNow = true; flushSync(() => setPrinting(true)); };
    const done = () => { printingNow = false; setPrinting(false); };
    window.addEventListener("beforeprint", all);
    window.addEventListener("afterprint", done);
    return () => {
      window.removeEventListener("beforeprint", all);
      window.removeEventListener("afterprint", done);
    };
  }, []);
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setDrawLimit((cur) => cur + step);
    }, { rootMargin: "800px" });
    seen.observe(sentinel);
    return () => seen.disconnect();
  }, [sentinel, step]);
  const drawn = !printing && rows.length > drawLimit ? rows.slice(0, drawLimit) : rows;
  return { drawn, moreRows: rows.length - drawn.length, showMore: () => setDrawLimit((cur) => cur + step), setSentinel };
}

/** Fix 710: the last table row while rows are still to be drawn; scrolling to it (or its button) draws the next ones. */
export function MoreRows({ moreRows, colSpan, showMore, setSentinel }: { moreRows: number; colSpan: number; showMore: () => void; setSentinel: (el: HTMLElement | null) => void }) {
  if (moreRows <= 0) return null;
  return (
    <tr ref={setSentinel} data-more-rows={moreRows}>
      <td className="is-span text-muted" colSpan={colSpan} data-label="">
        <button type="button" className="text-primary" onClick={showMore}>
          Show {Math.min(DRAW_STEP, moreRows)} more of {moreRows} (scrolling down also shows more)
        </button>
      </td>
    </tr>
  );
}

/**
 * Fix 925: the rows of a long report, inside its <tbody>. 16,000 stock movements drew 215,000 page parts and took the window to 730 MB.
 * Totals, Print, PDF and Excel use the report's own data, never the drawn rows; the browser's print command draws every row first.
 */
export function LongRows<T>({ rows, colSpan, children }: { rows: T[]; colSpan: number; children: (row: T, index: number) => ReactNode }) {
  const { drawn, moreRows, showMore, setSentinel } = useDrawRows(rows, rows.length);
  return (
    <>
      {drawn.map((row, index) => children(row, index))}
      <MoreRows moreRows={moreRows} colSpan={colSpan} showMore={showMore} setSentinel={setSentinel} />
    </>
  );
}

/** Fix 925: the same for blocks below each other, such as one table for every customer. */
export function LongBlocks<T>({ rows, noun, step = 30, children }: { rows: T[]; noun: string; step?: number; children: (row: T, index: number) => ReactNode }) {
  const { drawn, moreRows, showMore, setSentinel } = useDrawRows(rows, rows.length, step);
  return (
    <>
      {drawn.map((row, index) => children(row, index))}
      {moreRows > 0 ? (
        <div ref={setSentinel} data-more-rows={moreRows} className="py-2 text-sm">
          <button type="button" className="text-primary" onClick={showMore}>Show {Math.min(step, moreRows)} more of {moreRows} {noun} (scrolling down also shows more)</button>
        </div>
      ) : null}
    </>
  );
}

export function DataList<T extends { id: string }>({
  rows,
  columns,
  sortKey,
  sortDir,
  onSort,
  empty = "No rows.",
  limitNote,
  listId = "",
  query = "",
  searchOf,
  phone,
  bar,
  below,
  noun,
}: {
  rows: T[];
  columns: DataCol<T>[];
  sortKey: string;
  sortDir: ListSortDir;
  onSort: (key: string) => void;
  empty?: string;
  limitNote?: string;
  listId?: string;
  query?: string;
  searchOf?: (row: T) => string;
  /** Fix 285: the phone view (below 640 px): compact cards instead of the table. Without it the list is as before. */
  phone?: PhoneSpec<T>;
  /** Fix 859: the search box and filter buttons; they share one line with the Columns button. */
  bar?: ReactNode;
  /** Fix 859: what stands between that line and the list: the phone's filter chips, messages. */
  below?: ReactNode;
  /** Fix 859: what the rows are called in the total line, and the word for the rows that are not counted (default: cancelled). */
  noun?: { one: string; many: string; skipped?: string };
}) {
  const layout = useListColumns(listId || "list", columns, Boolean(listId));
  const shown = columns.filter((col) => !listId || layout.isVisible(col.key, col.lock));
  const allowed = new Set(shown.flatMap((col) => col.sorts?.map((item) => item.key) || []));
  const sortHidden = Boolean(sortKey) && allowed.size > 0 && !allowed.has(sortKey);
  useEffect(() => {
    if (!sortHidden) return;
    const fallback = shown.find((col) => col.sorts?.[0])?.sorts?.[0].key;
    if (fallback) onSort(fallback);
  }, [sortHidden, onSort, shown]);
  const shownKeys = shown.map((col) => col.key);
  const { drawn, moreRows, showMore, setSentinel } = useDrawRows(rows, query);
  // Fix 859: the total line covers the rows of this list, drawn or not.
  const totals = new Map(shown.filter((col) => col.total).map((col) => [col.key, listTotal(rows, col.total!)]));
  const noteKey = (shown.find((col) => col.key === "name" || col.flex) || shown[0])?.key; // Fix 941: the widest column has room for the note
  const firstTotal = shown.findIndex((col) => totals.has(col.key));
  const skipped = Math.max(0, ...[...totals.values()].map((item) => item.skipped));
  const words = { skipped: "cancelled", ...(noun || { one: "row", many: "rows" }) };
  // Fix 941: the server names the fields a searched word was found in, for example City: Dubai
  const foundOf = (row: T) => (row as { found?: FoundField[] }).found;
  const phoneNote = phone && query.trim() ? (row: T) => foundNote(query, columns.map((col) => col.plain?.(row) || "").join(" "), foundOf(row)) : undefined;
  return (
    <div className="space-y-3">
      {bar || listId ? (
        <div className={`sjmr-list-bar ${bar ? "" : "sjmr-has-phone"}`}>
          {bar}
          {listId ? <span className={`sjmr-list-columns ${phone ? "sjmr-has-phone" : ""}`}><ColumnPicker columns={columns} layout={layout} /></span> : null}
        </div>
      ) : null}
      {below}
      {phone ? (
        <div className="sjmr-phone-only">
          <PhoneCards rows={rows} spec={{ ...phone, actions: phone.actions || columns.find((col) => col.key === "actions")?.render }} today={localTodayISO()} empty={empty} found={phoneNote} />
        </div>
      ) : null}
      <div
        className={`sjmr-list rounded-xl border border-border bg-surface ${listId ? "sjmr-cols" : ""} ${phone ? "sjmr-has-phone" : ""}`}
        style={listId ? { ["--sjmr-cols-min" as string]: `${layout.minTablePx}px` } : undefined}
      >
        <table className="w-full text-sm" data-manual-columns={layout.manual ? "" : undefined}>
          <colgroup>
            {shown.map((col) => (
              <col
                key={col.key}
                style={listId ? (col.flex && !layout.manual ? { minWidth: layout.widthPx(col.key) } : { width: layout.widthPx(col.key) }) : col.width ? { width: col.width } : undefined}
              />
            ))}
          </colgroup>
          <thead className={`text-left text-muted ${listId ? "" : "text-xs uppercase"}`}>
            <tr>
              {shown.map((col) => {
                const active = col.sorts?.some((item) => item.key === sortKey);
                const aria = !col.sorts?.length ? undefined : active ? (sortDir === "asc" ? "ascending" : "descending") : "none";
                return (
                  <th key={col.key} className={`${col.align === "right" ? "text-right" : ""} ${isActionColumn(col.key) ? "is-actions" : ""}`} aria-sort={aria}>
                    {col.sorts?.length ? (
                      <span className={`inline-flex flex-wrap items-center gap-1 ${col.align === "right" ? "justify-end" : ""}`}>
                        {col.sorts.map((item) => (
                          <button
                            key={item.key}
                            type="button"
                            className="sjmr-sort"
                            aria-pressed={sortKey === item.key}
                            onClick={() => onSort(item.key)}
                          >
                            {item.label}
                            {sortKey === item.key ? (sortDir === "asc" ? " ↑" : " ↓") : ""}
                          </button>
                        ))}
                      </span>
                    ) : listId && isActionColumn(col.key) ? (
                      <span className="sr-only">{col.label || "Actions"}</span>
                    ) : (
                      col.label
                    )}
                    {listId && (
                      <ListColumnGrip
                        label={col.label}
                        min={ptToPx(clampPt(col, 0))}
                        max={ptToPx(clampPt(col, 10000))}
                        onResize={(width, original) => layout.resize(col.key, width, shownKeys, original)}
                      />
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {drawn.map((row, index) => {
              const visibleText = shown.map((col) => col.plain?.(row) || col.title?.(row) || "").join(" ");
              const where = query.trim() ? foundNote(query, visibleText, foundOf(row)) : "";
              const hidden = searchOf && !where ? hiddenMatchTerms(query, searchOf(row), visibleText) : [];
              return (
                <tr key={row.id} className="border-t border-border hover:bg-sunken/60">
                  {shown.map((col) => (
                    <td
                      key={col.key}
                      data-label={col.label}
                      title={col.title?.(row) || col.plain?.(row)}
                      className={`${col.align === "right" ? "is-money text-right" : ""} ${col.key === "actions" ? "is-actions" : ""} ${col.key === "name" || col.key === "party" || col.flex ? "is-name" : ""}`}
                    >
                      {isActionColumn(col.key) ? <div className="sjmr-list-act"><div ref={index === 0 ? layout.actionRef : undefined}>{col.render(row)}</div></div> : col.render(row)}
                      {col.key === noteKey && where ? <span className="mt-0.5 block text-[11px] text-muted" data-found="">{where}</span> : null}
                      {col.key === shown[0]?.key && hidden.length ? (
                        <span className="mt-0.5 block text-[11px] text-muted">Matched in a hidden column</span>
                      ) : null}
                    </td>
                  ))}
                </tr>
              );
            })}
            {!rows.length ? (
              <tr>
                <td className="is-span text-muted" colSpan={shown.length || 1} data-label="">{empty}</td>
              </tr>
            ) : null}
            <MoreRows moreRows={moreRows} colSpan={shown.length || 1} showMore={showMore} setSentinel={setSentinel} />
          </tbody>
          {firstTotal > 0 && rows.length ? (
            <tfoot>
              <tr>
                <td colSpan={firstTotal}>
                  {rows.length} {rows.length === 1 ? words.one : words.many} in this list{skipped ? ` · ${skipped} ${words.skipped}, not counted` : ""}
                </td>
                {shown.slice(firstTotal).map((col) => {
                  const total = totals.get(col.key);
                  return (
                    <td key={col.key} className={`${col.align === "right" ? "is-money text-right" : ""} ${isActionColumn(col.key) ? "is-actions" : ""}`}>
                      {total ? <span className="sjmr-list-total"><Money value={total.sum} /></span> : null}
                    </td>
                  );
                })}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      {limitNote ? <p className="text-xs text-muted">{limitNote}</p> : null}
    </div>
  );
}
