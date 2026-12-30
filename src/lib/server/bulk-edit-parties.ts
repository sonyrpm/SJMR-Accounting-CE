import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asBool, asStr, withTx } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { requireModule, requireTick, writeAudit } from "@/lib/staff";
import { requireHiSec } from "@/lib/server/hi-sec";
import { ensurePlaces } from "@/lib/places-schema";
import { activeRegime, packMeta } from "@/lib/tax/meta";
import { sameStateOrProblem } from "@/lib/tax/party-tax";
import type { Sql } from "@/lib/db";
import { BULK_MAX_ROWS, chunk, summarizePlan } from "@/lib/bulk-edit";
import {
  canUndoParty,
  describePartySpec,
  normalizePartyRowSpec,
  normalizePartySpec,
  partySpecFields,
  partySpecNeedsPin,
  partyToken,
  planParties,
  type BulkPartyRow,
  type PartyBulkSpec,
  type PartyCtx,
  type PartyFieldKey,
  type PartyRowPlan,
  type PartySide,
  type PartySpecSource,
} from "@/lib/bulk-edit-parties";

/** Fix 282: bulk edit of customers and vendors. Same pattern as the items (bulk-edit.ts): preview and save run the same rules. */

const NO_TICK = "You do not have the Bulk edit permission. An administrator ticks it in Users.";
const TABLE: Record<PartySide, { table: string; code: string; module: "customers" | "vendors"; kind: string; entity: string }> = {
  customer: { table: "customers", code: "customer_code", module: "customers", kind: "customers", entity: "Customer" },
  supplier: { table: "suppliers", code: "supplier_code", module: "vendors", kind: "suppliers", entity: "Supplier" },
};

function sideOf(raw: unknown): PartySide {
  if (raw !== "customer" && raw !== "supplier") throw new Error("Unknown list.");
  return raw;
}

function cleanIds(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [];
  const ids = [...new Set(list.map((x) => String(x || "").trim()).filter(Boolean))];
  if (!ids.length) throw new Error("Select at least one row.");
  if (ids.length > BULK_MAX_ROWS) throw new Error(`A bulk edit takes at most ${BULK_MAX_ROWS} rows at a time. Select fewer.`);
  return ids;
}

async function loadParties(sql: Sql, side: PartySide, ids: string[]): Promise<BulkPartyRow[]> {
  const t = TABLE[side];
  const out = new Map<string, BulkPartyRow>();
  const whatsapp = side === "customer" ? "p.whatsapp_enabled, p.whatsapp_auto" : "false as whatsapp_enabled, false as whatsapp_auto";
  for (const part of chunk(ids, 300)) {
    const marks = part.map((_, i) => `$${i + 1}`).join(",");
    const rows = await sql.query<Record<string, unknown>>(
      `select p.id, p.${t.code} as code, p.name, p.trn, p.place_of_supply_id, pl.name as place_name, p.city, p.is_active, ${whatsapp}
       from ${t.table} p left join places_of_supply pl on pl.id = p.place_of_supply_id where p.id in (${marks})`,
      part,
    );
    for (const r of rows) {
      const id = asStr(r.id);
      out.set(id, {
        id,
        code: asStr(r.code),
        name: asStr(r.name),
        taxId: r.trn ? asStr(r.trn) : "",
        placeId: r.place_of_supply_id ? asStr(r.place_of_supply_id) : "",
        placeName: r.place_name ? asStr(r.place_name) : "",
        city: r.city ? asStr(r.city) : "",
        active: r.is_active == null ? true : asBool(r.is_active),
        whatsappEnabled: asBool(r.whatsapp_enabled),
        whatsappAuto: asBool(r.whatsapp_auto),
      });
    }
  }
  return ids.map((id) => out.get(id)).filter((r): r is BulkPartyRow => Boolean(r));
}

async function buildPlan(sql: Sql, side: PartySide, rawIds: unknown, rawSpec: unknown, rawRowSpecs: unknown) {
  const ids = cleanIds(rawIds);
  await ensurePlaces(sql);
  const placeRows = await sql.query<Record<string, unknown>>("select id, name, code, is_active from places_of_supply");
  const places = new Map<string, { name: string; code: string }>();
  for (const p of placeRows) if (p.is_active == null || asBool(p.is_active)) places.set(asStr(p.id), { name: asStr(p.name), code: asStr(p.code) });
  const regime = activeRegime();
  const ctx: PartyCtx = {
    side,
    places,
    // India: the state of a registered party is the state of its GSTIN (same rule as the customer / vendor form)
    placeProblem: (row, place) => (packMeta("").partyState ? sameStateOrProblem(regime, row.taxId, place.code, place.name) : ""),
  };
  const rows = await loadParties(sql, side, ids);
  let source: PartySpecSource;
  let stored: PartyBulkSpec | { perRow: true; fields: PartyFieldKey[] };
  let placeName = "";
  if (rawRowSpecs && typeof rawRowSpecs === "object") {
    const map = new Map<string, PartyBulkSpec | { error: string }>();
    const okSpecs: PartyBulkSpec[] = [];
    for (const id of ids) {
      const r = normalizePartyRowSpec((rawRowSpecs as Record<string, unknown>)[id], side);
      if (r.ok) {
        map.set(id, r.spec);
        okSpecs.push(r.spec);
      } else map.set(id, { error: r.error });
    }
    const fields = partySpecFields(okSpecs);
    if (!fields.length && ![...map.values()].some((s) => "error" in s)) throw new Error("Enter at least one value to change.");
    source = (row) => map.get(row.id) || {};
    stored = { perRow: true, fields };
  } else {
    const norm = normalizePartySpec(rawSpec, side);
    if (!norm.ok) throw new Error(norm.error);
    if (norm.spec.placeId !== undefined && !places.has(norm.spec.placeId)) throw new Error("That place of supply is not available (it may be inactive).");
    source = norm.spec;
    stored = norm.spec;
    placeName = norm.spec.placeId ? places.get(norm.spec.placeId)?.name || "" : "";
  }
  const found = new Set(rows.map((r) => r.id));
  const plans = planParties(rows, source, ctx);
  for (const id of ids) {
    if (!found.has(id)) plans.push({ id, code: "", name: "(not found)", status: "refused", reason: "This row no longer exists.", changes: [], after: {}, before: {} });
  }
  const tokens: Record<string, string> = {};
  for (const r of rows) tokens[r.id] = partyToken(r);
  return { stored, plans, tokens, needsPin: partySpecNeedsPin(stored), title: describePartySpec(stored, side, placeName) };
}

export type PartyBulkPreview = { needsPin: boolean; summary: ReturnType<typeof summarizePlan>; rows: PartyRowPlan[]; tokens: Record<string, string> };

/** What a bulk edit of customers or vendors WOULD do. Nothing is saved. */
export const previewBulkParties = createServerFn({ method: "GET", name: "bulk-edit-parties.previewBulkParties" })
  .middleware([authMiddleware])
  .validator((d: { side: PartySide; ids: string[]; spec?: unknown; rowSpecs?: unknown }) => d)
  .handler(async ({ data, context }): Promise<PartyBulkPreview> => {
    const sql = await appSql();
    const side = sideOf(data.side);
    const staff = await requireModule(sql, context.userId, TABLE[side].module, "edit");
    requireTick(staff, "bulkEdit", NO_TICK);
    const built = await buildPlan(sql, side, data.ids, data.spec, data.rowSpecs);
    return { needsPin: built.needsPin, summary: summarizePlan(built.plans as never), rows: built.plans, tokens: built.tokens };
  });

export type PartyBulkResult = { runId: string; summary: ReturnType<typeof summarizePlan>; refused: Array<{ id: string; code: string; name: string; reason: string }> };

function setsOf(values: PartyRowPlan["after"], side: PartySide) {
  const sets: string[] = [];
  const params: unknown[] = [];
  const put = (column: string, value: unknown) => {
    params.push(value);
    sets.push(`${column} = $${params.length}`);
  };
  if ("place_of_supply_id" in values) put("place_of_supply_id", String(values.place_of_supply_id ?? "") || null);
  if ("city" in values) put("city", String(values.city ?? "") || null);
  if ("is_active" in values) put("is_active", Boolean(values.is_active));
  if (side === "customer" && "whatsapp_enabled" in values) put("whatsapp_enabled", Boolean(values.whatsapp_enabled));
  if (side === "customer" && "whatsapp_auto" in values) put("whatsapp_auto", Boolean(values.whatsapp_auto));
  return { sets, params };
}

/** Saves the bulk edit in one transaction; a row the rules refuse, or that changed since the preview, stays as it was and is listed. */
export const applyBulkParties = createServerFn({ method: "POST", name: "bulk-edit-parties.applyBulkParties" })
  .middleware([authMiddleware])
  .validator((d: { side: PartySide; ids: string[]; spec?: unknown; rowSpecs?: unknown; tokens: Record<string, string>; hiSecPin?: string }) => d)
  .handler(async ({ data, context }): Promise<PartyBulkResult> => {
    const sql = await appSql();
    const side = sideOf(data.side);
    const t = TABLE[side];
    const staff = await requireModule(sql, context.userId, t.module, "edit");
    requireTick(staff, "bulkEdit", NO_TICK);
    const built = await buildPlan(sql, side, data.ids, data.spec, data.rowSpecs);
    if (built.needsPin) await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const tokens = data.tokens && typeof data.tokens === "object" ? data.tokens : {};
    const refused: PartyBulkResult["refused"] = [];
    const toWrite: PartyRowPlan[] = [];
    const finalPlans: PartyRowPlan[] = [];
    for (const p of built.plans) {
      if (p.status !== "refused" && built.tokens[p.id] !== tokens[p.id]) {
        const stale: PartyRowPlan = { ...p, status: "refused", reason: "Changed by someone else since the preview. Open the list again.", changes: [], after: {}, before: {} };
        refused.push({ id: p.id, code: p.code, name: p.name, reason: stale.reason });
        finalPlans.push(stale);
        continue;
      }
      if (p.status === "refused") refused.push({ id: p.id, code: p.code, name: p.name, reason: p.reason });
      finalPlans.push(p);
      if (p.status === "change") toWrite.push(p);
    }
    const summary = summarizePlan(finalPlans as never);
    const runId = nid();
    await withTx(sql, async () => {
      for (const p of toWrite) {
        const { sets, params } = setsOf(p.after, side);
        if (!sets.length) continue;
        params.push(p.id);
        await sql.query(`update ${t.table} set ${sets.join(", ")}, updated_at = now() where id = $${params.length}`, params);
      }
      await sql.query(
        `insert into bulk_edit_runs (id, kind, title, spec, rows_total, rows_changed, rows_refused, snapshot, created_by, created_by_name)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          runId, t.kind, built.title, JSON.stringify(built.stored), summary.total, toWrite.length, summary.refused,
          JSON.stringify(toWrite.map((p) => ({ id: p.id, code: p.code, name: p.name, before: p.before, after: p.after }))),
          String(staff.id || ""), String(staff.name || staff.username || ""),
        ],
      );
      await writeAudit(sql, staff, {
        action: side === "customer" ? "BULK_EDIT_CUSTOMERS" : "BULK_EDIT_VENDORS",
        entityType: t.entity,
        entityId: runId,
        notes: `${built.title}. ${toWrite.length} changed, ${summary.same} already had these values, ${summary.refused} refused, of ${summary.total} selected.`,
        newData: { spec: built.stored, changed: toWrite.length },
      });
    });
    return { runId, summary, refused };
  });

/** Undo of a customers / vendors bulk edit: old values go back where the row still has what the bulk edit wrote. */
export const undoBulkPartyRun = createServerFn({ method: "POST", name: "bulk-edit-parties.undoBulkPartyRun" })
  .middleware([authMiddleware])
  .validator((d: { runId: string; hiSecPin?: string }) => d)
  .handler(async ({ data, context }): Promise<{ restored: number; refused: Array<{ id: string; code: string; name: string; reason: string }> }> => {
    const sql = await appSql();
    const run = (await sql.query<Record<string, unknown>>("select * from bulk_edit_runs where id = $1", [String(data.runId || "")]))[0];
    if (!run) throw new Error("That bulk edit was not found.");
    const side: PartySide | null = asStr(run.kind) === "customers" ? "customer" : asStr(run.kind) === "suppliers" ? "supplier" : null;
    if (!side) throw new Error("That bulk edit is not a customers or vendors bulk edit.");
    const t = TABLE[side];
    const staff = await requireModule(sql, context.userId, t.module, "edit");
    requireTick(staff, "bulkEdit", NO_TICK);
    if (run.undone_at) throw new Error("This bulk edit was already undone.");
    let spec: unknown;
    let snapshot: Array<{ id: string; code: string; name: string; before: PartyRowPlan["before"]; after: PartyRowPlan["after"] }> = [];
    try {
      spec = JSON.parse(asStr(run.spec) || "{}");
      snapshot = JSON.parse(asStr(run.snapshot) || "[]");
    } catch {
      throw new Error("The record of this bulk edit cannot be read, so it cannot be undone.");
    }
    if (partySpecNeedsPin(spec)) await requireHiSec(sql, context.userId, String(data.hiSecPin || ""));
    const refused: Array<{ id: string; code: string; name: string; reason: string }> = [];
    let restored = 0;
    await withTx(sql, async () => {
      const current = new Map((await loadParties(sql, side, snapshot.map((s) => s.id))).map((r) => [r.id, r]));
      for (const s of snapshot) {
        const now = current.get(s.id);
        if (!now) {
          refused.push({ id: s.id, code: s.code, name: s.name, reason: "This row no longer exists." });
          continue;
        }
        const ok = canUndoParty(now, s.after);
        if (!ok.ok) {
          refused.push({ id: s.id, code: s.code, name: s.name, reason: ok.reason });
          continue;
        }
        const { sets, params } = setsOf(s.before, side);
        if (!sets.length) continue;
        params.push(s.id);
        await sql.query(`update ${t.table} set ${sets.join(", ")}, updated_at = now() where id = $${params.length}`, params);
        restored++;
      }
      await sql.query("update bulk_edit_runs set undone_at = now(), undone_by = $1 where id = $2", [String(staff.name || staff.username || ""), String(data.runId)]);
      await writeAudit(sql, staff, { action: "BULK_EDIT_UNDO", entityType: t.entity, entityId: String(data.runId), notes: `Undo of: ${asStr(run.title)}. ${restored} restored, ${refused.length} left as they are (edited again).` });
    });
    return { restored, refused };
  });
