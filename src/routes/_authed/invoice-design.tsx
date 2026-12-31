import { moneyDecimals } from "@/lib/money";
import { registerUnsaved } from "@/lib/unsaved";
import { toSheet } from "@/lib/print-doc";
import { VoucherDesignFields } from "@/components/voucher-design-card";
import { voucherDefaultDescription, type VoucherDesign } from "@/lib/voucher-design";
import { DESC_MIN_PCT, FIT_GAP_MAX, FIT_GAP_MIN, fitGapPt } from "@/lib/fit-columns";
import { activeRegime, taxNameOf } from "@/lib/tax/meta";
import { taxIdLabel as companyTaxIdLabel } from "@/lib/tax-id-label";
import { PageExtrasCard } from "@/components/page-extras-card";
import { PaidStampCard } from "@/components/paid-stamp-card";
import { PAID_DEFAULTS, paidStampShown } from "@/lib/paid-stamp";
import { ColumnOrderCard } from "@/components/column-order-card";
import { printForcesHsnColumn } from "@/lib/print-hsn-desc";
import { parsePageExtras } from "@/lib/page-extras";
import { createFileRoute, Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Columns, Download, Printer, Save, Upload } from "lucide-react";
import { ImageUpload } from "@/components/image-upload";
import { dropUnchangedShared, placeOfSupplyNeedsAsk } from "@/lib/settings-save";
import { DesignToolsSwitches, PresetsCard, UndoBar } from "@/components/design-tools";
import {
  addPreset,
  EMPTY_HISTORY,
  exportPresetsFile,
  importPresetsFile,
  parseDesignTools,
  parsePresets,
  pushHistory,
  redoHistory,
  resetTabValues,
  stringifyPresets,
  toolOn,
  undoHistory,
  uniquePresetName,
  type DesignPreset,
  type DesignSnapshot,
  type DesignTools,
  type History,
} from "@/lib/design-tools";
import { printDueDateOptionOn } from "@/lib/print-due-date";
import { PrintSheet, planPrintPages } from "@/components/print-sheet";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { GeneralPrintCard } from "@/components/general-print-card";
import { generalSampleDoc } from "@/lib/general-print";
import { parseGeneralTax } from "@/lib/tax/packs/gen/profile";
import {
  DEFAULT_PRINT_OPTS,
  INVOICE_ACCENTS,
  INVOICE_LANGS,
  INVOICE_LAYOUTS,
  expandsTable,
  layoutAllowed,
  modernSheet,
  layoutForBooks,
  drawnLayout,
  INVOICE_SIZES,
  asAccent,
  asFontPt,
  asLang,
  asLayout,
  asBorderMm,
  asMaxRows,
  borderPrintedMm,
  asTextSize,
  asTopMm,
  BORDER_MM_DEFAULT,
  BORDER_MM_MAX,
  BORDER_MM_MIN,
  MAX_ROWS_MAX,
  MAX_ROWS_MIN,
  MIN_LAST_ROWS_MIN,
  MIN_LAST_ROWS_MAX,
  asMinLastRows,
  effectiveInvoiceFields,
  parsePrintOpts,
  samplePrintDoc,
  type PrintDoc,
  sizeToItemPt,
  sizeToTotalsPt,
  writeDesignDraft,
  readDesignDraft,
  type InvoiceLang,
  type InvoiceLayout,
  type InvoicePrintOpts,
  type InvoiceTextSize,
} from "@/lib/invoice-theme";
import { clampHeaderPad, clampHeaderPt, columnWidths, defaultHeaderLabel, freshHeaderPrintOpts, setColumnWidth, widthsForVisible, type HeaderLabels } from "@/lib/invoice-header";
import { SIGN_DEFAULT_PT, STAMP_DEFAULT_PT, clampMarkPt, clampOffsetPt, clampOffsetYPt } from "@/lib/mark-size";
import { currencyMarkUrl, invoiceTableCols } from "@/lib/invoice-theme";
import { CurrencyMark } from "@/components/currency-mark";
import { currencyName } from "@/lib/currency";
import { saveSettings } from "@/lib/server/masters";
import { getPrintDoc } from "@/lib/server/sales";
import { resolveDocRef } from "@/lib/server/doc-ref";
import { DocLayoutsCard } from "@/components/doc-layouts-card";
import { parseDocLayouts, stringifyDocLayouts, withVoucherLayout, VOUCHER_LAYOUT_KINDS, type DocLayouts, type VoucherLayoutDraft, type VoucherLayoutKind } from "@/lib/doc-layouts";
import { GST_COPY_LABELS, isGstLayout } from "@/lib/gst-layouts";
import { GstHeaderCard, GstSignCard, GstTableCard, GstTotalsCard } from "@/components/gst-design-panels";
import { parseGstView, type GstView } from "@/lib/gst-view";
import { packFeatures } from "@/lib/tax/party-tax";
import { CUSTOM_CSS_MAX, scopeInvoiceCss } from "@/lib/invoice-css";
import {
  addCustomLayout,
  parseCustomLayouts,
  removeCustomLayout,
  replaceDesign,
  saveCurrent,
  stringifyCustomLayouts,
  switchDesign,
  type CustomLayout,
  type DesignState,
} from "@/lib/invoice-custom-layouts";
import {
  layoutFileName,
  layoutFileText,
  parseLayoutProfiles,
  readLayoutFile,
  snapshotProfile,
  stringifyLayoutProfiles,
  type LayoutProfile,
  type LayoutProfiles,
} from "@/lib/invoice-layout-profiles";
import type { Setting } from "@/lib/types";
import { useApp } from "@/lib/use-app";

export const Route = createFileRoute("/_authed/invoice-design")({ component: Page });

/** Fix 678: keys Invoice Design shares with other screens; sent only when changed here. */
const DESIGN_SHARED_KEYS = ["stamp_url", "signature_url", "auto_download_pdf", "show_tally2_total_row"] as const;

/** Fix 469: "page" = the whole A4 page fits the visible height (default), "width" = the page fills the panel width. */
export type PreviewFit = "page" | "width";
const PAGE_PX = (297 / 25.4) * 96;
const PAGE_W_PX = 794;

/** Fix 469: the scale that shows one whole page: it must fit both the panel width and the height left on the screen. */
export function previewScale(fit: PreviewFit, widthPx: number, heightPx: number): number {
  const byWidth = (widthPx - 24) / PAGE_W_PX;
  const byHeight = (heightPx - 24) / PAGE_PX;
  const s = fit === "page" ? Math.min(byWidth, byHeight) : byWidth;
  return Math.min(1, Math.max(0.2, s));
}

function PreviewFrame({ children, pageCount, fit }: { children: ReactNode; pageCount: number; fit: PreviewFit }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.52);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let timer = 0;
    const update = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // the height left on the screen under the top of the preview: where it stands now, or where it stays once the panel is
        // pinned (8 px from the top of the window), whichever is lower, so the whole page shows before and after scrolling
        const panel = el.closest("[data-design-preview]");
        const above = panel ? el.getBoundingClientRect().top - panel.getBoundingClientRect().top : 0;
        const top = Math.max(8 + above, el.getBoundingClientRect().top);
        setScale(previewScale(fit, el.clientWidth, window.innerHeight - top - 8));
      }, 100);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener("resize", update);
    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [fit]);
  const pages = Math.max(1, pageCount || 1);
  const gap = 18;
  const innerH = pages * PAGE_PX + (pages - 1) * gap;
  const left = Math.max(0, ((ref.current?.clientWidth || 0) - 24 - PAGE_W_PX * scale) / 2);
  return (
    <div ref={ref} className="invoice-preview-wrap" data-preview-pages={pages} data-preview-fit={fit}>
      <div className="invoice-preview-scale" style={{ height: Math.ceil(innerH * scale) }}>
        <div className="invoice-preview-pages" style={{ width: PAGE_W_PX, transform: `translateX(${left}px) scale(${scale})`, transformOrigin: "top left" }}>
          {children}
        </div>
      </div>
    </div>
  );
}

/** A number that is checked when the field is left, so typing "0.35" is not cut to "0.2" on the first digit. */
function CheckedNumberInput({ value, onCommit, min, max, step, blankLabel }: { value: number; onCommit: (n: number) => void; min: number; max: number; step: number; blankLabel?: string }) {
  const [raw, setRaw] = useState(value ? String(value) : "");
  useEffect(() => {
    setRaw(value ? String(value) : "");
  }, [value]);
  const commit = () => {
    const t = raw.trim();
    if (!t) {
      onCommit(0);
      setRaw("");
      return;
    }
    const n = Number(t);
    onCommit(Number.isFinite(n) ? n : 0);
  };
  return (
    <Input
      type="number"
      min={min}
      max={max}
      step={step}
      value={raw}
      placeholder={blankLabel}
      onChange={(e) => setRaw(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
      }}
    />
  );
}

/** Fix 311: empty = the layout's own cell padding (null); 0 to 6 pt = that exact space. */
function GapInput({ value, onCommit }: { value: number | null; onCommit: (n: number | null) => void }) {
  const [raw, setRaw] = useState(value == null ? "" : String(value));
  useEffect(() => {
    setRaw(value == null ? "" : String(value));
  }, [value]);
  const commit = () => {
    const next = fitGapPt(raw.trim());
    onCommit(next);
    setRaw(next == null ? "" : String(next));
  };
  return (
    <Input
      type="number"
      min={FIT_GAP_MIN}
      max={FIT_GAP_MAX}
      step={0.5}
      value={raw}
      placeholder="Layout's own"
      aria-label="Space between data and column lines"
      onChange={(e) => setRaw(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
      }}
    />
  );
}

function MmInput({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [raw, setRaw] = useState(String(value ?? 0));
  useEffect(() => {
    setRaw(String(value ?? 0));
  }, [value]);
  return (
    <Input
      type="number"
      step={1}
      value={raw}
      onChange={(e) => {
        const t = e.target.value;
        setRaw(t);
        const n = Number(t);
        if (Number.isFinite(n)) onChange(n);
      }}
      onBlur={() => {
        const n = Number(raw);
        const next = Number.isFinite(n) ? n : 0;
        onChange(next);
        setRaw(String(next));
      }}
    />
  );
}

function Check({
  checked,
  onChange,
  children,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className="check-row" style={disabled ? { opacity: 0.65 } : undefined}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => {
          if (!disabled) onChange(e.target.checked);
        }}
      />
      <span className="grow-field">{children}</span>
    </label>
  );
}

type DesignTab = "layout" | "header" | "table" | "totals" | "sign" | "page" | "voucher";

const DESIGN_TABS: { id: DesignTab; label: string }[] = [
  { id: "layout", label: "Layout" },
  { id: "header", label: "Header" },
  { id: "table", label: "Item table" },
  { id: "totals", label: "Totals" },
  { id: "sign", label: "Signatures" },
  { id: "page", label: "Page & colour" },
  { id: "voucher", label: "Voucher Design" },
];

function Page() {
  const { settings, can, refresh, staff } = useApp();
  // India GST layouts are offered to India (GST) companies only.
  const indiaBooks = packFeatures(settings?.tax_regime || "").partyState;
  // Fix 641: a General company sees only the General layouts.
  const generalBooks = String(settings?.tax_regime || "").toUpperCase() === "GEN";
  const noTax = generalBooks && !parseGeneralTax(settings?.general_tax).taxOn;
  // Fix 61: layout files, added layouts and the custom style are Developer-only controls.
  const developer = staff?.role === "SUPERADMIN";
  const qc = useQueryClient();
  const [ready, setReady] = useState(false);
  const lastDesignWrite = useRef<Record<string, unknown> | null>(null);
  const [tab, setTab] = useState<DesignTab>("layout");
  const [profiles, setProfiles] = useState<LayoutProfiles>({});
  const [customs, setCustoms] = useState<CustomLayout[]>([]);
  const [activeCustom, setActiveCustom] = useState("");
  const [newLayoutName, setNewLayoutName] = useState("");
  const addFileRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const cssFileRef = useRef<HTMLInputElement>(null);
  const [customCss, setCustomCss] = useState("");
  const lastGoodCss = useRef("");
  const [layout, setLayout] = useState<InvoiceLayout>(asLayout(undefined));
  const [size, setSize] = useState<InvoiceTextSize>(asTextSize(undefined));
  const [companySize, setCompanySize] = useState<InvoiceTextSize>(asTextSize(undefined));
  const [titleSize, setTitleSize] = useState<InvoiceTextSize>(asTextSize(undefined));
  const [lang, setLang] = useState<InvoiceLang>(asLang(undefined));
  const [accent, setAccent] = useState(asAccent(undefined));
  const [headerColor, setHeaderColor] = useState("#0e7c7b");
  const [headerText, setHeaderText] = useState("#f4fffe");
  const [headerOverride, setHeaderOverride] = useState(false);
  const [headerPt, setHeaderPt] = useState(10);
  const [headerPad, setHeaderPad] = useState(4);
  const [topMm, setTopMm] = useState(0);
  const [opts, setOpts] = useState<InvoicePrintOpts>(DEFAULT_PRINT_OPTS);
  const [showStamp, setShowStamp] = useState(true);
  const [stampPt, setStampPt] = useState(STAMP_DEFAULT_PT);
  const [signPt, setSignPt] = useState(SIGN_DEFAULT_PT);
  const [stampOff, setStampOff] = useState(0);
  const [signOff, setSignOff] = useState(0);
  const [stampOffY, setStampOffY] = useState(0);
  const [signOffY, setSignOffY] = useState(0);
  const [stampUrl, setStampUrl] = useState<string | null>(null);
  const [signUrl, setSignUrl] = useState<string | null>(null);
  const salesDiscount = Boolean(settings?.sales_discount_enable);
  const [showTotalRow, setShowTotalRow] = useState(false);
  // Fix 436: design tools (each with its own switch; all off = the screen works as before)
  const [tools, setTools] = useState<DesignTools>(() => parseDesignTools(""));
  const [presets, setPresets] = useState<DesignPreset[]>([]);
  const [autoPdf, setAutoPdf] = useState(true);
  const [history, setHistory] = useState<History>(EMPTY_HISTORY);
  const lastSnap = useRef<DesignSnapshot | null>(null);
  const restoring = useRef(false);
  const [ok, setOk] = useState("");
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const [sampleLength, setSampleLength] = useState<"short" | "long">("short"); // Fix 435: one page when the screen opens
  // Fix 469: the whole page is always visible unless this PC chose "Fit width"
  const [previewFit, setPreviewFit] = useState<PreviewFit>(() => {
    try {
      return window.localStorage.getItem("sjmr.design-preview-fit") === "width" ? "width" : "page";
    } catch {
      return "page";
    }
  });
  const choosePreviewFit = (fit: PreviewFit) => {
    setPreviewFit(fit);
    try {
      window.localStorage.setItem("sjmr.design-preview-fit", fit);
    } catch {
      /* browser storage blocked: the choice lasts for this screen only */
    }
  };

  useEffect(() => {
    if (!settings || ready) return;
    const d = readDesignDraft();
    // a saved layout of another country's kind is replaced by this country's default (the database keeps what it has until Save)
    setLayout(layoutForBooks(asLayout(d?.invoice_design || settings.invoice_design), indiaBooks, generalBooks));
    setSize(asTextSize(d?.invoice_text_size || settings.invoice_text_size));
    setCompanySize(asTextSize(d?.invoice_company_size || settings.invoice_company_size));
    setTitleSize(asTextSize(d?.invoice_title_size || settings.invoice_title_size));
    setLang(asLang(d?.invoice_lang || settings.invoice_lang));
    setAccent(asAccent(d?.invoice_accent || settings.invoice_accent));
    setHeaderColor(settings.invoice_table_header_color || asAccent(d?.invoice_accent || settings.invoice_accent));
    setHeaderText(settings.invoice_table_header_text || "#f4fffe");
    setHeaderOverride(settings.invoice_header_override === true);
    setHeaderPt(settings.invoice_header_pt || 10);
    setHeaderPad(settings.invoice_header_pad || 4);
    setTopMm(asTopMm(d?.invoice_top_mm ?? settings.invoice_top_mm));
    const parsed = parsePrintOpts(d?.invoice_print_opts || settings.invoice_print_opts);
    const sz = asTextSize(d?.invoice_text_size || settings.invoice_text_size);
    if (!parsed.itemFontPt) parsed.itemFontPt = sizeToItemPt(sz);
    if (!parsed.totalsFontPt) parsed.totalsFontPt = sizeToTotalsPt(sz);
    setOpts(parsed);
    setShowStamp(settings.show_stamp_on_pdf !== false);
    setStampPt(clampMarkPt(settings.stamp_size_pt, STAMP_DEFAULT_PT));
    setSignPt(clampMarkPt(settings.signature_size_pt, SIGN_DEFAULT_PT));
    setStampOff(clampOffsetPt(settings.stamp_offset_pt));
    setSignOff(clampOffsetPt(settings.signature_offset_pt));
    setStampOffY(clampOffsetYPt(settings.stamp_offset_y_pt));
    setSignOffY(clampOffsetYPt(settings.signature_offset_y_pt));
    setStampUrl(settings.stamp_url || null);
    setSignUrl(settings.signature_url || null);
    setShowTotalRow(Boolean(settings.show_tally2_total_row));
    setTools(parseDesignTools(settings.invoice_design_tools));
    setPresets(parsePresets(settings.invoice_design_presets));
    setAutoPdf(settings.auto_download_pdf !== false);
    setProfiles(parseLayoutProfiles(settings.invoice_layout_profiles));
    const savedCustoms = parseCustomLayouts(settings.invoice_custom_layouts);
    setCustoms(savedCustoms);
    const pick = savedCustoms.find((c) => c.id === settings.invoice_custom_active && c.base === layoutForBooks(asLayout(d?.invoice_design || settings.invoice_design), indiaBooks, generalBooks));
    setActiveCustom(pick ? pick.id : "");
    setCustomCss(settings.invoice_custom_css || "");
    lastGoodCss.current = settings.invoice_custom_css || "";
    setReady(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- fills the design once when settings arrive
  }, [settings, ready]);

  // Fix 359: the GST layouts' own option group (empty group = nothing saved)
  const setGstView = (next: GstView) => setOpts((p) => ({ ...p, gstView: Object.keys(parseGstView(next)).length ? parseGstView(next) : undefined }));
  const setOpt = <K extends keyof InvoicePrintOpts>(key: K, value: InvoicePrintOpts[K]) =>
    setOpts((p) => ({ ...p, [key]: value }));
  const homeOn = toolOn(tools, "home");
  const undoOn = toolOn(tools, "undo");
  const presetsOn = toolOn(tools, "presets");

  // Fix 61: the custom style is checked as it is typed; a style that fails the check is never saved or drawn.
  const cssCheck = scopeInvoiceCss(customCss, layout);
  if (cssCheck.ok) lastGoodCss.current = customCss;
  const appliedCss = cssCheck.ok ? customCss : lastGoodCss.current;

  /** This layout's design values, in the same shape as the settings columns. */
  const currentValues = (): Record<string, unknown> => ({
    invoice_text_size: size,
    invoice_company_size: companySize,
    invoice_title_size: titleSize,
    invoice_accent: accent,
    invoice_table_header_color: headerColor,
    invoice_table_header_text: headerText,
    invoice_header_override: headerOverride,
    invoice_header_pt: headerPt,
    invoice_header_pad: headerPad,
    invoice_lang: lang,
    invoice_top_mm: topMm,
    invoice_print_opts: JSON.stringify(opts),
    invoice_custom_css: appliedCss,
    show_stamp_on_pdf: showStamp,
    stamp_size_pt: stampPt,
    signature_size_pt: signPt,
    stamp_offset_pt: stampOff,
    signature_offset_pt: signOff,
    stamp_offset_y_pt: stampOffY,
    signature_offset_y_pt: signOffY,
  });

  const applyProfile = (p: LayoutProfile) => {
    const sz = asTextSize(p.invoice_text_size ?? size);
    setSize(sz);
    if (p.invoice_company_size !== undefined) setCompanySize(asTextSize(p.invoice_company_size));
    if (p.invoice_title_size !== undefined) setTitleSize(asTextSize(p.invoice_title_size));
    if (p.invoice_accent !== undefined) setAccent(asAccent(p.invoice_accent));
    if (typeof p.invoice_table_header_color === "string") setHeaderColor(p.invoice_table_header_color);
    if (typeof p.invoice_table_header_text === "string") setHeaderText(p.invoice_table_header_text);
    if (p.invoice_header_override !== undefined) setHeaderOverride(p.invoice_header_override === true);
    if (p.invoice_header_pt !== undefined) setHeaderPt(clampHeaderPt(p.invoice_header_pt).value);
    if (p.invoice_header_pad !== undefined) setHeaderPad(clampHeaderPad(p.invoice_header_pad));
    if (p.invoice_lang !== undefined) setLang(asLang(p.invoice_lang));
    if (p.invoice_top_mm !== undefined) setTopMm(asTopMm(p.invoice_top_mm));
    if (typeof p.invoice_print_opts === "string") {
      const parsed = parsePrintOpts(p.invoice_print_opts);
      if (!parsed.itemFontPt) parsed.itemFontPt = sizeToItemPt(sz);
      if (!parsed.totalsFontPt) parsed.totalsFontPt = sizeToTotalsPt(sz);
      setOpts(parsed);
    }
    if (typeof p.invoice_custom_css === "string") setCustomCss(p.invoice_custom_css);
    if (p.show_stamp_on_pdf !== undefined) setShowStamp(p.show_stamp_on_pdf !== false);
    if (p.stamp_size_pt !== undefined) setStampPt(clampMarkPt(p.stamp_size_pt, STAMP_DEFAULT_PT));
    if (p.signature_size_pt !== undefined) setSignPt(clampMarkPt(p.signature_size_pt, SIGN_DEFAULT_PT));
    if (p.stamp_offset_pt !== undefined) setStampOff(clampOffsetPt(p.stamp_offset_pt));
    if (p.signature_offset_pt !== undefined) setSignOff(clampOffsetPt(p.signature_offset_pt));
    if (p.stamp_offset_y_pt !== undefined) setStampOffY(clampOffsetYPt(p.stamp_offset_y_pt));
    if (p.signature_offset_y_pt !== undefined) setSignOffY(clampOffsetYPt(p.signature_offset_y_pt));
  };

  const designState = (): DesignState => ({ layout, profiles, customs, activeCustom });

  const loadDesign = (st: DesignState, load: LayoutProfile) => {
    setProfiles(st.profiles);
    setCustoms(st.customs);
    setActiveCustom(st.activeCustom);
    setLayout(st.layout);
    applyProfile(load);
    setCustomCss(typeof load.invoice_custom_css === "string" ? load.invoice_custom_css : "");
    setErr("");
    setOk("");
  };

  const chooseLayout = (next: InvoiceLayout) => {
    if (next === layout && !activeCustom) return;
    const r = switchDesign(designState(), currentValues(), { builtin: next });
    loadDesign(r.state, r.load);
  };

  const chooseCustom = (id: string) => {
    if (id === activeCustom) return;
    const r = switchDesign(designState(), currentValues(), { custom: id });
    loadDesign(r.state, r.load);
  };

  const selectedName = customs.find((c) => c.id === activeCustom)?.name || "";

  const exportLayoutFile = () => {
    const text = layoutFileText(layout, snapshotProfile(currentValues()), new Date().toISOString(), selectedName);
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = selectedName ? `${selectedName.replace(/[\\/:*?"<>|]+/g, " ").trim()}.json` : layoutFileName(layout);
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  /** Replace: the file's settings go into the selected layout (a built-in layout, or the selected added layout). */
  const importLayoutFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setErr("");
    setOk("");
    try {
      if (file.size > 300_000) throw new Error("This is not an SJMR layout file.");
      const r = readLayoutFile(await file.text());
      loadDesign(replaceDesign(designState(), currentValues(), r), r.profile);
      const label = selectedName || INVOICE_LAYOUTS.find((l) => l.id === r.layout)?.label || r.layout;
      setOk(`Layout file loaded into ${label}. Press Save design to keep it.`);
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Could not read the layout file.");
    }
  };

  /** Add: the file becomes a new layout of its own; nothing existing is changed. */
  const addLayout = (name: string, base: InvoiceLayout, profile: LayoutProfile) => {
    const added = addCustomLayout(customs, { name, base, profile });
    if (!added.ok) {
      setErr(added.error);
      return;
    }
    const kept = saveCurrent(designState(), currentValues());
    const st: DesignState = { layout: base, profiles: kept.profiles, customs: [...kept.customs.filter((c) => c.id !== added.added.id), added.added], activeCustom: added.added.id };
    loadDesign(st, added.added.profile);
    setOk(`Layout "${added.added.name}" added. Press Save design to keep it.`);
  };

  const addLayoutFromFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setErr("");
    setOk("");
    try {
      if (file.size > 300_000) throw new Error("This is not an SJMR layout file.");
      const r = readLayoutFile(await file.text());
      const fallback = file.name.replace(/\.json$/i, "") || INVOICE_LAYOUTS.find((l) => l.id === r.layout)?.label || "New layout";
      addLayout(r.name || fallback, r.layout, r.profile);
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Could not read the layout file.");
    }
  };

  const addLayoutFromCurrent = () => {
    const name = newLayoutName.trim();
    if (!name) {
      setErr("Type a name for the new layout.");
      return;
    }
    addLayout(name, layout, snapshotProfile(currentValues()));
    setNewLayoutName("");
  };

  const deleteSelectedLayout = () => {
    if (!activeCustom) return;
    const st = removeCustomLayout(designState(), activeCustom);
    setCustoms(st.customs);
    setActiveCustom("");
    setLayout(st.layout);
    setErr("");
    setOk(`Layout "${selectedName}" deleted. The ${INVOICE_LAYOUTS.find((l) => l.id === st.layout)?.label || "base"} layout keeps these settings. Press Save design to keep this.`);
  };

  const fieldFlags = effectiveInvoiceFields(layout, opts);

  const designSettings = useMemo(() => {
    if (!ready) return null;
    // Fix 61: the values on screen are saved into the selected added layout, or into the built-in layout's own profile.
    const persisted = saveCurrent({ layout, profiles, customs, activeCustom }, {
        invoice_text_size: size, invoice_company_size: companySize, invoice_title_size: titleSize, invoice_accent: accent,
        invoice_table_header_color: headerColor, invoice_table_header_text: headerText, invoice_header_override: headerOverride,
        invoice_header_pt: headerPt, invoice_header_pad: headerPad, invoice_lang: lang, invoice_top_mm: topMm,
        invoice_print_opts: JSON.stringify(opts), invoice_custom_css: appliedCss, show_stamp_on_pdf: showStamp, stamp_size_pt: stampPt, signature_size_pt: signPt,
        stamp_offset_pt: stampOff, signature_offset_pt: signOff, stamp_offset_y_pt: stampOffY, signature_offset_y_pt: signOffY,
      });
    return {
      invoice_design: layout,
      invoice_text_size: size,
      invoice_company_size: companySize,
      invoice_title_size: titleSize,
      invoice_accent: accent,
      invoice_table_header_color: headerColor,
      invoice_table_header_text: headerText,
      invoice_header_override: headerOverride,
      invoice_header_pt: headerPt,
      invoice_header_pad: headerPad,
      invoice_lang: lang,
      invoice_top_mm: topMm,
      invoice_print_opts: JSON.stringify(opts),
      invoice_custom_css: appliedCss,
      show_stamp_on_pdf: showStamp,
      stamp_size_pt: stampPt,
      signature_size_pt: signPt,
      stamp_offset_pt: stampOff,
      signature_offset_pt: signOff,
      stamp_offset_y_pt: stampOffY,
      signature_offset_y_pt: signOffY,
      stamp_url: stampUrl,
      signature_url: signUrl,
      invoice_layout_profiles: stringifyLayoutProfiles(persisted.profiles),
      invoice_custom_layouts: stringifyCustomLayouts(persisted.customs),
      invoice_custom_active: activeCustom,
    };
  }, [
    ready,
    profiles,
    customs,
    activeCustom,
    appliedCss,
    layout,
    size,
    companySize,
    titleSize,
    accent,
    headerColor,
    headerText,
    headerOverride,
    headerPt,
    headerPad,
    lang,
    topMm,
    opts,
    showStamp,
    stampPt,
    signPt,
    stampOff,
    signOff,
    stampOffY,
    signOffY,
    stampUrl,
    signUrl,
  ]);

  const previewSettings = useMemo<Setting | null>(() => settings && designSettings ? {
    ...settings,
    ...designSettings,
    sales_discount_enable: salesDiscount,
    show_tally2_total_row: showTotalRow,
  } : null, [settings, designSettings, salesDiscount, showTotalRow]);

  const sampleDoc = useMemo(() => ({ ...generalSampleDoc(settings, samplePrintDoc(sampleLength)), receivedInFull: true, paidOn: new Date().toISOString().slice(0, 10) }), [sampleLength, settings]);
  // Fix 441: a separate design per document type (saved at once) and the preview with a real invoice (nothing saved)
  const [docLayouts, setDocLayouts] = useState<DocLayouts>(() => parseDocLayouts(settings?.invoice_doc_layouts));
  useEffect(() => {
    setDocLayouts(parseDocLayouts(settings?.invoice_doc_layouts));
  }, [settings?.invoice_doc_layouts]);
  const [savingDocLayouts, setSavingDocLayouts] = useState(false);
  const saveDocLayouts = async (next: DocLayouts, base = docLayouts) => {
    setSavingDocLayouts(true);
    setErr("");
    try {
      await saveSettings({ data: {
        invoice_doc_layouts: stringifyDocLayouts(next),
        _base: { invoice_doc_layouts: stringifyDocLayouts(base) },
      } });
      setDocLayouts(next);
      await refresh();
      void qc.invalidateQueries({ queryKey: ["print"] });
      void qc.invalidateQueries({ queryKey: ["print-overlay"] });
      return true;
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setSavingDocLayouts(false);
    }
  };
  const [previewKind, setPreviewKind] = useState<"invoice" | VoucherLayoutKind>("invoice");
  const voucherKind = previewKind === "payment" ? "payment" : "receipt";
  const designHash = useLocation({ select: (location) => location.hash });
  const navigate = useNavigate();
  useEffect(() => {
    if (designHash === "voucher") {
      setTab("voucher");
      setPreviewKind((kind) => kind === "invoice" ? "receipt" : kind);
    } else {
      setTab((current) => current === "voucher" ? "layout" : current);
      setPreviewKind("invoice");
    }
  }, [designHash]);
  const selectDesignTab = (next: DesignTab) => {
    setTab(next);
    if (next === "voucher") setPreviewKind((kind) => kind === "invoice" ? "receipt" : kind);
    if ((next === "voucher") !== (designHash === "voucher")) {
      void navigate({ to: "/invoice-design", search: true, hash: next === "voucher" ? "voucher" : "invoice-layout", replace: true, resetScroll: false, ignoreBlocker: true });
    }
  };
  const [voucherDrafts, setVoucherDrafts] = useState<Partial<Record<VoucherLayoutKind, VoucherLayoutDraft>>>({});
  const voucherDraft = voucherDrafts[voucherKind];
  const voucherDesign = voucherDraft ? voucherDraft.design : docLayouts.vouchers?.[voucherKind];
  const voucherMinimal = voucherDraft?.minimal ?? (docLayouts.minimalVouchers?.[voucherKind] === true);
  const voucherBases = useRef<Partial<Record<VoucherLayoutKind, DocLayouts>>>({});
  const updateVoucher = (design: VoucherDesign | undefined, minimal = voucherMinimal) => {
    voucherBases.current[voucherKind] ??= docLayouts;
    setVoucherDrafts((drafts) => ({ ...drafts, [voucherKind]: { design, minimal } }));
  };
  const clearVoucherDraft = () => {
    delete voucherBases.current[voucherKind];
    setVoucherDrafts((drafts) => ({ ...drafts, [voucherKind]: undefined }));
  };
  const saveAllVouchersRef = useRef<() => Promise<boolean>>(async () => false);
  useEffect(() => registerUnsaved("voucher-design", () => Object.keys(voucherBases.current).length > 0, () => saveAllVouchersRef.current()), []);
  const [resetVoucherOn, setResetVoucherOn] = useState(false);
  const [voucherNo, setVoucherNo] = useState("");
  const [voucherScenario, setVoucherScenario] = useState<"partial" | "full" | "account" | "discount">("partial");
  const [simpleReceiptPreview, setSimpleReceiptPreview] = useState<boolean>();
  const [realVouchers, setRealVouchers] = useState<Partial<Record<VoucherLayoutKind, PrintDoc>>>({});
  const [voucherPreviewBusy, setVoucherPreviewBusy] = useState(false);
  const [voucherPreviewError, setVoucherPreviewError] = useState("");
  const loadVoucherPreview = async (inputNo = voucherNo) => {
    const no = inputNo.trim();
    if (!no) return;
    setVoucherPreviewBusy(true);
    setVoucherPreviewError("");
    try {
      const ref = await resolveDocRef({ data: { kind: voucherKind === "receipt" ? "Receipt" : "VendorPayment", no } });
      if (ref.missing) throw new Error(ref.message || "Voucher was not found.");
      const result = await getPrintDoc({ data: { kind: voucherKind, id: ref.id } });
      setRealVouchers((docs) => ({ ...docs, [voucherKind]: toSheet(voucherKind, result.doc) }));
      setSimpleReceiptPreview(undefined);
    } catch (e) {
      setVoucherPreviewError(e instanceof Error ? e.message : String(e));
    } finally {
      setVoucherPreviewBusy(false);
    }
  };
  const voucherSaveDisabled = !settings || !can("settings", "edit") || savingDocLayouts || voucherPreviewBusy || !voucherDraft;
  // Fix 785: after one voucher kind is saved, the other kind's draft must start from the layouts just saved (a stale base
  // made the server refuse the next save as "changed elsewhere", or put an older design of the other kind back).
  const rebaseVoucherDrafts = (saved: DocLayouts) => {
    for (const k of Object.keys(voucherBases.current) as VoucherLayoutKind[]) voucherBases.current[k] = saved;
  };
  const saveVoucherDesign = async () => {
    if (voucherSaveDisabled || !voucherDraft) return;
    const base = voucherBases.current[voucherKind] ?? docLayouts;
    setOk("");
    const next = withVoucherLayout(base, voucherKind, voucherDraft);
    if (!await saveDocLayouts(next, base)) return;
    clearVoucherDraft();
    rebaseVoucherDrafts(next);
    setOk(voucherKind === "receipt" ? "Receipt voucher design saved." : "Payment voucher design saved.");
    const shown = realVouchers[voucherKind];
    if (shown) await loadVoucherPreview(shown.no);
  };
  // "Save & leave": every voucher kind with an unsaved draft is saved, one after the other.
  saveAllVouchersRef.current = async () => {
    let layouts = docLayouts;
    for (const kind of ["receipt", "payment"] as VoucherLayoutKind[]) {
      const draft = voucherDrafts[kind];
      if (!draft || !voucherBases.current[kind]) continue;
      const base = voucherBases.current[kind] as DocLayouts;
      const next = withVoucherLayout(layouts === docLayouts ? base : layouts, kind, draft);
      if (!await saveDocLayouts(next, layouts === docLayouts ? base : layouts)) return false;
      layouts = next;
      delete voucherBases.current[kind];
      setVoucherDrafts((drafts) => ({ ...drafts, [kind]: undefined }));
      rebaseVoucherDrafts(next);
    }
    return true;
  };
  const [realOn, setRealOn] = useState(false);
  const [realDoc, setRealDoc] = useState<PrintDoc | null>(null);
  const [realBusy, setRealBusy] = useState(false);
  const [realNote, setRealNote] = useState("");
  const loadReal = async (no: string) => {
    setRealBusy(true);
    setRealNote("");
    try {
      const ref = await resolveDocRef({ data: { kind: "Invoice", no } });
      if (ref.missing) {
        setRealDoc(null);
        setRealNote(ref.message || `Invoice ${no} was not found.`);
        return;
      }
      const res = await getPrintDoc({ data: { kind: "invoice", id: ref.id } });
      setRealDoc(res.doc as PrintDoc);
      setRealNote(`Showing invoice ${no}.`);
    } catch (e) {
      setRealDoc(null);
      setRealNote(e instanceof Error ? e.message : String(e));
    } finally {
      setRealBusy(false);
    }
  };
  const sample = useMemo<PrintDoc>(() => {
    if (previewKind === "invoice") return realOn && realDoc ? realDoc : sampleDoc;
    const real = realVouchers[previewKind];
    const receipt = previewKind === "receipt";
    if (real) return receipt && real.discount > 0 && real.voucher && simpleReceiptPreview != null
      ? { ...real, voucher: { ...real.voucher, simple: simpleReceiptPreview } }
      : real;
    const no = receipt ? "RV-0104" : "PV-0104";
    const date = "2026-12-10";
    const customerName = receipt ? "Harbour Hotel" : "Metro Supplies";
    const discount = receipt && voucherScenario === "discount" ? 200 : 0;
    const remainingBalance = voucherScenario === "full" || discount ? 0 : 6000;
    const amount = 13000;
    const settlement = amount + discount;
    const partyBalance = voucherScenario === "full" || discount ? 0 : 8500;
    const allocations = voucherScenario === "account" ? [] : [
      { documentId: "sample", documentNo: "2026/120", date, total: settlement + remainingBalance, allocated: settlement, remainingBalance },
    ];
    const draft = voucherDrafts[previewKind];
    const design = draft ? draft.design : docLayouts.vouchers?.[previewKind];
    const description = voucherDefaultDescription(design, customerName, no, "Bank transfer", {
      kind: previewKind, date, amount, partyBalance, currency: settings?.currency, decimals: moneyDecimals(), allocations,
    });
    return {
      no,
      date,
      customerName,
      customerTrn: "TAX-ID-001",
      subtotal: amount,
      discount,
      vatAmount: 0,
      totalAmount: amount,
      items: [],
      voucher: {
        method: "Bank transfer", account: "1002", chequeNo: "", chequeDate: "", bankName: "",
        description: description || (receipt ? "Payment received" : "Payment to supplier"),
        partyBalance,
        partyBefore: partyBalance + settlement,
        allocations,
        simple: discount > 0 && simpleReceiptPreview === true,
        preparedBy: "Sample operator",
      },
    };
  }, [previewKind, realOn, realDoc, realVouchers, sampleDoc, voucherDrafts, docLayouts.vouchers, settings?.currency, voucherScenario, simpleReceiptPreview]);
  const settingsForPreview = useMemo(() => {
    const source = tab === "voucher" ? settings : previewSettings;
    if (!source) return null;
    const layouts = previewKind !== "invoice" && voucherDraft ? withVoucherLayout(docLayouts, previewKind, voucherDraft) : docLayouts;
    return { ...source, invoice_doc_layouts: stringifyDocLayouts(layouts) };
  }, [tab, settings, previewSettings, docLayouts, previewKind, voucherDraft]);
  const previewPages = useMemo(
    () => (settingsForPreview ? planPrintPages(previewKind, settingsForPreview, sample) : []),
    [previewKind, settingsForPreview, sample],
  );
  const previewPageCount = previewPages.length;

  useEffect(() => {
    if (!designSettings) return;
    writeDesignDraft(designSettings);
    if (!lastDesignWrite.current) {
      lastDesignWrite.current = designSettings;
      return;
    }
    if (lastDesignWrite.current === designSettings) return;
    const t = window.setTimeout(() => {
      const previous = lastDesignWrite.current;
      if (previous === designSettings) return;
      lastDesignWrite.current = designSettings;
      void saveSettings({
        data: dropUnchangedShared(designSettings, previous, DESIGN_SHARED_KEYS),
      })
        .then(() => {
          void qc.invalidateQueries({ queryKey: ["print"] });
          void qc.invalidateQueries({ queryKey: ["me"] });
        })
        .catch(() => {
          if (lastDesignWrite.current === designSettings) lastDesignWrite.current = previous;
        });
    }, 450);
    return () => window.clearTimeout(t);
  }, [designSettings, qc]);

  // Fix 436: remember the design before each change (only while Undo is switched on). A restore by Undo / Redo / Apply is not a change.
  const snapNow = (): DesignSnapshot => ({ layout, values: JSON.stringify(currentValues()) });
  const snapKey = ready ? JSON.stringify([layout, currentValues()]) : "";
  useEffect(() => {
    if (!ready) return;
    const now = snapNow();
    const before = lastSnap.current;
    lastSnap.current = now;
    if (!undoOn || !before || restoring.current) {
      restoring.current = false;
      return;
    }
    if (before.layout !== now.layout) {
      setHistory(EMPTY_HISTORY);
      return;
    }
    if (before.values !== now.values) setHistory((h) => pushHistory(h, before));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- snapKey holds every design value; the helpers read the same state
  }, [snapKey, ready, undoOn]);

  const restoreValues = (values: Record<string, unknown>) => {
    restoring.current = true;
    applyProfile(values as LayoutProfile);
    if (typeof values.invoice_custom_css === "string") setCustomCss(values.invoice_custom_css);
  };
  const doUndo = () => {
    const r = undoHistory(history, snapNow());
    if (!r.restore) return;
    setHistory(r.history);
    restoreValues(JSON.parse(r.restore.values) as Record<string, unknown>);
  };
  const doRedo = () => {
    const r = redoHistory(history, snapNow());
    if (!r.restore) return;
    setHistory(r.history);
    restoreValues(JSON.parse(r.restore.values) as Record<string, unknown>);
  };
  const resetTab = () => {
    if (tab === "voucher") return;
    const label = DESIGN_TABS.find((t) => t.id === tab)?.label || tab;
    if (!window.confirm(`Reset the ${label} tab to the standard values? Other tabs stay as they are. Nothing is saved until you press Save design.`)) return;
    applyProfile(resetTabValues(tab, currentValues()) as LayoutProfile);
  };
  useEffect(() => {
    if (!undoOn) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        doUndo();
      } else if (k === "y" || (k === "z" && e.shiftKey)) {
        e.preventDefault();
        doRedo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const saveTools = async (next: DesignTools) => {
    setErr("");
    try {
      await saveSettings({ data: { invoice_design_tools: JSON.stringify(next) } });
      setTools(next);
      if (!toolOn(next, "undo")) setHistory(EMPTY_HISTORY);
      await refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save the design tools switch");
    }
  };
  const [presetBusy, setPresetBusy] = useState(false);
  const savePresets = async (list: DesignPreset[], message: string) => {
    setErr("");
    setOk("");
    setPresetBusy(true);
    try {
      await saveSettings({ data: { invoice_design_presets: stringifyPresets(list) } });
      setPresets(list);
      await refresh();
      setOk(message);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save the designs list");
    } finally {
      setPresetBusy(false);
    }
  };
  const layoutName = (id: string) => INVOICE_LAYOUTS.find((l) => l.id === id)?.label || id;
  const applyPreset = (preset: DesignPreset) => {
    const target = asLayout(preset.layout);
    if (!layoutAllowed(target, indiaBooks, generalBooks)) {
      setErr(`"${preset.name}" is for the ${layoutName(preset.layout)} layout, which is not used for this company's country.`);
      return;
    }
    if (target !== layout || activeCustom) chooseLayout(target);
    restoreValues(preset.values);
    setOk(`"${preset.name}" applied. It is saved for this layout like any other change.`);
  };

  const save = async () => {
    if (!designSettings) return;
    setErr("");
    setOk("");
    // Fix 681: printing the place of supply also switches on the company's Place of supply on invoices; ask first.
    const turnsOnPlace = placeOfSupplyNeedsAsk(homeOn, opts.showPlaceOfSupply === true, settings?.place_of_supply === true);
    const placeOk = turnsOnPlace
      ? window.confirm("This design prints the place of supply. Saving it also turns on \"Enable place of supply\" on invoices for this company (Settings › Tax). Turn it on?\n\nOK = save and turn it on. Cancel = save the design without turning it on.")
      : false;
    setSaving(true);
    const previous = lastDesignWrite.current;
    lastDesignWrite.current = designSettings;
    try {
      // Fix 678: company images and the shared switches go only when changed here, so an older value never replaces one saved
      // in Settings or another window.
      await saveSettings({
        data: dropUnchangedShared({
          ...designSettings,
          invoice_header_pt: Math.min(16, Math.max(6, headerPt)),
          invoice_header_pad: Math.min(15, Math.max(2, headerPad)),
          stamp_size_pt: clampMarkPt(stampPt, STAMP_DEFAULT_PT),
          signature_size_pt: clampMarkPt(signPt, SIGN_DEFAULT_PT),
          stamp_offset_pt: clampOffsetPt(stampOff),
          signature_offset_pt: clampOffsetPt(signOff),
          stamp_offset_y_pt: clampOffsetYPt(stampOffY),
          signature_offset_y_pt: clampOffsetYPt(signOffY),
          // Fix 436: with "One design home" on, these are saved here instead of at the moment they are ticked
          ...(homeOn
            ? {
                auto_download_pdf: autoPdf,
                show_tally2_total_row: showTotalRow,
                ...(turnsOnPlace && placeOk ? { place_of_supply: true } : {}),
              }
            : {}),
        }, settings as unknown as Record<string, unknown> | null, DESIGN_SHARED_KEYS),
      });
      await qc.invalidateQueries({ queryKey: ["print"] });
      await refresh();
      setOk("Invoice design saved for this layout. Tax invoices and proformas both use this look when you print.");
    } catch (e) {
      if (lastDesignWrite.current === designSettings) lastDesignWrite.current = previous;
      setErr(e instanceof Error ? e.message : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  const layoutLabel = INVOICE_LAYOUTS.find((l) => l.id === layout)?.label || layout;

  return (
    <div className="invoice-design-page space-y-4">
      <div className="invoice-design-chrome flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold">{tab === "voucher" ? "Voucher design" : "Invoice design"}</h1>
          <p className="text-sm text-muted">
            How documents look. Company name, logo, stamp and signature are edited in Settings › Company profile; invoice titles and bank details in Settings › Titles & bank details.
          </p>
          {tab !== "voucher" && <p className="mt-1 text-xs text-muted">
            Editing layout: <span className="font-semibold text-fg">{layoutLabel}</span> · every layout keeps its own settings.
          </p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {tab !== "voucher" && <Button type="button" variant="secondary" onClick={() => selectDesignTab("table")}>
            <Columns className="h-4 w-4" /> Invoice Fields and Columns
          </Button>}
          <Button type="button" variant="secondary" onClick={() => window.print()}>
            <Printer className="h-4 w-4" /> Print sample
          </Button>
          {tab !== "voucher" && (!settings || can("settings", "edit")) && (
            <Button type="button" onClick={save} disabled={saving || !settings}>
              <Save className="h-4 w-4" /> {saving ? "Saving…" : "Save design"}
            </Button>
          )}
        </div>
      </div>
      {ok && <Alert tone="success">{ok}</Alert>}
      {err && <Alert tone="danger">{err}</Alert>}

      <div className="invoice-design-grid grid gap-4 xl:grid-cols-[minmax(300px,440px)_minmax(0,1fr)]">
        <div className="invoice-design-chrome space-y-4">
          {tab !== "voucher" && can("settings", "edit") ? <DesignToolsSwitches tools={tools} disabled={!ready} onChange={(next) => void saveTools(next)} /> : null}
          <div className="grid grid-cols-3 gap-1 rounded-md border border-border bg-surface p-1 sm:grid-cols-6 xl:grid-cols-3" role="tablist">
            {DESIGN_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`min-h-10 rounded px-2 text-xs font-semibold ${tab === t.id ? "bg-primary text-primary-fg" : "text-muted hover:bg-sunken"}`}
                onClick={() => selectDesignTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {undoOn && tab !== "voucher" ? (
            <UndoBar
              canUndo={history.past.length > 0}
              canRedo={history.future.length > 0}
              onUndo={doUndo}
              onRedo={doRedo}
              onReset={resetTab}
              tabLabel={DESIGN_TABS.find((t) => t.id === tab)?.label || tab}
            />
          ) : null}
          {tab === "voucher" ? (
            <Card className="space-y-4">
              <h2 className="font-semibold">Voucher Print Design</h2>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Voucher type">
                {VOUCHER_LAYOUT_KINDS.map(({ id, label }) => (
                  <Button type="button" key={id} variant={voucherKind === id ? "primary" : "secondary"}
                    aria-pressed={voucherKind === id} disabled={voucherPreviewBusy || savingDocLayouts} onClick={() => {
                      setResetVoucherOn(false);
                      setVoucherNo("");
                      setVoucherPreviewError("");
                      setVoucherScenario("partial");
                      setSimpleReceiptPreview(undefined);
                      setPreviewKind(id);
                    }}>
                    {label}{voucherDrafts[id] ? " • Unsaved" : ""}
                  </Button>
                ))}
              </div>
              <VoucherDesignFields key={voucherKind} kind={voucherKind} design={voucherDesign ?? {}} minimal={voucherMinimal}
                fallback={parsePrintOpts(settings?.invoice_print_opts)} disabled={!can("settings", "edit") || savingDocLayouts} onChange={updateVoucher}
                onMinimalChange={(minimal) => updateVoucher(voucherDesign, minimal)} />
              <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 border-t border-border bg-surface py-3">
                <Button type="button" disabled={voucherSaveDisabled} onClick={saveVoucherDesign}>
                  <Save className="h-4 w-4" /> {savingDocLayouts ? "Saving…" : "Save changes"}
                </Button>
                {voucherDraft && <Button type="button" variant="secondary" disabled={savingDocLayouts} onClick={clearVoucherDraft}>Discard changes</Button>}
                <Button type="button" variant="secondary" disabled={!can("settings", "edit") || savingDocLayouts}
                  onClick={() => setResetVoucherOn(true)}>Reset to default</Button>
              </div>
              {resetVoucherOn && <div role="alert" className="space-y-2 rounded border border-border p-3">
                <p className="text-sm">Load the defaults for this voucher type? Save changes to apply them.</p>
                <div className="flex gap-2">
                  <Button type="button" variant="secondary" onClick={() => setResetVoucherOn(false)}>Cancel</Button>
                  <Button type="button" disabled={savingDocLayouts} onClick={() => {
                    updateVoucher(undefined, false);
                    setResetVoucherOn(false);
                  }}>Load defaults</Button>
                </div>
              </div>}
            </Card>
          ) : tab === "layout" ? (
            <>
              <DocLayoutsCard
                value={docLayouts}
                layouts={INVOICE_LAYOUTS.filter((opt) => !opt.hidden && layoutAllowed(opt.id, indiaBooks, generalBooks)).map((opt) => ({ id: opt.id as InvoiceLayout, label: opt.label }))}
                invoiceLayoutLabel={layoutName(String(settings?.invoice_design || layout))}
                canEdit={can("settings", "edit") && !savingDocLayouts}
                onChange={(next) => void saveDocLayouts(next)}
                realOn={realOn}
                onRealOn={(on) => {
                  setRealOn(on);
                  if (!on) setRealNote("");
                }}
                realBusy={realBusy}
                realNote={realNote}
                onLoadReal={(no) => void loadReal(no)}
              />
              {presetsOn ? (
                <PresetsCard
                  presets={presets}
                  layoutLabel={layoutName}
                  currentLayout={layout}
                  busy={presetBusy}
                  onSaveCurrent={(name) => {
                    try {
                      const list = addPreset(presets, name, layout, currentValues());
                      void savePresets(list, `Saved as "${list[list.length - 1].name}".`);
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : "Could not save the design");
                    }
                  }}
                  onApply={applyPreset}
                  onCopy={(p) => {
                    try {
                      const list = addPreset(presets, `${p.name} copy`, p.layout, p.values);
                      void savePresets(list, `Copied as "${list[list.length - 1].name}".`);
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : "Could not copy");
                    }
                  }}
                  onRename={(p, name) => {
                    const others = presets.filter((x) => x.id !== p.id);
                    const clean = uniquePresetName(name, others);
                    void savePresets(presets.map((x) => (x.id === p.id ? { ...x, name: clean } : x)), `Renamed to "${clean}".`);
                  }}
                  onDelete={(p) => {
                    if (!window.confirm(`Delete the saved design "${p.name}"? The printed invoices do not change.`)) return;
                    void savePresets(presets.filter((x) => x.id !== p.id), `"${p.name}" deleted.`);
                  }}
                  onExport={() => {
                    const blob = new Blob([exportPresetsFile(presets)], { type: "application/json" });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = "SJMR saved invoice designs.json";
                    a.click();
                    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                  }}
                  onImport={(text) => {
                    try {
                      const known = new Set<string>(INVOICE_LAYOUTS.map((l) => String(l.id)));
                      const r = importPresetsFile(text, presets, (l) => known.has(l));
                      if (!r.added) {
                        setErr(r.skipped ? "Nothing was imported: the list is full or the designs in the file are damaged." : "The file has no designs.");
                        return;
                      }
                      void savePresets(r.list, `Imported ${r.added} design${r.added === 1 ? "" : "s"}${r.skipped ? `, ${r.skipped} skipped` : ""}.`);
                    } catch (e) {
                      setErr(e instanceof Error ? e.message : "Could not import");
                    }
                  }}
                />
              ) : null}
              <Card className="space-y-3">
                <h2 className="font-semibold">Invoice layout</h2>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-2">
                  {INVOICE_LAYOUTS.filter((opt) => (!opt.hidden || layout === opt.id) && layoutAllowed(opt.id, indiaBooks, generalBooks)).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className="layout-card"
                      data-active={layout === opt.id && !activeCustom}
                      onClick={() => chooseLayout(opt.id)}
                    >
                      <div className={`layout-mini ${drawnLayout(opt.id)}`} style={{ "--swatch": accent } as CSSProperties}>
                        <div className="layout-mini-bar" />
                        <div className="layout-mini-lines">
                          <i />
                          <i style={{ width: "70%" }} />
                          <i style={{ width: "85%" }} />
                        </div>
                      </div>
                      <div>
                        <div className="text-sm font-medium">{opt.label}</div>
                        <div className="text-[11px] text-muted">{opt.hint}</div>
                      </div>
                    </button>
                  ))}
                  {customs.filter((c) => layoutAllowed(c.base, indiaBooks, generalBooks)).map((c) => (
                    <button key={c.id} type="button" className="layout-card" data-active={activeCustom === c.id} onClick={() => chooseCustom(c.id)}>
                      <div className={`layout-mini ${drawnLayout(c.base)}`} style={{ "--swatch": accent } as CSSProperties}>
                        <div className="layout-mini-bar" />
                        <div className="layout-mini-lines">
                          <i />
                          <i style={{ width: "70%" }} />
                          <i style={{ width: "85%" }} />
                        </div>
                      </div>
                      <div>
                        <div className="text-sm font-medium">{c.name}</div>
                        <div className="text-[11px] text-muted">Added layout · {INVOICE_LAYOUTS.find((l) => l.id === c.base)?.label || c.base}</div>
                      </div>
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-muted">Each layout keeps its own settings.</p>
                {developer ? (
                  <div className="space-y-2 rounded-md border border-line p-2">
                    <div className="text-xs font-semibold">Layout files and added layouts (Admin tools)</div>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="secondary" onClick={exportLayoutFile}>
                        <Download className="h-4 w-4" /> Save layout file
                      </Button>
                      <Button type="button" variant="secondary" onClick={() => fileRef.current?.click()}>
                        <Upload className="h-4 w-4" /> Replace {selectedName ? `"${selectedName}"` : "this layout"} from file
                      </Button>
                      <Button type="button" variant="secondary" onClick={() => addFileRef.current?.click()}>
                        <Upload className="h-4 w-4" /> Add new layout from file
                      </Button>
                      <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" onChange={importLayoutFile} />
                      <input ref={addFileRef} type="file" accept=".json,application/json" className="hidden" onChange={addLayoutFromFile} />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        className="max-w-[14rem]"
                        placeholder="Name for a new layout"
                        maxLength={40}
                        value={newLayoutName}
                        onChange={(e) => setNewLayoutName(e.target.value)}
                      />
                      <Button type="button" variant="secondary" onClick={addLayoutFromCurrent}>
                        New layout from this design
                      </Button>
                      {activeCustom ? (
                        <Button type="button" variant="secondary" onClick={deleteSelectedLayout}>
                          Delete "{selectedName}"
                        </Button>
                      ) : null}
                    </div>
                    <p className="text-[11px] text-muted">
                      Replace changes only the selected layout. Add creates a separate layout and leaves the others as they are.
                    </p>
                  </div>
                ) : null}
              </Card>

              {developer ? (
              <Card className="space-y-3">
                <h2 className="font-semibold">Custom style (template)</h2>
                <p className="text-[11px] text-muted">
                  Optional style tweaks for the {layoutLabel} layout only (no paper, margin or print changes).
                </p>
                <textarea
                  className="min-h-[7rem] w-full rounded-md border border-line bg-white p-2 font-mono text-xs"
                  spellCheck={false}
                  dir="ltr"
                  placeholder={".invoice-bill-name { font-size: 12pt; }\n.invoice-doc-title .invoice-title-en { letter-spacing: .05em; }"}
                  value={customCss}
                  maxLength={CUSTOM_CSS_MAX}
                  onChange={(e) => setCustomCss(e.target.value)}
                />
                {customCss.trim() ? (
                  cssCheck.ok ? (
                    <p className="text-[11px] text-emerald-700">Style accepted ({cssCheck.rules} rule{cssCheck.rules === 1 ? "" : "s"}). Press Save design to keep it.</p>
                  ) : (
                    <Alert tone="danger">{cssCheck.error} The last accepted style stays in use.</Alert>
                  )
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="secondary" onClick={() => cssFileRef.current?.click()}>
                    <Upload className="h-4 w-4" /> Load style file (.css)
                  </Button>
                  <Button type="button" variant="secondary" disabled={!customCss.trim()} onClick={() => setCustomCss("")}>
                    Clear style
                  </Button>
                  <input
                    ref={cssFileRef}
                    type="file"
                    accept=".css,text/css"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      if (file.size > CUSTOM_CSS_MAX * 2) {
                        setErr("This style file is too large.");
                        return;
                      }
                      setErr("");
                      setCustomCss((await file.text()).slice(0, CUSTOM_CSS_MAX));
                    }}
                  />
                </div>
              </Card>
              ) : null}

              {/* Fix 641: a General company prints in English only. Fix 645: unless Arabic is switched on for it here. */}
              {generalBooks ? (
                <Card className="space-y-2" data-general-arabic>
                  <h2 className="font-semibold">Arabic on General documents</h2>
                  <Check
                    checked={settings?.general_arabic === true}
                    onChange={(v) => void saveSettings({ data: { general_arabic: v } }).then(() => refresh())}
                  >
                    Enable Arabic on General documents
                  </Check>
                  <p className="text-xs text-muted">Off: everything prints in English. On: choose English, Arabic or both below.</p>
                </Card>
              ) : null}
              {generalBooks ? <GeneralPrintCard raw={settings?.general_print} onSaved={() => refresh()} /> : null}
              {generalBooks && settings?.general_arabic !== true ? null : <Card className="space-y-3">
                <h2 className="font-semibold">Language / اللغة</h2>
                <div className="grid grid-cols-3 gap-2">
                  {INVOICE_LANGS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className="layout-card items-center py-3"
                      data-active={lang === opt.id}
                      onClick={() => setLang(opt.id)}
                    >
                      <div className="text-sm font-medium">{opt.label}</div>
                      <div className="invoice-ar text-[11px] text-muted" dir="rtl">
                        {opt.labelAr}
                      </div>
                    </button>
                  ))}
                </div>
                <p className="text-xs text-muted">
                  Arabic is used on headings and labels only. Company name, customer, items and amounts stay English.
                </p>
              </Card>}

              <Card className="space-y-2">
                <h2 className="font-semibold">PDF presentation</h2>
                <Check
                  checked={homeOn ? autoPdf : settings?.auto_download_pdf !== false}
                  onChange={(v) => {
                    if (homeOn) {
                      setAutoPdf(v);
                      return;
                    }
                    void saveSettings({ data: { auto_download_pdf: v } }).then(() => refresh());
                  }}
                >
                  Auto-download PDF after save
                  <span className="ms-1 text-[11px] text-muted">(all layouts)</span>
                </Check>
                {["tally", "tally2"].includes(drawnLayout(layout)) ? (
                  <Check
                    checked={showTotalRow}
                    onChange={(v) => {
                      setShowTotalRow(v);
                      if (!homeOn) void saveSettings({ data: { show_tally2_total_row: v } }).then(() => refresh());
                    }}
                  >
                    {generalBooks ? "Show Total Row (Standard / Standard Plus)" : "Show Total Row (Tally VAT / Tally VAT2)"}
                  </Check>
                ) : null}
              </Card>
            </>
          ) : tab === "header" ? (
            <>
              {isGstLayout(layout) ? <GstHeaderCard layout={layout} opts={opts} onView={setGstView} companyName={settings?.company_name} website={settings?.website} /> : (
              <Card className="space-y-2">
                <h2 className="font-semibold">Print content / visibility</h2>
                <p className="text-xs text-muted">These ticks only choose what prints. Change the values in Company profile.</p>
                <p className="pt-1 text-xs font-semibold uppercase tracking-wide text-muted">Company block</p>
                <Check checked={opts.companyName} onChange={(v) => setOpt("companyName", v)}>
                  Company{settings?.company_name ? ` · ${settings.company_name}` : ""}
                </Check>
                <Check checked={opts.logo} onChange={(v) => setOpt("logo", v)}>
                  Company logo
                </Check>
                <Check checked={opts.address} onChange={(v) => setOpt("address", v)}>
                  Address
                </Check>
                <Check checked={opts.phone} onChange={(v) => setOpt("phone", v)}>
                  Phone
                </Check>
                <Check checked={opts.email} onChange={(v) => setOpt("email", v)}>
                  Email
                </Check>
                <Check checked={opts.showWebsite === true} onChange={(v) => setOpt("showWebsite", v)}>
                  Website{settings?.website ? ` · ${settings.website}` : ""}
                  <span className="ms-1 text-[11px] text-muted">(New CW layout · set it in Settings → Company)</span>
                </Check>
                <Check checked={opts.trn} onChange={(v) => setOpt("trn", v)}>
                  {generalBooks ? companyTaxIdLabel() : "VAT TRN"}
                </Check>
                <p className="pt-2 text-xs font-semibold uppercase tracking-wide text-muted">Invoice details</p>
                <Check checked={opts.showPlaceOfSupply === true} onChange={(v) => setOpt("showPlaceOfSupply", v)}>
                  Place of Supply
                  <span className="ms-1 text-[11px] text-muted">
                    {homeOn
                      ? "(prints under the customer details · Save design also turns on Place of Supply under Tax)"
                      : "(prints under the customer details · the invoice\u2019s place from Tax)"}
                  </span>
                </Check>
                <Check checked={opts.showDoNo !== false} onChange={(v) => setOpt("showDoNo", v)}>
                  DO/NO
                  <span className="ms-1 text-[11px] text-muted">(on keeps D/O No where it is now)</span>
                </Check>
                <Check checked={opts.showPoNo !== false} onChange={(v) => setOpt("showPoNo", v)}>
                  PO No
                  <span className="ms-1 text-[11px] text-muted">(under D/O No; the others move up when it is off)</span>
                </Check>
                <Check checked={opts.showTime === true} onChange={(v) => setOpt("showTime", v)}>
                  Time
                  <span className="ms-1 text-[11px] text-muted">(New CW layout · time the invoice was first saved)</span>
                </Check>
                <Check checked={printDueDateOptionOn(opts, settings)} onChange={(v) => setOpt("showDueDate", v)}>
                  Due Date
                  <span className="ms-1 text-[11px] text-muted">(under Date; shows On Receipt when due the same day)</span>
                </Check>
                <p className="pt-2 text-xs font-semibold uppercase tracking-wide text-muted">Extra pages</p>
                <Check checked={opts.repeatHeader} onChange={(v) => setOpt("repeatHeader", v)}>
                  Repeat full invoice header on extra pages (multi-page only)
                </Check>
                <p className="text-[11px] text-muted">
                  On page 2+, show company, logo, bill-to and invoice number again. Off = a thin continuation bar only.
                </p>
              </Card>)}
              <Card className="grid gap-3 sm:grid-cols-2">
                <h2 className="font-semibold sm:col-span-2">Heading sizes</h2>
                <Field label="Company name text size">
                  <Select value={companySize} onChange={(e) => setCompanySize(asTextSize(e.target.value))}>
                    {INVOICE_SIZES.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Tax invoice heading size">
                  <Select value={titleSize} onChange={(e) => setTitleSize(asTextSize(e.target.value))}>
                    {INVOICE_SIZES.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              </Card>
            </>
          ) : tab === "table" ? (
            <Card className="space-y-4">
              <h2 className="font-semibold">Invoice Fields and Columns</h2>
              <p className="text-xs text-muted">
                Show or hide columns. Hidden columns close up.
              </p>
              <div className="flex flex-wrap items-end gap-x-4 gap-y-3" data-item-table-compact>
                <Field label="Font (pt)" className="w-24">
                  <Input
                    type="number"
                    min={7}
                    max={18}
                    step={0.5}
                    value={opts.itemFontPt || sizeToItemPt(size)}
                    onChange={(e) => setOpt("itemFontPt", asFontPt(e.target.value, 11))}
                  />
                </Field>
                {opts.fitNumbers !== false ? (
                  <Field label={`Space (pt, ${FIT_GAP_MIN} to ${FIT_GAP_MAX})`} className="w-28">
                    <GapInput value={opts.numberGapPt ?? null} onCommit={(n) => setOpt("numberGapPt", n)} />
                  </Field>
                ) : null}
                <Field label={`Most rows per page (${MAX_ROWS_MIN} to ${MAX_ROWS_MAX})`} className="w-36">
                  <CheckedNumberInput
                    value={asMaxRows(opts.maxRows)}
                    min={MAX_ROWS_MIN}
                    max={MAX_ROWS_MAX}
                    step={1}
                    blankLabel="Automatic"
                    onCommit={(n) => setOpt("maxRows", asMaxRows(n))}
                  />
                </Field>
                <Field label={`Fewest rows, last page (${MIN_LAST_ROWS_MIN} to ${MIN_LAST_ROWS_MAX})`} className="w-40">
                  <CheckedNumberInput
                    value={asMinLastRows(opts.minLastRows)}
                    min={MIN_LAST_ROWS_MIN}
                    max={MIN_LAST_ROWS_MAX}
                    step={1}
                    blankLabel="3"
                    onCommit={(n) => setOpt("minLastRows", asMinLastRows(n))}
                  />
                </Field>
              </div>
              <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                <Check checked={opts.fitNumbers !== false} onChange={(v) => setOpt("fitNumbers", v)}>
                  Widen number columns to fit big amounts
                </Check>
                <Check checked={expandsTable(layout, opts)} onChange={(v) => setOpt(modernSheet(layout) ? "expandModern" : "expandTable", v)}>
                  Expand item table down to the signature line
                </Check>
                <Check checked={opts.carryForward === true} onChange={(v) => setOpt("carryForward", v)}>
                  Show carried forward / brought forward totals
                </Check>
              </div>
              <details className="rounded-md border border-border px-3 py-2 text-xs text-muted">
                <summary className="cursor-pointer font-medium text-fg">How these settings work</summary>
                <div className="mt-2 space-y-2">
                  <p><b>Widen number columns:</b> a number column grows only when its figure does not fit, and Description gives up exactly that space (never below {DESC_MIN_PCT}% of the table). While ticked, the Width % boxes below are locked; untick it to set widths by hand.</p>
                  <p><b>Space:</b> empty = the layout's own spacing. A number sets the space left and right of the data in every column (0 = touching the lines, 6 = wide); each figure column is then only as wide as its figure plus this space, never narrower than its heading.</p>
                  <p><b>Rows:</b> leave "Most rows" empty and every page is filled to the bottom. The last page keeps at least the set number of rows beside the totals. Carried forward adds "Carried forward" at the foot of each page and "Brought forward" at the top of the next.</p>
                  <p><b>Expand</b> applies to Tax Invoices, Proformas, Quotations, Credit Notes, and Delivery Notes, on every layout; receipts and other vouchers stay compact. Everything here is saved for this layout only.</p>
                </div>
              </details>
              {isGstLayout(layout) ? (
                <GstTableCard layout={layout} opts={opts} onView={setGstView} onHideQtyRate={(on) => setOpt("gstHideQtyRate", on || undefined)} />
              ) : (
                <>
                  {noTax ? <p className="text-xs text-muted">{NO_TAX_NOTE}</p> : null}
                  <HeaderColumns layout={layout} opts={opts} onOpts={setOpts} onWarn={setErr} />
                  <ColumnOrderCard layout={layout} opts={opts} onOpts={setOpts} hsnForced={printForcesHsnColumn("invoice", settings || {})} />
                </>
              )}
              <div className="space-y-3 rounded-md border border-border p-3">
                <label className="flex items-start gap-2 text-sm">
                  <input className="mt-1" type="checkbox" checked={headerOverride} onChange={(e) => setHeaderOverride(e.target.checked)} />
                  <span>
                    <span className="font-medium">Use global item-table header</span>
                    <span className="block text-xs text-muted">Off = the layout's own header. On = these settings on every page.</span>
                  </span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Header font (pt)">
                    <Input
                      type="number"
                      min={6}
                      max={16}
                      value={headerPt}
                      onChange={(e) => {
                        const next = clampHeaderPt(e.target.value);
                        setHeaderPt(next.value);
                        setErr(next.over ? "Maximum header font size is 16pt to ensure invoice layout integrity." : "");
                      }}
                    />
                  </Field>
                  <Field label="Header padding (px)">
                    <Input
                      type="number"
                      min={2}
                      max={15}
                      value={headerPad}
                      onChange={(e) => setHeaderPad(clampHeaderPad(e.target.value))}
                    />
                  </Field>
                  <Field label="Header colour">
                    <Input type="color" value={headerColor} onChange={(e) => setHeaderColor(e.target.value)} />
                  </Field>
                  <Field label="Header text">
                    <Input type="color" value={headerText} onChange={(e) => setHeaderText(e.target.value)} />
                  </Field>
                </div>
                <Button variant="secondary" type="button" onClick={() => {
                  const fresh = freshHeaderPrintOpts();
                  setHeaderOverride(true);
                  setHeaderPt(10);
                  setHeaderPad(2);
                  setHeaderColor("#ffffff");
                  setHeaderText("#000000");
                  setOpts((prev) => ({ ...prev, ...fresh }));
                  setErr("");
                }}>Reset header to default</Button>
              </div>
            </Card>
          ) : tab === "totals" ? (
            <>
              {isGstLayout(layout) ? (
                <Card className="space-y-3">
                  <h2 className="font-semibold">GST invoice</h2>
                  <p className="text-xs text-muted">Print only. The books always keep CGST, SGST and IGST on their own accounts.</p>
                  <Field label="Tax rows in the totals">
                    <Select value={opts.gstTaxDisplay || "expanded"} onChange={(e) => setOpt("gstTaxDisplay", e.target.value === "combined" ? "combined" : "expanded")}>
                      <option value="expanded">Expanded: CGST 9% and SGST 9% as separate rows</option>
                      <option value="combined">Combined: one row, GST 18%</option>
                    </Select>
                  </Field>
                  <Field label="Tax summary by HSN / SAC and rate">
                    <Select
                      value={opts.gstTaxSummary === undefined ? "auto" : opts.gstTaxSummary ? "always" : "never"}
                      onChange={(e) => setOpt("gstTaxSummary", e.target.value === "auto" ? undefined : e.target.value === "always")}
                    >
                      <option value="auto">Only when the bill has more than one rate</option>
                      <option value="always">Always</option>
                      <option value="never">Never</option>
                    </Select>
                  </Field>
                  <Check checked={opts.gstShowQr !== false} onChange={(v) => setOpt("gstShowQr", v)}>
                    UPI QR
                    <span className="ms-1 text-[11px] text-muted">(needs a line like &quot;UPI: name@bank&quot; in Bank details; tax invoices only)</span>
                  </Check>
                  <Field label="Copy label">
                    <Select value={opts.gstCopyLabel === undefined ? GST_COPY_LABELS[0] : opts.gstCopyLabel} onChange={(e) => setOpt("gstCopyLabel", e.target.value)}>
                      {GST_COPY_LABELS.map((label) => <option key={label} value={label}>{label}</option>)}
                      <option value="">None</option>
                    </Select>
                  </Field>
                  <Field label="Print copies (tax invoices)">
                    <Select value={opts.gstCopySet || "single"} onChange={(e) => setOpt("gstCopySet", e.target.value === "two" ? "two" : e.target.value === "three" ? "three" : undefined)}>
                      <option value="single">One copy (uses the Copy label above)</option>
                      <option value="two">Two copies: original for recipient, duplicate for transporter</option>
                      <option value="three">Three copies: original, duplicate for transporter, triplicate for supplier</option>
                    </Select>
                  </Field>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={opts.gstEwaySheet === true} onChange={(e) => setOpt("gstEwaySheet", e.target.checked ? true : undefined)} />
                    Print the e-way bill sheet after the first copy (invoices that have an e-way bill)
                  </label>
                  <Field label="Declaration / terms">
                    <textarea
                      className="min-h-20 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
                      maxLength={600}
                      placeholder="Leave empty for the standard declaration"
                      value={opts.gstDeclaration || ""}
                      onChange={(e) => setOpt("gstDeclaration", e.target.value)}
                    />
                  </Field>
                </Card>
              ) : null}
              {isGstLayout(layout) ? <GstTotalsCard layout={layout} opts={opts} onView={setGstView} discountOn={salesDiscount} /> : (<>
              <Card className="space-y-2">
                <h2 className="font-semibold">Totals & words</h2>
                {/* Fix 682: sales discount is set under Settings > Sales & Purchases; here it is shown read-only. */}
                <p className="text-sm" data-discount-readonly>
                  Discount: <span className="font-medium">{salesDiscount ? "On" : "Off"}</span>
                  <span className="ms-1 text-[11px] text-muted">(edit in <Link to="/settings" hash="sales" className="text-primary">Settings › Sales &amp; purchases</Link>)</span>
                </p>
                {modernSheet(layout) === "lines" ? (
                  <Check checked={opts.showTotalTop !== false} onChange={(v) => setOpt("showTotalTop", v)}>
                    Large total at the top
                  </Check>
                ) : null}
                <Check checked={fieldFlags.subtotal} onChange={(v) => setOpt("showSubtotal", v)}>
                  Subtotal
                </Check>
                {noTax ? <p className="text-xs text-muted">{NO_TAX_NOTE}</p> : null}
                <Check checked={fieldFlags.taxable} onChange={(v) => setOpt("showTaxable", v)}>
                  Taxable
                </Check>
                <Check checked={fieldFlags.vatTotal} onChange={(v) => setOpt("showVatTotal", v)}>
                  {generalBooks ? `${taxNameOf()} (totals)` : "VAT 5% (totals)"}
                </Check>
                <Check checked disabled onChange={() => undefined}>
                  Total
                  <span className="ms-1 text-[11px] text-muted">(always on)</span>
                </Check>
                <Check checked={fieldFlags.words} onChange={(v) => setOpt("showWords", v)}>
                  Amount in Words
                </Check>
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <Field label="Totals font (pt)">
                    <Input
                      type="number"
                      min={7}
                      max={18}
                      step={0.5}
                      value={opts.totalsFontPt || sizeToTotalsPt(size)}
                      onChange={(e) => setOpt("totalsFontPt", asFontPt(e.target.value, 12))}
                    />
                  </Field>
                </div>
              </Card>
              <Card className="space-y-2">
                <h2 className="font-semibold">Terms & bank</h2>
                <Check checked={opts.terms} onChange={(v) => setOpt("terms", v)}>
                  Payment Terms
                </Check>
                <Check checked={opts.notes} onChange={(v) => setOpt("notes", v)}>
                  Bank Details
                </Check>
              </Card>
              </>)}
              <PaidStampCard value={opts.paidStamp || PAID_DEFAULTS} shown={paidStampShown(opts, settings)} arabicLayout={!generalBooks && !indiaBooks && lang !== "en"} onChange={(next) => setOpt("paidStamp", next)} />
              <Card className="space-y-2">
                <h2 className="font-semibold">Currency</h2>
                <p className="text-sm">
                  <span className="inline-flex items-center gap-2 font-semibold">
                    <CurrencyMark mark={currencyMarkUrl(settings?.currency_symbol, settings?.currency)} imageClass="inline-block h-4 w-auto" textClass="" />
                    {currencyName(settings?.currency) || settings?.currency}
                  </span>
                </p>
                <p className="text-xs text-muted">Currency symbol and decimals: Settings → Currency & financial year.</p>
              </Card>
              <Card className="space-y-1" data-round-off-link>
                <h2 className="font-semibold">Round off</h2>
                <p className="text-sm text-muted">Round off posts to an account, so it is set in one place: <Link to="/settings" hash="tax" className="text-primary">Settings › Tax</Link>.</p>
              </Card>
            </>
          ) : tab === "sign" ? (
            <>
              {isGstLayout(layout) ? <GstSignCard layout={layout} opts={opts} onView={setGstView} /> : (
              <Card className="space-y-2">
                <h2 className="font-semibold">Signature boxes</h2>
                <Check checked={opts.signCustomer} onChange={(v) => setOpt("signCustomer", v)}>
                  Customer signature
                </Check>
                {opts.signCustomer ? (
                  <div className="grid grid-cols-2 gap-2 rounded-md border border-border bg-sunken/50 p-2">
                    <Field label="Customer signature label" className="col-span-2">
                      <Input value={opts.custSignText} onChange={(e) => setOpt("custSignText", e.target.value)} placeholder="Customer Signature" />
                    </Field>
                    <Field label="Left / Right (mm)">
                      <MmInput value={opts.custSignX} onChange={(n) => setOpt("custSignX", n)} />
                    </Field>
                    <Field label="Up / Down (mm)">
                      <MmInput value={opts.custSignY} onChange={(n) => setOpt("custSignY", n)} />
                    </Field>
                  </div>
                ) : null}
                <Check checked={opts.signCompany} onChange={(v) => setOpt("signCompany", v)}>
                  Authorized signature
                </Check>
                {opts.signCompany ? (
                  <div className="grid grid-cols-2 gap-2 rounded-md border border-border bg-sunken/50 p-2">
                    <Field label="Authorized signature label" className="col-span-2">
                      <Input value={opts.signText} onChange={(e) => setOpt("signText", e.target.value)} placeholder="Authorized Signature" />
                    </Field>
                    <Field label="Left / Right (mm)">
                      <MmInput value={opts.signX} onChange={(n) => setOpt("signX", n)} />
                    </Field>
                    <Field label="Up / Down (mm)">
                      <MmInput value={opts.signY} onChange={(n) => setOpt("signY", n)} />
                    </Field>
                  </div>
                ) : null}
                <p className="text-[11px] text-muted">+ right / + up. − left / − down. Live preview on the right.</p>
                <Check checked={opts.received} onChange={(v) => setOpt("received", v)}>
                  Received by
                </Check>
                <Check checked={opts.delivered} onChange={(v) => setOpt("delivered", v)}>
                  Delivered by
                </Check>
              </Card>)}
              <Card className="space-y-2">
                <h2 className="font-semibold">When an invoice has more than one page</h2>
                <Check checked={opts.sigLastOnly !== false} onChange={(v) => setOpt("sigLastOnly", v)}>
                  Signature boxes on the last page only
                </Check>
                <Check checked={opts.stampLastOnly !== false} onChange={(v) => setOpt("stampLastOnly", v)}>
                  Company stamp and signature image on the last page only
                </Check>
                <p className="text-[11px] text-muted">
                  On = pages before the last print no signatures or stamp. Off = on every page.
                </p>
              </Card>
              <Card className="space-y-3">
                <h2 className="font-semibold">Stamp & signature images</h2>
                <Check checked={showStamp} onChange={setShowStamp}>
                  Company stamp
                </Check>
                <MarkPanel
                  title="Stamp"
                  image={stampUrl}
                  onImage={setStampUrl}
                  x={stampOff}
                  y={stampOffY}
                  size={stampPt}
                  onX={setStampOff}
                  onY={setStampOffY}
                  onSize={setStampPt}
                />
                <MarkPanel
                  title="Signature"
                  image={signUrl}
                  onImage={setSignUrl}
                  x={signOff}
                  y={signOffY}
                  size={signPt}
                  onX={setSignOff}
                  onY={setSignOffY}
                  onSize={setSignPt}
                />
                <p className="text-[11px] text-muted">Images are shared; size and position are saved per layout (height 20 to 200 pt).</p>
              </Card>
            </>
          ) : (
            <>
              <Card className="space-y-3">
                <h2 className="font-semibold">Colour</h2>
                <p className="text-xs text-muted">Used on table headers and lines. The TAX INVOICE heading stays black.</p>
                <div className="flex flex-wrap items-center gap-2">
                  {INVOICE_ACCENTS.map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      className="swatch-btn"
                      data-active={accent === c.hex}
                      style={{ background: c.hex }}
                      aria-label={c.label}
                      title={c.label}
                      onClick={() => setAccent(c.hex)}
                    />
                  ))}
                  <label className="relative inline-flex h-11 w-11 overflow-hidden rounded-full border border-border">
                    <input
                      type="color"
                      value={accent}
                      onChange={(e) => setAccent(e.target.value)}
                      className="absolute inset-0 cursor-pointer opacity-0"
                      aria-label="Custom colour"
                    />
                    <span className="block h-full w-full" style={{ background: accent }} />
                  </label>
                </div>
                <p className="font-mono text-xs text-muted">{accent}</p>
              </Card>
              <Card className="grid gap-3 sm:grid-cols-2">
                <h2 className="font-semibold sm:col-span-2">Page setup</h2>
                <Field label="Paper size">
                  <Select value="A4" disabled>
                    <option>A4</option>
                  </Select>
                </Field>
                <Field label="Orientation">
                  <Select value="Portrait" disabled>
                    <option>Portrait</option>
                  </Select>
                </Field>
                <Field label="Extra space on top of PDF (mm)" className="sm:col-span-2">
                  <Input
                    type="number"
                    min={0}
                    max={40}
                    value={topMm}
                    onChange={(e) => setTopMm(asTopMm(e.target.value))}
                  />
                </Field>
                <Check checked={opts.original} onChange={(v) => setOpt("original", v)}>
                  Print Original mark
                </Check>
                <Field label={`Border thickness (mm, ${BORDER_MM_MIN.toFixed(2)} to ${BORDER_MM_MAX.toFixed(2)})`} className="sm:col-span-2">
                  <CheckedNumberInput
                    value={asBorderMm(opts.borderMm)}
                    min={BORDER_MM_MIN}
                    max={BORDER_MM_MAX}
                    step={0.05}
                    onCommit={(n) => setOpt("borderMm", n > 0 ? asBorderMm(n) : BORDER_MM_DEFAULT)}
                  />
                  <span className="mt-1 block text-[11px] text-muted">
                    One line thickness for this layout (standard {BORDER_MM_DEFAULT.toFixed(2)} mm).
                    <b className="ms-1">Prints as {borderPrintedMm(opts.borderMm).toFixed(2)} mm</b> (steps 0.26, 0.53, 0.79, 1.06).
                  </span>
                </Field>
              </Card>
              {previewKind !== "invoice" ? (
                <p role="note" className="rounded border border-border p-2 text-xs text-muted">
                  Receipt and payment vouchers use the margins, letterhead paper, fonts and footer line below and the accent colour. The
                  other page settings above apply to invoices only.
                </p>
              ) : null}
              <PageExtrasCard value={parsePageExtras(opts.pageExtras)} onChange={(next) => setOpt("pageExtras", next)} />
            </>
          )}
        </div>

        <div className="xl:sticky xl:top-2 xl:max-h-[calc(100vh-1rem)] xl:self-start xl:overflow-y-auto" data-design-preview>
          <div className="invoice-design-chrome mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm text-muted">
              Live A4 preview
              {previewPageCount ? (
                <span className="ms-2 font-medium text-fg">
                  {previewPageCount} page{previewPageCount === 1 ? "" : "s"}{tab === "voucher" ? "" : " · same as Print / PDF"}
                </span>
              ) : null}
            </div>
            {tab !== "voucher" && <Select aria-label="Preview document type" value={previewKind}
              onChange={(e) => {
                const value = e.target.value;
                setPreviewKind(value === "receipt" || value === "payment" ? value : "invoice");
              }}>
              <option value="invoice">Invoice</option>
              {VOUCHER_LAYOUT_KINDS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </Select>}
            <div className="flex rounded-md border border-border bg-surface p-0.5 text-xs" role="group" aria-label="Preview size">
              <button type="button" aria-pressed={previewFit === "page"} className={`rounded px-2.5 py-1 ${previewFit === "page" ? "bg-ink text-ink-fg" : "text-muted hover:bg-sunken"}`} onClick={() => choosePreviewFit("page")}>
                Whole page
              </button>
              <button type="button" aria-pressed={previewFit === "width"} className={`rounded px-2.5 py-1 ${previewFit === "width" ? "bg-ink text-ink-fg" : "text-muted hover:bg-sunken"}`} onClick={() => choosePreviewFit("width")}>
                Fit width
              </button>
            </div>
            {previewKind === "invoice" && <div className="flex rounded-md border border-border bg-surface p-0.5 text-xs">
              <button
                type="button"
                className={`rounded px-2.5 py-1 ${sampleLength === "short" ? "bg-ink text-ink-fg" : "text-muted hover:bg-sunken"}`}
                onClick={() => setSampleLength("short")}
              >
                Short (1 page)
              </button>
              <button
                type="button"
                className={`rounded px-2.5 py-1 ${sampleLength === "long" ? "bg-ink text-ink-fg" : "text-muted hover:bg-sunken"}`}
                onClick={() => setSampleLength("long")}
              >
                Long (multi-page)
              </button>
            </div>}
          </div>
          {tab === "voucher" && <Card className="invoice-design-chrome mb-2 space-y-3">
            <p role="status" className="text-sm">
              <span className="font-semibold">{realVouchers[voucherKind] ? sample.no : `Sample ${sample.no}`}</span>
              <span className="text-muted"> · {voucherDraft ? "Unsaved design" : "Saved design"}</span>
              {voucherDraft && <span className="block text-xs text-muted">Print and PDF use the saved design until you save these changes.</span>}
            </p>
            {!realVouchers[voucherKind] && <Field label="Sample voucher">
              <Select value={voucherScenario} onChange={(e) => {
                const next = e.target.value;
                setVoucherScenario(next === "full" || next === "account" || next === "discount" ? next : "partial");
                setSimpleReceiptPreview(undefined);
              }}>
                <option value="partial">Partial payment</option>
                <option value="full">Fully paid</option>
                <option value="account">Paid on account</option>
                {voucherKind === "receipt" && <option value="discount">Receipt with settlement discount</option>}
              </Select>
            </Field>}
            <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => {
              e.preventDefault();
              void loadVoucherPreview();
            }}>
              <Field label="Saved voucher number">
                <Input value={voucherNo} maxLength={60} placeholder={voucherKind === "receipt" ? "RV number" : "PV number"}
                  onChange={(e) => setVoucherNo(e.target.value)} />
              </Field>
              <Button type="submit" variant="secondary" disabled={!voucherNo.trim() || voucherPreviewBusy || savingDocLayouts}>{voucherPreviewBusy ? "Opening…" : "Preview saved"}</Button>
              {realVouchers[voucherKind] && <Button type="button" variant="secondary" disabled={voucherPreviewBusy || savingDocLayouts} onClick={() => {
                setRealVouchers((docs) => ({ ...docs, [voucherKind]: undefined }));
                setVoucherPreviewError("");
                setSimpleReceiptPreview(undefined);
              }}>Use sample</Button>}
            </form>
            {voucherPreviewError && <p role="alert" className="text-sm text-danger">{voucherPreviewError}</p>}
            {voucherKind === "receipt" && sample.discount > 0 && <Check checked={sample.voucher?.simple === true}
              onChange={setSimpleReceiptPreview}>
              Preview Simple Receipt
            </Check>}
          </Card>}
          {settingsForPreview ? (
            <>
              <div className="invoice-print-source">
                <PrintSheet key={`print-${layout}-${lang}-${size}-${sampleLength}`} kind={previewKind} settings={settingsForPreview} doc={sample} />
              </div>
              <PreviewFrame pageCount={previewPageCount} fit={previewFit}>
                <PrintSheet key={`view-${layout}-${lang}-${size}-${sampleLength}`} kind={previewKind} settings={settingsForPreview} doc={sample} />
              </PreviewFrame>
            </>
          ) : (
            <Card className="text-sm text-muted">Opening the books…</Card>
          )}
        </div>
      </div>
    </div>
  );
}

/** Fix 641: a General company's tax columns carry its own tax name in the column list. */
const NO_TAX_NOTE = "This company has no tax, so the tax parts are not printed. An older document that was saved with tax still prints them.";

function rowName(name: string): string {
  return activeRegime() === "GEN" ? name.replace(/^VAT\b/, taxNameOf()) : name;
}

const HEADER_ROWS: { id: "sn" | "partNo" | "desc" | "qty" | "unit" | "unitPrice" | "amount" | "vatPct" | "vat" | "totalAmount"; flag?: "colSn" | "colPartNo" | "colQty" | "colUnit" | "colUnitPrice" | "colAmount" | "colVatPct" | "colVat" | "colTotalAmount"; name: string }[] = [
  { id: "sn", flag: "colSn", name: "#" },
  { id: "partNo", flag: "colPartNo", name: "Part No." },
  { id: "desc", name: "Description" },
  { id: "qty", flag: "colQty", name: "Qty" },
  { id: "unit", flag: "colUnit", name: "Unit" },
  { id: "unitPrice", flag: "colUnitPrice", name: "Rate" },
  { id: "amount", flag: "colAmount", name: "NET" },
  { id: "vatPct", flag: "colVatPct", name: "VAT %" },
  { id: "vat", flag: "colVat", name: "VAT" },
  { id: "totalAmount", flag: "colTotalAmount", name: "GROSS" },
];

function HeaderColumns({ layout, opts, onOpts, onWarn }: { layout: InvoiceLayout; opts: InvoicePrintOpts; onOpts: (next: InvoicePrintOpts) => void; onWarn: (msg: string) => void }) {
  const visible = invoiceTableCols(layout, opts);
  const widths = columnWidths(visible, opts.headerWidths);
  const [draft, setDraft] = useState<Partial<Record<string, string>>>({});
  const setLabel = (id: (typeof HEADER_ROWS)[number]["id"], side: "en" | "ar", value: string) => {
    const headerLabels: HeaderLabels = { ...(opts.headerLabels || {}) };
    headerLabels[id] = { ...(headerLabels[id] || {}), [side]: value.slice(0, 40) };
    onOpts({ ...opts, headerLabels });
  };
  const commitWidth = (id: (typeof HEADER_ROWS)[number]["id"], raw: string) => {
    setDraft((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (!visible.includes(id) || opts.fitNumbers !== false) return;
    const text = raw.trim();
    const n = Number(text);
    if (!text || !Number.isFinite(n) || n <= 0 || n < 5 || n > 100) {
      if (text) onWarn("Width must be from 5 to 80. The last valid width was kept.");
      return;
    }
    onWarn("");
    onOpts({ ...opts, headerWidths: setColumnWidth(visible, widths, id, n) });
  };
  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted">Item table columns</p>
      {opts.fitNumbers !== false ? (
        <p className="rounded-md border border-border bg-surface px-2 py-1.5 text-xs text-muted" data-fit-lock>
          Width % is locked: "Widen number columns to fit big amounts" is ticked, so the number columns size themselves. Untick it to type widths.
        </p>
      ) : null}
      <p className="text-xs text-muted">Headings only. Empty = placeholder. A width change moves only that column and Description (total stays 100%).</p>
      <div className="overflow-x-auto sjmr-zone-b">
        <div className="min-w-0 space-y-1" data-col-list>
          <div className="grid grid-cols-[minmax(0,1fr)_4.5rem] gap-2 px-2 text-[10px] font-semibold uppercase tracking-wide text-muted">
            <span>Column · English / Arabic heading</span>
            <span>Width %</span>
          </div>
          {HEADER_ROWS.map((row) => {
            const labels = opts.headerLabels?.[row.id];
            const fallback = defaultHeaderLabel(row.id);
            const shown = visible.includes(row.id);
            return (
              <div key={row.id} className="grid grid-cols-[minmax(0,1fr)_4.5rem] items-center gap-x-2 gap-y-1 rounded-md border border-border bg-surface px-2 py-1">
                <label className="flex min-w-0 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    aria-label={`Show ${rowName(row.name)}`}
                    checked={row.flag ? (row.id === "sn" ? opts.colSn !== false : shown) : true}
                    disabled={!row.flag}
                    onChange={(e) => {
                      if (!row.flag) return;
                      const nextOpts = { ...opts, [row.flag]: e.target.checked };
                      const nextVisible = invoiceTableCols(layout, nextOpts);
                      onOpts({ ...nextOpts, headerWidths: widthsForVisible(nextVisible, widths, e.target.checked ? row.id : undefined) });
                    }}
                  />
                  <span className="truncate font-medium">{rowName(row.name)}</span>
                </label>
                <Input
                  aria-label={`${row.name} width percent`}
                  type="number"
                  min={5}
                  max={80}
                  value={draft[row.id] !== undefined ? draft[row.id] : shown ? widths[row.id] ?? "" : ""}
                  disabled={!shown || opts.fitNumbers !== false}
                  className={`h-8 px-2 text-xs ${shown && opts.fitNumbers !== false ? "cursor-not-allowed bg-sunken text-muted opacity-70" : ""}`}
                  onChange={(e) => setDraft((prev) => ({ ...prev, [row.id]: e.target.value }))}
                  onBlur={(e) => commitWidth(row.id, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                  }}
                />
                <div className="col-span-2 grid grid-cols-2 gap-2">
                  <Input aria-label={`${row.name} English label`} dir="ltr" className="h-8 px-2 text-xs" placeholder={fallback.en} value={labels?.en || ""} onChange={(e) => setLabel(row.id, "en", e.target.value)} />
                  <Input aria-label={`${row.name} Arabic label`} dir="rtl" className="h-8 px-2 text-right text-xs" placeholder={fallback.ar} value={labels?.ar || ""} onChange={(e) => setLabel(row.id, "ar", e.target.value)} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Fix 436b: the pad nudges the mark by a small step (it used to jump to the far edge); the centre puts it back to 0, 0. */
const MARK_CELLS: Array<{ dx: number; dy: number; label: string; name: string }> = [
  { dx: -1, dy: 1, label: "↖", name: "left and up" },
  { dx: 0, dy: 1, label: "↑", name: "up" },
  { dx: 1, dy: 1, label: "↗", name: "right and up" },
  { dx: -1, dy: 0, label: "←", name: "left" },
  { dx: 0, dy: 0, label: "●", name: "back to the standard place" },
  { dx: 1, dy: 0, label: "→", name: "right" },
  { dx: -1, dy: -1, label: "↙", name: "left and down" },
  { dx: 0, dy: -1, label: "↓", name: "down" },
  { dx: 1, dy: -1, label: "↘", name: "right and down" },
];
const MARK_STEPS = [1, 5, 10] as const;

/** The new place after one press: a step in the arrow's direction (Shift = 10 times), the centre = 0, 0. Always inside the limits. */
function nudgeMark(x: number, y: number, cell: { dx: number; dy: number }, step: number, big = false): { x: number; y: number } {
  if (cell.dx === 0 && cell.dy === 0) return { x: 0, y: 0 };
  const by = step * (big ? 10 : 1);
  return { x: clampOffsetPt(x + cell.dx * by), y: clampOffsetYPt(y + cell.dy * by) };
}

function MarkPanel({
  title, image, onImage, x, y, size, onX, onY, onSize,
}: {
  title: string;
  image: string | null;
  onImage: (url: string | null) => void;
  x: number;
  y: number;
  size: number;
  onX: (n: number) => void;
  onY: (n: number) => void;
  onSize: (n: number) => void;
}) {
  const [step, setStep] = useState<number>(1);
  const sizeFallback = title === "Stamp" ? STAMP_DEFAULT_PT : SIGN_DEFAULT_PT;
  const atStart = x === 0 && y === 0;
  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <h3 className="font-semibold">{title}</h3>
      <ImageUpload label="Image" preserveAlpha value={image} onChange={(url) => onImage(url || null)} />
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid w-40 grid-cols-3 gap-1">
          {MARK_CELLS.map((cell) => {
            const centre = cell.dx === 0 && cell.dy === 0;
            const on = centre && atStart;
            return (
              <button
                key={cell.label}
                type="button"
                className={`h-9 rounded border text-sm ${on ? "border-primary bg-primary text-primary-fg" : "border-border bg-surface hover:bg-sunken"}`}
                onClick={(e) => {
                  const next = nudgeMark(x, y, cell, step, e.shiftKey);
                  onX(next.x);
                  onY(next.y);
                }}
                aria-label={`${title} ${cell.name}`}
                title={centre ? "Back to the standard place (0, 0)" : `Move ${cell.name} by ${step} pt (Shift: ${step * 10} pt)`}
              >
                {cell.label}
              </button>
            );
          })}
        </div>
        <div className="space-y-1 text-xs">
          <span className="block text-muted">Step</span>
          <div className="flex rounded-md border border-border bg-surface p-0.5">
            {MARK_STEPS.map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={step === n}
                className={`rounded px-2 py-1 ${step === n ? "bg-ink text-ink-fg" : "text-muted hover:bg-sunken"}`}
                onClick={() => setStep(n)}
              >
                {n} pt
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_auto]">
        <Field label="Horizontal (pt)">
          <Input type="number" min={-150} max={150} step={1} value={x} onChange={(e) => { const n = Math.round(Number(e.target.value)); if (Number.isFinite(n)) onX(n); }} onBlur={() => onX(clampOffsetPt(x))} />
        </Field>
        <Field label="Vertical (pt)">
          <Input type="number" min={-100} max={100} step={1} value={y} onChange={(e) => { const n = Math.round(Number(e.target.value)); if (Number.isFinite(n)) onY(n); }} onBlur={() => onY(clampOffsetYPt(y))} />
        </Field>
        <Field label="Size (pt)">
          <div className="flex items-center gap-1">
            <Button type="button" variant="secondary" className="min-w-9 px-0" onClick={() => onSize(clampMarkPt(size - 1, sizeFallback))}>−</Button>
            <Input type="number" min={20} max={200} step={1} className="w-16 min-w-16 px-1 text-center" aria-label={`${title} size (pt)`} value={size} onChange={(e) => { const n = Math.round(Number(e.target.value)); if (Number.isFinite(n)) onSize(n); }} onBlur={() => onSize(clampMarkPt(size, sizeFallback))} />
            <Button type="button" variant="secondary" className="min-w-9 px-0" onClick={() => onSize(clampMarkPt(size + 1, sizeFallback))}>+</Button>
          </div>
        </Field>
      </div>
      <p className="text-[11px] text-muted">Each arrow moves the {title.toLowerCase()} by the step (Shift+click: 10 times). The centre dot puts it back to the standard place. + right, + up. Horizontal −150 to 150, vertical −100 to 100.</p>
    </div>
  );
}
