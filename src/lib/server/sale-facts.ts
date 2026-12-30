import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asBool, asDate, asNum, asStr } from "@/lib/app-db";
import { hasPerm } from "@/lib/permissions";
import { requireActiveStaff } from "@/lib/staff";
import { creditFactsFor } from "@/lib/server/credit-limit";
import { localTodayISO } from "@/lib/utils";
import type { SaleFacts } from "@/lib/sale-facts";

type Row = Record<string, unknown>;
const ids = (list: unknown) => [...new Set((Array.isArray(list) ? list : []).map((x) => String(x || "").slice(0, 100)).filter(Boolean))].slice(0, 200);

const SIDES = {
  sale: { party: "customers", partyRight: "customers", docs: ["invoices", "quotations", "proformas", "creditNotes"], voucher: { table: "receipts", date: "receipt_date", right: "receipts" }, doc: "invoices", date: "invoice_date", partyId: "customer_id", lines: "invoice_items", docId: "invoice_id", priceRight: "invoices" },
  purchase: { party: "suppliers", partyRight: "vendors", docs: ["purchases", "purchaseOrders", "debitNotes"], voucher: { table: "vendor_payments", date: "payment_date", right: "vendorPayments" }, doc: "purchases", date: "purchase_date", partyId: "supplier_id", lines: "purchase_items", docId: "purchase_id", priceRight: "purchases" },
} as const;

/**
 * Fix 855: the party row (balance, overdue, credit limit) and the line facts (stock, last price with this party) of an open invoice,
 * quotation or proforma, or of a purchase order. Read only. Each part needs its company switch; the party row also needs the right to
 * see the customers / vendors and the "Smart name lists" tick (the same tick that shows a balance beside a name), the last price the
 * right to see the invoices / purchase bills. Table and column names come from SIDES only, never from the request.
 */
export const saleFacts = createServerFn({ method: "GET", name: "sale-facts.saleFacts" })
  .middleware([authMiddleware])
  .validator((d: { side?: "sale" | "purchase"; partyId?: string; itemIds?: string[]; voucher?: boolean }) => ({ voucher: d?.voucher === true, side: d?.side === "purchase" ? ("purchase" as const) : ("sale" as const), partyId: String(d?.partyId || "").slice(0, 100), itemIds: ids(d?.itemIds) }))
  .handler(async ({ data, context }): Promise<SaleFacts> => {
    const sql = await appSql();
    const staff = await requireActiveStaff(sql, context.userId);
    const can = (module: Parameters<typeof hasPerm>[1]) => hasPerm(staff.permissions, module, "view", staff.role);
    const s = SIDES[data.side];
    if (!s.docs.some((module) => can(module)) && !(data.voucher && can(s.voucher.right))) throw new Error("You do not have permission to view these documents.");
    const [on] = await sql.query<Row>("select to_jsonb(s)->>'sale_customer_row' as customer_row, to_jsonb(s)->>'sale_line_facts' as line_facts from settings s where id = 'company'");
    const out: SaleFacts = { party: null, items: {} };
    if (data.partyId && on?.customer_row !== "false" && can(s.partyRight) && can("partyLists")) {
      const [c] = await sql.query<Row>(`select balance, (to_jsonb(c)->>'credit_limit')::float8 as credit_limit from ${s.party} c where id = $1`, [data.partyId]);
      if (c) {
        const today = localTodayISO();
        // the same open documents as the Due list; past the due date (the document date when it has none)
        const [o] = await sql.query<Row>(
          `select coalesce(sum(balance), 0)::float8 as amount, count(*)::int as n, max($2::date - due)::int as days
             from (select i.balance, coalesce((to_jsonb(i)->>'due_date')::date, i.${s.date}::date) as due
                     from ${s.doc} i
                    where i.${s.partyId} = $1 and coalesce(i.status, '') not in ('CANCELLED', 'DRAFT', 'VOID', 'REVERSED') and coalesce(i.balance, 0) > 0.004) open
            where due < $2::date`,
          [data.partyId, today],
        );
        out.party = { balance: asNum(c.balance), limit: c.credit_limit == null ? null : asNum(c.credit_limit), overdue: asNum(o?.amount), overdueCount: asNum(o?.n), oldestDays: asNum(o?.days) };
        if (data.side === "sale") Object.assign(out.party, await creditFactsFor(sql, data.partyId)); // Fix 934
        // Fix 863: the last receipt or payment (a bounced or cancelled cheque does not count)
        if (data.voucher && can(s.voucher.right)) {
          const [v] = await sql.query<Row>(
            `select coalesce(v.amount, 0)::float8 as amount, v.${s.voucher.date} as day from ${s.voucher.table} v
              where v.${s.partyId} = $1 and coalesce(to_jsonb(v)->>'pdc_status', '') not in ('BOUNCED', 'CANCELLED') order by v.${s.voucher.date} desc, v.created_at desc limit 1`,
            [data.partyId],
          );
          out.party.last = v ? { amount: asNum(v.amount), date: asDate(v.day).slice(0, 10) } : null;
        }
      }
    }
    if (data.itemIds.length && on?.line_facts !== "false") {
      for (const r of await sql.query<Row>("select id, unit, stock_qty, is_service, item_kind from items where id = any($1::text[])", [data.itemIds])) {
        out.items[asStr(r.id)] = { kind: asStr(r.item_kind).toUpperCase() === "NONSTOCK" ? "Non-stock" : asBool(r.is_service) ? "Service" : "", stock: asNum(r.stock_qty), unit: asStr(r.unit), last: null };
      }
      if (data.partyId && can(s.priceRight)) {
        const rows = await sql.query<Row>(
          `select distinct on (ii.item_id) ii.item_id, ii.unit_price, (to_jsonb(ii)->>'unit_price_incl')::float8 as unit_price_incl,
                  to_jsonb(ii)->>'unit_label' as unit_label, (to_jsonb(ii)->>'unit_factor')::float8 as unit_factor, i.${s.date} as doc_date
             from ${s.lines} ii
             join ${s.doc} i on i.id = ii.${s.docId}
             left join vouchers v on v.id = i.journal_id
            where i.${s.partyId} = $1 and ii.item_id = any($2::text[]) and coalesce(ii.unit_price, 0) > 0
              and coalesce(i.status, '') not in ('CANCELLED', 'DRAFT', 'VOID', 'REVERSED')
              and coalesce(v.reversed_by, '') = '' and coalesce(v.status, '') not in ('REVERSED', 'VOID', 'CANCELLED')
            order by ii.item_id, i.${s.date} desc, i.created_at desc, i.id desc, ii.sort_order asc`,
          [data.partyId, data.itemIds],
        );
        for (const r of rows) {
          const item = out.items[asStr(r.item_id)];
          if (item) item.last = { price: asNum(r.unit_price), priceIncl: r.unit_price_incl == null ? null : asNum(r.unit_price_incl), unit: asStr(r.unit_label) || item.unit, factor: asNum(r.unit_factor) > 0 ? asNum(r.unit_factor) : 1, date: asDate(r.doc_date) };
        }
      }
    }
    return out;
  });
