import assert from "node:assert/strict";
import test from "node:test";
import { clampSymbolScale, DIRHAM_SIGN, moneyText, setCurrencyDisplay, symbolVisible, type CurrencyDisplay } from "./currency-display.ts";

const on: CurrencyDisplay = { showSymbols: true, totalsOnly: false, scalePct: 100, symbol: "/dirham.svg", currency: "AED" };

test("symbols off hides every role", () => {
  const display = { ...on, showSymbols: false };
  assert.equal(symbolVisible("screen", display), false);
  assert.equal(symbolVisible("detail", display), false);
  assert.equal(symbolVisible("total", display), false);
});

test("totals only keeps the mark on screens and report totals", () => {
  const display = { ...on, totalsOnly: true };
  assert.equal(symbolVisible("screen", display), true);
  assert.equal(symbolVisible("detail", display), false);
  assert.equal(symbolVisible("total", display), true);
});

test("the new dirham sign is written in front of the amount, and a text symbol is too", () => {
  assert.equal(moneyText("1,700.00", "/dirham.svg", "screen", on), `${DIRHAM_SIGN} 1,700.00`);
  assert.equal(moneyText("1,700.00", "text:AED", "screen", on), "AED 1,700.00");
  assert.equal(moneyText("1,700.00", "/dirham.svg", "detail", { ...on, totalsOnly: true }), "1,700.00");
  assert.equal(moneyText("1,23,456.00", "/rupee.svg", "screen", { ...on, symbol: "/rupee.svg", currency: "INR" }), "₹ 1,23,456.00");
});

test("symbol size stays between 50 and 200", () => {
  assert.equal(clampSymbolScale(110), 110);
  assert.equal(clampSymbolScale(1), 90);
  assert.equal(clampSymbolScale(400), 90);
  setCurrencyDisplay({ scalePct: 110, showSymbols: true, totalsOnly: true });
  assert.equal(symbolVisible("detail"), false);
  setCurrencyDisplay(null);
});
