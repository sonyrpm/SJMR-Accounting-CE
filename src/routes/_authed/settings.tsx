import { StaffBenefitSettings } from "@/components/staff-benefit-settings";
import { DEFAULT_REMINDER_TEXT, reminderDays, REMINDER_TEXT_MAX, REMINDER_WORDS } from "@/lib/payment-reminders";
import {PettySettings} from "@/components/petty-cash-controls";
import { ManufacturingSettings } from "@/components/manufacturing-settings";
import { createFileRoute, Link, useLocation, useRouter } from "@tanstack/react-router";
import { DisplaySettings } from "@/components/display-settings";
import { ScopeCard, ScopeLabel } from "@/components/scope-card";
import { ReportDesignSettings } from "@/components/report-design-settings";
import { EInvoiceProviderRows } from "@/components/einvoice-provider-rows";
import { GstPortalRows } from "@/components/gst-portal-rows";
import { SmallBalanceRows } from "@/components/small-balance-card";
import { GeneralTaxCard } from "@/components/general-tax-card";
import { activeRegime, noTaxCompany, packMeta } from "@/lib/tax/meta";
import { Segmented, SettingRow, SettingsSection, SwitchControl } from "@/components/setting-row";
import { RoundOffSettingsPanel } from "@/components/round-off-panel";
import { settingsBatches, settingsSaveBase, settingsSavePayload } from "@/lib/settings-save";
import { SaveBar, SaveMark, useAutoSave } from "@/components/auto-save";
import type { ChangeOptions } from "@/lib/auto-save";
import { setupChecklist, taxCalcSummary } from "@/lib/settings-view";
import { SettingsWorkspace, settingsEntriesFor } from "@/components/settings-workspace";
import { settingsHref, settingsLink, type SettingsSectionId as SectionId } from "@/lib/settings-navigation";
import { listAudit } from "@/lib/server/masters";
import { ResetSectionBar, SectionHelpBlock } from "@/components/settings-reset";
import { isTaxSettingKey } from "@/lib/settings-access";
import { SETTINGS_CARD, askDiscard, bypassNextNavigationGuard } from "@/lib/unsaved";
import { savingFolderProblem } from "@/lib/folder-check";
import { bankDays } from "@/lib/bank-recon";
import { creditOverdueDays, creditRuleOf } from "@/lib/credit-limit";
import { NumberBox } from "@/components/number-box";
import { confirmChoice } from "@/components/confirm-dialog";
import { currencyName } from "@/lib/currency";
import { useEffect, useRef, useState } from "react";
import {
  HardDrive,
} from "lucide-react";
import { saveSettings } from "@/lib/server/masters";
import { listTaxRates } from "@/lib/server/tax-rates";
import { TaxRatesPanel } from "@/components/tax-rates-panel";
import { PlacesPanel } from "@/components/places-panel";
import { useApp } from "@/lib/use-app";
import { packFeatures, stateChoices } from "@/lib/tax/party-tax";
import { Alert, Button, Card, Field, Input, Select, Textarea } from "@/components/ui";
import { CurrencyFields } from "@/components/currency-fields";
import { moneyDecimals } from "@/lib/money";
import { ImageUpload } from "@/components/image-upload";
import { isModuleEnabled, moduleInLicence } from "@/lib/module-flags";
import { parseJobSettings, type JobSettings } from "@/lib/job-settings";
import { listPostableAccounts } from "@/lib/server/income-accounts";
import { AccountPicker, type AccountChoice } from "@/components/account-picker";
import { InventoryCatalogSettings } from "@/components/inventory-catalog-settings";
import { StockValuationCard } from "@/components/stock-valuation-card";
import { AdjustDefaultsCard } from "@/components/adjust-defaults-card";
import { PDC_DAYS_HINT } from "@/lib/cash-accounts";
import { DOC_SEQUENCES, FY_MONTHS, fyStartMonth, fyStartMonthName, normalizeWidth, parseDocWidths, resolvePrefix, startNumberFor, withStartNumber } from "@/lib/doc-sequence";
import { StartNumberBox } from "@/components/start-number-box";
import { localTodayISO } from "@/lib/utils";
import { previewDocumentNumbers } from "@/lib/server/doc-numbers";
import { LicenseActivateDialog } from "@/components/license-gate";
import { officeLicense } from "@/lib/license-status";
import { InstallCountCard } from "@/components/install-count-card";
import { FreeRegisterCard } from "@/components/free-register";
import { EXEMPTION_REASONS, trnProblem } from "@/lib/tax/packs/ae/einvoice-data";
import { ReturnToMainPc } from "@/components/client-mode-card";

export const Route = createFileRoute("/_authed/settings")({ component: Page });

const NUMBER_LABELS: Record<string, string> = {
  invoice: "Sales invoice prefix",
  proforma: "Proforma prefix",
  creditNote: "Credit note prefix",
  debitNote: "Debit note prefix",
  purchase: "Purchase bill prefix",
  purchaseOrder: "Purchase order prefix",
  receipt: "Receipt voucher prefix",
  vendorPayment: "Payment voucher prefix",
  quotation: "Quotation prefix",
  journal: "JV Format",
  advance: "Employee advance prefix",
  payroll: "Payroll run prefix",
  salaryPayment: "Salary payment prefix",
};

const PREFIX_FIELDS = ["invoice_prefix", "proforma_prefix", "credit_note_prefix", "debit_note_prefix", "purchase_prefix", "purchase_order_prefix", "receipt_prefix", "vendor_payment_prefix", "quotation_prefix", "jv_prefix", "advance_prefix", "payroll_prefix", "emp_payment_prefix"] as const;

// Fix 926: pages where a user without "Settings: Edit" can only look (the other pages have their own rule)
const LOOK_ONLY_SECTIONS: ReadonlySet<SectionId> = new Set<SectionId>(["company", "sales", "inventory", "jobs", "modules", "petty-cash", "numbering", "design", "pdf", "currency"]);
// Fix 928: pages where every line is for the whole company; Display and Stock & items say it on each card
const COMPANY_PAGES: ReadonlySet<SectionId> = new Set<SectionId>(["company", "currency", "tax", "einvoicing", "sales", "petty-cash", "jobs", "modules", "numbering", "design", "report-design"]);
const LOOK_ONLY_NOTE = "You can see these settings but not change them. Ask an administrator for the right to edit Settings.";

function Page() {
  const app = useApp();
  const { settings, staff, can, refresh } = app;
  const router = useRouter();
  const visibleSections = settingsEntriesFor(app);
  const linked = useLocation({ select: location => location.hash || new URLSearchParams(location.searchStr).get("section") || "" });
  // Fix 928: the address says which page is shown (so Back works), and an old link opens the new place of what it named
  const goal = settingsLink(linked);
  const named = "id" in goal ? visibleSections.find((entry) => entry.id === goal.id) : undefined;
  const section: SectionId = named && !named.path ? named.id : "home";
  const linkedAnchor = "id" in goal ? goal.anchor : "";
  const linkedAway = "href" in goal ? goal.href : named?.path ? settingsHref(named, goal.anchor) : "";
  const [ok, setOk] = useState("");
  const [err, setErr] = useState("");
  const [desktop, setDesktop] = useState<boolean | null>(null);
  const checkedDownloads = useRef(false);
  const [zipOk, setZipOk] = useState(false);
  const [installerFile, setInstallerFile] = useState("");
  const [sourceOk, setSourceOk] = useState(false);
  const [rateCount, setRateCount] = useState(0);
  const [mainPc, setMainPc] = useState(false);
  const [licenceOpen, setLicenceOpen] = useState(false);
  const taxFeatures = packFeatures("");
  const isAdminUser = staff?.role === "ADMIN" || staff?.role === "SUPERADMIN";
  // Fix 927: every setting saves by itself: a switch or a list at once, a text or number when its box is left. A refused text stays, with the reason.
  const { saver, change, area } = useAutoSave("settings-page", {
    batches: settingsBatches,
    drop: (key, value) => key === "pdc_alert_days" && (value === "" || value == null),
    send: async (keys, values, base) => {
      const data = settingsSavePayload(keys, values, { cohAllowed: false });
      if ("company_name" in data && !String(data.company_name ?? "").trim()) throw new Error("the company needs a name.");
      // Fix 926: a folder the main PC cannot use is refused here, not at the next backup
      for (const [key, kind] of [["backup_folder", "backup"], ["pdf_root_folder", "pdf"]] as const) {
        const problem = desktop && keys.includes(key) ? await savingFolderProblem(kind, data[key]) : "";
        if (problem) throw new Error(problem);
      }
      const readAgain = async () => {
        const read = await refresh().catch(() => null);
        return read && !read.isError ? (read.data?.settings as unknown as Record<string, unknown> | undefined) : undefined;
      };
      try {
        // Fix 683: send what the screen showed for these keys, so the server can refuse a save that undoes another window's change.
        await saveSettings({ data: { ...data, _base: { ...settingsSaveBase(saver.kept, data), ...base } } });
      } catch (e) {
        if (e instanceof Error && e.message.startsWith("Changed in another window")) {
          const now = await readAgain();
          if (now) saver.load(now);
          saver.rebase(keys);
          throw new Error('another window or PC changed this setting meanwhile. "Try again" saves your value, "Use the saved value" shows the other one.', { cause: e });
        }
        throw e;
      }
      return readAgain();
    },
  });
  const form = saver.values as Record<string, string | number | boolean | null>;
  useEffect(() => {
    if (settings) saver.load(settings as unknown as Record<string, unknown>);
  }, [settings, saver]);
  const mark = (at: string) => <SaveMark saver={saver} at={at} />;
  const [targetField, setTargetField] = useState("");
  useEffect(() => {
    if (!targetField) return;
    const target = document.getElementById(targetField) || document.getElementById("settings-section-title");
    if (target) {
      target.scrollIntoView({ block: target.clientHeight > window.innerHeight / 2 ? "start" : "center" });
      (target.querySelector<HTMLElement>("input, select, textarea, button, a") || target).focus({ preventScroll: true });
    }
    setTargetField("");
  }, [section, targetField]);
  useEffect(() => {
    void fetch("/sjmr-desktop.json")
      .then((r) => (r.ok ? r.json() : { installed: false }))
      .then((d) => setDesktop(Boolean(d?.installed)))
      .catch(() => setDesktop(false));
  }, []);
  useEffect(() => {
    if (section !== "system" || desktop !== false || checkedDownloads.current) return;
    checkedDownloads.current = true;
    void fetch("/downloads/latest.json", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((row) => {
        const file = row && typeof row.file === "string" ? row.file : "";
        if (!/^SJMR-Accounting-Setup-[A-Za-z0-9._-]+\.exe$/.test(file)) return;
        setInstallerFile(file);
        return fetch(`/downloads/${encodeURIComponent(file)}`, { method: "HEAD" }).then((r) => setZipOk(r.ok)).catch(() => setZipOk(false));
      })
      .catch(() => setZipOk(false));
    void fetch("/downloads/SJMR-Accounting-source.zip", { method: "HEAD" })
      .then((r) => setSourceOk(r.ok))
      .catch(() => setSourceOk(false));
  }, [section, desktop]);
  useEffect(() => {
    if (section !== "tax") return;
    void listTaxRates().then((rows) => setRateCount(rows.length)).catch(() => setRateCount(0));
  }, [section, ok, saver.version]);
  useEffect(() => {
    setMainPc(Boolean(officeLicense()));
  }, []);
  const canSave = can("settings", "edit");
  // Fix 688: tax and e-invoicing settings have their own permission row (an old user keeps what Settings gave them)
  const canTaxView = can("taxSettings", "view");
  const canTaxEdit = can("taxSettings", "edit");
  const canChange = (key: string) => isTaxSettingKey(key) ? canTaxEdit && (section === "tax" || section === "einvoicing" || canSave) : canSave;
  const setMany = (patch: Record<string, string | number | boolean | null>, options?: ChangeOptions) => {
    if (Object.keys(patch).every(canChange)) change(patch, options);
  };
  const set = (k: string, v: string | number | boolean, options?: ChangeOptions) => setMany({ [k]: v }, options);
  // Fix 926: one choice for negative stock (two separate ticks could both be on)
  const stockRule = form.negative_stock_block ? "BLOCK" : form.negative_stock_warn !== false ? "WARN" : "OFF";
  const setStockRule = (rule: "OFF" | "WARN" | "BLOCK") => {
    if (rule !== stockRule) setMany({ negative_stock_warn: rule !== "OFF", negative_stock_block: rule === "BLOCK" }, { at: "stock_rule" });
  };
  const creditRule = creditRuleOf(form.credit_limit_rule); // Fix 934
  const changeCurrency = async (code: string) => {
    const from = String(form.currency || "");
    const sure = await confirmChoice(
      `Change the company currency from ${currencyName(from) || from || "not set"} to ${currencyName(code) || code}? The amount in words on every document, old ones too, is then written in ${currencyName(code) || code}. Amounts are not converted.`,
      { title: "Company currency", confirmLabel: "Change it", cancelLabel: "Cancel", danger: true },
    );
    if (sure) set("currency", code, { typing: false });
  };
  const changeYearStart = async (month: number) => {
    const sure = await confirmChoice(
      `Start the financial year in ${FY_MONTHS[month - 1]}? "This year" on the dashboard and in reports, and the year in new document numbers, follow it. Saved numbers and entries do not change.`,
      { title: "Financial year start", confirmLabel: "Change it", cancelLabel: "Cancel" },
    );
    if (sure) set("fy_start", `${new Date().getFullYear()}-${String(month).padStart(2, "0")}-01`, { typing: false });
  };
  const widthMap = parseDocWidths(form.doc_number_widths);
  const numberingMode = String(form.numbering_mode || "CONTINUOUS") === "YEARLY" ? "YEARLY" : "CONTINUOUS";
  const numberingKey = section !== "numbering" ? "" : `${numberingMode}:${String(form.fy_start || "")}|${DOC_SEQUENCES.map((spec) => `${spec.kind}:${String(form[spec.prefixField] ?? "")}:${String(widthMap[spec.kind] ?? "auto")}`).join("|")}|${String(form.doc_number_starts || "")}`;
  const [numberPreview, setNumberPreview] = useState<Record<string, { next: string; warning: string; prefix: string; last: number; lastNo: string }>>({});
  useEffect(() => {
    if (!numberingKey) return;
    let live = true;
    const timer = window.setTimeout(() => {
      const widths = parseDocWidths(form.doc_number_widths);
      void previewDocumentNumbers({
        data: {
          numberingMode,
          fyStart: String(form.fy_start || ""),
          starts: String(form.doc_number_starts || "{}"),
          drafts: DOC_SEQUENCES.map((spec) => ({
            kind: spec.kind,
            prefix: String(form[spec.prefixField] ?? ""),
            width: widths[spec.kind] ?? "auto",
          })),
        },
      }).then((res) => {
        if (!live) return;
        const next: typeof numberPreview = {};
        for (const row of res.rows) next[row.kind] = { next: row.next, warning: row.warning, prefix: row.prefix, last: row.last, lastNo: row.lastNo };
        setNumberPreview(next);
      }).catch(() => undefined);
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-reads numbering only when the numbering key changes
  }, [numberingKey]);
  const setDocWidth = (kind: string, raw: string) => {
    const widths = parseDocWidths(form.doc_number_widths);
    widths[kind] = normalizeWidth(raw);
    set("doc_number_widths", JSON.stringify(widths), { at: `width:${kind}` });
  };
  // Fix 929: the start number belongs to the prefix as it is printed now, so INV/2026/ and INV/2027/ each have their own
  const seriesPrefix = (spec: (typeof DOC_SEQUENCES)[number]) => resolvePrefix(String(form[spec.prefixField] || "") || spec.defaultPrefix, localTodayISO(), String(form.fy_start || ""));
  const setDocStart = (spec: (typeof DOC_SEQUENCES)[number], text: string) =>
    set("doc_number_starts", withStartNumber(form.doc_number_starts, spec.kind, seriesPrefix(spec), text), { at: `start:${spec.kind}`, typing: false });
  const jobDeveloper = isModuleEnabled(settings?.module_flags, "jobs");
  const checklist = setupChecklist(settings, { desktop: desktop === true, noTax: noTaxCompany(), canEinvoice: !taxFeatures.partyState && visibleSections.some(({ id }) => id === "einvoicing") })
    .filter((row) => visibleSections.some((entry) => entry.id === row.section));
  const shownLink = useRef("");
  useEffect(() => {
    if (linkedAway) void router.navigate({ href: linkedAway, replace: true });
    else if (section !== "home" && shownLink.current !== linked) {
      shownLink.current = linked;
      setTargetField(linkedAnchor || "settings-section-title");
    } else if (section === "home") shownLink.current = "";
  }, [linkedAway, linked, linkedAnchor, section, router]);
  const openSection = async (id: SectionId, anchor = "") => {
    const entry = visibleSections.find((row) => row.id === id);
    if (!entry) return;
    // Fix 926: a card asks before changes are lost that it could not save by itself (Fix 927), for example a tax setup that was not activated
    if (id !== section && !(await askDiscard("leave", SETTINGS_CARD))) return;
    const href = settingsHref(entry, anchor);
    if (href === `/settings#${linked}`) return setTargetField(anchor || "settings-section-title");
    if (!entry.path) bypassNextNavigationGuard(); // a refused value of this page stays on the screen and in its note
    void router.navigate({ href });
  };
  /** A link to another Settings page; it also works while the boxes of this page are locked. */
  const jump = (id: SectionId, target?: string) => ({
    href: `/settings#${id}${target ? `/${target}` : ""}`,
    onClick: (event: { preventDefault: () => void }) => {
      event.preventDefault();
      void openSection(id, target);
    },
  });
  const lookOnly = !canSave && LOOK_ONLY_SECTIONS.has(section);
  const activeSection = visibleSections.find((entry) => entry.id === section);
  const canLogs = can("logs", "view");
  const [recentChanges, setRecentChanges] = useState<{ id: string; when: string; user: string; notes: string }[]>([]);
  const auditFresh = useRef<{ savedMessage: string; expiresAt: number } | null>(null);
  useEffect(() => {
    if (section !== "home" || !canLogs) return;
    if (auditFresh.current?.savedMessage === ok && auditFresh.current.expiresAt > Date.now()) return;
    let live = true;
    // A deep link or a quick section change can leave Overview before its summary is needed.
    const timer = window.setTimeout(() => {
      void listAudit({ data: { settingsSummary: true } })
        .then((res) => {
          if (!live) return;
          auditFresh.current = { savedMessage: ok, expiresAt: Date.now() + 30_000 };
          setRecentChanges(res.events.map((e) => ({ id: e.id, when: new Date(e.createdAt).toLocaleString(), user: e.userName, notes: e.notes })));
        })
        .catch(() => undefined);
    }, 150);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [section, canLogs, ok]);
  const jobPrefs = parseJobSettings(form.job_settings);
  const [jobAccounts, setJobAccounts] = useState<{ revenue: AccountChoice[]; expense: AccountChoice[] }>({ revenue: [], expense: [] });
  const [jobAccountErr, setJobAccountErr] = useState("");
  useEffect(() => {
    if (section !== "jobs" || !jobDeveloper) return;
    let live = true;
    listPostableAccounts()
      .then((rows) => {
        if (live) setJobAccounts(rows);
      })
      .catch((error: unknown) => {
        if (live) setJobAccountErr(error instanceof Error ? error.message : "Could not load accounts");
      });
    return () => {
      live = false;
    };
  }, [section, jobDeveloper]);
  const setJob = (patch: Partial<JobSettings>, options?: ChangeOptions) =>
    set("job_settings", JSON.stringify({ ...parseJobSettings(form.job_settings), ...patch }), { at: `job:${Object.keys(patch)[0]}`, ...options });

  // Fix 467: typed invoice lines (text without an item), just above the e-invoicing switch; UAE e-invoicing on = off and locked.
  const uaeEinvoiceOn = Boolean(form.einvoice_enabled) && moduleInLicence("einvoiceAE");
  const typedLinesSection = (
    <SettingsSection title="Invoice lines">
      <SettingRow title="Allow typed lines" mark={mark("allow_typed_lines")} hint={uaeEinvoiceOn ? "Off while e-invoicing is on: every tax invoice line must be an item from the list." : "On: a tax invoice line can be typed text without creating an item. Off: every line must be an item chosen from the list (Add new item / Add as service item stay available)."}>
        <SwitchControl on={!uaeEinvoiceOn && form.allow_typed_lines !== false} disabled={uaeEinvoiceOn || !canSave} label="Allow typed lines" onChange={(on) => set("allow_typed_lines", on)} />
      </SettingRow>
      <SettingRow title="Customer / vendor balance row" mark={mark("sale_customer_row")} hint="Invoice, quotation, proforma, purchase order, purchase bill, credit note and debit note on the PC: balance, overdue and credit limit of the chosen customer or vendor. Only for users who may see them and their balances.">
        <SwitchControl on={form.sale_customer_row !== false} disabled={!canSave} label="Customer / vendor balance row" onChange={(on) => set("sale_customer_row", on)} />
      </SettingRow>
      <SettingRow title="Stock and last price on lines" mark={mark("sale_line_facts")} hint="Under each item: the stock now and the last price with this customer or vendor. A click on the price uses it.">
        <SwitchControl on={form.sale_line_facts !== false} disabled={!canSave} label="Stock and last price on lines" onChange={(on) => set("sale_line_facts", on)} />
      </SettingRow>
    </SettingsSection>
  );

  const pickFolder = async (field: "pdf_root_folder" | "backup_folder") => {
    try {
      const r = await fetch("/__desktop/pick-folder", { method: "POST" });
      const j = (await r.json()) as { ok?: boolean; path?: string; error?: string };
      if (!r.ok && j?.error) setErr(j.error);
      if (j?.path) {
        if (field === "pdf_root_folder") {
          setMany({ pdf_root_folder: j.path, invoice_pdf_folder: j.path }, { typing: false, keep: true });
        } else {
          set(field, j.path, { typing: false, keep: true });
        }
      }
    } catch {
      setErr("Could not open folder picker");
    }
  };

  const openSteps = checklist.filter(({ done }) => !done);
  const homeExtra = (
    <>
      {checklist.length ? (
        <Card className="space-y-1" data-setup-checklist="">
          <h2 className="text-sm font-semibold">Setup: {checklist.length - openSteps.length} of {checklist.length} complete</h2>
          <p className="text-sm text-muted">{openSteps.length ? <>Still open: {openSteps.map((row, index) => (
            <span key={row.label}>{index ? ", " : ""}<button type="button" className="font-medium text-primary underline underline-offset-2" aria-label={`Set ${row.label}`} onClick={() => void openSection(row.section as SectionId, row.anchor)}>{row.label}</button></span>
          ))}</> : "Everything is filled in."}</p>
        </Card>
      ) : null}
      {can("logs", "view") ? (
        <Card className="space-y-2">
          <h2 className="text-sm font-semibold">Last changes</h2>
          {recentChanges.length ? (
            <ul className="space-y-1 text-sm">
              {recentChanges.slice(0, 5).map((row) => (
                <li key={row.id} className="break-words"><span className="text-muted">{row.when} · {row.user || "Unknown user"}</span> · {row.notes.replace(/_/g, " ")}</li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted">No settings changes recorded yet.</p>}
          <Link to="/logs" className="text-sm text-primary">Open Audit Trail</Link>
        </Card>
      ) : null}
    </>
  );

  return (
    <SettingsWorkspace entries={visibleSections} section={activeSection?.id ?? "home"} openSection={(id, anchor) => void openSection(id, anchor)} desktop={desktop === true} homeExtra={section === "home" ? homeExtra : null}>
      {section !== "home" && activeSection ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 id="settings-section-title" tabIndex={-1} className="font-display text-2xl font-semibold tracking-tight outline-none">{activeSection.label}</h1>
          {COMPANY_PAGES.has(section) ? <ScopeLabel scope="company" /> : null}
        </div>
      ) : null}
      <SaveBar saver={saver} />
      {ok && <Alert tone="success">{ok}</Alert>}
      {err && <Alert tone="danger">{err}</Alert>}
      {lookOnly ? <Alert tone="warn">{LOOK_ONLY_NOTE}</Alert> : null}
      {activeSection && section !== "home" ? <fieldset disabled={lookOnly} className="m-0 min-w-0 space-y-4 border-0 p-0" {...area}>
          <SectionHelpBlock id={section} />
          {section === "company" ? (
            <>
            <Card className="grid gap-3 sm:grid-cols-2">
              <h2 className="font-semibold sm:col-span-2">Company information</h2>
              <p className="sm:col-span-2 text-sm text-muted">Master company details used on tax invoices and proformas. Invoice design only chooses whether they print.</p>
              <Field label="Company name" mark={mark("company_name")} className="sm:col-span-2"><Input id="company-name" value={String(form.company_name || "")} onChange={(e) => set("company_name", e.target.value)} /></Field>
              <Field label="Company short name (PDF folder)" mark={mark("company_short_name")} className="sm:col-span-2"><Input maxLength={30} placeholder="Used as this company's folder inside PDF_SJMR" value={String(form.company_short_name || "")} onChange={(e) => set("company_short_name", e.target.value)} /></Field>
              {activeRegime() !== "GEN" && (!taxFeatures.partyState || String(form.company_name_ar || "")) ? <Field label="Arabic company name" mark={mark("company_name_ar")} className="sm:col-span-2"><Input value={String(form.company_name_ar || "")} onChange={(e) => set("company_name_ar", e.target.value)} dir="rtl" /></Field> : null}
              <Field label="Address" mark={mark("address")} className="sm:col-span-2"><Input value={String(form.address || "")} onChange={(e) => set("address", e.target.value)} /></Field>
              <Field label="Phone" mark={mark("phone")}><Input value={String(form.phone || "")} onChange={(e) => set("phone", e.target.value)} /></Field>
              <Field label="Email" mark={mark("email")}><Input value={String(form.email || "")} onChange={(e) => set("email", e.target.value)} /></Field>
              <Field label="Website" mark={mark("website")}><Input value={String(form.website || "")} placeholder="www.example.ae" onChange={(e) => set("website", e.target.value)} /></Field>
              {activeRegime() === "GEN" && noTaxCompany() ? null : <Field label={taxFeatures.partyState || activeRegime() === "GEN" ? taxFeatures.taxIdLabel : "VAT TRN"} mark={mark("vat_trn")} className="sm:col-span-2"><Input id="company-tax-number" disabled={!canTaxEdit} value={String(form.vat_trn || "")} onChange={(e) => set("vat_trn", e.target.value)} /></Field>}
              {activeRegime() === "AE" && String(form.vat_trn || "").trim() && trnProblem(form.vat_trn) ? <p className="text-sm font-medium text-warn sm:col-span-2" data-trn-warning>{trnProblem(form.vat_trn)}</p> : null}
              {taxFeatures.partyState ? (
                <>
                  <Field label="State" mark={mark("state_code")}>
                    <Select disabled={!canTaxEdit} value={String(form.state_code || "")} onChange={(e) => set("state_code", e.target.value)}>
                      <option value="">Taken from the {taxFeatures.taxIdLabel}</option>
                      {stateChoices("").map((st) => <option key={st.code} value={st.code}>{st.name} ({st.code})</option>)}
                    </Select>
                  </Field>
                  <Field label="Legal name (as registered)" mark={mark("legal_name")}><Input disabled={!canTaxEdit} value={String(form.legal_name || "")} onChange={(e) => set("legal_name", e.target.value)} /></Field>
                  <Field label="City" mark={mark("city")}><Input value={String(form.city || "")} onChange={(e) => set("city", e.target.value)} /></Field>
                  <Field label="PIN code" mark={mark("pincode")}><Input inputMode="numeric" maxLength={6} value={String(form.pincode || "")} onChange={(e) => set("pincode", e.target.value.replace(/\D/g, "").slice(0, 6))} /></Field>
                </>
              ) : null}
              <div id="company-pictures" tabIndex={-1} className="sm:col-span-2 space-y-3">
                <ImageUpload label="Company logo" value={form.logo_url ? String(form.logo_url) : null} onChange={(url) => set("logo_url", url || "")} />{mark("logo_url")}
                <ImageUpload label="Company stamp" preserveAlpha value={form.stamp_url ? String(form.stamp_url) : null} onChange={(url) => set("stamp_url", url || "")} />{mark("stamp_url")}
                <ImageUpload label="Authorized signature" preserveAlpha value={form.signature_url ? String(form.signature_url) : null} onChange={(url) => set("signature_url", url || "")} />{mark("signature_url")}
                <p className="text-sm text-muted">Personal signatures for each user are a company switch: <Link to="/users" search={{ tab: "switches" }} className="text-primary underline-offset-4 hover:underline">Users &amp; access › Company switches</Link>.</p>
              </div>
              <p className="sm:col-span-2 text-xs text-muted">Invoice titles and bank details: <a {...jump("design")} className="text-primary underline-offset-4 hover:underline">Titles &amp; bank details</a>. Currency and decimals: <a {...jump("currency")} className="text-primary underline-offset-4 hover:underline">Currency &amp; financial year</a>.</p>
            </Card>
            </>
          ) : null}

          {section === "currency" ? (
            <>
              <Card id="financial-year-start" tabIndex={-1}>
                <h2 className="font-semibold">Financial year</h2>
                <SettingRow title="Financial year starts in" mark={mark("fy_start")} hint={`Now: ${fyStartMonthName(String(form.fy_start || ""))}. Used by yearly numbers, the dashboard and reports. Saved numbers and entries do not change.`}>
                  <Select aria-label="Financial year starts in" className="w-44" value={String(fyStartMonth(String(form.fy_start || "")))} onChange={(e) => void changeYearStart(Number(e.target.value))}>
                    {FY_MONTHS.map((name, index) => <option key={name} value={String(index + 1)}>{name}</option>)}
                  </Select>
                </SettingRow>
              </Card>
              <CurrencyFields
                layout="company"
                usualCurrency={activeRegime() === "GEN" ? "" : packMeta("").currency}
                onCurrency={canSave ? (code) => void changeCurrency(code) : undefined}
                currency={String(form.currency || "")}
                symbol={String(form.currency_symbol || "")}
                decimals={form.invoice_decimals as string | number | null | undefined}
                booksDecimals={moneyDecimals()}
                symbolsOn={form.currency_symbols_on !== false}
                totalsOnly={form.currency_totals_only === true}
                symbolScale={Number(form.currency_symbol_scale) || 90}
                onChange={(patch) => setMany(patch as Record<string, string | number | boolean | null>, { at: "currency" })}
                saveMark={mark("currency")}
              />
            </>
          ) : null}

          {section === "tax" && canTaxView ? (
            <>
            {!canTaxEdit ? <Alert tone="warn">You can see the tax and e-invoicing settings but not change them. Ask an administrator for "Settings: tax & e-invoicing" access.</Alert> : null}
            <fieldset disabled={!canTaxEdit} className="m-0 min-w-0 space-y-4 border-0 p-0" data-tax-settings>
            <div className="space-y-4">
              {/* Fix 954: a General company starts with its own tax setup; its rate list is part of it */}
              {activeRegime() === "GEN" ? <div id="tax-rates" tabIndex={-1}><GeneralTaxCard onSaved={() => void refresh()} /></div> : null}
              <Card className="divide-y divide-border p-0">
                {activeRegime() !== "GEN" ? <SettingsSection title="Tax and documents">
                  <SettingRow title="Enable place of supply" mark={mark("place_of_supply")} hint="Shows the place list on the invoice. Printing follows Invoice design; journals and VAT amounts do not change.">
                    <SwitchControl on={Boolean(form.place_of_supply)} label="Enable place of supply" onChange={(on) => set("place_of_supply", on)} />
                  </SettingRow>
                  <SettingRow
                    mark={mark("vat_rate")}
                    title={taxFeatures.partyState ? "Default tax %" : "VAT %"}
                    hint={rateCount > 0 ? "The Tax Rates list rules every document. This box is only the fallback when there are no rates." : "Used only when no tax rate is marked default. Saved documents keep their own rate."}
                  >
                    <div className="w-24"><NumberBox label={taxFeatures.partyState ? "Default tax %" : "VAT %"} min={0} max={100} readOnly={rateCount > 0} value={Number(form.vat_rate ?? 5)} onValue={(n) => set("vat_rate", n)} /></div>
                  </SettingRow>
                </SettingsSection> : null}
                <SettingsSection title="Small balance left on an invoice">
                  <SmallBalanceRows
                    settle={Boolean(form.small_balance_settle)}
                    limit={Number(form.small_balance_limit) || 0.05}
                    onChange={(next) => setMany(next)}
                    mark={mark}
                  />
                </SettingsSection>
                {activeRegime() === "GEN" ? null : taxFeatures.partyState ? (
                  <>
                  <SettingsSection title="India GST options">
                    <SettingRow title="Export and SEZ sales" mark={mark("gst_export_enabled")} hint="Adds a Supply type to tax invoices (export or SEZ, under LUT or with IGST); listed in GSTR-1 and GSTR-3B. Leave off if you have none.">
                      <SwitchControl on={Boolean(form.gst_export_enabled)} label="Export and SEZ sales" onChange={(on) => set("gst_export_enabled", on)} />
                    </SettingRow>
                    <SettingRow title="SEZ with IGST inside own state" mark={mark("gst_sez_same_state")} hint="Allows SEZ supply with IGST when the unit is in your own state. Needs Export and SEZ sales on.">
                      <SwitchControl on={Boolean(form.gst_sez_same_state)} label="SEZ with IGST inside own state" onChange={(on) => set("gst_sez_same_state", on)} />
                    </SettingRow>
                    <SettingRow title="Minimum digits of an item's HSN / SAC code" mark={mark("gst_hsn_min_digits")} hint="The GST rule depends on your turnover (often 4 digits up to a limit, 6 digits above it). 0 keeps the old rule: 4, 6 or 8 digits accepted.">
                      <select
                        className="h-9 rounded-md border border-border bg-surface px-2 text-sm"
                        aria-label="Minimum digits of an item's HSN / SAC code"
                        value={String(form.gst_hsn_min_digits || 0)}
                        onChange={(e) => set("gst_hsn_min_digits", Number(e.target.value))}
                      >
                        <option value="0">No minimum (4, 6 or 8)</option>
                        <option value="4">At least 4 digits</option>
                        <option value="6">At least 6 digits</option>
                        <option value="8">At least 8 digits</option>
                      </select>
                    </SettingRow>
                    <SettingRow title="Input tax credit choice on bills" mark={mark("itc_blocked_enabled")} hint='Lets you mark a purchase bill "Not allowed (blocked)": its GST becomes part of the cost and is not claimed.'>
                      <SwitchControl on={form.itc_blocked_enabled !== false} label="Input tax credit choice on purchase bills" onChange={(on) => set("itc_blocked_enabled", on)} />
                    </SettingRow>
                  </SettingsSection></>
                ) : (
                  <>
                    {/* Fix 679: the tax calculation switches live in Developer; here they are shown read-only so the active rule is visible. */}
                    <SettingsSection title="Tax calculation" note="Current company rules. Saved documents keep their amounts.">
                      {taxCalcSummary(settings).map((row) => (
                        <SettingRow key={row.title} title={row.title} hint={row.warning ? <><span className="block">{row.hint}</span><span className="block font-medium text-warn">{row.warning}</span></> : row.hint}>
                          <span className="text-sm font-medium" data-tax-calc>{row.value}</span>
                        </SettingRow>
                      ))}
                    </SettingsSection>
                    <SettingsSection title="VAT options">
                      <SettingRow title="Reverse-charge debit notes reverse the VAT pair" mark={mark("rc_debit_pair")} hint="A debit note on a reverse-charge bill reduces the input VAT and the output VAT of that bill by the same amount; the VAT 201 report follows.">
                        <SwitchControl on={Boolean(form.rc_debit_pair)} label="Reverse-charge debit notes reverse the VAT pair" onChange={(on) => set("rc_debit_pair", on)} />
                      </SettingRow>
                    </SettingsSection>
                  </>
                )}
              </Card>
              {/* Fix 640: a General company has no places of supply; its rates are in its tax setup (Fix 954). */}
              {/* Fix 682: round off has one home here (it posts to an account); Invoice Design links to it. */}
              <Card data-round-off-home>
                <div id="round-off-policy" tabIndex={-1}><RoundOffSettingsPanel /></div>
              </Card>
              {activeRegime() === "GEN" ? null : <Card>
                <div id="tax-rates" tabIndex={-1}><TaxRatesPanel editable={canTaxEdit} onChanged={() => void refresh()} /></div>
              </Card>}
              {activeRegime() !== "GEN" ? <Card>
                <PlacesPanel editable={canTaxEdit} />
              </Card> : null}
              {visibleSections.some(({ id }) => id === "einvoicing") ? (
                <button type="button" className="px-1 text-sm font-medium text-primary hover:underline" onClick={() => void openSection("einvoicing")}>Open E-invoicing settings</button>
              ) : null}
              {activeRegime() === "GEN" ? null : <p className="px-1 text-xs text-muted">Tax groups are not used on invoices yet.</p>}
            </div>
            </fieldset>
            </>
          ) : null}

          {section === "einvoicing" && canTaxView ? (
            <>
              {!canTaxEdit ? <Alert tone="warn">You can view e-invoicing settings. Editing requires the “Settings: tax & e-invoicing” permission.</Alert> : null}
              <fieldset disabled={!canTaxEdit} className="m-0 min-w-0 space-y-4 border-0 p-0" data-einvoice-settings>
                <Card className="divide-y divide-border p-0">
                  {taxFeatures.partyState ? (
                    <SettingsSection title="India e-invoicing and e-way bills">
                      <SettingRow title="Ship-to, transport, e-way bill and e-invoice fields" mark={mark("gst_doc_extras")} hint="Adds a GST details block to tax invoices: consignee (ship to), dispatch and vehicle details, e-way bill, and the IRN, Ack no. and signed QR from the portal. They print on the Tally GST layout.">
                        <SwitchControl on={form.gst_doc_extras !== false} label="Ship-to, transport, e-way bill and e-invoice fields" onChange={(on) => set("gst_doc_extras", on)} />
                      </SettingRow>
                      {moduleInLicence("einvoiceIN") ? <SettingRow title="Use e-invoicing (India)" mark={mark("gst_einvoice_applicable")} hint="Off by default. Turn on if your turnover is over the e-invoice limit: tax invoices warn when they are older than 30 days and have no IRN, and the portal connection below appears. With it off, nothing is sent and no document is locked.">
                        <SwitchControl on={Boolean(form.gst_einvoice_applicable)} label="Use e-invoicing (India)" onChange={(on) => set("gst_einvoice_applicable", on)} />
                      </SettingRow> : null}
                      {form.gst_einvoice_applicable && moduleInLicence("einvoiceIN") ? <GstPortalRows /> : null}
                    </SettingsSection>
                  ) : (
                    <SettingsSection title="E-invoicing (UAE)">
                      <SettingRow title="Use e-invoicing" mark={mark("einvoice_enabled")} hint="Off: the E-invoicing screen, the invoice and credit note menu items and the e-invoice file are hidden and refused. Turning it on only makes the file; nothing is sent anywhere.">
                        <SwitchControl on={Boolean(form.einvoice_enabled)} label="Use e-invoicing" onChange={(on) => set("einvoice_enabled", on)} />
                      </SettingRow>
                      <SettingRow title="Trade licence number" mark={mark("trade_license_no")} hint="Required on every e-invoice as the seller's legal registration identifier.">
                        <input
                          className="h-9 w-44 rounded-md border border-border bg-surface px-2 text-sm"
                          aria-label="Trade licence number"
                          value={String(form.trade_license_no || "")}
                          onChange={(e) => set("trade_license_no", e.target.value)}
                        />
                      </SettingRow>
                      <SettingRow title="Exemption reason" mark={mark("einvoice_exempt_reason")} hint="Written on e-invoices of exempt supplies (VAT Decree-Law Art. 46). Needed before an exempt invoice can be e-invoiced.">
                        <select
                          className="h-9 rounded-md border border-border bg-surface px-2 text-sm"
                          aria-label="Exemption reason"
                          value={String(form.einvoice_exempt_reason || "")}
                          onChange={(e) => set("einvoice_exempt_reason", e.target.value)}
                        >
                          <option value="">Choose</option>
                          {EXEMPTION_REASONS.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
                        </select>
                      </SettingRow>
                      <SettingRow title="Company IBAN" mark={mark("einvoice_iban")} hint="Your bank account for credit transfers (AE and 21 digits). With it the file says the payment is a credit transfer to this account, as the official rule IBR-192-AE asks. Empty: the file says the payment instrument is not defined.">
                        <input
                          className="h-9 w-64 rounded-md border border-border bg-surface px-2 font-mono text-sm"
                          aria-label="Company IBAN"
                          placeholder="AE07 0331 2345 6789 0123 456"
                          value={String(form.einvoice_iban || "")}
                          onChange={(e) => set("einvoice_iban", e.target.value)}
                        />
                      </SettingRow>
                      <SettingRow title="Issued by" mark={mark("trade_license_authority")} hint="The authority that issued the trade licence (TL), or the two letter country code of a passport (PAS). Not needed for EID and CD.">
                        <input
                          className="h-9 w-56 rounded-md border border-border bg-surface px-2 text-sm"
                          aria-label="Issued by"
                          value={String(form.trade_license_authority || "")}
                          onChange={(e) => set("trade_license_authority", e.target.value)}
                        />
                      </SettingRow>
                      <SettingRow title="Registration type" mark={mark("trade_license_type")} hint="TL trade licence, EID Emirates ID, PAS passport, CD cabinet decision.">
                        <select
                          className="h-9 rounded-md border border-border bg-surface px-2 text-sm"
                          aria-label="Registration type"
                          value={String(form.trade_license_type || "")}
                          onChange={(e) => set("trade_license_type", e.target.value)}
                        >
                          <option value="">Choose</option>
                          <option value="TL">TL - Trade licence</option>
                          <option value="EID">EID - Emirates ID</option>
                          <option value="PAS">PAS - Passport</option>
                          <option value="CD">CD - Cabinet decision</option>
                        </select>
                      </SettingRow>
                      <SettingRow title="My provider plan has no API" mark={mark("einvoice_free_plan")} hint="On: invoices and credit notes show only the e-invoice file (XML) to upload at your provider; the Send and Check buttons are hidden. Turn it off when your plan includes API access, then save the API key below.">
                        <SwitchControl on={form.einvoice_free_plan !== false} label="My provider plan has no API" onChange={(on) => set("einvoice_free_plan", on)} />
                      </SettingRow>
                      {form.einvoice_free_plan === false ? (
                        <SettingRow title="Lock the document automatically when the provider approves it" mark={mark("einvoice_auto_lock")} hint="For Sandbox tests. A real (Live) e-invoice is always locked once it is delivered or reported. Unlocking needs the Hi-Sec PIN and a reason.">
                          <SwitchControl on={form.einvoice_auto_lock !== false} label="Lock the document automatically when the provider approves it" onChange={(on) => set("einvoice_auto_lock", on)} />
                        </SettingRow>
                      ) : null}
                      {form.einvoice_free_plan === false ? (
                        <SettingRow title="Purchase e-invoice provider" mark={mark("einvoice_receive")} hint="Saving a provider that supports receiving enables it here. Review incoming documents under Purchases → Supplier e-invoices.">
                          <select className="h-9 rounded-md border border-border bg-surface px-2 text-sm" aria-label="Purchase e-invoice provider"
                            disabled={!canTaxEdit} value={form.einvoice_receive ? String(form.einvoice_receive_provider || "current") : ""}
                            onChange={e => {
                              const provider = e.target.value;
                              setMany({ einvoice_receive: Boolean(provider), einvoice_receive_provider: provider === "current" ? "" : provider }, { at: "einvoice_receive" });
                            }}>
                            <option value="">Off</option>
                            {form.einvoice_receive && !form.einvoice_receive_provider ? <option value="current">Use current connection</option> : null}
                            <option value="azdan" disabled={!moduleInLicence("einvAzdan")}>AZDAN</option>
                            <option value="azdan_dev" disabled={!moduleInLicence("einvAzdanDev")}>AZDAN test server (peppol-dev)</option>
                            <option disabled value="aigentrix">Aigentrix (sending only)</option>
                            <option value="wafeq" disabled={!moduleInLicence("einvWafeqSandbox")}>Wafeq Sandbox</option>
                            <option value="wafeq_live" disabled={!moduleInLicence("einvWafeqLive")}>Wafeq Live</option>
                          </select>
                        </SettingRow>
                      ) : null}
                      {form.einvoice_enabled && form.einvoice_free_plan === false ? <EInvoiceProviderRows receiveProvider={form.einvoice_receive ? String(form.einvoice_receive_provider || "") : ""} onReceiveEnabled={provider => {
                        saver.accept({ einvoice_receive: true, einvoice_receive_provider: provider });
                        void refresh();
                      }} /> : null}
                    </SettingsSection>
                  )}
                </Card>
              </fieldset>
            </>
          ) : null}

          {/* Fix 681: everyday sales and purchase rules that were under Accounting / Excel. */}
          {section === "sales" ? (
            <>
            <Card className="grid gap-3 sm:grid-cols-2">
              <h2 className="font-semibold sm:col-span-2">Purchase bill protection</h2>
              <label className="flex items-start gap-2 text-sm sm:col-span-2">
                <input className="mt-1" type="checkbox" role="switch" checked={form.purchase_edit_lock !== false} onChange={(e) => set("purchase_edit_lock", e.target.checked)} />
                <span>
                  <span className="font-medium">Lock vendor and payment method after saving a bill</span>
                  <span className="block text-muted">ON: locks both fields on saved purchase bills. OFF: allows changes only when the bill has no linked payments or debit notes. Applies to this company only.</span>
                </span>
              {mark("purchase_edit_lock")}</label>
              <h2 className="font-semibold sm:col-span-2">Post-dated cheques</h2>
              <Field label="PDC due-soon days" mark={mark("pdc_alert_days")}>
                <Input
                  type="number"
                  min={0}
                  step={1}
                  placeholder="3"
                  value={form.pdc_alert_days == null || form.pdc_alert_days === "" ? "" : String(form.pdc_alert_days)}
                  onChange={(e) => set("pdc_alert_days", e.target.value === "" ? "" : Number(e.target.value))}
                />
                <p className="mt-1 text-xs text-muted">{PDC_DAYS_HINT}</p>
              </Field>
              <p className="sm:col-span-2 text-xs text-muted">Cheque layouts <Link to="/cheque-templates" className="text-primary">Cheques</Link>.</p>
            </Card>
            {/* Fix 934 */}
            <ScopeCard title="Credit limit" scope="company" data-credit-card="">
              <SettingRow title="When an invoice goes above the credit limit" mark={mark("credit_limit_rule")} hint={creditRule === "STOP" ? "Stop: the invoice is not saved, except by a person who has the right." : creditRule === "WARN" ? "Warn: a question before the invoice is saved." : "Only show: the invoice is saved and the form shows it."}>
                <fieldset disabled={!canSave}><Segmented name="When an invoice goes above the credit limit" value={creditRule}
                  options={[{ value: "SHOW", label: "Only show" }, { value: "WARN", label: "Warn" }, { value: "STOP", label: "Stop" }]} onChange={(v) => set("credit_limit_rule", v)} /></fieldset>
              </SettingRow>
              <SettingRow title="Also check overdue invoices" mark={<>{mark("credit_overdue_on")}{mark("credit_overdue_days")}</>} hint={creditRule === "SHOW" ? "Works with Warn or Stop." : "The same rule when the customer has an unpaid invoice this many days past its due date."}>
                <div className="flex items-center gap-2 text-sm">
                  <div className="w-20"><NumberBox label="Days past the due date" min={1} max={999} disabled={!canSave || creditRule === "SHOW" || form.credit_overdue_on !== true} value={creditOverdueDays(form.credit_overdue_days)} onValue={(n) => set("credit_overdue_days", n)} /></div>
                  <span className="mr-1">days</span>
                  <SwitchControl on={form.credit_overdue_on === true} label="Also check overdue invoices" disabled={!canSave || creditRule === "SHOW"} onChange={(on) => set("credit_overdue_on", on)} />
                </div>
              </SettingRow>
              <SettingRow title="Count cheques that are not cleared yet" mark={mark("credit_count_cheques")} hint={creditRule === "SHOW" ? "Works with Warn or Stop." : "A post-dated cheque uses the limit until the bank clears it."}>
                <SwitchControl on={form.credit_count_cheques === true} label="Count cheques that are not cleared yet" disabled={!canSave || creditRule === "SHOW"} onChange={(on) => set("credit_count_cheques", on)} />
              </SettingRow>
              <p className="py-3 text-xs text-muted">The limit is set on each customer. An invoice paid at once is never stopped. {creditRule === "STOP" ? <>The right Save above the credit limit is in <Link to="/users" className="text-primary">Users &amp; access</Link>.</> : null}</p>
            </ScopeCard>
            {/* Fix 936 */}
            <ScopeCard title="Regular customers" scope="company" data-regular-card="">
              <SettingRow title="Price lists" mark={mark("price_lists_on")} hint="Adds Inventory › Price Lists, for example Dealers 10% below normal. A new sales line takes the price of the customer's list.">
                <SwitchControl on={form.price_lists_on === true} label="Price lists" disabled={!canSave} onChange={(on) => set("price_lists_on", on)} />
              </SettingRow>
              <SettingRow title="Repeating invoices" mark={mark("repeat_invoices_on")} hint="Adds Sales › Repeating Invoices for rent, contracts and service. A due invoice is made when a person presses Make.">
                <SwitchControl on={form.repeat_invoices_on === true} label="Repeating invoices" disabled={!canSave} onChange={(on) => set("repeat_invoices_on", on)} />
              </SettingRow>
              <SettingRow title="Payment reminders" mark={mark("reminders_on")} hint="Adds Sales › Payment Reminders: customers with overdue invoices and a ready message to copy. The program sends nothing.">
                <SwitchControl on={form.reminders_on === true} label="Payment reminders" disabled={!canSave} onChange={(on) => set("reminders_on", on)} />
              </SettingRow>
              <SettingRow title="First reminder" mark={mark("reminder_first_days")}>
                <div className="flex items-center gap-2 text-sm"><div className="w-20"><NumberBox label="Days after the due date" min={0} max={365} disabled={!canSave || form.reminders_on !== true} value={reminderDays(form.reminder_first_days, 3, 0)} onValue={(n) => set("reminder_first_days", n)} /></div> days after the due date</div>
              </SettingRow>
              <SettingRow title="Again after" mark={mark("reminder_again_days")}>
                <div className="flex items-center gap-2 text-sm"><div className="w-20"><NumberBox label="Days between two reminders" min={1} max={365} disabled={!canSave || form.reminders_on !== true} value={reminderDays(form.reminder_again_days, 7, 1)} onValue={(n) => set("reminder_again_days", n)} /></div> days</div>
              </SettingRow>
              <SettingRow wide title="Text of the reminder" mark={mark("reminder_text")} hint={<>These words are filled in: {REMINDER_WORDS.map((w) => `{${w}}`).join(" ")}. An empty box uses the standard text.</>}>
                <Textarea aria-label="Text of the reminder" className="min-h-44" maxLength={REMINDER_TEXT_MAX} disabled={!canSave || form.reminders_on !== true} placeholder={DEFAULT_REMINDER_TEXT} value={String(form.reminder_text || "")} onChange={(e) => set("reminder_text", e.target.value, { typing: true })} />
              </SettingRow>
            </ScopeCard>
            {/* Fix 935 */}
            <ScopeCard title="Bank reconciliation" scope="company" data-bank-card="">
              <SettingRow title="Use bank reconciliation" mark={mark("bank_recon_on")} hint="Adds Banking › Bank Reconciliation to the menu: import the bank statement, tick, add what is missing and finish the month.">
                <SwitchControl on={form.bank_recon_on === true} label="Use bank reconciliation" disabled={!canSave} onChange={(on) => set("bank_recon_on", on)} />
              </SettingRow>
              <SettingRow title="Tick equal lines by itself" mark={<>{mark("bank_auto_on")}{mark("bank_auto_days")}</>} hint="When amount and cheque number agree, or the amount agrees and the dates are this near.">
                <div className="flex items-center gap-2 text-sm">
                  <div className="w-20"><NumberBox label="Days between the dates" min={0} max={30} disabled={!canSave || form.bank_recon_on !== true} value={bankDays(form.bank_auto_days ?? null)} onValue={(n) => set("bank_auto_days", n)} /></div>
                  <span className="mr-1">days</span>
                  <SwitchControl on={form.bank_auto_on !== false} label="Tick equal lines by itself" disabled={!canSave || form.bank_recon_on !== true} onChange={(on) => set("bank_auto_on", on)} />
                </div>
              </SettingRow>
              <SettingRow title="Protect finished entries" mark={mark("bank_protect_on")} hint="Changing a ticked entry of a finished month, or deleting it, asks the Hi-Sec PIN.">
                <SwitchControl on={form.bank_protect_on !== false} label="Protect finished entries" disabled={!canSave || form.bank_recon_on !== true} onChange={(on) => set("bank_protect_on", on)} />
              </SettingRow>
              <p className="py-3 text-xs text-muted">A person needs the right Reconcile bank accounts in <Link to="/users" className="text-primary">Users &amp; access</Link>.</p>
            </ScopeCard>
            <Card className="divide-y divide-border p-0">
                <SettingsSection title="Sales invoices">
                  <SettingRow title="Sales discount" mark={mark("sales_discount_enable")} hint="The discount box on sales invoices and the Discount line on printed documents. This is the one place to change it; Invoice design shows it read-only.">
                    <SwitchControl on={Boolean(form.sales_discount_enable)} label="Sales discount enable" disabled={!canSave} onChange={(on) => set("sales_discount_enable", on)} />
                  </SettingRow>
                  <SettingRow title="Invoice edited below the amount received" mark={mark("invoice_below_paid")} hint={String(form.invoice_below_paid || "BLOCK") === "CREDIT" ? "The invoice is saved; the extra received stays on the customer as credit (advance)." : "The invoice is not saved. Reduce or delete the receipt or credit note first."}>
                    <fieldset disabled={!canSave}><Segmented
                      name="Invoice below amount received"
                      value={String(form.invoice_below_paid || "BLOCK") === "CREDIT" ? "CREDIT" : "BLOCK"}
                      options={[{ value: "BLOCK", label: "Block the edit" }, { value: "CREDIT", label: "Keep as credit" }]}
                      onChange={(v) => set("invoice_below_paid", v)}
                    /></fieldset>
                  </SettingRow>
                </SettingsSection>
                <SettingsSection title="Quotation conversion">
                  <SettingRow title="Add the quotation number to the first line" mark={mark("quotation_reference_on")} hint="When a quotation becomes a proforma or invoice, adds 'Against quotation <no> dated <date>' under the first item. It prints on the document and goes into the e-invoice description. Off = lines are copied exactly.">
                    <SwitchControl on={form.quotation_reference_on === true} label="Add the quotation number to the first line" disabled={!canSave} onChange={(on) => set("quotation_reference_on", on)} />
                  </SettingRow>
                </SettingsSection>
                {typedLinesSection}
            </Card>
            </>
          ) : null}

          {section === "modules" && isAdminUser ? (
            <Card className="space-y-3">
              <h2 className="font-semibold">Manufacturing</h2>
              <p className="text-sm text-muted">Only an administrator sees this tab. Switches save at once.</p>
              <ManufacturingSettings />
            </Card>
          ) : null}

          {section === "inventory" ? (
            <div className="space-y-4">
            <ScopeCard id="stock-rules" title="Stock rules" scope="company">
              <SettingRow title="When stock would go below zero" mark={mark("stock_rule")} hint={stockRule === "BLOCK" ? "Block: the invoice is not saved." : stockRule === "WARN" ? "Warn: you are asked first, and can still save." : "Off: saved without a question."}>
                <Segmented name="When stock would go below zero" value={stockRule} options={[{ value: "OFF", label: "Off" }, { value: "WARN", label: "Warn" }, { value: "BLOCK", label: "Block" }]} onChange={setStockRule} />
              </SettingRow>
              <SettingRow title="Show only items this customer bought before" mark={mark("smart_item_lists")} hint="When you click an item box without typing; on a bill, the items this vendor supplied. Typing still searches every item, and a party without history sees all.">
                <SwitchControl on={form.smart_item_lists !== false} label="Show only items this customer bought before" onChange={(on) => set("smart_item_lists", on)} />
              </SettingRow>
              <SettingRow title="Offer the last price" mark={mark("price_memory_enabled")} hint="For the same customer or vendor and item, on invoices and bills. Saved documents never change.">
                <SwitchControl on={Boolean(form.price_memory_enabled)} label="Offer the last price" onChange={(on) => set("price_memory_enabled", on)} />
              </SettingRow>
              <SettingRow title="Allow typing an item code" mark={mark("allow_manual_item_code")} hint="Off: the next code is given. Codes already saved never change.">
                <SwitchControl on={Boolean(form.allow_manual_item_code)} label="Allow typing an item code" onChange={(on) => set("allow_manual_item_code", on)} />
              </SettingRow>
            </ScopeCard>
            <StockValuationCard canEdit={can("settings", "edit")} />
            <AdjustDefaultsCard canEdit={can("settings", "edit")} />
            <InventoryCatalogSettings />
            </div>
          ) : null}

          {section === "numbering" ? (
            <Card className="grid gap-3 sm:grid-cols-2">
              <h2 className="font-semibold sm:col-span-2">Document prefixes</h2>
              <p className="sm:col-span-2 text-sm text-muted">Changing a prefix applies to new documents only. Existing numbers are not rewritten.</p>
              <p id="start-numbers" tabIndex={-1} className="sm:col-span-2 text-sm text-muted">Start number: the first number you want for a prefix, for example 501. Leave it empty to go on by itself. It must be higher than the last number already used with that prefix.</p>
              <div className="sm:col-span-2 grid gap-2">
                <div className="flex flex-wrap items-center gap-3"><p className="text-sm font-medium">Numbering system</p>{mark("numbering_mode")}</div>
                <label className="flex items-start gap-2 text-sm">
                  <input className="mt-1" type="radio" name="numbering_mode" checked={numberingMode !== "YEARLY"} onChange={() => set("numbering_mode", "CONTINUOUS")} />
                  <span>
                    <span className="font-medium">Continuous</span>
                    <span className="block text-muted">Numbers never reset</span>
                  </span>
                </label>
                <label className="flex items-start gap-2 text-sm">
                  <input className="mt-1" type="radio" name="numbering_mode" checked={numberingMode === "YEARLY"} onChange={() => set("numbering_mode", "YEARLY", { keep: true })} />
                  <span>
                    <span className="font-medium">Yearly</span>
                    <span className="block text-muted">Numbers restart at 1 every financial year</span>
                  </span>
                </label>
                <p className="text-sm text-muted">The financial year starts in {fyStartMonthName(String(form.fy_start || ""))}. Change it under <a {...jump("currency", "financial-year-start")} className="text-primary underline-offset-4 hover:underline">Currency &amp; financial year</a>.</p>
                <p className="text-xs text-muted">Use {"{FY}"} in a prefix to print the year, e.g. INV/{"{FY}"}/.</p>
              </div>
              <div className="sm:col-span-2 flex items-center justify-between gap-3 border-t border-border pt-3">
                <div id="voucher-numbering" tabIndex={-1}>
                  <p className="text-sm font-medium">Allow skipping RV and PV numbers</p>
                  <p className="text-xs text-muted">Adds a Skip number button for automatic receipt and payment vouchers. Each confirmed skip leaves a gap in the series.</p>
                </div>
                {mark("allow_voucher_number_skip")}
                <SwitchControl on={form.allow_voucher_number_skip === true} label="Allow skipping RV and PV numbers" onChange={(on) => set("allow_voucher_number_skip", on)} />
              </div>
              <Field label="Vendor numbering" mark={mark("vendor_numbering")}>
                <Select value={String(form.vendor_numbering || "auto")} onChange={(e) => set("vendor_numbering", e.target.value)}>
                  <option value="auto">Auto</option>
                  <option value="manual">Manual</option>
                </Select>
              </Field>
              <Field label="Customer numbering" mark={mark("customer_numbering")}>
                <Select value={String(form.customer_numbering || "auto")} onChange={(e) => set("customer_numbering", e.target.value)}>
                  <option value="auto">Auto</option>
                  <option value="manual">Manual</option>
                </Select>
              </Field>
              <p className="sm:col-span-2 text-xs text-muted">Auto gives a new vendor V plus the first letter of the name and a sequence, for example VA001. A new customer uses C, for example CS001. VA and VS each count on their own. Existing vendor and customer codes are not changed. Manual leaves the code as typed and rejects a duplicate. Import keeps the codes in the file. Customer and vendor codes are not affected by the digit width below.</p>
              {DOC_SEQUENCES.map((spec) => {
                const width = widthMap[spec.kind] ?? "auto";
                const preview = numberPreview[spec.kind];
                const prefix = seriesPrefix(spec);
                const typedByHand = (spec.kind === "receipt" && form.receipt_numbering === "manual") || (spec.kind === "vendorPayment" && form.vendor_payment_numbering === "manual");
                return (
                  <div key={spec.kind} data-series={spec.kind} className="grid gap-2 border-t border-border pt-3 sm:col-span-2 sm:grid-cols-[minmax(0,1fr)_12rem_12rem]">
                    <Field label={NUMBER_LABELS[spec.kind] || `${spec.label} prefix`} mark={mark(spec.prefixField)}>
                      <Input value={String(form[spec.prefixField] ?? (PREFIX_FIELDS.includes(spec.prefixField as (typeof PREFIX_FIELDS)[number]) ? form[spec.prefixField] : ""))} onChange={(e) => set(spec.prefixField, e.target.value)} />
                    </Field>
                    <Field label="Start number" mark={mark(`start:${spec.kind}`)}>
                      <StartNumberBox key={prefix} label={`Start number, ${spec.label.toLowerCase()}`} saved={startNumberFor(form.doc_number_starts, spec.kind, prefix)} last={preview?.prefix === prefix ? preview.last : 0} lastNo={preview?.prefix === prefix ? preview.lastNo : ""} disabled={!canSave || typedByHand} onSave={(text) => setDocStart(spec, text)} />
                    </Field>
                    <Field label="Minimum digits" mark={mark(`width:${spec.kind}`)}>
                      <Select value={width === "auto" ? "auto" : String(width)} onChange={(e) => setDocWidth(spec.kind, e.target.value)}>
                        <option value="auto">Auto</option>
                        <option value="0">0 — no leading zeros</option>
                        {Array.from({ length: 10 }, (_, i) => (
                          <option key={i + 1} value={String(i + 1)}>{i + 1}</option>
                        ))}
                      </Select>
                    </Field>
                    <p className="text-xs text-muted sm:col-span-3">Next: <span className="font-medium text-fg">{preview?.next || "…"}</span>. Applies to new documents only.</p>
                    {preview?.warning ? <p className="text-xs text-amber-800 sm:col-span-3">{preview.warning}</p> : null}
                    {spec.kind === "receipt" ? (
                      <Field label="Receipt voucher numbering" mark={mark("receipt_numbering")}>
                        <Select value={String(form.receipt_numbering || "auto")} onChange={(e) => set("receipt_numbering", e.target.value)}>
                          <option value="auto">Auto numbering</option>
                          <option value="manual">Manual numbering</option>
                        </Select>
                      </Field>
                    ) : null}
                    {spec.kind === "vendorPayment" ? (
                      <Field label="Payment voucher numbering" mark={mark("vendor_payment_numbering")}>
                        <Select value={String(form.vendor_payment_numbering || "auto")} onChange={(e) => set("vendor_payment_numbering", e.target.value)}>
                          <option value="auto">Auto numbering</option>
                          <option value="manual">Manual numbering</option>
                        </Select>
                      </Field>
                    ) : null}
                  </div>
                );
              })}
              <p className="sm:col-span-2 text-xs text-muted">A new document continues the current prefix’s series. Automatic receipt and payment numbering also respects previously skipped numbers. Auto keeps that number’s digits, so 2026/83 is followed by 2026/84 and RV-73 by RV-74. Set Minimum digits when you want leading zeros on new documents only. Width is a minimum: 99 can become 100. Deleting the highest document lets the next save use that number again. A gap in the middle stays empty. If this prefix has no saved numbers, your start number is used; without one, Continuous uses the stored counter and Yearly starts at 1. A start number belongs to one printed prefix: another prefix, or the next year with {"{FY}"}, needs its own. Manual receipt and payment numbers stay as typed. A saved manual number under the same prefix is included in the next automatic number. Delivery notes stay DO- plus the full invoice number. The preview can change if another PC saves first. The saved document shows the number it actually received.</p>
            </Card>
          ) : null}

          {section === "jobs" && jobDeveloper ? (
            <Card className="grid gap-3 sm:grid-cols-2">
              <h2 className="font-semibold sm:col-span-2">Job Work</h2>
              <p className="sm:col-span-2 text-sm text-muted">Job Work is available. This company still has to turn it on. Off = no Jobs screen, no job reports and no Job field on any form, on the PC and on the phone. Posted invoices, journals and VAT are not deleted.</p>
              <label className="sm:col-span-2 flex items-start gap-2 text-sm">
                <input className="mt-1" type="checkbox" checked={Boolean(form.job_work_enabled)} onChange={(e) => set("job_work_enabled", e.target.checked)} />
                <span>
                  <span className="font-medium">Enable Job Work</span>
                  <span className="block text-muted">Off until you turn it on. Job cost is read from posted journals. It is not a second ledger.</span>
                </span>
              {mark("job_work_enabled")}</label>
              <Field label="Job number prefix" mark={mark("job:prefix")}><Input value={jobPrefs.prefix} onChange={(e) => setJob({ prefix: e.target.value || "JOB-" })} /></Field>
              <Field label="Default job status" mark={mark("job:defaultStatus")}>
                <Select value={jobPrefs.defaultStatus} onChange={(e) => setJob({ defaultStatus: e.target.value === "Planning" ? "Planning" : "Active" })}>
                  <option value="Active">Active</option>
                  <option value="Planning">Planning</option>
                </Select>
              </Field>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={jobPrefs.allowInternal} onChange={(e) => setJob({ allowInternal: e.target.checked })} /> Allow internal jobs{mark("job:allowInternal")}</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={jobPrefs.requireCustomer} onChange={(e) => setJob({ requireCustomer: e.target.checked })} /> Require customer{mark("job:requireCustomer")}</label>
              <Field label="Default billing method" mark={mark("job:billingMethod")}>
                <Select value={jobPrefs.billingMethod} onChange={(e) => setJob({ billingMethod: e.target.value === "item" || e.target.value === "percentage" ? e.target.value : "both" })}>
                  <option value="item">Item / quantity</option>
                  <option value="percentage">Percentage</option>
                  <option value="both">Both</option>
                </Select>
              </Field>
              <Field label="Maximum billing %" mark={mark("job:maxBillingPct")}><NumberBox min={1} max={100} value={jobPrefs.maxBillingPct} onValue={(n) => setJob({ maxBillingPct: n })} /></Field>
              <Field label="Round billing amount to" mark={mark("job:roundTo")}><NumberBox min={1} value={jobPrefs.roundTo} onValue={(n) => setJob({ roundTo: n })} /></Field>
              <p className="sm:col-span-2 text-xs text-muted">Default rounding is the nearest 10. 20% of 500,000 stays 100,000. The system will not quietly reduce a percentage that would go over the maximum.</p>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={jobPrefs.allowPercentage} onChange={(e) => setJob({ allowPercentage: e.target.checked })} /> Allow percentage billing{mark("job:allowPercentage")}</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={jobPrefs.allowItem} onChange={(e) => setJob({ allowItem: e.target.checked })} /> Allow item billing{mark("job:allowItem")}</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={jobPrefs.allowVariations} onChange={(e) => setJob({ allowVariations: e.target.checked })} /> Allow contract variations{mark("job:allowVariations")}</label>
              <Field label="Labour cost method" mark={mark("job:labourMethod")}>
                <Select value={jobPrefs.labourMethod} onChange={(e) => setJob({ labourMethod: e.target.value === "hours" || e.target.value === "payroll" ? e.target.value : "manual" })}>
                  <option value="manual">Manual allocation (default)</option>
                  <option value="hours">Hours only</option>
                  <option value="payroll">Payroll posted</option>
                </Select>
              </Field>
              <p className="sm:col-span-2 text-xs text-muted">Use one labour method. Manual: hours are a note and cost comes from journals you tag. Hours: the hour memo is the labour note and payroll should not also be tagged to the job. Payroll: only posted payroll expense counts.</p>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={jobPrefs.enableHours} onChange={(e) => setJob({ enableHours: e.target.checked })} /> Employee hour costing{mark("job:enableHours")}</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={jobPrefs.enableMaterial} onChange={(e) => setJob({ enableMaterial: e.target.checked })} /> Material job costing{mark("job:enableMaterial")}</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={jobPrefs.enableDirectExpense} onChange={(e) => setJob({ enableDirectExpense: e.target.checked })} /> Direct job expenses{mark("job:enableDirectExpense")}</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={jobPrefs.enableOverhead} onChange={(e) => setJob({ enableOverhead: e.target.checked })} /> Overhead allocation{mark("job:enableOverhead")}</label>
              <Field label="Overhead % (memo)" mark={mark("job:overheadRate")}><NumberBox min={0} value={jobPrefs.overheadRate} onValue={(n) => setJob({ overheadRate: n })} /></Field>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={jobPrefs.overheadPosts} onChange={(e) => setJob({ overheadPosts: e.target.checked })} /> Overhead posts to the ledger{mark("job:overheadPosts")}</label>
              <p className="sm:col-span-2 text-xs text-muted">Overhead stays a memo unless you post a journal. It is not added on top of posted cost by itself. These accounts are defaults for new jobs and new invoice lines. Saving them does not rewrite posted invoices.</p>
              {jobAccountErr ? <p className="sm:col-span-2 text-sm text-danger">{jobAccountErr}</p> : null}
              <Field label="Default income account" mark={mark("job:incomeAccount")}>
                <AccountPicker accounts={jobAccounts.revenue} value={jobPrefs.incomeAccount} onChange={(code) => setJob({ incomeAccount: code }, { typing: false })} placeholder="Search revenue account" />
              </Field>
              <Field label="Default expense account" mark={mark("job:expenseAccount")}>
                <AccountPicker accounts={jobAccounts.expense} value={jobPrefs.expenseAccount} onChange={(code) => setJob({ expenseAccount: code }, { typing: false })} placeholder="Search expense account" />
              </Field>
              <Field label="Default labour account" mark={mark("job:labourAccount")}>
                <AccountPicker accounts={jobAccounts.expense} value={jobPrefs.labourAccount} onChange={(code) => setJob({ labourAccount: code }, { typing: false })} placeholder="Search expense account" />
              </Field>
              <Field label="Default overhead account" mark={mark("job:overheadAccount")}>
                <AccountPicker accounts={jobAccounts.expense} value={jobPrefs.overheadAccount} onChange={(code) => setJob({ overheadAccount: code }, { typing: false })} placeholder="Search expense account" />
              </Field>
            </Card>
          ) : null}

          {section === "petty-cash" && isAdminUser ? <PettySettings/> : null}
          {section === "staff" ? <StaffBenefitSettings on={form.staff_benefits_on === true} value={String(form.staff_benefits || "")} disabled={!canSave} set={set} mark={mark} /> : null}
          {section === "pdf" ? (
            <>
            <Card className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">PDF folder</h2><ScopeLabel scope="company" /></div>
              <Field label="PDF_SJMR parent folder" mark={mark("pdf_root_folder")}>
                <div className="flex gap-2">
                  <Input
                    id="pdf-root-folder"
                    value={String(form.pdf_root_folder || form.invoice_pdf_folder || "")}
                    onChange={(e) => {
                      setMany({ pdf_root_folder: e.target.value, invoice_pdf_folder: e.target.value });
                    }}
                    placeholder="Empty = inside the program folder"
                  />
                  {desktop ? (
                    <Button type="button" variant="secondary" onClick={() => void pickFolder("pdf_root_folder")}>Browse</Button>
                  ) : null}
                </div>
              </Field>
              <p className="text-xs text-muted">
                PDFs save as PDF_SJMR / your company name / Invoice, Receipt, Proforma, … (each company has its own folder). If empty, that folder is created next to the program. A PDF failure never blocks saving the invoice.
              </p>
            </Card>
            </>
          ) : null}

          {section === "report-design" ? <ReportDesignSettings /> : null}

          {section === "design" ? (
            <>
            <Card className="grid gap-3 sm:grid-cols-2" data-document-text>
              <h2 className="font-semibold sm:col-span-2">Document text</h2>
              <p className="sm:col-span-2 text-sm text-muted">Printed on tax invoices and proformas.</p>
              <Field label="Invoice title (EN)" mark={mark("invoice_title_en")}><Input value={String(form.invoice_title_en || "")} onChange={(e) => set("invoice_title_en", e.target.value)} /></Field>
              {!taxFeatures.partyState || String(form.invoice_title_ar || "") ? <Field label="Invoice title (AR)" mark={mark("invoice_title_ar")}><Input value={String(form.invoice_title_ar || "")} onChange={(e) => set("invoice_title_ar", e.target.value)} dir="rtl" lang="ar" /></Field> : null}
              <Field label="Bank details" mark={mark("bank_details")} className="sm:col-span-2"><Textarea id="invoice-bank-details" value={String(form.bank_details || "")} onChange={(e) => set("bank_details", e.target.value)} /></Field>
            </Card>
            <Card className="space-y-2">
              <h2 className="font-semibold">Invoice design</h2>
              <p className="text-sm text-muted">
                Layout, fonts, language and what prints. Company name, logo and stamp are edited in Company profile; titles and bank details above. The design only chooses how they print.
              </p>
              {can("invoiceDesign", "view") ? <Link
                to="/invoice-design"
                hash="invoice-layout"
                className="inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-3.5 text-sm font-medium text-primary-fg hover:bg-primary-hover"
              >
                Open Invoice design
              </Link> : null}
              <p className="text-sm text-muted">Round off is set under <a {...jump("tax", "round-off-policy")} className="text-primary underline-offset-4 hover:underline">Tax</a>.</p>
            </Card>
            </>
          ) : null}

          {section === "ui" ? <DisplaySettings company={(settings ?? {}) as unknown as Record<string, unknown>} form={form} set={set} mark={mark} canView={can("settings", "view")} canSave={canSave} /> : null}

          {section === "system" ? (
            <div className="space-y-4">
              {isAdminUser ? <FreeRegisterCard /> : null}
              <InstallCountCard admin={isAdminUser} />
              <Card className="space-y-2">
                <h2 className="font-semibold">Delete PIN (Hi-Sec)</h2>
                <p className="text-sm text-muted">Changing the Hi-Sec PIN and the sign-in rules now sit in Users &amp; access, together with the people and roles.</p>
                <Link to="/users" search={{ tab: "signin" }} className="inline-flex min-h-11 items-center rounded-md border border-border bg-surface px-3 text-sm font-medium hover:bg-sunken">Open Users &amp; access › Sign-in &amp; PIN</Link>
              </Card>
              <Card className="space-y-3">
                <h2 className="font-semibold">Backup and audit</h2>
                <p className="text-sm text-muted">Back up or restore company books and review audit history.</p>
                <div className="flex flex-wrap gap-2">
                  {can("backup", "view") ? (
                    <Link to="/backup" className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border bg-surface px-3 text-sm font-medium hover:bg-sunken">
                      <HardDrive className="h-4 w-4" /> Backup & restore
                    </Link>
                  ) : null}
                  {can("logs", "view") ? (
                    <Link to="/logs" className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border bg-surface px-3 text-sm font-medium hover:bg-sunken">
                      Audit Trail
                    </Link>
                  ) : null}
                </div>
              </Card>
              {typeof window !== "undefined" && (window as Window & { sjmrOffice?: { isClient?: boolean; changeServer?: () => void } }).sjmrOffice?.isClient ? (
                <Card className="space-y-2">
                  <h2 className="font-semibold">Office PC server</h2>
                  <p className="text-sm text-muted">This window connects to the main PC. Change the address if the main PC IP changed.</p>
                  <Button type="button" variant="secondary" onClick={() => (window as Window & { sjmrOffice?: { changeServer?: () => void } }).sjmrOffice?.changeServer?.()}>
                    Change server address
                  </Button>
                  <ReturnToMainPc />
                </Card>
              ) : null}
              <Card>
                <h2 className="mb-2 font-semibold">Installation / Maintenance</h2>
                {desktop ? (
                  <p className="text-sm text-muted">
                    You are running the installed Windows copy. Books stay on this computer. No internet is required.
                  </p>
                ) : (
                  <>
                    <p className="mb-3 text-sm text-muted">
                      Download <strong className="text-fg">{installerFile || "the latest Windows installer"}</strong> and run it on your Windows PC.
                      Choose the install folder. Desktop, Start menu and taskbar shortcuts use the SJ hex icon.
                      Updating the same folder never deletes your books.
                      Source is the same release, without company books or passwords.
                    </p>
                    {zipOk || sourceOk ? (
                      <div className="flex flex-wrap gap-2">
                        {zipOk ? (
                          <a
                            href={`/downloads/${installerFile}`}
                            download={installerFile}
                            className="inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-3.5 text-sm font-medium text-primary-fg hover:bg-primary-hover"
                          >
                            Download Windows installer
                          </a>
                        ) : null}
                        {sourceOk ? (
                          <a
                            href="/downloads/SJMR-Accounting-source.zip"
                            download="SJMR-Accounting-source.zip"
                            className="inline-flex min-h-11 items-center justify-center rounded-md border border-border bg-surface px-3.5 text-sm font-medium hover:bg-sunken"
                          >
                            Download source
                          </a>
                        ) : null}
                      </div>
                    ) : (
                      <p className="text-sm text-muted">The Windows installer is being prepared. Refresh this page in a moment.</p>
                    )}
                    <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-muted">
                      <li>Windows: run the downloaded setup file → pick the folder → Desktop, Start menu and taskbar shortcuts “SJMR Accounting”.</li>
                      <li>Uninstall from Windows Apps & Features. The books folder is never deleted.</li>
                      <li>Or Edge/Chrome → menu → <strong className="text-fg">Install SJMR Accounting</strong> (PWA). Books still stay on that PC.</li>
                    </ul>
                  </>
                )}
              </Card>
            </div>
          ) : null}

          <ResetSectionBar
            key={section}
            id={section}
            canEdit={canSave}
            unsaved={saver.dirty}
            onDone={async (message) => {
              setErr("");
              await refresh();
              setOk(message);
            }}
            onError={(message) => {
              setOk("");
              setErr(message);
            }}
          />
          <LicenseActivateDialog open={licenceOpen} onClose={() => setLicenceOpen(false)} />
      </fieldset> : null}
    </SettingsWorkspace>
  );
}

