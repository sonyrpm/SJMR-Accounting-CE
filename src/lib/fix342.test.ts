import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { HS_SUGGESTIONS, hsSuggestions } from "./hs-codes.ts";

test("Fix 342: HS helper list has valid unique 6-digit codes and finds RO equipment by word", () => {
  const seen = new Set<string>();
  for (const s of HS_SUGGESTIONS) {
    assert.match(s.code, /^\d{6}$/, s.code);
    assert.ok(!seen.has(s.code), `duplicate ${s.code}`);
    seen.add(s.code);
    assert.ok(s.name && s.hint);
  }
  assert.equal(hsSuggestions("reverse osmosis")[0].code, "842121");
  assert.equal(hsSuggestions("membrane")[0].code, "842199");
  assert.ok(hsSuggestions("booster pump").some((s) => s.code === "841370"));
  assert.ok(hsSuggestions("tds").some((s) => s.code === "902780"));
  assert.deepEqual(hsSuggestions("zzzz-nothing"), []);
});

test("Fix 342: the Inventory form shows the helper for goods (UAE HS code and India HSN) and a click fills the field", () => {
  const src = readFileSync("src/routes/_authed/inventory.tsx", "utf8");
  assert.equal((src.match(/<HsCodeHelper onPick=\{\(code\) => setForm\(\{ \.\.\.form, hsn_code: code \}\)\} \/>/g) || []).length, 2);
  const part = readFileSync("src/components/hs-code-helper.tsx", "utf8");
  assert.match(part, /onPick\(s\.code\)/);
});
