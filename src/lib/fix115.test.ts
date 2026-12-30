import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import type { Sql } from "./db.ts";
import { activeCurrency, formatAmount, formatInvoiceAmount, invoiceDecimals, setCompanyCurrency } from "./amount-format.ts";
import { CURRENCIES, currencyName, DIRHAM_MARK, NO_SYMBOL, RUPEE_MARK, SYMBOL_OPTIONS, symbolOption, symbolToken } from "./currency.ts";
import { markTextLength, parseMark } from "./currency-mark.ts";
import { checkCurrencyChoice, writeCurrencyChoice } from "./currency-settings.ts";
import { currencyMarkUrl } from "./invoice-theme.ts";
import { spellNumber } from "./spell-number.ts";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("symbol list: None first, new Dirham mark, text symbols, every symbol belongs to a known currency", () => {
  assert.equal(SYMBOL_OPTIONS[0].token, NO_SYMBOL);
  assert.equal(SYMBOL_OPTIONS[0].label, "--None--");
  const tokens = SYMBOL_OPTIONS.map((o) => o.token);
  assert.equal(new Set(tokens).size, tokens.length, "tokens are unique");
  for (const o of SYMBOL_OPTIONS.slice(1)) assert.ok(CURRENCIES[o.code], `${o.token} has a currency`);
  for (const t of [DIRHAM_MARK, RUPEE_MARK, "text:AED", "text:Dh", "text:د.إ", "text:$", "text:€", "text:SAR", "text:ر.س", "text:RM"]) assert.ok(tokens.includes(t), t);
  assert.ok(existsSync(new URL("../../public/dirham.svg", import.meta.url)));
  assert.ok(existsSync(new URL("../../public/rupee.svg", import.meta.url)));
  for (const info of Object.values(CURRENCIES)) assert.ok(info.name && info.name !== info.code, `${info.code} has a formal name`);
});

test("choosing a symbol gives the currency's formal name", () => {
  assert.equal(currencyName(symbolOption("text:Dh")?.code), "UAE Dirham");
  assert.equal(currencyName(symbolOption(DIRHAM_MARK)?.code), "UAE Dirham");
  assert.equal(currencyName(symbolOption(RUPEE_MARK)?.code), "Indian Rupee");
  assert.equal(currencyName(symbolOption("text:$")?.code), "US Dollar");
  assert.equal(currencyName(symbolOption("text:ر.س")?.code), "Saudi Riyal");
  assert.equal(currencyName("zzz"), "");
  assert.equal(symbolOption(NO_SYMBOL)?.code, "");
});

test("old books: an empty, AED or dirham-path symbol still means the default mark of the currency", () => {
  assert.equal(symbolToken("", "AED"), DIRHAM_MARK);
  assert.equal(symbolToken("AED", "AED"), DIRHAM_MARK);
  assert.equal(symbolToken("/dirham.svg", "AED"), DIRHAM_MARK);
  assert.equal(symbolToken("", "INR"), RUPEE_MARK);
  assert.equal(symbolToken("text:$", "USD"), "text:$");
  assert.equal(symbolToken("data:image/svg+xml;base64,AAA", "AED"), "data:image/svg+xml;base64,AAA");
});

test("what prints: none = nothing, text symbol, new mark, images from before", () => {
  assert.equal(currencyMarkUrl("none", "AED"), "");
  assert.equal(currencyMarkUrl("text:$", "USD"), "text:$");
  assert.equal(currencyMarkUrl("text:AED", "AED"), "text:AED", "the text AED is not the old default");
  assert.equal(currencyMarkUrl("text:Dh", "INR"), "text:Dh");
  assert.equal(currencyMarkUrl("/dirham.svg", "AED"), "/dirham.svg");
  assert.equal(currencyMarkUrl("", "INR"), "/rupee.svg");
  assert.equal(currencyMarkUrl("data:image/png;base64,AAA", "AED"), "data:image/png;base64,AAA");
  assert.deepEqual(parseMark(""), { kind: "none" });
  assert.deepEqual(parseMark("none"), { kind: "none" });
  assert.deepEqual(parseMark("text:د.إ"), { kind: "text", text: "د.إ" });
  assert.deepEqual(parseMark("text:"), { kind: "none" });
  assert.deepEqual(parseMark("/rupee.svg"), { kind: "image", src: "/rupee.svg" });
  assert.deepEqual(parseMark("$"), { kind: "text", text: "$" });
  assert.equal(markTextLength("text:AED"), 3);
  assert.equal(markTextLength("/dirham.svg"), 0);
});

test("decimals printed on invoices", () => {
  assert.equal(invoiceDecimals(null, 2), 2);
  assert.equal(invoiceDecimals("", 3), 3);
  assert.equal(invoiceDecimals(0, 2), 0);
  assert.equal(invoiceDecimals("3", 2), 3);
  assert.equal(invoiceDecimals(9, 2), 2, "out of range falls back to the books");
  assert.equal(invoiceDecimals(undefined, undefined), 2);
  assert.equal(formatInvoiceAmount(1234.5, "AED", 2), "1,234.50");
  assert.equal(formatInvoiceAmount(1234.5, "AED", 3), "1,234.500");
  assert.equal(formatInvoiceAmount(1234.5, "AED", 0), "1,235");
  assert.equal(formatInvoiceAmount(1234567.5, "INR", 2), "12,34,567.50");
});

test("the window's currency follows the company's choice", () => {
  const before = activeCurrency();
  try {
    setCompanyCurrency("usd");
    assert.equal(activeCurrency(), "USD");
    assert.match(formatAmount(10), /10\.00/);
    setCompanyCurrency("");
    assert.equal(activeCurrency(), before);
  } finally {
    setCompanyCurrency("");
  }
});

test("amount in words for the new currencies", () => {
  assert.match(spellNumber(12.5, "USD"), /Dollars/);
  assert.match(spellNumber(12.5, "USD"), /Cents/);
  assert.match(spellNumber(7, "SAR"), /Riyals/);
});

test("checking and writing a company's currency choice", async () => {
  assert.deepEqual(checkCurrencyChoice({}), { ok: true, currency: "", symbol: "", decimals: null });
  assert.deepEqual(checkCurrencyChoice({ currency: "usd", currencySymbol: "text:$", invoiceDecimals: "3" }), { ok: true, currency: "USD", symbol: "text:$", decimals: 3 });
  assert.equal(checkCurrencyChoice({ currency: "XXX" }).ok, false);
  assert.equal(checkCurrencyChoice({ invoiceDecimals: "4" }).ok, false);
  assert.equal(checkCurrencyChoice({ invoiceDecimals: "1.5" }).ok, false);
  assert.equal(checkCurrencyChoice({ currencySymbol: "banana" }).ok, false);
  const calls: Array<{ text: string; params: unknown[] }> = [];
  const sql = { async query(text: string, params: unknown[] = []) { calls.push({ text, params }); return []; } } as unknown as Sql;
  await writeCurrencyChoice(sql, {});
  assert.equal(calls.length, 0, "nothing chosen = nothing written");
  await writeCurrencyChoice(sql, { currency: "OMR", currencySymbol: "text:RO", invoiceDecimals: 3 });
  const update = calls.find((c) => c.text.startsWith("update settings set"));
  assert.ok(update);
  assert.match(update.text, /currency = \$1, currency_symbol = \$2, invoice_decimals = \$3/);
  assert.deepEqual(update.params, ["OMR", "text:RO", 3]);
  await assert.rejects(writeCurrencyChoice(sql, { invoiceDecimals: 7 }), /0, 1, 2 or 3/);
});

test("wiring: Settings, Companies, saveSettings, print layouts", () => {
  assert.match(read("src/routes/_authed/settings.tsx"), /<CurrencyFields/);
  assert.match(read("src/routes/_authed/companies.tsx"), /<CurrencyFields/);
  assert.match(read("src/lib/companies.ts"), /checkCurrencyChoice/);
  assert.match(read("src/lib/companies.ts"), /writeCurrencyChoice\(sql, [^;]*profile\)/);
  const masters = read("src/lib/server/masters.ts");
  assert.match(masters, /invoice_decimals = \$/);
  assert.match(masters, /not in the program's currency list/);
  const design = read("src/routes/_authed/invoice-design.tsx");
  assert.doesNotMatch(design, /currency_symbol: currencyMark/);
  assert.doesNotMatch(design, /ImageUpload label="Dirham/);
  const sheet = read("src/components/print-sheet.tsx");
  assert.match(sheet, /<CurrencyMark mark=\{shown\}/);
  assert.match(sheet, /minimumFractionDigits: printDecimals/);
  assert.match(read("src/components/print/gst/gst-parts.tsx"), /<CurrencyMark/);
  assert.match(read("src/lib/gst-sheet-model.ts"), /invoiceDecimals\(settings\.invoice_decimals/);
  assert.match(read("src/lib/invoice-theme.ts"), /currency_symbol: settings\.currency_symbol,/);
  assert.match(read("src/lib/books-repair.ts"), /invoice_decimals integer/);
  assert.match(read("migrations/0071_invoice_decimals.sql"), /add column if not exists invoice_decimals integer;/);
});
