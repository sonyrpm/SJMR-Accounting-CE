import type { Sql } from "@/lib/db";
import { asNum, asStr, withTx } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { allocateLineVat, keepStoredVat } from "@/lib/vat-allocate";
import { money, moneyHalfUnit } from "@/lib/money";
import { ensureInclVatSchema, ensureTaxRates } from "@/lib/tax-schema";
import { inclRateOf, isInclLine, splitInclusive } from "@/lib/incl-vat-split";
import { computeDocumentTax } from "@/lib/tax/engine";
import { asTaxEngineMode, compareOutcomes, outcomeOfEngine, type TaxOutcome } from "@/lib/tax/shadow";
import type { TaxComponentTotal, TaxContext, TaxResult } from "@/lib/tax/types";
import { missingStateMessage, usesComponentTax, type GstStates } from "@/lib/gst-context";
import { activeRegime, generalTax, noTaxCompany } from "@/lib/tax/meta";
import { computeExtras, extrasFor, savedExtrasOf, splitGeneralInclusive, type ExtraResult } from "@/lib/general-extras";
import { taxCodeOf } from "@/lib/tax-code";

type LineTax = {
  taxRateId?: string | null; amount: number; vatAmount: number; taxName?: string; taxPercent?: number;
  /** Fix 487: sales lines only - the rate incl. VAT as typed (null = ordinary line) and the quantity / net unit price it splits into. */
  unitPriceIncl?: number | null; quantity?: number; unitPrice?: number;
};

/** The company's tax calculation mode. A missing column or an unknown value is "legacy". */
export async function readTaxEngineMode(sql: Sql) {
  const rows = await sql.query<{ tax_engine_mode: string | null }>("select tax_engine_mode from settings where id = 'company'").catch(() => []);
  return asTaxEngineMode(rows[0]?.tax_engine_mode);
}

/** Diagnostics only: a shadow difference goes to the Developer error history. Never throws, never leaves a transaction unusable. */
async function logTaxShadow(sql: Sql, role: "sale" | "purchase", mode: string, differences: string[]) {
  const text = differences.join("; ").slice(0, 600);
  console.warn(`tax engine (${mode}) differs from legacy on a ${role}:`, text);
  try {
    await withTx(sql, async () => {
      await sql.query(
        "insert into developer_errors (id, source, message, detail) values ($1, 'tax-shadow', $2, $3)",
        [nid(), `Tax engine (${mode}) differs from the legacy calculation on a ${role === "sale" ? "sale" : "purchase"} document.`, text],
      );
    });
  } catch {
    /* diagnostics are optional */
  }
}

type LineTaxOpts = {
  allowIncomplete?: boolean;
  engine?: (ctx: TaxContext) => TaxResult;
  gst?: GstStates & { date?: string };
  /** Fix 408: the saved document an edit is replacing; its stored VAT is kept when lines, discount and kind did not change. */
  saved?: SavedDoc;
  /** Fix 487: the discount as typed INCLUDING VAT (used only when every priced line is VAT-inclusive). */
  discountIncl?: unknown;
};

/** The documents an edit can keep its stored VAT on. Fixed table names only (never from input). */
const SAVED_TABLES = {
  invoices: { items: "invoice_items", fk: "invoice_id" },
  proformas: { items: "proforma_items", fk: "proforma_id" },
  quotations: { items: "quotation_items", fk: "quotation_id" },
  purchases: { items: "purchase_items", fk: "purchase_id" },
} as const;
export type SavedDoc = { table: keyof typeof SAVED_TABLES; id: string };

export async function applyLineTaxes<T extends LineTax>(
  sql: Sql,
  items: T[],
  header: { percent: number; taxRateId: string | null; taxName: string; kind: string },
  discount: number,
  role: "sale" | "purchase",
  opts?: LineTaxOpts,
) {
  // Fix 639: a General company with no tax (resolveDocumentVat gave the no-tax header): no line carries a rate or a tax.
  if (noTaxCompany() && header.kind === "EXEMPT" && header.taxRateId == null && Number(header.percent) === 0) {
    for (const item of items) {
      item.taxRateId = null;
      item.taxName = "";
      item.taxPercent = 0;
      item.vatAmount = 0;
    }
  }
  const out = await priceLines(sql, items, header, discount, role, opts);
  const incl = role === "sale" && !usesComponentTax() && items.some(isInclLine);
  // Fix 647: a General company's extra taxes (percentage, fixed per unit, compound) on top of each taxed line's own tax
  const gen = activeRegime() === "GEN" ? generalTax() : null;
  const side = role === "sale" ? "sales" : "purchases";
  // Fix 956: a saved General document whose lines, discount and kind did not change keeps its own tax and extra taxes, whatever the
  // tax setup says today (a levy added or removed later never reaches it through a save that changes something else)
  if (gen && opts?.saved?.id) {
    const kept = await keptGeneralTax(sql, opts.saved, items, header.kind, discount, opts.discountIncl);
    if (kept) {
      items.forEach((item, i) => { item.vatAmount = kept.lineVats[i]; if (isInclLine(item)) { item.amount = kept.amounts[i]; item.unitPrice = kept.unitPrices[i]; } });
      const sale = role === "sale";
      if (sale) await ensureInclVatSchema(sql);
      return Object.assign(out, {
        subtotal: kept.subtotal, vatAmount: kept.vatAmount, totalAmount: money(kept.subtotal - kept.discount + (header.kind === "REVERSE" ? 0 : kept.vatAmount)),
        inclusive: incl, inclSchema: sale, netDiscount: kept.discount, discountIncl: kept.discountIncl,
        genExtras: kept.extras as ExtraResult["taxes"] | undefined,
      });
    }
  }
  const genExtrasOn = Boolean(gen && gen.taxOn && extrasFor(gen.extras, side).length && header.kind === "STANDARD");
  // Fix 956: an extra tax may go on some rates only: each line's tax code is read from its rate
  const codes = genExtrasOn ? new Map((await sql.query<Record<string, unknown>>("select * from tax_rates")).map((row) => [asStr(row.id), taxCodeOf(row).code])) : null;
  const lineCode = (item: T) => codes?.get(String(item.taxRateId || "")) || "";
  if (genExtrasOn && gen && incl) {
    // Fix 956: the price agreed with the customer holds the extra taxes too; the net is found from it (general-extras.ts)
    await ensureInclVatSchema(sql);
    const split = splitGeneralInclusive(
      gen.extras,
      items.map((item) => ({ quantity: item.quantity, unitPrice: item.unitPrice, unitPriceIncl: item.unitPriceIncl, ratePct: Number(item.taxPercent || 0), code: lineCode(item) })),
      { discount, discountIncl: opts?.discountIncl },
    )!;
    items.forEach((item, i) => {
      item.amount = split.lines[i].amount;
      item.vatAmount = money(split.lines[i].vatAmount + (split.extra.perLine[i] || 0));
      if (isInclLine(item)) item.unitPrice = split.lines[i].unitPrice;
    });
    return Object.assign(out, {
      subtotal: split.subtotal,
      vatAmount: money(split.vatAmount + split.extra.total),
      totalAmount: money(split.totalAmount + split.extra.total),
      inclusive: true, inclSchema: true, netDiscount: split.discount, discountIncl: split.discountIncl as number | null,
      genExtras: split.extra.taxes as ExtraResult["taxes"] | undefined,
    });
  }
  if (genExtrasOn && gen) {
    if (opts?.saved?.id && role === "sale") await ensureInclVatSchema(sql);
    const extra = computeExtras(gen.extras, side, items.map((item) => ({ amount: item.amount, quantity: Number(item.quantity) || 0, tax: item.vatAmount, ratePct: Number(item.taxPercent || 0), code: lineCode(item) })), discount);
    items.forEach((item, i) => { item.vatAmount = money(item.vatAmount + (extra.perLine[i] || 0)); });
    // the document keeps no older stored figure: the extra taxes are always worked out again from the lines
    return Object.assign(out, {
      vatAmount: money(out.vatAmount + extra.total),
      totalAmount: money(out.totalAmount + extra.total),
      inclusive: false, inclSchema: Boolean(opts?.saved?.id && role === "sale"), netDiscount: money(discount), discountIncl: null as number | null,
      genExtras: extra.taxes as ExtraResult["taxes"] | undefined,
    });
  }
  const inclSchema = Boolean(incl || (opts?.saved?.id && role === "sale" && !usesComponentTax()));
  if (inclSchema) await ensureInclVatSchema(sql);
  if (!incl) {
    const plain = Object.assign(out, { inclusive: false, inclSchema, netDiscount: money(discount), discountIncl: null as number | null });
    if (!opts?.saved?.id || usesComponentTax()) return plain;
    return keepSavedVat(sql, opts.saved, items, discount, plain);
  }
  // Fix 487: VAT-inclusive lines keep the agreed gross (incl-vat-split.ts). The tax engine works from net amounts only, so these
  // documents always use this split (no engine / shadow figure); India GST (component tax) never comes here.
  const split = splitInclusive(
    items.map((item) => ({ quantity: item.quantity, unitPrice: item.unitPrice, rate: Number(item.taxPercent || 0) / 100, unitPriceIncl: item.unitPriceIncl })),
    { discount, discountIncl: opts?.discountIncl, kind: header.kind, role },
  );
  if (!split) throw new Error("VAT-inclusive lines could not be worked out");
  items.forEach((item, i) => {
    item.amount = split.lines[i].amount;
    item.vatAmount = split.lines[i].vatAmount;
    if (isInclLine(item)) item.unitPrice = split.lines[i].unitPrice;
  });
  const kind = header.kind === "REVERSE" ? "REVERSE" : split.vatAmount > moneyHalfUnit() ? "STANDARD" : header.kind;
  const priced = Object.assign(
    { ...out, subtotal: split.subtotal, vatAmount: split.vatAmount, totalAmount: split.totalAmount, kind, components: undefined as TaxComponentTotal[] | undefined },
    { inclusive: true, inclSchema, netDiscount: split.discount, discountIncl: split.discountIncl },
  );
  if (!opts?.saved?.id) return priced;
  return keepSavedVat(sql, opts.saved, items, split.discount, priced);
}

/**
 * Fix 956: the stored figures of a General document with extra taxes (now or when it was saved), or null when a line, its rate, the
 * discount or the kind changed. Documents that never had one are left to the usual rule (keepSavedVat).
 */
async function keptGeneralTax<T extends LineTax>(sql: Sql, saved: SavedDoc, items: T[], kind: string, discount: number, discountIncl: unknown) {
  const spec = SAVED_TABLES[saved.table];
  const head = (await sql.query<{ h: Record<string, unknown> }>(`select to_jsonb(d) as h from ${saved.table} d where id = $1`, [saved.id]))[0]?.h;
  if (!head) return null;
  const extras = savedExtrasOf(head.gen_extra_tax);
  if (!extras.length && !generalTax().extras.length) return null;
  const rows = (await sql.query<{ r: Record<string, unknown> }>(`select to_jsonb(x) as r from ${spec.items} x where ${spec.fk} = $1 order by sort_order, id`, [saved.id])).map((x) => x.r);
  const near = (a: unknown, b: unknown) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 0.00005;
  const oldIncl = inclRateOf(head.discount_incl);
  const nowIncl = items.some(isInclLine);
  if (rows.length !== items.length || (asStr(head.vat_kind) || "STANDARD") !== kind) return null;
  if (nowIncl && oldIncl !== null ? !near(oldIncl, discountIncl) : !near(head.discount, discount)) return null;
  const same = rows.every((r, i) => {
    const item = items[i];
    const was = inclRateOf(r.unit_price_incl);
    const now = inclRateOf(item.unitPriceIncl);
    return (was === null) === (now === null) && (was === null ? near(money(r.amount), money(item.amount)) : near(was, now))
      && near(r.quantity, item.quantity) && near(r.tax_rate_value ?? head.vat_rate_pct, item.taxPercent)
      // two rates may have the same percent and different extra taxes
      && asStr(r.tax_rate_id || head.tax_rate_id) === asStr(item.taxRateId);
  });
  if (!same) return null;
  return {
    lineVats: rows.map((r) => money(asNum(r.vat_amount))), amounts: rows.map((r) => money(asNum(r.amount))), unitPrices: rows.map((r) => asNum(r.unit_price)),
    subtotal: money(asNum(head.subtotal)), discount: money(asNum(head.discount)), discountIncl: nowIncl ? oldIncl : null, vatAmount: money(asNum(head.vat_amount)),
    extras: extras.map((x, index) => ({ ...x, index })),
  };
}

/**
 * Fix 408: never re-total a saved document. An edit that leaves every line amount and rate, the discount and the VAT kind as
 * stored keeps the stored VAT (header and lines), even when today's rule (UAE per-line VAT) would round it a fils differently.
 * Any read problem keeps the newly worked out figures (runs before the save transaction, so nothing is left unusable).
 */
async function keepSavedVat<T extends LineTax, R extends { subtotal: number; vatAmount: number; totalAmount: number; kind: string; discountIncl: number | null }>(
  sql: Sql,
  saved: SavedDoc,
  items: T[],
  discount: number,
  out: R,
): Promise<R> {
  const spec = SAVED_TABLES[saved.table];
  if (!spec) return out;
  try {
    const head = (await sql.query<Record<string, unknown>>(`select vat_amount, discount, vat_kind, vat_rate_pct, to_jsonb(h)->'discount_incl' as discount_incl from ${saved.table} h where id = $1`, [saved.id]))[0];
    if (!head || head.vat_amount == null) return out;
    const rows = await sql.query<Record<string, unknown>>(
      `select amount, vat_amount, tax_rate_value, to_jsonb(x)->'unit_price_incl' as unit_price_incl from ${spec.items} x where ${spec.fk} = $1 order by sort_order, id`,
      [saved.id],
    );
    if (inclRateOf(head.discount_incl) !== out.discountIncl ||
        rows.some((row, index) => inclRateOf(row.unit_price_incl) !== inclRateOf(items[index]?.unitPriceIncl))) return out;
    const kept = keepStoredVat(
      {
        discount: asNum(head.discount),
        kind: asStr(head.vat_kind) || "STANDARD",
        vatAmount: asNum(head.vat_amount),
        ratePct: head.vat_rate_pct == null || head.vat_rate_pct === "" ? null : asNum(head.vat_rate_pct),
        lines: rows.map((row) => ({
          amount: asNum(row.amount),
          vatAmount: asNum(row.vat_amount),
          ratePct: row.tax_rate_value == null || row.tax_rate_value === "" ? null : asNum(row.tax_rate_value),
        })),
      },
      { discount, kind: out.kind, lines: items.map((item) => ({ amount: item.amount, ratePct: Number(item.taxPercent || 0) })) },
    );
    if (!kept || money(kept.vatAmount) === money(out.vatAmount)) return out;
    const after = money(out.subtotal - money(discount));
    const vatInTotal = Math.abs(money(out.totalAmount) - money(after + out.vatAmount)) < 0.001;
    items.forEach((item, i) => { item.vatAmount = kept.lineVats[i] || 0; });
    return { ...out, vatAmount: kept.vatAmount, totalAmount: vatInTotal ? money(after + kept.vatAmount) : out.totalAmount };
  } catch {
    return out;
  }
}

async function priceLines<T extends LineTax>(
  sql: Sql,
  items: T[],
  header: { percent: number; taxRateId: string | null; taxName: string; kind: string },
  discount: number,
  role: "sale" | "purchase",
  opts?: LineTaxOpts,
) {
  await ensureTaxRates(sql);
  const catalog = await sql.query<{ id: string; name: string; rate: number; is_active: boolean | null }>(
    "select id, name, rate, is_active from tax_rates",
  ).catch(() => []);
  const byId = new Map(catalog.map((row) => [asStr(row.id), row]));
  for (const item of items) {
    const requested = String(item.taxRateId || "");
    if (!requested || requested === header.taxRateId) {
      item.taxRateId = header.taxRateId;
      item.taxName = header.taxName;
      item.taxPercent = header.percent;
    } else {
      const row = byId.get(requested);
      if (!row || row.is_active === false) throw new Error("Tax rate is not available");
      item.taxRateId = asStr(row.id);
      item.taxName = asStr(row.name);
      item.taxPercent = asNum(row.rate);
    }
  }
  const allocated = allocateLineVat({
    lines: items.map((item) => ({ amount: item.amount, rate: Number(item.taxPercent || 0) / 100 })),
    discount,
    kind: header.kind,
    role,
  });
  if (usesComponentTax()) {
    // India GST: the engine decides, line by line and component by component; there is no legacy calculation to compare.
    const states = opts?.gst ?? { originPlace: "", placeOfSupply: "" };
    const taxedKind = header.kind === "STANDARD" || (header.kind === "REVERSE" && role === "purchase");
    if (taxedKind && items.some((item) => Number(item.taxPercent || 0) > 0)) {
      const why = missingStateMessage(role, states);
      if (why) {
        if (!opts?.allowIncomplete) throw new Error(why);
        items.forEach((item, i) => { item.vatAmount = allocated.lines[i].vatAmount || 0; });
        return { subtotal: allocated.subtotal, vatAmount: allocated.vatAmount, totalAmount: allocated.totalAmount,
          kind: header.kind, taxRateId: header.taxRateId, percent: header.percent,
          components: undefined as TaxComponentTotal[] | undefined, pending: why };
      }
    }
    const runGst = opts?.engine ?? computeDocumentTax;
    const result = runGst({
      regime: "",
      docType: role === "sale" ? "invoice" : "purchase",
      role,
      date: opts?.gst?.date || "",
      kind: header.kind,
      discount,
      lines: items.map((item) => ({ amount: item.amount, ratePct: Number(item.taxPercent || 0), taxRateId: item.taxRateId })),
      placeOfSupply: states.placeOfSupply,
      originPlace: states.originPlace,
    });
    for (let index = 0; index < items.length; index += 1) {
      items[index].vatAmount = result.lines[index].taxes.reduce((sum, tax) => sum + tax.amount, 0);
    }
    return {
      subtotal: result.subtotal,
      vatAmount: result.taxTotal,
      totalAmount: result.total,
      kind: result.kind,
      taxRateId: header.taxRateId,
      percent: header.percent,
      components: result.components as TaxComponentTotal[] | undefined,
    };
  }
  const legacyKind = header.kind === "REVERSE" ? "REVERSE" : allocated.vatAmount > moneyHalfUnit() ? "STANDARD" : header.kind;
  const legacy = {
    subtotal: allocated.subtotal,
    vatAmount: allocated.vatAmount,
    totalAmount: allocated.totalAmount,
    kind: legacyKind,
    taxRateId: header.taxRateId,
    percent: header.percent,
    components: undefined as TaxComponentTotal[] | undefined,
  };
  const setLineVats = (values: number[]) => {
    for (let index = 0; index < items.length; index += 1) items[index].vatAmount = values[index] || 0;
  };
  const legacyLineVats = allocated.lines.map((line) => line.vatAmount || 0);

  const mode = await readTaxEngineMode(sql);
  if (mode === "legacy") {
    setLineVats(legacyLineVats);
    return legacy;
  }

  // shadow / engine: run the engine on the same inputs
  const run = opts?.engine ?? computeDocumentTax;
  let engine: TaxOutcome | null = null;
  let failure = "";
  try {
    engine = outcomeOfEngine(run({
      regime: "",
      docType: role === "sale" ? "invoice" : "purchase",
      role,
      date: "",
      kind: header.kind,
      discount,
      lines: items.map((item) => ({ amount: item.amount, ratePct: Number(item.taxPercent || 0), taxRateId: item.taxRateId })),
    }));
  } catch (err) {
    failure = `the engine could not compute this document: ${err instanceof Error ? err.message : String(err)}`;
  }
  const legacyOutcome: TaxOutcome = {
    subtotal: legacy.subtotal, vatAmount: legacy.vatAmount, totalAmount: legacy.totalAmount, kind: legacy.kind, lineVats: legacyLineVats,
  };
  const differences = engine ? compareOutcomes(legacyOutcome, engine) : [failure];
  if (differences.length) await logTaxShadow(sql, role, mode, differences);
  if (mode === "engine" && engine) {
    setLineVats(engine.lineVats);
    return { ...legacy, subtotal: engine.subtotal, vatAmount: engine.vatAmount, totalAmount: engine.totalAmount, kind: engine.kind };
  }
  setLineVats(legacyLineVats);
  return legacy;
}


/** Fix 487: keep the rate incl. VAT a sales line was typed with. Only for inclusive lines (an ordinary line keeps null). */
export async function stampInclRate(sql: Sql, table: "invoice_items" | "proforma_items" | "quotation_items", lineId: string, value: number | null | undefined, schema = false) {
  const rate = inclRateOf(value);
  if (!schema && rate === null) return;
  await sql.query(`update ${table} set unit_price_incl = $1 where id = $2`, [rate, lineId]);
}

/**
 * Fix 943: only the line breaks of an Extra text were changed (a first Enter prints it under the item). The books stay as they are, so
 * the save takes the short way; the text itself is still written.
 */
export async function saveExtraBreaks(
  sql: Sql,
  table: "invoice_items" | "purchase_items",
  oldLines: Array<Record<string, unknown>>,
  items: Array<{ extraDesc?: string | null }>,
) {
  for (const [index, row] of oldLines.entries()) {
    const next = items[index]?.extraDesc || null;
    if (String(row.extra_desc ?? "") === String(next ?? "")) continue;
    await sql.query(`update ${table} set extra_desc = $1 where id = $2`, [next, row.id]);
  }
}

/**
 * Fix 782: an older saved line (imported or made by an earlier build) can hold a unit price such as 23.8095 whose quantity x price
 * rounds to 238.10 while its saved net amount is 238.09. The e-invoice check and the Auditor then name the line. When a save changes
 * nothing in the books, only that stored unit price is replaced by the one the screen sent, and only when the new price gives the saved
 * net amount and the old price does not. Amounts, VAT, journals and balances are never touched.
 */
export async function repairStoredLinePrices(
  sql: Sql,
  table: "invoice_items" | "proforma_items" | "quotation_items",
  oldLines: Array<Record<string, unknown>>,
  items: Array<{ quantity?: unknown; unitPrice?: unknown }>,
): Promise<number> {
  let fixed = 0;
  for (const [index, row] of oldLines.entries()) {
    const next = items[index];
    if (!next) continue;
    const qty = Number(row.quantity);
    const net = Number(row.amount);
    const oldPrice = Number(row.unit_price);
    const newPrice = Number(next.unitPrice);
    if (![qty, net, oldPrice, newPrice].every(Number.isFinite) || qty <= 0 || newPrice <= 0) continue;
    if (oldPrice === newPrice) continue;
    if (money(qty * oldPrice) === money(net)) continue;
    if (money(qty * newPrice) !== money(net)) continue;
    await sql.query(`update ${table} set unit_price = $1 where id = $2`, [newPrice, row.id]);
    fixed += 1;
  }
  return fixed;
}

/**
 * Fix 487: keep the discount typed incl. VAT (null = an ordinary discount). `schema` is applyLineTaxes' inclSchema: the column is
 * known to exist, so an edit can clear an older value; without it nothing is written (the document never had one).
 */
export async function stampDiscountIncl(sql: Sql, table: "invoices" | "proformas" | "quotations", id: string, value: number | null | undefined, schema: boolean) {
  if (!schema && (value === null || value === undefined)) return;
  await sql.query(`update ${table} set discount_incl = $1 where id = $2`, [value ?? null, id]);
}

/** Fix 647: the extra taxes a priced document came to (General company), or none. */
export function genExtrasOf(priced: unknown): ExtraResult["taxes"] {
  const list = (priced as { genExtras?: ExtraResult["taxes"] } | null)?.genExtras;
  return Array.isArray(list) ? list.filter((x) => money(x.amount) > 0) : [];
}

/**
 * Fix 647: keeps a General company document's extra taxes (name, accounts, base, amount) on the document itself, so a conversion, a
 * reprint and the tax report use the figures it was saved with. Other companies: nothing is written.
 */
export async function stampGenExtras(
  sql: Sql,
  table: "invoices" | "purchases" | "proformas" | "quotations",
  id: string,
  extras: Array<{ name: string; output: string; input: string; base: number; amount: number; kind?: string; lines?: number[] }> | null | undefined,
): Promise<void> {
  if (activeRegime() !== "GEN") return;
  await sql.query(`alter table ${table} add column if not exists gen_extra_tax text`).catch(() => undefined);
  const list = (extras || []).filter((x) => money(x.amount) > 0).map((x) => ({ name: x.name, output: x.output, input: x.input, base: x.base, amount: money(x.amount), ...(x.kind === "fixed" ? { kind: "fixed" } : {}), ...(x.lines ? { lines: x.lines } : {}) }));
  await sql.query(`update ${table} set gen_extra_tax = $1 where id = $2`, [list.length ? JSON.stringify(list) : null, id]);
}
