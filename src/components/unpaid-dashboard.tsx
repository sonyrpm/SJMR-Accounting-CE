import { useDashboardDimensions } from "./dashboard-frame";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, Settings } from "lucide-react";
import { listUnpaidPurchases, listUnpaidSales } from "@/lib/server/unpaid";
import { formatDate } from "@/lib/utils";
import { Money } from "@/components/money";
import { Badge, Button, Card, statusTone } from "@/components/ui";
import { TxnLink } from "@/components/doc-ref-link";
import { docWindowKey } from "@/lib/doc-ref";
import { openAppPath } from "@/lib/doc-window";
import { useApp } from "@/lib/use-app";
import { cardWidthAfterDrag, clipPartyName, columnWidthAfterDrag, defaultUnpaidPrefs, sanitizeUnpaid, UNPAID_CARD_MAX_PX, UNPAID_CARD_MIN_PX, type DashLayout, type UnpaidCol, type UnpaidPrefs } from "@/lib/dashboard-layout";
import { saveDashboardLayout } from "@/lib/server/dashboard";

const LABELS: Record<UnpaidCol, { sales: string; purchases: string }> = {
  number: { sales: "Invoice No.", purchases: "Supplier Bill No." },
  date: { sales: "Date", purchases: "Date" },
  party: { sales: "Customer", purchases: "Supplier" },
  total: { sales: "Invoice Total", purchases: "Bill Total" },
  balance: { sales: "Balance Due", purchases: "Balance Due" },
  status: { sales: "Status", purchases: "Status" },
  action: { sales: "Receive", purchases: "Pay" },
};

/** Fix 263: one normal row height; the table is as tall as its rows (or keeps room for the chosen number when "shrink" is off). */
const ROW_PX = 36;
const HEAD_PX = 36;

export function UnpaidDocuments({
  side,
  title,
  widgetId,
  layout,
  locked,
  sort,
  onLiveCard,
}: {
  side: "sales" | "purchases";
  title: string;
  widgetId: string;
  layout: DashLayout;
  locked: boolean;
  sort: "oldest" | "newest";
  onLiveCard?: (next: { id: string; px: number } | null) => void;
}) {
  const { can } = useApp();
  const frame = useDashboardDimensions();
  const fit = Boolean(frame?.size.fit);
  const qc = useQueryClient();
  const stored = sanitizeUnpaid(layout.widgets.find((item) => item.id === widgetId)?.unpaid);
  const [prefs, setPrefs] = useState<UnpaidPrefs>(stored);
  const [draft, setDraft] = useState<UnpaidPrefs>(stored);
  const [open, setOpen] = useState(false);
  const [nameId, setNameId] = useState("");
  const [page, setPage] = useState(1);
  const [err, setErr] = useState("");
  const prefsRef = useRef(prefs);
  const layoutRef = useRef(layout);
  prefsRef.current = prefs;
  layoutRef.current = layout;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- follows the stored column list by content
  useEffect(() => { setPrefs(stored); if (!open) setDraft(stored); }, [stored.columns.join("|"), stored.visibleRows, stored.shrink, stored.sortKey, stored.sortDir, stored.widthMode, stored.widthPt, stored.cardPx, JSON.stringify(stored.widths)]);
  useEffect(() => { setPage(1); }, [prefs.visibleRows, prefs.sortKey, prefs.sortDir, sort, side]);
  const allowed = side === "sales" ? can("invoices", "view") : can("purchases", "view");
  const canAct = side === "sales" ? can("receipts", "add") : can("vendorPayments", "add");
  const query = useQuery({
    queryKey: [side === "sales" ? "unpaid-sales" : "unpaid-purchases", page, prefs.visibleRows, sort, prefs.sortKey, prefs.sortDir],
    queryFn: () => side === "sales"
      ? listUnpaidSales({ data: { page, pageSize: prefs.visibleRows, sort, sortKey: prefs.sortKey, sortDir: prefs.sortDir } })
      : listUnpaidPurchases({ data: { page, pageSize: prefs.visibleRows, sort, sortKey: prefs.sortKey, sortDir: prefs.sortDir } }),
    enabled: allowed,
  });
  useEffect(() => {
    if (query.isFetching || !query.data) return;
    if (query.data.page !== page) setPage(query.data.page);
  }, [query.isFetching, query.data, page]);
  const columns = prefs.columns.filter((id) => id !== "action" || canAct);
  const sum = columns.reduce((n, id) => n + prefs.widths[id], 0);
  const tableWidth = prefs.widthMode === "custom" ? prefs.widthPt : sum;
  const data = query.data;
  const from = data && data.totalCount ? (data.page - 1) * data.pageSize + 1 : 0;
  const to = data ? Math.min(data.totalCount, from + data.items.length - 1) : 0;
  const empty = side === "sales" ? "No unpaid sales invoices" : "No unpaid purchase bills";
  const viewAll = side === "sales" ? "/invoices" : "/purchases";

  const apply = async () => {
    const nextPrefs = sanitizeUnpaid(draft);
    if (!nextPrefs.columns.length) {
      setErr("Choose at least one column.");
      return;
    }
    const next = {
      ...layout,
      widgets: layout.widgets.map((item) => item.id === widgetId ? { ...item, unpaid: nextPrefs } : item),
    };
    try {
      await saveDashboardLayout({ data: { scope: "user", layout: next } });
      setPrefs(nextPrefs);
      setOpen(false);
      setErr("");
      await qc.invalidateQueries({ queryKey: ["dashboard-layout"] });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save this table.");
    }
  };

  const persist = async (next: UnpaidPrefs) => {
    const clean = sanitizeUnpaid(next);
    const current = layoutRef.current;
    try {
      await saveDashboardLayout({ data: { scope: "user", layout: { ...current, widgets: current.widgets.map((item) => item.id === widgetId ? { ...item, unpaid: clean } : item) } } });
      setPrefs(clean);
      setDraft(clean);
      setErr("");
      await qc.invalidateQueries({ queryKey: ["dashboard-layout"] });
      return true;
    } catch {
      const back = sanitizeUnpaid(current.widgets.find((item) => item.id === widgetId)?.unpaid);
      setPrefs(back);
      setDraft(back);
      setErr("Could not save this table.");
      return false;
    }
  };

  const startCol = (id: UnpaidCol, event: ReactPointerEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const cells = Array.from(event.currentTarget.closest("tr")!.cells);
    const currentWidths = {...prefsRef.current.widths};
    if (fit) {
      columns.forEach((col,i)=>{currentWidths[col]=Math.max(40,Math.min(600,Math.round(cells[i].getBoundingClientRect().width*0.75)));});
      setPrefs(prev=>({...prev,widths:currentWidths}));
      frame?.change({fit:false});
    }
    const start = currentWidths[id];
    const origin = event.clientX;
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const widthAt = (clientX: number) => columnWidthAfterDrag(start, clientX - origin);
    const move = (ev: PointerEvent) => {
      const width = widthAt(ev.clientX);
      setPrefs((prev) => ({ ...prev, widths: { ...prev.widths, [id]: width } }));
      setDraft((prev) => ({ ...prev, widths: { ...prev.widths, [id]: width } }));
    };
    const up = (ev: PointerEvent) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      const width = widthAt(ev.clientX);
      void persist({ ...prefsRef.current, widths: { ...prefsRef.current.widths, [id]: width } });
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  };

  const startCard = (event: ReactPointerEvent<HTMLElement>) => {
    if (!onLiveCard) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const card = handle.closest("[data-unpaid-card]") as HTMLElement | null;
    const row = handle.closest("[data-dash-row]") as HTMLElement | null;
    const start = card?.offsetWidth || UNPAID_CARD_MIN_PX;
    const rowWidth = row?.clientWidth || start;
    const origin = event.clientX;
    handle.setPointerCapture(event.pointerId);
    const pxAt = (clientX: number) => cardWidthAfterDrag(start, clientX - origin, rowWidth);
    onLiveCard({ id: widgetId, px: pxAt(origin) });
    const move = (ev: PointerEvent) => onLiveCard({ id: widgetId, px: pxAt(ev.clientX) });
    const up = (ev: PointerEvent) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      const px = pxAt(ev.clientX);
      void persist({ ...prefsRef.current, cardPx: px }).then((ok) => { if (!ok) onLiveCard(null); });
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  };

  return (
    <Card data-unpaid-card className={`relative w-full ${prefs.shrink ? "" : "h-full"}`}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        <span className="flex items-center gap-2">
          {!locked ? (
            <button type="button" className="text-muted" aria-label={`Settings for ${title}`} onClick={() => { setDraft(prefs); setOpen((v) => !v); setErr(""); }}>
              <Settings className="h-4 w-4" />
            </button>
          ) : null}
          <a href={viewAll} className="text-xs text-primary">View all</a>
        </span>
      </div>
      {!locked && onLiveCard ? (
        <span
          role="separator"
          aria-orientation="vertical"
          aria-label={`Resize ${title}`}
          className="absolute inset-y-0 right-0 z-10 hidden w-2 cursor-ew-resize touch-none md:block"
          onPointerDown={startCard}
        />
      ) : null}
      {open ? (
        <div className="mb-3 space-y-2 rounded border border-border p-2 text-xs">
          <p className="font-medium">Table layout</p>
          {(["number", "date", "party", "total", "balance", "status", "action"] as UnpaidCol[]).map((id) => (
            <label key={id} className="flex items-center gap-2">
              <input type="checkbox" checked={draft.columns.includes(id)} onChange={(e) => {
                setDraft((prev) => {
                  const columns = e.target.checked ? [...prev.columns, id] : prev.columns.filter((col) => col !== id);
                  return { ...prev, columns: columns.length ? columns : prev.columns };
                });
              }} />
              <span className="w-28">{LABELS[id][side]}</span>
              <input className="w-16 rounded border border-border px-1" type="number" min={40} max={600} value={draft.widths[id]} aria-label={`${LABELS[id][side]} width`} onChange={(e) => {
                const n = Number(e.target.value);
                setDraft((prev) => ({ ...prev, widths: { ...prev.widths, [id]: Number.isFinite(n) ? n : prev.widths[id] } }));
              }} />
              <span>pt</span>
            </label>
          ))}
          <label className="flex items-center gap-2">Visible rows
            <input className="w-16 rounded border border-border px-1" type="number" min={1} max={12} value={draft.visibleRows} onChange={(e) => setDraft((prev) => ({ ...prev, visibleRows: Number(e.target.value) }))} />
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={draft.shrink} onChange={(e) => setDraft((prev) => ({ ...prev, shrink: e.target.checked }))} />
            Shrink the table to its rows (normal row spacing, no empty space)
          </label>
          <label className="flex items-center gap-2">Width
            <select className="rounded border border-border px-1" value={draft.widthMode} onChange={(e) => setDraft((prev) => ({ ...prev, widthMode: e.target.value === "custom" ? "custom" : "auto" }))}>
              <option value="auto">Auto</option>
              <option value="custom">Custom</option>
            </select>
            {draft.widthMode === "custom" ? <input className="w-20 rounded border border-border px-1" type="number" min={200} value={draft.widthPt} onChange={(e) => setDraft((prev) => ({ ...prev, widthPt: Number(e.target.value) }))} /> : null}
          </label>
          <label className="flex items-center gap-2">Card width
            <input className="w-20 rounded border border-border px-1" type="number" min={UNPAID_CARD_MIN_PX} max={UNPAID_CARD_MAX_PX} placeholder="Default" value={draft.cardPx || ""} aria-label="Card width" onChange={(e) => {
              const n = Number(e.target.value);
              setDraft((prev) => ({ ...prev, cardPx: e.target.value === "" || !Number.isFinite(n) ? 0 : n }));
            }} />
            px
          </label>
          {err ? <p className="text-danger">{err}</p> : null}
          <div className="flex gap-2">
            <Button type="button" onClick={() => void apply()}>Apply</Button>
            <Button type="button" variant="secondary" onClick={() => { setDraft(prefs); setOpen(false); setErr(""); }}>Cancel</Button>
            <Button type="button" variant="secondary" onClick={() => setDraft(defaultUnpaidPrefs())}>Reset to Default</Button>
          </div>
        </div>
      ) : null}
      {!allowed ? <p className="text-sm text-muted">You do not have access to these documents.</p> : null}
      {allowed && query.isError ? (
        <div>
          <p className="text-sm text-danger">Unable to load — Retry</p>
          <Button type="button" className="mt-2" onClick={() => void query.refetch()}>Retry</Button>
        </div>
      ) : null}
      {allowed && query.isLoading ? <p className="text-sm text-muted">Loading unpaid documents…</p> : null}
      {allowed && data ? (
        <>
          <div className="overflow-x-auto" style={{ maxWidth: "100%", minHeight: prefs.shrink ? undefined : `${prefs.visibleRows * ROW_PX + HEAD_PX}px` }}>
            <div style={{ width: fit ? "100%" : prefs.widthMode === "custom" ? `${tableWidth}pt` : "max-content", maxWidth: "100%", overflowX: "auto" }}>
            <table className="text-sm" style={{ tableLayout: "fixed", width: fit ? "100%" : `${sum}pt`, borderCollapse: "collapse" }}>
              <colgroup>
                {columns.map((id) => <col key={id} style={{ width: fit ? `${100*prefs.widths[id]/sum}%` : `${prefs.widths[id]}pt` }} />)}
              </colgroup>
              <thead className="text-left text-xs uppercase text-muted">
                <tr>
                  {columns.map((id) => (
                    <th key={id} className={`relative px-2 py-2 ${id === "total" || id === "balance" ? "text-right" : ""}`} style={{ width: fit ? `${100*prefs.widths[id]/sum}%` : `${prefs.widths[id]}pt` }}>
                      {id === "action" ? LABELS.action[side] : (
                        <button type="button" className="inline-flex max-w-full items-center gap-1" aria-label={`Sort by ${LABELS[id][side]}`} onClick={() => {
                          const next = sanitizeUnpaid({ ...prefs, sortKey: id, sortDir: prefs.sortKey === id && prefs.sortDir === "asc" ? "desc" : "asc" });
                          setPrefs(next);
                          void saveDashboardLayout({ data: { scope: "user", layout: { ...layout, widgets: layout.widgets.map((item) => item.id === widgetId ? { ...item, unpaid: next } : item) } } });
                        }}>
                          {LABELS[id][side]}
                          {prefs.sortKey === id ? (prefs.sortDir === "asc" ? " ↑" : " ↓") : ""}
                        </button>
                      )}
                      {!locked ? (
                        <span
                          role="separator"
                          aria-orientation="vertical"
                          aria-label={`Resize ${LABELS[id][side]}`}
                          className="absolute inset-y-0 right-0 w-1.5 cursor-col-resize touch-none"
                          onPointerDown={(event) => startCol(id, event)}
                        />
                      ) : null}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.items.length === 0 ? (
                  <tr><td colSpan={columns.length} className="px-2 py-3 text-muted">{empty}</td></tr>
                ) : data.items.map((row) => {
                  const cap = Math.min(30, Math.max(1, Math.floor(prefs.widths.party / 6)));
                  const shown = clipPartyName(row.party, cap);
                  return (
                    <tr key={row.id} className="border-t border-border" style={{ height: `${ROW_PX}px` }}>
                      {columns.map((id) => {
                        if (id === "number") return <td key={id} className="px-2 align-middle"><TxnLink to={side === "sales" ? "/invoices/$id" : "/purchases/$id"} params={{ id: row.id }} href={side === "sales" ? `/invoices/${row.id}` : `/purchases/${row.id}`} windowKey={docWindowKey(side === "sales" ? "Invoice" : "Purchase", row.id)} title={row.number} className="block truncate font-medium text-primary">{row.number}</TxnLink></td>;
                        if (id === "date") return <td key={id} className="whitespace-nowrap px-2 align-middle">{formatDate(row.date)}</td>;
                        if (id === "party") return <td key={id} className="px-2 align-middle"><button type="button" className="block max-w-full truncate text-left" title={row.party} aria-label={row.party} style={{ whiteSpace: "nowrap" }} onClick={() => setNameId((cur) => cur === row.id ? "" : row.id)}>{nameId === row.id ? row.party : shown}</button></td>;
                        if (id === "total") return <td key={id} className="px-2 text-right align-middle"><Money value={row.total} role="screen" /></td>;
                        if (id === "balance") return <td key={id} className="px-2 text-right align-middle font-medium"><Money value={row.balance} role="screen" /></td>;
                        if (id === "status") return <td key={id} className="px-2 align-middle"><Badge tone={statusTone(row.status)}>{row.status.replaceAll("_", " ")}</Badge>{row.dueDate && <div className="whitespace-nowrap text-xs text-muted">Due {formatDate(row.dueDate)}</div>}</td>;
                        return <td key={id} className="px-2 align-middle">{canAct ? <button type="button" className="text-sm font-medium text-primary" onClick={() => {
                          const path = side === "sales"
                            ? `/receipts/new?customerId=${encodeURIComponent(row.partyId)}&invoiceId=${encodeURIComponent(row.id)}`
                            : `/vendor-payments/new?supplierId=${encodeURIComponent(row.partyId)}&purchaseId=${encodeURIComponent(row.id)}`;
                          void openAppPath(path, side === "sales" ? `sjmr-receipt-${row.id}` : `sjmr-pay-${row.id}`, side === "sales" ? "New receipt" : "New payment");
                        }}>{side === "sales" ? "Receive" : "Pay"}</button> : null}</td>;
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
            <span>{data.totalCount ? `Showing ${from}–${to} of ${data.totalCount} unpaid documents.` : ""}</span>
            <span className="flex items-center gap-2">
              <button type="button" className="inline-flex items-center gap-1 text-primary disabled:opacity-40" disabled={data.page <= 1 || data.totalCount === 0} aria-label="Previous page of unpaid documents" onClick={() => setPage((n) => Math.max(1, n - 1))}>
                <ChevronUp className="h-3.5 w-3.5" /> Previous
              </button>
              <span>Page {data.totalCount ? data.page : 0} of {data.totalCount ? data.totalPages : 0}</span>
              <button type="button" className="inline-flex items-center gap-1 text-primary disabled:opacity-40" disabled={data.page >= data.totalPages || data.totalCount === 0} aria-label="Next page of unpaid documents" onClick={() => setPage((n) => n + 1)}>
                Next <ChevronDown className="h-3.5 w-3.5" />
              </button>
            </span>
          </div>
        </>
      ) : null}
    </Card>
  );
}
