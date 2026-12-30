import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SETTINGS_CARD, answerDiscard, askDiscard, canSaveUnsaved, discardAsk, hasUnsaved, registerUnsaved, saveAllUnsaved } from "./unsaved.ts";
import { companyTrn } from "./tax/packs/ae/einvoice-data.ts";
import { settingsSavePayload } from "./settings-save.ts";
import { setupSearchResults } from "./settings-view.ts";
import { SETTINGS_SECTIONS } from "./settings-navigation.ts";
import { DOC_SEQUENCES } from "./doc-sequence.ts";

const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("Fix 926: opening another Settings page asks only for a card with its own Save button", async () => {
  let page = true, card = true, saved = "";
  const off = [
    registerUnsaved("settings-page", () => page, async () => { saved += "page "; page = false; return true; }),
    registerUnsaved(`${SETTINGS_CARD}round-off`, () => card, async () => { saved += "card "; card = false; return true; }),
  ];
  const answer = askDiscard("leave", SETTINGS_CARD);
  assert.ok(discardAsk(), "the question is open");
  assert.equal(canSaveUnsaved(), true);
  assert.equal(await saveAllUnsaved(), true, "the changes of the page itself stay on the page and do not hold the answer");
  assert.equal(saved, "card ");
  answerDiscard(true);
  assert.equal(await answer, true);
  assert.equal(await askDiscard("leave", SETTINGS_CARD), true, "no card has changes: no question");
  assert.equal(hasUnsaved(), true, "leaving Settings still asks for the page");
  for (const stop of off) stop();
});

test("Fix 926: the company TRN is empty or 15 digits", () => {
  assert.deepEqual(companyTrn(" TRN: 100 0000 0000 0003 "), { ok: true, trn: "100000000000003" });
  assert.deepEqual(companyTrn(""), { ok: true, trn: "" });
  for (const wrong of ["10000000000000", "100000000000003Z", "abc"]) assert.equal(companyTrn(wrong).ok, false, wrong);
});

test("Fix 926: every number prefix on the page is written by the save", () => {
  const masters = src("server/masters.ts");
  const fields = masters.slice(masters.indexOf("const fields = ["), masters.indexOf("] as const;", masters.indexOf("const fields = [")));
  for (const spec of DOC_SEQUENCES) {
    assert.ok(fields.includes(`"${spec.prefixField}"`), `${spec.prefixField} is on Document Numbering but the save does not write it`);
    assert.deepEqual(settingsSavePayload([spec.prefixField], { [spec.prefixField]: "X/", numbering_mode: "YEARLY" }, { cohAllowed: false }), { [spec.prefixField]: "X/", numbering_mode: "YEARLY" }, "Yearly is checked with it");
  }
});

test("Fix 926: Settings search finds everyday words", () => {
  const first = (q: string) => setupSearchResults(SETTINGS_SECTIONS, q, { desktop: true, noTax: false, admin: true }).map((r) => r.section);
  const expected: Record<string, string> = {
    "menu size": "ui", password: "users", "hi-sec pin": "users", "auto sign out": "users", "safety copy": "backup",
    internet: "network", units: "inventory", "item category": "inventory", "employee prefix": "numbering", "financial year": "currency", "paid stamp": "invoice-layout",
    "stamp size": "invoice-layout", language: "invoice-layout", calculator: "dashboard-settings", currency: "currency",
  };
  for (const [word, section] of Object.entries(expected)) assert.ok(first(word).includes(section as never), `"${word}" must find ${section}, found ${first(word).join(", ") || "nothing"}`);
});

test("Fix 926: in Settings a symbol never changes the company currency; when a company is made it still chooses it", () => {
  const card = src("../components/currency-fields.tsx");
  assert.match(card, /picked\.code && layout !== "company" \? \{ currency: picked\.code \} : \{\}/);
  const page = src("../routes/_authed/settings.tsx");
  assert.match(page, /if \(sure\) set\("currency", code, \{ typing: false \}\)/);
});
