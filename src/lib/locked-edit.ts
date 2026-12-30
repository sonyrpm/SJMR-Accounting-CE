import { assertYearOpen } from "@/lib/year-open";
import type { Sql } from "./db";

/** A missing/old company setting never grants the Admin exception. */
export function canEditLockedTransactions(role?: string | null, settings?: { admin_locked_edit_enabled?: boolean | null } | null) {
  return role === "SUPERADMIN" || (role === "ADMIN" && settings?.admin_locked_edit_enabled === true);
}

/** Developer-controlled access to manual and tax journal corrections; defaults on for existing books. */
export function canManageAdminJournals(role?: string | null, settings?: { admin_journal_edit_enabled?: boolean | null } | null, licenceAllows = true) {
  // Fix 385: an Administrator also needs the licence (module "adminJournalEdit", default on; the licence admin can switch it off per licence or per PC)
  return role === "SUPERADMIN" || (role === "ADMIN" && licenceAllows && settings?.admin_journal_edit_enabled !== false);
}

export function importedJournalSource(source: unknown) {
  return ["Tally", "vyb migration", "QuickBooks"].includes(String(source || "").trim());
}

/** Fix 137: the Developer (SuperAdmin) may edit or delete ANY live journal; the books themselves refuse a closed financial year. */
export function powerJournalAllowed(role?: string | null) {
  return role === "SUPERADMIN";
}

export function journalIsHistory(row: Record<string, unknown>) {
  return Boolean(row.reversed_by || row.reversal_of) || ["REVERSED", "VOID", "CANCELLED"].includes(String(row.status || "")) || ["REVERSAL", "PAYROLL_REV"].includes(String(row.voucher_type || "")) || row.journal_kind === "REVERSAL";
}

/** Generated journals are edited only through their original document. */
export function sourceEditTarget(source: unknown, id: unknown) {
  const routes: Record<string, string> = { Invoice: "/invoices/", Purchase: "/purchases/", Receipt: "/receipts/", VendorPayment: "/vendor-payments/", CreditNote: "/credit-notes/", DebitNote: "/debit-notes/" };
  const route = routes[String(source || "")];
  return route && String(id || "").trim() ? `${route}${encodeURIComponent(String(id))}` : "";
}

/** Missing legacy allocation tables are allowed; an unreadable existing table is not. */
export async function assertUnlockedDocumentDelete(sql: Sql, kind: "invoice" | "purchase", id: string) {
  const tables = kind === "invoice" ? ["receipts", "receipt_allocations", "credit_notes"] : ["vendor_payments", "vendor_payment_allocations", "debit_notes"];
  const column = kind === "invoice" ? "invoice_id" : "purchase_id";
  for (const table of tables) {
    const present = await sql.query<{ t: string | null }>("select to_regclass($1)::text as t", [table]);
    if (!present[0]?.t) continue;
    const count = await sql.query<{ n: number }>(`select count(*)::int as n from ${table} where ${column} = $1`, [id]);
    if (Number(count[0]?.n || 0) > 0) throw new Error("This transaction is locked by a linked settlement or note and cannot be deleted.");
  }
}

/**
 * Friendly refusal before a journal of a closed financial year is reversed or replaced (Fix 137). The books' own year-end lock
 * refuses it anyway, but its error is hidden by the line-insert fallbacks, so the person would only see "transaction aborted".
 */
export async function assertJournalYearOpen(sql: Sql, date: unknown) {
  await assertYearOpen(sql, date, "a journal");
}
