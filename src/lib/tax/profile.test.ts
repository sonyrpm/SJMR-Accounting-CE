import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { normalizeDecimals, profileFromSettings, readCompanyProfile } from "./profile.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function asSql(db: PGlite): Sql {
  return {
    async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
      return (await db.query<T>(text, params)).rows;
    },
  } as unknown as Sql;
}

/** A books file from before S7: the settings row has no country columns. */
async function oldBooks() {
  const db = new PGlite();
  await db.exec("create table settings (id text primary key, currency text not null default 'AED', tax_engine_mode text not null default 'legacy')");
  await db.exec("insert into settings (id) values ('company')");
  return db;
}

test("migration 0065 makes every existing company a UAE company and keeps 2 decimals", async () => {
  const db = await oldBooks();
  await db.exec(read("migrations/0065_company_country.sql"));
  const row = (await db.query<Record<string, unknown>>("select country_code, tax_regime, currency_decimals from settings")).rows[0];
  assert.equal(row.country_code, "AE");
  assert.equal(row.tax_regime, "AE");
  assert.equal(row.currency_decimals, 2);
  const profile = await readCompanyProfile(asSql(db));
  assert.equal(profile.countryCode, "AE");
  assert.equal(profile.regime, "AE");
  assert.equal(profile.regimeName, "United Arab Emirates VAT");
  assert.equal(profile.packKnown, true);
  assert.equal(profile.currencyDecimals, 2);
  assert.equal(profile.stored, true);
});

test("the migration can run twice and never overwrites a country that was already chosen", async () => {
  const db = await oldBooks();
  await db.exec(read("migrations/0065_company_country.sql"));
  await db.exec("update settings set country_code = 'XX', tax_regime = 'XX'");
  await db.exec(read("migrations/0065_company_country.sql"));
  const row = (await db.query<Record<string, unknown>>("select country_code, tax_regime from settings")).rows[0];
  assert.equal(row.country_code, "XX");
  assert.equal(row.tax_regime, "XX");
});

test("books from before the columns existed are read as the default regime, without error", async () => {
  const db = await oldBooks();
  const profile = await readCompanyProfile(asSql(db));
  assert.equal(profile.regime, "AE");
  assert.equal(profile.countryCode, "AE");
  assert.equal(profile.stored, false);
  assert.equal(profile.currencyDecimals, 2);
});

test("a regime this version does not contain is reported, not hidden", () => {
  const profile = profileFromSettings({ country_code: "ZZ", tax_regime: "ZZ", currency: "XXX", currency_decimals: 3 });
  assert.equal(profile.packKnown, false);
  assert.equal(profile.regimeName, "ZZ");
  assert.equal(profile.currencyDecimals, 3);
});

test("only 0, 2 or 3 decimals are accepted; anything else reads as 2", () => {
  assert.equal(normalizeDecimals(0), 0);
  assert.equal(normalizeDecimals(3), 3);
  for (const bad of [1, 4, -1, 2.5, "x", null, undefined, NaN]) assert.equal(normalizeDecimals(bad), 2);
});

test("old books get the columns from the repair routine, and the panel code only reads", () => {
  const repair = read("src/lib/books-repair.ts");
  for (const col of ["country_code text not null default ''", "tax_regime text not null default ''", "currency_decimals integer not null default 2"]) {
    assert.ok(repair.includes(`alter table settings add column if not exists ${col}`), col);
  }
  const server = read("src/lib/server/tax-profile.ts");
  const profile = read("src/lib/tax/profile.ts");
  for (const text of [server, profile]) assert.equal(/\b(insert|update|delete|alter|create|drop)\b\s+(into|table|from|settings)?/i.test(text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").replace(/"[^"]*"/g, '""')), false);
  assert.ok(server.includes("if (!adminToolsRole(staff.role))"), "Admin tools role (Admin or SuperAdmin) only");
});
