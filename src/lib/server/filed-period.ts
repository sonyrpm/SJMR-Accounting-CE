import type { Sql } from "@/lib/db";
import { writeAudit } from "@/lib/staff";
import type { Staff } from "@/lib/types";
import { filedPeriodMessage, findFiledPeriod } from "@/lib/filed-period";
import { requireHiSec } from "@/lib/server/hi-sec";

/**
 * Called by the sales and purchase document saves before anything is written. A document dated in a filed VAT / GST period (or an
 * existing one that already sits in one) is refused with the warning unless the Hi-Sec PIN came with the save; the window then asks
 * for it and sends the save again. The override is written to the audit trail.
 */
export async function guardFiledPeriod(
  sql: Sql,
  userId: string,
  staff: Staff,
  a: { dates: unknown[]; saved?: { table: string; column: string; id: unknown }; pin?: unknown; what: string; docNo?: string },
) {
  const hit = await findFiledPeriod(sql, a.dates, a.saved);
  if (!hit) return;
  const pin = String(a.pin ?? "").trim();
  if (!pin) throw new Error(filedPeriodMessage(hit, a.what));
  await requireHiSec(sql, userId, pin);
  await writeAudit(sql, staff, {
    action: "FILED_PERIOD_SAVE",
    entityType: a.what,
    entityNo: a.docNo || "",
    notes: `Saved into the filed return ${hit.from} to ${hit.to}${hit.reference ? ` (${hit.reference})` : ""} with the Hi-Sec PIN.`,
  });
}
