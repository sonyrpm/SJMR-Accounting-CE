import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { childSearchFlag } from "@/lib/ui-prefs";
import { RepeatInvoicesScreen } from "@/components/repeat-invoices";

export const Route = createFileRoute("/_authed/repeat-invoices")({
  // ?from=<invoice id>: "Repeat this invoice" in the menu of a saved invoice
  validateSearch: (s: Record<string, unknown>): { child: ReturnType<typeof childSearchFlag>; from?: string } => ({ child: childSearchFlag(s.child), ...(s.from ? { from: String(s.from).slice(0, 100) } : {}) }),
  component: Page,
});

function Page() {
  const { from, child } = Route.useSearch(), navigate = useNavigate();
  return <RepeatInvoicesScreen from={from || ""} onFromDone={() => void navigate({ to: "/repeat-invoices", search: { child }, replace: true })} />;
}
