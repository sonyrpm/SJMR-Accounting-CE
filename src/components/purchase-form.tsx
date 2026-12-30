import { useIsPhone } from "@/components/phone-list";
import { LineFacts, PartyRow, useSaleFacts } from "@/components/sale-facts";
import { NewDocButton } from "@/components/new-doc-button";
import { ExtraBox } from "@/components/extra-box";
import { PaidCheckbox } from "@/components/paid-checkbox";
import { rememberPaidPayment } from "@/lib/paid-payment";
import { boundCompany } from "@/lib/company-binding";
import { BillScanButton } from "@/components/bill-scan";
import { matchScanItem, scanName, uniqueScanMatch, type BillScanDraft } from "@/lib/bill-scan";
import { moneyHalfUnit } from "@/lib/money";
import { openAppPath } from "@/lib/doc-window";
import { canEditLockedTransactions } from "@/lib/locked-edit";
import { masterCreatePath } from "@/lib/party-details";
import { lineTicket, listenItemForLine, serviceCreatePath } from "@/lib/service-item";
import { Link, useNavigate } from "@tanstack/react-router";
import { Plus, Printer, Save, Trash2 } from "lucide-react";
import { packFeatures } from "@/lib/tax/party-tax";
import { activeRegime, noTaxCompany, taxNameOf } from "@/lib/tax/meta";
import { genInclStart, genInputChoice, orderInclOffered, reverseChargeOffered } from "@/lib/gen-doc-rules";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { listItems, listSuppliers, suppliersStamp } from "@/lib/server/masters";
import { loadIfChanged } from "@/lib/party-stamp";
import { mergeById, pickerLoadIds } from "@/lib/perf-guard";
import { partyItemIds } from "@/lib/server/price-memory";
import { emptyItemList, partyItemsOn } from "@/lib/party-items";
import { balanceText, partyListsOn } from "@/lib/party-lists";
import { findSupplierInvoice, getPurchase, getPurchaseOrder, listPurchaseOrders, savePurchase, savePurchaseOrder } from "@/lib/server/purchases";
import { nid } from "@/lib/ids";
import { lineAmount, money, money4 } from "@/lib/money";
import { isImmediatePay } from "@/lib/vat";
import { formTax } from "@/lib/gen-form-tax";
import { documentVat, kindForRate, legacyTaxRateId, vatOptionLabel } from "@/lib/tax-options";
import { formatVatPercent } from "@/lib/tax-rates";
import { listTaxRates, type TaxRateRow } from "@/lib/server/tax-rates";
import { formatCurrency, localTodayISO } from "@/lib/utils";
import { formatAmount } from "@/lib/amount-format";
import { filledCount, useFormClassic } from "@/lib/form-layout";
import { commitIncl, rateShown, toggleIncl } from "@/lib/incl-vat";
import { isManualNumbering } from "@/lib/voucher-no";
import { NextDocHint } from "@/components/next-doc-hint";
import { openChequePrint } from "@/lib/cheque-print";
import { MoneySelect } from "@/components/money-accounts";
import { useApp } from "@/lib/use-app";
import { storeCommittedDetail } from "@/lib/doc-refresh-client";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { generateDocumentPdf } from "@/lib/pdf-service";
import { openPrintPreview } from "@/lib/print-preview";
import { registerDocumentActions, registerSaveHandler } from "@/lib/shortcuts";
import type { Line } from "@/components/invoice-form";
import { LineUnitSelect } from "@/components/line-unit";
import { defaultUnitFor, lineStockFactor, masterPriceForUnit, switchKeepingPhysical } from "@/lib/item-units";
import { PriceMemoryPanel, takePriceLoad, type PriceLoad } from "@/components/price-memory";
import { meaningfulInvoiceItems } from "@/lib/invoice-copy";
import { latestVendorPrice } from "@/lib/server/price-memory";
import { SaveWarnDialog } from "@/components/save-warn-dialog";
import { appendWhatsAppNote, queuePostedWhatsApp } from "@/lib/whatsapp-client";
import { useSaveGate } from "@/lib/save-hold";
import { confirmTransactionSave } from "@/lib/confirm-transaction";
import { inboundAmountDifferences, type InboundPurchaseAmounts } from "@/lib/einvoice-inbound";
import { inboxDraft } from "@/lib/server/einvoice-inbox";
import { JobSelect, useJobChoices } from "@/components/job-picker";
import { useNextDocNo } from "@/components/next-doc-hint";
import { DocumentRoundOff } from "@/components/round-off-panel";
import { normalizeRoundOffPolicy, resolveDocumentRoundOff } from "@/lib/round-off";
import { supplierBillLabel } from "@/lib/supplier-bill";
import { bypassNextNavigationGuard, useDraftGuard } from "@/lib/unsaved";
import { isChildWindow, locationKeepingChild } from "@/lib/ui-prefs";
import { standardTaxRatePct } from "@/lib/tax/accounts";
import { dueDateFor } from "@/lib/payment-terms";

type Kind = "bill" | "po";

/** Wording of the open company's tax on screen: VAT for the UAE, GST for India. */
// Fix 639: a General company names its own tax.
const taxWord = () => (activeRegime() === "GEN" ? taxNameOf() : packFeatures("").partyState ? "GST" : "VAT");

export function PurchaseForm({
  kind,
  initial,
}: {
  kind: Kind;
  initial?: {
    id?: string;
    no?: string;
    date?: string;
    supplierId?: string;
    supplierName?: string;
    supplierInvNo?: string;
    /** Fix 406: the bill's saved due date. */
    dueDate?: string;
    purchaseOrderId?: string;
    notes?: string;
    discount?: number;
    paymentMethod?: string;
    vatKind?: string;
    taxRateId?: string;
    chargeType?: string;
    itcBlocked?: boolean;
    cashAccount?: string;
    /** Fix 221: the payment voucher by cheque that was made with this bill (Print cheque button) */
    chequePayment?: { id: string; paymentNo: string; chequeNo: string; chequeDate: string; status: string } | null;
    paymentVoucherNos?: string[];
    vatRatePct?: number | null;
    roundOffEnabled?: boolean;
    roundOffMethod?: string;
    roundOffIncrement?: number | null;
    roundOffAmount?: number;
    pettyExpense?: { entryId?: string; gross: number; description: string; source?: string };
    items?: Line[];
  };
}) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { settings, can, staff } = useApp();
  const jobs = useJobChoices();
  const classic = useFormClassic();
  const phoneSize = useIsPhone();
  const compact = !classic && !phoneSize; // Fix 855 (order), Fix 857 (bill): the compact form of the PC, like the sales forms
  const printAfter = useRef(false);
  const [headerMore, setHeaderMore] = useState(false);
  const [openLines, setOpenLines] = useState<Record<string, boolean>>({});
  const [cashAccount, setCashAccount] = useState(initial?.cashAccount || "");
  const [id, setId] = useState(initial?.id);
  const billIdentityLocked = kind === "bill" && Boolean(id) && settings?.purchase_edit_lock !== false && !canEditLockedTransactions(staff?.role, settings);
  const nextPreview = useNextDocNo(id ? null : kind === "bill" ? "purchase" : "purchaseOrder");
  const [no, setNo] = useState(initial?.no || "");
  const [date, setDate] = useState(initial?.date || localTodayISO());
  const [supplierId, setSupplierId] = useState(initial?.supplierId || "");
  const [supplierName, setSupplierName] = useState(initial?.supplierName || "");
  const [suppliers, setSuppliers] = useState<Array<{ id: string; name: string; supplier_code: string; balance?: number; payment_terms_days?: number | null }>>([]);
  const [recentSuppliers, setRecentSuppliers] = useState<Array<{ id: string; name: string; supplier_code: string; balance?: number }>>([]);
  const [pos, setPos] = useState<Array<{ id: string; poNo: string; status: string; supplierId: string }>>([]);
  const [poId, setPoId] = useState(initial?.purchaseOrderId || "");
  const [inboundAmounts, setInboundAmounts] = useState<InboundPurchaseAmounts | null>(null);
  const [scanExpected, setScanExpected] = useState<number | null>(null);
  const [scanNote, setScanNote] = useState("");
  const [scanLineIds, setScanLineIds] = useState<string[]>([]);
  const [supplierInvNo, setSupplierInvNo] = useState(initial?.supplierInvNo || "");
  // Fix 406: due date typed on a bill; "" = the bill date plus the vendor's credit days (worked out again on the server).
  const [dueDate, setDueDate] = useState(initial?.dueDate || "");
  const [notes, setNotes] = useState(initial?.notes || "");
  const [discount, setDiscount] = useState(initial?.discount || 0);
  const [paymentMethod, setPaymentMethod] = useState(initial?.paymentMethod || "CREDIT");
  // Fix 221: cheque (PDC) details of a NEW bill; saving also makes the Payment voucher by cheque
  const [chequeNo, setChequeNo] = useState("");
  const [chequeDate, setChequeDate] = useState("");
  const [paymentNo, setPaymentNo] = useState("");
  const [savedPaymentNo, setSavedPaymentNo] = useState("");
  const [chequePay, setChequePay] = useState(initial?.chequePayment || null);
  const [vatKind, setVatKind] = useState(initial?.vatKind || "STANDARD");
  // Fix 114: the rate of a reverse-charge bill (no rate row of its own): the company's standard rate unless the bill has its own
  const [rcRate, setRcRate] = useState<number>(initial?.id && initial.vatRatePct != null && Number.isFinite(Number(initial.vatRatePct)) ? Number(initial.vatRatePct) : standardTaxRatePct());
  const [taxRateId, setTaxRateId] = useState(initial?.taxRateId || (initial?.id ? legacyTaxRateId(initial?.vatKind) || "" : ""));
  const [rateLocked, setRateLocked] = useState(Boolean(initial?.id));
  const [rates, setRates] = useState<TaxRateRow[]>([]);
  const [chargeType, setChargeType] = useState(initial?.chargeType || "STOCK");
  /** India GST only: input credit not allowed (Section 17(5)); the GST then becomes part of the cost. */
  const [itcBlocked, setItcBlocked] = useState(Boolean(initial?.itcBlocked));
  const [roundOffEnabled, setRoundOffEnabled] = useState(Boolean(initial?.roundOffEnabled));
  const [roundOffMethod, setRoundOffMethod] = useState(initial?.roundOffMethod || "MANUAL");
  const [roundOffIncrement, setRoundOffIncrement] = useState(initial?.roundOffIncrement || 1);
  const [roundOffAmount, setRoundOffAmount] = useState(initial?.roundOffAmount || 0);
  const [roundOffTouched, setRoundOffTouched] = useState(Boolean(initial?.id));
  const pettyExpense = initial?.pettyExpense;
  const [items, setItems] = useState<Line[]>(() => {
    if (pettyExpense) {
      const rate = Number(settings?.default_tax_percent ?? settings?.vat_rate ?? standardTaxRatePct()) / 100;
      const calc = lineAmount(1, pettyExpense.gross, true, rate);
      return [{ id: nid(), description: pettyExpense.description, extraDesc: "", unitCode: "", quantity: 1,
        unitPrice: pettyExpense.gross, priceIncludesVat: true, amount: calc.amount, vatAmount: calc.vatAmount }];
    }
    const seed = initial?.items?.length ? initial.items : [{ id: nid(), description: "", extraDesc: "", quantity: 1, unitPrice: 0, amount: 0, vatAmount: 0, ...(kind === "po" && orderInclOffered() ? genInclStart() : {}) }];
    return seed.map((it) => ({ ...it, unitCode: it.unitCode || (it as { unit?: string }).unit || "" }));
  });
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const copyContext = useRef({ kind, id, supplierId });
  copyContext.current = { kind, id, supplierId };
  const purchaseSnap = JSON.stringify({
    id, no, date, supplierId, supplierInvNo, dueDate, poId, notes, discount, paymentMethod, vatKind, taxRateId, chargeType, cashAccount, chequeNo, chequeDate, paymentNo,
    roundOffEnabled, roundOffMethod, roundOffIncrement, roundOffAmount, items,
  });
  const [purchaseEpoch, setPurchaseEpoch] = useState(0);
  // Fix 853: the VAT rate, accounts and round off the program fills in by itself are not a change by the person: a new form with nothing typed can be left without a question
  const untouched = !id && !supplierId && !supplierName.trim() && !supplierInvNo.trim() && !poId && !notes.trim() && !Number(discount) && items.every((l) => !l.itemId && !l.description.trim() && !Number(l.unitPrice));
  useDraftGuard(kind === "bill" ? "purchase-bill" : "purchase-order", untouched ? "new" : purchaseSnap, purchaseEpoch);
  const priceLoadOnce = useRef(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [saving, setSaving] = useState(false);
  const gate = useSaveGate();
  const savingRef = useRef(false);
  const [dupAsk, setDupAsk] = useState("");
  const [cat, setCat] = useState<Array<{
    id: string;
    name: string;
    code?: string | null;
    cost_price: number;
    unit_price?: number;
    stock_qty?: number;
    is_service?: boolean;
    purchase_description?: string | null;
    sales_description?: string | null;
    unit?: string;
    default_purchase_unit?: string | null;
    secondary_unit?: string | null;
    secondary_factor?: number | null;
    secondary_purchase_price?: number | null;
  }>>([]);
  const [itemHits, setItemHits] = useState<typeof cat | null>(null);
  const [itemSearching, setItemSearching] = useState(false);
  const itemSearchGen = useRef(0);
  const knownItemIds = useRef<string[]>([]);

  useEffect(() => {
    const refreshMasters = () => {
      // Fix 713: on focus the full vendor list is read again only when a vendor changed (was: every focus)
      void loadIfChanged("purchase-form-suppliers", () => suppliersStamp(), () => listSuppliers({ data: { q: "" } })).then(setSuppliers).catch(() => {});
      const ids = knownItemIds.current;
      setItemHits(null);
      if (!ids.length) return;
      void listItems({ data: { type: "PURCHASE", picker: true, ids } })
        .then((rows) => setCat((prev) => mergeById(prev, rows as never)))
        .catch(() => {});
    };
    window.addEventListener("focus", refreshMasters);
    return () => window.removeEventListener("focus", refreshMasters);
  }, []);

  // Fix 217: ids of the items this vendor already billed us, latest first (short list for an empty item box)
  const [boughtIds, setBoughtIds] = useState<string[]>([]);
  const itemListsOn = partyItemsOn(settings);
  useEffect(() => {
    let alive = true;
    setBoughtIds([]);
    if (!supplierId || !itemListsOn) return;
    partyItemIds({ data: { side: "supplier", partyId: supplierId } })
      .then((ids) => { if (alive) setBoughtIds(ids as string[]); })
      .catch(() => {});
    return () => { alive = false; };
  }, [supplierId, itemListsOn]);

  useEffect(() => {
    loadIfChanged("purchase-form-suppliers", () => suppliersStamp(), () => listSuppliers({ data: { q: "" } })).then(setSuppliers).catch(() => {});
    // Fix 122: vendors that already have a bill, latest first (shown before anything is typed)
    listSuppliers({ data: { q: "", mode: "recent", limit: 80 } }).then(setRecentSuppliers).catch(() => {});
    if (kind === "bill") listPurchaseOrders({ data: { q: "" } }).then((r) => setPos(r.filter((p) => p.status !== "CLOSED" && p.status !== "CANCELLED"))).catch(() => {});
    listTaxRates().then(setRates).catch(() => {});
  }, [kind]);

  useEffect(() => {
    if (initial?.id || kind !== "bill" || !rates.length || taxRateId || vatKind === "REVERSE") return;
    const def = rates.find((r) => r.isDefault && r.isActive) || rates.find((r) => r.isActive);
    if (!def) return;
    const fraction = Math.min(100, Math.max(0, Number(def.rate))) / 100;
    setVatKind(kindForRate(def.name, def.rate));
    setTaxRateId(def.id);
    setItems((prev) => prev.map((it) => {
      const c = lineAmount(it.quantity, it.unitPrice, it.priceIncludesVat, fraction);
      return { ...it, amount: c.amount, vatAmount: c.vatAmount };
    }));
  }, [rates, initial?.id, kind, vatKind, taxRateId]);

  const picked = rates.find((r) => r.id === taxRateId);
  const vatPercent = vatKind === "REVERSE" && !taxRateId
    ? rcRate
    : rateLocked
    ? (initial?.vatRatePct != null && Number.isFinite(Number(initial.vatRatePct))
      ? Number(initial.vatRatePct)
      : vatKind === "ZERO" || vatKind === "EXEMPT"
        ? 0
        : 5)
    : picked
      ? Number(picked.rate)
      : Number(settings?.default_tax_percent ?? settings?.vat_rate ?? standardTaxRatePct());
  const vatFraction = (Number.isFinite(vatPercent) ? Math.min(100, Math.max(0, vatPercent)) : standardTaxRatePct()) / 100;
  const openedTax = useRef("");
  const totals = useMemo(() => {
    const plain = documentVat(items.map((it) => ({ amount: it.amount, rate: vatFraction })), discount, vatKind, "purchase");
    // Fix 954: a General company's levies (every other company: the same totals)
    const before = initial?.id ? initial.items : undefined;
    // Fix 956: while an opened bill has the figures it was opened with, it shows its own tax (the save keeps it too)
    const stamp = JSON.stringify([vatKind, taxRateId, discount, items.map((it) => [it.amount, it.quantity])]);
    if (before && !openedTax.current) openedTax.current = stamp;
    const tax = formTax({
      side: "purchases", kind: vatKind, discount, vatAmount: plain.vatAmount, totalAmount: plain.totalAmount,
      lines: items.map((it) => ({ amount: it.amount, quantity: it.quantity, ratePct: vatFraction * 100, code: picked?.code })),
      saved: before ? { net: before.reduce((a, it) => a + it.amount, 0), vat: before.reduce((a, it) => a + it.vatAmount, 0), unchanged: stamp === openedTax.current } : null,
    });
    return { ...plain, vatAmount: tax.vatAmount, totalAmount: tax.totalAmount, rows: tax.rows };
  }, [items, discount, vatKind, vatFraction, taxRateId, picked?.code, initial?.id, initial?.items]);
  const payable = useMemo(() => {
    if (kind !== "bill") return totals.totalAmount;
    try {
      return resolveDocumentRoundOff({
        policy: normalizeRoundOffPolicy(settings?.round_off_policy || ""),
        side: "purchases",
        before: totals.totalAmount,
        request: { enabled: roundOffEnabled, method: roundOffMethod, increment: roundOffIncrement, amount: roundOffAmount },
        existing: id ? { enabled: roundOffEnabled, method: roundOffMethod, increment: roundOffIncrement, amount: roundOffAmount, before: totals.totalAmount, final: totals.totalAmount + roundOffAmount } : null,
      }).final;
    } catch {
      return totals.totalAmount;
    }
  }, [kind, totals.totalAmount, settings?.round_off_policy, roundOffEnabled, roundOffMethod, roundOffIncrement, roundOffAmount, id]);
  useEffect(() => {
    if (kind !== "bill" || id || roundOffTouched) return;
    const policy = normalizeRoundOffPolicy(settings?.round_off_policy || "");
    const side = policy.purchases;
    const on = policy.master && side.enabled && side.auto;
    setRoundOffEnabled(on);
    setRoundOffMethod(side.method);
    setRoundOffIncrement(side.increment);
  }, [kind, id, roundOffTouched, settings?.round_off_policy]);

  const upd = (lid: string, patch: Partial<Line>) => {
    setItems((prev) => prev.map((it) => {
      if (it.id !== lid) return it;
      const n = { ...it, ...patch };
      const c = lineAmount(n.quantity, n.unitPrice, n.priceIncludesVat, vatFraction);
      return { ...n, amount: c.amount, vatAmount: c.vatAmount };
    }));
  };
  // Fix 220: the "incl. VAT / GST" tick on purchase order lines (same rules as the sales form, see incl-vat.ts)
  const setLineIncl = (lid: string, on: boolean) => upd(lid, toggleIncl(items.find((it) => it.id === lid) as Line, on, vatFraction));
  const commitLineIncl = (lid: string) => {
    const line = items.find((it) => it.id === lid);
    const patch = line ? commitIncl(line, vatFraction) : null;
    if (patch) upd(lid, patch);
  };

  useEffect(() => {
    if (priceLoadOnce.current || initial?.id || pettyExpense) return;
    const loaded = takePriceLoad(kind === "po" ? "order" : "bill");
    if (!loaded?.items?.length) return;
    priceLoadOnce.current = true;
    setSupplierId(loaded.supplierId || "");
    setSupplierName(loaded.supplierName || "");
    setItems(loaded.items.map((it) => {
      const calc = lineAmount(it.quantity, it.unitPrice, it.priceIncludesVat, vatFraction);
      return { ...it, amount: calc.amount, vatAmount: calc.vatAmount };
    }));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- fills the form once per document, not on every rate change
  }, [kind, initial?.id]);

  const applyPriceLoad = (loaded: PriceLoad) => {
    if (loaded.supplierId) setSupplierId(loaded.supplierId);
    if (loaded.supplierName) setSupplierName(loaded.supplierName);
    if (loaded.items.length) {
      setItems(loaded.items.map((it) => {
        const calc = lineAmount(it.quantity, it.unitPrice, it.priceIncludesVat, vatFraction);
        return { ...it, amount: calc.amount, vatAmount: calc.vatAmount };
      }));
    }
  };

  const duplicatePurchaseItems = async (row: { id: string; no: string }): Promise<PriceLoad | null> => {
    const context = copyContext.current;
    if (context.id || !context.supplierId || savingRef.current) return null;
    const source = context.kind === "po"
      ? await getPurchaseOrder({ data: { id: row.id } })
      : await getPurchase({ data: { id: row.id } });
    const current = copyContext.current;
    if (current.id || savingRef.current || current.kind !== context.kind || current.supplierId !== context.supplierId) return null;
    if (source.supplierId !== context.supplierId) throw new Error("This document belongs to a different vendor.");
    if ("status" in source && ["CANCELLED", "VOID", "REVERSED"].includes(String(source.status))) throw new Error("This document is no longer available to copy.");
    const lines = source.items.map(it => ({
      id: nid(), itemId: it.itemId, description: it.itemName || it.description,
      extraDesc: it.extraDesc || "", quantity: it.quantity, unitPrice: it.unitPrice,
      unitCode: it.unit || "", unitFactor: it.unitFactor || 1,
      ...lineAmount(it.quantity, it.unitPrice, false, vatFraction),
    }));
    if (!lines.length) throw new Error("This document has no items to copy.");
    return { kind: context.kind === "po" ? "order" : "bill", supplierId: context.supplierId, supplierName, items: lines };
  };

  // Fix 462: "Add as service item" from a bill / order line, same as Fix 460 on the invoice.
  const formTicketId = useRef(`p${Math.random().toString(36).slice(2, 10)}`).current;
  const openServiceItem = (lineId: string, name: string) => {
    void openAppPath(serviceCreatePath(name, lineTicket(formTicketId, lineId), kind === "bill" ? "bill" : "order"), `sjmr_new_service_${encodeURIComponent(name)}`, "New service item", { separate: true }).then(setErr).catch(e => setErr(e instanceof Error ? e.message : "Could not open the item form"));
  };
  const pickRef = useRef<(lineId: string, inv: never) => Promise<void>>(async () => {});
  useEffect(() => listenItemForLine((m) => {
    const prefix = `${formTicketId}:`;
    if (!m.ticket.startsWith(prefix)) return;
    const lineId = m.ticket.slice(prefix.length);
    void listItems({ data: { type: "PURCHASE", picker: true, ids: [m.itemId] } }).then(async (rows) => {
      setCat((prev) => mergeById(prev, rows as never));
      const made = (rows as Array<{ id: string }>).find(r => r.id === m.itemId);
      if (!made) { setErr("The new item was saved but is not in the purchase item list. Choose it in the line."); return; }
      await pickRef.current(lineId, made as never);
      try { window.focus(); } catch { /* ignore */ }
    }).catch(e => setErr(e instanceof Error ? e.message : "Could not load the new item"));
  }), [formTicketId]);
  const pickPurchaseItem = async (lineId: string, inv: {
    id: string;
    name: string;
    purchase_description?: string | null;
    cost_price: number;
    unit?: string;
    default_purchase_unit?: string | null;
    secondary_unit?: string | null;
    secondary_factor?: number | null;
    secondary_purchase_price?: number | null;
    unit_price?: number;
  }) => {
    const choice = inv.unit ? defaultUnitFor({ ...inv, unit: inv.unit }, "purchase") : { code: "", factor: 1 };
    let unitPrice = inv.unit ? (masterPriceForUnit({ ...inv, unit: inv.unit, cost_price: inv.cost_price }, "purchase", choice.code) ?? inv.cost_price) : inv.cost_price;
    let priceHint = "";
    if (kind === "bill" && settings?.price_memory_enabled && supplierId) {
      try {
        const hit = await latestVendorPrice({ data: { supplierId, itemId: inv.id, unit: choice.code } });
        if (hit.price != null) unitPrice = hit.price;
        else if (hit.otherPrice != null && hit.otherUnit) priceHint = `Last ${hit.otherUnit} price was ${hit.otherPrice}. It was not applied.`;
      } catch {
        /* keep the item master cost */
      }
    }
    upd(lineId, { itemId: inv.id, description: inv.name, unitPrice, unitCode: choice.code, unitFactor: choice.factor, priceHint });
  };
  pickRef.current = pickPurchaseItem as never;

  const loadPo = async (pid: string) => {
    setPoId(pid);
    if (!pid) return;
    const po = await getPurchaseOrder({ data: { id: pid } });
    setSupplierId(po.supplierId);
    setSupplierName(po.supplierName);
    setDiscount(po.discount);
    setItems(po.items.map((it) => ({ ...it, extraDesc: it.extraDesc || "", priceIncludesVat: false })));
  };

  async function applyScan(draft: BillScanDraft, source: "scan" | "einvoice" = "scan") {
    if (id || items.some(l => l.description.trim())) throw new Error("Scan into a new blank purchase bill so existing lines are not replaced.");
    const matched = uniqueScanMatch(suppliers, draft.vendor);
    if (matched) { setSupplierId(matched.id); setSupplierName(matched.name); }
    else if (draft.vendor) { setSupplierId(""); setSupplierName(draft.vendor.trim()); }
    if (draft.reference) setSupplierInvNo(draft.reference);
    if (draft.date) setDate(draft.date);
    let matchedLines = 0;
    const lists = await Promise.all(draft.lines.map(async (l) => {
      const q = l.description.trim().slice(0, 80);
      if (!q) return [] as typeof cat;
      return listItems({ data: { type: "PURCHASE", picker: true, q, scan: true } }).then((rows) => rows as typeof cat).catch(() => [] as typeof cat);
    }));
    const scannedItems = draft.lines.map((l, index) => {
      const match = matchScanItem(lists[index] || [], l.description);
      if (match) matchedLines += 1;
      const billText = l.description.trim();
      const calc = lineAmount(Number(l.quantity), Number(l.rate), false, vatFraction);
      return { id: nid(), itemId: match?.id, description: match ? match.name : billText, extraDesc: match && scanName(billText) !== scanName(match.name) ? billText.slice(0, 500) : "", quantity: Number(l.quantity), unitPrice: Number(l.rate), amount: calc.amount, vatAmount: calc.vatAmount, unitCode: match ? defaultUnitFor(match, "purchase").code : "", unitFactor: match ? defaultUnitFor(match, "purchase").factor : 1 };
    });
    setItems(scannedItems);
    setCat((prev) => mergeById(prev, lists.flat()));
    setScanLineIds(scannedItems.map(l => l.id));
    if (source === "einvoice") return;
    setScanExpected(draft.total.trim() && Number.isFinite(Number(draft.total)) ? money(Number(draft.total)) : null);
    setScanNote(`Scanned bill${draft.vendor ? " · " + draft.vendor : ""}. ${matched ? "Supplier matched." : "Select and verify the supplier."} ${matchedLines} of ${draft.lines.length} item lines matched inventory. Check the others, item units, tax-inclusive prices, tax treatment and the original total before saving.`);
  }
  // Fix 468: a new bill opened from Purchases > Supplier e-invoices (?einvoice=<id>) is filled from the supplier's e-invoice
  const einvoiceDone = useRef(false);
  const [einvoiceWait, setEinvoiceWait] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setEinvoiceWait(true), 3000);
    return () => window.clearTimeout(t);
  }, []);
  useEffect(() => {
    if (pettyExpense || kind !== "bill" || id || einvoiceDone.current || typeof window === "undefined") return;
    const inboxId = new URLSearchParams(window.location.search).get("einvoice");
    if (!inboxId || (!einvoiceWait && !suppliers.length)) return;
    einvoiceDone.current = true;
    void inboxDraft({ data: { id: inboxId } })
      .then(async (d) => {
        await applyScan(d.draft, "einvoice");
        setInboundAmounts(d.amounts);
        setRoundOffTouched(true);
        setRoundOffEnabled(d.amounts.rounding !== 0);
        setRoundOffMethod("MANUAL");
        setRoundOffAmount(d.amounts.rounding);
        if (d.supplierId) { setSupplierId(d.supplierId); setSupplierName(d.supplierName); }
        const who = d.supplierId ? `Supplier matched by TRN: ${d.supplierName}.` : `The supplier ${d.supplierName}${d.trn ? ` (TRN ${d.trn})` : ""} is not in Vendors with this TRN: choose or add the vendor.`;
        setScanNote(`Filled from the supplier's e-invoice ${d.draft.reference}. ${who} ${d.note} Choose the item or account of each line, then check the total and save.`.replace(/\s+/g, " ").trim());
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : "The supplier e-invoice could not be loaded."));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once when the lists are ready (applyScan reads them)
  }, [kind, id, suppliers, cat, einvoiceWait]);
  const amountDifferences = inboundAmounts ? inboundAmountDifferences(inboundAmounts, {
    net: totals.subtotal - discount,
    vat: totals.vatAmount,
    rounding: payable - totals.totalAmount,
    payable,
  }) : [];
  const settleNow = kind === "bill" && !id && isImmediatePay(paymentMethod);
  const manualPv = isManualNumbering(settings?.vendor_payment_numbering);
  const save = async (force = false) => {
    const paymentCompany = boundCompany();
    if (savingRef.current) return;
    setErr("");
    if (!id && pettyExpense && (paymentMethod !== "CASH" || cashAccount !== initial?.cashAccount || money(payable) !== money(pettyExpense.gross))) {
      setErr(`Match the ${pettyExpense.source ? pettyExpense.source.toLowerCase() : "petty cash"} amount and payment account before saving. Check the tax rate and round-off.`);
      return;
    }
    if (amountDifferences.length) {
      setErr(`The bill differs from the supplier e-invoice in ${amountDifferences.join(", ")}. Match the original amounts before saving.`);
      return;
    }
    if (scanExpected !== null && Math.abs(money(payable - scanExpected)) > moneyHalfUnit()) { setErr("The purchase total does not match the reviewed scanned bill. Check quantities, rates, discounts, tax and round-off before saving."); return; }
    if (kind === "bill" && !supplierInvNo.trim()) {
      setErr("Supplier invoice number is required");
      return;
    }
    if (settleNow && manualPv && !paymentNo.trim()) {
      setErr("Payment number is required.");
      return;
    }
    if (!force) {
      const ok = await confirmTransactionSave(kind === "bill" ? "purchase bill" : printAfter.current ? "purchase order and open Print preview" : "purchase order");
      if (!ok) return;
    }
    try {
      (document.activeElement as HTMLElement | null)?.blur();
    } catch {
      /* ignore */
    }
    setDupAsk("");
    setSaving(true);
    savingRef.current = true;
    let posted = false;
    try {
      const payload = {
        id,
        supplierId,
        notes,
        discount,
        subtotal: totals.subtotal,
        vatAmount: totals.vatAmount,
        totalAmount: totals.totalAmount,
        items: items.filter((i) => i.description.trim()).map((i) => ({
          itemId: i.itemId, description: i.description, extraDesc: i.extraDesc,
          quantity: i.quantity, unitPrice: i.priceIncludesVat ? money4(i.unitPrice / (1 + vatFraction)) : i.unitPrice,
          unitCode: i.unitCode || "",
          amount: i.amount, vatAmount: i.vatAmount, jobId: i.jobId || "", lineId: i.id,
          taxRateId: "",
        })),
      };
      if (kind === "bill") {
        if (!supplierInvNo.trim()) throw new Error("Supplier invoice number is required");
        const dup = await findSupplierInvoice({ data: { supplierId, supplierInvNo: supplierInvNo.trim(), excludeId: id || "" } });
        if (dup.exists && !force) {
          const prior = dup.supplierInvNo || supplierInvNo.trim();
          setDupAsk(dup.date ? `${prior} dated ${dup.date}` : prior);
          return;
        }
        const r = await savePurchase({
          data: {
            ...payload, pettyEntryId: !id ? pettyExpense?.entryId : undefined, purchaseDate: date, supplierInvNo: supplierInvNo.trim(), ...(dueDate ? { dueDate } : {}),
            purchaseOrderId: poId || null, paymentMethod,
            ...(paymentMethod === "CHEQUE" && !id ? { chequeNo, chequeDate, paymentNo } : {}),
            ...(settleNow ? { settleNow: true, paymentNo } : {}),
            vatKind, taxRateId, ...(vatKind === "REVERSE" && !taxRateId ? { reverseRatePct: rcRate } : {}),
            chargeType, cashAccount,
            itcBlocked: itcBlocked && vatKind !== "REVERSE" && ((Boolean(packFeatures("").partyState) && (settings?.itc_blocked_enabled !== false || Boolean(initial?.itcBlocked))) || genInputChoice()),
            roundOff: { enabled: roundOffEnabled, method: roundOffMethod, increment: roundOffIncrement, amount: roundOffAmount },
          },
        });
        if (!id && !pettyExpense) rememberPaidPayment("bill", { method: paymentMethod, account: cashAccount }, paymentCompany);
        setId(r.id);
        setScanExpected(null); setScanNote(""); setInboundAmounts(null);
        const savedLabel = supplierBillLabel(supplierInvNo, "long");
        const voucher = r as { paymentId?: string; paymentNo?: string };
        if (voucher.paymentId && voucher.paymentNo && paymentMethod === "CHEQUE") {
          setChequePay({ id: voucher.paymentId, paymentNo: voucher.paymentNo, chequeNo, chequeDate, status: "PENDING" });
        }
        if (voucher.paymentNo) setSavedPaymentNo(voucher.paymentNo);
        if (settleNow) {
          setPaymentMethod("CREDIT");
          setCashAccount("");
        }
        const voucherNote = voucher.paymentNo
          ? ` Payment voucher ${voucher.paymentNo} saved${paymentMethod === "CHEQUE" ? ` for cheque ${chequeNo} (pending in the PDC register). Use Print cheque to write it` : ""}.`
          : "";
        const creditNote = (r as { creditWarning?: string }).creditWarning ? ` ${(r as { creditWarning?: string }).creditWarning}` : "";
        setOk(`Supplier invoice ${savedLabel} saved.${voucherNote}${creditNote}`);
        setPurchaseEpoch((n) => n + 1);
        await storeCommittedDetail(qc, {
          company: settings?.company_name || "",
          kind: "purchase",
          id: r.id,
          load: () => getPurchase({ data: { id: r.id } }),
        });
        const edited = Boolean(id);
        void queuePostedWhatsApp({
          docType: "purchase",
          id: r.id,
          docNo: savedLabel,
          partyName: supplierName,
          event: edited ? "edited" : "posted",
        }).then((extra) => {
          if (extra) setOk((prev) => appendWhatsAppNote(prev, extra));
        });
        if (!initial?.id) {
          bypassNextNavigationGuard();
          nav({ href: locationKeepingChild(`/purchases/${r.id}`), replace: true });
        }
      } else {
        const r = await savePurchaseOrder({ data: { ...payload, poNo: no || undefined, poDate: date, vatKind, taxRateId, ...(vatKind === "REVERSE" && !taxRateId ? { reverseRatePct: rcRate } : {}) } });
        setId(r.id); setNo(r.poNo); setOk(`PO ${r.poNo} saved`);
        setPurchaseEpoch((n) => n + 1);
        await storeCommittedDetail(qc, {
          company: settings?.company_name || "",
          kind: "purchase-order",
          id: r.id,
          load: () => getPurchaseOrder({ data: { id: r.id } }),
        });
        if (printAfter.current) openPrintPreview("purchase-order", r.id);
      }
      posted = true;
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
      gate.afterError();
    } finally {
      savingRef.current = false;
      setSaving(false);
      if (posted) gate.afterSuccess();
    }
  };

  const startSave = (print = false) => { printAfter.current = print; return save(); };
  useEffect(() => registerSaveHandler(() => { void startSave(); }));
  useEffect(() => {
    if (!id || kind !== "po") return;
    return registerDocumentActions({
      print: () => openPrintPreview("purchase-order", id),
    });
  }, [id, kind]);

  const lineItemIds = items.map((line) => line.itemId || "").filter(Boolean).join("\n");
  const boughtKey = boughtIds.join("\n");
  useEffect(() => {
    const ids = pickerLoadIds(lineItemIds.split("\n"), boughtKey.split("\n"));
    knownItemIds.current = ids;
    if (!ids.length) return;
    let alive = true;
    void listItems({ data: { type: "PURCHASE", picker: true, ids } })
      .then((rows) => { if (alive) setCat((prev) => mergeById(prev, rows as never)); })
      .catch(() => {});
    return () => { alive = false; };
  }, [lineItemIds, boughtKey]);
  const searchPurchaseItems = (q: string) => {
    const query = q.trim();
    const gen = ++itemSearchGen.current;
    if (!query) { setItemHits(null); setItemSearching(false); return; }
    setItemSearching(true);
    setItemHits([]);
    void listItems({ data: { type: "PURCHASE", picker: true, q: query } })
      .then((rows) => {
        if (gen !== itemSearchGen.current) return;
        const list = rows as typeof cat;
        setItemHits(list);
        setCat((prev) => mergeById(prev, list));
      })
      .catch(() => { if (gen === itemSearchGen.current) setItemHits([]); })
      .finally(() => { if (gen === itemSearchGen.current) setItemSearching(false); });
  };
  const boughtItems = emptyItemList(itemListsOn, boughtIds, cat as Array<{ id: string }>) as typeof cat | undefined;
  const pickerItems = itemHits ?? (boughtItems && boughtItems.length ? boughtItems : []);

  // Fix 220: header fields written once, used by the new layout and by the classic layout
  const vendorPicker = (
        <Field label="Vendor">
          <SearchSelect
            items={suppliers}
            createLabel="Add vendor"
            getCreateName={p => p.name}
            onCreate={can("vendors", "add") ? name => {
              void openAppPath(masterCreatePath("vendor", name), `sjmr_new_vendor_${encodeURIComponent(name)}`, "New vendor", { separate: true }).then(setErr).catch(e => setErr(e instanceof Error ? e.message : "Could not open the form"));
            } : undefined}
            emptyItems={partyListsOn(settings, can("partyLists", "view")) ? recentSuppliers : undefined}
            getMeta={partyListsOn(settings, can("partyLists", "view")) ? (s) => `Balance ${balanceText(s.balance)}` : undefined}
            value={supplierId}
            displayValue={!supplierId ? supplierName : undefined}
            preserveTextUntilPick={Boolean(scanNote)}
            disabled={billIdentityLocked}
            onChange={(sid, s) => {
              setSupplierId(sid);
              setSupplierName(s?.name || "");
            }}
            placeholder="Search vendor name, code, phone, city or address"
            getLabel={(s) => `${s.supplier_code} · ${s.name}`}
          />
        </Field>
  );
  const vendorSummary = (
        supplierName ? <p className="mt-2 text-sm font-semibold text-[#111827]">{supplierName}{!supplierId ? " · Select a vendor to confirm." : ""}</p> : <p className="mt-2 text-sm text-muted">No vendor selected</p>
  );
  const priceMemory = (
        <PriceMemoryPanel
          kind={kind === "po" ? "order" : "bill"}
          enabled={Boolean(settings?.price_memory_enabled)}
          inline={compact}
          partyId={supplierId}
          fresh={!id}
          onApply={applyPriceLoad}
          onDuplicatePurchase={!id ? duplicatePurchaseItems : undefined}
          needsReplace={() => meaningfulInvoiceItems(itemsRef.current)}
          party={{ kind: kind === "po" ? "order" : "bill", supplierId, supplierName, items: [] }}
        />
  );
  const billVendor = suppliers.find((row) => row.id === supplierId);
  let billAutoDue = date;
  try {
    billAutoDue = dueDateFor(date, { partyDays: billVendor?.payment_terms_days ?? null });
  } catch {
    billAutoDue = date;
  }
  const fNo = (
        kind === "bill" ? (
          <Field label="Supplier invoice number"><Input value={supplierInvNo} onChange={(e) => setSupplierInvNo(e.target.value)} placeholder="Supplier's invoice number" /></Field>
        ) : (
          <Field label="Number"><Input value={no} onChange={(e) => setNo(e.target.value)} placeholder={nextPreview.no ? `Next ${nextPreview.no}` : "Auto"} /></Field>
        )
  );
  const fBillDate = (
        <Field label={kind === "bill" ? "Supplier invoice date" : "Date"}><Input type="date" value={date} onChange={(e) => { setDate(e.target.value); if (dueDate && dueDate < e.target.value) setDueDate(""); }} /></Field>
  );
  const fDue = (
            <Field label="Due date"><Input type="date" min={date} value={dueDate || billAutoDue} onChange={(e) => setDueDate(e.target.value === billAutoDue ? "" : e.target.value)} /></Field>
  );
  const fDate = (
      <>
        {fBillDate}
        {kind === "bill" ? (
          <details key={paymentMethod === "CREDIT" ? "credit" : "paid"} open={paymentMethod === "CREDIT" || undefined}>
            <summary className="cursor-pointer text-sm font-medium">Bill terms</summary>
            {fDue}
          </details>
        ) : null}
      </>
  );
  const fPo = (
        kind === "bill" && (
          <Field label="Select Purchase Order" className="sm:col-span-2">
            <SearchSelect
              items={pos}
              value={poId}
              onChange={(id) => {
                void loadPo(id);
              }}
              placeholder="Search open purchase orders"
              getLabel={(p) => p.poNo}
            />
          </Field>
        )
  );
  const fPay = (
            <div className="relative">
              {kind === "bill" && !id ? <div><PaidCheckbox kind="bill" method={paymentMethod} disabled={billIdentityLocked} onChange={(choice) => { setPaymentMethod(choice.method); setCashAccount(choice.account); }} /></div> : null}
            {kind !== "bill" || id || paymentMethod !== "CREDIT" ? <Field label="Payment method">
              <Select
                value={paymentMethod}
                disabled={billIdentityLocked}
                onChange={(e) => {
                  const v = e.target.value;
                  // the account of one method is not the PDC account of another: start again when switching to or from a cheque
                  if ((v === "CHEQUE") !== (paymentMethod === "CHEQUE")) setCashAccount("");
                  setPaymentMethod(v);
                }}
              >
                {kind !== "bill" || id ? <option value="CREDIT">Credit (AP)</option> : null}
                <option value="CASH">Cash</option>
                <option value="BANK_TRANSFER">Bank transfer</option>
                {!id || paymentMethod === "CHEQUE" ? <option value="CHEQUE">Cheque (PDC)</option> : null}
              </Select>
              {billIdentityLocked && <p className="mt-1 text-xs text-muted">Vendor and payment method are locked by Settings for saved bills.</p>}
              {chequePay ? <p className="mt-1 text-xs text-muted" data-cheque-paid="">Paid by cheque {chequePay.chequeNo}{chequePay.chequeDate ? ` dated ${chequePay.chequeDate}` : ""} · payment voucher {chequePay.paymentNo}{chequePay.status ? ` · ${chequePay.status.toLowerCase()}` : ""}</p> : null}
            </Field> : null}
            </div>
  );
  const fCharge = (
            <Field label="Charge to">
              <Select value={chargeType} onChange={(e) => setChargeType(e.target.value)}>
                <option value="STOCK">Inventory</option>
                <option value="EXPENSE">Expense / COGS</option>
                <option value="ASSET">Fixed asset</option>
              </Select>
            </Field>
  );
  // Fix 639: a General company with no tax has no tax choice (the server saves every new bill with no tax).
  const fTax = noTaxCompany() ? null : (
            <Field label={taxWord()}>
              <Select
                value={vatKind === "REVERSE" && !taxRateId ? "REVERSE" : taxRateId}
                onChange={(e) => {
                  const value = e.target.value;
                  const applyFraction = (fraction: number) => {
                    setItems((prev) => prev.map((it) => {
                      const c = lineAmount(it.quantity, it.unitPrice, it.priceIncludesVat, fraction);
                      return { ...it, amount: c.amount, vatAmount: c.vatAmount };
                    }));
                  };
                  if (value === "REVERSE") {
                    setVatKind("REVERSE");
                    setTaxRateId("");
                    setRateLocked(false);
                    applyFraction(rcRate / 100);
                    return;
                  }
                  const row = rates.find((r) => r.id === value);
                  if (!row) return;
                  setTaxRateId(row.id);
                  setRateLocked(false);
                  setVatKind(kindForRate(row.name, row.rate));
                  applyFraction(Math.min(100, Math.max(0, Number(row.rate))) / 100);
                }}
              >
                {(rates.filter((r) => r.isActive || r.id === taxRateId)).map((r) => {
                  const shown = rateLocked && r.id === taxRateId && Math.abs(Number(r.rate) - vatPercent) > 0.001 ? vatPercent : r.rate;
                  return <option key={r.id} value={r.id}>{vatOptionLabel(r.name, shown)}</option>;
                })}
                {!rates.length ? <option value="">{`${taxWord()} (${formatVatPercent(Number(settings?.vat_rate ?? vatPercent))})`}</option> : null}
                {reverseChargeOffered() || vatKind === "REVERSE" ? <option value="REVERSE">Reverse charge</option> : null}
              </Select>
            </Field>
  );
  const fRc = (
        vatKind === "REVERSE" && !taxRateId ? (
              <Field label="Reverse-charge rate">
                <Select
                  value={String(rcRate)}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setRcRate(next);
                    setItems((prev) => prev.map((it) => {
                      const c = lineAmount(it.quantity, it.unitPrice, it.priceIncludesVat, Math.min(100, Math.max(0, next)) / 100);
                      return { ...it, amount: c.amount, vatAmount: c.vatAmount };
                    }));
                  }}
                >
                  {[...new Set([...rates.filter((r) => r.isActive && Number(r.rate) > 0).map((r) => Number(r.rate)), rcRate])].sort((a, b) => a - b).map((pct) => (
                    <option key={pct} value={String(pct)}>{formatVatPercent(pct)}</option>
                  ))}
                </Select>
              </Field>
            ) : null
  );
  const fItc = (
        kind === "bill" && ((packFeatures("").partyState && (settings?.itc_blocked_enabled !== false || Boolean(initial?.itcBlocked))) || genInputChoice()) && vatKind !== "REVERSE" ? (
              <Field label={genInputChoice() ? `Input ${taxWord()} recoverable` : "Input tax credit"}>
                <Select value={itcBlocked ? "BLOCKED" : "ALLOWED"} onChange={(e) => setItcBlocked(e.target.value === "BLOCKED")}>
                  <option value="ALLOWED">{genInputChoice() ? "Yes" : "Allowed"}</option>
                  <option value="BLOCKED">{genInputChoice() ? "No (added to the cost)" : "Not allowed (blocked)"}</option>
                </Select>
              </Field>
            ) : null
  );
  const fCash = (
        paymentMethod !== "CREDIT" && (
              <Field label={paymentMethod === "CHEQUE" ? "PDC account" : "Cash / bank"}>
                <MoneySelect method={paymentMethod} value={cashAccount} onChange={setCashAccount} />
              </Field>
            )
  );
  const chequeNew = kind === "bill" && paymentMethod === "CHEQUE" && !id;
  const voucherNos = initial?.paymentVoucherNos?.join(", ") || savedPaymentNo;
  const paymentFields = chequeNew || settleNow ? (
    <>
      {chequeNew ? (
        <>
          <Field label="Cheque no"><Input value={chequeNo} data-cheque-no="" onChange={(e) => setChequeNo(e.target.value)} /></Field>
          <Field label="Cheque date"><Input type="date" value={chequeDate} data-cheque-date="" onChange={(e) => setChequeDate(e.target.value)} /></Field>
        </>
      ) : null}
      {manualPv ? (
        <Field label="Manual PV No"><Input value={paymentNo} placeholder="12345 or Cash" onChange={(e) => setPaymentNo(e.target.value)} /></Field>
      ) : (
        <div className="sm:col-span-2"><NextDocHint kind="vendorPayment" label="Payment voucher (PV) no" docDate={date} allowSkip={settings?.allow_voucher_number_skip === true && can("vendorPayments", "add")} disabled={saving} /></div>
      )}
      {chequeNew ? <p className="text-xs text-muted sm:col-span-2" data-cheque-note="">Saving also makes the Payment voucher by cheque for the full bill total. It waits in the PDC register until the cheque is cleared or bounced.</p>
        : <p className="text-xs text-muted sm:col-span-2">Saving creates a payment voucher for the full bill total.</p>}
    </>
  ) : voucherNos ? (
    <Field label="Payment voucher (PV) no" className="sm:col-span-2"><Input readOnly value={voucherNos} /></Field>
  ) : null;
  const notesField = (
          <Field label="Notes"><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
  );
  const totalsBody = (
    <>
          <div className="flex justify-between"><span>Subtotal</span><span className="tabular-nums">{formatCurrency(totals.subtotal)}</span></div>
          <div className="flex items-center justify-between gap-2"><span>Discount</span><Input aria-label="Discount" className="h-9 w-28 text-right" type="number" value={discount} onChange={(e) => setDiscount(money(e.target.value))} /></div>
          {(totals.rows ?? [{ label: vatKind === "REVERSE" ? "Reverse charge" : vatKind === "EXEMPT" ? "Exempt" : `${taxWord()} ${formatVatPercent(vatPercent) || "5%"}`, amount: totals.vatAmount }]).map((row, i) => (
            <div key={i} className="flex justify-between"><span>{row.label}</span><span className="tabular-nums">{formatCurrency(row.amount)}</span></div>
          ))}
          {kind === "bill" ? (
            <DocumentRoundOff
              side="purchases"
              policyText={settings?.round_off_policy || ""}
              before={totals.totalAmount}
              enabled={roundOffEnabled}
              method={roundOffMethod}
              increment={roundOffIncrement}
              amount={roundOffAmount}
              lockedSaved={Boolean(id) && !normalizeRoundOffPolicy(settings?.round_off_policy || "").master}
              lang={settings?.invoice_lang}
              onChange={(next) => {
                setRoundOffTouched(true);
                setRoundOffEnabled(next.enabled);
                setRoundOffMethod(next.method);
                setRoundOffIncrement(next.increment);
                setRoundOffAmount(next.amount);
              }}
            />
          ) : null}
          <div className={`flex justify-between font-semibold ${kind === "po" ? "border-t border-border pt-2" : "border-t border-border pt-2"}`}><span>Total</span><span className="tabular-nums">{formatCurrency(kind === "bill" ? payable : totals.totalAmount)}</span></div>
    </>
  );
  // Fix 855: what we owe this vendor, and the stock and last purchase price of each line
  const facts = useSaleFacts(compact && (settings?.sale_customer_row !== false || settings?.sale_line_facts !== false), supplierId, items, "purchase");
  const seesBalance = settings?.sale_customer_row !== false && can("vendors", "view") && can("partyLists", "view");
  const moreCount = filledCount([poId, chargeType !== "STOCK" ? chargeType : "", vatKind !== "STANDARD" ? vatKind : "", itcBlocked ? "yes" : ""]);
  const moreHint = `Select Purchase Order, Charge to, ${taxWord()}${packFeatures("").partyState ? ", Input tax credit" : ""}`;
  const addLine = () => setItems((p) => [...p, { id: nid(), description: "", extraDesc: "", quantity: 1, unitPrice: 0, amount: 0, vatAmount: 0, jobId: "", ...(kind === "po" && orderInclOffered() ? genInclStart() : {}) }]);
  return (
    <div className="mx-auto max-w-6xl space-y-4 rounded-xl bg-[#F5F7FA] p-3 sm:p-4" data-compact={compact ? "" : undefined}>
      <div className="doc-head sticky top-0 z-30 -mx-3 flex flex-col gap-3 border-b border-border bg-[#F5F7FA]/95 px-3 py-2 backdrop-blur sm:-mx-4 sm:flex-row sm:items-center sm:justify-between sm:px-4">
        <div className={compact ? "flex min-w-0 flex-wrap items-baseline gap-x-2.5" : undefined}>
          <h1 className={`font-display font-semibold text-[#111827] ${compact ? "text-xl" : "text-2xl"}`}>{kind === "bill" ? (id ? "Edit purchase bill" : "New purchase bill") : (id ? "Edit purchase order" : "New purchase order")}</h1>
          <p className="text-sm text-[#6B7280]">{kind === "bill" ? (supplierInvNo || "Supplier invoice") : (no || nextPreview.no || "Auto")}</p>
        </div>
        <div className="doc-head-actions flex flex-wrap items-center gap-2">
          {!classic ? (
            <div className="mr-2 text-right leading-tight" aria-live="polite" data-form-total="">
              <div className="text-[11px] text-[#6B7280]">Total</div>
              <div className="text-lg font-bold tabular-nums text-[#111827]">{formatCurrency(kind === "bill" ? payable : totals.totalAmount)}</div>
            </div>
          ) : null}
          <Link
            to={kind === "bill" ? "/purchases" : "/purchase-orders"}
            onClick={(event) => {
              if (!isChildWindow()) return;
              event.preventDefault();
              void nav({ href: locationKeepingChild(kind === "bill" ? "/purchases" : "/purchase-orders") });
            }}
          ><Button variant="secondary" type="button">List</Button></Link>
          {kind === "bill" && chequePay ? (
            <Button type="button" variant="secondary" data-print-cheque="" onClick={() => openChequePrint({ paymentId: chequePay.id })}>Print cheque</Button>
          ) : null}
          {kind === "bill" && !id && <BillScanButton target="purchase" disabled={saving || !can("purchases", "add") || items.some(l => l.description.trim())} onApply={applyScan} />}
          <Button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => void startSave()} disabled={saving || gate.hold} data-sjmr-save="1"><Save className="h-4 w-4" /> Save</Button>
          {compact && kind === "po" && !id ? <Button type="button" variant="secondary" onMouseDown={(e) => e.preventDefault()} onClick={() => void startSave(true)} disabled={saving || gate.hold} data-save-print=""><Printer className="h-4 w-4" /> Save &amp; Print</Button> : null}
          <NewDocButton to={kind === "bill" ? "/purchases/new" : "/purchase-orders/new"} />
          {id && kind === "po" ? (
            <>
              <Button type="button" variant="secondary" onClick={() => openPrintPreview("purchase-order", id)}>Print</Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setErr("");
                  void generateDocumentPdf({
                    kind: "purchase-order",
                    id,
                    docNo: no || id,
                    partyName: supplierName,
                    open: true,
                  }).then((res) => {
                    if (!res.ok) setErr(res.error || "Could not create PDF");
                  });
                }}
              >
                PDF
              </Button>
            </>
          ) : null}
        </div>
      </div>
      {pettyExpense && !id && <Alert tone="warn">{pettyExpense.source || "Petty cash"} · {formatCurrency(pettyExpense.gross)} including tax · Account {initial?.cashAccount}. Check the supplier, bill number, expense and tax before saving.</Alert>}
      {scanNote && <Alert tone="warn">{scanNote}{scanExpected !== null && <p>Reviewed scanned total: {formatCurrency(scanExpected)} · Form total: {formatCurrency(payable)}</p>}</Alert>}
      {inboundAmounts ? <Alert tone={amountDifferences.length ? "warn" : "success"}>
        <div>Supplier invoice · Net {formatCurrency(inboundAmounts.net)} · VAT {formatCurrency(inboundAmounts.vat)} · Rounding {formatCurrency(inboundAmounts.rounding)} · Payable {formatCurrency(inboundAmounts.payable)}</div>
        {amountDifferences.length ? <div>Review {amountDifferences.join(", ")} before saving. Form payable {formatCurrency(payable)}.</div> : null}
      </Alert> : null}
      {err && <Alert tone="danger">{err}</Alert>}
      {ok && <Alert tone="success">{ok}</Alert>}
      {dupAsk ? (
        <SaveWarnDialog
          open
          message={`Supplier invoice ${supplierInvNo.trim()} already exists on ${dupAsk}. Save anyway?`}
          onCancel={() => {
            setDupAsk("");
            savingRef.current = false;
            setSaving(false);
          }}
          onContinue={() => {
            setDupAsk("");
            void save(true);
          }}
        />
      ) : null}
      {classic ? (
      <div className="grid items-start gap-4 lg:grid-cols-5">
      <Card className="order-1 lg:col-span-3">
        <h2 className="mb-3 text-sm font-semibold">Vendor</h2>
        {vendorPicker}
        {vendorSummary}
        {priceMemory}
      </Card>
      <Card className="order-2 grid gap-3 sm:grid-cols-2 lg:col-span-2">
        {fNo}
        {fDate}
        {fPo}
        {kind === "bill" && (
          <>
            {fPay}
            {fCharge}
            {fTax}
            {fRc}
            {fItc}
            {fCash}
            {paymentFields}
          </>
        )}
      </Card>
      </div>
      ) : (
      <>
      {compact ? (
      <Card data-form-head="" data-compact-head="" className="p-3 md:px-4 md:py-3">
        <div className={`grid items-end gap-3 ${kind === "bill" ? "grid-cols-[minmax(0,1fr)_11rem_10rem_10rem]" : "grid-cols-[minmax(0,1fr)_9rem_10rem]"}`}>
          <div className="min-w-0">{vendorPicker}</div>
          {fNo}
          {kind === "bill" ? <>{fBillDate}{fDue}</> : fDate}
        </div>
        <div className="mt-2 flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-2" data-customer-row="">
          {facts.party ? <PartyRow facts={facts.party} vendor adds={kind === "bill" && !id && paymentMethod === "CREDIT" ? payable : 0} /> : !supplierId ? <span className="text-xs text-muted">{supplierName ? `${supplierName} · Select a vendor to confirm.` : seesBalance ? "Choose the vendor. What you owe and what is overdue show here." : "Choose the vendor."}</span> : null}
          <span className="ml-auto" />
          {supplierId ? priceMemory : null}
          {kind === "bill" ? (
            <button type="button" className="whitespace-nowrap text-[13px] font-medium text-primary hover:underline" aria-expanded={headerMore} title={moreHint} data-more-link="" onClick={() => setHeaderMore((v) => !v)}>
              More details{moreCount ? ` (${moreCount})` : ""} {headerMore ? "▴" : "▾"}
            </button>
          ) : null}
        </div>
        {kind === "bill" && headerMore ? (
          <div className="mt-2 grid gap-3 border-t border-border pt-3 [grid-template-columns:repeat(auto-fit,minmax(160px,1fr))]" data-more-grid="">{fPo}{fCharge}{fTax}{fRc}{fItc}</div>
        ) : null}
      </Card>
      ) : (
      <>
      <Card data-form-head="">
        <div className="grid items-start gap-4 md:grid-cols-[2fr_1fr_1fr]">
          <div className="min-w-0">
            {vendorPicker}
            {vendorSummary}
          </div>
          {fNo}
          {fDate}
        </div>
        {kind === "bill" ? (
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
                {fPo}
                {fCharge}
                {fTax}
                {fRc}
                {fItc}
              </div>
            ) : null}
          </div>
        ) : null}
      </Card>
      <div className="space-y-2">{priceMemory}</div>
      </>
      )}
      </>
      )}
      {classic ? (
      <Card className="overflow-x-auto">
        <div className="mb-2 flex justify-between">
          <h2 className="text-sm font-semibold">Line items</h2>
          <Button variant="secondary" type="button" data-add-line="1" className="min-h-8 h-8 px-3 text-xs" onClick={() => setItems((p) => [...p, { id: nid(), description: "", extraDesc: "", quantity: 1, unitPrice: 0, amount: 0, vatAmount: 0, jobId: "", ...(kind === "po" && orderInclOffered() ? genInclStart() : {}) }])}><Plus className="h-3.5 w-3.5" /> Add line</Button>
        </div>
        <div data-line-table="1" className="doc-lines">
        {kind === "po" ? (
          <div className="doc-line-grid mb-1 hidden gap-2 text-xs font-semibold text-muted sm:grid">
            <div className="col-span-4">Item</div>
            <div className="col-span-2">Extra description</div>
            <div className="col-span-1 text-right">Qty</div>
            <div className="col-span-1">Unit</div>
            <div className="col-span-1 text-right">Rate</div>
            <div className="col-span-2 text-right">Amount</div>
            <div className="col-span-1" />
          </div>
        ) : (
          <div className="doc-line-grid mb-1 hidden gap-2 text-xs font-semibold text-muted sm:grid">
            <div className="col-span-4">Item</div>
            <div className="col-span-2">Extra</div>
            <div className="col-span-1 text-right">Qty</div>
            <div className="col-span-1">Unit</div>
            <div className="col-span-2 text-right">Rate</div>
            <div className="col-span-2 text-right">Amount</div>
          </div>
        )}
        {items.map((it) => (
          kind === "po" ? (
          <div key={it.id} className="doc-line-grid mb-2 grid items-end gap-2" data-line-id={it.id}>
            <div className="col-span-12 min-w-0 sm:col-span-4">
              <SearchSelect
                items={pickerItems}
                onSearch={searchPurchaseItems}
                searching={itemSearching}
                    createLabel="Add Inventory Item"
                    getCreateName={item => item.name}
                    onCreate={can("inventory", "add") ? name => {
                      void openAppPath(masterCreatePath("item", name), `sjmr_new_item_${encodeURIComponent(name)}`, "New item", { separate: true }).then(setErr).catch(e => setErr(e instanceof Error ? e.message : "Could not open the item form"));
                    } : undefined}
                    extraCreate={{ label: "Add as service item", onCreate: name => openServiceItem(it.id, name) }}
                value={it.itemId || ""}
                displayValue={it.description}
                preserveTextUntilPick={scanLineIds.includes(it.id)}
                lineField="item"
                emptyItems={boughtItems}
                emptyNote="Items this vendor supplied before. Type to search every item."
                placeholder="Search item"
                getCode={() => ""}
                getLabel={(c) => (c.code ? `${c.code} · ${c.name}` : c.name)}
                getHint={(c) => {
                  const sales = String(c.sales_description || "").trim();
                  if (sales) return `Sales: "${sales}"`;
                  return c.is_service ? "Service" : `Stock ${Number(c.stock_qty || 0)}`;
                }}
                onChange={(_id, inv) => {
                  if (!inv) {
                    upd(it.id, { itemId: null });
                    return;
                  }
                  void pickPurchaseItem(it.id, inv);
                }}
                onQueryCommit={(q) => upd(it.id, { description: q, itemId: null })}
                onUseText={(q) => upd(it.id, { description: q })}
              />
            </div>
            <div className="col-span-12 sm:col-span-2">
              <span className="mb-1 block text-xs text-muted sm:hidden">Extra description</span>
              <ExtraBox field="extra" label="Extra description" value={it.extraDesc} onChange={(value) => upd(it.id, { extraDesc: value })} />
            </div>
            <div className="col-span-4 sm:col-span-1">
              <span className="mb-1 block text-xs text-muted sm:hidden">Qty</span>
              <Input className="w-full text-right" type="number" aria-label="Quantity" data-line-field="qty" value={it.quantity} onChange={(e) => upd(it.id, { quantity: Number(e.target.value) })} />
            </div>
            <div className="col-span-4 sm:col-span-1">
              <span className="mb-1 block text-xs text-muted sm:hidden">Unit</span>
              <LineUnitSelect
                item={cat.find((row) => row.id === it.itemId)}
                value={it.unitCode || ""}
                onPick={(unit, factor) => {
                  const row = cat.find((item) => item.id === it.itemId);
                  const from = lineStockFactor(it, row?.unit ? { ...row, unit: row.unit } : undefined);
                  if (unit === (it.unitCode || "") || Math.abs(from - factor) < 0.0000001) {
                    upd(it.id, { unitCode: unit, unitFactor: factor });
                    return;
                  }
                  const switched = switchKeepingPhysical(it.quantity, it.unitPrice, from, factor);
                  if (!switched.ok) return;
                  upd(it.id, { unitCode: unit, unitFactor: factor, quantity: switched.quantity, unitPrice: switched.unitPrice, priceHint: "" });
                }}
              />
            </div>
            <div className="col-span-4 sm:col-span-1">
              <span className="mb-1 block text-xs text-muted sm:hidden">Rate</span>
              <Input className="w-full text-right" type="number" aria-label="Rate" data-line-field="price" value={it.unitPrice} onChange={(e) => upd(it.id, { unitPrice: Number(e.target.value) })} />
            </div>
            <div className="col-span-4 text-right sm:col-span-2">
              <span className="mb-1 block text-xs text-muted sm:hidden">Amount</span>
              <span className="tabular-nums text-sm">{formatCurrency(it.amount)}</span>
            </div>
            <div className="col-span-12 flex justify-end sm:col-span-1">
              <button type="button" className="p-2" aria-label="Remove line" onClick={() => setItems((p) => p.length > 1 ? p.filter((x) => x.id !== it.id) : p)}><Trash2 className="h-4 w-4" /></button>
            </div>
          </div>
          ) : (
          <div key={it.id} className="doc-line-grid mb-2 grid items-center gap-2" data-line-id={it.id}>
            <div className="col-span-4 min-w-0">
              <SearchSelect
                items={pickerItems}
                onSearch={searchPurchaseItems}
                searching={itemSearching}
                createLabel="Add Inventory Item"
                getCreateName={item => item.name}
                onCreate={can("inventory", "add") ? name => {
                  void openAppPath(masterCreatePath("item", name), `sjmr_new_item_${encodeURIComponent(name)}`, "New item", { separate: true }).then(setErr).catch(e => setErr(e instanceof Error ? e.message : "Could not open the item form"));
                } : undefined}
                extraCreate={{ label: "Add as service item", onCreate: name => openServiceItem(it.id, name) }}
                value={it.itemId || ""}
                displayValue={it.description}
                preserveTextUntilPick={scanLineIds.includes(it.id)}
                lineField="item"
                emptyItems={boughtItems}
                emptyNote="Items this vendor supplied before. Type to search every item."
                placeholder="Search item"
                getCode={() => ""}
                getLabel={(c) => (c.code ? `${c.code} · ${c.name}` : c.name)}
                getHint={(c) => {
                  const sales = String(c.sales_description || "").trim();
                  if (sales) return `Sales: "${sales}"`;
                  return c.is_service ? "Service" : `Stock ${Number(c.stock_qty || 0)}`;
                }}
                onChange={(_id, inv) => {
                  if (!inv) {
                    upd(it.id, { itemId: null });
                    return;
                  }
                  void pickPurchaseItem(it.id, inv);
                }}
                onQueryCommit={(q) => upd(it.id, { description: q, itemId: null })}
                onUseText={(q) => upd(it.id, { description: q })}
              />
            </div>
            <div className="col-span-2">
              <ExtraBox field="extra" label="Extra description" value={it.extraDesc} onChange={(value) => upd(it.id, { extraDesc: value })} />
            </div>
            <Input className="col-span-1" type="number" aria-label="Quantity" data-line-field="qty" value={it.quantity} onChange={(e) => upd(it.id, { quantity: Number(e.target.value) })} />
            <div className="col-span-1">
              <LineUnitSelect
                item={cat.find((row) => row.id === it.itemId)}
                value={it.unitCode || ""}
                onPick={(unit, factor) => {
                  const row = cat.find((item) => item.id === it.itemId);
                  const from = lineStockFactor(it, row?.unit ? { ...row, unit: row.unit } : undefined);
                  if (unit === (it.unitCode || "") || Math.abs(from - factor) < 0.0000001) {
                    upd(it.id, { unitCode: unit, unitFactor: factor });
                    return;
                  }
                  const switched = switchKeepingPhysical(it.quantity, it.unitPrice, from, factor);
                  if (!switched.ok) return;
                  upd(it.id, { unitCode: unit, unitFactor: factor, quantity: switched.quantity, unitPrice: switched.unitPrice, priceHint: "" });
                }}
              />
            </div>
            <Input className="col-span-2" type="number" aria-label="Rate" data-line-field="price" value={it.unitPrice} onChange={(e) => upd(it.id, { unitPrice: Number(e.target.value), priceHint: "" })} />
            <div className="col-span-2 flex items-center justify-end gap-1">
              <span className="tabular-nums text-sm">{formatCurrency(it.amount)}</span>
              <button type="button" className="p-2" onClick={() => setItems((p) => p.length > 1 ? p.filter((x) => x.id !== it.id) : p)}><Trash2 className="h-4 w-4" /></button>
            </div>
            {jobs.enabled ? (
              <div className="col-span-12">
                <JobSelect jobs={jobs.jobs} value={it.jobId || ""} onChange={(id) => upd(it.id, { jobId: id })} />
              </div>
            ) : null}
          </div>
          )
        ))}
        </div>
      </Card>
      ) : (
      <Card className={compact ? "overflow-x-auto p-3 md:p-3" : "overflow-x-auto"}>
        {compact ? null : (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Line items</h2>
          <Button variant="secondary" type="button" data-add-line="1" className="min-h-8 h-8 px-3 text-xs" onClick={addLine}><Plus className="h-3.5 w-3.5" /> Add line</Button>
        </div>
        )}
        <table className="doc-lines doc-new">
          <colgroup>
            <col className="doc-col-x" style={{ width: "40px" }} />
            <col className="doc-col-item" />
            <col className="doc-col-qty" />
            <col className="doc-col-unit" />
            <col className="doc-col-rate" style={kind === "bill" ? { width: "128px", minWidth: "128px" } : undefined} />
            <col className="doc-col-amt" />
            <col className="doc-col-details" />
            <col className="doc-col-x" />
          </colgroup>
          <thead>
            <tr>
              <th>#</th>
              <th>Item</th>
              <th>Qty</th>
              <th>Unit</th>
              <th>Rate</th>
              <th className="text-right">Amount</th>
              <th />
              <th />
            </tr>
          </thead>
          <tbody>
            {items.map((it, idx) => {
              const lineOpen = Boolean(openLines[it.id]);
              const lineTouched = Boolean(it.extraDesc) || Boolean(it.jobId);
              return (
                <Fragment key={it.id}>
                  <tr data-line-id={it.id}>
                    <td className="text-xs text-muted" data-cell="n" data-label="Line"><span className="doc-line-word">Line </span>{idx + 1}</td>
                    <td className="doc-cell-item" data-cell="item" data-label="Item">
                      <SearchSelect
                        items={pickerItems}
                onSearch={searchPurchaseItems}
                searching={itemSearching}
                        createLabel="Add Inventory Item"
                        getCreateName={item => item.name}
                        onCreate={can("inventory", "add") ? name => {
                          void openAppPath(masterCreatePath("item", name), `sjmr_new_item_${encodeURIComponent(name)}`, "New item", { separate: true }).then(setErr).catch(e => setErr(e instanceof Error ? e.message : "Could not open the item form"));
                        } : undefined}
                        extraCreate={{ label: "Add as service item", onCreate: name => openServiceItem(it.id, name) }}
                        value={it.itemId || ""}
                        displayValue={it.description}
                        preserveTextUntilPick={scanLineIds.includes(it.id)}
                        lineField="item"
                        emptyItems={boughtItems}
                        emptyNote="Items this vendor supplied before. Type to search every item."
                        placeholder="Search item"
                        getCode={() => ""}
                        getLabel={(c) => (c.code ? `${c.code} · ${c.name}` : c.name)}
                        getHint={(c) => {
                          const sales = String(c.sales_description || "").trim();
                          if (sales) return `Sales: "${sales}"`;
                          return c.is_service ? "Service" : `Stock ${Number(c.stock_qty || 0)}`;
                        }}
                        onChange={(_id, inv) => {
                          if (!inv) {
                            upd(it.id, { itemId: null });
                            return;
                          }
                          void pickPurchaseItem(it.id, inv);
                        }}
                        onQueryCommit={(q) => upd(it.id, { description: q, itemId: null })}
                        onUseText={(q) => upd(it.id, { description: q })}
                      />
                      {compact && it.itemId ? <LineFacts item={facts.items[it.itemId]} short={0} party={Boolean(supplierId)} vendor factor={it.unitFactor || 1} keepsGross={false} onPrice={(price) => upd(it.id, { unitPrice: price, priceHint: "", inclTick: false, inclDirty: false })} /> : null}
                    </td>
                    <td data-cell="qty" data-label="Qty">
                      <Input className="doc-input text-right" type="number" min={0} aria-label="Quantity" data-line-field="qty" value={it.quantity} onFocus={(e) => e.currentTarget.select()} onChange={(e) => upd(it.id, { quantity: Number(e.target.value) })} />
                    </td>
                    <td data-cell="unit" data-label="Unit">
                      <LineUnitSelect
                        item={cat.find((row) => row.id === it.itemId)}
                        value={it.unitCode || ""}
                        onPick={(unit, factor) => {
                          const row = cat.find((item) => item.id === it.itemId);
                          const from = lineStockFactor(it, row?.unit ? { ...row, unit: row.unit } : undefined);
                          if (unit === (it.unitCode || "") || Math.abs(from - factor) < 0.0000001) {
                            upd(it.id, { unitCode: unit, unitFactor: factor });
                            return;
                          }
                          const switched = switchKeepingPhysical(it.quantity, it.unitPrice, from, factor);
                          if (!switched.ok) return;
                          upd(it.id, { unitCode: unit, unitFactor: factor, quantity: switched.quantity, unitPrice: switched.unitPrice, priceHint: "" });
                        }}
                      />
                    </td>
                    <td data-cell="rate" data-label="Rate">
                      <div className="doc-rate-row">
                        <div className="doc-rate-wrap">
                          <Input
                            className="doc-input text-right"
                            type="number"
                            min={0}
                            step="0.01"
                            aria-label="Rate"
                            data-line-field="price"
                            value={kind === "po" ? rateShown(it.unitPrice, Boolean(it.inclTick) && !it.inclDirty) : it.unitPrice}
                            onFocus={(e) => e.currentTarget.select()}
                            onBlur={() => { if (kind === "po") commitLineIncl(it.id); }}
                            onChange={(e) => upd(it.id, kind === "po" && it.inclTick ? { unitPrice: Number(e.target.value), priceHint: "", inclDirty: true } : { unitPrice: Number(e.target.value), priceHint: "" })}
                          />
                        </div>
                        {kind === "po" && (orderInclOffered() || it.inclTick) ? (
                          <label className={`doc-incl doc-incl-line${it.inclTick ? " is-on" : ""}`} data-incl-vat="" title={`Unit price includes ${taxWord()}: divided by ${(1 + vatFraction).toFixed(2)}`}>
                            <input type="checkbox" checked={Boolean(it.inclTick)} onChange={(e) => setLineIncl(it.id, e.target.checked)} />
                            <span>incl. {taxWord()}</span>
                          </label>
                        ) : null}
                      </div>
                      {it.priceHint ? <p className="mt-1 text-[10px] text-muted">{it.priceHint}</p> : null}
                    </td>
                    <td className="text-right text-sm tabular-nums" data-cell="amt" data-label="Amount">{formatAmount(it.amount)}</td>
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
                    <td data-cell="del" data-label="">
                      <button type="button" aria-label="Remove line" className="p-1.5 text-muted hover:text-danger" onClick={() => setItems((p) => p.length > 1 ? p.filter((x) => x.id !== it.id) : p)}>
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                  {lineOpen ? (
                    <tr className="doc-detail" data-line-detail={it.id}>
                      <td colSpan={8}>
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 [&>div]:min-w-0">
                          <div>
                            <div className="doc-dlabel">Extra description</div>
                            <ExtraBox field="extra" label="Extra description" value={it.extraDesc} onChange={(value) => upd(it.id, { extraDesc: value })} />
                          </div>
                          {kind === "bill" && jobs.enabled ? (
                            <div>
                              <div className="doc-dlabel">Job</div>
                              <JobSelect jobs={jobs.jobs} value={it.jobId || ""} onChange={(id) => upd(it.id, { jobId: id })} />
                            </div>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        <button
          type="button"
          className={compact ? "mt-1 rounded-md px-2 py-1.5 text-sm font-semibold text-primary hover:bg-sunken" : "mt-3 w-full rounded-lg border border-dashed border-border-strong py-2 text-sm font-semibold text-primary hover:bg-sunken"}
          aria-label={compact ? "Add line" : undefined}
          data-add-line={compact ? "1" : undefined}
          data-add-line-row=""
          onClick={addLine}
        >
          + Add line
        </button>
      </Card>
      )}
      {classic ? (
      <div className="grid items-start gap-4 lg:grid-cols-5">
        <Card className="order-2 lg:order-1 lg:col-span-3">
          {notesField}
        </Card>
        <Card className="order-1 space-y-2 text-sm lg:order-2 lg:col-span-2">
          {totalsBody}
        </Card>
      </div>
      ) : (
      <div className="grid items-start gap-4 md:grid-cols-2">
        <Card className={compact ? "p-3 md:px-4 md:py-3" : undefined}>
          {kind === "bill" ? (
            <div className={`grid gap-3 sm:grid-cols-2 ${compact ? "mb-2" : "mb-3"}`}>
              {fPay}
              {fCash}
              {paymentFields}
            </div>
          ) : null}
          {notesField}
        </Card>
        <Card className={compact ? "space-y-1.5 p-3 text-sm md:px-4 md:py-3" : "space-y-2 text-sm"}>
          {totalsBody}
        </Card>
      </div>
      )}
    </div>
  );
}
