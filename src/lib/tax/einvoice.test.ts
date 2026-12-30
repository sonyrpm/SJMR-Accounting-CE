import assert from "node:assert/strict";
import test from "node:test";
import { buildEInvoiceFile, eInvoiceAdapters, findEInvoiceAdapter } from "./einvoice.ts";
import { PACKS } from "./regime.ts";
import { PACK_META, setActiveRegime } from "./meta.ts";
import { computeDocumentTax } from "./engine.ts";
import type { EInvoiceAdapter, EInvoiceCompany, EInvoiceDocument, RegimePack } from "./types.ts";

const tax = computeDocumentTax({ regime: "AE", docType: "invoice", role: "sale", date: "2027-07-01", kind: "STANDARD", discount: 0, lines: [{ amount: 100, ratePct: 5 }] });
const doc: EInvoiceDocument = { docType: "invoice", id: "i1", number: "2027/1", date: "2027-07-01", currency: "AED", party: { name: "Customer", taxNumber: "100000000000003", country: "AE" }, tax };
const ae: EInvoiceCompany = { name: "My Company", taxNumber: "100000000000002", country: "AE", regime: "AE" };

test("the UAE pack registers a stub: it is listed, never applicable and builds nothing", () => {
  const adapters = eInvoiceAdapters("AE");
  assert.deepEqual(adapters.map((a) => a.id), ["ae-peppol-pint"]);
  assert.equal(adapters[0].applicable(doc, ae), false);
  assert.equal(findEInvoiceAdapter(doc, ae), null);
  assert.throws(() => adapters[0].build(doc, ae), /not available in this version/);
  assert.throws(() => buildEInvoiceFile(doc, ae), /does not need an e-invoice/);
  assert.equal(adapters[0].submit, undefined);
});

test("an empty regime means the open company's, and an unknown regime refuses like the other tax lookups", () => {
  setActiveRegime("");
  assert.equal(eInvoiceAdapters("").length, 1);
  assert.equal(eInvoiceAdapters().length, 1);
  assert.throws(() => eInvoiceAdapters("ZZ"), /not available in this version/);
});

test("a pack with a real adapter: the first applicable adapter builds the file, an optional submit is kept", async () => {
  const file = { format: "json", fileName: "x.json", content: "{}" };
  const never: EInvoiceAdapter = { id: "xt-never", name: "Never", applicable: () => false, build: () => { throw new Error("no"); } };
  const xt: EInvoiceAdapter = {
    id: "xt-test",
    name: "Test e-invoice",
    applicable: (d, c) => d.docType === "invoice" && c.country === "XT",
    build: (d) => ({ ...file, fileName: `${d.number.replace("/", "-")}.json`, content: JSON.stringify({ n: d.number, total: d.tax.total }) }),
    submit: async () => ({ status: "ACCEPTED", reference: "R1" }),
  };
  const meta = { id: "XT", version: "1", name: "XT", country: "XT", countryName: "XT", currency: "XTC", currencyDecimals: 2 as const, accounts: { output: "7777", input: "7778" }, standardRatePct: 15 };
  PACK_META.XT = meta as never;
  PACKS.XT = { ...meta, computeDocument: () => tax, eInvoice: [never, xt] } as RegimePack;
  try {
    const company: EInvoiceCompany = { name: "X", country: "XT", regime: "XT" };
    assert.equal(findEInvoiceAdapter(doc, company)?.id, "xt-test");
    assert.equal(findEInvoiceAdapter({ ...doc, docType: "credit_note" }, company), null);
    assert.equal(findEInvoiceAdapter(doc, { ...company, country: "AE", regime: "XT" }), null);
    const built = buildEInvoiceFile(doc, company);
    assert.equal(built.fileName, "2027-1.json");
    assert.equal(JSON.parse(built.content).total, 105);
    assert.deepEqual(await findEInvoiceAdapter(doc, company)?.submit?.(built), { status: "ACCEPTED", reference: "R1" });
    assert.equal(eInvoiceAdapters("AE").length, 1, "the UAE company is not affected");
  } finally {
    delete PACK_META.XT;
    delete PACKS.XT;
  }
});

test("nothing in the program calls an e-invoice adapter yet (S11 is the interface only)", async () => {
  const { readFileSync, readdirSync, statSync } = await import("node:fs");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name) && !full.includes(join("lib", "tax")) && !full.includes(join("lib", "dev-map")) && /tax\/einvoice/.test(readFileSync(full, "utf8"))) hits.push(full);
    }
  };
  walk(root);
  assert.deepEqual(hits, []);
});
