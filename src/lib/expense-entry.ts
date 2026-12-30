import { money } from "@/lib/money";

export type ExpenseItem = { code: string; amount: number; narration: string; jobId?: string; payee?: string; receiptNo?: string };
export type ExpenseGroup = { id: string; name: string; rememberAmounts: boolean; items: Array<{ code: string; amount: number; narration: string }> };
export type ExpensePayment = { code: string; amount: number };
export type ExpenseDraftLine = ExpenseItem & { id: string; included: boolean; groupId: string };

export function expenseTotal(lines: Array<{ amount: number; included?: boolean }>): number {
  return money(lines.filter(l => l.included !== false).reduce((sum, l) => sum + money(l.amount), 0));
}

export function expensePayments(payments: ExpensePayment[], total: number): ExpensePayment[] {
  const fixed = expenseTotal(payments.slice(0, -1));
  return payments.map((p, i) => ({ ...p, amount: i === payments.length - 1 ? money(Math.max(0, money(total - fixed))) : money(p.amount) }));
}

/** Applying a group adds rows once and leaves existing user input intact. */
export function applyExpenseGroup(lines: ExpenseDraftLine[], group: ExpenseGroup, id: () => string): ExpenseDraftLine[] {
  if (lines.some(l => l.groupId === group.id)) return lines;
  return [...lines, ...group.items.map(item => ({ ...item, id: id(), groupId: group.id, included: false, amount: group.rememberAmounts ? item.amount : 0, jobId: "" }))];
}

/** Fix 811: Expense Entry's "Make purchase bill" opens a new bill filled from one expense line (amount including tax, cash payment). Anything unusable opens a plain bill. */
export function expenseLineBill(params: URLSearchParams) {
  const gross = Number(params.get("expenseGross"));
  const date = params.get("date") || "", cash = (params.get("cash") || "").slice(0, 50);
  if (!Number.isFinite(gross) || gross <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !cash) return null;
  return {
    date, cashAccount: cash, paymentMethod: "CASH", chargeType: "EXPENSE", supplierInvNo: (params.get("bill") || "").slice(0, 100),
    pettyExpense: { gross, description: (params.get("desc") || "Expense").slice(0, 500), source: "Expense entry" },
  };
}
