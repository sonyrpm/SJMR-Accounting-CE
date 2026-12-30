/**
 * Tax engine S2 — per-document tax detail rows (table document_tax).
 * Rows are recomputed from what is STORED on the saved document (lines, discount, kind, rate), so every
 * save path can call one function after it has saved. Nothing reads these rows yet (reports and journals
 * still use the document totals).
 * Fix 67: ALL tax SQL (schema check, reads, delete, insert) runs inside its own savepoint. A tax error rolls back
 * only the tax rows; the saved document stays valid. After a failure the books connection is checked: if the
 * surrounding transaction cannot be used any more, the error is thrown so the save fails visibly instead of
 * reporting success for a document that was rolled back. This helper never creates a table during a save;
 * the table comes from migration 0063 / ensureFeatureTables.
 * Header rows have line_id null; line rows carry the line id. Sum either level, never both.
 */
import type { Sql } from "@/lib/db";
import { withTx } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { money, num } from "@/lib/money";
import { documentRatePercent } from "@/lib/tax-options";
import { reconcileSavedLineVat } from "@/lib/vat-allocate";
import { computeDocumentTax } from "./engine.ts";
import { packMeta, resolveRegime } from "./meta.ts";
import type { TaxResult } from "./types.ts";
import { invoiceForcesInter, purchaseStates, saleStates, usesComponentTax } from "@/lib/gst-context";
import { assertDocumentComplete } from "./gst-integrity-db.ts";

export type DocumentTaxType = "invoice" | "purchase";
export type NoteTaxType = "credit_note" | "debit_note";

const SOURCES = {
  invoice: { head: "invoices", items: "invoice_items", fk: "invoice_id", date: "invoice_date", role: "sale" as const },
  purchase: { head: "purchases", items: "purchase_items", fk: "purchase_id", date: "purchase_date", role: "purchase" as const },
};

async function tableReady(sql: Sql): Promise<boolean> {
  const found = await sql.query<{ t: string | null }>("select to_regclass('public.document_tax')::text as t");
  return Boolean(found[0]?.t);
}

function isoDate(v: unknown): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v ?? "").slice(0, 10);
}

/** The rows for one computed document. Pure; used by the writer and by the tests. */
export function taxRows(docType: DocumentTaxType, docId: string, lineIds: string[], result: TaxResult) {
  const rows: {
    lineId: string | null; component: string; direction: string; rate: number | null;
    taxable: number; amount: number;
  }[] = [];
  const rates = result.lines.map((l) => l.taxes[0]?.ratePct ?? 0);
  const uniform = rates.length > 0 && rates.every((r) => Math.abs(r - rates[0]) < 0.0000001);
  for (const c of result.components) {
    rows.push({
      lineId: null, component: c.component, direction: c.direction,
      rate: uniform ? rates[0] : null, taxable: result.taxable, amount: c.amount,
    });
  }
  result.lines.forEach((line, index) => {
    for (const t of line.taxes) {
      for (const c of result.components.filter((x) => x.component === t.component)) {
        rows.push({
          lineId: lineIds[index] ?? null, component: t.component, direction: c.direction,
          rate: t.ratePct, taxable: line.taxable, amount: t.amount,
        });
      }
    }
  });
  return rows.map((r) => ({ id: nid(), docType, docId, ...r, kind: result.kind, packVersion: result.packVersion }));
}

type TaxOp = "refresh" | "delete" | "import";

/** Diagnostics only: the message of the failure, no document data. Never throws. */
async function noteTaxFailure(sql: Sql, op: TaxOp, docType: DocumentTaxType, err: unknown) {
  const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
  console.warn(`document_tax ${op} skipped (${docType}):`, message);
  try {
    await withTx(sql, async () => {
      await sql.query(
        "insert into developer_errors (id, source, message, detail) values ($1, 'tax-rows', $2, $3)",
        [nid(), `Tax detail rows were skipped (${op} ${docType}). The document itself was saved.`, message],
      );
    });
  } catch {
    /* diagnostics are optional */
  }
}

/**
 * Run the tax-row work inside its own savepoint (or its own transaction when there is none).
 * UAE (informational rows): a failure rolls back only this work, is recorded, and the save goes on; if the books connection
 * is no longer usable afterwards, throw.
 * India (GST reports, e-invoice and print read these rows): the rows are REQUIRED. Any failure rolls the savepoint back and is
 * thrown, so the surrounding transaction rolls back the whole document operation and the user never sees "saved".
 */
async function guarded(sql: Sql, op: TaxOp, docType: DocumentTaxType, work: () => Promise<void>) {
  if (usesComponentTax()) {
    try {
      await withTx(sql, work);
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      // eslint-disable-next-line preserve-caught-error -- no cause: isUniqueViolation() reads err.cause, so save-path retry loops would mistake this for a number clash
      throw new Error(why.startsWith("GST output blocked") || why.startsWith("The GST") ? why : `The GST tax details could not be saved (${op} ${docType}): ${why} Nothing was saved.`);
    }
    return;
  }
  let failure: unknown = null;
  try {
    await withTx(sql, work);
  } catch (err) {
    failure = err;
  }
  if (failure) await noteTaxFailure(sql, op, docType, failure);
  try {
    await sql.query("select 1");
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    // eslint-disable-next-line preserve-caught-error -- no cause: isUniqueViolation() reads err.cause, so save-path retry loops would mistake this for a number clash
    throw new Error(`The save was stopped: the tax detail step left the books transaction unusable. Nothing was saved. ${why}`);
  }
}

const TABLE_MISSING = "The GST tax detail table is missing in these books, so GST documents cannot be saved. Nothing was saved.";

export async function deleteDocumentTax(sql: Sql, docType: DocumentTaxType, docId: string) {
  await guarded(sql, "delete", docType, async () => {
    if (!(await tableReady(sql))) {
      if (usesComponentTax()) throw new Error(TABLE_MISSING);
      return;
    }
    await sql.query("delete from document_tax where doc_type = $1 and doc_id = $2", [docType, docId]);
  });
}

/**
 * Fix 408: the rows follow the VAT the document was saved with. A saved document is never re-totalled, so when today's rule
 * (UAE per-line VAT) gives a fils or so different from the stored header, the stored header and its line split are written.
 */
function keepSavedHeader(result: TaxResult, storedVat: unknown, items: Record<string, unknown>[], discount: number, fallbackPct: number | null): TaxResult {
  if (storedVat == null || storedVat === "" || !Number.isFinite(Number(storedVat))) return result;
  const header = money(num(storedVat));
  const gapFils = Math.round(Math.abs(header - money(result.taxTotal)) * 100);
  // only a rounding-rule difference (at most a fils a line); anything larger is left for the tax check to report
  if (gapFils === 0 || gapFils > Math.max(1, items.length) || result.lines.some((line) => line.taxes.length !== 1)) return result;
  const lineVats = reconcileSavedLineVat({
    lines: items.map((it) => ({
      amount: num(it.amount),
      vatAmount: num(it.stored_vat),
      rate: it.tax_rate_value == null ? (fallbackPct == null ? null : fallbackPct / 100) : num(it.tax_rate_value) / 100,
    })),
    discount,
    headerVat: header,
  });
  if (Math.abs(money(lineVats.reduce((sum, value) => sum + value, 0)) - header) > 0.001) return result;
  return {
    ...result,
    taxTotal: header,
    components: result.components.map((c) => ({ ...c, amount: header })),
    lines: result.lines.map((line, i) => ({ ...line, taxes: line.taxes.map((t) => ({ ...t, amount: lineVats[i] || 0 })) })),
  };
}

/**
 * Recompute and replace the tax rows of one saved invoice or purchase.
 * Call after the document, its lines and its tax stamps are saved. The rows are informational:
 * a tax problem is recorded and skipped, never allowed to damage the document save.
 */
export async function refreshDocumentTax(sql: Sql, docType: DocumentTaxType, docId: string, regime = "") {
  const src = SOURCES[docType];
  await guarded(sql, "refresh", docType, async () => {
    if (!(await tableReady(sql))) {
      if (usesComponentTax()) throw new Error(TABLE_MISSING);
      return;
    }
    const head = await sql.query<Record<string, unknown>>(
      `select ${src.date} as doc_date, discount, vat_kind, vat_rate_pct, to_jsonb(h) ->> 'vat_amount' as stored_vat from ${src.head} h where id = $1`,
      [docId],
    );
    if (!head[0]) {
      await sql.query("delete from document_tax where doc_type = $1 and doc_id = $2", [docType, docId]);
      return;
    }
    const items = await sql.query<Record<string, unknown>>(
      `select id, amount, tax_rate_value, to_jsonb(it) ->> 'vat_amount' as stored_vat from ${src.items} it where ${src.fk} = $1 order by sort_order, id`,
      [docId],
    );
    const kind = String(head[0].vat_kind || "STANDARD").toUpperCase();
    const fallback = documentRatePercent(kind === "REVERSE" ? "STANDARD" : kind, head[0].vat_rate_pct == null ? null : num(head[0].vat_rate_pct));
    let result: TaxResult | null;
    // A pack whose tax has components (India) also needs the two states of the document.
    let states = { originPlace: "", placeOfSupply: "" };
    if (usesComponentTax(regime)) {
      const ref = await sql.query<Record<string, unknown>>(
        docType === "invoice" ? "select place_of_supply_id as ref from invoices where id = $1" : "select supplier_id as ref from purchases where id = $1",
        [docId],
      ).catch(() => []);
      const refId = ref[0]?.ref ? String(ref[0].ref) : "";
      states = docType === "invoice" ? await saleStates(sql, refId, await invoiceForcesInter(sql, docId)) : await purchaseStates(sql, refId);
    }
    try {
      result = computeDocumentTax({
        placeOfSupply: states.placeOfSupply,
        originPlace: states.originPlace,
        regime: resolveRegime(regime),
        docType,
        role: src.role,
        date: isoDate(head[0].doc_date),
        kind,
        discount: num(head[0].discount),
        lines: items.map((it) => ({ amount: num(it.amount), ratePct: it.tax_rate_value == null ? fallback : num(it.tax_rate_value) })),
      });
    } catch (err) {
      // UAE: old data the allocator cannot split leaves no rows (the tax check tool reports it). India: the rows are required.
      // eslint-disable-next-line preserve-caught-error -- no cause: isUniqueViolation() reads err.cause, so save-path retry loops would mistake this for a number clash
      if (usesComponentTax()) throw new Error(`The GST of this document could not be worked out (${err instanceof Error ? err.message : String(err)}). Nothing was saved.`);
      result = null;
    }
    if (result && !usesComponentTax(regime)) result = keepSavedHeader(result, head[0].stored_vat, items, num(head[0].discount), fallback);
    const rows = result ? taxRows(docType, docId, items.map((it) => String(it.id)), result) : [];
    // India: a bill whose input credit was blocked keeps its tax rows, marked as not recoverable (the returns read this flag).
    // Fix 640: a General company's blocked bill (input tax not recoverable) too.
    const blocked = docType === "purchase" && (usesComponentTax() || resolveRegime("") === "GEN")
      ? ((await sql.query<{ itc_blocked: boolean | null }>("select itc_blocked from purchases where id = $1", [docId]))[0]?.itc_blocked === true)
      : false;
    await sql.query("delete from document_tax where doc_type = $1 and doc_id = $2", [docType, docId]);
    for (const r of rows) {
      await sql.query(
        `insert into document_tax (id, doc_type, doc_id, line_id, component, direction, rate, taxable, amount, kind, recoverable, pack_version)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$12,$11)`,
        [r.id, r.docType, r.docId, r.lineId, r.component, r.direction, r.rate, r.taxable, r.amount, r.kind, r.packVersion, !blocked],
      );
    }
    // India: read the stored rows back and reconcile them with what was saved and posted, before anything commits.
    if (usesComponentTax()) await assertDocumentComplete(sql, docType, docId);
  });
}

/**
 * India credit / debit note: store the components the note was POSTED with (the same list the journal used), as header rows,
 * one per component and rate group (Fix 89: rate = the component's own rate, taxable = that group's net; an older note has no rate),
 * so returns and e-invoice never derive a historical note from a linked document that may have changed since.
 * UAE: nothing is written. A write or reconciliation failure is thrown and rolls the whole note back.
 */
export async function saveNoteTax(
  sql: Sql,
  docType: NoteTaxType,
  docId: string,
  parts: { component: string; direction: string; amount: number; rate?: number | null; taxable?: number }[] | undefined,
  net: number,
  regime = "",
  recoverable = true,
) {
  if (!usesComponentTax()) return;
  try {
    await withTx(sql, async () => {
      if (!(await tableReady(sql))) throw new Error(TABLE_MISSING);
      await sql.query("delete from document_tax where doc_type = $1 and doc_id = $2", [docType, docId]);
      const version = packMeta(resolveRegime(regime)).version;
      for (const p of parts || []) {
        await sql.query(
          `insert into document_tax (id, doc_type, doc_id, line_id, component, direction, rate, taxable, amount, kind, recoverable, pack_version)
           values ($1,$2,$3,null,$4,$5,$6,$7,$8,'STANDARD',$10,$9)`,
          [nid(), docType, docId, p.component, p.direction, p.rate ?? null, p.taxable ?? net, p.amount, version, recoverable],
        );
      }
      await assertDocumentComplete(sql, docType, docId);
    });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    // eslint-disable-next-line preserve-caught-error -- no cause: isUniqueViolation() reads err.cause, so save-path retry loops would mistake this for a number clash
    throw new Error(why.startsWith("GST output blocked") || why.startsWith("The GST") ? why : `The GST tax details of this note could not be saved: ${why} Nothing was saved.`);
  }
}

export async function deleteNoteTax(sql: Sql, docType: NoteTaxType, docId: string) {
  if (!usesComponentTax()) return;
  try {
    await withTx(sql, async () => {
      if (!(await tableReady(sql))) throw new Error(TABLE_MISSING);
      await sql.query("delete from document_tax where doc_type = $1 and doc_id = $2", [docType, docId]);
    });
  } catch (err) {
    // eslint-disable-next-line preserve-caught-error -- no cause: isUniqueViolation() reads err.cause, so save-path retry loops would mistake this for a number clash
    throw new Error(`The GST tax details of this note could not be removed: ${err instanceof Error ? err.message : String(err)} Nothing was changed.`);
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Tax rows for a document that was IMPORTED (CWV, Tally). The source's own VAT is the authority, so the rows
 * copy the stored header and line VAT; nothing is recomputed (an imported 0.01 stays 0.01). The rate is only
 * the ratio of the stored figures. Same protection as refreshDocumentTax: a problem is recorded, never allowed
 * to damage the import.
 */
export async function recordImportedDocumentTax(sql: Sql, docType: DocumentTaxType, docId: string, regime = "") {
  const src = SOURCES[docType];
  await guarded(sql, "import", docType, async () => {
    if (!(await tableReady(sql))) return;
    const head = await sql.query<Record<string, unknown>>(
      `select subtotal, discount, vat_amount, vat_kind from ${src.head} where id = $1`,
      [docId],
    );
    if (!head[0]) return;
    const items = await sql.query<Record<string, unknown>>(
      `select id, amount, vat_amount from ${src.items} where ${src.fk} = $1 order by sort_order, id`,
      [docId],
    );
    const direction = src.role === "sale" ? "OUTPUT" : "INPUT";
    const pack = resolveRegime(regime);
    const packVersion = packMeta(pack).version;
    const kind = String(head[0].vat_kind || "STANDARD").toUpperCase();
    const lineRates = items.map((it) => (num(it.amount) > 0.005 ? round2((num(it.vat_amount) / num(it.amount)) * 100) : 0));
    const uniform = lineRates.length > 0 && lineRates.every((r) => Math.abs(r - lineRates[0]) < 0.11);
    const taxable = round2(num(head[0].subtotal) - num(head[0].discount));
    const rows = [
      { lineId: null as string | null, rate: uniform ? lineRates[0] : null, taxable, amount: num(head[0].vat_amount) },
      ...items.map((it, i) => ({ lineId: String(it.id) as string | null, rate: lineRates[i], taxable: num(it.amount), amount: num(it.vat_amount) })),
    ];
    await sql.query("delete from document_tax where doc_type = $1 and doc_id = $2", [docType, docId]);
    for (const r of rows) {
      await sql.query(
        `insert into document_tax (id, doc_type, doc_id, line_id, component, direction, rate, taxable, amount, kind, recoverable, rule_id, pack_version)
         values ($1,$2,$3,$4,'VAT',$5,$6,$7,$8,$9,true,'import',$10)`,
        [nid(), docType, docId, r.lineId, direction, r.rate, r.taxable, r.amount, kind, packVersion],
      );
    }
  });
}
