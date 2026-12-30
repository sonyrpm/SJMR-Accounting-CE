/**
 * Fix 122: the two short lists shown before anything is typed in a customer or vendor name field.
 * 'recent' = parties that already have a bill, latest bill first. 'owing' = parties with a balance other than zero (money owed either way: a debit or a credit balance).
 * One place for the text, so the screens and the tests use the same statements.
 */
export const RECENT_CUSTOMERS_SQL =
  "select c.* from customers c join (select customer_id, max(invoice_date) as d, max(created_at) as t from invoices group by customer_id) x on x.customer_id = c.id order by x.d desc, x.t desc, c.name";
export const OWING_CUSTOMERS_SQL = "select * from customers where round(coalesce(balance, 0)::numeric, 3) <> 0 order by name";
export const RECENT_SUPPLIERS_SQL =
  "select s.* from suppliers s join (select supplier_id, max(purchase_date) as d, max(created_at) as t from purchases group by supplier_id) x on x.supplier_id = s.id order by x.d desc, x.t desc, s.name";
export const OWING_SUPPLIERS_SQL = "select * from suppliers where round(coalesce(balance, 0)::numeric, 3) <> 0 order by name";
