import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card, Field, Input, Textarea } from "@/components/ui";
import { useApp } from "@/lib/use-app";
import { NumberBox } from "@/components/number-box";
import { SaveBar, useAutoSave } from "@/components/auto-save";
import { confirmChoice } from "@/components/confirm-dialog";
import { sameSettingValue } from "@/lib/settings-save";
import { SETTINGS_CARD, askDiscard, useSettingsCardGuard } from "@/lib/unsaved";
import { getDashboardLayout, saveDashboardLayout } from "@/lib/server/dashboard";
import { saveSettings } from "@/lib/server/masters";
import {
  ASSIGNABLE_DASH_ROLES, NOTE_CHARS, NOTE_LINES, NOTE_TEXT_SIZES, NOTE_TINTS, QUICK_ACTIONS, QUICK_LIMIT, SYSTEM_DASHBOARD, cleanRoles, clampDashboard, noteOptions, parseDashboardLayout,
  type DashLayout, type DashWidget,
} from "@/lib/dashboard-layout";
import { OVERDUE_DAYS_MAX } from "@/lib/dashboard-stats";
import { isModuleEnabled } from "@/lib/module-flags";
import type { ModuleKey } from "@/lib/permissions";
import { DashboardReminderSettings } from "@/components/dashboard-reminders";
import { DashboardVatSettings } from "@/components/dashboard-vat-quarters";
import { uaeBooksProblem } from "@/lib/tax/uae-only";

export const Route = createFileRoute("/_authed/dashboard-settings")({ component: Page });

const TABS = ["Layout", "Header", "Quick actions", "KPI cards", "Reminders", "VAT quarters", "Tables", "Notes", "Footer", "Admin", "Reset"] as const;

function Page() {
  const { settings, staff, refresh, can } = useApp();
  const uaeVat = Boolean(settings) && !uaeBooksProblem("VAT quarter cards") && can("reports", "view");
  const countryWidget = (widget: DashWidget) => !(widget.metric === "current_quarter_vat" || widget.metric === "previous_quarter_vat") || uaeVat;
  const admin = staff?.role === "ADMIN" || staff?.role === "SUPERADMIN";
  const [tab, setTab] = useState<(typeof TABS)[number]>("Layout");
  const [locked, setLocked] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [jsonText, setJsonText] = useState("");
  const [dragId, setDragId] = useState("");

  // Fix 927: your own dashboard saves by itself. The company default (Admin tab) keeps its button: it is for everybody and takes the whole layout.
  const { saver, change, area } = useAutoSave("dashboard-settings", {
    batches: (keys) => [keys],
    send: async (_keys, values) => {
      const next = clampDashboard(values as unknown as DashLayout);
      const row = await saveDashboardLayout({ data: { scope: "user", layout: next } });
      return { ...(row.layout || next) };
    },
  });
  const layout = { ...SYSTEM_DASHBOARD, ...saver.values } as DashLayout;
  const [companyChanged, setCompanyChanged] = useState(false);
  const read = useCallback(async () => {
    try {
      const row = await getDashboardLayout();
      saver.load({ ...row.layout });
      setLocked(row.lockLayout);
      setCompanyChanged(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not load dashboard settings");
    }
  }, [saver]);
  useEffect(() => void read(), [read]);

  const setLayout = (to: DashLayout | ((prev: DashLayout) => DashLayout)) => {
    const next = { ...(typeof to === "function" ? to(layout) : to) } as unknown as Record<string, unknown>;
    if (tab === "Admin") {
      saver.accept(next);
      setCompanyChanged(true);
      return;
    }
    const from = layout as unknown as Record<string, unknown>;
    change(Object.fromEntries(Object.entries(next).filter(([key, value]) => !sameSettingValue(value, from[key]))), { at: "layout" });
  };
  const saveCompany = async (): Promise<boolean> => {
    setErr("");
    setMsg("");
    try {
      const next = clampDashboard(layout);
      const row = await saveDashboardLayout({ data: { scope: "admin", layout: next } });
      saver.load({ ...(row.layout || next) });
      setCompanyChanged(false);
      setMsg("Company default saved.");
      return true;
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save");
      return false;
    }
  };
  useSettingsCardGuard("dashboard-company", companyChanged, saveCompany);
  const openTab = async (name: (typeof TABS)[number]) => {
    if (name === tab || !(await askDiscard("leave", `${SETTINGS_CARD}dashboard-company`))) return;
    if (companyChanged) await read();
    else await saver.settle();
    if (name === "Reset") {
      setJsonText(JSON.stringify({ ...SYSTEM_DASHBOARD, ...saver.values }, null, 2));
    }
    setMsg("");
    setTab(name);
  };
  const toStandard = async () => {
    if (await confirmChoice("Put your dashboard back to the standard one? Notes you added are removed from it.", { title: "Standard dashboard", confirmLabel: "Use the standard dashboard", cancelLabel: "Cancel" })) setLayout(SYSTEM_DASHBOARD);
  };

  const setWidget = (id: string, patch: Partial<DashWidget>) => {
    setLayout((prev) => clampDashboard({
      ...prev,
      widgets: prev.widgets.map((widget) => widget.id === id ? { ...widget, ...patch } : widget),
    }));
  };

  const move = (id: string, dir: -1 | 1) => {
    setLayout((prev) => {
      const widgets = [...prev.widgets];
      const index = widgets.findIndex((widget) => widget.id === id);
      let next = index + dir;
      while (next >= 0 && next < widgets.length && !countryWidget(widgets[next])) next += dir;
      if (index < 0 || next < 0 || next >= widgets.length) return prev;
      const [item] = widgets.splice(index, 1);
      widgets.splice(next, 0, item);
      return clampDashboard({ ...prev, widgets });
    });
  };

  const numberField = (label: string, value: number, min: number, max: number, apply: (n: number) => void) => (
    <Field label={`${label} (${min}–${max})`}>
      <NumberBox min={min} max={max} value={value} onValue={(n) => apply(Math.max(min, Math.min(max, Math.round(n))))} />
    </Field>
  );

  return (
    <div className="mx-auto max-w-4xl space-y-4" {...area}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-display text-2xl font-semibold">Dashboard</h1>
        <Link to="/" className="text-sm text-primary">Back to dashboard</Link>
      </div>
      <p className="text-sm text-muted">This changes only what the dashboard shows. It does not change invoices, journals, stock or VAT. Every change saves by itself.</p>
      <SaveBar saver={saver} note />
      {locked && !admin ? <Alert tone="warn">The administrator locked the layout. You can hide widgets that are not mandatory. You can still type in a note, but you cannot move, resize, or delete it.</Alert> : null}
      {msg ? <Alert tone="success">{msg}</Alert> : null}
      {err ? <Alert tone="danger">{err}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        {TABS.filter((name) => (name !== "Admin" || admin) && (name !== "VAT quarters" || uaeVat)).map((name) => (
          <button key={name} type="button" className={`rounded-md px-3 py-2 text-sm ${tab === name ? "bg-primary text-primary-fg" : "border border-border"}`} onClick={() => void openTab(name)}>{name}</button>
        ))}
      </div>

      {tab === "Layout" ? (
        <Card className="space-y-3">
          <Field label="Density">
            <select className="h-11 rounded-md border border-border bg-surface px-3 text-sm" value={layout.density} onChange={(e) => setLayout({ ...layout, density: e.target.value as DashLayout["density"] })}>
              <option value="compact">Compact</option>
              <option value="comfortable">Comfortable</option>
              <option value="spacious">Spacious</option>
            </select>
          </Field>
          <div className="space-y-2 rounded-md border border-border p-3">
            <Field label="Calculator size">
              <select
                className="h-11 w-full rounded-md border border-border bg-surface px-3 text-sm"
                value={settings?.ui_calc_size === "small" || settings?.ui_calc_size === "large" ? settings.ui_calc_size : "medium"}
                onChange={(e) => {
                  void saveSettings({ data: { ui_calc_size: e.target.value } }).then(() => refresh()).catch((err) => setErr(err instanceof Error ? err.message : "Could not save calculator"));
                }}
              >
                <option value="small">Small</option>
                <option value="medium">Medium</option>
                <option value="large">Large</option>
              </select>
            </Field>
            <p className="text-xs text-muted">Size only changes how big the calculator looks. Show, hide, and order are the Simple Calculator row below. It always calculates left to right. It does not read or change invoices, journals, stock or VAT.</p>
          </div>
          {layout.widgets.filter(countryWidget).map((widget, index) => {
            const hidden = widget.module && !isModuleEnabled(settings?.module_flags, widget.module as ModuleKey);
            const reorderLocked = locked && !admin;
            return (
              <div key={widget.id} draggable={!reorderLocked} onDragStart={() => { if (!reorderLocked) setDragId(widget.id); }} onDragOver={(e) => e.preventDefault()} onDrop={() => {
                if (reorderLocked || !dragId || dragId === widget.id) return;
                setLayout((prev) => {
                  const widgets = [...prev.widgets];
                  const from = widgets.findIndex((item) => item.id === dragId);
                  const to = widgets.findIndex((item) => item.id === widget.id);
                  if (from < 0 || to < 0) return prev;
                  const [item] = widgets.splice(from, 1);
                  widgets.splice(to, 0, item);
                  return clampDashboard({ ...prev, widgets });
                });
              }} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={widget.visible} disabled={locked && !admin && layout.mandatory.includes(widget.id)} onChange={(e) => setWidget(widget.id, { visible: e.target.checked })} />
                  {widget.title}
                </label>
                {hidden ? <span className="text-xs text-muted">Hidden because this module is off.</span> : null}
                <span className="ml-auto flex items-center gap-2">
                  {widget.id === "unpaid_sales_invoices" || widget.id === "unpaid_purchase_bills" ? (
                    <select
                      aria-label={`Width of ${widget.title}`}
                      className="h-9 rounded-md border border-border bg-surface px-2 text-xs"
                      value={widget.w >= 12 ? 12 : 6}
                      disabled={reorderLocked}
                      onChange={(e) => setWidget(widget.id, { w: Number(e.target.value) })}
                    >
                      <option value={6}>Half width</option>
                      <option value={12}>Full width</option>
                    </select>
                  ) : widget.type === "note" ? (
                    <select
                      aria-label={`Width of ${widget.title}`}
                      className="h-9 rounded-md border border-border bg-surface px-2 text-xs"
                      value={widget.w}
                      disabled={reorderLocked}
                      onChange={(e) => setWidget(widget.id, { w: Number(e.target.value) })}
                    >
                      {[3, 4, 6, 8, 12].map((w) => <option key={w} value={w}>Width {w}</option>)}
                    </select>
                  ) : null}
                  <button type="button" className="text-xs text-primary disabled:opacity-40" disabled={reorderLocked || index === 0} onClick={() => move(widget.id, -1)}>Up</button>
                  <button type="button" className="text-xs text-primary disabled:opacity-40" disabled={reorderLocked || index === layout.widgets.filter(countryWidget).length - 1} onClick={() => move(widget.id, 1)}>Down</button>
                </span>
              </div>
            );
          })}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={locked && !admin} onClick={() => {
              const id = `custom_note_${Date.now().toString(36)}`;
              setLayout(clampDashboard({
                ...layout,
                widgets: [...layout.widgets, { id, type: "note", title: "Note", visible: true, w: 4, content: "" }],
              }));
              setMsg("Note added. Type it on the dashboard; it saves as you type.");
            }}>Add note</Button>
            <Button type="button" variant="secondary" onClick={() => void toStandard()}>Reset to system default</Button>
          </div>
        </Card>
      ) : null}

      {tab === "Header" ? (
        <Card className="space-y-3">
          <Field label="Dashboard title"><Input value={layout.title} onChange={(e) => setLayout({ ...layout, title: e.target.value.slice(0, 80) })} /></Field>
          <Field label="Subtitle"><Input value={layout.subtitle} onChange={(e) => setLayout({ ...layout, subtitle: e.target.value.slice(0, 80) })} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={layout.showCompany} onChange={(e) => setLayout({ ...layout, showCompany: e.target.checked })} /> Show company name</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={layout.showRefresh} onChange={(e) => setLayout({ ...layout, showRefresh: e.target.checked })} /> Show refresh</label>
        </Card>
      ) : null}

      {tab === "Quick actions" ? (
        <Card className="space-y-2">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={layout.hideQuickBar} onChange={(e) => setLayout({ ...layout, hideQuickBar: e.target.checked })} /> Hide the top quick-action bar</label>
          <p className="text-xs text-muted">Up to {QUICK_LIMIT}. Extra ticks are turned off again.</p>
          {layout.quickActions.map((action) => {
            const meta = QUICK_ACTIONS.find((item) => item.id === action.id);
            return (
              <label key={action.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={action.visible} onChange={(e) => setLayout({ ...layout, quickActions: layout.quickActions.map((item) => item.id === action.id ? { ...item, visible: e.target.checked } : item) })} />
                {meta?.label || action.id}
              </label>
            );
          })}
        </Card>
      ) : null}

      {tab === "KPI cards" ? (
        <Card className="space-y-3">
          <p className="text-xs text-muted">At most 8 KPI cards stay visible. Click a card on the dashboard to open the report that shows the same figure.</p>
          {layout.widgets.filter((widget) => widget.type === "kpi" && countryWidget(widget)).map((widget) => (
            <div key={widget.id} className="space-y-2 border-t border-border pt-2">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={widget.visible} onChange={(e) => setWidget(widget.id, { visible: e.target.checked })} />
                {widget.title}
              </label>
              {widget.days != null ? numberField("Older than (days)", widget.days, 1, OVERDUE_DAYS_MAX, (n) => setWidget(widget.id, { days: n })) : null}
              {widget.metric === "outstanding_ar" || widget.metric === "outstanding_ap" || widget.metric === "overdue_ar" || widget.metric === "overdue_ap"
                ? numberField(widget.metric?.startsWith("overdue") ? "Warning threshold (0 = warn on any amount)" : "Warning threshold", widget.threshold || 0, 0, 1000000000, (n) => setWidget(widget.id, { threshold: widget.metric?.startsWith("overdue") && n === 0 ? null : n }))
                : null}
            </div>
          ))}
        </Card>
      ) : null}

      {tab === "Reminders" ? <div className="space-y-3"><Card className="space-y-3"><h2 className="font-semibold">Reminder card</h2><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={layout.widgets.find(w => w.id === "reminders")?.visible !== false} disabled={locked && !admin && layout.mandatory.includes("reminders")} onChange={e => setWidget("reminders", { visible: e.target.checked })} />Show width-4 reminder card</label><p className="text-xs text-muted">Overdue reminders first, followed by the next upcoming dates. Reminders are personal to your signed-in user in this company. Hiding the card does not stop alerts; use Popup and Sound below to disable alerts.</p></Card><DashboardReminderSettings /></div> : null}
      {tab === "VAT quarters" && uaeVat ? <DashboardVatSettings /> : null}
      {tab === "Tables" ? (
        <Card className="space-y-3">
          {layout.widgets.filter((widget) => widget.id === "recent_invoices" || widget.id === "recent_receipts" || widget.id === "pdc_summary" || widget.id === "unpaid_sales_invoices" || widget.id === "unpaid_purchase_bills" || widget.id === "attention").map((widget) => (
            <div key={widget.id} className="space-y-2 border-t border-border pt-2">
              {widget.id === "attention" ? (
                <>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={widget.visible} onChange={(e) => setWidget(widget.id, { visible: e.target.checked })} />
                    {widget.title} (warnings: Trial Balance difference, cash / bank in credit, over-settled documents, overdue customers and vendors, negative stock, sales before stock arrived)
                  </label>
                  {numberField("Overdue means older than (days)", widget.days ?? 30, 1, OVERDUE_DAYS_MAX, (n) => setWidget(widget.id, { days: n }))}
                </>
              ) : null}
              {widget.rows ? numberField(`${widget.title} rows`, widget.rows, 5, 25, (n) => setWidget(widget.id, { rows: n })) : null}
              {widget.horizon ? numberField(`${widget.title} horizon days`, widget.horizon, 5, 90, (n) => setWidget(widget.id, { horizon: n })) : null}
              {widget.id === "unpaid_sales_invoices" || widget.id === "unpaid_purchase_bills" ? (
                <Field label={`${widget.title} sort`}>
                  <select className="h-11 w-full rounded-md border border-border bg-surface px-3 text-sm" value={widget.sort === "newest" ? "newest" : "oldest"} onChange={(e) => setWidget(widget.id, { sort: e.target.value === "newest" ? "newest" : "oldest" })}>
                    <option value="oldest">Oldest document first</option>
                    <option value="newest">Newest document first</option>
                  </select>
                </Field>
              ) : null}
            </div>
          ))}
        </Card>
      ) : null}

      {tab === "Notes" ? (
        <Card className="space-y-3">
          <p className="text-xs text-muted">Choose how each note looks. Lines is the height of the box; a longer note scrolls inside it.</p>
          {layout.widgets.filter((widget) => widget.type === "note").map((widget) => {
            const opts = noteOptions(widget);
            const reorderLocked = locked && !admin;
            return (
              <div key={widget.id} className="space-y-2 border-t border-border pt-2">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={widget.visible} disabled={reorderLocked && layout.mandatory.includes(widget.id)} onChange={(e) => setWidget(widget.id, { visible: e.target.checked })} />
                    Show
                  </label>
                  <Input className="max-w-xs" value={widget.title} disabled={reorderLocked} onChange={(e) => setWidget(widget.id, { title: e.target.value.slice(0, 60) })} aria-label="Note title" />
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={opts.showTitle} disabled={reorderLocked} onChange={(e) => setWidget(widget.id, { showTitle: e.target.checked })} />
                    Show title
                  </label>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {numberField("Lines", opts.lines, NOTE_LINES.min, NOTE_LINES.max, (n) => setWidget(widget.id, { lines: n }))}
                  {numberField("Most characters", opts.maxChars, NOTE_CHARS.min, NOTE_CHARS.max, (n) => setWidget(widget.id, { maxChars: n }))}
                  <Field label="Text size">
                    <select className="h-11 w-full rounded-md border border-border bg-surface px-3 text-sm" value={opts.textSize} disabled={reorderLocked} onChange={(e) => setWidget(widget.id, { textSize: e.target.value as DashWidget["textSize"] })}>
                      {NOTE_TEXT_SIZES.map((size) => <option key={size} value={size}>{size[0].toUpperCase()}{size.slice(1)}</option>)}
                    </select>
                  </Field>
                  <Field label="Background">
                    <select className="h-11 w-full rounded-md border border-border bg-surface px-3 text-sm" value={opts.tint} disabled={reorderLocked} onChange={(e) => setWidget(widget.id, { tint: e.target.value as DashWidget["tint"] })}>
                      {NOTE_TINTS.map((tint) => <option key={tint} value={tint}>{tint === "none" ? "Plain" : tint[0].toUpperCase() + tint.slice(1)}</option>)}
                    </select>
                  </Field>
                </div>
              </div>
            );
          })}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={locked && !admin} onClick={() => {
              const id = `custom_note_${Date.now().toString(36)}`;
              setLayout(clampDashboard({
                ...layout,
                widgets: [...layout.widgets, { id, type: "note", title: "Note", visible: true, w: 4, content: "" }],
              }));
              setMsg("Note added. Type it on the dashboard; it saves as you type.");
            }}>Add note</Button>
          </div>
        </Card>
      ) : null}

      {tab === "Footer" ? (
        <Card className="space-y-3">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={layout.footer.showCashToday} onChange={(e) => setLayout({ ...layout, footer: { ...layout.footer, showCashToday: e.target.checked } })} /> Show cash today</label>
          <Field label="Footer note"><Input value={layout.footer.note} onChange={(e) => setLayout({ ...layout, footer: { ...layout.footer, note: e.target.value.slice(0, 160) } })} /></Field>
        </Card>
      ) : null}

      {tab === "Admin" && admin ? (
        <Card className="space-y-3">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={layout.lockLayout} onChange={(e) => setLayout({ ...layout, lockLayout: e.target.checked })} /> Lock layout for non-admin users</label>
          <p className="text-xs text-muted">Mandatory widgets stay visible when the layout is locked.</p>
          <p className="text-xs text-muted">Who sees it: untick a role to hide that card or panel from users with that role. The administrator and the Main PC always see everything. This is kept only by Save company default; the figures are still checked against each user&apos;s own permissions.</p>
          {layout.widgets.filter(countryWidget).map((widget) => {
            const roleList = widget.roles && widget.roles.length ? widget.roles : [...ASSIGNABLE_DASH_ROLES];
            return (
              <div key={widget.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-2 text-sm">
                <label className="flex min-w-48 items-center gap-2">
                  <input type="checkbox" checked={layout.mandatory.includes(widget.id)} onChange={(e) => {
                    const mandatory = e.target.checked ? [...layout.mandatory, widget.id] : layout.mandatory.filter((id) => id !== widget.id);
                    setLayout({ ...layout, mandatory });
                  }} />
                  Mandatory: {widget.title}
                </label>
                {widget.id.startsWith("custom_note_") ? null : (
                  <span className="flex flex-wrap items-center gap-3 text-xs">
                    <span className="text-muted">Who sees it:</span>
                    {ASSIGNABLE_DASH_ROLES.map((role) => (
                      <label key={role} className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={roleList.includes(role)}
                          disabled={role === "ADMIN"}
                          onChange={(e) => {
                            const next = e.target.checked ? [...roleList, role] : roleList.filter((r) => r !== role);
                            setWidget(widget.id, { roles: cleanRoles(next, undefined) });
                          }}
                        />
                        {role[0] + role.slice(1).toLowerCase()}
                      </label>
                    ))}
                  </span>
                )}
              </div>
            );
          })}
          <Button type="button" onClick={() => void saveCompany()}>Save company default</Button>
        </Card>
      ) : null}

      {tab === "Reset" ? (
        <Card className="space-y-3">
          <Button type="button" variant="secondary" onClick={() => void saveDashboardLayout({ data: { scope: "user", clearUser: true } }).then(async () => { await read(); setMsg("Your own layout is cleared. You now have the company default."); }).catch((e) => setErr(e instanceof Error ? e.message : "Reset failed"))}>Clear my layout</Button>
          <Field label="Export or import JSON">
            <Textarea rows={8} value={jsonText} onChange={(e) => setJsonText(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={() => {
              const blob = new Blob([JSON.stringify(layout, null, 2)], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = "sjmr-dashboard.json";
              a.click();
              URL.revokeObjectURL(url);
            }}>Export</Button>
            <Button type="button" onClick={async () => {
              const parsed = parseDashboardLayout(jsonText);
              setErr(parsed.ok ? "" : parsed.error);
              if (!parsed.ok || !(await confirmChoice("Use this layout for your dashboard?", { title: "Import", confirmLabel: "Use it", cancelLabel: "Cancel" }))) return;
              setLayout(parsed.layout);
            }}>Import</Button>
          </div>
        </Card>
      ) : null}
    </div>
  );
}

