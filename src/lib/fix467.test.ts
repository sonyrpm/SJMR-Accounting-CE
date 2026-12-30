import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { assertItemLines } from "./server/einvoice-lock.ts";

// Fix 467: "Allow typed lines" switch (default on). Off = a tax invoice line must be an item; UAE e-invoicing on = always off.
const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("Fix 467: typed lines follow the switch while e-invoicing is off", async () => {
  const db = new PGlite();
  try {
    for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) await db.exec(read("migrations/" + name));
    const sql = { query: async <T>(text: string, params: unknown[] = []) => JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows)) as T[] } as unknown as Sql;
    await db.exec("insert into settings(id, company_name) values ('company', 'Al Noor') on conflict (id) do nothing;");
    const typed = [{ itemId: null, description: "Labour charges" }];
    await assertItemLines(sql, typed); // default on: allowed (old behaviour)
    await db.exec("update settings set allow_typed_lines = false where id = 'company'");
    await assert.rejects(() => assertItemLines(sql, typed), /Typed lines are switched off/);
    await assertItemLines(sql, [{ itemId: "a", description: "Laptop" }, { itemId: null, description: " " }]);
    await db.exec("update settings set allow_typed_lines = true where id = 'company'");
    await assertItemLines(sql, typed);
  } finally {
    await db.close();
  }
});

test("Fix 467: wiring (setting, screen, list row)", () => {
  const page = read("src/routes/_authed/settings.tsx");
  assert.match(page, /on=\{!uaeEinvoiceOn && form\.allow_typed_lines !== false\} disabled=\{uaeEinvoiceOn \|\| !canSave\}/);
  const sales = page.slice(page.indexOf('{section === "sales" ?'), page.indexOf('{section === "modules" &&'));
  assert.match(sales, /\{typedLinesSection\}/);
  assert.match(read("src/components/invoice-form.tsx"), /const noTypedLines = \(eInvoiceOn \|\| settings\?\.allow_typed_lines === false\) && kind === "invoice"/);
  assert.match(read("src/lib/server/masters.ts"), /sets\.push\(`allow_typed_lines = \$\$\{params\.length\}`\)/);
  assert.match(read("src/lib/books-repair.ts"), /allow_typed_lines boolean not null default true/);
  assert.match(read("src/components/search-select.tsx"), /data-type-text=""/);
});
