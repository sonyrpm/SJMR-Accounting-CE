import { createFileRoute, useLocation } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { PurchaseForm } from "@/components/purchase-form";
import { Alert, Button } from "@/components/ui";
import { getPettyCash, getPettySheet } from "@/lib/server/petty-cash";
import { expenseLineBill } from "@/lib/expense-entry";

export const Route = createFileRoute("/_authed/purchases/new")({ component: NewPurchase });

function NewPurchase() {
  const search = useLocation({ select: location => location.searchStr });
  const params = new URLSearchParams(search);
  const entry = params.get("pettyEntry");
  const expense = expenseLineBill(params);
  if (expense) return <PurchaseForm kind="bill" initial={expense} />;
  if (!entry) return <PurchaseForm kind="bill" />;
  return <PettyBill key={entry} entry={entry} personId={params.get("person") || ""} month={params.get("month") || ""} />;
}

function PettyBill({ entry, personId, month }: { entry: string; personId: string; month: string }) {
  const draft = useQuery({
    queryKey: ["petty-bill", entry, personId, month],
    retry: false, gcTime: 0, staleTime: Infinity,
    queryFn: async () => {
      const [sheet, overview] = await Promise.all([getPettySheet({ data: { personId, month } }), getPettyCash()]);
      const row = sheet.rows.find(r => r.id === entry);
      if (!row || row.purchaseId || (!row.purchaseBill && !row.billPending) || row.kind !== "PAID" || row.postId || sheet.posted) {
        throw new Error("This expense is no longer available. Review the entry in Petty Cash.");
      }
      if (!overview.pettyAccount) throw new Error("Choose the payment account in Petty Cash first.");
      return {
        cashAccount: overview.pettyAccount.code, paymentMethod: "CASH", chargeType: "EXPENSE",
        supplierInvNo: row.billNumber || "", date: row.date,
        pettyExpense: { entryId: row.id, gross: row.amount, description: row.description || row.lines.map(line =>
          overview.expenses.find(expense => expense.code === line.code)?.name || line.code).join(", ") },
      };
    },
  });
  if (draft.error) return <Alert tone="danger">{draft.error.message} <Button onClick={() => void draft.refetch()}>Retry</Button></Alert>;
  if (!draft.data) return <p>Loading petty cash expense…</p>;
  return <PurchaseForm kind="bill" initial={draft.data} />;
}

