import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { afterEach } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { withTx } from "../app-db.ts";
import { money } from "../money.ts";
import { applyLineTaxes, readTaxEngineMode } from "../server/line-taxes.ts";
import { computeDocumentTax } from "./engine.ts";
import { asTaxEngineMode, compareOutcomes, outcomeOfEngine } from "./shadow.ts";
import type { TaxContext } from "./types.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

// Close each disposable database when its test ends, so a long suite does not keep several WASM instances alive.
const testDatabases = new Set<PGlite>();
afterEach(async () => {
  const databases = [...testDatabases];
  testDatabases.clear();
  const results = await Promise.allSettled(databases.map((db) => db.close()));
  const errors: unknown[] = [];
  for (const result of results) if (result.status === "rejected") errors.push(result.reason);
  if (errors.length) throw new AggregateError(errors, "Test database cleanup failed");
});

function asSql(db: PGlite): Sql {
  return {
    async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
      return (await db.query<T>(text, params)).rows;
    },
  } as unknown as Sql;
}

async function books(mode: string | null) {
  const db = new PGlite();
  testDatabases.add(db);
  for (const t of ["invoices", "proformas", "quotations", "purchases"]) await db.exec(`create table ${t} (id text primary key, vat_kind text default 'STANDARD')`);
  for (const t of ["invoice_items", "proforma_items", "quotation_items", "purchase_items", "purchase_order_items"]) await db.exec(`create table ${t} (id text primary key)`);
  await db.exec(`create table settings (id text primary key, place_of_supply boolean not null default false${mode == null ? "" : ", tax_engine_mode text not null default 'legacy'"})`);
  await db.exec(`insert into settings (id${mode == null ? "" : ", tax_engine_mode"}) values ('company'${mode == null ? "" : `, '${mode}'`})`);
  await db.exec(`create table developer_errors (id text primary key, created_at timestamptz not null default now(), source text, message text, detail text)`);
  const sql = asSql(db);
  return { db, sql };
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

type Item = { taxRateId?: string | null; amount: number; vatAmount: number; taxName?: string; taxPercent?: number };
const header = (kind = "STANDARD") => ({ percent: 5, taxRateId: "tax-vat5", taxName: "VAT@5%", kind });

test("mode values: unknown or missing is legacy", () => {
  assert.equal(asTaxEngineMode("shadow"), "shadow");
  assert.equal(asTaxEngineMode(" ENGINE "), "engine");
  for (const v of ["", null, undefined, "on", "legacy", "Shadowy"]) assert.equal(asTaxEngineMode(v), "legacy");
});

test("comparison lists every difference and nothing when equal", () => {
  const base = { subtotal: 100, vatAmount: 5, totalAmount: 105, kind: "STANDARD", lineVats: [5] };
  assert.deepEqual(compareOutcomes(base, { ...base }), []);
  assert.deepEqual(compareOutcomes(base, { ...base, vatAmount: 5.01, totalAmount: 105.01, lineVats: [5.01] }), [
    "VAT: legacy 5.00, engine 5.01", "total: legacy 105.00, engine 105.01", "line 1 VAT: legacy 5.00, engine 5.01",
  ]);
  assert.deepEqual(compareOutcomes(base, { ...base, kind: "ZERO" }), ["kind: legacy STANDARD, engine ZERO"]);
  assert.deepEqual(compareOutcomes(base, { ...base, lineVats: [2.5, 2.5] }), ["lines: legacy 1, engine 2"]);
});

test("the mode is read from the settings; a missing column or a bad value is legacy", async () => {
  assert.equal(await readTaxEngineMode((await books(null)).sql), "legacy");
  assert.equal(await readTaxEngineMode((await books("shadow")).sql), "shadow");
  assert.equal(await readTaxEngineMode((await books("engine")).sql), "engine");
  assert.equal(await readTaxEngineMode((await books("nonsense")).sql), "legacy");
});

test("legacy never calls the engine", async () => {
  const { sql } = await books("legacy");
  let calls = 0;
  const items: Item[] = [{ amount: 100, vatAmount: 0, taxRateId: "tax-vat5" }];
  await applyLineTaxes(sql, items, header(), 0, "sale", { engine: (ctx) => { calls += 1; return computeDocumentTax(ctx); } });
  assert.equal(calls, 0);
  assert.equal(items[0].vatAmount, 5);
});

test("legacy, shadow and engine give identical results on 1,200 random documents; shadow and engine log nothing", async () => {
  const modes = ["legacy", "shadow", "engine"] as const;
  const dbs = await Promise.all(modes.map((m) => books(m)));
  const next = rng(31337);
  for (let n = 0; n < 1200; n += 1) {
    const count = 1 + Math.floor(next() * 6);
    const ids = ["tax-vat5", "tax-vat5", "tax-vat5", "tax-zero", "tax-exempt"];
    const lines = Array.from({ length: count }, () => ({ amount: money(next() * 1500), taxRateId: ids[Math.floor(next() * ids.length)] }));
    const sub = money(lines.reduce((s, l) => s + l.amount, 0));
    const discount = next() < 0.4 ? money(next() * sub * 0.3) : 0;
    const kind = ["STANDARD", "STANDARD", "STANDARD", "ZERO", "EXEMPT", "REVERSE"][Math.floor(next() * 6)];
    const role = next() < 0.5 ? "sale" : "purchase";
    const outputs: string[] = [];
    for (const { sql } of dbs) {
      const items: Item[] = lines.map((l) => ({ ...l, vatAmount: 0 }));
      let out: unknown;
      try {
        out = await applyLineTaxes(sql, items, header(kind), discount, role);
      } catch (e) {
        out = `error ${(e as Error).message}`;
      }
      outputs.push(JSON.stringify([out, items.map((i) => [i.vatAmount, i.taxRateId, i.taxPercent])]));
    }
    assert.equal(outputs[1], outputs[0], `shadow, document ${n}`);
    assert.equal(outputs[2], outputs[0], `engine, document ${n}`);
  }
  for (const { db } of dbs.slice(1)) {
    assert.equal((await db.query<{ n: number }>("select count(*)::int as n from developer_errors")).rows[0].n, 0);
  }
});

const off = (ctx: TaxContext) => {
  const r = computeDocumentTax(ctx);
  return { ...r, taxTotal: Math.round((r.taxTotal + 0.01) * 100) / 100, total: Math.round((r.total + 0.01) * 100) / 100, lines: r.lines.map((l, i) => (i === 0 ? { ...l, taxes: [{ ...l.taxes[0], amount: Math.round((l.taxes[0].amount + 0.01) * 100) / 100 }] } : l)) };
};

test("shadow: a difference is logged and legacy still decides", async () => {
  const { db, sql } = await books("shadow");
  const items: Item[] = [{ amount: 100, vatAmount: 0, taxRateId: "tax-vat5" }, { amount: 50, vatAmount: 0, taxRateId: "tax-vat5" }];
  const out = await applyLineTaxes(sql, items, header(), 0, "sale", { engine: off });
  assert.equal(out.vatAmount, 7.5, "legacy figure is saved");
  assert.deepEqual(items.map((i) => i.vatAmount), [5, 2.5]);
  const rows = (await db.query<{ source: string; message: string; detail: string }>("select source, message, detail from developer_errors")).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, "tax-shadow");
  assert.match(rows[0].detail, /VAT: legacy 7\.50, engine 7\.51/);
  assert.match(rows[0].message, /shadow/);
});

test("engine: the engine figure is used, a difference is logged, and an engine failure falls back to legacy", async () => {
  const { db, sql } = await books("engine");
  const items: Item[] = [{ amount: 100, vatAmount: 0, taxRateId: "tax-vat5" }];
  const out = await applyLineTaxes(sql, items, header(), 0, "sale", { engine: off });
  assert.equal(out.vatAmount, 5.01, "engine decides");
  assert.equal(items[0].vatAmount, 5.01);
  assert.equal(out.totalAmount, 105.01);
  const failing = await applyLineTaxes(sql, [{ amount: 100, vatAmount: 0, taxRateId: "tax-vat5" }], header(), 0, "sale", { engine: () => { throw new Error("boom"); } });
  assert.equal(failing.vatAmount, 5, "legacy is used when the engine fails");
  const rows = (await db.query<{ detail: string }>("select detail from developer_errors order by created_at")).rows;
  assert.equal(rows.length, 2);
  assert.match(rows[1].detail, /could not compute/);
});

test("a log failure never breaks a save: no log table, and inside an open transaction", async () => {
  const { db, sql } = await books("shadow");
  await db.exec("drop table developer_errors");
  const items: Item[] = [{ amount: 100, vatAmount: 0, taxRateId: "tax-vat5" }];
  const out = await applyLineTaxes(sql, items, header(), 0, "sale", { engine: off });
  assert.equal(out.vatAmount, 5);
  await db.exec("create table doc (id text primary key)");
  await withTx(sql, async () => {
    await db.query("insert into doc (id) values ('kept')");
    await applyLineTaxes(sql, [{ amount: 100, vatAmount: 0, taxRateId: "tax-vat5" }], header(), 0, "sale", { engine: off });
  });
  assert.equal((await db.query<{ n: number }>("select count(*)::int as n from doc")).rows[0].n, 1, "the surrounding save survived");
});
