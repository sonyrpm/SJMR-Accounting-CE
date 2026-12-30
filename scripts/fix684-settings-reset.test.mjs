// Fix 684: Reset section to defaults: what it changes, what it never touches, and where the defaults come from.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const load = async (p) => {
  const js = ts.transpileModule(readFileSync(p, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/from "\.\/settings-save"/g, `from "${new URL("../src/lib/settings-save.ts", import.meta.url).href}"`)
    .replace(/from "\.\/settings-audit"/g, `from "${new URL("../src/lib/settings-audit.ts", import.meta.url).href}"`);
  return import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
};
const plain = (v) => JSON.parse(JSON.stringify(v));

// the two modules import each other's siblings by path; give them loadable data: URLs
async function defaults() {
  const save = ts.transpileModule(readFileSync("src/lib/settings-save.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const saveUrl = "data:text/javascript;base64," + Buffer.from(save).toString("base64");
  const audit = ts.transpileModule(readFileSync("src/lib/settings-audit.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/from "\.\/settings-save"/g, `from "${saveUrl}"`);
  const auditUrl = "data:text/javascript;base64," + Buffer.from(audit).toString("base64");
  const src = ts.transpileModule(readFileSync("src/lib/settings-defaults.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/from "\.\/settings-save"/g, `from "${saveUrl}"`).replace(/from "\.\/settings-audit"/g, `from "${auditUrl}"`);
  return import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));
}

test("column defaults are read as typed values", async () => {
  const { parseColumnDefault } = await defaults();
  assert.equal(parseColumnDefault("true"), true);
  assert.equal(parseColumnDefault("false"), false);
  assert.equal(parseColumnDefault("10"), 10);
  assert.equal(parseColumnDefault("''::text"), "");
  assert.equal(parseColumnDefault("'TAX INVOICE'::text"), "TAX INVOICE");
  assert.equal(parseColumnDefault("'it''s'::text"), "it's");
  assert.equal(parseColumnDefault(null), null);
  assert.equal(parseColumnDefault("NULL::text"), null);
  assert.equal(parseColumnDefault("now()"), undefined);
});

test("plan lists only fields that differ; new-company overrides win over the column default; unknown defaults are skipped", async () => {
  const { resetPlan } = await defaults();
  const cols = { ui_new_window_browser: "true", ui_new_window_electron: "true", ui_scroll_browser: "false", ui_scroll_electron: "false", ui_hscroll_browser: "false", ui_hscroll_electron: "false", ui_save_delay_sec: "10" };
  const cur = { ui_new_window_browser: true, ui_new_window_electron: false, ui_scroll_browser: false, ui_scroll_electron: true, ui_hscroll_browser: false, ui_hscroll_electron: false, ui_save_delay_sec: "10" };
  const p = plain(resetPlan("ui", cur, cols));
  assert.deepEqual(p.changes.map((c) => [c.key, c.from, c.to]), [["ui_new_window_browser", true, false], ["ui_scroll_electron", true, false]]);
  assert.equal(p.unchanged, 5);
  const q = plain(resetPlan("design", { invoice_title_en: "MY TITLE", invoice_title_ar: "فاتورة ضريبية" }, { invoice_title_en: "'TAX INVOICE'::text", invoice_title_ar: "'فاتورة ضريبية'::text" }));
  assert.deepEqual(q.changes.map((c) => [c.key, c.to]), [["invoice_title_en", "TAX INVOICE"]]);
  const r = plain(resetPlan("sales", {}, {}));
  assert.deepEqual(r.skipped, ["purchase_edit_lock"]);
  assert.deepEqual(plain(resetPlan("company", {}, {})).changes, []);
  assert.equal(plain(resetPlan("company", {}, {})).section, null);
});

test("no reset touches identity, tax, bank, secrets, numbering or books", async () => {
  const { RESET_SECTIONS, NO_RESET_REASON, NEW_COMPANY_OVERRIDES } = await defaults();
  const { SECRET_SETTING_KEY } = await load("src/lib/settings-audit.ts").catch(() => ({ SECRET_SETTING_KEY: /pin|pass|secret|token/i }));
  const keys = RESET_SECTIONS.flatMap((s) => s.fields.map((f) => f.key));
  for (const k of keys) {
    assert.ok(!/pin|pass|secret|token|key$|hash/i.test(k), k);
    assert.ok(!/^(company_|legal_name|vat_|vat$|trn|bank|iban|einvoice|gst_|trade_|logo|stamp|signature|next_|.*_prefix$|.*_numbering|numbering|fy_start|currency|cash_accounts|coh_|module_flags|tax_|place_of_supply|sales_discount|hi_sec)/.test(k), k);
  }
  for (const id of ["company", "tax", "numbering"]) {
    assert.ok(NO_RESET_REASON[id], id);
    assert.ok(!RESET_SECTIONS.some((s) => s.id === id), id);
  }
  assert.ok(Object.keys(NEW_COMPANY_OVERRIDES).every((k) => keys.includes(k)));
  void SECRET_SETTING_KEY;
});

test("overrides equal what applyNewCompanyDefaults writes when a company is created", async () => {
  const { NEW_COMPANY_OVERRIDES } = await defaults();
  const auth = readFileSync("src/lib/ensure-auth.ts", "utf8");
  for (const [k, v] of Object.entries(NEW_COMPANY_OVERRIDES)) {
    const m = new RegExp(`\\b${k} = (true|false)\\b`).exec(auth);
    assert.ok(m, `${k} is set in applyNewCompanyDefaults`);
    assert.equal(m[1] === "true", v, k);
  }
});

test("column defaults of the other fields come from the schema; every key is handled by the typed save", () => {
  const sql = readFileSync("migrations/0002_schema.sql", "utf8");
  assert.match(sql, /invoice_title_en text not null default 'TAX INVOICE'/);
  const m = readFileSync("src/lib/server/masters.ts", "utf8");
  for (const k of ["purchase_edit_lock", "price_memory_enabled", "negative_stock_warn", "negative_stock_block", "allow_manual_item_code", "smart_item_lists", "job_work_enabled", "invoice_pdf_folder", "pdf_root_folder", "invoice_title_en", "invoice_title_ar", "ui_new_window_browser", "ui_new_window_electron", "ui_scroll_browser", "ui_scroll_electron", "ui_hscroll_browser", "ui_hscroll_electron", "ui_save_delay_sec"]) {
    assert.ok(m.includes(`"${k}"`) || m.includes(`data.${k}`), k);
  }
  assert.match(m, /Reset section to defaults \(/);
  const r = readFileSync("src/lib/server/settings-reset.ts", "utf8");
  assert.match(r, /requireModule\(sql, context\.userId, "settings", "edit"\)/);
  assert.match(r, /maskSettingValue/);
});
