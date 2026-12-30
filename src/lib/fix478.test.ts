/**
 * Fix 478: the UAE e-invoice file is built for PINT AE 1.0.5 (UAE Peppol Authority, released 2026-11-17, mandatory
 * 2026-12-03). The identifiers are unchanged in 1.0.5, so until 2026-12-02 the file must also pass 1.0.4; from
 * 2026-12-03 the 1.0.5 rules decide (Change 6: ibr-185-ae removed, the service code BTAE-17 is optional).
 * Each 1.0.5 change that touches what this program writes has a check here; the official Schematron itself is run on
 * the sample files outside the test list (it needs Java).
 * Optional: PINT_AE_VALIDATION_DIR as in fix470b.test.ts, with the official v104 and v105 packages, runs the files of this test
 * through the UBL 2.1 XSD and both Schematron layers of each release.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPintAe, pintProblems, type PintDoc, type PintLine } from "./tax/packs/ae/pint-ae.ts";
import {
  PINT_AE_105_FROM,
  PINT_AE_CUSTOMIZATION_ID,
  PINT_AE_PROFILE_ID,
  pintAeVersionOn,
  serviceCodeRequired,
  uaeDate,
} from "./tax/packs/ae/pint-ae-version.ts";

const seller = { name: "Al Noor Trading LLC", tradeName: "Al Noor", trn: "100234567890003", address: "Office 12, Al Nahda Street", city: "Sharjah", emirate: "SHJ", legalId: "1234567", legalIdType: "TL", legalIdIssuer: "Sharjah Economic Development Department" };
const buyer = { name: "Noor Electronics", trn: "134567890123003", address: "Street 4", city: "Abu Dhabi", emirate: "AUH" };
const goods = (over: Partial<PintLine> = {}): PintLine => ({ name: "Router", description: "Router", quantity: 1, unitCode: "C62", gross: 100, discount: 0, vat: 5, ratePct: 5, category: "S", isService: false, hsCode: "85171200", ...over });
function doc(over: Partial<PintDoc> = {}, kind: PintDoc["kind"] = "invoice"): PintDoc {
  const lines = over.lines || [goods()];
  return {
    kind, no: kind === "invoice" ? "INV-478" : "CN-478", issueDate: "2026-11-25", issueTime: "10:00:00", dueDate: "2026-11-25", currency: "AED",
    paymentMeansCode: "10", seller, buyer, lines, roundOff: 0,
    storedTotal: Math.round(lines.reduce((a, l) => a + l.gross - l.discount + l.vat, 0) * 100) / 100, rulesOn: "2026-12-03",
    ...(kind === "credit-note" ? { billingRef: { no: "INV-478", date: "2026-11-25" }, creditReasonCode: "DL8.61.1.D" } : {}),
    ...over,
  };
}
const count = (xml: string, re: RegExp) => (xml.match(re) || []).length;

test("1.0.5 keeps the 1.0.4 identifiers, and the file carries them", () => {
  assert.equal(PINT_AE_CUSTOMIZATION_ID, "urn:peppol:pint:billing-1@ae-1");
  assert.equal(PINT_AE_PROFILE_ID, "urn:peppol:bis:billing");
  for (const kind of ["invoice", "credit-note"] as const) {
    const r = buildPintAe(doc({}, kind));
    assert.deepEqual(r.problems, []);
    assert.match(r.xml, /<cbc:CustomizationID>urn:peppol:pint:billing-1@ae-1<\/cbc:CustomizationID>/);
    assert.match(r.xml, /<cbc:ProfileID>urn:peppol:bis:billing<\/cbc:ProfileID>/);
  }
});

test("the 1.0.5 rules decide from 2026-12-03, UAE date", () => {
  assert.equal(PINT_AE_105_FROM, "2026-12-03");
  assert.equal(pintAeVersionOn("2026-12-02"), "1.0.4");
  assert.equal(pintAeVersionOn("2026-12-03"), "1.0.5");
  assert.equal(pintAeVersionOn("2027-01-01"), "1.0.5");
  assert.equal(pintAeVersionOn("not a date"), "1.0.4", "an unreadable date keeps the stricter rules");
  // 20:00 UTC on 2 Dec is midnight in the UAE
  assert.equal(uaeDate(Date.parse("2026-12-02T19:59:59Z")), "2026-12-02");
  assert.equal(uaeDate(Date.parse("2026-12-02T20:00:00Z")), "2026-12-03");
  assert.equal(serviceCodeRequired("2026-12-02"), true);
  assert.equal(serviceCodeRequired("2026-12-03"), false);
});

test("Change 6: a service without a service code is refused under 1.0.4 and built under 1.0.5 (ibr-185-ae removed)", () => {
  const repair = goods({ name: "Repair", description: "Repair", isService: true, hsCode: "", unitCode: "E48" });
  const before = pintProblems(doc({ lines: [repair], rulesOn: "2026-12-02" }));
  assert.equal(before.length, 1);
  assert.match(before[0], /service without a service code.*From 2026-12-03 \(PINT AE 1\.0\.5\) the service code is optional/);
  const after = buildPintAe(doc({ lines: [repair], rulesOn: "2026-12-03" }));
  assert.deepEqual(after.problems, []);
  assert.doesNotMatch(after.xml, /AdditionalItemIdentification/);
  assert.match(after.xml, /<cbc:CommodityCode>S<\/cbc:CommodityCode>/, "the item type (BTAE-13) is still Services");
  // a service code that is there is still written, as SAC
  const coded = buildPintAe(doc({ lines: [goods({ isService: true, hsCode: "998713", unitCode: "E48" })] }));
  assert.match(coded.xml, /<cbc:ID schemeID="SAC">998713<\/cbc:ID>/);
  // a hand-typed line is still refused: it has no item type at all (Fix 270)
  const typed = pintProblems(doc({ lines: [goods({ typed: true, isService: true, hsCode: "" })] }));
  assert.match(typed.join(" "), /hand-typed/);
});

test("Change 2: ibr-128-ae now checks the Seller and Buyer addresses; only the seven emirate codes are written", () => {
  const ok = buildPintAe(doc());
  assert.equal(count(ok.xml, /<cbc:CountrySubentity>(AUH|DXB|SHJ|UAQ|FUJ|AJM|RAK)<\/cbc:CountrySubentity>/g), 2);
  assert.match(pintProblems(doc({ seller: { ...seller, emirate: "DUBAI" } })).join(" "), /Your company emirate "DUBAI" is not one of the seven emirate codes/);
  assert.match(pintProblems(doc({ buyer: { ...buyer, emirate: "XX" } })).join(" "), /Noor Electronics: the emirate "XX" is not one of the seven/);
});

test("Change 18: the legal registration type is TL, EID, PAS or CD (CL is no longer accepted)", () => {
  assert.match(pintProblems(doc({ seller: { ...seller, legalIdType: "CL" } })).join(" "), /trade licence type "CL" is not one of TL, EID, PAS or CD/);
  assert.match(pintProblems(doc({ buyer: { ...buyer, legalId: "778", legalIdType: "CL" } })).join(" "), /registration type "CL" is not one of TL, EID, PAS or CD/);
  for (const t of ["TL", "EID", "PAS", "CD"]) {
    const issuer = t === "PAS" ? "AE" : seller.legalIdIssuer;
    assert.deepEqual(pintProblems(doc({ seller: { ...seller, legalIdType: t, legalIdIssuer: issuer } })), [], t);
  }
});

test("Change 3 and 20: the buyer electronic address is the ten digit TIN beginning with 1", () => {
  const r = buildPintAe(doc());
  const ends = [...r.xml.matchAll(/<cbc:EndpointID schemeID="0235">([^<]*)<\/cbc:EndpointID>/g)].map((m) => m[1]);
  assert.equal(ends.length, 2);
  for (const e of ends) assert.match(e, /^1\d{9}$/);
});

test("Change 17: a credit note carries exactly one credit note reason code (ibr-198-ae)", () => {
  const r = buildPintAe(doc({}, "credit-note"));
  assert.deepEqual(r.problems, []);
  assert.equal(count(r.xml, /<cac:DiscrepancyResponse>/g), 1);
  assert.equal(count(r.xml, /<cbc:ResponseCode>/g), 1);
});

test("Change 19: every document carries the Seller VAT identifier (ibr-177-ae)", () => {
  const r = buildPintAe(doc());
  const supplier = r.xml.split("<cac:AccountingSupplierParty>")[1].split("</cac:AccountingSupplierParty>")[0];
  assert.match(supplier, /<cac:PartyTaxScheme>\s*<cbc:CompanyID>100234567890003<\/cbc:CompanyID>\s*<cac:TaxScheme>\s*<cbc:ID>VAT<\/cbc:ID>/);
  assert.match(pintProblems(doc({ seller: { ...seller, trn: "" } })).join(" "), /Your company TRN/);
});

test("Change 14: every line has exactly one Line VAT information with a category code (ibr-123-ae, ibr-145-ae)", () => {
  const r = buildPintAe(doc({ lines: [goods(), goods({ name: "Cable", gross: 50, vat: 0, ratePct: 0, category: "Z" }), goods({ gross: 200, discount: 10, vat: 9.5 })] }));
  assert.deepEqual(r.problems, []);
  const lines = r.xml.split("<cac:InvoiceLine>").slice(1);
  assert.equal(lines.length, 3);
  for (const l of lines) {
    assert.equal(count(l, /<cac:ClassifiedTaxCategory>/g), 1);
    assert.match(l, /<cac:ClassifiedTaxCategory>\s*<cbc:ID>(S|Z)<\/cbc:ID>/);
  }
});

test("Change 24: line net amounts keep the saved figure (347.5 x 0.35 = 121.63 is within the exact 0.02 rule)", () => {
  const r = buildPintAe(doc({ lines: [goods({ quantity: 347.5, unitCode: "KGM", gross: 121.63, vat: 6.08 })] }));
  assert.deepEqual(r.problems, []);
  assert.match(r.xml, /<cbc:LineExtensionAmount currencyID="AED">121\.63<\/cbc:LineExtensionAmount>/);
  const price = Number(/<cbc:PriceAmount currencyID="AED">([^<]*)</.exec(r.xml)![1]);
  assert.ok(Math.abs(347.5 * price - 121.63) <= 0.02);
});

test("Changes 1, 4, 5, 7, 8, 13: the file writes none of the parts these changes touch", () => {
  for (const kind of ["invoice", "credit-note"] as const) {
    const xml = buildPintAe(doc({ lines: [goods(), goods({ category: "Z", ratePct: 0, vat: 0 })] }, kind)).xml;
    assert.doesNotMatch(xml, /InvoicePeriod/, "Change 1: no Frequency of billing");
    assert.doesNotMatch(xml, /<cbc:ID>(N|Ν|AE|E|O)<\/cbc:ID>\s*<cbc:Percent>/, "Changes 4, 8, 13: only S and Z categories");
    assert.doesNotMatch(xml, /<cbc:(Invoice|CreditNote)TypeCode>(480|81)</, "Change 5: no out of scope type codes");
    assert.doesNotMatch(xml, /NatureCode/, "Change 7: no reverse charge goods type");
    const head = xml.split(/<cac:(Invoice|CreditNote)Line>/)[0];
    assert.doesNotMatch(head, /<cac:AllowanceCharge>/, "Changes 8, 13: no document level allowance or charge");
  }
});

test("PINT General 1.1.4 (under 1.0.5): one document-currency TaxTotal, one seller VAT scheme, totals with at most 2 decimals", () => {
  for (const kind of ["invoice", "credit-note"] as const) {
    const xml = buildPintAe(doc({ lines: [goods({ gross: 10.1, vat: 0.51 }), goods({ gross: 33.33, vat: 1.67 })], roundOff: 0.01, storedTotal: 45.62 }, kind)).xml;
    assert.ok(xml, `${kind}: ${buildPintAe(doc({}, kind)).problems.join(" | ")}`);
    // ibr-sr-65: Invoice total TAX amount (ibt-110) exactly once; ibr-sr-66: no second TaxTotal in a tax currency
    const head = xml.split(/<cac:(?:Invoice|CreditNote)Line>/)[0];
    assert.equal(count(head, /<cac:TaxTotal>\s*<cbc:TaxAmount currencyID="AED">/g), 1, "document level (the line TaxTotal sits in ItemPriceExtension)");
    // ibr-sr-70: the seller has one VAT tax scheme and no second one
    const supplier = xml.split("<cac:AccountingSupplierParty>")[1].split("</cac:AccountingSupplierParty>")[0];
    assert.equal(count(supplier, /<cac:PartyTaxScheme>/g), 1);
    // ibr-091, ibr-121..125 (u:hasAllowedDecimals): AED amounts have no more than 2 decimals, trailing zeros counted
    const totals = xml.split("<cac:LegalMonetaryTotal>")[1].split("</cac:LegalMonetaryTotal>")[0];
    for (const m of totals.matchAll(/<cbc:(\w+) currencyID="AED">([^<]*)</g)) assert.match(m[2], /^-?\d+(\.\d{1,2})?$/, `${kind} ${m[1]} ${m[2]}`);
    for (const m of xml.matchAll(/<cbc:TaxAmount currencyID="AED">([^<]*)</g)) assert.match(m[1], /^-?\d+(\.\d{1,2})?$/);
  }
});

const VD = process.env.PINT_AE_VALIDATION_DIR || "";
const vdOk = !!VD && existsSync(join(VD, "saxon.jar")) && existsSync(join(VD, "v104", "billing")) && existsSync(join(VD, "v105", "billing"));
function officialFails(kind: PintDoc["kind"], xml: string, rel: "v104" | "v105"): string[] {
  const dir = mkdtempSync(join(tmpdir(), "fix478-"));
  const fails: string[] = [];
  try {
    const file = join(dir, "doc.xml");
    writeFileSync(file, xml);
    const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
    const sep = process.platform === "win32" ? ";" : ":";
    const xsd = join(VD, "ubl21", "xsd", "maindoc", kind === "invoice" ? "UBL-Invoice-2.1.xsd" : "UBL-CreditNote-2.1.xsd");
    try { execFileSync(java, ["-cp", VD, "Xsd", xsd, file], { stdio: "pipe" }); } catch (err) { fails.push(`XSD: ${String((err as { stdout?: Buffer }).stdout || err)}`); }
    const sch = join(VD, rel, "billing", kind === "invoice" ? "trn-invoice" : "trn-creditnote", "schematron");
    for (const layer of ["PINT-UBL-validation-preprocessed.xslt", "PINT-jurisdiction-aligned-rules.xslt"]) {
      const out = join(dir, "out.svrl");
      execFileSync(java, ["-cp", [join(VD, "saxon.jar"), join(VD, "xmlresolver.jar")].join(sep), "net.sf.saxon.Transform", `-s:${file}`, `-xsl:${join(sch, layer)}`, `-o:${out}`], { stdio: "pipe" });
      // [^>]* also crosses line breaks: Saxon writes the attributes of failed-assert on separate lines
      for (const m of readFileSync(out, "utf8").matchAll(/<svrl:failed-assert[^>]*\bid="([^"]+)"/g)) fails.push(m[1]);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return fails;
}

test("official packages: files pass 1.0.5; before 2026-12-03 they also pass 1.0.4; a service without a code fails only ibr-185-ae of 1.0.4", { skip: vdOk ? false : "PINT_AE_VALIDATION_DIR not set" }, () => {
  const repair = goods({ name: "Repair", description: "Repair", isService: true, hsCode: "", unitCode: "E48" });
  for (const kind of ["invoice", "credit-note"] as const) {
    const before = buildPintAe(doc({ rulesOn: "2026-12-02", lines: [goods(), goods({ isService: true, hsCode: "998713", unitCode: "E48" }), goods({ quantity: 347.5, unitCode: "KGM", gross: 121.63, vat: 6.08 })] }, kind));
    assert.deepEqual(before.problems, []);
    assert.deepEqual(officialFails(kind, before.xml, "v104"), [], `${kind} 1.0.4`);
    assert.deepEqual(officialFails(kind, before.xml, "v105"), [], `${kind} 1.0.5`);
    const after = buildPintAe(doc({ lines: [repair, goods()] }, kind));
    assert.deepEqual(after.problems, []);
    assert.deepEqual(officialFails(kind, after.xml, "v105"), [], `${kind} service without code, 1.0.5`);
    assert.deepEqual(officialFails(kind, after.xml, "v104"), ["ibr-185-ae"], `${kind} service without code, 1.0.4`);
  }
});
