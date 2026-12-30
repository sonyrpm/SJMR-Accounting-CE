import { createFileRoute } from "@tanstack/react-router";
import { childSearchFlag } from "@/lib/ui-prefs";
import { BankReconScreen } from "@/components/bank-recon";

export const Route = createFileRoute("/_authed/bank-reconciliation")({
  validateSearch: (s: Record<string, unknown>): { child: ReturnType<typeof childSearchFlag>; account?: string } => ({ child: childSearchFlag(s.child), ...(s.account ? { account: String(s.account).slice(0, 40) } : {}) }),
  component: Page,
});

function Page() {
  return <BankReconScreen wanted={Route.useSearch().account || ""} />;
}
