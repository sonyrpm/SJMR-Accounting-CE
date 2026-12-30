// Fix 941: list searches: phone numbers, dates and amounts as people type them, and the line that says where a word was found.
import assert from "node:assert/strict";
import test from "node:test";
import { amountTerm, dateTerm, fieldsText, foundFields, foundNote, listSearchSql, partyFields, phoneTerm } from "./list-search.ts";
import { rowMatchesQuery } from "./list-columns.ts";

const row = { name: "Falaj Works", customer_code: "C001", phone1: "+971 50 123 4567", city: "Dubai", address: "Shed 14, Harbour Road", trn: "100222333400003", party_details: '{"contact_person":"Rashid"}', notes: "slow payer" };

test("typed dates, amounts and phone numbers", () => {
  assert.equal(dateTerm("5/1/2026"), "2026-01-05");
  assert.equal(dateTerm("28-12-2026"), "2026-12-28");
  assert.equal(dateTerm("45/12/2026"), "");
  assert.equal(amountTerm("1,050.50"), 1050.5);
  assert.ok(Number.isNaN(amountTerm("INV-1")) && Number.isNaN(amountTerm("1,2")));
  assert.equal(phoneTerm("(050) 123-4567"), "501234567");
  assert.equal(phoneTerm("28-12-2026"), "");
  assert.equal(phoneTerm("12345"), "");
});

test("customers are found by city, address, place, contact, notes and a phone number written another way", () => {
  const text = fieldsText(partyFields(row, "Fujairah", true));
  for (const q of ["dubai", "harbour 14", "fujairah", "rashid", "slow", "0501234567", "050 123 4567", "+971501234567", "c001 dubai"]) assert.ok(rowMatchesQuery(text, q), q);
  for (const q of ["sharjah", "dubai sharjah", "0501234568", "contact_person"]) assert.ok(!rowMatchesQuery(text, q), q);
  assert.ok(!partyFields(row).some(([label]) => label === "Notes"));
  assert.deepEqual(partyFields({ name: "X", party_details: "not json" }), [["Name", "X"]]);
  assert.deepEqual(partyFields(null), []);
});

test("the list says where a word was found, only when it is not on the screen", () => {
  const found = foundFields("falaj dubai harbour", partyFields(row));
  assert.equal(foundNote("falaj dubai harbour", "INV-1 Falaj Works", found), "City: Dubai · Address: Shed 14, Harbour Road");
  assert.equal(foundNote("falaj", "INV-1 Falaj Works", found), "");
  assert.equal(foundNote("050 123 4567", "Falaj Works", partyFields(row)), "Phone: +971 50 123 4567");
  assert.equal(foundNote("dubai", "", undefined), "");
  const long = foundNote("needle", "", [["Notes", `${"a ".repeat(60)}needle ${"b ".repeat(60)}`]]);
  assert.ok(long.includes("needle") && long.length < 80, long);
});

test("what is typed goes into parameters only, numbered after the ones already used", () => {
  const evil = "x'); drop_table 50%";
  const { clause, params } = listSearchSql(evil, { text: ["i.invoice_no"], party: { kind: "customer", id: "i.customer_id" } }, 3);
  assert.ok(!clause.includes("drop") && clause.includes("$4") && !clause.includes("$3"));
  assert.equal(params.length, 3);
  assert.ok(params.includes("%50\\%%") && params.includes("%drop\\_table%"));
  assert.deepEqual(listSearchSql("  ", { text: ["a"], party: { kind: "supplier", id: "b" } }), { clause: "", params: [] });
});
