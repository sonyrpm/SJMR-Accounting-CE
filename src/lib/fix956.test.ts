// Fix 956: levies per rate, prices that hold the levies, the setup form, tax-free customers. Pure rules.
import assert from "node:assert/strict";
import test from "node:test";
import { computeExtras, savedExtrasOf, splitGeneralInclusive } from "./general-extras.ts";
import { activeRates, applyPattern, changeRate, draftTextOf, extraRatesProblem, formChanges, formOfDraft, formPayload, formProblems, generalDraftOf, newRate, patternOf, taxedCodes, tickExtraRate, type TaxForm } from "./general-tax-form.ts";
import { previewGeneralTax } from "./general-tax-preview.ts";
import { formTax, inclusiveSplit } from "./gen-form-tax.ts";
import { genInclStart, orderInclOffered } from "./gen-doc-rules.ts";
import { money, setMoneyDecimals } from "./money.ts";
import { noteDocPercent } from "./note-vat.ts";
import { cleanTaxFree, exemptRateOf, taxFreeNote, taxFreeOn, taxFreeWord } from "./tax-free.ts";
import { setActiveRegime, setGeneralTax } from "./tax/meta.ts";
import { checkGeneralTax, parseGeneralTax } from "./tax/packs/gen/profile.ts";

const setup = (extras: unknown[], more = {}) => parseGeneralTax({ taxOn: true, taxName: "VAT", taxIdLabel: "TIN", defaultRatePct: 16, extras, ...more });
const health = { name: "Health levy", kind: "percent", value: 2.5 };
const excise = { name: "Excise", kind: "fixed", value: 0.75, rates: ["Drinks"] };

test("a levy goes on the lines whose rate it names; a line without tax never gets one", () => {
  const { extras } = setup([health, excise, { name: "Late", kind: "percent", value: 10, compound: true, rates: ["drinks "] }]);
  assert.deepEqual(extras.map((x) => x.rates), [undefined, ["Drinks"], ["drinks"]]);
  const r = computeExtras(extras, "sales", [
    { amount: 120, quantity: 10, tax: 19.2, ratePct: 16, code: "DRINKS" }, { amount: 80, quantity: 1, tax: 12.8, ratePct: 16, code: "Standard" },
    { amount: 50, quantity: 1, tax: 0, ratePct: 0, code: "Drinks" }, { amount: 10, quantity: 1, tax: 1.6, ratePct: 16 },
  ], 0);
  assert.deepEqual(r.taxes.map((t) => [t.name, t.base, t.amount, t.lines]), [
    ["Health levy", 210, 5.25, [3, 2, 0, 0.25]], ["Excise", 10, 7.5, [7.5, 0, 0, 0]], ["Late", 149.7, 14.97, [14.97, 0, 0, 0]]]); // (120 + 19.20 + 3 + 7.50) x 10%
  assert.deepEqual(savedExtrasOf(JSON.stringify(r.taxes)).map((x) => x.lines), [[3, 2, 0, 0.25], [7.5, 0, 0, 0], [14.97, 0, 0, 0]]);
});

test("the customer pays exactly the typed price, whatever the levies, the discount and the currency decimals", () => {
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  try {
    for (const dec of [2, 0, 3]) {
      setMoneyDecimals(dec);
      const unit = 1 / 10 ** dec;
      for (let k = 0; k < 4000; k += 1) {
        const { extras } = setup([{ ...health, value: 1 + rnd(9) }, { ...excise, value: dec ? 0.75 : 3 }, { name: "Comp", kind: "percent", value: 1 + rnd(12), compound: true }].slice(rnd(3)));
        const lines = Array.from({ length: 1 + rnd(4) }, () => ({ quantity: 1 + rnd(9), unitPrice: 0, unitPriceIncl: money(20 + rnd(90000) / 100), ratePct: [16, 8, 0][rnd(3)], code: rnd(2) ? "Drinks" : "Standard" }));
        const gross = money(lines.reduce((a, l) => a + money(l.quantity * l.unitPriceIncl), 0));
        const discount = rnd(2) ? money(rnd(800) / 100) : 0;
        const s = splitGeneralInclusive(extras, lines, { discount, discountIncl: discount })!;
        assert.ok(Math.abs(s.totalAmount + s.extra.total - (gross - discount)) < unit / 2, `${dec} ${JSON.stringify(lines)} ${s.totalAmount + s.extra.total} ${gross - discount}`);
        assert.ok(Math.abs(s.subtotal - s.discount + s.vatAmount - s.totalAmount) < unit / 2);
        // the line's own tax stays within the rounding of its percent
        s.lines.forEach((l, i) => assert.ok(Math.abs(l.vatAmount - (l.taxable * lines[i].ratePct) / 100) <= unit * 3.6 + 1e-9, `${l.vatAmount} of ${l.taxable}`));
      }
    }
  } finally {
    setMoneyDecimals(2);
  }
  const mixed = splitGeneralInclusive(setup([health]).extras, [{ quantity: 1, unitPrice: 0, unitPriceIncl: 118.5, ratePct: 16 }, { quantity: 2, unitPrice: 50, ratePct: 16 }], { discount: 20, discountIncl: 20 })!;
  assert.deepEqual([mixed.subtotal, mixed.discount, mixed.discountIncl, mixed.vatAmount, mixed.extra.total], [200, 20, null, 28.8, 4.5], "a line before tax: the discount is before tax");
  assert.throws(() => splitGeneralInclusive(setup([{ ...excise, value: 5 }]).extras, [{ quantity: 1, unitPrice: 0, unitPriceIncl: 4, ratePct: 16, code: "Drinks" }], {}), /lower than the tax per unit/);
  assert.equal(splitGeneralInclusive(setup([health]).extras, [{ quantity: 1, unitPrice: 5, ratePct: 16 }], {}), null);
});

const form = (extras: unknown[]): TaxForm => ({ setup: generalDraftOf(JSON.stringify(setup(extras))), rates: [newRate({ id: "a", name: "Standard", pct: "16" }), newRate({ id: "b", name: "Drinks", pct: "16" }), newRate({ id: "c", name: "Exempt", pct: "0", category: "exempt" })] });

test("the setup form: tick the rates, rename a rate, take a rate out, the sixth pattern, up to six taxes", () => {
  const f = form([health, excise]);
  assert.equal(patternOf(f.setup), "levies");
  assert.deepEqual(taxedCodes(f), ["Standard", "Drinks"]);
  const [h, e] = f.setup.extras;
  assert.deepEqual([tickExtraRate(f, h, "Drinks", false), tickExtraRate(f, e, "Standard", true), tickExtraRate(f, e, "Drinks", false)], [["Standard"], null, []]);
  const none = { ...f, setup: { ...f.setup, extras: [{ ...e, rates: [] }] } };
  assert.deepEqual(formProblems(none).map((p) => [p.path, p.text]), [["extras.0.rates", "Tick at least one rate."]]);
  const renamed = changeRate(f, 1, { name: "Soft drinks" });
  assert.deepEqual([renamed.rates[1].name, renamed.setup.extras[1].rates], ["Soft drinks", ["Soft drinks"]]);
  assert.deepEqual(formProblems(renamed), []);
  assert.match(formChanges(f, { ...f, setup: { ...f.setup, extras: [h, { ...e, rates: null }] } }).join("|"), /only on Drinks → Excise 0.75 a unit, sales and purchases/);
  const sent = formPayload({ ...f, setup: { ...f.setup, extras: [{ ...e, rates: ["Drinks", "Standard"] }] }, rates: [f.rates[0], f.rates[2]] }, f.rates) as { extras: Array<{ rates?: string[] }>; removedRates: string[] };
  assert.deepEqual([sent.extras[0].rates, sent.removedRates], [["Standard"], ["b"]], "a rate taken out of the list leaves the levy");
  assert.deepEqual(formOfDraft(draftTextOf(f), f).setup.extras.map((x) => x.rates), [null, ["Drinks"]]);
  const goods = applyPattern({ setup: generalDraftOf(""), rates: [] }, "goods", true);
  assert.deepEqual([patternOf(goods.setup), goods.setup.extras[0].rates, activeRates(goods.rates).map((r) => r.name), formProblems(goods)], ["goods", ["Drinks"], ["Standard", "Drinks", "Exempt"], []]);
  const own = applyPattern(form([]), "goods", true);
  assert.deepEqual([own.setup.extras[0].rates, formProblems(own).map((p) => p.path)], [[], ["extras.0.rates"]], "a company with its own rates ticks them itself");
  const six = Array.from({ length: 6 }, (_, i) => ({ name: `Levy ${i}`, kind: "percent", value: 1 }));
  const ok = checkGeneralTax({ ...setup(six), countryCode: "KE", pricesIncl: true });
  assert.ok(ok.ok && ok.value.extras[5].output === "6026" && ok.value.pricesIncl);
  assert.equal(checkGeneralTax({ ...setup([]), countryCode: "KE", extras: [...six, { ...six[0], name: "x" }] }).ok, false);
  assert.match((checkGeneralTax({ ...setup([]), countryCode: "KE", extras: [{ ...excise, rates: [] }] }) as { error: string }).error, /choose at least one rate/);
  assert.match(extraRatesProblem(setup([excise]).extras, [{ code: "Drinks", rate: 16, active: false }]), /Drinks/);
  assert.equal(extraRatesProblem(setup([health, excise]).extras, [{ code: "drinks", rate: 16, active: true }]), "");
});

test("the example and the entry screens use the same split as the save", () => {
  const s = setup([health, excise], { pricesIncl: true });
  const p = previewGeneralTax(s, { price: 0, quantity: 0, discount: 0, inclusive: true, lines: [{ price: 12, quantity: 10, code: "Drinks" }, { price: 80, quantity: 1, code: "Standard" }] }, "sales");
  assert.equal(p.total, 200);
  assert.equal(money(p.journal.reduce((a, j) => a + j.debit - j.credit, 0)), 0);
  try {
    setActiveRegime("GEN");
    setGeneralTax(s);
    const lines = [{ quantity: 10, unitPrice: 12, unitPriceIncl: 12, ratePct: 16, code: "Drinks" }, { quantity: 1, unitPrice: 80, unitPriceIncl: 80, ratePct: 16, code: "Standard" }];
    const split = inclusiveSplit(lines, { discount: 0, kind: "STANDARD" });
    const t = formTax({ side: "sales", kind: "STANDARD", split, discount: 0, vatAmount: split!.vatAmount, totalAmount: split!.totalAmount, lines: lines.map((l) => ({ amount: 0, quantity: l.quantity, ratePct: 16, code: l.code })) });
    assert.equal(t.totalAmount, 200);
    assert.deepEqual(t.rows!.map((r) => r.label), ["VAT 16%", "Health levy", "Excise"]);
    assert.equal(inclusiveSplit(lines, { discount: 0, kind: "EXEMPT" })!.totalAmount, 200);
    // opened and untouched after the levies changed: the saved tax is shown
    const saved = formTax({ side: "sales", kind: "STANDARD", discount: 0, vatAmount: 16, totalAmount: 116, lines: [{ amount: 100, quantity: 1, ratePct: 16, code: "Standard" }], saved: { net: 100, vat: 21, unchanged: true } });
    assert.deepEqual(saved, { vatAmount: 21, totalAmount: 121, rows: [{ label: "VAT as saved", amount: 21 }] });
    assert.deepEqual([orderInclOffered(), genInclStart()], [false, { inclTick: true }]);
    assert.equal(Math.round(noteDocPercent({ vatKind: "STANDARD", vatRatePct: 16, net: 200, vat: 44.5 }) * 100) / 100, 22.25);
    assert.equal(noteDocPercent({ vatKind: "STANDARD", vatRatePct: 16, net: 33.33, vat: 5.34 }), 16);
    setActiveRegime("AE");
    assert.deepEqual([orderInclOffered(), noteDocPercent({ vatKind: "STANDARD", vatRatePct: 5, net: 200, vat: 5 })], [true, 5]);
  } finally {
    setActiveRegime("AE");
    setGeneralTax(parseGeneralTax({}));
  }
});

test("a tax-free customer: checked fields, dates, words and the exempt rate", () => {
  assert.deepEqual(cleanTaxFree({ tax_free: false, tax_free_cert: "x" }), { ok: true, value: { tax_free: false, tax_free_cert: "", tax_free_until: "" } });
  assert.equal(cleanTaxFree({ tax_free: true, tax_free_cert: "x".repeat(61) }).ok, false);
  assert.equal(cleanTaxFree({ tax_free: true, tax_free_until: "2026-13-40" }).ok, false);
  const c = { tax_free: true, tax_free_cert: "EX-1", tax_free_until: "2026-12-31" };
  assert.deepEqual([taxFreeOn(c, "2026-12-31"), taxFreeOn(c, "2027-01-01"), taxFreeOn({ tax_free: true }, "2099-01-01"), taxFreeOn(null, "2026-01-01")], [true, false, true, false]);
  assert.equal(taxFreeNote(c, "GST"), "No GST: tax-free customer, certificate EX-1, valid until 31/12/2026");
  assert.equal(taxFreeWord(c, "2027-01-01", "GST"), "The certificate of this customer ended on 31/12/2026. GST is added.");
  const rate = (id: string, category: string, more = {}) => ({ id, name: id, rate: 0, isActive: true, code: id, category, scope: "both", ...more });
  assert.equal(exemptRateOf([rate("z", "zero"), rate("e", "exempt")], "2026-01-01")?.id, "e");
  assert.equal(exemptRateOf([rate("z", "zero"), rate("e", "exempt", { scope: "purchases" }), rate("o", "exempt", { validTo: "2025-12-31" })], "2026-01-01")?.id, "z");
  assert.equal(exemptRateOf([{ ...rate("s", "standard"), rate: 16 }], "2026-01-01"), undefined);
});
