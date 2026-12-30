/**
 * India GST integrity (Fix 88): loads saved documents and their tax detail rows and runs the shared validator
 * (gst-integrity.ts). Read-only. A query failure is thrown, never turned into an empty list or a zero.
 */
import type { Sql } from "../db.ts";
import { blockedMessage, validateDocumentTax, type CheckDoc, type CheckLine, type GstDocType, type IntegrityIssue, type TaxRowIn } from "./gst-integrity.ts";

type Rec = Record<string, unknown>;
const n = (v: unknown) => (v == null || v === "" ? 0 : Number(v) || 0);
const s = (v: unknown) => (v == null ? "" : String(v));

type Spec = {
  docType: GstDocType;
  head: string;
  items: string | null;
  fk: string;
  /** columns of the head table, selected as: id, number, kind, subtotal, discount, vat, total, round, status */
  select: string;
  dateCol: string;
  statusCol: string | null;
};

const SPECS: Record<GstDocType, Spec> = {
  invoice: {
    docType: "invoice", head: "invoices", items: "invoice_items", fk: "invoice_id", dateCol: "invoice_date", statusCol: "status",
    select: "id, invoice_no as number, coalesce(vat_kind, 'STANDARD') as kind, subtotal, discount, vat_amount as vat, total_amount as total, coalesce(round_off_amount, 0) as round, status, place_of_supply_id as place, supply_type as supply",
  },
  purchase: {
    docType: "purchase", head: "purchases", items: "purchase_items", fk: "purchase_id", dateCol: "purchase_date", statusCol: "status",
    select: "id, coalesce(nullif(supplier_inv_no, ''), purchase_no) as number, coalesce(vat_kind, 'STANDARD') as kind, subtotal, discount, vat_amount as vat, total_amount as total, coalesce(round_off_amount, 0) as round, status",
  },
  credit_note: {
    docType: "credit_note", head: "credit_notes", items: null, fk: "", dateCol: "credit_date", statusCol: null,
    select: "id, credit_note_no as number, 'STANDARD' as kind, 0 as subtotal, 0 as discount, vat_amount as vat, amount as total, coalesce(round_off_amount, 0) as round, '' as status, place_of_supply_id as place, invoice_id as link, (select i.supply_type from invoices i where i.id = credit_notes.invoice_id) as supply",
  },
  debit_note: {
    docType: "debit_note", head: "debit_notes", items: null, fk: "", dateCol: "debit_date", statusCol: null,
    select: "id, debit_note_no as number, 'STANDARD' as kind, 0 as subtotal, 0 as discount, vat_amount as vat, amount as total, coalesce(round_off_amount, 0) as round, '' as status, purchase_id as link",
  },
};

async function read<T>(sql: Sql, text: string, params: unknown[]): Promise<T[]> {
  try {
    return await sql.query<T>(text, params);
  } catch (err) {
    throw new Error(`The GST check could not read the books (${err instanceof Error ? err.message : String(err)}). Nothing was exported.`, { cause: err });
  }
}

async function load(sql: Sql, spec: Spec, where: string, params: unknown[]): Promise<CheckDoc[]> {
  const heads = await read<Rec>(sql, `select ${spec.select} from ${spec.head} where ${where} order by ${spec.dateCol}, id`, params);
  const live = heads.filter((h) => !["CANCELLED", "VOID", "REVERSED"].includes(s(h.status).toUpperCase()));
  if (!live.length) return [];
  const ids = live.map((h) => s(h.id));
  const lineRows = spec.items
    ? await read<Rec>(sql, `select id, ${spec.fk} as doc_id, amount, vat_amount, tax_rate_value from ${spec.items} where ${spec.fk} = any($1) order by ${spec.fk}, sort_order, id`, [ids])
    : [];
  const owner = new Map<string, string>();
  const linesBy = new Map<string, CheckLine[]>();
  for (const l of lineRows) {
    owner.set(s(l.id), s(l.doc_id));
    const list = linesBy.get(s(l.doc_id)) || [];
    list.push({ id: s(l.id), amount: n(l.amount), vatAmount: n(l.vat_amount), ratePct: l.tax_rate_value == null || l.tax_rate_value === "" ? null : n(l.tax_rate_value) });
    linesBy.set(s(l.doc_id), list);
  }
  // rows by this document id, plus any row that points at one of its lines (wrong doc id / doc type is then reported)
  const taxRows = await read<Rec>(
    sql,
    "select doc_type, doc_id, line_id, component, direction, rate, taxable, amount from document_tax where (doc_type = $1 and doc_id = any($2)) or line_id = any($3)",
    [spec.docType, ids, [...owner.keys()]],
  );
  const rowsBy = new Map<string, TaxRowIn[]>();
  const push = (key: string, r: Rec) => {
    const list = rowsBy.get(key) || [];
    list.push({ docType: s(r.doc_type), docId: s(r.doc_id), lineId: r.line_id == null ? null : s(r.line_id), component: s(r.component), direction: s(r.direction), rate: r.rate == null ? null : n(r.rate), taxable: n(r.taxable), amount: n(r.amount) });
    rowsBy.set(key, list);
  };
  for (const r of taxRows) {
    const byLine = r.line_id != null ? owner.get(s(r.line_id)) : undefined;
    if (byLine) push(byLine, r);
    else if (ids.includes(s(r.doc_id)) && s(r.doc_type) === spec.docType) push(s(r.doc_id), r);
  }
  // Fix 89: the company's state, the place codes and the components of the document a note corrects
  const placeCodes = new Map<string, string>();
  let originState = "";
  const linkIds = [...new Set(live.map((h) => s(h.link)).filter(Boolean))];
  const linkedSets = new Map<string, string[]>();
  if (spec.docType === "invoice" || spec.docType === "credit_note") {
    for (const p of await read<Rec>(sql, "select id, code from places_of_supply", [])) placeCodes.set(s(p.id), s(p.code));
    originState = s((await read<Rec>(sql, "select state_code from settings where id = 'company'", []))[0]?.state_code);
  }
  if (linkIds.length) {
    const linkType = spec.docType === "credit_note" ? "invoice" : "purchase";
    const dir = spec.docType === "credit_note" ? "OUTPUT" : "INPUT";
    for (const r of await read<Rec>(sql, "select doc_id, component, amount from document_tax where doc_type = $1 and doc_id = any($2) and line_id is null and direction = $3", [linkType, linkIds, dir])) {
      if (!n(r.amount)) continue;
      const list = linkedSets.get(s(r.doc_id)) || [];
      if (!list.includes(s(r.component))) list.push(s(r.component));
      linkedSets.set(s(r.doc_id), list);
    }
  }
  return live.map((h) => {
    const id = s(h.id);
    const note = spec.docType === "credit_note" || spec.docType === "debit_note";
    const total = n(h.total);
    const vat = n(h.vat);
    const round = n(h.round);
    return {
      docType: spec.docType, id, number: s(h.number), kind: s(h.kind) || "STANDARD",
      subtotal: note ? total - vat - round : n(h.subtotal), discount: n(h.discount), vatAmount: vat, totalAmount: total, roundOff: round,
      lines: linesBy.get(id) || [], rows: rowsBy.get(id) || [],
      originState, placeState: s(h.supply) === "SEZ_IGST" ? "96" : placeCodes.get(s(h.place)) || "", linkedComponents: linkedSets.get(s(h.link)),
    } satisfies CheckDoc;
  });
}

/** Every integrity issue of the documents dated from..to (invoices, purchase bills, credit and debit notes). */
export async function scopeIssues(sql: Sql, from: string, to: string): Promise<{ issues: IntegrityIssue[]; checked: number }> {
  const range = "{d} between $1 and $2";
  const docs: CheckDoc[] = [];
  for (const type of ["invoice", "purchase", "credit_note", "debit_note"] as GstDocType[]) {
    const spec = SPECS[type];
    docs.push(...(await load(sql, spec, range.replace("{d}", spec.dateCol), [from, to])));
  }
  return { issues: docs.flatMap(validateDocumentTax), checked: docs.length };
}

/** Issues of one saved document (empty list = valid). */
export async function documentIssues(sql: Sql, type: GstDocType, id: string): Promise<IntegrityIssue[]> {
  const docs = await load(sql, SPECS[type], "id = $1", [id]);
  return docs.flatMap(validateDocumentTax);
}

/** Throws the blocking message when the saved document's tax details are incomplete or inconsistent. */
export async function assertDocumentComplete(sql: Sql, type: GstDocType, id: string): Promise<void> {
  const issues = await documentIssues(sql, type, id);
  if (issues.length) throw new Error(`${blockedMessage(issues)} Nothing was saved.`);
}

/** Thrown by an output builder when the selected scope has blocking issues. Carries the structured list. */
export class GstBlockedError extends Error {
  issues: IntegrityIssue[];
  constructor(issues: IntegrityIssue[]) {
    super(blockedMessage(issues));
    this.name = "GstBlockedError";
    this.issues = issues;
  }
}
