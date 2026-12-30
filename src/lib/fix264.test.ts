import test from "node:test";
import assert from "node:assert/strict";
import { unitCodeFor } from "./tax/packs/ae/einvoice-data.ts";
import { PINT_UNIT_CODES } from "./tax/packs/ae/pint-ae-units.ts";
import { buildPintAe, pintProblems, type PintDoc } from "./tax/packs/ae/pint-ae.ts";

const words = ["nos", "kg", "g", "ton", "l", "ml", "gal", "m", "cm", "mm", "km", "ft", "in", "yd", "sqm", "sqft", "cbm", "box", "ctn", "case", "pack", "set", "pair", "doz", "bag", "roll", "bundle", "pallet", "drum", "bottle", "can", "tin", "ca", "hr", "day", "week", "month", "year", "ls", "bx", "ct", "cs", "pk", "bg", "ro", "be", "pf", "dr", "bo"];

test("every unit the program can name is on the official PINT AE list", () => {
  assert.ok(PINT_UNIT_CODES.size > 2000 && PINT_UNIT_CODES.has("C62") && PINT_UNIT_CODES.has("KGM"));
  for (const w of words) {
    const u = unitCodeFor(w);
    assert.ok(PINT_UNIT_CODES.has(u.code), `${w} -> ${u.code} is not on the official list`);
  }
});

test("packaging units use the X codes the official list spells (the invoice that failed had CA)", () => {
  assert.equal(unitCodeFor("CAN").code, "XCA");
  assert.equal(unitCodeFor("box").code, "XBX");
  assert.equal(unitCodeFor("ctn").code, "XCT");
  assert.ok(!PINT_UNIT_CODES.has("CA") && !PINT_UNIT_CODES.has("BX"));
});

test("the builder refuses a unit code that is not on the list instead of writing a file the rules reject", () => {
  const party = { name: "A", trn: "100234567890003", address: "Ajman", city: "Ajman", emirate: "AJM", legalId: "1", legalIdType: "TL", legalIdIssuer: "Ajman" };
  const buyer = { name: "B", trn: "134567890123003", address: "x", city: "Ajman", emirate: "AJM" };
  const doc: PintDoc = {
    kind: "invoice", no: "1", issueDate: "2026-11-09", issueTime: "10:00:00", dueDate: "2026-11-09", currency: "AED", paymentMeansCode: "30", payeeIban: "AE070331234567890123456",
    seller: party, buyer, roundOff: 0, storedTotal: 105,
    lines: [{ name: "Thing", description: "Thing", quantity: 1, unitCode: "CA", gross: 100, discount: 0, vat: 5, ratePct: 5, category: "S", isService: false, hsCode: "84212120" }],
  };
  assert.ok(pintProblems(doc).some((p) => /unit code "CA"/.test(p)));
  assert.equal(buildPintAe(doc).xml, "");
  doc.lines[0].unitCode = "XCA";
  assert.deepEqual(pintProblems(doc), []);
  assert.match(buildPintAe(doc).xml, /unitCode="XCA"/);
});
