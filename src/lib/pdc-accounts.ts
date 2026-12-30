import { normAccountLabel } from "./account-kind.ts";

/** Standard holding accounts. A cheque sits here until it is cleared. */
export const PDC_RECV_CODE = "1005";
export const PDC_PAY_CODE = "6003";

export type PdcAccountRow = {
  code: string;
  name: string;
  type?: string;
  reportGroup?: string;
  accountKind?: string;
  active?: boolean;
};

const MONEY_KINDS = new Set(["cash", "bank", "heading", "fixed-asset", "accum-dep", "loan-payable", "loan-receivable"]);

/** Name or head that is a post-dated cheque holding account, not trade AR/AP. */
export function looksLikePdcHolding(text: string) {
  return /p\.?\s*d\.?\s*c|post[-\s]?dated|(?:pdc|cheques?)\s+(?:receiv|payab)|cheques?\s+in\s+hand/i.test(String(text || ""));
}

export function pdcHoldingSide(row: PdcAccountRow): "in" | "out" | "" {
  const code = String(row.code || "").trim();
  const kind = String(row.accountKind || "").trim().toLowerCase();
  const canonical = code === PDC_RECV_CODE || code === PDC_PAY_CODE;
  if (!canonical && MONEY_KINDS.has(kind)) return "";
  if (code === PDC_RECV_CODE) return "in";
  if (code === PDC_PAY_CODE) return "out";
  const type = String(row.type || "").trim().toUpperCase();
  if (type === "REVENUE" || type === "EXPENSE" || type === "EQUITY") return "";
  const named = looksLikePdcHolding(`${row.name || ""} ${row.reportGroup || ""}`);
  if (!named) return "";
  if (type === "LIABILITY") return "out";
  if (type === "ASSET") return "in";
  if (/payab/i.test(row.name || "")) return "out";
  if (/receiv|in\s+hand/i.test(row.name || "")) return "in";
  return "";
}

export function isPdcHoldingAccount(row: PdcAccountRow) {
  return pdcHoldingSide(row) !== "";
}

export function pdcFallbackCode(side: "in" | "out") {
  return side === "out" ? PDC_PAY_CODE : PDC_RECV_CODE;
}

/**
 * Account a PDC receipt (in) or payment (out) should post.
 * A selected holding account of the same side is used.
 * A cash or bank choice is not posted — the standard holding account is.
 * The other side (payable on a receipt, receivable on a payment) is refused.
 */
export function choosePdcPostingCode(side: "in" | "out", cashAccount: string | null | undefined, accounts: PdcAccountRow[]) {
  const fallback = pdcFallbackCode(side);
  const key = normAccountLabel(cashAccount || "");
  if (!key) return fallback;
  const match = (row: PdcAccountRow) => normAccountLabel(row.code) === key;
  const byCode = accounts.filter(match);
  const named = byCode.length
    ? byCode
    : accounts.filter((row) => normAccountLabel(row.name) === key);
  const hit = named[0];
  if (!hit) return fallback;
  const holding = pdcHoldingSide(hit);
  if (!holding) return fallback;
  if (hit.active === false) throw new Error("That PDC account is not active.");
  if (named.length > 1 && !byCode.length) {
    throw new Error(`${String(cashAccount || "").trim()} matches more than one PDC account. Choose the account code.`);
  }
  if (holding !== side) {
    throw new Error(
      side === "in"
        ? "A PDC receipt must use a PDC receivable account, not a PDC payable."
        : "A PDC payment must use a PDC payable account, not a PDC receivable.",
    );
  }
  return hit.code;
}
