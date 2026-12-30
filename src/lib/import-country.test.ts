import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PACK_META, setActiveRegime, type PackMeta } from "./tax/meta.ts";
import { assertUaeBooks, uaeBooksProblem } from "./tax/uae-only.ts";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const XT: PackMeta = { id: "XT", version: "1", name: "Test tax", country: "XT", countryName: "Test Country", currency: "XTC", currencyDecimals: 3, accounts: { output: "7777", input: "7778" }, standardRatePct: 15, taxIdLabel: "TRN", partyState: false, itemTaxCodeLabel: "", preview: false, documents: true, };

test("UAE-only features accept a UAE company and refuse any other tax regime, naming the country", () => {
  setActiveRegime("");
  assert.equal(uaeBooksProblem("Tally export"), "");
  assert.doesNotThrow(() => assertUaeBooks("Tally export"));
  PACK_META.XT = XT;
  try {
    setActiveRegime("XT");
    assert.equal(uaeBooksProblem("vyb migration"), "vyb migration is built for UAE VAT books. This company uses Test Country tax rules. Nothing was done.");
    assert.throws(() => assertUaeBooks("Tally import"), /Tally import is built for UAE VAT books/);
  } finally {
    delete PACK_META.XT;
    setActiveRegime("");
  }
  setActiveRegime("ZZ");
  try {
    assert.match(uaeBooksProblem("The VAT 201 report"), /This company uses ZZ tax rules/);
  } finally {
    setActiveRegime("");
  }
});

test("VAT 201 checks the company's regime first", () => {
  assert.match(read("src/lib/server/vat201.ts"), /assertUaeBooks\("The VAT 201 report"\);/);
});
