import { parseDocLayouts } from "@/lib/doc-layouts";
import { cohFeatureOn } from "../../../../desktop/coh-access.mjs";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { getPurchase, saveVendorPayment, supplierPurchases } from "@/lib/server/purchases";
import { formatCurrency, localTodayISO } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { MoneyDocFrame, MoneyFacts, PartyPick, partyInfo, useAccountBalance } from "@/components/money-doc-frame";
import { MoneySelect } from "@/components/money-accounts";
import { moneySelectMethod } from "@/lib/money-options";
import { sendToCohExcel, storedVoucherDescription } from "@/lib/coh-excel";
import { DefaultDescriptionField } from "@/components/default-description-field";
import { descriptionToSave, followDefault, loadDefaultDesc, previewDefaultDescription, setDefaultTick, startDefaultDesc, typeDefaultDesc } from "@/lib/voucher-default-text";
import { isChequeMethod } from "@/lib/cheque-desc";
import { PrintChequeButton } from "@/components/cheque-print";
import { RowActions } from "@/components/row-actions";
import { openPrintPreview } from "@/lib/print-preview";
import { partyContactHint } from "@/lib/party-contact";
import { PartySearch } from "@/components/party-search";
import { voucherFieldError } from "@/lib/voucher-checks";
import { WithheldFields } from "@/components/withheld-fields";
import { NO_WHT, heldKinds, heldPayload, heldRows, settleVoucher, whtKinds, whtText, whtTotal, type WhtState } from "@/lib/withholding";
import { activeRegime, generalTax } from "@/lib/tax/meta";
import { isManualNumbering } from "@/lib/voucher-no";
import { AllocList } from "@/components/alloc-list";
import { allocationCapMessage, allocationTotal, unallocatedRemainder, type AllocLine } from "@/lib/allocations";
import { money } from "@/lib/money";
import { amountFromTicks, discountCapMessage, isTypedAmount } from "@/lib/draft-amount";
import { partyAdvanceWarning } from "@/lib/party-overpay";
import { confirmChoice } from "@/components/confirm-dialog";
import { appendWhatsAppNote, queuePostedWhatsApp } from "@/lib/whatsapp-client";
import { useSaveGate } from "@/lib/save-hold";
import { useFormClassic } from "@/lib/form-layout";
import { confirmTransactionSave } from "@/lib/confirm-transaction";
import { NextDocHint, useNextDocNo } from "@/components/next-doc-hint";
import { supplierBillLabel } from "@/lib/supplier-bill";
import { childSearchFlag, locationKeepingChild } from "@/lib/ui-prefs";
import { useDraftGuard } from "@/lib/unsaved";

type Search = { purchaseId?: string; supplierId?: string; child?: "1" };

export const Route = createFileRoute("/_authed/vendor-payments/new")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    purchaseId: s.purchaseId ? String(s.purchaseId) : undefined,
    supplierId: s.supplierId ? String(s.supplierId) : undefined,
    child: childSearchFlag(s.child),
  }),
  component: Page,
});

function Page() {
  const { purchaseId: prePurchase, supplierId: preSupplier } = Route.useSearch();
  const nav = useNavigate();
  const { can, settings, staff } = useApp();
  const manualPv = isManualNumbering(settings?.vendor_payment_numbering);
  const [bills, setBills] = useState<Array<{ id: string; purchaseNo: string; supplierInvNo?: string; balance: number; total: number; net: number; tax: number; date: string; dueDate?: string }>>([]);
  const [supplierId, setSupplierId] = useState(preSupplier || "");
  const [purchaseId, setPurchaseId] = useState("");
  const [alloc, setAlloc] = useState<AllocLine[]>([]);
  const [amount, setAmount] = useState("");
  const [discount, setDiscount] = useState("");
  // Fix 957: tax kept back; without a typed figure it follows the ticked documents
  const [wht, setWht] = useState<WhtState>(NO_WHT);
  const whtSetup = activeRegime() === "GEN" ? heldKinds(whtKinds(generalTax().withholding, "purchases")) : [];
  const whtDocs = new Map(bills.map((row) => [row.id, row]));
  const held = heldRows(whtSetup, wht, whtDocs, alloc);
  const nonCash = money((Number(discount) || 0) + whtTotal(held));
  const [date, setDate] = useState(localTodayISO());
  const [method, setMethod] = useState("CASH");
  const [cash, setCash] = useState("");
  const cashBal = useAccountBalance(cash);
  const [chequeNo, setChequeNo] = useState("");
  const [chequeDate, setChequeDate] = useState("");
  const descriptionDesign = parseDocLayouts(settings?.invoice_doc_layouts).vouchers?.payment;
  const [vendorName, setVendorName] = useState("");
  const [vendorBalance, setVendorBalance] = useState(0);
  // Fix 715: the field starts blank with "Use default description" ticked; the box copies the default in and the server fills a blank one on save
  const [descState, setDescState] = useState(() => startDefaultDesc(true));
  const description = descState.text;
  const defaultPreview = previewDefaultDescription({
    kind: "payment", design: descriptionDesign, party: vendorName, no: "", method, date, amount: Number(amount) || 0, currency: settings?.currency,
    partyBalanceAfter: supplierId ? vendorBalance - (Number(amount) || 0) - nonCash : undefined,
    documents: alloc.flatMap((line) => {
      const bill = bills.find((row) => row.id === line.id);
      return bill ? [{ documentNo: supplierBillLabel(bill.supplierInvNo), remainingBalance: bill.balance - line.amount }] : [];
    }),
    chequeNo: isChequeMethod(method) ? chequeNo : "", chequeDate: isChequeMethod(method) ? chequeDate : "",
  });
  useEffect(() => { setDescState((s) => followDefault(s, defaultPreview)); }, [defaultPreview]);
  const [savedNo, setSavedNo] = useState("");
  const [savedId, setSavedId] = useState("");
  const [savedAfter, setSavedAfter] = useState(0); // the party balance right after this voucher
  const [info, setInfo] = useState(""); // code, phone and city of the party
  const [manualNo, setManualNo] = useState("");
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [saving, setSaving] = useState(false);
  const gate = useSaveGate();
  const classic = useFormClassic();
  const nextNo = useNextDocNo(manualPv || savedId ? null : "vendorPayment", date).no;
  const [cohBusy, setCohBusy] = useState(false);
  const [cohSent, setCohSent] = useState(false);
  const savingRef = useRef(false);
  const [typed, setTyped] = useState(false); // Fix 864: the amount was typed, so it stays and the ticks are paid out of it
  const [cleanTick, setCleanTick] = useState(0);
  const draftSnap = JSON.stringify({
    supplierId, purchaseId, alloc, amount, discount, wht, date, method, cash, chequeNo, chequeDate, description, vendorName, manualNo,
  });
  useDraftGuard("payment-new", draftSnap, cleanTick);

  const [documentsBusy, setDocumentsBusy] = useState(Boolean(supplierId || prePurchase));
  const [documentsError, setDocumentsError] = useState("");
  const [attempt, retry] = useState(0);
  const pendingLink = useRef("");
  const [initialBill, setInitialBill] = useState(prePurchase || "");
  useEffect(() => {
    if (!initialBill) return;
    let cancel = false;
    setDocumentsBusy(true); setDocumentsError("");
    getPurchase({ data: { id: initialBill } }).then(p => {
      if (cancel) return;
      setSupplierId(p.supplierId);
      setVendorName(p.supplierName);
      pendingLink.current = p.id;
      setInitialBill("");
    }).catch(() => {
      if (!cancel) { setDocumentsError("Could not load the selected bill."); setDocumentsBusy(false); }
    });
    return () => { cancel = true; };
  }, [initialBill, attempt]);

  useEffect(() => {
    if (initialBill) return;
    setDocumentsError("");
    setDocumentsBusy(Boolean(supplierId));
    if (!supplierId) return;
    let cancel = false;
    supplierPurchases({ data: { supplierId, allocationIds: [] } }).then(rows => {
      if (cancel) return;
      setBills(rows);
      if (pendingLink.current) {
        const hit = rows.find(b => b.id === pendingLink.current);
        pendingLink.current = "";
        if (!hit) return;
        setPurchaseId(hit.id);
        const next = [{ id: hit.id, amount: hit.balance }];
        setTyped(false);
        setAlloc(next);
        setAmount(String(amountFromTicks(next, 0)));
      }
    }).catch(() => { if (!cancel) setDocumentsError("Could not load outstanding bills."); })
      .finally(() => { if (!cancel) setDocumentsBusy(false); });
    return () => { cancel = true; };
  }, [supplierId, initialBill, attempt]);


  const pay = async (print = false) => {
    // Fix 863: a saved voucher is not saved a second time (that made a second voucher); New starts the next one
    if (savingRef.current || savedId || documentsBusy || documentsError) return;
    setErr("");
    const chqNo = isChequeMethod(method) ? chequeNo : "";
    const chqDate = isChequeMethod(method) ? chequeDate : "";
    const fieldErr = voucherFieldError({
      party: "vendor",
      partyId: supplierId,
      amount,
      discount: nonCash,
      method,
      cashAccount: cash,
      chequeNo: chqNo,
      chequeDate: chqDate,
      manual: manualPv,
      manualNo,
      manualLabel: "Payment",
    });
    if (fieldErr) {
      setErr(fieldErr);
      return;
    }
    const discMsg = discountCapMessage(alloc, Number(discount) || 0);
    if (discMsg) {
      setErr(discMsg);
      return;
    }
    const cap = allocationCapMessage(allocationTotal(alloc), Number(amount) || 0, nonCash);
    if (cap) {
      setErr(cap);
      return;
    }
    const payload = {
      supplierId,
      alloc: alloc.map((line) => ({ ...line })),
      amount: Number(amount),
      discount: nonCash,
      withheld: heldPayload(held),
      date,
      method,
      cash,
      chqNo,
      chqDate,
      description: descriptionToSave(descState),
      vendorName,
      manualNo,
    };
    let advanceAck = 0;
    const warning = !savedId ? partyAdvanceWarning({
      side: "supplier",
      partyName: vendorName,
      currentDue: vendorBalance,
      cash: payload.amount,
      discount: payload.discount,
      withheld: whtTotal(held),
      currency: settings?.currency || "AED",
    }) : null;
    if (warning) {
      const yes = await confirmChoice(warning.message, { title: "Supplier advance", confirmLabel: "Yes — Post", cancelLabel: "No — Return to Form" });
      if (!yes) return;
      advanceAck = warning.advance;
    } else {
      const confirmed = await confirmTransactionSave(print ? "payment and open Print preview" : "payment");
      if (!confirmed) return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const stored = payload.description ? storedVoucherDescription(payload.description, payload.chqNo, payload.chqDate) : "";
      const r = await saveVendorPayment({
        data: {
          supplierId: payload.supplierId, purchaseId: purchaseId || null, allocations: payload.alloc, amount: payload.amount, discountAmount: payload.discount, withheld: payload.withheld,
          paymentDate: payload.date, paymentMethod: payload.method, cashAccount: payload.cash, chequeNo: payload.chqNo, chequeDate: payload.chqDate, description: stored,
          paymentNo: manualPv ? payload.manualNo : undefined,
          advanceAck,
        },
      });
      setSavedNo(r.paymentNo);
      setSavedId(r.id);
      setSavedAfter(vendorBalance - payload.amount - payload.discount);
      setOk(`Payment ${r.paymentNo} saved`);
      gate.afterSuccess();
      if (print) openPrintPreview("payment", r.id);
      setDescState((s) => loadDefaultDesc(s, r.description || payload.description || s.text));
      setCleanTick((n) => n + 1);
      void queuePostedWhatsApp({
        docType: "payment",
        id: r.id,
        docNo: r.paymentNo,
        partyName: payload.vendorName,
        event: "posted",
      }).then((extra) => {
        if (extra) setOk((prev) => appendWhatsAppNote(prev, extra));
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
      gate.afterError();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const paid = Number(amount) || 0;
  const disc = Number(discount) || 0;
  const allocated = allocationTotal(alloc);
  const open = unallocatedRemainder(allocated, paid, nonCash);
  /** Fix 957 / 864: a tick, the discount or the tax kept back changed: the amount follows, or a typed amount pays the documents again. */
  const settle = (lines: AllocLine[], discountNow: number, state: WhtState) => {
    const next = settleVoucher({
      typed, cash: paid, was: money(paid + nonCash), lines, rooms: new Map(bills.map((row) => [row.id, row.balance])),
      nonCash: (l) => money(discountNow + whtTotal(heldRows(whtSetup, state, whtDocs, l))),
    });
    setAlloc(next.lines);
    if (next.amount !== null) setAmount(String(next.amount));
  };

  if (settings && !can("vendorPayments", "add")) {
    return <Alert tone="danger">You do not have permission to record a payment.</Alert>;
  }

  const canSkipNo = !savedId && settings?.allow_voucher_number_skip === true && can("vendorPayments", "add");
  const blocked = saving || Boolean(savedId) || gate.hold || documentsBusy || !!documentsError;
  const chequeNow = isChequeMethod(method);
  return (
    <MoneyDocFrame
      newTo="/vendor-payments/new"
      title={savedNo ? `Payment ${savedNo}` : "New payment"}
      no={savedNo || manualPv ? "" : nextNo}
      subtitle={vendorName || "Vendor payment"}
      totalLabel="Paid"
      total={formatCurrency(paid)}
      saved={Boolean(savedId)}
      locked={Boolean(savedId)}
      save={<Button type="button" disabled={blocked} data-sjmr-save="" onClick={() => void pay()}>{saving ? "Saving…" : savedNo ? "Saved" : "Pay"}</Button>}
      actions={
        <>
          {!savedId && can("vendorPayments", "view") ? <Button type="button" variant="secondary" disabled={blocked} onClick={() => void pay(true)}>Pay & Print</Button> : null}
          {savedId ? (
            <RowActions printKind="payment" id={savedId} pdfNo={savedNo} pdfName={vendorName} disabled={saving} explainUnsaved />
          ) : null}
          <Button type="button" variant="secondary" onClick={() => nav({ href: locationKeepingChild("/vendor-payments") })}>List</Button>
          {savedNo ? (
            <>
              <PrintChequeButton paymentId={savedId} method={method} className="inline-flex min-h-11 items-center rounded-md border border-border bg-surface px-3.5 text-sm font-medium" />
              {cohFeatureOn(settings?.coh_enabled,staff?.role) && (cohSent ? (
                <p className="text-sm font-medium text-success self-center">Sent to COH Excel</p>
              ) : (
                <Button type="button" variant="secondary" disabled={cohBusy} onClick={async () => {
                  if (cohBusy || cohSent) return;
                  setCohBusy(true);
                  setErr("");
                  try {
                    await sendToCohExcel({
                      kind: "payment", id: savedId, date, chequeDate: isChequeMethod(method) ? chequeDate : "", chequeNo: isChequeMethod(method) ? chequeNo : "", partyName: vendorName, partyId: supplierId,
                      voucherNo: savedNo, amount: Number(amount) || 0, discount: nonCash, cashAccount: cash, paymentMethod: method,
                    });
                    setCohSent(true);
                    setOk("Sent to COH Excel.");
                  } catch (e) { setErr(e instanceof Error ? e.message : "COH send failed"); }
                  finally { setCohBusy(false); }
                }}>{cohBusy ? "Sending…" : "Send to COH Excel"}</Button>
              ))}
            </>
          ) : null}
        </>
      }
      alerts={
        <>
          {err && <Alert tone="danger">{err}</Alert>}
          {ok && <Alert tone="success">{ok}</Alert>}
        </>
      }
      partyTitle="Vendor"
      party={
        <PartyPick fixed={Boolean(savedId)} chosen={Boolean(supplierId)} name={vendorName} info={info}>
          <PartySearch
            emptyMode="owing"
            kind="vendor"
            value={supplierId}
            fallbackLabel={vendorName}
            onResolved={(row) => {
                setInfo(partyInfo("supplier_code" in row ? row.supplier_code : "", partyContactHint(row)));
              setVendorName(row.name);
              if ("balance" in row) setVendorBalance(row.balance);
            }}
            onPick={(id, row) => {
              if (id !== supplierId || initialBill) {
                pendingLink.current = "";
                setInitialBill("");
                setBills([]); setDocumentsError(""); setDocumentsBusy(Boolean(id));
                setAlloc([]);
                setPurchaseId("");
                setWht(NO_WHT);
                setTyped(false);
                setAmount("0");
              }
              setSupplierId(id);
              setVendorName(row?.name || "");
                setInfo(row ? partyInfo("supplier_code" in row ? row.supplier_code : "", partyContactHint(row)) : "");
              setVendorBalance(row && "balance" in row ? row.balance : 0);
            }}
          />
        </PartyPick>
      }
      facts={<MoneyFacts partyId={supplierId} vendor balance={vendorBalance} />}
      fields={{
        date: <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>,
        manualNo: manualPv ? <Field label="Manual PV No"><Input value={manualNo} onChange={(e) => setManualNo(e.target.value)} placeholder="12345 or Cash" /></Field> : null,
        numberHint: manualPv || (!classic && !canSkipNo) ? null : <NextDocHint kind="vendorPayment" label="Next payment" docDate={date} allowSkip={canSkipNo} disabled={saving} />,
        amount: <Field label="Amount paid"><Input type="number" value={amount} onChange={(e) => {
            setAmount(e.target.value);
            setTyped(isTypedAmount(e.target.value));
          }} /></Field>,
        discount: <Field label="Discount"><Input type="number" value={discount} onChange={(e) => {
            setDiscount(e.target.value);
            settle(alloc, Number(e.target.value) || 0, wht);
          }} /></Field>,
        withheld: whtSetup.length ? <WithheldFields vendor state={wht} rows={held} onChange={(state) => { setWht(state); settle(alloc, disc, state); }} /> : null,
        method: (
          <Field label="Method">
            <Select value={method} onChange={(e) => { const next = e.target.value; if (moneySelectMethod(next) !== moneySelectMethod(method)) setCash(""); setMethod(next); }}>
              <option value="CASH">Cash</option><option value="PDC">Cheque (PDC)</option><option value="BANK_TRANSFER">Bank transfer</option>
            </Select>
          </Field>
        ),
        account: (
          <Field label={`${method === "BANK_TRANSFER" ? "Bank account" : chequeNow ? "PDC account" : "Cash account"}${cashBal == null ? "" : ` · balance ${formatCurrency(cashBal)}`}`}>
            <MoneySelect method={moneySelectMethod(method)} value={cash} onChange={setCash} />
          </Field>
        ),
        accountHint: chequeNow ? "Choose P.D.C Payable. That account is posted. A cash or bank account is not posted until the cheque is cleared." : null,
        chequeNo: chequeNow ? <Field label="Cheque no"><Input value={chequeNo} onChange={(e) => setChequeNo(e.target.value)} /></Field> : null,
        chequeDate: chequeNow ? <Field label="Cheque date"><Input type="date" value={chequeDate} onChange={(e) => setChequeDate(e.target.value)} /></Field> : null,
      }}
      allocations={documentsBusy ? <p role="status">Loading outstanding documents…</p> : documentsError ?
        <Alert tone="danger">{documentsError} <Button type="button" onClick={() => retry(n => n + 1)}>Retry</Button></Alert> :
        supplierId ? (
        <AllocList
          title="Open bills"
          now="Pay now"
          documentType="bills"
          docs={bills.map((b) => ({ id: b.id, no: supplierBillLabel(b.supplierInvNo), date: b.date, dueDate: b.dueDate, balance: b.balance }))}
          lines={alloc}
          onChange={(next) => {
            if (typed && !wht.on) setAlloc(next);
            else settle(next, disc, wht);
          }}
          typed={typed}
          received={paid}
          discount={nonCash}
        />
      ) : null}
      description={<DefaultDescriptionField state={descState} onTick={(on) => setDescState((s) => setDefaultTick(s, on, defaultPreview))} onType={(text) => setDescState((s) => typeDefaultDesc(s, text))} />}
      descriptionNote={descState.useDefault ? "the default text is used" : description || "blank: the default text is used"}
      rows={[
        ...(disc ? [{ label: "Discount", value: formatCurrency(disc) }] : []),
        ...held.filter((r) => r.amount > 0).map((r) => ({ label: whtText(r), value: formatCurrency(r.amount) })),
        { label: "Against bills", value: formatCurrency(allocated) },
        { label: "Advance (not on a bill)", value: formatCurrency(open) },
      ]}
      after={supplierId ? { label: "Balance after this payment", value: formatCurrency(savedId ? savedAfter : vendorBalance - paid - nonCash) } : null}
    />
  );
}
