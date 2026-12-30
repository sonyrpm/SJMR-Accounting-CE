import assert from "node:assert/strict";
import test from "node:test";
import { buildIrnJson, type IrnInput } from "./packs/in/irn.ts";
import { irpSchemaProblems } from "./packs/in/irn-schema.ts";
import { buildEwayFile, ewayFileProblems, ewayFileSchemaProblems } from "./packs/in/eway-file.ts";

const SELLER = { gstin: "27AAPFU0939F1ZV", name: "G India Trading Private Limited", address: "12 Link Road", city: "Mumbai", pin: "400001", stateCode: "27" };
const BUYER = { gstin: "29AAACH7409R1ZX", name: "Bengaluru Buyer", address: "5 MG Road", city: "Bengaluru", pin: "560001", stateCode: "29", placeOfSupply: "29" };
const item = (o: Partial<IrnInput["items"][number]> = {}): IrnInput["items"][number] => ({
  description: "Basmati rice", isService: false, hsn: "100630", qty: 2, unit: "KG", unitPrice: 100, gross: 200, discount: 0, taxable: 200, ratePct: 18, igst: 36, cgst: 0, sgst: 0, ...o,
});
const input = (o: Partial<IrnInput> = {}): IrnInput => ({ docType: "INV", number: "2026/0002", date: "2026-10-11", reverseCharge: false, seller: SELLER, buyer: BUYER, items: [item()], roundOff: 0, ...o });
const intra = { buyer: { ...BUYER, gstin: "27AAACH7409R1Z1", stateCode: "27", placeOfSupply: "27" }, items: [item({ igst: 0, cgst: 18, sgst: 18 }), item({ description: "Pens", hsn: "9608", qty: 10, unitPrice: 12, gross: 120, taxable: 108, discount: 12, ratePct: 5, igst: 0, cgst: 2.7, sgst: 2.7 })] };

test("Fix 366: every file the builder makes passes the independent portal-rule check", () => {
  for (const i of [input(), input(intra), input({ ...intra, roundOff: -0.4 }), input({ docType: "CRN", number: "CN-7", preceding: { number: "2026/0001", date: "2026-10-01" } })]) {
    const f = buildIrnJson(i);
    assert.deepEqual(irpSchemaProblems(f), []);
  }
});

test("Fix 366: the portal-rule check refuses what the portal refuses", () => {
  const f = JSON.parse(JSON.stringify(buildIrnJson(input()))) as Record<string, any>;
  f.ItemList[0].PrdDesc = "ab";
  f.SellerDtls.Loc = "Mu";
  f.ItemList[0].IgstAmt = 10;
  f.ValDtls.TotInvVal = 999;
  f.Extra = 1;
  const text = irpSchemaProblems(f).join("\n");
  assert.match(text, /description must be 3 to 300/);
  assert.match(text, /city \/ location must be 3 to 50/);
  assert.match(text, /tax amounts do not match/);
  assert.match(text, /invoice value does not equal/);
  assert.match(text, /Unknown field "Extra"/);
});

test("Fix 366: a too-short description or city is explained before any file is made", () => {
  assert.throws(() => buildIrnJson(input({ items: [item({ description: "A4" })] })), /at least 3 characters/);
});

const T = { mode: "1", distance: 120, vehicleNo: "mh 12 ab 1234", vehicleType: "R" };

test("Fix 366: the e-way bill file is built from the invoice and passes its own check", () => {
  for (const i of [input(), input(intra)]) {
    const doc = buildIrnJson(i);
    assert.deepEqual(ewayFileProblems(doc, T, Number((doc.ValDtls as any).TotInvVal)), []);
    const file = buildEwayFile(doc, T) as any;
    assert.deepEqual(ewayFileSchemaProblems(file), []);
    const b = file.billLists[0];
    assert.equal(file.version, "1.0.0621");
    assert.equal(b.docDate, "11/10/2026");
    assert.equal(b.vehicleNo, "MH12AB1234");
    assert.equal(b.transMode, 1);
    assert.equal(b.fromStateCode, 27);
    assert.equal(b.itemList[0].hsnCode, Number(i.items[0].hsn));
  }
  const inter = buildEwayFile(buildIrnJson(input()), T) as any;
  assert.deepEqual([inter.billLists[0].itemList[0].igstRate, inter.billLists[0].itemList[0].cgstRate], [18, 0]);
  const same = buildEwayFile(buildIrnJson(input(intra)), T) as any;
  assert.deepEqual([same.billLists[0].itemList[0].cgstRate, same.billLists[0].itemList[0].sgstRate, same.billLists[0].itemList[0].igstRate], [9, 9, 0]);
  assert.equal(same.billLists[0].itemList[1].cgstRate, 2.5);
});

test("Fix 366: e-way bill transport mistakes are refused; part B may stay empty", () => {
  const doc = buildIrnJson(input());
  const total = 236;
  assert.match(ewayFileProblems(doc, { ...T, distance: 5000 }, total).join(" "), /distance/);
  assert.match(ewayFileProblems(doc, { ...T, vehicleNo: "BAD" }, total).join(" "), /vehicle number/);
  assert.match(ewayFileProblems(doc, { ...T, mode: "2" }, total).join(" "), /transport document/);
  assert.match(ewayFileProblems(doc, { ...T, transporterId: "123" }, total).join(" "), /transporter GSTIN/);
  assert.deepEqual(ewayFileProblems(doc, { mode: "1", distance: 0 }, total), []);
  const noVeh = buildEwayFile(doc, { mode: "1", distance: 0 }) as any;
  assert.equal(noVeh.billLists[0].vehicleNo, undefined);
  assert.deepEqual(ewayFileSchemaProblems(noVeh), []);
  const broken = JSON.parse(JSON.stringify(noVeh));
  broken.billLists[0].toPincode = 12;
  broken.billLists[0].totInvValue = 1;
  assert.match(ewayFileSchemaProblems(broken).join(" "), /toPincode/);
});
