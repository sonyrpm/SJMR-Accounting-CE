/**
 * Fix 470b (plan revision 3): exact e-invoice VAT tolerance (0.02 inclusive), saved figures kept, Save warning bound to the
 * current figures.
 *   6a  valid UAE examples (5% and zero rated only)
 *   6b  precision tests (not real UAE examples; no XML file is checked for them)
 *   6c  the Save warning
 * Optional: PINT_AE_VALIDATION_DIR = a folder with saxon.jar, xmlresolver.jar, Xsd.class, ubl21/xsd/maindoc/*.xsd and
 * <release>/billing/trn-invoice|trn-creditnote/schematron/*.xslt (the official packages); then every passing case is also run
 * through the UBL 2.1 XSD and every Schematron layer of each release found there.
 */
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { buildPintAe, pintProblems, rateGroupWithinSlack, rateRuleFils, RATE_RULE_SLACK_FILS, type PintDoc, type PintLine } from "./tax/packs/ae/pint-ae.ts";
import { creditVatLines, invoiceVatLines, loadPintAe } from "./tax/packs/ae/pint-ae-sql.ts";
import {
  decOf, expectedVatFils, filsOf, lineNetFils, MISMATCH_TAIL, rateRule, saveWarningText, savedFigureMismatches, vatRuleReasons,
} from "./tax/packs/ae/einvoice-vat.ts";
import { auditEinvoiceSavedInvalid, consumeEinvoiceSaveConfirm, einvoiceSaveCheckOn, einvoiceSaveGate, figuresFingerprint, resetEinvoiceSaveAsks, type SaveFigures } from "./server/einvoice-save-check.ts";
import { einvoiceVatAsk, einvoiceVatConfirmOf, EINVOICE_VAT_BACK, EINVOICE_VAT_SAVE } from "./einvoice-save-warning.ts";
import { einvoiceAppliesTo } from "./einvoice-b2c.ts";
import { setActiveRegime } from "./tax/meta.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
afterEach(() => {
  setActiveRegime("AE");
  resetEinvoiceSaveAsks();
});

const seller = { name: "Al Noor Trading LLC", tradeName: "Al Noor", trn: "100234567890003", address: "Office 12, Al Nahda Street", city: "Sharjah", emirate: "SHJ", legalId: "1234567", legalIdType: "TL", legalIdIssuer: "Sharjah Economic Development Department" };
const buyer = { name: "TronStride FZC", trn: "100000000000003", address: "Street 4", city: "Sharjah", emirate: "SHJ" };
const sumF = (a: bigint[]) => a.reduce((s, v) => s + v, 0n);

type L = { gross: number; vat: number; rate?: number; discount?: number; cat?: "S" | "Z" };
function doc(kind: PintDoc["kind"], ls: L[], no = kind === "invoice" ? "INV-1" : "CN-1"): PintDoc {
  const lines: PintLine[] = ls.map((l, i) => ({
    name: `Item ${i + 1}`, description: `Item ${i + 1}`, quantity: 1, unitCode: "C62", gross: l.gross, discount: l.discount || 0,
    vat: l.cat === "Z" ? 0 : l.vat, ratePct: l.cat === "Z" ? 0 : l.rate ?? 5, category: l.cat || "S", isService: false, hsCode: "85171200",
  }));
  const total = Number(filsTotal(lines)) / 100;
  return {
    kind, no, issueDate: "2026-11-24", issueTime: "09:30:00", dueDate: "2026-11-24", currency: "AED", paymentMeansCode: "30",
    payeeIban: "AE070331234567890123456", seller, buyer, lines, roundOff: 0, storedTotal: total,
    ...(kind === "credit-note" ? { billingRef: { no: "FZ-INV/2026/0045", date: "2026-11-24" }, creditReasonCode: "DL8.61.1.D" } : {}),
  } as PintDoc;
}
const filsTotal = (lines: PintLine[]) => sumF(lines.map((l) => filsOf(l.gross) - filsOf(l.discount) + (l.category === "Z" ? 0n : filsOf(l.vat))));
const reasons = (d: PintDoc) => pintProblems(d).filter((p) => /aligned-ibrp-s-09/.test(p));
const KINDS: PintDoc["kind"][] = ["invoice", "credit-note"];
const PASSING: Array<[string, PintDoc]> = [];

// ================================================================ 6a. valid UAE examples (5% and zero rated only)

for (const kind of KINDS) {
  test(`6a (${kind}): difference +0.01 / +0.02 / +0.03 - pass / pass / refused`, () => {
    for (const [vat, ok] of [[5.01, true], [5.02, true], [5.03, false]] as const) {
      const d = doc(kind, [{ gross: 100, vat }]);
      assert.equal(reasons(d).length, ok ? 0 : 1, `${vat}`);
      if (ok) PASSING.push([`${kind}-100-${vat}`, d]);
    }
    assert.deepEqual(reasons(doc(kind, [{ gross: 100, vat: 5.03 }])), ["The 5% VAT (5.03) differs from 5% of the net amount (5.00) by more than 0.02 (PINT rule aligned-ibrp-s-09)."]);
  });

  test(`6a (${kind}): difference -0.01 / -0.02 / -0.03 - pass / pass / refused`, () => {
    for (const [vat, ok] of [[4.99, true], [4.98, true], [4.97, false]] as const) {
      const d = doc(kind, [{ gross: 100, vat }]);
      assert.equal(reasons(d).length, ok ? 0 : 1, `${vat}`);
      if (ok) PASSING.push([`${kind}-100-${vat}`, d]);
    }
  });

  test(`6a (${kind}): 5 x 10.10 at 5% (FZ-INV/2026/0045 shape) - the file is made and VAT 2.55 is kept`, () => {
    const d = doc(kind, Array.from({ length: 5 }, () => ({ gross: 10.1, vat: 0.51 })), kind === "invoice" ? "FZ-INV/2026/0045" : "CN-0045");
    const built = buildPintAe(d);
    assert.deepEqual(built.problems, []);
    assert.ok(built.xml);
    assert.match(built.xml, /<cbc:TaxableAmount currencyID="AED">50\.50<\/cbc:TaxableAmount>\s*<cbc:TaxAmount currencyID="AED">2\.55<\/cbc:TaxAmount>/);
    assert.equal(built.totals.tax, 2.55);
    // the old code refused it: float 2.55 - 2.53 = 0.0200000000000000177 > 0.02
    assert.equal(Math.abs(2.55 - 2.53) > 0.02, true);
    PASSING.push([`${kind}-5x10.10`, d]);
  });

  test(`6a (${kind}): two VAT categories (standard 5% + zero rated) - each checked on its own`, () => {
    const ok = doc(kind, [...Array.from({ length: 5 }, () => ({ gross: 10.1, vat: 0.51 })), { gross: 200, vat: 0, cat: "Z" as const }]);
    assert.deepEqual(reasons(ok), [], "the zero rated net does not count in the 5% check");
    PASSING.push([`${kind}-5pct-plus-zero`, ok]);
    const bad = doc(kind, [...Array.from({ length: 10 }, () => ({ gross: 10.1, vat: 0.51 })), { gross: 200, vat: 0, cat: "Z" as const }]);
    assert.deepEqual(reasons(bad), ["The 5% VAT (5.10) differs from 5% of the net amount (5.05) by more than 0.02 (PINT rule aligned-ibrp-s-09)."]);
  });

  test(`6a (${kind}): line and header discount - the check uses the saved net after discount, as written in the file`, () => {
    // 2 lines of 60.00 with a discount share of 10.00 each: taxable 100.00 (not 120.00)
    const at = (vat: number) => doc(kind, [{ gross: 60, discount: 10, vat }, { gross: 60, discount: 10, vat: 0 }]);
    assert.deepEqual(reasons(at(5.02)), []);
    assert.equal(reasons(at(5.03)).length, 1);
    assert.equal(reasons(at(6.02)).length, 1, "6.00 would be 5% of the net before discount");
    const xml = buildPintAe(at(5.02)).xml;
    assert.match(xml, /<cbc:TaxableAmount currencyID="AED">100\.00<\/cbc:TaxableAmount>/);
    if (kind === "invoice") PASSING.push([`${kind}-discount`, at(5.02)]);
  });

  test(`6a (${kind}): 42.70 at 5% = 2.135 -> 2.14 (half up), 2.16 passes, 2.11 refused`, () => {
    assert.deepEqual(reasons(doc(kind, [{ gross: 42.7, vat: 2.16 }])), []);
    assert.equal(reasons(doc(kind, [{ gross: 42.7, vat: 2.11 }])).length, 1);
    PASSING.push([`${kind}-42.70-2.16`, doc(kind, [{ gross: 42.7, vat: 2.16 }])]);
  });
}

test("6a: 50.50 x 5% = 2.525 - the expected VAT is 2.53, not 2.52", () => {
  assert.equal(expectedVatFils(5050n, 5), 253n);
  assert.equal(rateRuleFils(50.5, 5), 253);
  const oldR2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100; // the old check
  assert.equal(oldR2(42.7 * 5 / 100), 2.13, "float gave 2.13");
  assert.equal(expectedVatFils(4270n, 5), 214n, "42.70 x 5% = 2.135 -> 2.14 (float gives 2.13)");
  assert.equal(RATE_RULE_SLACK_FILS, 2);
  assert.equal(rateGroupWithinSlack(2.55, 50.5, 5), true);
});

test("6a: a credit note in the normal form (positive amounts, type 381) gives the same results as the invoice", () => {
  const cases: L[][] = [
    [{ gross: 100, vat: 5.02 }], [{ gross: 100, vat: 5.03 }], [{ gross: 100, vat: 4.97 }],
    Array.from({ length: 5 }, () => ({ gross: 10.1, vat: 0.51 })), Array.from({ length: 10 }, () => ({ gross: 10.1, vat: 0.51 })),
    [{ gross: 60, discount: 10, vat: 5.02 }, { gross: 60, discount: 10, vat: 0 }],
  ];
  for (const c of cases) assert.deepEqual(reasons(doc("credit-note", c)), reasons(doc("invoice", c)));
  const cn = buildPintAe(doc("credit-note", [{ gross: 100, vat: 5.02 }]));
  assert.match(cn.xml, /<cbc:CreditNoteTypeCode>381<\/cbc:CreditNoteTypeCode>/);
});

test("6a: a credit note with a negative line - checked separately against the rule's abs() expression", () => {
  // The app builds credit notes with positive amounts (type 381). This only proves the abs() steps of aligned-ibrp-s-09.
  assert.equal(rateRule(-255n, -5050n, 5).ok, true);
  assert.equal(rateRule(-306n, -6060n, 5).ok, false);
  assert.equal(rateRule(-255n, -5050n, 5).expectedFils, 253n);
  assert.deepEqual(rateRule(-502n, -10000n, 5), rateRule(502n, 10000n, 5));
});

async function books() {
  const db = new PGlite();
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) await db.exec(read("migrations/" + name));
  const sql = { query: async <T>(text: string, params: unknown[] = []) => JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows)) as T[] } as unknown as Sql;
  await db.exec(`insert into settings(id, company_name, vat_trn, address) values ('company', 'Al Noor Trading LLC', '100234567890003', 'Office 12, Al Nahda Street, Sharjah')
      on conflict (id) do update set company_name = excluded.company_name, vat_trn = excluded.vat_trn, address = excluded.address;
    update settings set trade_license_no = '1234567', trade_license_type = 'TL', trade_license_authority = 'Sharjah Economic Development Department' where id = 'company';
    insert into customers(id,customer_code,name,trn,address) values ('c1','C1','TronStride FZC','100000000000003','Street 4, Sharjah'), ('c2','C2','Walk-in','','Sharjah');
    insert into items(id,code,name,unit,is_service,hsn_code) values ('it1','I1','Filter','NOS',false,'84212120');
    insert into invoices(id,invoice_no,invoice_date,customer_id,subtotal,discount,vat_amount,total_amount,balance,status,vat_kind,payment_method)
      values ('fz','FZ-INV/2026/0045','2026-11-20','c1',50.5,0,2.55,53.05,53.05,'ISSUED','STANDARD','CREDIT'),
             ('dsc','INV-D','2026-11-20','c1',150,30,6,126,126,'ISSUED','STANDARD','CREDIT');
    insert into invoice_items(id,invoice_id,item_id,description,quantity,unit_price,amount,vat_amount,unit_label,sort_order)
      values ('f1','fz','it1','Filter',1,10.1,10.1,0.51,'',1),('f2','fz','it1','Filter',1,10.1,10.1,0.51,'',2),('f3','fz','it1','Filter',1,10.1,10.1,0.51,'',3),
             ('f4','fz','it1','Filter',1,10.1,10.1,0.51,'',4),('f5','fz','it1','Filter',1,10.1,10.1,0.51,'',5),
             ('d1','dsc','it1','Filter',2,50,100,4,'',1),('d2','dsc','it1','Filter',1,50,50,2,'',2);
    update invoices set vat_rate_pct = 5 where id in ('fz', 'dsc');
    insert into credit_notes(id,credit_note_no,credit_date,customer_id,invoice_id,amount,vat_amount,reason)
      values ('cn','CN-0045','2026-11-21','c1','fz',53.05,2.55,'Goods returned');
    insert into credit_note_items(id,credit_note_id,item_id,description,quantity,unit_price,amount,vat_amount,sort_order)
      values ('c1l1','cn','it1','Filter',5,10.1,50.5,2.55,1);`);
  return { db, sql };
}

test("6a: FZ-INV/2026/0045 from its saved figures - file made, VAT 2.55 kept; a header discount uses the net after discount", async () => {
  const { db, sql } = await books();
  try {
    const fz = await loadPintAe(sql, "invoice", "fz");
    assert.deepEqual(fz.problems, []);
    assert.equal(fz.totals.tax, 2.55);
    assert.match(fz.xml, /<cbc:TaxAmount currencyID="AED">2\.55<\/cbc:TaxAmount>/);
    assert.match(fz.xml, /TronStride FZC/);
    const cn = await loadPintAe(sql, "credit-note", "cn");
    assert.deepEqual(cn.problems, []);
    assert.match(cn.xml, /<cbc:TaxAmount currencyID="AED">2\.55<\/cbc:TaxAmount>/);
    // 150.00 less a 30.00 header discount: taxable 120.00, VAT 6.00 saved
    const dsc = await loadPintAe(sql, "invoice", "dsc");
    assert.deepEqual(dsc.problems, []);
    assert.match(dsc.xml, /<cbc:TaxableAmount currencyID="AED">120\.00<\/cbc:TaxableAmount>\s*<cbc:TaxAmount currencyID="AED">6\.00<\/cbc:TaxAmount>/);
    if (process.env.PINT_AE_VALIDATION_DIR) {
      writeFileSync(join(tmpdir(), "fix470b-fz-inv-2026-0045.xml"), fz.xml);
      writeFileSync(join(tmpdir(), "fix470b-cn-0045.xml"), cn.xml);
    }
  } finally {
    await db.close();
  }
});

test("6a: saved figures that do not agree - file NOT made, mismatch reported, nothing corrected", async () => {
  const { db, sql } = await books();
  try {
    // line net is not quantity x price
    await db.exec(`update invoice_items set amount = 10.11 where id = 'f2'; update invoices set subtotal = 50.51, total_amount = 53.06 where id = 'fz'`);
    let r = await loadPintAe(sql, "invoice", "fz");
    assert.equal(r.xml, "");
    assert.ok(r.problems.includes("Invoice FZ-INV/2026/0045, line 2: the saved net amount (10.11) is not quantity x price (1 x 10.1 = 10.10)."), JSON.stringify(r.problems));
    assert.ok(r.problems.includes(MISMATCH_TAIL));
    const kept = await sql.query<{ amount: number }>("select amount from invoice_items where id = 'f2'");
    assert.equal(kept[0].amount, 10.11, "nothing corrected");
    // lines do not add up to the total
    await db.exec(`update invoice_items set amount = 10.1 where id = 'f2'; update invoices set subtotal = 50.5, total_amount = 53.06 where id = 'fz'`);
    r = await loadPintAe(sql, "invoice", "fz");
    assert.equal(r.xml, "");
    assert.ok(r.problems.includes("The lines add up to 53.05 but the invoice total is 53.06. Correct the document before making the file."), JSON.stringify(r.problems));
    // line VAT does not add up to the saved VAT of the document
    await db.exec(`update invoices set total_amount = 53.05, vat_amount = 2.56 where id = 'fz'`);
    r = await loadPintAe(sql, "invoice", "fz");
    assert.equal(r.xml, "");
    assert.ok(r.problems.includes("Invoice FZ-INV/2026/0045: the line VAT adds up to 2.55 but the saved VAT of the document is 2.56."), JSON.stringify(r.problems));
    const head = await sql.query<{ vat_amount: number; total_amount: number }>("select vat_amount, total_amount from invoices where id = 'fz'");
    assert.deepEqual(head[0], { vat_amount: 2.56, total_amount: 53.05 }, "nothing corrected");
    // credit note: its line VAT against its saved VAT
    await db.exec(`update credit_notes set vat_amount = 2.54 where id = 'cn'`);
    const cn = await loadPintAe(sql, "credit-note", "cn");
    assert.equal(cn.xml, "");
    assert.ok(cn.problems.includes("Credit note CN-0045: the line VAT adds up to 2.55 but the saved VAT of the document is 2.54."), JSON.stringify(cn.problems));
  } finally {
    await db.close();
  }
});

test("6a: savedFigureMismatches - pure", () => {
  assert.deepEqual(savedFigureMismatches({ document: "Invoice X", lines: [{ quantity: 3, unitPrice: 3.335, net: 10.01, vat: 0.5 }], checkLineNet: true, headerVat: 0.5 }), []);
  assert.deepEqual(savedFigureMismatches({ document: "Invoice X", lines: [{ quantity: 3, unitPrice: 3.335, net: 10, vat: 0.5 }], checkLineNet: true, headerVat: 0.5 }),
    ["Invoice X, line 1: the saved net amount (10.00) is not quantity x price (3 x 3.335 = 10.01).", MISMATCH_TAIL]);
  assert.deepEqual(savedFigureMismatches({ document: "Credit note Y", lines: [{ quantity: 1, unitPrice: 0, net: 10, vat: 0.5 }], checkLineNet: false, headerVat: 0.5 }), [], "credit notes: amount-only lines allowed");
});

// ================================================================ 6b. precision tests (not real UAE examples, no XML)

/** An independent decimal reference: text long multiplication, then round half up on the first dropped digit (positives). */
function refMulRound(a: string, b: string, divideBy100 = false): string {
  const parts = (s: string) => { const [w, f = ""] = s.split("."); return { digits: w + f, scale: f.length }; };
  const x = parts(a), y = parts(b);
  const scale = x.scale + y.scale + (divideBy100 ? 2 : 0);
  const digits = (BigInt(x.digits) * BigInt(y.digits)).toString().padStart(scale + 1, "0");
  if (scale <= 2) return `${BigInt(digits.slice(0, digits.length - scale) || "0")}.${digits.slice(digits.length - scale).padEnd(2, "0")}`;
  const kept = BigInt(digits.slice(0, digits.length - (scale - 2)));
  const firstDropped = Number(digits[digits.length - (scale - 2)]);
  const s = (kept + (firstDropped >= 5 ? 1n : 0n)).toString().padStart(3, "0");
  return `${BigInt(s.slice(0, -2))}.${s.slice(-2)}`;
}

test("6b: rate 5.25% and quantities / prices with 3-4 decimals - the exact maths matches a decimal reference, no float drift", () => {
  const cases: Array<[string, string]> = [["1.234", "7.8901"], ["3", "3.335"], ["12.5", "0.0802"], ["0.333", "3.0003"], ["7", "1.0049"], ["2.25", "4.4444"]];
  for (const [q, p] of cases) {
    const ref = refMulRound(q, p);
    const exact = lineNetFils(q, p);
    assert.equal((Number(exact) / 100).toFixed(2), Number(ref).toFixed(2), `${q} x ${p}`);
  }
  // 5.25% (a maths test only, not a claim that 5.25% is a UAE rate): taxable x 5.25 / 100, half up
  for (const taxable of ["100.00", "42.70", "19.05", "1001.00", "0.10", "33.33", "250.80"]) {
    const ref = refMulRound(taxable, "5.25", true);
    assert.equal((Number(expectedVatFils(filsOf(taxable), "5.25")) / 100).toFixed(2), Number(ref).toFixed(2), taxable);
  }
  // float drifts where the exact maths does not: 1.005 x 1 rounds half up to 1.01
  assert.equal(lineNetFils("1.005", "1"), 101n);
  assert.equal(Math.round(1.005 * 100), 100, "float gives 1.00");
  assert.deepEqual(decOf("1e-7"), { n: 1n, scale: 7 });
  assert.deepEqual(decOf(0.1 + 0.2), { n: 30000000000000004n, scale: 17 }, "a float sum is read as the number it is - inputs are stored figures, not sums");
});

// ================================================================ 6c. the Save warning

const tenLines = Array.from({ length: 10 }, () => ({ itemId: "it1", quantity: 1, unitPrice: 10.1, discount: 0, ratePct: 5, vatAmount: 0.51, amount: 10.1 }));
function figures(over: Partial<SaveFigures> = {}): SaveFigures {
  return { kind: "invoice", documentId: "", lines: tenLines, headerDiscount: 0, roundOff: null, totals: { subtotal: 101, vat: 5.1, total: 106.1 }, ...over };
}
const vatLinesOf = (f: SaveFigures) => invoiceVatLines(f.lines.map((l) => ({ amount: l.amount, vat: l.vatAmount, ratePct: l.ratePct })), f.headerDiscount, "STANDARD");
const WARNING = "This invoice cannot currently generate a compliant e-invoice.\nThe 5% VAT (5.10) differs from 5% of the net amount (5.05) by more than 0.02 (PINT rule aligned-ibrp-s-09).";

async function refusal(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (err) {
    const ask = einvoiceVatAsk(err);
    assert.ok(ask, String(err));
    return ask;
  }
  assert.fail("expected the Save warning");
}

test("6c: the warning text and buttons are the plan's, with no advice to split the invoice", async () => {
  assert.equal(saveWarningText("invoice", vatRuleReasons(vatLinesOf(figures()))), WARNING);
  assert.equal(saveWarningText("credit-note", ["x"]), "This credit note cannot currently generate a compliant e-invoice.\nx");
  assert.equal(EINVOICE_VAT_BACK, "Go back and review VAT rounding");
  assert.equal(EINVOICE_VAT_SAVE, "Save without a valid e-invoice");
  assert.doesNotMatch(WARNING, /split/i);
  const ui = read("src/lib/local-fn.ts");
  assert.match(ui, /cancelLabel: EINVOICE_VAT_BACK/);
  assert.match(ui, /safeDefault: true/, "Go back is the default button");
  assert.match(read("src/components/confirm-dialog.tsx"), /data-dialog-initial=""/);
});

test("6c: refused case, Go back - nothing saved (the refusal comes before any write; the window does not send it again)", async () => {
  const f = figures();
  const ask = await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data: {} }));
  assert.equal(ask.message, WARNING);
  assert.equal(ask.fingerprint, await figuresFingerprint(f));
  const sales = read("src/lib/server/sales.ts");
  const inv = sales.slice(sales.indexOf("export const saveInvoice"), sales.indexOf("export const deleteInvoice"));
  assert.ok(inv.indexOf("await einvoiceSaveGate(") > 0 && inv.indexOf("await einvoiceSaveGate(") < inv.indexOf("return withDocSave("), "invoice: checked before the save transaction");
  const cn = sales.slice(sales.indexOf("export const saveCreditNote"), sales.indexOf("export const deleteReceipt"));
  assert.ok(cn.indexOf("await einvoiceSaveGate(") > cn.indexOf("withTx(sql") && cn.indexOf("await einvoiceSaveGate(") < cn.indexOf("postCreditNoteJournal("), "credit note: inside the transaction (rolled back), before the journal");
  const ui = read("src/lib/local-fn.ts");
  assert.match(ui, /if \(!go\) throw new Error\(EINVOICE_VAT_NOT_SAVED/);
});

test("6c: refused case, confirmed with the same figures - saved once; audit row written", async () => {
  const f = figures();
  const ask = await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data: {} }));
  const data = { einvoiceVatConfirm: { token: ask.token, fingerprint: ask.fingerprint } };
  assert.deepEqual(einvoiceVatConfirmOf(data), { token: ask.token, fingerprint: ask.fingerprint });
  const pass = await einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data });
  assert.ok(pass.confirmed);
  assert.equal(pass.confirmed.vat, "5% 5.10");
  assert.equal(pass.confirmed.expected, "5% 5.05");
  const { db, sql } = await books();
  try {
    await auditEinvoiceSavedInvalid(sql, { user_id: "u1", name: "Owner" } as never, pass, { kind: "invoice", id: "fz", no: "FZ-INV/2026/0045", amount: 106.1 });
    const rows = await sql.query<{ action: string; entity_id: string; user_id: string; notes: string; new_data: string }>("select action, entity_id, user_id, notes, new_data from audit_logs where action = 'EINVOICE_SAVED_INVALID'");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].entity_id, "fz");
    assert.equal(rows[0].user_id, "u1");
    assert.match(rows[0].notes, /VAT 5% 5\.10; net amount x rate 5% 5\.05/);
    assert.match(rows[0].notes, new RegExp(ask.fingerprint));
    // a save with no confirmation (nothing confirmed) writes nothing
    await auditEinvoiceSavedInvalid(sql, { user_id: "u1" } as never, { confirmed: null }, { kind: "invoice", id: "fz", no: "x" });
    assert.equal((await sql.query("select 1 from audit_logs where action = 'EINVOICE_SAVED_INVALID'")).length, 1);
  } finally {
    await db.close();
  }
  assert.match(read("src/lib/server/sales.ts"), /auditEinvoiceSavedInvalid\(sql, staff, einvoicePass, \{ kind: "credit-note"/);
});

test("6c: confirmed, but a quantity / rate / discount changed before the save - asked again; not saved", async () => {
  for (const change of [
    (f: SaveFigures) => ({ ...f, lines: f.lines.map((l, i) => (i === 0 ? { ...l, quantity: 2, amount: 20.2, vatAmount: 1.01 } : l)) }),
    (f: SaveFigures) => ({ ...f, lines: f.lines.map((l, i) => (i === 0 ? { ...l, vatAmount: 0.52 } : l)) }),
    (f: SaveFigures) => ({ ...f, headerDiscount: 0.1 }),
  ]) {
    resetEinvoiceSaveAsks();
    const f = figures();
    const ask = await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data: {} }));
    const g = change(f);
    const again = await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: g, vatLines: vatLinesOf(g), data: { einvoiceVatConfirm: { token: ask.token, fingerprint: ask.fingerprint } } }));
    assert.notEqual(again.token, ask.token);
    assert.notEqual(again.fingerprint, ask.fingerprint);
  }
});

test("6c: a confirmation replayed on another save or another invoice - refused; it is used once", async () => {
  const f = figures();
  const ask = await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data: {} }));
  const data = { einvoiceVatConfirm: { token: ask.token, fingerprint: ask.fingerprint } };
  const pass = await einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data });
  assert.ok(pass.confirmed);
  consumeEinvoiceSaveConfirm(pass); // the save proceeded; the token is now used
  await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data }));
  // another invoice (other id) with a fresh confirmation of the first
  const ask2 = await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data: {} }));
  const other = figures({ documentId: "inv-2" });
  await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: other, vatLines: vatLinesOf(other), data: { einvoiceVatConfirm: { token: ask2.token, fingerprint: ask2.fingerprint } } }));
  // another user cannot use it; a made-up token or fingerprint is refused
  const ask3 = await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data: {} }));
  await refusal(() => einvoiceSaveGate({ applies: true, userId: "u2", figures: f, vatLines: vatLinesOf(f), data: { einvoiceVatConfirm: { token: ask3.token, fingerprint: ask3.fingerprint } } }));
  const fp = await figuresFingerprint(f);
  await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data: { einvoiceVatConfirm: { token: "made-up", fingerprint: fp } } }));
  // an expired one
  const ask4 = await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data: {}, now: 1000 }));
  await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data: { einvoiceVatConfirm: { token: ask4.token, fingerprint: ask4.fingerprint } }, now: 1000 + 16 * 60 * 1000 }));
});

test("6c: e-invoicing off, or the document out of scope under einvoiceApplies - no warning", async () => {
  const f = figures();
  assert.deepEqual(await einvoiceSaveGate({ applies: false, userId: "u1", figures: f, vatLines: vatLinesOf(f), data: {} }), { confirmed: null });
  const { db, sql } = await books();
  try {
    setActiveRegime("AE");
    assert.equal(await einvoiceSaveCheckOn(sql, "c1"), false, "switch off (default)");
    await db.exec("update settings set einvoice_enabled = true where id = 'company'");
    assert.equal(await einvoiceSaveCheckOn(sql, "c1"), true, "on, customer with a TRN");
    assert.equal(await einvoiceSaveCheckOn(sql, "c2"), einvoiceAppliesTo(""), "the panel's rule decides (Fix 279)");
    assert.equal(await einvoiceSaveCheckOn(sql, "c2"), false);
    setActiveRegime("IN");
    assert.equal(await einvoiceSaveCheckOn(sql, "c1"), false, "not UAE books");
  } finally {
    await db.close();
  }
  // the panel and the Save warning use the same rule
  assert.match(read("src/lib/server/ae-einvoice.ts"), /einvoiceAppliesTo\(row\.trn, row\.buyer_type\)/ /* Fix 629: the customer type decides too */);
  assert.match(read("src/lib/server/einvoice-save-check.ts"), /return einvoiceAppliesTo\(row\?\.trn, row\?\.buyer_type\)/ /* Fix 629 */);
});

test("6c: customer with no TRN but the document in scope - the warning is still shown (TRN alone never skips the check)", async () => {
  // The decision reads only `applies` (the panel's rule), never the TRN itself: a document the rule puts in scope is checked
  // whatever its customer's TRN. (Under today's Fix 279 rule a customer with no TRN is a consumer sale, out of scope.)
  const f = figures();
  const ask = await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data: { customerTrn: "" } }));
  assert.equal(ask.message, WARNING);
  assert.doesNotMatch(read("src/lib/server/einvoice-save-check.ts").slice(read("src/lib/server/einvoice-save-check.ts").indexOf("export function einvoiceSaveGate")), /trn/i);
});

test("6c: credit note figures - the same check on the credit lines (amount-only note = one line of net and VAT)", async () => {
  const lines = creditVatLines(Array.from({ length: 10 }, () => ({ amount: 10.1, vat: 0.51 })), 5);
  assert.deepEqual(vatRuleReasons(lines), ["The 5% VAT (5.10) differs from 5% of the net amount (5.05) by more than 0.02 (PINT rule aligned-ibrp-s-09)."]);
  const f = figures({ kind: "credit-note" });
  const ask = await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: lines, data: {} }));
  assert.match(ask.message, /^This credit note cannot currently generate a compliant e-invoice\.\n/);
  assert.deepEqual(vatRuleReasons(creditVatLines([{ amount: 50.5, vat: 2.55 }], 5)), []);
});

test("6c: the E-invoice panel shows the same reason for that document", async () => {
  const d = doc("invoice", Array.from({ length: 10 }, () => ({ gross: 10.1, vat: 0.51 })));
  const built = buildPintAe(d);
  assert.equal(built.xml, "");
  assert.ok(built.problems.includes(WARNING.split("\n")[1]));
});

// ================================================================ complete validation package (optional, official files)

const VD = process.env.PINT_AE_VALIDATION_DIR || "";
const vdOk = !!VD && existsSync(join(VD, "saxon.jar")) && existsSync(join(VD, "ubl21"));

function validate(kind: PintDoc["kind"], xml: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), "fix470b-"));
  const fails: string[] = [];
  try {
    const file = join(dir, "doc.xml");
    writeFileSync(file, xml);
    const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java";
    const sep = process.platform === "win32" ? ";" : ":";
    const xsd = join(VD, "ubl21", "xsd", "maindoc", kind === "invoice" ? "UBL-Invoice-2.1.xsd" : "UBL-CreditNote-2.1.xsd");
    try {
      execFileSync(java, ["-cp", VD, "Xsd", xsd, file], { stdio: "pipe" });
    } catch (err) {
      fails.push(`XSD: ${String((err as { stdout?: Buffer }).stdout || err)}`);
    }
    const releases = readdirSync(VD).filter((n) => existsSync(join(VD, n, "billing")));
    for (const rel of releases) {
      const sch = join(VD, rel, "billing", kind === "invoice" ? "trn-invoice" : "trn-creditnote", "schematron");
      for (const layer of readdirSync(sch).filter((n) => n.endsWith(".xslt"))) {
        const out = join(dir, "out.svrl");
        execFileSync(java, ["-cp", [join(VD, "saxon.jar"), join(VD, "xmlresolver.jar")].join(sep), "net.sf.saxon.Transform", `-s:${file}`, `-xsl:${join(sch, layer)}`, `-o:${out}`], { stdio: "pipe" });
        for (const m of readFileSync(out, "utf8").matchAll(/<svrl:failed-assert[^>]*\bid="([^"]+)"/g)) fails.push(`${rel}/${layer}: ${m[1]}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return fails;
}

test("6a: complete validation package on every passing case - 0 schema errors, 0 failed asserts", { skip: vdOk ? false : "PINT_AE_VALIDATION_DIR not set" }, () => {
  assert.ok(PASSING.length >= 10, `${PASSING.length} passing cases`);
  for (const [name, d] of PASSING) {
    const built = buildPintAe(d);
    assert.deepEqual(built.problems, [], name);
    assert.deepEqual(validate(d.kind, built.xml), [], name);
  }
  for (const [kind, f] of [["invoice", "fix470b-fz-inv-2026-0045.xml"], ["credit-note", "fix470b-cn-0045.xml"]] as const) {
    const p = join(tmpdir(), f);
    if (existsSync(p)) assert.deepEqual(validate(kind, readFileSync(p, "utf8")), [], f);
  }
});

test("Wafeq credit notes preserve posted net, VAT and payable when they can express the round-off", async () => {
  const { db, sql } = await books();
  try {
    await db.exec(`
      update invoices set einvoice_provider = 'wafeq', einvoice_entry_id = 'inv_original', subtotal = 238.10, vat_amount = 11.91, round_off_amount = -0.01, total_amount = 250, balance = 250 where id = 'fz';
      update credit_notes set amount = 250, vat_amount = 11.91, round_off_amount = -0.01 where id = 'cn';
      update credit_note_items set quantity = 1, unit_price = 238.10, amount = 238.10, vat_amount = 11.91 where id = 'c1l1';`);
    const rounded = await loadPintAe(sql, "credit-note", "cn", true);
    assert.deepEqual(rounded.problems, []);
    assert.deepEqual(rounded.totals, { net: 238.10, tax: 11.91, payable: 250 });
    const body = JSON.parse(rounded.wafeqBody || "");
    assert.equal(body.previous_document_id, "inv_original");
    assert.equal(body.tax_amount_type, "TAX_INCLUSIVE");
    assert.equal(body.line_items[0].unit_price, 250);

    await db.exec(`
      update credit_notes set amount = 250, vat_amount = 11.90, round_off_amount = 0 where id = 'cn';
      update credit_note_items set vat_amount = 11.90 where id = 'c1l1';`);
    const mismatch = await loadPintAe(sql, "credit-note", "cn", true);
    assert.equal(mismatch.wafeqBody, undefined);
    assert.match(mismatch.problems.join(" "), /SJMR posted AED 11\.90 and Wafeq calculates AED 11\.91 on AED 238\.10 net/);
    assert.match(mismatch.problems.join(" "), /SJMR posted AED 250\.00 payable and Wafeq calculates AED 250\.01/);
    assert.deepEqual(mismatch.totals, { net: 238.10, tax: 11.90, payable: 250 });

    // The posted line, rather than a stale display rate, determines the export price for a fitted credit-note remainder.
    await db.exec(`
      update credit_notes set amount = 105.01, vat_amount = 5 where id = 'cn';
      update credit_note_items set quantity = 2, unit_price = 50, amount = 100.01, vat_amount = 5 where id = 'c1l1';`);
    const fitted = await loadPintAe(sql, "credit-note", "cn", true);
    assert.deepEqual(fitted.problems, []);
    const fittedBody = JSON.parse(fitted.wafeqBody || "");
    assert.equal(fittedBody.tax_amount_type, "TAX_EXCLUSIVE");
    assert.equal(fittedBody.line_items[0].quantity, 2);
    assert.equal(fittedBody.line_items[0].unit_price, 50.005);
  } finally {
    await db.close();
  }
});
