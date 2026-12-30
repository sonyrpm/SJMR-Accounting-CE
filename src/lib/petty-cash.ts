/**
 * Fix 787: petty cash sheets. A sheet is a person's notes (money received, money spent). Nothing reaches the company accounts
 * until a month is posted: then ALL the month's spending is gathered by expense and posted as ONE journal against one cash account.
 * This file holds the pure rules (balances, month sheet, month gathering, text clean-up); the server module only stores.
 */
import { money } from "@/lib/money";

export type PettyDateRange = { from: string; to: string };
export const PETTY_RANGE_REF = "PETTY-RANGE:";

export type PettyKind = "RECEIVED" | "PAID" | "RETURNED";
export const pettyFeatures = {
  quickBills:"Quick purchase bills", cashReport:"Monthly cash purchase report",
  billSeries:"Separate payment voucher series", billAttachment:"Require attachment for quick bills",
  budget: "Monthly spending budget", closing: "Month-end checklist",
  scan: "Scan expense receipts and suggest an account", mobile: "Quick phone expense",
  overview:"All people overview", compare:"Compare expenses with last month", search:"Search across months",
  replenish:"Replenish to float limit", transfer:"Transfer between people", bulk:"Enter expenses in a grid",
  quick:"Quick expense buttons", copy:"Duplicate an expense", repeat:"Repeat last month’s expenses",
  link:"Link a paid purchase bill", exclude:"Exclude expenses posted elsewhere", duplicates:"Warn about duplicate expenses",
  missing:"Warn about missing receipts", archive:"Back up and restore monthly receipts", compress:"Compress camera photos",
  carry:"Check the previous closing count", signed:"A4 statement with acknowledgement and signatures",
  negative:"Warn or block negative balances", history:"Show change history",
  returns: "Return money to the manager", count: "Cash count and adjustments", receipts: "Receipt images and PDFs",
  check: "Ledger reconciliation", limits: "Float limits and overdue warnings", approval: "Manager approval before posting",
  whatsapp: "WhatsApp statements", opening: "Post opening balances",
};
export type PettyOptions = Partial<Record<keyof typeof pettyFeatures, boolean>> & {billExpenseAccount?:string;billPrefix?:string;billDigits?:number;billStart?:number;billYear?:boolean;monthlyBudget?:number;threshold?:number;block?:boolean;quickExpenseGroupIds?:string[]};
/** Fix 811: `note` is an optional description of one split line (kept only when filled, so older lines stay as they are). */
export type PettyLine = { code: string; amount: number; calc?: string; note?: string };
export type PettyEntry = {
  id: string;
  personId: string;
  date: string; // YYYY-MM-DD
  kind: PettyKind;
  /** HH:MM the entry was recorded at (empty on entries made before Fix 789). */
  time: string;
  description: string;
  calc: string;
  amount: number;
  lines: PettyLine[];
  fromAccount: string;
  voucherId: string;
  jvNo: string;
  cohSentAt: string;
  postId: string;
  revision?: string; excluded?:string; billPending?: boolean; purchaseId?: string; paymentId?: string; receiptFile?: string;
  purchaseBill?: boolean;
  billNumber?: string;
  /** Fix 826: the supplier of the linked purchase bill (cash purchase), shown on the sheet and the printed statement. */
  supplierName?: string;
};
export type PettyPerson = { id: string; name: string; opening: number; openingDate: string; active: boolean };

export const MAX_CALC_LENGTH = 200;
const CALC_OK = /^[0-9+\-*/xX×÷−().,\s]*$/;

/**
 * Fix 789: the Calculation of a split entry = the sums of every expense line joined with "+", so 1+2+3 | 4 | 5 gives 1+2+3+4+5.
 * A line that uses × or ÷ goes in brackets so the left-to-right calculator still reads it right. One plain line has no calculation.
 */
export function combinedCalc(lines: Array<{ amount: number; calc?: string }>): string {
  const parts = lines.map((l) => { const c = cleanCalc(l.calc); return c || String(l.amount); });
  if (parts.length === 1 && !cleanCalc(lines[0]?.calc)) return "";
  const text = parts.map((x) => (parts.length > 1 && /[*/xX×÷]/.test(x) ? `(${x})` : x)).join("+");
  return text.length > MAX_CALC_LENGTH ? "" : text;
}

/** The sums text kept beside an amount: only digits and calculator signs, never markup. A plain number is not a calculation. */
export function cleanCalc(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  if (raw.length > MAX_CALC_LENGTH || !CALC_OK.test(raw)) return "";
  const compact = raw.replace(/\s+/g, "");
  if (/^[+-]?\d+(\.\d+)?$/.test(compact)) return "";
  return compact;
}

export function monthOf(date: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.slice(0, 7) : "";
}
export function validMonth(month: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
}
export function monthEnd(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, "0")}`;
}
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][m - 1] || ""} ${y}`;
}

/** The text shown in the Calculation column: what was typed, else the split amounts added up, else nothing. */
export function entryCalcText(entry: Pick<PettyEntry, "calc" | "lines" | "kind">): string {
  if (entry.calc) return entry.calc;
  if (entry.kind === "PAID" && entry.lines.length > 1) return entry.lines.map((l) => String(money(l.amount))).join("+");
  return "";
}

export type SheetRow = PettyEntry & { received: number; paid: number; balance: number; calcText: string; expenseLabel: string };

/** Balance of a person on a date: opening plus everything dated up to and including it. */
export function balanceAt(person: Pick<PettyPerson, "opening">, entries: PettyEntry[], upTo?: string): number {
  let b = money(person.opening);
  for (const e of entries) {
    if (upTo && e.date > upTo) continue;
    b = money(b + (e.kind === "RECEIVED" ? e.amount : -e.amount));
  }
  return b;
}

/** One person's sheet for a month: the balance carried forward, then each entry with its running balance. */
export function buildSheet(person: PettyPerson, entries: PettyEntry[], month: string, expenseName: (code: string) => string = (c) => c, accountName: (code: string) => string = (c) => c, range?: PettyDateRange) {
  const mine = entries.filter((e) => e.personId === person.id).sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time)); // a stable sort: entries of one minute keep the order the database gave (time, then recorded order)
  const before = mine.filter((e) => range ? e.date < range.from : e.date.slice(0, 7) < month);
  const inMonth = mine.filter((e) => range ? e.date >= range.from && e.date <= range.to : e.date.slice(0, 7) === month);
  const carried = balanceAt(person, before);
  let running = carried;
  let received = 0;
  let paid = 0;
  const rows: SheetRow[] = inMonth.map((e) => {
    const r = e.kind === "RECEIVED" ? e.amount : 0;
    const p = e.kind === "RECEIVED" ? 0 : e.amount;
    running = money(running + r - p);
    received = money(received + r);
    paid = money(paid + p);
    const codes = Array.from(new Set(e.lines.map((l) => l.code).filter(Boolean)));
    const expenseLabel = e.postId?.startsWith("transfer-") ? "Internal transfer" : e.kind === "RETURNED" ? `Returned to ${accountName(e.fromAccount)}` : e.kind === "RECEIVED" ? (e.fromAccount ? `From ${accountName(e.fromAccount)}` : "") : codes.length > 1 ? `Split (${codes.length})` : codes.length ? expenseName(codes[0]) : "";
    const notes = e.kind === "PAID" ? e.lines.map((l) => String(l.note || "").trim()).filter(Boolean) : [];
    const noted = notes.length && expenseLabel ? `${expenseLabel} · ${notes.join("; ")}` : expenseLabel;
    return { ...e, received: r, paid: p, balance: running, calcText: entryCalcText(e), expenseLabel: e.excluded ? "Excluded · "+e.excluded : e.purchaseBill ? (e.purchaseId && e.supplierName ? [noted, "Cash purchase", e.billNumber ? `Bill ${e.billNumber}` : "", e.supplierName] : [noted, "Purchase bill", e.billNumber]).filter(Boolean).join(" · ") : noted };
  });
  return { carried, rows, received, paid, closing: running };
}

export type PettyEntryInput = { personId: string; date: string; time?: unknown; kind: string; description: string; amount: unknown; calc?: unknown; lines?: unknown; from?: unknown };

/** Checks one entry before it is stored. Returns the clean entry or the reason in plain words. */
export function checkEntry(input: PettyEntryInput, accountCodes: Set<string>, cashCodes: Set<string> = new Set()): { ok: true; value: { date: string; time: string; kind: PettyKind; description: string; calc: string; amount: number; lines: PettyLine[]; from: string } } | { ok: false; error: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input.date || ""))) return { ok: false, error: "Choose a valid date." };
  const kind = input.kind === "RECEIVED" ? "RECEIVED" : input.kind === "PAID" ? "PAID" : input.kind === "RETURNED" ? "RETURNED" : null;
  if (!kind) return { ok: false, error: "Choose money received, spent or returned." };
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || money(amount) <= 0) return { ok: false, error: "Enter an amount above zero." };
  if (amount > 1e12) return { ok: false, error: "That amount is too large." };
  const description = String(input.description ?? "").trim().slice(0, 300);
  const calc = cleanCalc(input.calc);
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(input.time ?? "")) ? String(input.time) : "";
  if (kind !== "PAID") {
    const from = String(input.from ?? "").trim();
    if (!cashCodes.has(from)) return { ok: false, error: "Choose the cash or bank account the money comes from." };
    return { ok: true, value: { date: input.date, time, kind, description, calc, amount: money(amount), lines: [], from } };
  }
  const raw = Array.isArray(input.lines) ? input.lines : [];
  if (!raw.length) return { ok: false, error: "Choose an expense for this Paid amount." };
  if (raw.length > 30) return { ok: false, error: "Split into at most 30 lines." };
  const lines: PettyLine[] = [];
  for (const l of raw as Array<Record<string, unknown>>) {
    const code = String(l?.code ?? "").trim();
    const a = Number(l?.amount);
    if (!accountCodes.has(code)) return { ok: false, error: "Choose an active posting account for every line." };
    if (!Number.isFinite(a) || money(a) <= 0) return { ok: false, error: "Every split line needs an amount above zero." };
    const note = String(l?.note ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    lines.push(note ? { code, amount: money(a), calc: cleanCalc(l?.calc), note } : { code, amount: money(a), calc: cleanCalc(l?.calc) });
  }
  const sum = money(lines.reduce((s, l) => s + l.amount, 0));
  if (sum !== money(amount)) return { ok: false, error: `The split lines add up to ${sum.toFixed(2)}, not ${money(amount).toFixed(2)}.` };
  return { ok: true, value: { date: input.date, time, kind, description, calc, amount: money(amount), lines, from: "" } };
}

/**
 * Fix 842: the duplicate key of a spent entry: amount, description (case and spaces ignored) and the expense accounts used.
 * Before, only amount + date + description counted, so two different expenses of the same amount with no description were flagged.
 */
export function duplicateKey(e: { amount: number; description: string; lines: Array<{ code: string }> }): string {
  const codes = Array.from(new Set(e.lines.map((l) => String(l.code || "").trim()).filter(Boolean))).sort().join(",");
  return `${money(Number(e.amount))}|${String(e.description || "").trim().toLowerCase().replace(/\s+/g, " ")}|${codes}`;
}

/** Every unposted PAID line of a month, gathered by expense and by person: what the one journal will post. */
export function gatherMonth(people: Array<Pick<PettyPerson, "id" | "name">>, entries: PettyEntry[], month: string, range?: PettyDateRange) {
  const open = entries.filter(e => e.kind === "PAID" && !e.purchaseBill && !e.excluded && !e.postId &&
    (range ? e.date >= range.from && e.date <= range.to : e.date.slice(0, 7) === month));
  const byCode = new Map<string, { code: string; total: number; perPerson: Record<string, number> }>();
  for (const e of open) {
    for (const l of e.lines) {
      const row = byCode.get(l.code) || { code: l.code, total: 0, perPerson: {} };
      row.total = money(row.total + l.amount);
      row.perPerson[e.personId] = money((row.perPerson[e.personId] || 0) + l.amount);
      byCode.set(l.code, row);
    }
  }
  const personTotals: Record<string, number> = {};
  for (const e of open) personTotals[e.personId] = money((personTotals[e.personId] || 0) + e.amount);
  const rows = Array.from(byCode.values()).sort((a, b) => a.code.localeCompare(b.code));
  const total = money(rows.reduce((s, r) => s + r.total, 0));
  const used = people.filter((p) => personTotals[p.id] !== undefined);
  return { entries: open.length, rows, total, personTotals, people: used };
}

/**
 * Fix 789: what one person spent in a month, expense by expense. Every PAID entry counts by its lines (a split entry counts under each of its expenses);
 * money received and the opening balance are not expenses. Largest first.
 */
export function expenseSummary(rows: Array<{ kind: PettyKind; lines: PettyLine[] }>, nameOf: (code: string) => string = (c) => c) {
  const byCode = new Map<string, { code: string; name: string; entries: number; amount: number }>();
  for (const r of rows) {
    if (r.kind !== "PAID") continue;
    for (const l of r.lines) {
      if (!l.code) continue;
      const hit = byCode.get(l.code) || { code: l.code, name: nameOf(l.code), entries: 0, amount: 0 };
      hit.entries += 1; hit.amount = money(hit.amount + l.amount);
      byCode.set(l.code, hit);
    }
  }
  const list = Array.from(byCode.values()).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
  const total = money(list.reduce((s, x) => s + x.amount, 0));
  return { rows: list.map((x) => ({ ...x, share: total > 0 ? Math.round((x.amount / total) * 1000) / 10 : 0 })), total };
}

/**
 * Fix 800: the note put on a purchase bill (and its payment) that was made from a petty cash expense: who gave the bill,
 * when the expense was recorded, and when it was paid. `time` may be empty for entries made before the time was kept.
 */
export function pettyBillNote(person: string, recordedDate: string, recordedTime: string, paidDate: string, paidTime: string): string {
  const day = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : iso);
  const at = (d: string, t: string) => [day(d), t].filter(Boolean).join(" ");
  return `Petty cash · Bill given by ${person} · Expense recorded ${at(recordedDate, recordedTime)} · Paid ${at(paidDate, paidTime)}`;
}
