import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Sql } from "../db.ts";
import { postCreditNoteJournal, postDebitNoteJournal, postInvoiceJournal, postPurchaseJournal } from "../journal.ts";
import { applyLineTaxes } from "../server/line-taxes.ts";
import { noteTaxSplit } from "../gst-context.ts";
import { allocateByWeights, splitByStateRule, splitLikeLinked } from "./gst-split.ts";
import { setActiveRegime } from "./meta.ts";
import { PACKS } from "./regime.ts";
import { IN_PACK } from "./packs/in/index.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function books(extra: (q: string, params: unknown[]) => unknown[] | null = () => null) {
  const codes = ["2000", "5000", "10000", "3000", "12000", "1001", "1002", "6014", "6016", "6017", "6018", "2010", "2011", "2012", "2013", "11046", "12002", "10001", "10002", "9000", "11000"];
  const accounts = codes.map((code) => ({ id: `a${code}`, code, name: `Account ${code}`, type: "ASSET" }));
  const lines: Array<{ code: string; debit: number; credit: number }> = [];
  let n = 1;
  const sql = {
    async query(text: string, params: unknown[] = []) {
      const q = text.replace(/\s+/g, " ").trim().toLowerCase();
      const hit = extra(q, params);
      if (hit) return hit;
      if (/^(savepoint|release|begin|commit|rollback)/.test(q)) return [];
      if (q.startsWith("select id, code, name from accounts")) return accounts.filter((r) => r.code === String(params[0]));
      if (q.startsWith("select next_voucher_no")) return [{ next_voucher_no: n }];
      if (q.startsWith("update ") && q.includes("next_voucher_no")) {
        n = Number(params[0]);
        return [];
      }
      if (q.startsWith("insert into voucher_lines")) lines.push({ code: String(params[3]), debit: Number(params[5]), credit: Number(params[6]) });
      return [];
    },
  } as unknown as Sql;
  return { sql, lines };
}

const net = (lines: Array<{ code: string; debit: number; credit: number }>, code: string) => Math.round(lines.filter((l) => l.code === code).reduce((a, l) => a + l.debit - l.credit, 0) * 100) / 100;
const comp = (component: string, direction: "OUTPUT" | "INPUT", amount: number) => ({ component, direction, amount });
const inv = (id: string, vat: number, split?: ReturnType<typeof comp>[]) => ({
  id, invoiceNo: id, invoiceDate: "2026-10-11", subtotal: 1000, discount: 0, vatAmount: vat, totalAmount: 1000 + vat, paymentMethod: "CREDIT", vatKind: "STANDARD", cogs: 0, totalBeforeRoundOff: 1000 + vat, roundOffAmount: 0, taxSplit: split,
});

test("a share over components always adds up exactly; the largest weights take the leftover units", () => {
  assert.deepEqual(allocateByWeights(0.01, [1, 1]), [0.01, 0]);
  assert.deepEqual(allocateByWeights(100, [1, 1, 1]), [33.34, 33.33, 33.33]);
  assert.deepEqual(allocateByWeights(50, [90, 90]), [25, 25]);
  for (const total of [0.01, 0.05, 1.23, 99.99]) {
    const parts = allocateByWeights(total, [3, 7, 11]);
    assert.equal(Math.round(parts.reduce((a, p) => a + p, 0) * 100), Math.round(total * 100));
  }
  assert.deepEqual(splitLikeLinked(18, [{ component: "CGST", amount: 90 }, { component: "SGST", amount: 90 }]), [{ component: "CGST", amount: 9 }, { component: "SGST", amount: 9 }]);
  assert.deepEqual(splitLikeLinked(18, [{ component: "IGST", amount: 180 }]), [{ component: "IGST", amount: 18 }]);
  assert.deepEqual(splitLikeLinked(18, []), []);
  assert.deepEqual(splitByStateRule(18, true, false), [{ component: "CGST", amount: 9 }, { component: "SGST", amount: 9 }]);
  assert.deepEqual(splitByStateRule(0.01, true, true), [{ component: "CGST", amount: 0.01 }]);
  assert.deepEqual(splitByStateRule(18, true, true), [{ component: "CGST", amount: 9 }, { component: "UTGST", amount: 9 }]);
  assert.deepEqual(splitByStateRule(18, false, false), [{ component: "IGST", amount: 18 }]);
});

test("India sale journals: tax goes to the component accounts and the entry balances", async () => {
  setActiveRegime("IN");
  try {
    const intra = books();
    await postInvoiceJournal(intra.sql, inv("I1", 180, [comp("CGST", "OUTPUT", 90), comp("SGST", "OUTPUT", 90)]));
    assert.equal(net(intra.lines, "6014"), -90);
    assert.equal(net(intra.lines, "6016"), -90);
    assert.equal(net(intra.lines, "6018"), 0);
    assert.equal(net(intra.lines, "2000"), 1180);
    const inter = books();
    await postInvoiceJournal(inter.sql, inv("I2", 180, [comp("IGST", "OUTPUT", 180)]));
    assert.equal(net(inter.lines, "6018"), -180);
    assert.equal(net(inter.lines, "6014"), 0);
    const bad = books();
    await assert.rejects(() => postInvoiceJournal(bad.sql, inv("I3", 180, [comp("CGST", "OUTPUT", 90), comp("SGST", "OUTPUT", 80)])), /do not add up/);
    // a credit note reverses the same components
    const cn = books();
    await postCreditNoteJournal(cn.sql, { id: "c", creditNoteNo: "C1", creditDate: "2026-10-11", amount: 118, vatAmount: 18, taxSplit: [comp("CGST", "OUTPUT", 9), comp("SGST", "OUTPUT", 9)] });
    assert.equal(net(cn.lines, "6014"), 9);
    assert.equal(net(cn.lines, "6016"), 9);
    assert.equal(net(cn.lines, "2000"), -118);
  } finally {
    setActiveRegime("");
  }
});

test("India purchase journals: input tax by component; reverse charge posts input and output of the same components", async () => {
  setActiveRegime("IN");
  try {
    const std = books();
    await postPurchaseJournal(std.sql, { id: "p", purchaseNo: "P1", purchaseDate: "2026-10-11", subtotal: 1000, vatAmount: 180, totalAmount: 1180, paymentMethod: "CREDIT", vatKind: "STANDARD", chargeType: "STOCK", totalBeforeRoundOff: 1180, roundOffAmount: 0, taxSplit: [comp("CGST", "INPUT", 90), comp("SGST", "INPUT", 90)] });
    assert.equal(net(std.lines, "2010"), 90);
    assert.equal(net(std.lines, "2011"), 90);
    assert.equal(net(std.lines, "5000"), -1180);
    const rev = books();
    await postPurchaseJournal(rev.sql, { id: "p2", purchaseNo: "P2", purchaseDate: "2026-10-11", subtotal: 1000, vatAmount: 180, totalAmount: 1000, paymentMethod: "CREDIT", vatKind: "REVERSE", chargeType: "STOCK", totalBeforeRoundOff: 1000, roundOffAmount: 0, taxSplit: [comp("IGST", "INPUT", 180), comp("IGST", "OUTPUT", 180)] });
    assert.equal(net(rev.lines, "2013"), 180);
    assert.equal(net(rev.lines, "6018"), -180);
    assert.equal(net(rev.lines, "5000"), -1000);
    const dn = books();
    await postDebitNoteJournal(dn.sql, { id: "d", debitNoteNo: "D1", debitDate: "2026-10-11", amount: 118, vatAmount: 18, taxSplit: [comp("CGST", "INPUT", 9), comp("SGST", "INPUT", 9)] });
    assert.equal(net(dn.lines, "2010"), -9);
    assert.equal(net(dn.lines, "2011"), -9);
  } finally {
    setActiveRegime("");
  }
});

test("Fix 89: an India document with tax and no component split is refused by every journal (never posted on one tax account)", async () => {
  setActiveRegime("IN");
  try {
    const t1 = books();
    await assert.rejects(() => postInvoiceJournal(t1.sql, inv("N1", 180)), /tax components of this invoice are missing/);
    assert.equal(t1.lines.length, 0, "nothing was posted");
    const t2 = books();
    await assert.rejects(() => postCreditNoteJournal(t2.sql, { id: "c", creditNoteNo: "C1", creditDate: "2026-10-11", amount: 118, vatAmount: 18 }), /credit note are missing/);
    const t3 = books();
    await assert.rejects(() => postDebitNoteJournal(t3.sql, { id: "d", debitNoteNo: "D1", debitDate: "2026-10-11", amount: 118, vatAmount: 18 }), /debit note are missing/);
    // a zero-tax document needs no split
    const t4 = books();
    await postInvoiceJournal(t4.sql, inv("N4", 0));
    assert.equal(net(t4.lines, "6014"), 0);
  } finally {
    setActiveRegime("");
  }
});

test("a UAE document posts one tax line exactly as before, whatever else is passed", async () => {
  setActiveRegime("");
  const ae = books();
  await postInvoiceJournal(ae.sql, { ...inv("A1", 50), subtotal: 1000 });
  assert.equal(net(ae.lines, "6014"), -50);
  assert.equal(ae.lines.filter((l) => l.code.startsWith("601") && l.code !== "6014").length, 0);
});

test("India line tax: per line and per component, inside a state and between states; states are asked for only when tax is charged", async () => {
  assert.ok(PACKS.IN === IN_PACK);
  setActiveRegime("IN");
  try {
    const { sql } = books();
    const header = { percent: 18, taxRateId: "tax-gst18", taxName: "GST@18%", kind: "STANDARD" };
    const mk = () => [{ amount: 1000, vatAmount: 0, taxRateId: null as string | null }, { amount: 33.33, vatAmount: 0, taxRateId: null as string | null }];
    const same = await applyLineTaxes(sql, mk(), header, 0, "sale", { gst: { originPlace: "27", placeOfSupply: "27", date: "2026-10-11" } });
    assert.equal(same.vatAmount, 180 + 6);
    assert.deepEqual(same.components, [comp("CGST", "OUTPUT", 93), comp("SGST", "OUTPUT", 93)]);
    assert.equal(same.totalAmount, 1033.33 + 186);
    const lines = mk();
    await applyLineTaxes(sql, lines, header, 0, "sale", { gst: { originPlace: "27", placeOfSupply: "29", date: "2026-10-11" } });
    assert.equal(lines[0].vatAmount, 180);
    assert.equal(lines[1].vatAmount, 6);
    const inter = await applyLineTaxes(sql, mk(), header, 0, "sale", { gst: { originPlace: "27", placeOfSupply: "29", date: "2026-10-11" } });
    assert.deepEqual(inter.components, [comp("IGST", "OUTPUT", 186)]);
    const buy = await applyLineTaxes(sql, mk(), header, 0, "purchase", { gst: { originPlace: "29", placeOfSupply: "27", date: "2026-10-11" } });
    assert.deepEqual(buy.components, [comp("IGST", "INPUT", 186)]);
    await assert.rejects(() => applyLineTaxes(sql, mk(), header, 0, "sale", { gst: { originPlace: "", placeOfSupply: "27", date: "" } }), /company's State/);
    await assert.rejects(() => applyLineTaxes(sql, mk(), header, 0, "sale", { gst: { originPlace: "27", placeOfSupply: "", date: "" } }), /State \(place of supply\)/);
    await assert.rejects(() => applyLineTaxes(sql, mk(), header, 0, "purchase", { gst: { originPlace: "", placeOfSupply: "27", date: "" } }), /State of this supplier/);
    const zero = await applyLineTaxes(sql, mk(), { ...header, kind: "ZERO", percent: 0, taxRateId: "tax-zero" }, 0, "sale", { gst: { originPlace: "", placeOfSupply: "", date: "" } });
    assert.equal(zero.vatAmount, 0);
  } finally {
    setActiveRegime("");
  }
});

test("a note's tax follows the linked document's components; without one the state rule decides", async () => {
  setActiveRegime("IN");
  try {
    const rows = [{ component: "CGST", amount: 90 }, { component: "SGST", amount: 90 }];
    const { sql } = books((q) => (q.startsWith("select component, amount from document_tax") ? rows : null));
    assert.deepEqual(await noteTaxSplit(sql, { side: "sale", linkedId: "inv1", vat: 18 }), [comp("CGST", "OUTPUT", 9), comp("SGST", "OUTPUT", 9)]);
    assert.deepEqual(await noteTaxSplit(sql, { side: "purchase", linkedId: "pur1", vat: 18 }), [comp("CGST", "INPUT", 9), comp("SGST", "INPUT", 9)]);
    assert.equal(await noteTaxSplit(sql, { side: "sale", linkedId: "inv1", vat: 0 }), undefined);
    const none = books((q, p) => {
      if (q.startsWith("select state_code from settings")) return [{ state_code: "27" }];
      if (q.startsWith("select code from places_of_supply")) return [{ code: p[0] === "p29" ? "29" : "27" }];
      return null;
    });
    assert.deepEqual(await noteTaxSplit(none.sql, { side: "sale", linkedId: null, vat: 18, placeId: "p29" }), [comp("IGST", "OUTPUT", 18)]);
    assert.deepEqual(await noteTaxSplit(none.sql, { side: "sale", linkedId: null, vat: 18, placeId: "p27" }), [comp("CGST", "OUTPUT", 9), comp("SGST", "OUTPUT", 9)]);
    await assert.rejects(() => noteTaxSplit(none.sql, { side: "sale", linkedId: null, vat: 18, placeId: "" }), /State \(place of supply\)/);
  } finally {
    setActiveRegime("");
  }
  setActiveRegime("");
  assert.equal(await noteTaxSplit(books().sql, { side: "sale", linkedId: "x", vat: 18 }), undefined, "a UAE company never splits");
});

test("wiring: every posting save passes the component split; sales and purchase tax use the document's states", () => {
  const sales = read("src/lib/server/sales.ts");
  const purchases = read("src/lib/server/purchases.ts");
  assert.ok(sales.includes("taxSplit: priced.components"));
  assert.ok(sales.includes("taxSplit: await storedSaleSplit("));
  // Fix 89: the note's tax is planned by rate group once, posted, and stored on the note with the same plan
  assert.ok(sales.includes("const notePlan = await noteTaxPlan(sql, {") && sales.includes("taxSplit: notePlan?.components,"));
  assert.ok(purchases.includes("taxSplit: cost ? undefined : priced.components"));
  assert.ok(purchases.includes('const notePlan = await noteTaxPlan(sql, { side: "purchase"') && purchases.includes("taxSplit: billBlocked || billPct != null ? undefined : notePlan?.components,"));
  assert.equal((sales.match(/saleTaxOpts\(/g) || []).length, 2);
  assert.ok(read("src/lib/server/quotes.ts").includes('saleTaxOpts(sql, "quotations"'));
  assert.equal((purchases.match(/purchaseTaxOpts\(/g) || []).length, 2);
  assert.ok(read("src/lib/tax/document-tax.ts").includes("states = docType === \"invoice\" ? await saleStates(sql, refId, await invoiceForcesInter(sql, docId)) : await purchaseStates(sql, refId)"));
});

test("the print: tax by component, HSN / SAC under the description, the rupee mark and words, GSTIN label", async () => {
  const { toSheet } = await import("../print-doc.ts");
  const { currencyMarkUrl } = await import("../invoice-theme.ts");
  const { knownCurrency } = await import("../currency.ts");
  const { spellNumber } = await import("../spell-number.ts");
  const doc = {
    invoiceNo: "2026/1", invoiceDate: "2026-10-11", subtotal: 1000, discount: 0, vatAmount: 180, totalAmount: 1180, vatRatePct: 18,
    taxLines: [{ label: "CGST 9%", amount: 90 }, { label: "SGST 9%", amount: 90 }],
    items: [{ description: "Rice", extraDesc: "", quantity: 1, unitPrice: 1000, amount: 1000, vatAmount: 180, hsnCode: "100630" }, { description: "Service", extraDesc: "Monthly", quantity: 1, unitPrice: 0, amount: 0, vatAmount: 0, hsnCode: "998313" }, { description: "None", quantity: 1, unitPrice: 0, amount: 0, vatAmount: 0 }],
  };
  const sheet = toSheet("invoice", doc);
  assert.deepEqual(sheet.taxLines, [{ label: "CGST 9%", amount: 90 }, { label: "SGST 9%", amount: 90 }]);
  assert.deepEqual(sheet.items.map((i) => i.extraDesc), ["HSN/SAC 100630", "Monthly · HSN/SAC 998313", ""]);
  // a UAE invoice prints exactly as before
  const ae = toSheet("invoice", { ...doc, taxLines: undefined, items: [{ description: "Rice", extraDesc: "", quantity: 1, unitPrice: 1000, amount: 1000, vatAmount: 50 }] });
  assert.equal("taxLines" in ae, false);
  assert.equal(ae.items[0].extraDesc, "");
  assert.equal(currencyMarkUrl("", "INR"), "/rupee.svg");
  assert.equal(currencyMarkUrl("AED", "INR"), "/rupee.svg");
  assert.equal(currencyMarkUrl("/dirham.svg", "INR"), "/rupee.svg");
  assert.equal(currencyMarkUrl("/dirham.svg", "AED"), "/dirham.svg");
  assert.equal(currencyMarkUrl("", "AED"), "/dirham.svg");
  assert.equal(currencyMarkUrl("", undefined), "/dirham.svg");
  assert.equal(currencyMarkUrl("$", "INR"), "$");
  assert.equal(knownCurrency("inr"), "INR");
  assert.equal(knownCurrency("Dirham"), undefined);
  assert.equal(spellNumber(1180.5, "INR"), "One Thousand One Hundred Eighty Rupees and Fifty Paise Only");
  const print = read("src/components/print-sheet.tsx");
  assert.ok(print.includes("packFeatures(String(settings.tax_regime || \"\")).taxIdLabel"));
  assert.ok(print.includes("doc.taxLines.entries()"));
  assert.equal((print.match(/spellNumber\(doc\.totalAmount\)/g) || []).length, 0);
});
