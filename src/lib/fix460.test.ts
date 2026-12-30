import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  SERVICE_CODE_SUGGESTIONS, guessServiceCategory, guessServiceCode, guessServiceUnit, lineTicket, parseItemForLine, serviceCodeSuggestions, serviceCreatePath,
} from "./service-item.ts";

test("Fix 460: service code guess for RO maintenance and others", () => {
  assert.equal(guessServiceCode("Ro Machine Maintenance"), "998717");
  assert.equal(guessServiceCode("RO plant service"), "998717");
  assert.equal(guessServiceCode("Household RO repair"), "998715");
  assert.equal(guessServiceCode("RO plant installation"), "998732");
  assert.equal(guessServiceCode("General maintenance"), "998719");
  assert.equal(guessServiceCode("Membrane 4040"), "");
  const seen = new Set<string>();
  for (const s of SERVICE_CODE_SUGGESTIONS) { assert.match(s.code, /^9987\d{2}$/); assert.ok(!seen.has(s.code)); seen.add(s.code); }
  assert.equal(serviceCodeSuggestions("ro maintenance")[0].code, "998717");
});

test("Fix 460: category, unit and window message rules", () => {
  const cats = [{ id: "a", name: "Spare Parts" }, { id: "b", name: "RO Services", isActive: false }, { id: "c", name: "Maintenance Work" }];
  assert.equal(guessServiceCategory(cats), "c");
  assert.equal(guessServiceCategory([{ id: "a", name: "Spare Parts" }]), "");
  assert.equal(guessServiceUnit([{ code: "PCS", name: "Pieces" }, { code: "NOS", name: "Numbers" }]), "NOS");
  assert.equal(guessServiceUnit([{ code: "PCS", name: "Pieces" }]), "PCS");
  assert.equal(guessServiceUnit([]), "NOS");
  assert.equal(lineTicket("fab12", "line<1>"), "fab12:line1");
  assert.deepEqual(parseItemForLine('{"ticket":"f:1","itemId":"x","at":5}'), { ticket: "f:1", itemId: "x", at: 5 });
  assert.equal(parseItemForLine("{bad"), null);
  assert.equal(parseItemForLine({ ticket: "", itemId: "x" }), null);
  const p = new URL(serviceCreatePath("Ro Machine Maintenance", "f:1"), "http://x");
  assert.equal(p.pathname, "/inventory");
  assert.equal(p.searchParams.get("kind"), "service");
  assert.equal(p.searchParams.get("back"), "f:1");
  assert.equal(p.searchParams.get("name"), "Ro Machine Maintenance");
});

test("Fix 460: wiring in the invoice, the search box and the item screen", () => {
  const inv = readFileSync("src/components/invoice-form.tsx", "utf8");
  assert.equal((inv.match(/label: "Add as service item"/g) || []).length, 2);
  assert.match(inv, /listenItemForLine\(/);
  assert.match(inv, /pickRef\.current = pickSalesItem;/);
  const sel = readFileSync("src/components/search-select.tsx", "utf8");
  assert.match(sel, /extraCreate\.onCreate\(name\)/);
  const page = readFileSync("src/routes/_authed/inventory.tsx", "utf8");
  assert.match(page, /item_kind: "SERVICE", is_service: true, unit: "NOS", hsn_code: guessServiceCode/);
  assert.match(page, /guessServiceCategory\(categories\.data\)/);
  assert.match(page, /sendItemForLine\(requested\.back/);
  assert.match(page, /Go to the \{serviceBackLabel\(requested\.for\)\}/);
});
