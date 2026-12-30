import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import { requireModule } from "@/lib/staff";
import { getSettings } from "./helpers";
import { ensureItemUnitSchema } from "@/lib/item-catalog-seed";
import { cleanUnitCode } from "@/lib/item-catalog";
import { qtyOf } from "@/lib/item-units";
import { supplierBillLabel } from "@/lib/supplier-bill";
import { CUSTOMER_ITEM_IDS_SQL, SUPPLIER_ITEM_IDS_SQL } from "@/lib/party-items";

const COMPANY_ID = "company";

function deadStatusSql(alias: string) {
  return `coalesce(${alias}.status, '') not in ('CANCELLED', 'VOID', 'REVERSED')`;
}

/**
 * Fix 691: the rate incl. VAT of a remembered sales line (invoice_items.unit_price_incl, Fix 487), read through to_jsonb so
 * books from before migration 0125 (no such column) still answer. Null when the line was not saved with the incl. VAT tick.
 */
function inclPriceOf(row: Record<string, unknown> | undefined): number | null {
  if (!row || row.unit_price_incl == null) return null;
  const n = asNum(row.unit_price_incl);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function priceReply(
  enabled: boolean,
  row: { unit_price: number; unit_label?: string | null; unit_factor?: number | null; price_incl?: number | null } | undefined,
  requested: string,
) {
  const incl = row?.price_incl ?? null;
  if (!row) return { price: null as number | null, priceIncl: null as number | null, inclusive: false, enabled, unit: requested, matched: false, otherPrice: null as number | null, otherPriceIncl: null as number | null, otherUnit: "", equivalent: null as number | null };
  const savedUnit = cleanUnitCode(row.unit_label || "");
  const savedFactor = row.unit_factor != null && Number(row.unit_factor) > 0 ? Number(row.unit_factor) : 1;
  const price = asNum(row.unit_price);
  if (!requested || !savedUnit || requested === savedUnit) {
    return { price, priceIncl: incl, inclusive: incl !== null, enabled, unit: savedUnit || requested, matched: true, otherPrice: null as number | null, otherPriceIncl: null as number | null, otherUnit: "", equivalent: null as number | null };
  }
  return {
    price: null as number | null,
    priceIncl: null as number | null,
    inclusive: false,
    enabled,
    unit: requested,
    matched: false,
    otherPrice: price,
    otherPriceIncl: incl,
    otherUnit: savedUnit,
    equivalent: savedFactor > 0 ? qtyOf((price / savedFactor)) : null,
  };
}

/** Latest valid sales price for this customer id + item id. Does not write audit or stock.
 *  Fix 58: FREE (0.00) lines are not prices, so they are skipped; two lines on one invoice → the first line wins. */
export const latestCustomerPrice = createServerFn({ method: "GET", name: "price-memory.latestCustomerPrice" })
  .middleware([authMiddleware])
  .validator((d: { customerId: string; itemId: string; unit?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "view");
    const settings = await getSettings(sql);
    if (!settings.price_memory_enabled) return { price: null as number | null, priceIncl: null as number | null, inclusive: false, enabled: false, unit: "", matched: false, otherPrice: null as number | null, otherPriceIncl: null as number | null, otherUnit: "", equivalent: null as number | null };
    const customerId = String(data.customerId || "");
    const itemId = String(data.itemId || "");
    const unit = cleanUnitCode(data.unit || "");
    if (!customerId || !itemId) return { price: null as number | null, priceIncl: null as number | null, inclusive: false, enabled: true, unit, matched: false, otherPrice: null as number | null, otherPriceIncl: null as number | null, otherUnit: "", equivalent: null as number | null };
    void COMPANY_ID;
    await ensureItemUnitSchema(sql);
    const matched = unit
      ? await sql.query<Record<string, unknown>>(
          `select ii.unit_price, ii.unit_label, ii.unit_factor, (to_jsonb(ii)->>'unit_price_incl')::float8 as unit_price_incl
             from invoice_items ii
             join invoices i on i.id = ii.invoice_id
             left join vouchers v on v.id = i.journal_id
            where i.customer_id = $1
              and ii.item_id = $2
              and coalesce(ii.unit_price, 0) > 0
              and upper(coalesce(ii.unit_label, '')) = $3
              and ${deadStatusSql("i")}
              and coalesce(v.reversed_by, '') = ''
              and coalesce(v.status, '') not in ('REVERSED', 'VOID', 'CANCELLED')
            order by i.invoice_date desc, i.created_at desc, i.id desc, ii.sort_order asc
            limit 1`,
          [customerId, itemId, unit],
        )
      : [];
    const rows = matched.length
      ? matched
      : await sql.query<Record<string, unknown>>(
          `select ii.unit_price, ii.unit_label, ii.unit_factor, (to_jsonb(ii)->>'unit_price_incl')::float8 as unit_price_incl
             from invoice_items ii
             join invoices i on i.id = ii.invoice_id
             left join vouchers v on v.id = i.journal_id
            where i.customer_id = $1
              and ii.item_id = $2
              and coalesce(ii.unit_price, 0) > 0
              and ${deadStatusSql("i")}
              and coalesce(v.reversed_by, '') = ''
              and coalesce(v.status, '') not in ('REVERSED', 'VOID', 'CANCELLED')
            order by i.invoice_date desc, i.created_at desc, i.id desc, ii.sort_order asc
            limit 1`,
          [customerId, itemId],
        );
    const row = rows[0];
    return priceReply(true, row ? { unit_price: asNum(row.unit_price), price_incl: inclPriceOf(row), unit_label: row.unit_label ? asStr(row.unit_label) : "", unit_factor: row.unit_factor == null ? null : asNum(row.unit_factor) } : undefined, unit);
  });

export const latestVendorPrice = createServerFn({ method: "GET", name: "price-memory.latestVendorPrice" })
  .middleware([authMiddleware])
  .validator((d: { supplierId: string; itemId: string; unit?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "purchases", "view");
    const settings = await getSettings(sql);
    const unit = cleanUnitCode(data.unit || "");
    if (!settings.price_memory_enabled) return { price: null as number | null, enabled: false, unit, matched: false, otherPrice: null as number | null, otherUnit: "", equivalent: null as number | null };
    const supplierId = String(data.supplierId || "");
    const itemId = String(data.itemId || "");
    if (!supplierId || !itemId) return { price: null as number | null, enabled: true, unit, matched: false, otherPrice: null as number | null, otherUnit: "", equivalent: null as number | null };
    void COMPANY_ID;
    await ensureItemUnitSchema(sql);
    const matched = unit
      ? await sql.query<Record<string, unknown>>(
          `select pi.unit_price, pi.unit_label, pi.unit_factor
             from purchase_items pi
             join purchases p on p.id = pi.purchase_id
             left join vouchers v on v.id = p.journal_id
            where p.supplier_id = $1
              and pi.item_id = $2
              and coalesce(pi.unit_price, 0) > 0
              and upper(coalesce(pi.unit_label, '')) = $3
              and ${deadStatusSql("p")}
              and coalesce(v.reversed_by, '') = ''
              and coalesce(v.status, '') not in ('REVERSED', 'VOID', 'CANCELLED')
            order by p.purchase_date desc, p.created_at desc, p.id desc, pi.sort_order asc
            limit 1`,
          [supplierId, itemId, unit],
        )
      : [];
    const rows = matched.length
      ? matched
      : await sql.query<Record<string, unknown>>(
          `select pi.unit_price, pi.unit_label, pi.unit_factor
             from purchase_items pi
             join purchases p on p.id = pi.purchase_id
             left join vouchers v on v.id = p.journal_id
            where p.supplier_id = $1
              and pi.item_id = $2
              and coalesce(pi.unit_price, 0) > 0
              and ${deadStatusSql("p")}
              and coalesce(v.reversed_by, '') = ''
              and coalesce(v.status, '') not in ('REVERSED', 'VOID', 'CANCELLED')
            order by p.purchase_date desc, p.created_at desc, p.id desc, pi.sort_order asc
            limit 1`,
          [supplierId, itemId],
        );
    const row = rows[0];
    return priceReply(true, row ? { unit_price: asNum(row.unit_price), unit_label: row.unit_label ? asStr(row.unit_label) : "", unit_factor: row.unit_factor == null ? null : asNum(row.unit_factor) } : undefined, unit);
  });

export const recentCustomerInvoices = createServerFn({ method: "GET", name: "price-memory.recentCustomerInvoices" })
  .middleware([authMiddleware])
  .validator((d: { customerId: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "view");
    const customerId = String(data.customerId || "");
    if (!customerId) return [];
    void COMPANY_ID;
    const rows = await sql.query<Record<string, unknown>>(
      `select i.id, i.invoice_no, i.invoice_date, i.total_amount
         from invoices i
         left join vouchers v on v.id = i.journal_id
        where i.customer_id = $1
          and ${deadStatusSql("i")}
          and coalesce(v.reversed_by, '') = ''
          and coalesce(v.status, '') not in ('REVERSED', 'VOID', 'CANCELLED')
        order by i.invoice_date desc, i.created_at desc, i.id desc
        limit 5`,
      [customerId],
    );
    return rows.map((r) => ({
      id: asStr(r.id),
      no: asStr(r.invoice_no),
      date: asStr(r.invoice_date).slice(0, 10),
      amount: asNum(r.total_amount),
    }));
  });

export const recentVendorBills = createServerFn({ method: "GET", name: "price-memory.recentVendorBills" })
  .middleware([authMiddleware])
  .validator((d: { supplierId: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "purchases", "view");
    const supplierId = String(data.supplierId || "");
    if (!supplierId) return [];
    void COMPANY_ID;
    const rows = await sql.query<Record<string, unknown>>(
      `select p.id, p.supplier_inv_no, p.purchase_date, p.total_amount
         from purchases p
         left join vouchers v on v.id = p.journal_id
        where p.supplier_id = $1
          and ${deadStatusSql("p")}
          and coalesce(v.reversed_by, '') = ''
          and coalesce(v.status, '') not in ('REVERSED', 'VOID', 'CANCELLED')
        order by p.purchase_date desc, p.created_at desc, p.id desc
        limit 5`,
      [supplierId],
    );
    return rows.map((r) => ({
      id: asStr(r.id),
      no: supplierBillLabel(r.supplier_inv_no),
      date: asStr(r.purchase_date).slice(0, 10),
      amount: asNum(r.total_amount),
    }));
  });

export const customerItemHistory = createServerFn({ method: "GET", name: "price-memory.customerItemHistory" })
  .middleware([authMiddleware])
  .validator((d: { customerId: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "view");
    const settings = await getSettings(sql);
    if (!settings.price_memory_enabled) return [];
    const customerId = String(data.customerId || "");
    if (!customerId) return [];
    void COMPANY_ID;
    const rows = await sql.query<Record<string, unknown>>(
      `select distinct on (ii.item_id)
              ii.item_id, ii.description, ii.unit_price, (to_jsonb(ii)->>'unit_price_incl')::float8 as unit_price_incl, i.invoice_date, i.invoice_no, i.id as invoice_id
         from invoice_items ii
         join invoices i on i.id = ii.invoice_id
         left join vouchers v on v.id = i.journal_id
        where i.customer_id = $1
          and ii.item_id is not null
          and coalesce(ii.unit_price, 0) > 0
          and btrim(ii.item_id) <> ''
          and ${deadStatusSql("i")}
          and coalesce(v.reversed_by, '') = ''
          and coalesce(v.status, '') not in ('REVERSED', 'VOID', 'CANCELLED')
        order by ii.item_id, i.invoice_date desc, i.created_at desc, i.id desc, ii.sort_order asc`,
      [customerId],
    );
    return rows
      .map((r) => ({
        itemId: asStr(r.item_id),
        itemName: asStr(r.description),
        price: asNum(r.unit_price),
        priceIncl: inclPriceOf(r),
        date: asStr(r.invoice_date).slice(0, 10),
        docNo: asStr(r.invoice_no),
        docId: asStr(r.invoice_id),
      }))
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.itemName.localeCompare(b.itemName)));
  });

export const vendorItemHistory = createServerFn({ method: "GET", name: "price-memory.vendorItemHistory" })
  .middleware([authMiddleware])
  .validator((d: { supplierId: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "purchases", "view");
    const settings = await getSettings(sql);
    if (!settings.price_memory_enabled) return [];
    const supplierId = String(data.supplierId || "");
    if (!supplierId) return [];
    void COMPANY_ID;
    const rows = await sql.query<Record<string, unknown>>(
      `select distinct on (pi.item_id)
              pi.item_id, pi.description, pi.extra_desc, catalog.name as item_name, pi.unit_price, p.purchase_date, p.purchase_no, p.supplier_inv_no, p.id as purchase_id
         from purchase_items pi
         join purchases p on p.id = pi.purchase_id
         left join items catalog on catalog.id = pi.item_id
         left join vouchers v on v.id = p.journal_id
        where p.supplier_id = $1
          and pi.item_id is not null
          and coalesce(pi.unit_price, 0) > 0
          and btrim(pi.item_id) <> ''
          and ${deadStatusSql("p")}
          and coalesce(v.reversed_by, '') = ''
          and coalesce(v.status, '') not in ('REVERSED', 'VOID', 'CANCELLED')
        order by pi.item_id, p.purchase_date desc, p.created_at desc, p.id desc, pi.sort_order asc`,
      [supplierId],
    );
    return rows
      .map((r) => ({
        itemId: asStr(r.item_id),
        itemName: asStr(r.item_name) || asStr(r.description),
        extraDesc: asStr(r.extra_desc),
        price: asNum(r.unit_price),
        date: asStr(r.purchase_date).slice(0, 10),
        docNo: supplierBillLabel(r.supplier_inv_no),
        purchaseNo: asStr(r.purchase_no),
        docId: asStr(r.purchase_id),
      }))
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.itemName.localeCompare(b.itemName)));
  });

/** Fix 217: ids of the items this customer was invoiced (side "customer") or this vendor billed us (side "supplier"), latest first. Read only. */
export const partyItemIds = createServerFn({ method: "GET", name: "price-memory.partyItemIds" })
  .middleware([authMiddleware])
  .validator((d: { side: "customer" | "supplier"; partyId: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const customer = data.side === "customer";
    await requireModule(sql, context.userId, customer ? "invoices" : "purchases", "view");
    const partyId = String(data.partyId || "");
    if (!partyId) return [] as string[];
    const rows = await sql.query<Record<string, unknown>>(customer ? CUSTOMER_ITEM_IDS_SQL : SUPPLIER_ITEM_IDS_SQL, [partyId]);
    return rows.map((r) => asStr(r.item_id)).filter(Boolean);
  });
