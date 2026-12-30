import { Money } from "@/components/money";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Plus, Search } from "lucide-react";
import { useState } from "react";
import { deletePurchaseOrder, listPurchaseOrders } from "@/lib/server/purchases";
import { formatDate } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Button, Input } from "@/components/ui";
import { RowActions } from "@/components/row-actions";
import { TxnLink } from "@/components/doc-ref-link";
import { docWindowKey } from "@/lib/doc-ref";
import { openAppPath } from "@/lib/doc-window";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { DataList, useListSort } from "@/components/data-list";
import { ListStatus } from "@/components/list-parts";
import { countedAmount } from "@/lib/list-show";
import { statusChip } from "@/lib/phone-list";

export const Route = createFileRoute("/_authed/purchase-orders/")({ component: Page });

function Page() {
  const { can } = useApp();
  const [q, setQ] = useState("");
  const { sortKey, sortDir, onSort } = useListSort("purchase-orders");
  const list = useQuery({
    queryKey: ["pos", q, sortKey, sortDir],
    queryFn: () => listPurchaseOrders({ data: { q, sortBy: sortKey, sortDir } }),
  });
  const rows = list.data || [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">Purchase orders</h1>
        {can("purchaseOrders", "add") && (
          <TxnLink to="/purchase-orders/new" href="/purchase-orders/new" windowKey="sjmr_po_new" title="New purchase order">
            <Button type="button"><Plus className="h-4 w-4" /> New PO</Button>
          </TxnLink>
        )}
      </div>
      <DataList
        listId="purchase-orders"
        noun={{ one: "purchase order", many: "purchase orders" }}
        bar={(
          <div className="sjmr-list-search">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
            <Input placeholder="Number, name, city, address, phone, amount" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" />
          </div>
        )}
        below={(
          <>
            {list.isError ? <p className="text-sm text-danger">{list.error instanceof Error ? list.error.message : "Could not load purchase orders"}</p> : null}
          </>
        )}
        query={q}
        searchOf={(p) => `${p.poNo} ${p.poDate} ${p.supplierName} ${p.status} ${p.totalAmount}`}
        phone={{
          date: (p) => p.poDate,
          title: (p) => <TxnLink to="/purchase-orders/$id" params={{ id: p.id }} href={`/purchase-orders/${p.id}`} windowKey={docWindowKey("PurchaseOrder", p.id)} title="Open" className="text-primary hover:underline">{p.poNo}</TxnLink>,
          amount: (p) => <Money value={p.totalAmount} />,
          party: (p) => p.supplierName,
          chip: (p) => statusChip(p.status),
        }}
        rows={rows}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={list.isLoading ? "Loading purchase orders…" : "No purchase orders."}
        limitNote={rows.length >= 200 ? "Showing 200 purchase orders in this order. Search narrows the list. Sort is applied before this limit." : ""}
        columns={[
          {
            key: "doc",
            label: "No",
            lock: true,
            pt: 110,
            minPt: 72,
            maxPt: 240,
            plain: (p) => p.poNo,
            sorts: [{ key: "doc", label: "No" }],
            render: (p) => (
              <TxnLink to="/purchase-orders/$id" params={{ id: p.id }} href={`/purchase-orders/${p.id}`} windowKey={docWindowKey("PurchaseOrder", p.id)} title="Open purchase order" className="font-medium text-primary hover:underline">{p.poNo}</TxnLink>
            ),
          },
          { key: "date", label: "Date", pt: 100, minPt: 72, maxPt: 240, plain: (p) => p.poDate, sorts: [{ key: "date", label: "Date" }], render: (p) => formatDate(p.poDate) },
          { key: "name", label: "Vendor", flex: true, pt: 220, minPt: 140, plain: (p) => p.supplierName, sorts: [{ key: "vendor", label: "Vendor" }], title: (p) => p.supplierName, render: (p) => p.supplierName },
          { key: "total", label: "Total", align: "right", total: (p) => countedAmount(p.status, p.totalAmount), pt: 120, minPt: 72, maxPt: 240, sorts: [{ key: "total", label: "Total" }], render: (p) => <Money value={p.totalAmount} /> },
          { key: "status", label: "Status", pt: 120, minPt: 72, maxPt: 240, sorts: [{ key: "status", label: "Status" }], render: (p) => <ListStatus status={p.status} /> },
          {
            key: "actions",
            label: "Actions",
            align: "right",
            lock: true,
            pt: 140,
            minPt: 60,
            maxPt: 320,
            render: (p) => (
              <RowActions
                asMenu
                menuLabel={`Actions for purchase order ${p.poNo}`}
                printKind="purchase-order"
                id={p.id}
                pdfNo={p.poNo}
                pdfName={p.supplierName}
                canDelete={can("purchaseOrders", "delete")}
                onDelete={async () => {
                  const pin = await confirmHiSecDelete(`Delete ${p.poNo}?`);
                  if (!pin) return;
                  await deletePurchaseOrder({ data: { id: p.id, hiSecPin: pin } });
                  list.refetch();
                }}
                extras={[
                  { key: "stmt", label: "Vendor Statement", onSelect: () => openAppPath(`/reports?tab=supp&supplier=${encodeURIComponent(p.supplierId)}`, `sjmr_vstmt_${p.supplierId}`, "Vendor statement", true) },
                ]}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
