import { plainDiscount } from "@/lib/withholding";
import { Money } from "@/components/money";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Plus, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { usePausedValue } from "@/lib/use-paused";
import { deleteVendorPayment, listVendorPayments } from "@/lib/server/purchases";
import { formatCurrency, formatDate } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Button, Input } from "@/components/ui";
import { RowActions } from "@/components/row-actions";
import { TxnLink } from "@/components/doc-ref-link";
import { docWindowKey } from "@/lib/doc-ref";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { isChequeMethod } from "@/lib/cheque-desc";
import { openChequePrint } from "@/lib/cheque-print";
import { openAppPath } from "@/lib/doc-window";
import { DataList, useListSort } from "@/components/data-list";
import { countedMoney } from "@/lib/list-show";
import { childSearchFlag } from "@/lib/ui-prefs";

type Search = { purchaseId?: string; supplierId?: string; listSupplier?: string; child?: "1" };

export const Route = createFileRoute("/_authed/vendor-payments/")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    purchaseId: s.purchaseId ? String(s.purchaseId) : undefined,
    supplierId: s.supplierId ? String(s.supplierId) : undefined,
    listSupplier: s.listSupplier ? String(s.listSupplier) : undefined,
    child: childSearchFlag(s.child),
  }),
  component: Page,
});

function Page() {
  const { purchaseId, supplierId, listSupplier, child } = Route.useSearch();
  const nav = useNavigate();
  const { can } = useApp();
  const [q, setQ] = useState("");
  const pausedQ = usePausedValue(q);
  const { sortKey, sortDir, onSort } = useListSort("vendor-payments");
  const list = useQuery({
    queryKey: ["vp", pausedQ, sortKey, sortDir, listSupplier || ""],
    queryFn: () => listVendorPayments({ data: { q: pausedQ, sortBy: sortKey, sortDir, listSupplier: listSupplier || "" } }),
  });
  const rows = list.data || [];

  const allowed = can("vendorPayments", "add");
  useEffect(() => {
    if (!allowed) return;
    if (!purchaseId && !supplierId) return;
    void nav({
      to: "/vendor-payments/new",
      search: { purchaseId, supplierId, child },
      replace: true,
    });
  }, [allowed, purchaseId, supplierId, child, nav]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">Payment list</h1>
        {can("vendorPayments", "add") ? (
          <TxnLink to="/vendor-payments/new" href="/vendor-payments/new" windowKey="sjmr_payment_new" title="New payment">
            <Button type="button"><Plus className="h-4 w-4" /> New payment</Button>
          </TxnLink>
        ) : null}
      </div>
      <DataList
        listId="vendor-payments"
        noun={{ one: "payment", many: "payments", skipped: "with a bounced or cancelled cheque" }}
        bar={(
          <div className="sjmr-list-search">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
            <Input className="pl-9" placeholder="Number, name, city, address, cheque, amount" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        )}
        below={(
          <>
            {list.isError ? <p className="text-sm text-danger">{list.error instanceof Error ? list.error.message : "Could not load payments"}</p> : null}
          </>
        )}
        query={q}
        searchOf={(p) => `${p.paymentNo} ${p.paymentDate} ${p.supplierName} ${p.supplierInvNo || ""} ${p.chequeNo || ""} ${p.amount}`}
        rows={rows}
        phone={{
          date: (p) => p.paymentDate,
          title: (p) => <TxnLink to="/vendor-payments/$id" params={{ id: p.id }} href={`/vendor-payments/${p.id}`} windowKey={docWindowKey("VendorPayment", p.id)} title="Open payment" className="text-primary hover:underline">{p.paymentNo}</TxnLink>,
          amount: (p) => <Money value={p.amount} />,
          party: (p) => p.supplierName,
          chip: () => ({ text: "PAID", tone: "ok" }),
          note: (p) => `${p.paymentMethod || ""}${p.chequeNo ? ` · cheque ${p.chequeNo}` : ""}${p.supplierInvNo ? ` · ${p.supplierInvNo}` : ""}`.replace(/^ · /, ""),
        }}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={list.isLoading ? "Loading payments…" : "No vendor payments yet. Record one, then Print, PDF and Delete appear on the row."}
        limitNote={rows.length >= 200 ? "Showing 200 payments in this order. Search narrows the list. Sort is applied before this limit." : ""}
        columns={[
          {
            key: "doc",
            label: "No",
            lock: true,
            pt: 110,
            minPt: 80,
            maxPt: 180,
            plain: (p) => p.paymentNo,
            sorts: [{ key: "doc", label: "No" }],
            render: (p) => (
              <TxnLink to="/vendor-payments/$id" params={{ id: p.id }} href={`/vendor-payments/${p.id}`} windowKey={docWindowKey("VendorPayment", p.id)} title="Open payment" className="font-medium text-primary hover:underline">{p.paymentNo}</TxnLink>
            ),
          },
          { key: "date", label: "Date", pt: 100, minPt: 80, maxPt: 160, plain: (p) => p.paymentDate, sorts: [{ key: "date", label: "Date" }], render: (p) => formatDate(p.paymentDate) },
          { key: "name", label: "Vendor", flex: true, pt: 200, minPt: 150, plain: (p) => p.supplierName, sorts: [{ key: "vendor", label: "Vendor" }], title: (p) => p.supplierName, render: (p) => p.supplierName },
          { key: "amount", label: "Amount", align: "right", total: (p) => countedMoney(p.pdcStatus, p.amount), pt: 120, minPt: 90, maxPt: 180, sorts: [{ key: "amount", label: "Amount" }], render: (p) => <Money value={p.amount} /> },
          { key: "discount", label: "Discount", align: "right", pt: 80, hidden: true, sorts: [{ key: "discount", label: "Discount" }], render: (p) => (p.discountAmount > p.whtAmount ? formatCurrency(plainDiscount(p.discountAmount, p.whtAmount)) : "—") },
          { key: "withheld", label: "Tax kept back", align: "right", pt: 90, hidden: true, render: (p) => (p.whtAmount ? formatCurrency(p.whtAmount) : "—") },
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
                menuLabel={`Actions for payment ${p.paymentNo}`}
                printKind="payment"
                id={p.id}
                pdfNo={p.paymentNo}
                pdfName={p.supplierName}
                canDelete={can("vendorPayments", "delete")}
                onDelete={async () => {
                  const pin = await confirmHiSecDelete(`Delete ${p.paymentNo}?`);
                  if (!pin) return;
                  await deleteVendorPayment({ data: { id: p.id, hiSecPin: pin } });
                  list.refetch();
                }}
                extras={[
                  isChequeMethod(p.paymentMethod) && (can("vendorPayments", "add") || can("vendorPayments", "edit"))
                    ? { key: "chq", label: "Print Cheque", onSelect: () => openChequePrint({ paymentId: p.id }) }
                    : null,
                  { key: "stmt", label: "Vendor Statement", onSelect: () => openAppPath(`/reports?tab=supp&supplier=${encodeURIComponent(p.supplierId)}`, `sjmr_vstmt_${p.supplierId}`, "Vendor statement", true) },
                  { key: "hist", label: "Payment History", onSelect: () => openAppPath(`/vendor-payments?listSupplier=${encodeURIComponent(p.supplierId)}`, `sjmr_vhist_${p.supplierId}`, "Payment history", true) },
                ]}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
