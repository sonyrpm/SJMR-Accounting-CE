import { createFileRoute } from "@tanstack/react-router";
import { getQuotation } from "@/lib/server/quotes";
import { useAuthoritativeQuery } from "@/lib/doc-refresh-client";
import { InvoiceForm } from "@/components/invoice-form";
import { DocMissingNotice } from "@/components/doc-ref-link";

export const Route = createFileRoute("/_authed/quotations/$id")({ component: Edit });

function Edit() {
  const { id } = Route.useParams();
  const q = useAuthoritativeQuery(id, ["quotation", id], () => getQuotation({ data: { id } }));
  if (q.isError && !q.data) {
    return (
      <DocMissingNotice
        kind="Quotation"
        message={q.error instanceof Error ? q.error.message : ""}
        backTo="/quotations"
        backLabel="Quotations"
      />
    );
  }
  if (!q.editorReady || !q.data) return <div className="text-muted">Loading quotation…</div>;
  const d = q.data;
  const terms = d.quotation.layoutMode !== "standard" ? d.terms : d.terms || "AS AGREED";
  return (
    <InvoiceForm
      kind="quotation"
      serverToken={String(q.dataUpdatedAt)}
      initial={{
        id: d.id,
        no: d.quotationNo,
        date: d.quotationDate,
        validUntil: d.validUntil,
        quotation: d.quotation,
        customerId: d.customerId,
        customerCode: d.customerCode,
        customerName: d.customerName,
        customerPhone: d.customerPhone,
        customerTrn: d.customerTrn,
        customerAddress: d.customerAddress,
        terms,
        paymentTerms: terms,
        salesPerson: d.salesPerson,
        discount: d.discount,
        discountIncl: d.discountIncl, // Fix 487
        notes: d.notes,
        taxRateId: d.taxRateId || "",
        placeOfSupplyId: d.placeOfSupplyId || "",
        vatRatePct: d.vatRatePct,
        items: d.items.map((it) => ({ ...it, extraDesc: it.extraDesc || "" })),
      }}
    />
  );
}
