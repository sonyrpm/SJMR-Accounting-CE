import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { activeCurrency, formatAmount } from "./amount-format.ts";
import { moneyDecimals, setMoneyDecimals } from "./money.ts";
import { DEMO_COMPANIES, DEMO_PIN, demoByCountry, demoCreated } from "./demo-companies.ts";
import { activeRegime, setActiveRegime } from "./tax/meta.ts";
import { applyWindowProfile } from "./tax/active.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("the two demo companies: UAE and India, 3 users each, admin / admin first, files exist", () => {
  assert.deepEqual(DEMO_COMPANIES.map((d) => d.country), ["AE", "IN", "IN", "GEN"]); // Fix 363: India has two demos (Maharashtra, Kerala)
  for (const demo of DEMO_COMPANIES) {
    assert.deepEqual(demo.users.map((u) => u.username), ["admin", "accountant", "sales"]);
    assert.equal(demo.users[0].password, "admin");
    assert.ok(read(`public${demo.file}`).length > 100000, demo.file);
    const header = JSON.parse(read(`public${demo.file}`)) as { tables: { settings: Array<{ id: string; company_name: string }> } };
    assert.equal(header.tables.settings.find((r) => r.id === "company")?.company_name, demo.name, "the name here is the name inside the file");
  }
  assert.equal(DEMO_PIN, "1234");
  assert.equal(demoByCountry("IN")?.id, "india");
  assert.equal(demoByCountry("XX"), undefined);
});

test("a demo counts as created only when a demo-marked company of its country is in the list", () => {
  const [uae, india] = DEMO_COMPANIES;
  const rows = [{ id: "main", name: "Mine", country: "AE" }, { id: "d", name: uae.name, country: "AE", demo: true }];
  assert.equal(demoCreated(rows, uae), true);
  assert.equal(demoCreated(rows, india), false);
  assert.equal(demoCreated([{ id: "x", name: uae.name, country: "AE" }], uae), false, "an ordinary company with that name is not a demo");
});

test("screens: first-run choice, Companies card, credentials, sign-in hint, no licence count for demos", () => {
  const first = read("src/components/first-company-setup.tsx");
  assert.match(first, /Try a demo company/);
  assert.match(first, /restoreFirstCompanyBackup\(reviewed\.books, \{ demo: true, databaseEngine: databaseChoice \}\)/);
  assert.match(read("src/components/demo-picker.tsx"), /<code>\{u\.username\}<\/code> \/ <code>\{u\.password\}<\/code>/); // Fix 363: the credentials show in the picker's details
  const page = read("src/routes/_authed/companies.tsx");
  assert.match(page, /data-demo-companies/);
  assert.match(page, /createCompanyFromDemo\(demo\)/);
  assert.match(page, /const used = rows\.filter\(\(row\) => !row\.demo\)\.length;/);
  assert.match(page, /const full = limit > 0 && used >= limit;/);
  assert.match(page, /row\.demo \? <Badge tone="warn">Demo<\/Badge>/);
  const lib = read("src/lib/companies.ts");
  assert.match(lib, /\.\.\.\(opts\?\.demo \? \{ demo: true \} : \{\}\)/);
  assert.match(lib, /export async function createCompanyFromDemo/);
  assert.match(read("src/routes/login.tsx"), /<DemoHint \/>/);
  assert.match(read("src/components/demo-hint.tsx"), /DEMO_PIN/);
});

test("a window whose actions run on the main PC takes the open company's regime, currency and decimals from its settings", () => {
  try {
    applyWindowProfile({ tax_regime: "IN", country_code: "IN", currency: "INR", currency_decimals: 2 });
    assert.equal(activeRegime(), "IN");
    assert.equal(activeCurrency(), "INR");
    assert.match(formatAmount(1234567.5, "INR"), /12,34,567\.50/, "lakh grouping for an India company");
    applyWindowProfile({ tax_regime: "AE", country_code: "AE", currency: "AED", currency_decimals: 2 });
    assert.equal(activeRegime(), "AE");
    assert.equal(activeCurrency(), "AED");
    applyWindowProfile(null);
    applyWindowProfile(undefined);
    assert.equal(activeRegime(), "AE", "no settings = nothing changes");
    applyWindowProfile({ tax_regime: "", country_code: "", currency: "", currency_decimals: null });
    assert.equal(moneyDecimals(), 2, "old books without the columns read as the default");
  } finally {
    setActiveRegime("");
    setMoneyDecimals(2);
  }
  const use = read("src/lib/use-app.ts");
  assert.match(use, /applyWindowProfile\(me\?\.settings/);
  const shell = read("src/components/app-shell.tsx");
  assert.equal((shell.match(/primeWindowProfile\(\)/g) || []).length, 2, "both ways into the signed-in window prime it first");
  assert.match(read("src/lib/window-profile.ts"), /setTimeout\(resolve, 4000\)/);
});
