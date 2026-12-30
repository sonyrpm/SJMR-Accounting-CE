// Fix 683: Settings refuses a save that would silently undo a change made meanwhile in another window or on another PC.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const load = async (p) => {
  const js = ts.transpileModule(readFileSync(p, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
};
const plain = (v) => JSON.parse(JSON.stringify(v));

test("stale keys: only a key changed elsewhere to something other than this save", async () => {
  const { staleSettingKeys } = await load("src/lib/settings-save.ts");
  const base = { invoice_prefix: "INV-", receipt_prefix: "RV-", pdc_alert_days: 7 };
  // nobody else changed anything
  assert.deepEqual(plain(staleSettingKeys(base, { invoice_prefix: "INV-", receipt_prefix: "RV-", pdc_alert_days: "7" }, { invoice_prefix: "SI-", receipt_prefix: "RV-", pdc_alert_days: 7 })), []);
  // another PC changed the receipt prefix while this screen still sends the old one (linked numbering group)
  assert.deepEqual(plain(staleSettingKeys(base, { invoice_prefix: "INV-", receipt_prefix: "RC-" }, { invoice_prefix: "SI-", receipt_prefix: "RV-" })), ["receipt_prefix"]);
  // both made the same change: no conflict
  assert.deepEqual(plain(staleSettingKeys(base, { invoice_prefix: "SI-" }, { invoice_prefix: "SI-" })), []);
  // A key this save does not write stays independent. A deliberate clear conflicts.
  assert.deepEqual(plain(staleSettingKeys(base, { pdc_alert_days: 30 }, { invoice_prefix: "SI-" })), []);
  assert.deepEqual(plain(staleSettingKeys(base, { receipt_prefix: null, invoice_prefix: "" }, { invoice_prefix: "SI-", receipt_prefix: "RV-" })), ["invoice_prefix", "receipt_prefix"]);
  assert.deepEqual(plain(staleSettingKeys(base, null, { invoice_prefix: "SI-" })), []);
  // numbers compare by value ("7.00" in the books is 7 on screen)
  assert.deepEqual(plain(staleSettingKeys({ pdc_alert_days: 7 }, { pdc_alert_days: "7.00" }, { pdc_alert_days: 10 })), []);
});

test("save base carries only the loaded values of the keys sent", async () => {
  const { settingsSaveBase } = await load("src/lib/settings-save.ts");
  assert.deepEqual(plain(settingsSaveBase({ a: 1, b: null, c: 3 }, { a: 2, b: "x", z: 1 })), { a: 1, b: null });
  assert.deepEqual(plain(settingsSaveBase(null, { a: 1 })), {});
});

test("server checks the base against the mapped row before writing; the screen sends it", () => {
  const m = readFileSync("src/lib/server/masters.ts", "utf8");
  const i = m.indexOf("export const saveSettings");
  const body = m.slice(i, i + 60000);
  assert.match(body, /delete data\._base/);
  assert.match(body, /const beforeRow = await readRow\(true\)/);
  assert.match(body, /staleSettingKeys\(staleBase, current, proposed\)/);
  assert.match(body, /Changed in another window or on another PC/);
  assert.ok(body.indexOf("staleSettingKeys") < body.indexOf("update settings set"), "check runs before the update");
  const s = readFileSync("src/routes/_authed/settings.tsx", "utf8");
  assert.match(s, /_base: \{ \.\.\.settingsSaveBase\(saver\.kept, data\), \.\.\.base \}/);
  assert.match(s, /saver\.rebase\(keys\)/, "after a refusal the next try compares with what was read again");
});
