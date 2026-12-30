/** Dashboard presentation only. These values never calculate money. */
import { cleanDays } from "./dashboard-stats.ts";

export type UnpaidCol = "number" | "date" | "party" | "total" | "balance" | "status" | "action";

export type UnpaidPrefs = {
  columns: UnpaidCol[];
  widths: Record<UnpaidCol, number>;
  widthMode: "auto" | "custom";
  widthPt: number;
  /** 0 keeps the dashboard grid width. A dragged card stores its width in pixels. */
  cardPx: number;
  visibleRows: number;
  /** Fix 263: true = the table is only as tall as its rows (normal row spacing, no empty space); false = keeps room for the chosen number of rows. */
  shrink: boolean;
  sortKey: UnpaidCol | "";
  sortDir: "asc" | "desc";
};

const UNPAID_COLS: UnpaidCol[] = ["number", "date", "party", "total", "balance", "status", "action"];
export const UNPAID_COL_MIN = 40;
export const UNPAID_COL_MAX = 600;
export const UNPAID_CARD_MIN_PX = 360;
export const UNPAID_CARD_MAX_PX = 4000;
const UNPAID_WIDTHS: Record<UnpaidCol, number> = {
  number: 80,
  date: 80,
  party: 200,
  total: 100,
  balance: 100,
  status: 110,
  action: 70,
};

export function defaultUnpaidPrefs(): UnpaidPrefs {
  return {
    columns: [...UNPAID_COLS],
    widths: { ...UNPAID_WIDTHS },
    widthMode: "auto",
    widthPt: 740,
    cardPx: 0,
    visibleRows: 6,
    shrink: true,
    sortKey: "",
    sortDir: "asc",
  };
}

export function sanitizeUnpaid(raw: unknown): UnpaidPrefs {
  const base = defaultUnpaidPrefs();
  const src = raw && typeof raw === "object" ? raw as Partial<UnpaidPrefs> : {};
  const picked = Array.isArray(src.columns)
    ? src.columns.map(String).filter((id): id is UnpaidCol => UNPAID_COLS.includes(id as UnpaidCol))
    : base.columns;
  const columns = [...new Set(picked)];
  const widths = { ...base.widths };
  const given = src.widths && typeof src.widths === "object" ? src.widths as Record<string, unknown> : {};
  for (const id of UNPAID_COLS) {
    const n = Number(given[id]);
    if (Number.isFinite(n) && n >= UNPAID_COL_MIN && n <= UNPAID_COL_MAX) widths[id] = Math.round(n);
  }
  const widthPt = Number(src.widthPt);
  const cardPx = Number(src.cardPx);
  const sortKey = src.sortKey && src.sortKey !== "action" && UNPAID_COLS.includes(src.sortKey) ? src.sortKey : "";
  return {
    columns: columns.length ? columns : ["number"],
    widths,
    widthMode: src.widthMode === "custom" ? "custom" : "auto",
    widthPt: Number.isFinite(widthPt) && widthPt > 0 && widthPt <= 2000 ? Math.round(widthPt) : base.widthPt,
    cardPx: Number.isFinite(cardPx) && cardPx >= UNPAID_CARD_MIN_PX ? Math.min(UNPAID_CARD_MAX_PX, Math.round(cardPx)) : 0,
    visibleRows: clampInt(src.visibleRows, 1, 12, 6),
    shrink: src.shrink !== false,
    sortKey,
    sortDir: src.sortDir === "desc" ? "desc" : "asc",
  };
}

/** Dragging a column changes only that column. The saved unit stays points, same as the gear. */
export function columnWidthAfterDrag(current: number, deltaPx: number): number {
  const pt = (Number(current) || 0) + (Number(deltaPx) || 0) * (72 / 96);
  return Math.round(Math.min(UNPAID_COL_MAX, Math.max(UNPAID_COL_MIN, pt)));
}

/** A dragged card stays at least 360px and never wider than the dashboard row. */
export function cardWidthAfterDrag(startPx: number, deltaPx: number, rowPx: number): number {
  const row = Number(rowPx);
  const cap = Math.max(UNPAID_CARD_MIN_PX, Math.min(UNPAID_CARD_MAX_PX, Number.isFinite(row) && row > 0 ? Math.round(row) : UNPAID_CARD_MAX_PX));
  const next = Math.round((Number(startPx) || UNPAID_CARD_MIN_PX) + (Number(deltaPx) || 0));
  return Math.min(cap, Math.max(UNPAID_CARD_MIN_PX, next));
}

export function isUnpaidWidget(id: string) {
  return id === "unpaid_sales_invoices" || id === "unpaid_purchase_bills";
}

export type DashSlot<T extends { id: string }> = { kind: "widget"; widget: T } | { kind: "unpaid-pair"; widgets: [T, T] };

/** The two unpaid cards share a row only when they sit next to each other. */
export function groupDashboardSlots<T extends { id: string }>(widgets: readonly T[]): DashSlot<T>[] {
  const out: DashSlot<T>[] = [];
  for (let i = 0; i < widgets.length; i++) {
    const a = widgets[i];
    const b = widgets[i + 1];
    if (b && isUnpaidWidget(a.id) && isUnpaidWidget(b.id) && a.id !== b.id) {
      out.push({ kind: "unpaid-pair", widgets: [a, b] });
      i += 1;
    } else out.push({ kind: "widget", widget: a });
  }
  return out;
}

/** At most 30 Unicode characters, then an ellipsis. */
export function clipPartyName(name: string, maxChars = 30) {
  const chars = Array.from(String(name || ""));
  const cap = Math.max(1, Math.floor(maxChars));
  if (chars.length <= cap) return chars.join("");
  return `${chars.slice(0, cap).join("")}…`;
}

export type DashDensity = "compact" | "comfortable" | "spacious";

export type DueView = { filter?: "all"|"overdue"|"today"|"week"; group?: "party"|"document"; sort?: "largest"|"earliest"; showDate?: boolean };

export type DashWidget = {
  dueView?: DueView;
  id: string;
  type: "kpi" | "table" | "panel" | "shortcuts" | "note" | "calc";
  title: string;
  visible: boolean;
  w: number;
  metric?: string;
  rows?: number;
  horizon?: number;
  threshold?: number | null;
  actions?: string[];
  note?: string;
  content?: string;
  module?: string;
  /** Unpaid tables only. oldest is the document date ascending. */
  sort?: "oldest" | "newest";
  unpaid?: UnpaidPrefs;
  /** Fix 123: who sees the widget (administrator always). Empty = everyone. Set in Dashboard settings > Admin. */
  roles?: string[];
  /** Fix 123: overdue cards and the Attention panel count documents older than this many days. */
  days?: number;
  /** Fix 123: note options. */
  lines?: number;
  textSize?: NoteTextSize;
  tint?: NoteTint;
  showTitle?: boolean;
  maxChars?: number;
};

export type NoteTextSize = "small" | "normal" | "large";
export type NoteTint = "none" | "yellow" | "green" | "red";
export const NOTE_TEXT_SIZES: NoteTextSize[] = ["small", "normal", "large"];
export const NOTE_TINTS: NoteTint[] = ["none", "yellow", "green", "red"];
export const NOTE_LINES = { min: 1, max: 30, def: 5 } as const;
export const NOTE_CHARS = { min: 200, max: 4000, def: 1000 } as const;
export const ASSIGNABLE_DASH_ROLES = ["ADMIN", "ACCOUNTANT", "SALES", "VIEWER"] as const;

export type DashQuick = { id: string; visible: boolean };

export type DashLayout = {
  version: 1;
  density: DashDensity;
  title: string;
  subtitle: string;
  showCompany: boolean;
  showRefresh: boolean;
  lockLayout: boolean;
  mandatory: string[];
  hideQuickBar: boolean;
  quickActions: DashQuick[];
  widgets: DashWidget[];
  footer: { showCashToday: boolean; note: string };
};

export const QUICK_ACTIONS: { id: string; label: string; to: string; fresh: boolean }[] = [
  { id: "new_invoice", label: "New invoice", to: "/invoices/new", fresh: true },
  { id: "receipt", label: "Receipt", to: "/receipts/new", fresh: true },
  { id: "proforma", label: "Proforma", to: "/proformas/new", fresh: true },
  { id: "quotation", label: "Quotation", to: "/quotations/new", fresh: true },
  { id: "credit_note", label: "Credit note", to: "/credit-notes", fresh: false },
  { id: "purchase", label: "Purchase bill", to: "/purchases/new", fresh: true },
  { id: "payment", label: "New payment", to: "/vendor-payments/new", fresh: true },
  { id: "customer", label: "New customer", to: "/customers?create=1", fresh: false },
  { id: "vendor", label: "New vendor", to: "/vendors?create=1", fresh: false },
  { id: "report", label: "Reports", to: "/reports", fresh: false },
  { id: "local_backup", label: "Local Backup", to: "/backup#local-backup", fresh: false },
  { id: "manual_journal", label: "Manual Journal", to: "/journals", fresh: false },
  // Fix 813: Petty cash opens the Petty cash tab of Expense Entry.
  { id: "petty_cash", label: "Petty cash", to: "/expense-entry?tab=petty", fresh: false },
  { id: "expense_entry", label: "Expense entry", to: "/expense-entry", fresh: false },
];

const QUICK_IDS = new Set(QUICK_ACTIONS.map((a) => a.id));
/** Fix 813: the most quick buttons the top bar shows (was 6). */
export const QUICK_LIMIT = 8;

export const SYSTEM_DASHBOARD: DashLayout = {
  version: 1,
  density: "comfortable",
  title: "Books at a glance",
  subtitle: "Company",
  showCompany: true,
  showRefresh: true,
  lockLayout: false,
  mandatory: [],
  hideQuickBar: false,
  quickActions: [
    { id: "new_invoice", visible: true },
    { id: "receipt", visible: true },
    { id: "proforma", visible: false },
    { id: "quotation", visible: false },
    { id: "credit_note", visible: false },
    { id: "purchase", visible: false },
    { id: "payment", visible: false },
    { id: "customer", visible: false },
    { id: "vendor", visible: false },
    { id: "report", visible: false },
    { id: "local_backup", visible: false },
    { id: "manual_journal", visible: false },
    { id: "petty_cash", visible: true },
    { id: "expense_entry", visible: true },
  ],
  widgets: [
    { id: "kpi_today_sales", type: "kpi", title: "Today's sales", metric: "today_sales", visible: true, w: 3, module: "invoices" },
    { id: "kpi_today_receipts", type: "kpi", title: "Today's receipts", metric: "today_receipts", visible: true, w: 3, module: "receipts" },
    { id: "kpi_outstanding_ar", type: "kpi", title: "Outstanding AR", metric: "outstanding_ar", visible: true, w: 3, threshold: null, module: "customers" },
    { id: "kpi_month_sales", type: "kpi", title: "Month sales", metric: "month_sales", visible: true, w: 3, module: "invoices" },
    { id: "kpi_cash_today", type: "kpi", title: "Cash today", metric: "cash_today", visible: false, w: 3, module: "receipts" },
    { id: "kpi_month_vat", type: "kpi", title: "Month VAT", metric: "month_vat", visible: false, w: 3, module: "invoices" },
    { id: "kpi_current_quarter_vat", type: "kpi", title: "Current Quart. VAT", metric: "current_quarter_vat", visible: false, w: 3, module: "reports", roles: ["ADMIN", "ACCOUNTANT"] },
    { id: "kpi_previous_quarter_vat", type: "kpi", title: "Previous Quart. VAT", metric: "previous_quarter_vat", visible: false, w: 3, module: "reports", roles: ["ADMIN", "ACCOUNTANT"] },
    { id: "kpi_outstanding_ap", type: "kpi", title: "Outstanding AP", metric: "outstanding_ap", visible: false, w: 3, module: "vendors" },
    // Fix 123: new cards, all hidden until the owner turns them on (Dashboard settings > KPI cards).
    { id: "kpi_year_sales", type: "kpi", title: "Year sales", metric: "year_sales", visible: false, w: 3, module: "invoices" },
    { id: "kpi_year_purchases", type: "kpi", title: "Year purchases", metric: "year_purchases", visible: false, w: 3, module: "purchases" },
    { id: "kpi_month_purchases", type: "kpi", title: "Month purchases", metric: "month_purchases", visible: false, w: 3, module: "purchases" },
    { id: "kpi_overdue_ar", type: "kpi", title: "Overdue receivables", metric: "overdue_ar", visible: false, w: 3, days: 30, threshold: null, module: "customers" },
    { id: "kpi_overdue_ap", type: "kpi", title: "Overdue payables", metric: "overdue_ap", visible: false, w: 3, days: 30, threshold: null, module: "vendors" },
    { id: "kpi_gross_profit", type: "kpi", title: "Gross profit (year)", metric: "gross_profit", visible: false, w: 3, module: "reports", roles: ["ADMIN", "ACCOUNTANT"] },
    { id: "kpi_net_profit", type: "kpi", title: "Net profit (year)", metric: "net_profit", visible: false, w: 3, module: "reports", roles: ["ADMIN", "ACCOUNTANT"] },
    { id: "kpi_cash_bank", type: "kpi", title: "Cash & bank", metric: "cash_bank", visible: false, w: 3, module: "reports", roles: ["ADMIN", "ACCOUNTANT"] },
    { id: "kpi_stock_value", type: "kpi", title: "Stock value", metric: "stock_value", visible: false, w: 3, module: "inventory", roles: ["ADMIN", "ACCOUNTANT"] },
    { id: "recent_invoices", type: "table", title: "Recent invoices", visible: true, w: 8, rows: 8, module: "invoices" },
    { id: "unpaid_sales_invoices", type: "table", title: "Due sales invoices (Unpaid)", visible: true, w: 6, rows: 8, sort: "oldest", module: "invoices" },
    { id: "unpaid_purchase_bills", type: "table", title: "Due purchase bills (Unpaid)", visible: true, w: 6, rows: 8, sort: "oldest", module: "purchases" },
    { id: "due_sales", type: "table", title: "Overdue customers", visible: false, w: 6, module: "invoices", dueView: {filter:"overdue",group:"party",sort:"largest"} },
    { id: "due_purchases", type: "table", title: "Vendors to pay in the next 7 days", visible: false, w: 6, module: "purchases", dueView: {filter:"week",group:"party",sort:"earliest"} },
    { id: "pdc_summary", type: "panel", title: "PDC Summary", visible: true, w: 4, horizon: 7, module: "pdc" },
    { id: "recent_receipts", type: "table", title: "Recent receipts", visible: true, w: 6, rows: 8, module: "receipts" },
    { id: "shortcuts", type: "shortcuts", title: "Quick actions", visible: true, w: 6, actions: ["new_invoice", "customer", "receipt", "report"] },
    { id: "attention", type: "panel", title: "Attention", visible: false, w: 6, days: 30, roles: ["ADMIN", "ACCOUNTANT"] },
    { id: "note", type: "note", title: "Note", visible: false, w: 12, note: "" },
    { id: "calculator", type: "calc", title: "Simple Calculator", visible: false, w: 4 },
    { id: "reminders", type: "panel", title: "Reminders", visible: true, w: 4 },
  ],
  footer: { showCashToday: true, note: "" },
};

export const SYSTEM_DASHBOARD_JSON = JSON.stringify(SYSTEM_DASHBOARD);

function clampInt(n: unknown, min: number, max: number, fallback: number) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

export function sanitizeNote(raw: unknown, max: number = NOTE_CHARS.def) {
  const plain = String(raw || "")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
  const cap = clampInt(max, NOTE_CHARS.min, NOTE_CHARS.max, NOTE_CHARS.def);
  return { text: plain.slice(0, cap), truncated: plain.length > cap };
}

/** Fix 123: note options (lines shown, text size, background, title, most characters). Missing = the old look. */
export function noteOptions(item: Partial<DashWidget>, base: Partial<DashWidget> = {}) {
  const pick = <T extends string>(value: unknown, list: readonly T[], fallback: T): T => (list as readonly string[]).includes(String(value)) ? (value as T) : fallback;
  return {
    lines: clampInt(item.lines ?? base.lines, NOTE_LINES.min, NOTE_LINES.max, NOTE_LINES.def),
    textSize: pick(item.textSize ?? base.textSize, NOTE_TEXT_SIZES, "normal"),
    tint: pick(item.tint ?? base.tint, NOTE_TINTS, "none"),
    showTitle: (item.showTitle ?? base.showTitle) !== false,
    maxChars: clampInt(item.maxChars ?? base.maxChars, NOTE_CHARS.min, NOTE_CHARS.max, NOTE_CHARS.def),
  };
}

function noteWidget(item: Partial<DashWidget>, id: string, fallbackW: number): DashWidget {
  const opts = noteOptions(item);
  const clean = sanitizeNote(item.content || item.note, opts.maxChars);
  return {
    id,
    type: "note",
    title: String(item.title || "Note").slice(0, 60) || "Note",
    visible: item.visible !== false,
    w: span(item.w, fallbackW),
    content: clean.text,
    note: clean.text,
    ...opts,
  };
}

function span(n: unknown, fallback: number) {
  const v = clampInt(n, 3, 12, fallback);
  if (v <= 3) return 3;
  if (v <= 4) return 4;
  if (v <= 6) return 6;
  if (v <= 8) return 8;
  return 12;
}

/** Fix 123: who sees a widget. Administrator is always on the list; all four roles = everyone (an empty list). Missing = the widget's own default. */
export function cleanRoles(raw: unknown, fallback: string[] | undefined): string[] | undefined {
  if (!Array.isArray(raw)) return fallback;
  if (!raw.length) return [];
  const picked = new Set<string>(["ADMIN"]);
  for (const r of raw) {
    const role = String(r || "").toUpperCase();
    if ((ASSIGNABLE_DASH_ROLES as readonly string[]).includes(role)) picked.add(role);
  }
  if (picked.size === ASSIGNABLE_DASH_ROLES.length) return [];
  return ASSIGNABLE_DASH_ROLES.filter((r) => picked.has(r));
}

/** SUPERADMIN (main PC) and the administrator always see everything. */
export function widgetVisibleForRole(widget: Pick<DashWidget, "roles">, role: string | null | undefined): boolean {
  if (!widget.roles || !widget.roles.length) return true;
  if (role === "SUPERADMIN" || role === "ADMIN") return true;
  return widget.roles.includes(String(role || ""));
}

/** Fix 123: who sees a widget is set by the administrator (company dashboard). A personal layout never carries its own list. */
export function overlayRoles(layout: DashLayout, source: DashLayout | null): DashLayout {
  const ref = new Map((source ? source.widgets : SYSTEM_DASHBOARD.widgets).map((w) => [w.id, w.roles]));
  return {
    ...layout,
    widgets: layout.widgets.map((w) => w.id.startsWith("custom_note_") ? w : { ...w, roles: ref.get(w.id) ?? (w.id.startsWith("due_copy_") ? ref.get(w.id.includes("_sales_") ? "unpaid_sales_invoices" : "unpaid_purchase_bills") : undefined) }),
  };
}

const THRESHOLD_METRICS = new Set(["outstanding_ar", "outstanding_ap", "overdue_ar", "overdue_ap"]);

export function clampDashboard(input: Partial<DashLayout> | null | undefined): DashLayout {
  const base = SYSTEM_DASHBOARD;
  const rawWidgets = Array.isArray(input?.widgets) ? input.widgets : base.widgets;
  const known = new Map(base.widgets.map((w) => [w.id, w]));
  const widgets: DashWidget[] = [];
  const seen = new Set<string>();
  for (const item of rawWidgets) {
    const id = String(item?.id || "");
    const copy = /^due_copy_(sales|purchases)_[a-z0-9]{1,16}$/.exec(id);
    const stock = known.get(id) || (copy && widgets.filter(w=>w.id.startsWith("due_copy_")).length < 20 ? known.get("due_"+copy[1]) : undefined);
    if (!stock || seen.has(id)) {
      if (!stock && /^custom_note_[a-z0-9]+$/i.test(id) && widgets.filter((w) => w.type === "note" && w.id.startsWith("custom_note_")).length < 6) {
        seen.add(id);
        widgets.push(noteWidget(item, id, 4));
      }
      continue;
    }
    seen.add(id);
    const threshold = item.threshold == null || item.threshold === ("" as unknown) ? null : clampInt(item.threshold, 0, 1_000_000_000, 0);
    widgets.push({
      ...stock,
      id,
      ...((isUnpaidWidget(id) || stock.dueView) && (item.dueView || stock.dueView) ? { dueView: {
        filter: item.dueView ? (["overdue","today","week"].includes(String(item.dueView.filter)) ? item.dueView.filter : "all") : stock.dueView?.filter,
        group: item.dueView?.group === "party" ? "party" : item.dueView ? "document" : stock.dueView?.group,
        sort: item.dueView?.sort === "largest" ? "largest" : item.dueView ? "earliest" : stock.dueView?.sort,
        showDate: item.dueView?.showDate !== false,
      } } : {}),
      title: String(item.title || stock.title).slice(0, 60),
      visible: item.visible !== false,
      w: stock.id === "reminders" ? 4 : span(item.w, stock.w),
      rows: clampInt(item.rows, 5, 25, stock.rows || 8),
      horizon: clampInt(item.horizon, 5, 90, stock.horizon || 7),
      threshold: stock.metric && THRESHOLD_METRICS.has(stock.metric) ? threshold : null,
      ...(stock.type === "note" ? noteOptions(item, stock) : {}),
      note: stock.type === "note" ? sanitizeNote(item.content || item.note || stock.note, noteOptions(item, stock).maxChars).text : String(item.note || stock.note || "").slice(0, 400),
      content: stock.type === "note" ? sanitizeNote(item.content || item.note || stock.note, noteOptions(item, stock).maxChars).text : undefined,
      days: stock.days != null ? cleanDays(item.days, stock.days) : undefined,
      roles: "roles" in item ? cleanRoles(item.roles, stock.roles) : stock.roles,
      actions: Array.isArray(item.actions)
        ? item.actions.map(String).filter((id) => QUICK_IDS.has(id)).slice(0, 6)
        : stock.actions,
      sort: item.sort === "newest" ? "newest" : "oldest",
      unpaid: stock.id === "unpaid_sales_invoices" || stock.id === "unpaid_purchase_bills" ? sanitizeUnpaid(item.unpaid) : undefined,
    });
  }
  for (const stock of base.widgets) {
    if (seen.has(stock.id)) continue;
    // Fix 123: a card added by a newer version goes after the last card, so it is easy to find in Dashboard settings.
    if (stock.type === "kpi") {
      let at = -1;
      widgets.forEach((w, i) => { if (w.type === "kpi") at = i; });
      if (at < 0) widgets.push({ ...stock });
      else widgets.splice(at + 1, 0, { ...stock });
    } else {
      widgets.push({ ...stock });
    }
  }
  let kpiOn = 0;
  for (const widget of widgets) {
    if (widget.type !== "kpi" || !widget.visible) continue;
    kpiOn += 1;
    if (kpiOn > 8) widget.visible = false;
  }
  const rawQuick = Array.isArray(input?.quickActions) ? input.quickActions : base.quickActions;
  const quickSeen = new Set<string>();
  const quickActions: DashQuick[] = [];
  for (const item of rawQuick) {
    const id = String(item?.id || "");
    if (!QUICK_IDS.has(id) || quickSeen.has(id)) continue;
    quickSeen.add(id);
    quickActions.push({ id, visible: item.visible !== false });
  }
  for (const item of base.quickActions) {
    if (!quickSeen.has(item.id)) quickActions.push({ ...item });
  }
  const visibleQuick = quickActions.filter((q) => q.visible).length;
  // Fix 813: up to 8 quick buttons (was 6).
  if (visibleQuick > QUICK_LIMIT) {
    let left = QUICK_LIMIT;
    for (const item of quickActions) {
      if (!item.visible) continue;
      if (left > 0) left -= 1;
      else item.visible = false;
    }
  }
  const density = input?.density === "compact" || input?.density === "spacious" ? input.density : "comfortable";
  return {
    version: 1,
    density,
    title: String(input?.title || base.title).slice(0, 80) || base.title,
    subtitle: String(input?.subtitle ?? base.subtitle).slice(0, 80),
    showCompany: input?.showCompany !== false,
    showRefresh: input?.showRefresh !== false,
    lockLayout: input?.lockLayout === true,
    mandatory: Array.isArray(input?.mandatory) ? input.mandatory.map(String).filter((id) => known.has(id)).slice(0, 8) : [],
    hideQuickBar: input?.hideQuickBar === true,
    quickActions,
    widgets,
    footer: {
      showCashToday: input?.footer?.showCashToday !== false,
      note: String(input?.footer?.note || "").slice(0, 160),
    },
  };
}

export function parseDashboardLayout(raw: string | null | undefined): { ok: true; layout: DashLayout } | { ok: false; error: string } {
  const text = String(raw || "").trim();
  if (!text) return { ok: true, layout: clampDashboard(SYSTEM_DASHBOARD) };
  try {
    const parsed = JSON.parse(text) as Partial<DashLayout>;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.widgets)) {
      return { ok: false, error: "This file is not a dashboard layout." };
    }
    return { ok: true, layout: clampDashboard(parsed) };
  } catch {
    return { ok: false, error: "This file is not valid JSON. The current layout was not changed." };
  }
}

export function visibleQuick(layout: DashLayout) {
  return layout.quickActions.filter((q) => q.visible).slice(0, QUICK_LIMIT);
}

export function widgetHiddenByModule(widget: DashWidget, enabled: (key: string) => boolean) {
  if (!widget.module) return false;
  return !enabled(widget.module);
}

