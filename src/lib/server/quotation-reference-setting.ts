import type { Sql } from "@/lib/db";

/** Fix 338: the "Against quotation ..." text is added only while this Settings switch is on (default off). */
export async function quotationReferenceOn(sql: Sql): Promise<boolean> {
  const rows = await sql.query<{ quotation_reference_on: boolean | null }>("select quotation_reference_on from settings where id = 'company'").catch(() => []);
  return rows[0]?.quotation_reference_on === true;
}
