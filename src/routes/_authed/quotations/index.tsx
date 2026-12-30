import { exportQuotation } from "@/lib/quotation-export";
import { Money } from "@/components/money";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Plus, Search } from "lucide-react";
import { useState } from "react";
import { usePausedValue } from "@/lib/use-paused";
import { deleteQuotation, listQuotations } from "@/lib/server/quotes";
import { formatDate } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Button, Input } from "@/components/ui";
import { RowActions } from "@/components/row-actions";
import { openAppPath } from "@/lib/doc-window";
import { TxnLink } from "@/components/doc-ref-link";
import { docWindowKey } from "@/lib/doc-ref";
import { DataList, useListSort } from "@/components/data-list";
import { ListStatus } from "@/components/list-parts";
import { countedAmount } from "@/lib/list-show";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { statusChip } from "@/lib/phone-list";

export const Route = createFileRoute("/_authed/quotations/")({ component: Page });

function Page() {
  const [q, setQ] = useState("");
  const pausedQ = usePausedValue(q);
  const [openMsg, setOpenMsg] = useState("");
  const [exportBusy, setExportBusy] = useState(false);
  const { can } = useApp();
  const { sortKey, sortDir, onSort } = useListSort("quotations");
  const list = useQuery({ queryKey: ["quotations", pausedQ, sortKey, sortDir], queryFn: () => listQuotations({ data: { q: pausedQ, sortBy: sortKey, sortDir } }) });
  const rows = list.data || [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">Quotations</h1>
        {can("quotations", "add") && (
          <TxnLink to="/quotations/new" href="/quotations/new" windowKey="sjmr_quotation_new" title="New quotation">
            <Button type="button">
              <Plus className="h-4 w-4" /> New quotation
            </Button>
          </TxnLink>
        )}
      </div>
      <p className="text-sm text-muted">Reference only — quotations never post journals or change stock.</p>
      <DataList
        listId="quotations"
        noun={{ one: "quotation", many: "quotations" }}
        bar={(
          <div className="sjmr-list-search">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
            <Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Number, name, city, address, phone, amount" />
          </div>
        )}
        below={(
          <>
            {list.isError ? <p className="text-sm text-danger">{list.error instanceof Error ? list.error.message : "Could not load quotations"}</p> : null}
            {openMsg ? <p className="text-sm text-danger">{openMsg}</p> : null}
          </>
        )}
        query={q}
        searchOf={(p) => `${p.quotationNo} ${p.quotationDate} ${p.customerName} ${p.status} ${p.totalAmount}`}
        phone={{
          date: (p) => p.quotationDate,
          title: (p) => <TxnLink to="/quotations/$id" params={{ id: p.id }} href={`/quotations/${p.id}`} windowKey={docWindowKey("Quotation", p.id)} title="Open" className="text-primary hover:underline">{p.quotationNo}</TxnLink>,
          amount: (p) => <Money value={p.totalAmount} />,
          party: (p) => p.customerName,
          chip: (p) => statusChip(p.status),
        }}
        rows={rows}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={list.isLoading ? "Loading quotations…" : "No quotations."}
        limitNote={rows.length >= 200 ? "Showing 200 quotations in this order. Search narrows the list. Sort is applied before this limit." : ""}
        columns={[
          {
            key: "doc",
            label: "No",
            lock: true,
            pt: 110,
            minPt: 72,
            maxPt: 240,
            plain: (p) => p.quotationNo,
            sorts: [{ key: "doc", label: "No" }],
            render: (p) => (
              <TxnLink to="/quotations/$id" params={{ id: p.id }} href={`/quotations/${p.id}`} windowKey={docWindowKey("Quotation", p.id)} title="Open quotation" className="font-medium text-primary hover:underline">{p.quotationNo}</TxnLink>
            ),
          },
          { key: "date", label: "Date", pt: 100, minPt: 72, maxPt: 240, plain: (p) => p.quotationDate, sorts: [{ key: "date", label: "Date" }], render: (p) => formatDate(p.quotationDate) },
          { key: "name", label: "Customer", flex: true, pt: 220, minPt: 140, plain: (p) => p.customerName, sorts: [{ key: "customer", label: "Customer" }], title: (p) => p.customerName, render: (p) => p.customerName },
          { key: "total", label: "Total", align: "right", total: (p) => countedAmount(p.status, p.totalAmount), pt: 120, minPt: 72, maxPt: 240, sorts: [{ key: "total", label: "Total" }], render: (p) => <Money value={p.totalAmount} /> },
          {
            key: "status",
            label: "Status",
            pt: 120,
            minPt: 72,
            maxPt: 240,
            sorts: [{ key: "status", label: "Status" }],
            render: (p) => (
              <>
                <ListStatus status={p.status} />
                {p.convertedToProformaId ? (
                  <div className="text-[11px] text-muted">
                    <a href={`/proformas/${p.convertedToProformaId}`} className="text-primary">Proforma</a>
                  </div>
                ) : null}
                {p.convertedToInvoiceId ? (
                  <div className="text-[11px] text-muted">
                    <a href={`/invoices/${p.convertedToInvoiceId}`} className="text-primary">Tax invoice</a>
                  </div>
                ) : null}
              </>
            ),
          },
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
                menuLabel={`Actions for quotation ${p.quotationNo}`}
                printKind="quotation"
                id={p.id}
                pdfNo={p.quotationNo}
                pdfName={p.customerName}
                canDelete={can("quotations", "delete") && p.status !== "CONVERTED"}
                onDelete={async () => {
                  const pin = await confirmHiSecDelete(`Delete ${p.quotationNo}?`);
                  if (!pin) return;
                  await deleteQuotation({ data: { id: p.id, hiSecPin: pin } });
                  list.refetch();
                }}
                extras={[
                  ...(["docx", "xlsx"] as const).map((format) => ({ key: format, label: `${exportBusy ? "Exporting…" : "Export"} ${format === "docx" ? "Word (.docx)" : "Excel (.xlsx)"}`, onSelect: async () => {
                    if (exportBusy) return;
                    setExportBusy(true); setOpenMsg("");
                    try { await exportQuotation(p.id, format, can("quotations", "edit")); }
                    catch (e) { setOpenMsg(e instanceof Error ? e.message : "Could not export quotation"); }
                    finally { setExportBusy(false); }
                  } })),
                  p.status !== "CONVERTED" && can("proformas", "add")
                    ? {
                        key: "convert",
                        label: "Convert to proforma",
                        onSelect: () => {
                          setOpenMsg("");
                          void openAppPath(`/proformas/new?fromQuotation=${encodeURIComponent(p.id)}`, `sjmr_proforma_from_${p.id}`, "New proforma").then((message) => {
                            if (message) setOpenMsg(message);
                          });
                        },
                      }
                    : null,
                  p.status !== "CONVERTED" && p.status !== "CANCELLED" && can("invoices", "add")
                    ? {
                        key: "convert-invoice",
                        label: "Convert to tax invoice",
                        onSelect: () => {
                          setOpenMsg("");
                          void openAppPath(`/invoices/new?fromQuotation=${encodeURIComponent(p.id)}`, `sjmr_invoice_from_${p.id}`, "New tax invoice").then((message) => {
                            if (message) setOpenMsg(message);
                          });
                        },
                      }
                    : null,
                  can("manufacturing", "add") ? { key: "manufacturing", label: "Prepare assembly build", onSelect: () => openAppPath(`/manufacturing?fromQuotation=${encodeURIComponent(p.id)}`, `sjmr_build_from_${p.id}`, "Manufacturing").then(setOpenMsg).catch(e=>setOpenMsg(e instanceof Error?e.message:"Could not open Manufacturing")) } : null,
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
