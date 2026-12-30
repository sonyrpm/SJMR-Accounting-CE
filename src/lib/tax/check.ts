/**
 * Tax engine S3 — read-only tax check.
 * Recomputes the tax of every saved document from what is STORED on it (line amounts, line rate, discount, kind)
 * with the tax engine, and compares it with the stored header, the stored line VAT and the posted journal.
 * Pure: it only reads the rows it is given (a backup file or a read-only select). It never writes or repairs anything.
 * Used by the Developer panel and by scripts/tax-check.mjs (gate G1: zero differences on a copy of real books).
 */
import { money, num, moneyHalfUnit } from "@/lib/money";
import { documentRatePercent, inclusiveVatPortion } from "@/lib/tax-options";
import { computeDocumentTax } from "./engine.ts";
import { regimeFor } from "./regime.ts";
import { packMeta, resolveRegime } from "./meta.ts";
import type { TaxResult } from "./types.ts";
import { creditVatLines, filsOf, filsText, invoiceVatLines, invoiceVatRate, MISMATCH_TAIL, savedFigureMismatches, totalMismatch, vatRuleReasons, type VatLine } from "./packs/ae/einvoice-vat.ts";

type Row = Record<string, unknown>;
export type TaxTables = Record<string, Row[] | undefined>;

/** "fils" = every figure is within 0.01 of the engine (old imports and old rounding rules); "material" = more than that. */
export type TaxSeverity = "fils" | "material";

export type TaxDifference = {
  docType: string;
  docNo: string;
  docId: string;
  field: string;
  stored: number | string | null;
  expected: number | string | null;
  note: string;
  severity: TaxSeverity;
};

export type TaxCheckSummary = {
  docType: string;
  checked: number;
  withDifferences: number;
  skipped: number;
  noJournal: number;
};

export type TaxCheckResult = {
  regime: string;
  packVersion: string;
  summary: TaxCheckSummary[];
  differences: TaxDifference[];
  documents: number;
  documentsWithDifferences: number;
  /** Differences that are more than a fils. Gate G1 needs this to be 0. */
  material: number;
  notes: string[];
  einvoiceAmounts?: { checked: number; unavailable: number };
};

type DocSpec = {
  type: string;
  head: string;
  items: string;
  fk: string;
  no: string;
  date: string;
  role: "sale" | "purchase";
  /** vouchers.source_type of the posted journal; null when the document posts nothing. */
  journal: "Invoice" | "Purchase" | null;
  hasKind: boolean;
  roundOff: boolean;
};

const DOCS: DocSpec[] = [
  { type: "invoice", date: "invoice_date", head: "invoices", items: "invoice_items", fk: "invoice_id", no: "invoice_no", role: "sale", journal: "Invoice", hasKind: true, roundOff: true },
  { type: "purchase", date: "purchase_date", head: "purchases", items: "purchase_items", fk: "purchase_id", no: "purchase_no", role: "purchase", journal: "Purchase", hasKind: true, roundOff: true },
  { type: "proforma", date: "proforma_date", head: "proformas", items: "proforma_items", fk: "proforma_id", no: "proforma_no", role: "sale", journal: null, hasKind: false, roundOff: false },
  { type: "quotation", date: "quotation_date", head: "quotations", items: "quotation_items", fk: "quotation_id", no: "quotation_no", role: "sale", journal: null, hasKind: false, roundOff: false },
];

/** Tables the check reads. Missing tables are treated as empty. */
export const TAX_CHECK_TABLES = [
  ...DOCS.flatMap((d) => [d.head, d.items]),
  "credit_notes",
  "debit_notes",
  "vouchers",
  "voucher_lines",
];

const fils = (n: number) => Math.round(money(n) * 100);
function severityOf(stored: number | string | null, expected: number | string | null): TaxSeverity {
  if (typeof stored === "number" && typeof expected === "number" && Math.abs(fils(stored) - fils(expected)) <= 1) return "fils";
  return "material";
}
const same = (a: number, b: number) => fils(a) === fils(b);
const str = (v: unknown) => (v == null ? "" : String(v));

function byKey(rows: Row[] | undefined, key: string) {
  const map = new Map<string, Row[]>();
  for (const row of rows || []) {
    const k = str(row[key]);
    const list = map.get(k);
    if (list) list.push(row);
    else map.set(k, [row]);
  }
  return map;
}

function sortLines(rows: Row[]) {
  return [...rows].sort((a, b) => num(a.sort_order) - num(b.sort_order) || str(a.id).localeCompare(str(b.id)));
}

/** VAT lines of the live (not reversed, not a reversal) vouchers of each document: { out, in, count }. */
function liveJournalVat(tables: TaxTables, sourceType: string, outCodes: string[], inCodes: string[]) {
  const live = new Set<string>();
  const owner = new Map<string, string>();
  for (const v of tables.vouchers || []) {
    if (str(v.source_type) !== sourceType) continue;
    if (str(v.reversal_of) || str(v.reversed_by) || str(v.status).toUpperCase() === "REVERSED") continue;
    live.add(str(v.id));
    owner.set(str(v.id), str(v.source_id));
  }
  const out = new Map<string, { out: number; in: number; count: number; accounts: Record<string, number> }>();
  for (const id of new Set(owner.values())) out.set(id, { out: 0, in: 0, count: 0, accounts: {} });
  for (const id of live) out.get(owner.get(id)!)!.count += 1;
  for (const l of tables.voucher_lines || []) {
    const vid = str(l.voucher_id);
    if (!live.has(vid)) continue;
    const code = str(l.account_code);
    const slot = out.get(owner.get(vid)!)!;
    if (outCodes.includes(code)) {
      slot.out = money(slot.out + num(l.credit) - num(l.debit));
      slot.accounts[code] = money((slot.accounts[code] || 0) + num(l.credit) - num(l.debit));
    } else if (inCodes.includes(code)) {
      slot.in = money(slot.in + num(l.debit) - num(l.credit));
      slot.accounts[code] = money((slot.accounts[code] || 0) + num(l.debit) - num(l.credit));
    }
  }
  return out;
}

function pintAmountProblems(head: Row, items: Row[], lines: VatLine[], invoice: boolean): string[] {
  const document = invoice ? "Invoice " + str(head.invoice_no) : "Credit note " + str(head.credit_note_no);
  const problems = savedFigureMismatches({
    document,
    lines: items.map((row) => ({ quantity: row.quantity, unitPrice: row.unit_price, net: row.amount, vat: row.vat_amount })),
    checkLineNet: invoice,
    headerVat: head.vat_amount,
  }).filter((problem) => problem !== MISMATCH_TAIL);
  if (invoice) {
    const subtotal = lines.reduce((sum, line) => sum + filsOf(line.gross), 0n);
    const stored = filsOf(head.subtotal);
    if (subtotal !== stored) problems.push(`Stored subtotal ${filsText(stored)}; the saved lines add up to ${filsText(subtotal)}.`);
    const discount = lines.reduce((sum, line) => sum + filsOf(line.discount), 0n);
    if (discount !== filsOf(head.discount)) problems.push("The saved discount does not reconcile to the discounts on the e-invoice lines.");
  }
  lines.forEach((line, index) => {
    if (line.category !== "S" && filsOf(items[index].vat_amount) !== 0n) problems.push(`Line ${index + 1} is zero-rated or exempt but carries VAT.`);
  });
  const total = totalMismatch(lines, head.round_off_amount, invoice ? head.total_amount : head.amount);
  if (total) problems.push(`The saved lines plus round-off add up to ${filsText(total.lines)}; stored payable is ${filsText(total.total)}.`);
  return problems.concat(vatRuleReasons(lines));
}

export function checkTaxTables(tables: TaxTables, opts: { regime?: string; aeEInvoiceAmounts?: boolean } = {}): TaxCheckResult {
  const regime = resolveRegime(opts.regime);
  const pack = regimeFor(regime);
  const einvoiceAmounts = regime === "AE" && opts.aeEInvoiceAmounts ? { checked: 0, unavailable: 0 } : undefined;
  // A regime with several tax components (India: CGST, SGST, UTGST, IGST) has no single tax account and its engine needs the places
  // of supply, which a table snapshot does not carry. Its documents are tied to the journals over ALL component accounts; the
  // component detail itself is checked by the GST integrity check (Fix 149), not recomputed here.
  const components = packMeta(regime).components;
  // Fix 640: a General company whose tax is in parts posts it over its part accounts too.
  const parts = packMeta(regime).partAccounts || [];
  const outCodes = components ? [...new Set(Object.values(components).map((c) => c.output))] : [pack.accounts.output, ...parts.map((p) => p.output)];
  const inCodes = components ? [...new Set(Object.values(components).map((c) => c.input))] : [pack.accounts.input, ...parts.map((p) => p.input)];
  const differences: TaxDifference[] = [];
  const summary: TaxCheckSummary[] = [];
  const notes: string[] = [];
  let documents = 0;
  const flagged = new Set<string>();

  for (const spec of DOCS) {
    const heads = tables[spec.head] || [];
    const lineMap = byKey(tables[spec.items], spec.fk);
    const journal = spec.journal ? liveJournalVat(tables, spec.journal, outCodes, inCodes) : null;
    const sum: TaxCheckSummary = { docType: spec.type, checked: 0, withDifferences: 0, skipped: 0, noJournal: 0 };
    for (const head of heads) {
      const id = str(head.id);
      const docNo = str(head[spec.no]);
      const found: TaxDifference[] = [];
      const diff = (field: string, stored: number | string | null, expected: number | string | null, note = "") =>
        found.push({ docType: spec.type, docNo, docId: id, field, stored, expected, note, severity: severityOf(stored, expected) });
      const items = sortLines(lineMap.get(id) || []);
      const usePint = Boolean(einvoiceAmounts && spec.type === "invoice" &&
        !["DRAFT", "CANCELLED", "VOID", "REVERSED"].includes(str(head.status).toUpperCase()) &&
        str(head.vat_kind).toUpperCase() !== "REVERSE");
      if (!items.length) {
        if (usePint && einvoiceAmounts) einvoiceAmounts.unavailable++;
        sum.skipped += 1;
        notes.push(`${spec.type} ${docNo}: no lines, not checked`);
        continue;
      }
      sum.checked += 1;
      const kind = spec.hasKind ? str(head.vat_kind || "STANDARD").toUpperCase() : "";
      const storedPct = head.vat_rate_pct == null || head.vat_rate_pct === "" ? null : num(head.vat_rate_pct);
      const docKind = spec.hasKind ? kind : documentRatePercent("STANDARD", storedPct) === 0 ? "ZERO" : "STANDARD";
      const fallback = documentRatePercent(docKind === "REVERSE" ? "STANDARD" : docKind, storedPct);
      let result: TaxResult | null = null;
      try {
        if (usePint && einvoiceAmounts) {
          const lines = invoiceVatLines(items.map(it => ({ amount: num(it.amount), vat: num(it.vat_amount), ratePct: invoiceVatRate(docKind, head.vat_rate_pct, it.tax_rate_value) })), num(head.discount), docKind);
          for (const problem of pintAmountProblems(head, items, lines, true)) diff("PINT AE invoice amounts", null, null, problem);
          einvoiceAmounts.checked++;
        } else if (!components) result = computeDocumentTax({
          regime,
          docType: spec.type as never,
          role: spec.role,
          date: str(head[spec.date]).slice(0, 10),
          kind: docKind,
          discount: num(head.discount),
          lines: items.map((it) => ({ amount: num(it.amount), ratePct: it.tax_rate_value == null || it.tax_rate_value === "" ? fallback : num(it.tax_rate_value) })),
        });
      } catch (err) {
        if (usePint && einvoiceAmounts) einvoiceAmounts.unavailable++;
        diff(usePint ? "PINT AE invoice amounts" : "engine", null, null, err instanceof Error ? err.message : "the engine could not compute this document");
      }
      if (result) {
        if (!same(num(head.subtotal), result.subtotal)) diff("subtotal", num(head.subtotal), result.subtotal);
        if (!same(num(head.vat_amount), result.taxTotal)) diff("vat_amount", num(head.vat_amount), result.taxTotal);
        const roundOff = spec.roundOff ? money(num(head.round_off_amount)) : 0;
        const expectedTotal = money(result.total + roundOff);
        if (!same(num(head.total_amount), expectedTotal)) diff("total_amount", num(head.total_amount), expectedTotal, roundOff ? `includes round-off ${roundOff.toFixed(2)}` : "");
        items.forEach((it, index) => {
          const want = result!.lines[index]?.taxes[0]?.amount ?? 0;
          if (!same(num(it.vat_amount), want)) diff(`line ${index + 1} vat_amount`, num(it.vat_amount), want, str(it.description).slice(0, 40));
        });
      }
      if (journal) {
        const vat = money(num(head.vat_amount));
        const wantOut = vat > moneyHalfUnit() && (spec.role === "sale" || kind === "REVERSE") ? vat : 0;
        // India: input credit that is blocked goes into the cost of the bill, so no input tax line is posted for it.
        const blocked = components && spec.role === "purchase" && (head.itc_blocked === true || str(head.itc_blocked) === "true");
        const wantIn = vat > moneyHalfUnit() && spec.role === "purchase" && (kind === "STANDARD" || kind === "REVERSE") && !blocked ? vat : 0;
        const posted = journal.get(id);
        if (!posted || posted.count === 0) {
          sum.noJournal += 1;
        } else {
          const outName = components ? `accounts ${outCodes.join(", ")}` : `account ${pack.accounts.output}`;
          const inName = components ? `accounts ${inCodes.join(", ")}` : `account ${pack.accounts.input}`;
          if (!same(posted.out, wantOut)) diff("journal output VAT", posted.out, wantOut, outName);
          if (!same(posted.in, wantIn)) diff("journal input VAT", posted.in, wantIn, inName);
          if (components && Array.isArray(tables.document_tax)) {
            const headers = tables.document_tax.filter(r => str(r.doc_type) === spec.type && str(r.doc_id) === id && r.line_id == null);
            for (const [component, codes] of Object.entries(components)) {
              for (const direction of ["OUTPUT", "INPUT"] as const) {
                const code = direction === "OUTPUT" ? codes.output : codes.input;
                const expected = money(headers.filter(r => str(r.component) === component && str(r.direction) === direction && (direction !== "INPUT" || (!blocked && r.recoverable !== false && str(r.recoverable) !== "false"))).reduce((sum, r) => sum + num(r.amount), 0));
                const actual = posted.accounts[code] || 0;
                if (!same(actual, expected)) diff(`GST component ${component} ${direction}`, actual, expected, `account ${code}; saved document tax versus live journal`);
              }
            }
          }
        }
      }
      if (found.length) {
        sum.withDifferences += 1;
        flagged.add(`${spec.type}:${id}`);
        differences.push(...found);
      }
    }
    documents += sum.checked;
    summary.push(sum);
  }

  // Credit and debit notes: the VAT must sit inside the note, and for a linked note it should match the linked document's rate.
  const creditItems = einvoiceAmounts ? byKey(tables.credit_note_items, "credit_note_id") : null;
  const noteSpecs = [
    { type: "credit_note", table: "credit_notes", no: "credit_note_no", link: "invoice_id", linked: "invoices" },
    { type: "debit_note", table: "debit_notes", no: "debit_note_no", link: "purchase_id", linked: "purchases" },
  ];
  for (const spec of noteSpecs) {
    const linkedMap = byKey(tables[spec.linked], "id");
    const sum: TaxCheckSummary = { docType: spec.type, checked: 0, withDifferences: 0, skipped: 0, noJournal: 0 };
    for (const note of tables[spec.table] || []) {
      const id = str(note.id);
      const docNo = str(note[spec.no]);
      const amount = money(num(note.amount));
      const vat = money(num(note.vat_amount));
      const found: TaxDifference[] = [];
      const diff = (field: string, stored: number | string | null, expected: number | string | null, noteText = "") =>
        found.push({ docType: spec.type, docNo, docId: id, field, stored, expected, note: noteText, severity: severityOf(stored, expected) });
      sum.checked += 1;
      if (vat < 0 || vat > amount) diff("vat_amount", vat, null, `VAT is outside 0 to the note amount ${amount.toFixed(2)}`);
      const linked = linkedMap.get(str(note[spec.link]))?.[0];
      const linkedKind = str(linked?.vat_kind || "STANDARD").toUpperCase();
      const lines = spec.type === "credit_note" ? creditItems?.get(id) : undefined;
      if (einvoiceAmounts && spec.type === "credit_note" && linkedKind !== "REVERSE") {
        if (lines?.length && linked) {
          const saved = sortLines(lines);
          const amounts = creditVatLines(saved.map(it => ({ amount: num(it.amount), vat: num(it.vat_amount) })), linked.vat_rate_pct == null ? null : num(linked.vat_rate_pct), linkedKind === "EXEMPT");
          for (const problem of pintAmountProblems(note, saved, amounts, false)) diff("PINT AE credit note amounts", null, null, problem);
          einvoiceAmounts.checked++;
        } else einvoiceAmounts.unavailable++;
      }
      // India notes carry the tax of every rate group of the linked document; one rate cannot judge them.
      if (linked && !components && !(lines?.length && linkedKind !== "REVERSE")) {
        const pct = linkedKind === "STANDARD" || linkedKind === "REVERSE"
          ? documentRatePercent("STANDARD", linked.vat_rate_pct == null || linked.vat_rate_pct === "" ? null : num(linked.vat_rate_pct))
          : 0;
        const base = money(amount - money(num(note.round_off_amount)));
        const want = linkedKind === "REVERSE" ? 0 : inclusiveVatPortion(base, pct);
        if (!same(vat, want)) diff("vat_amount vs linked document", vat, want, `linked document rate ${pct}%; only a line-based return can differ`);
      } else if (!linked) {
        sum.skipped += 1;
      }
      if (found.length) {
        sum.withDifferences += 1;
        flagged.add(`${spec.type}:${id}`);
        differences.push(...found);
      }
    }
    documents += sum.checked;
    summary.push(sum);
  }

  return {
    regime,
    packVersion: pack.version,
    summary,
    differences,
    documents,
    documentsWithDifferences: flagged.size,
    material: differences.filter((d) => d.severity === "material").length,
    notes,
    ...(einvoiceAmounts ? { einvoiceAmounts } : {}),
  };
}

function csvCell(v: unknown) {
  let text = v == null ? "" : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One line per difference: document type, number, field, stored, engine, severity, note. */
export function differencesToCsv(list: TaxDifference[]): string {
  const rows = [["doc_type", "doc_no", "doc_id", "field", "stored", "engine", "severity", "note"]];
  for (const d of list) rows.push([d.docType, d.docNo, d.docId, d.field, d.stored as never, d.expected as never, d.severity, d.note]);
  return `${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;
}
