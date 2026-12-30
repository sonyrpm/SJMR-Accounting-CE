import { createFileRoute } from "@tanstack/react-router";
import { getPurchaseOrder } from "@/lib/server/purchases";
import { useAuthoritativeQuery } from "@/lib/doc-refresh-client";
import { PurchaseForm } from "@/components/purchase-form";
import { DocMissingNotice } from "@/components/doc-ref-link";

export const Route = createFileRoute("/_authed/purchase-orders/$id")({ component: Page });

function Page() {
  const { id } = Route.useParams();
  const q = useAuthoritativeQuery(id, ["po", id], () => getPurchaseOrder({ data: { id } }));
  if (q.isError && !q.data) {
    return (
      <DocMissingNotice
        kind="PurchaseOrder"
        message={q.error instanceof Error ? q.error.message : ""}
        backTo="/purchase-orders"
        backLabel="Purchase orders"
      />
    );
  }
  if (!q.editorReady || !q.data) return <div className="text-muted">Loading purchase order…</div>;
  const d = q.data;
  return (
    <PurchaseForm
      kind="po"
      initial={{
        id: d.id,
        no: d.poNo,
        date: d.poDate,
        supplierId: d.supplierId,
        supplierName: d.supplierName,
        notes: d.notes,
        discount: d.discount,
        items: d.items.map((it) => ({
          id: it.id,
          itemId: it.itemId,
          description: it.description,
          extraDesc: it.extraDesc || "",
          quantity: it.quantity,
          unitPrice: it.unitPrice,
          amount: it.amount,
          vatAmount: it.vatAmount,
        })),
      }}
    />
  );
}