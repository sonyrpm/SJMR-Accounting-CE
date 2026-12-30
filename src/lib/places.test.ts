import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildVat201 } from "./vat201.ts";
import { UAE_PLACES, placeDeleteMessage, resolveInvoicePlaceSave, invoicePlaceFromCustomer, validatePlace, INVOICE_PLACE_REQUIRED } from "./places.ts";

test("UAE places seed once and validate", () => {
  assert.equal(UAE_PLACES.length, 7);
  assert.deepEqual(UAE_PLACES.map((p) => p.code), ["AUH", "DXB", "SHJ", "AJM", "UAQ", "RAK", "FUJ"]);
  const rows = UAE_PLACES.map((p) => ({ id: p.id, name: p.name, code: p.code }));
  const added = validatePlace({ name: "Dubai South", code: "dxb2" }, rows);
  assert.equal(added.ok, true);
  if (added.ok) assert.equal(added.value.code, "DXB2");
  const dup = validatePlace({ name: "dubai", code: "NEW" }, rows);
  assert.equal(dup.ok, false);
  const blank = validatePlace({ name: "  ", code: "" }, rows);
  assert.equal(blank.ok, false);
  assert.match(placeDeleteMessage(2), /used on 2 documents/);
});

test("new invoice stores the company default with both switches off, unless the user picks another emirate", () => {
  const withDefault = resolveInvoicePlaceSave({
    isNew: true,
    storedId: "",
    requestedId: "",
    sent: true,
    defaultId: "place-ajm",
  });
  assert.deepEqual(withDefault, { id: "place-ajm", write: true, blocked: false });
  const omitted = resolveInvoicePlaceSave({
    isNew: true,
    storedId: "",
    requestedId: "",
    sent: false,
    defaultId: "place-ajm",
  });
  assert.deepEqual(omitted, { id: "place-ajm", write: true, blocked: false });
  const picked = resolveInvoicePlaceSave({
    isNew: true,
    storedId: "",
    requestedId: "place-dxb",
    sent: true,
    defaultId: "place-ajm",
  });
  assert.deepEqual(picked, { id: "place-dxb", write: true, blocked: false });
});

test("a customer place fills a new invoice only until the user picks one", () => {
  assert.equal(invoicePlaceFromCustomer({
    existing: false,
    manual: false,
    currentId: "place-ajm",
    customerPlaceId: "place-dxb",
    defaultId: "place-ajm",
  }), "place-dxb");
  assert.equal(invoicePlaceFromCustomer({
    existing: false,
    manual: false,
    currentId: "place-ajm",
    customerPlaceId: "",
    defaultId: "place-ajm",
  }), "place-ajm");
  assert.equal(invoicePlaceFromCustomer({
    existing: false,
    manual: true,
    currentId: "place-shj",
    customerPlaceId: "place-dxb",
    defaultId: "place-ajm",
  }), "place-shj");
  const saved = resolveInvoicePlaceSave({
    isNew: true,
    storedId: "",
    requestedId: "place-dxb",
    sent: true,
    customerPlaceId: "place-dxb",
    defaultId: "place-ajm",
  });
  assert.deepEqual(saved, { id: "place-dxb", write: true, blocked: false });
});

test("resaving an invoice keeps its place when the company default changes", () => {
  const kept = resolveInvoicePlaceSave({
    isNew: false,
    storedId: "place-ajm",
    requestedId: "place-ajm",
    sent: true,
    customerPlaceId: "place-dxb",
    defaultId: "place-dxb",
  });
  assert.deepEqual(kept, { id: "place-ajm", write: false, blocked: false });
  const hidden = resolveInvoicePlaceSave({
    isNew: false,
    storedId: "place-ajm",
    requestedId: "",
    sent: false,
    defaultId: "",
  });
  assert.equal(hidden.blocked, true);
  assert.equal(hidden.write, false);
  assert.equal(hidden.id, "place-ajm");
  const cleared = resolveInvoicePlaceSave({
    isNew: false,
    storedId: "place-ajm",
    requestedId: "",
    sent: true,
    defaultId: "place-dxb",
  });
  assert.deepEqual(cleared, { id: "place-ajm", write: false, blocked: false });
  const chosen = resolveInvoicePlaceSave({
    isNew: false,
    storedId: "place-ajm",
    requestedId: "place-shj",
    sent: true,
    defaultId: "place-dxb",
  });
  assert.deepEqual(chosen, { id: "place-shj", write: true, blocked: false });
  assert.equal(invoicePlaceFromCustomer({
    existing: true,
    manual: false,
    currentId: "place-ajm",
    customerPlaceId: "place-dxb",
    defaultId: "place-shj",
  }), "place-ajm");
});

test("an older invoice with no place is not rewritten on save", () => {
  const opened = resolveInvoicePlaceSave({
    isNew: false,
    storedId: "",
    requestedId: "",
    sent: false,
    defaultId: "place-ajm",
  });
  assert.deepEqual(opened, { id: "", write: false, blocked: false });
  const edited = resolveInvoicePlaceSave({
    isNew: false,
    storedId: "",
    requestedId: "",
    sent: true,
    defaultId: "place-ajm",
  });
  assert.deepEqual(edited, { id: "", write: false, blocked: false });
});

test("no company default blocks a sales invoice before it can be posted", () => {
  const blocked = resolveInvoicePlaceSave({
    isNew: true,
    storedId: "",
    requestedId: "place-dxb",
    sent: true,
    customerPlaceId: "place-dxb",
    defaultId: "",
  });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.write, false);
  assert.equal(INVOICE_PLACE_REQUIRED, "Set a default Place of Supply before saving this invoice");
  const sales = readFileSync(new URL("./server/sales.ts", import.meta.url), "utf8");
  const gate = sales.indexOf("if (!(await activeDefaultPlaceId(sql)) && !(await isGeneralBooks(sql))) throw new Error(INVOICE_PLACE_REQUIRED);");
  const post = sales.indexOf("return withDocSave(");
  assert.ok(gate > 0 && post > gate, "the default check must run before the invoice transaction");
  const form = readFileSync(new URL("../components/invoice-form.tsx", import.meta.url), "utf8");
  const guard = form.indexOf("setPlaceNeed(true)");
  const send = form.indexOf("await saveInvoice(");
  assert.ok(guard > 0 && send > guard);
  assert.match(form, /Open Place of Supply Settings/);
  const call = form.indexOf('openAppPath("/settings?section=tax", "sjmr_place_settings", "Place of Supply", { preserve: true })');
  const stash = form.lastIndexOf("stashSalesDraft(", call);
  assert.ok(call > 0 && stash >= 0 && stash < call);
  assert.match(form, /openAppPath\("\/settings\?section=tax", "sjmr_place_settings", "Place of Supply", \{ preserve: true \}\)/);
});

test("None is a settings choice and not an emirate or VAT box", () => {
  const panel = readFileSync(new URL("../components/places-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /<option value="">None<\/option>/);
  const report = buildVat201([]);
  assert.equal(report.boxes.some((row) => /none/i.test(row.label)), false);
});

test("customer place is optional and does not touch the balance", () => {
  const masters = readFileSync(new URL("./server/masters.ts", import.meta.url), "utf8");
  const start = masters.indexOf("export const saveCustomer");
  const end = masters.indexOf("export const deleteCustomer");
  const block = masters.slice(start, end);
  assert.match(block, /place_of_supply_id/);
  assert.doesNotMatch(block, /balance/);
  const screen = readFileSync(new URL("../routes/_authed/customers.tsx", import.meta.url), "utf8");
  assert.match(screen, /Place of Supply/);
  assert.match(screen, /does not change the customer balance/);
});

test("a saved emirate stays on the VAT 201 box after the company default changes", () => {
  const kept = resolveInvoicePlaceSave({
    isNew: false,
    storedId: "place-ajm",
    requestedId: "place-ajm",
    sent: true,
    defaultId: "place-dxb",
  });
  assert.equal(kept.write, false);
  assert.equal(kept.id, "place-ajm");
  const report = buildVat201([{
    id: "inv-ajm",
    docNo: "2026/0004",
    date: "2026-09-15",
    party: "Customer",
    kind: "invoice",
    vatKind: "STANDARD",
    taxable: 100,
    vat: 5,
    placeName: "Ajman",
    placeCode: "AJM",
  }]);
  const ajman = report.boxes.find((row) => row.box === "1d");
  const dubai = report.boxes.find((row) => row.box === "1b");
  assert.equal(ajman && ajman.amount.kind === "amount" && ajman.amount.value, 100);
  assert.equal(ajman && ajman.vat.kind === "amount" && ajman.vat.value, 5);
  assert.equal(dubai && dubai.amount.kind === "amount" && dubai.amount.value, 0);
  assert.equal(report.a1, 5);
});

test("the invoice screen does not tie the stored place to print or DO/NO", () => {
  const src = readFileSync(new URL("../components/invoice-form.tsx", import.meta.url), "utf8");
  const saveStart = src.indexOf('if (kind === "invoice") {');
  const quoteStart = src.indexOf('} else if (kind === "quotation")');
  const block = src.slice(saveStart, quoteStart);
  assert.match(block, /placeOfSupplyId: form\.placeOfSupplyId/);
  assert.doesNotMatch(block, /showPlaceOfSupply|showDoNo|showPlace \?/);
  assert.match(src, /const showInvoicePlace = Boolean\(settings\?\.place_of_supply\)/);
  assert.match(src, /kind === "invoice" && \(showInvoicePlace \|\| showSupply\)/);
  assert.match(src, /const fPlaceInv = showInvoicePlace \? \(\s*<Field label="Place of Supply">/);
  assert.match(src, /if \(kind !== "invoice" \|\| initial\?\.id \|\| placeDefaulted\.current/);
});
