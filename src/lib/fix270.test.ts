import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { serviceCodeProblem, typedLineNumbers, typedLinesMessage } from "./einvoice-lines.ts";
import { assertItemLines } from "./server/einvoice-lock.ts";
import { buildPintAe, pintProblems, type PintDoc, type PintLine } from "./tax/packs/ae/pint-ae.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

// ---------------------------------------------------------------- the pure rules

test("only lines with text and no item are hand-typed; empty lines do not count", () => {
  const lines = [
    { itemId: "i1", description: "Laptop" },
    { itemId: null, description: "Progress billing 30%" },
    { itemId: null, description: "   " },
    { itemId: undefined, description: "Delivery" },
    { itemId: "", description: "" },
  ];
  assert.deepEqual(typedLineNumbers(lines), [2, 4]);
  assert.deepEqual(typedLineNumbers([{ itemId: "x", description: "ok" }]), []);
  assert.equal(typedLinesMessage([{ itemId: "x", description: "ok" }]), "");
});

test("the refusal names the lines, shows the way out, and is short for many lines", () => {
  const msg = typedLinesMessage([{ itemId: null, description: "Progress billing 30% of the contract value for phase one" }, { itemId: "a", description: "Laptop" }]);
  assert.match(msg, /E-invoicing is on/);
  assert.match(msg, /line 1 \("Progress billing 30% of the co\.\.\."\)/);
  assert.match(msg, /service item/);
  assert.match(msg, /Extra description/);
  const many = typedLinesMessage(Array.from({ length: 8 }, (_, i) => ({ itemId: null, description: `T${i}` })));
  assert.match(many, /and 3 more/);
});

test("service code: empty is allowed here (the file refuses it later), long or odd characters are refused", () => {
  assert.equal(serviceCodeProblem(""), "");
  assert.equal(serviceCodeProblem("998313"), "");
  assert.equal(serviceCodeProblem("SRV-01/A"), "");
  assert.match(serviceCodeProblem("x".repeat(21)), /up to 20/);
  assert.match(serviceCodeProblem("bad;code"), /up to 20/);
});

// ---------------------------------------------------------------- the file

const party = { name: "Al Noor Trading LLC", trn: "100234567890003", address: "Office 12", city: "Sharjah", emirate: "SHJ", legalId: "1234567", legalIdType: "TL", legalIdIssuer: "Sharjah Economic Development Department" };
const buyer = { name: "Noor Electronics", trn: "134567890123003", address: "Street 4", city: "Abu Dhabi", emirate: "AUH" };
const line = (over: Partial<PintLine>): PintLine => ({ name: "Item", description: "Item", quantity: 1, unitCode: "C62", gross: 100, discount: 0, vat: 5, ratePct: 5, category: "S", isService: false, hsCode: "84713000", ...over });
const doc = (lines: PintLine[]): PintDoc => ({
  kind: "invoice", no: "INV-1", issueDate: "2026-11-10", issueTime: "09:30:00", dueDate: "2026-12-10", currency: "AED", paymentMeansCode: "30", payeeIban: "AE070331234567890123456",
  seller: party, buyer, lines, roundOff: 0, storedTotal: lines.reduce((s, l) => s + l.gross - l.discount + l.vat, 0),
});

test("a service line carries its service code as SAC, and no HS code", () => {
  const r = buildPintAe(doc([line({}), line({ name: "Job work", description: "Job work", isService: true, hsCode: "998313" })]));
  assert.deepEqual(r.problems, []);
  assert.match(r.xml, /<cbc:ID schemeID="SAC">998313<\/cbc:ID>/);
  assert.equal(r.xml.match(/schemeID="SAC"/g)?.length, 1, "only the service line");
  assert.equal(r.xml.match(/listID="HS"/g)?.length, 1, "only the goods line");
  const service = r.xml.slice(r.xml.indexOf("<cbc:Name>Job work</cbc:Name>"));
  assert.ok(service.indexOf('schemeID="SAC"') < service.indexOf("<cac:CommodityClassification>"), "AdditionalItemIdentification comes before the classification");
  assert.match(service, /<cbc:CommodityCode>S<\/cbc:CommodityCode>/);
});

test("a service without a code, and a hand-typed line, are refused with a named reason", () => {
  // Fix 478: the service code is required only under PINT AE 1.0.4 (files made before 2026-12-03); 1.0.5 is in fix478.test.ts
  const noCode = pintProblems({ ...doc([line({ name: "Job work", isService: true, hsCode: "" })]), rulesOn: "2026-12-02" });
  assert.ok(noCode.some((p) => /Line 1 \(Job work\) is a service without a service code/.test(p)), noCode.join(" | "));
  const typed = pintProblems(doc([line({ name: "Progress billing", isService: true, hsCode: "", typed: true })]));
  assert.ok(typed.some((p) => /hand-typed and has no item/.test(p)), typed.join(" | "));
  assert.equal(typed.some((p) => /without a service code/.test(p)), false, "one reason per line");
  assert.ok(pintProblems(doc([line({ hsCode: "" })])).some((p) => /goods without an HS code/.test(p)), "goods rule unchanged");
  assert.deepEqual(pintProblems(doc([line({})])), [], "a good goods line is unchanged");
});

// ---------------------------------------------------------------- the switch, with a real database

async function books() {
  const db = new PGlite();
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) await db.exec(read("migrations/" + name));
  const sql = { query: async <T>(text: string, params: unknown[] = []) => JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows)) as T[] } as unknown as Sql;
  await db.exec("insert into settings(id, company_name) values ('company', 'Al Noor') on conflict (id) do nothing;");
  return { db, sql };
}

test("with e-invoicing off nothing changes; with it on a hand-typed line is refused", async () => {
  const { db, sql } = await books();
  try {
    const typed = [{ itemId: null, description: "Progress billing" }];
    await assertItemLines(sql, typed); // switch off (default): as before
    await assertItemLines(sql, [{ itemId: "a", description: "Laptop" }, { itemId: null, description: "" }]);
    await db.exec("update settings set einvoice_enabled = true where id = 'company'");
    await assert.rejects(() => assertItemLines(sql, typed), /every line of a tax invoice must be an item/);
    await assertItemLines(sql, [{ itemId: "a", description: "Laptop" }, { itemId: null, description: "  " }]); // items and empty lines pass
    await db.exec("update settings set einvoice_enabled = false where id = 'company'");
    await assertItemLines(sql, typed); // off again: allowed again
  } finally {
    await db.close();
  }
});

// ---------------------------------------------------------------- where it is wired

test("wiring: invoice save and proforma conversion, the invoice form, the item form", () => {
  const sales = read("src/lib/server/sales.ts");
  const save = sales.slice(sales.indexOf("export const saveInvoice"), sales.indexOf("export const convertProforma"));
  assert.match(save, /await assertItemLines\(sql, items\)/);
  const convert = sales.slice(sales.indexOf("export const convertProforma"), sales.indexOf("export const convertProforma") + 3000);
  assert.match(convert, /await assertItemLines\(sql, items\.map/);
  const credit = sales.slice(sales.indexOf("export const saveCreditNote"), sales.indexOf("export const saveCreditNote") + 6000);
  assert.equal(/assertItemLines/.test(credit), false, "credit notes keep the lines of their invoice");
  const form = read("src/components/invoice-form.tsx");
  assert.match(form, /const noTypedLines = \(eInvoiceOn \|\| settings\?\.allow_typed_lines === false\) && kind === "invoice"/);
  assert.match(form, /onQueryCommit=\{noTypedLines \? undefined :/);
  assert.match(form, /typedLinesMessage\(form\.items, eInvoiceOn \? "einvoice" : "setting"\)/);
  const inventory = read("src/routes/_authed/inventory.tsx");
  assert.match(inventory, /label="Service code \(e-invoice\)"/);
  assert.match(inventory, /label="HS code \(e-invoice\)"/);
  assert.match(read("src/lib/server/masters.ts"), /serviceCodeProblem\(sac\)/);
  const loader = read("src/lib/tax/packs/ae/pint-ae-sql.ts");
  assert.equal(loader.match(/typed: !r\.item_id/g)?.length, 2, "invoice and credit note loaders");
});
