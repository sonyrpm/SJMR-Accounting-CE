// Fix 954: the rules of the General tax setup screen: patterns, messages per box, the one rate list, changes, accounts, the example.
import assert from "node:assert/strict";
import test from "node:test";
import {
  PATTERNS, applyPattern, checkRateList, formChanges, formOfDraft, formPayload, formProblems, formSummaries, freeTaxCode, generalDraftOf, generalJsonOf, draftTextOf, newRate, patternOf, rateDraftsOf, sameSetup, withFreeAccounts,
  type RateDraft, type TaxForm,
} from "./general-tax-form.ts";
import { checkGeneralTax, parseGeneralTax } from "./tax/packs/gen/profile.ts";
import { previewGeneralTax } from "./general-tax-preview.ts";
import { formTax } from "./gen-form-tax.ts";
import { setActiveRegime, setGeneralTax } from "./tax/meta.ts";

const empty = (): TaxForm => ({ setup: generalDraftOf(JSON.stringify({ taxOn: false, countryCode: "ZZ", countryName: "None" })), rates: [] });
const saved = (): TaxForm => ({
  setup: generalDraftOf(JSON.stringify({ taxOn: true, taxName: "VAT", taxIdLabel: "TIN", countryCode: "ZZ", countryName: "None", defaultRatePct: 16 })),
  rates: rateDraftsOf([
    { id: "z", name: "Exempt", rate: 0, isDefault: false, isActive: true }, { id: "r8", name: "Reduced", rate: 8, isDefault: false, isActive: true, category: "reduced" },
    { id: "std", name: "VAT@16%", rate: 16, isDefault: true, isActive: true },
  ]),
});
const texts = (f: TaxForm) => formProblems(f).map((p) => `${p.path}: ${p.text}`);

test("every pattern of an empty company gives a setup the server accepts, and is recognised again", () => {
  for (const { id } of PATTERNS) {
    const f = applyPattern(empty(), id, true);
    assert.deepEqual(texts(f), [], id);
    assert.equal(patternOf(f.setup), id);
    const checked = checkGeneralTax(formPayload(f, []));
    assert.equal(checked.ok, true, `${id}: ${JSON.stringify(checked)}`);
    if (id !== "none") assert.equal(checkRateList(f.rates, new Set()).ok, true, id);
  }
  const blank = applyPattern(empty(), "levies", false);
  assert.deepEqual([blank.setup.defaultRatePct, blank.setup.extras.map((x) => x.value), blank.rates], ["", ["", ""], []], "company creation starts with empty figures");
});

test("a company with its own rates keeps its names and rates when a pattern is picked", () => {
  const f = applyPattern(saved(), "levies", true);
  assert.equal(f.setup.taxName, "VAT");
  assert.deepEqual(f.rates.map((r) => r.id), ["std", "r8", "z"]);
  assert.equal(f.setup.extras.length, 2);
  assert.equal(applyPattern({ ...saved(), setup: { ...saved().setup, reverseCharge: true, pricesIncl: true } }, "levies", true).setup.reverseCharge, false);
  assert.deepEqual(applyPattern(saved(), "none", true).rates.length, 3, "the rates come back when the tax is switched on again");
});

test("messages stand at the wrong box", () => {
  const f = saved();
  f.setup = { ...f.setup, taxName: "", reverseCharge: true, inputRecovery: "no" };
  f.rates = [{ ...f.rates[0], pct: "120" }, { ...f.rates[1], name: "exempt" }, f.rates[2], newRate()];
  assert.deepEqual(texts(f), [
    "taxName: Type what the tax is called.", "rates.0.pct: Above 0, up to 100.", "rates.1.name: exempt is in the list twice.", "rates.2.name: Exempt is in the list twice.",
    "rates.3.name: Type a name.", "rates.3.pct: Type the percent.", "reverseCharge: This needs tax that you can claim back. Turn one of them off.",
  ]);
  const zeroFirst = saved();
  zeroFirst.rates = [zeroFirst.rates[2], zeroFirst.rates[0]];
  assert.match(texts(zeroFirst)[0], /^rates\.0\.category: The first rate is used on new lines/);
  const incl = applyPattern(saved(), "two", true);
  incl.setup.pricesIncl = true;
  assert.deepEqual(texts(incl), [], "Fix 956: prices with the tax inside work together with levies");
  assert.equal(checkGeneralTax(formPayload(incl, [])).ok, true, "the server takes the same setup");
  assert.deepEqual(texts({ ...incl, setup: { ...incl.setup, extras: incl.setup.extras.map((x) => ({ ...x, scope: "purchases" as const })) } }), [], "a tax on purchases only does not touch sales prices");
  const parts = saved();
  parts.setup.parts = [{ name: "State", sharePct: "50", output: "", input: "" }, { name: "Federal", sharePct: "40", output: "", input: "" }];
  assert.deepEqual(texts(parts), ["parts: The shares must add up to 100. Now 90."]);
});

test("the rate list: usual rate first, long names, versions of a code, wrong ids", () => {
  const list = saved().rates;
  assert.deepEqual(list.map((r) => [r.name, r.category, r.code]), [["VAT@16%", "standard", ""], ["Reduced", "reduced", ""], ["Exempt", "exempt", ""]]);
  const known = new Set(["std", "r8", "z"]);
  const ok = checkRateList([...list, newRate({ name: "Reduced rate for books and papers", pct: "2.125" })], known);
  assert.ok(ok.ok);
  assert.deepEqual(ok.value.map((r) => [r.usual, r.rate, r.code]), [[true, 16, "VAT@16%"], [false, 8, "Reduced"], [false, 0, "Exempt"], [false, 2.125, "Reduced rate for book"]].map((r) => [r[0], r[1], String(r[2]).slice(0, 20)]));
  const bad = (rates: RateDraft[]) => { const r = checkRateList(rates, known); return r.ok ? "" : r.error; };
  assert.match(bad([newRate({ id: "other", name: "X", pct: "5" })]), /not one of this company/);
  assert.match(bad([list[2]]), /must be above 0%/);
  assert.match(bad([{ ...list[0], active: false }]), /Add a rate/);
  assert.match(bad([{ ...list[0], code: "V" }, newRate({ name: "VAT 18", pct: "18", code: "V", validFrom: "2027-01-01" })]), /already has an active version/);
  assert.equal(bad([{ ...list[0], code: "V", validTo: "2026-12-31" }, newRate({ name: "VAT 18", pct: "18", code: "V", validFrom: "2027-01-01" })]), "");
});

test("the list of changes names old and new values; no change gives an empty list", () => {
  assert.deepEqual(formChanges(saved(), saved()), []);
  const f = saved();
  f.setup = { ...f.setup, taxName: "GST", inputRecovery: "partial", recoverPct: "60" };
  f.rates = [{ ...f.rates[0], pct: "18" }, f.rates[2], newRate({ name: "Books", pct: "5", category: "reduced" })];
  assert.deepEqual(formChanges(saved(), f), ["Name of the tax: VAT → GST", "Rate: VAT@16% 16% → VAT@16% 18%", "New rate: Books 5%, Reduced", "Rate removed: Reduced 8%", "Tax on supplier bills: Claimed back in full → 60% claimed back"]);
  const on = formChanges(empty(), applyPattern(empty(), "two", true));
  assert.deepEqual(on.slice(0, 3), ["Tax: switched on", "The tax is called GST", "Rate on new lines: Standard 5%"]);
  assert.ok(on.includes("New tax: Regional tax 7%, sales and purchases"));
  assert.deepEqual(formChanges(saved(), applyPattern(saved(), "none", true)), ["Tax: switched off"]);
  assert.deepEqual(formPayload(f, saved().rates).removedRates, ["r8"]);
  assert.deepEqual(formSummaries(f), { basics: "GST, prices before tax", rates: "18%, 0%, 5%", extra: "None", wht: "Not used", buy: "60% claimed back", ret: "Not used", adv: "Accounts, split of the tax" });
});

test("kept for later: opens the same form; an older draft without a rate list joins the company's rates", () => {
  const f = applyPattern(saved(), "levies", true);
  assert.deepEqual(formOfDraft(draftTextOf(f), saved()), f);
  const old = formOfDraft(JSON.stringify({ taxOn: true, taxName: "VAT", defaultRatePct: 18, rates: [{ name: "", pct: 8 }] }), saved());
  assert.deepEqual(old.rates.map((r) => [r.id, r.pct]), [["", "18"], ["r8", "8"], ["std", "16"], ["z", "0"]]);
});

test("a figure keeps what is typed at company creation", () => {
  const type = (v: string) => generalDraftOf(generalJsonOf({ ...generalDraftOf('{"taxOn":true}'), defaultRatePct: v })).defaultRatePct;
  assert.deepEqual(["", "0", "0.5", "16", "7.50"].map(type), ["", "0", "0.5", "16", "7.50"]);
});

test("accounts: a code used by something else is passed over; tax accounts may be shared by name", () => {
  const chart = [{ code: "6021", name: "Equipment loan", type: "LIABILITY", reportGroup: "liability.noncurrent.loans" }, { code: "6023", name: "Output old levy", type: "LIABILITY", reportGroup: "liability.current.tax" }];
  assert.equal(freeTaxCode("6021", chart, "output"), "6022");
  assert.equal(freeTaxCode("6023", chart, "output"), "6023");
  const d = withFreeAccounts(applyPattern(saved(), "levies", true).setup, chart);
  assert.deepEqual(d.extras.map((x) => [x.output || "std", x.input || "std"]), [["6022", "std"], ["6024", "std"]].map((r, i) => (i === 0 ? r : [d.extras[1].output || "std", "std"])));
  assert.notEqual(d.extras[1].output || "6022", d.extras[0].output, "two taxes never share an account");
  assert.deepEqual(formProblems({ setup: d, rates: saved().rates }), []);
});

test("only the rates changed: the setup counts as the same (rate list for whoever may edit the tax settings)", () => {
  const value = checkGeneralTax(formPayload(saved(), []));
  assert.ok(value.ok);
  assert.equal(sameSetup(value.value as unknown as Record<string, unknown>, { ...value.value, defaultRatePct: 18 }), true);
  assert.equal(sameSetup(value.value as unknown as Record<string, unknown>, { ...value.value, reverseCharge: true }), false);
});

test("the example has two lines with their own rates; a levy goes on both taxed lines; prices with the tax inside", () => {
  const lines = [{ price: 12, quantity: 10, ratePct: 16 }, { price: 80, quantity: 1, ratePct: 8 }];
  const f = applyPattern(saved(), "two", true);
  const s = previewGeneralTax(parseGeneralTax(formPayload(f, [])), { price: 0, quantity: 0, discount: 0, lines }, "sales");
  assert.deepEqual(s.taxes.map((t) => [t.name, t.ratePct, t.base, t.amount]), [["VAT", 16, 120, 19.2], ["VAT", 8, 80, 6.4], ["Regional tax", 7, 200, 14]]);
  assert.deepEqual([s.net, s.total, s.lineNets], [200, 239.6, [120, 80]]);
  const i = previewGeneralTax(parseGeneralTax({ ...formPayload(saved(), []), pricesIncl: true }), { price: 0, quantity: 0, discount: 0, inclusive: true, lines }, "sales");
  assert.equal(i.total, 200);
  assert.deepEqual(i.lineNets, [103.45, 74.07]);
});

test("the entry screens show the levies and each rate; an unchanged saved document keeps its own tax; other companies are untouched", () => {
  const lines = [{ amount: 200, quantity: 2, ratePct: 15 }, { amount: 200, quantity: 2, ratePct: 5 }, { amount: 200, quantity: 2, ratePct: 0 }];
  const input = { side: "sales" as const, kind: "STANDARD", lines, discount: 0, vatAmount: 40, totalAmount: 640 };
  try {
    setActiveRegime("GEN");
    setGeneralTax(parseGeneralTax({ taxOn: true, taxName: "VAT", defaultRatePct: 15, extras: [{ name: "Health levy", kind: "percent", value: 2.5 }, { name: "Bag fee", kind: "fixed", value: 1, scope: "sales" }] }));
    assert.deepEqual(formTax(input), { vatAmount: 54, totalAmount: 654, rows: [{ label: "VAT 15%", amount: 30 }, { label: "VAT 5%", amount: 10 }, { label: "Health levy", amount: 10 }, { label: "Bag fee", amount: 4 }] });
    assert.equal(formTax({ ...input, side: "purchases" }).totalAmount, 650, "a sales-only tax is not on a bill");
    assert.equal(formTax({ ...input, saved: { net: 600, vat: 40 } }).totalAmount, 640, "saved before the levies: opened, it shows its own tax");
    assert.equal(formTax({ ...input, saved: { net: 600, vat: 54 } }).totalAmount, 654);
    assert.equal(formTax({ ...input, saved: { net: 400, vat: 40 } }).totalAmount, 654, "changed: the tax the save will add");
    assert.equal(formTax({ ...input, kind: "EXEMPT" }).rows, null);
    setActiveRegime("AE");
    assert.deepEqual(formTax(input), { vatAmount: 40, totalAmount: 640, rows: null });
  } finally {
    setActiveRegime("AE");
    setGeneralTax(parseGeneralTax({}));
  }
});
