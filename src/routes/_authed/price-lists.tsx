import { createFileRoute } from "@tanstack/react-router";
import { childSearchFlag } from "@/lib/ui-prefs";
import { PriceListsScreen } from "@/components/price-lists";

export const Route = createFileRoute("/_authed/price-lists")({
  validateSearch: (s: Record<string, unknown>): { child: ReturnType<typeof childSearchFlag> } => ({ child: childSearchFlag(s.child) }),
  component: PriceListsScreen,
});
