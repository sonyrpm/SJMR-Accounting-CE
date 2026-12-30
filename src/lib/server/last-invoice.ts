import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asDate, asNum, asStr } from "@/lib/app-db";
import { requireModule } from "@/lib/staff";

/** Fix 854: the latest live invoice, of one customer or of the company. Only what the question "Copy it?" shows. */
export const lastInvoice = createServerFn({ method: "GET", name: "last-invoice.lastInvoice" })
  .middleware([authMiddleware])
  .validator((d?: { customerId?: string }) => ({ customerId: String(d?.customerId || "").trim().slice(0, 100) }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "view");
    const [r] = await sql.query<Record<string, unknown>>(
      `select i.id, i.invoice_no, i.invoice_date, i.total_amount, c.name as customer_name
         from invoices i left join customers c on c.id = i.customer_id
        where ($1 = '' or i.customer_id = $1) and coalesce(upper(i.status), '') not in ('DRAFT','CANCELLED','VOID','REVERSED')
        order by i.invoice_date desc, i.created_at desc limit 1`,
      [data.customerId],
    );
    return r ? { id: asStr(r.id), no: asStr(r.invoice_no), date: asDate(r.invoice_date), customer: asStr(r.customer_name), total: asNum(r.total_amount) } : null;
  });
