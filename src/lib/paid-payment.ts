import { boundCompany } from "./company-binding.ts";
import { moneyChoices, type MoneyChoice } from "./money-options.ts";

export type PaidEntryKind = "invoice" | "bill";
export type PaidPayment = { method: string; account: string };
type Store = Pick<Storage, "getItem" | "setItem">;
const memory = new Map<string, PaidPayment>();

function storage(): Store | undefined {
  try { return typeof localStorage === "undefined" ? undefined : localStorage; } catch { return undefined; }
}
function key(kind: PaidEntryKind, company: string) {
  return company ? `sjmr-paid-payment:v1:${encodeURIComponent(company)}:${kind}` : "";
}
function valid(kind: PaidEntryKind, value: unknown): value is PaidPayment {
  if (!value || typeof value !== "object") return false;
  const p = value as Partial<PaidPayment>;
  const methods = kind === "invoice" ? ["CASH", "BANK_TRANSFER", "CARD", "CHEQUE"] : ["CASH", "BANK_TRANSFER", "CHEQUE"];
  return typeof p.method === "string" && methods.includes(p.method) && typeof p.account === "string" && Boolean(p.account.trim()) && p.account.length <= 200;
}
export function rememberPaidPayment(kind: PaidEntryKind, value: PaidPayment, company = boundCompany(), store = storage()): void {
  const name = key(kind, company);
  if (!name || !valid(kind, value)) return;
  const saved = { method: value.method, account: value.account.trim() };
  memory.set(name, saved);
  try { store?.setItem(name, JSON.stringify(saved)); } catch { /* preferences must never fail a completed save */ }
}
export function readPaidPayment(kind: PaidEntryKind, company = boundCompany(), store = storage()): PaidPayment | null {
  const name = key(kind, company);
  if (!name) return null;
  let value: unknown = memory.get(name);
  try { const raw = store?.getItem(name); if (raw !== null && raw !== undefined) value = JSON.parse(raw); } catch { /* keep the per-company in-memory preference */ }
  return valid(kind, value) ? { method: value.method, account: value.account } : null;
}
export function restorePaidPayment(kind: PaidEntryKind, accounts: MoneyChoice[] | undefined, company = boundCompany(), store = storage()): PaidPayment {
  const last = readPaidPayment(kind, company, store);
  if (!last) return { method: "CASH", account: "" };
  return { method: last.method, account: moneyChoices(accounts, last.method).some(row => row.code === last.account) ? last.account : "" };
}
