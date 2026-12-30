import { RepeatDueNote } from "@/components/repeat-due-note";
import { Money } from "@/components/money";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Plus, Search } from "lucide-react";
import { useState } from "react";
import { usePausedValue } from "@/lib/use-paused";
import { deleteInvoice, listInvoices } from "@/lib/server/sales";
import { ensureDeliveryNote } from "@/lib/server/delivery";
import { formatCurrency, formatDate, localTodayISO } from "@/lib/utils";
import { PhoneFilterBar } from "@/components/phone-list";
import { dueTotal, filterCounts, matchesFilter, docChip, type DocFilter } from "@/lib/phone-list";
import { useApp } from "@/lib/use-app";
import { Badge, Button, Input } from "@/components/ui";
import { RowActions } from "@/components/row-actions";
import { TxnLink } from "@/components/doc-ref-link";
import { DataList, useListSort } from "@/components/data-list";
import { BalanceDue, ListFilter, ListStatus } from "@/components/list-parts";
import { LIST_LIMIT, countedAmount } from "@/lib/list-show";
import { docWindowKey } from "@/lib/doc-ref";
import { openAppPath, openAppPathReported } from "@/lib/doc-window";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { isSuperAdminId } from "@/lib/super-admin";
import { CustomerHistory } from "@/components/customer-history";
import { LOCAL_SENDING, providerApproved, statusTone as submissionTone, statusWords, taxStatusWords, type ProviderDocState } from "@/lib/einvoice-provider";
import { childSearchFlag } from "@/lib/ui-prefs";

export const Route = createFileRoute("/_authed/invoices/")({
  validateSearch: (s: Record<string, unknown>): { customerId?: string; view?: "history"; child?: "1" } => ({
    customerId: s.customerId ? String(s.customerId) : undefined,
    view: s.view === "history" ? "history" : undefined,
    child: childSearchFlag(s.child),
  }),
  component: Gate,
});

function Gate() {
  const search = Route.useSearch();
  if (search.view === "history") return <CustomerHistory kind="invoice" customerId={search.customerId || ""} />;
  return <Page />;
}

type InvoiceSubmission = Pick<ProviderDocState, "provider" | "status" | "taxStatus"> & { accepted: boolean; locked: boolean };

function invoiceSubmissionLabel(state: InvoiceSubmission): string {
  if (state.status === "REPORTED_TO_FTA") return "Reported to FTA";
  if (state.provider === "wafeq" && state.taxStatus === "REPORTED" && ["NOT_APPLICABLE", "REPORTING_ONLY"].includes(state.status)) return "Reported to FTA";
  if (providerApproved(state)) return "Delivered";
  if (state.status === LOCAL_SENDING) return "Sending";
  if (state.accepted && ["SUBMITTED", "QUEUED", "PROCESSING", "SENDING"].includes(state.status)) return "Sent to provider";
  return state.status ? statusWords(state.status) : state.locked ? "Marked as sent" : "Not sent";
}

function Page() {
  const preset = Route.useSearch().customerId || "";
  const [q, setQ] = useState("");
  const pausedQ = usePausedValue(q);
  const [busyDo, setBusyDo] = useState("");
  const [doErr, setDoErr] = useState("");
  const { sortKey, sortDir, onSort } = useListSort("invoices");
  const { can, staff, settings } = useApp();
  const superAdmin = isSuperAdminId(staff?.user_id);
  const list = useQuery({
    queryKey: ["invoices", pausedQ, sortKey, sortDir, preset],
    queryFn: () => listInvoices({ data: { q: pausedQ, sortBy: sortKey, sortDir, customerId: preset } }),
  });
  const all = list.data || [];
  const showEInvoice = settings?.einvoice_enabled === true || all.some(i => i.einvoice.status || i.einvoice.locked);
  // Fix 285: the phone's filter chips (All / Unpaid / Overdue / Paid) and totals
  const [filter, setFilter] = useState<DocFilter>("all");
  const today = localTodayISO();
  const docOf = (i: (typeof all)[number]) => ({ date: i.invoiceDate, balance: Number(i.balance), status: i.status });
  // Fix 859: a full list holds only the first 200 invoices, so the main PC looks for the unpaid, overdue or paid ones among all of them.
  const full = all.length >= LIST_LIMIT;
  const wideOn = full && filter !== "all";
  const wide = useQuery({
    queryKey: ["invoices", "show", filter, today, pausedQ, sortKey, sortDir, preset],
    queryFn: () => listInvoices({ data: { q: pausedQ, sortBy: sortKey, sortDir, customerId: preset, show: filter, today } }),
    enabled: wideOn,
  });
  const refresh = () => {
    void list.refetch();
    if (wideOn) void wide.refetch();
  };
  const rows = filter === "all" ? all : (wideOn ? wide.data || [] : all).filter((i) => matchesFilter(docOf(i), filter, today));
  const counts = filterCounts(all.map(docOf), today);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">Tax invoices</h1>
        {can("invoices", "add") && (
          <TxnLink to="/invoices/new" href="/invoices/new" windowKey="sjmr_invoice_new" title="New invoice">
            <Button type="button"><Plus className="h-4 w-4" /> New invoice</Button>
          </TxnLink>
        )}
      </div>
      <RepeatDueNote />
      <DataList
        listId="invoices"
        noun={{ one: "invoice", many: "invoices" }}
        bar={(
          <>
            <div className="sjmr-list-search">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
              <Input className="pl-9" placeholder="Number, name, item, city, address, phone, amount" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <ListFilter filter={filter} onFilter={setFilter} counts={full ? undefined : counts} noun="invoices" />
          </>
        )}
        below={(
          <>
            <PhoneFilterBar
              filter={filter}
              onFilter={setFilter}
              counts={counts}
              tiles={[
                { label: q ? `${rows.length} found · to collect` : "To collect", value: formatCurrency(dueTotal(rows.map(docOf))) },
                { label: "Overdue", value: formatCurrency(dueTotal(all.filter((i) => matchesFilter(docOf(i), "overdue", today)).map(docOf))), warn: true },
              ]}
            />
            {doErr ? <p className="text-sm text-danger">{doErr}</p> : null}
            {list.isError || (wideOn && wide.isError) ? (
              <div className="flex flex-wrap items-center gap-3 text-sm text-danger">
                <span>{(list.error || wide.error) instanceof Error ? ((list.error || wide.error) as Error).message : "Could not load invoices"}</span>
                <Button type="button" variant="ghost" onClick={refresh}>Retry</Button>
              </div>
            ) : null}
          </>
        )}
        query={q}
        searchOf={(i) => `${i.invoiceNo} ${i.invoiceDate} ${i.customerName} ${i.customerCode || ""} ${i.status} ${i.totalAmount} ${i.balance}`}
        rows={rows}
        phone={{
          date: (i) => i.invoiceDate,
          title: (i) => <TxnLink to="/invoices/$id" params={{ id: i.id }} href={`/invoices/${i.id}`} windowKey={docWindowKey("Invoice", i.id)} title="Open invoice" className="text-primary hover:underline">{i.invoiceNo}</TxnLink>,
          amount: (i) => <Money value={i.totalAmount} />,
          party: (i) => i.customerName,
          chip: (i) => docChip(docOf(i), today),
          note: (i) => showEInvoice ? `E-invoice · ${invoiceSubmissionLabel(i.einvoice)}${i.einvoice.locked ? " · Locked" : ""}` : "",
          due: (i) => (Number(i.balance) > 0.005 && i.status !== "CANCELLED" ? <>Due <Money value={i.balance} /></> : null),
        }}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={list.isLoading || (wideOn && wide.isLoading) ? "Loading invoices…" : list.isError || (wideOn && wide.isError) ? "Invoices could not be loaded. This is not an empty company. See the message above." : filter === "all" ? "No invoices." : `No ${filter} invoices. Press All to see the others.`}
        limitNote={rows.length >= 200 ? "Showing 200 invoices in this order. Search narrows the list. Sort is applied before this limit." : ""}
        columns={[
          {
            key: "invoice",
            label: "Invoice",
            lock: true,
            pt: 100,
            oldPt: 110,
            minPt: 80,
            maxPt: 180,
            plain: (i) => i.invoiceNo,
            sorts: [{ key: "invoice", label: "Invoice" }],
            render: (i) => (
              <>
                <TxnLink to="/invoices/$id" params={{ id: i.id }} href={`/invoices/${i.id}`} windowKey={docWindowKey("Invoice", i.id)} title="Open invoice" className="font-medium text-primary hover:underline">{i.invoiceNo}</TxnLink>
                {i.proformaNo ? <div className="text-[11px] text-muted">From Proforma: {i.proformaNo}</div> : null}
              </>
            ),
          },
          { key: "date", label: "Date", pt: 90, oldPt: 100, minPt: 80, maxPt: 160, plain: (i) => i.invoiceDate, sorts: [{ key: "date", label: "Date" }], render: (i) => formatDate(i.invoiceDate) },
          { key: "name", label: "Customer", flex: true, pt: 220, minPt: 120, plain: (i) => i.customerName, sorts: [{ key: "customer", label: "Customer" }], title: (i) => i.customerName, render: (i) => i.customerName },
          { key: "total", label: "Total", align: "right", total: (i) => countedAmount(i.status, i.totalAmount), pt: 105, oldPt: 120, minPt: 90, maxPt: 180, sorts: [{ key: "total", label: "Total" }], render: (i) => <Money value={i.totalAmount} /> },
          { key: "balance", label: "Balance", align: "right", total: (i) => countedAmount(i.status, i.balance), pt: 105, oldPt: 120, minPt: 90, maxPt: 180, sorts: [{ key: "balance", label: "Balance" }], render: (i) => <BalanceDue value={i.balance} /> },
          { key: "status", label: "Status", pt: 115, oldPt: 120, minPt: 90, maxPt: 180, plain: (i) => i.status, sorts: [{ key: "status", label: "Status" }], render: (i) => <ListStatus status={i.status} late={docOf(i)} today={today} /> },
          ...(showEInvoice ? [{
            key: "einvoice",
            label: "E-invoice",
            pt: 105,
            oldPt: 155,
            minPt: 90,
            maxPt: 240,
            plain: (i: (typeof all)[number]) => invoiceSubmissionLabel(i.einvoice),
            render: (i: (typeof all)[number]) => (
              <div title={[statusWords(i.einvoice.status), taxStatusWords(i.einvoice.taxStatus)].filter(Boolean).join(" · ")}>
                <Badge tone={providerApproved(i.einvoice) || i.einvoice.locked ? "success" : submissionTone(i.einvoice.status) === "bad" ? "danger" : i.einvoice.accepted ? "primary" : "muted"}>{invoiceSubmissionLabel(i.einvoice)}</Badge>
                {i.einvoice.locked ? <div className="text-[11px] text-muted">Locked</div> : null}
              </div>
            ),
          }] : []),
          {
            key: "actions",
            label: "Actions",
            align: "right",
            lock: true,
            pt: 140,
            minPt: 60,
            maxPt: 320,
            render: (i) => (
              <RowActions
                asMenu
                menuLabel={`Actions for invoice ${i.invoiceNo}`}
                printKind="invoice"
                id={i.id}
                pdfNo={i.invoiceNo}
                pdfName={i.customerName}
                canDelete={
                  can("invoices", "delete") &&
                  !i.lockedByTransaction &&
                  !i.einvoice.locked &&
                  (superAdmin || i.isLastInvoice)
                }
                onDelete={async () => {
                  const pin = await confirmHiSecDelete(`Delete ${i.invoiceNo}?`, staff?.role);
                  if (!pin) return;
                  await deleteInvoice({ data: { id: i.id, hiSecPin: pin } });
                  refresh();
                }}
                extras={[
                  can("receipts", "add") && Number(i.balance) > 0.005
                    ? {
                        key: "receipt",
                        label: "Receipt",
                        onSelect: () => openAppPath(
                          `/receipts/new?customerId=${encodeURIComponent(i.customerId)}&invoiceId=${encodeURIComponent(i.id)}`,
                          `sjmr_rcptnew_${i.id}`,
                          "New receipt",
                          true,
                        ),
                      }
                    : null,
                  {
                    key: "dl",
                    label: busyDo === i.id ? "Opening…" : "Dl Note",
                    disabled: busyDo === i.id,
                    title: `Delivery Note ${i.invoiceNo}`,
                    onSelect: async () => {
                      setBusyDo(i.id);
                      setDoErr("");
                      try {
                        const r = await ensureDeliveryNote({ data: { invoiceId: i.id } });
                        const message = await openAppPath(`/delivery-notes/${r.id}`, docWindowKey("DeliveryNote", r.id), `Delivery Note ${i.invoiceNo}`, true);
                        if (message) setDoErr(message);
                      } catch (e) {
                        setDoErr(e instanceof Error ? e.message : "Could not open the delivery note.");
                      } finally {
                        setBusyDo("");
                      }
                    },
                  },
                  {
                    key: "dup",
                    label: "Duplicate Invoice",
                    onSelect: async () => {
                      const message = await openAppPath(
                        `/invoices/new?duplicate=${encodeURIComponent(i.id)}`,
                        `sjmr_dup_${i.id}_${Date.now()}`,
                        `Duplicate ${i.invoiceNo}`,
                        true,
                      );
                      if (message) setDoErr(message);
                    },
                  },
                  settings?.repeat_invoices_on === true && can("invoices", "add") && i.status !== "CANCELLED" ? {
                    key: "repeat",
                    label: "Repeat This Invoice",
                    onSelect: () => void openAppPathReported(`/repeat-invoices?from=${encodeURIComponent(i.id)}`, "sjmr_repeat_invoices", "Repeating invoices", setDoErr),
                  } : null,
                  {
                    key: "stmt",
                    label: "Customer Statement",
                    onSelect: () => openAppPath(`/reports?tab=cust&customer=${encodeURIComponent(i.customerId)}`, `sjmr_stmt_${i.customerId}`, "Customer statement", true),
                  },
                  {
                    key: "invhist",
                    label: "Invoice History",
                    onSelect: () => void openAppPathReported(`/invoices?customerId=${encodeURIComponent(i.customerId)}&view=history`, `sjmr_invhist_${i.customerId}`, "Invoice history", setDoErr),
                  },
                  {
                    key: "rcpthist",
                    label: "Receipt History",
                    onSelect: () => void openAppPathReported(`/receipts?customerId=${encodeURIComponent(i.customerId)}&view=history`, `sjmr_rcpthist_${i.customerId}`, "Receipt history", setDoErr),
                  },
                ]}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
