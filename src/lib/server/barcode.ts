import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { requireModule } from "@/lib/staff";
import { ensurePosBarcode } from "@/lib/pos-schema";
import { parseBarcodePrefs, type BarcodePrefs } from "@/lib/barcode-label";
import { getSettings } from "@/lib/server/helpers";
import type { Sql } from "@/lib/db";

const FIELDS = ["header", "line1", "line2", "line3", "line4"] as const;

async function presets(sql: Sql) {
  const rows = await sql.query<{ field: string; value: string }>(
    "select field, value from barcode_label_presets order by last_used_at desc",
  ).catch(() => []);
  const out: Record<string, string[]> = { header: [], line1: [], line2: [], line3: [], line4: [] };
  for (const row of rows) {
    const field = asStr(row.field);
    if (!out[field] || out[field]!.length >= 10) continue;
    out[field]!.push(asStr(row.value));
  }
  return out;
}

export const getBarcodeDesk = createServerFn({ method: "GET", name: "barcode.getBarcodeDesk" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "barcode", "view");
    await ensurePosBarcode(sql);
    const settings = await getSettings(sql);
    return {
      prefs: parseBarcodePrefs(settings.barcode_prefs),
      companyName: settings.company_name,
      currency: settings.currency || "AED",
      presets: await presets(sql),
    };
  });

export const searchBarcodeItems = createServerFn({ method: "GET", name: "barcode.searchBarcodeItems" })
  .middleware([authMiddleware])
  .validator((d?: { q?: string }) => ({ q: String(d?.q ?? "").trim() }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "barcode", "view");
    const q = data.q;
    const like = q ? `%${q}%` : "%";
    const rows = await sql.query<Record<string, unknown>>(
      `select id, code, name, unit_price
       from items
       where is_active = true
         and ($1 = '' or name ilike $2 or coalesce(code, '') ilike $2)
       order by name limit 30`,
      [q, like],
    );
    return rows.map((row) => ({
      id: asStr(row.id),
      code: row.code ? asStr(row.code) : "",
      name: asStr(row.name),
      unitPrice: asNum(row.unit_price),
    }));
  });

export const verifyBarcodeItem = createServerFn({ method: "POST", name: "barcode.verifyBarcodeItem" })
  .middleware([authMiddleware])
  .validator((d: { itemId: string; code: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "barcode", "view");
    const item = await sql.query<{ id: string; code: string | null; name: string; unit_price: number; is_active: boolean | null }>(
      "select id, code, name, unit_price, is_active from items where id = $1",
      [data.itemId],
    );
    if (!item[0]) throw new Error("Item not found");
    if (item[0].is_active === false) throw new Error("This item is not active");
    const stored = String(item[0].code || "").trim();
    const typed = String(data.code || "").trim();
    if (!stored) throw new Error("Save an item code in Item Master before printing this label");
    if (typed !== stored) throw new Error("This code does not match the selected item");
    const matches = await sql.query<{ id: string }>(
      "select id from items where is_active = true and lower(code) = lower($1)",
      [stored],
    );
    if (matches.length !== 1 || matches[0]?.id !== item[0].id) {
      throw new Error("This code does not point to exactly one active item");
    }
    return { id: item[0].id, code: stored, name: item[0].name, unitPrice: asNum(item[0].unit_price) };
  });

export const rememberBarcodeText = createServerFn({ method: "POST", name: "barcode.rememberBarcodeText" })
  .middleware([authMiddleware])
  .validator((d: { field: string; value: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "barcode", "view");
    await ensurePosBarcode(sql);
    const field = String(data.field || "");
    if (!FIELDS.includes(field as (typeof FIELDS)[number])) throw new Error("Unknown label field");
    const value = String(data.value || "").trim().slice(0, 80);
    if (!value) return { ok: true };
    const existing = await sql.query<{ id: string }>(
      "select id from barcode_label_presets where field = $1 and value = $2",
      [field, value],
    );
    if (existing[0]) {
      await sql.query("update barcode_label_presets set last_used_at = now() where id = $1", [existing[0].id]);
    } else {
      await sql.query(
        "insert into barcode_label_presets (id, field, value, last_used_at) values ($1,$2,$3,now())",
        [nid(), field, value],
      );
    }
    const old = await sql.query<{ id: string }>(
      "select id from barcode_label_presets where field = $1 order by last_used_at desc offset 10",
      [field],
    );
    for (const row of old) await sql.query("delete from barcode_label_presets where id = $1", [row.id]);
    return { ok: true };
  });

export const saveBarcodePrefs = createServerFn({ method: "POST", name: "barcode.saveBarcodePrefs" })
  .middleware([authMiddleware])
  .validator((d: BarcodePrefs) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "barcode", "view");
    await ensurePosBarcode(sql);
    const prefs = parseBarcodePrefs(JSON.stringify(data));
    await sql.query("update settings set barcode_prefs = $1 where id = 'company'", [JSON.stringify(prefs)]);
    return { prefs };
  });

export const logBarcodePrint = createServerFn({ method: "POST", name: "barcode.logBarcodePrint" })
  .middleware([authMiddleware])
  .validator((d: { rows: Array<{ itemId: string; code: string; count: number }> }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "barcode", "view");
    await ensurePosBarcode(sql);
    for (const row of data.rows || []) {
      const count = Math.max(0, Math.round(Number(row.count) || 0));
      if (!row.itemId || count < 1) continue;
      await sql.query(
        "insert into barcode_print_log (id, item_id, item_code, labels_printed, printed_by) values ($1,$2,$3,$4,$5)",
        [nid(), row.itemId, String(row.code || ""), count, staff.name],
      );
    }
    return { ok: true };
  });
