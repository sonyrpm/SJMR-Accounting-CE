import { money } from "@/lib/money";

export type AllocLine = { id: string; amount: number };

/** Lines the user ticked. Empty array means a fully unallocated receipt or payment. */
export function normalizeAllocations(raw: unknown): AllocLine[] {
  if (!Array.isArray(raw)) return [];
  const out: AllocLine[] = [];
  const seen = new Set<string>();
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const rec = row as { id?: unknown; invoiceId?: unknown; purchaseId?: unknown; amount?: unknown };
    const id = String(rec.id || rec.invoiceId || rec.purchaseId || "").trim();
    const amount = money(rec.amount);
    if (!id || amount <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, amount });
  }
  return out;
}

export function allocationTotal(lines: AllocLine[]): number {
  return money(lines.reduce((sum, line) => sum + line.amount, 0));
}

/** Pool is amount received/paid plus any settlement discount already used by this voucher. */
export function allocationCapMessage(total: number, received: number, discount: number): string | null {
  const pool = money(received + discount);
  const allocated = money(total);
  if (allocated - pool <= 0.009) return null;
  if (money(discount) > 0) {
    return `Total allocated (${allocated.toFixed(2)}) exceeds amount received plus discount (${pool.toFixed(2)}).`;
  }
  return `Total allocated (${allocated.toFixed(2)}) exceeds amount received (${money(received).toFixed(2)}).`;
}

export function unallocatedRemainder(total: number, received: number, discount: number): number {
  return money(Math.max(0, money(received + discount) - money(total)));
}

/** Fix 863: "Oldest first": the money on the voucher (amount plus discount) goes to the oldest open documents, the last one may get a part. */
export function fillOldest(docs: ReadonlyArray<{ id: string; date: string; no: string; room: number }>, pool: number): AllocLine[] {
  let left = money(pool);
  const out: AllocLine[] = [];
  for (const doc of [...docs].sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no, undefined, { numeric: true }))) {
    const amount = money(Math.min(left, money(doc.room)));
    if (amount <= 0) continue;
    out.push({ id: doc.id, amount });
    left = money(left - amount);
    if (left <= 0) break;
  }
  return out;
}

/** Whole days from one ISO day to another (0 when it is not in the past). */
export function daysSince(day: string, today: string): number {
  const n = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86400000);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
