import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { initBooks, closeBooks, booksQuery } from "./books-server.mjs";
import { fileURLToPath } from "node:url";

// Fix 360: a new company starts with the master switch "WhatsApp for users" ON (the licence decides), in every country.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("Fix 360: applyNewCompanyDefaults leaves WhatsApp for users ON", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix360-"));
  try {
    await initBooks(root);
    await booksQuery("insert into settings(id,company_name) values('company','New Co') on conflict(id) do nothing");
    await booksQuery("update settings set wa_user_enabled = false where id = 'company'");
    const auth = await import(path.join(repo, "src/lib/ensure-auth.ts"));
    const sql = Object.assign(async () => [], { query: (text, params) => booksQuery(text, params) });
    await auth.applyNewCompanyDefaults(sql);
    const row = (await booksQuery("select wa_user_enabled from settings where id = 'company'"))[0];
    assert.equal(row.wa_user_enabled, true);
    // the other defaults of a new company are unchanged
    const other = (await booksQuery("select hide_delete_buttons, show_import_export from settings where id = 'company'"))[0];
    assert.deepEqual([other.hide_delete_buttons, other.show_import_export], [false, false]);
  } finally {
    await closeBooks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Fix 360: the source no longer starts a new company with WhatsApp off", () => {
  const src = fs.readFileSync(path.join(repo, "src/lib/ensure-auth.ts"), "utf8");
  assert.doesNotMatch(src, /wa_user_enabled = false/);
  assert.match(src, /wa_user_enabled = true/);
});
