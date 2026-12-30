// Fix 468: a received supplier e-invoice (PINT AE) is read into a purchase bill draft.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildPintAe, type PintDoc, type PintLine } from "./tax/packs/ae/pint-ae.ts";
import { draftFromInbound, inboundAmountDifferences, parseInbound, tinOf, unwrapEnvelope } from "./einvoice-inbound.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const seller = { name: "Gulf Pumps Trading LLC", tradeName: "Gulf Pumps", trn: "100234567890003", address: "Office 12, Al Nahda Street", city: "Sharjah", emirate: "SHJ", legalId: "1234567", legalIdType: "TL", legalIdIssuer: "Sharjah Economic Development Department" };
const buyer = { name: "Our Company LLC", trn: "134567890123003", address: "Street 4", city: "Abu Dhabi", emirate: "AUH" };
const line = (name: string, qty: number, price: number, discount = 0): PintLine => {
  const gross = Math.round(qty * price * 100) / 100;
  return { name, description: name, quantity: qty, unitCode: "C62", gross, discount, vat: Math.round((gross - discount) * 5) / 100, ratePct: 5, category: "S", isService: false, hsCode: "84137000" };
};
const doc = (over: Partial<PintDoc> = {}): PintDoc => ({
  kind: "invoice", no: "GP-2026-0042", issueDate: "2026-11-20", issueTime: "09:30:00", dueDate: "2026-12-20", currency: "AED", paymentMeansCode: "30", payeeIban: "AE070331234567890123456",
  seller, buyer, lines: [line("Pump 1 HP", 2, 450), line("Valve & fitting <1in>", 10, 12.5, 5)], roundOff: 0, storedTotal: 1071, ...over,
});

test("an invoice made by the PINT AE builder is read back: number, date, seller, TRN, lines and totals", () => {
  const built = buildPintAe(doc());
  assert.deepEqual(built.problems, []);
  const r = parseInbound(built.xml);
  assert.equal(r.kind, "invoice");
  assert.equal(r.number, "GP-2026-0042");
  assert.equal(r.issueDate, "2026-11-20");
  assert.equal(r.currency, "AED");
  assert.equal(r.sellerName, "Gulf Pumps Trading LLC");
  assert.equal(r.sellerTrn, "100234567890003");
  assert.equal(r.sellerPeppolId, "0235:1002345678");
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[0].description, "Pump 1 HP");
  assert.equal(r.lines[0].quantity, 2);
  assert.equal(r.lines[0].net, 900);
  assert.equal(r.lines[1].description, "Valve & fitting <1in>", "escaped text comes back as written");
  assert.equal(r.lines[1].net, 120);
  assert.equal(r.lines[1].rate, 12);
  assert.equal(r.net, 1020);
  assert.equal(r.vat, 51);
  assert.equal(r.total, 1071);
  assert.equal(tinOf(r.sellerTrn), "1002345678");
});

test("a document inside its Peppol envelope is taken out first", () => {
  const inner = buildPintAe(doc()).xml.replace(/^<\?xml[^>]*\?>\s*/, "");
  const sbd = `<?xml version="1.0"?><StandardBusinessDocument xmlns="http://www.unece.org/cefact/namespaces/StandardBusinessDocumentHeader"><StandardBusinessDocumentHeader><HeaderVersion>1.0</HeaderVersion><Sender><Identifier>0235:1002345678</Identifier></Sender></StandardBusinessDocumentHeader>${inner}</StandardBusinessDocument>`;
  assert.match(unwrapEnvelope(sbd), /^<Invoice/);
  assert.equal(parseInbound(sbd).number, "GP-2026-0042");
});

test("the draft fills a purchase bill; a credit note is refused; unsafe or empty files are refused", () => {
  const d = draftFromInbound(parseInbound(buildPintAe(doc()).xml));
  assert.equal(d.reference, "GP-2026-0042");
  assert.equal(d.date, "2026-11-20");
  assert.equal(d.total, "1071");
  assert.equal(d.tax, "51");
  assert.equal(d.lines.length, 2);
  const cn = buildPintAe(doc({ kind: "credit-note", no: "GP-CN-1", billingRef: { no: "GP-2026-0042", date: "2026-11-20" }, creditReasonCode: "DL8.61.1.D" }));
  const parsed = parseInbound(cn.xml);
  assert.equal(parsed.kind, "credit-note");
  assert.throws(() => draftFromInbound(parsed), /debit note/);
  assert.throws(() => parseInbound(`<!DOCTYPE x [<!ENTITY a "b">]><Invoice/>`), /document type/);
  assert.throws(() => parseInbound(""), /empty/);
  assert.throws(() => parseInbound("<Order/>"), /not an e-invoice/);
});

test("a rounded supplier invoice keeps the original net, VAT, rounding and payable in the purchase review", () => {
  const rounded = line("Supply", 1, 238.10);
  const built = buildPintAe(doc({ lines: [rounded], roundOff: -0.01, storedTotal: 250 }));
  assert.deepEqual(built.problems, []);
  const original = parseInbound(built.xml);
  assert.deepEqual(
    { net: original.net, vat: original.vat, rounding: original.rounding, payable: original.payable },
    { net: 238.10, vat: 11.91, rounding: -0.01, payable: 250 },
  );
  assert.equal(draftFromInbound(original).total, "250");
  assert.deepEqual(inboundAmountDifferences(original, original), []);
  assert.deepEqual(inboundAmountDifferences(original, { ...original, vat: 11.90, rounding: 0 }), ["VAT", "rounding"]);
  assert.deepEqual(inboundAmountDifferences(original, { ...original, rounding: 0, payable: 250.01 }), ["rounding", "payable"]);
});

test("wiring: inbox actions are listed, the screen and the purchase form use them, migration and feature table exist", () => {
  const manifest = read("desktop/server-fns-manifest.mjs");
  for (const n of ["einvoice-inbox.listInbox", "einvoice-inbox.inboxDraft", "einvoice-inbox.inboxPdf", "einvoice-inbox.fetchInbox", "einvoice-inbox.setInboxStatus"]) assert.ok(manifest.includes(`"${n}"`), n);
  assert.match(read("src/routes/_authed/supplier-einvoices.tsx"), /Create purchase bill/);
  assert.match(read("src/components/purchase-form.tsx"), /inboxDraft/);
  assert.match(read("migrations/0123_einvoice_inbox.sql"), /einvoice_receive boolean not null default false/);
  assert.match(read("desktop/feature-schema.mjs"), /create table if not exists einvoice_inbox/);
  assert.match(read("src/lib/data-class.ts"), /"einvoice_inbox"/);
});
