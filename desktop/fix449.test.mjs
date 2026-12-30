// Fix 449: a company that opens but cannot be prepared for this program version (like Fix 448's
// "could not create unique index inventory_adjustments_ref_uidx") is remembered and shown in
// Switch company > "Check books of all companies" with a Repair link; old replaced indexes are removed on every open;
// and a guard test stops a later migration's dropped index from being created again.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { PGlite } from "@electric-sql/pglite";
import { NodeFS } from "@electric-sql/pglite/nodefs";
import { booksQuery, closeBooks, handleBooksRequest, initBooks, readCompanyRegistry, recordLogin, writeCompanyRegistry } from "./books-server.mjs";
import { OBSOLETE_INDEXES, healSchema, readPrepareProblems, withPrepareProblems } from "./schema-heal.mjs";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (name === "node_modules" || name.startsWith(".")) continue;
    if (fs.statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx|mjs|cjs|js)$/.test(name) && !/\.test\./.test(name)) out.push(full);
  }
  return out;
}

test("guard: an index a migration dropped is never created again by the program, and the heal list covers them", () => {
  const migrations = fs.readdirSync(path.join(REPO, "migrations")).filter((n) => n.endsWith(".sql")).map((n) => fs.readFileSync(path.join(REPO, "migrations", n), "utf8")).join("\n");
  const dropped = new Set([...migrations.matchAll(/drop index if exists ([a-z0-9_]+)/gi)].map((m) => m[1]));
  const constraints = new Set([...migrations.matchAll(/drop constraint if exists ([a-z0-9_]+)/gi)].map((m) => m[1]));
  const obsolete = [...dropped].filter((n) => !constraints.has(n)).sort();
  assert.deepEqual([...OBSOLETE_INDEXES].sort(), obsolete, "every index a migration replaced is in OBSOLETE_INDEXES");
  for (const file of [...sourceFiles(path.join(REPO, "src")), ...sourceFiles(path.join(REPO, "desktop"))]) {
    const text = fs.readFileSync(file, "utf8");
    for (const name of dropped) {
      assert.doesNotMatch(text, new RegExp(`create\\s+(unique\\s+)?index\\s+(if\\s+not\\s+exists\\s+)?${name}\\b`, "i"), `${path.relative(REPO, file)} creates ${name} again (a migration replaced it)`);
    }
  }
});

test("healSchema removes a replaced index and never throws", async () => {
  const db = new PGlite();
  await db.exec("create table inventory_adjustments (id text primary key, reference_no text); create unique index inventory_adjustments_ref_uidx on inventory_adjustments (reference_no)");
  const done = await healSchema((t) => db.query(t));
  assert.equal(done.length, OBSOLETE_INDEXES.length);
  assert.equal((await db.query("select count(*)::int as n from pg_indexes where indexname = 'inventory_adjustments_ref_uidx'")).rows[0].n, 0);
  assert.deepEqual(await healSchema(() => Promise.reject(new Error("no"))), []);
  await db.close();
  assert.deepEqual(withPrepareProblems([{ id: "a", state: "ok" }, { id: "b", state: "open" }], { a: { error: "x", at: "t" }, b: { error: "y", at: "t" } }).map((r) => r.state), ["prepare", "open"]);
});
