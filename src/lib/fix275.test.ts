// Fix 275: "My provider plan has no API (for example Aigentrix Free)", on by default. While on, only the e-invoice file is offered.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("the migration adds the setting, on by default, and the books repair adds it to old books", async () => {
  const sql = read("migrations/0100_einvoice_free_plan.sql");
  const db = new PGlite();
  await db.exec("create table settings (id text primary key)");
  await db.exec("insert into settings (id) values ('company')");
  await db.exec(sql);
  await db.exec(sql); // twice is harmless
  const r = await db.query<{ v: boolean }>("select einvoice_free_plan as v from settings where id = 'company'");
  assert.equal(r.rows[0].v, true, "an existing company starts with API buttons hidden");
  await db.close();
  assert.match(read("src/lib/books-repair.ts"), /add column if not exists einvoice_free_plan boolean not null default true/);
});

test("wiring: setting read (default on), saved, shown, and the API actions refuse while it is on", () => {
  assert.match(read("src/lib/server/helpers.ts"), /einvoice_free_plan: row\.einvoice_free_plan !== false/);
  assert.match(read("src/lib/server/masters.ts"), /typeof data\.einvoice_free_plan === "boolean"[\s\S]{0,120}einvoice_free_plan = \$/);
  const settings = read("src/routes/_authed/settings.tsx");
  assert.match(settings, /My provider plan has no API/);
  assert.match(settings, /form\.einvoice_free_plan !== false/, "ticked by default");
  assert.match(settings, /form\.einvoice_enabled && form\.einvoice_free_plan === false \? <EInvoiceProviderRows/, "the API key rows only when the plan has an API");
  const actions = read("src/lib/server/ae-einvoice.ts");
  assert.match(actions, /einvoice_free_plan !== false/);
  assert.equal((actions.match(/if \(await filePlanOn\(sql\)\) throw new Error\(FILE_PLAN_MESSAGE\);/g) || []).length, 3, "check, send, refresh");
  assert.match(actions, /filePlan: await filePlanOn\(sql\)/);
  assert.match(read("src/components/einvoice-provider-box.tsx"), /cfg\.filePlan\) return null/);
  assert.match(read("src/components/einvoice-button.tsx"), /p\.ready === true && !p\.filePlan/, "the manual mark stays available");
});
