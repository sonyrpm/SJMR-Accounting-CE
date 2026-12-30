import { Money } from "@/components/money";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Plus, Search } from "lucide-react";
import { useState } from "react";
import { usePausedValue } from "@/lib/use-paused";
import { deleteProforma, listProformas } from "@/lib/server/sales";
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

export const Route = createFileRoute("/_authed/proformas/")({ component: Page });

function Page() {
  const [q, setQ] = useState("");
  const pausedQ = usePausedValue(q);
  const [openMsg, setOpenMsg] = useState("");
  const { can } = useApp();
  const { sortKey, sortDir, onSort } = useListSort("proformas");
  const list = useQuery({ queryKey: ["proformas", pausedQ, sortKey, sortDir], queryFn: () => listProformas({ data: { q: pausedQ, sortBy: sortKey, sortDir } }) });
  const rows = list.data || [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">Proformas</h1>
        {can("proformas", "add") && (
          <TxnLink to="/proformas/new" href="/proformas/new" windowKey="sjmr_proforma_new" title="New proforma">
            <Button type="button"><Plus className="h-4 w-4" /> New proforma</Button>
          </TxnLink>
        )}
      </div>
      <DataList
        listId="proformas"
        noun={{ one: "proforma", many: "proformas" }}
        bar={(
          <div className="sjmr-list-search">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
            <Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Number, name, city, address, phone, amount" />
          </div>
        )}
        below={(
          <>
            {list.isError ? <p className="text-sm text-danger">{list.error instanceof Error ? list.error.message : "Could not load proformas"}</p> : null}
            {openMsg ? <p className="text-sm text-danger">{openMsg}</p> : null}
          </>
        )}
        query={q}
        searchOf={(p) => `${p.proformaNo} ${p.proformaDate} ${p.customerName} ${p.status} ${p.totalAmount} ${p.quotationNo || ""}`}
        phone={{
          date: (p) => p.proformaDate,
          title: (p) => <TxnLink to="/proformas/$id" params={{ id: p.id }} href={`/proformas/${p.id}`} windowKey={docWindowKey("Proforma", p.id)} title="Open" className="text-primary hover:underline">{p.proformaNo}</TxnLink>,
          amount: (p) => <Money value={p.totalAmount} />,
          party: (p) => p.customerName,
          chip: (p) => statusChip(p.status),
        }}
        rows={rows}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={list.isLoading ? "Loading proformas…" : "No proformas."}
        limitNote={rows.length >= 200 ? "Showing 200 proformas in this order. Search narrows the list. Sort is applied before this limit." : ""}
        columns={[
          {
            key: "doc",
            label: "No",
            lock: true,
            pt: 110,
            minPt: 80,
            maxPt: 180,
            plain: (p) => p.proformaNo,
            sorts: [{ key: "doc", label: "No" }],
            render: (p) => (
              <>
                <TxnLink to="/proformas/$id" params={{ id: p.id }} href={`/proformas/${p.id}`} windowKey={docWindowKey("Proforma", p.id)} title="Open proforma" className="font-medium text-primary hover:underline">{p.proformaNo}</TxnLink>
                {p.quotationNo ? <div className="text-[11px] text-muted">From Quotation: {p.quotationNo}</div> : null}
              </>
            ),
          },
          { key: "date", label: "Date", pt: 100, minPt: 80, maxPt: 160, plain: (p) => p.proformaDate, sorts: [{ key: "date", label: "Date" }], render: (p) => formatDate(p.proformaDate) },
          { key: "name", label: "Customer", flex: true, pt: 220, minPt: 160, plain: (p) => p.customerName, sorts: [{ key: "customer", label: "Customer" }], title: (p) => p.customerName, render: (p) => p.customerName },
          { key: "total", label: "Total", align: "right", total: (p) => countedAmount(p.status, p.totalAmount), pt: 120, minPt: 90, maxPt: 180, sorts: [{ key: "total", label: "Total" }], render: (p) => <Money value={p.totalAmount} /> },
          { key: "status", label: "Status", pt: 120, minPt: 90, maxPt: 180, plain: (p) => p.status, sorts: [{ key: "status", label: "Status" }], render: (p) => <ListStatus status={p.status} /> },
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
                menuLabel={`Actions for proforma ${p.proformaNo}`}
                printKind="proforma"
                id={p.id}
                pdfNo={p.proformaNo}
                pdfName={p.customerName}
                canDelete={can("proformas", "delete") && p.status !== "CONVERTED"}
                onDelete={async () => {
                  const pin = await confirmHiSecDelete(`Delete ${p.proformaNo}?`);
                  if (!pin) return;
                  await deleteProforma({ data: { id: p.id, hiSecPin: pin } });
                  list.refetch();
                }}
                extras={[
                  p.status !== "CONVERTED" && can("invoices", "add")
                    ? {
                        key: "convert",
                        label: "Convert",
                        onSelect: () => {
                          setOpenMsg("");
                          void openAppPath(`/invoices/new?fromProforma=${encodeURIComponent(p.id)}`, `sjmr_invoice_from_${p.id}`, "New tax invoice").then((message) => {
                            if (message) setOpenMsg(message);
                          });
                        },
                      }
                    : null,
                  { key: "stmt", label: "Customer Statement", onSelect: () => openAppPath(`/reports?tab=cust&customer=${encodeURIComponent(p.customerId)}`, `sjmr_stmt_${p.customerId}`, "Customer statement", true) },
                ]}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
