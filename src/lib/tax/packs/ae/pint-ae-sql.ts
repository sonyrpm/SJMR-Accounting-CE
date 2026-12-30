import { readPartyDetails } from "../../../party-details.ts";
import type { Sql } from "../../../db.ts";
import { creditVatLines, invoiceVatLines, invoiceVatRate, expectedVatFils, filsOf, filsText, lineNetFils, savedFigureMismatches, wafeqInclusiveNetFils, wafeqRoundedCreditPrices, type VatLine } from "./einvoice-vat.ts";
import { unitCodeFor } from "./einvoice-data.ts";
import { buyerCountry, cleanBuyerType, cleanCreditReason, ibanProblem, normalizeIban } from "./einvoice-data.ts";
import { buildPintAe, dueDateFor, emirateCode, emirateInAddress, paymentMeansCode, uaeTime, type PintDoc, type PintLine, type PintParty, type PintResult } from "./pint-ae.ts";

/**
 * Fix 262: reads one saved invoice or credit note from the books and builds its PINT AE file. Plain SQL, no screen, no
 * server wrapper, so a test can run it on a real database. It changes nothing.
 */
const asStr = (v: unknown): string => (v == null ? "" : String(v));
const asNum = (v: unknown): number => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "0"));
  return Number.isFinite(n) ? n : 0;
};
const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const dateOf = (v: unknown): string => (v instanceof Date ? v.toISOString().slice(0, 10) : asStr(v).slice(0, 10));

/** Credit note reason text to the official reason code. The broad "consideration altered" reason is the fallback. */
export function creditReasonCode(text: unknown): string {
  const t = String(text ?? "").toLowerCase();
  if (/cancel/.test(t)) return "DL8.61.1.A";
  if (/volume/.test(t)) return "VD";
  if (/return|damag|defect|reject|wrong item|faulty/.test(t)) return "DL8.61.1.D";
  if (/error|mistake|wrong|incorrect|should not/.test(t)) return "DL8.61.1.E";
  if (/tax treatment|nature of the supply|zero rat|exempt/.test(t)) return "DL8.61.1.B";
  return "DL8.61.1.C";
}

async function sellerOf(sql: Sql): Promise<PintParty> {
  const s = (await sql.query<Record<string, unknown>>(
    "select company_name, legal_name, vat_trn, address, city, email, phone, trade_license_no, trade_license_type, trade_license_authority from settings where id = 'company'",
  ).catch(async () => sql.query<Record<string, unknown>>("select company_name, vat_trn, address from settings where id = 'company'")))[0] || {};
  const place = (await sql.query<Record<string, unknown>>("select name, code from places_of_supply where is_default = true limit 1").catch(() => []))[0];
  const emirate = emirateCode(place?.code) || emirateCode(place?.name) || emirateInAddress(s.address);
  const name = asStr(s.legal_name).trim() || asStr(s.company_name).trim();
  return {
    name,
    tradeName: asStr(s.company_name).trim() || name,
    trn: asStr(s.vat_trn),
    address: asStr(s.address).replace(/\s*[\r\n]+\s*/g, ", ").trim(),
    city: asStr(s.city).trim() || (emirate ? ({ AUH: "Abu Dhabi", AJM: "Ajman", DXB: "Dubai", FUJ: "Fujairah", RAK: "Ras Al Khaimah", SHJ: "Sharjah", UAQ: "Umm Al Quwain" } as Record<string, string>)[emirate] : ""),
    emirate,
    legalId: asStr(s.trade_license_no).trim(),
    legalIdType: asStr(s.trade_license_type).trim().toUpperCase(),
    legalIdIssuer: asStr(s.trade_license_authority).trim(),
    email: asStr(s.email).trim(),
    phone: asStr(s.phone).trim(),
  };
}

export { creditLineRate, creditVatLines, invoiceVatLines } from "./einvoice-vat.ts";

export type PintBuyer = PintParty & { buyerType: string; treatment: string };

async function buyerOf(sql: Sql, customerId: string, wafeq = false): Promise<PintBuyer> {
  const c = (await sql.query<Record<string, unknown>>(
    `select to_jsonb(c)->>'party_details' as party_details, to_jsonb(c)->>'buyer_type' as buyer_type, to_jsonb(c)->>'tax_treatment' as tax_treatment,
            c.name, c.trn, c.address, c.city, c.email, c.phone1, p.code as place_code, p.name as place_name
       from customers c left join places_of_supply p on p.id = c.place_of_supply_id where c.id = $1`,
    [customerId],
  ).catch(async () => sql.query<Record<string, unknown>>("select name, trn, address, email, phone1 from customers where id = $1", [customerId])))[0] || {};
  // Fix 629: the optional party details (country, registration, TIN, Peppol address) and the customer type for e-invoicing
  const details = readPartyDetails(c.party_details);
  const country = buyerCountry(details.country_code, c.tax_treatment);
  const regType = details.registration_type.trim().toUpperCase();
  const electronic = details.electronic_address.trim();
  const scheme = details.electronic_scheme.trim();
  const endpoint = electronic ? (/^\d{4}:/.test(electronic) ? electronic : `${/^\d{4}$/.test(scheme) ? scheme : "0235"}:${electronic}`) : "";
  // Fix 266: the emirate of the buyer's postal address is the one the city / address text names (Dubai in the city box = DXB), and
  // only when the text names none (or several) does the customer's place of supply decide.
  const emirate = country === "AE" ? emirateInAddress(`${asStr(c.city)} ${asStr(c.address)}`) || emirateCode(c.place_code) || emirateCode(c.place_name) : "";
  return {
    ...(wafeq ? { details } : {}),
    buyerType: cleanBuyerType(c.buyer_type),
    treatment: asStr(c.tax_treatment).trim().toLowerCase(),
    country,
    subdivision: details.subdivision.trim(),
    tin: details.tin.trim(),
    endpoint,
    legalId: details.registration_number.trim(),
    legalIdType: ["TL", "EID", "PAS", "CD"].includes(regType) ? regType : "",
    legalIdIssuer: details.registration_authority.trim(),
    name: asStr(c.name).trim(),
    trn: asStr(c.trn),
    address: asStr(c.address).replace(/\s*[\r\n]+\s*/g, ", ").trim(),
    city: asStr(c.city).trim() || (emirate ? ({ AUH: "Abu Dhabi", AJM: "Ajman", DXB: "Dubai", FUJ: "Fujairah", RAK: "Ras Al Khaimah", SHJ: "Sharjah", UAQ: "Umm Al Quwain" } as Record<string, string>)[emirate] : ""),
    emirate,
    email: asStr(c.email).trim(),
    phone: asStr(c.phone1).trim(),
  };
}

export type PintLoad = PintResult & { found: boolean; wafeqBody?: string };

const NOT_FOUND = (kind: string): PintLoad => ({ found: false, xml: "", fileName: "", uuid: "", problems: [`The ${kind} was not found.`], totals: { net: 0, tax: 0, payable: 0 } });

export async function loadPintAe(sql: Sql, kind: "invoice" | "credit-note", id: string, wafeq: boolean | "LIVE" = false, sellerEndpointTin?: string): Promise<PintLoad> {
  return kind === "invoice" ? loadInvoice(sql, id, wafeq, sellerEndpointTin) : loadCreditNote(sql, id, wafeq, sellerEndpointTin);
}

async function loadInvoice(sql: Sql, id: string, wafeq: boolean | "LIVE", sellerEndpointTin?: string): Promise<PintLoad> {
  const head = (await sql.query<Record<string, unknown>>("select * from invoices where id = $1", [id]))[0];
  if (!head) return NOT_FOUND("invoice");
  const early: string[] = [];
  const status = asStr(head.status).toUpperCase();
  if (["DRAFT", "CANCELLED", "VOID", "REVERSED"].includes(status)) early.push(`This invoice is ${status.toLowerCase()}. Only an issued invoice becomes an e-invoice.`);
  const vatKind = asStr(head.vat_kind || "STANDARD").toUpperCase();
  if (vatKind === "REVERSE") early.push("Reverse charge supplies are not built in this version of the e-invoice file.");
  const itemRows = await sql.query<Record<string, unknown>>(
    `select ii.id, ii.item_id, ii.description, ii.extra_desc, ii.quantity, ii.unit_price, ii.amount, ii.vat_amount, ii.tax_rate_value, ${wafeq ? "ii.unit_price_incl," : ""}
            coalesce(nullif(trim(ii.unit_label), ''), nullif(trim(it.unit), ''), '') as unit, it.is_service, it.hsn_code, it.name as item_name
       from invoice_items ii left join items it on it.id = ii.item_id
      where ii.invoice_id = $1 order by ii.sort_order, ii.id`,
    [id],
  ).catch(async () => sql.query<Record<string, unknown>>(
    `select ii.id, ii.item_id, ii.description, ii.extra_desc, ii.quantity, ii.unit_price, ii.amount, ii.vat_amount, null as tax_rate_value,
            coalesce(nullif(trim(ii.unit_label), ''), nullif(trim(it.unit), ''), '') as unit, it.is_service, null as hsn_code, it.name as item_name
       from invoice_items ii left join items it on it.id = ii.item_id where ii.invoice_id = $1 order by ii.sort_order, ii.id`,
    [id],
  ));
  const discount = asNum(head.discount);
  // Fix 470b: the file carries the SAVED line VAT; saved figures that do not agree are reported, never corrected
  let vatLines: VatLine[] = [];
  try {
    vatLines = invoiceVatLines(itemRows.map((r) => ({ amount: asNum(r.amount), vat: asNum(r.vat_amount), ratePct: invoiceVatRate(vatKind, head.vat_rate_pct, r.tax_rate_value) })), discount, vatKind);
  } catch {
    early.push("The tax of this invoice could not be split over its lines. Save the invoice again and try once more.");
  }
  early.push(...savedFigureMismatches({
    document: `Invoice ${asStr(head.invoice_no)}`,
    lines: itemRows.map((r) => ({ quantity: r.quantity, unitPrice: r.unit_price, net: r.amount, vat: r.vat_amount })),
    checkLineNet: true,
    headerVat: head.vat_amount,
  }));
  const lines: PintLine[] = itemRows.map((r, i) => {
    const v = vatLines[i] || { gross: r2(asNum(r.amount)), discount: 0, vat: 0, ratePct: 0, category: "Z" as const };
    const text = asStr(r.description).trim();
    const extra = asStr(r.extra_desc).replace(/\s*[\r\n]+\s*/g, " ").trim();
    return {
      name: text || asStr(r.item_name),
      description: extra ? `${text} - ${extra}` : text,
      quantity: asNum(r.quantity),
      unitCode: unitCodeFor(r.unit).code,
      gross: v.gross,
      discount: v.discount,
      vat: v.vat,
      ratePct: v.ratePct,
      category: v.category,
      isService: r.is_service === true || !r.item_id,
      hsCode: asStr(r.hsn_code).trim(),
      typed: !r.item_id,
    };
  });
  // Fix 266: the company IBAN (Settings > E-invoicing). A bad one is named, never silently dropped.
  const iban = normalizeIban((await sql.query<{ einvoice_iban: string | null }>("select einvoice_iban from settings where id = 'company'").catch(() => []))[0]?.einvoice_iban);
  const ibanBad = iban ? ibanProblem(iban) : "";
  const ibanOk = Boolean(iban) && !ibanBad;
  if (ibanBad) early.push(`The IBAN in Settings is not valid: ${ibanBad}`);
  // The invoice posts to receivables when Paid now creates a separate receipt. Its XML uses the payment method on that receipt.
  const buyer = await buyerOf(sql, asStr(head.customer_id), Boolean(wafeq));
  const paidNowReceipt = head.paid_now_receipt_id
    ? (await sql.query<{ payment_method: string }>("select payment_method from receipts where id = $1 and invoice_id = $2", [head.paid_now_receipt_id, id]))[0]
    : undefined;
  const doc: PintDoc = {
    kind: "invoice",
    no: asStr(head.invoice_no),
    issueDate: dateOf(head.invoice_date),
    issueTime: uaeTime(head.created_at),
    dueDate: dueDateFor(dateOf(head.invoice_date), head.payment_terms || head.terms),
    currency: "AED",
    buyerReference: asStr(head.po_no),
    paymentMeansCode: paymentMeansCode(paidNowReceipt?.payment_method || head.payment_method, ibanOk),
    payeeIban: ibanOk ? iban : undefined,
    paymentTerms: asStr(head.payment_terms || head.terms),
    seller: await sellerOf(sql),
    sellerEndpointTin,
    buyer: buyer,
    lines,
    roundOff: r2(asNum(head.round_off_amount)),
    storedTotal: r2(asNum(head.total_amount)),
    ...(await scopeOf(sql, buyer, vatKind)),
  };
  return wafeq ? wafeqDocument(doc, itemRows, id, early) : finish(doc, early);
}

async function loadCreditNote(sql: Sql, id: string, wafeq: boolean | "LIVE", sellerEndpointTin?: string): Promise<PintLoad> {
  const head = (await sql.query<Record<string, unknown>>("select * from credit_notes where id = $1", [id]))[0];
  if (!head) return NOT_FOUND("credit note");
  const early: string[] = [];
  const linked = head.invoice_id
    ? (await sql.query<Record<string, unknown>>("select invoice_no, invoice_date, vat_kind, vat_rate_pct, einvoice_provider, einvoice_entry_id from invoices where id = $1", [asStr(head.invoice_id)]))[0]
    : undefined;
  const linkedKind = asStr(linked?.vat_kind || "STANDARD").toUpperCase();
  if (linkedKind === "REVERSE") early.push("The invoice this credit note corrects is reverse charge. That kind of e-credit note is not built in this version.");
  const rows = await sql.query<Record<string, unknown>>(
    `select cni.id, cni.item_id, cni.description, cni.extra_desc, cni.quantity, cni.unit_price, cni.amount, cni.vat_amount,
            coalesce(nullif(trim(it.unit), ''), '') as unit, it.is_service, it.hsn_code
       from credit_note_items cni left join items it on it.id = cni.item_id
      where cni.credit_note_id = $1 order by cni.sort_order, cni.id`,
    [id],
  ).catch(async () => sql.query<Record<string, unknown>>(
    `select cni.id, cni.item_id, cni.description, cni.extra_desc, cni.quantity, cni.unit_price, cni.amount, cni.vat_amount,
            coalesce(nullif(trim(it.unit), ''), '') as unit, it.is_service, null as hsn_code
       from credit_note_items cni left join items it on it.id = cni.item_id where cni.credit_note_id = $1 order by cni.sort_order, cni.id`,
    [id],
  ).catch(() => []));
  const linkedRate = linked?.vat_rate_pct == null ? null : asNum(linked.vat_rate_pct);
  const vatLines = creditVatLines(rows.map((r) => ({ amount: asNum(r.amount), vat: asNum(r.vat_amount) })), linkedRate, linkedKind === "EXEMPT");
  // Fix 470b: a credit note line may be an amount only (a price correction) or carry the fitted remainder, so only its VAT is
  // checked against the saved VAT of the note; the lines against the total are checked by the file check
  early.push(...savedFigureMismatches({
    document: `Credit note ${asStr(head.credit_note_no)}`,
    lines: rows.map((r) => ({ quantity: r.quantity, unitPrice: r.unit_price, net: r.amount, vat: r.vat_amount })),
    checkLineNet: false,
    headerVat: rows.length ? head.vat_amount : 0,
  }));
  const lines: PintLine[] = rows.map((r, i) => {
    const v = vatLines[i];
    const text = asStr(r.description).trim();
    const extra = asStr(r.extra_desc).replace(/\s*[\r\n]+\s*/g, " ").trim();
    return {
      name: text,
      description: extra ? `${text} - ${extra}` : text,
      quantity: asNum(r.quantity) || 1,
      unitCode: unitCodeFor(r.unit).code,
      gross: v.gross,
      discount: v.discount,
      vat: v.vat,
      ratePct: v.ratePct,
      category: v.category,
      isService: r.is_service === true || !r.item_id,
      hsCode: asStr(r.hsn_code).trim(),
      typed: !r.item_id,
    };
  });
  const noteBuyer = await buyerOf(sql, asStr(head.customer_id), Boolean(wafeq));
  const doc: PintDoc = {
    kind: "credit-note",
    no: asStr(head.credit_note_no),
    issueDate: dateOf(head.credit_date),
    issueTime: uaeTime(head.created_at),
    dueDate: "",
    currency: "AED",
    paymentMeansCode: "30",
    seller: await sellerOf(sql),
    sellerEndpointTin,
    buyer: noteBuyer,
    lines,
    roundOff: r2(asNum(head.round_off_amount)),
    storedTotal: r2(asNum(head.amount)),
    ...(await scopeOf(sql, noteBuyer, linkedKind === "EXEMPT" ? "EXEMPT" : lines.length && lines.every((l) => l.category === "Z") ? "ZERO" : "STANDARD")),
    billingRef: linked ? { no: asStr(linked.invoice_no), date: dateOf(linked.invoice_date) } : undefined,
    creditReasonCode: cleanCreditReason(head.einvoice_reason_code) || creditReasonCode(head.reason), // Fix 630: the chosen code wins
  };
  return wafeq ? wafeqDocument(doc, rows, id, early, linked, wafeq === "LIVE") : finish(doc, early);
}

/**
 * Fix 629: the e-invoicing scope of one document. A zero-rated sale to a buyer abroad is an export (transaction type 00000001); the
 * zero rating itself is the user's statement that the export conditions are met (guidelines 18.3.2: never the buyer's place alone).
 * An exempt document carries the company's exemption reason code.
 */
async function scopeOf(sql: Sql, buyer: PintBuyer, vatKind: string): Promise<Pick<PintDoc, "buyerType" | "exportSale" | "exemptReason">> {
  const reason = vatKind === "EXEMPT"
    ? asStr((await sql.query<{ einvoice_exempt_reason: string | null }>("select to_jsonb(s)->>'einvoice_exempt_reason' as einvoice_exempt_reason from settings s where id = 'company'").catch(() => []))[0]?.einvoice_exempt_reason).trim().toUpperCase()
    : "";
  const abroad = (buyer.country || "AE") !== "AE";
  return { buyerType: buyer.buyerType, exportSale: abroad && vatKind === "ZERO", exemptReason: reason };
}

function finish(doc: PintDoc, early: string[]): PintLoad {
  const built = buildPintAe(doc);
  if (early.length) return { ...built, found: true, xml: "", problems: [...early, ...built.problems] };
  return { ...built, found: true };
}

/** Wafeq calculates totals from JSON. Refuse any price basis that cannot reproduce the posted books. */
function wafeqDocument(doc: PintDoc, rows: Record<string, unknown>[], id: string, errors: string[], linked?: Record<string, unknown>, live = false): PintLoad {
  const result = finish(doc, errors);
  const problems = [...result.problems];
  const roundedCreditPrices = doc.kind === "credit-note" && filsOf(doc.roundOff) !== 0n
    ? wafeqRoundedCreditPrices(doc.lines, filsOf(doc.storedTotal))
    : null;
  const inclusive = Boolean(roundedCreditPrices) || (rows.length > 0 && rows.every(row => row.unit_price_incl != null));
  if (!inclusive && rows.some(row => row.unit_price_incl != null)) problems.push("Wafeq requires a single price basis for all lines.");
  if (!doc.buyer.trn || !doc.buyer.emirate) problems.push("Enter the buyer VAT registration and emirate for this Sandbox workflow.");
  const groups = new Map<number, { net: bigint; vat: bigint }>();
  let quoted = 0n;
  const lines = doc.lines.map((line, index) => {
    const row = rows[index];
    const savedPrice = Number(inclusive ? row.unit_price_incl : row.unit_price);
    // Credit-note posting can fit a remainder onto the last line without changing its stored unit rate.
    const price = roundedCreditPrices?.[index] ?? (
      doc.kind === "credit-note" && !inclusive && lineNetFils(line.quantity, savedPrice) !== filsOf(line.gross)
        ? line.gross / line.quantity
        : savedPrice
    );
    const amount = lineNetFils(line.quantity, price);
    const net = inclusive ? wafeqInclusiveNetFils(line.quantity, price, line.ratePct) : amount;
    if (!Number.isFinite(price) || net !== filsOf(line.gross) || (inclusive && line.discount)) {
      problems.push(`Check the saved price and discount on line ${index + 1} before submitting to Wafeq.`);
    }
    quoted += amount;
    const group = groups.get(line.ratePct) || { net: 0n, vat: 0n };
    group.net += net - filsOf(line.discount);
    group.vat += filsOf(line.vat);
    groups.set(line.ratePct, group);
    return { description: line.description || line.name, quantity: line.quantity, unit_price: price,
      tax_category: line.category, tax_percent: line.ratePct,
      ...(line.discount ? { discounts: [{ amount: line.discount.toFixed(2), reason: "Discount" }] } : {}) };
  });
  let totalWithVat = 0n;
  for (const [rate, group] of groups) {
    const tax = expectedVatFils(group.net, rate);
    if (tax !== group.vat) problems.push(`For the ${rate}% VAT group, SJMR posted AED ${filsText(group.vat)} and Wafeq calculates AED ${filsText(tax)} on AED ${filsText(group.net)} net.`);
    totalWithVat += group.net + tax;
  }
  const payable = inclusive ? quoted : totalWithVat;
  const posted = filsOf(doc.storedTotal);
  if (payable !== posted) problems.push(`SJMR posted AED ${filsText(posted)} payable and Wafeq calculates AED ${filsText(payable)}. The amounts must match before submission.`);
  let reference = {};
  if (doc.kind === "credit-note" && doc.creditReasonCode !== "VD") {
    const originalProvider = linked?.einvoice_provider;
    if (originalProvider === (live ? "wafeq_live" : "wafeq") && linked?.einvoice_entry_id) {
      reference = { previous_invoice_source: "ap", previous_document_id: linked.einvoice_entry_id };
    } else if (doc.billingRef && originalProvider !== "wafeq" && originalProvider !== "wafeq_live") {
      reference = { previous_invoice_source: "external", previous_invoice_number: doc.billingRef.no, previous_invoice_issue_date: doc.billingRef.date };
    }
    else problems.push("Select a credit note original with a confirmed invoice reference.");
  }
  const details = doc.buyer.details;
  const tin = details?.tin || "";
  if (tin && !/^[0-9]{10}$/.test(tin)) problems.push("The saved UAE buyer TIN must have ten digits.");
  if (details?.country_code && details.country_code.toUpperCase() !== "AE") problems.push("This Sandbox workflow supports domestic UAE buyers.");
  if (details?.electronic_address && ![tin, "0235:" + tin].includes(details.electronic_address)) problems.push("Verify the buyer TIN and electronic address in Customers.");
  if (details?.electronic_scheme && details.electronic_scheme !== "0235") problems.push("Verify the UAE buyer electronic address scheme in Customers.");
  if (["48", "54", "55"].includes(doc.paymentMeansCode)) problems.push("Wafeq card payments require card network and account suffix details.");
  const customer = { name: details?.legal_name || doc.buyer.name, vat_number: doc.buyer.trn,
    ...(tin ? { id: "0235:" + tin } : {}),
    address: { street: doc.buyer.address, city: doc.buyer.city, country: "AE", country_subentity: doc.buyer.emirate } };
  const body = { ...reference, ...(doc.kind === "invoice" ? { invoice_number: doc.no, due_date: doc.dueDate } : { credit_note_number: doc.no, credit_note_reason_code: doc.creditReasonCode }),
    issue_date: doc.issueDate, source_id: doc.kind + "-" + id, customer, tax_amount_type: inclusive ? "TAX_INCLUSIVE" : "TAX_EXCLUSIVE", line_items: lines };
  return { ...result, problems, wafeqBody: problems.length ? undefined : JSON.stringify(body) };
}
