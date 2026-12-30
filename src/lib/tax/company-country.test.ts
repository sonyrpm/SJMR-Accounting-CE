import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { countryChoice } from "./meta.ts";
import { COUNTRY_LOCKED, assertCountryUnchanged, readCompanyProfile, writeCountryOnce, writeDefaultCountryOnce } from "./profile.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function asSql(db: PGlite): Sql {
  return {
    async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
      return (await db.query<T>(text, params)).rows;
    },
  } as unknown as Sql;
}

/** Books as a new company has them: the settings row exists, the country was never chosen. */
async function newBooks() {
  const db = new PGlite();
  await db.exec("create table settings (id text primary key, company_name text not null default '', currency text not null default 'AED', tax_engine_mode text not null default 'legacy')");
  await db.exec(read("migrations/0065_company_country.sql"));
  await db.exec("insert into settings (id, company_name) values ('company', 'New Co')");
  return db;
}

test("a country is chosen from the bundled packs; empty means the default; unknown is refused", () => {
  assert.equal(countryChoice("")?.code, "AE");
  assert.equal(countryChoice(" ae ")?.code, "AE");
  assert.equal(countryChoice("ZZ"), null);
  assert.equal(countryChoice(null)?.currencyDecimals, 2);
});

test("a new company gets its country once; a second write is ignored", async () => {
  const db = await newBooks();
  const sql = asSql(db);
  const choice = countryChoice("AE")!;
  assert.equal((await readCompanyProfile(sql)).stored, false);
  assert.equal(await writeCountryOnce(sql, choice), true);
  let profile = await readCompanyProfile(sql);
  assert.equal(profile.stored, true);
  assert.equal(profile.countryCode, "AE");
  assert.equal(profile.currency, "AED");
  assert.equal(profile.currencyDecimals, 2);
  assert.equal(await writeCountryOnce(sql, { code: "XX", name: "Elsewhere", regime: "XX", currency: "XXX", currencyDecimals: 3 }), false);
  profile = await readCompanyProfile(sql);
  assert.equal(profile.countryCode, "AE");
  assert.equal(profile.currencyDecimals, 2);
  assert.equal(profile.currency, "AED");
});

test("first-run books get the default country once and the call never throws", async () => {
  const db = await newBooks();
  const sql = asSql(db);
  await writeDefaultCountryOnce(sql);
  assert.equal((await readCompanyProfile(sql)).countryCode, "AE");
  await db.exec("update settings set country_code = 'XX', tax_regime = 'XX'");
  await writeDefaultCountryOnce(sql);
  assert.equal((await readCompanyProfile(sql)).countryCode, "XX");
  const old = new PGlite();
  await old.exec("create table settings (id text primary key, currency text)");
  await old.exec("insert into settings (id) values ('company')");
  await writeDefaultCountryOnce(asSql(old));
});

test("settings save may repeat the stored country but never change it once set", () => {
  const stored = { country_code: "AE", tax_regime: "AE", currency_decimals: 2 };
  assertCountryUnchanged(stored, { company_name: "x" });
  assertCountryUnchanged(stored, { country_code: "ae", tax_regime: "AE", currency_decimals: "2" });
  for (const bad of [{ country_code: "XX" }, { tax_regime: "XX" }, { currency_decimals: 3 }, { country_code: "" }]) {
    assert.throws(() => assertCountryUnchanged(stored, bad), new RegExp(COUNTRY_LOCKED.slice(0, 30)));
  }
  assertCountryUnchanged({ country_code: "" }, { country_code: "AE", currency_decimals: 3 });
  assertCountryUnchanged(undefined, { country_code: "AE" });
});
