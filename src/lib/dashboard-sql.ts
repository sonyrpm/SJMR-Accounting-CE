/**
 * Fix 123: the totals behind the Year sales / Year purchases / Month purchases cards.
 * Same tables, same join and same date / status rule as `ledger.salesReport` and `ledger.purchaseReport`
 * (a test keeps the three in step), so the card equals the "Sales" / "Purchases" total of the report it opens.
 */
export const PERIOD_SALES_SQL = `select coalesce(sum(i.total_amount), 0) as total, count(*)::int as n
  from invoices i join customers c on c.id = i.customer_id
  where i.invoice_date between $1 and $2 and i.status <> 'CANCELLED'`;

export const PERIOD_PURCHASES_SQL = `select coalesce(sum(p.total_amount), 0) as total, count(*)::int as n
  from purchases p join suppliers s on s.id = p.supplier_id
  where p.purchase_date between $1 and $2 and p.status <> 'CANCELLED'`;
