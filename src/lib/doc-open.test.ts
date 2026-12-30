import assert from "node:assert/strict";
import test from "node:test";
import { decideDocumentOpen, searchHasChild, stripChildQuery, withChildQuery } from "./doc-open.ts";

test("document open waits until company window settings are ready", () => {
  const decision = decideDocumentOpen({ ready: false, separate: false, inChild: false, path: "/invoices/new" });
  assert.equal(decision.action, "wait");
  assert.equal(decision.href, "/invoices/new");
});

test("checked setting opens a child window and unchecked navigates here", () => {
  const opened = decideDocumentOpen({ ready: true, separate: true, inChild: false, path: "/invoices/new" });
  assert.equal(opened.action, "window");
  assert.equal(opened.href, "/invoices/new?child=1");
  const same = decideDocumentOpen({ ready: true, separate: false, inChild: false, path: "/receipts/new?child=1" });
  assert.equal(same.action, "navigate");
  assert.equal(same.href, "/receipts/new");
});

test("an open child keeps its layout when the setting is later turned off", () => {
  const stay = decideDocumentOpen({ ready: true, separate: false, inChild: true, path: "/settings?section=tax" });
  assert.equal(stay.action, "navigate");
  assert.equal(stay.href, "/settings?section=tax&child=1");
  const again = decideDocumentOpen({ ready: true, separate: true, inChild: true, path: "/settings?section=tax&child=1" });
  assert.equal(again.action, "window");
  assert.equal(again.href, "/settings?section=tax&child=1");
});

test("child query helpers do not stack flags", () => {
  assert.equal(stripChildQuery("/invoices/new?child=1&x=1"), "/invoices/new?x=1");
  assert.equal(withChildQuery("/invoices/new?child=1"), "/invoices/new?child=1");
  assert.equal(searchHasChild("?child=1"), true);
  assert.equal(searchHasChild("?child=%221%22"), true);
  assert.equal(searchHasChild('?view=history&child="1"'), true);
  assert.equal(searchHasChild("?child=0"), false);
  assert.equal(searchHasChild("?view=history"), false);
  assert.equal(stripChildQuery("/invoices/new?child=%221%22"), "/invoices/new");
});
