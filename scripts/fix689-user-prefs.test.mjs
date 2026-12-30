// Fix 689: per-user preferences: own choices on top of the company value; nothing changes for a user who saved none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const load = async (p) => {
  const js = ts.transpileModule(readFileSync(p, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
};
const plain = (v) => JSON.parse(JSON.stringify(v));

test("no saved preference = the company value; a saved one wins only for that key", async () => {
  const { mergeUserPrefs } = await load("src/lib/user-prefs.ts");
  const company = { ui_new_window_browser: true, ui_scroll_browser: false, ui_save_delay_sec: 10, company_name: "A" };
  assert.equal(mergeUserPrefs(company, {}), company);
  assert.equal(mergeUserPrefs(company, null), company);
  assert.deepEqual(plain(mergeUserPrefs(company, { ui_scroll_browser: true, ui_save_delay_sec: 3 })), { ...company, ui_scroll_browser: true, ui_save_delay_sec: 3 });
  // a stored key that is not personal never overrides a company setting
  assert.deepEqual(plain(mergeUserPrefs(company, { company_name: "B", vat_rate: 0 })), company);
});

test("patches: set, clear back to the company value, refuse unknown keys and bad values", async () => {
  const { applyPrefsPatch, parseUserPrefs, cleanUserPrefs } = await load("src/lib/user-prefs.ts");
  let p = applyPrefsPatch({}, { ui_scroll_electron: true, ui_save_delay_sec: "99" });
  assert.deepEqual(plain(p), { ui_scroll_electron: true, ui_save_delay_sec: 60 });
  p = applyPrefsPatch(p, { ui_scroll_electron: null });
  assert.deepEqual(plain(p), { ui_save_delay_sec: 60 });
  assert.throws(() => applyPrefsPatch(p, { vat_rate: 5 }), /not a personal preference/);
  assert.throws(() => applyPrefsPatch(p, { ui_scroll_browser: "yes" }), /Invalid value/);
  assert.throws(() => applyPrefsPatch(p, null), /Invalid preferences/);
  assert.deepEqual(plain(parseUserPrefs("not json")), {});
  assert.deepEqual(plain(parseUserPrefs('{"ui_hscroll_browser":true,"x":1}')), { ui_hscroll_browser: true });
  assert.deepEqual(plain(cleanUserPrefs([1])), {});
});

test("server: own row only, no Settings permission, audit row, table added without touching data", () => {
  const s = readFileSync("src/lib/server/user-prefs.ts", "utf8");
  assert.ok(!/requireModule/.test(s), "no module permission");
  assert.match(s, /ensureStaff\(sql, userId\)/);
  assert.match(s, /where staff_id = \$1", \[staffId\]/);
  assert.match(s, /\[staff\.id, JSON\.stringify\(next\)\]/);
  assert.ok(!/data\.(staff_?id|userId)/.test(s), "the client never names the user");
  assert.match(s, /action: "USER_PREFERENCES"/);
  const mig = readFileSync("migrations/0142_user_preferences.sql", "utf8");
  assert.match(mig, /create table if not exists user_preferences/);
  assert.ok(!/drop |delete |alter table settings/i.test(mig.replace(/--.*$/gm, "")));
  assert.match(readFileSync("src/lib/books-repair.ts", "utf8"), /create table if not exists user_preferences/);
  assert.match(readFileSync("desktop/feature-schema.mjs", "utf8"), /create table if not exists user_preferences/);
  const man = readFileSync("desktop/server-fns-manifest.mjs", "utf8");
  assert.match(man, /"user-prefs\.getMyPreferences"/);
  assert.match(man, /"user-prefs\.saveMyPreferences"/);
});

test("screens: the app shell publishes the merged prefs; save delay follows them; Display is reachable by everyone", () => {
  const shell = readFileSync("src/components/app-shell.tsx", "utf8");
  assert.match(shell, /prefsFromSettings\(mergeUserPrefs\(settings/);
  assert.match(shell, /href="\/settings#ui"/);
  const hold = readFileSync("src/lib/save-hold.ts", "utf8");
  assert.match(hold, /useUiPrefs\(\)/);
  assert.ok(!/settings\?\.ui_save_delay_sec/.test(hold));
  const page = readFileSync("src/routes/_authed/settings.tsx", "utf8");
  const nav = readFileSync("src/lib/settings-navigation.ts", "utf8");
  assert.match(nav, /\{ id: "ui", label: "Display"/);
  assert.match(nav, /"my-prefs": \{ id: "ui"/, "an old link still opens it");
  assert.match(nav, /case "ui":[\s\S]{0,100}return Boolean\(access.role\)/);
  assert.match(page, /section === "ui" \? <DisplaySettings company=/);
});
