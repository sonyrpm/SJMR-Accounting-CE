// Fix 829: party import rules (column matching, clean names, spelling closeness, the result of each row, the Excel template).
import assert from "node:assert/strict";
import test from "node:test";
import {
  autoMatchColumns,
  checkPartyRows,
  damagedNumber,
  cleanPartyName,
  contactFill,
  countRows,
  importAmount,
  importFields,
  nameSimilarity,
  type CheckContext,
  type ExistingParty,
} from "./party-import.ts";
import { buildPartyTemplate } from "./party-import-template.ts";
import { guessHeaderRow, recordsFrom } from "./party-import-file.ts";
import { checkImportTaxId } from "./tax/party-tax.ts";

const party = (id: string, code: string, name: string, taxId = "", contact: ExistingParty["contact"] = {}): ExistingParty => ({ id, code, name, taxId, contact });

const ctx = (over: Partial<CheckContext> = {}): CheckContext => ({
  side: "customer",
  existing: [
    party("c1", "CA011", "Al Noor Trading LLC", "", { phone: "06 742 1100" }),
    party("c2", "CG004", "Gulf Star Bldg Materials", "100234567800003", { phone: "06 111 2222", phone2: "050 111 2222", email: "a@gs.ae", address: "Ajman", city: "Al Jurf", po_box: "12", contact_person: "Ali", fax: "06 1", whatsapp: "971501112222" }),
    party("c3", "CE002", "Emirates Pearl Foods", "", { phone: "06 555 0000" }),
    party("c4", "CB006", "Bluewave Technical Services", "", { phone2: "050 000 7788" }),
  ],
  otherSide: [party("v1", "VS003", "Sharjah Spark Electricals")],
  places: [{ id: "p-aj", name: "Ajman", code: "AJ" }, { id: "p-dx", name: "Dubai", code: "DU" }],
  withPlace: true,
  placeLabel: "Emirate",
  taxIdLabel: "TRN",
  checkTaxId: (raw) => checkImportTaxId("AE", raw),
  ...over,
});

const MAP = { "Customer Name": "name", Code: "code", Tel: "phone", Mob: "phone2", "E-mail ID": "email", "TRN No": "trn", Location: "place", Contact: "contact_person", "Op Bal": "opening_balance" } as const;

test("Fix 829: headings in the user's own words are matched once each", () => {
  const m = autoMatchColumns(["Customer Name", "Tel", "Mob", "E-mail ID", "TRN No", "Emirate", "FAX no", "Salesman", "Telephone 1"], "customer", { withPlace: true });
  assert.deepEqual(m, { "Customer Name": "name", Tel: "phone", Mob: "phone2", "E-mail ID": "email", "TRN No": "trn", Emirate: "place", "FAX no": "fax", Salesman: "", "Telephone 1": "" });
  const s = autoMatchColumns(["Supplier Name", "Fax", "WhatsApp", "Phone 2", "Mobile"], "supplier", { withPlace: false });
  assert.deepEqual(s, { "Supplier Name": "name", Fax: "", WhatsApp: "", "Phone 2": "phone2", Mobile: "mobile" }, "suppliers have no fax or WhatsApp column; Mobile is the contact mobile");
  assert.ok(importFields("customer", { withPlace: true }).some((f) => f.key === "fax"));
});

test("Fix 829: clean names ignore capitals, dots and legal endings; spelling closeness", () => {
  assert.equal(cleanPartyName("AL NOOR Trading L.L.C."), "al noor trading");
  assert.equal(cleanPartyName("Al Noor Trading Co. LLC"), cleanPartyName("al noor  trading"));
  assert.equal(cleanPartyName("Ajman University Of Science &Technology"), "ajman university of science and technology");
  assert.ok(nameSimilarity("al nour trading", "al noor trading") >= 0.9);
  assert.equal(nameSimilarity("al noor trading", "zahrat al shamal", 0.85), 0);
  assert.equal(importAmount("(1,250.50)"), -1250.5);
  assert.ok(Number.isNaN(importAmount("abc")));
});

test("Fix 829: UAE tax number check for imports: 15 digits, 0 = none, letters kept", () => {
  assert.deepEqual(checkImportTaxId("AE", "100 2345 6780 0003"), { ok: true, taxId: "100234567800003", stateCode: "" });
  assert.equal(checkImportTaxId("AE", "10012345").ok, false);
  assert.deepEqual(checkImportTaxId("AE", "0"), { ok: true, taxId: "", stateCode: "" });
  assert.deepEqual(checkImportTaxId("AE", "GB123456789"), { ok: true, taxId: "GB123456789", stateCode: "" });
  assert.equal(checkImportTaxId("IN", "27AAAAA0000A1Z").ok, false, "India keeps the GSTIN check");
});

test("Fix 829: each row is new, already in the books, fill, confirm, problem or repeated", () => {
  const rows = [
    { "Customer Name": "Fresh Mart Ajman", Tel: "06 700 1234", Location: "ajman", "Op Bal": "4,250" }, // 2 new
    { "Customer Name": "Gulf Star Building Materials", "TRN No": "100234567800003", Tel: "06 999 0000" }, // 3 same TRN, nothing empty -> skip
    { "Customer Name": "EMIRATES PEARL FOODS", Mob: "050 000 0012", "E-mail ID": "orders@epf.example" }, // 4 same clean name -> fill 2
    { "Customer Name": "Al Nour Trading L.L.C", Tel: "06 742 1188" }, // 5 spelling -> confirm
    { "Customer Name": "Blue Wave Tech", Mob: "+971 50 000 7788" }, // 6 same mobile -> confirm
    { "Customer Name": "Some Other Name", Code: "CA011" }, // 7 code used by another name -> confirm
    { "Customer Name": "Ajman Fresh", "TRN No": "10012345" }, // 8 bad TRN -> problem
    { "Customer Name": "Fresh Mart Ajman." }, // 9 repeated row 2
    { "Customer Name": "Sharjah Spark Electricals" }, // 10 new, also a supplier
    { "Customer Name": "" }, // 11 no name
    { "Customer Name": "Nowhere Co", Location: "Mars" }, // 12 unknown emirate
  ];
  const r = checkPartyRows(rows, MAP, ctx());
  const by = (row: number) => r.find((x) => x.row === row)!;
  assert.equal(by(2).status, "new");
  assert.equal(by(2).clean?.placeId, "p-aj");
  assert.equal(by(2).clean?.openingBalance, 4250);
  assert.equal(by(3).status, "skip");
  assert.equal(by(3).match?.by, "tax");
  assert.equal(by(4).status, "fill");
  assert.deepEqual(by(4).fill, ["phone2", "email"], "only the empty contact fields; the saved phone is not touched");
  assert.equal(by(5).status, "confirm");
  assert.equal(by(5).match?.code, "CA011");
  assert.ok((by(5).match?.score || 0) >= 0.85);
  assert.equal(by(6).status, "confirm");
  assert.equal(by(6).match?.by, "contact");
  assert.equal(by(7).status, "confirm");
  assert.equal(by(7).match?.by, "code");
  assert.equal(by(8).status, "problem");
  assert.match(by(8).reason, /15/);
  assert.equal(by(9).status, "repeated");
  assert.match(by(9).reason, /row 2/);
  assert.equal(by(10).status, "new");
  assert.equal(by(10).otherSide?.code, "VS003");
  assert.equal(by(11).status, "problem");
  assert.equal(by(12).status, "problem");
  assert.deepEqual(countRows(r), { new: 2, fill: 1, skip: 1, confirm: 3, problem: 3, repeated: 1 });
});

test("Fix 829: one name twice in the file: repeated when nothing differs, a question when the phone differs", () => {
  const r = checkPartyRows([
    { "Customer Name": "Mr Mohammed", Mob: "050 123 4567" },
    { "Customer Name": "Mr. Mohammed", Mob: "050 765 4321" },
    { "Customer Name": "Mr Mohammed", Mob: "050 1234567" },
    { "Customer Name": "MR MOHAMMED" },
  ], MAP, ctx());
  assert.deepEqual(r.map((x) => x.status), ["new", "confirm", "repeated", "repeated"]);
  assert.equal(r[1].fileRow, 2);
  assert.match(r[1].reason, /row 2/);
});

test("Fix 829: a new number goes into the empty Phone or Phone 2, never over a saved one", () => {
  const p = party("c1", "CA1", "X", "", { phone: "06 555 0000" });
  assert.deepEqual(contactFill(p, { phone: "06 999 9999" }, "customer"), { phone2: "06 999 9999" }, "Phone is taken, so the new number goes to Phone 2");
  assert.deepEqual(contactFill(p, { phone: "06 555 0000", phone2: "050 1112222" }, "customer"), { phone2: "050 1112222" });
  assert.deepEqual(contactFill(party("c2", "CA2", "Y", "", { phone2: "050 1112222" }), { phone2: "055 3334444" }, "customer"), { phone: "055 3334444" });
  assert.deepEqual(contactFill(party("s1", "VA1", "S", "", { phone: "06 1", mobile: "050 1" }), { mobile: "055 3334444" }, "supplier"), { phone2: "055 3334444" }, "a supplier's new contact mobile goes to the empty Phone 2");
  assert.deepEqual(contactFill(party("c3", "CA3", "Z", "", { phone: "06 1", phone2: "050 2" }), { phone: "06 999 9999" }, "customer"), {}, "both full: nothing changes");
  assert.equal(importFields("customer", { withPlace: true }).find((f) => f.key === "mobile"), undefined);
  assert.equal(importFields("customer", { withPlace: true }).find((f) => f.key === "phone2")?.label, "Phone 2");
  assert.equal(importFields("supplier", { withPlace: false }).find((f) => f.key === "mobile")?.label, "Contact mobile");
});

test("Fix 829: same name with a different saved tax number waits for confirmation", () => {
  const c = ctx({ existing: [party("c9", "CA020", "Ali Trading", "100111111100003")] });
  const r = checkPartyRows([{ "Customer Name": "Ali Trading LLC", "TRN No": "100222222200003" }], MAP, c);
  assert.equal(r[0].status, "confirm");
});

test("Fix 829: the template has the list sheet with headings only, Instructions and the place list", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const fields = importFields("customer", { withPlace: true, placeLabel: "Emirate" }).map((f) => ({ key: f.key, label: f.label, required: f.key === "name" }));
  const bytes = await buildPartyTemplate("customer", fields, ["Abu Dhabi", "Ajman", "Dubai"]);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as unknown as ArrayBuffer);
  assert.deepEqual(book.worksheets.map((w) => w.name), ["Customers", "Lists", "Instructions"]);
  const sheet = book.getWorksheet("Customers")!;
  assert.equal(sheet.getCell("A1").value, "Name *");
  assert.equal(sheet.getCell("A2").value, null, "no example row on the list sheet");
  const headings = (sheet.getRow(1).values as unknown[]).slice(1);
  assert.ok(headings.includes("Fax") && headings.includes("Emirate") && headings.includes("Phone 2"));
  const placeCol = headings.indexOf("Emirate") + 1;
  assert.deepEqual(sheet.getCell(2, placeCol).dataValidation?.formulae, ["Lists!$A$2:$A$4"]);
  assert.equal(book.getWorksheet("Lists")!.getCell("A3").value, "Ajman");
});

test("Fix 829: an empty TRN is filled; a different saved TRN asks, and Same keeps the saved one", () => {
  const rows = [
    { Name: "Emirates Pearl Foods", TRN: "100234567811113" },
    { Name: "Gulf Star Bldg Materials", TRN: "100234567822223" },
    { Name: "Gulf Star Bldg Materials", TRN: "100234567800003" },
  ];
  const out = checkPartyRows(rows, { Name: "name", TRN: "trn" }, ctx());
  assert.equal(out[0].status, "fill");
  assert.deepEqual(out[0].fill, ["trn"]);
  assert.equal(out[0].fillValues?.trn, "100234567811113");
  assert.match(out[0].reason, /empty TRN will be filled/);
  assert.equal(out[1].status, "confirm");
  assert.match(out[1].reason, /Same keeps the saved TRN/);
  assert.equal(out[1].fillValues?.trn, undefined, "a saved TRN is never replaced");
  assert.equal(out[2].status, "confirm", "the same name again with another TRN asks against the earlier file row");
  assert.equal(out[2].fileRow, 3);
  assert.deepEqual(contactFill(party("x", "C1", "X", "100234567800003"), {}, "customer", "100234567811113"), {});
});

test("Fix 829: real file row numbers, heading row and blank rows", () => {
  const sheet = [["Customer list"], [], ["Customer Name", "Tel", "", "Tel"], ["Fresh Mart", "06 700 1234"], [], ["Al Noor", "", "", "06 1"]];
  const head = guessHeaderRow(sheet, ["Name", "Customer Name", "Phone", "Tel"]);
  assert.equal(head, 3);
  const t = recordsFrom(sheet, head);
  assert.deepEqual(t.headers, ["Customer Name", "Tel", "Column 3", "Tel (2)"]);
  assert.deepEqual(t.fileRows, [4, 6]);
  const out = checkPartyRows(t.records, { "Customer Name": "name", Tel: "phone" }, { ...ctx(), rowNumbers: t.fileRows });
  assert.deepEqual(out.map((r) => r.row), [4, 6]);
});

test("Fix 831: a TRN, phone or code that Excel cut to E+ form stops the row; a full TRN replaces a saved cut one", () => {
  const rows = [
    { Name: "Sci Trading", TRN: "1.00123E+14" },
    { Name: "Sci Phone", Tel: "5.01235E+08" },
    { Name: "Full Trading", TRN: "100123456700003" },
    { Name: "Broken Saved", TRN: "100123456711113" },
  ];
  const c = ctx({ existing: [party("b1", "CB001", "Broken Saved", "1.00123E+14")] });
  const out = checkPartyRows(rows, { Name: "name", TRN: "trn", Tel: "phone" }, c);
  assert.equal(out[0].status, "problem");
  assert.match(out[0].reason, /TRN 1\.00123E\+14 lost its digits in Excel/);
  assert.equal(out[1].status, "problem");
  assert.match(out[1].reason, /Phone 5\.01235E\+08 lost its digits/);
  assert.equal(out[2].status, "new");
  assert.equal(out[2].clean?.taxId, "100123456700003", "every digit is kept");
  assert.equal(out[3].status, "fill", "a saved TRN in E+ form is not a different TRN");
  assert.equal(out[3].fillValues?.trn, "100123456711113");
});

test("Fix 831: a saved TRN or phone damaged to zeros (100000000000000, 972000000000) is replaced; a real one is kept", () => {
  assert.equal(damagedNumber("trn", "100000000000000"), true);
  assert.equal(damagedNumber("trn", "101000000000000"), true);
  assert.equal(damagedNumber("trn", "1.00123E+14"), true);
  assert.equal(damagedNumber("trn", "100123456700003"), false);
  assert.equal(damagedNumber("trn", "100345678900003"), false);
  assert.equal(damagedNumber("phone", "972000000000"), true);
  assert.equal(damagedNumber("phone", "0501234567"), false);
  assert.equal(damagedNumber("phone", "9000"), false);
  const c = ctx({ existing: [
    party("d1", "CB016", "Blue Dune Technical Services", "100000000000000", { phone: "972000000000" }),
    party("d2", "CP017", "Palm Court Real Estate", "100345678900003"),
  ] });
  const out = checkPartyRows([
    { Name: "Blue Dune Technical Services", TRN: "100512345600003", Tel: "06 744 1234" },
    { Name: "Palm Court Real Estate", TRN: "100512345611113" },
    { Name: "Zero Trading", TRN: "105000000000000" },
  ], { Name: "name", TRN: "trn", Tel: "phone" }, c);
  assert.equal(out[0].status, "fill");
  assert.deepEqual(out[0].fill, ["phone", "trn"]);
  assert.match(out[0].reason, /TRN \(saved 100000000000000 was damaged by Excel\)/);
  assert.equal(out[1].status, "confirm", "a real saved TRN that differs still asks");
  assert.equal(out[2].status, "problem", "a damaged TRN in the file is never saved");
  assert.match(out[2].reason, /last digits are all zeros/);
});
