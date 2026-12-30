import { createFileRoute } from "@tanstack/react-router";
import { childSearchFlag } from "@/lib/ui-prefs";
import { ExpenseEntry } from "@/components/expense-entry";

export const Route = createFileRoute("/_authed/expense-entry")({
  // Fix 812: ?tab=petty (the phone dashboard button) opens the Petty cash tab.
  validateSearch: (s: Record<string, unknown>): { child: ReturnType<typeof childSearchFlag>; tab?: "petty" } => ({ child: childSearchFlag(s.child), ...(s.tab === "petty" ? { tab: "petty" as const } : {}) }),
  component: ExpenseEntry,
});
