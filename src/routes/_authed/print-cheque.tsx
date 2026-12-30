import { createFileRoute } from "@tanstack/react-router";
import { ChequeWriter } from "@/components/cheque-writer";

function Page() {
  const { paymentId } = Route.useSearch();
  return <ChequeWriter paymentId={paymentId} />;
}

export const Route = createFileRoute("/_authed/print-cheque")({
  validateSearch: (s: Record<string, unknown>): { paymentId?: string } => ({
    paymentId: typeof s.paymentId === "string" && s.paymentId.length <= 100 ? s.paymentId : undefined,
  }),
  component: Page,
});
