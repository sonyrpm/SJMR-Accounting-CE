import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { defaultPlaceFromState, ensurePlaces, startingPlaces } from "../places-schema.ts";
import { replaceSeededPlaces } from "../ensure-auth.ts";
import { resolveItemTaxCode, resolvePartyTax } from "../party-tax.ts";
import { UAE_PLACES } from "../places.ts";
import { checkCompanyTax, checkItemTaxCode, checkTaxId, packFeatures, sameStateOrProblem, stateChoices, taxIdLabelOf } from "./party-tax.ts";
import { assertDocumentsReleased, documentsProblem } from "./released.ts";
import { PACK_META, availableCountries, countryChoice, registeredCountries, setActiveRegime } from "./meta.ts";
import { IN_SEED } from "./packs/in/seed.ts";
import { AE_SEED } from "./packs/ae/seed.ts";
import { GST_STATES } from "./packs/in/states.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const GSTIN_MH = "27AAPFU0939F1ZV"; // state 27 Maharashtra
const GSTIN_KA = "29AAACH7409R1ZX"; // state 29 Karnataka

function asSql(db: PGlite): Sql {
  return {
    async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
      return (await db.query<T>(text, params)).rows;
    },
  } as unknown as Sql;
}

async function books() {
  const db = new PGlite();
  await db.exec("create table customers (id text primary key, name text)");
  await db.exec("create table suppliers (id text primary key, name text)");
  for (const t of ["invoices", "proformas", "quotations", "delivery_notes", "credit_notes", "debit_notes"]) await db.exec(`create table ${t} (id text primary key)`);
  return db;
}

test("a UAE company keeps today's behaviour: the tax number is stored as typed, no state, no item tax code", () => {
  assert.deepEqual(checkTaxId("AE", " 1234 abc "), { ok: true, taxId: " 1234 abc ", stateCode: "" });
  assert.deepEqual(checkTaxId("AE", null), { ok: true, taxId: "", stateCode: "" });
  assert.deepEqual(checkItemTaxCode("AE", "x"), { ok: true, code: "" });
  assert.deepEqual(checkCompanyTax("AE", { taxId: "100", stateCode: "27" }), { ok: true, taxId: "100", stateCode: "" });
  assert.equal(sameStateOrProblem("AE", GSTIN_MH, "29"), "");
  assert.deepEqual(stateChoices("AE"), []);
  assert.deepEqual(packFeatures("AE"), { taxIdLabel: "TRN", partyState: false, itemTaxCodeLabel: "" });
  assert.equal(taxIdLabelOf("AE"), "TRN");
  assert.equal(taxIdLabelOf("ZZ"), "TRN");
});

test("India: the GSTIN is checked, upper-cased, and gives the state; empty is allowed", () => {
  assert.deepEqual(checkTaxId("IN", ` ${GSTIN_MH.toLowerCase()} `), { ok: true, taxId: GSTIN_MH, stateCode: "27" });
  assert.deepEqual(checkTaxId("IN", ""), { ok: true, taxId: "", stateCode: "" });
  const bad = checkTaxId("IN", "27AAPFU0939F1ZW");
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /^GSTIN: .*check character is wrong/);
  const short = checkTaxId("IN", "27AAPFU0939");
  assert.equal(short.ok, false);
  assert.equal(taxIdLabelOf("IN"), "GSTIN");
  assert.deepEqual(packFeatures("IN"), { taxIdLabel: "GSTIN", partyState: true, itemTaxCodeLabel: "HSN / SAC" });
});

test("India: HSN / SAC is 4, 6 or 8 digits", () => {
  for (const ok of ["1006", "100630", "10063010", " 9983 01 "]) assert.equal(checkItemTaxCode("IN", ok).ok, true, ok);
  assert.deepEqual(checkItemTaxCode("IN", "998 313"), { ok: true, code: "998313" });
  assert.deepEqual(checkItemTaxCode("IN", ""), { ok: true, code: "" });
  for (const bad of ["12", "12345", "1234567", "99831A", "123456789"]) {
    const r = checkItemTaxCode("IN", bad);
    assert.equal(r.ok, false, bad);
    if (!r.ok) assert.equal(r.error, "HSN / SAC must be 4, 6 or 8 digits.");
  }
});

test("India: the state of the GSTIN and the chosen state must be the same", () => {
  assert.equal(sameStateOrProblem("IN", GSTIN_MH, "27"), "");
  assert.equal(sameStateOrProblem("IN", GSTIN_MH, ""), "");
  assert.equal(sameStateOrProblem("IN", "", "29"), "");
  assert.match(sameStateOrProblem("IN", GSTIN_MH, "29"), /GSTIN 27AAPFU0939F1ZV belongs to Maharashtra \(27\), but the state is Karnataka \(29\)\./);
  assert.deepEqual(checkCompanyTax("IN", { taxId: GSTIN_KA, stateCode: "" }), { ok: true, taxId: GSTIN_KA, stateCode: "29" });
  assert.deepEqual(checkCompanyTax("IN", { taxId: "", stateCode: "27" }), { ok: true, taxId: "", stateCode: "27" });
  const clash = checkCompanyTax("IN", { taxId: GSTIN_KA, stateCode: "27" });
  assert.equal(clash.ok, false);
  const unknown = checkCompanyTax("IN", { taxId: "", stateCode: "55" });
  assert.deepEqual(unknown, { ok: false, error: "State code 55 is not a GST state code." });
});

test("state choices leave out the two retired codes and name every other state", () => {
  const codes = stateChoices("IN").map((s) => s.code);
  assert.equal(codes.includes("25"), false);
  assert.equal(codes.includes("28"), false);
  assert.equal(codes.length, GST_STATES.length - 2);
  assert.ok(codes.includes("27") && codes.includes("37") && codes.includes("38"));
});

test("India is released (Fix 106): every user is offered it on the Country step, no preview label", () => {
  assert.deepEqual(registeredCountries().map((c) => c.code), ["AE", "IN", "GEN"]);
  assert.deepEqual(availableCountries().map((c) => c.code), ["AE", "IN", "GEN"]);
  assert.deepEqual(availableCountries({ preview: true }).map((c) => c.code), ["AE", "IN", "GEN"]);
  assert.equal(countryChoice("in")?.regime, "IN");
  assert.equal(countryChoice("IN")?.preview, false);
  assert.equal(countryChoice("AE")?.preview, false);
  assert.equal(countryChoice("")?.code, "AE");
});

test("places a new company starts with: emirates for the UAE (as before), the GST states for India", async () => {
  assert.deepEqual(startingPlaces("AE").map((p) => p.id), UAE_PLACES.map((p) => p.id));
  assert.deepEqual(startingPlaces("").map((p) => p.id), UAE_PLACES.map((p) => p.id));
  assert.deepEqual(startingPlaces("ZZ").map((p) => p.id), UAE_PLACES.map((p) => p.id));
  const india = startingPlaces("IN");
  assert.equal(india.length, GST_STATES.length);
  assert.equal(new Set(india.map((p) => p.name.toUpperCase())).size, india.length, "names are unique (database index)");
  assert.deepEqual(india, IN_SEED.places);
  const mh = india.find((p) => p.code === "27")!;
  assert.deepEqual([mh.id, mh.name], ["place-in-27", "Maharashtra"]);
  assert.deepEqual(india.filter((p) => p.active === false).map((p) => p.code), ["25", "28"]);

  const ae = await books();
  await ensurePlaces(asSql(ae), "AE");
  const aeRows = (await ae.query<{ id: string; is_active: boolean }>("select id, is_active from places_of_supply order by sort_order")).rows;
  assert.deepEqual(aeRows.map((r) => r.id), UAE_PLACES.map((p) => p.id));
  assert.equal(aeRows.every((r) => r.is_active), true);

  const db = await books();
  await ensurePlaces(asSql(db), "IN");
  const rows = (await db.query<{ id: string; code: string; is_active: boolean; is_default: boolean }>("select id, code, is_active, is_default from places_of_supply order by sort_order")).rows;
  assert.equal(rows.length, GST_STATES.length);
  assert.equal(rows.filter((r) => !r.is_active).map((r) => r.code).join(","), "25,28");
  assert.equal(rows.some((r) => r.is_default), false);
  // suppliers carry a state too
  const cols = (await db.query<{ column_name: string }>("select column_name from information_schema.columns where table_name = 'suppliers'")).rows.map((r) => r.column_name);
  assert.ok(cols.includes("place_of_supply_id"));
});

test("a new India company drops the emirates the schema step seeded; ensurePlaces reads the company's own country from its books", async () => {
  // as the schema step leaves a new company: the emirates
  const fresh = await books();
  await ensurePlaces(asSql(fresh), "AE");
  await replaceSeededPlaces(asSql(fresh), IN_SEED);
  const ids = (await fresh.query<{ id: string }>("select id from places_of_supply order by sort_order")).rows.map((r) => r.id);
  assert.deepEqual(ids, IN_SEED.places.map((p) => p.id));
  assert.equal(ids.some((id) => UAE_PLACES.some((p) => p.id === id)), false);

  // an empty table in books that say IN is filled with states even when the open company (the default) is another country
  const db = await books();
  await db.exec("create table settings (id text primary key, tax_regime text not null default '')");
  await db.exec("insert into settings (id, tax_regime) values ('company', 'IN')");
  setActiveRegime("AE");
  await ensurePlaces(asSql(db));
  assert.equal((await db.query<{ n: number }>("select count(*)::int n from places_of_supply")).rows[0].n, GST_STATES.length);
  assert.equal((await db.query<{ n: number }>("select count(*)::int n from places_of_supply where id like 'place-in-%'")).rows[0].n, GST_STATES.length);

  // books with no regime saved are UAE books
  const old = await books();
  await old.exec("create table settings (id text primary key, tax_regime text not null default '')");
  await old.exec("insert into settings (id) values ('company')");
  setActiveRegime("IN");
  try {
    await ensurePlaces(asSql(old));
  } finally {
    setActiveRegime("");
  }
  assert.deepEqual((await old.query<{ id: string }>("select id from places_of_supply order by sort_order")).rows.map((r) => r.id), AE_SEED.places.map((p) => p.id));
  assert.match(read("src/lib/ensure-auth.ts"), /await replaceSeededPlaces\(sql, seed\)/);
});

test("the company's own state becomes the default place once and never replaces a chosen default", async () => {
  const db = await books();
  const sql = asSql(db);
  await ensurePlaces(sql, "IN");
  assert.equal(await defaultPlaceFromState(sql, ""), false);
  assert.equal(await defaultPlaceFromState(sql, "25"), false, "a retired state is not made the default");
  assert.equal(await defaultPlaceFromState(sql, "27"), true);
  assert.equal((await db.query<{ id: string }>("select id from places_of_supply where is_default")).rows[0].id, "place-in-27");
  assert.equal(await defaultPlaceFromState(sql, "29"), false);
  assert.equal((await db.query<{ id: string }>("select id from places_of_supply where is_default")).rows[0].id, "place-in-27");
});

test("saving a party: UAE as typed; India checks the GSTIN against the state and fills a missing state", async () => {
  const db = await books();
  const sql = asSql(db);
  await ensurePlaces(sql, "IN");
  try {
    setActiveRegime("AE");
    assert.deepEqual(await resolvePartyTax(sql, { taxId: "any text", placeId: "place-dxb" }), { taxId: "any text", placeId: "place-dxb" });
    assert.equal(resolveItemTaxCode("whatever"), "");

    setActiveRegime("IN");
    assert.deepEqual(await resolvePartyTax(sql, { taxId: GSTIN_MH.toLowerCase(), placeId: "" }), { taxId: GSTIN_MH, placeId: "place-in-27" });
    assert.deepEqual(await resolvePartyTax(sql, { taxId: GSTIN_MH, placeId: "place-in-27" }), { taxId: GSTIN_MH, placeId: "place-in-27" });
    assert.deepEqual(await resolvePartyTax(sql, { taxId: "", placeId: "place-in-29" }), { taxId: "", placeId: "place-in-29" });
    assert.deepEqual(await resolvePartyTax(sql, { taxId: "", placeId: "" }), { taxId: "", placeId: "" });
    await assert.rejects(() => resolvePartyTax(sql, { taxId: GSTIN_MH, placeId: "place-in-29" }), /belongs to Maharashtra \(27\), but the state is Karnataka \(29\)/);
    await assert.rejects(() => resolvePartyTax(sql, { taxId: "27AAPFU0939F1ZW", placeId: "" }), /check character is wrong/);
    assert.equal(resolveItemTaxCode(" 9983 13 "), "998313");
    assert.throws(() => resolveItemTaxCode("99"), /HSN \/ SAC must be 4, 6 or 8 digits/);
    assert.equal(resolveItemTaxCode(""), "");
  } finally {
    setActiveRegime("");
  }
});

test("a registered pack whose documents are not released refuses posting documents; India is released in P5", () => {
  const XT = { id: "XT", version: "1", name: "Test tax", country: "XT", countryName: "Test Country", currency: "XTC", currencyDecimals: 2, accounts: { output: "7777", input: "7778" }, standardRatePct: 15, taxIdLabel: "TRN", partyState: false, itemTaxCodeLabel: "", preview: true, documents: false } as const;
  PACK_META.XT = XT;
  try {
    setActiveRegime("AE");
    assert.equal(documentsProblem("Saving a tax invoice"), "");
    setActiveRegime("IN");
    assert.equal(documentsProblem("Saving a tax invoice"), "");
    setActiveRegime("XT");
    assert.equal(documentsProblem("Saving a tax invoice"), "Saving a tax invoice is not available yet for Test tax companies in this version: the tax documents are not released. Nothing was saved.");
    assert.throws(() => assertDocumentsReleased("Saving a credit note"), /Saving a credit note is not available yet for Test tax companies/);
  } finally {
    delete PACK_META.XT;
    setActiveRegime("");
  }
  const sales = read("src/lib/server/sales.ts");
  const purchases = read("src/lib/server/purchases.ts");
  for (const [src, name] of [[sales, "saveInvoice"], [sales, "convertProforma"], [sales, "saveCreditNote"], [purchases, "savePurchase"], [purchases, "saveDebitNote"]] as const) {
    const at = src.indexOf(`export const ${name} = createServerFn`);
    assert.ok(at > 0, name);
    const head = src.slice(at, at + 400);
    assert.match(head, /const sql = await appSql\(\);\n {4}assertDocumentsReleased\(/, name);
  }
});
