/**
 * Fix 282: bulk edit of customers and vendors. Pure rules (no database, no screen), the same shape as the item rules in bulk-edit.ts:
 * only the ticked fields change, a row is changed completely or refused, and the same code makes the preview and the save.
 * Never part of it: the tax number (each party has its own), the code, the name and the balance.
 */

export type PartySide = "customer" | "supplier";
export type PartyBulkSpec = {
  placeId?: string;
  city?: string;
  active?: boolean;
  /** customers only */
  whatsappEnabled?: boolean;
  whatsappAuto?: boolean;
};
export type PartyFieldKey = "place" | "city" | "active" | "whatsappEnabled" | "whatsappAuto";

export type BulkPartyRow = {
  id: string;
  code: string;
  name: string;
  taxId: string;
  placeId: string;
  placeName: string;
  city: string;
  active: boolean;
  whatsappEnabled: boolean;
  whatsappAuto: boolean;
};

export type PartyCtx = {
  side: PartySide;
  places: Map<string, { name: string; code: string }>;
  /** "" when the place may be given to this party, else the reason (India: the state must match the party's GSTIN) */
  placeProblem: (row: BulkPartyRow, place: { name: string; code: string }) => string;
};

type Column = "place_of_supply_id" | "city" | "is_active" | "whatsapp_enabled" | "whatsapp_auto";
export type PartyRowPlan = {
  id: string;
  code: string;
  name: string;
  status: "change" | "same" | "refused";
  reason: string;
  changes: Array<{ field: PartyFieldKey; label: string; before: string; after: string }>;
  after: Partial<Record<Column, string | boolean>>;
  before: Partial<Record<Column, string | boolean>>;
};

export function partySpecNeedsPin(spec: unknown): boolean {
  const s = (spec && typeof spec === "object" ? spec : {}) as Record<string, unknown>;
  if (s.perRow === true) return Array.isArray(s.fields) && s.fields.includes("active");
  return typeof s.active === "boolean";
}

function readSpec(raw: unknown, side: PartySide): { ok: true; spec: PartyBulkSpec } | { ok: false; error: string } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const spec: PartyBulkSpec = {};
  if (r.placeId !== undefined) {
    const id = String(r.placeId ?? "").trim();
    if (!id) return { ok: false, error: "Choose the place of supply, or untick that field." };
    spec.placeId = id;
  }
  if (r.city !== undefined) {
    const city = String(r.city ?? "").trim();
    if (!city) return { ok: false, error: "Enter the city, or untick that field." };
    if (city.length > 80) return { ok: false, error: "The city is too long (80 characters at most)." };
    spec.city = city;
  }
  if (r.active !== undefined) {
    if (typeof r.active !== "boolean") return { ok: false, error: "Choose Active or Inactive." };
    spec.active = r.active;
  }
  for (const key of ["whatsappEnabled", "whatsappAuto"] as const) {
    if (r[key] === undefined) continue;
    if (side !== "customer") return { ok: false, error: "WhatsApp options are for customers only." };
    if (typeof r[key] !== "boolean") return { ok: false, error: "Choose On or Off for the WhatsApp option." };
    spec[key] = r[key] as boolean;
  }
  return { ok: true, spec };
}

export function normalizePartySpec(raw: unknown, side: PartySide): { ok: true; spec: PartyBulkSpec } | { ok: false; error: string } {
  const read = readSpec(raw, side);
  if (!read.ok) return read;
  if (!Object.keys(read.spec).length) return { ok: false, error: "Tick at least one field to change." };
  return read;
}

/** One party's own values ("enter each one separately"). An empty entry is allowed: that party stays as it is. */
export function normalizePartyRowSpec(raw: unknown, side: PartySide): { ok: true; spec: PartyBulkSpec } | { ok: false; error: string } {
  return readSpec(raw, side);
}

export type PartySpecSource = PartyBulkSpec | ((row: BulkPartyRow) => PartyBulkSpec | { error: string });

const onOff = (b: boolean) => (b ? "On" : "Off");

export function planParties(rows: BulkPartyRow[], source: PartySpecSource, ctx: PartyCtx): PartyRowPlan[] {
  return rows.map((row): PartyRowPlan => {
    const got = typeof source === "function" ? source(row) : source;
    const plan: PartyRowPlan = { id: row.id, code: row.code, name: row.name, status: "same", reason: "", changes: [], after: {}, before: {} };
    const refuse = (reason: string): PartyRowPlan => ({ ...plan, status: "refused", reason, changes: [], after: {}, before: {} });
    if ("error" in got) return refuse(got.error);
    const spec = got;
    if (spec.placeId !== undefined) {
      const place = ctx.places.get(spec.placeId);
      if (!place) return refuse("The place of supply is not available.");
      const problem = ctx.placeProblem(row, place);
      if (problem) return refuse(problem);
      if (spec.placeId !== row.placeId) {
        plan.changes.push({ field: "place", label: "Place of supply", before: row.placeName || "—", after: place.name });
        plan.after.place_of_supply_id = spec.placeId;
        plan.before.place_of_supply_id = row.placeId;
      }
    }
    if (spec.city !== undefined && spec.city !== row.city) {
      plan.changes.push({ field: "city", label: "City", before: row.city || "—", after: spec.city });
      plan.after.city = spec.city;
      plan.before.city = row.city;
    }
    if (spec.active !== undefined && spec.active !== row.active) {
      plan.changes.push({ field: "active", label: "Status", before: row.active ? "Active" : "Inactive", after: spec.active ? "Active" : "Inactive" });
      plan.after.is_active = spec.active;
      plan.before.is_active = row.active;
    }
    if (spec.whatsappEnabled !== undefined && spec.whatsappEnabled !== row.whatsappEnabled) {
      plan.changes.push({ field: "whatsappEnabled", label: "WhatsApp messages", before: onOff(row.whatsappEnabled), after: onOff(spec.whatsappEnabled) });
      plan.after.whatsapp_enabled = spec.whatsappEnabled;
      plan.before.whatsapp_enabled = row.whatsappEnabled;
    }
    if (spec.whatsappAuto !== undefined && spec.whatsappAuto !== row.whatsappAuto) {
      plan.changes.push({ field: "whatsappAuto", label: "WhatsApp automatic sending", before: onOff(row.whatsappAuto), after: onOff(spec.whatsappAuto) });
      plan.after.whatsapp_auto = spec.whatsappAuto;
      plan.before.whatsapp_auto = row.whatsappAuto;
    }
    plan.status = plan.changes.length ? "change" : "same";
    return plan;
  });
}

export function partySpecFields(specs: PartyBulkSpec[]): PartyFieldKey[] {
  const out = new Set<PartyFieldKey>();
  for (const s of specs) {
    if (s.placeId !== undefined) out.add("place");
    if (s.city !== undefined) out.add("city");
    if (typeof s.active === "boolean") out.add("active");
    if (typeof s.whatsappEnabled === "boolean") out.add("whatsappEnabled");
    if (typeof s.whatsappAuto === "boolean") out.add("whatsappAuto");
  }
  return [...out];
}

const WORDS: Record<PartyFieldKey, string> = { place: "place of supply", city: "city", active: "status", whatsappEnabled: "WhatsApp messages", whatsappAuto: "WhatsApp automatic sending" };

export function describePartySpec(spec: PartyBulkSpec | { perRow: true; fields: PartyFieldKey[] }, side: PartySide, placeName = ""): string {
  const who = side === "customer" ? "Customers" : "Vendors";
  if ("perRow" in spec) return `${who}: each one its own: ${spec.fields.map((f) => WORDS[f]).join(", ")}`;
  const parts: string[] = [];
  if (spec.placeId !== undefined) parts.push(`place of supply ${placeName || spec.placeId}`);
  if (spec.city !== undefined) parts.push(`city ${spec.city}`);
  if (spec.active !== undefined) parts.push(spec.active ? "set Active" : "set Inactive");
  if (spec.whatsappEnabled !== undefined) parts.push(`WhatsApp messages ${onOff(spec.whatsappEnabled)}`);
  if (spec.whatsappAuto !== undefined) parts.push(`WhatsApp automatic sending ${onOff(spec.whatsappAuto)}`);
  return `${who}: ${parts.join(", ")}`;
}

/** The fingerprint of the fields a bulk edit can change: a row that changed between the preview and the save is refused. */
export function partyToken(row: BulkPartyRow): string {
  return JSON.stringify([row.placeId, row.city, row.active, row.whatsappEnabled, row.whatsappAuto, row.taxId]);
}

/** Undo puts the old values back only when the row still has the values the bulk edit wrote. */
export function canUndoParty(current: BulkPartyRow, wrote: PartyRowPlan["after"]): { ok: true } | { ok: false; reason: string } {
  if ("place_of_supply_id" in wrote && current.placeId !== String(wrote.place_of_supply_id ?? "")) return { ok: false, reason: "The place of supply was changed again after the bulk edit." };
  if ("city" in wrote && current.city !== String(wrote.city ?? "")) return { ok: false, reason: "The city was changed again after the bulk edit." };
  if ("is_active" in wrote && current.active !== Boolean(wrote.is_active)) return { ok: false, reason: "The status was changed again after the bulk edit." };
  if ("whatsapp_enabled" in wrote && current.whatsappEnabled !== Boolean(wrote.whatsapp_enabled)) return { ok: false, reason: "The WhatsApp option was changed again after the bulk edit." };
  if ("whatsapp_auto" in wrote && current.whatsappAuto !== Boolean(wrote.whatsapp_auto)) return { ok: false, reason: "The WhatsApp option was changed again after the bulk edit." };
  return { ok: true };
}
