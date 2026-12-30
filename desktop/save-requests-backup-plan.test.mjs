// save_requests (PSQL Phase 2b idempotent saves) is company data of the "transaction" class: it is in the backup export and
// restore plan, cleared with the transactions, created by the feature schema and copied by the desktop books table list
// (native migrate / sync). A backup must never stop with "save_requests is not in the backup plan".
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BACKUP_TABLES, BACKUP_SKIP_TABLES, TRANSACTION_DELETE_ORDER, clearPlan, tableKind, unclassifiedTables } from "../src/lib/data-class.ts";
import { FEATURE_TABLES } from "./feature-schema.mjs";
import { findBundle } from "./server-fns-host.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

test("save_requests is classified once and the same way in every table plan", () => {
  assert.equal(tableKind("save_requests"), "transaction");
  assert.deepEqual(unclassifiedTables(["save_requests", "expense_entry_requests", "pos_sale_requests"]), []);
  assert.ok(BACKUP_TABLES.includes("save_requests"), "backup export / restore");
  assert.ok(!BACKUP_SKIP_TABLES.includes("save_requests"));
  assert.ok(TRANSACTION_DELETE_ORDER.includes("save_requests"), "clear transactions");
  assert.ok(clearPlan(["save_requests", "settings"]).deleteOrder.includes("save_requests"));
  assert.ok(FEATURE_TABLES.includes("save_requests"), "created by the feature schema");
  const server = fs.readFileSync(path.join(here, "books-server.mjs"), "utf8");
  const list = server.match(/\nconst TABLES = \[([\s\S]*?)\n\];/)?.[1] || "";
  assert.match(list, /"save_requests"/, "desktop books table list (native migrate / sync)");
});

test("a forced bundle folder never falls back to an older server-fns/ in the program folders", async () => {
  // findBundle itself is order based; the host passes ONLY the forced folder when SJMR_SERVER_FNS_DIR is set (source check).
  const host = fs.readFileSync(path.join(here, "server-fns-host.mjs"), "utf8");
  assert.match(host, /if \(forced\) return findBundle\(\[forced\]\);/);
  assert.equal(findBundle([path.join(here, "no-such-folder")]), "");
});
