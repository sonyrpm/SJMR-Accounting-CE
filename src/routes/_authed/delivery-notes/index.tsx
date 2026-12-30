import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { useState } from "react";
import { usePausedValue } from "@/lib/use-paused";
import { listDeliveryNotes } from "@/lib/server/delivery";
import { formatDate } from "@/lib/utils";
import { Input } from "@/components/ui";
import { RowActions } from "@/components/row-actions";
import { TxnLink } from "@/components/doc-ref-link";
import { docWindowKey } from "@/lib/doc-ref";
import { openAppPath } from "@/lib/doc-window";
import { DataList, useListSort } from "@/components/data-list";
import { ListStatus } from "@/components/list-parts";
import { statusChip } from "@/lib/phone-list";

export const Route = createFileRoute("/_authed/delivery-notes/")({ component: Page });

function Page() {
  const [q, setQ] = useState("");
  const pausedQ = usePausedValue(q);
  const { sortKey, sortDir, onSort } = useListSort("delivery-notes");
  const list = useQuery({
    queryKey: ["delivery-notes", pausedQ, sortKey, sortDir],
    queryFn: () => listDeliveryNotes({ data: { q: pausedQ, sortBy: sortKey, sortDir } }),
  });
  const rows = list.data || [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">Delivery notes</h1>
      </div>
      <p className="text-sm text-muted">Generated from a tax invoice. No amounts, no stock movement, no journal. To change or remove a note, edit or delete that invoice.</p>
      <DataList
        listId="delivery-notes"
        noun={{ one: "delivery note", many: "delivery notes" }}
        bar={(
          <div className="sjmr-list-search">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
            <Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="DO, invoice, name, city, address, phone" />
          </div>
        )}
        below={(
          <>
            {list.isError ? <p className="text-sm text-danger">{list.error instanceof Error ? list.error.message : "Could not load delivery notes"}</p> : null}
          </>
        )}
        query={q}
        searchOf={(d) => `${d.doNo} ${d.doDate} ${d.invoiceNo || ""} ${d.customerName} ${d.status}`}
        phone={{
          date: (d) => d.doDate,
          title: (d) => <TxnLink to="/delivery-notes/$id" params={{ id: d.id }} href={`/delivery-notes/${d.id}`} windowKey={docWindowKey("DeliveryNote", d.id)} title="Open" className="text-primary hover:underline">{d.doNo}</TxnLink>,
          amount: () => null,
          party: (d) => d.customerName,
          chip: (d) => statusChip(d.status),
          note: (d) => (d.invoiceNo ? `Invoice ${d.invoiceNo}` : ""),
        }}
        rows={rows}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={list.isLoading ? "Loading delivery notes…" : "No delivery notes."}
        limitNote={rows.length >= 200 ? "Showing 200 delivery notes in this order. Search narrows the list. Sort is applied before this limit." : ""}
        columns={[
          {
            key: "doc",
            label: "DO",
            lock: true,
            pt: 110,
            minPt: 72,
            maxPt: 240,
            plain: (d) => d.doNo,
            sorts: [{ key: "doc", label: "DO" }],
            render: (d) => (
              <TxnLink to="/delivery-notes/$id" params={{ id: d.id }} href={`/delivery-notes/${d.id}`} windowKey={docWindowKey("DeliveryNote", d.id)} title="Open delivery note" className="font-medium text-primary hover:underline">{d.doNo}</TxnLink>
            ),
          },
          { key: "date", label: "Date", pt: 100, minPt: 72, maxPt: 240, plain: (d) => d.doDate, sorts: [{ key: "date", label: "Date" }], render: (d) => formatDate(d.doDate) },
          {
            key: "invoice",
            label: "Invoice",
            pt: 110,
            minPt: 72,
            maxPt: 240,
            plain: (d) => d.invoiceNo || "",
            sorts: [{ key: "invoice", label: "Invoice" }],
            render: (d) => d.invoiceId ? (
              <TxnLink to="/invoices/$id" params={{ id: d.invoiceId }} href={`/invoices/${d.invoiceId}`} windowKey={docWindowKey("Invoice", d.invoiceId)} title="Open invoice" className="text-primary hover:underline">{d.invoiceNo}</TxnLink>
            ) : (d.invoiceNo || "—"),
          },
          { key: "name", label: "Customer", flex: true, pt: 220, minPt: 140, plain: (d) => d.customerName, sorts: [{ key: "customer", label: "Customer" }], title: (d) => d.customerName, render: (d) => d.customerName },
          { key: "status", label: "Status", pt: 120, minPt: 72, maxPt: 240, sorts: [{ key: "status", label: "Status" }], render: (d) => <ListStatus status={d.status} /> },
          {
            key: "actions",
            label: "Actions",
            align: "right",
            lock: true,
            pt: 140,
            minPt: 60,
            maxPt: 320,
            render: (d) => (
              <RowActions
                asMenu
                menuLabel={`Actions for delivery note ${d.doNo}`}
                printKind="delivery-note"
                id={d.id}
                pdfNo={d.doNo}
                pdfName={d.customerName}
                canEdit={false}
                canDelete={false}
                extras={[
                  d.customerId
                    ? { key: "stmt", label: "Customer Statement", onSelect: () => openAppPath(`/reports?tab=cust&customer=${encodeURIComponent(d.customerId)}`, `sjmr_stmt_${d.customerId}`, "Customer statement", true) }
                    : null,
                ]}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
