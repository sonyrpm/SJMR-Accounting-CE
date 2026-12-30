import { useMemo, useState, type ReactNode } from "react";
import { Input } from "@/components/ui";
import { compareList, type SortKind } from "@/lib/list-order";
import { MoreRows, useDrawRows, useListSort } from "@/components/data-list";
import { ColumnPicker, useListColumns } from "@/components/column-layout";
import { ListColumnGrip } from "@/components/list-column-resize";
import { clampPt, hiddenMatchTerms, isActionColumn, ptToPx, rowMatchesQuery } from "@/lib/list-columns";
import { foundNote, type FoundField } from "@/lib/list-search";
import { PhoneCards, PhoneFilterBar, useIsPhone, type PhoneSpec } from "@/components/phone-list";
import { PARTY_FILTERS, creditTotal, matchesPartyFilter, nameInitial, owingTotal, partyChip, partyCounts, type PartyFilter } from "@/lib/phone-list";
import { formatCurrency } from "@/lib/utils";

/**
 * Fix 289: the phone view of a customer / vendor list: one card per party (name, balance, code and phone or city, a chip saying who owes),
 * grouped by the first letter of the name, with filter chips (All, With balance, Credit, Settled) and totals. Below 640 px only.
 */
export type SimplePhone<T> = {
  name: (row: T) => string;
  line: (row: T) => string;
  amount: (row: T) => ReactNode;
  chip: (row: T) => { text: string; tone: "ok" | "wait" | "bad" | "none" } | null;
  noun: { one: string; many: string };
  /** When set, the phone uses this order instead of A to Z. */
  order?: (a: T, b: T) => number;
  /** When set, the phone groups with this instead of the first letter. */
  group?: (row: T) => { key: string; label: string };
};
export type PartyPhone<T> = {
  name: (row: T) => string;
  balance: (row: T) => number;
  /** The small second line: for example the code and the phone. */
  line: (row: T) => string;
  /** Chip words for a balance above zero / below zero: "OWES YOU" / "CREDIT" for a customer, "YOU OWE" / "ADVANCE" for a vendor. */
  owes: string;
  credit: string;
  /** Total tile label for the balances above zero: "To collect" / "To pay". */
  owingLabel: string;
  noun: { one: string; many: string };
  amount: (row: T) => ReactNode;
  /** When set, the phone uses this order instead of A to Z. */
  order?: (a: T, b: T) => number;
};

export type MasterCol<T> = {
  key: string;
  label: string;
  align?: "right" | "left";
  kind?: SortKind;
  width?: string;
  pt?: number;
  minPt?: number;
  maxPt?: number;
  /** Fix 859: see ColLayout. */
  oldPt?: number;
  flex?: boolean;
  lock?: boolean;
  hidden?: boolean;
  plain?: (row: T) => string;
  sort?: (row: T) => string | number;
  render: (row: T) => ReactNode;
};

export function MasterList<T extends { id: string }>({
  rows,
  columns,
  searchOf,
  fieldsOf,
  placeholder,
  listId,
  selection,
  phone,
  phoneSimple,
  defaultSort,
}: {
  rows: T[];
  columns: MasterCol<T>[];
  /** Fix 289: the phone cards. Without it the list is as before. */
  phone?: PartyPhone<T>;
  /** Fix 290: simple phone cards (items): name, a small line, an amount and a chip, grouped by letter, no filters. */
  phoneSimple?: SimplePhone<T>;
  /** Used when the user has not clicked a column. */
  defaultSort?: (a: T, b: T) => number;
  searchOf: (row: T) => string;
  /** Fix 941: the named fields of a row, so the list can say where a searched word was found (City: Dubai). */
  fieldsOf?: (row: T) => FoundField[];
  placeholder: string;
  listId: string;
  /** Fix 276: tick boxes for a bulk edit. The header box ticks or clears every row that matches the search. */
  selection?: { selected: Set<string>; onChange: (next: Set<string>) => void; noun?: string };
}) {
  const [q, setQ] = useState("");
  const { sortKey, sortDir: dir, onSort } = useListSort(listId);
  const layout = useListColumns(listId, columns, true);
  const shown = columns.filter((col) => layout.isVisible(col.key, col.lock));
  const noteKey = (shown.find((col) => col.key === "name" || col.flex) || shown[0])?.key; // Fix 941: the widest column has room for the note
  const view = useMemo(() => {
    let list = rows.filter((row) => rowMatchesQuery(searchOf(row), q));
    if (!sortKey && defaultSort) {
      list = [...list].sort((a, b) => defaultSort(a, b) || a.id.localeCompare(b.id));
    } else {
      const sortCol = shown.find((col) => col.key === sortKey && col.sort) || shown.find((col) => col.sort);
      if (sortCol?.sort) {
        const read = sortCol.sort;
        const kind = sortCol.kind || (sortCol.align === "right" ? "number" : "text");
        list = [...list].sort((a, b) => compareList(read(a), read(b), kind, dir) || a.id.localeCompare(b.id));
      }
    }
    return list;
  }, [rows, q, sortKey, dir, shown, searchOf, defaultSort]);

  const { drawn, moreRows, showMore, setSentinel } = useDrawRows(view, q); // Fix 710

  const [partyFilter, setPartyFilter] = useState<PartyFilter>("all");
  const onPhone = useIsPhone();
  const phoneRows = useMemo(() => {
    if (!phone || !onPhone) return [] as T[];
    return view
      .filter((row) => matchesPartyFilter(phone.balance(row), partyFilter))
      .sort((a, b) => phone.order
        ? (phone.order(a, b) || a.id.localeCompare(b.id))
        : (phone.name(a).localeCompare(phone.name(b), undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id)));
  }, [view, phone, partyFilter, onPhone]);
  const phoneActions = columns.find((col) => col.key === "act" || col.key === "actions")?.render;
  const phoneNote = q.trim() && fieldsOf ? (row: T) => foundNote(q, [phone?.name(row), phone?.line(row), phoneSimple?.name(row), phoneSimple?.line(row)].filter(Boolean).join(" "), fieldsOf(row)) : undefined;
  const phoneBalances = phone ? view.map((row) => phone.balance(row)) : [];
  const phoneSpec: PhoneSpec<T> | null = phone
    ? {
        group: phone.order
          ? () => ({ key: "balance", label: "" })
          : (row) => {
              const letter = nameInitial(phone.name(row));
              return { key: letter, label: letter };
            },
        noun: phone.noun,
        title: (row) => <span className="font-semibold">{phone.name(row)}</span>,
        amount: phone.amount,
        party: phone.line,
        chip: (row) => partyChip(phone.balance(row), phone.owes, phone.credit),
        edge: (row) => partyChip(phone.balance(row), phone.owes, phone.credit)?.tone || "none",
        actions: phoneActions,
      }
    : null;

  const simpleRows = useMemo(() => {
    if (!phoneSimple || !onPhone) return [] as T[];
    if (phoneSimple.order) {
      const list = rows.filter((row) => rowMatchesQuery(searchOf(row), q));
      return [...list].sort((a, b) => phoneSimple.order!(a, b) || a.id.localeCompare(b.id));
    }
    return [...view].sort((a, b) => phoneSimple.name(a).localeCompare(phoneSimple.name(b), undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id));
  }, [view, phoneSimple, rows, q, searchOf, onPhone]);
  const simpleSpec: PhoneSpec<T> | null = phoneSimple
    ? {
        group: (row) => phoneSimple.group ? phoneSimple.group(row) : { key: nameInitial(phoneSimple.name(row)), label: nameInitial(phoneSimple.name(row)) },
        noun: phoneSimple.noun,
        title: (row) => <span className="font-semibold">{phoneSimple.name(row)}</span>,
        amount: phoneSimple.amount,
        party: phoneSimple.line,
        chip: phoneSimple.chip,
        actions: phoneActions,
      }
    : null;

  const pick = selection?.selected;
  const viewIds = view.map((r) => r.id);
  const ticked = pick ? viewIds.filter((id) => pick.has(id)).length : 0;
  const allTicked = viewIds.length > 0 && ticked === viewIds.length;
  const toggleAll = () => {
    if (!selection) return;
    const next = new Set(selection.selected);
    if (allTicked) for (const id of viewIds) next.delete(id);
    else for (const id of viewIds) next.add(id);
    selection.onChange(next);
  };
  const toggleOne = (id: string) => {
    if (!selection) return;
    const next = new Set(selection.selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selection.onChange(next);
  };

  return (
    <div className="space-y-3">
      <div className="sjmr-list-bar">
        <Input className="sjmr-list-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} />
        {q && <button type="button" className="text-sm text-primary" onClick={() => setQ("")}>Clear search</button>}
        {selection && <span className="text-sm" role="status">{selection.selected.size} selected across the list</span>}
        <span className={`sjmr-list-columns ${phone || phoneSimple ? "sjmr-has-phone" : ""}`}><ColumnPicker columns={columns} layout={layout} /></span>
      </div>
      {phone && phoneSpec ? (
        <>
          <PhoneFilterBar
            filter={partyFilter}
            onFilter={setPartyFilter}
            chips={PARTY_FILTERS.map((item) => ({ key: item.key, label: item.label, count: partyCounts(phoneBalances)[item.key] }))}
            tiles={[
              { label: phone.owingLabel, value: formatCurrency(owingTotal(phoneBalances)) },
              { label: "Credit balances", value: formatCurrency(creditTotal(phoneBalances)) },
            ]}
          />
          <div className="sjmr-phone-only">
            <PhoneCards rows={phoneRows} spec={phoneSpec} found={phoneNote} today="" empty={rows.length ? "No matching rows." : "No records yet."} />
          </div>
        </>
      ) : null}
      {phoneSimple && simpleSpec ? (
        <div className="sjmr-phone-only">
          <PhoneCards rows={simpleRows} spec={simpleSpec} found={phoneNote} today="" empty={rows.length ? "No matching rows." : "No records yet."} />
        </div>
      ) : null}
      <div className={`sjmr-list sjmr-cols rounded-xl border border-border bg-surface ${phone || phoneSimple ? "sjmr-has-phone" : ""}`} style={{ ["--sjmr-cols-min" as string]: `${layout.minTablePx + (selection ? 44 : 0)}px` }}>
        <table className="w-full text-sm" data-manual-columns={layout.manual ? "" : undefined}>
          <colgroup>
            {selection ? <col style={{ width: 44 }} /> : null}
            {shown.map((c) => (
              <col key={c.key} style={c.flex && !layout.manual ? { minWidth: layout.widthPx(c.key) } : { width: layout.widthPx(c.key) }} />
            ))}
          </colgroup>
          <thead className="text-left text-muted">
            <tr>
              {selection ? (
                <th className="w-11">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-[var(--color-primary)]"
                    aria-label={allTicked ? "Clear every row in this list" : "Select every row in this list"}
                    checked={allTicked}
                    ref={(el) => { if (el) el.indeterminate = ticked > 0 && !allTicked; }}
                    onChange={toggleAll}
                  />
                </th>
              ) : null}
              {shown.map((c) => {
                const active = Boolean(c.sort) && sortKey === c.key;
                return (
                  <th
                    key={c.key}
                    className={`${c.align === "right" ? "text-right" : ""} ${isActionColumn(c.key) ? "is-actions" : ""}`}
                    aria-sort={c.sort ? (active ? (dir === "asc" ? "ascending" : "descending") : "none") : undefined}
                  >
                    {c.sort ? (
                      <button type="button" className="sjmr-sort" aria-pressed={active} onClick={() => onSort(c.key)}>
                        {c.label}
                        {active ? (dir === "asc" ? " ↑" : " ↓") : ""}
                      </button>
                    ) : isActionColumn(c.key) ? (
                      <span className="sr-only">{c.label || "Actions"}</span>
                    ) : (
                      c.label
                    )}
                    <ListColumnGrip
                      label={c.label}
                      min={ptToPx(clampPt(c, 0))}
                      max={ptToPx(clampPt(c, 10000))}
                      onResize={(width, original) => layout.resize(c.key, width, shown.map((col) => col.key), selection ? original.slice(1) : original)}
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {drawn.map((row, index) => {
              const visibleText = shown.map((col) => col.plain?.(row) || "").join(" ");
              const where = q.trim() && fieldsOf ? foundNote(q, visibleText, fieldsOf(row)) : "";
              const hidden = where ? [] : hiddenMatchTerms(q, searchOf(row), visibleText);
              return (
                <tr key={row.id} className={`border-t border-border hover:bg-sunken/60 ${pick?.has(row.id) ? "bg-primary/5" : ""}`}>
                  {selection ? (
                    <td data-label="Select" className="w-11">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-[var(--color-primary)]"
                        aria-label={`Select ${row.id}`}
                        checked={pick?.has(row.id) === true}
                        onChange={() => toggleOne(row.id)}
                      />
                    </td>
                  ) : null}
                  {shown.map((c) => (
                    <td
                      key={c.key}
                      data-label={c.label || "Actions"}
                      title={c.plain?.(row) || undefined}
                      className={`${c.align === "right" ? "is-money text-right" : ""} ${c.key === "act" || c.key === "actions" ? "is-actions" : ""} ${c.key === "name" || c.flex ? "is-name" : ""}`}
                    >
                      {isActionColumn(c.key) ? <div className="sjmr-list-act"><div ref={index === 0 ? layout.actionRef : undefined}>{c.render(row)}</div></div> : c.render(row)}
                      {c.key === noteKey && where ? <span className="mt-0.5 block text-[11px] text-muted" data-found="">{where}</span> : null}
                      {c.key === shown[0]?.key && hidden.length ? (
                        <span className="mt-0.5 block text-[11px] text-muted">Matched in a hidden column</span>
                      ) : null}
                    </td>
                  ))}
                </tr>
              );
            })}
            {!view.length ? (
              <tr>
                <td className="px-3 py-6 text-muted" colSpan={(shown.length || 1) + (selection ? 1 : 0)}>{rows.length ? "No matching rows." : "No records yet."}</td>
              </tr>
            ) : null}
            <MoreRows moreRows={moreRows} colSpan={(shown.length || 1) + (selection ? 1 : 0)} showMore={showMore} setSentinel={setSentinel} />
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted">{view.length} of {rows.length}</p>
    </div>
  );
}
