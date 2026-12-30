import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { serviceBackLabel, serviceCreatePath } from "./service-item.ts";

test("Fix 462: purchase bill / order path and the Go to ... words", () => {
  const bill = new URL(serviceCreatePath("RO plant service", "p1:l2", "bill"), "http://x");
  assert.equal(bill.searchParams.get("for"), "bill");
  assert.equal(bill.searchParams.get("kind"), "service");
  assert.equal(new URL(serviceCreatePath("x", "f:1"), "http://x").searchParams.get("for"), null);
  assert.equal(serviceBackLabel("bill"), "purchase bill");
  assert.equal(serviceBackLabel("order"), "purchase order");
  assert.equal(serviceBackLabel(undefined), "invoice");
});

test("Fix 462: every item box of the purchase form offers Add as service item and fills the line", () => {
  const src = readFileSync("src/components/purchase-form.tsx", "utf8");
  assert.equal((src.match(/extraCreate=\{\{ label: "Add as service item", onCreate: name => openServiceItem\(it\.id, name\) \}\}/g) || []).length, 3);
  assert.match(src, /kind === "bill" \? "bill" : "order"/);
  assert.match(src, /listenItemForLine\(/);
  assert.match(src, /pickRef\.current = pickPurchaseItem as never;/);
  const page = readFileSync("src/routes/_authed/inventory.tsx", "utf8");
  assert.match(page, /for: s\.for === "bill" \|\| s\.for === "order" \? s\.for : undefined/);
});
