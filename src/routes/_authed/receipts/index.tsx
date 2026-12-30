import { plainDiscount } from "@/lib/withholding";
import { Money } from "@/components/money";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Plus, Search } from "lucide-react";
import { useState } from "react";
import { usePausedValue } from "@/lib/use-paused";
import { deleteReceipt, listReceipts } from "@/lib/server/sales";
import { formatCurrency, formatDate } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Button, Input } from "@/components/ui";
import { RowActions } from "@/components/row-actions";
import { TxnLink } from "@/components/doc-ref-link";
import { docWindowKey } from "@/lib/doc-ref";
import { openAppPath, openAppPathReported } from "@/lib/doc-window";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { DataList, useListSort } from "@/components/data-list";
import { countedMoney } from "@/lib/list-show";
import { CustomerHistory } from "@/components/customer-history";
import { childSearchFlag } from "@/lib/ui-prefs";

export const Route = createFileRoute("/_authed/receipts/")({
  validateSearch: (s: Record<string, unknown>): { customerId?: string; view?: "history"; child?: "1" } => ({
    customerId: s.customerId ? String(s.customerId) : undefined,
    view: s.view === "history" ? "history" : undefined,
    child: childSearchFlag(s.child),
  }),
  component: Gate,
});

function Gate() {
  const search = Route.useSearch();
  if (search.view === "history") return <CustomerHistory kind="receipt" customerId={search.customerId || ""} />;
  return <Page />;
}

function Page() {
  const preset = Route.useSearch().customerId || "";
  const [q, setQ] = useState("");
  const pausedQ = usePausedValue(q);
  const [openErr, setOpenErr] = useState("");
  const { can } = useApp();
  const { sortKey, sortDir, onSort } = useListSort("receipts");
  const list = useQuery({
    queryKey: ["receipts", pausedQ, sortKey, sortDir, preset],
    queryFn: () => listReceipts({ data: { q: pausedQ, sortBy: sortKey, sortDir, customerId: preset } }),
  });
  const rows = list.data || [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">Receipts</h1>
        {can("receipts", "add") && (
          <TxnLink to="/receipts/new" href="/receipts/new" windowKey="sjmr_receipt_new" title="New receipt">
            <Button type="button"><Plus className="h-4 w-4" /> New receipt</Button>
          </TxnLink>
        )}
      </div>
      <DataList
        listId="receipts"
        noun={{ one: "receipt", many: "receipts", skipped: "with a bounced or cancelled cheque" }}
        bar={(
          <div className="sjmr-list-search">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
            <Input className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Number, name, city, address, cheque, amount" />
          </div>
        )}
        below={(
          <>
            {openErr ? <p className="text-sm text-danger">{openErr}</p> : null}
            {list.isError ? <p className="text-sm text-danger">{list.error instanceof Error ? list.error.message : "Could not load receipts"}</p> : null}
          </>
        )}
        query={q}
        searchOf={(r) => `${r.receiptNo} ${r.receiptDate} ${r.customerName} ${r.invoiceNo || ""} ${r.paymentMethod} ${r.chequeNo || ""} ${r.amount}`}
        rows={rows}
        phone={{
          date: (r) => r.receiptDate,
          title: (r) => <TxnLink to="/receipts/$id" params={{ id: r.id }} href={`/receipts/${r.id}`} windowKey={docWindowKey("Receipt", r.id)} title="Open receipt" className="text-primary hover:underline">{r.receiptNo}</TxnLink>,
          amount: (r) => <Money value={r.amount} />,
          party: (r) => r.customerName,
          chip: () => ({ text: "RECEIVED", tone: "ok" }),
          note: (r) => `${r.paymentMethod}${r.cashAccount ? ` · ${r.cashAccount}` : ""}${r.invoiceNo ? ` · ${r.invoiceNo}` : ""}`,
        }}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={list.isLoading ? "Loading receipts…" : "No receipts."}
        limitNote={rows.length >= 200 ? "Showing 200 receipts in this order. Search narrows the list. Sort is applied before this limit." : ""}
        columns={[
          {
            key: "doc",
            label: "No",
            lock: true,
            pt: 110,
            minPt: 80,
            maxPt: 180,
            plain: (r) => r.receiptNo,
            sorts: [{ key: "doc", label: "No" }],
            render: (r) => (
              <TxnLink to="/receipts/$id" params={{ id: r.id }} href={`/receipts/${r.id}`} windowKey={docWindowKey("Receipt", r.id)} title="Open receipt" className="font-medium text-primary hover:underline">{r.receiptNo}</TxnLink>
            ),
          },
          { key: "date", label: "Date", pt: 100, minPt: 80, maxPt: 160, plain: (r) => r.receiptDate, sorts: [{ key: "date", label: "Date" }], render: (r) => formatDate(r.receiptDate) },
          { key: "name", label: "Customer", flex: true, pt: 200, minPt: 150, plain: (r) => r.customerName, sorts: [{ key: "customer", label: "Customer" }], title: (r) => r.customerName, render: (r) => r.customerName },
          { key: "method", label: "Method", pt: 120, minPt: 90, maxPt: 180, sorts: [{ key: "method", label: "Method" }], render: (r) => <>{r.paymentMethod}{r.cashAccount ? ` · ${r.cashAccount}` : ""}</> },
          { key: "amount", label: "Amount", align: "right", total: (r) => countedMoney(r.pdcStatus, r.amount), pt: 120, minPt: 90, maxPt: 180, sorts: [{ key: "amount", label: "Amount" }], render: (r) => <Money value={r.amount} /> },
          { key: "discount", label: "Discount", align: "right", pt: 100, hidden: true, sorts: [{ key: "discount", label: "Discount" }], render: (r) => (r.discountAmount > r.whtAmount ? formatCurrency(plainDiscount(r.discountAmount, r.whtAmount)) : "—") },
          { key: "withheld", label: "Tax kept back", align: "right", pt: 90, hidden: true, render: (r) => (r.whtAmount ? formatCurrency(r.whtAmount) : "—") },
          {
            key: "actions",
            label: "Actions",
            align: "right",
            lock: true,
            pt: 140,
            minPt: 60,
            maxPt: 320,
            render: (r) => (
              <RowActions
                asMenu
                menuLabel={`Actions for receipt ${r.receiptNo}`}
                printKind="receipt"
                id={r.id}
                pdfNo={r.receiptNo}
                pdfName={r.customerName}
                canDelete={can("receipts", "delete")}
                onDelete={async () => {
                  const pin = await confirmHiSecDelete(`Delete ${r.receiptNo}?`);
                  if (!pin) return;
                  await deleteReceipt({ data: { id: r.id, hiSecPin: pin } });
                  list.refetch();
                }}
                extras={[
                  { key: "stmt", label: "Customer Statement", onSelect: () => openAppPath(`/reports?tab=cust&customer=${encodeURIComponent(r.customerId)}`, `sjmr_stmt_${r.customerId}`, "Customer statement", true) },
                  { key: "hist", label: "Receipt History", onSelect: () => void openAppPathReported(`/receipts?customerId=${encodeURIComponent(r.customerId)}&view=history`, `sjmr_rcpt_${r.customerId}`, "Receipt history", setOpenErr) },
                ]}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
