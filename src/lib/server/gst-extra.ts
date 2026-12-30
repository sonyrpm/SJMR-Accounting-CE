import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx, asStr } from "@/lib/app-db";
import { requireModule, writeAudit } from "@/lib/staff";
import { usesComponentTax } from "@/lib/gst-context";
import { emptyGstExtra, gstExtraProblem, hasGstExtra, normalizeGstExtra, type GstExtra } from "@/lib/gst-extra";
import type { Sql } from "@/lib/db";

/** Fix 357: the extra India GST fields of a tax invoice (ship-to, transport, e-way bill, IRN / Ack / signed QR). Stored beside
 *  the invoice in the feature table gst_doc_extra; the invoice, its tax and its journals are never touched. */

const DOC_TYPES = ["invoice"] as const;

async function tableThere(sql: Sql): Promise<boolean> {
  const rows = await sql.query<{ r: string | null }>("select to_regclass('gst_doc_extra')::text as r");
  return Boolean(rows[0]?.r);
}

/** For the print and the form. A company or document without extras gives all-empty fields. */
export async function loadGstExtra(sql: Sql, docType: string, docId: string): Promise<GstExtra> {
  if (!docId || !(await tableThere(sql))) return emptyGstExtra();
  const rows = await sql.query<{ data: string }>("select data from gst_doc_extra where doc_type = $1 and doc_id = $2", [docType, docId]);
  if (!rows[0]) return emptyGstExtra();
  try {
    return normalizeGstExtra(JSON.parse(asStr(rows[0].data)));
  } catch {
    return emptyGstExtra();
  }
}

export const getGstExtra = createServerFn({ method: "GET", name: "gst-extra.getGstExtra" })
  .middleware([authMiddleware])
  .validator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "invoices", "view");
    if (!usesComponentTax()) return emptyGstExtra();
    return loadGstExtra(sql, "invoice", String(data.id || ""));
  });

export const saveGstExtra = createServerFn({ method: "POST", name: "gst-extra.saveGstExtra" })
  .middleware([authMiddleware])
  .validator((d: { id: string; extra: unknown }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "invoices", "edit");
    if (!usesComponentTax()) throw new Error("These fields are only for India GST companies.");
    const id = String(data.id || "");
    const extra = normalizeGstExtra(data.extra);
    const problem = gstExtraProblem(extra);
    if (problem) throw new Error(problem);
    await withTx(sql, async () => {
      if (!(await tableThere(sql))) throw new Error("The GST details table is not ready. Restart SJMR and try again.");
      const inv = await sql.query<{ invoice_no: string }>("select invoice_no from invoices where id = $1", [id]);
      if (!inv[0]) throw new Error("Save the invoice first.");
      if (!hasGstExtra(extra)) {
        await sql.query("delete from gst_doc_extra where doc_type = $1 and doc_id = $2", [DOC_TYPES[0], id]);
      } else {
        await sql.query(
          `insert into gst_doc_extra (doc_type, doc_id, data, updated_at) values ($1,$2,$3,now())
           on conflict (doc_type, doc_id) do update set data = excluded.data, updated_at = now()`,
          [DOC_TYPES[0], id, JSON.stringify(extra)],
        );
      }
      await writeAudit(sql, staff, { action: "GST_EXTRA_SAVED", entityType: "invoice", entityId: id, entityNo: asStr(inv[0].invoice_no), notes: "Ship-to, transport, e-way bill or e-invoice details saved" });
    });
    return { ok: true as const };
  });
