import { money } from "@/lib/money";

export type LinkDecision = "" | "explain" | "apply";

/** How much of a new link may change the document paid amount. */
export function linkPaidEffect(input: {
  nextAmount: number;
  unexplained: number;
  decision: LinkDecision;
}): { paidEffect: number } | { error: string } {
  const next = money(input.nextAmount);
  const unexplained = money(Math.max(0, input.unexplained));
  if (next <= 0) return { paidEffect: 0 };
  if (unexplained > 0.009) {
    if (input.decision === "explain") {
      if (next - unexplained > 0.009) {
        return { error: "That link is larger than the imported settlement that still has no receipt. Nothing was saved." };
      }
      return { paidEffect: 0 };
    }
    if (input.decision === "apply") return { paidEffect: next };
    return {
      error: "Imported settlement requires reconciliation. Confirm whether this link explains settlement already on the document, or applies money that is not yet included. Nothing was saved.",
    };
  }
  return { paidEffect: next };
}

export function unexplainedSettlement(input: {
  paid: number;
  credit: number;
  appliedEffects: number;
  explainedLinks: number;
}) {
  return money(money(input.paid) - money(input.credit) - money(input.appliedEffects) - money(input.explainedLinks));
}
