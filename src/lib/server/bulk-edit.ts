import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asBool, asNum, asStr, withTx } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { ensureStaff, requireModule, requireTick, writeAudit } from "@/lib/staff";
import { hasPerm } from "@/lib/permissions";
import { partySpecNeedsPin } from "@/lib/bulk-edit-parties";
import { requireHiSec } from "@/lib/server/hi-sec";
import { moduleInLicence } from "@/lib/module-flags";
import { ensureItemCatalog } from "@/lib/server/item-catalog";
import { activeRegime, packMeta } from "@/lib/tax/meta";
import { checkItemTaxCode } from "@/lib/tax/party-tax";
import type { Sql } from "@/lib/db";
import {
  BULK_MAX_ROWS,
  canUndoRow,
  chunk,
  describeItemSpec,
  hasPriceOrStatus,
  normalizeItemSpec,
  normalizeRowSpec,
  planItems,
  rowSpecFields,
  rowToken,
  storedSpecNeedsPin,
  summarizePlan,
  type BulkCtx,
  type BulkItemRow,
  type HsCheck,
  type ItemBulkSpec,
  type RowPlan,
  type SpecSource,
  type StoredSpec,
} from "@/lib/bulk-edit";

/** Fix 276: bulk edit of items. The preview and the save run the same rules (`planItems`); the save runs them again on the books. */

const IN_CHUNK = 300;

async function einvoiceOn(sql: Sql): Promise<boolean> {
  const row = (await sql.query<{ einvoice_enabled: boolean | null }>("select einvoice_enabled from settings where id = 'company'").catch(() => []))[0];
  return row?.einvoice_enabled === true && moduleInLicence("einvoiceAE");
}

/** The item tax code rule of this company: India = HSN / SAC; a UAE company with e-invoicing = HS code (goods, 4 to 10 digits). */
async function hsContext(sql: Sql): Promise<{ label: string; check: HsCheck }> {
  const packLabel = packMeta("").itemTaxCodeLabel;
  if (packLabel) {
    return {
      label: packLabel,
      check: (_row, raw) => {
        const r = checkItemTaxCode(activeRegime(), raw);
        return r.ok ? { ok: true, code: r.code } : { ok: false, reason: r.error };
      },
    };
  }
  if (await einvoiceOn(sql)) {
    return {
      label: "HS code",
      check: (row, raw) => {
        if (row.isService) return { ok: false, reason: "Service item: it needs its own service code, not an HS code." };
        const hs = String(raw || "").replace(/\s+/g, "");
        return /^\d{4,10}$/.test(hs) ? { ok: true, code: hs } : { ok: false, reason: "HS code must be 4 to 10 digits." };
      },
    };
  }
  return { label: "", check: () => ({ ok: false, reason: "This company does not use an item tax code." }) };
}

function cleanIds(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [];
  const ids = [...new Set(list.map((x) => String(x || "").trim()).filter(Boolean))];
  if (!ids.length) throw new Error("Select at least one item.");
  if (ids.length > BULK_MAX_ROWS) throw new Error(`A bulk edit takes at most ${BULK_MAX_ROWS} items at a time. Select fewer items.`);
  return ids;
}

async function loadItems(sql: Sql, ids: string[]): Promise<BulkItemRow[]> {
  const out = new Map<string, BulkItemRow>();
  for (const part of chunk(ids, IN_CHUNK)) {
    const marks = part.map((_, i) => `$${i + 1}`).join(",");
    const rows = await sql.query<Record<string, unknown>>(
      `select i.id, i.code, i.name, i.category_id, c.name as category_name, i.unit_price, i.min_stock, i.is_active, i.is_service, i.item_kind, i.hsn_code
       from items i left join inventory_categories c on c.id = i.category_id where i.id in (${marks})`,
      part,
    );
    for (const r of rows) {
      const kind = asStr(r.item_kind).toUpperCase();
      const id = asStr(r.id);
      out.set(id, {
        id,
        code: asStr(r.code),
        name: asStr(r.name),
        categoryId: r.category_id == null ? "" : asStr(r.category_id),
        categoryName: r.category_name == null ? "" : asStr(r.category_name),
        unitPrice: asNum(r.unit_price),
        minStock: asNum(r.min_stock),
        active: asBool(r.is_active),
        isService: asBool(r.is_service) || kind === "SERVICE" || kind === "EXPENSE",
        hs: r.hsn_code ? asStr(r.hsn_code) : "",
      });
    }
  }
  return ids.map((id) => out.get(id)).filter((r): r is BulkItemRow => Boolean(r));
}

async function buildPlan(sql: Sql, rawIds: unknown, rawSpec: unknown, rawRowSpecs: unknown) {
  const ids = cleanIds(rawIds);
  await ensureItemCatalog(sql);
  const hs = await hsContext(sql);
  const hsAvailable = Boolean(hs.label);
  const cats = await sql.query<Record<string, unknown>>("select id, name, is_active from inventory_categories");
  const categories = new Map<string, { name: string }>();
  for (const c of cats) if (c.is_active == null || asBool(c.is_active)) categories.set(asStr(c.id), { name: asStr(c.name) });
  const ctx: BulkCtx = { hsLabel: hs.label, checkHs: hs.check, categories };
  const rows = await loadItems(sql, ids);
  let source: SpecSource;
  let stored: StoredSpec;
  let sharedSpec: ItemBulkSpec | null = null;
  let categoryName = "";
  let needsPin: boolean;
  if (rawRowSpecs && typeof rawRowSpecs === "object") {
    // "Enter each one separately": every item has its own values. A blank entry leaves that field as it is.
    const map = new Map<string, ItemBulkSpec | { error: string }>();
    const okSpecs: ItemBulkSpec[] = [];
    for (const id of ids) {
      const r = normalizeRowSpec((rawRowSpecs as Record<string, unknown>)[id], { hsAvailable });
      if (r.ok) {
        map.set(id, r.spec);
        okSpecs.push(r.spec);
      } else map.set(id, { error: r.error });
    }
    const fields = rowSpecFields(okSpecs);
    if (!fields.length && ![...map.values()].some((s) => "error" in s)) throw new Error("Enter at least one value to change.");
    source = (row) => map.get(row.id) || {};
    stored = { perRow: true, fields };
    needsPin = storedSpecNeedsPin(stored);
  } else {
    const norm = normalizeItemSpec(rawSpec, { hsAvailable });
    if (!norm.ok) throw new Error(norm.error);
    if (norm.spec.categoryId !== undefined && !categories.has(norm.spec.categoryId)) throw new Error("That category is not available (it may be inactive).");
    source = norm.spec;
    stored = norm.spec;
    sharedSpec = norm.spec;
    categoryName = norm.spec.categoryId ? categories.get(norm.spec.categoryId)?.name || "" : "";
    needsPin = hasPriceOrStatus(norm.spec);
  }
  const found = new Set(rows.map((r) => r.id));
  const plans = planItems(rows, source, ctx);
  for (const id of ids) {
    if (!found.has(id)) plans.push({ id, code: "", name: "(not found)", status: "refused", reason: "The item no longer exists.", changes: [], after: {}, before: {} });
  }
  const tokens: Record<string, string> = {};
  for (const r of rows) tokens[r.id] = rowToken(r);
  return { stored, sharedSpec, plans, tokens, hsLabel: hs.label, categoryName, needsPin };
}

export type BulkPreview = {
  hsLabel: string;
  needsPin: boolean;
  summary: ReturnType<typeof summarizePlan>;
  rows: RowPlan[];
  tokens: Record<string, string>;
};

/** What a bulk edit WOULD do. Nothing is saved. */
export const previewBulkItems = createServerFn({ method: "GET", name: "bulk-edit.previewBulkItems" })
  .middleware([authMiddleware])
  .validator((d: { ids: string[]; spec?: unknown; rowSpecs?: unknown }) => d)
  .handler(async ({ data, context }): Promise<BulkPreview> => {
    const sql = await appSql();
    const viewer = await requireModule(sql, context.userId, "inventory", "edit");
    requireTick(viewer, "bulkEdit", "You do not have the Bulk edit permission. An administrator ticks it in Users.");
    const built = await buildPlan(sql, data.ids, data.spec, data.rowSpecs);
    return { hsLabel: built.hsLabel, needsPin: built.needsPin, summary: summarizePlan(built.plans), rows: built.plans, tokens: built.tokens };
  });

export type BulkApplyResult = {
  runId: string;
  summary: ReturnType<typeof summarizePlan>;
  refused: Array<{ id: string; code: string; name: string; reason: string }>;
};

/**
 * Saves the bulk edit: every row that still matches the preview is changed in ONE transaction; a row that changed since the preview,
 * or that the rules refuse, stays as it was and is listed. One record (with every old and new value) is kept for Undo, and one audit row.
 */
export const applyBulkItems = createServerFn({ method: "POST", name: "bulk-edit.applyBulkItems" })
  .middleware([authMiddleware])
  .validator((d: { ids: string[]; spec?: unknown; rowSpecs?: unknown; tokens: Record<string, string>; hiSecPin?: string }) => d)
  .handler(async ({ data, context }): Promise<BulkApplyResult> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "inventory", "edit");
    requireTick(staff, "bulkEdit", "You do not have the Bulk edit permission. An administrator ticks it in Users.");
    const built = await buildPlan(sql, data.ids, data.spec, data.rowSpecs);
    if (built.needsPin) await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const tokens = data.tokens && typeof data.tokens === "object" ? data.tokens : {};
    const refused: BulkApplyResult["refused"] = [];
    const toWrite: RowPlan[] = [];
    const finalPlans: RowPlan[] = [];
    for (const p of built.plans) {
      if (p.status === "refused") {
        refused.push({ id: p.id, code: p.code, name: p.name, reason: p.reason });
        finalPlans.push(p);
        continue;
      }
      if (built.tokens[p.id] !== tokens[p.id]) {
        const stale: RowPlan = { ...p, status: "refused", reason: "Changed by someone else since the preview. Open the list again.", changes: [], after: {}, before: {} };
        refused.push({ id: p.id, code: p.code, name: p.name, reason: stale.reason });
        finalPlans.push(stale);
        continue;
      }
      finalPlans.push(p);
      if (p.status === "change") toWrite.push(p);
    }
    const summary = summarizePlan(finalPlans);
    const runId = nid();
    await withTx(sql, async () => {
      for (const p of toWrite) {
        const sets: string[] = [];
        const params: unknown[] = [];
        const put = (column: string, value: unknown) => {
          params.push(value);
          sets.push(`${column} = $${params.length}`);
        };
        if ("hsn_code" in p.after) put("hsn_code", String(p.after.hsn_code) || null);
        if ("category_id" in p.after) put("category_id", String(p.after.category_id));
        if ("unit_price" in p.after) put("unit_price", Number(p.after.unit_price));
        if ("min_stock" in p.after) put("min_stock", Number(p.after.min_stock));
        if ("is_active" in p.after) put("is_active", Boolean(p.after.is_active));
        params.push(p.id);
        await sql.query(`update items set ${sets.join(", ")}, updated_at = now() where id = $${params.length}`, params);
      }
      const title = describeItemSpec(built.stored, built.hsLabel, built.categoryName);
      await sql.query(
        `insert into bulk_edit_runs (id, kind, title, spec, rows_total, rows_changed, rows_refused, snapshot, created_by, created_by_name)
         values ($1,'items',$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          runId,
          title,
          JSON.stringify(built.stored),
          summary.total,
          toWrite.length,
          summary.refused,
          JSON.stringify(toWrite.map((p) => ({ id: p.id, code: p.code, name: p.name, before: p.before, after: p.after }))),
          String(staff.id || ""),
          String(staff.name || staff.username || ""),
        ],
      );
      await writeAudit(sql, staff, {
        action: "BULK_EDIT_ITEMS",
        entityType: "Item",
        entityId: runId,
        notes: `${title}. ${toWrite.length} changed, ${summary.same} already had these values, ${summary.refused} refused, of ${summary.total} selected.`,
        newData: { spec: built.stored, changed: toWrite.length },
      });
    });
    return { runId, summary, refused };
  });

export type BulkRunRow = {
  id: string;
  kind: string;
  title: string;
  createdAt: string;
  createdByName: string;
  rowsTotal: number;
  rowsChanged: number;
  rowsRefused: number;
  undoneAt: string;
  needsPin: boolean;
};

/** The bulk edits made so far (newest first). */
export const listBulkRuns = createServerFn({ method: "GET", name: "bulk-edit.listBulkRuns" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<BulkRunRow[]> => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId); // Fix 282: the history covers items, customers and vendors
    requireTick(staff, "bulkEdit", "You do not have the Bulk edit permission. An administrator ticks it in Users.");
    // a user sees the runs of the lists he may edit
    const may = (m: "inventory" | "customers" | "vendors") => hasPerm(staff.permissions as never, m, "edit", String(staff.role || ""));
    const kinds = new Set([may("inventory") ? "items" : "", may("customers") ? "customers" : "", may("vendors") ? "suppliers" : ""].filter(Boolean));
    if (!kinds.size) throw new Error("You do not have permission to edit items, customers or vendors.");
    const all = await sql.query<Record<string, unknown>>(
      "select id, kind, title, spec, rows_total, rows_changed, rows_refused, created_at::text as created_at, created_by_name, undone_at::text as undone_at from bulk_edit_runs order by created_at desc limit 100",
    ).catch(() => []);
    const rows = all.filter((r) => kinds.has(asStr(r.kind)));
    return rows.map((r) => {
      let spec: unknown;
      try {
        spec = JSON.parse(asStr(r.spec) || "{}");
      } catch {
        spec = {};
      }
      return {
        id: asStr(r.id),
        kind: asStr(r.kind),
        title: asStr(r.title),
        createdAt: asStr(r.created_at),
        createdByName: asStr(r.created_by_name),
        rowsTotal: asNum(r.rows_total),
        rowsChanged: asNum(r.rows_changed),
        rowsRefused: asNum(r.rows_refused),
        undoneAt: r.undone_at ? asStr(r.undone_at) : "",
        needsPin: asStr(r.kind) === "items" ? storedSpecNeedsPin(spec) : partySpecNeedsPin(spec),
      };
    });
  });

export type BulkUndoResult = { restored: number; refused: Array<{ id: string; code: string; name: string; reason: string }> };

/** Puts the old values back, row by row, where the row still has what the bulk edit wrote. A row edited since is listed and left alone. */
export const undoBulkRun = createServerFn({ method: "POST", name: "bulk-edit.undoBulkRun" })
  .middleware([authMiddleware])
  .validator((d: { runId: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }): Promise<BulkUndoResult> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "inventory", "edit");
    requireTick(staff, "bulkEdit", "You do not have the Bulk edit permission. An administrator ticks it in Users.");
    const runs = await sql.query<Record<string, unknown>>("select * from bulk_edit_runs where id = $1", [String(data.runId || "")]);
    const run = runs[0];
    if (!run) throw new Error("That bulk edit was not found.");
    if (asStr(run.kind) !== "items") throw new Error("That bulk edit is not an items bulk edit.");
    if (run.undone_at) throw new Error("This bulk edit was already undone.");
    let spec: unknown;
    let snapshot: Array<{ id: string; code: string; name: string; before: RowPlan["before"]; after: RowPlan["after"] }> = [];
    try {
      spec = JSON.parse(asStr(run.spec) || "{}");
      snapshot = JSON.parse(asStr(run.snapshot) || "[]");
    } catch {
      throw new Error("The record of this bulk edit cannot be read, so it cannot be undone.");
    }
    if (storedSpecNeedsPin(spec)) await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const refused: BulkUndoResult["refused"] = [];
    let restored = 0;
    await withTx(sql, async () => {
      const current = new Map((await loadItems(sql, snapshot.map((s) => s.id))).map((r) => [r.id, r]));
      for (const s of snapshot) {
        const now = current.get(s.id);
        if (!now) {
          refused.push({ id: s.id, code: s.code, name: s.name, reason: "The item no longer exists." });
          continue;
        }
        const ok = canUndoRow(now, s.after);
        if (!ok.ok) {
          refused.push({ id: s.id, code: s.code, name: s.name, reason: ok.reason });
          continue;
        }
        const sets: string[] = [];
        const params: unknown[] = [];
        const put = (column: string, value: unknown) => {
          params.push(value);
          sets.push(`${column} = $${params.length}`);
        };
        if ("hsn_code" in s.before) put("hsn_code", String(s.before.hsn_code ?? "") || null);
        if ("category_id" in s.before) put("category_id", String(s.before.category_id ?? "") || null);
        if ("unit_price" in s.before) put("unit_price", Number(s.before.unit_price));
        if ("min_stock" in s.before) put("min_stock", Number(s.before.min_stock));
        if ("is_active" in s.before) put("is_active", Boolean(s.before.is_active));
        if (!sets.length) continue;
        params.push(s.id);
        await sql.query(`update items set ${sets.join(", ")}, updated_at = now() where id = $${params.length}`, params);
        restored++;
      }
      await sql.query("update bulk_edit_runs set undone_at = now(), undone_by = $1 where id = $2", [String(staff.name || staff.username || ""), String(data.runId)]);
      await writeAudit(sql, staff, {
        action: "BULK_EDIT_UNDO",
        entityType: "Item",
        entityId: String(data.runId),
        notes: `Undo of: ${asStr(run.title)}. ${restored} restored, ${refused.length} left as they are (edited again).`,
      });
    });
    return { restored, refused };
  });
