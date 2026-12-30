import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr, withTx } from "@/lib/app-db";
import { ensureStaff, requireModule, writeAudit } from "@/lib/staff";
import { hasPerm } from "@/lib/permissions";
import { nid } from "@/lib/ids";
import { sqlScope } from "@/lib/schema-ready";
import { assertUaeBooks, uaeBooksProblem } from "@/lib/tax/uae-only";
import { ensureDashboardTaskTables } from "../../../desktop/feature-schema.mjs";
import { nextReminder, reminderPrefs, shiftDays, shiftMonths, validDate, wallTime, wallToIso, type ReminderPrefs, type ReminderRow, type RepeatReminder } from "@/lib/dashboard-reminders";
import { whatsAppCardPref } from "@/lib/whatsapp-card";
import { nextPeriods, pendingPeriods, quarterPeriods, vatPeriodConfig, type VatPeriod, type VatPeriodConfig } from "@/lib/vat-periods";
import { vat201Report } from "./vat201";
import { money } from "@/lib/money";
import { requireHiSec } from "./hi-sec";
import { taxReturnStatus } from "./tax-settlement";

const ready = new WeakMap<object, Promise<void>>();
async function taskSql() {
  const sql = await appSql();
  const key = sqlScope(sql);
  let promise = ready.get(key);
  if (!promise) {
    promise = ensureDashboardTaskTables(sql).catch((e: unknown) => { ready.delete(key); throw e; });
    ready.set(key, promise);
  }
  await promise;
  return sql;
}
type TaskSql = Awaited<ReturnType<typeof taskSql>>;
const iso = (v: unknown) => new Date(v instanceof Date ? v : String(v)).toISOString();
const record = (r: Record<string, unknown>): ReminderRow => ({ id: asStr(r.id), title: asStr(r.title), note: asStr(r.note), dueAt: iso(r.due_at), anchorWall: asStr(r.anchor_wall), timeZone: asStr(r.time_zone), repeat: asStr(r.repeat_rule) as RepeatReminder, done: r.done === true, version: asNum(r.version) });
async function preference(sql: TaskSql, id: string) {
  return (await sql.query<{ value: string }>("select value from dashboard_preferences where id=$1", [id]))[0]?.value;
}
async function writePreference(sql: TaskSql, id: string, value: unknown) {
  await sql.query("insert into dashboard_preferences (id,value) values ($1,$2) on conflict (id) do update set value=excluded.value, updated_at=now()", [id, JSON.stringify(value)]);
}

export const listDashboardReminders = createServerFn({ method: "GET", name: "dashboard-tasks.listDashboardReminders" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await taskSql();
    await ensureStaff(sql, context.userId);
    const rows = await sql.query<Record<string, unknown>>("select * from dashboard_reminders where owner_id=$1 and deleted_at is null order by done, due_at, id limit 500", [context.userId]);
    const historyCount = (await sql.query<{ n: number }>("select count(*)::int as n from dashboard_reminder_events where owner_id=$1", [context.userId]))[0]?.n || 0;
    const history = await sql.query<Record<string, unknown>>(
      "select e.id,e.due_at,e.completed_at,r.title from dashboard_reminder_events e join dashboard_reminders r on r.id=e.reminder_id where e.owner_id=$1 order by e.completed_at desc limit 30", [context.userId]);
    return { reminders: rows.map(record), historyCount, history: history.map(r => ({ id: asStr(r.id), title: asStr(r.title), dueAt: iso(r.due_at), completedAt: iso(r.completed_at) })), prefs: reminderPrefs(await preference(sql, `reminders:${context.userId}`)), now: new Date().toISOString() };
  });

export const saveDashboardReminder = createServerFn({ method: "POST", name: "dashboard-tasks.saveDashboardReminder" })
  .middleware([authMiddleware])
  .validator((d: { id?: string; version?: number; title?: string; note?: string; anchorWall?: string; timeZone?: string; repeat?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await taskSql();
    await ensureStaff(sql, context.userId);
    const title = String(data.title || "").trim();
    const note = String(data.note || "").trim();
    if (!title || title.length > 160 || note.length > 1000) throw new Error("Enter a title (up to 160 characters) and a note up to 1000 characters.");
    const repeat = String(data.repeat || "none") as RepeatReminder;
    if (!["none", "daily", "monthly", "yearly"].includes(repeat)) throw new Error("Choose a supported repeat option.");
    const wall = String(data.anchorWall || ""), zone = String(data.timeZone || "");
    const due = wallToIso(wall, zone);
    const id = String(data.id || nid());
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error("Invalid reminder ID.");
    return withTx(sql, async () => {
      if (data.version != null) {
        const previous = await sql.query<Record<string, unknown>>("select * from dashboard_reminders where id=$1 and owner_id=$2 and version=$3 and deleted_at is null for update", [id, context.userId, data.version]);
        if (!previous[0]) throw new Error("This reminder was changed or removed. Reload it before saving.");
        const old = record(previous[0]);
        const savedDue = !old.done && old.anchorWall === wall && old.timeZone === zone && old.repeat === repeat ? old.dueAt : due;
        const rows = await sql.query<Record<string, unknown>>(
          "update dashboard_reminders set title=$1,note=$2,anchor_wall=$3,time_zone=$4,repeat_rule=$5,due_at=$6,done=false,version=version+1,updated_at=now() where id=$7 and owner_id=$8 and version=$9 and deleted_at is null returning *",
          [title, note, wall, zone, repeat, savedDue, id, context.userId, data.version]);
        if (!rows[0]) throw new Error("This reminder was changed or removed. Reload it before saving.");
        return record(rows[0]);
      }
      const count = await sql.query<{ n: number }>("select count(*)::int as n from dashboard_reminders where owner_id=$1 and deleted_at is null and not done", [context.userId]);
      if (asNum(count[0]?.n) >= 500) throw new Error("Finish or remove an existing reminder before adding another (maximum 500 active).");
      const rows = await sql.query<Record<string, unknown>>(
        "insert into dashboard_reminders (id,owner_id,title,note,anchor_wall,time_zone,repeat_rule,due_at) values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (id) do nothing returning *", [id, context.userId, title, note, wall, zone, repeat, due]);
      if (!rows[0]) throw new Error("This reminder was already saved. Refresh the list.");
      return record(rows[0]);
    });
  });

export const finishDashboardReminder = createServerFn({ method: "POST", name: "dashboard-tasks.finishDashboardReminder" })
  .middleware([authMiddleware])
  .validator((d: { id: string; dueAt: string; version: number }) => d)
  .handler(async ({ data, context }) => {
    const sql = await taskSql();
    await ensureStaff(sql, context.userId);
    return withTx(sql, async () => {
      const rows = await sql.query<Record<string, unknown>>("select * from dashboard_reminders where id=$1 and owner_id=$2 and deleted_at is null for update", [data.id, context.userId]);
      if (!rows[0]) throw new Error("Reminder not found.");
      const old = record(rows[0]);
      if (old.done) return { next: null };
      if (old.dueAt !== data.dueAt || old.version !== data.version) throw new Error("This reminder has changed. Refresh before finishing it.");
      const now = new Date().toISOString();
      const next = nextReminder(old.anchorWall, old.timeZone, old.repeat, new Date(Math.max(Date.parse(now), Date.parse(old.dueAt))).toISOString());
      await sql.query("insert into dashboard_reminder_events (id,reminder_id,owner_id,due_at) values ($1,$2,$3,$4) on conflict (reminder_id,due_at) do nothing", [nid(), old.id, context.userId, old.dueAt]);
      await sql.query("update dashboard_reminders set done=$1,due_at=$2,version=version+1,updated_at=now() where id=$3 and owner_id=$4", [!next, next || old.dueAt, old.id, context.userId]);
      return { next };
    });
  });

export const removeDashboardReminder = createServerFn({ method: "POST", name: "dashboard-tasks.removeDashboardReminder" })
  .middleware([authMiddleware])
  .validator((d: { id: string; version: number }) => d)
  .handler(async ({ data, context }) => {
    const sql = await taskSql(); await ensureStaff(sql, context.userId);
    const rows = await sql.query("update dashboard_reminders set deleted_at=now(),version=version+1 where id=$1 and owner_id=$2 and version=$3 and deleted_at is null returning id", [data.id, context.userId, data.version]);
    if (!rows[0]) throw new Error("This reminder was changed or removed. Refresh the list.");
    return { ok: true };
  });

export const clearCompletedDashboardReminders = createServerFn({ method: "POST", name: "dashboard-tasks.clearCompletedDashboardReminders" })
  .middleware([authMiddleware])
  .validator((d: { hiSecPin: string }) => ({ hiSecPin: String(d?.hiSecPin || "") }))
  .handler(async ({ data, context }) => {
    const sql = await taskSql();
    const staff = await requireHiSec(sql, context.userId, data.hiSecPin);
    return withTx(sql, async () => {
      const cleared = await sql.query("delete from dashboard_reminder_events where owner_id=$1 returning id", [context.userId]);
      await sql.query("update dashboard_reminders set deleted_at=now(),version=version+1,updated_at=now() where owner_id=$1 and done and deleted_at is null", [context.userId]);
      await writeAudit(sql, staff, { action: "CLEAR_COMPLETED_REMINDERS", entityType: "Dashboard", notes: `Cleared ${cleared.length} personal completion records; active reminders retained.` });
      return { cleared: cleared.length };
    });
  });

export const saveDashboardReminderPrefs = createServerFn({ method: "POST", name: "dashboard-tasks.saveDashboardReminderPrefs" })
  .middleware([authMiddleware]).validator((d: ReminderPrefs) => reminderPrefs(d))
  .handler(async ({ data, context }) => {
    const sql = await taskSql(); await ensureStaff(sql, context.userId);
    await writePreference(sql, `reminders:${context.userId}`, data);
    return data;
  });

export const getWhatsAppCardPref = createServerFn({ method: "GET", name: "dashboard-tasks.getWhatsAppCardPref" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await taskSql();
    await ensureStaff(sql, context.userId);
    return whatsAppCardPref(await preference(sql, `whatsapp-card:${context.userId}`));
  });

export const saveWhatsAppCardPref = createServerFn({ method: "POST", name: "dashboard-tasks.saveWhatsAppCardPref" })
  .middleware([authMiddleware])
  .validator((d: { on?: boolean; seen?: string }) => whatsAppCardPref(d))
  .handler(async ({ data, context }) => {
    const sql = await taskSql();
    await ensureStaff(sql, context.userId);
    await writePreference(sql, `whatsapp-card:${context.userId}`, data);
    return data;
  });

async function vatState(sql: TaskSql) {
  assertUaeBooks("VAT quarter dashboard");
  const today = wallTime(Date.now(), "Asia/Dubai").slice(0, 10);
  const config = vatPeriodConfig(await preference(sql, "vat-periods"), today);
  const periods = quarterPeriods(config, today);
  const rows = await sql.query<Record<string, unknown>>("select * from dashboard_vat_submissions where revoked_at is null");
  const submissions = new Map(rows.map(r => [asStr(r.period_key), { submittedAt: iso(r.submitted_at), reference: asStr(r.reference), amount: asNum(r.net_amount) }]));
  const pending = pendingPeriods(config, today).filter(p => !submissions.has(p.key));
  return { today, config, periods, submissions, pending };
}

export const getDashboardVatQuarters = createServerFn({ method: "GET", name: "dashboard-tasks.getDashboardVatQuarters" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await taskSql();
    const staff = await requireModule(sql, context.userId, "reports", "view");
    const state = await vatState(sql);
    const hasSettlementTable = Boolean((await sql.query<{ name: string | null }>("select to_regclass('public.tax_return_settlements')::text as name"))[0]?.name);
    const load = async (p: VatPeriod) => {
      const report = await vat201Report({ data: { from: p.from, to: p.to } });
      const submitted = state.submissions.get(p.key) || null;
      const posting = hasSettlementTable ? await taxReturnStatus(sql,p.from,p.to,state.today) : null;
      return { ...p, amount: submitted || posting ? 0 : report.a7, reportAmount: report.a7, submitted, posting, changedAfterSubmission: Boolean((submitted || posting) && money(posting ? posting.comparisonNet : submitted!.amount) !== money(report.a7)), expired: p.to < state.today, overdue: p.due < state.today && !submitted && !posting, reviewCount: report.review.length, registrationMissing: !report.company.vat_trn };
    };
    let pair = state.periods, previous = await load(pair.previous), finished: typeof previous | null = null;
    // Fix 913: submitted and nothing left to pay = finished: both cards show the next pair. A voided submission, a deleted payment or a later fine brings the period back.
    for (let n = 0; state.config.moveWhenPaid && n < 40 && previous.expired && (previous.posting ? previous.posting.due <= 0 : Boolean(previous.submitted)); n += 1) {
      finished = previous;
      pair = nextPeriods(state.config, pair);
      previous = await load(pair.previous);
    }
    return { config: state.config, today: state.today, current: await load(pair.current), previous, finished, pending: state.pending, canConfigure: hasPerm(staff.permissions, "settings", "edit", staff.role), canSubmit: hasPerm(staff.permissions, "reports", "edit", staff.role) };
  });

export const saveDashboardVatPeriods = createServerFn({ method: "POST", name: "dashboard-tasks.saveDashboardVatPeriods" })
  .middleware([authMiddleware]).validator((d: VatPeriodConfig) => d)
  .handler(async ({ data, context }) => {
    const sql = await taskSql();
    const staff = await requireModule(sql, context.userId, "settings", "edit");
    assertUaeBooks("VAT quarter settings");
    const requiredDates = data.auto !== false ? [data.previousTo] : [data.currentFrom, data.currentTo, data.previousFrom, data.previousTo];
    if (requiredDates.some(d => typeof d !== "string" || !validDate(d))) throw new Error("Choose valid VAT period dates.");
    const config = vatPeriodConfig(data);
    if (config.auto) {
      config.anchorFrom = shiftDays(config.previousTo, 1);
      config.previousFrom = shiftMonths(config.anchorFrom, -config.months);
    }
    const today = wallTime(Date.now(), "Asia/Dubai").slice(0, 10);
    quarterPeriods(config, today); pendingPeriods(config, today);
    await writePreference(sql, "vat-periods", config);
    await writeAudit(sql, staff, { action: "DASHBOARD_VAT_PERIODS", entityType: "Dashboard", notes: "VAT period display and filing reminder settings changed; books untouched." });
    return config;
  });

export const markDashboardVatSubmitted = createServerFn({ method: "POST", name: "dashboard-tasks.markDashboardVatSubmitted" })
  .middleware([authMiddleware]).validator((d: { periodKey: string; reference?: string; confirmed?: boolean; reopen?: boolean }) => d)
  .handler(async ({ data, context }) => {
    const sql = await taskSql();
    const staff = await requireModule(sql, context.userId, "reports", "edit");
    if (data.confirmed !== true) throw new Error("Confirm that this return was already submitted outside SJMR.");
    const state = await vatState(sql);
    const all = [state.periods.current, state.periods.previous, ...pendingPeriods(state.config, state.today)];
    const p = all.find(r => r.key === data.periodKey);
    if (!p || p.to >= state.today) throw new Error("Only a completed configured VAT period can be marked submitted.");
    if (data.reopen) {
      const table = await sql.query<{ name: string | null }>("select to_regclass('public.tax_return_settlements')::text as name");
      if (table[0]?.name && (await sql.query("select id from tax_return_settlements where from_date=$1 and to_date=$2 and voided_at is null", [p.from,p.to])).length) throw new Error("This period has a posted VAT submission journal. Reopening a dashboard marker cannot reverse it; review the VAT201 submission record and arrange a journal reversal / return amendment first.");
      await sql.query("update dashboard_vat_submissions set revoked_at=now() where period_key=$1 and revoked_at is null", [p.key]);
    } else {
      const report = await vat201Report({ data: { from: p.from, to: p.to } });
      await sql.query(
        "insert into dashboard_vat_submissions (period_key,from_date,to_date,submitted_at,submitted_by,reference,net_amount) values ($1,$2,$3,now(),$4,$5,$6) on conflict (period_key) do update set submitted_at=excluded.submitted_at,submitted_by=excluded.submitted_by,reference=excluded.reference,net_amount=excluded.net_amount,revoked_at=null where dashboard_vat_submissions.revoked_at is not null",
        [p.key, p.from, p.to, context.userId, String(data.reference || "").trim().slice(0, 160), report.a7]);
    }
    await writeAudit(sql, staff, { action: data.reopen ? "DASHBOARD_VAT_REOPEN" : "DASHBOARD_VAT_SUBMITTED", entityType: "Dashboard", notes: `${p.key}: tracking only; no tax ledger changed and no FTA return transmitted.` });
    return { ok: true };
  });

export type DashboardAlert = { key: string; title: string; detail: string; reminder?: ReminderRow; vatPeriod?: VatPeriod };
export const pollDashboardAlerts = createServerFn({ method: "POST", serial: false, name: "dashboard-tasks.pollDashboardAlerts" }) // Fix 283: a background poll must not queue in front of the user's Save
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await taskSql(); const staff = await ensureStaff(sql, context.userId);
    const prefs = reminderPrefs(await preference(sql, `reminders:${context.userId}`));
    if (!prefs.popup && !prefs.sound) return { alerts: [] as DashboardAlert[], prefs };
    return withTx(sql, async () => {
      const candidates: DashboardAlert[] = [];
      const rows = await sql.query<Record<string, unknown>>("select r.* from dashboard_reminders r where owner_id=$1 and not done and deleted_at is null and due_at<=now() and not exists (select 1 from dashboard_alert_receipts a where a.id=r.owner_id||'|reminder:'||r.id||':'||floor(extract(epoch from r.due_at)*1000)::bigint::text) order by due_at,id limit 50 for update", [context.userId]);
      for (const row of rows) {
        const r = record(row);
        candidates.push({ key: `reminder:${r.id}:${Date.parse(r.dueAt)}`, title: r.title, detail: r.note || `Due ${wallTime(r.dueAt, r.timeZone).replace("T", " ")} (${r.timeZone})`, reminder: r });
      }
      if (!uaeBooksProblem("VAT reminders") && hasPerm(staff.permissions, "reports", "view", staff.role)) {
        const state = await vatState(sql);
        if (state.config.reminders) for (const p of state.pending) {
          if (state.today < shiftDays(p.due, -state.config.reminderDays)) continue;
          candidates.push({ key: `vat:${p.key}:${state.today}`, title: "Submit VAT return", detail: `${p.from} to ${p.to} · filing due ${p.due}${p.due < state.today ? " · OVERDUE" : ""}`, vatPeriod: p });
        }
      }
      const alerts: DashboardAlert[] = [];
      for (const alert of candidates) {
        if (alerts.length >= 8) break;
        const claimed = await sql.query("insert into dashboard_alert_receipts (id,owner_id) values ($1,$2) on conflict (id) do nothing returning id", [`${context.userId}|${alert.key}`, context.userId]);
        if (claimed[0]) alerts.push(alert);
      }
      return { alerts, prefs };
    });
  });
