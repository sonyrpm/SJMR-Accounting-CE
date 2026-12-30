// Fix 629: UAE e-invoicing scope per MoF guidelines V2.1 - business customers without a TRN are e-invoiced (6.1-6.2), exports
// (18.3.3, transaction type 00000001, buyer 0235:9900000099), exempt supplies (category E, type 480 / 81), the e-invoice archive (5.4).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildPintAe, buyerEndpoint, documentTypeCode, pintProblems, type PintDoc, type PintLine } from "./tax/packs/ae/pint-ae.ts";
import { buyerCountry, buyerInScope, cleanBuyerType, isExemptionReason } from "./tax/packs/ae/einvoice-data.ts";
import { b2cNotice, einvoiceAppliesTo } from "./einvoice-b2c.ts";
import { crc32, zipStore } from "./zip-store.ts";

const seller = { name: "Al Noor Trading LLC", tradeName: "Al Noor", trn: "100234567890003", address: "Office 12, Al Nahda Street", city: "Sharjah", emirate: "SHJ", legalId: "1234567", legalIdType: "TL", legalIdIssuer: "Sharjah Economic Development Department" };
const buyer = { name: "Noor Electronics", trn: "134567890123003", address: "Street 4", city: "Abu Dhabi", emirate: "AUH" };
const abroad = { name: "Export Traders Pty", trn: "", address: "1 George St", city: "Perth", emirate: "", country: "AU", subdivision: "WA" };
const line = (cat: "S" | "Z" | "E" = "S"): PintLine => ({ name: "Item A", description: "Item A", quantity: 100, unitCode: "C62", gross: 1000, discount: 0, vat: cat === "S" ? 50 : 0, ratePct: cat === "S" ? 5 : 0, category: cat, isService: false, hsCode: "85171200" });
const doc = (over: Partial<PintDoc> = {}): PintDoc => ({ kind: "invoice", no: "INV-1", issueDate: "2026-12-07", issueTime: "09:30:00", dueDate: "2027-01-06", currency: "AED", paymentMeansCode: "30", payeeIban: "AE070331234567890123456", seller, buyer, lines: [line()], roundOff: 0, storedTotal: 1050, rulesOn: "2026-12-07", ...over });

test("scope: a customer marked Business is e-invoiced without a TRN; Consumer never; not chosen keeps the TRN rule", () => {
  assert.equal(buyerInScope("", "business"), true);
  assert.equal(buyerInScope("100234567890003", "consumer"), false);
  assert.equal(buyerInScope("100234567890003", ""), true);
  assert.equal(buyerInScope("", null), false);
  assert.equal(einvoiceAppliesTo("", "BUSINESS"), true);
  assert.equal(cleanBuyerType("other"), "");
  assert.match(b2cNotice("Ali", "invoice"), /Customer type \(e-invoicing\)" to Business/);
  assert.match(b2cNotice("Ali", "invoice", "consumer"), /marked as a consumer/);
});

test("country: party details code wins; an outside-UAE treatment without a code is unknown abroad", () => {
  assert.equal(buyerCountry("au", ""), "AU");
  assert.equal(buyerCountry("", "non_gcc"), "--");
  assert.equal(buyerCountry("", "gcc_vat_registered"), "--");
  assert.equal(buyerCountry("", "vat_registered"), "AE");
  assert.equal(isExemptionReason("dl8.46.2"), true);
  assert.equal(isExemptionReason("DL8.46.9"), false);
});

test("a business without a TRN goes to 0235:9900000098 with its registration number, or to its own TIN", () => {
  const noTrn = doc({ buyerType: "business", buyer: { ...buyer, trn: "", legalId: "CN-1234567", legalIdType: "TL", legalIdIssuer: "Abu Dhabi DED" } });
  assert.deepEqual(buyerEndpoint(noTrn), { scheme: "0235", id: "9900000098", predefined: true });
  const r = buildPintAe(noTrn);
  assert.deepEqual(r.problems, []);
  assert.match(r.xml, /<cbc:EndpointID schemeID="0235">9900000098<\/cbc:EndpointID>\s*<cac:PartyIdentification>\s*<cbc:ID>CN-1234567<\/cbc:ID>/);
  assert.equal((r.xml.match(/<cac:PartyTaxScheme>/g) || []).length, 1, "only the seller carries a VAT number");
  assert.equal(buyerEndpoint(doc({ buyer: { ...buyer, trn: "", tin: "1345678901" } })).id, "1345678901");
  assert.match(pintProblems(doc({ buyerType: "business", buyer: { ...buyer, trn: "" } })).join(" "), /trade licence \(or other registration\) number/);
  assert.match(pintProblems(doc({ buyer: { ...buyer, trn: "" } })).join(" "), /set "Customer type \(e-invoicing\)" to Business/);
  assert.match(pintProblems(doc({ buyerType: "consumer" })).join(" "), /consumer sale is not e-invoiced/);
});

test("export: transaction type 00000001, buyer 0235:9900000099 abroad, delivery address, zero rated only", () => {
  const exp = doc({ exportSale: true, buyer: abroad, lines: [line("Z")], storedTotal: 1000 });
  const r = buildPintAe(exp);
  assert.deepEqual(r.problems, []);
  assert.match(r.xml, /<cbc:ProfileExecutionID>00000001<\/cbc:ProfileExecutionID>/);
  assert.match(r.xml, /<cbc:EndpointID schemeID="0235">9900000099<\/cbc:EndpointID>/);
  assert.match(r.xml, /<cac:Delivery>[\s\S]*<cbc:IdentificationCode>AU<\/cbc:IdentificationCode>[\s\S]*<\/cac:Delivery>/);
  assert.match(pintProblems({ ...exp, lines: [line("S")], storedTotal: 1050 }).join(" "), /must be zero rated/);
  assert.match(pintProblems({ ...exp, buyer: { ...abroad, subdivision: "" } }).join(" "), /region or state/);
  assert.match(pintProblems({ ...exp, buyer: { ...abroad, country: "--" } }).join(" "), /country is not known/);
  assert.match(pintProblems(doc({ buyer: abroad, lines: [line("Z")], storedTotal: 1000 })).join(" "), /make it an export/);
});

test("exempt: category E without a rate, the reason code, type 480 (invoice) and 81 (credit note), buyer registration needed", () => {
  const reg = { ...buyer, legalId: "112345679000001", legalIdType: "TL", legalIdIssuer: "Abu Dhabi DED" };
  const ex = doc({ exemptReason: "DL8.46.2", buyer: reg, lines: [line("E")], storedTotal: 1000 });
  assert.equal(documentTypeCode(ex), "480");
  assert.equal(documentTypeCode({ ...ex, kind: "credit-note" }), "81");
  assert.equal(documentTypeCode(doc()), "380");
  const r = buildPintAe(ex);
  assert.deepEqual(r.problems, []);
  assert.match(r.xml, /<cbc:InvoiceTypeCode>480<\/cbc:InvoiceTypeCode>/);
  assert.match(r.xml, /<cbc:ID>E<\/cbc:ID>\s*<cbc:TaxExemptionReasonCode>DL8\.46\.2<\/cbc:TaxExemptionReasonCode>/);
  assert.doesNotMatch(r.xml, /<cbc:ID>E<\/cbc:ID>\s*<cbc:Percent>/);
  assert.match(pintProblems({ ...ex, exemptReason: "" }).join(" "), /exemption reason/);
  assert.match(pintProblems({ ...ex, buyer }).join(" "), /legal registration/);
});

test("zip: stored files, correct CRC and signatures", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const z = zipStore([{ name: "invoices/A.xml", content: "<x/>" }, { name: "index.csv", content: "a,b\r\n" }]);
  const v = new DataView(z.buffer);
  assert.equal(v.getUint32(0, true), 0x04034b50);
  assert.equal(v.getUint32(z.length - 22, true), 0x06054b50);
  assert.equal(v.getUint16(z.length - 22 + 10, true), 2);
});

test("wiring: archive kept on send and on mark-as-sent; the archive action is read-only and listed; the screens", () => {
  const server = readFileSync(new URL("./server/ae-einvoice.ts", import.meta.url), "utf8");
  assert.equal((server.match(/await archiveEInvoice\(sql, kind, id,/g) || []).length, 3);
  assert.match(server, /name: "ae-einvoice\.einvoiceArchive"/);
  assert.match(readFileSync(new URL("../../desktop/server-fns-manifest.mjs", import.meta.url), "utf8"), /"ae-einvoice\.einvoiceArchive"/);
  assert.match(readFileSync(new URL("../routes/_authed/customers.tsx", import.meta.url), "utf8"), /Customer type \(e-invoicing\)/);
  assert.match(readFileSync(new URL("../routes/_authed/settings.tsx", import.meta.url), "utf8"), /aria-label="Exemption reason"/);
  assert.match(readFileSync(new URL("../routes/_authed/e-invoicing.tsx", import.meta.url), "utf8"), /<EInvoiceArchiveCard \/>/);
});
