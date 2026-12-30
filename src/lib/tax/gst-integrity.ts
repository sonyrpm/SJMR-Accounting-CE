/**
 * India GST integrity (Fix 88): one validator for the tax detail rows (document_tax) of a saved document.
 * Return data, input credit, e-invoice JSON and the GST print all call it, so none of them can turn a missing or
 * partial set of rows into a valid-looking zero-tax figure. Pure: it reads the rows it is given and compares them with
 * the document's own saved totals. It never repairs anything and never reads today's master data.
 *
 * Rules (all amounts compared in whole minor units of the company currency, no tolerance):
 *  - A row belongs to the document only when doc type, doc id and (for a line row) a line id of THIS document match;
 *    anything else is reported, never added in. The direction must fit the document (sale OUTPUT, purchase INPUT,
 *    reverse-charge purchase INPUT and OUTPUT).
 *  - The same (line, component, direction) twice is a duplicate.
 *  - Every line is checked: its component rows add up to the line's saved GST. A line without rows passes only when
 *    its saved GST is 0 and the document is zero-rated / exempt, or the line's own saved rate is 0.
 *  - Header rows (line_id null) and line rows are summed separately, per component, and must agree; the header total
 *    must equal the saved GST of the document. Header and line levels are never added together.
 *  - A line's taxable base is counted once (CGST and SGST rows repeat the same base).
 *  - net + GST + round-off = saved total (a reverse-charge purchase pays the net only).
 *  - A line carries IGST alone, or CGST with SGST, or CGST with UTGST; documents do not mix IGST with CGST / SGST.
 */
import { moneyDecimals } from "../money.ts";
import { gstState } from "./packs/in/states.ts";

export type GstDocType = "invoice" | "purchase" | "credit_note" | "debit_note";

export type TaxRowIn = {
  docType: string;
  docId: string;
  lineId: string | null;
  component: string;
  direction: string;
  rate: number | null;
  taxable: number;
  amount: number;
};

export type CheckLine = { id: string; amount: number; vatAmount: number; ratePct: number | null };

export type CheckDoc = {
  docType: GstDocType;
  id: string;
  number: string;
  /** vat_kind of the document: STANDARD, ZERO, EXEMPT or REVERSE. */
  kind: string;
  /** Net before discount (a note: its net). */
  subtotal: number;
  discount: number;
  /** The saved GST of the document. */
  vatAmount: number;
  totalAmount: number;
  roundOff: number;
  lines: CheckLine[];
  rows: TaxRowIn[];
  /** Fix 89: the company's GST state code and the document's place of supply code (invoice, credit note). Empty = not checked. */
  originState?: string;
  placeState?: string;
  /** Fix 89: a note's components must be the ones of the invoice it corrects. */
  linkedComponents?: string[];
};

export type IntegrityCode = "MISSING_TAX" | "PARTIAL_TAX" | "DUPLICATE_ROWS" | "FOREIGN_ROWS" | "TOTAL_MISMATCH" | "CLASSIFICATION" | "QUERY";

export type IntegrityIssue = {
  docType: GstDocType;
  id: string;
  number: string;
  lineId?: string;
  code: IntegrityCode;
  reason: string;
  expected?: number;
  actual?: number;
};

const scale = () => 10 ** moneyDecimals();
/** Whole minor units (paise). */
export const minor = (n: unknown): number => Math.round((Number(n) || 0) * scale() + (Number(n) >= 0 ? 1e-7 : -1e-7));
const fromMinor = (m: number) => m / scale();

const SETS: string[][] = [["IGST"], ["CGST", "SGST"], ["CGST", "UTGST"]];
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

export function docLabel(type: GstDocType): string {
  return { invoice: "Invoice", purchase: "Purchase bill", credit_note: "Credit note", debit_note: "Debit note" }[type];
}

/** Validate one saved document. An empty list = valid. */
export function validateDocumentTax(doc: CheckDoc): IntegrityIssue[] {
  const issues: IntegrityIssue[] = [];
  const add = (code: IntegrityCode, reason: string, extra: { lineId?: string; expected?: number; actual?: number } = {}) =>
    issues.push({ docType: doc.docType, id: doc.id, number: doc.number, code, reason, ...extra });
  const isNote = doc.docType === "credit_note" || doc.docType === "debit_note";
  const kind = String(doc.kind || "STANDARD").toUpperCase();
  const reverse = doc.docType === "purchase" && kind === "REVERSE";
  const saleSide = doc.docType === "invoice" || doc.docType === "credit_note";
  const dirs = reverse ? ["INPUT", "OUTPUT"] : [saleSide ? "OUTPUT" : "INPUT"];
  const zeroKind = kind === "ZERO" || kind === "EXEMPT" || (kind === "REVERSE" && saleSide);
  const lineIds = new Set(doc.lines.map((l) => l.id));
  const vatM = minor(doc.vatAmount);

  // ---- which rows belong to this document
  const mine: TaxRowIn[] = [];
  const foreign = new Set<string>();
  for (const r of doc.rows) {
    if (r.docType !== doc.docType || r.docId !== doc.id) {
      foreign.add(`${r.docType}:${r.docId}`);
      continue;
    }
    if (r.lineId != null && (isNote || !lineIds.has(r.lineId))) {
      foreign.add(`line ${r.lineId}`);
      continue;
    }
    if (!dirs.includes(r.direction)) {
      add("CLASSIFICATION", `A tax detail row has direction ${r.direction}; this ${docLabel(doc.docType).toLowerCase()} expects ${dirs.join(" / ")}.`);
      continue;
    }
    mine.push(r);
  }
  if (foreign.size) add("FOREIGN_ROWS", `Tax detail rows that belong to another document or line were found (${[...foreign].slice(0, 3).join(", ")}). Nothing was added in.`);

  // ---- duplicates
  const seen = new Set<string>();
  for (const r of mine) {
    const key = `${r.lineId ?? ""}|${r.component}|${r.direction}${isNote ? `|${r.rate ?? ""}` : ""}`;
    if (seen.has(key)) add("DUPLICATE_ROWS", `The ${r.component} ${r.direction.toLowerCase()} row${r.lineId ? " of a line" : " of the header"} is stored twice.`, r.lineId ? { lineId: r.lineId } : {});
    seen.add(key);
  }
  if (issues.some((i) => i.code === "DUPLICATE_ROWS")) return issues; // sums below would be meaningless

  const headerRows = mine.filter((r) => r.lineId == null);
  const lineRows = mine.filter((r) => r.lineId != null);
  const sum = (rows: TaxRowIn[], component?: string) => rows.filter((r) => component == null || r.component === component).reduce((a, r) => a + minor(r.amount), 0);

  // ---- component combinations
  const mixed = (rows: TaxRowIn[], label: string, lineId?: string) => {
    const comps = [...new Set(rows.filter((r) => minor(r.amount) !== 0 || rows.every((x) => minor(x.amount) === 0)).map((r) => r.component))];
    if (!comps.length) return;
    if (!SETS.some((s) => sameSet(s, comps))) add("PARTIAL_TAX", `${label} has the components ${comps.join(" + ")}; expected IGST, or CGST with SGST (or UTGST).`, lineId ? { lineId } : {});
  };

  for (const dir of dirs) {
    const dirLabel = reverse ? ` (${dir.toLowerCase()})` : "";
    const hRows = headerRows.filter((r) => r.direction === dir);
    const lRows = lineRows.filter((r) => r.direction === dir);
    const expectedHeader = vatM;

    if (isNote) {
      if (expectedHeader > 0 && !hRows.length) add("MISSING_TAX", `GST ${fromMinor(expectedHeader).toFixed(moneyDecimals())} is saved on this note but no tax detail rows are saved.`, { expected: fromMinor(expectedHeader), actual: 0 });
      else if (hRows.length) {
        if (sum(hRows) !== expectedHeader) add("TOTAL_MISMATCH", `Saved GST ${fromMinor(expectedHeader).toFixed(moneyDecimals())}; the tax detail rows add up to ${fromMinor(sum(hRows)).toFixed(moneyDecimals())}.`, { expected: fromMinor(expectedHeader), actual: fromMinor(sum(hRows)) });
        const net = minor(doc.totalAmount) - vatM - minor(doc.roundOff);
        if (hRows.some((r) => r.rate == null)) {
          // a note saved before Fix 89: one row per component, each carrying the note's whole net
          mixed(hRows, "The note", undefined);
          for (const r of hRows) if (minor(r.taxable) !== net) { add("TOTAL_MISMATCH", `The taxable value of a ${r.component} row is ${r.taxable}; the note's net is ${fromMinor(net)}.`, { expected: fromMinor(net), actual: r.taxable }); break; }
        } else {
          // one row per component and rate group: IGST alone, or CGST with an equal SGST / UTGST of the same rate and taxable value
          const groups = new Map<string, TaxRowIn[]>();
          for (const r of hRows) {
            const key = `${r.component === "IGST" ? "I" : "C"}${r.rate}`;
            groups.set(key, [...(groups.get(key) || []), r]);
          }
          let groupTaxable = 0;
          for (const [key, rows] of groups) {
            const comps = rows.map((r) => r.component);
            if (key.startsWith("I")) {
              if (comps.length !== 1) add("PARTIAL_TAX", `A rate group of the note has the components ${comps.join(" + ")}; expected IGST alone.`);
            } else if (!(comps.length === 2 && comps.includes("CGST") && (comps.includes("SGST") || comps.includes("UTGST")))) {
              add("PARTIAL_TAX", `A rate group of the note has the components ${comps.join(" + ")}; expected CGST with SGST (or UTGST).`);
            } else if (minor(rows[0].amount) !== minor(rows[1].amount)) {
              add("CLASSIFICATION", `A rate group of the note has CGST ${fromMinor(sum(rows, "CGST"))} and SGST / UTGST ${fromMinor(sum(rows) - sum(rows, "CGST"))}: they must be equal.`);
            }
            if (new Set(rows.map((r) => minor(r.taxable))).size > 1) add("CLASSIFICATION", "The component rows of one rate group of the note carry different taxable values.");
            groupTaxable += minor(rows[0].taxable);
          }
          if (groupTaxable > net) add("TOTAL_MISMATCH", `The taxable values of the note's rate groups (${fromMinor(groupTaxable)}) are more than the note's net (${fromMinor(net)}).`, { expected: fromMinor(net), actual: fromMinor(groupTaxable) });
          if (new Set(hRows.map((r) => r.component === "IGST")).size > 1) add("CLASSIFICATION", "The note mixes IGST with CGST / SGST rows.");
        }
      }
      continue;
    }

    // line by line
    let allLinesHaveRows = doc.lines.length > 0;
    let taxableSum = 0;
    for (const line of doc.lines) {
      const mineRows = lRows.filter((r) => r.lineId === line.id);
      const expected = minor(line.vatAmount);
      if (!mineRows.length) {
        allLinesHaveRows = false;
        const genuineZero = expected === 0 && (zeroKind || (line.ratePct != null && Number(line.ratePct) === 0));
        if (!genuineZero) {
          add("MISSING_TAX", `A line has no tax detail rows${expected ? ` (saved GST ${fromMinor(expected).toFixed(moneyDecimals())})` : " and its rate is not saved as 0"}.`, { lineId: line.id, expected: fromMinor(expected), actual: 0 });
        }
        continue;
      }
      const got = sum(mineRows);
      if (got !== expected) add("TOTAL_MISMATCH", `A line's saved GST is ${fromMinor(expected).toFixed(moneyDecimals())}; its tax detail rows add up to ${fromMinor(got).toFixed(moneyDecimals())}${dirLabel}.`, { lineId: line.id, expected: fromMinor(expected), actual: fromMinor(got) });
      mixed(mineRows, "A line", line.id);
      const cg = sum(mineRows, "CGST");
      const sg = sum(mineRows, "SGST") + sum(mineRows, "UTGST");
      if (mineRows.some((r) => r.component === "CGST") && cg !== sg) add("CLASSIFICATION", `A line's CGST (${fromMinor(cg)}) and SGST / UTGST (${fromMinor(sg)}) differ.`, { lineId: line.id });
      // the line's taxable base once: every component row of the line repeats the same base
      const bases = new Set(mineRows.map((r) => minor(r.taxable)));
      if (bases.size > 1) add("CLASSIFICATION", "A line's component rows carry different taxable values.", { lineId: line.id });
      taxableSum += [...bases][0] ?? 0;
    }

    // header against lines, per component
    const comps = [...new Set([...hRows, ...lRows].map((r) => r.component))];
    for (const c of comps) {
      const h = sum(hRows, c);
      const l = sum(lRows, c);
      if (hRows.length && h !== l && lRows.length) add("TOTAL_MISMATCH", `${c}${dirLabel}: header rows ${fromMinor(h).toFixed(moneyDecimals())}, line rows ${fromMinor(l).toFixed(moneyDecimals())}.`, { expected: fromMinor(l), actual: fromMinor(h) });
    }
    if (expectedHeader > 0 && !hRows.length) add("MISSING_TAX", `GST ${fromMinor(expectedHeader).toFixed(moneyDecimals())} is saved on this document but its header tax detail rows are missing${dirLabel}.`, { expected: fromMinor(expectedHeader), actual: 0 });
    else if (hRows.length && sum(hRows) !== expectedHeader) add("TOTAL_MISMATCH", `Saved GST ${fromMinor(expectedHeader).toFixed(moneyDecimals())}; the header tax detail rows add up to ${fromMinor(sum(hRows)).toFixed(moneyDecimals())}${dirLabel}.`, { expected: fromMinor(expectedHeader), actual: fromMinor(sum(hRows)) });
    if (lRows.length && sum(lRows) !== expectedHeader) add("TOTAL_MISMATCH", `Saved GST ${fromMinor(expectedHeader).toFixed(moneyDecimals())}; the line tax detail rows add up to ${fromMinor(sum(lRows)).toFixed(moneyDecimals())}${dirLabel}.`, { expected: fromMinor(expectedHeader), actual: fromMinor(sum(lRows)) });

    // net taxable base
    const netM = minor(doc.subtotal) - minor(doc.discount);
    if (allLinesHaveRows && taxableSum !== netM) add("TOTAL_MISMATCH", `Taxable value: lines carry ${fromMinor(taxableSum).toFixed(moneyDecimals())}; the document's net after discount is ${fromMinor(netM).toFixed(moneyDecimals())}${dirLabel}.`, { expected: fromMinor(netM), actual: fromMinor(taxableSum) });
    for (const r of hRows) if (minor(r.taxable) !== netM) { add("TOTAL_MISMATCH", `The header ${r.component} row has taxable ${r.taxable}; the document's net after discount is ${fromMinor(netM).toFixed(moneyDecimals())}${dirLabel}.`, { expected: fromMinor(netM), actual: r.taxable }); break; }
  }

  // IGST with CGST / SGST in one document
  const all = new Set(mine.map((r) => r.component));
  if (all.has("IGST") && (all.has("CGST") || all.has("SGST") || all.has("UTGST"))) add("CLASSIFICATION", "The document mixes IGST with CGST / SGST rows.");

  // the tax type must fit the two states (an invoice or credit note; a purchase's supplier state can change later, so it is not checked)
  const sideOut = mine.filter((r) => r.direction === "OUTPUT" && minor(r.amount) !== 0);
  if ((doc.docType === "invoice" || doc.docType === "credit_note") && doc.originState && doc.placeState && !zeroKind && vatM > 0 && sideOut.length) {
    const intra = doc.originState === doc.placeState;
    const want = intra ? (gstState(doc.placeState)?.utgst ? ["CGST", "UTGST"] : ["CGST", "SGST"]) : ["IGST"];
    const have = [...new Set(sideOut.map((r) => r.component))];
    if (!sameSet(want, have)) add("CLASSIFICATION", `The place of supply (${doc.placeState}) and the company state (${doc.originState}) need ${want.join(" + ")}; the saved tax rows are ${have.join(" + ")}.`);
  }
  if (isNote && doc.linkedComponents?.length && vatM > 0) {
    const have = [...new Set(mine.filter((r) => r.lineId == null && minor(r.amount) !== 0).map((r) => r.component))];
    if (have.length && !sameSet(doc.linkedComponents, have)) add("CLASSIFICATION", `The note's tax is ${have.join(" + ")}; the invoice it corrects was taxed ${doc.linkedComponents.join(" + ")}.`);
  }

  // reverse-charge purchase: input and output agree per component
  if (reverse) {
    for (const c of new Set(mine.map((r) => r.component))) {
      const i = sum(mine.filter((r) => r.direction === "INPUT" && r.lineId == null), c);
      const o = sum(mine.filter((r) => r.direction === "OUTPUT" && r.lineId == null), c);
      if (i !== o) add("TOTAL_MISMATCH", `Reverse charge ${c}: input ${fromMinor(i).toFixed(moneyDecimals())}, output ${fromMinor(o).toFixed(moneyDecimals())}.`, { expected: fromMinor(i), actual: fromMinor(o) });
    }
  }

  // net + GST + round-off = total
  if (!isNote) {
    const netM = minor(doc.subtotal) - minor(doc.discount);
    const expectedTotal = netM + (reverse || (kind === "REVERSE" && saleSide) ? 0 : vatM) + minor(doc.roundOff);
    if (minor(doc.totalAmount) !== expectedTotal) add("TOTAL_MISMATCH", `Saved total ${doc.totalAmount}; net ${fromMinor(netM)} + GST${reverse ? " (reverse charge, not paid to the supplier)" : ` ${fromMinor(vatM)}`} + round-off ${doc.roundOff} = ${fromMinor(expectedTotal)}.`, { expected: fromMinor(expectedTotal), actual: doc.totalAmount });
  }
  return issues;
}

export function validateMany(docs: CheckDoc[]): IntegrityIssue[] {
  return docs.flatMap(validateDocumentTax);
}

/** One plain sentence per issue, for screens and errors. */
export function issueText(i: IntegrityIssue): string {
  return `${docLabel(i.docType)} ${i.number || i.id}: ${i.reason}`;
}

export function blockedMessage(issues: IntegrityIssue[]): string {
  const docs = new Set(issues.map((i) => `${i.docType}:${i.id}`)).size;
  return `GST output blocked: ${docs} document${docs === 1 ? "" : "s"} ${docs === 1 ? "has" : "have"} incomplete or inconsistent tax details. No export file was created. ${issues.slice(0, 3).map(issueText).join(" ")}`;
}
