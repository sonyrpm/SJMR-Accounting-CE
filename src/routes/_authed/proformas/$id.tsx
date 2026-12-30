import { createFileRoute } from "@tanstack/react-router";
import { getProforma } from "@/lib/server/sales";
import { useAuthoritativeQuery } from "@/lib/doc-refresh-client";
import { InvoiceForm } from "@/components/invoice-form";
import { DocMissingNotice } from "@/components/doc-ref-link";

export const Route = createFileRoute("/_authed/proformas/$id")({ component: Edit });

function Edit() {
  const { id } = Route.useParams();
  const q = useAuthoritativeQuery(id, ["proforma", id], () => getProforma({ data: { id } }));
  if (q.isError && !q.data) {
    return (
      <DocMissingNotice
        kind="Proforma"
        message={q.error instanceof Error ? q.error.message : ""}
        backTo="/proformas"
        backLabel="Proformas"
      />
    );
  }
  if (!q.editorReady || !q.data) return <div className="text-muted">Loading…</div>;
  const d = q.data;
  return (
    <InvoiceForm
      kind="proforma"
      serverToken={String(q.dataUpdatedAt)}
      initial={{
        id: d.id, no: d.proformaNo, date: d.proformaDate, customerId: d.customerId,
        customerCode: d.customerCode, customerName: d.customerName, customerPhone: d.customerPhone,
        customerTrn: d.customerTrn, customerAddress: d.customerAddress, terms: d.terms || "AS AGREED",
        paymentTerms: d.terms || "AS AGREED",
        salesPerson: d.salesPerson, discount: d.discount, discountIncl: d.discountIncl, notes: d.notes,
        taxRateId: d.taxRateId || "",
        placeOfSupplyId: d.placeOfSupplyId || "",
        vatRatePct: d.vatRatePct,
        items: d.items.map((it) => ({ ...it, extraDesc: it.extraDesc || "" })),
      }}
    />
  );
}
