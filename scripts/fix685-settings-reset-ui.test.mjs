// Fix 685: help on every Settings tab and the reset bar (preview, confirm, normal save path).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const tsUrl = (p, map = {}) => {
  let js = ts.transpileModule(readFileSync(p, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const [from, to] of Object.entries(map)) js = js.split(`"${from}"`).join(`"${to}"`);
  return "data:text/javascript;base64," + Buffer.from(js).toString("base64");
};
const urls = () => {
  const save = tsUrl("src/lib/settings-save.ts");
  const audit = tsUrl("src/lib/settings-audit.ts", { "./settings-save": save });
  const defaults = tsUrl("src/lib/settings-defaults.ts", { "./settings-save": save, "./settings-audit": audit });
  const view = tsUrl("src/lib/settings-view.ts", { "./nav-menu.ts": tsUrl("src/lib/nav-menu.ts") });
  return { defaults, view };
};

test("every Settings tab has help, and every tab either resets or says why not", async () => {
  const { defaults, view } = urls();
  const { SECTION_HELP, SETTINGS_SEARCH_WORDS } = await import(view);
  const { RESET_SECTIONS, NO_RESET_REASON } = await import(defaults);
  const { SETTINGS_SECTIONS } = await import(tsUrl("src/lib/settings-navigation.ts"));
  const ids = SETTINGS_SECTIONS.filter((entry) => !entry.path).map(({ id }) => id);
  assert.ok(ids.length >= 14, ids.join());
  for (const id of ids) {
    assert.ok(SECTION_HELP[id]?.summary.length > 20, `help for ${id}`);
    assert.ok(SECTION_HELP[id].scope, `scope for ${id}`);
    if (id !== "home") assert.ok(RESET_SECTIONS.some((r) => r.id === id) || NO_RESET_REASON[id], `reset or reason for ${id}`);
  }
  for (const { id } of SETTINGS_SECTIONS) assert.ok(SETTINGS_SEARCH_WORDS[id], id);
  for (const id of ["sales", "inventory", "jobs", "pdf", "design", "ui"]) assert.ok(RESET_SECTIONS.some((r) => r.id === id), id);
  for (const id of ["company", "tax", "numbering"]) assert.ok(NO_RESET_REASON[id], id);
});

test("reset bar: preview first, refuses with unsaved edits, saves only the listed values through saveSettings with the stale base and the reset marker", () => {
  const c = readFileSync("src/components/settings-reset.tsx", "utf8");
  assert.ok(c.indexOf("settingsResetPreview({ data: { section: id } })") > 0);
  assert.match(c, /if \(unsaved\)/);
  assert.match(c, /for \(const c of plan\.changes\) data\[c\.key\] = c\.to/);
  assert.match(c, /saveSettings\(\{ data: \{ \.\.\.data, _base: plan\.baseline, _reset: id \} \}\)/);
  assert.match(c, /Reset these settings/);
  assert.match(c, /Reset section to defaults/);
  assert.match(c, /audit log/);
  const s = readFileSync("src/routes/_authed/settings.tsx", "utf8");
  assert.match(s, /<SectionHelpBlock id=\{section\} \/>/);
  assert.match(s, /<ResetSectionBar[\s\S]*canEdit=\{canSave\}[\s\S]*unsaved=\{saver\.dirty\}/);
});
