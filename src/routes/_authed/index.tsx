import { RepeatDueNote } from "@/components/repeat-due-note";
import { DashboardFrame, DashboardTable } from "@/components/dashboard-frame";
import { HiSecDefaultBanner } from "@/components/hisec-default-banner";
import { DashboardDueCard } from "@/components/dashboard-due-card";
import { boundCompany } from "@/lib/company-binding";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Banknote, FileText, Plus, RefreshCw, Users } from "lucide-react";
import { getDashboard } from "@/lib/server/masters";
import { getDashboardLayout, getDashboardStats, saveDashboardLayout, type DashboardStats } from "@/lib/server/dashboard";
import { sanitizeNote, clampDashboard, groupDashboardSlots, isUnpaidWidget, widgetVisibleForRole, noteOptions, sanitizeUnpaid } from "@/lib/dashboard-layout";
import { cardHref, isStatMetric, warningHref, warningText, OVERDUE_DAYS_DEFAULT, type StatMetric } from "@/lib/dashboard-stats";
import { packFeatures } from "@/lib/tax/party-tax";
import { noTaxCompany, taxNameOf } from "@/lib/tax/meta";
import { formatCurrency, formatDate } from "@/lib/utils";
import { Money } from "@/components/money";
import { pettyReview } from "@/lib/server/petty-cash";
import { useApp } from "@/lib/use-app";
import { Badge, Button, Card, statusTone } from "@/components/ui";
import { useConfirmDialog } from "@/components/confirm-dialog";
import { DashboardCalc } from "@/components/dashboard-calc";
import { guardNewWindowClick } from "@/lib/doc-window";
import { TxnLink } from "@/components/doc-ref-link";
import { docWindowKey } from "@/lib/doc-ref";
import { isModuleEnabled, moduleInLicence } from "@/lib/module-flags";
import { quickButtonAllowed } from "@/lib/petty-phone";
import {
  QUICK_ACTIONS,
  SYSTEM_DASHBOARD,
  visibleQuick,
  widgetHiddenByModule,
  type DashLayout,
  type DashWidget,
} from "@/lib/dashboard-layout";
import { UnpaidDocuments } from "@/components/unpaid-dashboard";
import { DashboardReminders } from "@/components/dashboard-reminders";
import { DashboardVatQuarter } from "@/components/dashboard-vat-quarters";
import { BooksOpening, type OpeningStep } from "@/components/books-opening";
import { failedWhy } from "@/lib/opening-note";
import { listDashboardReminders, getDashboardVatQuarters } from "@/lib/server/dashboard-tasks";
import { listUnpaidPurchases, listUnpaidSales } from "@/lib/server/unpaid";
import { DASHBOARD_REFRESH_EVENT, DASHBOARD_REFRESH_KEYS, dashboardRefreshNote } from "@/lib/dashboard-refresh";
import { uaeBooksProblem } from "@/lib/tax/uae-only";
import type { ModuleKey } from "@/lib/permissions";
import { cloudRequest, peekRestorePassword, saveBackupToVault } from "@/lib/db-manage";
import { runOperation } from "@/lib/db-operation";
import { applyClientDark, CLIENT_DARK_KEY, clientDarkWanted } from "@/lib/client-theme";

export const Route = createFileRoute("/_authed/")({ component: Dashboard });

// Fix 244: once the books were prepared in this window, coming back to the dashboard does not show the opening screen again.
let booksPreparedInThisWindow = false;

function spanClass(w: number) {
  if (w >= 12) return "col-span-12";
  if (w >= 8) return "col-span-12 lg:col-span-8";
  if (w >= 6) return "col-span-12 md:col-span-6";
  if (w >= 4) return "col-span-12 sm:col-span-6 lg:col-span-4";
  return "col-span-12 sm:col-span-6 lg:col-span-3";
}

const BACKUP_STEPS = ["Reading the books", "Saving the backup"];

/** Dark switch on the Android client dashboard. Hidden on the office PC. */
function ClientDarkSwitch() {
  const [show, setShow] = useState(false);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const android = /SJMRAndroid\//.test(navigator.userAgent);
    setShow(android);
    if (!android) return;
    let stored: string | null = null;
    try { stored = localStorage.getItem(CLIENT_DARK_KEY); } catch { stored = null; }
    const dark = clientDarkWanted(navigator.userAgent, stored);
    applyClientDark(dark);
    setOn(dark);
  }, []);
  if (!show) return null;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label="Dark mode"
      className={`mt-2 inline-flex h-9 items-center gap-2 rounded-full border px-3 text-xs font-semibold ${on ? "border-primary bg-primary text-primary-fg" : "border-border bg-surface text-fg"}`}
      onClick={() => {
        const next = !on;
        setOn(next);
        try {
          if (next) localStorage.setItem(CLIENT_DARK_KEY, "1");
          else localStorage.removeItem(CLIENT_DARK_KEY);
        } catch { /* the screen still changes for this visit */ }
        applyClientDark(next);
      }}
    >
      <span className={`h-3.5 w-3.5 rounded-full ${on ? "bg-primary-fg" : "border border-border-strong bg-sunken"}`} />
      Dark
    </button>
  );
}

/** Dashboard shortcut: start the same backup as Backup now / Backup now (Cloud). The Backup page is not opened. */
async function startDashboardBackup(cloud: boolean, backupFolder: string | undefined, allowed: boolean) {
  if (!allowed) throw new Error("You do not have permission to make a backup.");
  const pw = peekRestorePassword().trim();
  return runOperation({ title: "Saving backup", steps: BACKUP_STEPS, startNow: true }, async (op) => {
    if (cloud) {
      const row = await cloudRequest({ action: "status" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (!row || row.status !== "connected") throw new Error("Google Drive is not connected.");
    }
    op.step(0);
    const saved = await saveBackupToVault(undefined, pw || undefined, backupFolder, cloud);
    const message = cloud
      ? "Backup saved. Cloud copy runs after it and does not change this result."
      : saved.folderError && saved.vaultSaved
        ? `Saved in the backup list. The folder copy failed: ${saved.folderError}`
        : saved.folderPath
          ? `Backup saved to ${saved.folderPath}${saved.encrypted ? " (encrypted)" : ""}.`
          : saved.encrypted ? "Encrypted backup saved in the backup list." : "Backup saved in the backup list.";
    op.done(message);
    return message;
  });
}

/** Fix 813: the top quick-action buttons are compact, so up to 8 fit on one or two rows. */
// Fix 816: one fixed height for every quick button, so a button never stretches to the row height.
const QUICK_BUTTON = "h-9 min-h-9 gap-1 px-2.5 text-xs";

function Dashboard() {
  const { settings, staff, can, loading } = useApp();
  const qc = useQueryClient();
  const nav = useNavigate();
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current || !staff || !settings) return;
    if (!isModuleEnabled(settings.module_flags, "pos")) return;
    if (!can("pos", "view")) return;
    let ids: string[];
    try {
      const parsed = JSON.parse(settings.pos_prefs || "{}") as { permanentUserIds?: string[] };
      ids = Array.isArray(parsed.permanentUserIds) ? parsed.permanentUserIds : [];
    } catch {
      ids = [];
    }
    if (ids.includes(staff.user_id)) {
      sent.current = true;
      void nav({ to: "/pos" });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the user, settings or navigation change
  }, [staff, settings, nav]);
  const q = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => getDashboard(),
    retry: 2,
    retryDelay: 1500,
  });
  const layoutQ = useQuery({
    queryKey: ["dashboard-layout"],
    queryFn: () => getDashboardLayout(),
  });
  const layout = layoutQ.data?.layout || SYSTEM_DASHBOARD;
  const d = q.data;
  const homeReady = q.isSuccess;
  const gap = layout.density === "compact" ? "gap-2" : layout.density === "spacious" ? "gap-6" : "gap-3";
  const actions = layout.hideQuickBar ? [] : visibleQuick(layout);
  /** Fix 813: Petty cash and Expense entry are ordinary quick buttons, shown only to users who may open them. */
  const expenseOk = moduleInLicence("expenseEntry") && isModuleEnabled(settings?.module_flags, "journals") && can("journals", "view");
  const enabled = (key: string) => isModuleEnabled(settings?.module_flags, key as ModuleKey);
  const quickModule: Record<string, ModuleKey> = {
    new_invoice: "invoices",
    receipt: "receipts",
    proforma: "proformas",
    quotation: "quotations",
    credit_note: "creditNotes",
    purchase: "purchases",
    payment: "vendorPayments",
    customer: "customers",
    vendor: "vendors",
    report: "reports",
    local_backup: "backup",
    manual_journal: "journals",
    petty_cash: "journals",
    expense_entry: "journals",
  };
  const widgets = layout.widgets.filter((widget) => widget.visible && !widgetHiddenByModule(widget, enabled) && widgetVisibleForRole(widget, staff?.role) && (!(widget.metric === "current_quarter_vat" || widget.metric === "previous_quarter_vat") || (Boolean(settings) && !uaeBooksProblem("VAT quarter cards") && can("reports", "view"))));
  // Fix 123: figures for the new cards and the Attention panel. Nothing is asked while none of those widgets is on.
  const statItems = widgets
    .filter((widget) => widget.type === "kpi" && isStatMetric(widget.metric))
    .map((widget) => ({ id: widget.id, metric: widget.metric as StatMetric, days: widget.days ?? OVERDUE_DAYS_DEFAULT }));
  const attentionWidget = widgets.find((widget) => widget.id === "attention");
  const statsRequest = { items: statItems, attention: attentionWidget ? { days: attentionWidget.days ?? OVERDUE_DAYS_DEFAULT } : null };
  const statsQ = useQuery({
    queryKey: ["dashboard-stats", JSON.stringify(statsRequest)],
    queryFn: () => getDashboardStats({ data: statsRequest }),
    enabled: homeReady && (statItems.length > 0 || Boolean(attentionWidget)),
    staleTime: 60_000,
    retry: 1,
  });
  const linkCtx = {
    gst: Boolean(packFeatures(settings?.tax_regime || "").partyState),
    reports: can("reports", "view"),
    today: new Date().toISOString().slice(0, 10),
  };
  const [booksState, setBooksState] = useState<"run" | "done" | "failed">(booksPreparedInThisWindow ? "done" : "run");
  const [hold, setHold] = useState(true);
  const [liveCard, setLiveCard] = useState<{ id: string; px: number } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState("");
  const refreshTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void import("@/lib/local-db").then((db) => db.booksReady()).then(
      () => { booksPreparedInThisWindow = true; if (live) setBooksState("done"); },
      () => { if (live) setBooksState("failed"); },
    );
    const stop = window.setTimeout(() => setHold(false), 45000);
    return () => { live = false; window.clearTimeout(stop); };
  }, []);
  const remindersOn = widgets.some((widget) => widget.id === "reminders" && widget.visible);
  const vatOn = widgets.some((widget) => (widget.metric === "current_quarter_vat" || widget.metric === "previous_quarter_vat") && widget.visible);
  const salesWidget = widgets.find((widget) => widget.id === "unpaid_sales_invoices" && widget.visible);
  const purchaseWidget = widgets.find((widget) => widget.id === "unpaid_purchase_bills" && widget.visible);
  const salesPrefs = salesWidget ? sanitizeUnpaid(salesWidget.unpaid) : null;
  const purchasePrefs = purchaseWidget ? sanitizeUnpaid(purchaseWidget.unpaid) : null;
  const remindersQ = useQuery({ queryKey: ["dashboard-reminders"], queryFn: () => listDashboardReminders(), enabled: homeReady && remindersOn });
  const vatQ = useQuery({ queryKey: ["dashboard-vat-quarters"], queryFn: () => getDashboardVatQuarters(), enabled: homeReady && vatOn, staleTime: 30000 });
  const salesQ = useQuery({
    queryKey: ["unpaid-sales", 1, salesPrefs?.visibleRows, salesWidget?.sort || "oldest", salesPrefs?.sortKey, salesPrefs?.sortDir],
    queryFn: () => listUnpaidSales({ data: { page: 1, pageSize: salesPrefs!.visibleRows, sort: (salesWidget?.sort === "newest" ? "newest" : "oldest"), sortKey: salesPrefs!.sortKey, sortDir: salesPrefs!.sortDir } }),
    enabled: homeReady && Boolean(salesPrefs) && can("invoices", "view"),
  });
  const purchaseQ = useQuery({
    queryKey: ["unpaid-purchases", 1, purchasePrefs?.visibleRows, purchaseWidget?.sort || "oldest", purchasePrefs?.sortKey, purchasePrefs?.sortDir],
    queryFn: () => listUnpaidPurchases({ data: { page: 1, pageSize: purchasePrefs!.visibleRows, sort: (purchaseWidget?.sort === "newest" ? "newest" : "oldest"), sortKey: purchasePrefs!.sortKey, sortDir: purchasePrefs!.sortDir } }),
    enabled: homeReady && Boolean(purchasePrefs) && can("purchases", "view"),
  });
  const settled = (pending: boolean, failed: boolean) => (failed ? "failed" : pending ? "run" : "done") as OpeningStep["state"];
  const steps: OpeningStep[] = [
    { label: "Preparing the books", state: booksState === "run" ? "run" : booksState === "failed" ? "failed" : "done" },
    { label: "Company settings", state: settled(loading, false) },
    { label: "Dashboard figures", state: settled(q.isPending, q.isError), detail: failedWhy(q.error) },
    { label: "Dashboard layout", state: settled(layoutQ.isPending, layoutQ.isError), detail: failedWhy(layoutQ.error) },
  ];
  if (statItems.length > 0 || attentionWidget) steps.push({ label: "Card totals", state: settled(statsQ.isPending, statsQ.isError), detail: failedWhy(statsQ.error) });
  if (remindersOn) steps.push({ label: "Reminders", state: settled(remindersQ.isPending, remindersQ.isError), detail: failedWhy(remindersQ.error) });
  if (vatOn) steps.push({ label: "VAT quarters", state: settled(vatQ.isPending, vatQ.isError), detail: failedWhy(vatQ.error) });
  if (salesPrefs && can("invoices", "view")) steps.push({ label: "Unpaid sales", state: settled(salesQ.isPending, salesQ.isError), detail: failedWhy(salesQ.error) });
  if (purchasePrefs && can("purchases", "view")) steps.push({ label: "Unpaid purchases", state: settled(purchaseQ.isPending, purchaseQ.isError), detail: failedWhy(purchaseQ.error) });
  // Every pending step is loading at the same time (the queries run together), so every one of them says "Loading".
  for (const step of steps) if (step.state === "wait") step.state = "run";
  const retryFailed = () => {
    for (const query of [q, layoutQ, statsQ, remindersQ, vatQ, salesQ, purchaseQ]) if (query.isError) void query.refetch();
  };
  const failedSteps = steps.filter((step) => step.state === "failed" && step.label !== "Preparing the books");
  const opening = hold && steps.some((step) => ["Preparing the books", "Company settings", "Dashboard figures", "Dashboard layout"].includes(step.label) && (step.state === "run" || step.state === "wait"));
  useEffect(() => {
    if (!liveCard) return;
    const saved = sanitizeUnpaid(layout.widgets.find((widget) => widget.id === liveCard.id)?.unpaid).cardPx;
    if (saved === liveCard.px) setLiveCard(null);
  }, [layout, liveCard]);
  const shownCardPx = (widget: DashWidget) => (liveCard?.id === widget.id ? liveCard.px : sanitizeUnpaid(widget.unpaid).cardPx);
  const widgetCell = (widget: DashWidget, shared: boolean) => {
    const storageKey = JSON.stringify(["sjmr-dash-size-v1",boundCompany(),staff?.user_id || staff?.id,widget.id]);
    const px = isUnpaidWidget(widget.id) ? shownCardPx(widget) : 0;
    const defaultWidth = widget.type === "calc"
      ? settings?.ui_calc_size === "large" ? 6 : settings?.ui_calc_size === "small" ? 3 : 4
      : widget.w;
    const className = spanClass(shared && defaultWidth < 12 ? 6 : defaultWidth);
    const style = px > 0 ? { width: px } : undefined;
    return (
      <DashboardFrame key={storageKey} storageKey={storageKey} title={widget.title} locked={!layoutQ.data || layoutQ.data.lockLayout} ownWidth={isUnpaidWidget(widget.id) && !widget.dueView} columns={widget.type === "table" || widget.id === "pdc_summary"} className={className} style={style}>
        {widget.type === "calc" ? <DashboardCalc size={settings?.ui_calc_size || "medium"}/> :
        <Widget widget={widget} d={d!} layout={layout} locked={Boolean(layoutQ.data?.lockLayout)} onRetry={() => q.refetch()} stats={statsQ.data} statsBusy={statsQ.isLoading} statsFailed={statsQ.isError} linkCtx={linkCtx} onLiveCard={setLiveCard} />}
      </DashboardFrame>
    );
  };
  const refreshCards = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshNote("Refreshing…");
    window.dispatchEvent(new Event(DASHBOARD_REFRESH_EVENT));
    try {
      await Promise.all(DASHBOARD_REFRESH_KEYS.map((key) => qc.invalidateQueries({ queryKey: [key] })));
      const failed = DASHBOARD_REFRESH_KEYS.some((key) => qc.getQueryCache().findAll({ queryKey: [key] }).some((query) => query.getObserversCount() > 0 && query.state.status === "error"));
      setRefreshNote(dashboardRefreshNote(failed));
    } catch {
      setRefreshNote("Some cards could not refresh");
    } finally {
      setRefreshing(false);
      window.clearTimeout(refreshTimer.current);
      refreshTimer.current = window.setTimeout(() => setRefreshNote(""), 2500);
    }
  };
  if (opening) return <BooksOpening steps={steps} onRetry={retryFailed} />;

  return (
    <div className={`sjmr-dashboard ${layout.density === "spacious" ? "space-y-8" : "space-y-6"}`}>
      {failedSteps.length > 0 ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger/40 bg-danger/5 px-4 py-2 text-sm">
          <span>Some figures could not load: {failedSteps.map((step) => step.label).join(", ")}.</span>
          <Button type="button" variant="secondary" onClick={retryFailed}>Try again</Button>
        </div>
      ) : null}
      <HiSecDefaultBanner />
      <RepeatDueNote />
      <div className="dashboard-heading flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-semibold">{layout.title || "Books at a glance"}</h1>
          <p className="text-sm text-muted">
            {layout.showCompany === false ? layout.subtitle : settings?.company_name || layout.subtitle || "Offline books on this computer"}
          </p>
          <ClientDarkSwitch />
        </div>
        <div className="flex flex-wrap items-center gap-1.5" data-quick-bar="">
          {actions.map((action) => {
            const meta = QUICK_ACTIONS.find((item) => item.id === action.id);
            const mod = quickModule[action.id];
            if (!meta || (mod && !enabled(mod))) return null;
            if (!quickButtonAllowed(action.id, { expenseEntry: expenseOk, pettyCash: can("pettyCash", "view") })) return null;
            const backup = action.id === "local_backup";
            if (backup) {
              return (
                <Button key={action.id} type="button" variant="secondary" className={QUICK_BUTTON} disabled={!can("backup", "add")} onClick={() => {
                  void startDashboardBackup(false, settings?.backup_folder, can("backup", "add")).catch(() => undefined);
                }}>
                  {meta.label}
                </Button>
              );
            }
            return (
              <a key={action.id} className="inline-flex" href={meta.to} onClick={(e) => { if (meta.fresh) guardNewWindowClick(e, meta.to, `sjmr_${meta.id}`, meta.label); }}>
                <Button type="button" variant={action.id === "new_invoice" ? "primary" : "secondary"} className={QUICK_BUTTON}>
                  {action.id === "new_invoice" ? <Plus className="h-4 w-4" /> : null} {meta.label}
                </Button>
              </a>
            );
          })}
          {layout.showRefresh !== false ? (
            <span className="inline-flex items-center gap-2">
              <span role="status" aria-live="polite" className="text-xs text-muted">{refreshNote}</span>
              <Button
                variant="secondary"
                type="button"
                className="h-9 min-h-9 w-9 px-0"
                aria-label={refreshing ? "Refreshing dashboard" : "Refresh all dashboard cards"}
                title="Refresh all cards"
                aria-busy={refreshing}
                disabled={refreshing}
                onClick={() => void refreshCards()}
              >
                <RefreshCw className={`h-4 w-4 ${refreshing ? "motion-safe:animate-spin" : ""}`} />
              </Button>
            </span>
          ) : null}
        </div>
      </div>


      {layoutQ.isError ? (
        <Card>
          <p className="text-sm font-medium text-danger">Unable to load note — Retry</p>
          <Button type="button" className="mt-3" onClick={() => layoutQ.refetch()}>Retry</Button>
        </Card>
      ) : null}

      {!d ? (
        <div className="space-y-3">
          {q.isError ? (
            <Card>
              <div className="text-sm font-medium text-danger">Unable to load — Retry</div>
              <p className="mt-1 text-sm text-muted">{q.error instanceof Error ? q.error.message : "Unknown error"}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button type="button" onClick={() => q.refetch()}>Retry</Button>
                <a href="/login"><Button type="button" variant="secondary">Sign in as admin</Button></a>
              </div>
            </Card>
          ) : (
            <p className="text-sm text-muted">Opening the books on this computer…</p>
          )}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[1, 2, 3, 4].map((i) => <div key={i} className="h-28 animate-pulse rounded-xl bg-sunken" />)}
          </div>
          {!layoutQ.isError ? (
            <div className={`dashboard-flow flex flex-wrap items-start ${gap}`} data-dash-row>
              {layout.widgets.filter((widget) => widget.visible && !widgetHiddenByModule(widget, enabled) && (widget.type === "note" || widget.type === "calc" || widget.id === "reminders") && widgetVisibleForRole(widget, staff?.role)).map((widget) => widgetCell(widget, false))}
            </div>
          ) : null}
        </div>
      ) : widgets.length === 0 ? (
        <Card>
          <p className="text-sm">No dashboard widgets are turned on.</p>
          <Link to="/dashboard-settings" className="mt-3 inline-flex text-sm text-primary">Add widget</Link>
        </Card>
      ) : (
        <>
          <div className={`dashboard-flow flex flex-wrap items-start ${gap}`} data-dash-row>
            {groupDashboardSlots(widgets).flatMap((slot) => slot.kind === "unpaid-pair"
              ? slot.widgets.map((widget) => widgetCell(widget, true))
              : [widgetCell(slot.widget, false)])}
          </div>
          {layout.footer.note ? <p className="text-xs text-muted">{layout.footer.note}</p> : null}
        </>
      )}
    </div>
  );
}

function cashLine(d: DashboardData) {
  const entries = Object.entries(d.today.cashByAccount);
  if (!entries.length) return null;
  return <div className="mt-4 text-xs text-muted">Cash today: {entries.map(([k, v]) => `${k} ${formatCurrency(v)}`).join(" · ")}</div>;
}

type DashboardData = NonNullable<Awaited<ReturnType<typeof getDashboard>>>;

type LinkCtx = { gst: boolean; reports: boolean; today: string };
type StatsProps = { stats: DashboardStats | undefined; statsBusy: boolean; statsFailed: boolean; linkCtx: LinkCtx };

function Widget({ widget, d, layout, locked, onRetry, stats, statsBusy, statsFailed, linkCtx, onLiveCard }: { widget: DashWidget; d: DashboardData; layout: DashLayout; locked: boolean; onRetry: () => void; onLiveCard?: (next: { id: string; px: number } | null) => void } & StatsProps) {
  const {can} = useApp();
  if (widget.id === "reminders") return <DashboardReminders title={widget.title} />;
  if (widget.type === "note") return <NoteWidget widget={widget} layout={layout} locked={locked} />;
  if (!d) return <Card><p className="text-sm">Unable to load — Retry</p><Button type="button" onClick={onRetry}>Retry</Button></Card>;
  if (widget.metric === "current_quarter_vat" || widget.metric === "previous_quarter_vat") return <DashboardVatQuarter side={widget.metric === "current_quarter_vat" ? "current" : "previous"} title={widget.title} />;
  if (widget.type === "kpi") return <Kpi widget={widget} d={d} stats={stats} statsBusy={statsBusy} statsFailed={statsFailed} linkCtx={linkCtx} />;
  if (widget.id === "attention") return <AttentionPanel widget={widget} stats={stats} statsBusy={statsBusy} statsFailed={statsFailed} linkCtx={linkCtx} />;
  if (widget.id === "recent_invoices") return <RecentInvoices d={d} rows={widget.rows || 8} title={widget.title} />;
  if (widget.dueView && can("reports","view") && can(widget.id.includes("sales") ? "invoices" : "purchases","view")) return <DashboardDueCard widget={widget} locked={locked}/>;
  if (widget.id.startsWith("due_")) return <Card>Due report access required.</Card>;
  if (widget.id === "unpaid_sales_invoices" || widget.id === "unpaid_purchase_bills") {
    const table = (
      <UnpaidDocuments
        side={widget.id === "unpaid_sales_invoices" ? "sales" : "purchases"}
        title={widget.title}
        widgetId={widget.id}
        layout={layout}
        locked={locked}
        sort={widget.sort === "newest" ? "newest" : "oldest"}
        onLiveCard={onLiveCard}
      />
    );
    return can("reports","view") ? <DashboardDueCard widget={widget} locked={locked}>{table}</DashboardDueCard> : table;
  }
  if (widget.id === "recent_receipts") return <RecentReceipts d={d} rows={widget.rows || 8} title={widget.title} />;
  if (widget.id === "pdc_summary") return <Pdc d={d} horizon={widget.horizon || 7} title={widget.title} />;
  if (widget.id === "shortcuts") return <Shortcuts widget={widget} d={d} layout={layout} />;
  return <Card><p className="text-sm">Unable to load — Retry</p><Button type="button" onClick={onRetry}>Retry</Button></Card>;
}

const NOTE_SIZE_CLASS = { small: "text-xs", normal: "text-sm", large: "text-base" } as const;
const NOTE_TINT_CLASS = { none: "", yellow: "bg-warn-bg", green: "bg-success-bg", red: "bg-danger-bg" } as const;

function NoteWidget({ widget, layout, locked }: { widget: DashWidget; layout: DashLayout; locked: boolean }) {
  const opts = noteOptions(widget);
  const [text, setText] = useState(widget.content || widget.note || "");
  const [warn, setWarn] = useState("");
  const [toast, setToast] = useState("");
  const [ask, setAsk] = useState(false);
  const [removed, setRemoved] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const toastTimer = useRef<number | undefined>(undefined);
  const textRef = useRef(text);
  const dirty = useRef(false);
  useEffect(() => {
    if (dirty.current) return;
    const next = widget.content || widget.note || "";
    textRef.current = next;
    setText(next);
  }, [widget.content, widget.note, widget.id]);

  const persist = (value: string) => {
    const next = clampDashboard({
      ...layout,
      widgets: layout.widgets.map((item) => item.id === widget.id ? { ...item, content: value, note: value, visible: true } : item),
    });
    return saveDashboardLayout({ data: { scope: "user", layout: next } }).then((row) => {
      if (textRef.current === value) dirty.current = false;
      return row;
    });
  };

  const onType = (raw: string) => {
    const clean = sanitizeNote(raw, opts.maxChars);
    dirty.current = true;
    textRef.current = clean.text;
    setText(clean.text);
    setWarn(clean.truncated ? `This note stops at ${opts.maxChars} characters.` : "");
    if (clean.truncated) {
      setToast(`This note stops at ${opts.maxChars} characters.`);
      window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setToast(""), 2500);
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void persist(clean.text).then(() => {
        if (textRef.current === clean.text && !clean.truncated) setWarn("");
      }).catch(() => setWarn("Note not saved — Retry"));
    }, 800);
  };

  const flush = () => {
    window.clearTimeout(timer.current);
    const value = textRef.current;
    void persist(value).then(() => {
      if (textRef.current === value) setWarn((prev) => prev.startsWith("Note not saved") ? "" : prev);
    }).catch(() => setWarn("Note not saved — Retry"));
  };

  const remove = async () => {
    const widgets = widget.id.startsWith("custom_note_")
      ? layout.widgets.filter((item) => item.id !== widget.id)
      : layout.widgets.map((item) => item.id === widget.id ? { ...item, visible: false, content: "", note: "" } : item);
    try {
      await saveDashboardLayout({ data: { scope: "user", layout: clampDashboard({ ...layout, widgets }) } });
      setRemoved(true);
      setAsk(false);
    } catch {
      setWarn("Note not saved — Retry");
      setAsk(false);
    }
  };

  const askRef = useRef<HTMLDivElement>(null);
  useConfirmDialog(ask, askRef, {
    onConfirm: () => { void remove(); },
    onCancel: () => setAsk(false),
  });

  if (removed) return null;
  return (
    <Card className={`flex h-full flex-col ${NOTE_TINT_CLASS[opts.tint]}`}>
      <div className="mb-2 flex items-center justify-between gap-2">
        {opts.showTitle ? <h2 className="text-sm font-semibold">{widget.title || "Note"}</h2> : <span />}
        {locked ? null : (
          <button type="button" className="text-xs text-muted hover:text-danger" onClick={() => setAsk(true)} aria-label="Remove note">Remove</button>
        )}
      </div>
      <textarea
        className={`w-full flex-1 resize-none overflow-y-auto bg-transparent leading-normal outline-none ${NOTE_SIZE_CLASS[opts.textSize]}`}
        style={{ minHeight: `calc(${opts.lines} * 1.5em)` }}
        rows={opts.lines}
        placeholder="Click here to type a note..."
        value={text}
        maxLength={opts.maxChars + 200}
        onChange={(e) => onType(e.target.value)}
        onBlur={flush}
      />
      {toast ? <div className="fixed bottom-4 right-4 z-50 rounded-md bg-ink px-3 py-2 text-sm text-white shadow">{toast}</div> : null}
      {warn ? (
        <p className="mt-1 text-xs text-danger">
          {warn}{" "}
          {warn.startsWith("Note not saved") ? (
            <button type="button" className="underline" onClick={() => void persist(text).then(() => setWarn("")).catch(() => setWarn("Note not saved — Retry"))}>Retry</button>
          ) : null}
        </p>
      ) : null}
      {ask ? (
        <div ref={askRef} className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" data-sjmr-confirm="">
          <Card className="w-full max-w-sm space-y-3" role="dialog" aria-modal="true">
            <p className="text-sm">Remove this note? This cannot be undone.</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" data-dialog-cancel="" onClick={() => setAsk(false)}>Cancel</Button>
              <Button type="button" variant="danger" data-dialog-confirm="" onClick={() => void remove()}>Remove</Button>
            </div>
          </Card>
        </div>
      ) : null}
    </Card>
  );
}

function Kpi({ widget, d, stats, statsBusy, statsFailed, linkCtx }: { widget: DashWidget; d: DashboardData } & StatsProps) {
  const metric = widget.metric;
  const cell = stats?.cells[widget.id];
  const fromStats = isStatMetric(metric);
  const value = fromStats ? cell?.value ?? 0
    : metric === "today_sales" ? d.today.sales
    : metric === "today_receipts" ? d.today.receipts
    : metric === "outstanding_ar" ? d.outstanding.total
    : metric === "month_sales" ? d.month.sales
    : metric === "cash_today" ? Object.values(d.today.cashByAccount).reduce((s, n) => s + n, 0)
    : metric === "month_vat" ? d.month.vat
    : metric === "outstanding_ap" ? d.outstandingAp?.total || 0
    : 0;
  const days = widget.days ?? OVERDUE_DAYS_DEFAULT;
  const sub = metric === "today_sales" ? `${d.today.invoiceCount} invoice(s)`
    : metric === "today_receipts" ? `${d.today.receiptCount} receipt(s)`
    : metric === "outstanding_ar" ? `${d.outstanding.customersWithBalance} customers`
    : metric === "month_sales" ? (noTaxCompany() ? "This month" : <>{taxNameOf()} <Money value={d.month.vat} role="screen" /></>)
    : metric === "outstanding_ap" ? `${d.outstandingAp?.vendorsWithBalance || 0} vendors`
    : metric === "year_sales" ? `${cell?.count ?? 0} invoice(s) · ${cell ? `${formatDate(cell.from)} – ${formatDate(cell.to)}` : ""}`
    : metric === "year_purchases" || metric === "month_purchases" ? `${cell?.count ?? 0} bill(s) · ${cell ? `${formatDate(cell.from)} – ${formatDate(cell.to)}` : ""}`
    : metric === "overdue_ar" ? `${cell?.count ?? 0} invoice(s) · ${cell?.parties ?? 0} customer(s) older than ${days} days`
    : metric === "overdue_ap" ? `${cell?.count ?? 0} bill(s) · ${cell?.parties ?? 0} vendor(s) older than ${days} days`
    : metric === "gross_profit" || metric === "net_profit" ? (cell ? `${formatDate(cell.from)} – ${formatDate(cell.to)}` : "")
    : metric === "cash_bank" ? `${cell?.parties ?? 0} account(s) as at today`
    : metric === "stock_value" ? `Inventory accounts as at today`
    : "";
  const to = cardHref(metric || "", linkCtx, cell);
  const overdue = metric === "overdue_ar" || metric === "overdue_ap";
  const warn = widget.threshold != null ? value > widget.threshold : overdue && value > 0;
  const text = fromStats && !cell
    ? statsFailed ? "—" : statsBusy ? "…" : "—"
    : cell?.denied ? "No access"
    : cell?.error ? "—"
    : <Money value={value} role="screen" />;
  const muted = fromStats && (!cell || cell.denied || Boolean(cell.error));
  return (
    <a href={to} className="block h-full" title={cell?.error || undefined}>
      <Card className={warn ? "h-full border-danger" : "h-full"}>
        <div className="text-xs uppercase tracking-wide text-muted">{widget.title}</div>
        <div className={`mt-1 font-display text-2xl font-semibold tabular-nums ${warn ? "text-danger" : muted ? "text-muted" : ""}`}>{text}</div>
        <div className="text-xs text-muted">{cell?.error ? "Could not work this out. Open the report." : sub}</div>
      </Card>
    </a>
  );
}

const WARN_CLASS = { danger: "border-danger bg-danger-bg text-danger", warn: "border-border bg-warn-bg text-warn" } as const;

function AttentionPanel({ widget, stats, statsBusy, statsFailed, linkCtx }: { widget: DashWidget } & StatsProps) {
  const {can} = useApp();
  const today = linkCtx.today;
  const petty = useQuery({queryKey:["petty-review","dashboard",today],enabled:can("pettyCash","view"),retry:false,staleTime:60000,
    queryFn:()=>pettyReview({data:{month:today.slice(0,7),personId:"",today}})});
  const att = stats?.attention;
  const rows = att?.warnings || [];
  return (
    <Card className="h-full">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">{widget.title || "Attention"}</h2>
        {att ? <span className="text-[11px] text-muted">Older than {att.days} days · as at {formatDate(stats?.today || linkCtx.today)}</span> : null}
      </div>
      {petty.data?.warnings.map((w,i)=><p className="mb-2 text-sm text-danger" key={i}>Petty cash · {w}</p>)}
      {!att ? (
        <p className="text-sm text-muted">{statsFailed ? "Could not check the books. Use refresh." : statsBusy ? "Checking the books…" : "—"}</p>
      ) : att.error ? (
        <p className="text-sm text-danger">{att.error}</p>
      ) : rows.length === 0 && petty.data?.warnings.length ? null : rows.length === 0 ? (
        <p className="rounded-md bg-success-bg px-3 py-2 text-sm text-success">Nothing needs attention.</p>
      ) : (
        <ul className="space-y-1.5">
          {rows.map((w) => (
            <li key={w.id}>
              <a href={warningHref(w, att)} className={`flex items-start justify-between gap-3 rounded-md border px-3 py-2 text-sm hover:opacity-90 ${WARN_CLASS[w.level]}`}>
                <span>{warningText(w, formatCurrency)}</span>
                <ArrowRight className="mt-0.5 h-4 w-4 shrink-0" />
              </a>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function RecentInvoices({ d, rows, title }: { d: DashboardData; rows: number; title: string }) {
  return (
    <Card className="h-full">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">{title}</h2>
        <Link to="/invoices" className="text-xs text-primary">View all</Link>
      </div>
      <DashboardTable headings={["No","Date","Customer","Total","Status"]}>
            {d.recentInvoices.slice(0, rows).map((i) => (
              <tr key={i.id} className="border-t border-border">
                <td data-label="No" className="py-2">
                  <TxnLink to="/invoices/$id" params={{ id: i.id }} href={`/invoices/${i.id}`} windowKey={docWindowKey("Invoice", i.id)} title="Open invoice" className="font-medium text-primary">{i.invoiceNo}</TxnLink>
                </td>
                <td data-label="Date" className="whitespace-nowrap">{formatDate(i.date)}</td>
                <td data-label="Customer" className="is-name" title={i.customer.name}>{i.customer.name}</td>
                <td data-label="Total" className="is-money text-right"><Money value={i.total} role="screen" /></td>
                <td data-label="Status"><Badge tone={statusTone(i.status)}>{i.status.replace("_", " ")}</Badge></td>
              </tr>
            ))}
      </DashboardTable>
    </Card>
  );
}

function RecentReceipts({ d, rows, title }: { d: DashboardData; rows: number; title: string }) {
  return (
    <Card className="h-full">
      <h2 className="mb-3 text-sm font-semibold">{title}</h2>
      <DashboardTable headings={["Receipt","Customer","Amount"]}>
        {d.recentReceipts.slice(0,rows).map(r=><tr key={r.id}><td>{r.receiptNo}</td><td>{r.customer.name}</td><td><Money value={r.amount} role="screen"/></td></tr>)}
      </DashboardTable>
    </Card>
  );
}

function withinDays(date: string, days: number) {
  const t = new Date(date).getTime();
  if (!Number.isFinite(t)) return true;
  return t <= Date.now() + days * 86400000;
}

function Pdc({ d, horizon, title }: { d: DashboardData; horizon: number; title: string }) {
  const recv = (d.pdc?.receivableNext || []).filter((r) => withinDays(r.chequeDate, horizon));
  const pay = (d.pdc?.payableNext || []).filter((r) => withinDays(r.chequeDate, horizon));
  return (
    <Card className="h-full">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold">{title || "PDC Summary"}</h2>
        <Link to="/pdc" className="text-xs text-primary">Open register</Link>
      </div>
      <p className="mb-2 text-[11px] text-muted">Showing cheques inside {horizon} days.</p>
      <div className="mb-3 flex flex-wrap gap-2 text-[11px]">
        {(d.pdc?.dueSoon || 0) > 0 ? <span className="rounded-full bg-warn-bg px-2 py-0.5 font-medium text-warn">{d.pdc?.dueSoon} due soon</span> : null}
        {(d.pdc?.overdue || 0) > 0 ? <span className="rounded-full bg-danger-bg px-2 py-0.5 font-medium text-danger">{d.pdc?.overdue} overdue</span> : null}
        {(d.pdc?.dueSoon || 0) === 0 && (d.pdc?.overdue || 0) === 0 ? <span className="text-muted">No pending cheques due</span> : null}
      </div>
      <Side label="PDC Receivable (Next 5 to clear)" rows={recv} />
      <Side label="PDC Payable (Next 5 to clear)" rows={pay} />
    </Card>
  );
}

function Side({ label, rows }: { label: string; rows: { id: string; partyName: string; chequeDate: string; amount: number }[] }) {
  return (
    <div className="mb-3">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</div>
      {rows.length ? (
        <DashboardTable name={label} headings={["Party","Cheque date","Amount"]}>
          {rows.map(r=><tr key={r.id}><td><Link to="/pdc">{r.partyName}</Link></td><td>{formatDate(r.chequeDate)}</td><td><Money value={r.amount} role="screen"/></td></tr>)}
        </DashboardTable>
      ) : <p className="mt-1 text-xs text-muted">None pending</p>}
    </div>
  );
}

function Shortcuts({ widget, d, layout }: { widget: DashWidget; d: DashboardData; layout: DashLayout }) {
  const icons = { new_invoice: FileText, customer: Users, receipt: Banknote, report: ArrowRight } as const;
  const ids = widget.actions?.length ? widget.actions : ["new_invoice", "customer", "receipt", "report"];
  return (
    <Card className="h-full">
      <h2 className="mb-3 text-sm font-semibold">{widget.title}</h2>
      <div className="grid grid-cols-2 gap-2">
        {ids.map((id) => {
          const meta = QUICK_ACTIONS.find((item) => item.id === id);
          if (!meta) return null;
          const Icon = icons[id as keyof typeof icons] || ArrowRight;
          return <Quick key={id} to={meta.to} icon={Icon} label={meta.id === "new_invoice" ? "Tax invoice" : meta.label} fresh={meta.fresh} />;
        })}
      </div>
      {layout.footer.showCashToday ? cashLine(d) : null}
      {layout.footer.note ? <p className="mt-2 text-xs text-muted">{layout.footer.note}</p> : null}
    </Card>
  );
}

function Quick({ to, icon: Icon, label, fresh }: { to: string; icon: typeof FileText; label: string; fresh: boolean }) {
  return (
    <a href={to} className="flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm hover:bg-sunken" onClick={(event) => {
      if (!fresh) return;
      guardNewWindowClick(event, to, `sjmr_${to.replace(/[^A-Za-z0-9]+/g, "_")}`, label);
    }}>
      <Icon className="h-4 w-4 text-primary" /> {label}
    </a>
  );
}

