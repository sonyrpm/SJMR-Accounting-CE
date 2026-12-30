/**
 * Fix 468: reads a supplier e-invoice (Peppol PINT AE, UBL 2.1 Invoice or CreditNote) received through the provider.
 * Pure text reading: no XML library, no network, no database. Namespace prefixes are ignored (cac:, cbc:, none or any other).
 * A received document can come inside its Peppol envelope (Standard Business Document): the invoice is taken out of it first.
 */
import type { BillScanDraft } from "./bill-scan";
import { money } from "./money.ts";

export type InboundLine = { description: string; quantity: number; unitCode: string; rate: number; net: number; vatPercent: number; vatCategory: string };
export type InboundDoc = {
  kind: "invoice" | "credit-note";
  number: string;
  issueDate: string;
  currency: string;
  sellerName: string;
  sellerTrn: string;
  sellerPeppolId: string;
  buyerPeppolId: string;
  lines: InboundLine[];
  net: number;
  vat: number;
  total: number;
  payable: number;
  allowance: number;
  charge: number;
  rounding: number;
};

const MAX_XML = 5_000_000;
const tagRe = (tag: string) => new RegExp(`<(?:[\\w.-]+:)?${tag}(?:\\s[^>]*)?(?:/>|>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}>)`, "g");

/** The inner text of every element with this local name (first level only of the text given). */
export function blocks(xml: string, tag: string): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(tagRe(tag))) out.push(m[1] ?? "");
  return out;
}
export const block = (xml: string, tag: string): string => blocks(xml, tag)[0] ?? "";
/** The first element with this local name, start tag included (to read its attributes). */
function element(xml: string, tag: string): string {
  const m = tagRe(tag).exec(xml);
  return m ? m[0] : "";
}
const attr = (el: string, name: string): string => new RegExp(`\\s${name}="([^"]*)"`).exec(el)?.[1] ?? "";
/**
 * Fix 473: a character reference, decimal (&#233;) or hex (&#xE9;), as XML 1.0 allows it. A value XML does not allow (above
 * U+10FFFF, a surrogate, a control character, zero) becomes U+FFFD instead of stopping the reading (String.fromCodePoint threw).
 */
export function charRef(digits: string, hex: boolean): string {
  const ok = hex ? /^[0-9a-f]{1,8}$/i.test(digits) : /^[0-9]{1,10}$/.test(digits);
  const code = ok ? Number.parseInt(digits, hex ? 16 : 10) : -1;
  const allowed = code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff);
  return allowed ? String.fromCodePoint(code) : "\uFFFD";
}
const unescape = (s: string) =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(x?)([0-9a-z]+);/gi, (_, x: string, n: string) => charRef(n, x !== "")).replace(/&amp;/g, "&");
const text = (s: string): string => unescape(s.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
const num = (s: string): number => {
  const n = Number(text(s));
  return Number.isFinite(n) ? n : 0;
};
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Takes the Invoice / CreditNote out of a Peppol envelope (Standard Business Document); plain documents come back unchanged. */
export function unwrapEnvelope(xml: string): string {
  const raw = String(xml || "");
  if (!/<(?:[\w.-]+:)?StandardBusinessDocument[\s>]/.test(raw)) return raw;
  for (const root of ["Invoice", "CreditNote"]) {
    const m = new RegExp(`<((?:[\\w.-]+:)?${root})(\\s[^>]*)?>[\\s\\S]*?</\\1>`).exec(raw);
    if (m) return m[0];
  }
  return raw;
}

/** Reads the document. Throws in plain words when it is not a readable UBL invoice or credit note. */
export function parseInbound(source: string): InboundDoc {
  if (typeof source !== "string" || !source.trim()) throw new Error("The e-invoice file is empty.");
  if (source.length > MAX_XML) throw new Error("The e-invoice file is too large to read.");
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error("The e-invoice file contains a document type declaration and was not read.");
  const xml = unwrapEnvelope(source);
  const root = /<(?:[\w.-]+:)?(Invoice|CreditNote)[\s>]/.exec(xml);
  if (!root) throw new Error("This file is not an e-invoice or credit note (UBL).");
  const kind = root[1] === "CreditNote" ? "credit-note" : "invoice";
  const lineTag = kind === "invoice" ? "InvoiceLine" : "CreditNoteLine";
  const qtyTag = kind === "invoice" ? "InvoicedQuantity" : "CreditedQuantity";

  // header fields sit before the first line: read them from the part above the lines so a line's own ID / Name is never taken
  const firstLine = xml.search(new RegExp(`<(?:[\\w.-]+:)?${lineTag}[\\s>]`));
  const head = firstLine > 0 ? xml.slice(0, firstLine) : xml;
  const seller = block(head, "AccountingSupplierParty");
  const buyer = block(head, "AccountingCustomerParty");
  const endpoint = (party: string) => {
    const el = element(party, "EndpointID");
    const v = text(block(party, "EndpointID"));
    const scheme = attr(el, "schemeID");
    return v ? (scheme ? `${scheme}:${v}` : v) : "";
  };
  const sellerTrn = (() => {
    for (const scheme of blocks(seller, "PartyTaxScheme")) {
      const id = text(block(scheme, "CompanyID")).replace(/\s+/g, "");
      if (id) return id;
    }
    return "";
  })();
  const sellerName = text(block(block(seller, "PartyLegalEntity"), "RegistrationName")) || text(block(block(seller, "PartyName"), "Name"));
  // the document's own ID: the first cbc:ID directly in the head that is not inside a party or reference block
  const headOnly = head
    .replace(tagRe("AccountingSupplierParty"), "")
    .replace(tagRe("AccountingCustomerParty"), "")
    .replace(tagRe("OrderReference"), "")
    .replace(tagRe("BillingReference"), "")
    .replace(tagRe("DespatchDocumentReference"), "")
    .replace(tagRe("ContractDocumentReference"), "")
    .replace(tagRe("AdditionalDocumentReference"), "")
    .replace(tagRe("ProjectReference"), "");
  const number = text(block(headOnly, "ID"));
  const issueDate = text(block(headOnly, "IssueDate"));
  const currency = text(block(headOnly, "DocumentCurrencyCode"));

  const lines: InboundLine[] = blocks(xml, lineTag).map((line) => {
    const qtyEl = element(line, qtyTag);
    const quantity = num(block(line, qtyTag)) || 1;
    const net = num(block(line, "LineExtensionAmount"));
    const item = block(line, "Item");
    const name = text(block(item, "Name"));
    const description = text(block(item, "Description"));
    const cat = block(item, "ClassifiedTaxCategory");
    return {
      description: (name || description || "Item").slice(0, 500),
      quantity,
      unitCode: attr(qtyEl, "unitCode"),
      rate: Math.round((net / quantity) * 10000) / 10000,
      net: r2(net),
      vatPercent: num(block(cat, "Percent")),
      vatCategory: text(block(cat, "ID")),
    };
  });
  if (!lines.length) throw new Error("The e-invoice has no lines.");

  const tail = xml.slice(xml.lastIndexOf(`${lineTag}>`) > 0 ? xml.lastIndexOf(`${lineTag}>`) : 0);
  const totals = block(xml, "LegalMonetaryTotal") || block(tail, "LegalMonetaryTotal");
  // the first TaxTotal with subtotals is the document currency one (a second one may carry the accounting currency)
  const taxTotals = blocks(headOnly + tail, "TaxTotal");
  const taxBlock = taxTotals.find((t) => /TaxSubtotal/.test(t)) ?? taxTotals[0] ?? "";
  const vat = r2(num(block(taxBlock.replace(tagRe("TaxSubtotal"), ""), "TaxAmount")));
  const taxExclusive = num(block(totals, "TaxExclusiveAmount"));
  const taxInclusive = num(block(totals, "TaxInclusiveAmount"));
  const payable = text(block(totals, "PayableAmount"));
  return {
    kind,
    number,
    issueDate,
    currency,
    sellerName,
    sellerTrn,
    sellerPeppolId: endpoint(seller),
    buyerPeppolId: endpoint(buyer),
    lines,
    net: r2(taxExclusive || lines.reduce((s, l) => s + l.net, 0)),
    vat,
    total: r2(taxInclusive || taxExclusive + vat),
    payable: r2(payable ? num(payable) : taxInclusive || taxExclusive + vat),
    allowance: r2(num(block(totals, "AllowanceTotalAmount"))),
    charge: r2(num(block(totals, "ChargeTotalAmount"))),
    rounding: r2(num(block(totals, "PayableRoundingAmount"))),
  };
}

/** The UAE TRN of the seller as SJMR stores it (15 digits); the Peppol id carries only the first 10 (TIN). */
export const tinOf = (trn: string): string => String(trn || "").replace(/\D/g, "").slice(0, 10);

/** The draft a new purchase bill is filled from (same shape as a reviewed scanned bill). Credit notes are not bills. */
export function draftFromInbound(doc: InboundDoc): BillScanDraft {
  if (doc.kind !== "invoice") throw new Error("This is a supplier credit note. Record it as a debit note against the bill, not as a purchase bill.");
  return {
    vendor: doc.sellerName,
    reference: doc.number,
    date: /^\d{4}-\d{2}-\d{2}$/.test(doc.issueDate) ? doc.issueDate : "",
    total: String(doc.payable),
    tax: String(doc.vat),
    lines: doc.lines.map((l) => ({ description: l.description, quantity: String(l.quantity), rate: String(l.rate), amount: String(l.net) })),
  };
}

/** The original figures a purchase draft must match before it can be saved. */
export type InboundPurchaseAmounts = Pick<InboundDoc, "net" | "vat" | "rounding" | "payable">;

export function inboundAmountDifferences(expected: InboundPurchaseAmounts, actual: InboundPurchaseAmounts): string[] {
  const fields = [
    ["net", "net before VAT"],
    ["vat", "VAT"],
    ["rounding", "rounding"],
    ["payable", "payable"],
  ] as const;
  return fields.filter(([key]) => money(expected[key]) !== money(actual[key])).map(([, label]) => label);
}
