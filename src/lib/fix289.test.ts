// Fix 289: the phone cards of the customer and vendor lists: letter groups, balance filters, totals, chips and the wiring.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { creditTotal, groupByKey, matchesPartyFilter, nameInitial, owingTotal, partyChip, partyCounts } from "./phone-list.ts";

test("the letter a name is filed under", () => {
  assert.equal(nameInitial("Desert Rose Supermarket"), "D");
  assert.equal(nameInitial("  falcon tech"), "F");
  assert.equal(nameInitial("7-Eleven"), "#");
  assert.equal(nameInitial("شركة النور"), "ش");
  assert.equal(nameInitial(""), "#");
  assert.equal(nameInitial("Émile"), "E");
});

test("groups follow the order of the list and never merge letters that are apart", () => {
  const rows = [{ n: "Al Noor" }, { n: "Amal" }, { n: "Bayan" }, { n: "Al Zahra" }];
  const groups = groupByKey(rows, (r) => ({ key: nameInitial(r.n), label: nameInitial(r.n) }));
  assert.deepEqual(groups.map((g) => [g.label, g.rows.length]), [["A", 2], ["B", 1], ["A", 1]]);
});

test("balance filters, counts and totals", () => {
  const balances = [1500.5, 0, -200, 0.004, 99.5];
  assert.deepEqual(partyCounts(balances), { all: 5, owing: 2, credit: 1, settled: 2 });
  assert.equal(matchesPartyFilter(0.004, "settled"), true);
  assert.equal(matchesPartyFilter(-200, "credit"), true);
  assert.equal(matchesPartyFilter(-200, "owing"), false);
  assert.equal(owingTotal(balances), 1600);
  assert.equal(creditTotal(balances), 200);
});

test("chips say who owes: a customer owes you, you owe a vendor, credit / advance is green, a settled party has no chip", () => {
  assert.deepEqual(partyChip(10, "OWES YOU", "CREDIT"), { text: "OWES YOU", tone: "wait" });
  assert.deepEqual(partyChip(-10, "OWES YOU", "CREDIT"), { text: "CREDIT", tone: "ok" });
  assert.deepEqual(partyChip(10, "YOU OWE", "ADVANCE"), { text: "YOU OWE", tone: "wait" });
  assert.equal(partyChip(0, "OWES YOU", "CREDIT"), null);
});

test("wiring: both lists pass the phone spec; the table and the column picker are hidden only on a phone", () => {
  const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
  assert.match(read("src/routes/_authed/customers.tsx"), /owes: "OWES YOU"[\s\S]*owingLabel: "To collect"/);
  assert.match(read("src/routes/_authed/vendors.tsx"), /owes: "YOU OWE"[\s\S]*owingLabel: "To pay"/);
  const list = read("src/components/master-list.tsx");
  assert.match(list, /sjmr-has-phone/);
  assert.match(list, /<PhoneCards rows=\{phoneRows\}/);
  assert.match(list, /localeCompare\(phone\.name\(b\)/);
  assert.match(read("src/components/phone-list.tsx"), /spec\.group \? groupByKey/);
});
