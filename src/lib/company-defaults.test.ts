import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { clearPlan, tableKind, unclassifiedTables } from "./data-class.ts";
import { seededAccountRename } from "./account-labels.ts";
import { cohSettingsError, cashAccountChoices } from "./cash-accounts.ts";
import { DEFAULT_SHORTCUTS, mergeShortcuts } from "./shortcuts.ts";

test("every known books table is classified", () => {
  const names = [
    "staff_users", "settings", "accounts", "customers", "suppliers", "items", "employees",
    "jobs", "job_hours", "invoices", "whatsapp_messages", "places_of_supply", "keyboard_shortcuts",
    "developer_errors", "_migrations",
  ];
  assert.deepEqual(unclassifiedTables(names), []);
  assert.equal(tableKind("jobs"), "transaction");
  assert.equal(tableKind("places_of_supply"), "master");
  assert.equal(tableKind("whatsapp_settings"), "master");
  assert.equal(tableKind("developer_errors"), "application");
});

test("an unknown table aborts the clear plan", () => {
  const plan = clearPlan(["customers", "invoices", "future_module_rows"]);
  assert.deepEqual(plan.unknown, ["future_module_rows"]);
  assert.equal(plan.deleteOrder.includes("invoices"), true);
});

test("print shortcut does not steal a saved Ctrl+P", () => {
  assert.equal(DEFAULT_SHORTCUTS.printDocument, "ctrl+p");
  assert.equal(DEFAULT_SHORTCUTS.deleteDocument, "ctrl+d");
  assert.equal(mergeShortcuts({ newInvoice: "ctrl+p" }).printDocument, "");
});

test("seeded account labels and COH blanks", () => {
  const renames = [{ code: "1002", next: "Cash Account-1", previous: ["Cash in hand (old)"] }];
  assert.equal(seededAccountRename("1002", " cash in  hand (OLD) ", renames), "Cash Account-1");
  assert.equal(seededAccountRename("1002", "Front desk cash", renames), "");
  assert.equal(seededAccountRename("1002", "Cash Account-1", renames), "");
  assert.equal(seededAccountRename("1004", "Cash in hand (old)", renames), "");
  assert.equal(seededAccountRename("1002", "Cash in hand (old)"), "", "no account of this edition is renamed");
  assert.deepEqual(cashAccountChoices(""), []);
  assert.equal(cohSettingsError({ cash_accounts: "", coh_xlsx_path: "", coh_cash_sheet: "", coh_pdc_sheet: "", pdc_alert_days: "" }), "");
  assert.match(cohSettingsError({ cash_accounts: "A, A", coh_xlsx_path: "C:\\Books\\COH.xlsx", coh_cash_sheet: "Cash", coh_pdc_sheet: "PDC" }), /duplicated/i);
  assert.equal(cohSettingsError({ pdc_alert_days: 0 }), "");
  assert.match(cohSettingsError({ pdc_alert_days: 1.5 }), /whole number/);
});
