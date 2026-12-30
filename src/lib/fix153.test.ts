import test from "node:test";
import assert from "node:assert/strict";
import { coversFullMonth, timesheetWorkedDays } from "./payroll-math.ts";

type Day = { date: string; dayType: "normal" | "friday_off"; timeIn: string; timeOut: string };
function month(year: number, m: number, from = 1, to?: number): Day[] {
  const last = to ?? new Date(Date.UTC(year, m, 0)).getUTCDate();
  const out: Day[] = [];
  for (let d = from; d <= last; d++) {
    const friday = new Date(Date.UTC(year, m - 1, d)).getUTCDay() === 5;
    out.push({ date: `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`, dayType: friday ? "friday_off" : "normal", timeIn: friday ? "" : "08:00", timeOut: friday ? "" : "18:00" });
  }
  return out;
}

test("A4: one present day of February is one day, not a 30-day month", () => {
  const r = timesheetWorkedDays([{ date: "2026-02-02", dayType: "normal", timeIn: "08:00", timeOut: "18:00" }]);
  assert.deepEqual(r, { workDays: 1, payableDays: 1 });
});

test("A4: a part of any month keeps its real counts; a full month of present days is still 30", () => {
  assert.equal(timesheetWorkedDays(month(2026, 3, 1, 10)).workDays < 30, true, "first 10 days of March");
  assert.equal(timesheetWorkedDays(month(2026, 2, 1, 14)).workDays < 30, true, "half of February");
  assert.deepEqual(timesheetWorkedDays(month(2026, 2)), { workDays: 30, payableDays: 30 }, "full February, all present");
  assert.deepEqual(timesheetWorkedDays(month(2026, 3)), { workDays: 30, payableDays: 30 }, "full March, all present (the 30-day salary rule)");
  assert.deepEqual(timesheetWorkedDays(month(2028, 2)), { workDays: 30, payableDays: 30 }, "leap-year February");
  const missing = month(2026, 3);
  missing[3] = { ...missing[3], timeIn: "", timeOut: "" };
  assert.equal(timesheetWorkedDays(missing).workDays < 30, true, "a missing working day");
  const crossing = [...month(2026, 2, 20), ...month(2026, 3, 1, 10)];
  assert.equal(timesheetWorkedDays(crossing).workDays < 30, true, "a range over two months is not a full month");
});

test("A4: coversFullMonth needs every calendar day of one month", () => {
  assert.equal(coversFullMonth(month(2026, 2)), true);
  assert.equal(coversFullMonth(month(2028, 2)), true);
  assert.equal(coversFullMonth(month(2026, 2, 1, 27)), false);
  assert.equal(coversFullMonth(month(2026, 2).filter((d) => d.date !== "2026-02-10")), false);
  assert.equal(coversFullMonth([]), false);
});
