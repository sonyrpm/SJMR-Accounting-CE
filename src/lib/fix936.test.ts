// Fix 936: the rules of price lists, repeating invoices, payment reminders, leave and gratuity.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { cleanListPrice, cleanPct, listPriceFor, pctWords } from "@/lib/price-lists";
import { dueDates, fillWords, nextDate, occurrence, scheduleWords } from "@/lib/repeat-invoices";
import { buildReminders, DEFAULT_REMINDER_TEXT, reminderDays, reminderMessage, type ReminderDoc } from "@/lib/payment-reminders";
import { gratuityFor, leaveDaysOf, leaveFor, rulesOf, serviceYears, startRules } from "@/lib/staff-benefits";
import { SETTINGS_SECTIONS } from "@/lib/settings-navigation";

const read = (f: string) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");

test("list price: an own price, the percentage, the second unit, no list", () => {
  const item = { id: "i1", unit: "PCS", secondary_unit: "BOX", secondary_factor: 12, unit_price: 100 } as unknown as Parameters<typeof listPriceFor>[0];
  assert.equal(listPriceFor(item, "PCS", { pct: -10, prices: {} }), 90);
  assert.equal(listPriceFor(item, "PCS", { pct: -10, prices: { i1: 82.5 } }), 82.5);
  assert.equal(listPriceFor(item, "BOX", { pct: 0, prices: { i1: 82.5 } }), 990);
  assert.equal(listPriceFor(item, "PCS", { pct: 0, prices: {} }), null, "0 percent leaves the normal way of pricing alone");
  assert.equal(listPriceFor(item, "PCS", null), null);
  assert.deepEqual([cleanPct("-10"), cleanPct(""), cleanListPrice(""), cleanListPrice("0")], [-10, 0, null, 0]);
  assert.throws(() => cleanPct("-95")); assert.throws(() => cleanListPrice("-1"));
  assert.deepEqual([0, -10, 5].map(pctWords), ["Normal prices", "10% below normal", "5% above normal"]);
});

test("dates of a plan: the 31st stays the last day, 29 February, the end day, a stopped plan", () => {
  assert.deepEqual([0, 1, 2, 3].map((n) => occurrence("2026-01-31", 1, "MONTH", n)), ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
  assert.equal(occurrence("2024-02-29", 1, "YEAR", 1), "2025-02-28");
  assert.equal(nextDate("2026-01-31", 1, "MONTH", "2026-02-28"), "2026-03-31");
  const plan = { start: "2026-10-31", every: 1, unit: "MONTH" as const, next: "2026-10-31", end: "", active: true };
  assert.deepEqual(dueDates(plan, "2026-12-27"), ["2026-10-31", "2026-11-30"]);
  assert.deepEqual(dueDates({ ...plan, end: "2026-11-15" }, "2026-12-27"), ["2026-10-31"]);
  assert.deepEqual(dueDates({ ...plan, active: false }, "2026-12-27"), []);
  assert.equal(fillWords("Rent {month} ({year})", "2027-01-05", 1, "MONTH"), "Rent January 2027 (2027)");
  assert.match(scheduleWords(3, "MONTH", "2026-01-05"), /3 months/);
});

test("price lists: an item without a selling price keeps the price of the line", () => {
  const item = { id: "x", unit: "PCS", unit_price: 0 } as never, list = { pct: -10, prices: {} };
  assert.equal(listPriceFor(item, "PCS", list), null);
  assert.equal(listPriceFor(item, "PCS", { pct: -10, prices: { x: 7 } }), 7);
});

test("reminders: who is ready, who waits, who is left out; the message", () => {
  const doc = (partyId: string, number: string, dueDate: string, outstanding: number): ReminderDoc => ({ partyId, partyCode: partyId, partyName: `Name ${partyId}`, number, date: dueDate, dueDate, outstanding });
  const rows = buildReminders([doc("a", "1", "2026-11-01", 100), doc("a", "2", "2026-12-20", 50), doc("b", "3", "2026-12-01", 70), doc("c", "4", "2026-12-26", 10), doc("d", "5", "2026-11-01", 20)], {
    today: "2026-12-27", firstDays: 3, againDays: 7, last: new Map([["b", { at: "2026-12-24T08:00:00Z", channel: "PHONE", by: "X" }]]), off: new Set(["d"]), balances: new Map([["a", 150], ["b", 70], ["c", 10], ["d", 20]]),
  });
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.customerId, r.state])), { a: "ready", b: "waiting", d: "off" });
  const a = rows.find((r) => r.customerId === "a")!, text = reminderMessage("", a, "My Company", (n) => `AED ${n.toFixed(2)}`);
  assert.match(text, /Name a/); assert.match(text, /150\.00/); assert.match(text, /My Company/); assert.doesNotMatch(text, /[{}]/);
  assert.equal(reminderMessage("{customer}: {count}, {oldest}", a, "", String), "Name a: 2, 56 days");
  assert.ok(DEFAULT_REMINDER_TEXT.includes("{list}"));
  assert.deepEqual([reminderDays(null, 3, 0), reminderDays(0, 3, 0), reminderDays(0, 7, 1), reminderDays(400, 7, 1)], [3, 0, 7, 7]);
});

test("gratuity: start values of the country, first years, later years, the limits, whole years", () => {
  const g = startRules("AE"), p = { basic: 3000, allowances: 1000 };
  assert.equal(gratuityFor({ ...p, join: "2026-03-01", last: "2026-12-27" }, g).due, 0, "less than a year gives nothing");
  assert.ok(gratuityFor({ ...p, join: "2026-03-01", last: "2026-12-27" }, g).full > 0, "but the provision counts it");
  assert.equal(gratuityFor({ ...p, join: "2024-01-01", last: "2025-12-31" }, g).due, 4200, "2 years x 21 days x 100");
  assert.equal(gratuityFor({ ...p, join: "2019-01-01", last: "2025-12-31" }, g).due, 16500, "5 x 21 + 2 x 30 days");
  const cap = gratuityFor({ ...p, join: "1985-01-01", last: "2025-12-31" }, g); assert.deepEqual([cap.due, cap.capped], [72000, true]);
  const i = startRules("IN"), pay = { basic: 26000, allowances: 0 };
  assert.equal(gratuityFor({ ...pay, join: "2020-01-01", last: "2025-08-31" }, i).due, 90000, "5 years 8 months count as 6: 6 x 15 x 1,000");
  assert.equal(gratuityFor({ ...pay, join: "2020-01-01", last: "2025-05-31" }, i).due, 75000, "5 years 5 months count as 5");
  assert.equal(gratuityFor({ ...p, join: "2024-01-01", last: "2025-12-31", unpaidDays: 366 }, g).years, 1);
  assert.equal(serviceYears("", "2026-01-01"), 0); assert.equal(serviceYears("2026-05-01", "2026-01-01"), 0);
});

test("leave: earned over the year, an opening balance, calendar or working days", () => {
  const g = startRules("AE"), p = { join: "2025-01-01", perYear: 30, opening: 0, openingDate: "", taken: 12, basic: 3000, allowances: 600 };
  assert.deepEqual(leaveFor({ ...p, until: "2025-12-31" }, g), { earned: 30, taken: 12, left: 18, pay: 1800 });
  assert.equal(leaveFor({ ...p, until: "2025-12-31" }, { ...g, leavePay: "FULL" }).pay, 2160);
  assert.deepEqual(leaveFor({ ...p, until: "2026-12-31", opening: 7.5, openingDate: "2025-12-31" }, g).left, 25.5, "7.5 left + 30 of the new year - 12");
  assert.equal(leaveDaysOf("2026-12-21", "2026-12-27", "CALENDAR", new Set()), 7);
  assert.equal(leaveDaysOf("2026-12-21", "2026-12-27", "WORKING", new Set(["2026-12-22"])), 5, "no Friday, no holiday");
});

test("the rules are saved as one text; a wrong number is refused on a save and ignored on a read", () => {
  assert.equal(rulesOf('{"firstDays":25}', "AE").firstDays, 25); assert.equal(rulesOf('{"firstDays":999}', "AE").firstDays, 21);
  assert.throws(() => rulesOf({ firstDays: 999 }, "AE", true), /enter 0 to 366/);
  assert.deepEqual(rulesOf("not json", "GEN"), startRules("GEN"));
});

test("wiring: every part has its own switch, off at the start; saves go through the normal ways", () => {
  const sql = read("migrations/0168_regular_customers_and_staff_benefits.sql");
  for (const key of ["price_lists_on", "repeat_invoices_on", "reminders_on", "staff_benefits_on"]) {
    assert.match(sql, new RegExp(`${key} boolean not null default false`)); assert.match(read("src/routes/_authed/settings.tsx"), new RegExp(`form\\.${key} === true`)); assert.match(read("src/components/app-shell.tsx"), new RegExp(`settings\\?\\.${key} (!|=)== true`));
  }
  assert.ok(SETTINGS_SECTIONS.some((s) => s.id === "staff"));
  assert.match(read("src/lib/server/repeat-invoices.ts"), /insideSave\(\(\) => saveInvoice\(/);
  assert.match(read("src/components/invoice-form.tsx"), /if \(listPrice !== null\) \{[\s\S]{0,160}\} else if \(kind === "invoice" && settings\?\.price_memory_enabled/);
  assert.doesNotMatch(read("src/lib/server/staff-benefits.ts"), /(insert into|update|delete from) (vouchers|voucher_lines)/i, "journals only through the journal functions");
});
