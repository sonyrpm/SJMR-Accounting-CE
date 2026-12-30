import { money } from "./money.ts";
import { taxAccountCodes } from "./tax/accounts.ts";

/** Control, tax, cash, bank and settlement accounts are never job cost or job revenue.
 *  Used only when the account type is missing. A known type is classified from that type. */
const ignoreCodes = () => new Set([
  "1000", "1001", "1002", "1003", "1004", "1005", "1006", "1007",
  "2000", "2001",
  "5000", "5001", "6000", "6003", "6004",
  ...taxAccountCodes(),
  "11046",
]);

export type JobAccountType = "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE" | string;

export type JobJournalLine = {
  jobId?: string | null;
  accountCode: string;
  accountType?: JobAccountType;
  /** INVENTORY counts as material. FIXED_ASSET is excluded from job cost. */
  accountRole?: "INVENTORY" | "FIXED_ASSET" | "" | null;
  debit?: number;
  credit?: number;
  sourceType?: string | null;
};

export type JobCostBucket = "revenue" | "expense" | "material" | "ignore";

export function classifyJobLine(line: JobJournalLine): JobCostBucket {
  const jobId = String(line.jobId || "").trim();
  if (!jobId) return "ignore";
  const source = String(line.sourceType || "");
  if (source === "Receipt" || source === "VendorPayment") return "ignore";
  const role = String(line.accountRole || "");
  if (role === "FIXED_ASSET") return "ignore";
  if (role === "INVENTORY") return "material";
  const code = String(line.accountCode || "");
  const type = String(line.accountType || "");
  if (!type && ignoreCodes().has(code)) return "ignore";
  if (type && ignoreCodes().has(code) && type !== "REVENUE" && type !== "EXPENSE") return "ignore";
  if (code === "3000" || role === "INVENTORY") return "material";
  if (type === "REVENUE") return "revenue";
  if (type === "EXPENSE") return "expense";
  return "ignore";
}

export type JobTotals = {
  revenue: number;
  expense: number;
  material: number;
  /** Profit using general-ledger income and expense only. Inventory is shown apart. */
  result: number;
};

export function summarizeJobLines(lines: JobJournalLine[]): JobTotals {
  let revenue = 0;
  let expense = 0;
  let material = 0;
  for (const line of lines) {
    const bucket = classifyJobLine(line);
    const debit = money(line.debit || 0);
    const credit = money(line.credit || 0);
    if (bucket === "revenue") revenue = money(revenue + credit - debit);
    else if (bucket === "expense") expense = money(expense + debit - credit);
    else if (bucket === "material") material = money(material + debit - credit);
  }
  return { revenue, expense, material, result: money(revenue - expense) };
}

/** Nearest step (default 10). Exact multiples stay exact, so 20% of 500,000 remains 100,000. */
export function roundToStep(amount: number, step: number): number {
  const n = Number(amount);
  if (!Number.isFinite(n)) return 0;
  if (!(step > 0)) return money(n);
  const units = Math.round(n / step);
  return money(units * step);
}

export function billingAmount(contractValue: number, percent: number, roundTo = 10): number {
  return roundToStep((Number(contractValue) || 0) * (Number(percent) || 0) / 100, roundTo);
}

export function revisedContract(original: number, variations: number): number {
  return money((Number(original) || 0) + (Number(variations) || 0));
}

export function billedPercentOf(billedAmount: number, revisedValue: number): number {
  if (!(revisedValue > 0)) return 0;
  return money((Number(billedAmount) || 0) / revisedValue * 100);
}

/** Rejects overbilling. Does not reduce the requested percent. */
export function assertBillingRoom(alreadyPct: number, requestPct: number, maxPct = 100): void {
  const room = money(maxPct - alreadyPct);
  const ask = money(requestPct);
  if (!(ask > 0)) throw new Error("Billing percentage must be greater than zero");
  if (ask - room > 0.009) {
    throw new Error(`Cannot bill ${ask}%. Only ${room < 0 ? 0 : room}% remains available.`);
  }
}

export function nextJobNo(prefix: string, existing: Iterable<string>): string {
  const p = (prefix || "JOB-").trim() || "JOB-";
  const re = new RegExp("^" + p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(\\d+)$", "i");
  let max = 0;
  for (const raw of existing) {
    const m = String(raw || "").trim().match(re);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    if (n > max) max = n;
  }
  return p + String(max + 1).padStart(4, "0");
}

export function invoiceJobOptions<T extends { id: string; customerId: string }>(
  customerId: string,
  catalog: T[],
  pinnedIds: string[] = [],
): T[] {
  const customer = String(customerId || "").trim();
  if (!customer) return [];
  const options = catalog.filter((job) => job.customerId === customer);
  for (const id of pinnedIds) {
    if (!id || options.some((job) => job.id === id)) continue;
    const saved = catalog.find((job) => job.id === id);
    if (saved) options.push(saved);
  }
  return options;
}

export function invoiceJobsAfterCustomerChange<T extends { jobId?: string }>(input: {
  unsaved: boolean;
  customerId: string;
  catalogLoaded: boolean;
  catalog: Array<{ id: string; customerId: string }>;
  headerJobId: string;
  items: T[];
}): { headerJobId: string; items: T[] } {
  const keep = (jobId: string) => {
    const id = String(jobId || "");
    if (!id) return "";
    const row = input.catalog.find((job) => job.id === id);
    if (!row) return input.catalogLoaded ? "" : id;
    return row.customerId === input.customerId ? id : "";
  };
  const headerJobId = keep(input.headerJobId);
  if (!input.unsaved) return { headerJobId, items: input.items };
  return {
    headerJobId,
    items: input.items.map((item) => ({ ...item, jobId: keep(item.jobId || "") })),
  };
}

export function invoiceJobCustomerError(input: {
  customerId: string;
  jobIds: string[];
  jobs: Array<{ id: string; jobNo?: string; name?: string; customerId: string; companyId?: string }>;
  companyId?: string;
}): string {
  const company = input.companyId || "company";
  const customer = String(input.customerId || "");
  for (const raw of input.jobIds) {
    const id = String(raw || "").trim();
    if (!id) continue;
    const job = input.jobs.find((row) => row.id === id);
    if (!job || (job.companyId && job.companyId !== company)) return "Job is not in this company";
    if (job.customerId !== customer) {
      const label = [job.jobNo, job.name].filter(Boolean).join(" ") || "This job";
      return `${label} belongs to a different customer. Choose a job for this customer.`;
    }
  }
  return "";
}

export type JobActivityCounts = {
  invoices: number;
  purchases: number;
  creditNotes: number;
  debitNotes: number;
  vouchers: number;
  billing: number;
  expenses: number;
  hours: number;
  variations: number;
};

export function jobDeleteRefusal(jobNo: string, name: string, counts: JobActivityCounts): string {
  const bits: string[] = [];
  const add = (n: number, one: string, many: string) => {
    if (n > 0) bits.push(`${n} ${n === 1 ? one : many}`);
  };
  add(counts.invoices, "invoice line", "invoice lines");
  add(counts.purchases, "purchase line", "purchase lines");
  add(counts.creditNotes, "credit note", "credit notes");
  add(counts.debitNotes, "debit note", "debit notes");
  add(counts.vouchers, "voucher line", "voucher lines");
  add(counts.billing, "billing record", "billing records");
  add(counts.expenses, "direct expense", "direct expenses");
  add(counts.hours, "hours record", "hours records");
  add(counts.variations, "variation", "variations");
  if (!bits.length) return "";
  return `${jobNo} ${name} cannot be deleted because it has ${bits.join(", ")}. Close or cancel the job instead. Accounting history is not deleted.`;
}

/** A billing row stays on the active Job only while its source document is still live. */
export function staleJobBillingReason(row: {
  status?: string | null;
  invoiceId?: string | null;
  invoiceExists?: boolean;
  creditNoteId?: string | null;
  creditNoteExists?: boolean;
}): string {
  const status = String(row.status || "");
  const credit = String(row.creditNoteId || "").trim();
  const invoice = String(row.invoiceId || "").trim();
  if (status !== "posted") return "not-posted";
  if (credit) return row.creditNoteExists === false ? "credit-note-gone" : "";
  if (invoice) return row.invoiceExists === false ? "invoice-gone" : "";
  return "no-document";
}

export function jobRemovalPlan(input: {
  invoices: number;
  sharedInvoices: number;
  purchases: number;
  creditNotes: number;
  debitNotes: number;
  receipts: number;
  expenses: number;
  otherVouchers: number;
  liveBilling: number;
  historicalVouchers: number;
  supplierPayments?: number;
}): { blockers: string[]; outcome: "blocked" | "delete-active" | "archive-with-history" } {
  const blockers: string[] = [];
  const add = (n: number, text: string) => {
    if (n > 0) blockers.push(`${n} ${text}`);
  };
  add(input.invoices, "live invoice");
  add(input.sharedInvoices, "invoice shared with another job");
  add(input.purchases, "live purchase");
  add(input.creditNotes, "live credit note");
  add(input.debitNotes, "live debit note");
  add(input.receipts, "receipt");
  add(input.supplierPayments || 0, "supplier payment");
  add(input.expenses, "direct job expense");
  add(input.otherVouchers, "other posted voucher");
  add(input.liveBilling, "live billing row");
  if (blockers.length) return { blockers, outcome: "blocked" };
  if (input.historicalVouchers > 0) return { blockers, outcome: "archive-with-history" };
  return { blockers, outcome: "delete-active" };
}

export function scaleJobShares<T extends { amount: number }>(rows: T[], target: number): T[] {
  const sum = money(rows.reduce((s, r) => s + (Number(r.amount) || 0), 0));
  if (!(sum > 0) || !rows.length) return rows;
  const goal = money(target);
  const out = rows.map((r) => ({ ...r, amount: money((Number(r.amount) || 0) * goal / sum) }));
  const used = money(out.reduce((s, r) => s + r.amount, 0));
  const drift = money(goal - used);
  if (Math.abs(drift) >= 0.001 && out.length) out[out.length - 1] = { ...out[out.length - 1], amount: money(out[out.length - 1].amount + drift) };
  return out;
}

export type JobLineRef = {
  id?: string;
  itemId?: string | null;
  description?: string;
  extraDesc?: string | null;
  quantity?: number;
  unitPrice?: number;
  amount?: number;
  jobId?: string | null;
};

function jobLineFingerprint(line: JobLineRef): string {
  return [
    String(line.itemId || ""),
    String(line.description || "").trim(),
    String(line.extraDesc || "").trim(),
    money(line.quantity),
    money(line.unitPrice),
  ].join("\u001f");
}

/**
 * When Job Work is off, keep the job already stored on that same line.
 * Match by the saved line id, or by one unique fingerprint. Never by row position.
 */
export function preserveFrozenJobs<T extends JobLineRef>(stored: JobLineRef[], next: T[]): T[] {
  const used = new Set<number>();
  return next.map((line) => {
    const id = String(line.id || "");
    let match = -1;
    if (id) match = stored.findIndex((row, index) => !used.has(index) && String(row.id || "") === id);
    if (match < 0) {
      const key = jobLineFingerprint(line);
      const hits = stored
        .map((_row, index) => index)
        .filter((index) => !used.has(index) && jobLineFingerprint(stored[index]) === key);
      if (hits.length === 1) match = hits[0];
    }
    if (match >= 0) used.add(match);
    return { ...line, jobId: match >= 0 ? String(stored[match].jobId || "") : "" };
  });
}

export function jobAmount(lines: JobLineRef[], jobId: string): number {
  return money(lines.filter((line) => String(line.jobId || "") === jobId).reduce((sum, line) => sum + money(line.amount), 0));
}

/** Job ids whose money moved. A new job counts as a move from zero. */
export function changedJobIds(before: JobLineRef[], after: JobLineRef[]): string[] {
  const ids = new Set<string>();
  for (const line of [...before, ...after]) {
    const id = String(line.jobId || "");
    if (id) ids.add(id);
  }
  return [...ids].filter((id) => Math.abs(jobAmount(before, id) - jobAmount(after, id)) > 0.009);
}

/** A closed job may stay on a document. Its money must not move. */
export function closedJobDrift(before: JobLineRef[], after: JobLineRef[], closedIds: Iterable<string>): string {
  for (const id of closedIds) {
    if (!id) continue;
    if (Math.abs(jobAmount(before, id) - jobAmount(after, id)) > 0.009) {
      return "This job is closed. Its allocation cannot change.";
    }
  }
  return "";
}

export type NoteShare = { jobId: string; net: number; cogs: number };

/** Split a credit or debit note across the source document's jobs. */
export function allocateNoteShares(
  lines: Array<{ jobId?: string | null; amount: number }>,
  net: number,
  cogs: number,
): NoteShare[] {
  const base = lines
    .map((line) => ({ jobId: String(line.jobId || ""), amount: money(line.amount) }))
    .filter((line) => line.amount > 0.009);
  const goal = money(net);
  const cost = money(cogs);
  if (!base.length) return [{ jobId: "", net: goal, cogs: cost }];
  const nets = scaleJobShares(base, goal);
  const costs = scaleJobShares(base, cost);
  return nets.map((row, index) => ({
    jobId: row.jobId,
    net: row.amount,
    cogs: costs[index]?.amount || 0,
  }));
}

export function isMissingJobColumnError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return msg.includes("job_id") && (msg.includes("does not exist") || msg.includes("no such column") || msg.includes("undefined column"));
}

export function invoiceCountsForContract(status: string): boolean {
  const value = String(status || "").trim().toUpperCase();
  return value !== "CANCELLED" && value !== "VOID" && value !== "REVERSED" && value !== "DRAFT";
}

export type DirectContractRole = "contract" | "unresolved";

/** Percentage-only jobs do not treat a bare job tag as contract billing. */
export function directContractRole(billingMethod: string): DirectContractRole {
  const method = String(billingMethod || "both");
  return method === "item" || method === "both" ? "contract" : "unresolved";
}

/** Share a header discount across document lines. The last line absorbs rounding. */
export function allocateInvoiceDiscount<T extends { amount: number }>(lines: T[], discount: number): T[] {
  const prepared = lines.map((line) => ({ ...line, amount: money(line.amount) }));
  const subtotal = money(prepared.reduce((sum, line) => sum + line.amount, 0));
  const disc = money(Math.min(Math.max(0, Number(discount) || 0), Math.max(0, subtotal)));
  if (!(disc > 0) || !(subtotal > 0)) return prepared;
  return scaleJobShares(prepared, money(subtotal - disc));
}

export function creditNoteNet(amount: number, vatAmount: number): number {
  return money(money(amount) - money(vatAmount));
}

export type ContractInvoiceInput = {
  id: string;
  status: string;
  subtotal: number;
  discount: number;
  lines: Array<{ jobId: string; amount: number }>;
};

export type ContractPercentageInput = {
  invoiceId: string;
  creditNoteId?: string;
  amount: number;
};

export type ContractCreditInput = {
  id: string;
  invoiceId?: string;
  jobId?: string;
  net: number;
};

export type ContractBillingPosition = {
  revised: number;
  billed: number;
  /** Null when the revised contract is not positive. Never Infinity. */
  percent: number | null;
  unbilled: number;
  overbilled: number;
  directBilled: number;
  percentageBilled: number;
  credits: number;
  mismatched: string[];
  unresolvedInvoiceIds: string[];
  duplicateInvoiceIds: string[];
  unresolvedCreditIds: string[];
};

function jobShare(
  lines: Array<{ jobId: string; amount: number }>,
  discount: number,
  jobId: string,
): { job: number; all: number } {
  const scaled = allocateInvoiceDiscount(
    lines.map((line) => ({ jobId: String(line.jobId || ""), amount: money(line.amount) })),
    discount,
  );
  const all = money(scaled.reduce((sum, line) => sum + (line.amount > 0 ? line.amount : 0), 0));
  const job = money(scaled.filter((line) => line.jobId === jobId && line.amount > 0).reduce((sum, line) => sum + line.amount, 0));
  return { job, all };
}

/**
 * One contract-billing total for the job form, remaining-capacity checks and every job report.
 * A percentage row and the same invoice's lines count once. Percentage history wins when both exist.
 * Direct lines count only when the job's billing method is item or both.
 * Credit notes already stored on job billing are not subtracted again.
 */
export function contractPositionFromSources(input: {
  revised: number;
  billingMethod: string;
  jobId: string;
  invoices: ContractInvoiceInput[];
  percentages: ContractPercentageInput[];
  credits: ContractCreditInput[];
  excludeInvoiceId?: string;
}): ContractBillingPosition {
  const jobId = String(input.jobId || "");
  const revised = money(input.revised);
  const excluded = String(input.excludeInvoiceId || "");
  const role = directContractRole(input.billingMethod);
  const pctByInvoice = new Map<string, { bill: number; credits: number; creditIds: Set<string>; positiveCount: number }>();
  for (const row of input.percentages) {
    const invoiceId = String(row.invoiceId || "");
    if (!invoiceId) continue;
    const slot = pctByInvoice.get(invoiceId) || { bill: 0, credits: 0, creditIds: new Set<string>(), positiveCount: 0 };
    const creditId = String(row.creditNoteId || "");
    const amount = money(row.amount);
    if (creditId) {
      if (amount !== 0) slot.credits = money(slot.credits + Math.abs(amount));
      slot.creditIds.add(creditId);
    } else if (amount > 0.009) {
      slot.bill = money(slot.bill + amount);
      slot.positiveCount += 1;
    } else if (amount < -0.009) {
      slot.credits = money(slot.credits + Math.abs(amount));
    }
    pctByInvoice.set(invoiceId, slot);
  }

  let directBilled = 0;
  let percentageBilled = 0;
  let creditsApplied = 0;
  const mismatched: string[] = [];
  const unresolvedInvoiceIds: string[] = [];
  const duplicateInvoiceIds: string[] = [];
  const unresolvedCreditIds: string[] = [];
  const seen = new Set<string>();

  const extraCredit = (invoice: ContractInvoiceInput, known: Set<string>) => {
    let extra = 0;
    const share = jobShare(invoice.lines, invoice.discount, jobId);
    for (const credit of input.credits) {
      if (String(credit.invoiceId || "") !== invoice.id) continue;
      if (known.has(credit.id)) continue;
      const net = money(credit.net);
      if (!(net > 0.009)) continue;
      if (!(share.all > 0)) {
        if (String(credit.jobId || "") === jobId) extra = money(extra + net);
        continue;
      }
      extra = money(extra + money((net * share.job) / share.all));
    }
    return extra;
  };

  for (const invoice of input.invoices) {
    const id = String(invoice.id || "");
    if (!id) continue;
    seen.add(id);
    const pct = pctByInvoice.get(id);
    if (!invoiceCountsForContract(invoice.status)) {
      if (pct && (pct.bill > 0.009 || pct.credits > 0.009)) unresolvedInvoiceIds.push(id);
      continue;
    }
    const doc = id === excluded ? 0 : jobShare(invoice.lines, invoice.discount, jobId).job;
    if (pct && pct.positiveCount > 1) duplicateInvoiceIds.push(id);
    const extra = extraCredit(invoice, pct?.creditIds || new Set());
    if (pct && pct.bill > 0.009) {
      if (doc > 0.009 && Math.abs(money(doc - pct.bill)) > 0.05) mismatched.push(id);
      percentageBilled = money(percentageBilled + pct.bill);
      creditsApplied = money(creditsApplied + money(pct.credits + extra));
    } else if (doc > 0.009 || extra > 0.009) {
      if (role === "contract") {
        directBilled = money(directBilled + doc);
        creditsApplied = money(creditsApplied + extra);
      } else if (doc > 0.009) {
        unresolvedInvoiceIds.push(id);
      }
    }
  }

  for (const [invoiceId, pct] of pctByInvoice) {
    if (seen.has(invoiceId)) continue;
    if (pct.bill > 0.009 || pct.credits > 0.009) {
      percentageBilled = money(percentageBilled + pct.bill);
      creditsApplied = money(creditsApplied + pct.credits);
      unresolvedInvoiceIds.push(invoiceId);
    }
  }

  for (const credit of input.credits) {
    if (!String(credit.invoiceId || "").trim()) unresolvedCreditIds.push(credit.id);
  }

  const billed = money(directBilled + percentageBilled - creditsApplied);
  const unbilled = money(revised - billed);
  const overbilled = unbilled < -0.009 ? money(-unbilled) : 0;
  const percent = !(revised > 0) ? null : money((billed / revised) * 100);
  return {
    revised,
    billed,
    percent,
    unbilled,
    overbilled,
    directBilled,
    percentageBilled,
    credits: creditsApplied,
    mismatched,
    unresolvedInvoiceIds,
    duplicateInvoiceIds,
    unresolvedCreditIds,
  };
}
