import { ResizableListTable } from "@/components/list-column-resize";
import { listPurchaseOrders } from "@/lib/server/purchases";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useBooksChangedTick } from "@/lib/books-changed-client";
import { nid } from "@/lib/ids";
import { lineAmount } from "@/lib/money";
import { inclKeepsGross } from "@/lib/incl-vat";
import {
  historyButtonLabel,
  historyLoadLabel,
  historyNewPath,
  isSalesHistory,
  parseLoadQuantity,
  partyPrompt,
  type HistoryDest,
} from "@/lib/price-load";
import { formatCurrency, formatDate } from "@/lib/utils";
import { Button } from "@/components/ui";
import { useConfirmDialog } from "@/components/confirm-dialog";
import { docWindowKey } from "@/lib/doc-ref";
import { openAppPath } from "@/lib/doc-window";
import {
  customerItemHistory,
  recentCustomerInvoices,
  recentVendorBills,
  vendorItemHistory,
} from "@/lib/server/price-memory";
import type { Line } from "@/components/invoice-form";

export type PriceLoad = {
  kind: HistoryDest;
  customerId?: string;
  customerCode?: string;
  customerName?: string;
  customerPhone?: string;
  customerTrn?: string;
  customerAddress?: string;
  supplierId?: string;
  supplierName?: string;
  items: Line[];
};

const KEY = "sjmr-price-load";

function withLineAmounts(items: Line[]): Line[] {
  return items.map((it) => {
    const calc = lineAmount(it.quantity, it.unitPrice, it.priceIncludesVat);
    return { ...it, amount: calc.amount, vatAmount: calc.vatAmount };
  });
}

export function stashPriceLoad(payload: PriceLoad) {
  sessionStorage.setItem(KEY, JSON.stringify(payload));
}

export function takePriceLoad(kind: HistoryDest): PriceLoad | null {
  const raw = sessionStorage.getItem(KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PriceLoad;
    if (parsed.kind !== kind) return null;
    sessionStorage.removeItem(KEY);
    return parsed;
  } catch {
    return null;
  }
}

type Hist = { itemId: string; itemName: string; extraDesc?: string; purchaseNo?: string; price: number; priceIncl?: number | null; date: string; docNo: string; docId: string };
type Recent = { id: string; no: string; date: string; amount: number };

export function PriceMemoryPanel({
  kind,
  enabled,
  partyId,
  party,
  fresh,
  onApply,
  needsReplace,
  onDuplicateItems,
  onDuplicatePurchase,
  inline = false,
}: {
  kind: HistoryDest;
  enabled: boolean;
  partyId: string;
  party: PriceLoad;
  fresh?: boolean;
  onApply?: (payload: PriceLoad) => void;
  /** True when the open form already has lines that a load would replace. */
  needsReplace?: () => boolean;
  /** New invoice only. Copies items into the current form. */
  onDuplicateItems?: (row: { id: string; no: string }) => void;
  onDuplicatePurchase?: (row: { id: string; no: string }) => Promise<PriceLoad | null>;
  /** Fix 855: two text links for the customer row of the compact sales form; the open list takes the full width under it. */
  inline?: boolean;
}) {
  const nav = useNavigate();
  const sales = isSalesHistory(kind);
  const booksTick = useBooksChangedTick();
  const [recent, setRecent] = useState<Recent[]>([]);
  const [open, setOpen] = useState(false);
  // Fix 217: the recent-documents list is a closed group until the person opens it
  const [recentOpen, setRecentOpen] = useState(false);
  const [recentError, setRecentError] = useState("");
  const copying = useRef(false);
  const [rows, setRows] = useState<Hist[]>([]);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [qty, setQty] = useState<Record<string, string>>({});
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [replaceAsk, setReplaceAsk] = useState<PriceLoad | null>(null);
  const session = useRef(0);
  const historyToken = useRef(0);
  const busy = useRef(false);
  const replaceRef = useRef<HTMLDivElement>(null);

  const deliver = (payload: PriceLoad) => {
    if (busy.current) return;
    busy.current = true;
    setOpen(false);
    setReplaceAsk(null);
    setApplying(false);
    if (fresh && onApply) {
      onApply(payload);
      return;
    }
    stashPriceLoad(payload);
    void nav({ to: historyNewPath(kind) });
  };

  useConfirmDialog(Boolean(replaceAsk), replaceRef, {
    onConfirm: () => {
      if (replaceAsk) deliver(replaceAsk);
    },
    onCancel: () => setReplaceAsk(null),
  });

  useEffect(() => {
    session.current += 1;
    historyToken.current += 1;
    busy.current = false;
    setOpen(false);
    setRecentOpen(false);
    setReplaceAsk(null);
    setRows([]);
    setPicked({});
    setQty({});
    setRowError({});
    setLoadError("");
    setRecent([]);
    setRecentError("");
    copying.current = false;
    setApplying(false);
  }, [enabled, partyId, kind]);

  useEffect(() => {
    const allowRecent = Boolean(partyId) && (kind === "invoice" || kind === "bill" || kind === "order");
    if (!allowRecent) return;
    let cancelled = false;
    const run = kind === "invoice"
      ? recentCustomerInvoices({ data: { customerId: partyId } })
      : kind === "order"
        ? listPurchaseOrders({ data: { recentSupplierId: partyId } }).then(rows => rows.map(row => ({ id: row.id, no: row.poNo, date: row.poDate, amount: row.totalAmount })))
        : recentVendorBills({ data: { supplierId: partyId } });
    void run.then((list) => {
      if (cancelled) return;
      setRecent(list);
      setRecentError("");
    }).catch(() => {
      if (!cancelled) setRecentError("Recent documents could not be loaded. Please try again.");
    });
    return () => { cancelled = true; };
  }, [booksTick, enabled, partyId, kind]);

  const showHistory = Boolean(enabled);
  if (!showHistory && !recent.length && !recentError) return null;

  const openHistory = async () => {
    if (!partyId) return;
    busy.current = false;
    const token = ++historyToken.current;
    setOpen(true);
    setSearch("");
    setPicked({});
    setQty({});
    setRowError({});
    setLoadError("");
    setRows([]);
    setLoading(true);
    try {
      const list = sales
        ? await customerItemHistory({ data: { customerId: partyId } })
        : await vendorItemHistory({ data: { supplierId: partyId } });
      if (token !== historyToken.current) return;
      setRows(list);
      const start: Record<string, string> = {};
      for (const row of list) start[row.itemId] = "1";
      setQty(start);
    } catch (err) {
      if (token !== historyToken.current) return;
      setRows([]);
      setLoadError(err instanceof Error ? err.message : "Item history could not be loaded.");
    } finally {
      if (token === historyToken.current) setLoading(false);
    }
  };

  const shownQty = (map: Record<string, string>, id: string) => (Object.prototype.hasOwnProperty.call(map, id) ? map[id] : "1");

  const applyQtyErrors = (nextPicked: Record<string, boolean>, nextQty: Record<string, string>) => {
    const errors: Record<string, string> = {};
    for (const row of rows) {
      if (!nextPicked[row.itemId]) continue;
      const parsed = parseLoadQuantity(shownQty(nextQty, row.itemId));
      if (!parsed.ok) errors[row.itemId] = parsed.message;
    }
    setRowError(errors);
    setLoadError(Object.keys(errors).length ? "Fix the quantities on the ticked rows. Nothing was loaded." : "");
    return errors;
  };

  const loadNew = () => {
    if (busy.current || applying || loading || replaceAsk) return;
    const chosen = rows.filter((r) => picked[r.itemId]);
    if (!chosen.length) {
      setLoadError("Tick the items to load.");
      return;
    }
    const errors: Record<string, string> = {};
    const items: Line[] = [];
    for (const row of chosen) {
      const parsed = parseLoadQuantity(shownQty(qty, row.itemId));
      if (!parsed.ok) {
        errors[row.itemId] = parsed.message;
        continue;
      }
      items.push({
        id: nid(),
        itemId: row.itemId,
        description: row.itemName,
        extraDesc: sales ? "" : row.extraDesc || "",
        quantity: parsed.value,
        // Fix 691: a sales line last saved with the incl. VAT tick loads its typed rate incl. VAT with the tick on
        ...(sales && inclKeepsGross() && row.priceIncl != null
          ? { unitPrice: row.priceIncl, inclTick: true, inclDirty: false }
          : { unitPrice: row.price }),
        amount: 0,
        vatAmount: 0,
      });
    }
    setRowError(errors);
    if (Object.keys(errors).length) {
      setLoadError("Fix the quantities on the ticked rows. Nothing was loaded.");
      return;
    }
    setLoadError("");
    const payload: PriceLoad = { ...party, kind, items: withLineAmounts(items) };
    if (fresh && onApply && needsReplace?.()) {
      setReplaceAsk(payload);
      return;
    }
    setApplying(true);
    deliver(payload);
  };

  const duplicatePurchase = async (row: Recent) => {
    if (!onDuplicatePurchase || copying.current || replaceAsk) return;
    copying.current = true;
    setApplying(true);
    setRecentError("");
    const token = session.current;
    try {
      const payload = await onDuplicatePurchase(row);
      if (token !== session.current || !payload) return;
      if (payload.supplierId !== partyId) throw new Error("This document belongs to a different vendor.");
      busy.current = false;
      if (needsReplace?.()) setReplaceAsk(payload);
      else deliver(payload);
    } catch (error) {
      if (token === session.current) setRecentError(error instanceof Error ? error.message : "Could not copy document items.");
    } finally {
      if (token === session.current) { copying.current = false; setApplying(false); }
    }
  };

  const recentLabel = kind === "invoice" ? "Recent customer invoices" : kind === "order" ? "Recent purchase orders" : "Recent vendor bills";
  const recentHead = (
    <button
      type="button"
      className={inline ? "inline-flex items-center gap-1 whitespace-nowrap text-[13px] font-medium text-primary hover:underline" : "flex w-full items-center gap-1.5 py-1 text-left text-xs font-semibold uppercase tracking-wide text-muted hover:text-primary"}
      aria-expanded={recentOpen}
      aria-label={inline ? `${recentLabel} (${recent.length})` : undefined}
      data-recent-toggle=""
      onClick={() => setRecentOpen((v) => !v)}
    >
      <span aria-hidden>{recentOpen ? "▾" : "▸"}</span> {inline ? (kind === "order" ? "Recent orders" : kind === "bill" ? "Recent bills" : "Recent invoices") : recentLabel} <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium normal-case text-primary">{recent.length}</span>
    </button>
  );
  const historyLabel = historyButtonLabel(kind);
  const query = search.trim().toLocaleLowerCase();
  const visibleRows = rows.filter(r => [r.itemName, r.extraDesc, r.docNo, r.purchaseNo, r.date].some(value => value?.toLocaleLowerCase().includes(query)));
  const allVisiblePicked = visibleRows.length > 0 && visibleRows.every(r => picked[r.itemId]);
  const selected = rows.filter((r) => picked[r.itemId]);
  const selectedBad = selected.some((r) => !parseLoadQuantity(shownQty(qty, r.itemId)).ok);

  const hasRecent = recent.length > 0 && (kind === "invoice" || kind === "bill" || kind === "order");
  const recentList = recentOpen ? <ResizableListTable listId="recent-prices" className="mt-1 w-full text-sm">
            <thead className="text-left text-[11px] uppercase text-muted">
              <tr>
                <th className="py-1 font-medium">{kind === "order" ? "Purchase order" : kind === "bill" ? "Supplier invoice" : "Invoice"}</th>
                <th className="font-medium">Date</th>
                <th className="text-right font-medium">Amount</th>
                {onDuplicateItems || onDuplicatePurchase ? <th className="text-right font-medium">Duplicate</th> : null}
              </tr>
            </thead>
            <tbody>
              {recent.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="py-1">
                    <button
                      type="button"
                      className="font-medium text-primary hover:underline"
                      onClick={() => {
                        void openAppPath(`/${kind === "order" ? "purchase-orders" : kind === "bill" ? "purchases" : "invoices"}/${r.id}`, docWindowKey(kind === "order" ? "PurchaseOrder" : kind === "bill" ? "Purchase" : "Invoice", r.id), r.no, true);
                      }}
                    >
                      {r.no}
                    </button>
                  </td>
                  <td className="text-muted">{formatDate(r.date)}</td>
                  <td className="text-right tabular-nums">{formatCurrency(r.amount)}</td>
                  {onDuplicateItems || onDuplicatePurchase ? (
                    <td className="text-right">
                      <button type="button" className="text-xs font-semibold text-primary hover:underline" disabled={applying || Boolean(replaceAsk)} onClick={() => { if (onDuplicateItems) onDuplicateItems(r); else void duplicatePurchase(r); }}>
                        Duplicate
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </ResizableListTable> : null;
  return (
    <div className={inline ? "contents" : "mt-3 space-y-2"}>
      {inline && hasRecent ? recentHead : null}
      {inline && hasRecent && recentList ? <div className="order-last basis-full rounded-lg border border-border px-3 py-1.5">{recentList}</div> : null}
      {!inline && hasRecent ? (
        <div className="rounded-lg border border-border bg-white/70 px-3 py-1.5">
          {recentHead}
          {recentList}
        </div>
      ) : null}
      {recentError ? <p className={`text-sm text-danger${inline ? " order-last basis-full" : ""}`} role="alert">{recentError}</p> : null}
      {inline && showHistory ? <button type="button" className="whitespace-nowrap text-[13px] font-medium text-primary hover:underline disabled:opacity-50" aria-label={historyLabel} disabled={!partyId || applying || Boolean(replaceAsk)} onClick={() => void openHistory()}>Item history</button> : null}
      {!inline && showHistory ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" disabled={!partyId || applying || Boolean(replaceAsk)} onClick={() => void openHistory()}>{historyLabel}</Button>
          {!partyId ? <span className="text-xs text-muted">{partyPrompt(kind)}</span> : null}
        </div>
      ) : null}
      {open ? (
        <div className="sjmr-history-overlay">
          <div className="sjmr-history-dialog" role="dialog" aria-modal="true" aria-label={historyLabel}>
            <header className="sjmr-history-head">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-lg font-semibold">{historyLabel}</h3>
                <button type="button" className="sjmr-history-close" aria-label="Close history" onClick={() => setOpen(false)}>×</button>
              </div>
              <p className="mt-1 text-xs text-muted">Select items and quantities. Latest valid prices; saved history stays unchanged.</p>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                <span className="rounded bg-primary/10 px-2 py-1 font-semibold text-primary">{sales ? party.customerName || "Customer" : party.supplierName || "Supplier"}</span>
                <span>{rows.length} items available</span>
              </div>
            </header>
            <div className="sjmr-history-toolbar">
              <input type="search" aria-label="Search item history" placeholder="Search item or invoice number" value={search} onChange={e => setSearch(e.target.value)} />
              <span className="text-xs text-muted">Showing {visibleRows.length} items</span>
            </div>
            {loadError ? <p className="px-5 pb-2 text-sm text-danger" role="alert">{loadError}</p> : null}
            <div className="sjmr-history-scroll">
              <ResizableListTable listId="price-history" className="sjmr-history-table">
                <colgroup><col className="history-pick-col" /><col /><col className="history-doc-col" /><col className="history-date-col" /><col className="history-price-col" /><col className="history-qty-col" /></colgroup>
                <thead><tr>
                  <th scope="col"><input type="checkbox" aria-label="Select all visible items" ref={node => { if (node) node.indeterminate = !allVisiblePicked && visibleRows.some(r => picked[r.itemId]); }} checked={allVisiblePicked} disabled={!visibleRows.length} onChange={e => {
                    const next = { ...picked };
                    for (const row of visibleRows) next[row.itemId] = e.target.checked;
                    setPicked(next);
                    applyQtyErrors(next, qty);
                  }} /></th>
                  <th scope="col">Item name / description</th>
                  <th scope="col">Invoice details</th>
                  <th scope="col">Date</th>
                  <th scope="col" className="history-price">Last price</th>
                  <th scope="col" className="history-qty">Quantity to load</th>
                </tr></thead>
                <tbody>
                  {visibleRows.map(r => (
                    <tr key={r.itemId} className={picked[r.itemId] ? "history-selected" : ""}>
                      <td className="history-pick">
                        <input type="checkbox" aria-label={`Select ${r.itemName}`} checked={Boolean(picked[r.itemId])} onChange={e => {
                          const next = { ...picked, [r.itemId]: e.target.checked };
                          setPicked(next);
                          applyQtyErrors(next, qty);
                          if (e.target.checked) {
                            const field = e.currentTarget.closest("tr")?.querySelector<HTMLInputElement>('input[inputmode="decimal"]');
                            field?.focus();
                            field?.select();
                          }
                        }} />
                      </td>
                      <td className="history-item"><span className="font-semibold">{r.itemName}</span>{!sales && r.extraDesc ? <span className="history-extra">({r.extraDesc})</span> : null}</td>
                      <td className="history-doc"><span className="font-semibold text-primary">{sales ? `Invoice ${r.docNo}` : r.purchaseNo ? `Bill ${r.purchaseNo}` : "Purchase bill"}</span>{!sales ? <span className="history-extra">Supplier ref: {r.docNo}</span> : null}</td>
                      <td className="history-date">{formatDate(r.date)}</td>
                      <td className="history-price"><span className="history-mobile-label">Last price</span>{formatCurrency(sales && inclKeepsGross() && r.priceIncl != null ? r.priceIncl : r.price)}</td>
                      <td className="history-qty">
                        <label><span className="history-mobile-label">Quantity</span><input aria-label={`Quantity to load for ${r.itemName}`} inputMode="decimal" value={shownQty(qty, r.itemId)} onFocus={e => e.currentTarget.select()} onChange={e => {
                          const next = { ...qty, [r.itemId]: e.target.value };
                          setQty(next);
                          applyQtyErrors(picked, next);
                        }} onBlur={() => applyQtyErrors(picked, qty)} onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} /></label>
                        {rowError[r.itemId] ? <div className="mt-1 text-xs text-danger" role="alert">{rowError[r.itemId]}</div> : null}
                      </td>
                    </tr>
                  ))}
                  {!visibleRows.length && !loading && !loadError ? <tr><td colSpan={6} className="history-empty">{rows.length ? "No items match your search." : "No item history yet."}</td></tr> : null}
                  {loading ? <tr><td colSpan={6} className="history-empty">Loading item history…</td></tr> : null}
                </tbody>
              </ResizableListTable>
            </div>
            <footer className="sjmr-history-footer">
              <div><p className="text-xs font-semibold"><span className="mr-2 rounded bg-primary/10 px-2 py-1 text-primary">{selected.length}</span>{selected.length === 1 ? "item selected" : "items selected"}</p>
                {selectedBad ? <p className="mt-1 text-xs text-danger">Enter a quantity greater than zero on each ticked row.</p> : <p className="history-foot-note">Quantities apply only to the document being loaded.</p>}
              </div>
              <div className="sjmr-history-actions">
                <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
                <Button type="button" disabled={applying || loading || !selected.length || selectedBad} onClick={loadNew}>{historyLoadLabel(kind)}</Button>
              </div>
            </footer>
          </div>
        </div>
      ) : null}
      {replaceAsk ? (
        <div ref={replaceRef} className="fixed inset-0 z-[60] grid place-items-center bg-ink/40 p-4" data-sjmr-confirm="">
          <div className="w-full max-w-md space-y-3 rounded-xl bg-surface p-4" role="dialog" aria-modal="true">
            <p className="text-sm">Replace the items already on this form with the selected history lines?</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" data-dialog-cancel="" onClick={() => setReplaceAsk(null)}>Cancel</Button>
              <Button type="button" data-dialog-confirm="" onClick={() => { if (replaceAsk) deliver(replaceAsk); }}>Replace items</Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
