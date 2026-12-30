import { Money } from "@/components/money";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { DataList, useListSort } from "@/components/data-list";
import { TxnLink } from "@/components/doc-ref-link";
import { Badge, Button, Input, statusTone } from "@/components/ui";
import { docWindowKey } from "@/lib/doc-ref";
import { openAppPath } from "@/lib/doc-window";
import { listInvoiceHistory, listReceiptHistory } from "@/lib/server/customer-history";
import { printHtml } from "@/lib/report-export";
import { tablePack } from "@/lib/report-tables";
import { saveReportPdf } from "@/lib/pdf-service";
import { PrintAtOfficeButton } from "@/components/print-at-office";
import { useApp } from "@/lib/use-app";
import { formatCurrency, formatDate } from "@/lib/utils";

function companyOf(settings: ReturnType<typeof useApp>["settings"], name: string) {
  return { company_name: name, address: settings?.address, phone: settings?.phone, email: settings?.email, vat_trn: settings?.vat_trn, logo_url: settings?.logo_url };
}

function HistoryChrome({
  heading,
  who,
  ready,
  q,
  setQ,
  from,
  setFrom,
  to,
  setTo,
  onPrint,
  onPdf,
  onRefresh,
  office,
  children,
}: {
  heading: string;
  who: string;
  ready: boolean;
  q: string;
  setQ: (value: string) => void;
  from: string;
  setFrom: (value: string) => void;
  to: string;
  setTo: (value: string) => void;
  onPrint: () => void;
  onPdf: () => void;
  onRefresh: () => void;
  office?: ReactNode;
  children: ReactNode;
}) {
  const [closeNote, setCloseNote] = useState("");
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold">{heading}</h1>
          <p className="text-sm text-muted">{ready ? who : "One customer only. This screen does not change the books."}</p>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="secondary" disabled={!ready} onClick={onPrint}>Print</Button>
          {office}
          <Button type="button" variant="secondary" disabled={!ready} onClick={onPdf}>PDF</Button>
          <Button type="button" variant="secondary" onClick={onRefresh}>Refresh</Button>
          <Button type="button" variant="secondary" onClick={() => {
            window.close();
            window.setTimeout(() => setCloseNote("Close this tab. The list you opened this from is unchanged."), 250);
          }}>Close</Button>
        </div>
      </div>
      {closeNote ? <p className="text-sm text-muted">{closeNote}</p> : null}
      <div className="grid gap-2 sm:grid-cols-[1fr_10rem_10rem]">
        <Input value={q} onChange={(event) => setQ(event.target.value)} placeholder="Search this history" />
        <Input type="date" value={from} onChange={(event) => setFrom(event.target.value)} aria-label="From date" />
        <Input type="date" value={to} onChange={(event) => setTo(event.target.value)} aria-label="To date" />
      </div>
      {children}
    </div>
  );
}

function officePage(html: string) {
  if (!html) return "";
  if (/invoice-a4/i.test(html)) return html;
  if (/<body[^>]*>/i.test(html)) {
    return html.replace(/<body([^>]*)>/i, `<body$1><div class="invoice-a4">`).replace(/<\/body>/i, `</div></body>`);
  }
  return `<!doctype html><html><body><div class="invoice-a4">${html}</div></body></html>`;
}

function useHistoryFilters() {
  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  return { q, setQ, from, setFrom, to, setTo };
}

function InvoiceHistory({ customerId }: { customerId: string }) {
  const { settings } = useApp();
  const filters = useHistoryFilters();
  const { sortKey, sortDir, onSort } = useListSort("invoice-history");
  const query = useQuery({
    queryKey: ["invoice-history", customerId, filters.q, filters.from, filters.to, sortKey, sortDir],
    queryFn: () => listInvoiceHistory({ data: { customerId, q: filters.q, from: filters.from, to: filters.to, sortBy: sortKey, sortDir } }),
  });
  const data = query.data;
  const who = data ? `${data.customer.code} · ${data.customer.name}` : "Customer";
  const company = settings?.company_name || "SJMR Accounting";
  const [pdfNote, setPdfNote] = useState("");
  // Fix 746: the history prints through the common report platform (columns set in Settings > Report design)
  function reportBody() {
    if (!data) return "";
    return tablePack({
      reportKey: "invoice-history",
      title: "Invoice history",
      basis: `${who}. Inactive invoices are shown and left out of the total.`,
      company: companyOf(settings, company),
      currency: settings?.currency || "AED",
      rows: data.rows.map((row) => ({ no: row.invoiceNo, date: row.invoiceDate, customer: row.customerName, total: row.totalAmount, paid: row.paidAmount, balance: row.balance, status: row.inactive ? `${row.status} (inactive)` : row.status })),
      totals: { no: "Active total", total: data.totals.total, paid: data.totals.paid, balance: data.totals.balance, status: String(data.activeCount) },
      excel: { name: "Invoice history", file: `Invoice-history-${data.customer.code}` },
    }).fullHtml;
  }
  function printReport() {
    if (!data) return;
    printHtml("Invoice history", reportBody());
  }
  async function pdfReport() {
    if (!data) return;
    setPdfNote("Saving PDF…");
    const res = await saveReportPdf({ filename: `Invoice-history-${data.customer.code}.pdf`, html: reportBody(), module: "InvoiceHistory" });
    setPdfNote(res.ok ? "PDF saved." : res.error || "Could not create PDF");
  }
  return (
    <HistoryChrome heading="Invoice history" who={who} ready={Boolean(data)} q={filters.q} setQ={filters.setQ} from={filters.from} setFrom={filters.setFrom} to={filters.to} setTo={filters.setTo} onPrint={printReport} onPdf={() => void pdfReport()} onRefresh={() => void query.refetch()} office={<PrintAtOfficeButton kind="statement" id={customerId} docNo="Invoice history" html={data ? officePage(reportBody()) : undefined} disabled={!data} />}>
      {pdfNote ? <p className="text-sm text-muted">{pdfNote}</p> : null}
      {query.isError ? <p className="text-sm text-danger">{query.error instanceof Error ? query.error.message : "Could not open history"}</p> : null}
      <DataList
        listId="invoice-history"
        query={filters.q}
        rows={data?.rows || []}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={query.isLoading ? "Loading invoice history…" : "No invoices for this customer."}
        searchOf={(row) => `${row.invoiceNo} ${row.invoiceDate} ${row.customerName} ${row.status} ${row.totalAmount} ${row.paidAmount} ${row.balance}`}
        columns={[
          { key: "invoice", label: "Invoice No", lock: true, pt: 110, minPt: 80, maxPt: 180, plain: (row) => row.invoiceNo, sorts: [{ key: "invoice", label: "Invoice No" }], render: (row) => <TxnLink to="/invoices/$id" params={{ id: row.id }} href={`/invoices/${row.id}`} windowKey={docWindowKey("Invoice", row.id)} title="Open invoice" className="font-medium text-primary hover:underline">{row.invoiceNo}</TxnLink> },
          { key: "date", label: "Date", pt: 100, minPt: 80, maxPt: 160, plain: (row) => row.invoiceDate, sorts: [{ key: "date", label: "Date" }], render: (row) => formatDate(row.invoiceDate) },
          { key: "name", label: "Customer", flex: true, pt: 220, minPt: 160, plain: (row) => row.customerName, sorts: [{ key: "customer", label: "Customer" }], render: (row) => row.customerName },
          { key: "total", label: "Total", align: "right", pt: 120, minPt: 90, maxPt: 180, sorts: [{ key: "total", label: "Total" }], render: (row) => <Money value={row.totalAmount} /> },
          { key: "paid", label: "Paid", align: "right", pt: 120, minPt: 90, maxPt: 180, sorts: [{ key: "paid", label: "Paid" }], render: (row) => <Money value={row.paidAmount} /> },
          { key: "balance", label: "Balance", align: "right", pt: 120, minPt: 90, maxPt: 180, sorts: [{ key: "balance", label: "Balance" }], render: (row) => <Money value={row.balance} /> },
          { key: "status", label: "Status", pt: 120, minPt: 90, maxPt: 180, plain: (row) => row.status, sorts: [{ key: "status", label: "Status" }], render: (row) => <Badge tone={row.inactive ? "muted" : statusTone(row.status)}>{row.inactive ? `${row.status} · inactive` : row.status.replaceAll("_", " ")}</Badge> },
        ]}
      />
      {data ? <p className="text-sm text-muted">{data.count} row{data.count === 1 ? "" : "s"}. Active {data.activeCount}. Total {formatCurrency(data.totals.total)} · Paid {formatCurrency(data.totals.paid)} · Balance {formatCurrency(data.totals.balance)}. Inactive rows stay visible and are not in these totals.</p> : null}
    </HistoryChrome>
  );
}

function ReceiptHistory({ customerId }: { customerId: string }) {
  const { settings } = useApp();
  const filters = useHistoryFilters();
  const [openAlloc, setOpenAlloc] = useState("");
  const { sortKey, sortDir, onSort } = useListSort("receipt-history");
  const query = useQuery({
    queryKey: ["receipt-history", customerId, filters.q, filters.from, filters.to, sortKey, sortDir],
    queryFn: () => listReceiptHistory({ data: { customerId, q: filters.q, from: filters.from, to: filters.to, sortBy: sortKey, sortDir } }),
  });
  const data = query.data;
  const who = data ? `${data.customer.code} · ${data.customer.name}` : "Customer";
  const company = settings?.company_name || "SJMR Accounting";
  const [pdfNote, setPdfNote] = useState("");
  function reportBody() {
    if (!data) return "";
    return tablePack({
      reportKey: "receipt-history",
      title: "Receipt history",
      basis: `${who}. Inactive receipts are shown and left out of the total.`,
      company: companyOf(settings, company),
      currency: settings?.currency || "AED",
      rows: data.rows.map((row) => ({ no: row.receiptNo, date: row.receiptDate, customer: row.customerName, amount: row.amount, method: row.paymentMethod, account: row.cashAccount, reference: row.reference, status: row.inactive ? `${row.status} (inactive)` : row.status })),
      totals: { no: "Active total", amount: data.totals.amount, status: String(data.activeCount) },
      excel: { name: "Receipt history", file: `Receipt-history-${data.customer.code}` },
    }).fullHtml;
  }
  function printReport() {
    if (!data) return;
    printHtml("Receipt history", reportBody());
  }
  async function pdfReport() {
    if (!data) return;
    setPdfNote("Saving PDF…");
    const res = await saveReportPdf({ filename: `Receipt-history-${data.customer.code}.pdf`, html: reportBody(), module: "ReceiptHistory" });
    setPdfNote(res.ok ? "PDF saved." : res.error || "Could not create PDF");
  }
  return (
    <HistoryChrome heading="Receipt history" who={who} ready={Boolean(data)} q={filters.q} setQ={filters.setQ} from={filters.from} setFrom={filters.setFrom} to={filters.to} setTo={filters.setTo} onPrint={printReport} onPdf={() => void pdfReport()} onRefresh={() => void query.refetch()} office={<PrintAtOfficeButton kind="statement" id={customerId} docNo="Receipt history" html={data ? officePage(reportBody()) : undefined} disabled={!data} />}>
      {pdfNote ? <p className="text-sm text-muted">{pdfNote}</p> : null}
      {query.isError ? <p className="text-sm text-danger">{query.error instanceof Error ? query.error.message : "Could not open history"}</p> : null}
      <DataList
        listId="receipt-history"
        query={filters.q}
        rows={data?.rows || []}
        sortKey={sortKey}
        sortDir={sortDir}
        onSort={onSort}
        empty={query.isLoading ? "Loading receipt history…" : "No receipts for this customer."}
        searchOf={(row) => `${row.receiptNo} ${row.receiptDate} ${row.customerName} ${row.paymentMethod} ${row.cashAccount} ${row.reference} ${row.status} ${row.amount}`}
        columns={[
          { key: "doc", label: "Receipt No", lock: true, pt: 110, minPt: 80, maxPt: 180, plain: (row) => row.receiptNo, sorts: [{ key: "doc", label: "Receipt No" }], render: (row) => <TxnLink to="/receipts/$id" params={{ id: row.id }} href={`/receipts/${row.id}`} windowKey={docWindowKey("Receipt", row.id)} title="Open receipt" className="font-medium text-primary hover:underline">{row.receiptNo}</TxnLink> },
          { key: "date", label: "Date", pt: 100, minPt: 80, maxPt: 160, plain: (row) => row.receiptDate, sorts: [{ key: "date", label: "Date" }], render: (row) => formatDate(row.receiptDate) },
          { key: "name", label: "Customer", flex: true, pt: 220, minPt: 160, plain: (row) => row.customerName, sorts: [{ key: "customer", label: "Customer" }], render: (row) => row.customerName },
          { key: "amount", label: "Amount", align: "right", pt: 120, minPt: 90, maxPt: 180, sorts: [{ key: "amount", label: "Amount" }], render: (row) => <Money value={row.amount} /> },
          { key: "method", label: "Payment Method", pt: 120, minPt: 90, maxPt: 180, plain: (row) => row.paymentMethod, sorts: [{ key: "method", label: "Payment Method" }], render: (row) => row.paymentMethod },
          { key: "account", label: "Cash/Bank Account", pt: 120, minPt: 90, maxPt: 200, plain: (row) => row.cashAccount, sorts: [{ key: "account", label: "Cash/Bank Account" }], render: (row) => row.cashAccount || "—" },
          { key: "reference", label: "Reference", pt: 120, minPt: 80, maxPt: 200, plain: (row) => row.reference, sorts: [{ key: "reference", label: "Reference" }], render: (row) => row.reference || "—" },
          { key: "status", label: "Status", pt: 120, minPt: 90, maxPt: 180, plain: (row) => row.status, sorts: [{ key: "status", label: "Status" }], render: (row) => (
            <div className="space-y-1">
              <Badge tone={row.inactive ? "muted" : "success"}>{row.inactive ? `${row.status} · inactive` : row.status}</Badge>
              {row.allocations.length ? (
                <button type="button" className="block text-xs text-primary" onClick={() => setOpenAlloc((cur) => cur === row.id ? "" : row.id)}>
                  {openAlloc === row.id ? "Hide allocation" : "Allocation"}
                </button>
              ) : null}
              {openAlloc === row.id ? row.allocations.map((line) => (
                <button key={line.invoiceId} type="button" className="block text-left text-xs text-primary" onClick={() => void openAppPath(`/invoices/${line.invoiceId}`, docWindowKey("Invoice", line.invoiceId), line.invoiceNo || "Invoice", true)}>
                  {line.invoiceNo || "Invoice"} · {formatCurrency(line.amount)}
                </button>
              )) : null}
            </div>
          ) },
        ]}
      />
      {data ? <p className="text-sm text-muted">{data.count} row{data.count === 1 ? "" : "s"}. Active {data.activeCount}. Amount {formatCurrency(data.totals.amount)}. Inactive rows stay visible and are not in these totals.</p> : null}
    </HistoryChrome>
  );
}

export function CustomerHistory({ kind, customerId }: { kind: "invoice" | "receipt"; customerId: string }) {
  if (!String(customerId || "").trim()) {
    return <p className="text-sm text-danger">Choose a customer. This history was not opened.</p>;
  }
  if (kind === "receipt") return <ReceiptHistory customerId={customerId} />;
  return <InvoiceHistory customerId={customerId} />;
}
