// Fix 440: Invoice Design > Item table (UAE layouts): own column order (drag or arrows) and one extra column. Each has its own
// switch, both off by default; off = the table prints as before.
import { useState } from "react";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { Card, Input, Select } from "@/components/ui";
import { headerLabel } from "@/lib/invoice-header";
import {
  ALL_TABLE_COLS,
  EXTRA_COL_SOURCES,
  invoiceTableCols,
  TEXT_COLS,
  type ExtraColSource,
  type InvoiceLayout,
  type InvoicePrintOpts,
  type InvoiceTableCol,
} from "@/lib/invoice-theme";

/** Moves `col` one place up / down inside its own group (text columns or figures). */
export function moveColumn(order: InvoiceTableCol[], col: InvoiceTableCol, dir: -1 | 1): InvoiceTableCol[] {
  const group = TEXT_COLS.includes(col) ? order.filter((c) => TEXT_COLS.includes(c)) : order.filter((c) => !TEXT_COLS.includes(c));
  const at = group.indexOf(col);
  const to = at + dir;
  if (at < 0 || to < 0 || to >= group.length) return order;
  return dropColumn(order, col, group[to], dir > 0);
}

/** Puts `col` before (or after) `target` when both are in the same group; otherwise nothing changes. */
export function dropColumn(order: InvoiceTableCol[], col: InvoiceTableCol, target: InvoiceTableCol, after = false): InvoiceTableCol[] {
  if (col === target || TEXT_COLS.includes(col) !== TEXT_COLS.includes(target)) return order;
  const rest = order.filter((c) => c !== col);
  const at = rest.indexOf(target);
  if (at < 0) return order;
  rest.splice(after ? at + 1 : at, 0, col);
  return rest;
}

function Switch({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint: string }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" role="switch" className="mt-0.5" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
    </label>
  );
}

export function ColumnOrderCard({ layout, opts, onOpts, hsnForced }: { layout: InvoiceLayout; opts: InvoicePrintOpts; onOpts: (next: InvoicePrintOpts) => void; hsnForced?: boolean }) {
  const [dragging, setDragging] = useState<InvoiceTableCol | null>(null);
  const visible = invoiceTableCols(layout, opts);
  const order = visible;
  const label = (c: InvoiceTableCol) => {
    if (c === "extra") {
      const own = opts.headerLabels?.extra?.en?.trim();
      return own || EXTRA_COL_SOURCES.find((x) => x.id === (opts.extraColSource || "blank"))?.en || "Extra";
    }
    return headerLabel(c, opts.headerLabels).en || c;
  };
  const saveOrder = (next: InvoiceTableCol[]) => {
    // keep the place of columns that are hidden now, so turning one on again puts it back where it was
    // (the extra column is left out while it is off: switched on later it goes right after Description)
    const hidden = (opts.colOrder || ALL_TABLE_COLS).filter((c) => !next.includes(c) && c !== "extra");
    onOpts({ ...opts, colOrder: [...next, ...hidden] });
  };
  // Fix 664: with UAE e-invoicing on, the HS code column prints by itself until it is switched off here (saved as an explicit off)
  const extraOn = opts.extraColOn === true || (hsnForced === true && opts.extraColOn !== false);
  const source = opts.extraColSource || (hsnForced && extraOn ? "hs" : "blank");
  const extraLabel = opts.headerLabels?.extra || {};
  const setExtraLabel = (side: "en" | "ar", value: string) =>
    onOpts({ ...opts, headerLabels: { ...(opts.headerLabels || {}), extra: { ...extraLabel, [side]: value.slice(0, 40) } } });

  const rows = (group: InvoiceTableCol[], title: string) => (
    <div className="space-y-1">
      <div className="text-xs font-medium text-muted">{title}</div>
      <ul className="divide-y divide-border rounded-md border border-border">
        {group.map((c, i) => (
          <li
            key={c}
            draggable
            data-col={c}
            onDragStart={() => setDragging(c)}
            onDragEnd={() => setDragging(null)}
            onDragOver={(e) => {
              if (dragging && TEXT_COLS.includes(dragging) === TEXT_COLS.includes(c)) e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (!dragging) return;
              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
              saveOrder(dropColumn(order, dragging, c, e.clientY > rect.top + rect.height / 2));
              setDragging(null);
            }}
            className={`flex items-center gap-2 px-2 py-1.5 text-sm ${dragging === c ? "opacity-50" : ""}`}
          >
            <GripVertical className="h-4 w-4 cursor-grab text-muted" aria-hidden="true" />
            <span className="flex-1">{label(c)}</span>
            <button type="button" className="rounded p-1 hover:bg-sunken disabled:opacity-30" disabled={i === 0} onClick={() => saveOrder(moveColumn(order, c, -1))} aria-label={`Move ${label(c)} left`}>
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
            <button type="button" className="rounded p-1 hover:bg-sunken disabled:opacity-30" disabled={i === group.length - 1} onClick={() => saveOrder(moveColumn(order, c, 1))} aria-label={`Move ${label(c)} right`}>
              <ArrowDown className="h-3.5 w-3.5" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <Card className="space-y-3" data-column-order>
      <h2 className="font-semibold">Column order and extra column</h2>
      <p className="text-xs text-muted">Each has its own switch and is saved for this layout. Off = the table prints as before.</p>

      <div className="space-y-2 border-t border-border pt-2">
        <Switch
          checked={opts.colOrderOn === true}
          onChange={(v) => onOpts({ ...opts, colOrderOn: v || undefined })}
          label="Own column order"
          hint="Drag a column (or use the arrows). Text columns stay before the figures so the totals line up."
        />
        {opts.colOrderOn ? (
          <div className="grid gap-3 sm:grid-cols-2">
            {rows(order.filter((c) => TEXT_COLS.includes(c)), "Text columns (first = left)")}
            {rows(order.filter((c) => !TEXT_COLS.includes(c)), "Figures (first = left)")}
          </div>
        ) : null}
      </div>

      <div className="space-y-2 border-t border-border pt-2">
        <Switch
          checked={extraOn}
          onChange={(v) => onOpts({ ...opts, extraColOn: v ? true : hsnForced ? false : undefined, ...(v && hsnForced && !opts.extraColSource ? { extraColSource: "hs" as ExtraColSource } : {}) })}
          label="Extra column"
          hint={hsnForced ? "One more column after Description. UAE e-invoicing prints the HS code column by itself: untick this to hide it. Not on receipts or delivery notes." : "One more column after Description. It takes its width from Description. Not on receipts or delivery notes."}
        />
        {extraOn ? (
          <div className="grid gap-2">
            <label className="grid gap-1 text-xs">
              <span className="text-muted">The column shows</span>
              <Select value={source} aria-label="The extra column shows" onChange={(e) => onOpts({ ...opts, extraColSource: e.target.value as ExtraColSource })}>
                {EXTRA_COL_SOURCES.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </Select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="grid gap-1 text-xs">
                <span className="text-muted">Heading (English)</span>
                <Input value={extraLabel.en || ""} maxLength={40} aria-label="Extra column heading (English)" placeholder={EXTRA_COL_SOURCES.find((x) => x.id === source)?.en} onChange={(e) => setExtraLabel("en", e.target.value)} />
              </label>
              <label className="grid gap-1 text-xs">
                <span className="text-muted">Heading (Arabic)</span>
                <Input dir="rtl" value={extraLabel.ar || ""} maxLength={40} aria-label="Extra column heading (Arabic)" placeholder={EXTRA_COL_SOURCES.find((x) => x.id === source)?.ar} onChange={(e) => setExtraLabel("ar", e.target.value)} />
              </label>
            </div>
          </div>
        ) : null}
      </div>
    </Card>
  );
}
