import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { CURRENCIES, currencyInfo } from "./currency.ts";
import { postInvoiceJournal } from "./journal.ts";
import { money, money4, moneyDecimals, moneyHalfUnit, setMoneyDecimals } from "./money.ts";
import { formatRoundOff, roundToIncrement } from "./round-off.ts";
import { spellNumber } from "./spell-number.ts";
import { primeActiveRegime, resetActiveRegimeCache } from "./tax/active.ts";
import { setActiveRegime } from "./tax/meta.ts";

/** The functions as they were before the active precision existed. */
const oldRound = (v: number, factor: number) => {
  const sign = v < 0 ? -1 : 1;
  return (sign * Math.round(Number((Math.abs(v) * factor).toFixed(6)))) / factor;
};

function reset() {
  setMoneyDecimals(2);
  setActiveRegime("");
  resetActiveRegimeCache();
}

test("with 2 decimals (every existing company) money() and money4() give exactly the old answers", () => {
  reset();
  assert.equal(moneyDecimals(), 2);
  assert.equal(moneyHalfUnit(), 0.005);
  let seed = 12345;
  const next = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = 0; i < 200_000; i += 1) {
    const v = (next() - 0.5) * 2_000_000 * (i % 3 === 0 ? 0.0001 : 1);
    assert.equal(money(v), oldRound(v, 100));
    assert.equal(money4(v), oldRound(v, 10000));
  }
  assert.equal(money(2.675), 2.68);
  assert.equal(money(-2.675), -2.68);
  assert.equal(money("abc"), 0);
});

test("0 and 3 decimals round half away from zero at their own unit; anything else is 2", () => {
  try {
    setMoneyDecimals(3);
    assert.equal(money(1.2345), 1.235);
    assert.equal(money(-1.2345), -1.235);
    assert.equal(money(0.0004), 0);
    assert.equal(money(0.0005), 0.001);
    assert.equal(money4(1.000005), 1.00001);
    assert.equal(moneyHalfUnit(), 0.0005);
    setMoneyDecimals(0);
    assert.equal(money(2.5), 3);
    assert.equal(money(-2.5), -3);
    assert.equal(money(2.49), 2);
    assert.equal(money4(1.005), 1.01);
    assert.equal(moneyHalfUnit(), 0.5);
    for (const bad of [1, 4, "x", null, undefined, NaN, 2.5]) {
      setMoneyDecimals(3);
      setMoneyDecimals(bad);
      assert.equal(moneyDecimals(), 2, `value ${String(bad)}`);
    }
  } finally {
    reset();
  }
});

test("a 3-decimal company posts and balances a 4 baisa line; the same line is below the unit for a 2-decimal company", async () => {
  const lines: Array<{ code: string; debit: number; credit: number }> = [];
  let n = 1;
  const sql = {
    async query(text: string, params: unknown[] = []) {
      const q = text.replace(/\s+/g, " ").trim().toLowerCase();
      if (/^(savepoint|release|begin|commit|rollback)/.test(q)) return [];
      if (q.startsWith("select id, code, name from accounts")) return [{ id: `a${params[0]}`, code: String(params[0]), name: "x" }];
      if (q.startsWith("select next_voucher_no")) return [{ next_voucher_no: n }];
      if (q.startsWith("update ") && q.includes("next_voucher_no")) {
        n = Number(params[0]);
        return [];
      }
      if (q.startsWith("insert into voucher_lines")) lines.push({ code: String(params[3]), debit: Number(params[5]), credit: Number(params[6]) });
      return [];
    },
  } as unknown as Sql;
  const inv = { id: "I1", invoiceNo: "I1", invoiceDate: "2026-10-11", subtotal: 0.004, discount: 0, vatAmount: 0, totalAmount: 0.004, paymentMethod: "CREDIT", vatKind: "ZERO", cogs: 0, totalBeforeRoundOff: 0.004, roundOffAmount: 0 };
  try {
    setMoneyDecimals(3);
    await postInvoiceJournal(sql, inv);
    assert.deepEqual(lines.map((l) => `${l.code}:${l.debit}/${l.credit}`).sort(), ["10000:0/0.004", "2000:0.004/0"]);
    lines.length = 0;
    setMoneyDecimals(2);
    assert.equal(await postInvoiceJournal(sql, inv), null, "0.004 is zero at 2 decimals, as before");
    assert.equal(lines.length, 0);
  } finally {
    reset();
  }
});

test("round-off works in the company's unit", () => {
  try {
    assert.deepEqual(roundToIncrement(10.13, "NORMAL", 0.25), { amount: 0.12, final: 10.25 });
    setMoneyDecimals(3);
    assert.deepEqual(roundToIncrement(10.133, "NORMAL", 0.25), { amount: 0.117, final: 10.25 });
    assert.equal(formatRoundOff(0.117), "0.117");
    assert.equal(formatRoundOff(-0.004, "parentheses"), "(0.004)");
    assert.equal(formatRoundOff(0), "0.000");
    setMoneyDecimals(0);
    assert.deepEqual(roundToIncrement(10.4, "NORMAL", 1), { amount: 0, final: 10 });
    assert.equal(formatRoundOff(0), "0");
  } finally {
    reset();
  }
  assert.equal(formatRoundOff(0), "0.00");
  assert.equal(formatRoundOff(-0.05, "parentheses"), "(0.05)");
});

test("amount in words: the UAE text is unchanged; other currencies use their own words and decimals", () => {
  reset();
  assert.equal(spellNumber(0), "Zero Dirhams Only");
  assert.equal(spellNumber(1), "One Dirham Only");
  assert.equal(spellNumber(1234.5), "One Thousand Two Hundred Thirty Four Dirhams and Fifty Fils Only");
  assert.equal(spellNumber(100.01), "One Hundred Dirhams and One Fils Only");
  assert.equal(spellNumber(2, "aed"), "Two Dirhams Only");
  assert.equal(spellNumber(12.345, "OMR"), "Twelve Rials and Three Hundred Forty Five Baisa Only");
  assert.equal(spellNumber(1.001, "BHD"), "One Dinar and One Fils Only");
  assert.equal(spellNumber(5.07, "INR"), "Five Rupees and Seven Paise Only");
  assert.equal(spellNumber(1.01, "INR"), "One Rupee and One Paisa Only");
  assert.equal(spellNumber(7, "OMR"), "Seven Rials Only");
  assert.equal(spellNumber("x"), "");
});

test("currency catalog: decimals match what packs may offer, unknown codes fall back to their code", () => {
  for (const c of Object.values(CURRENCIES)) assert.ok([0, 2, 3].includes(c.decimals), c.code);
  assert.equal(CURRENCIES.AED.decimals, 2);
  assert.equal(CURRENCIES.INR.decimals, 2);
  assert.equal(CURRENCIES.OMR.decimals, 3);
  assert.equal(currencyInfo("zzz").major, "ZZZ");
  assert.equal(currencyInfo("").code, "AED");
});

async function company(decimals: number | null) {
  const db = new PGlite();
  await db.exec("create table settings (id text primary key, currency text not null default 'AED'" + (decimals === null ? "" : ", country_code text not null default '', tax_regime text not null default '', currency_decimals integer not null default 2") + ")");
  await db.exec(decimals === null ? "insert into settings (id) values ('company')" : `insert into settings (id, country_code, tax_regime, currency_decimals) values ('company', 'AE', 'AE', ${decimals})`);
  const sql = { async query<T>(text: string, params: unknown[] = []): Promise<T[]> { return (await db.query<T>(text, params)).rows; } } as unknown as Sql;
  return sql;
}

test("opening a company's books sets its decimals; old books and a switch back give 2 again", async () => {
  try {
    const three = await company(3);
    const two = await company(2);
    const old = await company(null);
    await primeActiveRegime(three);
    assert.equal(moneyDecimals(), 3);
    await primeActiveRegime(two);
    assert.equal(moneyDecimals(), 2);
    await primeActiveRegime(three);
    await primeActiveRegime(old);
    assert.equal(moneyDecimals(), 2, "books from before the column existed");
  } finally {
    reset();
  }
});
