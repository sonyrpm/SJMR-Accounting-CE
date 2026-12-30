import { LongRows } from "@/components/data-list";
import { ResizableListTable } from "@/components/list-column-resize";
import { generalTaxReport } from "@/lib/server/general-tax";
import type { GeneralTaxReport } from "@/lib/general-tax-report";
import { GeneralTaxReportView, generalTaxPack } from "@/components/general-tax-report-view";
import { activeCurrency } from "@/lib/amount-format";
import { buildTrialBalance } from "@/lib/trial-balance";
import { balanceText, partyListsOn } from "@/lib/party-lists";
import { createFileRoute } from "@tanstack/react-router";
import { FileSpreadsheet, FileText, Printer } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  accountLedger,
  financialReport,
  listAccounts,
  purchaseReport,
  type PurchaseBillType,
  salesReport,
  statementReport,
  supplierStatement,
  vatReport,
} from "@/lib/server/ledger";
import { vat201Report } from "@/lib/server/vat201";
import { gstReports } from "@/lib/server/gst-returns";
import { GST_REPORT_TABS, gstCellText, gstPack, isGstReportTab, type GstReportsResult, type GstReportTab } from "@/lib/gst-report-pack";
import { packFeatures } from "@/lib/tax/party-tax";
import { activeRegime, noTaxCompany, taxNameOf } from "@/lib/tax/meta";
import { Vat201View, vat201Pack } from "@/components/vat201-view";
import { listCustomers, listSuppliers } from "@/lib/server/masters";
import { payrollReports } from "@/lib/server/payroll";
import { Money } from "@/components/money";
import { money } from "@/lib/money";
import { formatCurrency, formatDate } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { isModuleEnabled, jobWorkOn } from "@/lib/module-flags";
import { Alert, Button, Card, Field, Input } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { DocRefLink, ReportDrill } from "@/components/doc-ref-link";
import { docWindowKey, reportDrillPath } from "@/lib/doc-ref";
import { companyBlock, downloadExcel, printHtml, reportShell, type ExcelSheet } from "@/lib/report-export";
import { tableColumns, tablePack, tableSection, tableSheet, type TableRow } from "@/lib/report-tables";
import { activeReportDesign, REPORT_SETS } from "@/lib/report-design";
import { ReportCrumb, ReportHome } from "@/components/report-home";
import { StockReportPanel } from "@/components/stock-report-panel";
import { StatementPanel } from "@/components/statement-panel";
import { statementColumnsFor, storedStatementChoice } from "@/lib/report-design";
import { ReportPreview } from "@/components/report-preview";
import { FinancialStatement, StatementHeading } from "@/components/financial-statement";
import { jobWorkReport, type JobReportPayload } from "@/lib/server/job-reports";
import { buildBalanceSheet, buildProfitAndLoss, FIN_CSS, linedReportHtml, statementAmount, type DetailMode, type StatementCompanyInfo } from "@/lib/financial-statement";
import { tableHtml } from "@/lib/report-html";
import { escapeHtml, reportArticleHtml, reportDocumentHtml, statementDocument, type StatementCompany } from "@/lib/statement-layout";
import { DueReportPanel } from "@/components/due-report-panel";
import { AgeingReportPanel } from "@/components/ageing-report-panel";
import { GeneralReturnPanel } from "@/components/general-return-panel";
import { WithholdingReportPanel } from "@/components/withholding-report-panel";
import { ComparativeReportPanel } from "@/components/comparative-report-panel";
import { AnalysisReportPanel } from "@/components/analysis-report-panel";
import { BooksReportPanel } from "@/components/books-report-panel";
import { openAppPath } from "@/lib/doc-window";
import { saveReportPdf } from "@/lib/pdf-service";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";
import { LEDGER_PAGE_SIZE } from "@/lib/ledger-page";
import { SUB_ACCOUNT_MODES, groupLedgerLines, subAccountTotals, type SubAccountMode, type SubAccountRow } from "@/lib/ledger-sub-accounts";

/** Screen and export wording of the open company's tax: VAT 5% / TRN for the UAE, GST / GSTIN for India. */
const vatWord = (withRate: boolean) => (activeRegime() === "GEN" ? taxNameOf() : packFeatures("").partyState ? "GST" : withRate ? "VAT 5%" : "VAT");
const taxIdWord = () => packFeatures("").taxIdLabel;

export const Route = createFileRoute("/_authed/reports")({ component: Page });

type Tab = "home" | "sales" | "purchases" | "vat" | "vat201" | "gen-tax" | "cust" | "supp" | "pl" | "bs" | "ledger" | "summary" | "tb" | "ie" | "payroll"
  | "withholding" | "gen-return" | "due-invoices" | "due-bills" | "ageing-customers" | "ageing-vendors" | "comparative-pl" | "comparative-bs" | "cash-flow" | "analysis-sales" | "analysis-purchases" | "day-book" | "cash-book" | "bank-rec" | "receipts-register" | "payments-register"
  | "gst-sales" | "gst-purchases" | "gst-rate" | "gst-hsn" | "gst-gstr1" | "gst-gstr3b" | "gst-liability" | "gst-itc"
  | "stk-summary" | "stk-valuation" | "stk-ledger" | "stk-layers" | "stk-avg" | "stk-profit" | "stk-moves" | "stk-age" | "stk-low" | "stk-gl"
  | "stk-adj" | "stk-consume" | "stk-free" | "stk-value" | "stk-detail" | "stk-party"
  | "job-summary" | "job-ledger" | "job-profit" | "job-billing" | "job-invoices" | "job-cost" | "job-wip" | "job-hours" | "job-exceptions";
type PayView = "summary" | "salary" | "payments" | "deductions" | "accounts";

function monthStart() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

function Page() {
  const { settings, can } = useApp();
  const smartLists = partyListsOn(settings, can("partyLists", "view"));
  const [tab, setTab] = useState<Tab>("home");
  const [from, setFrom] = useState(monthStart);
  const [genTax, setGenTax] = useState<GeneralTaxReport | null>(null);
  // Fix 752: sub-accounts of the Ledger Report (customers / vendors behind a control account)
  const [subMode, setSubMode] = useState<SubAccountMode>("off");
  const subModeRef = useRef<SubAccountMode>("off");
  subModeRef.current = subMode;
  const [ledgerSubMode, setLedgerSubMode] = useState<SubAccountMode>("off");
  const [tbMode,setTbMode] = useState<"ledger" | "financialYear">("ledger");
  const [closeView,setCloseView] = useState<"post" | "pre">("post");
  const operatingRef=useRef(false);
  const modeRef=useRef({tbMode,closeView}); modeRef.current={tbMode,closeView};
  const [to, setTo] = useState(new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [sales, setSales] = useState<Awaited<ReturnType<typeof salesReport>> | null>(null);
  const [purchaseBillType, setPurchaseBillType] = useState<PurchaseBillType>("all");
  const [purchases, setPurchases] = useState<Awaited<ReturnType<typeof purchaseReport>> | null>(null);
  const [vat, setVat] = useState<Awaited<ReturnType<typeof vatReport>> | null>(null);
  const [vat201, setVat201] = useState<Awaited<ReturnType<typeof vat201Report>> | null>(null);
  const [gstData, setGstData] = useState<GstReportsResult | null>(null);
  const [fin, setFin] = useState<Awaited<ReturnType<typeof financialReport>> | null>(null);
  const [custStmt, setCustStmt] = useState<Awaited<ReturnType<typeof statementReport>> | null>(null);
  const [suppStmt, setSuppStmt] = useState<Awaited<ReturnType<typeof supplierStatement>> | null>(null);
  const [custs, setCusts] = useState<Array<{ id: string; name: string; customer_code: string; balance?: number }>>([]);
  const [supps, setSupps] = useState<Array<{ id: string; name: string; supplier_code: string; balance?: number }>>([]);
  const [customerId, setCustomerId] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [ledgerCode, setLedgerCode] = useState("");
  const [ledger, setLedger] = useState<Awaited<ReturnType<typeof accountLedger>> | null>(null);
  const [ledgerPageSize, setLedgerPageSize] = useState(LEDGER_PAGE_SIZE);
  const ledgerPageRef = useRef(1);
  const ledgerPageSizeRef = useRef(LEDGER_PAGE_SIZE);
  const [accounts, setAccounts] = useState<Array<{ code: string; name: string; type?: string }>>([]);
  const [summaryCode, setSummaryCode] = useState("");
  const [summaryType, setSummaryType] = useState("");
  const [pay, setPay] = useState<Awaited<ReturnType<typeof payrollReports>> | null>(null);
  const [payView, setPayView] = useState<PayView>("summary");
  const [stockItem, setStockItem] = useState("");
  const [jobId, setJobId] = useState("");
  const [jobStatus, setJobStatus] = useState("");
  const [jobLifetime, setJobLifetime] = useState(false);
  const [jobData, setJobData] = useState<JobReportPayload | null>(null);
  const [preview, setPreview] = useState<{ title: string; html: string } | null>(null);
  const [outputBusy, setOutputBusy] = useState(false);
  const [statementMode, setStatementMode] = useState<DetailMode>("detailed");
  // Fix 444: "Show stock workings" switch on the P&L, kept on this PC
  const [stockWorkings, setStockWorkingsState] = useState<boolean>(() => {
    try { return typeof window !== "undefined" && window.localStorage.getItem("sjmr.pl-stock-workings") === "1"; } catch { return false; }
  });
  const stockDetailRef = useRef(stockWorkings);
  const setStockWorkings = (on: boolean) => {
    setStockWorkingsState(on);
    stockDetailRef.current = on;
    try { window.localStorage.setItem("sjmr.pl-stock-workings", on ? "1" : "0"); } catch { /* storage blocked: the switch still works for this visit */ }
    if (on && queryRef.current.tab === "pl") void run("pl");
  };
  const opener = useRef<HTMLElement | null>(null);
  const queryRef = useRef({ tab, from, to, customerId, supplierId, ledgerCode, purchaseBillType });
  queryRef.current = { tab, from, to, customerId, supplierId, ledgerCode, purchaseBillType };
  const jobRef = useRef({ jobId, jobStatus, jobLifetime });
  jobRef.current = { jobId, jobStatus, jobLifetime };
  const readyRef = useRef<Partial<Record<Tab, boolean>>>({});
  // Fix 123: opened from a dashboard card (tab in the link): the due list starts with the link's document date and runs at once.
  const [dueLink] = useState<{ from: string; to: string } | undefined>(() => {
    if (typeof window === "undefined") return undefined;
    const p = new URLSearchParams(window.location.search);
    return p.has("tab") ? { from: p.get("from") || "", to: p.get("to") || "" } : undefined;
  });

  const payrollOn = isModuleEnabled(settings?.module_flags, "payroll");
  const jobsOn = jobWorkOn(settings);
  const currency = settings?.currency || "AED";
  /** India GST company: GST reports only. UAE company: VAT reports only. */
  const gstOn = Boolean(packFeatures(settings?.tax_regime || "").partyState);
  // India GST reports are a module of their own (Fix 143): off for the company or not in the licence = the GST group is not offered.
  const gstAllowed = gstOn && isModuleEnabled(settings?.module_flags, "gstReturns") && can("gstReturns", "view");
  // Fix 639: the VAT reports are UAE returns; a General company has its own tax return later (Fix 641), so no tax group yet.
  // Fix 641: a General company with a tax has its own tax report; with no tax there is no tax group.
  // Fix 644: the General tax report stays open after the tax is switched off, so the tax of earlier periods can still be read.
  const taxMode: "vat" | "gst" | "gen" | "none" = activeRegime() === "GEN" ? "gen" : gstOn ? (gstAllowed ? "gst" : "none") : "vat";

  useEffect(() => {
    if (!tab.startsWith("job-") || !settings) return;
    if (!jobsOn) {
      setTab("home");
      setJobData(null);
      setPreview(null);
      setErr("Job Work is switched off. Job reports are hidden. Posted accounts are unchanged.");
    }
  }, [jobsOn, settings, tab]);

  const company = settings;

  useEffect(() => {
    const onFocus = () => {
      const q = queryRef.current;
      if (!readyRef.current[q.tab]) return;
      void run(q.tab);
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("sjmr-books-changed", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("sjmr-books-changed", onFocus);
    };
    // run reads queryRef, so the listener stays current without rebinding.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const t = params.get("tab");
    operatingRef.current=params.get("operating")==="true";
    const linkedMode=params.get("tbMode")==="financialYear"?"financialYear":"ledger";
    const linkedView=params.get("closeView")==="pre"?"pre":"post";
    setTbMode(linkedMode);setCloseView(linkedView);modeRef.current={tbMode:linkedMode,closeView:linkedView};
    const fromQ = params.get("from") || "";
    const toQ = params.get("to") || "";
    const code = params.get("code") || "";
    const customer = params.get("customer") || "";
    const supplier = params.get("supplier") || "";
    const fromUse = fromQ || from;
    const toUse = toQ || to;
    if (fromQ) setFrom(fromQ);
    if (toQ) setTo(toQ);
    if (t === "ledger" && code) {
      setTab("ledger");
      setLedgerCode(code);
      queryRef.current = { ...queryRef.current, tab: "ledger", from: fromUse, to: toUse, customerId, supplierId, ledgerCode: code };
      void (async () => {
        const rows = await listAccounts({ data: { q: "" } });
        setAccounts(rows.map((a) => ({ code: a.code, name: a.name })));
        try {
          setLedger(await accountLedger({ data: { code, from: fromUse, to: toUse, page: 1, pageSize: LEDGER_PAGE_SIZE } }));
          ledgerPageRef.current = 1;
          readyRef.current.ledger = true;
        } catch (e) {
          setErr(e instanceof Error ? e.message : "Could not run report");
        }
      })();
      return;
    }
    if (t === "cust" && customer) {
      setTab("cust");
      setCustomerId(customer);
      queryRef.current = { ...queryRef.current, tab: "cust", from: fromUse, to: toUse, customerId: customer, supplierId, ledgerCode };
      void (async () => {
        setCusts(await listCustomers({ data: { q: "" } }));
        try {
          setCustStmt(await statementReport({ data: { customerId: customer, from: fromUse, to: toUse } }));
          readyRef.current.cust = true;
        } catch (e) {
          setErr(e instanceof Error ? e.message : "Could not run report");
        }
      })();
      return;
    }
    if (t === "supp" && supplier) {
      setTab("supp");
      setSupplierId(supplier);
      queryRef.current = { ...queryRef.current, tab: "supp", from: fromUse, to: toUse, customerId, supplierId: supplier, ledgerCode };
      void (async () => {
        setSupps(await listSuppliers({ data: { q: "" } }));
        try {
          setSuppStmt(await supplierStatement({ data: { supplierId: supplier, from: fromUse, to: toUse } }));
          readyRef.current.supp = true;
        } catch (e) {
          setErr(e instanceof Error ? e.message : "Could not run report");
        }
      })();
      return;
    }
    const stockTabs = ["stk-summary", "stk-valuation", "stk-ledger", "stk-layers", "stk-avg", "stk-profit", "stk-moves", "stk-age", "stk-low", "stk-gl", "stk-adj", "stk-consume", "stk-free", "stk-value", "stk-detail", "stk-party"];
    if (t && stockTabs.includes(t)) {
      setTab(t as Tab);
      const item = params.get("item") || "";
      if (item) setStockItem(item);
      return;
    }
    const known = ["sales", "purchases", "vat", "vat201", ...GST_REPORT_TABS, "cust", "supp", "pl", "bs", "ledger", "summary", "tb", "ie", "payroll", "due-invoices", "due-bills", "ageing-customers", "ageing-vendors", "comparative-pl", "comparative-bs", "cash-flow", "analysis-sales", "analysis-purchases", "day-book", "cash-book", "bank-rec", "receipts-register", "payments-register", "withholding", "gen-return"];
    if (t && (known.includes(t) || t.startsWith("job-"))) {
      if (t.startsWith("job-")) {
        const job = params.get("job") || "";
        const status = params.get("status") || "";
        if (job) setJobId(job);
        if (status) setJobStatus(status);
        jobRef.current = { jobId: job || jobRef.current.jobId, jobStatus: status || jobRef.current.jobStatus, jobLifetime: jobRef.current.jobLifetime };
      }
      setTab(t as Tab);
      // Fix 123: a card on the dashboard opens a report with its own period. run() reads queryRef, which still holds the default
      // period until the next render, so the period from the link is put there first.
      queryRef.current = { ...queryRef.current, tab: t as Tab, from: fromUse, to: toUse };
      void run(t as Tab);
      return;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function ensureParties(next: Tab) {
    if ((next === "cust" || next.startsWith("job-")) && !custs.length) setCusts(await listCustomers({ data: { q: "" } }));
    if (next === "supp" && !supps.length) setSupps(await listSuppliers({ data: { q: "" } }));
    if ((next === "ledger" || next === "summary") && !accounts.length) {
      const rows = await listAccounts({ data: { q: "" } });
      setAccounts(rows.map((a) => ({ code: a.code, name: a.name, type: a.type })));
    }
  }

  async function run(which?: Tab, ledgerNav?: { page?: number; pageSize?: number }) {
    const q = queryRef.current;
    const next = which || q.tab;
    setErr("");
    setPreview(null);
    setBusy(true);
    try {
      if (next.startsWith("job-")) {
        if (!jobsOn) throw new Error("Job Work is switched off. Job reports are hidden. Posted accounts are unchanged.");
        const filter = jobRef.current;
        setJobData(await jobWorkReport({
          data: {
            report: next,
            from: q.from,
            to: q.to,
            jobId: filter.jobId,
            customerId: q.customerId,
            status: filter.jobStatus,
            lifetime: filter.jobLifetime,
          },
        }));
      }
      if (next === "sales") {
        const page = which === "sales" && ledgerNav?.page ? ledgerNav.page : 1;
        setSales(await salesReport({ data: { from: q.from, to: q.to, page } }));
      }
      if (next === "purchases") {
        const paging = which === "purchases" && ledgerNav?.page && purchases;
        const filters = paging
          ? { from: paging.from, to: paging.to, billType: paging.billType }
          : { from: q.from, to: q.to, billType: q.purchaseBillType };
        setPurchases(await purchaseReport({ data: { ...filters, page: ledgerNav?.page ?? 1 } }));
      }
      if ((next === "vat" || next === "vat201") && gstOn) throw new Error("VAT reports are for UAE companies. This company reports GST.");
      if ((next === "vat" || next === "vat201") && activeRegime() === "GEN") throw new Error("VAT reports are for UAE companies. Use Tax summary and registers.");
      if (next === "gen-tax") {
        if (taxMode !== "gen") throw new Error("Tax summary and registers is for a General company with a tax.");
        setGenTax(await generalTaxReport({ data: { from: q.from, to: q.to } }));
      }
      if (isGstReportTab(next) && !gstOn) throw new Error("GST reports are for India companies. This company reports VAT.");
      if (isGstReportTab(next) && !gstAllowed) throw new Error("GST reports are switched off for this company.");
      if (isGstReportTab(next)) setGstData(await gstReports({ data: { from: q.from, to: q.to } }));
      if (next === "vat") setVat(await vatReport({ data: { from: q.from, to: q.to } }));
      if (next === "vat201") setVat201(await vat201Report({ data: { from: q.from, to: q.to } }));
      if (next === "pl" || next === "bs" || next === "summary" || next === "tb" || next === "ie") {
        setFin(await financialReport({ data: { from: q.from, to: q.to, tbMode: next === "tb" || next === "summary" ? modeRef.current.tbMode : "ledger", closeView: modeRef.current.closeView, stockDetail: next === "pl" && stockDetailRef.current } }));
      }
      if (next === "payroll" && payrollOn) setPay(await payrollReports({ data: { from: q.from, to: q.to } }));
      if (next === "cust") {
        if (!q.customerId) throw new Error("Select a customer");
        setCustStmt(await statementReport({ data: { customerId: q.customerId, from: q.from, to: q.to } }));
      }
      if (next === "supp") {
        if (!q.supplierId) throw new Error("Select a supplier");
        setSuppStmt(await supplierStatement({ data: { supplierId: q.supplierId, from: q.from, to: q.to } }));
      }
      if (next === "ledger") {
        if (!q.ledgerCode) throw new Error("Select an account");
        const pageSize = Math.min(LEDGER_PAGE_SIZE, Math.max(1, Math.floor(ledgerNav?.pageSize ?? ledgerPageSizeRef.current) || LEDGER_PAGE_SIZE));
        const sub = subModeRef.current;
        // Grouped lines need every line on the screen, so that mode reads the whole ledger in one go
        const page = sub === "grouped" ? 0 : ledgerNav?.page ?? (which ? ledgerPageRef.current : 1);
        ledgerPageSizeRef.current = pageSize;
        setLedgerPageSize(pageSize);
        const result = await accountLedger({ data: { code: q.ledgerCode, from: q.from, to: q.to, ...modeRef.current, operating: operatingRef.current, page, pageSize, subAccounts: sub !== "off" } });
        setLedgerSubMode(sub);
        ledgerPageRef.current = "page" in result && typeof result.page === "number" ? result.page : page;
        if ("pageSize" in result && typeof result.pageSize === "number") {
          ledgerPageSizeRef.current = result.pageSize;
          setLedgerPageSize(result.pageSize);
        }
        setLedger(result);
      }
      readyRef.current[next] = true;
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not run report");
    } finally {
      setBusy(false);
    }
  }

  const companyView: StatementCompany = {
    company_name: settings?.company_name,
    address: settings?.address,
    phone: settings?.phone,
    email: settings?.email,
    vat_trn: settings?.vat_trn,
    logo_url: settings?.logo_url,
    currency,
  };
  const statementCompany: StatementCompanyInfo = {
    ...companyView,
    company_name_ar: fin?.company?.company_name_ar,
  };
  const ledgerIsPartial = Boolean(ledger && "count" in ledger && ledger.count > ledger.lines.length);
  const pack = useMemo(
    () => buildPack(tab, {
      sales, purchases, vat, vat201, gstData, fin, custStmt, suppStmt, ledger: ledgerIsPartial ? null : ledger, pay, payView, summaryCode, summaryType,
      jobData, company: statementCompany, currency, statementMode, stockWorkings, genTax, subMode: ledgerSubMode,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the statement company changes together with the other statement inputs
    [tab, sales, purchases, vat, vat201, gstData, fin, custStmt, suppStmt, ledger, ledgerIsPartial, pay, payView, summaryCode, summaryType, jobData, settings, currency, statementMode, stockWorkings, genTax, ledgerSubMode],
  );
  const canOutput = Boolean(pack) || (tab === "ledger" && Boolean(ledger));

  function reportHtml(out: NonNullable<typeof pack>) {
    if (out.fullHtml) return out.fullHtml;
    return reportShell(out.title, companyBlock(company), out.html);
  }

  async function ledgerForPrint() {
    if (!ledger || !("count" in ledger) || ledger.count <= ledger.lines.length) return ledger;
    return accountLedger({
      data: {
        code: ledger.account.code,
        from: ledger.from,
        to: ledger.to,
        tbMode: modeRef.current.tbMode,
        closeView: modeRef.current.closeView,
        operating: operatingRef.current,
        subAccounts: ledgerSubMode !== "off",
      },
    });
  }

  async function packForOutput() {
    const salesOut = tab === "sales" && sales && sales.invoices.length < sales.totals.count
      ? await salesReport({ data: { from: sales.from, to: sales.to } })
      : sales;
    const purchasesOut = tab === "purchases" && purchases && purchases.bills.length < purchases.totals.count
      ? await purchaseReport({ data: { from: purchases.from, to: purchases.to, billType: purchases.billType } })
      : purchases;
    if (tab === "ledger" && ledgerIsPartial) {
      const full = await ledgerForPrint();
      return buildPack("ledger", {
        sales: salesOut, purchases: purchasesOut, vat, vat201, gstData, fin, custStmt, suppStmt, ledger: full, pay, payView, summaryCode, summaryType,
        jobData, company: statementCompany, currency, statementMode, stockWorkings, genTax, subMode: ledgerSubMode,
      });
    }
    if (salesOut !== sales || purchasesOut !== purchases) {
      return buildPack(tab, {
        sales: salesOut, purchases: purchasesOut, vat, vat201, gstData, fin, custStmt, suppStmt, ledger: ledgerIsPartial ? null : ledger, pay, payView, summaryCode, summaryType,
        jobData, company: statementCompany, currency, statementMode, stockWorkings, genTax, subMode: ledgerSubMode,
      });
    }
    return pack;
  }

  async function withOutput(go: (out: NonNullable<typeof pack>) => Promise<void> | void) {
    if (!canOutput || busy || outputBusy) return;
    setOutputBusy(true);
    setErr("");
    try {
      const out = await packForOutput();
      if (!out) return;
      await go(out);
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not prepare the report");
    } finally {
      setOutputBusy(false);
    }
  }

  function exportExcel() {
    void withOutput((out) => { downloadExcel(out.file, out.sheets); });
  }

  function printReport() {
    void withOutput((out) => {
      printHtml(out.title, reportHtml(out), { onError: (message) => setErr(message) });
    });
  }

  function exportPdf() {
    void withOutput(async (out) => {
      const html = reportHtml(out);
      const blocked = printSizeVerdict(html) || await heavyJobBlocked();
      if (blocked) throw new Error(blocked);
      const result = await saveReportPdf({ filename: `${out.file.replace(/\.(?:xls|xlsx|pdf)$/i, "")}.pdf`, html, module: "Report" });
      if (!result.ok) throw new Error(result.error || "Could not save PDF.");
    });
  }

  function openPreview() {
    void withOutput((out) => {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setPreview({ title: out.title, html: reportHtml(out) });
    });
  }

  return (
    <div className="space-y-4">
      <div className="no-print">
        <h1 className="font-display text-2xl font-semibold">{gstOn ? "Reports & GST" : activeRegime() === "GEN" ? (noTaxCompany() ? "Reports" : `Reports & ${taxNameOf()}`) : "Reports & VAT"}</h1>
        <p className="text-sm text-muted">Choose a report. Click a document, account, customer, supplier or stock item to open it without leaving this list.</p>
      </div>
      {tab !== "home" ? <ReportCrumb id={tab} payroll={payrollOn} jobs={jobsOn} tax={taxMode} onHome={() => setTab("home")} /> : null}
      {tab === "home" ? <ReportHome payroll={payrollOn} jobs={jobsOn} tax={taxMode} selected={tab} onOpen={(id) => { setTab(id as Tab); setErr(""); void ensureParties(id as Tab); }} /> : null}
      {tab !== "home" ? (
      <>
      {/* Tax kept back has its own filters and buttons */}
      <Card className={`no-print flex-wrap items-end gap-3 ${tab === "withholding" || tab === "gen-return" ? "hidden" : "flex"}`}>
        {tab !== "bs" ? <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field> : null}
        <Field label={tab === "bs" ? "As at" : "To"}><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        {tab === "purchases" && (
          <Field label="Bill type">
            <select className="h-11 rounded-md border border-border bg-surface px-3 text-sm" value={purchaseBillType}
              disabled={busy || outputBusy} onChange={e => {
                setPurchaseBillType(e.target.value as PurchaseBillType);
                setPurchases(null);
                setPreview(null);
                setErr("");
              }}>
              <option value="all">{purchaseBillTypeLabel("all")}</option>
              <option value="petty-cash">{purchaseBillTypeLabel("petty-cash")}</option>
              <option value="normal">{purchaseBillTypeLabel("normal")}</option>
            </select>
          </Field>
        )}
        {(["tb","summary","ledger"] as string[]).includes(tab) && <Field label="Accounting basis"><select className="h-11 rounded-md border border-border bg-surface px-3 text-sm" value={tbMode} onChange={e=>{setTbMode(e.target.value as "ledger"|"financialYear");operatingRef.current=false;setFin(null);setLedger(null);}}><option value="ledger">Ledger Trial Balance — actual posted</option><option value="financialYear">Financial-Year — provisional carry-forward</option></select></Field>}
        {(["tb","summary","pl","bs","ledger"] as string[]).includes(tab) && <Field label="Closing entries"><select className="h-11 rounded-md border border-border bg-surface px-3 text-sm" value={closeView} onChange={e=>{setCloseView(e.target.value as "post"|"pre");setFin(null);setLedger(null);}}><option value="post">Post-close / actual ledger</option><option value="pre">Pre-close — exclude selected year’s closing entries</option></select></Field>}
        {fin?.fiscal.year && <Button variant="secondary" onClick={()=>{setFrom(fin.fiscal.year!.start);setFin(null);}}>Use financial-year start</Button>}
        {(tab === "pl" || tab === "bs") && (
          <Field label="View">
            <select className="h-11 rounded-md border border-border bg-surface px-3 text-sm" value={statementMode} onChange={(e) => setStatementMode(e.target.value === "summary" ? "summary" : "detailed")}>
              <option value="detailed">Detailed</option>
              <option value="summary">Summary</option>
            </select>
          </Field>
        )}
        {tab === "pl" && (
          <label className="flex h-11 items-center gap-2 self-end text-sm" title="Shows Opening stock, Purchases and Closing stock in Cost of sales. Display only: profit does not change.">
            <input type="checkbox" role="switch" checked={stockWorkings} onChange={(e) => setStockWorkings(e.target.checked)} aria-label="Show stock workings" />
            Show stock workings
          </label>
        )}
        {tab === "cust" && (
          <Field label="Customer" className="min-w-56">
            <SearchSelect
              items={custs}
              value={customerId}
              onChange={(id) => setCustomerId(id)}
              placeholder="Search customer"
              getLabel={(c) => `${c.customer_code} · ${c.name}`}
              getMeta={smartLists ? (c) => `Balance ${balanceText(c.balance)}` : undefined}
            />
          </Field>
        )}
        {tab === "supp" && (
          <Field label="Supplier" className="min-w-56">
            <SearchSelect
              items={supps}
              value={supplierId}
              onChange={(id) => setSupplierId(id)}
              placeholder="Search supplier"
              getLabel={(s) => `${s.supplier_code} · ${s.name}`}
              getMeta={smartLists ? (s) => `Balance ${balanceText(s.balance)}` : undefined}
            />
          </Field>
        )}
        {tab === "summary" && (
          <>
            <Field label="Account" className="min-w-56">
              <SearchSelect
                items={[{ id: "", code: "", name: "All accounts" }, ...accounts.map((a) => ({ id: a.code, code: a.code, name: a.name }))]}
                value={summaryCode}
                onChange={(id) => setSummaryCode(id)}
                placeholder="All accounts"
                getLabel={(a) => (a.id ? `${a.code} · ${a.name}` : "All accounts")}
              />
            </Field>
            <Field label="Account type">
              <select className="h-11 rounded-md border border-border bg-surface px-3 text-sm" value={summaryType} onChange={(e) => setSummaryType(e.target.value)}>
                <option value="">All types</option>
                <option value="ASSET">Asset</option>
                <option value="LIABILITY">Liability</option>
                <option value="EQUITY">Equity</option>
                <option value="REVENUE">Income</option>
                <option value="EXPENSE">Expense</option>
              </select>
            </Field>
          </>
        )}
        {tab === "payroll" && payrollOn && (
          <Field label="Payroll report">
            <select className="h-11 rounded-md border border-border bg-surface px-3 text-sm" value={payView} onChange={(e) => setPayView(e.target.value as PayView)}>
              <option value="summary">Payroll summary</option>
              <option value="salary">Employee salary</option>
              <option value="payments">Salary payments</option>
              <option value="deductions">Deductions</option>
              <option value="accounts">Payroll accounts</option>
            </select>
          </Field>
        )}
        {tab === "ledger" && (
          <Field label="Account" className="min-w-56">
            <SearchSelect
              items={accounts.map((a) => ({ id: a.code, code: a.code, name: a.name }))}
              value={ledgerCode}
              onChange={(id) => setLedgerCode(id)}
              placeholder="Search account"
              getLabel={(a) => `${a.code} · ${a.name}`}
            />
          </Field>
        )}
        {tab === "ledger" && (
          <Field label="Sub-accounts" className="min-w-52">
            <select
              className="h-11 rounded-md border border-border bg-surface px-3 text-sm"
              value={subMode}
              aria-label="Sub-accounts"
              onChange={(e) => { setSubMode(e.target.value as SubAccountMode); setLedger(null); }}
            >
              {SUB_ACCOUNT_MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </Field>
        )}
        {tab.startsWith("job-") && (
          <>
            <Field label="Job" className="min-w-56">
              <SearchSelect
                items={[{ id: "", jobNo: "", name: "All jobs", customerName: "", status: "" }, ...(jobData?.catalogJobs || [])]}
                value={jobId}
                onChange={(id) => setJobId(id)}
                placeholder="All jobs"
                getLabel={(job) => (job.id ? `${job.jobNo} · ${job.name}` : "All jobs")}
              />
            </Field>
            <Field label="Customer" className="min-w-56">
              <SearchSelect
                items={custs}
                value={customerId}
                onChange={(id) => setCustomerId(id)}
                placeholder="All customers"
                getLabel={(c) => `${c.customer_code} · ${c.name}`}
                getMeta={smartLists ? (c) => `Balance ${balanceText(c.balance)}` : undefined}
              />
            </Field>
            <Field label="Status">
              <select className="h-11 rounded-md border border-border bg-surface px-3 text-sm" value={jobStatus} onChange={(e) => setJobStatus(e.target.value)}>
                <option value="">All statuses</option>
                <option>Planning</option>
                <option>Active</option>
                <option>On Hold</option>
                <option>Closed</option>
                <option>Cancelled</option>
              </select>
            </Field>
            {(tab === "job-summary" || tab === "job-profit" || tab === "job-cost" || tab === "job-ledger") && (
              <label className="flex h-11 items-center gap-2 text-sm">
                <input type="checkbox" checked={jobLifetime} onChange={(e) => setJobLifetime(e.target.checked)} />
                Lifetime movement
              </label>
            )}
          </>
        )}
        <Button type="button" disabled={busy || outputBusy} onClick={() => void run()}>{busy ? "Running…" : "Run"}</Button>
        <Button variant="secondary" type="button" disabled={!canOutput || busy || outputBusy} onClick={openPreview}>Print preview</Button>
        <Button variant="secondary" type="button" disabled={!canOutput || busy || outputBusy} onClick={printReport}><Printer className="h-4 w-4" /> Print</Button>
        <Button variant="secondary" type="button" disabled={!canOutput || busy || outputBusy} onClick={exportPdf}><FileText className="h-4 w-4" /> PDF</Button>
        <Button variant="secondary" type="button" disabled={!canOutput || busy || outputBusy} onClick={exportExcel}><FileSpreadsheet className="h-4 w-4" /> Excel</Button>
      </Card>
      {err && <Alert tone="danger">{err}</Alert>}
      <p className={`no-print text-xs text-muted ${tab === "withholding" || tab === "gen-return" ? "hidden" : ""}`}>Print opens the report preview. PDF creates a file using the same service as invoices.</p>

      {tab === "due-invoices" || tab === "due-bills" ? (
        <DueReportPanel side={tab === "due-invoices" ? "sales" : "purchases"} company={settings?.company_name || ""} currency={currency} initial={dueLink} />
      ) : null}
      {tab === "day-book" || tab === "cash-book" || tab === "bank-rec" || tab === "receipts-register" || tab === "payments-register" ? (
        <BooksReportPanel key={tab} kind={tab === "day-book" ? "daybook" : tab === "cash-book" ? "cashbook" : tab === "bank-rec" ? "bankrec" : tab === "receipts-register" ? "receipts" : "payments"} company={settings?.company_name || ""} currency={currency} />
      ) : null}
      {tab === "analysis-sales" || tab === "analysis-purchases" ? (
        <AnalysisReportPanel key={tab} side={tab === "analysis-sales" ? "sales" : "purchases"} company={settings?.company_name || ""} currency={currency} />
      ) : null}
      {tab === "comparative-pl" || tab === "comparative-bs" || tab === "cash-flow" ? (
        <ComparativeReportPanel key={tab} kind={tab === "comparative-pl" ? "pl" : tab === "comparative-bs" ? "bs" : "cash-flow"} company={settings?.company_name || ""} currency={currency} />
      ) : null}
      {tab === "gen-return" && taxMode === "gen" ? <GeneralReturnPanel company={settings?.company_name || ""} currency={currency} /> : null}
      {tab === "withholding" && taxMode === "gen" ? <WithholdingReportPanel from={from} to={to} company={settings?.company_name || ""} currency={currency} /> : null}
      {tab === "ageing-customers" || tab === "ageing-vendors" ? (
        <AgeingReportPanel key={tab} side={tab === "ageing-customers" ? "customers" : "vendors"} company={settings?.company_name || ""} currency={currency} />
      ) : null}
      {tab.startsWith("stk") ? (
        <StockReportPanel kind={tab} from={from} to={to} itemId={stockItem} onItem={setStockItem} company={settings?.company_name || ""} />
      ) : null}
      {tab === "sales" && sales && <SalesView data={sales} busy={busy || outputBusy} onPage={(page) => void run("sales", { page })} />}
      {tab === "purchases" && purchases && <PurchaseView data={purchases} busy={busy || outputBusy} onPage={(page) => void run("purchases", { page })} />}
      {isGstReportTab(tab) && gstData && gstAllowed ? <GstReportView tab={tab} data={gstData} /> : null}
      {tab === "vat" && vat && <VatView data={vat} />}
      {tab === "vat201" && vat201 && <Vat201View data={vat201} />}
      {tab === "pl" && fin && <FinancialStatement kind="pl" data={fin} mode={statementMode} currency={currency} company={statementCompany} stockWorkings={stockWorkings} />}
      {tab === "bs" && fin && <BsView data={fin} mode={statementMode} currency={currency} company={statementCompany} />}
      {tab === "ledger" && ledger && (
        <>
          <StmtView
            reportKey="account-statement"
            title={`Account statement · ${ledger.accountingBasis} · Opening bridge ${ledger.provisionalAdjustment}`}
            currency={currency}
            party={{ code: ledger.account.code, name: ledger.account.name, balance: ledger.closing }}
            opening={ledger.opening}
            rowOpening={"page" in ledger && ledger.page > 1 ? ledger.pageOpening : undefined}
            openingLabel={"page" in ledger && ledger.page > 1 ? "Balance brought forward" : "Opening balance"}
            movement={"periodDebit" in ledger ? { debit: ledger.periodDebit, credit: ledger.periodCredit } : undefined}
            pageNote={ledgerIsPartial && "page" in ledger ? `Showing lines ${(ledger.page - 1) * ledger.pageSize + 1}–${Math.min(ledger.count, ledger.page * ledger.pageSize)} of ${ledger.count}. Opening, debit, credit and closing above are for the whole period. Print, PDF and Excel include every line.` : undefined}
            closing={ledger.closing}
            lines={ledger.lines.map((l) => ({
              date: l.date,
              no: l.no,
              kind: l.source || l.narration,
              debit: l.debit,
              credit: l.credit,
              balance: l.balance,
              source: l.source,
              sourceId: l.sourceId,
              voucherId: l.voucherId,
              partyId: l.partyId,
              partySide: l.partySide,
              partyName: l.partyName,
            }))}
            from={ledger.from}
            to={ledger.to}
            subAccounts={ledgerSubMode !== "off" && "subAccounts" in ledger && ledger.subAccounts ? { mode: ledgerSubMode, type: ledger.account.type, rows: ledger.subAccounts.rows, unassigned: ledger.subAccounts.unassigned } : undefined}
          />
          {"count" in ledger && ledger.count > 50 ? (
            <div className="no-print flex flex-wrap items-center gap-3 text-sm">
              <Button type="button" variant="secondary" disabled={busy || outputBusy || ledger.page <= 1} onClick={() => void run("ledger", { page: ledger.page - 1 })}>Previous</Button>
              <span>Lines {ledger.count ? (ledger.page - 1) * ledger.pageSize + 1 : 0}–{Math.min(ledger.count, ledger.page * ledger.pageSize)} of {ledger.count}</span>
              <Button type="button" variant="secondary" disabled={busy || outputBusy || ledger.page >= ledger.pages} onClick={() => void run("ledger", { page: ledger.page + 1 })}>Next</Button>
              <label className="flex items-center gap-2">
                Lines per page
                <select className="h-9 rounded-md border border-border bg-surface px-2" value={ledgerPageSize} onChange={(e) => void run("ledger", { page: 1, pageSize: Number(e.target.value) })}>
                  <option value={50}>50</option>
                  <option value={LEDGER_PAGE_SIZE}>{LEDGER_PAGE_SIZE}</option>
                </select>
              </label>
            </div>
          ) : null}
        </>
      )}
      {tab === "cust" && custStmt && <StmtView reportKey="customer-statement" title="Customer statement" currency={currency} party={custStmt.customer} opening={custStmt.opening} closing={custStmt.closing} lines={custStmt.lines} from={custStmt.from} to={custStmt.to} />}
      {tab === "supp" && suppStmt && <StmtView reportKey="supplier-statement" title="Supplier statement" currency={currency} party={suppStmt.supplier} opening={suppStmt.opening} closing={suppStmt.closing} lines={suppStmt.lines} from={suppStmt.from} to={suppStmt.to} />}
      {tab === "tb" && fin && <TrialBalanceView data={fin} currency={currency} company={statementCompany} />}
      {tab === "gen-tax" && taxMode === "gen" && genTax ? <GeneralTaxReportView data={genTax} currency={currency} /> : null}
      {tab === "summary" && fin && <SummaryView data={fin} code={summaryCode} type={summaryType} currency={currency} company={statementCompany} />}
      {tab === "ie" && fin && <IncomeView data={fin} currency={currency} company={statementCompany} />}
      {tab === "payroll" && payrollOn && pay && <PayrollView data={pay} view={payView} />}
      {tab.startsWith("job-") && jobData ? <JobReportTable data={jobData} /> : null}

      {pack && (
        <div className="report-print-source" dangerouslySetInnerHTML={{ __html: pack.article || (companyBlock(company) + `<h1 class="report-title">${escapeHtml(pack.title)}</h1>` + pack.html) }} />
      )}
      {tab === "ledger" && ledger && "count" in ledger && ledger.count > ledger.lines.length ? (
        <div className="report-print-source">
          <h1 className="report-title">Account statement · {escapeHtml(ledger.account.code)} {escapeHtml(ledger.account.name)}</h1>
          <p>This screen shows {ledger.lines.length} of {ledger.count} lines. Use Print, PDF or Excel to include every line.</p>
        </div>
      ) : null}
      </>
      ) : null}
      {preview ? (
        <ReportPreview
          title={preview.title}
          html={preview.html}
          onClose={() => {
            setPreview(null);
            opener.current?.focus?.();
          }}
        />
      ) : null}
    </div>
  );
}

function Kpi({ label, value }: { label: string; value: ReactNode }) {
  return <div className="rounded-md border border-border px-3 py-2"><div className="text-[10px] uppercase tracking-wide text-muted">{label}</div><div className="font-semibold tabular-nums">{value}</div></div>;
}

function MoneyCell({ n, empty, role = "detail" }: { n: number; empty?: boolean; role?: "detail" | "total" }) {
  if (empty && !n) return <td className="py-1.5 text-right tabular-nums" />;
  return <td className="py-1.5 text-right tabular-nums"><Money value={n} role={role} /></td>;
}

function ReportPages({ page, pages, count, size, busy, onPage }: { page: number; pages: number; count: number; size: number; busy: boolean; onPage: (page: number) => void }) {
  if (pages <= 1) return null;
  const start = count ? (page - 1) * size + 1 : 0;
  const end = Math.min(count, page * size);
  return (
    <div className="no-print mt-3 flex flex-wrap items-center gap-3 text-sm">
      <Button type="button" variant="secondary" disabled={busy || page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
      <span>Lines {start}–{end} of {count}. Totals above are for the whole period. Print, PDF and Excel include every line.</span>
      <Button type="button" variant="secondary" disabled={busy || page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
    </div>
  );
}

function SalesView({ data, busy, onPage }: { data: NonNullable<Awaited<ReturnType<typeof salesReport>>>; busy: boolean; onPage: (page: number) => void }) {
  return (
    <Card className="overflow-x-auto">
      <h2 className="mb-3 font-semibold">Sales report by invoice · {formatDate(data.from)} – {formatDate(data.to)} · {activeCurrency()}</h2>
      <div className="mb-3 grid gap-2 sm:grid-cols-5 text-sm">
        <Kpi label="Invoices" value={String(data.totals.count)} />
        <Kpi label="Taxable" value={<Money value={data.totals.taxable} role="total" />} />
        <Kpi label={vatWord(true)} value={<Money value={data.totals.vat} role="total" />} />
        <Kpi label="Sales" value={<Money value={data.totals.sales} role="total" />} />
        <Kpi label="Outstanding" value={<Money value={data.totals.outstanding} role="total" />} />
      </div>
      <ResizableListTable listId="sales-report" className="sjmr-report-freeze-id w-full text-sm">
        <thead className="text-left text-xs uppercase text-muted">
          <tr>
            <th className="py-2">Date</th><th>Invoice</th><th>Customer</th><th>{taxIdWord()}</th>
            <th className="text-right">Taxable</th><th className="text-right">{vatWord(true)}</th>
            <th className="text-right">Total</th><th className="text-right">Paid</th><th className="text-right">Balance</th>
          </tr>
        </thead>
        <tbody>
          {data.invoices.map((i) => (
            <tr key={i.id} className="border-t border-border">
              <td className="py-1.5">{formatDate(i.date)}</td>
              <td><DocRefLink kind="Invoice" id={i.id} no={i.no} /></td>
              <td>
                {i.customerId ? (
                  <ReportDrill
                    path={reportDrillPath({ tab: "cust", customer: i.customerId, from: data.from, to: data.to })}
                    windowKey={docWindowKey("customer", i.customerId)}
                    title="Open customer statement"
                    label={`${i.code} · ${i.customer}`}
                  />
                ) : (
                  `${i.code} · ${i.customer}`
                )}
              </td>
              <td className="text-xs text-muted">{i.trn}</td>
              <MoneyCell n={i.subtotal} />
              <MoneyCell n={i.vat} />
              <MoneyCell n={i.total} />
              <MoneyCell n={i.paid} />
              <MoneyCell n={i.balance} />
            </tr>
          ))}
          {!data.invoices.length && <tr><td className="py-6 text-center text-muted" colSpan={9}>No invoices in this period.</td></tr>}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-fg font-semibold">
            <td className="py-2" colSpan={4}>Total</td>
            <MoneyCell n={data.totals.taxable} role="total" />
            <MoneyCell n={data.totals.vat} role="total" />
            <MoneyCell n={data.totals.sales} role="total" />
            <MoneyCell n={data.totals.paid} role="total" />
            <MoneyCell n={data.totals.outstanding} role="total" />
          </tr>
        </tfoot>
      </ResizableListTable>
      <ReportPages page={data.page} pages={data.pages} count={data.totals.count} size={data.pageSize} busy={busy} onPage={onPage} />
    </Card>
  );
}

function purchaseBillTypeLabel(billType?: PurchaseBillType) {
  if (billType === "petty-cash") return "Petty cash purchase bills";
  if (billType === "normal") return "Normal purchase bills";
  return "All purchase bills";
}

function PurchaseView({ data, busy, onPage }: { data: NonNullable<Awaited<ReturnType<typeof purchaseReport>>>; busy: boolean; onPage: (page: number) => void }) {
  return (
    <Card className="overflow-x-auto">
      <h2 className="mb-3 font-semibold">Purchase report by invoice · {purchaseBillTypeLabel(data.billType)} · {formatDate(data.from)} – {formatDate(data.to)} · {activeCurrency()}</h2>
      <div className="mb-3 grid gap-2 sm:grid-cols-5 text-sm">
        <Kpi label="Bills" value={String(data.totals.count)} />
        <Kpi label="Taxable" value={<Money value={data.totals.taxable} role="total" />} />
        <Kpi label={`Input ${vatWord(false)}`} value={<Money value={data.totals.vat} role="total" />} />
        <Kpi label="Purchases" value={<Money value={data.totals.purchases} role="total" />} />
        <Kpi label="Payable" value={<Money value={data.totals.outstanding} role="total" />} />
      </div>
      <ResizableListTable listId="purchases-report" className="sjmr-report-freeze-id w-full text-sm">
        <thead className="text-left text-xs uppercase text-muted">
          <tr>
            <th className="py-2">Date</th><th>Supplier invoice</th><th>Supplier</th><th>{taxIdWord()}</th>
            <th className="text-right">Taxable</th><th className="text-right">VAT</th>
            <th className="text-right">Total</th><th className="text-right">Paid</th><th className="text-right">Balance</th>
          </tr>
        </thead>
        <tbody>
          {data.bills.map((i) => (
            <tr key={i.id} className="border-t border-border">
              <td className="py-1.5">{formatDate(i.date)}</td>
              <td><DocRefLink kind="Purchase" id={i.id} no={i.no} /></td>
              <td>
                {i.supplierId ? (
                  <ReportDrill
                    path={reportDrillPath({ tab: "supp", supplier: i.supplierId, from: data.from, to: data.to })}
                    windowKey={docWindowKey("supplier", i.supplierId)}
                    title="Open supplier statement"
                    label={`${i.code} · ${i.supplier}`}
                  />
                ) : (
                  `${i.code} · ${i.supplier}`
                )}
              </td>
              <td className="text-xs text-muted">{i.trn}</td>
              <MoneyCell n={i.subtotal} />
              <MoneyCell n={i.vat} />
              <MoneyCell n={i.total} />
              <MoneyCell n={i.paid} />
              <MoneyCell n={i.balance} />
            </tr>
          ))}
          {!data.bills.length && <tr><td className="py-6 text-center text-muted" colSpan={9}>No purchase bills in this period.</td></tr>}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-fg font-semibold">
            <td className="py-2" colSpan={4}>Total</td>
            <MoneyCell n={data.totals.taxable} role="total" />
            <MoneyCell n={data.totals.vat} role="total" />
            <MoneyCell n={data.totals.purchases} role="total" />
            <MoneyCell n={data.totals.paid} role="total" />
            <MoneyCell n={data.totals.outstanding} role="total" />
          </tr>
        </tfoot>
      </ResizableListTable>
      <ReportPages page={data.page} pages={data.pages} count={data.totals.count} size={data.pageSize} busy={busy} onPage={onPage} />
    </Card>
  );
}

function GstReportView({ tab, data }: { tab: GstReportTab; data: GstReportsResult }) {
  if (data.blocked) {
    return (
      <Card className="space-y-2">
        <Alert tone="danger">{data.message}</Alert>
        <p className="text-sm font-semibold">Documents to resolve ({data.issues.length}). No GST report is shown for {formatDate(data.from)} to {formatDate(data.to)} until these are resolved.</p>
        <ul className="space-y-1 text-sm">
          {data.issues.map((i, k) => <li key={`${i.docType}-${i.id}-${k}`}>{i.text}</li>)}
        </ul>
      </Card>
    );
  }
  const pack = gstPack(tab, data, "");
  const table = pack?.table;
  if (!pack || !table) return null;
  return (
    <Card className="space-y-2">
      <h2 className="font-semibold">{pack.heading} · {formatDate(data.from)} – {formatDate(data.to)}</h2>
      <p className="text-xs text-muted">{data.company.name} · GSTIN {data.company.gstin}</p>
      {data.warnings.map((w) => <Alert key={w} tone="danger">{w}</Alert>)}
      {!table.rows.length ? <p className="py-4 text-center text-sm text-muted">Nothing in this period.</p> : (
        <div className="overflow-x-auto">
          <ResizableListTable listId="gst-report" className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase text-muted">
                {table.headers.map((h, i) => <th key={`${h}-${i}`} className={`px-2 py-1 font-medium ${table.rows[0] && typeof table.rows[0][i] === "number" ? "text-right" : ""}`}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              <LongRows rows={table.rows} colSpan={Math.max(1, table.headers.length)}>{(r, i) => (
                <tr key={i} className="border-b border-border/60">
                  {r.map((c, j) => <td key={j} className={`px-2 py-1 ${typeof c === "number" ? "text-right tabular-nums" : ""}`}>{gstCellText(table, c, j, (n) => formatCurrency(n, undefined, "detail"))}</td>)}
                </tr>
              )}</LongRows>
            </tbody>
            {table.total ? (
              <tfoot>
                <tr className="border-t border-border font-semibold">
                  {table.total.map((c, j) => <td key={j} className={`px-2 py-1 ${typeof c === "number" ? "text-right tabular-nums" : ""}`}>{gstCellText(table, c, j, (n) => formatCurrency(n, undefined, "total"))}</td>)}
                </tr>
              </tfoot>
            ) : null}
          </ResizableListTable>
        </div>
      )}
      {pack.note ? <p className="text-xs text-muted">{pack.note}</p> : null}
    </Card>
  );
}

function VatView({ data }: { data: NonNullable<Awaited<ReturnType<typeof vatReport>>> }) {
  const b = data.boxes;
  const rows: { box: string; label: string; amount: number; vat: number }[] = [
    { box: "1", label: "Standard rated supplies (5%)", amount: b.box1Amount, vat: b.box1Vat },
    { box: "3", label: "Supplies subject to reverse charge", amount: b.box3Amount, vat: b.box3Vat },
    { box: "4", label: "Zero-rated supplies", amount: b.box4Amount, vat: b.box4Vat },
    { box: "5", label: "Exempt supplies", amount: b.box5Amount, vat: b.box5Vat },
    { box: "7", label: "Credit notes (adjustments)", amount: b.box7Amount, vat: b.box7Vat },
    { box: "9", label: "Total output tax due", amount: 0, vat: b.box9Output },
    { box: "10", label: "Standard rated expenses / purchases", amount: b.box10Amount, vat: b.box10Vat },
    { box: "11", label: "Reverse charge recoverable", amount: b.box11Amount, vat: b.box11Vat },
    { box: "12", label: "Total recoverable input tax", amount: 0, vat: b.box12Input },
  ];
  return (
    <div className="space-y-4">
      <Card>
        <h2 className="mb-1 font-semibold">UAE VAT 201 · {formatDate(data.from)} – {formatDate(data.to)}</h2>
        <p className="mb-3 text-xs text-muted">TRN {data.company.vat_trn} · FTA VAT return boxes with invoice-level detail</p>
        <div className="space-y-1 text-sm">
          {rows.map((r) => (
            <div key={r.box} className={`flex justify-between gap-4 py-1.5 ${r.box === "9" || r.box === "12" ? "border-t border-border font-semibold" : ""}`}>
              <span><span className="mr-2 font-mono text-xs text-muted">Box {r.box}</span>{r.label}</span>
              <span className="tabular-nums">{r.amount ? <><Money value={r.amount} role={r.box === "9" || r.box === "12" ? "total" : "detail"} /> · </> : null}VAT <Money value={r.vat} role={r.box === "9" || r.box === "12" ? "total" : "detail"} /></span>
            </div>
          ))}
          <div className="mt-2 flex justify-between border-t-2 border-fg pt-2 font-semibold">
            <span>Net VAT payable to FTA</span>
            <span className="tabular-nums"><Money value={b.netPayable} role="total" /></span>
          </div>
        </div>
      </Card>
      <Card className="overflow-x-auto">
        <h3 className="mb-2 font-semibold">Output VAT — tax invoices</h3>
        <VatTable rows={data.sales} />
      </Card>
      <Card className="overflow-x-auto">
        <h3 className="mb-2 font-semibold">Credit notes</h3>
        <VatTable rows={data.creditNotes} />
      </Card>
      <Card className="overflow-x-auto">
        <h3 className="mb-2 font-semibold">Input VAT — purchase invoices</h3>
        <VatTable rows={data.purchases} docLabel="Supplier invoice" side="supplier" />
      </Card>
      {data.debitNotes?.length ? (
        <Card className="overflow-x-auto">
          <h3 className="mb-2 font-semibold">Debit notes</h3>
          <VatTable rows={data.debitNotes} side="supplier" />
        </Card>
      ) : null}
    </div>
  );
}

function VatTable({ rows, extra, side, docLabel }: { rows: Array<{ id?: string; kind?: string; no: string; date: string; party: string; partyId?: string; trn: string; ref?: string; taxable: number; vat: number; total: number }>; extra?: boolean; side?: "customer" | "supplier"; docLabel?: string }) {
  const supplier = side === "supplier" || Boolean(extra);
  const tax = rows.reduce((s, r) => s + r.taxable, 0);
  const vat = rows.reduce((s, r) => s + r.vat, 0);
  const tot = rows.reduce((s, r) => s + r.total, 0);
  return (
    <ResizableListTable listId="vat-documents" className="w-full text-sm">
      <thead className="text-left text-xs uppercase text-muted">
        <tr>
          <th className="py-2">Date</th><th>{docLabel || "Doc"}</th>{extra ? <th>Supplier inv</th> : null}<th>Party</th><th>{taxIdWord()}</th>
          <th className="text-right">Taxable</th><th className="text-right">VAT</th><th className="text-right">Total</th>
        </tr>
      </thead>
      <tbody>
        <LongRows rows={rows} colSpan={extra ? 8 : 7}>{(r) => (
          <tr key={r.no + r.date} className="border-t border-border">
            <td className="py-1.5">{formatDate(r.date)}</td>
            <td><DocRefLink kind={r.kind} id={r.id} no={r.no} /></td>
            {extra ? <td>{r.ref}</td> : null}
            <td>
              {r.partyId ? (
                <ReportDrill
                  path={reportDrillPath({
                    tab: supplier ? "supp" : "cust",
                    customer: supplier ? undefined : r.partyId,
                    supplier: supplier ? r.partyId : undefined,
                  })}
                  windowKey={docWindowKey(supplier ? "supplier" : "customer", r.partyId)}
                  title={supplier ? "Open supplier statement" : "Open customer statement"}
                  label={r.party}
                />
              ) : (
                r.party
              )}
            </td>
            <td className="text-xs text-muted">{r.trn}</td>
            <MoneyCell n={r.taxable} />
            <MoneyCell n={r.vat} />
            <MoneyCell n={r.total} />
          </tr>
        )}</LongRows>
        {!rows.length && <tr><td className="py-4 text-muted" colSpan={extra ? 8 : 7}>None in this period.</td></tr>}
      </tbody>
      {rows.length ? (
        <tfoot>
          <tr className="border-t-2 border-fg font-semibold">
            <td className="py-2" colSpan={extra ? 5 : 4}>Total</td>
            <MoneyCell n={tax} role="total" /><MoneyCell n={vat} role="total" /><MoneyCell n={tot} role="total" />
          </tr>
        </tfoot>
      ) : null}
    </ResizableListTable>
  );
}

function BsView({
  data, mode, currency, company,
}: {
  data: NonNullable<Awaited<ReturnType<typeof financialReport>>>;
  mode: DetailMode;
  currency: string;
  company: StatementCompanyInfo;
}) {
  return (
    <div className="space-y-4">
      <FinancialStatement kind="bs" data={data} mode={mode} currency={currency} company={company} />
      {data.debtors?.length ? (
        <Card>
          <h2 className="mb-1 font-semibold">Accounts receivable by customer</h2>
          <p className="mb-2 text-xs text-muted">Current customer balances. They are not restated to the balance-sheet date and are not part of the statement totals.</p>
          {data.debtors.map((d) => (
            <PartyRow key={d.id} id={d.id} code={d.code} name={d.name} value={d.balance} side="customer" from={data.from} to={data.to} />
          ))}
        </Card>
      ) : null}
      {data.creditors?.length ? (
        <Card>
          <h2 className="mb-1 font-semibold">Accounts payable by supplier</h2>
          <p className="mb-2 text-xs text-muted">Current supplier balances. They are not restated to the balance-sheet date and are not part of the statement totals.</p>
          {data.creditors.map((d) => (
            <PartyRow key={d.id} id={d.id} code={d.code} name={d.name} value={d.balance} side="supplier" from={data.from} to={data.to} />
          ))}
        </Card>
      ) : null}
    </div>
  );
}

function StmtView({
  title, party, opening, closing, lines, from, to, currency = "AED", movement, openingLabel, rowOpening, pageNote, reportKey, subAccounts,
}: {
  subAccounts?: { mode: "summary" | "grouped"; type: string; rows: SubAccountRow[]; unassigned: SubAccountRow | null };
  reportKey?: "customer-statement" | "supplier-statement" | "account-statement";
  title: string;
  party: { code: string; name: string; phone?: string; trn?: string; address?: string; balance: number };
  opening: number;
  closing: number;
  lines: Array<{ date: string; no: string; kind: string; debit: number; credit: number; balance: number; id?: string; source?: string; sourceId?: string; voucherId?: string; detail?: string; partyId?: string; partySide?: string; partyName?: string }>;
  from: string;
  to: string;
  currency?: string;
  movement?: { debit: number; credit: number };
  openingLabel?: string;
  rowOpening?: number;
  pageNote?: string;
}) {
  return (
    <StatementPanel
      title={title}
      party={party}
      opening={opening}
      closing={closing}
      lines={lines}
      from={from}
      to={to}
      currency={currency}
      movement={movement}
      openingLabel={openingLabel}
      rowOpening={rowOpening}
      pageNote={pageNote}
      reportKey={reportKey}
      subAccounts={subAccounts}
    />
  );
}

function PartyRow({
  id, code, name, value, side, from, to,
}: {
  id: string;
  code: string;
  name: string;
  value: number;
  side: "customer" | "supplier";
  from: string;
  to: string;
}) {
  return (
    <div className="flex justify-between gap-3 py-0.5">
      <ReportDrill
        path={reportDrillPath({
          tab: side === "supplier" ? "supp" : "cust",
          customer: side === "customer" ? id : undefined,
          supplier: side === "supplier" ? id : undefined,
          from,
          to,
        })}
        windowKey={docWindowKey(side, id)}
        title={side === "supplier" ? "Open supplier statement" : "Open customer statement"}
        label={code ? `${code} · ${name}` : name}
      />
      <span className="tabular-nums">{statementAmount(value)}</span>
    </div>
  );
}

function periodMove(row: { type: string; debit: number; credit: number }) {
  return row.type === "ASSET" || row.type === "EXPENSE" ? row.debit - row.credit : row.credit - row.debit;
}

function TrialBalanceView({
  data, currency, company,
}: {
  data: NonNullable<Awaited<ReturnType<typeof financialReport>>>;
  currency: string;
  company: StatementCompanyInfo;
}) {
  const tb = buildTrialBalance(data.summary);
  return (
    <div className="overflow-x-auto rounded-md border border-border bg-surface p-4 sm:p-6">
      <style>{FIN_CSS}</style>
      <article className="sjmr-fin">
        <StatementHeading company={company} title={data.fiscal.mode === "financialYear" ? "Financial-Year Trial Balance" : "Ledger Trial Balance"} period={`${data.fiscal.view === "pre" ? "Pre-close · " : ""}As at ${formatDate(data.to)}`} currencyLabel={`Amounts in ${currency}`} />
        {data.fiscal.mode === "financialYear" && <p className="text-sm">Financial year {data.fiscal.year?.start} – {data.fiscal.year?.end}. Opening retains movements from year start to the day before From. Prior-year bridge below is report-only.</p>}
        <table>
          <thead>
            <tr>
              <th>Account code</th>
              <th>Particulars</th>
              {data.fiscal.mode === "financialYear" && <><th className="num">Opening (natural side)</th><th className="num">Period debit</th><th className="num">Period credit</th></>}<th className="num">Closing debit</th>
              <th className="num">Closing credit</th>
            </tr>
          </thead>
          <tbody>
            {(data.fiscal.mode === "financialYear" ? data.summary.map(r=>({...r,debit:tb.rows.find(x=>x.code===r.code)?.debit||0,credit:tb.rows.find(x=>x.code===r.code)?.credit||0})) : tb.rows).map((row) => (
              <tr key={row.code}>
                <td className="code">{row.code}</td>
                <td className="name">
                  <ReportDrill
                    path={reportDrillPath({ tab: "ledger", code: row.code, from: data.from, to: data.to }) + `&tbMode=${data.fiscal.mode}&closeView=${data.fiscal.view}`}
                    windowKey={docWindowKey("ledger", row.code)}
                    title="Open account ledger"
                    label={row.name}
                  />
                </td>
                {data.fiscal.mode === "financialYear" && <><td className="num">{statementAmount(data.summary.find(x=>x.code===row.code)?.opening||0)}</td><td className="num">{statementAmount(data.summary.find(x=>x.code===row.code)?.debit||0)}</td><td className="num">{statementAmount(data.summary.find(x=>x.code===row.code)?.credit||0)}</td></>}<td className="num">{row.debit ? statementAmount(row.debit) : ""}</td>
                <td className="num">{row.credit ? statementAmount(row.credit) : ""}</td>
              </tr>
            ))}
            {!tb.rows.length && <tr><td className="py-6 text-center text-muted" colSpan={4}>No account has a balance on this date.</td></tr>}
          </tbody>
          {tb.rows.length ? (
            <tfoot>
              <tr className="total">
                <td className="code" />
                <td className="name">Total</td>{data.fiscal.mode === "financialYear" && <td colSpan={3}/>}
                <td className="num">{statementAmount(tb.debit)}</td>
                <td className="num">{statementAmount(tb.credit)}</td>
              </tr>
            </tfoot>
          ) : null}
        </table>
        <p className={tb.balanced ? "text-sm text-muted" : "text-sm font-semibold text-danger"}>
          {tb.balanced ? "Total debit equals total credit · Balanced" : `Not balanced: debit minus credit = ${statementAmount(tb.difference)}. Do not close the period until this is explained.`}
        </p>
        {data.fiscal.bridge.length > 0 && <div className="mt-4 text-sm"><strong>Provisional prior-year profit/loss carry-forward — report only</strong><p>Adjustments to actual ledger openings; debit positive, credit negative. Net adjustment is zero.</p><table><tbody>{data.fiscal.bridge.map(r=><tr key={r.code}><td><ReportDrill path={reportDrillPath({tab:"ledger",code:r.code,from:data.fiscal.bridgeFrom,to:data.fiscal.bridgeTo})} windowKey={docWindowKey("ledger",r.code)} title="Prior-year source ledger" label={`${r.code} · ${r.name}`}/></td><td className="num">{statementAmount(r.adjustment)}</td></tr>)}</tbody></table></div>}
      </article>
    </div>
  );
}

function SummaryView({
  data, code, type, currency, company,
}: {
  data: NonNullable<Awaited<ReturnType<typeof financialReport>>>;
  code: string;
  type: string;
  currency: string;
  company: StatementCompanyInfo;
}) {
  const rows = data.summary.filter((row) => (!code || row.code === code) && (!type || row.type === type));
  const debit = rows.reduce((s, row) => s + row.debit, 0);
  const credit = rows.reduce((s, row) => s + row.credit, 0);
  return (
    <div className="overflow-x-auto rounded-md border border-border bg-surface p-4 sm:p-6">
      <style>{FIN_CSS}</style>
      <article className="sjmr-fin">
        <StatementHeading company={company} title="General account summary" period={`${formatDate(data.from)} – ${formatDate(data.to)}`} currencyLabel={`Amounts in ${currency}`} />
        <table>
          <thead>
            <tr>
              <th>Account code</th>
              <th>Particulars</th>
              <th className="num">Opening</th>
              <th className="num">Debit</th>
              <th className="num">Credit</th>
              <th className="num">Closing</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.code}>
                <td className="code">{row.code}</td>
                <td className="name">
                  <ReportDrill
                    path={reportDrillPath({ tab: "ledger", code: row.code, from: data.from, to: data.to })}
                    windowKey={docWindowKey("ledger", row.code)}
                    title="Open account ledger"
                    label={row.name}
                  />
                </td>
                <td className="num">{statementAmount(row.opening)}</td>
                <td className="num">{row.debit ? statementAmount(row.debit) : ""}</td>
                <td className="num">{row.credit ? statementAmount(row.credit) : ""}</td>
                <td className="num">{statementAmount(row.closing)}</td>
              </tr>
            ))}
            {!rows.length && <tr><td className="py-6 text-center text-muted" colSpan={6}>No account movement in this period.</td></tr>}
          </tbody>
          {rows.length ? (
            <tfoot>
              <tr className="total">
                <td className="code" />
                <td className="name">Period totals</td>
                <td />
                <td className="num">{statementAmount(debit)}</td>
                <td className="num">{statementAmount(credit)}</td>
                <td />
              </tr>
            </tfoot>
          ) : null}
        </table>
      </article>
    </div>
  );
}

function IncomeView({
  data, currency, company,
}: {
  data: NonNullable<Awaited<ReturnType<typeof financialReport>>>;
  currency: string;
  company: StatementCompanyInfo;
}) {
  const income = data.operatingSummary.filter((row) => row.type === "REVENUE");
  const expenses = data.operatingSummary.filter((row) => row.type === "EXPENSE");
  const incomeTotal = income.reduce((s, row) => s + periodMove(row), 0);
  const expenseTotal = expenses.reduce((s, row) => s + periodMove(row), 0);
  const net = incomeTotal - expenseTotal;
  const section = (title: string, rows: typeof income) => (
    <>
      <tr className="section"><td className="name" colSpan={3}>{title}</td></tr>
      {rows.map((row) => (
        <tr key={row.code}>
          <td className="code">{row.code}</td>
          <td className="name">
            <ReportDrill
              path={reportDrillPath({ tab: "ledger", code: row.code, from: data.from, to: data.to })}
              windowKey={docWindowKey("ledger", row.code)}
              title="Open account ledger"
              label={row.review ? `${row.name} — review` : row.name}
            />
          </td>
          <td className="num">{statementAmount(periodMove(row))}</td>
        </tr>
      ))}
      {!rows.length && <tr><td className="name" colSpan={3}>None in this period.</td></tr>}
    </>
  );
  return (
    <div className="overflow-x-auto rounded-md border border-border bg-surface p-4 sm:p-6">
      <style>{FIN_CSS}</style>
      <article className="sjmr-fin">
        <StatementHeading company={company} title="Income & expense" period={`${formatDate(data.from)} – ${formatDate(data.to)}`} currencyLabel={`Amounts in ${currency}`} />
        <table>
          <thead>
            <tr><th>Account code</th><th>Particulars</th><th className="num">Amount ({currency})</th></tr>
          </thead>
          <tbody>
            {section("Income", income)}
            <tr className="subtotal"><td className="code" /><td className="name">Income total</td><td className="num">{statementAmount(incomeTotal)}</td></tr>
            {section("Expenses", expenses)}
            <tr className="subtotal"><td className="code" /><td className="name">Expense total</td><td className="num">{statementAmount(expenseTotal)}</td></tr>
          </tbody>
          <tfoot>
            <tr className={`result${net < 0 ? " loss" : ""}`}>
              <td className="code" />
              <td className="name">{net >= 0 ? "Net income" : "Net loss"}</td>
              <td className="num">{statementAmount(net)}</td>
            </tr>
          </tfoot>
        </table>
      </article>
    </div>
  );
}

function PayrollView({
  data, view,
}: {
  data: NonNullable<Awaited<ReturnType<typeof payrollReports>>>;
  view: PayView;
}) {
  const totals = data.summary.reduce(
    (s, row) => ({
      basic: s.basic + row.basic,
      allowances: s.allowances + row.allowances,
      deductions: s.deductions + row.deductions,
      net: s.net + row.net,
      gross: s.gross + row.gross,
    }),
    { basic: 0, allowances: 0, deductions: 0, net: 0, gross: 0 },
  );
  return (
    <Card className="overflow-x-auto">
      <h2 className="mb-3 font-semibold">
        {view === "salary" ? "Employee salary" : view === "payments" ? "Salary payments" : view === "deductions" ? "Payroll deductions" : view === "accounts" ? "Payroll account summary" : "Payroll summary"}
        {" · "}{formatDate(data.from)} – {formatDate(data.to)}
      </h2>
      {view === "summary" && (
        <ResizableListTable listId="payroll-employees-report" className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-muted">
            <tr><th className="py-2">Employee</th><th className="text-right">Basic</th><th className="text-right">Allowances</th><th className="text-right">Deductions</th><th className="text-right">Gross</th><th className="text-right">Net</th></tr>
          </thead>
          <tbody>
            {data.summary.map((row, i) => (
              <tr key={`${row.code}-${i}`} className="border-t border-border">
                <td className="py-1.5">{row.code} · {row.employee}</td>
                <MoneyCell n={row.basic} /><MoneyCell n={row.allowances} /><MoneyCell n={row.deductions} /><MoneyCell n={row.gross} /><MoneyCell n={row.net} />
              </tr>
            ))}
            {!data.summary.length && <tr><td className="py-6 text-center text-muted" colSpan={6}>No posted payroll in this period.</td></tr>}
          </tbody>
          {data.summary.length ? (
            <tfoot>
              <tr className="border-t-2 border-fg font-semibold">
                <td className="py-2">Total</td>
                <MoneyCell n={totals.basic} role="total" /><MoneyCell n={totals.allowances} role="total" /><MoneyCell n={totals.deductions} role="total" /><MoneyCell n={totals.gross} role="total" /><MoneyCell n={totals.net} role="total" />
              </tr>
            </tfoot>
          ) : null}
        </ResizableListTable>
      )}
      {view === "salary" && (
        <ResizableListTable listId="payroll-adjustment-report" className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-muted">
            <tr><th className="py-2">Employee</th><th>Payroll</th><th>Period</th><th className="text-right">Basic</th><th className="text-right">Allowances</th><th className="text-right">Deductions</th><th className="text-right">Net</th></tr>
          </thead>
          <tbody>
            {data.salary.map((row) => (
              <tr key={`${row.runId}-${row.employee}`} className="border-t border-border">
                <td className="py-1.5">{row.employee}</td>
                <td><DocRefLink kind="PayrollRun" id={row.runId} no={row.runNo} /></td>
                <td>{formatDate(row.from)} – {formatDate(row.to)}</td>
                <MoneyCell n={row.basic} /><MoneyCell n={row.allowances} /><MoneyCell n={row.deductions} /><MoneyCell n={row.net} />
              </tr>
            ))}
            {!data.salary.length && <tr><td className="py-6 text-center text-muted" colSpan={7}>No posted salary lines in this period.</td></tr>}
          </tbody>
        </ResizableListTable>
      )}
      {view === "payments" && (
        <ResizableListTable listId="payroll-payment-report" className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-muted">
            <tr><th className="py-2">Date</th><th>Payment</th><th>Employee</th><th className="text-right">Gross</th><th className="text-right">Deductions</th><th className="text-right">Net paid</th><th>Account</th><th>Method</th></tr>
          </thead>
          <tbody>
            {data.payments.map((row) => (
              <tr key={row.id} className="border-t border-border">
                <td className="py-1.5">{formatDate(row.date)}</td>
                <td><DocRefLink kind="EmployeePayment" id={row.id} no={row.paymentNo} /></td>
                <td>{row.employee}{row.runNo ? ` · ${row.runNo}` : ""}</td>
                <MoneyCell n={row.gross} /><MoneyCell n={row.deductions} /><MoneyCell n={row.net} />
                <td>{row.account}</td>
                <td>{row.method}</td>
              </tr>
            ))}
            {!data.payments.length && <tr><td className="py-6 text-center text-muted" colSpan={8}>No salary payments in this period.</td></tr>}
          </tbody>
        </ResizableListTable>
      )}
      {view === "deductions" && (
        <ResizableListTable listId="payroll-advance-report" className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-muted">
            <tr><th className="py-2">Employee</th><th>Payroll</th><th>Description</th><th className="text-right">Amount</th></tr>
          </thead>
          <tbody>
            {data.deductions.map((row, i) => (
              <tr key={`${row.runNo}-${row.employee}-${i}`} className="border-t border-border">
                <td className="py-1.5">{row.employee}</td>
                <td>{row.runNo}</td>
                <td>{row.description}</td>
                <MoneyCell n={row.amount} />
              </tr>
            ))}
            {!data.deductions.length && <tr><td className="py-6 text-center text-muted" colSpan={4}>No deductions in this period.</td></tr>}
          </tbody>
        </ResizableListTable>
      )}
      {view === "accounts" && (
        <ResizableListTable listId="payroll-movement-report" className="w-full text-sm">
          <thead className="text-left text-xs uppercase text-muted">
            <tr><th className="py-2">Account</th><th className="text-right">Debit</th><th className="text-right">Credit</th></tr>
          </thead>
          <tbody>
            {data.accounts.map((row) => (
              <tr key={row.code} className="border-t border-border">
                <td className="py-1.5">
                  <ReportDrill
                    path={reportDrillPath({ tab: "ledger", code: row.code, from: data.from, to: data.to })}
                    windowKey={docWindowKey("ledger", row.code)}
                    title="Open account ledger"
                    label={`${row.code} ${row.name}`}
                  />
                </td>
                <MoneyCell n={row.debit} empty />
                <MoneyCell n={row.credit} empty />
              </tr>
            ))}
            {!data.accounts.length && <tr><td className="py-6 text-center text-muted" colSpan={3}>No payroll accounts in this period.</td></tr>}
          </tbody>
        </ResizableListTable>
      )}
    </Card>
  );
}

function buildPack(
  tab: Tab,
  d: {
    sales: Awaited<ReturnType<typeof salesReport>> | null;
    purchases: Awaited<ReturnType<typeof purchaseReport>> | null;
    vat: Awaited<ReturnType<typeof vatReport>> | null;
    vat201: Awaited<ReturnType<typeof vat201Report>> | null;
    gstData: GstReportsResult | null;
    fin: Awaited<ReturnType<typeof financialReport>> | null;
    custStmt: Awaited<ReturnType<typeof statementReport>> | null;
    suppStmt: Awaited<ReturnType<typeof supplierStatement>> | null;
    ledger: Awaited<ReturnType<typeof accountLedger>> | null;
    pay: Awaited<ReturnType<typeof payrollReports>> | null;
    payView: PayView;
    summaryCode: string;
    summaryType: string;
    jobData: JobReportPayload | null;
    company: StatementCompanyInfo;
    currency: string;
    statementMode: DetailMode;
    stockWorkings?: boolean;
    genTax?: GeneralTaxReport | null;
    subMode?: SubAccountMode;
  },
): { title: string; file: string; sheets: ExcelSheet[]; html: string; fullHtml?: string; article?: string } | null {
  const periodOf = (result: { from: string; to: string }) => `${formatDate(result.from)} – ${formatDate(result.to)}`;
  if (tab.startsWith("job-")) return d.jobData && d.jobData.report === tab ? jobPack(d.jobData, d.company) : null;
  if (tab === "home" || tab.startsWith("stk")) return null;
  if (isGstReportTab(tab)) return d.gstData ? gstPack(tab, d.gstData, periodOf(d.gstData), d.currency, d.company) : null;
  if (tab === "gen-tax") return d.genTax ? generalTaxPack(d.genTax, d.company, d.currency) : null;
  if (tab === "sales" && d.sales) {
    const s = d.sales;
    const pack = tablePack({
      reportKey: "sales-register",
      title: "Sales report by invoice",
      from: s.from,
      to: s.to,
      company: d.company,
      currency: d.currency,
      labels: { taxId: taxIdWord(), vat: vatWord(true) },
      rows: s.invoices.map((i) => ({ date: i.date, no: i.no, code: i.code, party: i.customer, taxId: i.trn, taxable: i.subtotal, vat: i.vat, total: i.total, paid: i.paid, balance: i.balance })),
      totals: { date: "Total", taxable: s.totals.taxable, vat: s.totals.vat, total: s.totals.sales, paid: s.totals.paid, balance: s.totals.outstanding },
      tiles: [
        { label: "Invoices", value: String(s.totals.count) },
        { label: "Taxable", value: s.totals.taxable, money: true },
        { label: vatWord(true), value: s.totals.vat, money: true },
        { label: "Sales", value: s.totals.sales, money: true },
      ],
      excel: { name: "Sales invoices", file: `sales-invoices-${s.from}-${s.to}.xls`, subtitle: periodOf(s) },
    });
    return { ...pack, title: `Sales report by invoice · ${periodOf(s)}` };
  }
  if (tab === "purchases" && d.purchases) {
    const s = d.purchases;
    const title = `Purchase report by invoice · ${purchaseBillTypeLabel(s.billType)}`;
    const pack = tablePack({
      reportKey: "purchase-register",
      title,
      from: s.from,
      to: s.to,
      company: d.company,
      currency: d.currency,
      labels: { taxId: taxIdWord(), vat: vatWord(false) },
      rows: s.bills.map((i) => ({ date: i.date, no: i.no, code: i.code, party: i.supplier, taxId: i.trn, taxable: i.subtotal, vat: i.vat, total: i.total, paid: i.paid, balance: i.balance })),
      totals: { date: "Total", taxable: s.totals.taxable, vat: s.totals.vat, total: s.totals.purchases, paid: s.totals.paid, balance: s.totals.outstanding },
      tiles: [
        { label: "Bills", value: String(s.totals.count) },
        { label: "Taxable", value: s.totals.taxable, money: true },
        { label: `Input ${vatWord(false)}`, value: s.totals.vat, money: true },
        { label: "Purchases", value: s.totals.purchases, money: true },
      ],
      excel: { name: "Purchase invoices", file: `purchase-invoices${s.billType && s.billType !== "all" ? `-${s.billType}` : ""}-${s.from}-${s.to}.xls`, subtitle: periodOf(s) },
    });
    return { ...pack, title: `${title} · ${periodOf(s)}` };
  }
  if (tab === "vat" && d.vat) {
    const v = d.vat;
    const b = v.boxes;
    const design = activeReportDesign();
    const labels = { taxId: taxIdWord(), vat: vatWord(false) };
    const docRows = (list: typeof v.sales) => list.map((r) => ({ date: r.date, no: r.no, party: r.party, taxId: r.trn, ref: r.ref || "", taxable: r.taxable, vat: r.vat, total: r.total }));
    const docTotals = (list: typeof v.sales) => ({
      date: "Total",
      taxable: money(list.reduce((n, r) => n + r.taxable, 0)),
      vat: money(list.reduce((n, r) => n + r.vat, 0)),
      total: money(list.reduce((n, r) => n + r.total, 0)),
    });
    const groups: Array<{ title: string; party: string; list: typeof v.sales }> = [
      { title: "Output VAT — tax invoices", party: "Customer", list: v.sales },
      { title: "Credit notes", party: "Customer", list: v.creditNotes },
      { title: "Input VAT — purchase invoices", party: "Supplier", list: v.purchases },
      ...((v.debitNotes || []).length ? [{ title: "Debit notes", party: "Supplier", list: v.debitNotes || [] }] : []),
    ];
    const boxRows = [
      { box: "1", label: "Standard rated supplies (5%)", amount: b.box1Amount, vat: b.box1Vat },
      { box: "3", label: "Supplies subject to reverse charge", amount: b.box3Amount, vat: b.box3Vat },
      { box: "4", label: "Zero-rated supplies", amount: b.box4Amount, vat: b.box4Vat },
      { box: "5", label: "Exempt supplies", amount: b.box5Amount, vat: b.box5Vat },
      { box: "7", label: "Credit notes (adjustments)", amount: b.box7Amount, vat: b.box7Vat },
      { box: "9", label: "Total output tax due", amount: "", vat: b.box9Output, rowKind: "subtotal" },
      { box: "10", label: "Standard rated expenses", amount: b.box10Amount, vat: b.box10Vat },
      { box: "11", label: "Reverse charge recoverable", amount: b.box11Amount, vat: b.box11Vat },
      { box: "12", label: "Total recoverable input tax", amount: "", vat: b.box12Input, rowKind: "subtotal" },
    ];
    const pack = tablePack({
      reportKey: "vat-boxes",
      title: "VAT 201 detailed",
      from: v.from,
      to: v.to,
      company: d.company,
      currency: d.currency,
      labels: { vat: vatWord(false) },
      rows: boxRows,
      totals: { label: "Net VAT payable to FTA", vat: b.netPayable },
      sections: groups.map((g) => tableSection("vat-documents", g.title, docRows(g.list), docTotals(g.list), { design, labels: { ...labels, party: `${g.party}` } })),
      excel: { name: "VAT 201", title: "UAE VAT 201 detailed", file: `vat-201-${v.from}-${v.to}.xls`, subtitle: periodOf(v) },
    });
    const docColumns = tableColumns("vat-documents", design, labels);
    const docSheet = (name: string, list: typeof v.sales) => tableSheet(docColumns, docRows(list), docTotals(list), { name, company: d.company.company_name, title: name, subtitle: periodOf(v) });
    return {
      ...pack,
      title: `VAT 201 detailed · ${periodOf(v)}`,
      sheets: [
        ...pack.sheets,
        docSheet("Sales", v.sales),
        docSheet("Credit notes", v.creditNotes),
        docSheet("Purchases", v.purchases),
        docSheet("Debit notes", v.debitNotes || []),
      ],
    };
  }
  if (tab === "vat201" && d.vat201) return vat201Pack(d.vat201, periodOf(d.vat201), d.company);
  if (tab === "pl" && d.fin) {
    const model = buildProfitAndLoss(d.fin, { mode: d.statementMode, currency: d.currency, company: d.company, stockWorkings: d.stockWorkings });
    return {
      title: `${model.title} · ${model.periodLabel}`,
      file: model.file,
      sheets: [{ name: "P&L", title: model.title, subtitle: `${model.periodLabel} · ${model.currencyLabel} · ${d.statementMode === "summary" ? "Summary" : "Detailed"}`, headers: ["Account code", "Particulars", "Amount"], rows: model.excel }],
      html: model.article,
      article: model.article,
      fullHtml: model.html,
    };
  }
  if (tab === "bs" && d.fin) {
    const model = buildBalanceSheet(d.fin, { mode: d.statementMode, currency: d.currency, company: d.company });
    const schedules = [
      { title: "Accounts receivable by customer", note: "Current customer balances. They are not restated to the balance-sheet date and are not part of the statement totals.", rows: d.fin.debtors || [] },
      { title: "Accounts payable by supplier", note: "Current supplier balances. They are not restated to the balance-sheet date and are not part of the statement totals.", rows: d.fin.creditors || [] },
    ].filter(section => section.rows.length);
    const extra = schedules.map(section => `<h2>${escapeHtml(section.title)}</h2><p>${escapeHtml(section.note)}</p>${tableHtml(["Code", "Name", "Current balance"], section.rows.map(row => [row.code, row.name, row.balance]))}`).join("");
    return {
      title: `${model.title} · ${model.periodLabel}`,
      file: model.file,
      sheets: [
        { name: "Balance sheet", title: model.title, subtitle: `${model.periodLabel} · ${model.currencyLabel} · ${d.statementMode === "summary" ? "Summary" : "Detailed"}`, headers: ["Account code", "Particulars", "Amount"], rows: model.excel },
        ...schedules.map((section, index) => ({ name: index === 0 && section.title.includes("receivable") ? "Current customer balances" : "Current supplier balances", title: section.title, subtitle: section.note, headers: ["Code", "Name", "Current balance"], rows: section.rows.map(row => [row.code, row.name, row.balance]) })),
      ],
      html: model.article + extra,
      article: model.article + extra,
      fullHtml: model.html.replace("</article>", `${extra}</article>`),
    };
  }
  if (tab === "cust" && d.custStmt) {
    return stmtPack("Customer statement", d.custStmt.customer, d.custStmt.opening, d.custStmt.closing, d.custStmt.lines, d.custStmt.from, d.custStmt.to, d.company, d.currency, "customer-statement");
  }
  if (tab === "supp" && d.suppStmt) {
    return stmtPack("Supplier statement", d.suppStmt.supplier, d.suppStmt.opening, d.suppStmt.closing, d.suppStmt.lines, d.suppStmt.from, d.suppStmt.to, d.company, d.currency, "supplier-statement");
  }
  if (tab === "ledger" && d.ledger) {
    const l = d.ledger;
    return stmtPack(
      `Account statement · ${l.accountingBasis} · Opening bridge ${l.provisionalAdjustment}`,
      { code: l.account.code, name: l.account.name },
      l.opening,
      l.closing,
      l.lines.map((x) => ({ date: x.date, no: x.no, kind: x.source || x.narration, debit: x.debit, credit: x.credit, balance: x.balance, partyId: x.partyId })),
      l.from,
      l.to,
      d.company,
      d.currency,
      "account-statement",
      "Account statement from the general ledger.",
      d.subMode && d.subMode !== "off" && "subAccounts" in l && l.subAccounts ? { mode: d.subMode, type: l.account.type, rows: l.subAccounts.rows, unassigned: l.subAccounts.unassigned } : undefined,
    );
  }
  if (tab === "tb" && d.fin) {
    const f=d.fin;const tb=buildTrialBalance(f.summary);const fiscal=f.fiscal.mode==="financialYear";
    const title=fiscal?"Financial-Year Trial Balance":"Ledger Trial Balance";
    const headers=fiscal?["Code","Account","Opening (natural side)","Period debit","Period credit","Closing debit","Closing credit"]:["Code","Account","Debit","Credit"];
    const body=fiscal?f.summary.map(r=>{const b=tb.rows.find(x=>x.code===r.code);return [r.code,r.name,r.opening,r.debit,r.credit,b?.debit||0,b?.credit||0];}):tb.rows.map(r=>[r.code,r.name,r.debit||"",r.credit||""]);
    body.push(fiscal?["","Total","","","",tb.debit,tb.credit]:["","Total",tb.debit,tb.credit]);
    const basis=`${f.fiscal.view==="pre"?"Pre-close":"Post-close / actual"} · As at ${formatDate(f.to)}${fiscal?` · From ${formatDate(f.from)} · FY ${f.fiscal.year?.start}`:""}`;
    const bridge=f.fiscal.bridge;
    const bridgeRows=bridge.map(r=>[r.code,r.name,r.adjustment]);
    const doc=linedReportHtml({title,period:basis,currency:d.currency,company:d.company,headers,numeric:headers.map((_,i)=>i>1),rows:body});
    const extra=bridge.length?`<h2>Provisional prior-year profit/loss carry-forward — report only</h2><p>Adjustments to actual ledger openings; debit positive, credit negative. Net adjustment is zero.</p>${tableHtml(["Code","Account","Adjustment"],bridgeRows)}`:"";
    return {title:`${title} · ${basis}`,file:`trial-balance-${f.to}.xls`,sheets:[{name:"Trial Balance",title,subtitle:basis,headers,rows:body},...(bridge.length?[{name:"Provisional bridge",headers:["Code","Account","Debit adjustment (+) / credit (-)"],rows:bridgeRows}]:[])],html:doc.article+extra,article:doc.article+extra,fullHtml:doc.html.replace('</article>',extra+'</article>')};
  }
  if (tab === "summary" && d.fin) {
    const rows = d.fin.summary.filter((row) => (!d.summaryCode || row.code === d.summaryCode) && (!d.summaryType || row.type === d.summaryType));
    const sum = (key: "opening" | "debit" | "credit" | "closing") => money(rows.reduce((n, row) => n + row[key], 0));
    const pack = tablePack({
      reportKey: "account-summary",
      title: "General account summary",
      from: d.fin.from,
      to: d.fin.to,
      company: d.company,
      currency: d.currency,
      rows: rows.map((row) => ({ code: row.code, name: row.name, opening: row.opening, debit: row.debit, credit: row.credit, closing: row.closing })),
      totals: rows.length ? { name: "Total", opening: sum("opening"), debit: sum("debit"), credit: sum("credit"), closing: sum("closing") } : null,
      chips: [d.summaryType ? `Type: ${d.summaryType}` : "", d.summaryCode ? `Account: ${d.summaryCode}` : ""].filter(Boolean),
      excel: { name: "Account summary", file: `account-summary-${d.fin.from}-${d.fin.to}.xls`, subtitle: periodOf(d.fin) },
    });
    return { ...pack, title: `General account summary · ${periodOf(d.fin)}` };
  }
  if (tab === "ie" && d.fin) {
    const income = d.fin.operatingSummary.filter((row) => row.type === "REVENUE");
    const expenses = d.fin.operatingSummary.filter((row) => row.type === "EXPENSE");
    const incomeTotal = income.reduce((s, row) => s + periodMove(row), 0);
    const expenseTotal = expenses.reduce((s, row) => s + periodMove(row), 0);
    const net = incomeTotal - expenseTotal;
    const pack = tablePack({
      reportKey: "income-expense",
      title: "Income & expense",
      from: d.fin.from,
      to: d.fin.to,
      company: d.company,
      currency: d.currency,
      rows: [
        { code: "Income", rowKind: "section" },
        ...income.map((row) => ({ code: row.code, name: row.name, amount: periodMove(row) })),
        { name: "Income total", amount: incomeTotal, rowKind: "subtotal", moneyRole: "total" },
        { code: "Expenses", rowKind: "section" },
        ...expenses.map((row) => ({ code: row.code, name: row.name, amount: periodMove(row) })),
        { name: "Expense total", amount: expenseTotal, rowKind: "subtotal", moneyRole: "total" },
      ],
      totals: { name: net >= 0 ? "Net income" : "Net loss", amount: net },
      tiles: [
        { label: "Income", value: incomeTotal, money: true },
        { label: "Expenses", value: expenseTotal, money: true },
        { label: net >= 0 ? "Net income" : "Net loss", value: net, money: true, tone: net >= 0 ? "pos" : "neg" },
      ],
      excel: { name: "Income expense", title: "Income & expense", file: `income-expense-${d.fin.from}-${d.fin.to}.xls`, subtitle: periodOf(d.fin) },
    });
    return { ...pack, title: `Income & expense · ${periodOf(d.fin)}` };
  }
  if (tab === "payroll" && d.pay) {
    const p = d.pay;
    // Fix 745: the five payroll views come from the common report platform; columns are set in Settings > Report design
    const view = d.payView === "salary" || d.payView === "payments" || d.payView === "deductions" || d.payView === "accounts" ? d.payView : "summary";
    const info = {
      summary: { title: "Payroll summary", rows: p.summary as TableRow[], tiles: [{ label: "Employees", value: String(p.summary.length) }, { label: "Net pay", value: p.summary.reduce((sum, row) => sum + Number(row.net || 0), 0), money: true }] },
      salary: { title: "Employee salary", rows: p.salary as TableRow[], tiles: [{ label: "Lines", value: String(p.salary.length) }] },
      payments: { title: "Salary payments", rows: p.payments as TableRow[], tiles: [{ label: "Payments", value: String(p.payments.length) }, { label: "Net paid", value: p.payments.reduce((sum, row) => sum + Number(row.net || 0), 0), money: true }] },
      deductions: { title: "Payroll deductions", rows: p.deductions as TableRow[], tiles: [{ label: "Lines", value: String(p.deductions.length) }, { label: "Total", value: p.deductions.reduce((sum, row) => sum + Number(row.amount || 0), 0), money: true }] },
      accounts: { title: "Payroll accounts", rows: p.accounts as TableRow[], tiles: [{ label: "Accounts", value: String(p.accounts.length) }] },
    }[view];
    return tablePack({
      reportKey: `payroll-${view}`,
      title: info.title,
      from: p.from,
      to: p.to,
      period: periodOf(p),
      company: d.company,
      currency: d.currency,
      rows: info.rows,
      tiles: info.tiles,
      excel: { name: info.title, title: info.title, subtitle: periodOf(p), file: `${info.title.toLowerCase().replace(/ /g, "-")}-${p.from}-${p.to}.xls` },
    });
  }
  return null;
}

type ExcelCellRow = Array<string | number>;

function stmtPack(
  title: string,
  party: { code: string; name: string; trn?: string; phone?: string; address?: string },
  opening: number,
  closing: number,
  lines: Array<{ date: string; no: string; kind: string; debit: number; credit: number; balance: number; detail?: string; partyId?: string }>,
  from: string,
  to: string,
  company: StatementCompany,
  currency: string,
  reportKey: "customer-statement" | "supplier-statement" | "account-statement" = "customer-statement",
  basis?: string,
  sub?: { mode: "summary" | "grouped"; type: string; rows: SubAccountRow[]; unassigned: SubAccountRow | null },
) {
  const period = `${formatDate(from)} – ${formatDate(to)}`;
  // Columns: this PC's own choice on the statement screen (Fix 141) wins; else the report's columns in Settings > Report design.
  // The same columns are used by the screen, print, PDF and Excel.
  const stored = storedStatementChoice(typeof window === "undefined" ? null : window.localStorage);
  const resolved = statementColumnsFor(reportKey, stored);
  const labelId = resolved.find((c) => !c.numeric)?.id;
  type L = { date: string; no: string; kind: string; debit: number; credit: number; balance: number; detail?: string; partyId?: string };
  const cell = (id: string, l: L): string | number => (id === "date" ? l.date : id === "type" ? l.kind : id === "narration" ? l.detail || "" : id === "no" ? l.no : id === "debit" ? l.debit || "" : id === "credit" ? l.credit || "" : l.balance);
  const excelRow = (extra: { date: string; label: string; balance: number }): ExcelCellRow =>
    resolved.map((c) => (c.id === "balance" ? extra.balance : c.id === "date" ? extra.date : c.id === labelId ? extra.label : "")); // zero amounts stay blank (Fix 145)
  const rows: ExcelCellRow[] = [excelRow({ date: from, label: "Opening", balance: opening })];
  const boldRows: number[] = [0];
  if (sub?.mode === "grouped") {
    for (const group of groupLedgerLines(sub.type, lines, { rows: sub.rows, unassigned: sub.unassigned })) {
      rows.push(excelRow({ date: "", label: group.row.name, balance: group.row.opening }));
      boldRows.push(rows.length - 1);
      for (const l of group.lines) rows.push(resolved.map((c) => cell(c.id, l)));
      rows.push(resolved.map((c) => (c.id === "balance" ? group.row.closing : c.id === "debit" ? group.row.debit || "" : c.id === "credit" ? group.row.credit || "" : c.id === labelId ? `Total — ${group.row.name}` : "")));
      boldRows.push(rows.length - 1);
    }
  } else {
    for (const l of lines) rows.push(resolved.map((c) => cell(c.id, l)));
  }
  rows.push(excelRow({ date: to, label: "Closing", balance: closing }));
  boldRows.push(rows.length - 1);
  const summarySheet = sub?.mode === "summary"
    ? (() => {
        const all = sub.unassigned ? [...sub.rows, sub.unassigned] : sub.rows;
        const total = subAccountTotals(sub.rows, sub.unassigned);
        return {
          name: "Sub-accounts",
          company: company.company_name,
          title: `${title} — ${party.code} ${party.name} — sub-accounts`,
          subtitle: period,
          headers: ["Name", "Opening", "Debit", "Credit", "Closing"],
          rows: [...all.map((r) => [r.name, r.opening, r.debit || "", r.credit || "", r.closing] as ExcelCellRow), ["Total", total.opening, total.debit, total.credit, total.closing] as ExcelCellRow],
          columns: [{ fmt: "text" as const }, { fmt: "money" as const }, { fmt: "money" as const }, { fmt: "money" as const }, { fmt: "money" as const }],
          totalRows: [all.length],
        };
      })()
    : null;
  const doc = statementDocument({
    title,
    company: { ...company, currency },
    party,
    from,
    to,
    currency,
    opening,
    closing,
    lines,
    columns: stored,
    reportKey,
    basis,
    subAccounts: sub,
  });
  const fullHtml = reportDocumentHtml(doc);
  const article = reportArticleHtml(doc);
  return {
    title,
    file: `${title.toLowerCase().replace(/\s+/g, "-")}-${party.code}.xlsx`,
    sheets: [{
      name: "Statement",
      company: company.company_name,
      title: `${title} — ${party.code} ${party.name}`,
      subtitle: `${period}${party.trn ? ` · ${taxIdWord()} ${party.trn}` : ""}`,
      headers: resolved.map((c) => c.label),
      rows,
      columns: resolved.map((c) => ({ fmt: c.fmt === "date" ? ("date" as const) : c.numeric ? ("money" as const) : ("text" as const), align: c.align, width: c.width ? Math.max(8, Math.round(c.width * 0.9)) : undefined })),
      totalRows: boldRows,
    }, ...(summarySheet ? [summarySheet] : [])],
    html: "",
    fullHtml,
    article,
  };
}

function jobPack(data: JobReportPayload, company: StatementCompany = {}) {
  // Fix 745: the main table follows Settings > Report design (job-<report>); the extra tables keep the columns the report gives
  const known = REPORT_SETS[data.report];
  const pack = tablePack({
    reportKey: known ? data.report : "job-summary",
    title: data.title,
    basis: [data.basis, data.filters].filter(Boolean).join(" · "),
    from: data.from,
    to: data.to,
    company,
    currency: data.currency,
    landscape: data.landscape,
    rows: data.rows,
    totals: data.totals,
    notes: data.notes,
    sections: data.sections,
    onlyColumns: data.columns.map((column) => column.key),
    excel: { name: data.title.slice(0, 31) || "Job report", title: data.title, subtitle: data.basis, file: data.report },
  });
  const sheets: ExcelSheet[] = [...pack.sheets];
  for (const section of data.sections || []) {
    sheets.push({
      name: section.title.slice(0, 31) || "Section",
      title: section.title,
      subtitle: section.note,
      headers: section.columns.map((column) => column.label),
      rows: [
        ...section.rows.map((row) => section.columns.map((column) => cellValue(row[column.key]))),
        ...(section.totals ? [section.columns.map(column => cellValue(section.totals?.[column.key]))] : []),
      ],
    });
  }
  if (data.filters || data.notes.length) sheets.push({
    name: "Report notes",
    title: "Report notes",
    headers: ["Note"],
    rows: [[data.basis], ...(data.filters ? [[data.filters]] : []), ...data.notes.map(note => [note])],
  });
  return { ...pack, file: `${data.report}.xlsx`, sheets };
}

function cellValue(value: string | number | null | undefined): string | number {
  if (typeof value === "number") return value;
  return value == null ? "" : String(value);
}

function JobReportTable({ data }: { data: JobReportPayload }) {
  return (
    <section className="space-y-3 rounded-xl border border-border bg-surface">
      <div className="border-b border-border px-4 py-3">
        <h2 className="text-[15px] font-semibold">{data.title}</h2>
        <p className="mt-1 text-[13px] leading-5 text-muted">{data.basis}</p>
        <p className="mt-1 text-[13px] text-muted">{data.filters} · {data.currency}</p>
      </div>
      {data.notes.map((note) => <p key={note} className="px-4 text-[13px] text-muted">{note}</p>)}
      <ReportGrid columns={data.columns} rows={data.rows} totals={data.totals} currency={data.currency} />
      {data.sections.map((section) => (
        <div key={section.title} className="px-4 pb-4">
          <h3 className="mb-1 text-sm font-semibold">{section.title}</h3>
          {section.note ? <p className="mb-2 text-[13px] text-muted">{section.note}</p> : null}
          <ReportGrid columns={section.columns} rows={section.rows} totals={section.totals} currency={data.currency} />
        </div>
      ))}
    </section>
  );
}

function ReportGrid({
  columns, rows, totals, currency,
}: {
  columns: JobReportPayload["columns"];
  rows: JobReportPayload["rows"];
  totals?: JobReportPayload["totals"];
  currency: string;
}) {
  return (
    <div className="max-h-[70vh] overflow-auto">
      <ResizableListTable listId="job-report" className="w-full min-w-[720px] text-[13px] leading-5">
        <thead className="sticky top-0 bg-[#f4f6f8] text-left text-muted">
          <tr>
            {columns.map((column) => (
              <th key={column.key} className={`px-3 py-2 font-medium ${column.numeric ? "text-right" : ""}`}>{column.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          <LongRows rows={rows} colSpan={columns.length}>{(row, index) => (
            <tr key={index} className="border-t border-border">
              {columns.map((column) => (
                <td key={column.key} className={`px-3 py-2 ${column.numeric ? "text-right tabular-nums whitespace-nowrap" : ""}`}>
                  {column.key === "no" || column.key === "job" ? (
                    <ReportCell column={column.key} row={row} currency={currency} />
                  ) : column.numeric && typeof row[column.key] === "number" ? (
                    <Money value={Number(row[column.key])} currency={currency} role="detail" />
                  ) : (
                    String(row[column.key] ?? "")
                  )}
                </td>
              ))}
            </tr>
          )}</LongRows>
          {!rows.length ? (
            <tr><td className="px-3 py-6 text-muted" colSpan={columns.length}>No rows for this filter.</td></tr>
          ) : null}
        </tbody>
        {totals ? (
          <tfoot>
            <tr className="border-t border-[#8b97a3]">
              {columns.map((column) => (
                <td key={column.key} className={`px-3 py-3 font-semibold ${column.numeric ? "text-right tabular-nums" : ""}`}>
                  {column.numeric && typeof totals[column.key] === "number" ? <Money value={Number(totals[column.key])} currency={currency} role="total" /> : String(totals[column.key] ?? "")}
                </td>
              ))}
            </tr>
          </tfoot>
        ) : null}
      </ResizableListTable>
    </div>
  );
}

function ReportCell({ column, row, currency }: { column: string; row: JobReportPayload["rows"][number]; currency: string }) {
  const text = String(row[column] ?? "");
  if (column === "no" && row.invoiceId) {
    return <DocRefLink kind="Invoice" id={String(row.invoiceId)} no={text} />;
  }
  if (column === "no" && row.voucherId) {
    return <DocRefLink kind={String(row.sourceType || "Journal")} id={String(row.voucherId)} no={text || "Journal"} />;
  }
  if (column === "job" && row.jobId) {
    return (
      <button
        type="button"
        className="bg-transparent p-0 text-left font-medium text-primary"
        onClick={() => { void openAppPath(`/jobs?id=${encodeURIComponent(String(row.jobId))}`, `sjmr_job_${row.jobId}`, "Job"); }}
      >
        {text}
      </button>
    );
  }
  if (typeof row[column] === "number") return <>{formatCurrency(Number(row[column]), currency)}</>;
  return <>{text}</>;
}


