import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr, withTx } from "@/lib/app-db";
import { requireModule } from "@/lib/staff";
import { requireHiSec } from "@/lib/server/hi-sec";
import {
  adjustmentAccountMismatches,
  adjustmentReport,
  deleteInventoryAdjustment,
  ensureAdjustTables,
  postInventoryAdjustment,
  previewInventoryAdjustment,
  type AdjustDraft,
} from "@/lib/inventory-adjust-post";
import { PURPOSES } from "@/lib/inventory-adjust-model";

function draftOf(data: AdjustDraft): AdjustDraft {
  return {
    ...data,
    date: String(data?.date || "").slice(0, 10),
    accountCode: String(data?.accountCode || "").trim(),
    memo: String(data?.memo || ""),
    customerId: String(data?.customerId || ""),
    jobId: String(data?.jobId || ""),
    lines: Array.isArray(data?.lines) ? data.lines : [],
  };
}

export const listAdjustStock = createServerFn({ method: "GET", name: "inventory-adjust.listAdjustStock" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string; includeInactive?: boolean }) => ({
    q: String(d?.q || "").trim().toLowerCase(),
    includeInactive: Boolean(d?.includeInactive),
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "inventoryAdjustments", "view");
    await ensureAdjustTables(sql);
    const rows = await sql.query<Record<string, unknown>>(
      `select i.id, coalesce(i.code, '') as code, i.name, coalesce(i.sales_description, '') as sales_description,
              coalesce(i.unit, '') as unit, coalesce(i.stock_qty, 0) as stock_qty, coalesce(i.cost_price, 0) as cost_price,
              coalesce(i.item_kind, 'INVENTORY') as item_kind, coalesce(i.is_service, false) as is_service,
              coalesce(i.is_active, true) as is_active, coalesce(c.name, '') as category
       from items i
       left join inventory_categories c on c.id = i.category_id
       order by i.code, i.name`,
    ).catch(async () => sql.query<Record<string, unknown>>(
      `select id, coalesce(code, '') as code, name, '' as sales_description, coalesce(unit, '') as unit,
              coalesce(stock_qty, 0) as stock_qty, coalesce(cost_price, 0) as cost_price,
              coalesce(item_kind, 'INVENTORY') as item_kind, coalesce(is_service, false) as is_service,
              coalesce(is_active, true) as is_active, '' as category
       from items order by code, name`,
    ));
    const out = [];
    for (const row of rows) {
      if (!data.includeInactive && !row.is_active) continue;
      const text = `${asStr(row.code)} ${asStr(row.name)} ${asStr(row.sales_description)} ${asStr(row.category)} ${asStr(row.unit)}`.toLowerCase();
      if (data.q && !data.q.split(/\s+/).every((word) => text.includes(word))) continue;
      let secondary = "";
      let factor = 1;
      try {
        const unit = await sql.query<{ unit_code: string; factor_to_base: number }>(
          `select unit_code, factor_to_base from item_units
           where item_id = $1 and is_base = false and retired_at is null and coalesce(active, true) = true
           order by unit_code limit 1`,
          [asStr(row.id)],
        );
        if (unit[0]) {
          secondary = asStr(unit[0].unit_code);
          factor = asNum(unit[0].factor_to_base) || 1;
        }
      } catch {
        secondary = "";
      }
      const qty = asNum(row.stock_qty);
      const cost = asNum(row.cost_price);
      let value = moneySafe(qty * cost);
      try {
        const layers = await sql.query<{ n: number; value: number }>(
          "select count(*)::int as n, coalesce(sum(value_left), 0) as value from stock_layers where item_id = $1 and qty_left > 0.0000001",
          [asStr(row.id)],
        );
        if (asNum(layers[0]?.n) > 0) value = moneySafe(layers[0]?.value);
      } catch {
        /* layers are not created until stock is used */
      }
      out.push({
        id: asStr(row.id),
        code: asStr(row.code),
        name: asStr(row.name),
        category: asStr(row.category),
        unit: asStr(row.unit),
        secondary,
        factor,
        onHand: qty,
        unitCost: cost,
        value,
        stock: !row.is_service && String(row.item_kind || "INVENTORY").toUpperCase() === "INVENTORY",
        active: Boolean(row.is_active),
      });
    }
    return out;
  });

function moneySafe(value: unknown) {
  const n = Number(value || 0);
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

export const listInventoryAdjustments = createServerFn({ method: "GET", name: "inventory-adjust.listInventoryAdjustments" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string }) => ({ q: String(d?.q || "").trim().toLowerCase() }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "inventoryAdjustments", "view");
    await ensureAdjustTables(sql);
    const rows = await sql.query<Record<string, unknown>>(
      `select h.id, h.reference_no, h.adjust_date::text as adjust_date, h.purpose, h.mode, h.account_code, h.status, h.memo,
              h.created_at, h.alloc_seq,
              count(l.id)::int as items,
              coalesce(sum(l.qty_cost), 0) as qty_cost,
              coalesce(sum(l.value_residual), 0) as residual
       from inventory_adjustments h
       left join inventory_adjustment_lines l on l.adjustment_id = h.id
       where h.status = 'POSTED'
       group by h.id
       order by h.alloc_seq desc nulls last, h.created_at desc`,
    );
    const mapped = rows.map((row) => ({
      id: asStr(row.id),
      reference: asStr(row.reference_no),
      date: asStr(row.adjust_date).slice(0, 10),
      purpose: asStr(row.purpose),
      mode: asStr(row.mode),
      accountCode: asStr(row.account_code),
      status: asStr(row.status),
      memo: asStr(row.memo),
      items: asNum(row.items),
      valueChange: moneySafe(asNum(row.qty_cost) + asNum(row.residual)),
      allocSeq: asNum(row.alloc_seq),
    })).filter((row) => !data.q || `${row.reference} ${row.purpose} ${row.accountCode} ${row.memo} ${row.date}`.toLowerCase().includes(data.q));
    const latest = mapped.reduce((best, row) => (row.allocSeq >= best ? row.allocSeq : best), 0);
    return mapped.map((row) => ({
      ...row,
      canDelete: row.allocSeq > 0 && row.allocSeq === latest,
      deleteReason: row.allocSeq > 0 && row.allocSeq === latest ? "" : "Only the latest adjustment can be deleted.",
    }));
  });

export const getInventoryAdjustment = createServerFn({ method: "GET", name: "inventory-adjust.getInventoryAdjustment" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => ({ id: String(d?.id || "") }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "inventoryAdjustments", "view");
    await ensureAdjustTables(sql);
    const headers = await sql.query<Record<string, unknown>>("select * from inventory_adjustments where id = $1", [data.id]);
    const header = headers[0];
    if (!header) throw new Error("That adjustment was not found.");
    if (asStr(header.status) === "DELETED") throw new Error("That adjustment was deleted. Nothing was opened.");
    const lines = await sql.query<Record<string, unknown>>(
      `select l.*, coalesce(i.code, '') as code, coalesce(i.name, '') as name
       from inventory_adjustment_lines l left join items i on i.id = l.item_id
       where l.adjustment_id = $1 order by l.line_no`,
      [data.id],
    );
    const journal = header.voucher_id
      ? await sql.query<Record<string, unknown>>(
        "select account_code, account_name, debit, credit, narration from voucher_lines where voucher_id = $1",
        [asStr(header.voucher_id)],
      ).catch(() => [])
      : [];
    return {
      id: asStr(header.id),
      reference: asStr(header.reference_no),
      date: asStr(header.adjust_date).slice(0, 10),
      mode: asStr(header.mode),
      purpose: asStr(header.purpose),
      qtyEntry: asStr(header.qty_entry),
      accountCode: asStr(header.account_code),
      customerId: asStr(header.customer_id),
      jobId: asStr(header.job_id),
      memo: asStr(header.memo),
      taxDecision: asStr(header.tax_decision),
      taxNote: asStr(header.tax_note),
      taxRef: asStr(header.tax_ref),
      status: asStr(header.status),
      purposes: PURPOSES,
      lines: lines.map((line) => ({
        itemId: asStr(line.item_id),
        code: asStr(line.code),
        name: asStr(line.name),
        enteredUnit: asStr(line.entered_unit),
        factor: asNum(line.factor),
        enteredQty: asNum(line.entered_qty),
        baseDelta: asNum(line.base_delta),
        beforeQty: asNum(line.before_qty),
        afterQty: asNum(line.after_qty),
        beforeValue: asNum(line.before_value),
        afterValue: asNum(line.after_value),
        qtyCost: asNum(line.qty_cost),
        residual: asNum(line.value_residual),
        accountCode: asStr(line.account_code),
        lineMemo: asStr(line.line_memo),
      })),
      journal: journal.map((line) => ({
        code: asStr(line.account_code),
        name: asStr(line.account_name),
        debit: asNum(line.debit),
        credit: asNum(line.credit),
        narration: asStr(line.narration),
      })),
    };
  });

export const previewAdjust = createServerFn({ method: "GET", name: "inventory-adjust.previewAdjust" })
  .middleware([authMiddleware])
  .validator((d: AdjustDraft) => draftOf(d))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "inventoryAdjustments", "view");
    return previewInventoryAdjustment(sql, data);
  });

export const saveInventoryAdjustment = createServerFn({ method: "POST", name: "inventory-adjust.saveInventoryAdjustment" })
  .middleware([authMiddleware])
  .validator((d: AdjustDraft) => draftOf(d))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const action = data.id ? "edit" : data.mode === "QUANTITY" ? "add" : "edit";
    const staff = await requireModule(sql, context.userId, "inventoryAdjustments", action);
    if (data.mode !== "QUANTITY") await requireModule(sql, context.userId, "inventoryAdjustments", "edit");
    return postInventoryAdjustment(sql, data, staff);
  });

export const removeInventoryAdjustment = createServerFn({ method: "POST", name: "inventory-adjust.removeInventoryAdjustment" })
  .middleware([authMiddleware])
  .validator((d: { id: string; hiSecPin: string }) => ({ id: String(d?.id || ""), hiSecPin: String(d?.hiSecPin || "") }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "inventoryAdjustments", "delete");
    const staff = await requireHiSec(sql, context.userId, data.hiSecPin);
    return deleteInventoryAdjustment(sql, context.userId, data.id, data.hiSecPin, staff);
  });

export const listAdjustmentMismatches = createServerFn({ method: "GET", name: "inventory-adjust.listAdjustmentMismatches" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "inventoryAdjustments", "view");
    return adjustmentAccountMismatches(sql);
  });

export const inventoryAdjustReport = createServerFn({ method: "GET", name: "inventory-adjust.inventoryAdjustReport" })
  .middleware([authMiddleware])
  .validator((d?: { kind?: string; from?: string; to?: string; itemId?: string }) => ({
    kind: String(d?.kind || "adj-register"),
    from: String(d?.from || "2000-01-01"),
    to: String(d?.to || new Date().toISOString().slice(0, 10)),
    itemId: String(d?.itemId || ""),
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    const report = await adjustmentReport(sql, data.kind, data.from, data.to, data.itemId);
    return { kind: data.kind, from: data.from, to: data.to, note: report.note, headers: report.headers, rows: report.rows, count: report.count, amountHint: report.amount };
  });

export const getAdjustDefaults = createServerFn({ method: "GET", name: "inventory-adjust.getAdjustDefaults" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "inventory", "view");
    await ensureAdjustTables(sql);
    const rows = await sql.query<{ adj_defaults: string; adj_prefix: string; next_adj_no: number }>(
      "select coalesce(adj_defaults, '{}') as adj_defaults, coalesce(adj_prefix, 'ADJ-') as adj_prefix, coalesce(next_adj_no, 1) as next_adj_no from settings where id = 'company'",
    );
    let accounts: Record<string, string>;
    try { accounts = JSON.parse(rows[0]?.adj_defaults || "{}") as Record<string, string>; } catch { accounts = {}; }
    return { accounts, prefix: rows[0]?.adj_prefix || "ADJ-", next: asNum(rows[0]?.next_adj_no) || 1, purposes: PURPOSES };
  });

export const saveAdjustDefaults = createServerFn({ method: "POST", name: "inventory-adjust.saveAdjustDefaults" })
  .middleware([authMiddleware])
  .validator((d: { accounts?: Record<string, string>; prefix?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "settings", "edit");
    await ensureAdjustTables(sql);
    const accounts: Record<string, string> = {};
    for (const purpose of PURPOSES) accounts[purpose.id] = String(data.accounts?.[purpose.id] || "").trim();
    const prefix = String(data.prefix || "ADJ-").trim() || "ADJ-";
    await withTx(sql, async () => {
      await sql.query("update settings set adj_defaults = $1, adj_prefix = $2 where id = 'company'", [JSON.stringify(accounts), prefix]);
    });
    return { ok: true };
  });
