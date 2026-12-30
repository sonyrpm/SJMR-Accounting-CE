/**
 * Party attribution of journal lines for the Party balance review (Auditor) and the Fix opening balance action.
 *
 * Document journals (invoices, receipts, credit notes, bills, vendor payments, debit notes) post their Accounts Receivable /
 * Accounts Payable line without party_type / party_id: the stored party balance is kept by the document save itself and the
 * customer / vendor statement is built from the documents. Such an untagged AR/AP line belongs to the party of its source
 * document (vouchers.source_type / source_id). A tagged line is always counted by its tag, so no line is counted twice.
 */
import type { Sql } from "./db.ts";

export type AttributionSide = "customer" | "supplier";
export const PARTY_AR_CODE = "2000";
export const PARTY_AP_CODE = "5000";

export type SourceDocSpec = { table: string; field: "customer_id" | "supplier_id"; side: AttributionSide; code: string; sourceTypes: string[] };

/** Source document tables per journal source_type (both the journal names and the older spaced names). */
export const SOURCE_DOCS: SourceDocSpec[] = [
  { table: "invoices", field: "customer_id", side: "customer", code: PARTY_AR_CODE, sourceTypes: ["Invoice", "Tax invoice"] },
  { table: "receipts", field: "customer_id", side: "customer", code: PARTY_AR_CODE, sourceTypes: ["Receipt"] },
  { table: "credit_notes", field: "customer_id", side: "customer", code: PARTY_AR_CODE, sourceTypes: ["CreditNote", "Credit note"] },
  { table: "purchases", field: "supplier_id", side: "supplier", code: PARTY_AP_CODE, sourceTypes: ["Purchase"] },
  { table: "vendor_payments", field: "supplier_id", side: "supplier", code: PARTY_AP_CODE, sourceTypes: ["VendorPayment", "Vendor payment"] },
  { table: "debit_notes", field: "supplier_id", side: "supplier", code: PARTY_AP_CODE, sourceTypes: ["DebitNote", "Debit note"] },
];

/** The source document spec for a journal source_type, or undefined for manual / other journals. */
export function sourceDocSpec(sourceType: unknown): SourceDocSpec | undefined {
  const s = String(sourceType ?? "").trim();
  return s ? SOURCE_DOCS.find((d) => d.sourceTypes.includes(s)) : undefined;
}

export const isDocumentSource = (sourceType: unknown) => Boolean(sourceDocSpec(sourceType));

type Row = Record<string, unknown>;
const text = (x: unknown) => String(x ?? "").trim();

/**
 * Party for a line: its tag when tagged; otherwise, for an AR/AP line of a document journal, the party of the source document.
 * Returns undefined when the line belongs to no party.
 */
export function linePartyOf(line: Row, voucher: Row | undefined, docs: Record<string, Map<string, Row>>): { side: AttributionSide; id: string } | undefined {
  const tagType = text(line.party_type), tagId = text(line.party_id);
  if (tagId) return tagType === "customer" || tagType === "supplier" ? { side: tagType, id: tagId } : undefined;
  if (!voucher) return undefined;
  const spec = sourceDocSpec(voucher.source_type);
  if (!spec || text(line.account_code) !== spec.code) return undefined;
  const doc = docs[spec.table]?.get(text(voucher.source_id));
  const id = doc ? text(doc[spec.field]) : "";
  return id ? { side: spec.side, id } : undefined;
}

/**
 * Party journal balance per side and party id over the given (live) lines. Customer = debit - credit; vendor = credit - debit.
 * `tables` supplies the source document tables listed in SOURCE_DOCS (missing tables attribute nothing).
 */
export function partyJournalBalances(lines: Row[], vouchers: Map<string, Row>, tables: Record<string, Row[] | undefined>): Record<AttributionSide, Map<string, number>> {
  const docs: Record<string, Map<string, Row>> = {};
  for (const spec of SOURCE_DOCS) docs[spec.table] = new Map((tables[spec.table] || []).map((r) => [text(r.id), r]));
  const out: Record<AttributionSide, Map<string, number>> = { customer: new Map(), supplier: new Map() };
  for (const l of lines) {
    const party = linePartyOf(l, vouchers.get(text(l.voucher_id)), docs);
    if (!party) continue;
    const net = (party.side === "customer" ? 1 : -1) * (Number(l.debit ?? 0) - Number(l.credit ?? 0));
    out[party.side].set(party.id, (out[party.side].get(party.id) || 0) + net);
  }
  return out;
}

const LIVE_REPAIR_VOUCHER = "coalesce(v.reversed_by,'') = '' and coalesce(v.reversal_of,'') = '' and coalesce(v.voucher_type,'') not in ('REVERSAL','PAYROLL_REV') and coalesce(v.status,'') not in ('REVERSED','VOID','CANCELLED')";

/**
 * Fill missing party_type / party_id / party_name on the Accounts Receivable / Accounts Payable lines of live document journals
 * (invoice, receipt, credit note, bill, vendor payment, debit note) from the source document's customer / vendor.
 * Only lines with no party_id are touched; amounts, accounts and stored party balances are never changed. Idempotent.
 * Returns the number of lines tagged.
 */
export async function tagSourceDocumentPartyLines(sql: Sql): Promise<number> {
  let tagged = 0;
  for (const spec of SOURCE_DOCS) {
    const parties = spec.side === "customer" ? "customers" : "suppliers";
    // Check first: a failed statement would abort the surrounding transaction.
    const exists = await sql.query<{ ok: unknown }>("select to_regclass($1) is not null as ok", [spec.table]).catch(() => []);
    if (!exists[0]?.ok) continue;
    try {
      const rows = await sql.query<{ id: string }>(
        `update voucher_lines l set party_type = $1, party_id = d.${spec.field}::text, party_name = coalesce(nullif(btrim(l.party_name), ''), p.name)
         from vouchers v, ${spec.table} d, ${parties} p
         where v.id = l.voucher_id and d.id::text = v.source_id and p.id::text = d.${spec.field}::text
           and coalesce(l.party_id, '') = '' and l.account_code = $2 and v.source_type = any($3::text[])
           and coalesce(d.${spec.field}::text, '') <> '' and ${LIVE_REPAIR_VOUCHER}
         returning l.id`,
        [spec.side, spec.code, spec.sourceTypes],
      );
      tagged += rows.length;
    } catch {
      /* books without this document table or the party columns: nothing to tag */
    }
  }
  return tagged;
}
