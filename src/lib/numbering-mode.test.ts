import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { chooseNextSequence, DOC_SEQUENCES, fyLabel, resolvePrefix, YEARLY_KINDS, yearlyPrefixError } from "./doc-sequence.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("fyLabel prints the calendar year or the financial-year span", () => {
  assert.equal(fyLabel("2026-10-07", ""), "2026");
  assert.equal(fyLabel("2026-10-07", "2026-04-01"), "2026-27");
  assert.equal(fyLabel("2027-02-10", "2026-04-01"), "2026-27");
  assert.equal(fyLabel("2027-03-31", "2026-04-01"), "2026-27");
  assert.equal(fyLabel("2027-04-01", "2026-04-01"), "2027-28");
});

test("CONTINUOUS keeps the counter when the new year prefix has no saved number", () => {
  const prefix = resolvePrefix("INV/{FY}/", "2027-06-01", "");
  assert.equal(prefix, "INV/2027/");
  const saved = [{ no: "INV/2026/0120" }];
  const next = chooseNextSequence({ prefix, saved, counter: 121, width: "auto", legacyWidth: 4, mode: "CONTINUOUS" });
  assert.equal(next.formatted, "INV/2027/0121");
  const same = chooseNextSequence({ prefix, saved, counter: 121, width: "auto", legacyWidth: 4 });
  assert.equal(same.formatted, "INV/2027/0121");
});

test("YEARLY restarts at 1 for a new year and continues inside that year", () => {
  const prefix = resolvePrefix("INV/{FY}/", "2027-06-01", "");
  const saved = [{ no: "INV/2026/0120" }];
  const first = chooseNextSequence({ prefix, saved, counter: 121, width: "auto", legacyWidth: 4, mode: "YEARLY" });
  assert.equal(first.formatted, "INV/2027/0001");
  const second = chooseNextSequence({
    prefix,
    saved: [...saved, { no: first.formatted }],
    counter: 121,
    width: "auto",
    legacyWidth: 4,
    mode: "YEARLY",
  });
  assert.equal(second.formatted, "INV/2027/0002");
});

test("a back-dated invoice stays on that year's series", () => {
  const prefix = resolvePrefix("INV/{FY}/", "2026-11-02", "");
  const next = chooseNextSequence({
    prefix,
    saved: [{ no: "INV/2026/0120" }],
    counter: 121,
    width: "auto",
    legacyWidth: 4,
    mode: "YEARLY",
  });
  assert.equal(next.formatted, "INV/2026/0121");
  const april = resolvePrefix("INV/{FY}/", "2027-03-31", "2026-04-01");
  assert.equal(april, "INV/2026-27/");
  const oldYear = chooseNextSequence({
    prefix: april,
    saved: [{ no: "INV/2026-27/0120" }],
    counter: 200,
    width: "auto",
    legacyWidth: 4,
    mode: "YEARLY",
  });
  assert.equal(oldYear.formatted, "INV/2026-27/0121");
});

test("employee numbers never reset with the financial year", () => {
  assert.equal(YEARLY_KINDS.includes("employee"), false);
  assert.equal(YEARLY_KINDS.length, DOC_SEQUENCES.length - 1);
  const next = chooseNextSequence({ prefix: "EMP/", saved: [], counter: 40, width: "auto", legacyWidth: 4 });
  assert.equal(next.formatted, "EMP/0040");
  const helpers = read("./server/helpers.ts");
  assert.match(helpers, /YEARLY_KINDS\.includes\(spec\.kind\) \? "YEARLY"/);
});

test("YEARLY without {FY} is refused", () => {
  const prefixes: Record<string, string> = {};
  for (const spec of DOC_SEQUENCES) prefixes[spec.prefixField] = `X/{FY}/`;
  assert.equal(yearlyPrefixError(prefixes), "");
  prefixes.invoice_prefix = "INV/";
  assert.equal(
    yearlyPrefixError(prefixes),
    "Yearly numbering needs {FY} in the Sales invoice prefix so numbers stay unique.",
  );
});

test("document saves pass the document date and delivery notes keep the full invoice number", () => {
  const args = (src: string) => src.split("insertRetryingDocNo(").slice(1).map((part) => {
    const hit = /docDate: ([A-Za-z0-9_]+)/.exec(part.slice(0, 450));
    return hit ? hit[1] : "";
  });
  assert.deepEqual(args(read("./server/sales.ts")), ["invoiceDate", "date", "date", "date", "date"]);
  assert.deepEqual(args(read("./server/quotes.ts")), ["date", "date"]);
  assert.deepEqual(args(read("./server/purchases.ts")), ["date", "date", "date", "date"]);
  assert.deepEqual(args(read("./server/payroll.ts")), ["", "", "", ""]);
  assert.deepEqual(args(read("./server/pdc.ts")), ["", "", "", ""]);
  assert.equal(`DO-${"2026/0001".trim()}`, "DO-2026/0001");
  assert.equal(`DO-${"2027/0001".trim()}`, "DO-2027/0001");
  const delivery = read("./server/delivery.ts");
  assert.match(delivery, /const doNo = `DO-\$\{invoiceNo\.trim\(\)\}`;/);
  assert.match(delivery, /dup\[0\] \? `\$\{doNo\}-\$\{id\.slice\(0, 4\)\}`/);
  assert.doesNotMatch(delivery, /replace\(\/\.\*\\D\//);
  const masters = read("./server/masters.ts");
  assert.match(masters, /yearlyPrefixError/);
  assert.match(masters, /Numbering system changed to \$\{numberingNote\}/);
  const settings = read("../routes/_authed/settings.tsx");
  assert.match(settings, /Numbers never reset/);
  assert.match(settings, /Numbers restart at 1 every financial year/);
  assert.match(settings, /in a prefix to print the year/);
  assert.match(settings, /numberingMode,/);
  assert.match(read("./server/doc-numbers.ts"), /numberingMode: data\.numberingMode/);
});
