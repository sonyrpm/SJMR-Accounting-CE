import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { AC, inferAccountType, postCreditNoteJournal, postInvoiceJournal, postPurchaseJournal } from "../journal.ts";
import { blockedCounterparts } from "../inventory-adjust-model.ts";
import { money } from "../money.ts";
import { noteRatePct } from "../note-vat.ts";
import { computeDocumentTax } from "./engine.ts";
import { PACKS } from "./regime.ts";
import { PACK_META, activeRegime, packMeta, resolveRegime, setActiveRegime, type PackMeta } from "./meta.ts";
import { primeActiveRegime, resetActiveRegimeCache } from "./active.ts";
import { standardTaxRatePct, taxAccount, taxAccountCodes } from "./accounts.ts";
import type { RegimePack, TaxContext, TaxResult } from "./types.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

/** A second country used only in these tests: other tax accounts, a 15% standard rate, 3 decimals. */
const XT_META: PackMeta = {
  id: "XT",
  version: "7",
  name: "Test country tax",
  country: "XT",
  countryName: "Test Country",
  currency: "XTC",
  currencyDecimals: 3,
  accounts: { output: "7777", input: "7778" },
  standardRatePct: 15,
  taxIdLabel: "TRN",
  partyState: false,
  itemTaxCodeLabel: "",
  preview: false,
  documents: true,
};

function xtCompute(ctx: TaxContext): TaxResult {
  const subtotal = money(ctx.lines.reduce((s, l) => s + l.amount, 0));
  const taxable = money(subtotal - ctx.discount);
  const tax = money((taxable * XT_META.standardRatePct) / 100);
  return {
    regime: "XT",
    packVersion: XT_META.version,
    subtotal,
    discount: ctx.discount,
    taxable,
    taxTotal: tax,
    total: money(taxable + tax),
    kind: "STANDARD",
    lines: ctx.lines.map((l) => ({ taxable: l.amount, discountShare: 0, taxes: [{ component: "TAXX", ratePct: XT_META.standardRatePct, amount: money((l.amount * XT_META.standardRatePct) / 100) }] })),
    components: [{ component: "TAXX", direction: ctx.role === "sale" ? "OUTPUT" : "INPUT", amount: tax }],
  };
}

function withXt(fn: () => Promise<void> | void) {
  return async () => {
    PACK_META.XT = XT_META;
    PACKS.XT = { ...XT_META, computeDocument: xtCompute } as RegimePack;
    try {
      await fn();
    } finally {
      delete PACK_META.XT;
      delete PACKS.XT;
      setActiveRegime("");
      resetActiveRegimeCache();
    }
  };
}

function books() {
  const codes = ["2000", "5000", "10000", "3000", "12000", "1001", "1002", "6014", "2010", "7777", "7778", "11046", "12002", "10001", "10002", "9000"];
  const accounts = codes.map((code) => ({ id: `a${code}`, code, name: `Account ${code}`, type: "ASSET" }));
  const lines: Array<{ code: string; debit: number; credit: number }> = [];
  let n = 1;
  const sql = {
    async query(text: string, params: unknown[] = []) {
      const q = text.replace(/\s+/g, " ").trim().toLowerCase();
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

const invoice = (id: string) => ({
  id, invoiceNo: id, invoiceDate: "2026-10-11", subtotal: 100, discount: 0, vatAmount: 5, totalAmount: 105, paymentMethod: "CREDIT", vatKind: "STANDARD", cogs: 0, totalBeforeRoundOff: 105, roundOffAmount: 0,
});

test("by default the open company is the default regime and every tax lookup gives the UAE answers", () => {
  setActiveRegime("");
  assert.equal(activeRegime(), "AE");
  assert.equal(taxAccount("tax.output.VAT"), "6014");
  assert.equal(taxAccount("tax.input.VAT"), "2010");
  assert.equal(standardTaxRatePct(), 5);
  assert.deepEqual(taxAccountCodes(), ["6014", "2010"]);
  assert.equal(AC.VAT_OUTPUT, "6014");
  assert.equal(AC.VAT_INPUT, "2010");
  assert.equal(inferAccountType("6014"), "LIABILITY");
  assert.equal(inferAccountType("2010"), "ASSET");
  assert.equal(noteRatePct(null, null), 5);
});

test("switching the active regime changes the tax accounts, rate, journals, engine and checks together", withXt(async () => {
  setActiveRegime("XT");
  assert.equal(resolveRegime(""), "XT");
  assert.equal(resolveRegime("ae"), "AE", "an explicit regime still wins");
  assert.equal(packMeta("").name, "Test country tax");
  assert.equal(taxAccount("tax.output.VAT"), "7777");
  assert.equal(taxAccount("tax.input.VAT"), "7778");
  assert.equal(taxAccount("tax.output.VAT", "AE"), "6014");
  assert.equal(standardTaxRatePct(), 15);
  assert.equal(noteRatePct(null, null), 15);
  assert.deepEqual(taxAccountCodes(), ["7777", "7778"]);
  assert.equal(AC.VAT_OUTPUT, "7777");
  assert.equal(AC.VAT_INPUT, "7778");
  assert.equal(inferAccountType("7777"), "LIABILITY");
  assert.equal(inferAccountType("7778"), "ASSET");
  assert.ok(blockedCounterparts().has("7778") && !blockedCounterparts().has("2010"));
  const result = computeDocumentTax({ regime: "", docType: "invoice", role: "sale", date: "2026-10-11", kind: "STANDARD", discount: 0, lines: [{ amount: 100, ratePct: 15 }] });
  assert.equal(result.regime, "XT");
  assert.equal(result.taxTotal, 15);
  setActiveRegime("");
  assert.equal(AC.VAT_OUTPUT, "6014");
  assert.equal(blockedCounterparts().has("2010"), true);
  assert.equal(computeDocumentTax({ regime: "", docType: "invoice", role: "sale", date: "2026-10-11", kind: "STANDARD", discount: 0, lines: [{ amount: 100, ratePct: 5 }] }).regime, "AE");
}));

test("posted journals use the open company's tax accounts; UAE journals stay exactly as before", withXt(async () => {
  setActiveRegime("");
  const ae = books();
  await postInvoiceJournal(ae.sql, invoice("A1"));
  assert.deepEqual(ae.lines.map((l) => `${l.code}:${l.debit}/${l.credit}`).sort(), ["10000:0/100", "2000:105/0", "6014:0/5"]);
  const aePurchase = books();
  await postPurchaseJournal(aePurchase.sql, { id: "P1", purchaseNo: "P1", purchaseDate: "2026-10-11", subtotal: 100, discount: 0, vatAmount: 5, totalAmount: 105, paymentMethod: "CREDIT", vatKind: "STANDARD", chargeType: "STOCK", totalBeforeRoundOff: 105, roundOffAmount: 0 });
  assert.ok(aePurchase.lines.some((l) => l.code === "2010" && l.debit === 5));

  setActiveRegime("XT");
  const xt = books();
  await postInvoiceJournal(xt.sql, invoice("X1"));
  assert.deepEqual(xt.lines.map((l) => `${l.code}:${l.debit}/${l.credit}`).sort(), ["10000:0/100", "2000:105/0", "7777:0/5"]);
  const xtPurchase = books();
  await postPurchaseJournal(xtPurchase.sql, { id: "P2", purchaseNo: "P2", purchaseDate: "2026-10-11", subtotal: 100, discount: 0, vatAmount: 5, totalAmount: 105, paymentMethod: "CREDIT", vatKind: "STANDARD", chargeType: "STOCK", totalBeforeRoundOff: 105, roundOffAmount: 0 });
  assert.ok(xtPurchase.lines.some((l) => l.code === "7778" && l.debit === 5));
  assert.ok(!xtPurchase.lines.some((l) => l.code === "2010" || l.code === "6014"));
  const xtCredit = books();
  await postCreditNoteJournal(xtCredit.sql, { id: "C1", creditNoteNo: "C1", creditDate: "2026-10-11", amount: 105, vatAmount: 5, roundOffAmount: 0 });
  assert.ok(xtCredit.lines.some((l) => l.code === "7777" && l.debit === 5));
  assert.ok(!xtCredit.lines.some((l) => l.code === "6014"));
}));

async function company(regime: string | null) {
  const db = new PGlite();
  await db.exec("create table settings (id text primary key, currency text not null default 'AED'" + (regime === null ? "" : ", country_code text not null default '', tax_regime text not null default '', currency_decimals integer not null default 2") + ")");
  await db.exec(regime === null ? "insert into settings (id) values ('company')" : `insert into settings (id, country_code, tax_regime) values ('company', '${regime}', '${regime}')`);
  const sql = { async query<T>(text: string, params: unknown[] = []): Promise<T[]> { return (await db.query<T>(text, params)).rows; } } as unknown as Sql;
  return { db, sql };
}

test("opening the books of a company makes its tax rules the active ones; a switch to another company changes them", withXt(async () => {
  const ae = await company("AE");
  const xt = await company("XT");
  const old = await company(null);
  const unnamed = await company("");
  await primeActiveRegime(xt.sql);
  assert.equal(activeRegime(), "XT");
  assert.equal(taxAccount("tax.output.VAT"), "7777");
  await primeActiveRegime(xt.sql);
  await xt.db.exec("update settings set tax_regime = 'AE'");
  await primeActiveRegime(xt.sql);
  assert.equal(activeRegime(), "XT", "the same books are read once");
  await primeActiveRegime(ae.sql);
  assert.equal(activeRegime(), "AE");
  assert.equal(taxAccount("tax.output.VAT"), "6014");
  await primeActiveRegime(old.sql);
  assert.equal(activeRegime(), "AE", "books from before the columns existed");
  await primeActiveRegime(unnamed.sql);
  assert.equal(activeRegime(), "AE", "a company that never chose is the default regime");
  const odd = await company("ZZ");
  await primeActiveRegime(odd.sql);
  assert.equal(activeRegime(), "ZZ");
  assert.throws(() => taxAccount("tax.output.VAT"), /not available in this version/, "an unknown regime posts nothing with another country's accounts");
  assert.throws(() => standardTaxRatePct(), /not available in this version/);
}));

test("no tax account is fixed at load time any more, and every sign-in reads the company's tax rules", () => {
  for (const file of ["src/lib/journal.ts", "src/lib/inventory-adjust-model.ts", "src/lib/server/income-accounts.ts", "src/lib/job-engine.ts"]) {
    const text = read(file);
    for (const line of text.split("\n")) {
      if (/^(export )?(const|let|var) /.test(line) && !/=>|function/.test(line)) assert.doesNotMatch(line, /taxAccount(Codes)?\(/, `${file}: ${line.trim()}`);
    }
    assert.doesNotMatch(text, /^\s+\[taxAccount\(/m, `${file}: computed key built at load`);
  }
  assert.match(read("src/lib/journal.ts"), /get VAT_OUTPUT\(\) \{\s+return taxAccount\("tax\.output\.VAT"\);/);
  const appDb = read("src/lib/app-db.ts");
  assert.match(appDb, /await primeActiveRegime\(local\);/);
  assert.match(appDb, /await primeActiveRegime\(sql\);/);
  assert.match(read("src/lib/tax/regime.ts"), /resolveRegime\(code\)/);
  assert.match(read("src/lib/tax/document-tax.ts"), /resolveRegime\(regime\)/);
  assert.match(read("scripts/tax-check.mjs"), /checkTaxTables\(books\.tables, \{ regime: books\.tax_regime \}\)/);
});
