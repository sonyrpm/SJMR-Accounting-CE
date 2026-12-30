import { createFileRoute } from "@tanstack/react-router";
import { InvoiceForm } from "@/components/invoice-form";
import { childSearchFlag } from "@/lib/ui-prefs";

export const Route = createFileRoute("/_authed/proformas/new")({
  validateSearch: (s: Record<string, unknown>) => ({
    fromQuotation: s.fromQuotation ? String(s.fromQuotation) : undefined,
    child: childSearchFlag(s.child),
  }),
  component: NewProforma,
});

function NewProforma() {
  const s = Route.useSearch();
  return <InvoiceForm kind="proforma" fromSource={s.fromQuotation ? { kind: "quotation", id: s.fromQuotation } : undefined} />;
}
