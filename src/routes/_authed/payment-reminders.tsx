import { createFileRoute } from "@tanstack/react-router";
import { childSearchFlag } from "@/lib/ui-prefs";
import { PaymentRemindersScreen } from "@/components/payment-reminders";

export const Route = createFileRoute("/_authed/payment-reminders")({
  validateSearch: (s: Record<string, unknown>): { child: ReturnType<typeof childSearchFlag> } => ({ child: childSearchFlag(s.child) }),
  component: PaymentRemindersScreen,
});
