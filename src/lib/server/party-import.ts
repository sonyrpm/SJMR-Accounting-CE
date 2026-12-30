import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asStr, withTx } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { requireModule, writeAudit } from "@/lib/staff";
import type { Staff } from "@/lib/types";
import { onceSchema } from "@/lib/schema-ready";
import { ensurePartyDetailTables, ensurePartyImportTables } from "../../../desktop/feature-schema.mjs";
import { ensurePlaces } from "@/lib/places-schema";
import { readPartyDetails } from "@/lib/party-details";
import { activeRegime, packMeta } from "@/lib/tax/meta";
import { checkImportTaxId } from "@/lib/tax/party-tax";
import { resolvePartyTax } from "@/lib/party-tax";
import { normalizeWhatsAppNumber } from "@/lib/whatsapp-text";
import { bumpPartyCode, getNextCode } from "@/lib/party-code";
import { requireHiSec } from "@/lib/server/hi-sec";
import { assertOpenPeriod, defaultDate } from "@/lib/server/party-balance-fix";
import { openingBalanceLines, validDate, OPENING_EQUITY_CODE, type PartyFixLine } from "@/lib/party-balance-fix";
import { postJournalEntry, reverseJournalBySource } from "@/lib/journal";
import { money } from "@/lib/money";
import {
  PARTY_IMPORT_MAX_ROWS,
  checkPartyRows,
  countRows,
  importFields,
  contactFill,
  damagedNumber,
  type CheckContext,
  type ExistingParty,
  type ImportField,
  type PartySide,
  type RowCheck,
} from "@/lib/party-import";
import type { Sql } from "@/lib/db";

/**
 * Fix 829: smart party import (Customers › Import, Vendors › Import).
 * Check = nothing saved. Import = the same check again on the books, then in one transaction: new parties added, existing
 * parties get only their EMPTY contact fields and an empty tax number filled, and the new parties' opening balances go into ONE
 * opening balance journal (Opening Balance Equity). Rows that wait for Same / Different must all be answered first.
 * Every import is kept in party_import_batches; Undo reverses its journal, deletes its unused new parties and empties what it filled.
 * Administrators only.
 */

export const PARTY_IMPORT_SOURCE = "Party import";

const SIDE: Record<PartySide, { table: "customers" | "suppliers"; code: "customer_code" | "supplier_code"; module: "customers" | "vendors"; prefix: "C" | "V"; entity: string }> = {
  customer: { table: "customers", code: "customer_code", module: "customers", prefix: "C", entity: "Customer" },
  supplier: { table: "suppliers", code: "supplier_code", module: "vendors", prefix: "V", entity: "Supplier" },
};

/** Where each contact field is kept: a column, or a key inside party_details. */
const COLUMN: Record<PartySide, Partial<Record<ImportField, string>>> = {
  customer: { phone: "phone1", phone2: "phone2", fax: "fax", whatsapp: "whatsapp_number", email: "email", address: "address", city: "city" },
  supplier: { phone: "phone", phone2: "phone2", mobile: "mobile", email: "email", address: "address", city: "city" },
};
/** Fill-only columns that are not contact fields. */
const FILL_ONLY: Partial<Record<ImportField, string>> = { trn: "trn" };
const DETAIL_KEY: Partial<Record<ImportField, "po_box" | "contact_person">> = { po_box: "po_box", contact_person: "contact_person" };

function sideOf(raw: unknown): PartySide {
  if (raw !== "customer" && raw !== "supplier") throw new Error("Choose Customers or Suppliers.");
  return raw;
}

async function requirePartyImportAdmin(sql: Sql, userId: string, side: PartySide): Promise<Staff> {
  const staff = await requireModule(sql, userId, SIDE[side].module, "add");
  if (staff.role !== "SUPERADMIN" && staff.role !== "ADMIN") throw new Error("Only an administrator can import customers or suppliers.");
  return staff;
}

function withPlaceFor(side: PartySide): boolean {
  return side === "customer" || packMeta(activeRegime()).partyState;
}

async function loadParties(sql: Sql, side: PartySide): Promise<ExistingParty[]> {
  const t = SIDE[side];
  const cols = COLUMN[side];
  const rows = await sql.query<Record<string, unknown>>(
    `select id, ${t.code} as code, name, trn, ${Object.values(cols).join(", ")}, party_details from ${t.table}`,
  );
  return rows.map((r) => {
    const details = readPartyDetails(r.party_details);
    const contact: Partial<Record<ImportField, string>> = { po_box: details.po_box, contact_person: details.contact_person };
    for (const [field, column] of Object.entries(cols)) contact[field as ImportField] = r[column] == null ? "" : asStr(r[column]);
    return { id: asStr(r.id), code: asStr(r.code), name: asStr(r.name), taxId: r.trn == null ? "" : asStr(r.trn), contact };
  });
}

async function context(sql: Sql, side: PartySide): Promise<CheckContext> {
  await ensurePlaces(sql);
  await onceSchema(sql, "party-details", () => ensurePartyDetailTables(sql));
  const regime = activeRegime();
  const meta = packMeta(regime);
  const withPlace = withPlaceFor(side);
  const places = withPlace
    ? (await sql.query<Record<string, unknown>>("select id, name, code from places_of_supply where is_active is not false order by sort_order, name")).map((p) => ({ id: asStr(p.id), name: asStr(p.name), code: p.code == null ? "" : asStr(p.code) }))
    : [];
  return {
    side,
    existing: await loadParties(sql, side),
    otherSide: await loadParties(sql, side === "customer" ? "supplier" : "customer"),
    places,
    withPlace,
    placeLabel: meta.partyState ? "State" : "Place of supply",
    taxIdLabel: meta.taxIdLabel,
    checkTaxId: (raw) => checkImportTaxId(regime, raw),
    checkWhatsApp: (raw) => normalizeWhatsAppNumber(raw),
  };
}

type Input = { side: PartySide; rows: Record<string, unknown>[]; mapping: Record<string, ImportField | "">; rowNumbers?: number[] };

function readInput(d: Record<string, unknown>): Input {
  const side = sideOf(d?.side);
  const rows = Array.isArray(d?.rows) ? (d.rows as unknown[]).map((r) => (r && typeof r === "object" ? (r as Record<string, unknown>) : {})) : [];
  if (!rows.length) throw new Error("The file has no rows.");
  if (rows.length > PARTY_IMPORT_MAX_ROWS) throw new Error(`A file can have at most ${PARTY_IMPORT_MAX_ROWS} rows. Split it into smaller files.`);
  const allowed = new Set<string>(importFields(side, { withPlace: true }).map((f) => f.key));
  const mapping: Record<string, ImportField | ""> = {};
  const used = new Set<string>();
  for (const [header, field] of Object.entries((d?.mapping as Record<string, unknown>) || {})) {
    const f = String(field || "");
    if (!f) { mapping[header] = ""; continue; }
    if (!allowed.has(f)) throw new Error(`${f} is not a field of this list.`);
    if (used.has(f)) throw new Error("Two columns are matched to the same field. Match each field once.");
    used.add(f);
    mapping[header] = f as ImportField;
  }
  if (!used.has("name")) throw new Error("Match one column to Name.");
  // the real row numbers in the file, when given whole, rising and positive
  const given = Array.isArray(d?.rowNumbers) ? (d.rowNumbers as unknown[]).map(Number) : [];
  const rowNumbers = given.length === rows.length && given.every((n, i) => Number.isInteger(n) && n > 0 && (i === 0 || n > given[i - 1])) ? given : undefined;
  return { side, rows, mapping, rowNumbers };
}

/** The columns, the place list and the tax number label, for the screen and the Excel template. */
export const partyImportSetup = createServerFn({ method: "GET", name: "party-import.partyImportSetup" })
  .middleware([authMiddleware])
  .validator((d?: { side?: string }) => ({ side: sideOf(d?.side) }))
  .handler(async ({ data, context: ctx }) => {
    const sql = await appSql();
    await requirePartyImportAdmin(sql, ctx.userId, data.side);
    const c = await context(sql, data.side);
    return {
      side: data.side,
      fields: importFields(data.side, { withPlace: c.withPlace, placeLabel: c.placeLabel, taxIdLabel: c.taxIdLabel }).map((f) => ({ key: f.key, label: f.label, required: f.key === "name" })),
      places: c.places.map((p) => p.name),
      placeLabel: c.placeLabel || "",
      taxIdLabel: c.taxIdLabel || "",
      parties: c.existing.length,
      otherParties: c.otherSide?.length || 0,
      damaged: damagedParties(c.existing, c.taxIdLabel || "Tax number", data.side),
    };
  });

/** Fix 831: parties whose saved tax number or phone an earlier Excel step damaged, so they can be repaired by an import. */
function damagedParties(parties: ExistingParty[], taxLabel: string, side: PartySide) {
  const out: { code: string; name: string; damaged: string }[] = [];
  for (const p of parties) {
    const bad: string[] = [];
    if (damagedNumber("trn", p.taxId)) bad.push(`${taxLabel} ${p.taxId}`);
    for (const f of ["phone", "phone2", "mobile", "fax", "whatsapp"] as const) {
      const v = p.contact[f];
      if (v && damagedNumber(f, v)) bad.push(`${fieldTitle(f, side)} ${v}`);
    }
    if (bad.length) out.push({ code: p.code, name: p.name, damaged: bad.join(", ") });
  }
  return out.sort((a, b) => a.code.localeCompare(b.code));
}

function fieldTitle(f: ImportField, side: PartySide): string {
  return importFields(side, { withPlace: false }).find((d) => d.key === f)?.label || f;
}

/** Every row's result. Nothing is saved. */
export const checkPartyImport = createServerFn({ method: "POST", name: "party-import.checkPartyImport" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => readInput(d))
  .handler(async ({ data, context: ctx }) => {
    const sql = await appSql();
    await requirePartyImportAdmin(sql, ctx.userId, data.side);
    const c = { ...(await context(sql, data.side)), rowNumbers: data.rowNumbers };
    const rows = checkPartyRows(data.rows, data.mapping, c);
    return { rows, counts: countRows(rows), parties: c.existing.length, otherParties: c.otherSide?.length || 0 };
  });

type Decision = "same" | "new";

/** One journal for the whole import: each new party's opening line, and one Opening Balance Equity line for the net. */
export function importOpeningLines(side: PartySide, openings: { id: string; name: string; amount: number }[]): PartyFixLine[] {
  const partyLines: PartyFixLine[] = [];
  let equity = 0;
  for (const o of openings) {
    for (const line of openingBalanceLines(side, { id: o.id, name: o.name }, o.amount)) {
      if (line.code === OPENING_EQUITY_CODE) equity = money(equity + line.debit - line.credit);
      else partyLines.push(line);
    }
  }
  if (!equity) return partyLines;
  const narration = "Opening balances - party import";
  return [...partyLines, { code: OPENING_EQUITY_CODE, debit: equity > 0 ? equity : 0, credit: equity < 0 ? -equity : 0, narration }];
}

function nextCode(name: string, prefix: "C" | "V", taken: Set<string>): string {
  let code = getNextCode(name, prefix, taken);
  for (let i = 0; i < 1000 && taken.has(code.toLowerCase()); i++) code = bumpPartyCode(code);
  return code;
}

type Filled = { id: string; columns: Record<string, string>; details: Record<string, string>; before?: Record<string, string> };

/** Writes the plan into the party's EMPTY fields only (read inside the transaction), and returns exactly what it wrote. */
async function fillContact(sql: Sql, side: PartySide, id: string, plan: Partial<Record<ImportField, string>>, check: RowCheck): Promise<Filled | null> {
  const t = SIDE[side];
  const cols = { ...COLUMN[side], ...FILL_ONLY };
  const saved = (await sql.query<Record<string, unknown>>(`select ${[...new Set(Object.values(cols))].join(", ")}, party_details from ${t.table} where id = $1`, [id]))[0];
  if (!saved) return null;
  const columns: Record<string, string> = {};
  const before: Record<string, string> = {};
  const details = readPartyDetails(saved.party_details);
  const detailFill: Record<string, string> = {};
  for (const [key, planned] of Object.entries(plan)) {
    const f = key as ImportField;
    const value = f === "whatsapp" ? check.clean?.whatsapp || "" : f === "trn" ? check.clean?.taxId || "" : planned || "";
    if (!value) continue;
    const column = cols[f];
    if (column) {
      const was = String(saved[column] ?? "").trim();
      // Fix 831: a tax number Excel had cut to E+ form is replaced by the full one (Undo puts the old value back)
      const broken = damagedNumber(f, was);
      if ((!was || broken) && !columns[column]) {
        columns[column] = value;
        if (broken) before[column] = was;
      }
    } else if (DETAIL_KEY[f]) {
      const k = DETAIL_KEY[f]!;
      if (!details[k]) detailFill[k] = value;
    }
  }
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [column, value] of Object.entries(columns)) {
    params.push(value);
    sets.push(`${column} = $${params.length}`);
  }
  if (Object.keys(detailFill).length) {
    params.push(JSON.stringify({ ...details, ...detailFill }));
    sets.push(`party_details = $${params.length}`);
  }
  if (!sets.length) return null;
  params.push(id);
  await sql.query(`update ${t.table} set ${sets.join(", ")}, updated_at = now() where id = $${params.length}`, params);
  return { id, columns, details: detailFill, ...(Object.keys(before).length ? { before } : {}) };
}

async function insertParty(sql: Sql, side: PartySide, code: string, check: RowCheck): Promise<string> {
  const v = check.values;
  const clean = check.clean!;
  const id = nid();
  const details = readPartyDetails({ po_box: v.po_box || "", contact_person: v.contact_person || "" });
  const hasDetails = Boolean(details.po_box || details.contact_person);
  let taxId = clean.taxId;
  let placeId = clean.placeId;
  if (withPlaceFor(side) && packMeta(activeRegime()).partyState) {
    const resolved = await resolvePartyTax(sql, { taxId, placeId });
    taxId = resolved.taxId;
    placeId = resolved.placeId;
  }
  if (side === "customer") {
    await sql.query(
      `insert into customers (id, customer_code, name, name_ar, phone1, phone2, fax, email, address, trn, notes, is_active, whatsapp_number, whatsapp_enabled, whatsapp_auto, place_of_supply_id, party_details, city, payment_terms_days, credit_limit)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true,$12,false,false,$13,$14,$15,$16,$17)`,
      [id, code, v.name, v.name_ar || null, v.phone || null, v.phone2 || null, v.fax || null, v.email || null, v.address || null, taxId || null, v.notes || null,
        clean.whatsapp || "", placeId || null, hasDetails ? JSON.stringify(details) : null, v.city || null, clean.termsDays, clean.creditLimit],
    );
  } else {
    await sql.query(
      `insert into suppliers (id, supplier_code, name, phone, phone2, mobile, email, address, trn, notes, city, party_details, payment_terms_days, credit_limit)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [id, code, v.name, v.phone || null, v.phone2 || null, v.mobile || null, v.email || null, v.address || null, taxId || null, v.notes || null, v.city || null,
        hasDetails ? JSON.stringify(details) : null, clean.termsDays, clean.creditLimit],
    );
    if (placeId) await sql.query("update suppliers set place_of_supply_id = $1 where id = $2", [placeId, id]);
  }
  return id;
}

/** Saves the checked file. Rows that wait for Same / Different must all be answered in `decisions` (file row → same | new). */
export const runPartyImport = createServerFn({ method: "POST", name: "party-import.runPartyImport" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => {
    const input = readInput(d);
    const decisions: Record<number, Decision> = {};
    for (const [row, choice] of Object.entries((d?.decisions as Record<string, unknown>) || {})) {
      if (choice === "same" || choice === "new") decisions[Number(row)] = choice;
    }
    return { ...input, decisions, fileName: String(d?.fileName || "").slice(0, 200), openingDate: d?.openingDate ? String(d.openingDate) : "" };
  })
  .handler(async ({ data, context: ctx }) => {
    const sql = await appSql();
    const staff = await requirePartyImportAdmin(sql, ctx.userId, data.side);
    const c = { ...(await context(sql, data.side)), rowNumbers: data.rowNumbers };
    const checks = checkPartyRows(data.rows, data.mapping, c);
    const open = checks.filter((r) => r.status === "confirm" && !data.decisions[r.row]);
    if (open.length) throw new Error(`Choose Same or Different for row ${open.slice(0, 5).map((r) => r.row).join(", ")}${open.length > 5 ? " and more" : ""} first.`);
    const t = SIDE[data.side];
    // Opening balances can only belong to rows that may be added; check the date and the journal right before saving.
    const mayOpen = checks.some((r) => r.clean?.openingBalance && (r.status === "new" || (r.status === "confirm" && data.decisions[r.row] === "new")));
    let openingDate = "";
    if (mayOpen) {
      openingDate = data.openingDate ? validDate(data.openingDate) : await defaultDate(sql);
      if (openingDate > new Date().toISOString().slice(0, 10)) throw new Error("Choose an opening balance date no later than today.");
      await assertOpenPeriod(sql, openingDate);
      await requireModule(sql, ctx.userId, "journals", "add");
    }
    await ensurePartyImportTables(sql);
    const batchId = nid();
    const taken = new Set(c.existing.map((p) => p.code.toLowerCase()));
    const result = { batchId: "", created: 0, filled: 0, skipped: 0, waiting: 0, repeated: 0, openingBalances: 0, openingTotal: 0, openingDate, journalNo: 0, codes: [] as string[], createdIds: [] as string[], rows: [] as { row: number; name: string; result: string }[] };
    const byId = new Map(c.existing.map((p) => [p.id, p]));
    const filled: Filled[] = [];
    const openings: { id: string; name: string; amount: number }[] = [];
    await withTx(sql, async () => {
      for (const check of checks) {
        let status = check.status;
        let plan = check.fillValues || {};
        if (status === "confirm" && check.fileRow) status = data.decisions[check.row] === "same" ? "repeated" : "new";
        if (status === "confirm") {
          if (data.decisions[check.row] === "same") {
            const party = byId.get(check.match!.id);
            plan = party ? contactFill(party, check.values, data.side, check.clean?.taxId || "") : {};
            status = Object.keys(plan).length ? "fill" : "skip";
          } else status = "new";
        }
        if (status === "problem") { result.waiting++; result.rows.push({ row: check.row, name: check.name, result: `Waiting: ${check.reason}` }); continue; }
        if (status === "repeated") { result.repeated++; result.rows.push({ row: check.row, name: check.name, result: "Repeated in the file" }); continue; }
        if (status === "skip") { result.skipped++; result.rows.push({ row: check.row, name: check.name, result: `Already in the books (${check.match?.code})` }); continue; }
        if (status === "fill") {
          const done = await fillContact(sql, data.side, check.match!.id, plan, check);
          if (done) { result.filled++; filled.push(done); } else result.skipped++;
          const what = done ? [...Object.keys(done.columns), ...Object.keys(done.details)].map((k) => k.replace(/_/g, " ")).join(", ") : "";
          result.rows.push({ row: check.row, name: check.name, result: done ? `Filled ${what} of ${check.match?.code}` : `Already in the books (${check.match?.code})` });
          continue;
        }
        // new: the file's code when it is free, else the next SJMR code
        const fileCode = (check.values.code || "").trim();
        const code = fileCode && !taken.has(fileCode.toLowerCase()) ? fileCode : nextCode(check.name, t.prefix, taken);
        taken.add(code.toLowerCase());
        const id = await insertParty(sql, data.side, code, check);
        result.created++;
        result.codes.push(code);
        result.createdIds.push(id);
        const ob = money(check.clean?.openingBalance || 0);
        if (ob) openings.push({ id, name: check.name, amount: ob });
        result.rows.push({ row: check.row, name: check.name, result: ob ? `Added as ${code} with opening balance ${ob}` : `Added as ${code}` });
      }
      let journalId = "";
      if (openings.length) {
        const posted = await postJournalEntry(sql, {
          date: openingDate,
          voucherType: "JOURNAL",
          refNo: `PI-${batchId.slice(-6).toUpperCase()}`,
          narration: `Opening balances - party import${data.fileName ? ` ${data.fileName}` : ""}`,
          sourceType: PARTY_IMPORT_SOURCE,
          sourceId: batchId,
          createdBy: ctx.userId,
          lines: importOpeningLines(data.side, openings),
        });
        journalId = posted.id;
        result.journalNo = posted.entryNo;
        result.openingBalances = openings.length;
        result.openingTotal = money(openings.reduce((sum, o) => sum + o.amount, 0));
      }
      if (result.created || filled.length) {
        await sql.query(
          "insert into party_import_batches (id, side, file_name, counts, created_ids, filled, journal_id, opening_date, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [batchId, data.side, data.fileName || null, JSON.stringify({ created: result.created, filled: result.filled, skipped: result.skipped, repeated: result.repeated, waiting: result.waiting, openingBalances: result.openingBalances, openingTotal: result.openingTotal }),
            JSON.stringify(result.createdIds), JSON.stringify(filled), journalId || null, openingDate || null, ctx.userId],
        );
        result.batchId = batchId;
      }
      await writeAudit(sql, staff, {
        action: data.side === "customer" ? "IMPORT_CUSTOMERS" : "IMPORT_SUPPLIERS",
        entityType: t.entity,
        entityId: result.batchId || undefined,
        notes: `Party import${data.fileName ? ` ${data.fileName}` : ""}: ${result.created} added, ${result.filled} filled, ${result.skipped} already in the books, ${result.repeated} repeated, ${result.waiting} waiting${result.journalNo ? `, opening balances journal ${result.journalNo}` : ""}`,
        newData: { rows: result.rows },
      });
    });
    return result;
  });

type BatchRow = Record<string, unknown>;

function jsonOf<T>(raw: unknown, empty: T): T {
  if (raw == null || raw === "") return empty;
  if (typeof raw === "object") return raw as T;
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return empty;
  }
}

/** The last imports of this list, newest first. */
export const partyImportHistory = createServerFn({ method: "GET", name: "party-import.partyImportHistory" })
  .middleware([authMiddleware])
  .validator((d?: { side?: string }) => ({ side: sideOf(d?.side) }))
  .handler(async ({ data, context: ctx }) => {
    const sql = await appSql();
    await requirePartyImportAdmin(sql, ctx.userId, data.side);
    await ensurePartyImportTables(sql);
    const rows = await sql.query<BatchRow>(
      `select b.id, b.file_name, b.counts, b.created_at::text as created_at, b.undone_at::text as undone_at, b.opening_date::text as opening_date, coalesce(s.name, s.username, b.created_by) as who
       from party_import_batches b left join staff_users s on s.user_id = b.created_by where b.side = $1 order by b.created_at desc limit 30`,
      [data.side],
    ).catch(() => sql.query<BatchRow>("select id, file_name, counts, created_at::text as created_at, undone_at::text as undone_at, opening_date::text as opening_date, created_by as who from party_import_batches where side = $1 order by created_at desc limit 30", [data.side]));
    return rows.map((r) => ({
      id: asStr(r.id),
      fileName: r.file_name == null ? "" : asStr(r.file_name),
      at: asStr(r.created_at),
      by: r.who == null ? "" : asStr(r.who),
      undoneAt: r.undone_at == null ? "" : asStr(r.undone_at),
      openingDate: r.opening_date == null ? "" : asStr(r.opening_date),
      counts: jsonOf<Record<string, number>>(r.counts, {}),
    }));
  });

/** Tables that point at a party of this side, found from the books themselves (any document added later is checked too). */
async function partyUses(sql: Sql, side: PartySide, ids: string[], journalId: string): Promise<Set<string>> {
  const used = new Set<string>();
  if (!ids.length) return used;
  const lines = await sql.query<{ party_id: unknown }>(
    "select distinct party_id from voucher_lines where party_id = any($1::text[]) and voucher_id <> $2",
    [ids, journalId || ""],
  );
  for (const l of lines) used.add(asStr(l.party_id));
  const names = side === "customer" ? ["customer_id", "party_id"] : ["supplier_id", "vendor_id", "party_id"];
  const cols = await sql.query<{ table_name: unknown; column_name: unknown }>(
    "select table_name, column_name from information_schema.columns where table_schema = current_schema() and column_name = any($1::text[]) and table_name not in ('voucher_lines', 'customers', 'suppliers', 'party_import_batches')",
    [names],
  );
  for (const c of cols) {
    const table = asStr(c.table_name), column = asStr(c.column_name);
    if (!/^[a-z0-9_]+$/.test(table) || !/^[a-z0-9_]+$/.test(column)) continue;
    const hit = await sql.query<{ id: unknown }>(`select distinct ${column}::text as id from ${table} where ${column}::text = any($1::text[])`, [ids]);
    for (const h of hit) used.add(asStr(h.id));
  }
  return used;
}

/**
 * Undo one import: reverse its opening balance journal (a reversing entry, history kept), delete the parties it added, and empty
 * the fields it filled where they still hold the imported value. Refused when any added party is already used, so nothing half-undoes.
 */
export const undoPartyImport = createServerFn({ method: "POST", name: "party-import.undoPartyImport" })
  .middleware([authMiddleware])
  .validator((d: { id?: string; hiSecPin?: string }) => ({ id: String(d?.id || ""), hiSecPin: String(d?.hiSecPin || "") }))
  .handler(async ({ data, context: ctx }) => {
    const sql = await appSql();
    await ensurePartyImportTables(sql);
    const batch = (await sql.query<BatchRow>("select *, opening_date::text as opening_day from party_import_batches where id = $1", [data.id]))[0];
    if (!batch) throw new Error("This import was not found. Nothing was changed.");
    const side = sideOf(batch.side);
    const staff = await requirePartyImportAdmin(sql, ctx.userId, side);
    await requireHiSec(sql, ctx.userId, data.hiSecPin);
    if (batch.undone_at) throw new Error("This import is already undone. Nothing was changed.");
    const t = SIDE[side];
    const created = jsonOf<string[]>(batch.created_ids, []).map(String);
    const filled = jsonOf<Filled[]>(batch.filled, []);
    const journalId = batch.journal_id == null ? "" : asStr(batch.journal_id);
    if (journalId && batch.opening_day) await assertOpenPeriod(sql, asStr(batch.opening_day).slice(0, 10));
    return withTx(sql, async () => {
      const used = await partyUses(sql, side, created, journalId);
      if (used.size) {
        const codes = await sql.query<{ code: unknown }>(`select ${t.code} as code from ${t.table} where id = any($1::text[]) order by ${t.code}`, [[...used]]);
        const list = codes.map((c) => asStr(c.code)).slice(0, 5).join(", ");
        throw new Error(`${used.size} added ${side === "customer" ? "customers are" : "suppliers are"} already used (${list}${used.size > 5 ? " and more" : ""}). Undo is not possible. Nothing was changed.`);
      }
      const reversed = journalId ? await reverseJournalBySource(sql, PARTY_IMPORT_SOURCE, data.id) : 0;
      let deleted = 0;
      if (created.length) {
        const gone = await sql.query<{ id: unknown }>(`delete from ${t.table} where id = any($1::text[]) returning id`, [created]);
        deleted = gone.length;
      }
      let emptied = 0;
      for (const f of filled) {
        for (const [column, value] of Object.entries(f.columns || {})) {
          if (!/^[a-z0-9_]+$/.test(column)) continue;
          const r = await sql.query<{ id: unknown }>(`update ${t.table} set ${column} = $3, updated_at = now() where id = $1 and ${column} = $2 returning id`, [f.id, value, f.before?.[column] ?? null]);
          emptied += r.length;
        }
        const keys = Object.entries(f.details || {});
        if (keys.length) {
          const saved = await sql.query<Record<string, unknown>>(`select party_details from ${t.table} where id = $1`, [f.id]);
          if (!saved[0]) continue;
          const details = readPartyDetails(saved[0].party_details) as Record<string, string>;
          let changed = false;
          for (const [k, v] of keys) if (details[k] === v) { details[k] = ""; changed = true; emptied++; }
          if (changed) await sql.query(`update ${t.table} set party_details = $1, updated_at = now() where id = $2`, [JSON.stringify(details), f.id]);
        }
      }
      await sql.query("update party_import_batches set undone_at = now(), undone_by = $1 where id = $2", [ctx.userId, data.id]);
      await writeAudit(sql, staff, {
        action: side === "customer" ? "UNDO_IMPORT_CUSTOMERS" : "UNDO_IMPORT_SUPPLIERS",
        entityType: t.entity,
        entityId: data.id,
        notes: `Party import undone${batch.file_name ? ` ${asStr(batch.file_name)}` : ""}: ${deleted} deleted, ${emptied} filled fields emptied${reversed ? ", opening balances journal reversed" : ""}`,
      });
      return { deleted, emptied, reversed };
    });
  });
