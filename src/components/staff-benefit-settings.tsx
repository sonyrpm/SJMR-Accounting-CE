import type { ReactNode } from "react";
import { NumberBox } from "@/components/number-box";
import { ScopeCard } from "@/components/scope-card";
import { Segmented, SettingRow, SwitchControl } from "@/components/setting-row";
import { Button } from "@/components/ui";
import { rulesOf, startRules, type BenefitRules } from "@/lib/staff-benefits";
import { activeRegime } from "@/lib/tax/meta";

/** Fix 936: Settings > Leave & gratuity. The rules are kept as one text; every change saves at once. */
export function StaffBenefitSettings({ on, value, disabled, set, mark }: { on: boolean; value: string; disabled: boolean; set: (key: string, v: string | boolean) => void; mark: (key: string) => ReactNode }) {
  const regime = activeRegime(), r = rulesOf(value, regime), start = startRules(regime), off = disabled || !on;
  const put = (x: Partial<BenefitRules>) => set("staff_benefits", JSON.stringify({ ...r, ...x }));
  const box = (key: "minYears" | "firstYears" | "firstDays" | "laterDays" | "dayDivisor" | "capMonths" | "capAmount" | "leaveDays", label: string, max: number, min = 0, wide = false) =>
    <div className={wide ? "w-32" : "w-20"}><NumberBox label={label} min={min} max={max} disabled={off} value={r[key]} onValue={(n) => put({ [key]: n })} /></div>;
  const same = JSON.stringify(r) === JSON.stringify(start);
  return (
    <ScopeCard title="Leave and gratuity" scope="company" data-staff-card="">
      <SettingRow title="Use leave and gratuity" mark={mark("staff_benefits_on")} hint="Adds Payroll › Leave & Gratuity: leave balances, gratuity of each person, the month provision and the final settlement.">
        <SwitchControl on={on} label="Use leave and gratuity" disabled={disabled} onChange={(v) => set("staff_benefits_on", v)} />
      </SettingRow>
      <SettingRow title="Annual leave" mark={mark("staff_benefits")} hint="Days a year for everybody; a person can have an own number."><div className="flex items-center gap-2 text-sm">{box("leaveDays", "Leave days a year", 366)} days a year</div></SettingRow>
      <SettingRow title="Count a leave in"><fieldset disabled={off}><Segmented name="Count a leave in" value={r.leaveCount} options={[{ value: "CALENDAR", label: "Calendar days" }, { value: "WORKING", label: "Without Fridays, holidays" }]} onChange={(v) => put({ leaveCount: v })} /></fieldset></SettingRow>
      <SettingRow title="Pay for a day of leave" hint="One month is 30 days."><fieldset disabled={off}><Segmented name="Pay for a day of leave" value={r.leavePay} options={[{ value: "BASIC", label: "Basic salary" }, { value: "FULL", label: "With allowances" }]} onChange={(v) => put({ leavePay: v })} /></fieldset></SettingRow>
      <SettingRow title="Gratuity in the first years"><div className="flex flex-wrap items-center gap-2 text-sm">{box("firstDays", "Days a year in the first years", 366)} days of pay a year, for the first {box("firstYears", "First years", 50)} years</div></SettingRow>
      <SettingRow title="Gratuity after that"><div className="flex items-center gap-2 text-sm">{box("laterDays", "Days a year after the first years", 366)} days of pay a year</div></SettingRow>
      <SettingRow title="Due on leaving after" hint="Less service gives no gratuity. The month provision counts everybody from the first day."><div className="flex items-center gap-2 text-sm">{box("minYears", "Years before gratuity is due", 20)} years</div></SettingRow>
      <SettingRow title="Pay for a day of gratuity"><div className="flex flex-wrap items-center gap-2 text-sm"><fieldset disabled={off}><Segmented name="Pay for a day of gratuity" value={r.gratuityPay} options={[{ value: "BASIC", label: "Basic salary" }, { value: "FULL", label: "With allowances" }]} onChange={(v) => put({ gratuityPay: v })} /></fieldset> divided by {box("dayDivisor", "Days in a pay month", 31, 1)}</div></SettingRow>
      <SettingRow title="Count whole years only" hint="On leaving, more than six months is a year and less is nothing."><SwitchControl on={r.wholeYears} label="Count whole years only" disabled={off} onChange={(v) => put({ wholeYears: v })} /></SettingRow>
      <SettingRow title="Never more than" hint="0 = no limit."><div className="flex flex-wrap items-center gap-2 text-sm">{box("capMonths", "Highest gratuity in months of pay", 600)} months of pay, and {box("capAmount", "Highest gratuity amount", 1e12, 0, true)} in all</div></SettingRow>
      <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs text-muted"><span className="min-w-0 flex-1 basis-60">The start values are the usual rules of the country. Check them against the labour law and your contracts before you post.</span>
        {!same ? <Button type="button" variant="ghost" disabled={off} onClick={() => set("staff_benefits", JSON.stringify(start))}>Back to the start values</Button> : null}</div>
    </ScopeCard>
  );
}
