import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Sql } from "../db.ts";
import { COA } from "../coa.ts";
import { ADDED_ACCOUNTS, CONDITIONAL_RENAMES } from "../chart-setup.ts";
import { ensureChartAccounts } from "../chart-migrate.ts";
import { ensureAuthReady } from "../ensure-auth.ts";
import { AC } from "../journal.ts";
import { documentRatePercent, kindForRate } from "../tax-options.ts";
import { validateTaxRate } from "../tax-rates.ts";
import { setActiveRegime } from "./meta.ts";
import { standardTaxRatePct, taxAccount, taxAccountCodes } from "./accounts.ts";
import { IN_META } from "./packs/in/meta.ts";
import { IN_SEED, indiaChart } from "./packs/in/seed.ts";
import { AE_SEED } from "./packs/ae/seed.ts";
import { packSeed } from "./seed.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function withIndia(fn: () => void | Promise<void>) {
  return async () => {
    try {
      await fn();
    } finally {
      setActiveRegime("");
    }
  };
}

test("the UAE seed is exactly what the program always used", () => {
  assert.equal(AE_SEED.chart, COA);
  assert.equal(AE_SEED.renames, CONDITIONAL_RENAMES);
  assert.equal(AE_SEED.added, ADDED_ACCOUNTS);
  assert.equal(AE_SEED.defaultRatePct, 5);
  assert.equal(AE_SEED.currency, "AED");
  assert.deepEqual(AE_SEED.reportGroups, {});
  const schema = read("src/lib/tax-schema.ts");
  for (const r of AE_SEED.taxRates) {
    assert.ok(schema.includes(`{ id: "${r.id}", name: "${r.name}", rate: ${r.rate}, isDefault: ${r.isDefault} }`), r.id);
  }
  assert.equal(AE_SEED.taxRates.length, 3);
  assert.equal(AE_SEED.descriptions["6014"], "Sales output VAT. This is not the net amount due to the Federal Tax Authority.");
  assert.equal(AE_SEED.descriptions["6015"], "Net VAT payable after a settlement journal. Sales invoices do not post here.");
});

test("a regime finds its seed; empty is the default country; an unknown regime has none", () => {
  assert.equal(packSeed(""), AE_SEED);
  assert.equal(packSeed("ae"), AE_SEED);
  assert.equal(packSeed("in"), IN_SEED);
  assert.equal(packSeed("ZZ"), null);
});

test("the India chart keeps every fixed account the program posts to, with the same type, and has no UAE words", () => {
  const chart = indiaChart();
  const byCode = new Map(chart.map((r) => [r.code, r]));
  assert.equal(byCode.size, chart.length, "codes are unique");
  const base = new Map(COA.map((r) => [r.code, r]));
  const skip = new Set(["VAT_INPUT", "VAT_OUTPUT"]);
  for (const [key, code] of Object.entries(AC)) {
    if (skip.has(key) || typeof code !== "string") continue;
    const row = byCode.get(code);
    if (!base.get(code)) continue; // not a seeded code (for example a code only some books have)
    assert.ok(row, `${key} ${code} is in the India chart`);
    assert.equal(row?.type, base.get(code)?.type, `${key} ${code} type`);
  }
  assert.equal(chart.length, COA.length - 3 + 9);
  const words = /ADCB|WIO|Federal|\bFTA\b|VAT|Emirate|Visa|Dirham|UAE|TRN|End Of Services/i;
  for (const row of chart) assert.doesNotMatch(row.name, words, `${row.code} ${row.name}`);
  for (const text of Object.values(IN_SEED.descriptions)) assert.doesNotMatch(text, words);
  for (const r of IN_SEED.taxRates) assert.doesNotMatch(r.name, words, r.name);
  assert.deepEqual(chart.map((r) => r.code), [...chart.map((r) => r.code)].sort(), "in code order");
});

test("every tax account of pack IN is in the India chart with the right type and report group", () => {
  const byCode = new Map(IN_SEED.chart.map((r) => [r.code, r]));
  const all = new Set<string>([IN_META.accounts.output, IN_META.accounts.input]);
  for (const [name, part] of Object.entries(IN_META.components)) {
    assert.equal(byCode.get(part.output)?.type, "LIABILITY", `output ${name}`);
    assert.equal(byCode.get(part.input)?.type, "ASSET", `input ${name}`);
    assert.equal(IN_SEED.reportGroups[part.output], "liability.current.tax");
    assert.equal(IN_SEED.reportGroups[part.input], "asset.current.tax");
    all.add(part.output);
    all.add(part.input);
  }
  assert.equal(all.size, 8, "eight different tax accounts");
  assert.equal(byCode.get("6015")?.name, "GST Payable (net)");
  for (const code of Object.keys(IN_SEED.reportGroups)) assert.ok(byCode.has(code), code);
  assert.equal(IN_SEED.currency, "INR");
  assert.equal(IN_SEED.defaultRatePct, 18);
});

test("the India tax rate list: one default at the standard rate, valid names, exempt and zero-rated read correctly", () => {
  const rates = IN_SEED.taxRates;
  assert.equal(new Set(rates.map((r) => r.id)).size, rates.length);
  assert.equal(new Set(rates.map((r) => r.name.toLowerCase())).size, rates.length);
  const defaults = rates.filter((r) => r.isDefault);
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0].rate, 18);
  assert.equal(defaults[0].isActive, true);
  for (const r of rates) {
    const checked = validateTaxRate({ name: r.name, rate: r.rate, type: "Other" }, []);
    assert.ok(checked.ok, r.name);
  }
  assert.equal(kindForRate("Exempt / Nil rated", 0), "EXEMPT");
  assert.equal(kindForRate("Zero rated (export / SEZ)", 0), "ZERO");
  assert.equal(kindForRate("GST@18%", 18), "STANDARD");
  assert.deepEqual(rates.filter((r) => !r.isActive).map((r) => r.rate), [12, 28], "the rates that ended 22 Sep 2025 are kept but inactive");
  assert.deepEqual(rates.filter((r) => r.isActive && r.rate > 0).map((r) => r.rate).sort((a, b) => a - b), [0.25, 3, 5, 18, 40]);
});

test("tax account roles: the main roles as before, components only for a pack that names them", withIndia(() => {
  setActiveRegime("");
  assert.equal(taxAccount("tax.output.VAT"), "6014");
  assert.equal(taxAccount("tax.input.VAT"), "2010");
  assert.deepEqual(taxAccountCodes(), ["6014", "2010"]);
  assert.throws(() => taxAccount("tax.output.CGST"), /Unknown tax account role/);
  setActiveRegime("IN");
  assert.equal(taxAccount("tax.output.CGST"), "6014");
  assert.equal(taxAccount("tax.output.SGST"), "6016");
  assert.equal(taxAccount("tax.output.UTGST"), "6017");
  assert.equal(taxAccount("tax.output.IGST"), "6018");
  assert.equal(taxAccount("tax.input.CGST"), "2010");
  assert.equal(taxAccount("tax.input.SGST"), "2011");
  assert.equal(taxAccount("tax.input.UTGST"), "2012");
  assert.equal(taxAccount("tax.input.IGST"), "2013");
  assert.throws(() => taxAccount("tax.output.CGST", "AE"), /Unknown tax account role/, "an explicit UAE regime has no components");
  assert.deepEqual(taxAccountCodes(), ["6014", "2010", "6016", "2011", "6017", "2012", "6018", "2013"]);
}));

test("the standard rate comes from the open company's pack where it used to be a fixed 5", withIndia(() => {
  setActiveRegime("");
  assert.equal(standardTaxRatePct(), 5);
  assert.equal(documentRatePercent("STANDARD", null), 5);
  setActiveRegime("IN");
  assert.equal(standardTaxRatePct(), 18);
  assert.equal(documentRatePercent("STANDARD", null), 18);
  assert.equal(documentRatePercent("STANDARD", 12), 12);
  assert.equal(documentRatePercent("ZERO", null), 0);
  for (const file of ["src/lib/server/helpers.ts", "src/lib/server/tax-rates.ts", "src/lib/server/quotes.ts", "src/lib/tax-options.ts", "src/components/invoice-form.tsx", "src/components/purchase-form.tsx"]) {
    const text = read(file);
    assert.doesNotMatch(text, /vat_rate(_pct)?\)? \|\| 5\b|\?\? 5\)|vatPercent\)\) : 5\)|vatRatePct\) \|\| 5\)|"" \? 5 :|vatAmount > 0 \? 5 :|stored \? 5 :|return 5;/, file);
  }
}));

type Call = { text: string; params: unknown[] };
function recorder(answers: (text: string) => unknown[] | undefined = () => undefined) {
  const calls: Call[] = [];
  const sql = (async () => []) as unknown as Sql;
  sql.query = (async (text: string, params: unknown[] = []) => {
    calls.push({ text: text.replace(/\s+/g, " ").trim(), params });
    return answers(text) ?? [];
  }) as Sql["query"];
  return { sql, calls };
}

test("a new India company starts with the India chart, INR, 18% and the India tax rate list", async () => {
  const { sql, calls } = recorder();
  const r = await ensureAuthReady(sql, { regime: "IN" });
  assert.equal(r.brandNew, true);
  const settings = calls.find((c) => /^insert into settings/.test(c.text));
  assert.ok(settings);
  assert.equal(settings?.params[1], 18);
  assert.equal(settings?.params[2], "INR");
  const coaNames = calls.filter((c) => /^insert into accounts/.test(c.text)).flatMap((c) => c.params).filter((p) => typeof p === "string") as string[];
  assert.ok(coaNames.includes("Output SGST") && coaNames.includes("Input IGST") && coaNames.includes("Bank Account-1"));
  assert.ok(!coaNames.some((n) => /Federal|VAT|ADCB/.test(n)));
  assert.equal(calls.filter((c) => /^delete from tax_rates/.test(c.text)).length, 1);
  const rateInserts = calls.filter((c) => /^insert into tax_rates/.test(c.text));
  assert.equal(rateInserts.length, 9);
  assert.deepEqual(rateInserts.find((c) => c.params[0] === "tax-gst18")?.params, ["tax-gst18", "GST@18%", 18, true, true]);
});

test("a new UAE company is seeded exactly as before: UAE chart, AED, 5%, and the tax rates are left to the migration", async () => {
  for (const regime of [undefined, "", "AE"]) {
    const { sql, calls } = recorder();
    await ensureAuthReady(sql, regime === undefined ? undefined : { regime });
    const settings = calls.find((c) => /^insert into settings/.test(c.text));
    assert.equal(settings?.params[1], 5);
    assert.equal(settings?.params[2], "AED");
    const names = calls.filter((c) => /^insert into accounts/.test(c.text)).flatMap((c) => c.params).filter((p) => typeof p === "string") as string[];
    for (const row of COA) assert.ok(names.includes(row.name), row.name);
    assert.equal(calls.some((c) => /tax_rates/.test(c.text)), false);
  }
});

test("a country this version has no seed for is refused; an existing company is not seeded again", async () => {
  const none = recorder();
  await assert.rejects(() => ensureAuthReady(none.sql, { regime: "ZZ" }), /no chart of accounts/);
  assert.equal(none.calls.some((c) => /^insert/.test(c.text)), false);
  const existing = recorder((text) => (/select id from settings/.test(text) ? [{ id: "company" }] : undefined));
  const r = await ensureAuthReady(existing.sql, { regime: "IN" });
  assert.equal(r.brandNew, false);
  assert.equal(existing.calls.some((c) => /^insert into (settings|accounts|tax_rates)|^delete/.test(c.text)), false);
});

function chartBooks(regime: string | null, rows: Array<{ code: string; name: string; type: string }>) {
  return recorder((text) => {
    if (/select tax_regime from settings/.test(text)) return regime === null ? undefined : [{ tax_regime: regime }];
    if (/select code, name, type, report_group, description from accounts/.test(text)) return rows.map((r) => ({ ...r, report_group: null, description: null }));
    if (/select code, type, report_group from accounts/.test(text)) return rows.map((r) => ({ code: r.code, type: r.type, report_group: null }));
    return undefined;
  });
}

test("the account clean-up on open follows the company's country: India gets no UAE accounts, UAE gets what it always got", async () => {
  const uae = chartBooks("AE", COA.filter((r) => r.code !== "6015").map(({ code, name, type }) => ({ code, name, type })));
  await ensureChartAccounts(uae.sql);
  const fta = uae.calls.find((c) => /^insert into accounts/.test(c.text) && c.params.includes("Federal Tax Authority - Payable"));
  assert.ok(fta, "UAE book still gets the Federal Tax Authority account");
  assert.equal(fta?.params[1], "6015");
  const d6014 = uae.calls.find((c) => /update accounts set description/.test(c.text) && c.params[1] === "6014");
  assert.equal(d6014?.params[0], "Sales output VAT. This is not the net amount due to the Federal Tax Authority.");

  const old = chartBooks(null, COA.filter((r) => r.code !== "6015").map(({ code, name, type }) => ({ code, name, type })));
  await ensureChartAccounts(old.sql);
  assert.ok(old.calls.some((c) => /^insert into accounts/.test(c.text) && c.params.includes("Federal Tax Authority - Payable")), "old books with no regime are UAE books");

  const india = chartBooks("IN", IN_SEED.chart.map(({ code, name, type }) => ({ code, name, type })));
  await ensureChartAccounts(india.sql);
  assert.equal(india.calls.some((c) => /^insert into accounts/.test(c.text)), false, "no account is added to an India company");
  const groups = india.calls.filter((c) => /update accounts set report_group/.test(c.text));
  assert.equal(groups.find((c) => c.params[1] === "2011")?.params[0], "asset.current.tax");
  assert.equal(groups.find((c) => c.params[1] === "6018")?.params[0], "liability.current.tax");
  const d6016 = india.calls.find((c) => /update accounts set description/.test(c.text) && c.params[1] === "6016");
  assert.match(String(d6016?.params[0]), /Output SGST/);
  assert.equal(india.calls.some((c) => /update accounts set description/.test(c.text) && /Federal|VAT/.test(String(c.params[0]))), false);

  const unknown = chartBooks("ZZ", IN_SEED.chart.map(({ code, name, type }) => ({ code, name, type })));
  await ensureChartAccounts(unknown.sql);
  assert.equal(unknown.calls.some((c) => /^insert into accounts|update accounts set description/.test(c.text)), false, "an unknown regime gets nothing from another country");
});

test("the new-company step passes the chosen country to the seed", () => {
  assert.match(read("src/lib/companies.ts"), /auth\.ensureAuthReady\(sql, \{ regime: country\.regime \}\);/);
});
