import assert from "node:assert/strict";
import test from "node:test";
import { computeDocumentTax } from "./engine.ts";
import { availableRegimes, normalizeRegime, regimeFor } from "./regime.ts";
import type { TaxContext } from "./types.ts";
import { documentVat, vatByRate } from "@/lib/tax-options";
import { setLineVatChoice } from "./meta.ts";
import { allocateLineVat } from "@/lib/vat-allocate";
import { money } from "@/lib/money";

function ctx(over: Partial<TaxContext> & Pick<TaxContext, "lines">): TaxContext {
  return { regime: "AE", docType: "invoice", role: "sale", date: "2026-01-15", kind: "STANDARD", discount: 0, ...over };
}

/** The old code, called the way applyLineTaxes / resolveDocumentVat call it. */
function oldWay(c: TaxContext) {
  const lines = c.lines.map((l) => ({ amount: l.amount, rate: Number(l.ratePct || 0) / 100 }));
  const header = documentVat(lines, c.discount, c.kind, c.role);
  const alloc = allocateLineVat({ lines, discount: c.discount, kind: c.kind, role: c.role });
  return { header, alloc };
}

function same(c: TaxContext) {
  let old: ReturnType<typeof oldWay> | null = null;
  let oldError = "";
  try {
    old = oldWay(c);
  } catch (e) {
    oldError = e instanceof Error ? e.message : String(e);
  }
  if (!old) {
    assert.throws(() => computeDocumentTax(c), (e: Error) => e.message === oldError);
    return null;
  }
  const r = computeDocumentTax(c);
  assert.equal(r.subtotal, old.header.subtotal);
  assert.equal(r.taxTotal, old.alloc.vatAmount);
  assert.equal(r.total, old.header.totalAmount);
  assert.equal(r.lines.length, c.lines.length);
  r.lines.forEach((line, i) => {
    assert.equal(line.taxes[0].amount, old!.alloc.lines[i].vatAmount);
    assert.equal(line.taxable, old!.alloc.lines[i].taxable);
    assert.equal(line.discountShare, old!.alloc.lines[i].discountShare);
  });
  assert.equal(money(r.lines.reduce((s, l) => s + l.taxes[0].amount, 0)), r.taxTotal, "lines add up to the document VAT");
  return r;
}

// small seeded generator so a failure can be repeated
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test("G1 uniform 5%: engine equals the per-rate VAT (Fix 481 default Off, UAE) for 1,000 seeded documents", () => {
  const next = rng(20261010);
  for (let n = 0; n < 1000; n += 1) {
    const count = 1 + Math.floor(next() * 8);
    const lines = Array.from({ length: count }, () => ({ amount: money(next() * 2000), ratePct: 5 }));
    const subtotal = money(lines.reduce((s, l) => s + l.amount, 0));
    const discount = next() < 0.4 ? money(next() * subtotal * 0.3) : 0;
    const r = same(ctx({ lines, discount, role: next() < 0.5 ? "sale" : "purchase" }));
    assert.ok(r);
    assert.equal(r.taxTotal, money(vatByRate(lines.map((l) => ({ amount: l.amount, rate: 0.05 })), discount)[0]?.vat ?? 0));
  }
});

test("G2 zero, exempt and reverse charge", () => {
  const lines = [{ amount: 100, ratePct: 5 }, { amount: 50.5, ratePct: 5 }];
  for (const kind of ["ZERO", "EXEMPT"]) {
    for (const role of ["sale", "purchase"] as const) {
      const r = same(ctx({ lines, kind, role }));
      assert.equal(r?.taxTotal, 0);
      assert.equal(r?.total, 150.5);
    }
  }
  const sale = same(ctx({ lines, kind: "REVERSE", role: "sale" }));
  assert.equal(sale?.taxTotal, 0);
  assert.equal(sale?.total, 150.5);
  assert.equal(sale?.kind, "REVERSE");
  const buy = same(ctx({ lines, kind: "REVERSE", role: "purchase" }));
  assert.equal(buy?.taxTotal, 7.53);
  assert.equal(buy?.total, 150.5, "supplier is paid without VAT");
  assert.deepEqual(
    buy?.components.map((c) => c.direction).sort(),
    ["INPUT", "OUTPUT"],
    "reverse charge purchase has both sides",
  );
});

test("G4 discount with a fils remainder, and a discount larger than the lines", () => {
  same(ctx({ lines: [{ amount: 33.33, ratePct: 5 }, { amount: 33.33, ratePct: 5 }, { amount: 33.34, ratePct: 5 }], discount: 0.01 }));
  same(ctx({ lines: [{ amount: 10, ratePct: 5 }], discount: 25 }));
});

test("G5 mixed rates per line, and a zero line next to a 5% line", () => {
  const r = same(ctx({ lines: [{ amount: 100, ratePct: 5 }, { amount: 200, ratePct: 10 }, { amount: 50, ratePct: 0 }], discount: 10 }));
  assert.equal(r?.lines[2].taxes[0].amount, 0, "a zero-rated line never takes a fils");
  same(ctx({ lines: [{ amount: 100, ratePct: 5 }, { amount: 50, ratePct: 0 }] }));
});

test("G6 per rate default (Fix 481) vs per line when On (Fix 408): 238.10 + 261.90 = 25.00 default, 25.01 when On", () => {
  const def = same(ctx({ lines: [{ amount: 238.1, ratePct: 5 }, { amount: 261.9, ratePct: 5 }] }));
  assert.equal(def?.taxTotal, 25);
  assert.deepEqual(def?.lines.map((l) => l.taxes[0].amount), [11.91, 13.09]);
  try {
    setLineVatChoice(true);
    const r = same(ctx({ lines: [{ amount: 238.1, ratePct: 5 }, { amount: 261.9, ratePct: 5 }] }));
    assert.equal(r?.taxTotal, 25.01);
    assert.deepEqual(r?.lines.map((l) => l.taxes[0].amount), [11.91, 13.1]);
    same(ctx({ lines: Array.from({ length: 40 }, () => ({ amount: 0.1, ratePct: 5 })) }));
  } finally {
    setLineVatChoice(null);
  }
});

test("G7 half-away rounding at x.xx5 and negative amounts", () => {
  same(ctx({ lines: [{ amount: 0.1, ratePct: 5 }] }));
  same(ctx({ lines: [{ amount: 0.3, ratePct: 5 }] }));
  same(ctx({ lines: [{ amount: 1.1, ratePct: 5 }] }));
  same(ctx({ lines: [{ amount: -100, ratePct: 5 }, { amount: 40, ratePct: 5 }] }));
});

test("random mixed rates: engine equals old code, or fails with the same message", () => {
  const next = rng(77);
  const rates = [0, 5, 5, 10, 15];
  for (let n = 0; n < 1500; n += 1) {
    const count = 1 + Math.floor(next() * 6);
    const lines = Array.from({ length: count }, () => ({ amount: money(next() * 900), ratePct: rates[Math.floor(next() * rates.length)] }));
    const subtotal = money(lines.reduce((s, l) => s + l.amount, 0));
    const discount = next() < 0.4 ? money(next() * subtotal * 0.5) : 0;
    const kinds = ["STANDARD", "STANDARD", "ZERO", "EXEMPT", "REVERSE"];
    same(ctx({ lines, discount, kind: kinds[Math.floor(next() * kinds.length)], role: next() < 0.5 ? "sale" : "purchase" }));
  }
});

test("result kind follows the old rule: standard only when VAT is charged", () => {
  assert.equal(computeDocumentTax(ctx({ lines: [{ amount: 100, ratePct: 5 }] })).kind, "STANDARD");
  assert.equal(computeDocumentTax(ctx({ lines: [{ amount: 100, ratePct: 0 }], kind: "ZERO" })).kind, "ZERO");
  assert.equal(computeDocumentTax(ctx({ lines: [{ amount: 100, ratePct: 0 }], kind: "EXEMPT" })).kind, "EXEMPT");
});

test("components: one VAT total per document, direction follows sale / purchase", () => {
  const sale = computeDocumentTax(ctx({ lines: [{ amount: 100, ratePct: 5 }] }));
  assert.deepEqual(sale.components, [{ component: "VAT", direction: "OUTPUT", amount: 5 }]);
  const buy = computeDocumentTax(ctx({ lines: [{ amount: 100, ratePct: 5 }], role: "purchase" }));
  assert.deepEqual(buy.components, [{ component: "VAT", direction: "INPUT", amount: 5 }]);
  assert.equal(sale.regime, "AE");
  assert.equal(sale.packVersion, "1");
});

test("regime: empty means AE (old books); an unknown regime is refused", () => {
  assert.equal(normalizeRegime(""), "AE");
  assert.equal(normalizeRegime(undefined), "AE");
  assert.equal(normalizeRegime(" ae "), "AE");
  assert.equal(regimeFor("").id, "AE");
  assert.deepEqual(availableRegimes().map((r) => r.id), ["AE", "IN", "GEN"]);
  assert.throws(() => computeDocumentTax(ctx({ regime: "ZZ", lines: [{ amount: 1, ratePct: 18 }] })), /not available/);
  assert.equal(computeDocumentTax(ctx({ regime: "", lines: [{ amount: 100, ratePct: 5 }] })).taxTotal, 5);
});
