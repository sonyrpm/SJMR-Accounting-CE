import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { defaultPlaceFromAddress } from "./places-schema.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

async function books() {
  const db = new PGlite();
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) await db.exec(read("migrations/" + name));
  const sql = { query: async <T>(text: string, params: unknown[] = []) => JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows)) as T[] } as unknown as Sql;
  return { db, sql };
}

test("L2: a new UAE company gets the emirate of its address as the default place, never replacing a chosen default", async () => {
  const { db, sql } = await books();
  try {
    await db.exec("update places_of_supply set is_default = false");
    assert.equal(await defaultPlaceFromAddress(sql, ""), false);
    assert.equal(await defaultPlaceFromAddress(sql, "Industrial area, Nowhere"), false, "no emirate named: nothing is guessed");
    assert.equal(await defaultPlaceFromAddress(sql, "Warehouse 4, Ajman, UAE"), true);
    const row = await sql.query<{ id: string }>("select id from places_of_supply where is_default = true");
    assert.deepEqual(row.map((r) => r.id), ["place-ajm"]);
    assert.equal(await defaultPlaceFromAddress(sql, "Office 2, Dubai"), false, "a default that exists is kept");
    await db.exec("update places_of_supply set is_default = false");
    assert.equal(await defaultPlaceFromAddress(sql, "Between Dubai and Sharjah"), false, "two emirates named: no guess");
  } finally {
    await db.close();
  }
});

test("M3 / L3 / L2: wiring (proforma conversion fills a missing place, reverse charge refuses a tax rate id, UAE creation sets the place)", () => {
  const sales = read("src/lib/server/sales.ts");
  assert.match(sales, /await copyPlace\(sql, "proformas", String\(data\.id\), "invoices", id\);\s*\/\/ A proforma may have no place[\s\S]{0,400}persistInvoicePlace\(sql, id, true, "", \{ customerId: asStr\(p\[0\]\.customer_id\) \}\)/);
  assert.match(read("src/lib/server/tax-rates.ts"), /kindReq === "REVERSE" && requestedId\) throw new Error\("A reverse-charge document has no tax rate of its own/);
  assert.match(read("src/lib/companies.ts"), /defaultPlaceFromAddress\(sql, profile\.address \|\| ""\)/);
});
