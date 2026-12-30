import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { activeCurrency } from "./amount-format.ts";
import { moneyDecimals } from "./money.ts";
import { standardTaxRatePct, taxAccount } from "./tax/accounts.ts";
import { activeRegime, packMeta, setActiveRegime } from "./tax/meta.ts";
import { primeActiveRegime, resetActiveRegimeCache } from "./tax/active.ts";

// Fix 177: remembered sign-ins make a company switch quicker, so the tax rules of the company that is open must follow
// the switch exactly: UAE (VAT) <-> India (GST), back and forth, with no trace of the other country.

async function company(country: string, regime: string, currency: string) {
  const db = new PGlite();
  await db.exec(`create table settings (id text primary key, country_code text, tax_regime text, currency text, currency_decimals int);
    insert into settings values ('company', '${country}', '${regime}', '${currency}', 2);`);
  // each opening of the books gets a fresh scope, as the main PC does (resetScope) and as a reloaded window does
  const sql = { __scope: {}, async query<T>(text: string, params: unknown[] = []): Promise<T[]> { return (await db.query<T>(text, params)).rows; } } as unknown as Sql;
  return { db, sql };
}

function uaeFacts() {
  assert.equal(activeRegime(), "AE");
  assert.equal(taxAccount("tax.output.VAT"), "6014");
  assert.equal(taxAccount("tax.input.VAT"), "2010");
  assert.equal(standardTaxRatePct(), 5);
  assert.equal(packMeta(activeRegime()).taxIdLabel, "TRN");
  assert.equal(packMeta(activeRegime()).components, undefined);
  assert.equal(activeCurrency(), "AED");
  assert.equal(moneyDecimals(), 2);
  // India's component accounts do not exist for a UAE company
  assert.throws(() => taxAccount("tax.output.IGST"));
}

function indiaFacts() {
  assert.equal(activeRegime(), "IN");
  assert.equal(taxAccount("tax.output.CGST"), "6014");
  assert.equal(taxAccount("tax.output.SGST"), "6016");
  assert.equal(taxAccount("tax.output.IGST"), "6018");
  assert.equal(taxAccount("tax.input.IGST"), "2013");
  assert.equal(standardTaxRatePct(), 18);
  assert.equal(packMeta(activeRegime()).taxIdLabel, "GSTIN");
  assert.deepEqual(Object.keys(packMeta(activeRegime()).components || {}), ["CGST", "SGST", "UTGST", "IGST"]);
  assert.equal(activeCurrency(), "INR");
  assert.equal(moneyDecimals(), 2);
}

test("switching UAE -> India -> UAE -> India: tax rules, accounts, rate, label, currency follow the open company every time", async () => {
  setActiveRegime("");
  resetActiveRegimeCache();
  try {
    for (let round = 0; round < 3; round += 1) {
      const uae = await company("AE", "AE", "AED");
      await primeActiveRegime(uae.sql);
      uaeFacts();
      const india = await company("IN", "IN", "INR");
      await primeActiveRegime(india.sql);
      indiaFacts();
    }
    // the same company opened again (a new scope after the switch back) is read again, not remembered from the other country
    const uaeAgain = await company("AE", "AE", "AED");
    await primeActiveRegime(uaeAgain.sql);
    uaeFacts();
  } finally {
    setActiveRegime("");
    resetActiveRegimeCache();
  }
});

test("a switch that is not followed by a new scope would keep the old country: the books server resets the scope on every close and open", async () => {
  const { readFileSync } = await import("node:fs");
  const books = readFileSync(new URL("../../desktop/books-server.mjs", import.meta.url), "utf8");
  // closeBooks and initBooks both reset the host scope that primeActiveRegime keys on
  assert.equal((books.match(/fnHost\.resetScope\(\)/g) || []).length >= 3, true);
  const closeAt = books.indexOf("export async function closeBooks()");
  assert.ok(books.indexOf("fnHost.resetScope()", closeAt) > closeAt);
  // the window side: the sign-in restore ends in a full page load, so no module state of the other country survives
  const login = readFileSync(new URL("../components/../lib/local-session.ts", import.meta.url), "utf8");
  assert.match(login, /window\.location\.replace\("\/\?in=1"\)/);
});
