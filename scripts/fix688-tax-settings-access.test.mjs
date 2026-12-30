// Fix 688: the server enforces the tax & e-invoicing permission row; the screen shows it read-only without it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const load = async (p) => {
  const js = ts.transpileModule(readFileSync(p, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
};
const plain = (v) => JSON.parse(JSON.stringify(v));

test("only tax and e-invoicing keys that really change need the tick", async () => {
  const { isTaxSettingKey, changedTaxKeys } = await load("src/lib/settings-access.ts");
  for (const k of ["vat_rate", "vat_trn", "einvoice_enabled", "einvoice_iban", "gst_einvoice_applicable", "place_of_supply", "trade_license_no", "state_code"]) assert.ok(isTaxSettingKey(k), k);
  for (const k of ["company_name", "address", "invoice_prefix", "currency", "logo_url", "backup_folder", "negative_stock_block", "ui_scroll_browser"]) assert.ok(!isTaxSettingKey(k), k);
  const current = { vat_rate: 5, vat_trn: "100", state_code: "27", company_name: "A" };
  // the linked group the screen sends with a company edit repeats the current values: no tick needed
  assert.deepEqual(plain(changedTaxKeys({ company_name: "B", vat_trn: "100", state_code: "27", legal_name: "" }, current, { legal_name: null })), []);
  assert.deepEqual(plain(changedTaxKeys({ vat_rate: "5.00", vat_trn: "101" }, current)), ["vat_trn"]);
  assert.deepEqual(plain(changedTaxKeys({ einvoice_enabled: true }, current, { einvoice_enabled: false })), ["einvoice_enabled"]);
  assert.deepEqual(plain(changedTaxKeys({ einvoice_enabled: false }, current, { einvoice_enabled: null })), []);
});

test("the saveSettings server function asks for the tick before it writes a changed tax key", () => {
  const m = readFileSync("src/lib/server/masters.ts", "utf8");
  const body = m.slice(m.indexOf("export const saveSettings"));
  const check = body.indexOf('requireModule(sql, context.userId, "taxSettings", "edit")');
  assert.ok(check > 0);
  assert.ok(check < body.indexOf("update settings set"), "checked before the update");
  assert.match(body, /changedTaxKeys\(data, rawRow \? \(mapSetting\(rawRow\)/);
});

test("tax rates, places of supply, General tax and e-invoicing set-up use the tax row, not the general Settings row", () => {
  for (const f of ["tax-rates", "places", "general-tax", "gst-einvoice", "ae-einvoice"]) {
    const t = readFileSync(`src/lib/server/${f}.ts`, "utf8");
    assert.ok(!/requireModule\(sql, context\.userId, "settings"/.test(t), `${f} still uses settings`);
    assert.match(t, /"taxSettings", "(edit|view)"/, f);
  }
  for (const f of ["gst-einvoice", "ae-einvoice"]) {
    assert.match(readFileSync(`src/lib/server/${f}.ts`, "utf8"), /hasPerm\(staff\.permissions as never, "taxSettings", "edit"/, f);
  }
});

test("the Settings screen hides the tax tab without view, and shows it read-only without edit", async () => {
  const s = readFileSync("src/routes/_authed/settings.tsx", "utf8");
  assert.match(s, /const canTaxView = can\("taxSettings", "view"\)/);
  const { visibleSettingsSections } = await load("src/lib/settings-navigation.ts");
  const visible = (taxView) => visibleSettingsSections({ canView: (key) => key === "taxSettings" && taxView,
    isEnabled: () => true, role: "ACCOUNTANT", office: true, einvoicing: true, whatsapp: false, whatsappLog: false, tally: false }).map(({ id }) => id);
  assert.ok(visible(true).includes("tax") && visible(true).includes("einvoicing"));
  assert.ok(!visible(false).includes("tax") && !visible(false).includes("einvoicing"));
  assert.match(s, /section === "tax" && canTaxView/);
  assert.match(s, /<fieldset disabled=\{!canTaxEdit\}/);
  assert.match(s, /<TaxRatesPanel editable=\{canTaxEdit\}/);
  assert.match(s, /<PlacesPanel editable=\{canTaxEdit\}/);
});

test("backup, security and developer already have their own server-checked rows", () => {
  const books = readFileSync("src/lib/server/books-admin.ts", "utf8");
  assert.match(books, /requireModule\(sql, context\.userId, "backup", "edit"\)/);
  const m = readFileSync("src/lib/server/masters.ts", "utf8");
  assert.match(m, /requireModule\(sql, context\.userId, "users", "edit"\)/);
  assert.match(readFileSync("src/lib/permissions.ts", "utf8"), /if \(module === "database"\) return role === "ADMIN";/);
});

test("Fix 687: the reset preview is a registered reading action on the main PC", () => {
  const man = readFileSync("desktop/server-fns-manifest.mjs", "utf8");
  assert.match(man, /"settings-reset\.settingsResetPreview"/);
  assert.match(readFileSync("src/lib/server/settings-reset.ts", "utf8"), /method: "GET", name: "settings-reset\.settingsResetPreview"/);
});
