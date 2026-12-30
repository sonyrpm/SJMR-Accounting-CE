import { Money } from "@/components/money";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Plus, Search } from "lucide-react";
import { useState } from "react";
import { usePausedValue } from "@/lib/use-paused";
import { deletePurchase, listPurchases } from "@/lib/server/purchases";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { formatCurrency, formatDate, localTodayISO } from "@/lib/utils";
import { PhoneFilterBar } from "@/components/phone-list";
import { dueTotal, filterCounts, matchesFilter, docChip, type DocFilter } from "@/lib/phone-list";
import { Button, Input } from "@/components/ui";
import { rowDeleteAllowed } from "@/lib/delete-visibility";
import { RowMenu } from "@/components/row-menu";
import { TxnLink } from "@/components/doc-ref-link";
import { DataList, useListSort } from "@/components/data-list";
import { ListFilter, ListStatus } from "@/components/list-parts";
import { LIST_LIMIT, countedAmount } from "@/lib/list-show";
import { docWindowKey } from "@/lib/doc-ref";
import { openAppPath } from "@/lib/doc-window";
import { useApp } from "@/lib/use-app";
import { supplierBillLabel } from "@/lib/supplier-bill";
import { childSearchFlag } from "@/lib/ui-prefs";

export const Route = createFileRoute("/_authed/purchases/")({
  validateSearch: (s: Record<string, unknown>): { supplierId?: string; child?: "1" } => ({
    supplierId: s.supplierId ? String(s.supplierId) : undefined,
    child: childSearchFlag(s.child),
  }),
  component: Page,
});

function Page() {
  const { can, settings } = useApp();
  const preset = Route.useSearch().supplierId || "";
  const { sortKey, sortDir, onSort } = useListSort("purchases");
  const [q, setQ] = useState("");
  const pausedQ = usePausedValue(q);
  const list = useQuery({
    queryKey: ["purchases", pausedQ, sortKey, sortDir, preset],
    queryFn: () => listPurchases({ data: { q: pausedQ, sortBy: sortKey, sortDir, supplierId: preset } }),
  });
  const all = list.data || [];
  // Fix 287: the phone's filter chips (All / Unpaid / Overdue / Paid) and totals
  const [filter, setFilter] = useState<DocFilter>("all");
  const today = localTodayISO();
  const docOf = (p: (typeof all)[number]) => ({ date: p.purchaseDate, balance: Number(p.balance), status: p.status });
  // Fix 859: a full list holds only the first 200 bills, so the main PC looks for the unpaid, overdue or paid ones among all of them.
  const full = all.length >= LIST_LIMIT;
  const wideOn = full && filter !== "all";
  const wide = useQuery({
    queryKey: ["purchases", "show", filter, today, pausedQ, sortKey, sortDir, preset],
    queryFn: () => listPurchases({ data: { q: pausedQ, sortBy: sortKey, sortDir, supplierId: preset, show: filter, today } }),
    enabled: wideOn,
  });
  const refresh = () => {
    void list.refetch();
    if (wideOn) void wide.refetch();
  };
  const rows = filter === "all" ? all : (wideOn ? wide.data || [] : all).filter((p) => matchesFilter(docOf(p), filter, today));
  const counts = filterCounts(all.map(docOf), today);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">Purchase bills</h1>
        <TxnLink to="/purchases/new" href="/purchases/new" windowKey="sjmr_purchase_new" title="New purchase bill">
          <Button type="button"><Plus className="h-4 w-4" /> New bill</Button>
        </TxnLink>
      </div>
      <DataList
        listId="purchases"
        noun={{ one: "bill", many: "bills" }}
        bar={(
          <>
            <div className="sjmr-list-search">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
              <Input
                className="pl-9"
                placeholder="Bill, name, item, city, address, phone, amount"
                title="You can also search a date or a status"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            <ListFilter filter={filter} onFilter={setFilter} counts={full ? undefined : counts} noun="bills" />
          </>
        )}
        below={(
          <>
            <PhoneFilterBar
              filter={filter}
              onFilter={setFilter}
              counts={counts}
              tiles={[
                { label: q ? `${rows.length} found · to pay` : "To pay", value: formatCurrency(dueTotal(rows.map(docOf))) },
                { label: "Overdue", value: formatCurrency(dueTotal(all.filter((p) => matchesFilter(docOf(p), "overdue", today)).map(docOf))), warn: true },
              ]}
            />
            {list.isError ? <p className="text-sm text-danger">{list.error instanceof Error ? list.error.message : "Could not load bills"}</p> : null}
          </>
        )}
        query={q}
        searchOf={(p) => `${p.supplierInvNo || ""} ${p.purchaseDate} ${p.supplierName} ${p.status} ${p.totalAmount}`}
        rows={rows}
        phone={{
          date: (p) => p.purchaseDate,
          title: (p) => <TxnLink to="/purchases/$id" params={{ id: p.id }} href={`/purchases/${p.id}`} windowKey={docWindowKey("Purchase", p.id)} title="Open purchase" className="text-primary hover:underline">{supplierBillLabel(p.supplierInvNo)}</TxnLink>,
          amount: (p) => <Money value={p.totalAmount} />,
          party: (p) => p.supplierName,
          chip: (p) => docChip(docOf(p), today),
          due: (p) => (Number(p.balance) > 0.005 && p.status !== "CANCELLED" ? <>Due <Money value={p.balance} /></> : null),
        }}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={list.isLoading || (wideOn && wide.isLoading) ? "Loading bills…" : wideOn && wide.isError ? "The bills could not be loaded. Press the button again." : filter === "all" ? "No purchase bills." : `No ${filter} bills. Press All to see the others.`}
        limitNote={rows.length >= 200 ? "Showing 200 bills in this order. Sort is applied before this limit." : ""}
        columns={[
          {
            key: "bill",
            label: "Supplier invoice",
            lock: true,
            pt: 110,
            minPt: 88,
            maxPt: 180,
            plain: (p) => supplierBillLabel(p.supplierInvNo),
            sorts: [{ key: "bill", label: "Supplier invoice" }],
            render: (p) => {
              const label = supplierBillLabel(p.supplierInvNo);
              const missing = !String(p.supplierInvNo || "").trim();
              return (
                <TxnLink to="/purchases/$id" params={{ id: p.id }} href={`/purchases/${p.id}`} windowKey={docWindowKey("Purchase", p.id)} title={missing ? "Supplier invoice not recorded" : "Open purchase"} className="font-medium text-primary hover:underline">{label}</TxnLink>
              );
            },
          },
          { key: "date", label: "Date", pt: 100, minPt: 80, maxPt: 160, plain: (p) => p.purchaseDate, sorts: [{ key: "date", label: "Date" }], render: (p) => formatDate(p.purchaseDate) },
          { key: "name", label: "Vendor", flex: true, pt: 220, minPt: 160, plain: (p) => p.supplierName, sorts: [{ key: "vendor", label: "Vendor" }], title: (p) => p.supplierName, render: (p) => p.supplierName },
          { key: "total", label: "Total", align: "right", total: (p) => countedAmount(p.status, p.totalAmount), pt: 120, minPt: 90, maxPt: 180, sorts: [{ key: "total", label: "Total" }], render: (p) => <Money value={p.totalAmount} /> },
          { key: "status", label: "Status", pt: 120, minPt: 90, maxPt: 180, sorts: [{ key: "status", label: "Status" }], render: (p) => <ListStatus status={p.status} late={docOf(p)} today={today} /> },
          {
            key: "actions",
            label: "Actions",
            align: "right",
            lock: true,
            pt: 120,
            minPt: 60,
            maxPt: 320,
            render: (p) => (
              <RowMenu
                label={`Actions for bill ${supplierBillLabel(p.supplierInvNo)}`}
                items={[
                  can("vendorPayments", "add") && p.status !== "PAID" && p.status !== "CANCELLED"
                    ? {
                        key: "pay",
                        label: "Payment",
                        onSelect: () => openAppPath(`/vendor-payments/new?purchaseId=${encodeURIComponent(p.id)}`, docWindowKey("VendorPayment", `new-${p.id}`), "New payment", true),
                      }
                    : null,
                  { key: "stmt", label: "Vendor Statement", onSelect: () => openAppPath(`/reports?tab=supp&supplier=${encodeURIComponent(p.supplierId)}`, `sjmr_vstmt_${p.supplierId}`, "Vendor statement", true) },
                  { key: "ph", label: "Purchase History", onSelect: () => openAppPath(`/purchases?supplierId=${encodeURIComponent(p.supplierId)}`, `sjmr_phist_${p.supplierId}`, "Purchase history", true) },
                  { key: "vh", label: "Payment History", onSelect: () => openAppPath(`/vendor-payments?listSupplier=${encodeURIComponent(p.supplierId)}`, `sjmr_vhist_${p.supplierId}`, "Payment history", true) },
                  rowDeleteAllowed(can, settings, "purchases")
                    ? {
                        key: "del",
                        label: "Delete",
                        destructive: true,
                        onSelect: async () => {
                          const pin = await confirmHiSecDelete(`Delete supplier invoice ${supplierBillLabel(p.supplierInvNo)}?`);
                          if (!pin) return;
                          await deletePurchase({ data: { id: p.id, hiSecPin: pin } });
                          refresh();
                        },
                      }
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
