import type { Sql } from "@/lib/db";
import { asStr, withTx } from "@/lib/app-db";
import { writeAudit } from "@/lib/staff";

/**
 * Fix 856: proformas whose tax invoice was deleted before Fix 855 stayed CONVERTED and could not be used, edited or deleted.
 * Run when the books are prepared (once for each new program build): such a proforma is ISSUED again, as Fix 855 now does at the
 * deletion itself. Only a proforma that names an invoice which is really gone, and that no other invoice was made from; nothing
 * posted, no amount and no invoice is touched. Returns the proforma numbers that were freed.
 */
export async function freeStuckProformas(sql: Sql): Promise<string[]> {
  return withTx(sql, async () => {
    const freed = await sql.query<{ id: string; proforma_no: string; gone: string }>(
      `with stuck as (
         select p.id, p.converted_to_invoice_id as gone from proformas p
          where p.status = 'CONVERTED' and coalesce(p.converted_to_invoice_id, '') <> ''
            and not exists (select 1 from invoices i where i.id = p.converted_to_invoice_id or i.proforma_id = p.id)
       )
       update proformas p set status = 'ISSUED', converted_to_invoice_id = null from stuck where p.id = stuck.id
       returning p.id, p.proforma_no, stuck.gone`,
    );
    for (const p of freed) {
      await writeAudit(sql, null, {
        action: "PROFORMA_FREED", entityType: "Proforma", entityId: asStr(p.id), entityNo: asStr(p.proforma_no),
        notes: "The tax invoice made from this proforma was deleted earlier; the proforma can be used again.", oldData: { converted_to_invoice_id: asStr(p.gone) },
      });
    }
    return freed.map((p) => asStr(p.proforma_no)).sort();
  });
}
