/**
 * UAE e-invoicing readiness (Fix 257): what in the books would stop an invoice or credit note from becoming an
 * e-invoice. Read-only rules over plain rows; the server action reads the rows and the screen draws the answer.
 * Business-to-consumer sales are not part of the first e-invoicing phases, so a customer without a TRN is information,
 * not an error. Nothing here sends anything or changes the books.
 */
import { peppolId, trnProblem, unitCodeFor } from "./tax/packs/ae/einvoice-data.ts";

export type Severity = "must" | "check" | "info";
export type ReadyArea = "company" | "customer" | "item" | "document" | "credit_note";

export type ReadyIssue = {
  area: ReadyArea;
  severity: Severity;
  text: string;
  /** What to open to fix it. */
  ref?: { kind: "settings" | "customer" | "item" | "credit_note"; id: string; name?: string };
  count?: number;
};

export type ReadyCompany = { name: string; trn: string; address: string; defaultPlace: string };
export type ReadyCustomer = { id: string; name: string; trn: string; address: string; invoices: number };
export type ReadyUnit = { text: string; lines: number };
export type ReadyKinds = { invoices: number; standard: number; zero: number; exempt: number; reverse: number };
export type ReadyNote = { id: string; no: string; invoiceId: string; reason: string };

export type ReadyInput = {
  company: ReadyCompany;
  customers: ReadyCustomer[];
  units: ReadyUnit[];
  kinds: ReadyKinds;
  notes: ReadyNote[];
};

export type ReadyUnitRow = { text: string; lines: number; code: string; known: boolean };

export type ReadyResult = {
  issues: ReadyIssue[];
  summary: {
    companyReady: boolean;
    invoices: number;
    toRegistered: number;
    toUnregistered: number;
    customersWithTrn: number;
    customersReady: number;
    customersToFix: number;
    zero: number;
    exempt: number;
    reverse: number;
    creditNotes: number;
    notesWithoutInvoice: number;
  };
  units: ReadyUnitRow[];
};

const ORDER: Record<Severity, number> = { must: 0, check: 1, info: 2 };

/** The rules. `input` is what the books hold for the last twelve months. */
export function buildReadiness(input: ReadyInput): ReadyResult {
  const issues: ReadyIssue[] = [];
  const add = (issue: ReadyIssue) => issues.push(issue);
  const c = input.company;

  // the company
  const companyProblem = trnProblem(c.trn);
  if (companyProblem) add({ area: "company", severity: "must", text: `Company TRN: ${companyProblem} Enter it in Settings, Company.`, ref: { kind: "settings", id: "company" } });
  if (!c.name.trim()) add({ area: "company", severity: "must", text: "The company name is empty (Settings, Company).", ref: { kind: "settings", id: "company" } });
  if (!c.address.trim()) add({ area: "company", severity: "must", text: "The company address is empty (Settings, Company).", ref: { kind: "settings", id: "company" } });
  if (!c.defaultPlace.trim()) add({ area: "company", severity: "check", text: "The company has no default emirate (Settings, Company). An e-invoice carries the seller's emirate.", ref: { kind: "settings", id: "company" } });

  // the customers invoiced in the period
  const byTrn = new Map<string, ReadyCustomer[]>();
  let toRegistered = 0;
  let toUnregistered = 0;
  let withTrn = 0;
  let ready = 0;
  let toFix = 0;
  let noTrnInvoices = 0;
  let noTrnCustomers = 0;
  for (const cu of input.customers) {
    const problem = trnProblem(cu.trn);
    if (!cu.trn.trim()) {
      toUnregistered += cu.invoices;
      noTrnInvoices += cu.invoices;
      noTrnCustomers += 1;
      continue;
    }
    withTrn += 1;
    if (problem) {
      toFix += 1;
      toRegistered += cu.invoices;
      add({ area: "customer", severity: "must", text: `${cu.name}: ${problem} Correct it in Customers.`, ref: { kind: "customer", id: cu.id, name: cu.name }, count: cu.invoices });
      continue;
    }
    toRegistered += cu.invoices;
    const key = cu.trn.replace(/\D+/g, "");
    byTrn.set(key, [...(byTrn.get(key) || []), cu]);
    if (!cu.address.trim()) {
      toFix += 1;
      add({ area: "customer", severity: "check", text: `${cu.name}: no address. An e-invoice names the buyer's address (Customers).`, ref: { kind: "customer", id: cu.id, name: cu.name }, count: cu.invoices });
    } else ready += 1;
  }
  for (const group of byTrn.values()) {
    if (group.length > 1) {
      add({
        area: "customer", severity: "check",
        text: `${group.length} customers share one TRN (${group.map((g) => g.name).join(", ")}). A buyer is one business: merge them or correct the TRN.`,
        ref: { kind: "customer", id: group[0].id, name: group[0].name },
      });
    }
  }
  if (noTrnCustomers > 0) {
    add({
      area: "customer", severity: "info",
      text: `${noTrnCustomers} customer${noTrnCustomers === 1 ? "" : "s"} without a TRN (${noTrnInvoices} invoice${noTrnInvoices === 1 ? "" : "s"}). Sales to consumers are not part of the first e-invoicing phases; a business customer needs its TRN.`,
      count: noTrnInvoices,
    });
  }

  // the units on invoice lines
  const units: ReadyUnitRow[] = input.units
    .map((u) => ({ ...u, ...unitCodeFor(u.text) }))
    .map((u) => ({ text: u.text, lines: u.lines, code: u.code, known: u.known }))
    .sort((a, b) => Number(a.known) - Number(b.known) || b.lines - a.lines);
  const unknown = units.filter((u) => !u.known);
  if (unknown.length > 0) {
    add({
      area: "item", severity: "check",
      text: `${unknown.length} unit${unknown.length === 1 ? "" : "s"} could not be matched to an e-invoice unit code: ${unknown.slice(0, 8).map((u) => `"${u.text}" (${u.lines})`).join(", ")}${unknown.length > 8 ? ", ..." : ""}. They would be sent as "one (piece)".`,
      count: unknown.reduce((a, u) => a + u.lines, 0),
    });
  }

  // tax kinds that need a reason in the file
  const k = input.kinds;
  if (k.zero + k.exempt + k.reverse > 0) {
    add({
      area: "document", severity: "info",
      text: `${k.zero} zero-rated, ${k.exempt} exempt and ${k.reverse} reverse-charge invoice${k.zero + k.exempt + k.reverse === 1 ? "" : "s"}: the e-invoice names the reason for them, so check the VAT kind on each.`,
      count: k.zero + k.exempt + k.reverse,
    });
  }

  // credit notes
  const noLink = input.notes.filter((n) => !n.invoiceId);
  for (const n of noLink.slice(0, 50)) {
    add({ area: "credit_note", severity: "must", text: `Credit note ${n.no} is not linked to an invoice. An e-credit note refers to the invoice it corrects.`, ref: { kind: "credit_note", id: n.id, name: n.no } });
  }
  if (noLink.length > 50) add({ area: "credit_note", severity: "must", text: `${noLink.length - 50} more credit notes are not linked to an invoice.`, count: noLink.length - 50 });
  const noReason = input.notes.filter((n) => !n.reason.trim()).length;
  if (noReason > 0) {
    add({ area: "credit_note", severity: "check", text: `${noReason} credit note${noReason === 1 ? "" : "s"} without a reason. An e-credit note carries a coded reason.`, count: noReason });
  }

  issues.sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  return {
    issues,
    summary: {
      companyReady: !issues.some((i) => i.area === "company" && i.severity === "must"),
      invoices: k.invoices,
      toRegistered,
      toUnregistered,
      customersWithTrn: withTrn,
      customersReady: ready,
      customersToFix: toFix,
      zero: k.zero,
      exempt: k.exempt,
      reverse: k.reverse,
      creditNotes: input.notes.length,
      notesWithoutInvoice: noLink.length,
    },
    units,
  };
}

/** One plain line for the top of the screen. */
export function readinessVerdict(r: ReadyResult): { tone: "good" | "warn" | "bad"; text: string } {
  const must = r.issues.filter((i) => i.severity === "must").length;
  const check = r.issues.filter((i) => i.severity === "check").length;
  if (must > 0) return { tone: "bad", text: `${must} thing${must === 1 ? "" : "s"} must be fixed before e-invoices can be made${check ? `, ${check} more to check` : ""}.` };
  if (check > 0) return { tone: "warn", text: `Nothing blocks e-invoices, but ${check} thing${check === 1 ? "" : "s"} should be checked.` };
  return { tone: "good", text: "The books are ready for e-invoices as far as this check can see." };
}

/** The Peppol address a customer would have (shown next to its TRN). */
export function customerPeppolId(trn: string): string {
  return peppolId(trn);
}
