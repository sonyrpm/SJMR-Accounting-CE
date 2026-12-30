import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { adminToolsRole } from "@/lib/admin-tools";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql } from "@/lib/app-db";
import { ensureStaff } from "@/lib/staff";
import type { Sql } from "@/lib/db";
import { checkSubledger, subledgerCsv } from "@/lib/subledger-check";

async function rows(sql: Sql, text: string) {
  try {
    return await sql.query<Record<string, unknown>>(text);
  } catch {
    return [];
  }
}

/** Developer only. Select only: lists bills whose balance ignores a debit note and dead cheques that still hold an invoice / bill. Changes nothing. */
export const runSubledgerCheck = createServerFn({ method: "POST", name: "subledger-check.runSubledgerCheck" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    if (!adminToolsRole(staff.role)) throw new Error("Only the administrator can run this check");
    const bills = await rows(
      sql,
      `select p.id, p.purchase_no, p.supplier_inv_no, p.total_amount, p.paid_amount, p.debit_amount, p.balance, p.status, s.name as party
         from purchases p left join suppliers s on s.id = p.supplier_id`,
    );
    const receipts = await rows(
      sql,
      `select r.id, r.receipt_no as doc_no, r.cheque_no, r.pdc_status, r.amount, c.name as party,
              (select count(*) from receipt_allocations a where a.receipt_id = r.id) as links,
              (select coalesce(i.paid_amount, 0) from invoices i where i.id = r.invoice_id) as legacy_paid
         from receipts r left join customers c on c.id = r.customer_id
        where upper(coalesce(r.pdc_status, '')) in ('BOUNCED', 'CANCELLED')`,
    );
    const payments = await rows(
      sql,
      `select r.id, r.payment_no as doc_no, r.cheque_no, r.pdc_status, r.amount, s.name as party,
              (select count(*) from vendor_payment_allocations a where a.payment_id = r.id) as links,
              (select coalesce(p.paid_amount, 0) from purchases p where p.id = r.purchase_id) as legacy_paid
         from vendor_payments r left join suppliers s on s.id = r.supplier_id
        where upper(coalesce(r.pdc_status, '')) in ('BOUNCED', 'CANCELLED')`,
    );
    const result = checkSubledger({ bills, receipts, payments });
    return { ...result, csv: subledgerCsv(result) };
  });
