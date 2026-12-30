import { customerPrices } from "@/lib/server/price-lists";
import { listPriceFor } from "@/lib/price-lists";
import { partyAddress, partyPhones } from "@/lib/party-contact";
import { PaidCheckbox } from "@/components/paid-checkbox";
import { rememberPaidPayment } from "@/lib/paid-payment";
import { boundCompany } from "@/lib/company-binding";
import { quotationReference, linkedSourceLine } from "@/lib/quotation-reference";
import { QuotationProfessionalForm } from "./quotation-professional-form";
import { quotationDetails, quotationReviewFields, type QuotationDetails } from "@/lib/quotation";
import { exportQuotation } from "@/lib/quotation-export";
import { masterCreatePath } from "@/lib/party-details";
import { lineTicket, listenItemForLine, serviceCreatePath } from "@/lib/service-item";
import { holdSaveNote, provisionalNote, takeSaveNote } from "@/lib/uncosted-note";
import { Link, useNavigate } from "@tanstack/react-router";
import { List, MoreHorizontal, Palette, Plus, Printer, Save, Trash2, X } from "lucide-react";
import { irnFile } from "@/lib/server/gst-returns";
import { downloadTextFile } from "@/lib/download-text";
import { EwayFilePanel } from "@/components/eway-file-panel";
import { EInvoicePanel, makeEInvoiceFile, useEInvoiceOn } from "@/components/einvoice-button";
import { GstPortalBox } from "@/components/gst-portal-box";
import { activeCurrency, formatAmount } from "@/lib/amount-format";
import { packFeatures } from "@/lib/tax/party-tax";
import { activeRegime, generalTax, noTaxCompany, taxNameOf } from "@/lib/tax/meta";
import { TaxLineExplain, taxSourceWord } from "@/components/tax-line-explain";
import { genInclStart } from "@/lib/gen-doc-rules";
import { GstExtraFields } from "@/components/gst-extra-fields";
import { emptyGstExtra, gstExtraProblem, hasGstExtra, normalizeGstExtra, type GstExtra } from "@/lib/gst-extra";
import { getGstExtra, saveGstExtra } from "@/lib/server/gst-extra";
import { FOREIGN_PLACE_ID, SUPPLY_LABELS, isExportSupply, isWithoutPayment, normalizeSupplyType } from "@/lib/tax/packs/in/export-supply";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { customersStamp, listCustomers, listItems } from "@/lib/server/masters";
import { mergeById, pickerLoadIds } from "@/lib/perf-guard";
import { partyItemIds } from "@/lib/server/price-memory";
import { emptyItemList, partyItemsOn } from "@/lib/party-items";
import { balanceText, partyListsOn } from "@/lib/party-lists";
import { getInvoice, getProforma, invoiceCopySource, saveInvoice, saveProforma } from "@/lib/server/sales";
import { getQuotation, listOpenProformas, listOpenQuotations, saveQuotation } from "@/lib/server/quotes";
import { nid } from "@/lib/ids";
import { money, money4 } from "@/lib/money";
import { isImmediatePay } from "@/lib/vat";
import { commitIncl, inclGrossLine, inclKeepsGross, inclLineAmount, netFromGross, openedInclLine, rateShown, toggleIncl } from "@/lib/incl-vat";
import { documentVat, kindForRate, legacyTaxRateId, vatOptionLabel } from "@/lib/tax-options";
import { formatVatPercent } from "@/lib/tax-rates";
import { lineTaxDefault, listTaxRates, type TaxRateRow } from "@/lib/server/tax-rates";
import { listPlaces, type PlaceRow } from "@/lib/server/places";
import { parsePrintOpts } from "@/lib/invoice-theme";
import { spellNumber } from "@/lib/spell-number";
import { formatCurrency, localTodayISO } from "@/lib/utils";
import { MoneySelect } from "@/components/money-accounts";
import { useApp } from "@/lib/use-app";
import { isManualNumbering } from "@/lib/voucher-no";
import { NextDocHint } from "@/components/next-doc-hint";
import { storeCommittedDetail } from "@/lib/doc-refresh-client";
import { DOC_CHANGED_ELSEWHERE, SAVED_REFRESH_FAILED, shouldAdoptCommitted } from "@/lib/doc-refresh";
import { Alert, Button, Card, Field, Input, Select, Textarea } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { AddServiceItem } from "@/components/add-service-item";
import { salesDisplayName } from "@/lib/item-catalog";
import { defaultUnitFor, lineStockFactor, masterPriceForUnit, switchKeepingPhysical } from "@/lib/item-units";
import { LineUnitSelect } from "@/components/line-unit";
import { generateDocumentPdf } from "@/lib/pdf-service";
import { appendWhatsAppNote, queuePostedWhatsApp } from "@/lib/whatsapp-client";
import { WhatsAppSendButton, WhatsAppSendMeButton } from "@/components/whatsapp-send";
import { openPrintPreview } from "@/lib/print-preview";
import { registerDocumentActions, registerSaveHandler } from "@/lib/shortcuts";
import { PriceMemoryPanel, takePriceLoad, type PriceLoad } from "@/components/price-memory";
import { latestCustomerPrice } from "@/lib/server/price-memory";
import { SaveWarnDialog } from "@/components/save-warn-dialog";
import { typedLikeStockItems, typedLineWarning } from "@/lib/typed-lines";
import { typedLinesMessage } from "@/lib/einvoice-lines";

import { ExtraBox } from "@/components/extra-box";
import { useConfirmDialog } from "@/components/confirm-dialog";
import { JobSelect, useJobChoices } from "@/components/job-picker";
import { invoiceJobOptions, invoiceJobsAfterCustomerChange } from "@/lib/job-engine";
import { suggestLineIncome } from "@/lib/income-accounts";
import { parseJobSettings } from "@/lib/job-settings";
import { listPostableAccounts } from "@/lib/server/income-accounts";
import { AccountPicker, type AccountChoice } from "@/components/account-picker";
import { DocumentRoundOff } from "@/components/round-off-panel";
import { normalizeRoundOffPolicy, resolveDocumentRoundOff } from "@/lib/round-off";
import { allocateLineVat } from "@/lib/vat-allocate";
import { useSaveGate } from "@/lib/save-hold";
import { openAppPath } from "@/lib/doc-window";
import { NewDocButton } from "@/components/new-doc-button";
import { locationKeepingChild } from "@/lib/ui-prefs";
import { INVOICE_PLACE_REQUIRED, invoicePlaceFromCustomer } from "@/lib/places";
import { useNextDocNo } from "@/components/next-doc-hint";
import { linesFromInvoiceCopy, meaningfulInvoiceItems } from "@/lib/invoice-copy";
import { filledCount, useFormClassic } from "@/lib/form-layout";
import { clearSalesDraft, readSalesDraft, stashSalesDraft } from "@/lib/sales-draft";
import { bypassNextNavigationGuard, registerUnsaved } from "@/lib/unsaved";
import { formTax, inclusiveSplit } from "@/lib/gen-form-tax";
import { NO_EXEMPT_RATE, exemptRateOf, taxFreeOn, taxFreeWord } from "@/lib/tax-free";
import { CopyLastInvoice } from "@/components/copy-last-invoice";
import { useIsPhone } from "@/components/phone-list";
import { LineFacts, PartyRow, useSaleFacts } from "@/components/sale-facts";
import { creditState, shortOf } from "@/lib/sale-facts";
import { standardTaxRatePct } from "@/lib/tax/accounts";
import { dueDateFor } from "@/lib/payment-terms";

/** Wording of the open company's tax on screen: VAT for the UAE, GST for India. */
// Fix 639: a General company names its own tax.
const taxWord = () => (activeRegime() === "GEN" ? taxNameOf() : packFeatures("").partyState ? "GST" : "VAT");

export type Line = {
  id: string;
  itemId?: string | null;
  description: string;
  extraDesc?: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  vatAmount: number;
  priceIncludesVat?: boolean;
  /** Fix 217, screen only: the Rate column tick is on (the rate shown is already without VAT). */
  inclTick?: boolean;
  /** Fix 217, screen only: a VAT-inclusive price was typed and is converted when the Rate box is left. */
  inclDirty?: boolean;
  /** Fix 487: the saved rate incl. VAT (from the server); the form shows it in the Rate box with the tick on. */
  unitPriceIncl?: number | null;
  jobId?: string;
  incomeAccount?: string;
  incomeSource?: string;
  incomeExplicit?: boolean;
  incomeSnapshot?: boolean;
  taxRateId?: string;
  taxManual?: boolean;
  /** Fix 650 (General), screen only: where the line's tax code came from, and why it was changed by hand. */
  taxSource?: "manual" | "party" | "item" | "document";
  taxNote?: string;
  unitCode?: string;
  unitFactor?: number | null;
  priceHint?: string;
};

export type DocKind = "invoice" | "proforma" | "quotation";

type Customer = {
  id: string;
  customer_code: string;
  name: string;
  phone1?: string | null;
  phone2?: string | null;
  city?: string | null;
  trn?: string | null;
  address?: string | null;
  place_of_supply_id?: string | null;
  balance?: number;
  payment_terms_days?: number | null;
  tax_free?: boolean;
  tax_free_cert?: string;
  tax_free_until?: string;
};

export type ItemOpt = {
  id: string;
  code?: string | null;
  name: string;
  sales_description?: string | null;
  unit_price: number;
  stock_qty?: number;
  is_service?: boolean;
  unit?: string;
  default_sales_unit?: string | null;
  secondary_unit?: string | null;
  secondary_factor?: number | null;
  secondary_sales_price?: number | null;
};

function lineFraction(line: Line, headerFraction: number, list: TaxRateRow[]): number {
  if (line.taxManual && line.taxRateId) {
    const row = list.find((r) => r.id === line.taxRateId);
    if (row && Number.isFinite(Number(row.rate))) return Math.min(100, Math.max(0, Number(row.rate))) / 100;
  }
  return headerFraction;
}

/** Fix 956 (General): the tax code of a line's rate (a levy may go on some rates only). */
function lineCode(line: Line, headerRateId: string, list: TaxRateRow[]): string {
  const id = line.taxManual && line.taxRateId ? line.taxRateId : headerRateId;
  return list.find((r) => r.id === id)?.code || "";
}

function vatCaption(kind: string, percent: number): string {
  if (kind === "REVERSE") return "Reverse charge";
  if (kind === "EXEMPT") return "Exempt";
  if (kind === "ZERO" || Math.abs(percent) < 0.001) return `${taxWord()} 0%`;
  return `${taxWord()} ${formatVatPercent(percent)}`;
}

function lineIncomePatch(
  line: Line,
  patch: Partial<Line>,
  catalog: Array<{ id: string; incomeAccount?: string }>,
  jobDefault: string,
): Partial<Line> {
  if (patch.incomeExplicit) {
    return { ...patch, incomeSource: "explicit", incomeSnapshot: false };
  }
  if (line.incomeExplicit) return patch;
  const jobChanged = "jobId" in patch && (patch.jobId || "") !== (line.jobId || "");
  const itemChanged = "itemId" in patch && (patch.itemId || null) !== (line.itemId || null);
  if (line.incomeSnapshot && !jobChanged && !itemChanged) return patch;
  if (!jobChanged && !itemChanged && !line.incomeAccount) {
    /* a brand new line still needs a suggestion */
  } else if (!jobChanged && !itemChanged) {
    return patch;
  }
  const nextJob = "jobId" in patch ? patch.jobId || "" : line.jobId || "";
  const nextItem = "itemId" in patch ? patch.itemId : line.itemId;
  const job = catalog.find((row) => row.id === nextJob);
  const suggested = suggestLineIncome({
    itemId: nextItem,
    jobId: nextJob,
    jobAccount: job?.incomeAccount || "",
    jobDefault,
  });
  return {
    ...patch,
    incomeAccount: suggested.code,
    incomeSource: suggested.source,
    incomeExplicit: false,
    incomeSnapshot: false,
  };
}

function blankJobIncome(
  jobId: string,
  catalog: Array<{ id: string; incomeAccount?: string }>,
  jobDefault: string,
) {
  const suggested = suggestLineIncome({
    jobId,
    jobAccount: catalog.find((job) => job.id === jobId)?.incomeAccount || "",
    jobDefault,
  });
  return {
    jobId,
    incomeAccount: suggested.code,
    incomeSource: suggested.source,
    incomeExplicit: false,
    incomeSnapshot: false,
  };
}

function incomesAfterJobChange(
  before: Line[],
  after: Line[],
  catalog: Array<{ id: string; incomeAccount?: string }>,
  jobDefault: string,
): Line[] {
  return after.map((item, index) => {
    const prev = before[index];
    if (!prev || (item.jobId || "") === (prev.jobId || "")) return item;
    return { ...item, ...lineIncomePatch(prev, { jobId: item.jobId || "" }, catalog, jobDefault) };
  });
}

function itemHint(inv: ItemOpt) {
  const sales = salesDisplayName(inv.name, inv.sales_description);
  const stock = inv.is_service ? "Service" : `Stock ${Number(inv.stock_qty || 0)}`;
  return sales !== inv.name ? `${inv.name} · ${stock}` : stock;
}

function formStamp(f: InvoiceFormState): string {
  return JSON.stringify({
    customerId: f.customerId,
    date: f.date,
    no: f.no,
    doNo: f.doNo,
    doDate: f.doDate,
    poNo: f.poNo,
    salesPerson: f.salesPerson,
    discount: f.discount,
    notes: f.notes,
    paymentTerms: f.paymentTerms,
    paymentMethod: f.paymentMethod,
    vatKind: f.vatKind,
    taxRateId: f.taxRateId,
    placeOfSupplyId: f.placeOfSupplyId,
    supplyType: f.supplyType,
    gstx: f.gstx || null,
    cashAccount: f.cashAccount,
    chequeNo: f.chequeNo,
    chequeDate: f.chequeDate,
    receiptNo: f.receiptNo,
    validUntil: f.validUntil,
    quotation: f.quotation,
    quotationId: f.quotationId,
    proformaId: f.proformaId,
    headerJobId: f.headerJobId,
    billingJobId: f.billingJobId,
    billingPercent: f.billingPercent,
    roundOffEnabled: Boolean(f.roundOffEnabled),
    roundOffMethod: f.roundOffMethod || "",
    roundOffIncrement: f.roundOffIncrement || 0,
    roundOffAmount: f.roundOffAmount || 0,
    items: f.items.map((i) => ({
      description: i.description,
      extra: i.extraDesc || "",
      qty: i.quantity,
      price: i.unitPrice,
      vat: Boolean(i.priceIncludesVat || i.inclDirty),
      incl: Boolean(i.inclTick), // Fix 487: the tick changes what the rate means without changing the number
      tax: i.taxRateId || "",
      job: i.jobId || "",
      income: i.incomeAccount || "",
      incomeExplicit: Boolean(i.incomeExplicit),
      itemId: i.itemId || "",
      unit: i.unitCode || "",
    })),
  });
}

function focusLineField(lineId: string, field: "item" | "qty" | "price" | "unit") {
  const row = document.querySelector(`[data-line-id="${CSS.escape(lineId)}"]`);
  const el = row?.querySelector<HTMLElement>(`[data-line-field="${field}"]`);
  el?.focus();
  if (el instanceof HTMLInputElement && field !== "item") el.select();
}

export type InvoiceFormState = {
  quotation?: QuotationDetails;
  id?: string;
  no: string;
  date: string;
  customerId: string;
  customerCode: string;
  customerName: string;
  customerPhone: string;
  customerTrn: string;
  customerAddress: string;
  doNo: string;
  doDate: string;
  poNo: string;
  terms: string;
  salesPerson: string;
  items: Line[];
  discount: number;
  /** Fix 487: the saved discount as typed incl. VAT (server field; the form keeps it in `discount`). */
  discountIncl?: number | null;
  notes: string;
  paymentTerms: string;
  /** Fix 406: due date typed on an invoice; "" = worked out from the payment terms / the customer's credit days. */
  dueDate?: string;
  paymentMethod: string;
  vatKind: string;
  taxRateId: string;
  rateLocked: boolean;
  placeOfSupplyId: string;
  /** India export / SEZ type (Fix 100); empty = ordinary sale */
  supplyType: string;
  /** Fix 357: India GST ship-to, transport, e-way bill and e-invoice answer (saved beside the invoice, not part of it) */
  gstx?: GstExtra;
  cashAccount: string;
  /** Fix 221: cheque (PDC) details of a NEW invoice, sent only while Payment = Cheque and the invoice is not saved yet */
  chequeNo: string;
  chequeDate: string;
  /** Receipt number typed by hand (only when the company types receipt numbers by hand) */
  receiptNo: string;
  validUntil: string;
  quotationId: string;
  proformaId: string;
  headerJobId: string;
  billingJobId: string;
  billingPercent: number;
  roundOffEnabled: boolean;
  roundOffMethod: string;
  roundOffIncrement: number;
  roundOffAmount: number;
  roundOffTouched: boolean;
  /** Frozen on a saved document. A new document uses the default tax rate. */
  vatRatePct?: number | null;
};

export function emptyForm(): InvoiceFormState {
  return {
    no: "",
    date: new Date().toISOString().slice(0, 10),
    customerId: "",
    customerCode: "",
    customerName: "",
    customerPhone: "",
    customerTrn: "",
    customerAddress: "",
    doNo: "",
    doDate: "",
    poNo: "",
    terms: "AS AGREED",
    salesPerson: "",
    items: [{ id: nid(), description: "", extraDesc: "", quantity: 1, unitPrice: 0, amount: 0, vatAmount: 0, ...genInclStart() }],
    discount: 0,
    notes: "",
    paymentTerms: "AS AGREED",
    dueDate: "",
    paymentMethod: "CREDIT",
    vatKind: "STANDARD",
    taxRateId: "",
    rateLocked: false,
    placeOfSupplyId: "",
    supplyType: "",
    cashAccount: "",
    chequeNo: "",
    chequeDate: "",
    receiptNo: "",
    validUntil: "",
    quotationId: "",
    proformaId: "",
    headerJobId: "",
    billingJobId: "",
    billingPercent: 0,
    roundOffEnabled: false,
    roundOffMethod: "NORMAL",
    roundOffIncrement: 1,
    roundOffAmount: 0,
    roundOffTouched: false,
  };
}

/** Fix 406: a saved due date that is just the one the terms text gives stays automatic (it then follows edits of the terms). */
function typedDueDate(date: string, terms: string, saved?: string): string {
  if (!saved) return "";
  try {
    return dueDateFor(date, { termsText: terms }) === saved ? "" : saved;
  } catch {
    return saved;
  }
}

export function formFromInitial(initial?: Partial<InvoiceFormState>): InvoiceFormState {
  const base = { ...emptyForm(), ...initial, items: initial?.items?.length ? initial.items : emptyForm().items };
  const headerId = initial?.taxRateId || (initial?.id ? legacyTaxRateId(initial.vatKind) || "" : "");
  return {
    ...base,
    taxRateId: headerId,
    rateLocked: Boolean(initial?.id),
    placeOfSupplyId: initial?.placeOfSupplyId || "",
    supplyType: normalizeSupplyType(initial?.supplyType) || "",
    dueDate: typedDueDate(base.date, base.paymentTerms, initial?.dueDate),
    // Fix 487: a discount typed incl. VAT opens as typed
    discount: initial?.discountIncl != null && inclKeepsGross() ? Number(initial.discountIncl) : base.discount,
    items: base.items.map((it) => ({
      ...(inclKeepsGross() ? openedInclLine(it) : it),
      unitCode: it.unitCode || (it as { unit?: string }).unit || "",
      taxManual: Boolean(it.taxRateId && headerId && it.taxRateId !== headerId),
    })),
  };
}

/**
 * Fix 702: the full customer list, read again only when the customers fingerprint changed since the last full read (or `always`).
 * The fingerprint is taken before the list, so a change made in between only causes one more read later. If the main PC cannot
 * give a fingerprint (an older program), the list is read every time, as before.
 */
function loadCustomersIfChanged(seen: { current: string }, set: (rows: Customer[]) => void, always: boolean) {
  return customersStamp()
    .catch(() => "")
    .then((stamp) => {
      if (!always && stamp && stamp === seen.current) return;
      return listCustomers({ data: { q: "" } }).then((rows) => {
        set(rows as Customer[]);
        seen.current = stamp;
      });
    })
    .catch(() => {});
}

export function InvoiceForm({
  kind,
  initial,
  duplicateOf,
  savedBalance,
  receiptVoucherNos,
  fromSource,
  serverToken = "",
}: {
  kind: DocKind;
  initial?: Partial<InvoiceFormState>;
  /** Read-only source id for a new unsaved invoice. Does not edit that invoice. */
  duplicateOf?: string;
  /** Open this new form already filled from a quotation or proforma. Saving finishes the conversion. */
  fromSource?: { kind: "quotation" | "proforma"; id: string };
  /** Changes when a committed read replaces the cached document. */
  serverToken?: string;
  savedBalance?: number;
  receiptVoucherNos?: string[];
}) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { settings, can } = useApp();
  const jobs = useJobChoices();
  const [incomeAccounts, setIncomeAccounts] = useState<AccountChoice[]>([]);
  const [incomeAccountErr, setIncomeAccountErr] = useState("");
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const incomeDefaultRef = useRef("10000");
  incomeDefaultRef.current = parseJobSettings(settings?.job_settings).incomeAccount || "10000";
  useEffect(() => {
    if (kind !== "invoice") return;
    let live = true;
    listPostableAccounts()
      .then((rows) => {
        if (live) setIncomeAccounts(rows.revenue);
      })
      .catch((error: unknown) => {
        if (live) setIncomeAccountErr(error instanceof Error ? error.message : "Could not load income accounts");
      });
    return () => {
      live = false;
    };
  }, [kind]);
  const [form, setForm] = useState<InvoiceFormState>(() => formFromInitial(initial));
  const [rates, setRates] = useState<TaxRateRow[]>([]);
  const [places, setPlaces] = useState<PlaceRow[]>([]);
  const formRef = useRef(form);
  formRef.current = form;
  useEffect(() => registerUnsaved("sales-form", () => formStamp(formRef.current) !== cleanRef.current), []);
  const gstxLoaded = useRef("");
  useEffect(() => {
    if (kind !== "invoice" || !initial?.id || !packFeatures("").partyState) return;
    let live = true;
    getGstExtra({ data: { id: initial.id } })
      .then((x) => {
        if (!live) return;
        gstxLoaded.current = JSON.stringify(normalizeGstExtra(x));
        setForm((prev) => {
          const next = { ...prev, gstx: normalizeGstExtra(x) };
          if (cleanRef.current === formStamp(prev)) cleanRef.current = formStamp(next);
          return next;
        });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [kind, initial?.id]);
  const placeDefaulted = useRef(false);
  const placeManual = useRef(false);
  const openedTax = useRef("");
  const taxFreeRef = useRef(false); // Fix 956: the document stands on the exempt rate of a tax-free customer
  const freeApplied = useRef(""); // Fix 956: the exempt rate the form chose by itself
  const cleanRef = useRef(formStamp(form));
  const tokenRef = useRef("");
  const initialRef = useRef(initial);
  initialRef.current = initial;
  const [conflictNote, setConflictNote] = useState("");
  const [refreshFailed, setRefreshFailed] = useState(false);
  useEffect(() => {
    const nextToken = serverToken || "";
    const decision = shouldAdoptCommitted({
      clean: formStamp(formRef.current) === cleanRef.current,
      documentId: initialRef.current?.id || "",
      previousToken: tokenRef.current,
      nextToken,
    });
    if (!nextToken) return;
    tokenRef.current = nextToken;
    if (decision === "conflict") {
      setConflictNote(DOC_CHANGED_ELSEWHERE);
      return;
    }
    if (decision !== "adopt" || !initialRef.current) return;
    const next = formFromInitial(initialRef.current);
    setForm(next);
    cleanRef.current = formStamp(next);
    setCurrentId(next.id);
    setConflictNote("");
  }, [serverToken]);
  const dupSeq = useRef(0);
  const dupApplied = useRef("");
  const dupParty = useRef("");
  const [replaceAsk, setReplaceAsk] = useState<{ no: string; lines: Line[]; seq: number; customerId: string } | null>(null);
  const saveRef = useRef<(skipStock?: boolean, skipTyped?: boolean) => Promise<void>>(async () => {});
  const askSaveRef = useRef<() => void>(() => {});
  const saveAskFocus = useRef<HTMLElement | null>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const priceLoadOnce = useRef(false);
  const [currentId, setCurrentId] = useState(initial?.id);

  const nextPreview = useNextDocNo(currentId ? null : kind === "invoice" ? "invoice" : kind === "quotation" ? "quotation" : "proforma");
  useEffect(() => {
    if (kind !== "invoice" || !jobs.loaded || initial?.id || currentId) return;
    setForm((prev) => {
      if (prev.id) return prev;
      const next = invoiceJobsAfterCustomerChange({
        unsaved: true,
        customerId: prev.customerId,
        catalogLoaded: true,
        catalog: jobs.jobs,
        headerJobId: prev.headerJobId,
        items: prev.items,
      });
      const same = next.headerJobId === prev.headerJobId
        && next.items.every((item, index) => (item.jobId || "") === (prev.items[index]?.jobId || ""));
      if (same) return prev;
      const filled = { ...prev, headerJobId: next.headerJobId, items: next.items };
      if (cleanRef.current === formStamp(prev)) cleanRef.current = formStamp(filled);
      return filled;
    });
  }, [kind, jobs.loaded, jobs.jobs, initial?.id, currentId]);
  useEffect(() => {
    if (kind !== "invoice" || initial?.id || currentId) return;
    setForm((prev) => {
      let changed = false;
      const items = prev.items.map((line) => {
        if (line.incomeExplicit || line.incomeSnapshot || line.incomeAccount) return line;
        const suggested = suggestLineIncome({
          itemId: line.itemId,
          jobId: line.jobId,
          jobAccount: jobs.jobs.find((job) => job.id === line.jobId)?.incomeAccount || "",
          jobDefault: incomeDefaultRef.current,
        });
        changed = true;
        return { ...line, incomeAccount: suggested.code, incomeSource: suggested.source };
      });
      if (!changed) return prev;
      const next = { ...prev, items };
      if (cleanRef.current === formStamp(prev)) cleanRef.current = formStamp(next); // the default income account is not a change by the person
      return next;
    });
  }, [kind, jobs.loaded, jobs.jobs, initial?.id, currentId]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [recentCustomers, setRecentCustomers] = useState<Customer[]>([]);
  // Fix 217: ids of the items this customer was already invoiced, latest first (short list for an empty item box)
  const [boughtIds, setBoughtIds] = useState<string[]>([]);
  const itemListsOn = partyItemsOn(settings);
  const eInvoiceOn = useEInvoiceOn(); // Fix 262: the UAE e-invoice file menu item (off by default)
  const noTypedLines = (eInvoiceOn || settings?.allow_typed_lines === false) && kind === "invoice"; // Fix 270 / 467: e-invoicing on, or typed lines switched off
  const [itemsCat, setItemsCat] = useState<ItemOpt[]>([]);
  const [itemHits, setItemHits] = useState<ItemOpt[] | null>(null);
  const [itemSearching, setItemSearching] = useState(false);
  const itemSearchGen = useRef(0);
  const knownItemIds = useRef<string[]>([]);
  const customersSeen = useRef("");
  const [picker, setPicker] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const gate = useSaveGate();
  const savingRef = useRef(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [officeBusy, setOfficeBusy] = useState<"docx" | "xlsx" | null>(null);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(() => (kind === "invoice" ? takeSaveNote(initial?.id) : ""));
  const [stockWarn, setStockWarn] = useState("");
  /** Typed-line warning: a tax-invoice line typed like an inventory item but not picked from inventory. */
  const [typedWarn, setTypedWarn] = useState("");
  const [placeNeed, setPlaceNeed] = useState(false);
  const [openQuotes, setOpenQuotes] = useState<Array<{ id: string; quotationNo: string; customerName: string }>>([]);
  const [openProformas, setOpenProformas] = useState<Array<{ id: string; proformaNo: string; customerName: string }>>([]);
  const [showRef, setShowRef] = useState(false);
  const [pickingCustomer, setPickingCustomer] = useState(!initial?.customerId);
  const [saveAsk, setSaveAsk] = useState(false);
  const [printAfter, setPrintAfter] = useState(false); // Fix 855: Save & Print
  const printAfterRef = useRef(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [ewayFileOpen, setEwayFileOpen] = useState(false);
  const classic = useFormClassic();
  const phoneSize = useIsPhone();
  const compact = !classic && !phoneSize; // Fix 855: the compact form of the PC; the phone keeps its own layout
  const [headerMore, setHeaderMore] = useState(false);
  const [openLines, setOpenLines] = useState<Record<string, boolean>>({});
  const [showDiscount, setShowDiscount] = useState(() => Number(initial?.discount || 0) !== 0);
  const [sourceHint, setSourceHint] = useState("");
  const sourceApplied = useRef("");

  useEffect(() => {
    const refreshMasters = () => {
      // Fix 702: on focus the full list is read again only when a customer changed (was: every focus, 4.5 MB at 10,000 customers)
      void loadCustomersIfChanged(customersSeen, setCustomers, false);
      const ids = knownItemIds.current;
      setItemHits(null);
      if (!ids.length) return;
      void listItems({ data: { type: "SALE", picker: true, ids } })
        .then((rows) => setItemsCat((prev) => mergeById(prev, rows as ItemOpt[])))
        .catch(() => {});
    };
    window.addEventListener("focus", refreshMasters);
    return () => window.removeEventListener("focus", refreshMasters);
  }, []);

  const lineItemIds = form.items.map((line) => line.itemId || "").filter(Boolean).join("\n");
  const boughtKey = boughtIds.join("\n");
  useEffect(() => {
    const ids = pickerLoadIds(lineItemIds.split("\n"), boughtKey.split("\n"));
    knownItemIds.current = ids;
    if (!ids.length) return;
    let alive = true;
    void listItems({ data: { type: "SALE", picker: true, ids } })
      .then((rows) => { if (alive) setItemsCat((prev) => mergeById(prev, rows as ItemOpt[])); })
      .catch(() => {});
    return () => { alive = false; };
  }, [lineItemIds, boughtKey]);

  const searchSaleItems = (q: string) => {
    const query = q.trim();
    const gen = ++itemSearchGen.current;
    if (!query) { setItemHits(null); setItemSearching(false); return; }
    setItemSearching(true);
    setItemHits([]);
    void listItems({ data: { type: "SALE", picker: true, q: query } })
      .then((rows) => {
        if (gen !== itemSearchGen.current) return;
        const list = rows as ItemOpt[];
        setItemHits(list);
        setItemsCat((prev) => mergeById(prev, list));
      })
      .catch(() => { if (gen === itemSearchGen.current) setItemHits([]); })
      .finally(() => { if (gen === itemSearchGen.current) setItemSearching(false); });
  };

  useEffect(() => {
    void loadCustomersIfChanged(customersSeen, setCustomers, true);
    // Fix 122: customers that already have an invoice, latest first (shown before anything is typed)
    listCustomers({ data: { q: "", mode: "recent", limit: 80 } })
      .then((rows) => setRecentCustomers(rows as Customer[]))
      .catch(() => {});
    if (kind === "invoice") listOpenProformas().then(setOpenProformas).catch(() => {});
    if (kind === "proforma" || (kind === "invoice" && !initialRef.current?.id)) listOpenQuotations().then(setOpenQuotes).catch(() => {});
  }, [kind]);

  useEffect(() => {
    let alive = true;
    setBoughtIds([]);
    if (!form.customerId || !itemListsOn) return;
    partyItemIds({ data: { side: "customer", partyId: form.customerId } })
      .then((ids) => { if (alive) setBoughtIds(ids as string[]); })
      .catch(() => {});
    return () => { alive = false; };
  }, [form.customerId, itemListsOn]);

  useEffect(() => {
    listTaxRates().then(setRates).catch(() => {});
    listPlaces().then(setPlaces).catch(() => {});
  }, []);

  useEffect(() => {
    if (kind !== "invoice" || initial?.id || placeDefaulted.current || !places.length) return;
    placeDefaulted.current = true;
    const def = places.find((place) => place.isDefault && place.isActive);
    if (!def) return;
    setForm((prev) => {
      if (prev.id || prev.placeOfSupplyId) return prev;
      const next = { ...prev, placeOfSupplyId: def.id };
      if (cleanRef.current === formStamp(prev)) cleanRef.current = formStamp(next);
      return next;
    });
  }, [kind, places, initial?.id]);

  const [copyOf, setCopyOf] = useState({ id: "", n: 0 }); // Fix 854: the last invoice, copied whole on the PC
  useEffect(() => {
    const from = copyOf.id || duplicateOf;
    if (kind !== "invoice" || !from || initial?.id) return;
    let live = true;
    invoiceCopySource({ data: { id: from } })
      .then((src) => {
        if (!live || dupApplied.current === from) return;
        dupApplied.current = from;
        const fraction = src.vatKind === "ZERO" || src.vatKind === "EXEMPT" || src.vatKind === "REVERSE"
          ? 0
          : Math.min(100, Math.max(0, Number(src.vatRatePct) || standardTaxRatePct())) / 100;
        const items = linesFromInvoiceCopy(src.items, src.taxRateId || "", fraction, []);
        dupParty.current = src.customerId;
        setPickingCustomer(false);
        if (Number(src.discount) !== 0) setShowDiscount(true);
        setForm((prev) => {
          if (prev.id) return prev;
          return {
            ...emptyForm(),
            date: localTodayISO(),
            no: "",
            customerId: src.customerId,
            customerCode: src.customerCode,
            customerName: src.customerName,
            customerPhone: src.customerPhone,
            customerTrn: src.customerTrn,
            customerAddress: src.customerAddress,
            discount: Number(src.discount) || 0,
            terms: src.terms || "AS AGREED",
            paymentTerms: src.paymentTerms || src.terms || "AS AGREED",
            salesPerson: src.salesPerson || "",
            taxRateId: src.taxRateId || "",
            vatKind: src.vatKind || "STANDARD",
            vatRatePct: src.vatRatePct,
            rateLocked: false,
            items: items.length ? items : emptyForm().items,
            doNo: "",
            doDate: "",
            poNo: "",
            quotationId: "",
            proformaId: "",
            billingJobId: "",
            billingPercent: 0,
            headerJobId: "",
            notes: "",
            paymentMethod: "CREDIT",
            placeOfSupplyId: "",
          };
        });
      })
      .catch((error: unknown) => {
        if (!live) return;
        setError(error instanceof Error ? error.message : "That invoice is not available to duplicate.");
      });
    return () => {
      live = false;
    };
  }, [kind, duplicateOf, copyOf, initial?.id]);

  useEffect(() => {
    const partyId = dupParty.current;
    if (kind !== "invoice" || !partyId) return;
    const customer = customers.find((row) => row.id === partyId);
    if (!customer) return;
    setForm((prev) => {
      if (prev.id || prev.customerId !== partyId || placeManual.current) return prev;
      const place = invoicePlaceFromCustomer({
        existing: false,
        manual: false,
        currentId: "",
        customerPlaceId: customer.place_of_supply_id,
        defaultId: places.find((place) => place.isDefault && place.isActive)?.id || "",
      });
      if (!place || place === prev.placeOfSupplyId) return prev;
      return { ...prev, placeOfSupplyId: place };
    });
  }, [customers, places, kind]);

  useEffect(() => {
    if (initial?.id || !rates.length) return;
    const def = rates.find((r) => r.isDefault && r.isActive) || rates.find((r) => r.isActive);
    if (!def) return;
    const fraction = Math.min(100, Math.max(0, Number(def.rate))) / 100;
    setForm((p) => {
      if (p.taxRateId || p.vatKind === "REVERSE") return p;
      const next: InvoiceFormState = {
        ...p,
        taxRateId: def.id,
        vatKind: kindForRate(def.name, def.rate),
        vatRatePct: def.rate,
        items: p.items.map((it) => {
          if (it.taxManual) return it;
          const calc = inclLineAmount(it, fraction, inclKeepsGross());
          return { ...it, amount: calc.amount, vatAmount: calc.vatAmount };
        }),
      };
      // Fix 853: the rate the program fills in by itself is not a change by the person, so a blank form can be left without a question
      if (cleanRef.current === formStamp(p)) cleanRef.current = formStamp(next);
      return next;
    });
  }, [rates, initial?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && picker) setPicker(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picker]);

  useEffect(() => {
    if (initial?.id) return;
    const t = window.setTimeout(() => {
      document.querySelector<HTMLInputElement>("[data-customer-search] input")?.focus();
    }, 40);
    return () => window.clearTimeout(t);
  }, [initial?.id]);

  useEffect(() => {
    if (!moreOpen) return;
    const close = (e: MouseEvent) => {
      const target = e.target;
      if (target instanceof Node && moreRef.current?.contains(target)) return;
      setMoreOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [moreOpen]);

  const picked = rates.find((r) => r.id === form.taxRateId);
  const vatPercent = form.rateLocked
    ? (initial?.vatRatePct != null && Number.isFinite(Number(initial.vatRatePct))
      ? Number(initial.vatRatePct)
      : form.vatKind === "ZERO" || form.vatKind === "EXEMPT" || form.vatKind === "REVERSE"
        ? 0
        : 5)
    : picked
      ? Number(picked.rate)
      : Number(settings?.default_tax_percent ?? settings?.vat_rate ?? standardTaxRatePct());
  const vatFraction = (Number.isFinite(vatPercent) ? Math.min(100, Math.max(0, vatPercent)) : standardTaxRatePct()) / 100;
  const showInvoicePlace = Boolean(settings?.place_of_supply);
  const defaultPlaceId = places.find((place) => place.isDefault && place.isActive)?.id || "";
  const showPlace = kind === "invoice"
    ? showInvoicePlace
    : showInvoicePlace && parsePrintOpts(settings?.invoice_print_opts).showPlaceOfSupply === true;
  // Fix 487: VAT-inclusive lines keep the agreed gross; net and VAT come from the shared split (null = no inclusive line)
  const keepGross = inclKeepsGross();
  const inclSplit = useMemo(() => {
    if (!keepGross) return null;
    try {
      return inclusiveSplit(
        form.items.map((it) => ({
          quantity: it.quantity,
          unitPrice: it.unitPrice,
          ratePct: lineFraction(it, vatFraction, rates) * 100,
          code: lineCode(it, form.taxRateId, rates),
          unitPriceIncl: inclGrossLine(it) ? it.unitPrice : null,
        })),
        { discount: form.discount, kind: form.vatKind },
      );
    } catch {
      return null;
    }
  }, [keepGross, form.items, form.discount, form.vatKind, form.taxRateId, vatFraction, rates]);
  const netDiscount = inclSplit ? inclSplit.discount : form.discount;
  const discountInclTyped = Boolean(inclSplit && inclSplit.discountIncl !== null);
  const lineAmountShown = (it: Line, idx: number) => (inclSplit ? inclSplit.lines[idx]?.amount ?? it.amount : it.amount);
  const plainTotals = useMemo(
    () => inclSplit
      ? { subtotal: inclSplit.subtotal, vatAmount: inclSplit.vatAmount, totalAmount: inclSplit.totalAmount }
      : documentVat(
        form.items.map((it) => ({ amount: it.amount, rate: lineFraction(it, vatFraction, rates) })),
        form.discount,
        form.vatKind,
        "sale",
      ),
    [inclSplit, form.items, form.discount, form.vatKind, vatFraction, rates],
  );
  // Fix 954: a General company's levies and its rates one by one (every other company: the same totals)
  const totals = useMemo(() => {
    const before = initialRef.current?.id ? initialRef.current.items : undefined;
    // Fix 956: while an opened document has the figures it was opened with, it shows its own tax (the save keeps it too)
    const stamp = JSON.stringify([form.vatKind, form.taxRateId, form.discount, form.items.map((it) => [it.amount, it.quantity, it.unitPrice, inclGrossLine(it), it.taxManual ? it.taxRateId : ""])]);
    if (before && !openedTax.current) openedTax.current = stamp;
    const tax = formTax({
      side: "sales", kind: form.vatKind, split: inclSplit, discount: form.discount, vatAmount: plainTotals.vatAmount, totalAmount: plainTotals.totalAmount,
      lines: form.items.map((it) => ({ amount: it.amount, quantity: it.quantity, ratePct: lineFraction(it, vatFraction, rates) * 100, code: lineCode(it, form.taxRateId, rates) })),
      saved: before ? { net: before.reduce((a, it) => a + it.amount, 0), vat: before.reduce((a, it) => a + it.vatAmount, 0), unchanged: stamp === openedTax.current } : null,
    });
    return { ...plainTotals, vatAmount: tax.vatAmount, totalAmount: tax.totalAmount, rows: tax.rows };
  }, [plainTotals, inclSplit, form.items, form.discount, form.vatKind, form.taxRateId, vatFraction, rates]);
  const allocatedVat = useMemo(() => {
    if (inclSplit) return inclSplit.lines.map((line) => line.vatAmount);
    try {
      return allocateLineVat({
        lines: form.items.map((it) => ({ amount: it.amount, rate: lineFraction(it, vatFraction, rates) })),
        discount: form.discount,
        kind: form.vatKind,
        role: "sale",
      }).lines.map((line) => line.vatAmount);
    } catch {
      return form.items.map((it) => it.vatAmount);
    }
  }, [inclSplit, form.items, form.discount, form.vatKind, vatFraction, rates]);
  const payable = useMemo(() => {
    if (kind !== "invoice") return totals.totalAmount;
    try {
      return resolveDocumentRoundOff({
        policy: normalizeRoundOffPolicy(settings?.round_off_policy || ""),
        side: "sales",
        before: totals.totalAmount,
        request: {
          enabled: Boolean(form.roundOffEnabled),
          method: form.roundOffMethod,
          increment: form.roundOffIncrement,
          amount: form.roundOffAmount,
        },
        existing: form.id ? {
          enabled: Boolean(form.roundOffEnabled),
          method: form.roundOffMethod,
          increment: form.roundOffIncrement,
          amount: Number(form.roundOffAmount) || 0,
          before: totals.totalAmount,
          final: totals.totalAmount + (Number(form.roundOffAmount) || 0),
        } : null,
      }).final;
    } catch {
      return totals.totalAmount;
    }
  }, [kind, totals.totalAmount, settings?.round_off_policy, form.roundOffEnabled, form.roundOffMethod, form.roundOffIncrement, form.roundOffAmount, form.id]);
  useEffect(() => {
    if (kind !== "invoice" || form.id || form.roundOffTouched) return;
    const policy = normalizeRoundOffPolicy(settings?.round_off_policy || "");
    const side = policy.sales;
    const on = policy.master && side.enabled && side.auto;
    setForm((prev) => {
      if (prev.id || prev.roundOffTouched) return prev;
      if (prev.roundOffEnabled === on && prev.roundOffMethod === side.method) return prev;
      const next = { ...prev, roundOffEnabled: on, roundOffMethod: side.method, roundOffIncrement: side.increment, roundOffAmount: 0 };
      if (cleanRef.current === formStamp(prev)) cleanRef.current = formStamp(next);
      return next;
    });
  }, [kind, form.id, form.roundOffTouched, settings?.round_off_policy]);
  const updateLine = useCallback((id: string, patch: Partial<Line>) => {
    setForm((prev) => ({
      ...prev,
      items: prev.items.map((it) => {
        if (it.id !== id) return it;
        const patched = lineIncomePatch(it, patch, jobsRef.current.jobs, incomeDefaultRef.current);
        const next = { ...it, ...patched };
        const calc = inclLineAmount(next, lineFraction(next, vatFraction, rates), inclKeepsGross());
        return { ...next, amount: calc.amount, vatAmount: calc.vatAmount };
      }),
    }));
  }, [vatFraction, rates]);

  // Fix 217: the tick in the Rate column converts the price (100 -> 95.24 at 5%); the head tick does it for every line
  const reprice = (it: Line, patch: Partial<Line>): Line => {
    const next = { ...it, ...patch };
    const calc = inclLineAmount(next, lineFraction(next, vatFraction, rates), keepGross);
    return { ...next, amount: calc.amount, vatAmount: calc.vatAmount };
  };
  const unitPriceLabel = (it: Line) => {
    const inclusive = it.priceIncludesVat || (it.inclTick && (keepGross || it.inclDirty));
    return `Unit price ${inclusive ? "incl." : "excl."} ${taxWord()}`;
  };
  const setLineIncl = (lineId: string, on: boolean) => {
    setForm((prev) => ({ ...prev, items: prev.items.map((it) => (it.id === lineId ? reprice(it, toggleIncl(it, on, lineFraction(it, vatFraction, rates), keepGross)) : it)) }));
  };
  const commitLineIncl = (lineId: string) => {
    setForm((prev) => ({
      ...prev,
      items: prev.items.map((it) => {
        if (it.id !== lineId) return it;
        const patch = commitIncl(it, lineFraction(it, vatFraction, rates), keepGross);
        return patch ? reprice(it, patch) : it;
      }),
    }));
  };

  useEffect(() => {
    if (initial?.id) return;
    const draft = readSalesDraft(kind);
    if (!draft?.form) return;
    priceLoadOnce.current = true;
    placeManual.current = draft.placeManual;
    setForm((prev) => ({ ...prev, ...(draft.form as object) }));
  }, [kind, initial?.id]);

  useEffect(() => {
    if (priceLoadOnce.current || initial?.id) return;
    if (kind !== "invoice" && kind !== "quotation" && kind !== "proforma") return;
    const loaded = takePriceLoad(kind);
    if (!loaded?.items?.length) return;
    priceLoadOnce.current = true;
    setForm((p) => ({
      ...p,
      customerId: loaded.customerId || "",
      customerCode: loaded.customerCode || "",
      customerName: loaded.customerName || "",
      customerPhone: loaded.customerPhone || "",
      customerTrn: loaded.customerTrn || "",
      customerAddress: loaded.customerAddress || "",
      items: loaded.items.map((it) => {
        const calc = inclLineAmount(it, vatFraction, inclKeepsGross());
        return { ...it, amount: calc.amount, vatAmount: calc.vatAmount };
      }),
    }));
  }, [kind, initial?.id, vatFraction]);

  // Fix 460: "Add as service item" opens the New item screen (Service, NOS, service code, category filled in).
  // After Save there, "Go to the invoice" sends the item back and it is filled into the same line here.
  const formTicketId = useRef(`f${Math.random().toString(36).slice(2, 10)}`).current;
  const openServiceItem = (lineId: string, name: string) => {
    void openAppPath(serviceCreatePath(name, lineTicket(formTicketId, lineId)), `sjmr_new_service_${encodeURIComponent(name)}`, "New service item", { separate: true }).then(setError).catch(e => setError(e instanceof Error ? e.message : "Could not open the item form"));
  };
  const pickRef = useRef<(lineId: string, inv: ItemOpt) => Promise<void>>(async () => {});
  useEffect(() => listenItemForLine((m) => {
    const prefix = `${formTicketId}:`;
    if (!m.ticket.startsWith(prefix)) return;
    const lineId = m.ticket.slice(prefix.length);
    void listItems({ data: { type: "SALE", picker: true, ids: [m.itemId] } }).then(async (rows) => {
      const list = rows as ItemOpt[];
      setItemsCat((prev) => mergeById(prev, list));
      const made = list.find(r => r.id === m.itemId);
      if (!made) { setError("The new item was saved but is not in the sales item list. Choose it in the line."); return; }
      await pickRef.current(lineId, made);
      try { window.focus(); } catch { /* ignore */ }
    }).catch(e => setError(e instanceof Error ? e.message : "Could not load the new item"));
  }), [formTicketId]);
  // Fix 936: the price list of the chosen customer (name only; prices are asked for each picked item)
  const [priceList, setPriceList] = useState<{ name: string } | null>(null);
  const listsOn = settings?.price_lists_on === true && (kind === "invoice" || kind === "quotation" || kind === "proforma");
  useEffect(() => {
    if (!listsOn || !form.customerId) { setPriceList(null); return; }
    let live = true;
    customerPrices({ data: { customerId: form.customerId, itemIds: [] } }).then((l) => { if (live) setPriceList(l); }, () => { if (live) setPriceList(null); });
    return () => { live = false; };
  }, [listsOn, form.customerId]);
  const pickSalesItem = async (lineId: string, inv: ItemOpt) => {
    const carried = formRef.current.items.find(line => line.id === lineId);
    if ((formRef.current.proformaId || formRef.current.quotationId) && carried && !carried.itemId && carried.description.trim()) {
      try { updateLine(lineId, linkedSourceLine(carried, inv)); }
      catch (e) { setError(e instanceof Error ? e.message : "Could not link this source line"); return; }
      setError(""); return;
    }
    const choice = inv.unit ? defaultUnitFor(inv, "sales") : { code: "", factor: 1 };
    let unitPrice = inv.unit ? (masterPriceForUnit(inv, "sales", choice.code) ?? inv.unit_price) : inv.unit_price;
    let priceHint = "";
    // Fix 691: a remembered line saved with the incl. VAT tick comes back with its typed rate incl. VAT and the tick on
    let rememberedIncl: number | null = null;
    // Fix 936: the customer's price list comes before the last price
    const listPrice = priceList && form.customerId ? listPriceFor(inv, choice.code, await customerPrices({ data: { customerId: form.customerId, itemIds: [inv.id] } }).catch(() => null)) : null;
    if (listPrice !== null) {
      unitPrice = listPrice;
      priceHint = `Price list ${priceList!.name}`;
    } else if (kind === "invoice" && settings?.price_memory_enabled && form.customerId) {
      try {
        const hit = await latestCustomerPrice({ data: { customerId: form.customerId, itemId: inv.id, unit: choice.code } });
        if (hit.price != null) {
          unitPrice = hit.price;
          if (keepGross && hit.priceIncl != null) rememberedIncl = hit.priceIncl;
        } else if (hit.otherPrice != null && hit.otherUnit) {
          priceHint = `Last ${hit.otherUnit} price was ${hit.otherPriceIncl ?? hit.otherPrice}. It was not applied to ${choice.code || "this unit"}.`;
        }
      } catch {
        /* keep the item master price */
      }
    }
    updateLine(lineId, {
      itemId: inv.id,
      description: salesDisplayName(inv.name, inv.sales_description),
      unitPrice: rememberedIncl ?? unitPrice,
      unitCode: choice.code,
      unitFactor: choice.factor,
      priceHint,
      priceIncludesVat: false,
      ...(keepGross ? { inclTick: rememberedIncl != null, inclDirty: false } : {}),
    });
    // Fix 650 (General): the customer's or the item's default tax code, unless the line's code was chosen by hand
    if (activeRegime() === "GEN" && !carried?.taxManual && !taxFreeRef.current) {
      try {
        const hit = await lineTaxDefault({ data: { side: "sales", partyId: formRef.current.customerId || "", itemId: inv.id } });
        if (hit.taxRateId && hit.taxRateId !== formRef.current.taxRateId) updateLine(lineId, { taxRateId: hit.taxRateId, taxManual: true, taxSource: hit.source === "party" ? "party" : "item" });
        else updateLine(lineId, { taxSource: "document" });
      } catch {
        /* keep the document's code */
      }
    }
  };
  pickRef.current = pickSalesItem;
  /** Fix 936: a button for lines that were there before the customer was chosen (or changed). */
  const takeListPrices = async () => {
    const lines = formRef.current.items.filter((l) => l.itemId), ids = [...new Set(lines.map((l) => String(l.itemId)))];
    try {
      const [list, items] = await Promise.all([customerPrices({ data: { customerId: formRef.current.customerId, itemIds: ids } }), listItems({ data: { type: "SALE", picker: true, ids } }) as Promise<ItemOpt[]>]);
      for (const line of lines) {
        const item = items.find((i) => i.id === line.itemId), price = item ? listPriceFor(item, line.unitCode || item.unit || "", list) : null;
        if (price !== null && list) updateLine(line.id, { unitPrice: price, priceHint: `Price list ${list.name}`, priceIncludesVat: false, ...(keepGross ? { inclTick: false, inclDirty: false } : {}) });
      }
      setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "The price list could not be read."); }
  };

  const advanceFromPrice = (lineId: string) => {
    const items = formRef.current.items;
    const idx = items.findIndex((i) => i.id === lineId);
    const blank = items.slice(Math.max(idx, 0) + 1).find((i) => !String(i.description || "").trim());
    if (blank) {
      window.setTimeout(() => focusLineField(blank.id, "item"), 20);
      return;
    }
    const newId = nid();
    setForm((p) => ({
      ...p,
      items: [...p.items, { id: newId, description: "", extraDesc: "", quantity: 1, unitPrice: 0, amount: 0, vatAmount: 0, ...genInclStart(), ...blankJobIncome(p.headerJobId || "", jobsRef.current.jobs, incomeDefaultRef.current) }],
    }));
    window.setTimeout(() => focusLineField(newId, "item"), 40);
  };

  const applyPriceLoad = (loaded: PriceLoad) => {
    setForm((p) => ({
      ...p,
      customerId: loaded.customerId || p.customerId,
      customerCode: loaded.customerCode || p.customerCode,
      customerName: loaded.customerName || p.customerName,
      customerPhone: loaded.customerPhone || p.customerPhone,
      customerTrn: loaded.customerTrn || p.customerTrn,
      customerAddress: loaded.customerAddress || p.customerAddress,
      items: loaded.items.length
        ? loaded.items.map((it) => {
            const calc = inclLineAmount(it, vatFraction, inclKeepsGross());
            return { ...it, amount: calc.amount, vatAmount: calc.vatAmount };
          })
        : p.items,
    }));
  };

  const applyCopiedLines = (lines: Line[]) => {
    setForm((prev) => ({ ...prev, items: lines.length ? lines : prev.items }));
  };

  const copyItemsFromInvoice = async (sourceId: string) => {
    if (kind !== "invoice") return;
    const customerId = formRef.current.customerId;
    if (!customerId || formRef.current.id || currentId) return;
    setReplaceAsk(null);
    const seq = ++dupSeq.current;
    setError("");
    try {
      const src = await invoiceCopySource({ data: { id: sourceId, customerId } });
      if (seq !== dupSeq.current || formRef.current.customerId !== customerId) return;
      if (src.customerId !== customerId) {
        setError("This invoice belongs to a different customer.");
        return;
      }
      const lines = linesFromInvoiceCopy(src.items, formRef.current.taxRateId, vatFraction, rates);
      if (!lines.length) {
        setError("That invoice has no items to copy.");
        return;
      }
      if (seq !== dupSeq.current || formRef.current.customerId !== customerId) return;
      if (meaningfulInvoiceItems(formRef.current.items)) {
        setReplaceAsk({ no: src.sourceNo, lines, seq, customerId });
        return;
      }
      applyCopiedLines(lines);
    } catch (error: unknown) {
      if (seq !== dupSeq.current) return;
      setError(error instanceof Error ? error.message : "Could not copy invoice items.");
    }
  };

  const openPlaceSettings = () => {
    stashSalesDraft({ kind, form: formRef.current as unknown as Record<string, unknown>, placeManual: placeManual.current });
    void openAppPath("/settings?section=tax", "sjmr_place_settings", "Place of Supply", { preserve: true }).then((message) => {
      if (message) setError(message);
    });
  };

  const confirmCopiedLines = () => {
    const ask = replaceAsk;
    setReplaceAsk(null);
    if (!ask) return;
    if (ask.seq !== dupSeq.current || formRef.current.customerId !== ask.customerId) return;
    applyCopiedLines(ask.lines);
  };

  const replaceRef = useRef<HTMLDivElement>(null);
  const placeRef = useRef<HTMLDivElement>(null);
  const saveAskRef = useRef<HTMLDivElement>(null);
  useConfirmDialog(Boolean(replaceAsk), replaceRef, {
    onConfirm: () => confirmCopiedLines(),
    onCancel: () => setReplaceAsk(null),
  });
  useConfirmDialog(placeNeed, placeRef, {
    onConfirm: () => {
      openPlaceSettings();
    },
    onCancel: () => setPlaceNeed(false),
  });
  useConfirmDialog(saveAsk, saveAskRef, {
    onConfirm: () => {
      setSaveAsk(false);
      void saveRef.current();
    },
    onCancel: () => {
      setSaveAsk(false);
      saveAskFocus.current?.focus();
    },
  });

  const dismissStockWarn = () => {
    setStockWarn("");
    savingRef.current = false;
    setSaving(false);
  };

  const dismissTypedWarn = () => {
    setTypedWarn("");
    savingRef.current = false;
    setSaving(false);
  };

  const settleNow = kind === "invoice" && !currentId && isImmediatePay(form.paymentMethod);
  const manualRv = isManualNumbering(settings?.receipt_numbering);
  /** Fix 855: Save & Print opens the preview once, after the document is really saved. */
  const printSaved = (id: string) => {
    if (!printAfterRef.current) return;
    printAfterRef.current = false;
    openPrintPreview(kind, id);
  };
  const save = async (skipStock = false, skipTyped = false) => {
    const paymentCompany = boundCompany();
    if (savingRef.current) return;
    setError("");
    setSuccess("");
    if (settleNow && manualRv && !form.receiptNo.trim()) {
      setError("Receipt number is required.");
      return;
    }
    if (kind !== "quotation" && !form.customerId) {
      setError("Please select a customer");
      return;
    }
    if (form.items.every((i) => !i.description.trim())) {
      setError("Please add at least one item with description");
      return;
    }
    if (noTypedLines) {
      // Fix 270 / 467: e-invoicing on or typed lines switched off: every line is an item from the list (the server refuses it too)
      const typedProblem = typedLinesMessage(form.items, eInvoiceOn ? "einvoice" : "setting");
      if (typedProblem) {
        setError(typedProblem);
        return;
      }
    }
    if (kind === "invoice" && packFeatures("").partyState && settings?.gst_doc_extras !== false) {
      const gstxProblem = gstExtraProblem(normalizeGstExtra(form.gstx));
      if (gstxProblem) {
        setError(gstxProblem);
        return;
      }
    }
    if (kind === "invoice") {
      for (const line of form.items) {
        if (!line.description.trim() || line.incomeExplicit || line.incomeSnapshot) continue;
        const job = jobs.jobs.find((row) => row.id === line.jobId);
        if (job?.incomeAccount && incomeAccounts.length && !incomeAccounts.some((account) => account.code === job.incomeAccount)) {
          setError(`${job.jobNo} has an income account that is not active. Open the job and choose a valid income account, or pick a valid income account on the line.`);
          return;
        }
      }
    }
    // Fix 660: a General company has no places of supply, so no default is asked for (the server skips it too).
    if (kind === "invoice" && activeRegime() !== "GEN") {
      let latest = places;
      try {
        latest = await listPlaces();
        setPlaces(latest);
      } catch {
        /* the copy already on screen is enough to block a missing default */
      }
      if (!latest.some((place) => place.isDefault && place.isActive)) {
        setPlaceNeed(true); setHeaderMore(true);
        return;
      }
    }
    if (kind === "invoice" && !skipTyped) {
      // Typed-line warning: only text that looks like an existing stock item warns; free-text service lines never do.
      let warnCat = itemsCat;
      const pending = form.items.filter((line) => !line.itemId && line.description.trim()).map((line) => line.description.trim());
      if (pending.length) {
        try {
          for (let i = 0; i < pending.length; i += 40) {
            const hits = await listItems({ data: { type: "SALE", picker: true, typed: pending.slice(i, i + 40) } });
            warnCat = mergeById(warnCat, hits as ItemOpt[]);
          }
        } catch {
          /* the rows already on screen still warn; the server does not post stock for a typed line */
        }
      }
      const typed = typedLikeStockItems(form.items, warnCat);
      if (typed.length) {
        savingRef.current = false;
        setSaving(false);
        setTypedWarn(typedLineWarning(typed));
        return;
      }
    }
    if (kind === "invoice" && !skipStock) {
      const demand = new Map<string, number>();
      const prior = new Map<string, number>();
      const editing = Boolean(currentId || initial?.id);
      const stockIds = [...new Set([
        ...form.items.map((line) => line.itemId || ""),
        ...(initial?.items || []).map((line) => line.itemId || ""),
      ].filter(Boolean))];
      let stockCat = itemsCat;
      if (stockIds.length) {
        try {
          const loaded: ItemOpt[] = [];
          for (let i = 0; i < stockIds.length; i += 200) {
            const part = await listItems({ data: { type: "SALE", picker: true, ids: stockIds.slice(i, i + 200) } });
            loaded.push(...(part as ItemOpt[]));
          }
          if (loaded.length) {
            stockCat = mergeById(itemsCat, loaded);
            setItemsCat(stockCat);
          }
        } catch {
          /* the server still refuses a sale that would take stock below zero when that block is on */
        }
      }
      for (const line of form.items) {
        if (!line.itemId) continue;
        const cat = stockCat.find((row) => row.id === line.itemId);
        if (!cat || cat.is_service) continue;
        demand.set(line.itemId, (demand.get(line.itemId) || 0) + line.quantity * lineStockFactor(line, cat.unit ? cat : undefined));
      }
      if (editing) {
        for (const line of initial?.items || []) {
          if (!line.itemId) continue;
          const cat = stockCat.find((row) => row.id === line.itemId);
          if (!cat || cat.is_service) continue;
          const saved = { ...line, unitCode: line.unitCode || (line as { unit?: string }).unit || "" };
          prior.set(line.itemId, (prior.get(line.itemId) || 0) + line.quantity * lineStockFactor(saved, cat.unit ? cat : undefined));
        }
      }
      const stockIssues = [...demand.entries()].filter(([itemId, need]) => {
        const cat = stockCat.find((row) => row.id === itemId);
        const onHand = Number(cat?.stock_qty || 0) + (prior.get(itemId) || 0);
        return onHand + 0.000001 < need;
      }).map(([itemId]) => form.items.find((line) => line.itemId === itemId)).filter((line): line is Line => Boolean(line));
      if (stockIssues.length && settings?.negative_stock_block) {
        setError(`Not enough stock for ${stockIssues.map((i) => i.description).join(", ")}. Invoice not saved.`);
        savingRef.current = false;
        setSaving(false);
        return;
      }
      if (stockIssues.length && settings?.negative_stock_warn !== false) {
        savingRef.current = false;
        setSaving(false);
        setStockWarn(`Stock is low or negative for: ${stockIssues.map((i) => i.description).join(", ")}. Save anyway?`);
        return;
      }
    }
    setSaving(true);
    savingRef.current = true;
    let posted = false;
    try {
      // Fix 487: an inclusive line sends its rate incl. VAT as typed (unitPriceIncl); the server works out net and VAT from it
      const splitById = new Map(form.items.map((it, idx) => [it.id, inclSplit?.lines[idx]]));
      const items = form.items
        .filter((i) => i.description.trim())
        .map((i) => {
          const gross = keepGross && inclGrossLine(i);
          const part = splitById.get(i.id);
          return {
          itemId: i.itemId || null,
          description: i.description,
          extraDesc: i.extraDesc || "",
          quantity: i.quantity,
          unitPrice: gross && part ? part.unitPrice : i.inclDirty && !i.priceIncludesVat ? netFromGross(i.unitPrice, lineFraction(i, vatFraction, rates)) : i.priceIncludesVat ? money4(i.unitPrice / (1 + lineFraction(i, vatFraction, rates))) : i.unitPrice,
          ...(gross ? { unitPriceIncl: i.unitPrice } : {}),
          unitCode: i.unitCode || "",
          amount: gross && part ? part.amount : i.amount,
          vatAmount: gross && part ? part.vatAmount : i.vatAmount,
          jobId: i.jobId || "",
          incomeAccount: i.incomeAccount || "",
          incomeSource: i.incomeSource || "",
          incomeExplicit: Boolean(i.incomeExplicit),
          lineId: i.id,
          taxRateId: i.taxManual ? i.taxRateId || "" : "",
          taxNote: i.taxManual && i.taxSource === "manual" ? i.taxNote || "" : "",
          };
        });
      const discountIncl = discountInclTyped ? form.discount : null;
      const pdfRoot = settings?.pdf_root_folder || settings?.invoice_pdf_folder || "";
      const editing = Boolean(currentId);
      const afterSave = async (kindPdf: string, id: string, no: string) => {
        if (settings?.auto_download_pdf === false) return;
        const pdf = await generateDocumentPdf({
          kind: kindPdf,
          id,
          docNo: no,
          partyName: form.customerName,
          pdfRoot,
          open: false,
        });
        if (!pdf.ok && pdf.error) setSuccess((prev) => `${prev ? prev + ". " : ""}Transaction saved; PDF could not be generated. ${pdf.error}`);
      };
      const offerWa = (docType: "invoice" | "quotation" | "proforma", id: string, no: string) => {
        void queuePostedWhatsApp({
          docType,
          id,
          docNo: no,
          partyName: form.customerName,
          pdfRoot,
          event: editing ? "edited" : "posted",
          alsoSavePdf: settings?.auto_download_pdf !== false,
        }).then((extra) => {
          if (extra) setSuccess((prev) => appendWhatsAppNote(prev, extra));
        });
      };
      const remember = async (docKind: "invoice" | "quotation" | "proforma", id: string) => {
        const load = docKind === "invoice"
          ? () => getInvoice({ data: { id } })
          : docKind === "quotation"
            ? () => getQuotation({ data: { id } })
            : () => getProforma({ data: { id } });
        const refreshed = await storeCommittedDetail(qc, {
          company: settings?.company_name || "",
          kind: docKind,
          id,
          load,
        });
        setRefreshFailed(!refreshed);
        return refreshed;
      };
      if (kind === "invoice") {
        const savedPlace = form.placeOfSupplyId
          || (currentId ? (initial?.placeOfSupplyId || "") : "")
          || places.find((place) => place.isDefault && place.isActive)?.id
          || "";
        const res = await saveInvoice({
          data: {
            id: currentId,
            invoiceNo: form.no || undefined,
            invoiceDate: form.date,
            customerId: form.customerId,
            doNo: form.doNo,
            doDate: form.doDate || null,
            poNo: form.poNo || "",
            terms: form.paymentTerms || "AS AGREED",
            salesPerson: form.salesPerson,
            subtotal: totals.subtotal,
            discount: form.discount,
            discountIncl,
            vatAmount: totals.vatAmount,
            totalAmount: totals.totalAmount,
            notes: form.notes,
            paymentTerms: form.paymentTerms || "AS AGREED",
            dueDate: form.dueDate || undefined,
            paymentMethod: form.paymentMethod,
            vatKind: form.vatKind,
            taxRateId: form.taxRateId,
            placeOfSupplyId: form.placeOfSupplyId,
            ...(packFeatures("").partyState && (settings?.gst_export_enabled || initial?.supplyType) ? { supplyType: form.supplyType } : {}),
            cashAccount: form.cashAccount,
            ...(settleNow ? { settleNow: true, receiptNo: form.receiptNo } : {}),
            ...(form.paymentMethod === "CHEQUE" && !currentId ? { chequeNo: form.chequeNo, chequeDate: form.chequeDate, receiptNo: form.receiptNo } : {}),
            proformaId: form.proformaId || undefined,
            quotationId: currentId ? undefined : form.quotationId || undefined,
            billingJobId: form.billingJobId || undefined,
            billingPercent: form.billingPercent || undefined,
            roundOff: {
              enabled: Boolean(form.roundOffEnabled),
              method: form.roundOffMethod,
              increment: form.roundOffIncrement,
              amount: form.roundOffAmount,
            },
            items,
          },
        });
        if (!currentId) rememberPaidPayment("invoice", { method: form.paymentMethod, account: form.cashAccount }, paymentCompany);
        const savedFields = {
          no: res.invoiceNo, placeOfSupplyId: savedPlace || form.placeOfSupplyId,
          ...(settleNow ? { paymentMethod: "CREDIT", cashAccount: "" } : {}),
        };
        const next = { ...form, ...savedFields };
        setForm((p) => ({ ...p, ...savedFields }));
        cleanRef.current = formStamp(next);
        clearSalesDraft();
        setCurrentId(res.id);
        setSuccess(`Invoice ${res.invoiceNo} saved`);
        if (packFeatures("").partyState && settings?.gst_doc_extras !== false) {
          const mine = JSON.stringify(normalizeGstExtra(form.gstx));
          if (mine !== (gstxLoaded.current || JSON.stringify(emptyGstExtra()))) {
            try {
              await saveGstExtra({ data: { id: res.id, extra: form.gstx } });
              gstxLoaded.current = mine;
            } catch (e) {
              setError(`Invoice saved, but the GST details were not: ${e instanceof Error ? e.message : "try again"}`);
            }
          }
        }
        const costNote = provisionalNote((res as { provisional?: Array<{ name: string; qty: number }> }).provisional);
        const receiptNo = (res as { receiptNo?: string }).receiptNo;
        const receiptNote = receiptNo ? ` Receipt voucher ${receiptNo} saved${form.paymentMethod === "CHEQUE" ? ` for cheque ${form.chequeNo} (pending in the PDC register)` : ""}.` : "";
        const creditNote = (res as { creditWarning?: string }).creditWarning ? ` ${(res as { creditWarning?: string }).creditWarning}` : "";
        if (costNote || receiptNote || creditNote) setSuccess((prev) => `${prev}.${receiptNote}${costNote}${creditNote}`);
        void remember("invoice", res.id).then((ok) => {
          if (!ok) setSuccess(`${SAVED_REFRESH_FAILED}${costNote}`);
        });
        offerWa("invoice", res.id, res.invoiceNo);
        if (!initial?.id) {
          holdSaveNote(res.id, costNote || receiptNote || creditNote ? `Invoice ${res.invoiceNo} saved.${receiptNote}${costNote}${creditNote}` : "");
          bypassNextNavigationGuard();
          nav({ href: locationKeepingChild(`/invoices/${res.id}`), replace: true });
        }
        printSaved(res.id);
      } else if (kind === "quotation") {
        const res = await saveQuotation({
          data: {
            id: currentId,
            quotationNo: form.no || undefined,
            quotationDate: form.date,
            validUntil: form.validUntil || null,
            quotation: quotationDetails(form.quotation),
            customerId: form.customerId,
            terms: form.quotation && form.quotation.layoutMode !== "standard" ? form.paymentTerms : form.paymentTerms || "AS AGREED",
            salesPerson: form.salesPerson,
            discount: form.discount,
            discountIncl,
            vatKind: form.vatKind,
            taxRateId: form.taxRateId,
            ...(showPlace ? { placeOfSupplyId: form.placeOfSupplyId } : {}),
            notes: form.notes,
            items,
          },
        });
        const savedForm={...form,date:res.quotationDate,no:res.quotationNo,
          items:form.items.filter(i=>i.description.trim()).map((line,index)=>({...line,quantity:res.normalizedItems[index].quantity,amount:res.normalizedItems[index].amount,vatAmount:res.normalizedItems[index].vatAmount})),
          quotation:{...quotationDetails(form.quotation),draftTaxNote:res.taxPending}};
        setForm(savedForm);
        cleanRef.current = formStamp(savedForm);
        clearSalesDraft();
        setCurrentId(res.id);
        setSuccess(`Quotation ${res.quotationNo} saved${res.taxPending ? ". Tax and totals are estimates until tax details are completed." : ""}`);
        void remember("quotation", res.id).then((ok) => {
          if (!ok) setSuccess(SAVED_REFRESH_FAILED);
        });
        if (form.customerId) offerWa("quotation", res.id, res.quotationNo);
        if (!initial?.id) {
          bypassNextNavigationGuard();
          nav({ href: locationKeepingChild(`/quotations/${res.id}`), replace: true });
        }
        printSaved(res.id);
      } else {
        const res = await saveProforma({
          data: {
            id: currentId,
            proformaNo: form.no || undefined,
            proformaDate: form.date,
            customerId: form.customerId,
            terms: form.paymentTerms || "AS AGREED",
            salesPerson: form.salesPerson,
            subtotal: totals.subtotal,
            discount: form.discount,
            discountIncl,
            vatAmount: totals.vatAmount,
            totalAmount: totals.totalAmount,
            notes: form.notes,
            vatKind: form.vatKind,
            taxRateId: form.taxRateId,
            ...(showPlace ? { placeOfSupplyId: form.placeOfSupplyId } : {}),
            quotationId: form.quotationId || undefined,
            items,
          },
        });
        setForm((p) => ({ ...p, no: res.proformaNo }));
        cleanRef.current = formStamp({ ...form, no: res.proformaNo });
        clearSalesDraft();
        setCurrentId(res.id);
        setSuccess(`Proforma ${res.proformaNo} saved`);
        void remember("proforma", res.id).then((ok) => {
          if (!ok) setSuccess(SAVED_REFRESH_FAILED);
        });
        if (form.customerId) offerWa("proforma", res.id, res.proformaNo);
        else void afterSave("proforma", res.id, res.proformaNo);
        if (!initial?.id) {
          bypassNextNavigationGuard();
          nav({ href: locationKeepingChild(`/proformas/${res.id}`), replace: true });
        }
        printSaved(res.id);
      }
      posted = true;
    } catch (e) {
      const message = e instanceof Error ? e.message : "Save failed";
      if (message.includes(INVOICE_PLACE_REQUIRED)) { setPlaceNeed(true); setHeaderMore(true); }
      else setError(message);
      gate.afterError();
    } finally {
      savingRef.current = false;
      setSaving(false);
      if (posted) gate.afterSuccess();
    }
  };

  saveRef.current = save;
  const wantPrint = (on: boolean) => { printAfterRef.current = on; setPrintAfter(on); };
  const askSave = (print = false) => {
    if (savingRef.current || saveAsk) return;
    if (formStamp(formRef.current) === cleanRef.current) return;
    wantPrint(print);
    if (kind === "quotation") { void saveRef.current(); return; }
    saveAskFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSaveAsk(true);
  };
  askSaveRef.current = askSave;

  useEffect(() => registerSaveHandler(() => { askSaveRef.current(); }), []);
  useEffect(() => {
    if (!currentId) return;
    return registerDocumentActions({
      print: () => openPrintPreview(kind, currentId),
    });
  }, [currentId, kind]);

  const title =
    kind === "invoice"
      ? currentId
        ? "Edit Tax Invoice"
        : "New Tax Invoice"
      : kind === "quotation"
        ? currentId
          ? "Edit Quotation"
          : "New Quotation"
        : currentId
          ? "Edit Proforma"
          : "New Proforma";
  const listTo = kind === "invoice" ? "/invoices" : kind === "quotation" ? "/quotations" : "/proformas";
  const newTo = kind === "invoice" ? "/invoices/new" : kind === "quotation" ? "/quotations/new" : "/proformas/new";
  const allowSave = can(kind === "invoice" ? "invoices" : kind === "quotation" ? "quotations" : "proformas", currentId ? "edit" : "add");
  const printKind = kind;

  const chooseRate = (value: string) => {
    if (value === "REVERSE") {
      setForm((p) => ({
        ...p,
        vatKind: "REVERSE",
        taxRateId: "",
        rateLocked: false,
        vatRatePct: 0,
        items: p.items.map((it) => {
          if (it.taxManual) return it;
          const calc = inclLineAmount(it, 0, inclKeepsGross());
          return { ...it, taxRateId: "", taxManual: false, amount: calc.amount, vatAmount: calc.vatAmount };
        }),
      }));
      return;
    }
    const row = rates.find((r) => r.id === value);
    if (!row) return;
    const fraction = Math.min(100, Math.max(0, Number(row.rate))) / 100;
    setForm((p) => ({
      ...p,
      taxRateId: row.id,
      rateLocked: false,
      vatKind: kindForRate(row.name, row.rate),
      vatRatePct: row.rate,
      items: p.items.map((it) => {
        if (it.taxManual) return it;
        const calc = inclLineAmount(it, fraction, inclKeepsGross());
        return { ...it, taxRateId: "", taxManual: false, amount: calc.amount, vatAmount: calc.vatAmount };
      }),
    }));
  };

  // Fix 956 (General): a tax-free customer: a new document dated within the certificate starts with the exempt rate, and goes back to
  // the usual rate when the customer or the date changes. A rate the person chooses afterwards stays.
  const freeCustomer = activeRegime() === "GEN" && !noTaxCompany() ? customers.find((row) => row.id === form.customerId) : undefined;
  const taxFree = taxFreeOn(freeCustomer, form.date);
  const freeRate = taxFree ? exemptRateOf(rates, form.date)?.id || "" : "";
  const taxFreeText = freeCustomer?.tax_free ? (taxFree && rates.length && !freeRate ? NO_EXEMPT_RATE : taxFreeWord(freeCustomer, form.date, taxWord())) : "";
  taxFreeRef.current = Boolean(freeRate) && form.taxRateId === freeRate;
  useEffect(() => {
    if (initial?.id || currentId || !rates.length) return;
    if (freeRate) {
      if (freeApplied.current === freeRate) return;
      freeApplied.current = freeRate;
      setForm((p) => ({ ...p, items: p.items.map((it) => ({ ...it, taxRateId: "", taxManual: false, taxSource: "document" })) }));
      chooseRate(freeRate);
    } else if (freeApplied.current) {
      const was = freeApplied.current;
      freeApplied.current = "";
      const usual = rates.find((r) => r.isDefault && r.isActive) || rates.find((r) => r.isActive);
      if (usual && formRef.current.taxRateId === was) chooseRate(usual.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs only when the exempt rate starts or stops being the right one
  }, [freeRate, rates.length]);

  const showSupply = kind === "invoice" && packFeatures("").partyState && Boolean(settings?.gst_export_enabled || form.supplyType);
  const chooseSupply = (value: string) => {
    const type = normalizeSupplyType(value) || "";
    const wantZero = type && isWithoutPayment(type);
    if (type && isExportSupply(type)) placeManual.current = true;
    const pick = rates.find((r) => r.isActive && (wantZero ? kindForRate(r.name, r.rate) === "ZERO" : Number(r.rate) > 0 && kindForRate(r.name, r.rate) === "STANDARD"));
    setForm((p) => ({
      ...p,
      supplyType: type,
      ...(type && isExportSupply(type) ? { placeOfSupplyId: FOREIGN_PLACE_ID } : {}),
    }));
    if (type && pick && (wantZero ? form.vatKind !== "ZERO" : form.vatKind !== "STANDARD")) chooseRate(pick.id);
  };
  const rateChoices = rates.filter((r) => r.isActive || r.id === form.taxRateId);
  const vatValue = form.vatKind === "REVERSE" && !form.taxRateId ? "REVERSE" : form.taxRateId;
  const showReverse = form.vatKind === "REVERSE";
  const frozenLabelPct = form.rateLocked ? vatPercent : null;
  const vatSelect = (
    <Select data-quote-tax="" value={vatValue} onChange={(e) => chooseRate(e.target.value)}>
      {rateChoices.length ? rateChoices.map((r) => {
        const shown = frozenLabelPct != null && r.id === form.taxRateId && Math.abs(Number(r.rate) - frozenLabelPct) > 0.001
          ? frozenLabelPct
          : r.rate;
        return <option key={r.id} value={r.id}>{vatOptionLabel(r.name, shown)}</option>;
      }) : (
        <option value="">{`${taxWord()} (${formatVatPercent(Number(settings?.vat_rate ?? vatPercent))})`}</option>
      )}
      {showReverse ? <option value="REVERSE">Reverse charge</option> : null}
    </Select>
  );
  const placeSelect = (
    <Select value={form.placeOfSupplyId} onChange={(e) => {
      const value = e.target.value;
      if (kind !== "invoice") {
        setForm({ ...form, placeOfSupplyId: value });
        return;
      }
      if (!value) return;
      placeManual.current = true;
      setForm({ ...form, placeOfSupplyId: value });
    }}>
      <option value="">—</option>
      {places.filter((p) => p.isActive || p.id === form.placeOfSupplyId).map((p) => (
        <option key={p.id} value={p.id}>{p.code ? `${p.name} (${p.code})` : p.name}</option>
      ))}
    </Select>
  );

  async function fillFromSource(sourceKind: "quotation" | "proforma", id: string) {
    if (!id) return;
    try {
      if (sourceKind === "quotation") {
        const d = await getQuotation({ data: { id } });
        if (d.status === "CONVERTED") {
          setError("This quotation is already converted");
          return;
        }
        setPickingCustomer(!d.customerId);
        setShowRef(true);
        if (Number(d.discount) !== 0) setShowDiscount(true);
        setSourceHint(`From quotation ${d.quotationNo}. Nothing is saved until you press Save. Saving creates the ${kind === "invoice" ? "tax invoice" : "proforma"} and marks the quotation converted.`);
        setForm((p) => ({
          ...p,
          quotationId: id,
          proformaId: "",
          customerId: d.customerId,
          customerCode: d.customerCode,
          customerName: d.customerName,
          customerPhone: d.customerPhone,
          customerTrn: d.customerTrn,
          customerAddress: d.customerAddress,
          paymentTerms: d.terms || p.paymentTerms,
          salesPerson: d.salesPerson,
          discount: inclKeepsGross() && d.discountIncl != null ? d.discountIncl : d.discount,
          notes: d.notes,
          taxRateId: d.taxRateId || p.taxRateId,
          placeOfSupplyId: d.placeOfSupplyId || p.placeOfSupplyId,
          vatRatePct: d.vatRatePct == null ? p.vatRatePct : d.vatRatePct,
          rateLocked: false,
          vatKind: (() => {
            const row = rates.find((r) => r.id === d.taxRateId);
            return row ? kindForRate(row.name, row.rate) : p.vatKind;
          })(),
          items: d.items.length
            ? d.items.map((it, index) => ({
                id: nid(),
                itemId: it.itemId,
                description: it.description,
                extraDesc: index === 0 && settings?.quotation_reference_on === true ? quotationReference(it.extraDesc, d.quotationNo, d.quotationDate) : it.extraDesc || "",
                quantity: it.quantity,
                ...(inclKeepsGross() && it.unitPriceIncl != null ? { unitPrice: it.unitPriceIncl, inclTick: true, inclDirty: false } : { unitPrice: it.unitPrice }),
                amount: it.amount,
                vatAmount: it.vatAmount,
                unitCode: it.unit || "",
                unitFactor: it.unitFactor,
                taxRateId: it.taxRateId && d.taxRateId && it.taxRateId !== d.taxRateId ? it.taxRateId : "",
                taxManual: Boolean(it.taxRateId && d.taxRateId && it.taxRateId !== d.taxRateId),
              }))
            : p.items,
        }));
      } else {
        const d = await getProforma({ data: { id } });
        if (d.status === "CONVERTED") {
          setError("This proforma is already converted");
          return;
        }
        setPickingCustomer(!d.customerId);
        setShowRef(true);
        if (Number(d.discount) !== 0) setShowDiscount(true);
        setSourceHint(`From proforma ${d.proformaNo}. Nothing is saved until you press Save. Saving creates the tax invoice and marks the proforma converted.`);
        setForm((p) => ({
          ...p,
          proformaId: id,
          quotationId: "",
          customerId: d.customerId,
          customerCode: d.customerCode,
          customerName: d.customerName,
          customerPhone: d.customerPhone,
          customerTrn: d.customerTrn,
          customerAddress: d.customerAddress,
          paymentTerms: d.terms || p.paymentTerms,
          salesPerson: d.salesPerson,
          discount: inclKeepsGross() && d.discountIncl != null ? d.discountIncl : d.discount,
          notes: d.notes,
          taxRateId: d.taxRateId || p.taxRateId,
          placeOfSupplyId: d.placeOfSupplyId || p.placeOfSupplyId,
          vatRatePct: d.vatRatePct == null ? p.vatRatePct : d.vatRatePct,
          rateLocked: false,
          vatKind: (() => {
            const row = rates.find((r) => r.id === d.taxRateId);
            return row ? kindForRate(row.name, row.rate) : p.vatKind;
          })(),
          items: d.items.length
            ? d.items.map((it) => ({
                id: nid(),
                itemId: it.itemId,
                description: it.description,
                extraDesc: it.extraDesc || "",
                quantity: it.quantity,
                ...(inclKeepsGross() && it.unitPriceIncl != null ? { unitPrice: it.unitPriceIncl, inclTick: true, inclDirty: false } : { unitPrice: it.unitPrice }),
                amount: it.amount,
                vatAmount: it.vatAmount,
                unitCode: it.unit || "",
                unitFactor: it.unitFactor,
                taxRateId: it.taxRateId && d.taxRateId && it.taxRateId !== d.taxRateId ? it.taxRateId : "",
                taxManual: Boolean(it.taxRateId && d.taxRateId && it.taxRateId !== d.taxRateId),
              }))
            : p.items,
        }));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load document");
    }
  }

  useEffect(() => {
    if (!fromSource?.id || initial?.id) return;
    const key = `${fromSource.kind}:${fromSource.id}`;
    if (sourceApplied.current === key) return;
    if (!rates.length) {
      const wait = window.setTimeout(() => {
        if (sourceApplied.current === key) return;
        sourceApplied.current = key;
        void fillFromSource(fromSource.kind, fromSource.id);
      }, 400);
      return () => window.clearTimeout(wait);
    }
    sourceApplied.current = key;
    void fillFromSource(fromSource.kind, fromSource.id);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- fillFromSource is rebuilt every render; the source is filled once per source key
  }, [fromSource?.id, fromSource?.kind, rates, initial?.id]);

  const noLabel = kind === "invoice" ? "Invoice No (auto if empty)" : kind === "quotation" ? "Quotation No" : "Proforma No";
  const fNo = (
    <Field label={compact ? noLabel.replace(" (auto if empty)", "") : noLabel}>
      <Input value={form.no} onChange={(e) => setForm({ ...form, no: e.target.value })} placeholder={nextPreview.no ? `Next ${nextPreview.no}` : "Auto-generated"} />
    </Field>
  );
  // Fix 406: the due date the server works out when none is typed (terms text, else the customer's credit days).
  const dueCustomer = customers.find((row) => row.id === form.customerId);
  let autoDue = form.date;
  try {
    autoDue = dueDateFor(form.date, { termsText: form.paymentTerms, partyDays: dueCustomer?.payment_terms_days ?? null });
  } catch {
    autoDue = form.date;
  }
  const fDate = (
    <Field label="Date">
      <Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value, dueDate: form.dueDate && form.dueDate >= e.target.value ? form.dueDate : "" })} />
    </Field>
  );
  const focusReviewField = (field: ReturnType<typeof quotationReviewFields>[number]["field"]) => {
    const selectors = {
      customer: "[data-customer-search] input",
      validity: "[data-quote-validity]",
      price: '[data-line-field="price"]',
      tax: "[data-quote-tax]",
      header: '[aria-label="PDF header"]',
      unit: "[data-missing-unit] input, [data-missing-unit] select",
    };
    if (field === "validity" || field === "tax") setHeaderMore(true);
    requestAnimationFrame(() => {
      const control = document.querySelector<HTMLElement>(`[data-sales-entry] ${selectors[field]}`);
      if (!control) return;
      control.closest("details")?.setAttribute("open", "");
      control.focus();
    });
  };
  const fSlot3 = kind === "quotation" ? (
    <Field label="Valid until">
      <Input data-quote-validity="" type="date" value={form.validUntil} onChange={(e) => setForm({ ...form, validUntil: e.target.value })} />
    </Field>
  ) : kind === "invoice" ? (
    <Field label="DO No">
      <Input value={form.doNo} onChange={(e) => setForm({ ...form, doNo: e.target.value })} />
    </Field>
  ) : (
    <Field label="Sales person">
      <Input value={form.salesPerson} onChange={(e) => setForm({ ...form, salesPerson: e.target.value })} />
    </Field>
  );
  const fPo = (
    <Field label="PO No">
      <Input value={form.poNo} onChange={(e) => setForm({ ...form, poNo: e.target.value })} placeholder="Customer PO" />
    </Field>
  );
  const termsArea = (
    <Textarea
      rows={3}
      value={form.paymentTerms}
      onChange={(e) => setForm({ ...form, paymentTerms: e.target.value })}
    />
  );
  const fPlaceInv = showInvoicePlace ? (
    <Field label="Place of Supply">
      {placeSelect}
    </Field>
  ) : null;
  const fSupply = showSupply ? (
    <Field label="Supply type">
      <Select value={form.supplyType} onChange={(e) => chooseSupply(e.target.value)}>
        <option value="">Ordinary sale</option>
        {Object.entries(SUPPLY_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
      </Select>
    </Field>
  ) : null;
  const fPayment = (
    <div className="relative">
      {kind === "invoice" && !currentId ? <div><PaidCheckbox kind="invoice" method={form.paymentMethod} onChange={(choice) => setForm((previous) => ({ ...previous, paymentMethod: choice.method, cashAccount: choice.account }))} /></div> : null}
    {kind !== "invoice" || currentId || form.paymentMethod !== "CREDIT" ? <Field label="Payment method">
      <Select
        value={form.paymentMethod}
        onChange={(e) => {
          const v = e.target.value;
          // the cash / bank account of one method is not the PDC account of another: start again when switching to or from a cheque
          setForm({ ...form, paymentMethod: v, cashAccount: (v === "CHEQUE") !== (form.paymentMethod === "CHEQUE") ? "" : form.cashAccount });
        }}
      >
        {kind !== "invoice" || currentId ? <option value="CREDIT">Credit (AR)</option> : null}
        <option value="CASH">Cash</option>
        <option value="BANK_TRANSFER">Bank transfer</option>
        <option value="CARD">Card</option>
        {!currentId || form.paymentMethod === "CHEQUE" ? <option value="CHEQUE">Cheque (PDC)</option> : null}
      </Select>
    </Field> : null}
    </div>
  );
  // Fix 639: a General company with no tax has no tax choice (the server saves every new document with no tax).
  const fTax = noTaxCompany() ? null : (
    <Field label={taxWord()}>
      {vatSelect}
    </Field>
  );
  const fCash = form.paymentMethod !== "CREDIT" ? (
    <Field label={form.paymentMethod === "CHEQUE" ? "PDC account" : "Cash / bank"}>
      <MoneySelect method={form.paymentMethod} value={form.cashAccount} onChange={(code) => setForm({ ...form, cashAccount: code })} />
    </Field>
  ) : null;
  const chequeNew = form.paymentMethod === "CHEQUE" && !currentId;
  const receiptFields = chequeNew || settleNow ? (
    <>
      {chequeNew ? (
        <>
          <Field label="Cheque no"><Input value={form.chequeNo || ""} data-cheque-no="" onChange={(e) => setForm({ ...form, chequeNo: e.target.value })} /></Field>
          <Field label="Cheque date"><Input type="date" value={form.chequeDate || ""} data-cheque-date="" onChange={(e) => setForm({ ...form, chequeDate: e.target.value })} /></Field>
        </>
      ) : null}
      {manualRv ? (
        <Field label="Manual RV No"><Input value={form.receiptNo || ""} placeholder="12345 or Cash" onChange={(e) => setForm({ ...form, receiptNo: e.target.value })} /></Field>
      ) : (
        <div className="sm:col-span-2"><NextDocHint kind="receipt" label="Receipt voucher (RV) no" docDate={form.date} allowSkip={settings?.allow_voucher_number_skip === true && can("receipts", "add")} disabled={saving} /></div>
      )}
      {chequeNew ? <p className="text-xs text-muted sm:col-span-2" data-cheque-note="">Saving also makes the Receipt by cheque for the full invoice total. It waits in the PDC register until the cheque is cleared or bounced.</p>
        : <p className="text-xs text-muted sm:col-span-2">Saving creates a receipt voucher for the full invoice total.</p>}
    </>
  ) : receiptVoucherNos?.length ? (
    <Field label="Receipt voucher (RV) no" className="sm:col-span-2"><Input readOnly value={receiptVoucherNos.join(", ")} /></Field>
  ) : null;
  const refProformaField = (
    <Field label="Select Proforma">
      <SearchSelect
        items={openProformas}
        value={form.proformaId}
        onChange={(id) => {
          setForm((p) => ({ ...p, proformaId: id }));
          if (id) void fillFromSource("proforma", id);
        }}
        placeholder="Search open proformas"
        getLabel={(p) => `${p.proformaNo} · ${p.customerName}`}
      />
    </Field>
  );
  const refQuotationField = (
    <Field label="Select Quotation">
      <SearchSelect
        items={openQuotes}
        value={form.quotationId}
        onChange={(id) => {
          setForm((p) => ({ ...p, quotationId: id }));
          if (id) void fillFromSource("quotation", id);
        }}
        placeholder="Search open quotations"
        getLabel={(p) => `${p.quotationNo} · ${p.customerName}`}
      />
    </Field>
  );
  const refProforma = (
    <div className="sm:col-span-2">
      <button type="button" className="text-sm text-primary" onClick={() => setShowRef((v) => !v)}>+ Add reference</button>
      {(showRef || form.proformaId) ? (
        <Field label="Select Proforma" className="mt-2">
          <SearchSelect
            items={openProformas}
            value={form.proformaId}
            onChange={(id) => {
              setForm((p) => ({ ...p, proformaId: id }));
              if (id) void fillFromSource("proforma", id);
            }}
            placeholder="Search open proformas"
            getLabel={(p) => `${p.proformaNo} · ${p.customerName}`}
          />
        </Field>
      ) : null}
    </div>
  );
  const refQuotation = (
    <div className="sm:col-span-2">
      <button type="button" className="text-sm text-primary" onClick={() => setShowRef((v) => !v)}>+ Add reference</button>
      {(showRef || form.quotationId) ? (
        <Field label="Select Quotation" className="mt-2">
          <SearchSelect
            items={openQuotes}
            value={form.quotationId}
            onChange={(id) => {
              setForm((p) => ({ ...p, quotationId: id }));
              if (id) void fillFromSource("quotation", id);
            }}
            placeholder="Search open quotations"
            getLabel={(p) => `${p.quotationNo} · ${p.customerName}`}
          />
        </Field>
      ) : null}
    </div>
  );
  const fPlaceOther = showPlace ? <Field label="Place of Supply">{placeSelect}</Field> : null;
  const boughtItems = emptyItemList(itemListsOn, boughtIds, itemsCat);
  const pickerItems = itemHits ?? (boughtItems && boughtItems.length ? boughtItems : []);
  const shipCust = customers.find((row) => row.id === form.customerId);
  const shipPlace = places.find((place) => place.id === (form.placeOfSupplyId || shipCust?.place_of_supply_id));
  const shipCustomer = shipCust ? { name: shipCust.name, gstin: shipCust.trn || "", state: shipPlace?.name || "", address: shipCust.address || "" } : null;
  const gstxBlock = kind === "invoice" && packFeatures("").partyState && settings?.gst_doc_extras !== false ? (
    <GstExtraFields value={form.gstx} onChange={(next) => setForm((p) => ({ ...p, gstx: next }))} invoiceDate={form.date} einvoice={settings?.gst_einvoice_applicable === true} customer={shipCustomer} />
  ) : null;
  const moreCount = filledCount(
    kind === "invoice"
      ? [form.doNo, form.poNo, form.supplyType, form.proformaId, form.quotationId, hasGstExtra(form.gstx) ? "gst" : ""]
      : kind === "quotation"
        ? [form.paymentTerms]
        : [form.paymentTerms, form.quotationId, form.salesPerson],
  );
  const moreHint = kind === "invoice"
    ? `DO No, PO No, ${showInvoicePlace ? "Place of Supply, " : ""}${taxWord()}${showSupply ? ", Supply type" : ""}, Select Proforma or Quotation`
    : kind === "quotation"
      ? `Valid until, ${showPlace ? "Place of Supply, " : ""}${taxWord()}, Payment terms`
      : `Sales person, ${showPlace ? "Place of Supply, " : ""}${taxWord()}, Select Quotation, Payment terms`;

  // Fix 855: balance, overdue and credit limit of the customer; stock and last price of each line
  const facts = useSaleFacts(compact && (settings?.sale_customer_row !== false || settings?.sale_line_facts !== false), form.customerId, form.items);
  const addsToBalance = kind === "invoice" && !currentId && form.paymentMethod === "CREDIT" ? payable : 0;
  const creditOver = addsToBalance > 0 && facts.party ? creditState(facts.party, addsToBalance)?.over || 0 : 0;
  const applyLastPrice = (lineId: string, price: number, incl: boolean) => updateLine(lineId, { unitPrice: price, priceHint: "", inclDirty: false, inclTick: incl, priceIncludesVat: false });
  const lineFacts = (it: Line) => {
    const item = compact && it.itemId ? facts.items[it.itemId] : undefined;
    return item ? <LineFacts item={item} short={item.kind || (currentId && kind === "invoice") ? 0 : shortOf(form.items, it.itemId || "", item.stock)} party={Boolean(form.customerId)} factor={it.unitFactor || 1} keepsGross={keepGross} onPrice={(price, incl) => applyLastPrice(it.id, price, incl)} /> : null;
  };

  const jobOptions = kind === "invoice" && jobs.enabled ? invoiceJobOptions(form.customerId, jobs.jobs, (initial?.id || currentId) ? form.items.map((line) => line.jobId || "") : []) : [];
  const seesBalance = settings?.sale_customer_row !== false && can("customers", "view") && can("partyLists", "view");

  const customerHead = (
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold">Customer</h2>
          {form.customerId && !pickingCustomer ? (
            <button type="button" className="text-xs text-primary" onClick={() => setPickingCustomer(true)}>Change</button>
          ) : null}
        </div>
  );
  const customerPicker = !form.customerId || pickingCustomer ? (
        <div data-customer-search="">
        <Field label="Customer">
          <SearchSelect
            items={customers}
            createLabel="Add customer"
            getCreateName={p => p.name}
            onCreate={can("customers", "add") ? name => {
              void openAppPath(masterCreatePath("customer", name), `sjmr_new_customer_${encodeURIComponent(name)}`, "New customer", { separate: true }).then(setError).catch(e => setError(e instanceof Error ? e.message : "Could not open the form"));
            } : undefined}
            emptyItems={partyListsOn(settings, can("partyLists", "view")) ? recentCustomers : undefined}
            getMeta={partyListsOn(settings, can("partyLists", "view")) ? (c) => `Balance ${balanceText(c.balance)}` : undefined}
            value={form.customerId}
            onChange={(id, c) => {
              if (!c) {
                setForm((p) => {
                  const unsaved = !(initial?.id || currentId || p.id);
                  const next = invoiceJobsAfterCustomerChange({
                    unsaved,
                    customerId: "",
                    catalogLoaded: jobs.loaded,
                    catalog: jobs.jobs,
                    headerJobId: p.headerJobId,
                    items: p.items,
                  });
                  return {
                    ...p,
                    customerId: "",
                    customerCode: "",
                    customerName: "",
                    customerPhone: "",
                    customerTrn: "",
                    customerAddress: "",
                    headerJobId: next.headerJobId,
                    items: incomesAfterJobChange(p.items, next.items, jobs.jobs, incomeDefaultRef.current),
                  };
                });
                return;
              }
              setPickingCustomer(false);
              setForm((p) => {
                const unsaved = !(initial?.id || currentId || p.id);
                const next = kind === "invoice"
                  ? invoiceJobsAfterCustomerChange({
                      unsaved,
                      customerId: c.id,
                      catalogLoaded: jobs.loaded,
                      catalog: jobs.jobs,
                      headerJobId: p.headerJobId,
                      items: p.items,
                    })
                  : { headerJobId: p.headerJobId, items: p.items };
                return {
                ...p,
                customerId: c.id,
                customerCode: c.customer_code,
                customerName: c.name,
                customerPhone: partyPhones(c),
                customerTrn: c.trn || "",
                customerAddress: partyAddress(c.address, c.city),
                headerJobId: next.headerJobId,
                items: next.items,
                placeOfSupplyId: kind === "invoice"
                  ? invoicePlaceFromCustomer({
                      existing: Boolean(initial?.id || currentId || p.id),
                      manual: placeManual.current,
                      currentId: p.placeOfSupplyId,
                      customerPlaceId: c.place_of_supply_id,
                      defaultId: defaultPlaceId,
                    })
                  : p.placeOfSupplyId,
              };
              });
            }}
            onEnterAdvance={() => {
              const id = formRef.current.items[0]?.id;
              if (id) focusLineField(id, "item");
            }}
            placeholder="Search name, code, phone, city or address"
            getLabel={(c) => `${c.customer_code} · ${c.name}`}
            getHint={(c) => c.phone1 || ""}
          />
        </Field>
        </div>
  ) : null;
  const customerSummary = form.customerName ? (
          <div className="mt-2 rounded-md bg-white px-3 py-2 text-sm leading-snug">
            <div className="font-semibold text-[#111827]">{form.customerName}</div>
            <div className="break-words text-[#6B7280] sm:truncate" title={[form.customerCode, form.customerPhone, form.customerTrn ? `${packFeatures("").taxIdLabel} ${form.customerTrn}` : "", form.customerAddress].filter(Boolean).join(" · ")}>
              {[form.customerCode, form.customerPhone, form.customerTrn ? `${packFeatures("").taxIdLabel} ${form.customerTrn}` : "", form.customerAddress].filter(Boolean).join(" · ")}
            </div>
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted">No customer selected</p>
  );
  const customerText = [form.customerCode, form.customerPhone, form.customerTrn ? `${packFeatures("").taxIdLabel} ${form.customerTrn}` : "", form.customerAddress].filter(Boolean).join(" · ");
  const fDue = (
    <Field label={form.dueDate ? "Due date (typed)" : "Due date"}>
      <Input type="date" min={form.date} value={form.dueDate || autoDue} title={form.dueDate ? "Typed. Clear the box to follow the payment terms again." : "From the payment terms"} onChange={(e) => setForm({ ...form, dueDate: !e.target.value || e.target.value === autoDue ? "" : e.target.value })} />
    </Field>
  );
  const moreButton = (
    <button type="button" className="whitespace-nowrap text-[13px] font-medium text-primary hover:underline" aria-expanded={headerMore} title={moreHint} data-more-link="" onClick={() => setHeaderMore((v) => !v)}>
      More details{moreCount ? ` (${moreCount})` : ""} {headerMore ? "▴" : "▾"}
    </button>
  );
  const taxFreeNote = taxFreeText ? <p className={`text-[13px] ${taxFree && freeRate ? "text-muted" : "text-warn"}`} data-tax-free="">{taxFreeText}</p> : null;
  const listNote = priceList ? (
    <span className="inline-flex flex-wrap items-center gap-x-2 text-[13px] text-muted" data-price-list="">Price list <span className="font-medium text-fg">{priceList.name}</span>
      {form.items.some((l) => l.itemId) ? <button type="button" className="font-medium text-primary hover:underline" onClick={() => void takeListPrices()}>Use its prices on all lines</button> : null}</span>
  ) : null;
  const priceMemory = kind === "invoice" || kind === "quotation" || kind === "proforma" ? (
          <>{taxFreeNote}{listNote}<PriceMemoryPanel
            kind={kind}
            enabled={Boolean(settings?.price_memory_enabled)}
            partyId={form.customerId}
            fresh={!form.id}
            inline={compact}
            onApply={applyPriceLoad}
            needsReplace={() => meaningfulInvoiceItems(formRef.current.items)}
            onDuplicateItems={kind === "invoice" && !form.id && !currentId ? (row) => { void copyItemsFromInvoice(row.id); } : undefined}
            party={{
              kind,
              customerId: form.customerId,
              customerCode: form.customerCode,
              customerName: form.customerName,
              customerPhone: form.customerPhone,
              customerTrn: form.customerTrn,
              customerAddress: form.customerAddress,
              items: [],
            }}
          /></>
  ) : null;
  const billingNote = kind === "invoice" && form.billingPercent > 0 ? (
          <p className="mt-2 text-xs text-muted">Progress billing {form.billingPercent}%. The net amount must stay the billing amount or the job will refuse the save. The percentage is stored with the invoice. It is not calculated again later.</p>
  ) : null;
  return (
    <div className="mx-auto max-w-6xl space-y-4 rounded-xl bg-[#F5F7FA] p-3 sm:p-4" data-sales-entry="1" data-compact={compact ? "" : undefined}>
      <div className="doc-head sticky top-0 z-30 -mx-3 flex flex-col gap-3 border-b border-border bg-[#F5F7FA]/95 px-3 py-2 backdrop-blur sm:-mx-4 sm:flex-row sm:items-center sm:justify-between sm:px-4">
        <div className={compact ? "flex min-w-0 flex-wrap items-baseline gap-x-2.5" : undefined}>
          <h1 className={`font-display font-semibold text-[#111827] ${compact ? "text-xl" : "text-2xl"}`}>{title}</h1>
          <p className="text-sm text-[#6B7280]">{form.no || nextPreview.no || "Auto"}</p>
          {sourceHint && !compact ? <p className="mt-1 max-w-xl text-sm text-[#6B7280]">{sourceHint}</p> : null}
        </div>
        <div className="doc-head-actions flex flex-wrap items-center gap-2">
          {!classic ? (
            <div className="mr-2 text-right leading-tight" aria-live="polite" data-form-total="">
              <div className="text-[11px] text-[#6B7280]">Total</div>
              <div className="text-lg font-bold tabular-nums text-[#111827]">{formatCurrency(kind === "invoice" ? payable : totals.totalAmount)}</div>
            </div>
          ) : null}
          <Button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => askSave()} disabled={saving || gate.hold || pdfBusy || !allowSave} data-sjmr-save="1">
            <Save className="h-4 w-4" /> {saving ? "Saving…" : "Save"}
          </Button>
          {compact && !currentId ? (
            <Button type="button" variant="secondary" onMouseDown={(e) => e.preventDefault()} onClick={() => askSave(true)} disabled={saving || gate.hold || pdfBusy || !allowSave} data-save-print="">
              <Printer className="h-4 w-4" /> Save &amp; Print
            </Button>
          ) : null}
          <NewDocButton to={newTo} />
          {kind === "invoice" && !initial?.id && !currentId && !form.id && !form.quotationId && !form.proformaId ? <CopyLastInvoice customerId={form.customerId} onLines={copyItemsFromInvoice} onNote={setError} onWhole={(id) => { dupApplied.current = ""; setSourceHint(""); setCopyOf((p) => ({ id, n: p.n + 1 })); }} /> : null}
          {compact && !currentId ? null : <>
          <Button
            variant="secondary"
            type="button"
            disabled={!currentId}
            onClick={() => {
              if (kind === "quotation" && (saving || formStamp(formRef.current) !== cleanRef.current)) { setError("Save quotation before export"); return; }
              if (currentId) openPrintPreview(printKind, currentId);
            }}
          >
            <Printer className="h-4 w-4" /> Print
          </Button>
          <Button
            variant="secondary"
            type="button"
            disabled={!currentId || pdfBusy}
            onClick={async () => {
              if (!currentId) return;
              if (kind === "quotation" && (saving || formStamp(formRef.current) !== cleanRef.current)) { setError("Save quotation before export"); return; }
              setPdfBusy(true);
              setError("");
              try {
                const pdf = await generateDocumentPdf({
                  kind: printKind,
                  id: currentId,
                  docNo: form.no || currentId,
                  partyName: form.customerName,
                  pdfRoot: settings?.pdf_root_folder || settings?.invoice_pdf_folder || "",
                  open: true,
                });
                if (!pdf.ok) setError(pdf.error || "Could not create PDF");
              } catch (e) {
                setError(e instanceof Error ? e.message : "Could not create PDF");
              } finally {
                setPdfBusy(false);
              }
            }}
          >
            {pdfBusy && !officeBusy ? "PDF…" : "PDF"}
          </Button>
          {kind === "quotation" ? (["docx", "xlsx"] as const).map((format) => <Button key={format} type="button" variant="secondary" disabled={pdfBusy || saving} onClick={async () => {
            if (!currentId || formStamp(formRef.current) !== cleanRef.current) { setError("Save quotation before export"); return; }
            setPdfBusy(true); setOfficeBusy(format); setError("");
            try { await exportQuotation(currentId, format, can("quotations", "edit")); }
            catch (e) { setError(e instanceof Error ? e.message : "Could not export quotation"); }
            finally { setPdfBusy(false); setOfficeBusy(null); }
          }}>{format === "docx" ? (officeBusy === format ? "Word…" : "Word") : (officeBusy === format ? "Excel…" : "Excel")}</Button>) : null}
          {(kind === "invoice" || kind === "quotation" || kind === "proforma") ? (
            <WhatsAppSendButton
              docType={kind === "proforma" ? "proforma" : kind}
              screen={kind === "proforma" ? "proforma" : "invoice"}
              docId={currentId}
              docNo={form.no}
              partyName={form.customerName}
              pdfRoot={settings?.pdf_root_folder || settings?.invoice_pdf_folder || ""}
            />
          ) : null}
          {kind === "invoice" || kind === "proforma" ? (
            <WhatsAppSendMeButton
              docType={kind === "proforma" ? "proforma" : "invoice"}
              docId={currentId}
              docNo={form.no}
              partyName={form.customerName}
              pdfRoot={settings?.pdf_root_folder || settings?.invoice_pdf_folder || ""}
            />
          ) : null}
          </>}
          <div className="relative" ref={moreRef}>
            <Button variant="secondary" type="button" aria-label="More actions" aria-expanded={moreOpen} onClick={() => setMoreOpen((v) => !v)}>
              <MoreHorizontal className="h-4 w-4" />
            </Button>
            {moreOpen ? (
              <div className="absolute right-0 z-40 mt-1 w-52 rounded-md border border-border bg-white p-1 shadow-md">
                <a href={locationKeepingChild(listTo)} className="flex items-center gap-2 rounded px-3 py-2 text-sm hover:bg-[#F5F7FA]" onClick={() => setMoreOpen(false)}>
                  <List className="h-4 w-4" /> List
                </a>
                {currentId ? (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm hover:bg-[#F5F7FA]"
                    onClick={() => {
                      setMoreOpen(false);
                      setCurrentId(undefined);
                      setForm((p) => ({ ...p, no: "", id: undefined, quotationId: "", proformaId: "" }));
                      setSuccess("Duplicated — save to create a new document");
                    }}
                  >
                    Duplicate
                  </button>
                ) : null}
                {currentId && kind === "invoice" && packFeatures("").partyState ? (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm hover:bg-[#F5F7FA]"
                    onClick={() => {
                      setMoreOpen(false);
                      void irnFile({ data: { kind: "invoice", id: currentId } })
                        .then((r) => {
                          if (r.problems.length) setError(`E-invoice file not built: ${r.problems.join(" ")}`);
                          else { setError(""); downloadTextFile(r.fileName, r.json); setSuccess("E-invoice JSON file saved. Upload it on the e-invoice portal."); }
                        })
                        .catch((err) => setError(err instanceof Error ? err.message : "Could not build the e-invoice file"));
                    }}
                  >
                    E-invoice JSON
                  </button>
                ) : null}
                {currentId && kind === "quotation" ? ([["proformas", "Convert to proforma"], ["invoices", "Convert to tax invoice"]] as const).filter(([to]) => can(to, "add")).map(([to, label]) => (
                  <button
                    key={to}
                    type="button"
                    className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm hover:bg-[#F5F7FA]"
                    onClick={() => {
                      setMoreOpen(false);
                      void openAppPath(`/${to}/new?fromQuotation=${encodeURIComponent(currentId)}`, `sjmr_${to}_from_${currentId}`, label).then((message) => { if (message) setError(message); });
                    }}
                  >
                    {label}
                  </button>
                )) : null}
                {currentId && kind === "invoice" && packFeatures("").partyState ? (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm hover:bg-[#F5F7FA]"
                    onClick={() => { setMoreOpen(false); setEwayFileOpen(true); }}
                  >
                    E-way bill JSON
                  </button>
                ) : null}
                {currentId && kind === "invoice" && eInvoiceOn ? (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded px-3 py-2 text-left text-sm hover:bg-[#F5F7FA]"
                    onClick={() => {
                      setMoreOpen(false);
                      void makeEInvoiceFile("invoice", currentId)
                        .then((r) => {
                          if (r.ok) { setError(""); setSuccess(`E-invoice file saved: ${r.fileName}. Nothing was sent.`); }
                          else setError(`E-invoice file not made: ${r.problems.join(" ")}`);
                        })
                        .catch((err) => setError(err instanceof Error ? err.message : "Could not build the e-invoice file"));
                    }}
                  >
                    E-invoice file (XML)
                  </button>
                ) : null}
                <Link to="/invoice-design" className="flex items-center gap-2 rounded px-3 py-2 text-sm hover:bg-[#F5F7FA]" onClick={() => setMoreOpen(false)}>
                  <Palette className="h-4 w-4" /> Design
                </Link>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {currentId && kind === "invoice" && eInvoiceOn ? <EInvoicePanel kind="invoice" id={currentId} /> : null}
      {currentId && kind === "invoice" && ewayFileOpen ? <EwayFilePanel id={currentId} onClose={() => setEwayFileOpen(false)} /> : null}
      {currentId && kind === "invoice" ? <GstPortalBox kind="invoice" id={currentId} /> : null}
      {error && <Alert tone="danger">{error}</Alert>}
      {noTypedLines && (form.proformaId || form.quotationId) && form.items.some(line => line.description.trim() && !line.itemId) ? (
        <Card className="space-y-3"><h3 className="font-semibold">Link source lines before invoicing</h3><p className="text-sm text-muted">Choose an existing item below, or register a new Inventory, Assembly or genuine Service item. Your agreed quantity, price and technical description are kept. Assembly stock must be built or otherwise received before it is sold.</p>
          {form.items.filter(line => line.description.trim() && !line.itemId).map(line => <Field key={line.id} label={line.description}><SearchSelect items={pickerItems} onSearch={searchSaleItems} searching={itemSearching} value="" placeholder="Search and link an item" getCode={i => i.code || ""} getLabel={i => salesDisplayName(i.name,i.sales_description)} createLabel="Register new item" getCreateName={i=>i.name} onCreate={can("inventory","add") ? name=>{void openAppPath(masterCreatePath("item",name),`sjmr_new_item_${encodeURIComponent(name)}`,"New item",{separate:true}).then(setError).catch(e=>setError(e instanceof Error?e.message:"Could not open Items"));}:undefined} onChange={(_id,item)=>{if(item)void pickSalesItem(line.id,item);}}/>{can("inventory","add") ? <div className="mt-2"><AddServiceItem name={line.description.trim()} unit={line.unitCode || ""} price={Number(line.unitPrice) || 0} onError={setError} onCreated={async (itemId)=>{const rows=(await listItems({data:{type:"SALE",picker:true,ids:[itemId]}})) as ItemOpt[]; setItemsCat((prev)=>mergeById(prev,rows)); const made=rows.find(r=>r.id===itemId); if(made) await pickSalesItem(line.id,made); else setError("The service item was added. Choose it in the list above.");}}/></div> : null}</Field>)}
          <Button type="button" variant="secondary" onClick={()=>{const ids=pickerLoadIds(form.items.map((line)=>line.itemId||""), boughtIds); void listItems({data:{type:"SALE",picker:true,ids}}).then(rows=>setItemsCat((prev)=>mergeById(prev,rows as ItemOpt[]))).catch(e=>setError(e instanceof Error?e.message:"Could not refresh items"));}}>Refresh item list</Button>
        </Card>
      ) : null}

      {conflictNote && <Alert tone="danger">{conflictNote}</Alert>}
      {success && <Alert tone="success">{success}</Alert>}
      {refreshFailed && currentId ? (
        <Button type="button" variant="secondary" onClick={() => {
          const id = currentId;
          const docKind = kind === "invoice" ? "invoice" : kind === "quotation" ? "quotation" : "proforma";
          const load = docKind === "invoice"
            ? () => getInvoice({ data: { id } })
            : docKind === "quotation"
              ? () => getQuotation({ data: { id } })
              : () => getProforma({ data: { id } });
          void storeCommittedDetail(qc, { company: settings?.company_name || "", kind: docKind, id, load }).then((ok) => {
            setRefreshFailed(!ok);
            if (ok) setSuccess("Details refreshed.");
          });
        }}>Retry refresh</Button>
      ) : null}
      {replaceAsk ? (
        <div ref={replaceRef} className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" data-sjmr-confirm="">
          <Card className="w-full max-w-md space-y-3" role="dialog" aria-modal="true">
            <p className="text-sm">Replace current invoice items with items from {replaceAsk.no}?</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" data-dialog-cancel="" onClick={() => setReplaceAsk(null)}>Cancel</Button>
              <Button type="button" data-dialog-confirm="" onClick={confirmCopiedLines}>Replace items</Button>
            </div>
          </Card>
        </div>
      ) : null}
      <SaveWarnDialog
        open={Boolean(stockWarn)}
        message={stockWarn}
        onCancel={dismissStockWarn}
        onContinue={() => {
          setStockWarn("");
          void save(true, true);
        }}
      />
      <SaveWarnDialog
        open={Boolean(typedWarn)}
        message={typedWarn}
        onCancel={dismissTypedWarn}
        onContinue={() => {
          setTypedWarn("");
          void save(false, true);
        }}
      />
      {placeNeed ? (
        <div ref={placeRef} className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="presentation" data-sjmr-confirm="">
          <Card className="w-full max-w-md" role="dialog" aria-modal="true" aria-labelledby="place-need-title">
            <h2 id="place-need-title" className="font-semibold text-[#111827]">Place of Supply</h2>
            <p className="mt-2 text-sm text-[#111827]">{INVOICE_PLACE_REQUIRED}</p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button variant="secondary" type="button" data-dialog-cancel="" onClick={() => setPlaceNeed(false)}>Close</Button>
              <Button
                type="button"
                data-dialog-confirm=""
                onClick={() => openPlaceSettings()}
              >
                Open Place of Supply Settings
              </Button>
            </div>
          </Card>
        </div>
      ) : null}
      {saveAsk ? (
        <div ref={saveAskRef} className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4" role="presentation" data-sjmr-confirm="">
          <Card className="w-full max-w-md" role="dialog" aria-modal="true" aria-labelledby="save-ask-title">
            <h2 id="save-ask-title" className="font-semibold text-[#111827]">Save</h2>
            <p className="mt-2 text-sm text-[#111827]">
              {printAfter ? `Save this ${kind} of ${formatCurrency(kind === "invoice" ? payable : totals.totalAmount)} and open Print preview?` : kind === "quotation" ? "Do you want to save this quotation?" : kind === "proforma" ? "Do you want to save this proforma?" : "Do you want to save this invoice?"}
            </p>
            {creditOver > 0 && facts.party?.limit && (facts.party.rule ?? "SHOW") === "SHOW" ? <p className="mt-3 rounded-lg bg-warn-bg px-3 py-2 text-sm text-warn" data-credit-warning="">This invoice takes {form.customerName} over the credit limit of {formatCurrency(facts.party.limit)} by {formatCurrency(creditOver)}. You can still save it.</p> : null}
            <div className="mt-4 flex justify-end gap-2">
              <Button
                variant="secondary"
                type="button"
                data-dialog-cancel=""
                onClick={() => {
                  setSaveAsk(false);
                  saveAskFocus.current?.focus();
                }}
              >
                No
              </Button>
              <Button
                type="button"
                data-dialog-confirm=""
                onClick={() => {
                  setSaveAsk(false);
                  void save();
                }}
              >
                {printAfter ? "Yes, save and print" : "Yes"}
              </Button>
            </div>
          </Card>
        </div>
      ) : null}

      {kind === "quotation" ? <Card className={compact ? "flex flex-wrap items-baseline gap-x-4 gap-y-1 p-3 md:px-4 md:py-2" : "space-y-2"} data-quotation-review="1"><h2 className={compact ? "text-sm font-semibold" : "font-semibold"}>Review before sending</h2><p className={compact ? "hidden" : "text-xs text-muted"}>Advice only. You can still save with one described item.</p>{quotationReviewFields({customerId:form.customerId,validUntil:form.validUntil,total:totals.totalAmount,quotation:form.quotation,items:form.items},localTodayISO()).map(({ field, message }) => <button type="button" key={field} className="block text-left text-sm text-warn underline" onClick={() => focusReviewField(field)}>{message}</button>)}<details><summary className="cursor-pointer text-sm text-primary">Review item quantities and units</summary><ul className="mt-2 space-y-1 text-sm">{form.items.filter(line=>line.description.trim()).map(line=><li key={line.id}>{itemsCat.find(item=>item.id===line.itemId)?.name||line.description}: {line.quantity} {line.unitCode||"(unit not entered)"}</li>)}</ul></details></Card> : null}
      {kind === "quotation" ? <Card className={compact ? "flex flex-wrap items-center gap-x-4 gap-y-1 p-3 md:px-4 md:py-2 [&_button]:min-h-8 [&_button]:h-8 [&_button]:text-[13px]" : undefined}><div className="flex flex-wrap gap-2" role="tablist" aria-label="Quotation type">{(["standard","professional"] as const).map(mode=><Button key={mode} type="button" role="tab" aria-selected={(form.quotation?.layoutMode||"standard")===mode} variant={(form.quotation?.layoutMode||"standard")===mode?"primary":"secondary"} onClick={()=>setForm(p=>({...p,quotation:{...quotationDetails(p.quotation),layoutMode:mode}}))}>{mode==="professional"?"Professional":"Standard"}</Button>)}</div></Card>:null}
      {kind === "quotation" && form.quotation?.layoutMode==="professional" ? <QuotationProfessionalForm
        savedId={currentId}
        form={form} setForm={setForm} customer={<>{customerHead}{customerPicker}{customerSummary}</>}
        fields={<>{fNo}{fDate}{fSlot3}</>} taxes={<>{fTax}{fPlaceOther}</>}
        catalog={itemsCat} searchItems={pickerItems} onSearch={searchSaleItems} searching={itemSearching} pickItem={pickSalesItem} updateLine={updateLine} commitRate={commitLineIncl} toggleInclusive={setLineIncl}
        rates={rateChoices} totals={totals}
      /> : <>
      {classic ? (
      <div className="grid items-start gap-4 lg:grid-cols-5">
      <Card className="order-2 lg:col-span-2">
        <div className="grid gap-3 sm:grid-cols-2">
          {fNo}
          {fDate}
          {fSlot3}
          {kind === "invoice" ? fPo : (
            <Field label="Payment terms" className="sm:col-span-2 lg:col-span-2">
              {termsArea}
            </Field>
          )}
          {kind === "invoice" && (showInvoicePlace || showSupply) ? (
            <>
              {showInvoicePlace ? fPlaceInv : <div />}
              {showSupply ? fSupply : <div />}
            </>
          ) : null}
          {kind === "invoice" && (
            <>
              {fPayment}
              {fTax}
              {fCash}
              {receiptFields}
              {refProforma}
              {!initial?.id && !currentId && (showRef || form.quotationId) ? refQuotationField : null}
            </>
          )}
          {kind !== "invoice" ? (
            <>
              {fTax}
              {fPlaceOther}
            </>
          ) : null}
          {kind === "proforma" && refQuotation}
        </div>
      </Card>

      <Card className="order-1 lg:col-span-3">
        {customerHead}
        {customerPicker}
        {customerSummary}
        {priceMemory}
        {billingNote}
      </Card>
      </div>
      ) : (
      <>
      {compact ? (
      <Card data-form-head="" data-compact-head="" className="p-3 md:px-4 md:py-3">
        {sourceHint ? <p className="mb-2 truncate text-xs text-muted" title={sourceHint}>{sourceHint}</p> : null}
        <div className={`grid items-end gap-3 ${kind === "proforma" ? "grid-cols-[minmax(0,1fr)_9rem_10rem]" : "grid-cols-[minmax(0,1fr)_9rem_10rem_10rem]"}`}>
          <div className="min-w-0">
            {customerPicker ?? (
              <div>
                <span className="mb-1 block text-xs font-medium text-muted">Customer</span>
                <div className="flex min-h-11 items-center gap-2 rounded-md border border-border bg-white px-3 text-sm" data-customer-box="">
                  <span className="min-w-0 flex-1 truncate" title={[form.customerName, customerText].filter(Boolean).join(" · ")}><b className="font-semibold">{form.customerName}</b>{customerText ? <span className="text-muted"> · {customerText}</span> : null}</span>
                  <button type="button" className="shrink-0 text-xs font-medium text-primary hover:underline" onClick={() => setPickingCustomer(true)}>Change</button>
                </div>
              </div>
            )}
          </div>
          {fNo}
          {fDate}
          {kind === "invoice" ? fDue : kind === "quotation" ? fSlot3 : null}
        </div>
        <div className="mt-2 flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-2" data-customer-row="">
          {facts.party ? <PartyRow facts={facts.party} adds={addsToBalance} /> : !form.customerId ? <span className="text-xs text-muted">{seesBalance ? "Choose the customer. Balance, overdue and credit limit show here." : "Choose the customer."}</span> : null}
          <span className="ml-auto" />
          {form.customerId ? priceMemory : null}
          {moreButton}
        </div>
        {headerMore ? (
          <div className="mt-2 grid gap-3 border-t border-border pt-3 [grid-template-columns:repeat(auto-fit,minmax(160px,1fr))]" data-more-grid="">
            {kind === "invoice" ? <>{fSlot3}{fPo}{fPlaceInv}{fTax}{fSupply}{refProformaField}{!initial?.id && !currentId ? refQuotationField : null}{gstxBlock}</> : <>{kind === "proforma" ? fSlot3 : null}{fPlaceOther}{fTax}{kind === "proforma" ? refQuotationField : null}<Field label="Payment terms" className="col-span-full">{termsArea}</Field></>}
          </div>
        ) : null}
        {billingNote}
      </Card>
      ) : (
      <>
      <Card data-form-head="">
        <div className="grid items-start gap-4 md:grid-cols-[2fr_1fr_1fr]">
          <div className="min-w-0">
            {customerPicker ? null : customerHead}
            {customerPicker}
            {customerSummary}
          </div>
          {fNo}
          {fDate}
        </div>
        <div className="mt-4 border-t border-border pt-3">
          <button
            type="button"
            className="-mx-2 flex w-[calc(100%+1rem)] flex-wrap items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm font-semibold text-primary hover:bg-sunken"
            aria-expanded={headerMore}
            data-more-details=""
            onClick={() => setHeaderMore((v) => !v)}
          >
            <span aria-hidden>{headerMore ? "▾" : "▸"}</span> More details
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium">{moreCount} filled</span>
            {headerMore ? null : <span className="text-xs font-normal text-muted">{moreHint}</span>}
          </button>
          {headerMore ? (
            <div className="mt-3 grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(160px,1fr))]" data-more-grid="">
              {kind === "invoice" ? (
                <>
                  {fSlot3}
                  {fPo}
                  {fPlaceInv}
                  {fTax}
                  {fSupply}
                  {refProformaField}
                  {!initial?.id && !currentId ? refQuotationField : null}
                  {gstxBlock}
                </>
              ) : (
                <>
                  {fSlot3}
                  {fPlaceOther}
                  {fTax}
                  {kind === "proforma" ? refQuotationField : null}
                  <Field label="Payment terms" className="col-span-full">
                    {termsArea}
                  </Field>
                </>
              )}
            </div>
          ) : null}
        </div>
      </Card>
      {priceMemory || billingNote ? (
        <div className="space-y-2">
          {priceMemory}
          {billingNote}
        </div>
      ) : null}
      </>
      )}
      </>
      )}

      <Card className={compact ? "overflow-x-auto p-3 md:p-3" : "overflow-x-auto"}>
        {compact ? (kind === "invoice" && jobs.enabled && (jobs.error || incomeAccountErr || jobOptions.length) ? (
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted">
            {jobOptions.length ? <><span>Job for new lines</span><div className="w-64 max-w-full"><JobSelect jobs={jobOptions} value={form.headerJobId} emptyLabel="No job" onChange={(id) => setForm((p) => ({ ...p, headerJobId: id }))} /></div></> : null}
            {jobs.error ? <span className="text-danger">{jobs.error}</span> : null}
            {incomeAccountErr ? <span className="text-danger">{incomeAccountErr}</span> : null}
          </div>
        ) : null) : (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Line items</h2>
          <div className="flex flex-wrap items-center gap-2">
            {kind === "invoice" && jobs.enabled ? (
              <div className="w-56 max-w-full">
                <div className="mb-0.5 text-[10px] uppercase tracking-wide text-muted">Job for new lines</div>
                {jobs.error ? <p className="mb-1 text-xs text-danger">{jobs.error}</p> : null}
                {incomeAccountErr ? <p className="mb-1 text-xs text-danger">{incomeAccountErr}</p> : null}
                {!form.customerId ? <p className="mb-1 text-xs text-muted">Select a customer to see jobs.</p> : null}
                <JobSelect
                  jobs={jobOptions}
                  value={form.headerJobId}
                  emptyLabel={form.customerId ? "No job" : "Select a customer"}
                  disabled={!form.customerId}
                  onChange={(id) => setForm((p) => ({ ...p, headerJobId: id }))}
                />
              </div>
            ) : null}
            <Button
            variant="secondary"
            type="button"
            className="min-h-8 h-8 px-3 text-xs"
            data-add-line="1"
            onClick={() =>
              setForm((p) => ({
                ...p,
                items: [...p.items, { id: nid(), description: "", extraDesc: "", quantity: 1, unitPrice: 0, amount: 0, vatAmount: 0, ...genInclStart(), ...blankJobIncome(p.headerJobId || "", jobs.jobs, incomeDefaultRef.current) }],
              }))
            }
          >
            <Plus className="h-3.5 w-3.5" /> Add line
          </Button>
          </div>
        </div>
        )}
        <table className={classic ? "doc-lines" : "doc-lines doc-new"}>
          <colgroup>
            <col className="doc-col-x" style={{ width: "40px" }} />
            <col className="doc-col-item" />
            {classic ? <col className="doc-col-extra" /> : null}
            <col className="doc-col-qty" />
            <col className="doc-col-unit" />
            <col className="doc-col-rate" />
            {classic ? <col className="doc-col-vatflag" /> : null}
            <col className="doc-col-amt" />
            {classic ? <col className="doc-col-vat" /> : null}
            {classic && kind === "invoice" && jobs.enabled ? <col style={{ width: "140px" }} /> : null}
            {classic && kind === "invoice" ? <col style={{ width: "180px" }} /> : null}
            {!classic ? <col className="doc-col-details" /> : null}
            <col className="doc-col-x" />
          </colgroup>
          <thead>
            <tr>
              <th>#</th>
              <th>Item</th>
              {classic ? <th>Extra</th> : null}
              <th>Qty</th>
              <th>Unit</th>
              <th>Unit price</th>
              {classic ? <th>Incl. VAT</th> : null}
              <th className="text-right">Amount excl. {taxWord()}</th>
              {classic ? <th className="text-right">{taxWord()}</th> : null}
              {classic && kind === "invoice" && jobs.enabled ? <th>Job</th> : null}
              {classic && kind === "invoice" ? <th>Income</th> : null}
              {!classic ? <th /> : null}
              <th />
            </tr>
          </thead>
          <tbody>
            {form.items.map((it, idx) => {
            const lineOpen = Boolean(openLines[it.id]);
            const lineTouched = Boolean(it.extraDesc) || Boolean(it.priceIncludesVat) || Boolean(it.taxManual) || Boolean(it.jobId) || Boolean(it.incomeExplicit);
            const extraInput = (
                  <ExtraBox value={it.extraDesc} onChange={(value) => updateLine(it.id, { extraDesc: value })} />
            );
            const inclCheck = (
                  <label className="doc-check" title={`Unit price includes VAT — divide by ${(1 + lineFraction(it, vatFraction, rates)).toFixed(2)}`}>
                    <input
                      type="checkbox"
                      checked={keepGross ? inclGrossLine(it) : Boolean(it.priceIncludesVat)}
                      onChange={(e) => keepGross ? setLineIncl(it.id, e.target.checked) : updateLine(it.id, { priceIncludesVat: e.target.checked })}
                    />
                    ÷{(1 + lineFraction(it, vatFraction, rates)).toFixed(2)}
                  </label>
            );
            const vatCell = (
              <>
                  <select
                    aria-label={`${taxWord()} of this line`}
                    className="mb-1 h-7 w-full rounded border border-border bg-white px-1 text-[11px]"
                    value={it.taxManual && it.taxRateId ? it.taxRateId : form.taxRateId}
                    onChange={(e) => {
                      const id = e.target.value;
                      if (!id || id === form.taxRateId) updateLine(it.id, { taxRateId: "", taxManual: false, taxSource: "document", taxNote: "" });
                      else updateLine(it.id, { taxRateId: id, taxManual: true, taxSource: "manual" });
                    }}
                  >
                    {rateChoices.map((r) => (
                      <option key={r.id} value={r.id}>{vatOptionLabel(r.name, r.id === form.taxRateId && frozenLabelPct != null && Math.abs(Number(r.rate) - frozenLabelPct) > 0.001 ? frozenLabelPct : r.rate)}</option>
                    ))}
                  </select>
                  <div className="text-xs tabular-nums text-muted">{formatAmount(allocatedVat[idx] ?? it.vatAmount)}</div>
                  {activeRegime() === "GEN" && !noTaxCompany() ? (
                    <>
                      <div className="text-[10px] text-muted" data-tax-source={it.taxSource || (it.taxManual ? "manual" : "document")}>{taxSourceWord(it.taxSource || (it.taxManual ? "manual" : "document"))}</div>
                      {it.taxSource === "manual" ? (
                        <input
                          className="mt-1 h-6 w-full rounded border border-border bg-white px-1 text-[10px]"
                          aria-label="Reason for this tax code"
                          maxLength={120}
                          placeholder="Reason (why this code)"
                          value={it.taxNote || ""}
                          onChange={(e) => updateLine(it.id, { taxNote: e.target.value })}
                        />
                      ) : null}
                      <TaxLineExplain
                        amount={Number(lineAmountShown(it, idx)) || 0}
                        quantity={Number(it.quantity) || 0}
                        ratePct={lineFraction(it, vatFraction, rates) * 100}
                        tax={Number(allocatedVat[idx] ?? it.vatAmount) || 0}
                        code={(rates.find((r) => r.id === (it.taxManual && it.taxRateId ? it.taxRateId : form.taxRateId))?.name) || ""}
                        rateCode={lineCode(it, form.taxRateId, rates)}
                        extras={generalTax().extras}
                      />
                    </>
                  ) : null}
              </>
            );
            const jobCell = kind === "invoice" && jobs.enabled ? (
                    <JobSelect
                      jobs={invoiceJobOptions(form.customerId, jobs.jobs, (initial?.id || currentId) ? [it.jobId || ""] : [])}
                      value={it.jobId || ""}
                      emptyLabel={form.customerId ? "No job" : "Select a customer"}
                      disabled={!form.customerId}
                      onChange={(id) => updateLine(it.id, { jobId: id })}
                    />
            ) : null;
            const incomeCell = kind === "invoice" ? (
              <>
                    <AccountPicker
                      accounts={incomeAccounts}
                      value={it.incomeAccount || "10000"}
                      onChange={(code) => updateLine(it.id, { incomeAccount: code, incomeExplicit: true })}
                    />
                    <p className="mt-1 text-[10px] text-muted">
                      {it.incomeExplicit ? "Line override" : it.incomeSource === "job" ? "Job account" : it.incomeSource === "job_default" ? (jobs.enabled ? "Job Work default" : "Default account") : it.incomeSnapshot ? "Posted account" : "Sales"}
                    </p>
              </>
            ) : null;
            return (
              <Fragment key={it.id}>
                <tr data-line-id={it.id}>
                <td className="text-xs text-muted" data-cell="n" data-label="Line"><span className="doc-line-word">Line </span>{idx + 1}</td>
                <td className="doc-cell-item" data-cell="item" data-label="Item">
                  <SearchSelect
                    items={pickerItems}
                    onSearch={searchSaleItems}
                    searching={itemSearching}
                    createLabel="Add Inventory Item"
                    getCreateName={item => item.name}
                    onCreate={can("inventory", "add") ? name => {
                      void openAppPath(masterCreatePath("item", name), `sjmr_new_item_${encodeURIComponent(name)}`, "New item", { separate: true }).then(setError).catch(e => setError(e instanceof Error ? e.message : "Could not open the item form"));
                    } : undefined}
                    extraCreate={{ label: "Add as service item", onCreate: name => openServiceItem(it.id, name) }}
                    value={it.itemId || ""}
                    displayValue={it.description}
                    lineField="item"
                    emptyItems={boughtItems}
                    emptyNote="Items this customer bought before. Type to search every item."
                    placeholder={noTypedLines ? "Search and pick an item" : "Search item or type a name"}
                    getCode={(inv) => inv.code || ""}
                    getLabel={(inv) => salesDisplayName(inv.name, inv.sales_description)}
                    getHint={(inv) => itemHint(inv)}
                    onEnterAdvance={() => focusLineField(it.id, "qty")}
                    onChange={(_id, inv) => {
                      if (!inv) {
                        updateLine(it.id, { itemId: null });
                        return;
                      }
                      void pickSalesItem(it.id, inv);
                    }}
                    onQueryCommit={noTypedLines ? undefined : (q) => updateLine(it.id, { description: q, itemId: null })}
                    onUseText={noTypedLines ? undefined : (q) => updateLine(it.id, { description: q })}
                  />
                  {lineFacts(it)}
                </td>
                {classic ? (
                <td data-cell="extra" data-label="Extra">
                  {extraInput}
                </td>
                ) : null}
                <td data-cell="qty" data-label="Qty">
                  <Input
                    aria-label="Quantity"
                    className="doc-input text-right"
                    type="number"
                    min={0}
                    step="1"
                    data-line-field="qty"
                    value={it.quantity}
                    onFocus={(e) => e.currentTarget.select()}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter") return;
                      e.preventDefault();
                      const row = document.querySelector(`[data-line-id="${CSS.escape(it.id)}"]`);
                      if (row?.querySelector('[data-line-field="unit"]')) focusLineField(it.id, "unit");
                      else focusLineField(it.id, "price");
                    }}
                    onChange={(e) => updateLine(it.id, { quantity: Number(e.target.value) })}
                  />
                </td>
                <td data-missing-unit={it.description.trim() && !it.unitCode ? "" : undefined} data-cell="unit" data-label="Unit">
                  <LineUnitSelect
                    item={itemsCat.find((row) => row.id === it.itemId)}
                    value={it.unitCode || ""}
                    onPick={(unit, factor) => {
                      const cat = itemsCat.find((row) => row.id === it.itemId);
                      const from = lineStockFactor(it, cat?.unit ? cat : undefined);
                      if (unit === (it.unitCode || "") || Math.abs(from - factor) < 0.0000001) {
                        updateLine(it.id, { unitCode: unit, unitFactor: factor });
                        return;
                      }
                      const switched = switchKeepingPhysical(it.quantity, it.unitPrice, from, factor);
                      if (!switched.ok) return;
                      updateLine(it.id, { unitCode: unit, unitFactor: factor, quantity: switched.quantity, unitPrice: switched.unitPrice, priceHint: "" });
                    }}
                  />
                </td>
                <td data-cell="rate" data-label={unitPriceLabel(it)}>
                  <div className="doc-rate-row">
                  <div className="doc-rate-wrap">
                  <Input
                    className="doc-input text-right"
                    type="number"
                    min={0}
                    step="0.01"
                    data-line-field="price"
                    aria-label={unitPriceLabel(it)}
                    value={rateShown(it.unitPrice, !keepGross && Boolean(it.inclTick) && !it.inclDirty)}
                    onFocus={(e) => e.currentTarget.select()}
                    onBlur={() => commitLineIncl(it.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitLineIncl(it.id);
                        advanceFromPrice(it.id);
                        return;
                      }
                      if (e.key === "Tab" && !e.shiftKey && formStamp(formRef.current) !== cleanRef.current) {
                        e.preventDefault();
                        saveAskFocus.current = e.currentTarget;
                        wantPrint(false);
                        setSaveAsk(true);
                      }
                    }}
                    onChange={(e) => updateLine(it.id, it.inclTick ? { unitPrice: Number(e.target.value), priceHint: "", inclDirty: true } : { unitPrice: Number(e.target.value), priceHint: "" })}
                  />
                  </div>
                {!classic ? (
                  <label className={`doc-incl doc-incl-line${it.priceIncludesVat || it.inclTick ? " is-on" : ""}`} data-incl-vat="" title={keepGross ? `Rate includes ${taxWord()}: the price per unit including ${taxWord()} is kept; net and ${taxWord()} are worked out from it` : `Unit price includes ${taxWord()}: divided by ${(1 + lineFraction(it, vatFraction, rates)).toFixed(2)}`}>
                    <input
                      type="checkbox"
                      checked={Boolean(it.priceIncludesVat || it.inclTick)}
                      onChange={(e) => setLineIncl(it.id, e.target.checked)}
                    />
                    <span>incl. {taxWord()}</span>
                  </label>
                ) : null}
                  </div>
                  {keepGross && inclGrossLine(it) && <small className="block text-right text-muted">Price incl. {taxWord()}</small>}
                  {it.priceHint ? <p className="mt-1 text-[10px] text-muted">{it.priceHint}</p> : null}
                </td>
                {classic ? (
                <td data-cell="incl" data-label="Incl. VAT">
                  {inclCheck}
                </td>
                ) : null}
                <td className="text-right text-sm tabular-nums" data-cell="amt" data-label={`Amount excl. ${taxWord()}`}>{formatAmount(lineAmountShown(it, idx))}</td>
                {classic ? (
                <td className="text-right" data-cell="vat" data-label={taxWord()}>
                  {vatCell}
                </td>
                ) : null}
                {classic && jobCell ? (
                  <td data-cell="job" data-label="Job">
                    {jobCell}
                  </td>
                ) : null}
                {classic && incomeCell ? (
                  <td data-cell="income" data-label="Income">
                    {incomeCell}
                  </td>
                ) : null}
                {!classic ? (
                  <td data-cell="details" data-label="">
                    <button
                      type="button"
                      className="whitespace-nowrap text-sm font-semibold text-primary"
                      aria-expanded={lineOpen}
                      data-line-details=""
                      onClick={() => setOpenLines((prev) => ({ ...prev, [it.id]: !prev[it.id] }))}
                    >
                      Details {lineOpen ? "▴" : "▾"}{lineTouched ? <span aria-hidden className="ml-1">●</span> : null}
                    </button>
                  </td>
                ) : null}
                <td data-cell="del" data-label="">
                  <button
                    type="button"
                    aria-label="Remove line"
                    className="p-1.5 text-muted hover:text-danger"
                    onClick={() =>
                      setForm((p) => ({ ...p, items: p.items.length > 1 ? p.items.filter((x) => x.id !== it.id) : p.items }))
                    }
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </td>
                </tr>
                {!classic && lineOpen ? (
                  <tr className="doc-detail" data-line-detail={it.id}>
                    <td colSpan={8}>
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 [&>div]:min-w-0">
                        <div><div className="doc-dlabel">Extra</div>{extraInput}</div>
                        <div><div className="doc-dlabel">{taxWord()}</div>{vatCell}</div>
                        {jobCell ? <div><div className="doc-dlabel">Job</div>{jobCell}</div> : null}
                        {incomeCell ? <div><div className="doc-dlabel">Income account</div>{incomeCell}</div> : null}
                      </div>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
            })}
          </tbody>
        </table>
        {!classic ? (
          <button
            type="button"
            className={compact ? "mt-1 rounded-md px-2 py-1.5 text-sm font-semibold text-primary hover:bg-sunken" : "mt-3 w-full rounded-lg border border-dashed border-border-strong py-2 text-sm font-semibold text-primary hover:bg-sunken"}
            data-add-line={compact ? "1" : undefined}
            data-add-line-row=""
            onClick={() =>
              setForm((p) => ({
                ...p,
                items: [...p.items, { id: nid(), description: "", extraDesc: "", quantity: 1, unitPrice: 0, amount: 0, vatAmount: 0, ...genInclStart(), ...blankJobIncome(p.headerJobId || "", jobs.jobs, incomeDefaultRef.current) }],
              }))
            }
          >
            + Add line
          </button>
        ) : null}
      </Card>

      {picker && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4">
          <div className="max-h-[80vh] w-full max-w-lg overflow-y-auto rounded-xl bg-surface p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-medium">Inventory</h3>
              <button type="button" onClick={() => setPicker(null)}><X className="h-5 w-5" /></button>
            </div>
            <SearchSelect
              items={pickerItems}
              onSearch={searchSaleItems}
              searching={itemSearching}
              createLabel="Add Inventory Item"
              getCreateName={item => item.name}
              onCreate={can("inventory", "add") ? name => {
                void openAppPath(masterCreatePath("item", name), `sjmr_new_item_${encodeURIComponent(name)}`, "New item", { separate: true }).then(setError).catch(e => setError(e instanceof Error ? e.message : "Could not open the item form"));
              } : undefined}
              extraCreate={picker ? { label: "Add as service item", onCreate: name => { const lineId = picker; setPicker(null); openServiceItem(lineId, name); } } : undefined}
              value=""
              onChange={(_id, inv) => {
                if (!inv || !picker) return;
                void pickSalesItem(picker, inv);
                setPicker(null);
              }}
              placeholder="Search item"
              getCode={(inv) => inv.code || ""}
              getLabel={(inv) => inv.name}
              getHint={(inv) =>
                inv.is_service
                  ? `Service · ${formatCurrency(inv.unit_price)}`
                  : `Stock ${Number(inv.stock_qty || 0)} · ${formatCurrency(inv.unit_price)}`
              }
            />
            {(itemHits ?? boughtItems ?? []).slice(0, 40).map((inv) => (
              <button
                key={inv.id}
                type="button"
                className="flex w-full items-center justify-between border-b border-border px-2 py-3 text-left hover:bg-sunken"
                onClick={() => {
                  void pickSalesItem(picker, inv);
                  setPicker(null);
                }}
              >
                <span className="text-sm">{inv.code ? `${inv.code} · ` : ""}{inv.name}</span>
                <span className="tabular-nums text-xs text-muted">
                  {inv.is_service ? "service" : `stock ${Number(inv.stock_qty || 0)}`} · {formatCurrency(inv.unit_price)}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className={`grid gap-4 md:grid-cols-2${compact ? " items-start" : ""}`}>
        <Card className={compact ? "p-3 md:px-4 md:py-3" : undefined}>
          {!classic && kind === "invoice" ? (
            <div className={`grid gap-3 sm:grid-cols-2 ${compact ? "mb-1" : "mb-3"}`}>
              {fPayment}
              {fCash}
              {receiptFields}
            </div>
          ) : null}
          <details key={kind === "invoice" && form.paymentMethod === "CREDIT" ? "credit" : "details"} open={!compact && kind === "invoice" && form.paymentMethod === "CREDIT" || undefined}>
            <summary className="cursor-pointer py-2 text-sm font-medium">{kind === "invoice" ? (compact ? "Terms and notes" : "Terms, due date and notes") : "Notes"}</summary>
          <Field label="Notes (saved, not printed)">
            <Textarea className="bg-[#F5F7FA]" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </Field>
          {kind === "invoice" ? (
            <Field label="Payment terms" className="mt-3">
              <Input className="bg-[#F5F7FA]" value={form.paymentTerms} onChange={(e) => setForm({ ...form, paymentTerms: e.target.value, dueDate: "" })} />
            </Field>
          ) : null}
          {kind === "invoice" && !compact ? (
            <Field label="Due date" className="mt-3">
              <div className="flex items-center gap-2">
                <Input className="bg-[#F5F7FA]" type="date" min={form.date} value={form.dueDate || autoDue} onChange={(e) => setForm({ ...form, dueDate: e.target.value === autoDue ? "" : e.target.value })} />
                {form.dueDate ? <Button type="button" variant="ghost" onClick={() => setForm({ ...form, dueDate: "" })}>From terms</Button> : null}
              </div>
            </Field>
          ) : null}
          </details>
        </Card>
        <Card className={compact ? "p-3 md:px-4 md:py-3" : undefined} data-totals-card="">
          <dl className={`text-sm ${compact ? "space-y-1.5" : "space-y-2"}`}>
            {Number(form.discount) !== 0 && <div className="flex justify-between"><dt className="text-[#6B7280]">Subtotal</dt><dd className="tabular-nums">{formatCurrency(totals.subtotal)}</dd></div>}
            {(settings?.sales_discount_enable || Number(form.discount) !== 0) ? (
              showDiscount || Number(form.discount) !== 0 ? (
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-[#6B7280]">{discountInclTyped ? `Discount (incl. ${taxWord()})` : "Discount"}</dt>
                  <dd>
                    <Input type="number" className="h-9 w-32 text-right" disabled={!settings?.sales_discount_enable} value={form.discount} onChange={(e) => setForm({ ...form, discount: money(e.target.value) })} />
                  </dd>
                </div>
              ) : (
                <button type="button" className="text-sm text-primary" onClick={() => setShowDiscount(true)}>Add discount</button>
              )
            ) : null}
            <div className="flex justify-between"><dt className="text-[#6B7280]">{`Net before ${taxWord()}`}</dt><dd className="tabular-nums">{formatCurrency(money(totals.subtotal - netDiscount))}</dd></div>
            {(totals.rows ?? [{ label: vatCaption(form.vatKind, vatPercent), amount: totals.vatAmount }]).map((row, i) => (
              <div key={i} className="flex justify-between"><dt className="text-[#6B7280]">{row.label}</dt><dd className="tabular-nums">{formatCurrency(row.amount)}</dd></div>
            ))}
            {kind === "invoice" ? (
              <DocumentRoundOff
                side="sales"
                policyText={settings?.round_off_policy || ""}
                before={totals.totalAmount}
                enabled={Boolean(form.roundOffEnabled)}
                method={form.roundOffMethod || "NORMAL"}
                increment={form.roundOffIncrement || 1}
                amount={Number(form.roundOffAmount) || 0}
                lockedSaved={Boolean(form.id) && !normalizeRoundOffPolicy(settings?.round_off_policy || "").master}
                lang={settings?.invoice_lang}
                onChange={(next) => setForm((prev) => ({
                  ...prev,
                  roundOffEnabled: next.enabled,
                  roundOffMethod: next.method,
                  roundOffIncrement: next.increment,
                  roundOffAmount: next.amount,
                  roundOffTouched: true,
                }))}
              />
            ) : null}
            <div className="flex justify-between border-t border-border pt-2 text-lg font-bold text-[#111827]">
              <dt>{kind === "invoice" ? "Invoice total" : "Total"} {activeCurrency()}</dt>
              <dd className="tabular-nums">{formatCurrency(kind === "invoice" ? payable : totals.totalAmount)}</dd>
            </div>
            {kind === "invoice" && currentId && savedBalance != null && <div className="flex justify-between"><dt>Saved balance due</dt><dd>{formatCurrency(savedBalance)}</dd></div>}
            {kind === "invoice" && !currentId && form.paymentMethod !== "CREDIT" && form.paymentMethod !== "CHEQUE" && <div className="flex justify-between"><dt>Balance due after save</dt><dd>{formatCurrency(0)}</dd></div>}
          </dl>
          <p className={`${compact ? "mt-2" : "mt-4"} text-[11px] text-[#6B7280]`}>{spellNumber(kind === "invoice" ? payable : totals.totalAmount)}</p>
        </Card>
      </div>
      </>}
    </div>
  );
}
