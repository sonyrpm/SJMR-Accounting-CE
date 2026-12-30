// Fix 957: withholding tax, the rules without a database: suggested amount, typed amounts, the setup form, the saved lines, the print and the report.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { checkGeneralTax, parseGeneralTax } from "./tax/packs/gen/profile.ts";
import { formChanges, formPayload, formProblems, formSummaries, generalDraftOf, newWht, withFreeAccounts, type TaxForm } from "./general-tax-form.ts";

const wht = await import("@/lib/withholding");
const { withholdingPack } = await import("@/lib/withholding-report");
const { toSheet } = await import("@/lib/print-doc");
const kind = { id: "w1", name: "Withholding tax", pct: 2, base: "net" as const, scope: "both" as const, asset: "2031", liability: "6031" };
const docs = new Map([["a", { id: "a", net: 1000, tax: 160, total: 1160 }], ["b", { id: "b", net: 50, tax: 0, total: 50 }]]);

test("the suggested amount follows the part of the documents that is settled and what the percent is worked out on", () => {
  assert.equal(wht.suggestWithheld(kind, docs, [{ id: "a", amount: 1160 }]), 20);
  assert.equal(wht.suggestWithheld(kind, docs, [{ id: "a", amount: 580 }, { id: "b", amount: 50 }]), 11);
  assert.equal(wht.suggestWithheld({ pct: 2, base: "total" }, docs, [{ id: "a", amount: 1160 }]), 23.2);
  assert.equal(wht.suggestWithheld({ pct: 50, base: "tax" }, docs, [{ id: "a", amount: 1160 }]), 80);
  assert.equal(wht.suggestWithheld(kind, docs, [{ id: "gone", amount: 10 }]), 0);
});

test("a typed amount pays the documents together with the tax kept back; without a typed amount the ticks add it up", () => {
  const rooms = new Map([["a", 1160], ["b", 50]]);
  const state = { on: true, rows: {} };
  const nonCash = (lines: { id: string; amount: number }[]) => wht.whtTotal(wht.heldRows([kind], state, docs, lines));
  const auto = wht.settleVoucher({ typed: false, cash: 0, was: 0, lines: [{ id: "a", amount: 1160 }], rooms, nonCash });
  assert.deepEqual(auto, { lines: [{ id: "a", amount: 1160 }], amount: 1140 });
  // the bank shows 1,140.00: the tick can only take 1,140 at first, the tax kept back fills the invoice
  const typed = wht.settleVoucher({ typed: true, cash: 1140, was: 1140, lines: [{ id: "a", amount: 1140 }], rooms, nonCash });
  assert.deepEqual(typed, { lines: [{ id: "a", amount: 1160 }], amount: null });
  // part payment 570: 580 settled, 10 kept back
  assert.deepEqual(wht.settleVoucher({ typed: true, cash: 570, was: 570, lines: [{ id: "a", amount: 570 }], rooms, nonCash }).lines, [{ id: "a", amount: 580 }]);
  // a document that was given less by hand stays as typed
  assert.deepEqual(wht.settleVoucher({ typed: true, cash: 1140, was: 1140, lines: [{ id: "a", amount: 200 }], rooms, nonCash }).lines, [{ id: "a", amount: 200 }]);
  for (let i = 1; i < 3000; i += 7) {
    const cash = i / 3;
    const r = wht.settleVoucher({ typed: true, cash: Math.round(cash * 100) / 100, was: Math.round(cash * 100) / 100, lines: [{ id: "a", amount: Math.min(1160, Math.round(cash * 100) / 100) }], rooms, nonCash }).lines;
    const settled = r[0].amount;
    const pool = Math.round((Math.round(cash * 100) / 100 + nonCash(r)) * 100) / 100;
    assert.ok(settled <= pool + 0.001 && (settled === 1160 || Math.abs(settled - pool) < 0.011), `${cash}: ${settled} of ${pool}`);
  }
});

test("the boxes of the form: a typed figure stays, a cleared one is nothing, a saved voucher opens with its own taxes only", () => {
  const other = { ...kind, id: "w2", name: "Income tax", pct: 5 };
  const lines = [{ id: "a", amount: 1160 }];
  assert.deepEqual(wht.heldRows([kind, other], wht.NO_WHT, docs, lines), []);
  assert.deepEqual(wht.heldRows([kind, other], { on: true, rows: { w2: { amount: "", cert: "", certDate: "" } } }, docs, lines).map((r) => [r.text, r.amount, r.typed]), [["20", 20, false], ["", 0, true]]);
  const saved = [{ id: "w9", name: "Old tax", pct: 3, amount: 7, code: "2033", cert: "C", certDate: "" }];
  const kinds = wht.heldKinds([kind, other], saved);
  assert.deepEqual(kinds.map((k) => k.name), ["Old tax", "Withholding tax", "Income tax"]);
  assert.deepEqual(wht.heldPayload(wht.heldRows(kinds, wht.heldStateOf(kinds, saved), docs, lines)), [{ id: "w9", amount: 7, cert: "C", certDate: "" }]);
  assert.equal(wht.heldStateOf(kinds, []).on, false);
});

test("the server check: unknown, repeated, negative and too large amounts are refused; a saved tax keeps its own account", () => {
  const ok = wht.checkWithheld([{ id: "w1", amount: 2, cert: " A-1 ", certDate: "2026-12-01" }], [kind], "purchases", [], 2);
  assert.deepEqual(ok, { ok: true, lines: [{ id: "w1", name: "Withholding tax", pct: 2, amount: 2, code: "6031" }], certs: { w1: { no: "A-1", date: "2026-12-01" } } });
  const no = (rows: unknown, limit = 100) => { const r = wht.checkWithheld(rows, [kind], "sales", [], limit); return r.ok ? "" : r.error; };
  assert.match(no([{ id: "zz", amount: 1 }]), /not in the tax setup/);
  assert.match(no([{ id: "w1", amount: 1 }, { id: "w1", amount: 1 }]), /twice/);
  assert.match(no([{ id: "w1", amount: -1 }]), /0 or more/);
  assert.match(no([{ id: "w1", amount: 5 }], 4), /more than what is settled/);
  assert.match(no([{ id: "w1", amount: 5, certDate: "2026-13-45" }]), /not a date/);
  assert.equal(no([{ id: "w1", amount: "" }]), "");
  const old = wht.checkWithheld([{ id: "w1", amount: 3 }], [], "sales", [{ id: "w1", name: "Was called this", pct: 1, amount: 2, code: "2039" }], 3);
  assert.ok(old.ok && old.lines[0].code === "2039" && old.lines[0].amount === 3);
});

test("the setup: a company without a tax may use it; ids stay, accounts follow the id, plain messages", () => {
  const base = { taxOn: false, countryCode: "ZZ" };
  const r = checkGeneralTax({ ...base, withholding: [{ ...kind, id: "w2", asset: "", liability: "" }, { name: "Second", pct: 5 }] });
  assert.ok(r.ok);
  assert.deepEqual(r.value.withholding.map((w) => [w.id, w.asset, w.liability, w.base, w.scope]), [["w2", "2032", "6032", "net", "both"], ["w1", "2031", "6031", "net", "both"]]);
  const err = (withholding: unknown) => { const x = checkGeneralTax({ ...base, withholding }); return x.ok ? "" : x.error; };
  assert.match(err([{ name: "", pct: 2 }]), /type its name/);
  assert.match(err([{ name: "A", pct: 0 }]), /above 0/);
  assert.match(err([{ name: "A", pct: 2 }, { name: "a", pct: 3 }]), /twice/);
  assert.match(err([1, 2, 3, 4].map((n) => ({ name: `T${n}`, pct: 1 }))), /Up to 3/);
  assert.deepEqual(parseGeneralTax("{}").withholding, []);

  const form: TaxForm = { setup: generalDraftOf(JSON.stringify({ taxOn: false, countryCode: "ZZ", countryName: "None" })), rates: [] };
  const on: TaxForm = { ...form, setup: withFreeAccounts({ ...form.setup, withholding: [newWht([])] }, [{ code: "2031", name: "Bank deposit", type: "ASSET", reportGroup: "asset.current.other" }]) };
  assert.equal(on.setup.withholding[0].asset, "2032", "a code the chart uses for something else is not taken");
  assert.deepEqual(formProblems(on).map((p) => [p.section, p.path, p.empty]), [["wht", "withholding.0.pct", true]]);
  const done: TaxForm = { ...on, setup: { ...on.setup, withholding: [{ ...on.setup.withholding[0], pct: "2" }] } };
  assert.deepEqual(formProblems(done), []);
  assert.equal(formSummaries(done).wht, "Withholding tax 2%");
  assert.deepEqual(formChanges(form, done), ["New tax kept back: Withholding tax 2% of the price before tax, customers and vendors"]);
  assert.ok(checkGeneralTax(formPayload(done, [])).ok);
});

test("the receipt prints the discount and the tax kept back apart; the report gives both sides with their totals", async () => {
  const doc = toSheet("receipt", { receiptNo: "RV-1", receiptDate: "2026-12-10", amount: 1080, discountAmount: 30, withheld: [{ name: "Withholding tax", pct: 2, amount: 20, cert: "WH-5" }], allocations: [] });
  assert.equal(doc.discount, 30);
  assert.deepEqual(doc.voucher?.withheld, [{ name: "Withholding tax 2%", amount: 20, cert: "WH-5" }]);
  const row = { id: "1", date: "2026-12-10", party: "Alpha <b>", taxNo: "T", documents: "INV-1", settled: 1160, taxId: "w1", tax: "Withholding tax", pct: 2, certDate: "" };
  const pack = withholdingPack({ from: "2026-12-01", to: "2026-12-31", rows: [{ ...row, kind: "receipt", no: "RV-1", code: "2031", amount: 20, cert: "" }, { ...row, kind: "payment", no: "PV-1", code: "6031", amount: 5, cert: "X" }], balances: [{ code: "2031", name: "Tax", side: "sales", balance: 20 }] }, "KES");
  assert.match(pack.fullHtml, /Kept back by customers/);
  assert.match(pack.fullHtml, /Alpha &lt;b&gt;/);
  assert.match(pack.fullHtml, /still to claim 20\.00/);
  assert.equal(pack.sheets[0].rows.filter((r) => String(r).includes("Total")).length, 2);
});

test("wiring: a certificate may arrive in a closed year, older books get the columns", () => {
  const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
  assert.match(read("desktop/year-end-schema.mjs"), /array\['wht_certs'\]/);
  assert.match(read("src/lib/books-repair.ts"), /"wht_lines text", "wht_certs text"/);
  assert.match(read("migrations/0171_withholding_tax.sql"), /vendor_payments add column if not exists wht_certs/);
});
