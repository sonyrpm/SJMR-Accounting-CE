import { OVERDUE_DAYS, type DocFilter } from "./phone-list.ts";

/**
 * Fix 859: the All / Unpaid / Overdue / Paid buttons of the invoice and bill lists. A list holds the first 200 documents, so on a
 * full list the main PC looks for the unpaid, overdue or paid ones among all documents. The rule is the one of `matchesFilter`.
 */
export type ListShow = { show: Exclude<DocFilter, "all"> | ""; today: string };

/** The most documents the invoice and bill lists hold. */
export const LIST_LIMIT = 200;

export function readListShow(show: unknown, today: unknown): ListShow {
  const name = String(show ?? "");
  const day = String(today ?? "").slice(0, 10);
  if (name !== "unpaid" && name !== "overdue" && name !== "paid") return { show: "", today: "" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { show: "", today: "" };
  return { show: name, today: day };
}

/** The SQL condition for a table alias. Only fixed words and a checked date go into the text. */
export function listShowSql({ show, today }: ListShow, alias: string, dateColumn: string): string {
  if (!show || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return "";
  const status = `upper(coalesce(${alias}.status, ''))`;
  const open = `${status} not in ('CANCELLED', 'VOID', 'DRAFT')`;
  if (show === "paid") return `(${status} = 'PAID' or (${open} and coalesce(${alias}.balance, 0) <= 0.005))`;
  const unpaid = `${open} and ${status} <> 'PAID' and coalesce(${alias}.balance, 0) > 0.005`;
  if (show === "unpaid") return `(${unpaid})`;
  return `(${unpaid} and ${alias}.${dateColumn}::date < date '${today}' - ${OVERDUE_DAYS})`;
}

/** The sum under a column. A row that gives null (cancelled, bounced cheque) is not counted. Added in whole thousandths. */
export function listTotal<T>(rows: T[], read: (row: T) => number | null): { sum: number; skipped: number } {
  let units = 0;
  let skipped = 0;
  for (const row of rows) {
    const value = read(row);
    if (value === null || !Number.isFinite(value)) skipped += 1;
    else units += Math.round(value * 1000);
  }
  return { sum: units / 1000, skipped };
}

/** An amount of a document for the total: null when the document is cancelled. A draft quotation counts: it is a valid offer in the list. */
export const countedAmount = (status: string, amount: number): number | null =>
  ["CANCELLED", "VOID", "REVERSED"].includes(String(status || "").toUpperCase()) ? null : Number(amount) || 0;

/** A receipt or payment whose cheque bounced or was cancelled moved no money. */
export const countedMoney = (pdcStatus: string, amount: number): number | null =>
  ["BOUNCED", "CANCELLED"].includes(String(pdcStatus || "").toUpperCase()) ? null : Number(amount) || 0;

const WORDS: Record<string, string> = { PARTIALLY_PAID: "Part paid", PARTIAL: "Part paid" };
/** A status in normal letters: PARTIALLY_PAID gives "Part paid", SENT gives "Sent". */
export function statusLabel(status: string): string {
  const key = String(status || "").trim().toUpperCase().replace(/\s+/g, "_");
  if (WORDS[key]) return WORDS[key];
  const text = key.replace(/_/g, " ").toLowerCase();
  return text ? text[0].toUpperCase() + text.slice(1) : "";
}
