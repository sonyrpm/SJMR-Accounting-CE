/**
 * Fix 318: stock lines made by the vyb (CWV) import before this fix carry the source "vyb migration" and no link to their
 * invoice or bill. Saving or deleting such a document in SJMR removed only its own "Tax invoice" / "Purchase" stock lines,
 * so the imported line stayed behind and the stock moved twice (seen: ANTISCALANT P777, invoice 2026/49, 10 cans).
 *
 * repairImportedStockLinks (run when the books are prepared, does nothing once no such line is left):
 * - an imported line whose document still has no stock line of its own is linked to the document;
 * - an imported line whose document has its own stock lines and a later accounting-save audit is undone, so the stock
 *   counts the document once. No journal is posted: the document's journal was already replaced when it was saved.
 * Lines that match no single document, and bill lines whose stock was already used, are left as they are and counted.
 */
import type { Sql } from "@/lib/db";
import { withTx } from "@/lib/app-db";
import { reverseStockRef } from "@/lib/stock";

export const IMPORT_SOURCE = "vyb migration";

type Kind = { move: "OUT" | "IN"; table: "invoices" | "purchases"; numberCol: "invoice_no" | "purchase_no"; type: "Tax invoice" | "Purchase" };
const KINDS: Kind[] = [
  { move: "OUT", table: "invoices", numberCol: "invoice_no", type: "Tax invoice" },
  { move: "IN", table: "purchases", numberCol: "purchase_no", type: "Purchase" },
];

export type ImportedStockRepair = { linked: number; undone: number; left: number; notes: string[] };

/** What to do with one imported line: link it, undo it (document saved again) or leave it (no single document). */
export function importedLineAction(docIds: string[], docHasOwnLines: boolean): "link" | "undo" | "leave" {
  if (docIds.length !== 1) return "leave";
  return docHasOwnLines ? "undo" : "link";
}

export async function repairImportedStockLinks(sql: Sql): Promise<ImportedStockRepair> {
  return withTx(sql, () => repairImportedStockLinksInTransaction(sql));
}

async function repairImportedStockLinksInTransaction(sql: Sql): Promise<ImportedStockRepair> {
  const out: ImportedStockRepair = { linked: 0, undone: 0, left: 0, notes: [] };
  const exists = await sql.query<{ t: string | null }>("select to_regclass('stock_movements')::text as t");
  if (!exists[0]?.t) return out;
  for (const kind of KINDS) {
    const moves = await sql.query<{ id: string; reference: string; item_id: string; quantity: number }>(
      `select id, coalesce(reference, '') as reference, item_id, quantity from stock_movements
       where type = $1 and source_type = $2 and coalesce(source_id, '') = ''
       order by move_date, id`,
      [kind.move, IMPORT_SOURCE],
    );
    if (!moves.length) continue;
    // Fix 323: which documents had stock lines of their own BEFORE this repair changed anything. Read once, so a line this
    // repair links (the first line of a multi-line document) never makes the document's next imported line look left over.
    const before = await sql.query<{ sid: string; resaved: boolean }>(
      `select own.source_id as sid, exists (
         select 1 from audit_logs a where a.entity_id = own.source_id and a.action = $2
         and a.amount is not null and a.created_at >= own.last_at
       ) as resaved from (
         select source_id, max(created_at) as last_at from stock_movements
         where source_type = $1 and coalesce(source_id, '') <> '' group by source_id
       ) own`,
      [kind.type, kind.move === "OUT" ? "UPDATE_INVOICE" : "UPDATE_PURCHASE"],
    );
    const savedAgain = new Set(before.map((r) => String(r.sid)));
    const provedSave = new Set(before.filter((r) => r.resaved === true).map((r) => String(r.sid)));
    for (const move of moves) {
      const docs = await sql.query<{ id: string }>(`select id from ${kind.table} where ${kind.numberCol} = $1`, [move.reference]);
      const ids = docs.map((d) => String(d.id));
      const own = ids.length === 1 && savedAgain.has(ids[0]);
      // An older interrupted repair can already have linked one line. A later accounting save must be proved before undoing stock.
      if (own && !provedSave.has(ids[0])) {
        out.left += 1;
        out.notes.push(`${kind.type} ${move.reference}: left for review (linked lines exist, but no later accounting-save audit proves a duplicate).`);
        continue;
      }
      const action = importedLineAction(ids, own);
      if (action === "leave") {
        out.left += 1;
        continue;
      }
      if (action === "link") {
        await withTx(sql, async () => {
          await sql.query("update stock_movements set source_type = $1, source_id = $2 where id = $3", [kind.type, ids[0], move.id]);
          await sql.query(
            "update stock_alloc set source_type = $1, source_id = $2 where issue_move_id = $3 and coalesce(source_id, '') = ''",
            [kind.type, ids[0], move.id],
          );
          if (kind.move === "IN") {
            await sql.query(
              `update stock_layers set source_type = $1, source_id = $2
               where source_ref = $3 and item_id = $4 and source_type = $5 and coalesce(source_id, '') = ''`,
              [kind.type, ids[0], move.reference, move.item_id, IMPORT_SOURCE],
            );
          }
        });
        out.linked += 1;
        continue;
      }
      // The document was saved again in SJMR: this imported line is left over. Undo it through the normal reversal,
      // under an id of its own so nothing of the document's current stock lines is touched.
      const orphan = `cwv-left:${move.id}`;
      try {
        await withTx(sql, async () => {
          await sql.query("update stock_movements set source_type = $1, source_id = $2 where id = $3", [kind.type, orphan, move.id]);
          await sql.query("update stock_alloc set source_type = $1, source_id = $2 where issue_move_id = $3", [kind.type, orphan, move.id]);
          if (kind.move === "IN") {
            await sql.query(
              `update stock_layers set source_type = $1, source_id = $2
               where source_ref = $3 and item_id = $4 and source_type = $5 and coalesce(source_id, '') = ''`,
              [kind.type, orphan, move.reference, move.item_id, IMPORT_SOURCE],
            );
          }
          await reverseStockRef(sql, move.reference, kind.type, orphan, true);
        });
        out.undone += 1;
        out.notes.push(`${kind.type} ${move.reference}: imported stock line of ${Number(move.quantity)} undone (the document was saved again).`);
      } catch (err) {
        out.left += 1;
        out.notes.push(`${kind.type} ${move.reference}: left as it is (${err instanceof Error ? err.message : String(err)}).`);
      }
    }
  }
  return out;
}
