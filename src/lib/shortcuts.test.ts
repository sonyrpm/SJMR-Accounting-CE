import assert from "node:assert/strict";
import test from "node:test";
import {
  BROWSER_RESERVED,
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTIONS,
  findConflict,
  formatCombo,
  mergeShortcuts,
  normalizeCombo,
} from "./shortcuts.ts";

test("sixteen shortcut actions with Tally-style defaults", () => {
  assert.equal(SHORTCUT_ACTIONS.length, 16);
  assert.equal(DEFAULT_SHORTCUTS.newInvoice, "f8");
  assert.equal(DEFAULT_SHORTCUTS.newPurchase, "f9");
  assert.equal(DEFAULT_SHORTCUTS.newReceipt, "f6");
  assert.equal(DEFAULT_SHORTCUTS.newPayment, "f5");
  assert.equal(DEFAULT_SHORTCUTS.save, "ctrl+a");
  assert.equal(DEFAULT_SHORTCUTS.printDocument, "ctrl+p");
  assert.equal(DEFAULT_SHORTCUTS.deleteDocument, "ctrl+d");
});

test("normalizeCombo orders modifiers", () => {
  assert.equal(normalizeCombo("Shift+Ctrl+N"), "ctrl+shift+n");
  assert.equal(normalizeCombo("⌘+Alt+P"), "ctrl+alt+p");
  assert.equal(normalizeCombo("F8"), "f8");
});

test("formatCombo is readable", () => {
  assert.equal(formatCombo("ctrl+alt+b"), "Ctrl+Alt+B");
  assert.equal(formatCombo("f9"), "F9");
});

test("conflict detection and reserved keys", () => {
  const map = mergeShortcuts({ newInvoice: "f8", newPurchase: "f9" });
  assert.equal(findConflict(map, "newQuotation", "f8"), "newInvoice");
  assert.equal(findConflict(map, "newInvoice", "f8"), null);
  assert.ok(BROWSER_RESERVED.has("ctrl+n"));
  assert.ok(BROWSER_RESERVED.has("ctrl+w"));
});

test("new print and delete defaults do not steal a saved key", () => {
  const map = mergeShortcuts({ newInvoice: "ctrl+p", openReports: "ctrl+d" });
  assert.equal(map.newInvoice, "ctrl+p");
  assert.equal(map.openReports, "ctrl+d");
  assert.equal(map.printDocument, "");
  assert.equal(map.deleteDocument, "");
  assert.equal(map.save, "ctrl+a");
});

test("empty saved combo is allowed (cleared shortcut)", () => {
  const map = mergeShortcuts({ newInvoice: "" });
  assert.equal(map.newInvoice, "");
  assert.equal(map.newPurchase, "f9");
});
