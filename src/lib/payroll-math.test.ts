import assert from "node:assert/strict";
import test from "node:test";
import {
  calcTimesheetDay,
  computePayrollLine,
  countsAsWorkDay,
  countsTowardPayableDays,
  isCopyExcludedDay,
  timesheetWorkedDays,
} from "./payroll-math.ts";

test("QA1 full month 30 days", () => {
  const r = computePayrollLine({
    basicSalary: 3000,
    otherAllowances: 200,
    workedDays: 30,
    otRate: 20,
    otHours: 5,
    bonus: 100,
    deduction1Amount: 150,
    deduction2Amount: 0,
  });
  assert.equal(r.otAmount, 100);
  assert.equal(r.basePay, 3200);
  assert.equal(r.finalSalary, 3250);
});

test("QA2 partial month 25 days prorates /30", () => {
  const r = computePayrollLine({
    basicSalary: 3000,
    otherAllowances: 200,
    workedDays: 25,
    otRate: 20,
    otHours: 5,
    bonus: 100,
    deduction1Amount: 150,
    deduction2Amount: 0,
  });
  assert.equal(r.basePay, 2666.67);
  assert.equal(r.finalSalary, 2716.67);
});

test("QA3 worked days 31 is hard-blocked", () => {
  assert.throws(
    () =>
      computePayrollLine({
        basicSalary: 3000,
        otherAllowances: 200,
        workedDays: 31,
        otRate: 20,
        otHours: 0,
        bonus: 0,
        deduction1Amount: 0,
        deduction2Amount: 0,
      }),
    /cannot exceed 30/,
  );
});

test("QA15 rest taken → OT 2", () => {
  const r = calcTimesheetDay({
    timeIn: "08:00",
    timeOut: "20:00",
    restFrom: "13:00",
    restTo: "14:00",
    noRest: false,
    deductionHours: 0,
    normalHours: 9,
    dayType: "normal",
  });
  assert.equal(r.workedHours, 11);
  assert.equal(r.overtimeHours, 2);
});

test("QA16 no rest → MORE overtime (3)", () => {
  const r = calcTimesheetDay({
    timeIn: "08:00",
    timeOut: "20:00",
    restFrom: "13:00",
    restTo: "14:00",
    noRest: true,
    deductionHours: 0,
    normalHours: 9,
    dayType: "normal",
  });
  assert.equal(r.workedHours, 12);
  assert.equal(r.overtimeHours, 3);
});

test("QA17 short day OT is 0 not negative", () => {
  const r = calcTimesheetDay({
    timeIn: "08:00",
    timeOut: "12:00",
    restFrom: "13:00",
    restTo: "14:00",
    noRest: true,
    normalHours: 9,
    dayType: "normal",
  });
  assert.equal(r.overtimeHours, 0);
});

test("QA19 8:00 AM to 8:30 PM is 12.50 hours not 12.30", () => {
  const r = calcTimesheetDay({
    timeIn: "08:00",
    timeOut: "20:30",
    restFrom: "13:00",
    restTo: "14:00",
    noRest: true,
    normalHours: 9,
    dayType: "normal",
  });
  assert.equal(r.workedHours, 12.5);
});

test("QA20 holiday worked time is all overtime", () => {
  const r = calcTimesheetDay({
    timeIn: "09:00",
    timeOut: "15:00",
    noRest: true,
    normalHours: 9,
    dayType: "holiday",
  });
  assert.equal(r.workedHours, 6);
  assert.equal(r.overtimeHours, 6);
});

test("QA18 paid leave counts toward payable days, absence does not", () => {
  assert.equal(countsTowardPayableDays("leave_paid"), true);
  assert.equal(countsTowardPayableDays("absent"), false);
  assert.equal(countsTowardPayableDays("leave_unpaid"), false);
  assert.equal(countsTowardPayableDays("friday_off"), true);
  assert.equal(countsAsWorkDay("leave_paid", false), true);
  assert.equal(countsAsWorkDay("absent", false), false);
  assert.equal(countsAsWorkDay("friday_off", false), false);
  assert.equal(countsAsWorkDay("friday_off", true), true);
});

test("overnight shift wraps past midnight", () => {
  const r = calcTimesheetDay({
    timeIn: "22:00",
    timeOut: "06:00",
    restFrom: "01:00",
    restTo: "02:00",
    noRest: false,
    normalHours: 9,
    dayType: "normal",
  });
  assert.equal(r.workedHours, 7);
  assert.equal(r.overtimeHours, 0);
});

test("no overtime office staff: OT is 0 on a long day", () => {
  const r = calcTimesheetDay({
    timeIn: "08:00",
    timeOut: "20:00",
    restFrom: "13:00",
    restTo: "15:00",
    noRest: false,
    deductionHours: 1,
    normalHours: 8,
    dayType: "normal",
    noOvertime: true,
  });
  assert.ok(r.workedHours > 0);
  assert.equal(r.overtimeHours, 0);
});

test("no overtime office staff: Friday/holiday work is still not OT", () => {
  const r = calcTimesheetDay({
    timeIn: "09:00",
    timeOut: "15:00",
    noRest: true,
    normalHours: 8,
    dayType: "holiday",
    noOvertime: true,
  });
  assert.equal(r.workedHours, 6);
  assert.equal(r.overtimeHours, 0);
});

test("copy-all skips Friday and holiday rows only", () => {
  assert.equal(isCopyExcludedDay("friday_off"), true);
  assert.equal(isCopyExcludedDay("holiday"), true);
  assert.equal(isCopyExcludedDay("normal"), false);
  assert.equal(isCopyExcludedDay("absent"), false);
  assert.equal(isCopyExcludedDay("leave_paid"), false);
});

function februaryDays(present: boolean, skipOneWorkDay = false) {
  const days: Array<{ date: string; dayType: "normal" | "friday_off"; timeIn: string; timeOut: string }> = [];
  let skipped = false;
  for (let d = 1; d <= 28; d++) {
    const date = `2026-02-${String(d).padStart(2, "0")}`;
    const friday = new Date(Date.UTC(2026, 1, d)).getUTCDay() === 5;
    const work = !friday;
    const markPresent = present && work && !(skipOneWorkDay && !skipped && work);
    if (skipOneWorkDay && work && !skipped && !markPresent) skipped = true;
    days.push({
      date,
      dayType: friday ? "friday_off" : "normal",
      timeIn: markPresent ? "08:00" : "",
      timeOut: markPresent ? "18:00" : "",
    });
  }
  return days;
}

test("February: all working days present counts as 30 salary days", () => {
  const r = timesheetWorkedDays(februaryDays(true));
  assert.equal(r.workDays, 30);
  assert.equal(r.payableDays, 30);
});

test("February: missing one working day does not become 30", () => {
  const r = timesheetWorkedDays(februaryDays(true, true));
  assert.notEqual(r.workDays, 30);
  assert.ok(r.workDays < 30);
});

test("A part of March is never forced to 30 days (the 30-day rule needs every day of the month)", () => {
  const days: Array<{ date: string; dayType: "normal" | "friday_off"; timeIn: string; timeOut: string }> = [];
  for (let d = 1; d <= 20; d++) {
    const date = `2026-03-${String(d).padStart(2, "0")}`;
    const friday = new Date(Date.UTC(2026, 2, d)).getUTCDay() === 5;
    days.push({
      date,
      dayType: friday ? "friday_off" : "normal",
      timeIn: friday ? "" : "08:00",
      timeOut: friday ? "" : "18:00",
    });
  }
  const r = timesheetWorkedDays(days);
  assert.notEqual(r.workDays, 30);
});
