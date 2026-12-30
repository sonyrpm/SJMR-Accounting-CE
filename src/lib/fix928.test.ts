// Fix 928: the groups of Settings: one place and one name per setting, and every old link opens the new place.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { groupOfSlug, groupSlug, SETTINGS_GROUPS, SETTINGS_SECTIONS, settingsHref, settingsLink, visibleSettingsSections } from "./settings-navigation.ts";
import { SECTION_HELP, SETTINGS_SEARCH_WORDS, setupSearchResults } from "./settings-view.ts";

const read = (file: string) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const page = read("src/routes/_authed/settings.tsx");
const defaults = read("src/lib/settings-defaults.ts");
const reasons = defaults.slice(defaults.indexOf("NO_RESET_REASON"), defaults.indexOf("export function resetSection"));
const context = { desktop: true, noTax: false, admin: true };

test("the accepted arrangement: groups, lines and their order", () => {
  const lines = (group: string) => SETTINGS_SECTIONS.filter((s) => s.group === group).map((s) => s.label);
  assert.deepEqual(Object.fromEntries(SETTINGS_GROUPS.map((group) => [group, lines(group)])), {
    Company: ["Company profile", "Currency & financial year", "Tax", "E-invoicing", "Companies"],
    "Sales & stock": ["Sales & purchases", "Stock & items", "Petty cash", "Job work", "Manufacturing"],
    "Documents & print": ["Numbers & prefixes", "Invoice design", "Voucher design", "Titles & bank details", "Report design", "Cheques", "Print & PDF"],
    People: ["Users & access", "Leave & gratuity"],
    "PC & backup": ["Backup", "Network & internet", "This installation"],
    "My settings": ["Display", "Dashboard", "Keyboard shortcuts"],
  });
  for (const group of SETTINGS_GROUPS) assert.equal(groupOfSlug(groupSlug(group)), group);
});

test("every line has a hint and search words; every page of Settings has its text, its help and a reset or the reason why not", () => {
  for (const s of SETTINGS_SECTIONS) {
    assert.ok(SETTINGS_SEARCH_WORDS[s.id], s.id);
    if (s.id !== "home") assert.ok(s.hint, s.id);
    if (s.path || s.id === "home") continue;
    assert.ok(page.includes(`{section === "${s.id}"`), `${s.id} is drawn`);
    assert.ok(SECTION_HELP[s.id], `${s.id} help`);
    assert.ok(defaults.includes(`id: "${s.id}"`) !== new RegExp(`^  "?${s.id}"?: "`, "m").test(reasons), `${s.id} reset`);
  }
  assert.deepEqual(Object.keys(SETTINGS_SEARCH_WORDS).filter((id) => !SETTINGS_SECTIONS.some((s) => s.id === id)), []);
});

test("old links open the new place", () => {
  const ids = new Set<string>(SETTINGS_SECTIONS.map((s) => s.id));
  for (const [link, id, anchor] of [["my-prefs", "ui", "display-mine"], ["backup-folder", "backup", "backup-folder"], ["backup-folder/backup-folder", "backup", "backup-folder"],
    ["company/company-currency", "currency", "company-currency"], ["numbering/financial-year-start", "currency", "financial-year-start"], ["company/company-name", "company", "company-name"], ["", "", ""]] as const) {
    assert.deepEqual(settingsLink(link), { id, anchor }, link);
    if (id) assert.ok(ids.has(id), id);
  }
  assert.deepEqual(settingsLink("admin"), { href: "/users?tab=switches" });
  assert.deepEqual(settingsLink("system"), { id: "system", anchor: "" });
  const entry = (id: string) => SETTINGS_SECTIONS.find((s) => s.id === id)!;
  assert.deepEqual([settingsHref(entry("home")), settingsHref(entry("tax"), "tax-rates"), settingsHref(entry("voucher")), settingsHref(entry("backup"), "backup-folder")], ["/settings", "/settings#tax/tax-rates", "/invoice-design#voucher", "/backup#backup-folder"]);
});

test("the search finds a setting by its plain name and jumps to a place that exists", () => {
  const first = (query: string) => setupSearchResults(SETTINGS_SECTIONS, query, context)[0];
  for (const [query, id] of [["menu size", "ui"], ["employee prefix", "numbering"], ["backup folder", "backup"], ["currency", "currency"], ["financial year", "currency"], ["stock below zero", "inventory"]]) {
    assert.ok(setupSearchResults(SETTINGS_SECTIONS, query, context).some((r) => r.section === id), query);
  }
  assert.equal(first("side menu").anchor, "display-pc");
  assert.equal(first("hi-sec").href, "/users?tab=signin");
  assert.equal(setupSearchResults(SETTINGS_SECTIONS, "hi-sec", { ...context, admin: false }).some((r) => r.href), false, "those tabs are for administrators");
  const sources = ["src/routes/_authed/settings.tsx", "src/routes/_authed/backup.tsx", "src/components/display-settings.tsx", "src/components/currency-fields.tsx", "src/components/stock-valuation-card.tsx", "src/components/inventory-catalog-settings.tsx", "src/components/backup-folder-card.tsx"].map(read).join("\n");
  for (const word of "company tax trn round numbering currency year bank stock category pdf remote folder drive dark menu personal logo".split(" ")) {
    for (const r of setupSearchResults(SETTINGS_SECTIONS, word, context)) if (r.anchor) assert.ok(sources.includes(`id="${r.anchor}"`), r.anchor);
  }
});

test("rights: Display is for everybody", () => {
  const base = { canView: () => true, isEnabled: () => true, role: "ADMIN", office: true, einvoicing: true };
  const ids = (over: object) => visibleSettingsSections({ ...base, ...over }).map((s) => s.id);
  assert.ok(ids({}).includes("modules") && !ids({ role: "ACCOUNTANT" }).includes("modules"));
  assert.deepEqual(ids({ role: "SALES", canView: () => false }), ["home", "ui", "dashboard-settings", "shortcuts"]);
});

test("nothing names a page that is gone, and the paid pages are not listed", () => {
  assert.equal(SETTINGS_SECTIONS.some((s) => ["whatsapp", "email", "excel", "bill-scanning", "tally", "files", "approvals", "phones", "database"].includes(s.id)), false);
  for (const id of [...page.matchAll(/jump\("([^"]+)"/g)].map((m) => m[1])) assert.ok(SETTINGS_SECTIONS.some((s) => s.id === id), id);
  for (const file of ["src/components/app-shell.tsx", "src/lib/invoice-below-paid.ts", "src/lib/tax/packs/ae/pint-ae.ts", "desktop/einvoice-provider.mjs", "src/lib/voucher-checks.ts", "src/routes/_authed/invoice-design.tsx"])
    assert.doesNotMatch(read(file), /Tax (&|&amp;) Sales|Company Profile|UI Settings|Accounting \/ Excel|Invoice Designer/, file);
});
