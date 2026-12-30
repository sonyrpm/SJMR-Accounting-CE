/**
 * Fix 217: the short item list shown when an item box is clicked without typing.
 * The server gives the ids of the items a customer was invoiced (or a vendor billed us), latest first; the screen keeps
 * that order and shows only the items that still exist in its catalog. No history = no short list (everything is shown).
 */
export function partyItemsOn(settings: { smart_item_lists?: boolean | null } | null | undefined): boolean {
  return settings?.smart_item_lists !== false;
}

export function itemsForParty<T extends { id: string }>(ids: readonly string[], catalog: readonly T[]): T[] {
  const byId = new Map(catalog.map((row) => [row.id, row] as const));
  const out: T[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (row) out.push(row);
  }
  return out;
}

/** The list for `emptyItems`: undefined while the switch is off or the party has no history, so the box lists every item as before. */
export function emptyItemList<T extends { id: string }>(on: boolean, ids: readonly string[], catalog: readonly T[]): T[] | undefined {
  if (!on || !ids.length) return undefined;
  const list = itemsForParty(ids, catalog);
  return list.length ? list : undefined;
}

/** One statement for each side. Cancelled / voided / reversed documents and free (0.00) lines are not counted as "bought". */
export const CUSTOMER_ITEM_IDS_SQL =
  `select ii.item_id as item_id
     from invoice_items ii
     join invoices i on i.id = ii.invoice_id
     left join vouchers v on v.id = i.journal_id
    where i.customer_id = $1
      and ii.item_id is not null
      and coalesce(i.status, '') not in ('CANCELLED', 'VOID', 'REVERSED')
      and coalesce(v.reversed_by, '') = ''
      and coalesce(v.status, '') not in ('REVERSED', 'VOID', 'CANCELLED')
    group by ii.item_id
    order by max(i.invoice_date) desc, max(i.created_at) desc, ii.item_id
    limit 300`;
export const SUPPLIER_ITEM_IDS_SQL =
  `select pi.item_id as item_id
     from purchase_items pi
     join purchases p on p.id = pi.purchase_id
     left join vouchers v on v.id = p.journal_id
    where p.supplier_id = $1
      and pi.item_id is not null
      and coalesce(p.status, '') not in ('CANCELLED', 'VOID', 'REVERSED')
      and coalesce(v.reversed_by, '') = ''
      and coalesce(v.status, '') not in ('REVERSED', 'VOID', 'CANCELLED')
    group by pi.item_id
    order by max(p.purchase_date) desc, max(p.created_at) desc, pi.item_id
    limit 300`;
