// Fix 475: a received e-invoice whose seller TRN matches no supplier shows as billed (and gives no second bill draft) when a
// bill with the same supplier invoice number, date and total already exists. Other bills are never refused.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { billByDocument } from "./server/einvoice-inbox.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

async function books() {
  const db = new PGlite();
  await db.exec(`create table purchases (id text primary key, purchase_no text, supplier_id text, supplier_inv_no text, purchase_date date,
    total_amount double precision not null default 0, status text, created_at timestamptz not null default now())`);
  await db.exec(`insert into purchases values
    ('p1', 'PUR-0007', 'sup-picked', 'GP-2026-0042', '2026-11-20', 1071, 'POSTED', now()),
    ('p2', 'PUR-0008', 'sup-other', 'INV-9', '2026-11-20', 500, 'CANCELLED', now())`);
  const sql = { query: async (text: string, params?: unknown[]) => (await db.query(text, params as never[])).rows } as unknown as Sql;
  return { db, sql };
}

test("Fix 475: same number, date and total - the bill already made is found", async () => {
  const { db, sql } = await books();
  try {
    assert.deepEqual(await billByDocument(sql, "GP-2026-0042", "2026-11-20", 1071), { id: "p1", no: "PUR-0007" });
    assert.deepEqual(await billByDocument(sql, " gp-2026-0042 ", "2026-11-20", 1071.004), { id: "p1", no: "PUR-0007" }, "case, spaces, under half a fils");
  } finally {
    await db.close();
  }
});

test("Fix 475: a different date, total or number, a cancelled bill, or missing figures - not a duplicate", async () => {
  const { db, sql } = await books();
  try {
    assert.equal(await billByDocument(sql, "GP-2026-0042", "2026-11-21", 1071), null);
    assert.equal(await billByDocument(sql, "GP-2026-0042", "2026-11-20", 1071.01), null);
    assert.equal(await billByDocument(sql, "GP-2026-0043", "2026-11-20", 1071), null);
    assert.equal(await billByDocument(sql, "INV-9", "2026-11-20", 500), null, "cancelled");
    assert.equal(await billByDocument(sql, "", "2026-11-20", 1071), null);
    assert.equal(await billByDocument(sql, "GP-2026-0042", "", 1071), null);
    assert.equal(await billByDocument(sql, "GP-2026-0042", "2026-11-20", 0), null);
  } finally {
    await db.close();
  }
});

test("Fix 475: the inbox uses it when no supplier matches the TRN, and the draft is then refused", () => {
  const src = read("src/lib/server/einvoice-inbox.ts");
  assert.match(src, /str\(r\.doc_kind \|\| "invoice"\) === "invoice"/);
  assert.match(src, /Math\.abs\(row\.total - want\.total\) < 0\.005/);
  assert.match(src, /if \(shaped\.purchaseId\) throw new Error\(`A purchase bill/);
});
