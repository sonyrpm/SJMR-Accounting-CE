import { createFileRoute } from "@tanstack/react-router";
import { getInvoice } from "@/lib/server/sales";
import { useAuthoritativeQuery } from "@/lib/doc-refresh-client";
import { InvoiceForm } from "@/components/invoice-form";
import { DocMissingNotice } from "@/components/doc-ref-link";

export const Route = createFileRoute("/_authed/invoices/$id")({ component: Edit });

function Edit() {
  const { id } = Route.useParams();
  const q = useAuthoritativeQuery(id, ["invoice", id], () => getInvoice({ data: { id } }));
  if (q.isError && !q.data) {
    return (
      <DocMissingNotice
        kind="Invoice"
        message={q.error instanceof Error ? q.error.message : ""}
        backTo="/invoices"
        backLabel="Invoices"
      />
    );
  }
  if (!q.editorReady || !q.data) return <div className="text-muted">Loading invoice…</div>;
  const d = q.data;
  const lineJobs = [...new Set(d.items.map((it) => it.jobId).filter(Boolean))];
  return (
    <InvoiceForm
      kind="invoice"
      savedBalance={d.balance}
      receiptVoucherNos={d.receiptVoucherNos}
      serverToken={String(q.dataUpdatedAt)}
      initial={{
        id: d.id,
        no: d.invoiceNo,
        date: d.invoiceDate,
        customerId: d.customerId,
        customerCode: d.customerCode,
        customerName: d.customerName,
        customerPhone: d.customerPhone,
        customerTrn: d.customerTrn,
        customerAddress: d.customerAddress,
        doNo: d.doNo,
        doDate: d.doDate,
        poNo: d.poNo || "",
        terms: d.paymentTerms || d.terms || "AS AGREED",
        salesPerson: d.salesPerson,
        discount: d.discount,
        discountIncl: d.discountIncl, // Fix 487
        notes: d.notes,
        paymentTerms: d.paymentTerms || d.terms || "AS AGREED",
        dueDate: d.dueDate || "",
        paymentMethod: d.paymentMethod || "CREDIT",
        vatKind: d.vatKind || "STANDARD",
        taxRateId: d.taxRateId || "",
        placeOfSupplyId: d.placeOfSupplyId || "",
        supplyType: d.supplyType || "",
        vatRatePct: d.vatRatePct,
        cashAccount: d.cashAccount || "",
        roundOffEnabled: Boolean(d.roundOffEnabled),
        roundOffMethod: d.roundOffMethod || "OFF",
        roundOffIncrement: d.roundOffIncrement || 1,
        roundOffAmount: d.roundOffAmount || 0,
        roundOffTouched: true,
        headerJobId: lineJobs.length === 1 ? lineJobs[0] : "",
        items: d.items.map((it) => ({
          ...it,
          extraDesc: it.extraDesc || "",
          incomeAccount: it.incomeAccount || "10000",
          incomeSource: it.incomeSource || "snapshot",
          incomeExplicit: it.incomeSource === "explicit",
          incomeSnapshot: it.incomeSource !== "explicit",
        })),
      }}
    />
  );
}
