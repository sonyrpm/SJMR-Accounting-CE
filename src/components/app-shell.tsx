import { ConnectionBar } from "@/components/connection-bar";
import { PhoneBrowserHint } from "@/components/phone-browser-hint";
import { WaitNote } from "@/components/wait-note";
import { SpeedNotice } from "@/components/speed-notice";
import { OperationBar } from "@/components/operation-bar";
import { bindCompany, boundGeneration as boundGenerationValue } from "@/lib/company-binding";
import { FirstCompanySetup } from "@/components/first-company-setup";
import { keepLinksInside } from "@/lib/app-links";
import { PDF_SOON_PATH, warmPdfSoon } from "@/lib/pdf-service";
import { PRINT_PREVIEW_EVENT } from "@/lib/print-preview";
import { Link, useBlocker, useRouter, useRouterState } from "@tanstack/react-router";
import { installModalScrollGuard } from "@/lib/modal-scroll";
import { initialsOf, pagePath, windowTitle } from "@/lib/page-path";
import {
  Banknote,
  BarChart3,
  ChevronDown,
  BookOpen,
  Database,
  FileText,
  HardDrive,
  Landmark,
  LayoutDashboard,
  Menu,
  MessageSquareText,
  Package,
  Settings,
  ShoppingCart,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { LoginForm } from "@/components/login-form";
import { PrintPreviewHost } from "@/components/print-preview-host";
import { ChequePrintHost } from "@/components/cheque-print";
import { HiSecDialog } from "@/components/hi-sec-dialog";
import { CohAskDialog, CohPreviewDialog } from "@/components/coh-ask-dialog";
import { cohFeatureOn } from "../../desktop/coh-access.mjs";
import { CreditLimitDialog } from "@/components/credit-limit-dialog";
import { FreeRegisterDialog } from "@/components/free-register";
import { ConfirmChoiceDialog, TypedConfirmDialog, confirmChoice } from "@/components/confirm-dialog";
import { ShortcutProvider } from "@/components/shortcut-provider";
import {
  clearLocalUser,
  consumeEnterParam,
  peekLocalUser,
  subscribeAuth,
} from "@/lib/local-session";
import { clearNetSession, netSessionId } from "@/lib/local-auth";
import { forgetAllRemembered, listenCompanySwitch } from "@/lib/remember-signin";
import { SignOutChooser } from "@/components/sign-out-chooser";
import { isSuperAdminId } from "@/lib/super-admin";
import {
  clearSuperAdminAcceptance,
  isSecurityStale,
  isSecurityUnavailable,
  readSuperAdminSecurity,
  refreshSuperAdminSecurity,
  securitySessionAction,
  SecurityRequestError,
  touchSuperAdminActivity,
  warnLeadMs,
  type SuperAdminSecurity,
} from "@/lib/super-admin-security";
import { cn } from "@/lib/utils";
import { useApp, useAppPoll } from "@/lib/use-app";
import { NavMenu } from "@/components/nav-menu";
import { DashboardAlerts } from "@/components/dashboard-alerts";
import { packFeatures } from "@/lib/tax/party-tax";
import { noTaxCompany, normalizeRegime, taxNameOf } from "@/lib/tax/meta";
import { primeWindowProfile } from "@/lib/window-profile";
import { useDocSavedRefresh } from "@/lib/doc-refresh-client";
import { SettingsWorkspace, settingsEntriesFor } from "@/components/settings-workspace";
import { settingsSectionForRoute } from "@/lib/settings-navigation";
import { useBooksChangedRefresh } from "@/lib/books-changed-client";
import { installPrintGuards } from "@/lib/print-preview";
import { DEFAULT_SOFTWARE_ICON, DEFAULT_SOFTWARE_NAME, splitSoftwareName } from "@/lib/brand";
import { BrandFooter, usePublicBranding } from "@/components/brand-footer";
import { PendingCompanySetup } from "@/components/pending-company";
import { FirstRunLicence, LicenceAbout } from "@/components/license-gate";
import { MySignatureDialog } from "@/components/my-signature-dialog";
import { UpdateCard } from "@/components/update-card";
import { PcCheckPanel } from "@/components/pc-check-panel";
import { UpdatePopup } from "@/components/update-popup";
import { SyncApprovalPrompt } from "@/components/sync-approval-prompt";
import { startNativeWatcher } from "@/lib/native-op";
import { licenseStateLabel, readLicenceStatus, readOnlyBanner, type LicenseSnap } from "@/lib/license-status";
import type { ModuleKey } from "@/lib/permissions";
import { isModuleEnabled, jobWorkOn, moduleInLicence } from "@/lib/module-flags";
import { booksAlreadyExist, officeLicense, shouldSeedVirginBooks, showFirstRunGate } from "@/lib/license-status";
import {
  isChildWindow,
  isDesktopChild,
  isElectronUi,
  isFormOnlyLocation,
  isHistoryFormLocation,
  isTxnDetailPath,
  markUiPrefsReady,
  noteChildWindow,
  prefsFromSettings,
  publishUiPrefs,
  resetUiPrefs,
  searchHasChild,
  useUiPrefs,
  wantsNewWindow,
} from "@/lib/ui-prefs";
import { installAuthBridge, requestSiblingSession } from "@/lib/child-session";
import { closeCurrentSurface, registerAppNavigator, subscribeOpenMessage } from "@/lib/doc-window";
import { answerDiscard, askDiscard, canSaveUnsaved, saveAllUnsaved, consumeNavigationBypass, discardAsk, discardPromptMessage, hasUnsaved, shouldPromptUnload, skipNextUnloadPrompt, subscribeDiscard } from "@/lib/unsaved";
import { useConfirmDialog } from "@/components/confirm-dialog";
import { setMyPrefs, useMyPrefs } from "@/lib/my-prefs-store";
import { mergeUserPrefs } from "@/lib/user-prefs";
import { getMyPreferences } from "@/lib/server/user-prefs";
import { visibleInterval } from "@/lib/visible-interval";

type ShellItem = { name: string; href: string; module?: ModuleKey; adminOnly?: boolean; section?: string };
type ShellGroup = { title: string; icon: typeof LayoutDashboard; single?: boolean; danger?: boolean; items: ShellItem[] };

// Side menu (Fix 133): screens in work order, grouped by the job they belong to. The menu draws one group open at a time.
const groups: ShellGroup[] = [
  { title: "Dashboard", icon: LayoutDashboard, single: true, items: [{ name: "Dashboard", href: "/" }] },
  {
    title: "Sales",
    icon: FileText,
    items: [
      { name: "Quotations", href: "/quotations", module: "quotations" },
      { name: "Proformas", href: "/proformas", module: "proformas" },
      { name: "Delivery Notes", href: "/delivery-notes", module: "deliveryNotes" },
      { name: "Tax Invoices", href: "/invoices", module: "invoices" },
      { name: "Repeating Invoices", href: "/repeat-invoices", module: "invoices" },
      { name: "Credit Notes", href: "/credit-notes", module: "creditNotes" },
      { name: "Receipts", href: "/receipts", module: "receipts" },
      { name: "Payment Reminders", href: "/payment-reminders", module: "customers" },
      { name: "POS Mode", href: "/pos", module: "pos" },
    ],
  },
  {
    title: "Purchases",
    icon: ShoppingCart,
    items: [
      { name: "Purchase Orders", href: "/purchase-orders", module: "purchaseOrders" },
      { name: "Purchase Bills", href: "/purchases", module: "purchases" },
      { name: "Supplier e-invoices", href: "/supplier-einvoices", module: "purchases" },
      { name: "Debit Notes", href: "/debit-notes", module: "debitNotes" },
      { name: "Payments", href: "/vendor-payments", module: "vendorPayments" },
    ],
  },
  {
    title: "Parties",
    icon: Users,
    items: [
      { name: "Customers", href: "/customers", module: "customers" },
      { name: "Vendors", href: "/vendors", module: "vendors" },
    ],
  },
  {
    title: "Inventory",
    icon: Package,
    items: [
      { name: "Items", href: "/inventory", module: "inventory" },
      { name: "Price Lists", href: "/price-lists", module: "inventory" },
      { name: "Manufacturing", href: "/manufacturing", module: "inventory" },
      { name: "Adjustments", href: "/inventory-adjustments", module: "inventoryAdjustments" },
      { name: "Barcode Generator", href: "/barcode", module: "barcode" },
    ],
  },
  {
    title: "Banking",
    icon: Landmark,
    items: [
      { name: "Bank Accounts", href: "/cash-assets/bank", module: "accounts" },
      { name: "Cash", href: "/cash-assets/cash", module: "accounts" },
      { name: "Loan Accounts", href: "/cash-assets/loan", module: "accounts" },
      { name: "Bank Reconciliation", href: "/bank-reconciliation" },
      { name: "PDC Management", href: "/pdc", module: "pdc" },
      { name: "Write & Print", href: "/print-cheque", module: "chequePrint" },
    ],
  },
  {
    title: "Accounting",
    icon: BookOpen,
    items: [
      { name: "Chart of Accounts", href: "/accounts", module: "accounts" },
      { name: "General Journal", href: "/journals", module: "journals" },
      { name: "Expense Entry", href: "/expense-entry", module: "journals" },
      { name: "Fixed Assets", href: "/cash-assets/asset", module: "accounts" },
      { name: "Jobs", href: "/jobs", module: "jobs" },
      { name: "Year-End Closing", href: "/year-end", module: "yearEnd" },
    ],
  },
  {
    title: "Payroll",
    icon: Banknote,
    items: [
      { name: "Employees", href: "/employees", module: "employees" },
      { name: "Timesheets", href: "/timesheets", module: "timesheets" },
      { name: "Advances", href: "/advances", module: "advances" },
      { name: "Payroll Runs", href: "/payroll", module: "payroll" },
      { name: "Salary Payments", href: "/employee-payments", module: "employeePayments" },
      { name: "Leave & Gratuity", href: "/staff-benefits", module: "payroll" },
    ],
  },
  {
    title: "Reports",
    icon: BarChart3,
    items: [
      { name: "Reports & VAT", href: "/reports", module: "reports" },
      { name: "Business Health", href: "/business-health", module: "reports" },
      { name: "E-invoicing", href: "/e-invoicing", module: "reports" },
      { name: "GST Returns", href: "/gst-returns", module: "gstReturns" },
      { name: "Auditor", href: "/logs", module: "logs" },
    ],
  },
  {
    title: "Administration",
    icon: Settings,
    items: [
      { name: "Settings", href: "/settings", module: "settings", section: "Company" },
      { name: "Companies", href: "/companies", module: "companies", adminOnly: true, section: "Company" },
      { name: "Users & access", href: "/users", module: "users", section: "Company" },
      { name: "Backup", href: "/backup", module: "backup", section: "Company" },
      { name: "Invoice design", href: "/invoice-design", module: "invoiceDesign", section: "Tools" },
      { name: "Keyboard shortcuts", href: "/shortcuts", section: "Tools" },
      { name: "Network & internet", href: "/network", module: "network", section: "Tools" },
    ],
  },
];

const mobileTabs = [
  { name: "Home", href: "/", icon: LayoutDashboard, module: undefined as ModuleKey | undefined },
  { name: "Invoices", href: "/invoices", icon: FileText, module: "invoices" as ModuleKey },
  { name: "Customers", href: "/customers", icon: Users, module: "customers" as ModuleKey },
  { name: "Receipts", href: "/receipts", icon: Wallet, module: "receipts" as ModuleKey },
];

function moduleForPath(pathname: string): ModuleKey | undefined {
  const items = groups.flatMap((g) => g.items).filter((item) => item.module && item.href !== "/");
  items.sort((a, b) => b.href.length - a.href.length);
  return items.find((item) => pathname === item.href || pathname.startsWith(`${item.href}/`))?.module;
}

function isActive(pathname: string, href: string) {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(href + "/");
}

function BooksUserButton({ onSignOut, canSwitch, companyName, role }: { onSignOut: () => void; canSwitch: boolean; companyName: string; role: string }) {
  const user = peekLocalUser();
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const chipRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) { if (event.key === "Escape") setMenu(false); return; }
      if (chipRef.current && !chipRef.current.contains(event.target as Node)) setMenu(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [menu]);
  const [chooser, setChooser] = useState(false);
  const label = user?.displayName ?? user?.primaryEmail ?? "Staff";

  /** Ends this window's sign-in. `all` also forgets what this window and the main PC remember for the other companies. */
  const endSignIn = async (all: boolean) => {
    setBusy(true);
    const sid = netSessionId();
    if (all) {
      // Fix 177: "Sign out of ALL companies" forgets what this window remembered for other companies, and the main PC drops what it parked.
      forgetAllRemembered();
      // Fix 915: asked while this sign-in still counts, or the main PC refuses it; never waits more than 3 seconds
      const told = import("@/lib/companies").then((m) => m.companyRequest("/__desktop/companies/forget", { all: true })).catch(() => undefined);
      await Promise.race([told, new Promise((done) => window.setTimeout(done, 3000))]);
    }
    if (sid) {
      void fetch("/__desktop/logout", {
        method: "POST",
        headers: { "content-type": "application/json", "x-sjmr-net-session": sid },
        body: JSON.stringify({ sessionId: sid }),
      }).catch(() => undefined);
    }
    clearNetSession();
    clearLocalUser();
    try {
      sessionStorage.removeItem("sjmr-branding-session");
    } catch {
      /* ignore */
    }
    try {
      window.history.replaceState(null, "", window.location.pathname || "/");
    } catch {
      /* ignore */
    }
    onSignOut();
  };

  /** Fix 227: sign out of this company and open another one in one step (the main PC ends this sign-in, nothing is remembered for it). */
  const signOutAndOpen = async (id: string) => {
    const { companyRequest } = await import("@/lib/companies");
    await companyRequest("/__desktop/companies/open", { id, username: "", password: "", signOutCurrent: true });
    const { announceCompanySwitch } = await import("@/lib/remember-signin");
    announceCompanySwitch();
    clearNetSession();
    clearLocalUser({ quiet: true });
    try {
      sessionStorage.setItem("sjmr.company-changed", "1");
    } catch {
      /* ignore */
    }
    window.location.assign("/login");
  };

  const press = () => {
    if (!canSwitch) {
      endSignIn(false);
      return;
    }
    setBusy(true);
    void import("@/lib/companies")
      .then((m) => m.listCompanies())
      .then((list) => {
        setBusy(false);
        if ((list.companies || []).length > 1) setChooser(true);
        else endSignIn(false);
      })
      .catch(() => endSignIn(false));
  };

  return (
    <div className="relative" ref={chipRef}>
      <button
        type="button"
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={menu}
        className="flex items-center gap-2 rounded-full border border-border bg-surface py-1 pl-1 pr-2.5 text-left hover:bg-sunken"
        onClick={() => setMenu((v) => !v)}
      >
        <span className="grid h-8 w-8 place-items-center rounded-full bg-ink text-xs font-semibold text-white">{initialsOf(label)}</span>
        <span className="hidden min-w-0 md:block">
          <span className="block max-w-[11rem] truncate text-sm font-semibold leading-tight">{busy ? "Signing out…" : label}</span>
          <span className="block text-[10px] uppercase tracking-wide text-muted">{role || "Staff"}</span>
        </span>
        <ChevronDown className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
      </button>
      {menu ? (
        <div role="menu" className="absolute right-0 z-40 mt-2 w-44 rounded-lg border border-border bg-surface p-1 shadow-lg">
          {/* Fix 689: every user reaches their own preferences, with or without Settings access */}
          <a role="menuitem" href="/settings#ui" className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-sunken" onClick={() => setMenu(false)} data-my-prefs-link>
            Display
          </a>
          <button
            type="button"
            role="menuitem"
            disabled={busy}
            className="w-full rounded-md px-3 py-2 text-left text-sm hover:bg-sunken"
            onClick={() => {
              setMenu(false);
              press();
            }}
          >
            Sign out
          </button>
        </div>
      ) : null}
      {chooser ? (
        <SignOutChooser
          currentName={companyName}
          userName={label}
          onCancel={() => setChooser(false)}
          onJustSignOut={() => {
            setChooser(false);
            endSignIn(false);
          }}
          onSignOutAll={() => {
            setChooser(false);
            endSignIn(true);
          }}
          onOpen={signOutAndOpen}
        />
      ) : null}
    </div>
  );
}

function noteForcedSignOut(body: { reason?: string; user?: string }) {
  try {
    sessionStorage.setItem("sjmr.forced-signout", "1");
    if (body.reason === "replaced") {
      const who = String(body.user || "this user");
      sessionStorage.setItem("sjmr.forced-signout-why", `You were signed out because ${who} signed in on another computer.`);
    } else if (body.reason === "account") {
      sessionStorage.setItem("sjmr.forced-signout-why", "You were signed out because your user was changed: a new password, or the user was switched off. Sign in again.");
    }
  } catch {
    /* ignore */
  }
}

export function AppShell({
  children,
  onSignOut,
}: {
  children: ReactNode;
  onSignOut: () => void;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const routeHash = useRouterState({ select: (s) => s.location.hash });
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const historyForm = isHistoryFormLocation(pathname, searchStr);
  const [childWindow, setChildWindow] = useState(() => (typeof window === "undefined" ? false : isChildWindow()));
  const [closeHint, setCloseHint] = useState(false);
  const formOnly = isFormOnlyLocation(pathname, searchStr, childWindow);
  const user = peekLocalUser();
  const app = useApp();
  const { staff, settings, loading, can } = app;
  useAppPoll();
  useEffect(() => installModalScrollGuard(document, window), []);
  useDocSavedRefresh(settings?.company_name || "");
  useBooksChangedRefresh();
  const uiPrefs = useUiPrefs();
  const showItem = (item: { module?: ModuleKey; href?: string; adminOnly?: boolean }) => {
    if (item.adminOnly) {
      const role = String(staff?.role || "").toUpperCase();
      if (role !== "ADMIN" && role !== "SUPERADMIN") return false;
      if (!officeLicense()) return false;
    }
    // The Developer screen is for the SuperAdmin only, and only once the role is known: while the profile could not load nothing is shown.
    if (item.href === "/manufacturing" && !can("manufacturing", "view")) return false;
    // Fix 936: these screens are there only while their switch is on
    if (item.href === "/price-lists" && settings?.price_lists_on !== true) return false;
    if (item.href === "/repeat-invoices" && settings?.repeat_invoices_on !== true) return false;
    if (item.href === "/payment-reminders" && !(settings?.reminders_on === true && can("invoices", "view"))) return false;
    if (item.href === "/staff-benefits" && settings?.staff_benefits_on !== true) return false;
    if (item.href === "/bank-reconciliation" && !(settings?.bank_recon_on === true && can("bankRecon", "view"))) return false; // Fix 935
    // Fix 764: screens with their own licence box
    const screenBox: Record<string, string> = { "/manufacturing": "manufacturing", "/supplier-einvoices": "supplierEinvoices", "/coh-excel": "cohExcel", "/business-health": "businessHealth", "/expense-entry": "expenseEntry" };
    if (item.href && screenBox[item.href] && !moduleInLicence(screenBox[item.href])) return false;
    if (item.module === "database" && String(staff?.role || "").toUpperCase() !== "SUPERADMIN") return false;
    if (item.module && settings && !isModuleEnabled(settings.module_flags, item.module)) return false;
    if (item.module === "jobs" && settings && !jobWorkOn(settings)) return false; // Fix 862: Settings > Job Work
    if (item.module && staff && !can(item.module, "view")) return false;
    if (item.module === "whatsapp" && settings?.wa_user_enabled === false) return false;
    if (item.href === "/whatsapp-log" && settings?.wa_show_log === false) return false;
    if (item.href === "/gst-returns" && !packFeatures(settings?.tax_regime || "").partyState) return false;
    // Fix 257: the UAE e-invoicing screen is for companies that use the UAE tax rules.
    // Fix 262: and only while the company switch Settings > E-invoicing is on (default off).
    if (item.href === "/e-invoicing" && (normalizeRegime(settings?.tax_regime) !== "AE" || settings?.einvoice_enabled !== true)) return false;
    // Fix 468: received supplier e-invoices, only while e-invoicing and "Receive supplier e-invoices" are on
    if (item.href === "/supplier-einvoices" && (normalizeRegime(settings?.tax_regime) !== "AE" || settings?.einvoice_enabled !== true || settings?.einvoice_receive !== true)) return false;
    // Fix 667: the COH Excel screen (send list, history, check) only while COH Excel is on and a workbook is saved in Settings.
    if (item.href === "/coh-excel" && (!cohFeatureOn(settings?.coh_enabled, staff?.role) || !String(settings?.coh_xlsx_path || "").trim())) return false;
    // Fix 230: profit, cash and stock figures are for the administrator and the accountant (the page and the action check it too).
    if (item.href === "/business-health" && !["ADMIN", "SUPERADMIN", "ACCOUNTANT"].includes(String(staff?.role || "").toUpperCase())) return false;
    return true;
  };
  /** The Reports entry names the open company's tax: GST for India, VAT otherwise. */
  const navName = (item: { name: string; href?: string }) =>
    item.href !== "/reports" ? item.name
      : packFeatures(settings?.tax_regime || "").partyState ? "Reports & GST"
      : normalizeRegime(settings?.tax_regime) === "GEN" ? (noTaxCompany("GEN") ? "Reports" : `Reports & ${taxNameOf("GEN")}`)
      : item.name;
  // Only the screens this user may open; a group with none left is not drawn.
  const settingsEntries = settingsEntriesFor(app);
  const settingsRoute = settingsSectionForRoute(pathname, routeHash);
  const inSettings = settingsRoute && settingsEntries.some(({ id }) => id === settingsRoute.id);
  const visibleGroups = groups.map((g) => {
    if (g.title === "Administration") return { ...g, title: "Settings", single: true, items: settingsEntries.length > 1 ? [{ name: "Settings", href: "/settings" }] : [] };
    if (g.title === "Developer") return { ...g, items: [] };
    return { ...g, items: g.items.filter(showItem) };
  }).filter((g) => g.items.length > 0);
  const screen = inSettings ? <SettingsWorkspace entries={settingsEntries} section={settingsRoute.id} desktop={Boolean(officeLicense())}>{children}</SettingsWorkspace> : children;
  const pathModule = moduleForPath(pathname);
  const settingsHomeAvailable = pathname === "/settings" && settingsEntries.length > 1;
  const moduleOff = Boolean(!settingsHomeAvailable && settings && pathModule && pathModule !== "database" && (!isModuleEnabled(settings.module_flags, pathModule) || (pathModule === "jobs" && !jobWorkOn(settings))));

  const router = useRouter();
  const [openNote, setOpenNote] = useState("");
  const [discarding, setDiscarding] = useState(false);
  const [discardKind, setDiscardKind] = useState<"close" | "leave">("close");
  const [discardCanSave, setDiscardCanSave] = useState(false);
  const [discardSaving, setDiscardSaving] = useState(false);
  const [discardSaveError, setDiscardSaveError] = useState("");
  const discardRef = useRef<HTMLDivElement>(null);
  useConfirmDialog(discarding, discardRef, {
    onConfirm: () => answerDiscard(true),
    onCancel: () => answerDiscard(false),
  });
  const blocker = useBlocker({
    shouldBlockFn: () => (consumeNavigationBypass() ? false : hasUnsaved()),
    withResolver: true,
    enableBeforeUnload: false,
  });
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;
  // An elevated database operation (PostgreSQL install / update, move, go back) started here or in another window locks this window too and shows how far it is.
  useEffect(() => startNativeWatcher(), []);
  useEffect(() => {
    if (blocker.status !== "blocked") return;
    let live = true;
    void askDiscard("leave").then((ok) => {
      if (!live) return;
      const current = blockerRef.current;
      if (ok) {
        skipNextUnloadPrompt();
        current.proceed?.();
      } else {
        current.reset?.();
      }
    });
    return () => {
      live = false;
    };
  }, [blocker.status]);

  useEffect(() => {
    noteChildWindow();
    const child = isChildWindow();
    setChildWindow(child);
    if (!child || isDesktopChild() || searchHasChild(window.location.search)) return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("child", "1");
      const next = `${url.pathname}${url.search}${url.hash}`;
      window.history.replaceState(window.history.state, "", next);
    } catch {
      /* the in-memory child surface still hides the sidebar */
    }
  }, [pathname, searchStr]);

  // Fix 689: this user's own preferences (none saved = the company value)
  const myPrefs = useMyPrefs();
  useEffect(() => {
    if (!staff?.id) {
      setMyPrefs({});
      return;
    }
    let live = true;
    void getMyPreferences()
      .then((r) => { if (live) setMyPrefs(r.prefs); })
      .catch(() => { if (live) setMyPrefs({}); });
    return () => { live = false; };
  }, [staff?.id]);
  useEffect(() => {
    if (!settings) {
      resetUiPrefs();
      return;
    }
    publishUiPrefs(prefsFromSettings(mergeUserPrefs(settings as unknown as Record<string, unknown>, myPrefs) as unknown as typeof settings));
    markUiPrefsReady(true);
  }, [settings, myPrefs]);

  useEffect(() => keepLinksInside(router), [router]);

  useEffect(() => registerAppNavigator((href) => {
    void router.navigate({ href });
  }), [router]);

  useEffect(() => {
    const stop = subscribeOpenMessage((message) => setOpenNote(message));
    return () => {
      stop();
    };
  }, []);

  useEffect(() => {
    const stop = subscribeDiscard(() => {
      const cur = discardAsk();
      setDiscarding(Boolean(cur));
      setDiscardKind(cur?.kind || "close");
      setDiscardCanSave(Boolean(cur) && canSaveUnsaved());
      setDiscardSaving(false);
      setDiscardSaveError("");
    });
    return () => {
      stop();
    };
  }, []);

  useEffect(() => {
    const onBefore = (event: BeforeUnloadEvent) => {
      if (isChildWindow()) return;
      if (!shouldPromptUnload()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    const onAllow = () => skipNextUnloadPrompt();
    const onRefused = () => setCloseHint(true);
    window.addEventListener("beforeunload", onBefore);
    window.addEventListener("sjmr-allow-unload", onAllow);
    window.addEventListener("sjmr-close-refused", onRefused);
    const office = (window as Window & { sjmrOffice?: { onCloseRequested?: (cb: () => void) => () => void } }).sjmrOffice;
    const stop = office?.onCloseRequested?.(() => {
      if (isDesktopChild()) void closeCurrentSurface(true);
    });
    return () => {
      window.removeEventListener("beforeunload", onBefore);
      window.removeEventListener("sjmr-allow-unload", onAllow);
      window.removeEventListener("sjmr-close-refused", onRefused);
      stop?.();
    };
  }, []);

  useEffect(() => {
    let timer = 0;
    // Fix 294: a PC or phone that works on the main PC's books but holds no sign-in session (for example the app was closed with Exit, or the main PC
    // ended it) must show the sign-in page, not a dashboard full of "Sign in to this company first". Checked twice, 3 seconds apart, so a sign-in
    // that is just being finished is never cut off.
    const noSessionCheck = async () => {
      if (netSessionId() || !peekLocalUser()) return;
      const { isClientOfMainPc } = await import("@/lib/server-fn-client");
      if (!(await isClientOfMainPc())) return;
      await new Promise((resolve) => window.setTimeout(resolve, 3000));
      if (netSessionId() || !peekLocalUser()) return;
      clearLocalUser({ quiet: true });
    };
    if (!isChildWindow()) {
      const ping = () => {
        const sid = netSessionId();
        if (!sid) {
          void noSessionCheck().catch(() => undefined);
          return;
        }
        void fetch("/__desktop/heartbeat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId: sid }),
        })
          .then(async (res) => {
            const body = (await res.json().catch(() => ({}))) as { companyChanged?: boolean; signedOut?: boolean; reason?: string; user?: string };
            if (body.signedOut) {
              noteForcedSignOut(body);
              clearNetSession();
              clearLocalUser();
              return;
            }
            if (!body.companyChanged) return;
            try {
              if (sessionStorage.getItem("sjmr.expect-company")) return;
            } catch {
              /* ignore */
            }
            try {
              sessionStorage.setItem("sjmr.company-changed", "1");
            } catch {
              /* ignore */
            }
            clearNetSession();
            clearLocalUser({ quiet: true });
          })
          .catch(() => undefined);
      };
      ping();
      timer = window.setInterval(ping, 25000);
    }
    return () => {
      if (timer) window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let lastSent = 0;
    const sendActivity = () => {
      const now = Date.now();
      if (now - lastSent < 30_000) return;
      const sid = netSessionId();
      if (!sid) return;
      lastSent = now;
      void fetch("/__desktop/activity", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-sjmr-net-session": sid,
        },
        body: JSON.stringify({ sessionId: sid }),
      })
        .then(async (res) => {
          const body = (await res.json().catch(() => ({}))) as { signedOut?: boolean; reason?: string; user?: string };
          if (!body.signedOut) return;
          noteForcedSignOut(body);
          clearNetSession();
          clearLocalUser();
        })
        .catch(() => undefined);
    };
    const opts: AddEventListenerOptions = { passive: true };
    window.addEventListener("pointerdown", sendActivity, opts);
    window.addEventListener("keydown", sendActivity, opts);
    window.addEventListener("wheel", sendActivity, opts);
    window.addEventListener("touchstart", sendActivity, opts);
    return () => {
      window.removeEventListener("pointerdown", sendActivity);
      window.removeEventListener("keydown", sendActivity);
      window.removeEventListener("wheel", sendActivity);
      window.removeEventListener("touchstart", sendActivity);
    };
  }, []);

  useEffect(() => {
    // A child window (invoice, receipt ...) also watches the open company: it keeps the tax rules and the screen of the company it
    // was opened in, so after a switch it must close instead of posting into the other company's books.
    const child = isChildWindow();
    let live = true;
    let seen = "";
    let differentGenerationAnswers = 0;
    const tick = () => {
      void import("@/lib/lan-sql").then(async ({ booksStatus }) => {
        const status = await booksStatus();
        if (!live) return;
        const id = String(status?.companyId || "");
        if (!id) return;
        const generation = Number(status?.booksGeneration || 0);
        if (!seen) {
          seen = id;
          bindCompany(id, generation);
          return;
        }
        // Plan v3 8.3: the company moved to the new database while this window was open: sign in again.
        if (id === seen && generation !== Number(boundGenerationValue() || 0)) {
          // Fix 283: a status read during a company open can show a passing generation; one odd answer is not a move to another database.
          // Two answers in a row are (a request that really uses the old generation is refused with 409 at once and signs out anyway).
          differentGenerationAnswers += 1;
          if (differentGenerationAnswers < 2) return;
          live = false;
          window.location.replace("/login");
          return;
        }
        if (id === seen) {
          differentGenerationAnswers = 0;
          return;
        }
        if (child) {
          live = false;
          try {
            window.close();
          } catch {
            /* the browser kept it open */
          }
          window.location.replace("/login");
          return;
        }
        try {
          if (sessionStorage.getItem("sjmr.expect-company")) {
            seen = id;
            bindCompany(id, Number(status?.booksGeneration || 0));
            return;
          }
        } catch {
          /* ignore */
        }
        try {
          sessionStorage.setItem("sjmr.company-changed", "1");
        } catch {
          /* ignore */
        }
        clearLocalUser({ quiet: true });
        window.location.assign("/login");
      }).catch(() => undefined);
    };
    tick();
    const watch = window.setInterval(tick, 25000);
    // Fix 177: the main window announces a company change, so a child window closes at that moment instead of at the next check.
    const stopListening = child
      ? listenCompanySwitch(() => {
          if (!live) return;
          live = false;
          try {
            window.close();
          } catch {
            /* the browser kept it open */
          }
          window.location.replace("/login");
        })
      : () => undefined;
    return () => {
      live = false;
      window.clearInterval(watch);
      stopListening();
    };
  }, []);
  const [open, setOpen] = useState(false);
  const [about, setAbout] = useState(false);
  const [mySignature, setMySignature] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [licence, setLicence] = useState<LicenseSnap | null>(null);
  const [buildInfo, setBuildInfo] = useState<{ version?: string; commit?: string; built?: string } | null>(null);
  const [idleWarn, setIdleWarn] = useState(false);
  const [securityDown, setSecurityDown] = useState(false);
  const [securityBlock, setSecurityBlock] = useState("");
  const branding = usePublicBranding();
  const appName = settings?.software_name || DEFAULT_SOFTWARE_NAME;
  const brand = splitSoftwareName(appName);
  const who = staff?.name || user?.displayName || "Staff";
  const crumb = inSettings ? ["Settings", settingsRoute.label] : pagePath(groups.map((g) => ({ ...g, items: g.items.map((item) => ({ ...item, name: navName(item) })) })), pathname);
  // The black title bar, the taskbar and Alt+Tab show the company first (Owner 2026-11-03).
  useEffect(() => {
    if (typeof document === "undefined") return;
    const wanted = windowTitle(settings?.company_name || "", appName);
    document.title = wanted;
    // The page's own head sets a plain title on every route change: put the company title back at once.
    const titleEl = document.querySelector("title");
    if (!titleEl || typeof MutationObserver === "undefined") return;
    const keep = new MutationObserver(() => {
      if (document.title !== wanted) document.title = wanted;
    });
    keep.observe(titleEl, { childList: true, characterData: true, subtree: true });
    return () => keep.disconnect();
  }, [settings?.company_name, appName, pathname]);
  // Fix 946: a document form or a print preview is open, so a PDF is likely: the main PC gets its PDF browser ready now, not after Save.
  const pdfAfterSave = Boolean(settings) && settings?.auto_download_pdf !== false;
  useEffect(() => {
    if (pdfAfterSave && PDF_SOON_PATH.test(pathname)) warmPdfSoon();
  }, [pdfAfterSave, pathname]);
  useEffect(() => {
    window.addEventListener(PRINT_PREVIEW_EVENT, warmPdfSoon);
    return () => window.removeEventListener(PRINT_PREVIEW_EVENT, warmPdfSoon);
  }, []);
  const logoSrc = settings?.software_logo_url || settings?.software_icon_url || DEFAULT_SOFTWARE_ICON;
  const superMode = isSuperAdminId(staff?.user_id || user?.id);
  useEffect(() => {
    if (isChildWindow()) return;
    let live = true;
    const pull = () => {
      void readLicenceStatus().then((row) => {
        if (live) setLicence(row);
      });
    };
    pull();
    const onChange = () => pull();
    window.addEventListener("sjmr-licence-changed", onChange);
    const stopTimer = visibleInterval(pull, 60_000);
    return () => {
      live = false;
      window.removeEventListener("sjmr-licence-changed", onChange);
      stopTimer();
    };
  }, []);

  useEffect(() => {
    if (!superMode) {
      setSecurityDown(false);
      setSecurityBlock("");
      setIdleWarn(false);
      return;
    }
    let stop = false;
    let left = false;
    const signOutNow = (why: string) => {
      if (stop || left) return;
      left = true;
      // Fix 189: a sign-out the person did not ask for always says why on the sign-in page (before, it showed nothing).
      try {
        sessionStorage.setItem("sjmr.forced-signout", "1");
        sessionStorage.setItem("sjmr.forced-signout-why", why);
      } catch {
        /* ignore */
      }
      setIdleWarn(false);
      setSecurityDown(false);
      clearSuperAdminAcceptance();
      clearLocalUser();
      onSignOut();
    };
    const apply = (sec: SuperAdminSecurity) => {
      if (stop || left) return;
      const action = securitySessionAction(sec.phase);
      if (action === "pause") {
        setSecurityDown(true);
        setSecurityBlock("");
        setIdleWarn(false);
        return;
      }
      setSecurityDown(false);
      if (action === "block") {
        setSecurityBlock("SuperAdmin security on this PC is damaged. The default password was not restored. Restore the installation security file, or use the authenticated recovery on this PC.");
        setIdleWarn(false);
        return;
      }
      setSecurityBlock("");
      if (action === "sign-out") {
        signOutNow(`Signed out: the Developer (SuperAdmin) session on this PC is ${sec.phase}${sec.reason ? ` (${sec.reason})` : ""}. Sign in again.`);
        return;
      }
      if (!sec.sessionOk) return;
      if (sec.idleDisabled) {
        setIdleWarn(false);
        return;
      }
      const timeout = sec.idleMinutes * 60_000;
      if (sec.remainingMs <= 0) {
        setIdleWarn(false);
        signOutNow(`Signed out after ${sec.idleMinutes} minutes without activity (Developer security setting).`);
        return;
      }
      setIdleWarn(sec.remainingMs <= warnLeadMs(timeout));
    };
    const poll = () => {
      void refreshSuperAdminSecurity()
        .then((sec) => {
          if (!stop) apply(sec);
        })
        .catch((err) => {
          if (stop || left || isSecurityStale(err)) return;
          if (isSecurityUnavailable(err)) {
            setSecurityDown(true);
            setSecurityBlock("");
            setIdleWarn(false);
            return;
          }
          if (err instanceof SecurityRequestError && err.category === "damaged") {
            setSecurityDown(false);
            setSecurityBlock(err.message);
            setIdleWarn(false);
            return;
          }
          signOutNow(`Signed out: the Developer security check failed (${err instanceof Error ? err.message : "unknown error"}). Sign in again.`);
        });
    };
    poll();
    const timer = window.setInterval(poll, 15000);
    const bump = () => {
      const sec = readSuperAdminSecurity();
      if (securitySessionAction(sec.phase) !== "keep" || !sec.sessionOk || sec.idleDisabled) return;
      void touchSuperAdminActivity(false);
    };
    const events = ["mousemove", "keydown", "click", "touchstart"] as const;
    events.forEach((eventName) => window.addEventListener(eventName, bump));
    const onSecurity = () => apply(readSuperAdminSecurity());
    window.addEventListener("sjmr-superadmin-security", onSecurity);
    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel("sjmr-superadmin-policy");
      channel.onmessage = () => {
        if (!stop) poll();
      };
    }
    return () => {
      stop = true;
      window.clearInterval(timer);
      events.forEach((eventName) => window.removeEventListener(eventName, bump));
      window.removeEventListener("sjmr-superadmin-security", onSecurity);
      channel?.close();
    };
  }, [superMode, onSignOut]);

  useEffect(() => {
    if (!about && !feedbackOpen) return;
    let stop = false;
    void fetch("/sjmr-desktop.json")
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { version?: string; commit?: string; built?: string } | null) => {
        if (!stop) setBuildInfo(body);
      })
      .catch(() => {
        if (!stop) setBuildInfo(null);
      });
    return () => {
      stop = true;
    };
  }, [about, feedbackOpen]);

  useEffect(() => {
    const icon = settings?.software_icon_url || settings?.software_logo_url;
    if (!icon || typeof document === "undefined") return;
    let link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.href = icon;
  }, [settings?.software_icon_url, settings?.software_logo_url]);


  useEffect(() => {
    void import("@/lib/db-manage").then((m) => m.startAutoBackupLoop());
  }, []);


  return (
    <div className={cn("sjmr-shell flex min-h-dvh bg-bg text-fg", formOnly && "sjmr-child", historyForm && "sjmr-history-form")} data-form-only={formOnly ? "1" : undefined} data-history-form={historyForm ? "1" : undefined}>
      <DashboardAlerts key={staff?.user_id || "signed-out"} enabled={Boolean(staff) && !formOnly && !loading} />
      {openNote ? (
        <div className="no-print fixed inset-x-0 top-2 z-[70] mx-auto w-[min(36rem,calc(100%-1.5rem))] rounded-md border border-border bg-surface px-3 py-2 text-sm shadow">
          <div className="flex items-start justify-between gap-3">
            <p>{openNote}</p>
            <button type="button" className="text-xs font-semibold text-primary" onClick={() => setOpenNote("")}>Close</button>
          </div>
        </div>
      ) : null}
      <OperationBar />
      <ConnectionBar />
      <WaitNote />
      <UpdatePopup />
      <SyncApprovalPrompt role={String(staff?.role || "").toUpperCase()} />
      <SpeedNotice />
      {discarding ? (
        <div ref={discardRef} className="fixed inset-0 z-[80] grid place-items-center bg-ink/40 p-4" data-sjmr-confirm="">
          <div className="w-full max-w-md space-y-3 rounded-xl bg-surface p-4" role="dialog" aria-modal="true">
            <p className="text-sm">{discardPromptMessage(discardKind)}</p>
            <div className="flex justify-end gap-2">
              <button type="button" className="rounded-md border border-border px-3 py-2 text-sm" data-dialog-cancel="" onClick={() => answerDiscard(false)}>Cancel</button>
              <button type="button" className={discardCanSave ? "rounded-md border border-border px-3 py-2 text-sm font-semibold" : "rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-fg"} data-dialog-confirm={discardCanSave ? undefined : ""} disabled={discardSaving} onClick={() => answerDiscard(true)}>{discardKind === "close" ? "Discard & Close" : "Discard & leave"}</button>
              {discardCanSave ? (
                <button type="button" className="rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-fg" data-dialog-confirm="" disabled={discardSaving}
                  onClick={async () => {
                    setDiscardSaving(true);
                    setDiscardSaveError("");
                    const saved = await saveAllUnsaved();
                    setDiscardSaving(false);
                    if (saved) answerDiscard(true);
                    else setDiscardSaveError("Could not save. Check the message on the screen, then try again or choose Discard.");
                  }}>{discardSaving ? "Saving…" : discardKind === "close" ? "Save & Close" : "Save & leave"}</button>
              ) : null}
            </div>
            {discardSaveError ? <p className="text-xs text-danger" role="alert">{discardSaveError}</p> : null}
          </div>
        </div>
      ) : null}
      {formOnly ? (
        <main className={cn("sjmr-main min-w-0 w-full flex-1 p-4 pb-8 md:p-6", superMode && "pt-10")}>
          <div className="no-print mb-3 flex items-center justify-end gap-3">
            <button
              type="button"
              className="inline-flex min-h-9 items-center rounded-md border border-border bg-surface px-3 text-sm font-semibold hover:bg-sunken"
              onClick={() => {
                setCloseHint(false);
                void closeCurrentSurface(true);
              }}
            >
              Close
            </button>
            {closeHint ? <span className="text-sm text-muted">You can close this tab</span> : null}
          </div>
          {moduleOff ? (
            <div className="mx-auto max-w-lg rounded-xl border border-border bg-surface p-6">
              <h1 className="font-display text-xl font-semibold">Module switched off</h1>
              <p className="mt-2 text-sm text-muted">
                {historyForm
                  ? "This history is hidden for the company. Existing documents still open from other screens."
                  : "This module is hidden for the company. Existing documents that use its data still open from other screens. An administrator can switch it back on in Settings."}
              </p>
            </div>
          ) : screen}
        </main>
      ) : pathname === "/pos" && !moduleOff ? (
        <div className="fixed inset-0 z-40 flex min-h-dvh flex-col bg-white">{children}</div>
      ) : (
      <>
      <aside
        className={cn(
          "sjmr-side no-print sticky top-0 hidden h-dvh shrink-0 flex-col self-start bg-ink text-ink-fg md:flex",
          superMode && "pt-7",
        )}
        style={{ width: "var(--nav-width, 256px)", minWidth: "var(--nav-width, 256px)", maxWidth: "var(--nav-width, 256px)" }}
      >
        <div className="flex h-16 items-center gap-3 border-b border-white/10 px-4">
          <img src={logoSrc} alt="" className="h-9 w-9 object-contain" />
          <div>
            <div className="text-sm font-semibold leading-tight">{brand.title}</div>
            {brand.badge ? <div className="text-[11px] text-ink-muted">{brand.badge}</div> : null}
          </div>
        </div>
        <NavMenu groups={visibleGroups} canCreateReceipt={can("receipts", "add")} pathname={inSettings ? "/settings" : pathname} label={navName} userId={staff?.user_id || staff?.id} hotkey />
        <div className="border-t border-white/10 p-4 text-xs text-ink-muted">
          <div className="flex items-center gap-2">
            <HardDrive className="h-3.5 w-3.5 shrink-0" />
            Offline · books on this PC
          </div>
        </div>
      </aside>

      {open && (
        <div className="no-print fixed inset-0 z-40 md:hidden">
          <button className="absolute inset-0 bg-ink/50" aria-label="Close menu" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-72 flex-col bg-ink text-ink-fg">
            <div className="flex h-14 items-center justify-between px-4">
              <span className="text-sm font-semibold">Menu</span>
              <button type="button" onClick={() => setOpen(false)} className="rounded-md p-2 hover:bg-white/10">
                <X className="h-5 w-5" />
              </button>
            </div>
            <NavMenu groups={visibleGroups} canCreateReceipt={can("receipts", "add")} pathname={inSettings ? "/settings" : pathname} label={navName} userId={staff?.user_id || staff?.id} onNavigate={() => setOpen(false)} />
          </aside>
        </div>
      )}

      <div className={cn("sjmr-content flex min-w-0 flex-1 flex-col", superMode && "pt-7")}>
        <header className="no-print sticky top-0 z-30 flex h-14 items-center justify-between border-b border-border bg-surface/90 px-3 backdrop-blur md:h-12 md:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <button type="button" className="rounded-md p-2 md:hidden" onClick={() => setOpen(true)} aria-label="Open menu">
              <Menu className="h-5 w-5" />
            </button>
            {crumb ? (
              <nav aria-label="Open screen" className="flex min-w-0 items-center gap-2 text-sm text-muted">
                <span className="hidden truncate md:inline">{crumb[0]}</span>
                <span aria-hidden="true" className="hidden opacity-50 md:inline">›</span>
                <span className="truncate text-[15px] font-semibold text-ink">{crumb[1]}</span>
              </nav>
            ) : null}
          </div>
          <div className="flex items-center gap-2 md:gap-3">
            {childWindow || (!wantsNewWindow(uiPrefs) && isTxnDetailPath(pathname)) ? (
              <button
                type="button"
                className="inline-flex min-h-9 items-center rounded-md border border-border bg-surface px-3 text-sm font-semibold hover:bg-sunken"
                onClick={() => {
                  void closeCurrentSurface(isChildWindow());
                }}
              >
                Close
              </button>
            ) : null}
            <BooksUserButton
              onSignOut={onSignOut}
              canSwitch={!childWindow && Boolean(officeLicense()) && ["ADMIN", "SUPERADMIN"].includes(String(staff?.role || "").toUpperCase())}
              companyName={settings?.company_name || ""}
              role={String(staff?.role || "")}
            />
            {!childWindow ? (
              <button
                type="button"
                className="hidden text-sm text-muted underline-offset-4 hover:underline md:inline"
                onClick={() => {
                  if (isElectronUi()) {
                    window.close();
                    return;
                  }
                  void confirmChoice("Do you want to close SJMR Accounting?", {
                    title: "SJMR Accounting",
                    confirmLabel: "Yes",
                    cancelLabel: "No",
                  }).then((ok) => {
                    if (!ok) return;
                    skipNextUnloadPrompt();
                    window.close();
                    window.setTimeout(() => setCloseHint(true), 400);
                  });
                }}
              >
                Exit
              </button>
            ) : null}
            {closeHint && !childWindow ? <span className="text-sm text-muted">You can close this tab</span> : null}
            {settings?.user_signatures === true && staff && staff.role !== "SUPERADMIN" ? (
              <button
                type="button"
                className="whitespace-nowrap text-sm text-muted underline-offset-4 hover:underline"
                onClick={() => setMySignature(true)}
              >
                My signature
              </button>
            ) : null}
            <button
              type="button"
              className="whitespace-nowrap text-sm text-muted underline-offset-4 hover:underline"
              onClick={() => setAbout(true)}
            >
              About
            </button>
          </div>
        </header>
        {loading && !settings ? (
          <div className="border-b border-border bg-warn-bg px-4 py-2 text-center text-xs text-warn">
            Opening the books on this computer…
          </div>
        ) : null}
        {licence && licence.canPost === false ? (
          <div className="no-print border-b border-border bg-warn-bg px-4 py-2 text-center text-xs text-warn">
            {readOnlyBanner(licence.state)}
          </div>
        ) : null}
        <main className="sjmr-main min-w-0 flex-1 overflow-x-hidden p-4 pb-24 md:p-6 lg:p-8">
          {pathname === "/" ? <PhoneBrowserHint className="mb-4" /> : null}
          {moduleOff ? (
            <div className="mx-auto max-w-lg rounded-xl border border-border bg-surface p-6">
              <h1 className="font-display text-xl font-semibold">Module switched off</h1>
              <p className="mt-2 text-sm text-muted">This module is hidden for the company. Existing documents that use its data still open from other screens. An administrator can switch it back on in Settings.</p>
            </div>
          ) : screen}
        </main>
      </div>

      <nav className="no-print fixed bottom-0 left-0 right-0 z-30 border-t border-border bg-surface md:hidden">
        <div className="flex items-center justify-around pb-[env(safe-area-inset-bottom)]">
          {mobileTabs.filter(showItem).map((tab) => (
            <Link
              key={tab.href}
              to={tab.href as "/"}
              className={cn(
                "flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 py-2 text-[10px] font-medium",
                isActive(pathname, tab.href) ? "text-primary" : "text-muted",
              )}
            >
              <tab.icon className="h-5 w-5" />
              {tab.name}
            </Link>
          ))}
        </div>
      </nav>
      {mySignature ? <MySignatureDialog onClose={() => setMySignature(false)} /> : null}
      {about ? (
        <div className="no-print fixed inset-0 z-50 grid place-items-center bg-ink/40 p-2 sm:p-4" role="presentation" onClick={() => setAbout(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="sjmr-about-title"
            className="flex w-full max-w-3xl flex-col rounded-xl border border-border bg-surface shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="rounded-t-xl bg-primary px-4 py-3 text-primary-fg">
              <div className="flex items-start justify-between gap-3">
                <h2 id="sjmr-about-title" className="font-display text-xl font-semibold">{appName}</h2>
                {licence ? (
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1.5 rounded-full bg-surface px-2.5 py-1 text-xs font-semibold",
                      licence.state === "active" ? "text-success" : licence.state === "trial" ? "text-warn" : "text-danger",
                    )}
                  >
                    <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
                    {licenseStateLabel(licence.state)}
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-sm opacity-90">Accounting books on this PC.</p>
              {buildInfo?.version ? (
                <p className="mt-1 text-xs opacity-80" title={buildInfo.built || undefined}>
                  Version {buildInfo.version}
                  {buildInfo.commit ? ` · Build ${buildInfo.commit}` : ""}
                </p>
              ) : null}
            </div>
            <div className="space-y-2 px-4 py-2 sm:space-y-3 sm:py-3">
              <LicenceAbout />
              <UpdateCard compact />
              <div className="flex flex-wrap items-start gap-3 border-t border-border pt-3">
                <PcCheckPanel compact />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-b-xl border-t border-border bg-bg px-4 py-2">
              <BrandFooter productName={appName} branding={branding} compact />
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  className="min-h-9 rounded-md border border-primary bg-primary px-5 text-primary-fg text-sm font-medium hover:bg-sunken"
                  onClick={() => setAbout(false)}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
      </>
      )}
    </div>
  );
}

function bootBooks() {
  void import("@/lib/local-db")
    .then((m) => m.getLocalSql())
    .then(async () => {
      const [{ startAutoBackupLoop, maybeDailyLoginBackup }, { getMe }] = await Promise.all([
        import("@/lib/db-manage"),
        import("@/lib/server/masters"),
      ]);
      startAutoBackupLoop();
      let folder = "";
      try {
        const me = await getMe();
        folder = String(me.settings?.backup_folder || "");
      } catch {
        /* still take the daily copy */
      }
      return maybeDailyLoginBackup(folder);
    })
    .catch(() => undefined);
}

function DesktopSignIn({ onEntered }: { onEntered: () => void }) {
  const office = officeLicense();
  const [phase, setPhase] = useState<"check" | "gate" | "form" | "pending" | "setup">(office ? "check" : "form");
  const [booksExist, setBooksExist] = useState(false);
  const [pendingName, setPendingName] = useState("");

  useEffect(() => {
    let live = true;
    void (async () => {
      const desk = officeLicense();
      if (!desk) {
        if (live) setPhase("form");
        return;
      }
      try {
        const { booksStatus } = await import("@/lib/lan-sql");
        const books = await booksStatus();
        if (books?.firstSetupRequired) {
          if (live) setPhase("setup");
          return;
        }
        if (books?.pending) {
          if (!live) return;
          setPendingName(String(books.companyName || ""));
          setPhase("pending");
          return;
        }
        try {
          sessionStorage.removeItem("sjmr.expect-company");
        } catch {
          /* ignore */
        }
      } catch {
        /* the sign-in form still opens */
      }
      let status: LicenseSnap | null;
      try {
        status = await desk.status();
      } catch {
        status = null;
      }
      if (!live) return;
      const state = String(status?.state || "none");
      if (showFirstRunGate({ mainPc: true, state })) {
        try {
          const { booksStatus } = await import("@/lib/lan-sql");
          const books = await booksStatus({ full: true });
          if (live) setBooksExist(booksAlreadyExist(books));
        } catch {
          if (live) setBooksExist(false);
        }
        if (live) setPhase("gate");
        return;
      }
      try {
        const { booksStatus } = await import("@/lib/lan-sql");
        const books = await booksStatus({ full: true });
        if (shouldSeedVirginBooks({ mainPc: true, canPost: status?.canPost === true, books })) {
          const { seedCompanyAfterLicence } = await import("@/lib/license-status");
          await seedCompanyAfterLicence();
        }
      } catch {
        /* the sign-in form still opens */
      }
      if (live) setPhase("form");
    })();
    return () => {
      live = false;
    };
  }, []);

  if (phase === "setup") return <FirstCompanySetup />;
  if (phase === "pending") {
    return (
      <main className="grid min-h-dvh place-items-center bg-bg px-4">
        <PendingCompanySetup name={pendingName} />
      </main>
    );
  }
  if (phase === "gate") return <FirstRunLicence booksExist={booksExist} onSignIn={() => setPhase("form")} />;
  if (phase !== "form") {
    return <main className="grid min-h-dvh place-items-center bg-bg text-sm text-muted">Opening…</main>;
  }
  return <LoginForm onEntered={onEntered} />;
}

export function Guard({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<"boot" | "login" | "in">("boot");

  useEffect(() => {
    installPrintGuards();
    installAuthBridge();
    let stop = false;
    let startupChecked = !officeLicense();
    let firstSetup = false;
    const sync = () => {
      if (stop || !startupChecked) return;
      if (firstSetup) { setPhase("login"); return; }
      consumeEnterParam();
      if (!peekLocalUser()) {
        setPhase("login");
        return;
      }
      bootBooks();
      void primeWindowProfile().finally(() => { if (!stop) setPhase("in"); });
    };
    void (async () => {
      if (officeLicense()) {
        const { booksStatus } = await import("@/lib/lan-sql");
        firstSetup = (await booksStatus())?.firstSetupRequired === true;
      }
      startupChecked = true;
      if (firstSetup) {
        clearLocalUser();
        if (!stop) sync();
        return;
      }
      void import("@/lib/local-db").then((m) => m.warmupBooks()).catch(() => undefined);
      await requestSiblingSession();
      if (!stop) sync();
    })();
    const unsub = subscribeAuth(sync);
    return () => {
      stop = true;
      unsub();
    };
  }, []);

  if (phase === "boot") {
    return (
      <main className="grid min-h-dvh place-items-center bg-bg px-4 py-10">
        <p className="text-sm text-muted">Opening…</p>
      </main>
    );
  }

  if (phase === "login") {
    return (
      <DesktopSignIn
        onEntered={() => {
          bootBooks();
          void primeWindowProfile().finally(() => setPhase("in"));
        }}
      />
    );
  }

  return (
    <ShortcutProvider>
      <AppShell
        onSignOut={() => {
          setPhase("login");
        }}
      >
        {children}
      </AppShell>
      <PrintPreviewHost />
      <ChequePrintHost />
      <HiSecDialog />
      <CohAskDialog />
      <CohPreviewDialog />
      <CreditLimitDialog />
      <FreeRegisterDialog />
      <ConfirmChoiceDialog />
      <TypedConfirmDialog />
    </ShortcutProvider>
  );
}


