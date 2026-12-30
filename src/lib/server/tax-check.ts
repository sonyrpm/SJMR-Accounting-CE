import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { adminToolsRole } from "@/lib/admin-tools";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql } from "@/lib/app-db";
import { ensureStaff } from "@/lib/staff";
import type { Sql } from "@/lib/db";
import { checkTaxTables, differencesToCsv, type TaxTables } from "@/lib/tax/check";
import { regimeFor } from "@/lib/tax/regime";
import { packMeta } from "@/lib/tax/meta";

const DOC_TABLES = ["invoices", "invoice_items", "purchases", "purchase_items", "proformas", "proforma_items", "quotations", "quotation_items", "credit_notes", "debit_notes"];
const SHOW_MAX = 300;

async function rows(sql: Sql, text: string, params: unknown[] = []) {
  try {
    return await sql.query<Record<string, unknown>>(text, params);
  } catch {
    return [];
  }
}

/** Select only. Reads the saved documents and the VAT lines of their journals. */
async function readTaxTables(sql: Sql): Promise<TaxTables> {
  const tables: TaxTables = {};
  for (const name of DOC_TABLES) tables[name] = await rows(sql, `select * from ${name}`);
  const pack = regimeFor("");
  tables.vouchers = await rows(
    sql,
    `select id, source_type, source_id, reversal_of, reversed_by, status from vouchers where source_type in ('Invoice', 'Purchase')`,
  );
  tables.voucher_lines = await rows(
    sql,
    `select l.voucher_id, l.account_code, l.debit, l.credit
       from voucher_lines l join vouchers v on v.id = l.voucher_id
      where v.source_type in ('Invoice', 'Purchase') and l.account_code = any($1::text[])`,
    [[pack.accounts.output, pack.accounts.input, ...(packMeta("").partAccounts || []).flatMap((a) => [a.output, a.input])]],
  );
  return tables;
}

/** Developer only. Reads the books and compares every saved document with the tax engine. Changes nothing. */
export const runTaxCheck = createServerFn({ method: "POST", name: "tax-check.runTaxCheck" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    if (!adminToolsRole(staff.role)) throw new Error("Only the administrator can run the tax check");
    const result = checkTaxTables(await readTaxTables(sql));
    return {
      regime: result.regime,
      packVersion: result.packVersion,
      summary: result.summary,
      documents: result.documents,
      documentsWithDifferences: result.documentsWithDifferences,
      material: result.material,
      totalDifferences: result.differences.length,
      differences: result.differences.slice(0, SHOW_MAX),
      csv: differencesToCsv(result.differences),
    };
  });
