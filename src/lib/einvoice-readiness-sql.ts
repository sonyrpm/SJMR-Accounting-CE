import type { Sql } from "./db.ts";
import type { ReadyInput } from "./einvoice-readiness.ts";

/** Fix 257: the rows the UAE e-invoicing readiness rules read (plain SQL, no screen, no server wrapper). */
const asStr = (v: unknown): string => (v == null ? "" : String(v));
const asNum = (v: unknown): number => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "0"));
  return Number.isFinite(n) ? n : 0;
};

/** Last twelve months as yyyy-mm-dd. */
export function readinessWindow(today: string): { from: string; to: string } {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() - 1);
  d.setUTCDate(d.getUTCDate() + 1);
  return { from: d.toISOString().slice(0, 10), to: today };
}

const LIVE = "upper(coalesce(i.status, '')) not in ('CANCELLED', 'VOID', 'REVERSED', 'DRAFT')";

/** The rows the rules read. Exported so a test can run it on a real database. */
export async function loadReadinessInput(sql: Sql, from: string, to: string): Promise<ReadyInput> {
  const company = (await sql.query<Record<string, unknown>>("select company_name, vat_trn, address from settings where id = 'company'"))[0] || {};
  const place = (await sql.query<Record<string, unknown>>("select name from places_of_supply where is_default = true limit 1").catch(() => []))[0];
  const customers = await sql.query<Record<string, unknown>>(
    `select c.id, c.name, coalesce(c.trn, '') as trn, coalesce(c.address, '') as address, count(*)::int as invoices
       from invoices i join customers c on c.id = i.customer_id
      where ${LIVE} and i.invoice_date between $1 and $2
      group by c.id, c.name, c.trn, c.address
      order by c.name`,
    [from, to],
  );
  const units = await sql.query<Record<string, unknown>>(
    `select coalesce(nullif(trim(ii.unit_label), ''), nullif(trim(it.unit), ''), '') as unit, count(*)::int as lines
       from invoice_items ii
       join invoices i on i.id = ii.invoice_id
       left join items it on it.id = ii.item_id
      where ${LIVE} and i.invoice_date between $1 and $2
      group by 1`,
    [from, to],
  );
  const kinds = (await sql.query<Record<string, unknown>>(
    `select count(*)::int as invoices,
            count(*) filter (where upper(coalesce(i.vat_kind, 'STANDARD')) = 'STANDARD')::int as standard,
            count(*) filter (where upper(coalesce(i.vat_kind, 'STANDARD')) = 'ZERO')::int as zero,
            count(*) filter (where upper(coalesce(i.vat_kind, 'STANDARD')) = 'EXEMPT')::int as exempt,
            count(*) filter (where upper(coalesce(i.vat_kind, 'STANDARD')) = 'REVERSE')::int as reverse
       from invoices i
      where ${LIVE} and i.invoice_date between $1 and $2`,
    [from, to],
  ))[0] || {};
  const notes = await sql.query<Record<string, unknown>>(
    "select id, credit_note_no, coalesce(invoice_id, '') as invoice_id, coalesce(reason, '') as reason from credit_notes where credit_date between $1 and $2 order by credit_date, credit_note_no",
    [from, to],
  );
  return {
    company: { name: asStr(company.company_name), trn: asStr(company.vat_trn), address: asStr(company.address), defaultPlace: asStr(place?.name) },
    customers: customers.map((r) => ({ id: asStr(r.id), name: asStr(r.name), trn: asStr(r.trn), address: asStr(r.address), invoices: asNum(r.invoices) })),
    units: units.map((r) => ({ text: asStr(r.unit), lines: asNum(r.lines) })).filter((u) => u.text !== ""),
    kinds: { invoices: asNum(kinds.invoices), standard: asNum(kinds.standard), zero: asNum(kinds.zero), exempt: asNum(kinds.exempt), reverse: asNum(kinds.reverse) },
    notes: notes.map((r) => ({ id: asStr(r.id), no: asStr(r.credit_note_no), invoiceId: asStr(r.invoice_id), reason: asStr(r.reason) })),
  };
}
