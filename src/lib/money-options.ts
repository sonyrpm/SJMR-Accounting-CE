import { isPdcHoldingAccount, pdcHoldingSide, type PdcAccountRow } from "./pdc-accounts.ts";

export type MoneyChoice = PdcAccountRow & {
  code: string;
  name: string;
  isActive: boolean;
  accountKind?: string;
};

export function isPdcMoneyMethod(method: string) {
  const s = String(method || "").trim().toUpperCase();
  return s === "PDC" || s === "CHEQUE";
}

/** Map a voucher method onto the cash-account list. PDC must not be forced to banks. */
export function moneySelectMethod(method: string) {
  const s = String(method || "").trim().toUpperCase();
  if (s === "CASH") return "CASH";
  if (s === "CARD") return "CARD";
  if (s === "PDC" || s === "CHEQUE") return "PDC";
  return "BANK_TRANSFER";
}

export function moneyChoices<T extends MoneyChoice>(rows: T[] | undefined, method: string): T[] {
  const active = (rows || []).filter((row) => row.isActive);
  if (isPdcMoneyMethod(method)) {
    const holdings = active
      .filter((row) => isPdcHoldingAccount(row))
      .sort((a, b) => {
        const rank = (row: T) => (pdcHoldingSide(row) === "in" ? 0 : 1);
        const bySide = rank(a) - rank(b);
        if (bySide !== 0) return bySide;
        return String(a.code).localeCompare(String(b.code), undefined, { numeric: true });
      });
    const hold = new Set(holdings.map((row) => row.code));
    const money = active.filter((row) => !hold.has(row.code) && (row.accountKind === "cash" || row.accountKind === "bank"));
    return [...holdings, ...money];
  }
  const wanted = method === "CASH" ? "cash" : method === "BANK_TRANSFER" || method === "CARD" ? "bank" : "";
  return active.filter((row) => (wanted ? row.accountKind === wanted : row.accountKind === "cash" || row.accountKind === "bank"));
}
