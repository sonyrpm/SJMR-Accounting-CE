import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { isHistoryFormLocation } from "./ui-prefs.ts";

function loadSafeAppPath() {
  const src = fs.readFileSync(new URL("../../desktop/electron-main.cjs", import.meta.url), "utf8");
  const start = src.indexOf("function safeAppPath");
  const end = src.indexOf("function safeWindowKey");
  assert.ok(start > 0 && end > start);
  const sandbox: { safeAppPath?: (raw: string) => string } = {};
  vm.runInNewContext(`${src.slice(start, end)}\nthis.safeAppPath = safeAppPath;`, sandbox);
  const fn = sandbox.safeAppPath;
  assert.equal(typeof fn, "function");
  return fn as (raw: string) => string;
}

test("history list paths are allowed and unsafe paths stay rejected", () => {
  const safeAppPath = loadSafeAppPath();
  const history = "/invoices?customerId=cust-1&view=history&child=1";
  assert.equal(safeAppPath(history), history);
  assert.equal(safeAppPath("/invoices/?customerId=cust-1&view=history"), "/invoices/?customerId=cust-1&view=history");
  assert.equal(safeAppPath("/receipts?customerId=cust-1&view=history"), "/receipts?customerId=cust-1&view=history");
  assert.equal(safeAppPath("/receipts/?view=history"), "/receipts/?view=history");
  assert.equal(safeAppPath("/invoices/abc"), "/invoices/abc");
  assert.equal(safeAppPath("/journals"), "/journals");
  assert.equal(safeAppPath("/vendor-payments/new?purchaseId=p1&child=1"), "/vendor-payments/new?purchaseId=p1&child=1");
  assert.equal(safeAppPath("/vendor-payments?purchaseId=p1&child=1"), "/vendor-payments?purchaseId=p1&child=1");
  assert.equal(safeAppPath("/timesheets?employeeId=e1&child=1"), "/timesheets?employeeId=e1&child=1");
  assert.equal(safeAppPath("/settings"), "/settings");
  assert.equal(safeAppPath("/settings?section=tax"), "/settings?section=tax");
  assert.equal(safeAppPath("/database"), "");
  assert.equal(safeAppPath("/invoices/../settings"), "");
  assert.equal(safeAppPath("//evil"), "");
  assert.equal(safeAppPath("/login"), "");
});

test("history form mode is only the invoice and receipt history views", () => {
  assert.equal(isHistoryFormLocation("/invoices", "?customerId=1&view=history&child=1"), true);
  assert.equal(isHistoryFormLocation("/receipts/", "customerId=1&view=history"), true);
  assert.equal(isHistoryFormLocation("/invoices", "?customerId=1"), false);
  assert.equal(isHistoryFormLocation("/invoices/new", "?view=history"), false);
  assert.equal(isHistoryFormLocation("/customers", "?view=history"), false);
});
