import { createFileRoute } from "@tanstack/react-router";
import { childSearchFlag } from "@/lib/ui-prefs";
import { StaffBenefitsScreen } from "@/components/staff-benefits";

export const Route = createFileRoute("/_authed/staff-benefits")({
  validateSearch: (s: Record<string, unknown>): { child: ReturnType<typeof childSearchFlag> } => ({ child: childSearchFlag(s.child) }),
  component: StaffBenefitsScreen,
});
