import { money, moneyHalfUnit } from "./money.ts";

export type PosTender = "CASH" | "CARD" | "BANK_TRANSFER" | "CREDIT";

export type PosSettlement =
  | {
      ok: true;
      invoiceMethod: "CREDIT";
      receipt: number;
      change: number;
      receiptMethod: "CASH" | "CARD" | "BANK_TRANSFER" | "";
    }
  | { ok: false; error: string };

function tenderOf(method: string): PosTender {
  const m = String(method || "").trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (m === "CARD") return "CARD";
  if (m === "BANK" || m === "BANK_TRANSFER" || m === "TRANSFER") return "BANK_TRANSFER";
  if (m === "CREDIT" || m === "OTHER" || m === "ON_ACCOUNT") return "CREDIT";
  return "CASH";
}

/**
 * A counter sale is always a credit invoice. Cash taken above the total is change and is not posted.
 * A walk-in must be paid in full. Card and bank cannot give cash change.
 */
export function posSettlement(input: {
  total: number;
  tendered: number;
  method: string;
  walkIn: boolean;
}): PosSettlement {
  const total = money(input.total);
  const tendered = money(input.tendered);
  if (total < -0.0001) return { ok: false, error: "Invoice total cannot be negative" };
  if (tendered < -0.0001) return { ok: false, error: "Amount received cannot be negative" };
  const method = tenderOf(input.method);
  const walkIn = input.walkIn;
  const due = total <= moneyHalfUnit();

  if (method === "CARD" || method === "BANK_TRANSFER") {
    if (tendered - total > 0.009) {
      return { ok: false, error: "Card and bank payments cannot give cash change" };
    }
  }
  if (method === "CREDIT" && tendered - total > 0.009) {
    return { ok: false, error: "Amount received is more than the total. Use Cash to give change, or enter the invoice total." };
  }

  let receipt = 0;
  let change = 0;
  let receiptMethod: "CASH" | "CARD" | "BANK_TRANSFER" | "" = "";

  if (method === "CASH" && tendered - total > 0.009) {
    receipt = total;
    change = money(tendered - total);
    receiptMethod = due ? "" : "CASH";
    if (due) {
      receipt = 0;
      receiptMethod = "";
    }
  } else if (tendered > moneyHalfUnit()) {
    receipt = money(Math.min(tendered, total));
    change = 0;
    receiptMethod = method === "CARD" || method === "BANK_TRANSFER" ? method : "CASH";
    if (receipt <= moneyHalfUnit()) receiptMethod = "";
  }

  if (receipt - total > 0.009) return { ok: false, error: "Receipt cannot be more than the invoice" };
  if (receipt < -0.0001) return { ok: false, error: "Receipt cannot be negative" };

  const short = money(total - receipt) > 0.009;
  if (walkIn && short) {
    return { ok: false, error: "A walk-in sale must be paid in full. Select a customer for credit." };
  }
  if (!due && receipt <= moneyHalfUnit() && method !== "CREDIT" && method !== "CASH" && tendered <= moneyHalfUnit() && walkIn) {
    return { ok: false, error: "A walk-in sale must be paid in full. Select a customer for credit." };
  }
  return { ok: true, invoiceMethod: "CREDIT", receipt: due ? 0 : receipt, change: due ? 0 : change, receiptMethod: due ? "" : receiptMethod };
}

export type PosPetty = {
  id: string;
  employeeName: string;
  employeeUserId: string;
  accountName: string;
  accountCode: string;
  limit: number;
  active: boolean;
  openingAmount: number;
  fundingCode: string;
  openingPosted: boolean;
};

export type PosPrefs = {
  permanentUserIds: string[];
  employeeCash: { userId: string; accountCode: string }[];
  petty: PosPetty[];
};

export function emptyPosPrefs(): PosPrefs {
  return { permanentUserIds: [], employeeCash: [], petty: [] };
}

export function parsePosPrefs(raw: string | null | undefined): PosPrefs {
  const empty = emptyPosPrefs();
  if (!raw) return empty;
  try {
    const parsed = JSON.parse(raw) as Partial<PosPrefs>;
    const ids = Array.isArray(parsed.permanentUserIds) ? parsed.permanentUserIds.map((id) => String(id || "").trim()).filter(Boolean) : [];
    const employeeCash = Array.isArray(parsed.employeeCash)
      ? parsed.employeeCash
          .map((row) => ({ userId: String(row?.userId || "").trim(), accountCode: String(row?.accountCode || "").trim() }))
          .filter((row) => row.userId && row.accountCode)
      : [];
    const petty = Array.isArray(parsed.petty)
      ? parsed.petty.map((row) => ({
          id: String(row?.id || "").trim(),
          employeeName: String(row?.employeeName || "").trim(),
          employeeUserId: String(row?.employeeUserId || "").trim(),
          accountName: String(row?.accountName || "").trim(),
          accountCode: String(row?.accountCode || "").trim(),
          limit: money(row?.limit),
          active: row?.active !== false,
          openingAmount: money(row?.openingAmount),
          fundingCode: String(row?.fundingCode || "").trim(),
          openingPosted: row?.openingPosted === true,
        })).filter((row) => row.id && row.accountCode)
      : [];
    return { permanentUserIds: [...new Set(ids)], employeeCash, petty };
  } catch {
    return empty;
  }
}
