import { LongRows } from "@/components/data-list";
import { ResizableListTable } from "@/components/list-column-resize";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { stockReport } from "@/lib/server/stock-reports";
import { inventoryAdjustReport } from "@/lib/server/inventory-adjust";
import { listItems } from "@/lib/server/masters";
import { Alert, Button, Field } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { useApp } from "@/lib/use-app";
import { stockReportPack } from "@/lib/stock-report-pack";

type StockKind =
  | "summary"
  | "valuation"
  | "ledger"
  | "layers"
  | "average"
  | "profit"
  | "moves"
  | "age"
  | "low"
  | "reconcile"
  | "detail"
  | "party";

const ADJUST_KINDS = new Set(["stk-adj", "stk-consume", "stk-free", "stk-value"]);
const ADJUST_MAP: Record<string, string> = {
  "stk-adj": "adj-register",
  "stk-consume": "adj-consume",
  "stk-free": "adj-free",
  "stk-value": "adj-value",
};
const KIND_MAP: Record<string, StockKind> = {
  "stk-summary": "summary",
  "stk-valuation": "valuation",
  "stk-ledger": "ledger",
  "stk-layers": "layers",
  "stk-avg": "average",
  "stk-profit": "profit",
  "stk-moves": "moves",
  "stk-age": "age",
  "stk-low": "low",
  "stk-gl": "reconcile",
  "stk-detail": "detail",
  "stk-party": "party",
};

export function StockReportPanel({
  kind,
  from,
  to,
  itemId,
  onItem,
  company,
}: {
  kind: string;
  from: string;
  to: string;
  itemId: string;
  onItem: (id: string) => void;
  company: string;
}) {
  const adjust = ADJUST_KINDS.has(kind);
  const reportKind = KIND_MAP[kind] || "summary";
  const needsItem = adjust || reportKind === "ledger" || reportKind === "party";
  const [itemHits, setItemHits] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [itemSearching, setItemSearching] = useState(false);
  const [chosenItem, setChosenItem] = useState<{ id: string; code: string; name: string } | null>(null);
  const itemSearchGen = useRef(0);
  useEffect(() => {
    if (!needsItem || !itemId) { setChosenItem(null); return; }
    let alive = true;
    void listItems({ data: { picker: true, ids: [itemId] } })
      .then((rows) => {
        if (!alive) return;
        const row = rows[0];
        setChosenItem(row ? { id: row.id, code: row.code || "", name: row.name } : null);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [needsItem, itemId]);
  const searchReportItems = (q: string) => {
    const query = q.trim();
    const gen = ++itemSearchGen.current;
    if (!query) { setItemHits([]); setItemSearching(false); return; }
    setItemSearching(true);
    void listItems({ data: { picker: true, q: query } })
      .then((rows) => {
        if (gen !== itemSearchGen.current) return;
        setItemHits(rows.map((row) => ({ id: row.id, code: row.code || "", name: row.name })));
      })
      .catch(() => { if (gen === itemSearchGen.current) setItemHits([]); })
      .finally(() => { if (gen === itemSearchGen.current) setItemSearching(false); });
  };
  const itemChoices = itemHits.length ? itemHits : chosenItem ? [chosenItem] : [];
  const stockQuery = useQuery({
    queryKey: ["stock-report", reportKind, from, to, itemId],
    queryFn: () => stockReport({ data: { kind: reportKind, from, to, itemId } }),
    enabled: !adjust,
  });
  const adjustQuery = useQuery({
    queryKey: ["adj-report", ADJUST_MAP[kind] || "adj-register", from, to, itemId],
    queryFn: () => inventoryAdjustReport({ data: { kind: ADJUST_MAP[kind] || "adj-register", from, to, itemId } }),
    enabled: adjust,
  });
  const report = adjust ? adjustQuery : stockQuery;
  const data = report.data;
  const { settings } = useApp();
  // Fix 745: print, PDF and Excel come from the common report platform; the columns are set in Settings > Report design
  function makePack() {
    if (!data) return null;
    return stockReportPack(adjust ? "adjustments" : reportKind, data, from, to, settings?.currency || "AED", {
      company_name: settings?.company_name || company,
      address: settings?.address,
      phone: settings?.phone,
      email: settings?.email,
      vat_trn: settings?.vat_trn,
      logo_url: settings?.logo_url,
    });
  }
  function exportExcel() {
    const pack = makePack();
    if (pack) void downloadExcel(pack.file, pack.sheets);
  }
  function exportPdf() {
    const pack = makePack();
    if (pack) printHtml(pack.title, pack.fullHtml);
  }
  return (
    <div className="space-y-3">
      {adjust || reportKind === "ledger" || reportKind === "party" ? (
        <Field label="Item" className="max-w-md">
          <SearchSelect
            items={itemChoices}
            onSearch={searchReportItems}
            searching={itemSearching}
            value={itemId}
            onChange={onItem}
            placeholder="Search an item"
            getLabel={(item) => `${item.code} · ${item.name}`}
          />
        </Field>
      ) : null}
      {report.isError ? <Alert tone="danger">{report.error instanceof Error ? report.error.message : "The stock report did not run."}</Alert> : null}
      {report.isLoading ? <p className="text-sm text-muted">Loading stock report…</p> : null}
      {data ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted">{data.note} {data.count} row{data.count === 1 ? "" : "s"}.</p>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={exportPdf}>Print / PDF</Button>
              <Button type="button" variant="secondary" onClick={exportExcel}>Excel</Button>
            </div>
          </div>
          <div className="sjmr-list sjmr-cols overflow-x-auto rounded-xl border border-border bg-surface">
            <ResizableListTable listId="stock-report">
              <thead>
                <tr>
                  {data.headers.map((header) => <th key={header}>{header}</th>)}
                </tr>
              </thead>
              <tbody>
                {data.rows.length ? (
                  <LongRows rows={data.rows} colSpan={Math.max(1, data.headers.length)}>{(row, index) => (
                    <tr key={`${index}-${row[0] || ""}`}>
                      {row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}
                    </tr>
                  )}</LongRows>
                ) : (
                  <tr><td className="is-span" colSpan={Math.max(1, data.headers.length)}>No rows for this filter.</td></tr>
                )}
              </tbody>
            </ResizableListTable>
          </div>
        </>
      ) : null}
    </div>
  );
}
