import { createFileRoute } from "@tanstack/react-router";
import { getPurchase } from "@/lib/server/purchases";
import { useAuthoritativeQuery } from "@/lib/doc-refresh-client";
import { PurchaseForm } from "@/components/purchase-form";
import { DocMissingNotice } from "@/components/doc-ref-link";

export const Route = createFileRoute("/_authed/purchases/$id")({ component: Edit });

function Edit() {
  const { id } = Route.useParams();
  const q = useAuthoritativeQuery(id, ["purchase", id], () => getPurchase({ data: { id } }));
  if (q.isError && !q.data) {
    return (
      <DocMissingNotice
        kind="Purchase"
        message={q.error instanceof Error ? q.error.message : ""}
        backTo="/purchases"
        backLabel="Purchase bills"
      />
    );
  }
  if (!q.editorReady || !q.data) return <div className="text-muted">Loading…</div>;
  const d = q.data;
  return (
    <PurchaseForm
      kind="bill"
      initial={{
        id: d.id, no: d.purchaseNo, date: d.purchaseDate, supplierId: d.supplierId, supplierName: d.supplierName,
        supplierInvNo: d.supplierInvNo, dueDate: d.dueDate || "", purchaseOrderId: d.purchaseOrderId || "", notes: d.notes, discount: d.discount,
        paymentMethod: d.paymentMethod, vatKind: d.vatKind, taxRateId: d.taxRateId || "", vatRatePct: d.vatRatePct, chargeType: d.chargeType, itcBlocked: d.itcBlocked, cashAccount: d.cashAccount,
        roundOffEnabled: d.roundOffEnabled, roundOffMethod: d.roundOffMethod, roundOffIncrement: d.roundOffIncrement, roundOffAmount: d.roundOffAmount,
        chequePayment: d.chequePayment,
        paymentVoucherNos: d.paymentVoucherNos,
        items: d.items.map((it) => ({ ...it, extraDesc: it.extraDesc || "" })),
      }}
    />
  );
}
