import { money } from "./money.ts";
import { taxAccount } from "./tax/accounts.ts";

/** Sales stays the company default. These codes are already used and must not be reused. */
export const SALES_ACCOUNT = "10000";
export const SALES_RETURNS_ACCOUNT = "10001";
export const RESERVED_REVENUE_CODES = ["10000", "10001", "10002", "10003", "10004", "10005"] as const;
export const JOB_REVENUE_NAME = "Job / Project Revenue";
export const SERVICE_REVENUE_NAME = "Service Revenue";
export const PREFERRED_JOB_REVENUE = "10006";
export const PREFERRED_SERVICE_REVENUE = "10007";

export type IncomeSource = "explicit" | "item" | "job" | "job_default" | "sales" | "snapshot";

const reserved = new Set<string>(RESERVED_REVENUE_CODES);

/**
 * Credit notes against an invoice debit the original line income accounts and keep the job id.
 * That keeps job profit and the account ledger on the same figures. Sales Returns 10001 stays
 * the account for older credit notes and for a credit note that is not tied to an invoice.
 * It is contra-revenue inside Trading sales, not Other Income. Existing credit notes are not rewritten.
 */
export const CREDIT_NOTE_REVENUE_POLICY =
  "Invoice credit notes reverse the saved line income accounts. Standalone credit notes still debit Sales Returns 10001.";

export function pickUnusedRevenueCode(used: Iterable<string>, preferred: string): string {
  const taken = new Set([...used].map((code) => String(code || "").trim()));
  const preferredCode = String(preferred || "").trim();
  if (preferredCode && !taken.has(preferredCode) && !reserved.has(preferredCode)) return preferredCode;
  for (let n = 10006; n < 10200; n++) {
    const code = String(n);
    if (!taken.has(code) && !reserved.has(code)) return code;
  }
  throw new Error("No unused revenue account code is available");
}

export function suggestLineIncome(input: {
  itemId?: string | null;
  jobId?: string | null;
  explicit?: boolean;
  explicitCode?: string | null;
  jobAccount?: string | null;
  jobDefault?: string | null;
}): { code: string; source: IncomeSource } {
  if (input.explicit) {
    const code = String(input.explicitCode || "").trim();
    if (!code) return { code: "", source: "explicit" };
    return { code, source: "explicit" };
  }
  const jobId = String(input.jobId || "").trim();
  const itemId = String(input.itemId || "").trim();
  if (!jobId) return { code: SALES_ACCOUNT, source: "sales" };
  const jobAccount = String(input.jobAccount || "").trim();
  if (jobAccount) return { code: jobAccount, source: "job" };
  const fallback = String(input.jobDefault || "").trim() || SALES_ACCOUNT;
  if (!itemId && fallback === SALES_ACCOUNT) return { code: SALES_ACCOUNT, source: "sales" };
  return { code: fallback, source: fallback === SALES_ACCOUNT ? "sales" : "job_default" };
}

export type RevenueLine = { account: string; jobId: string; amount: number };

/** Document discount is spread by line amount. The last positive line takes the rounding remainder. */
export function allocateDocumentDiscount(lines: RevenueLine[], discount: number): RevenueLine[] {
  const positive = lines
    .map((line) => ({
      account: String(line.account || SALES_ACCOUNT).trim() || SALES_ACCOUNT,
      jobId: String(line.jobId || "").trim(),
      amount: money(line.amount),
    }))
    .filter((line) => line.amount > 0.004);
  const subtotal = money(positive.reduce((sum, line) => sum + line.amount, 0));
  const cut = money(Math.min(Math.max(Number(discount) || 0, 0), subtotal));
  if (!positive.length) return [];
  let used = 0;
  return positive.map((line, index) => {
    if (index === positive.length - 1) {
      return { ...line, amount: money(line.amount - (cut - used)) };
    }
    const share = subtotal > 0 ? money((line.amount / subtotal) * cut) : 0;
    used = money(used + share);
    return { ...line, amount: money(line.amount - share) };
  }).filter((line) => line.amount > 0.004);
}

export function groupRevenueCredits(lines: RevenueLine[], discount: number): RevenueLine[] {
  const nets = allocateDocumentDiscount(lines, discount);
  const grouped = new Map<string, RevenueLine>();
  for (const line of nets) {
    const key = `${line.account}|${line.jobId}`;
    const prev = grouped.get(key);
    grouped.set(key, {
      account: line.account,
      jobId: line.jobId,
      amount: money((prev?.amount || 0) + line.amount),
    });
  }
  return [...grouped.values()].filter((line) => line.amount > 0.004);
}

export function allocateCreditByAccount(
  lines: Array<{ account?: string | null; jobId?: string | null; amount: number }>,
  net: number,
): RevenueLine[] {
  const weights = lines
    .map((line) => ({
      account: String(line.account || "").trim() || SALES_ACCOUNT,
      jobId: String(line.jobId || "").trim(),
      amount: money(line.amount),
    }))
    .filter((line) => line.amount > 0.004);
  const base = money(weights.reduce((sum, line) => sum + line.amount, 0));
  const goal = money(net);
  if (!(goal > 0)) return [];
  if (!weights.length || !(base > 0)) return [{ account: SALES_ACCOUNT, jobId: "", amount: goal }];
  let used = 0;
  const split = weights.map((line, index) => {
    if (index === weights.length - 1) return { ...line, amount: money(goal - used) };
    const share = money((line.amount / base) * goal);
    used = money(used + share);
    return { ...line, amount: share };
  });
  return groupRevenueCredits(split, 0);
}

export type JournalSide = { code: string; debit: number; credit: number; jobId: string; narration: string };

export function buildSalesJournal(input: {
  lines: RevenueLine[];
  discount: number;
  vat: number;
  cash?: boolean;
  cogs?: Array<{ jobId?: string; amount: number }>;
}): JournalSide[] {
  const revenue = groupRevenueCredits(input.lines, input.discount);
  const vat = money(input.vat);
  const net = money(revenue.reduce((sum, line) => sum + line.amount, 0));
  const total = money(net + vat);
  const rows: JournalSide[] = [
    { code: input.cash ? "1002" : "2000", debit: total, credit: 0, jobId: "", narration: input.cash ? "Cash sale" : "Accounts Receivable" },
  ];
  for (const line of revenue) {
    rows.push({ code: line.account, debit: 0, credit: line.amount, jobId: line.jobId, narration: "Sales" });
  }
  if (vat > 0.004) rows.push({ code: taxAccount("tax.output.VAT"), debit: 0, credit: vat, jobId: "", narration: "Output VAT 5%" });
  let cogs = 0;
  for (const row of input.cogs || []) {
    const amount = money(row.amount);
    if (amount <= 0.004) continue;
    cogs = money(cogs + amount);
    rows.push({ code: "12000", debit: amount, credit: 0, jobId: String(row.jobId || ""), narration: "Cost of goods sold" });
  }
  if (cogs > 0.004) rows.push({ code: "3000", debit: 0, credit: cogs, jobId: "", narration: "Inventory" });
  return rows;
}

export function journalBalanced(rows: JournalSide[]): boolean {
  const debit = money(rows.reduce((sum, row) => sum + row.debit, 0));
  const credit = money(rows.reduce((sum, row) => sum + row.credit, 0));
  return Math.abs(debit - credit) < 0.001;
}

export function tradingSalesAccount(row: { code: string; name: string; type: string; pnlGroup?: string | null }): boolean {
  if (String(row.type || "").toUpperCase() !== "REVENUE") return false;
  const group = String(row.pnlGroup || "").trim();
  if (group === "other_income") return false;
  if (group === "operating_revenue" || group === "contra_revenue") return true;
  const name = String(row.name || "").trim().toLowerCase();
  if (name === JOB_REVENUE_NAME.toLowerCase() || name === SERVICE_REVENUE_NAME.toLowerCase()) return true;
  if (row.code === SALES_ACCOUNT || row.code === SALES_RETURNS_ACCOUNT) return true;
  if (String(row.code || "").startsWith("41")) return true;
  if (name.includes("sales")) return true;
  return false;
}
