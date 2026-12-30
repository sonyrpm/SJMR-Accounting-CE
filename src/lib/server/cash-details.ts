import type { Sql } from "@/lib/db";
import { knownAccountKind } from "@/lib/account-kind";
import { asNum, asStr } from "@/lib/app-db";
import { describeCash, type CashDetail, type CashDoc, type CashOther } from "@/lib/cash-statement";

/** Fix 875: who and what stands behind the lines of a cash or bank account. Read only; the books are not changed. */
type Row = Record<string, unknown>;
export type CashLineKey = { voucherId: string; code: string; narration: string; debit: number; credit: number };
const DOCS: Record<string, CashDoc["kind"]> = { Receipt: "receipt", VendorPayment: "payment", "Vendor payment": "payment", Invoice: "invoice", "Tax invoice": "invoice", Purchase: "purchase", CreditNote: "credit", "Credit note": "credit", DebitNote: "debit", "Debit note": "debit" };
const two = (n: number) => String(n).padStart(2, "0");

/** A cash account, a bank account, or neither. */
export function moneyAccountKind(r: Row): "cash" | "bank" | "" {
  const kind = asStr(r.account_kind) || knownAccountKind(asStr(r.code || r.account_code), asStr(r.type).toUpperCase());
  if (kind === "cash" || kind === "bank") return kind;
  if (asStr(r.report_group) !== "asset.current.cash") return "";
  return /cash/i.test(asStr(r.name)) && !/bank/i.test(asStr(r.name)) ? "cash" : "bank";
}

/** The answer has one entry for every line, in the same order. */
export async function cashLineDetails(sql: Sql, lines: CashLineKey[], own: "cash" | "bank"): Promise<CashDetail[]> {
  const ids = Array.from(new Set(lines.map((l) => l.voucherId).filter(Boolean)));
  if (!ids.length) return lines.map(() => describeCash({ sourceType: "", narration: "", lineNarration: "", time: "", own, dir: "in", others: [] }));
  const vouchers = await sql.query<Row>("select id, voucher_date::text as day, narration, source_type, source_id, ref_no, created_at from vouchers where id = any($1::text[])", [ids]);
  const byId = new Map(vouchers.map((v) => [asStr(v.id), v]));
  const others = new Map<string, Array<CashOther & { debit: number; credit: number }>>();
  for (const r of await sql.query<Row>(
    `select l.voucher_id, l.account_code, coalesce(a.name, l.account_name, '') as name, upper(coalesce(a.type, '')) as type, a.report_group, a.account_kind, l.narration, l.debit, l.credit, cu.name as customer, su.name as supplier
     from voucher_lines l left join accounts a on a.code = l.account_code
     left join customers cu on l.party_type = 'customer' and cu.id = l.party_id left join suppliers su on l.party_type = 'supplier' and su.id = l.party_id
     where l.voucher_id = any($1::text[]) order by l.voucher_id, l.id`, [ids])) {
    const kind = moneyAccountKind(r), id = asStr(r.voucher_id);
    const row = { code: asStr(r.account_code), name: asStr(r.name), type: asStr(r.type), cash: kind !== "", bank: kind === "bank", party: asStr(r.customer || r.supplier), side: (r.customer ? "customer" : r.supplier ? "supplier" : "") as CashOther["side"], narration: asStr(r.narration), debit: asNum(r.debit), credit: asNum(r.credit) };
    others.set(id, [...(others.get(id) || []), row]);
  }
  const source = (kind: CashDoc["kind"]) => vouchers.filter((v) => DOCS[asStr(v.source_type)] === kind).map((v) => asStr(v.source_id)).filter(Boolean);
  const docs = new Map<string, CashDoc>();
  const add = (kind: CashDoc["kind"], r: Row, refs: string[]) => {
    const doc = { kind, party: asStr(r.party), refs: refs.filter(Boolean), notes: asStr(r.notes).trim(), cheque: asStr(r.cheque_no).trim() };
    docs.set(`${kind}:${asStr(r.id)}`, doc);
    if (r.pdc_open_jv_id) docs.set(`jv:${asStr(r.pdc_open_jv_id)}`, doc);
    if (r.pdc_status_jv_id) docs.set(`jv:${asStr(r.pdc_status_jv_id)}`, { ...doc, cleared: true });
  };
  const list = (v: unknown) => asStr(v).split("\n").map((x) => x.trim()).filter(Boolean);
  // a cheque is cleared by a manual journal, which the receipt or payment remembers
  const manual = vouchers.filter((v) => !DOCS[asStr(v.source_type)]).map((v) => asStr(v.id));
  const receipts = source("receipt"), payments = source("payment");
  if (receipts.length || manual.length) for (const r of await sql.query<Row>(
    `select r.id, r.notes, r.cheque_no, r.pdc_open_jv_id, r.pdc_status_jv_id, c.name as party,
       coalesce(nullif((select string_agg(i.invoice_no, E'\\n' order by i.invoice_date, i.invoice_no) from receipt_allocations al join invoices i on i.id = al.invoice_id where al.receipt_id = r.id), ''), (select i.invoice_no from invoices i where i.id = r.invoice_id)) as refs
     from receipts r left join customers c on c.id = r.customer_id where r.id = any($1::text[]) or r.pdc_status_jv_id = any($2::text[]) or r.pdc_open_jv_id = any($2::text[])`, [receipts, manual])) add("receipt", r, list(r.refs));
  if (payments.length || manual.length) for (const r of await sql.query<Row>(
    `select r.id, r.notes, r.cheque_no, r.pdc_open_jv_id, r.pdc_status_jv_id, s.name as party,
       coalesce(nullif((select string_agg(coalesce(nullif(p.supplier_inv_no, ''), p.purchase_no), E'\\n' order by p.purchase_date, p.purchase_no) from vendor_payment_allocations al join purchases p on p.id = al.purchase_id where al.payment_id = r.id), ''), (select coalesce(nullif(p.supplier_inv_no, ''), p.purchase_no) from purchases p where p.id = r.purchase_id)) as refs
     from vendor_payments r left join suppliers s on s.id = r.supplier_id where r.id = any($1::text[]) or r.pdc_status_jv_id = any($2::text[]) or r.pdc_open_jv_id = any($2::text[])`, [payments, manual])) add("payment", r, list(r.refs));
  const simple: Array<[CashDoc["kind"], string]> = [
    ["invoice", "select d.id, d.invoice_no as ref, p.name as party from invoices d left join customers p on p.id = d.customer_id"],
    ["purchase", "select d.id, coalesce(nullif(d.supplier_inv_no, ''), d.purchase_no) as ref, p.name as party from purchases d left join suppliers p on p.id = d.supplier_id"],
    ["credit", "select d.id, d.credit_note_no as ref, p.name as party from credit_notes d left join customers p on p.id = d.customer_id"],
    ["debit", "select d.id, d.debit_note_no as ref, p.name as party from debit_notes d left join suppliers p on p.id = d.supplier_id"],
  ];
  for (const [kind, text] of simple) { const want = source(kind); if (want.length) for (const r of await sql.query<Row>(`${text} where d.id = any($1::text[])`, [want])) add(kind, r, [asStr(r.ref)]); }

  const pay = new Map<string, string>(), petty = new Map<string, { person: string; kind: string; description: string }>();
  for (const [type, table] of [["EmployeePayment", "employee_payments"], ["EmployeeAdvance", "employee_advances"]]) {
    const want = vouchers.filter((v) => asStr(v.source_type) === type).map((v) => asStr(v.source_id));
    if (want.length) for (const r of await sql.query<Row>(`select d.id, e.name from ${table} d left join employees e on e.id = d.employee_id where d.id = any($1::text[])`, [want])) pay.set(`${type}:${asStr(r.id)}`, asStr(r.name));
  }
  if (manual.length) for (const r of await sql.query<Row>("select e.voucher_id, e.kind, e.description, p.name from petty_cash_entries e left join petty_cash_people p on p.id = e.person_id where e.voucher_id = any($1::text[]) and e.kind in ('RECEIVED','RETURNED')", [manual])) petty.set(asStr(r.voucher_id), { person: asStr(r.name), kind: asStr(r.kind), description: asStr(r.description) });

  return lines.map((l) => {
    const v = byId.get(l.voucherId) || {}, type = asStr(v.source_type), kind = DOCS[type];
    const made = v.created_at ? new Date(v.created_at as string) : null;
    const sameDay = made && !Number.isNaN(made.getTime()) && `${made.getFullYear()}-${two(made.getMonth() + 1)}-${two(made.getDate())}` === asStr(v.day).slice(0, 10);
    const rest = (others.get(l.voucherId) || []).filter((o) => o.code !== l.code);
    // the accounts on the other side; a voucher with only one side (two cash accounts paid one bill) shows what is there
    const across = rest.filter((o) => (l.debit > l.credit ? o.credit > o.debit : o.debit > o.credit));
    return describeCash({
      sourceType: type, narration: asStr(v.narration), lineNarration: l.narration, own, dir: l.debit >= l.credit ? "in" : "out",
      time: sameDay ? `${two(made.getHours())}:${two(made.getMinutes())}` : "",
      doc: (kind ? docs.get(`${kind}:${asStr(v.source_id)}`) : undefined) || docs.get(`jv:${l.voucherId}`),
      ...(pay.has(`${type}:${asStr(v.source_id)}`) ? { employee: pay.get(`${type}:${asStr(v.source_id)}`) || "" } : {}),
      petty: petty.get(l.voucherId), others: across.length ? across : rest,
    });
  });
}
