import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import { ensureStaff, writeAudit } from "@/lib/staff";
import { isSuperAdminId } from "@/lib/super-admin";
import { clampDashboard, overlayRoles, parseDashboardLayout, SYSTEM_DASHBOARD, widgetVisibleForRole, type DashLayout } from "@/lib/dashboard-layout";
import { hasPerm, type ModuleKey } from "@/lib/permissions";
import { money, moneyHalfUnit } from "@/lib/money";
import { groupDueReport, type DueReport } from "@/lib/due-report";
import { loadDueBillDocs, loadDueInvoiceDocs } from "@/lib/server/due-reports";
import { financialReport } from "@/lib/server/ledger";
import { resolvePlacement } from "@/lib/report-class";
import { buildTrialBalance } from "@/lib/trial-balance";
import {
  CASH_GROUP, INVENTORY_GROUP, STAT_METRICS, cleanDays, financialYear, groupTotal, isStatMetric, monthRange, overdueCutoff, overdueOf,
  isLargeBooks, type StatCell, type StatMetric, type Warning,
} from "@/lib/dashboard-stats";
import { PERIOD_PURCHASES_SQL, PERIOD_SALES_SQL } from "@/lib/dashboard-sql";
import { activeEngine } from "@/lib/engine-limits";
import { LIVE_VOUCHER_SQL } from "@/lib/journal";
import { pettyUnpostedWarning } from "@/lib/dashboard-stats";

/** Size of the open standard-database books on disk, from the books server (cached there). 0 when it is not known. */
async function booksBytes(): Promise<number> {
  try {
    const hook = (globalThis as { __sjmrBooksBytes?: () => Promise<number> }).__sjmrBooksBytes;
    return hook ? Number(await hook()) || 0 : 0;
  } catch {
    return 0;
  }
}

function isAdmin(staff: { role: string; user_id: string }) {
  return staff.role === "ADMIN" || staff.role === "SUPERADMIN" || isSuperAdminId(staff.user_id);
}

function rawHasWidget(raw: string, id: string) {
  if (!raw.trim()) return false;
  try {
    const parsed = JSON.parse(raw) as { widgets?: { id?: string }[] };
    return Array.isArray(parsed.widgets) && parsed.widgets.some((widget) => widget?.id === id);
  } catch {
    return false;
  }
}

async function readStored(sql: Awaited<ReturnType<typeof appSql>>, userId: string) {
  const rows = await sql.query<{ dashboard_default_layout: string; dashboard_super_layout: string }>(
    "select coalesce(dashboard_default_layout,'') as dashboard_default_layout, coalesce(dashboard_super_layout,'') as dashboard_super_layout from settings where id = 'company'",
  );
  const adminRaw = asStr(rows[0]?.dashboard_default_layout);
  const superRaw = asStr(rows[0]?.dashboard_super_layout);
  let userRaw: string;
  if (!isSuperAdminId(userId)) {
    const staffRows = await sql.query<{ dashboard_layout: string }>(
      "select coalesce(dashboard_layout, '') as dashboard_layout from staff_users where user_id = $1",
      [userId],
    );
    userRaw = asStr(staffRows[0]?.dashboard_layout);
  } else {
    userRaw = superRaw;
  }
  const userParsed = userRaw ? parseDashboardLayout(userRaw) : null;
  const adminParsed = adminRaw ? parseDashboardLayout(adminRaw) : null;
  let layout = userParsed?.ok ? userParsed.layout : adminParsed?.ok ? adminParsed.layout : clampDashboard(SYSTEM_DASHBOARD);
  const sourceRaw = userParsed?.ok ? userRaw : adminParsed?.ok ? adminRaw : "";
  if (!rawHasWidget(sourceRaw, "calculator")) {
    let calcOn = false;
    try {
      const calcRows = await sql.query<{ ui_calc_enabled: boolean | null }>(
        "select ui_calc_enabled from settings where id = 'company'",
      );
      calcOn = Boolean(calcRows[0]?.ui_calc_enabled);
    } catch {
      calcOn = false;
    }
    layout = {
      ...layout,
      widgets: layout.widgets.map((widget) => widget.id === "calculator" ? { ...widget, visible: calcOn } : widget),
    };
  }
  const source = userParsed?.ok ? "user" : adminParsed?.ok ? "admin" : "system";
  layout = overlayRoles(layout, adminParsed?.ok ? adminParsed.layout : null);
  return { layout, source, adminLayout: adminParsed?.ok ? adminParsed.layout : null };
}

export const getDashboardLayout = createServerFn({ method: "GET", name: "dashboard.getDashboardLayout" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    const stored = await readStored(sql, context.userId);
    return { ...stored, admin: isAdmin(staff), lockLayout: stored.layout.lockLayout && !isAdmin(staff) };
  });

export const saveDashboardLayout = createServerFn({ method: "POST", name: "dashboard.saveDashboardLayout" })
  .middleware([authMiddleware])
  .validator((d: { scope?: string; layout?: DashLayout; clearUser?: boolean }) => ({
    scope: d?.scope === "admin" ? "admin" as const : "user" as const,
    layout: d?.layout,
    clearUser: Boolean(d?.clearUser),
  }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    const admin = isAdmin(staff);
    if (data.scope === "admin" && !admin) throw new Error("Only an administrator can save the company dashboard.");
    const current = await readStored(sql, context.userId);
    if (data.clearUser) {
      if (isSuperAdminId(context.userId)) {
        await sql.query("update settings set dashboard_super_layout = '' where id = 'company'");
      } else {
        await sql.query("update staff_users set dashboard_layout = '' where user_id = $1", [context.userId]);
      }
      await writeAudit(sql, staff, { action: "DASHBOARD_LAYOUT", entityType: "Dashboard", notes: "Personal dashboard reset" });
      return { ok: true };
    }
    const parsed = parseDashboardLayout(JSON.stringify(data.layout || {}));
    if (!parsed.ok) throw new Error(parsed.error);
    let next = parsed.layout;
    if (data.scope !== "admin") next = overlayRoles(next, current.adminLayout);
    if (!admin && current.layout.lockLayout) {
      const incoming = new Map(next.widgets.map((widget) => [widget.id, widget]));
      next = {
        ...current.layout,
        widgets: current.layout.widgets.map((widget) => {
          const edited = incoming.get(widget.id);
          if (widget.type === "note") {
            if (!edited) return widget;
            return { ...widget, content: edited.content, note: edited.note };
          }
          if (!edited || current.layout.mandatory.includes(widget.id)) return widget;
          return { ...widget, visible: edited.visible };
        }),
      };
    }
    const json = JSON.stringify(next);
    if (data.scope === "admin") {
      await sql.query("update settings set dashboard_default_layout = $1 where id = 'company'", [json]);
    } else if (isSuperAdminId(context.userId)) {
      await sql.query("update settings set dashboard_super_layout = $1 where id = 'company'", [json]);
    } else {
      await sql.query("update staff_users set dashboard_layout = $1 where user_id = $2", [json, context.userId]);
    }
    await writeAudit(sql, staff, {
      action: "DASHBOARD_LAYOUT",
      entityType: "Dashboard",
      notes: data.scope === "admin" ? "Company dashboard saved" : "Personal dashboard saved",
    });
    return { ok: true, layout: next };
  });

// ---------------------------------------------------------------------------------------------------------------------
// Fix 123: figures for the new cards and the Attention panel. Only what the visible widgets ask for is worked out, so a dashboard
// with these widgets off does no extra work. Every figure uses the query / report code of the report its card opens.
// ---------------------------------------------------------------------------------------------------------------------

type StatsItem = { id: string; metric: StatMetric; days: number };
type StatsRequest = { items: StatsItem[]; attention: { days: number } | null };

export type DashboardStats = {
  today: string;
  fyFrom: string;
  fyTo: string;
  cells: Record<string, StatCell & { error?: string }>;
  attention: { from: string; to: string; cutoff: string; days: number; warnings: Warning[]; error?: string } | null;
};

function cleanStatsRequest(d: unknown): StatsRequest {
  const raw = (d && typeof d === "object" ? d : {}) as { items?: unknown; attention?: unknown };
  const items: StatsItem[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw.items)) {
    for (const entry of raw.items.slice(0, 20)) {
      const e = (entry && typeof entry === "object" ? entry : {}) as { id?: unknown; metric?: unknown; days?: unknown };
      const id = String(e.id || "").slice(0, 60);
      if (!id || seen.has(id) || !isStatMetric(e.metric)) continue;
      seen.add(id);
      items.push({ id, metric: e.metric, days: cleanDays(e.days) });
    }
  }
  const att = raw.attention && typeof raw.attention === "object" ? raw.attention as { days?: unknown } : null;
  return { items, attention: att ? { days: cleanDays(att.days) } : null };
}

async function companyWidgetRoles(sql: Awaited<ReturnType<typeof appSql>>) {
  const rows = await sql.query<{ dashboard_default_layout: string }>(
    "select coalesce(dashboard_default_layout,'') as dashboard_default_layout from settings where id = 'company'",
  );
  const raw = asStr(rows[0]?.dashboard_default_layout);
  const parsed = raw ? parseDashboardLayout(raw) : null;
  const source = parsed?.ok ? parsed.layout : null;
  return new Map((source ? source.widgets : SYSTEM_DASHBOARD.widgets).map((w) => [w.id, w.roles]));
}

export const getDashboardStats = createServerFn({ method: "GET", name: "dashboard.getDashboardStats" })
  .middleware([authMiddleware])
  .validator((d?: unknown) => cleanStatsRequest(d))
  .handler(async ({ data, context }): Promise<DashboardStats> => {
    const sql = await appSql();
    const staff = await ensureStaff(sql, context.userId);
    const today = new Date().toISOString().slice(0, 10);
    let fyStart: string;
    try {
      const rows = await sql.query<{ fy_start: string | null }>("select fy_start from settings where id = 'company'");
      fyStart = asStr(rows[0]?.fy_start);
    } catch {
      fyStart = "";
    }
    const fy = financialYear(today, fyStart);
    const month = monthRange(today);
    const roles = await companyWidgetRoles(sql);
    const roleOk = (id: string) => isSuperAdminId(context.userId) || widgetVisibleForRole({ roles: roles.get(id) }, staff.role);
    const can = (module: ModuleKey) => hasPerm(staff.permissions, module, "view", staff.role);

    let invoiceDue: DueReport | null = null;
    let billDue: DueReport | null = null;
    const dueInvoices = async () => invoiceDue ??= groupDueReport(await loadDueInvoiceDocs(sql), { asOf: today }, `${today} 00:00`);
    const dueBills = async () => billDue ??= groupDueReport(await loadDueBillDocs(sql), { asOf: today }, `${today} 00:00`);
    let fin: Awaited<ReturnType<typeof financialReport>> | null = null;
    const finance = async () => fin ??= await financialReport({ data: { from: fy.from, to: today } });
    const groupOf = (row: { code: string; type: string; reportGroup?: string | null }) =>
      resolvePlacement({ code: row.code, type: row.type, reportGroup: row.reportGroup }).groupId;

    const cells: DashboardStats["cells"] = {};
    for (const item of data.items) {
      const metric = item.metric;
      const empty: StatCell = { value: 0, count: 0, parties: 0, from: fy.from, to: fy.to };
      if (!roleOk(item.id) || !can(STAT_METRICS[metric].module)) {
        cells[item.id] = { ...empty, denied: true };
        continue;
      }
      try {
        if (metric === "year_sales" || metric === "year_purchases" || metric === "month_purchases") {
          const range = metric === "month_purchases" ? month : fy;
          const rows = await sql.query<{ total: number; n: number }>(
            metric === "year_sales" ? PERIOD_SALES_SQL : PERIOD_PURCHASES_SQL,
            [range.from, range.to],
          );
          cells[item.id] = { value: money(asNum(rows[0]?.total)), count: asNum(rows[0]?.n), parties: 0, from: range.from, to: range.to };
        } else if (metric === "overdue_ar" || metric === "overdue_ap") {
          const cutoff = overdueCutoff(today, item.days);
          const r = overdueOf(metric === "overdue_ar" ? await dueInvoices() : await dueBills(), cutoff);
          cells[item.id] = { ...r, from: "", to: cutoff, days: item.days };
        } else if (metric === "gross_profit" || metric === "net_profit") {
          const f = await finance();
          cells[item.id] = { value: money(metric === "gross_profit" ? f.trading.gross : f.pl.net), count: 0, parties: 0, from: fy.from, to: today };
        } else {
          const f = await finance();
          const g = groupTotal(f.balance.assets, groupOf, metric === "cash_bank" ? CASH_GROUP : INVENTORY_GROUP);
          cells[item.id] = { value: g.total, count: 0, parties: g.accounts, from: fy.from, to: today };
        }
      } catch (err) {
        cells[item.id] = { ...empty, error: err instanceof Error ? err.message : "Could not work this out" };
      }
    }

    let attention: DashboardStats["attention"] = null;
    if (data.attention && roleOk("attention")) {
      const days = data.attention.days;
      const cutoff = overdueCutoff(today, days);
      const warnings: Warning[] = [];
      let error: string | undefined;
      const add = (w: Warning) => warnings.push(w);
      try {
        if (can("reports")) {
          const f = await finance();
          const tb = buildTrialBalance(f.summary);
          if (!tb.balanced) add({ id: "tb_diff", level: "danger", count: 1, amount: Math.abs(tb.difference), parties: 0 });
          const negative = f.balance.assets.filter((row) => groupOf(row) === CASH_GROUP && row.balance < -moneyHalfUnit());
          if (negative.length) {
            add({ id: "negative_cash", level: "danger", count: negative.length, amount: money(negative.reduce((sum, row) => sum - row.balance, 0)), parties: 0 });
          }
        }
        let overSettled: Warning | null = null;
        if (can("invoices")) {
          const rep = await dueInvoices();
          if (rep.discrepancyCount) overSettled = { id: "over_settled", level: "warn", count: rep.discrepancyCount, amount: 0, parties: 0, side: "ar" };
          const o = overdueOf(rep, cutoff);
          if (o.count) add({ id: "overdue_ar", level: "warn", count: o.count, amount: o.value, parties: o.parties, days });
        }
        if (can("purchases")) {
          const rep = await dueBills();
          if (rep.discrepancyCount && !overSettled) overSettled = { id: "over_settled", level: "warn", count: rep.discrepancyCount, amount: 0, parties: 0, side: "ap" };
          else if (rep.discrepancyCount && overSettled) overSettled = { ...overSettled, count: overSettled.count + rep.discrepancyCount };
          const o = overdueOf(rep, cutoff);
          if (o.count) add({ id: "overdue_ap", level: "warn", count: o.count, amount: o.value, parties: o.parties, days });
        }
        if (overSettled) add(overSettled);
        if (isAdmin(staff) && activeEngine() === "pglite") {
          // Advice only: large books on the standard database (about 100,000 invoices or 1 GB). The size is read by the books server (cached).
          const inv = await sql.query<{ n: number }>("select count(*)::int as n from invoices").catch(() => [{ n: 0 }]);
          const bytes = await booksBytes();
          if (isLargeBooks({ invoices: asNum(inv[0]?.n), bytes })) add({ id: "large_books", level: "warn", count: asNum(inv[0]?.n), amount: Math.round(bytes / 1048576), parties: 0 });
        }
        if (can("pettyCash")) {
          // Fix 842: earlier months with petty cash expenses that were never posted to the accounts (the month journal PETTY-YYYY-MM).
          const rows = await sql.query<{ month: string; people: number; total: number }>(
            `select to_char(e.entry_date,'YYYY-MM') as month, count(distinct e.person_id)::int as people, coalesce(sum(e.amount),0) as total
             from petty_cash_entries e
             where e.kind='PAID' and not coalesce(e.purchase_bill,false) and nullif(e.excluded_reason,'') is null and e.post_id is null
               and e.entry_date < date_trunc('month', $1::date)
               and not exists(select 1 from petty_cash_posts p where p.month = to_char(e.entry_date,'YYYY-MM') and p.undone_at is null)
               and not exists(select 1 from vouchers v where v.ref_no = 'PETTY-' || to_char(e.entry_date,'YYYY-MM') and ${LIVE_VOUCHER_SQL})
             group by 1 order by 1`, [today]).catch(() => []);
          const w = pettyUnpostedWarning(rows.map((r) => ({ month: asStr(r.month), people: asNum(r.people), total: asNum(r.total) })));
          if (w) add(w);
        }
        if (can("inventory")) {
          const neg = await sql.query<{ n: number }>(
            `select count(*)::int as n from items i
             where coalesce(i.stock_qty, 0) < -0.0001 and not coalesce(i.is_service, false)
               and coalesce(i.item_kind, 'INVENTORY') not in ('SERVICE', 'EXPENSE')`,
          ).catch(() => [{ n: 0 }]);
          if (asNum(neg[0]?.n)) add({ id: "negative_stock", level: "warn", count: asNum(neg[0]?.n), amount: 0, parties: 0 });
          const prov = await sql.query<{ n: number }>(
            "select count(distinct item_id)::int as n from stock_shortages where coalesce(qty_open, 0) > 0.0001",
          ).catch(() => [{ n: 0 }]);
          if (asNum(prov[0]?.n)) add({ id: "provisional_cost", level: "warn", count: asNum(prov[0]?.n), amount: 0, parties: 0 });
        }
      } catch (err) {
        error = err instanceof Error ? err.message : "Could not check the books";
      }
      attention = { from: fy.from, to: today, cutoff, days, warnings, ...(error ? { error } : {}) };
    }
    return { today, fyFrom: fy.from, fyTo: fy.to, cells, attention };
  });
