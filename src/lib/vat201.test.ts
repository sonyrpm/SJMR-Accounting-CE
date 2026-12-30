import assert from "node:assert/strict";
import test from "node:test";
import { buildVat201, vat201CellText, type Vat201Doc } from "./vat201.ts";

const sale = (placeName: string, placeCode: string, taxable: number, vat: number, id = "s1"): Vat201Doc => ({
  id,
  docNo: "INV-" + id,
  date: "2026-09-15",
  party: "Customer",
  kind: "invoice",
  vatKind: "STANDARD",
  taxable,
  vat,
  placeName,
  placeCode,
});

test("Ajman standard sale and standard purchase match the sample net", () => {
  const report = buildVat201([
    sale("Ajman", "AJM", 5900.49, 295.02, "sale"),
    {
      id: "buy",
      docNo: "BILL-1",
      date: "2026-09-16",
      party: "Supplier",
      kind: "purchase",
      vatKind: "STANDARD",
      taxable: 2054.8,
      vat: 102.74,
    },
  ]);
  const ajman = report.boxes.find((row) => row.box === "1d");
  const expense = report.boxes.find((row) => row.box === "9");
  assert.equal(ajman && ajman.amount.kind === "amount" && ajman.amount.value, 5900.49);
  assert.equal(ajman && ajman.vat.kind === "amount" && ajman.vat.value, 295.02);
  assert.equal(expense && expense.amount.kind === "amount" && expense.amount.value, 2054.8);
  assert.equal(expense && expense.vat.kind === "amount" && expense.vat.value, 102.74);
  assert.equal(report.a5, 295.02);
  assert.equal(report.a6, 102.74);
  assert.equal(report.a7, 192.28);
  assert.equal(report.review.length, 0);
});

test("a missing place stays out of the emirate boxes", () => {
  const report = buildVat201([sale("", "", 100, 5, "bare"), sale("Dubai", "DXB", 200, 10, "dxb")]);
  const dubai = report.boxes.find((row) => row.box === "1b");
  const abu = report.boxes.find((row) => row.box === "1a");
  assert.equal(dubai && dubai.amount.kind === "amount" && dubai.amount.value, 200);
  assert.equal(abu && abu.amount.kind === "amount" && abu.amount.value, 0);
  assert.equal(report.review.length, 1);
  assert.equal(report.review[0].id, "bare");
  assert.equal(report.a1, 10);
});

test("a reverse-charge purchase is in box 3 and box 10", () => {
  const report = buildVat201([
    sale("Ajman", "AJM", 1000, 50, "sale"),
    {
      id: "rc",
      docNo: "BILL-RC",
      date: "2026-09-16",
      party: "Supplier",
      kind: "purchase",
      vatKind: "REVERSE",
      taxable: 2000,
      vat: 100,
    },
  ]);
  const box3 = report.boxes.find((row) => row.box === "3");
  const box10 = report.boxes.find((row) => row.box === "10");
  assert.equal(box3 && box3.vat.kind === "amount" && box3.vat.value, 100);
  assert.equal(box3 && box3.amount.kind === "amount" && box3.amount.value, 2000);
  assert.equal(box10 && box10.vat.kind === "amount" && box10.vat.value, 100);
  assert.equal(report.a1, 150);
  assert.equal(report.a3, 100);
  assert.equal(report.a7, 50);
});

test("unsupported boxes are not shown as zero", () => {
  const report = buildVat201([]);
  for (const box of ["2", "6", "7"]) {
    const row = report.boxes.find((item) => item.box === box);
    assert.ok(row);
    assert.equal(vat201CellText(row.amount), "Not available / requires review");
    assert.notEqual(vat201CellText(row.amount), "0.00");
  }
  assert.equal(report.status, "Draft / Review Required");
});
