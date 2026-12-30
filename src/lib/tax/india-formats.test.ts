import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { activeCurrency, amountLocale, formatAmount } from "../amount-format.ts";
import { formatCurrency } from "../utils.ts";
import { spellNumber } from "../spell-number.ts";
import { statementAmount } from "../financial-statement.ts";
import { DIRHAM_SIGN } from "../currency-display.ts";
import { setActiveRegime } from "./meta.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("a UAE company puts the new dirham sign in front of the amount", () => {
  setActiveRegime("AE");
  const plain = (n: number) => new Intl.NumberFormat("en-AE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  for (const n of [0, 1234.5, -99.99, 1234567.891]) assert.equal(formatCurrency(n), `${DIRHAM_SIGN} ${plain(n)}`);
  assert.equal(formatAmount(1234567.5), plain(1234567.5));
  assert.equal(statementAmount(1234.5), formatAmount(1234.5));
  assert.equal(activeCurrency(), "AED");
  assert.equal(amountLocale("AED"), "en-AE");
  assert.equal(amountLocale(undefined), "en-AE");
});

test("an India company groups in lakh / crore and uses its own currency", () => {
  try {
    setActiveRegime("IN");
    assert.equal(activeCurrency(), "INR");
    assert.equal(formatAmount(1234567.5), "12,34,567.50");
    assert.equal(formatAmount(236), "236.00");
    assert.equal(formatCurrency(123456), "₹ 1,23,456.00");
    assert.equal(formatAmount(12345678, "AED"), "12,345,678.00", "an explicit other currency keeps its own grouping");
  } finally {
    setActiveRegime("");
  }
});

test("amounts in words use lakh and crore for rupees only", () => {
  assert.equal(spellNumber(236, "INR"), "Two Hundred Thirty Six Rupees Only");
  assert.equal(spellNumber(100000, "INR"), "One Lakh Rupees Only");
  assert.equal(spellNumber(123456.5, "INR"), "One Lakh Twenty Three Thousand Four Hundred Fifty Six Rupees and Fifty Paise Only");
  assert.equal(spellNumber(12345678, "INR"), "One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight Rupees Only");
  assert.equal(spellNumber(250000000, "INR"), "Twenty Five Crore Rupees Only");
  assert.equal(spellNumber(1234567.25, "AED"), "One Million Two Hundred Thirty Four Thousand Five Hundred Sixty Seven Dirhams and Twenty Five Fils Only");
});
