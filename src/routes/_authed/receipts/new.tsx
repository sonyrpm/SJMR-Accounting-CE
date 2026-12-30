import { parseDocLayouts } from "@/lib/doc-layouts";
import { cohFeatureOn } from "../../../../desktop/coh-access.mjs";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { customerInvoices, saveReceipt } from "@/lib/server/sales";
import { formatCurrency, localTodayISO } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { MoneySelect, useMoneyAccounts } from "@/components/money-accounts";
import { moneySelectMethod } from "@/lib/money-options";
import { sendToCohExcel, storedVoucherDescription } from "@/lib/coh-excel";
import { DefaultDescriptionField } from "@/components/default-description-field";
import { descriptionToSave, followDefault, loadDefaultDesc, previewDefaultDescription, setDefaultTick, startDefaultDesc, typeDefaultDesc } from "@/lib/voucher-default-text";
import { isChequeMethod } from "@/lib/cheque-desc";
import { isManualNumbering } from "@/lib/voucher-no";
import { AllocList } from "@/components/alloc-list";
import { MoneyDocFrame, MoneyFacts, PartyPick, partyInfo, useAccountBalance } from "@/components/money-doc-frame";
import { allocationCapMessage, allocationTotal, unallocatedRemainder, type AllocLine } from "@/lib/allocations";
import { money } from "@/lib/money";
import { amountFromTicks, discountCapMessage, isTypedAmount } from "@/lib/draft-amount";
import { partyAdvanceWarning } from "@/lib/party-overpay";
import { confirmChoice } from "@/components/confirm-dialog";
import { appendWhatsAppNote, queuePostedWhatsApp } from "@/lib/whatsapp-client";
import { useSaveGate } from "@/lib/save-hold";
import { useFormClassic } from "@/lib/form-layout";
import { confirmTransactionSave } from "@/lib/confirm-transaction";
import { WhatsAppSendButton, WhatsAppSendMeButton } from "@/components/whatsapp-send";
import { NextDocHint, useNextDocNo } from "@/components/next-doc-hint";
import { childSearchFlag, locationKeepingChild } from "@/lib/ui-prefs";
import { useDraftGuard } from "@/lib/unsaved";
import { RowActions } from "@/components/row-actions";
import { openPrintPreview } from "@/lib/print-preview";
import { partyContactHint } from "@/lib/party-contact";
import { PartySearch } from "@/components/party-search";
import { voucherFieldError } from "@/lib/voucher-checks";
import { WithheldFields } from "@/components/withheld-fields";
import { NO_WHT, heldKinds, heldPayload, heldRows, settleVoucher, whtKinds, whtText, whtTotal, type WhtState } from "@/lib/withholding";
import { activeRegime, generalTax } from "@/lib/tax/meta";

type Search = { customerId?: string; invoiceId?: string; child?: "1" };

export const Route = createFileRoute("/_authed/receipts/new")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    customerId: s.customerId ? String(s.customerId) : undefined,
    invoiceId: s.invoiceId ? String(s.invoiceId) : undefined,
    child: childSearchFlag(s.child),
  }),
  component: Page,
});

function Page() {
  const { customerId: pre, invoiceId: preInv } = Route.useSearch();
  const nav = useNavigate();
  const { settings, can, staff } = useApp();
  const manualRv = isManualNumbering(settings?.receipt_numbering);
  const [customerId, setCustomerId] = useState(pre || "");
  const [customerName, setCustomerName] = useState("");
  const [balance, setBalance] = useState(0);
  const [invoices, setInvoices] = useState<Array<{ id: string; invoiceNo: string; balance: number; total: number; net: number; tax: number; date: string; dueDate?: string }>>([]);
  const [invoiceId, setInvoiceId] = useState("");
  const [alloc, setAlloc] = useState<AllocLine[]>([]);
  const [amount, setAmount] = useState("");
  const [discount, setDiscount] = useState("");
  // Fix 957: tax kept back; without a typed figure it follows the ticked documents
  const [wht, setWht] = useState<WhtState>(NO_WHT);
  const whtSetup = activeRegime() === "GEN" ? heldKinds(whtKinds(generalTax().withholding, "sales")) : [];
  const whtDocs = new Map(invoices.map((row) => [row.id, row]));
  const held = heldRows(whtSetup, wht, whtDocs, alloc);
  const nonCash = money((Number(discount) || 0) + whtTotal(held));
  // Fix 766: the customer's remembered choice starts the tick; a tick the person set by hand is never overwritten by it
  const [date, setDate] = useState(localTodayISO());
  const [method, setMethod] = useState("CASH");
  const [cash, setCash] = useState("");
  const cashBal = useAccountBalance(cash);
  const [chequeNo, setChequeNo] = useState("");
  const [chequeDate, setChequeDate] = useState("");
  const moneyAccounts = useMoneyAccounts();
  const descriptionDesign = parseDocLayouts(settings?.invoice_doc_layouts).vouchers?.receipt;
  // Fix 715: the field starts blank with "Use default description" ticked; the box copies the default in and the server fills a blank one on save
  const [descState, setDescState] = useState(() => startDefaultDesc(true));
  const description = descState.text;
  const defaultPreview = previewDefaultDescription({
    kind: "receipt", design: descriptionDesign, party: customerName, no: "", method, date, amount: Number(amount) || 0, currency: settings?.currency,
    partyBalanceAfter: customerId ? balance - (Number(amount) || 0) - nonCash : undefined,
    documents: alloc.flatMap((line) => {
      const inv = invoices.find((row) => row.id === line.id);
      return inv ? [{ documentNo: inv.invoiceNo, remainingBalance: inv.balance - line.amount }] : [];
    }),
    chequeNo: isChequeMethod(method) ? chequeNo : "", chequeDate: isChequeMethod(method) ? chequeDate : "",
  });
  useEffect(() => { setDescState((s) => followDefault(s, defaultPreview)); }, [defaultPreview]);
  const [notes, setNotes] = useState("");
  const [savedNo, setSavedNo] = useState("");
  const [savedId, setSavedId] = useState("");
  const [savedAfter, setSavedAfter] = useState(0); // the party balance right after this voucher
  const [info, setInfo] = useState(""); // code, phone and city of the party
  const [manualNo, setManualNo] = useState("");
  const [cohBusy, setCohBusy] = useState(false);
  const [cohSent, setCohSent] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [saving, setSaving] = useState(false);
  const [cleanTick, setCleanTick] = useState(0);
  const gate = useSaveGate();
  const classic = useFormClassic();
  const nextNo = useNextDocNo(manualRv || savedId ? null : "receipt", date).no;
  const savingRef = useRef(false);
  const linked = useRef(false);
  const [typed, setTyped] = useState(false); // Fix 864: the amount was typed, so it stays and the ticks are paid out of it
  const draftSnap = JSON.stringify({
    customerId, invoiceId, alloc, amount, discount, wht, date, method, cash, chequeNo, chequeDate, description, notes, manualNo,
  });
  useDraftGuard("receipt-new", draftSnap, cleanTick);

  const [documentsBusy, setDocumentsBusy] = useState(Boolean(customerId));
  const [documentsError, setDocumentsError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    setDocumentsError("");
    setDocumentsBusy(Boolean(customerId));
    if (!customerId) {
      setInvoices([]);
      return;
    }
    let cancel = false;
    customerInvoices({ data: { customerId, allocationIds: [] } }).then((rows) => {
      if (cancel) return;
      setInvoices(rows);
      if (!linked.current && preInv) {
        linked.current = true;
        const inv = rows.find((i) => i.id === preInv);
        if (inv) {
          linked.current = true;
          const next = [{ id: inv.id, amount: inv.balance }];
          setTyped(false);
          setInvoiceId(inv.id);
          setAlloc(next);
          setAmount(String(amountFromTicks(next, 0)));
        }
      }
    }).catch(() => { if (!cancel) setDocumentsError("Could not load outstanding invoices."); })
      .finally(() => { if (!cancel) setDocumentsBusy(false); });
    return () => { cancel = true; };
  }, [customerId, preInv, attempt]);


  const save = async (print = false) => {
    // Fix 863: a saved voucher is not saved a second time (that made a second voucher); New starts the next one
    if (savingRef.current || savedId || documentsBusy || documentsError) return;
    setErr("");
    const chqNo = isChequeMethod(method) ? chequeNo : "";
    const chqDate = isChequeMethod(method) ? chequeDate : "";
    const fieldErr = voucherFieldError({
      party: "customer",
      partyId: customerId,
      amount,
      discount: nonCash,
      method,
      cashAccount: cash,
      chequeNo: chqNo,
      chequeDate: chqDate,
      manual: manualRv,
      manualNo,
      manualLabel: "Receipt",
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
      customerId,
      customerName,
      invoiceId,
      alloc: alloc.map((line) => ({ ...line })),
      amount: Number(amount) || 0,
      discount: nonCash,
      withheld: heldPayload(held),
      date,
      method,
      cash,
      chqNo,
      chqDate,
      bankName: method === "BANK_TRANSFER"
        ? String((moneyAccounts.data || []).find((row) => row.code === cash)?.name || "")
        : "",
      notes,
      description: descriptionToSave(descState),
      manualNo,
    };
    let advanceAck = 0;
    const warning = !savedId ? partyAdvanceWarning({
      side: "customer",
      partyName: customerName,
      currentDue: balance,
      cash: payload.amount,
      discount: payload.discount,
      withheld: whtTotal(held),
      currency: settings?.currency || "AED",
    }) : null;
    if (warning) {
      const yes = await confirmChoice(warning.message, { title: "Customer credit", confirmLabel: "Yes — Post", cancelLabel: "No — Return to Form" });
      if (!yes) return;
      advanceAck = warning.advance;
    } else {
      const confirmed = await confirmTransactionSave(print ? "receipt and open Print preview" : "receipt");
      if (!confirmed) return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const stored = payload.description ? storedVoucherDescription(payload.description, payload.chqNo, payload.chqDate) : "";
      const res = await saveReceipt({
        data: {
          customerId: payload.customerId, invoiceId: payload.invoiceId || null, allocations: payload.alloc, amount: payload.amount, discountAmount: payload.discount, withheld: payload.withheld,
          receiptDate: payload.date, paymentMethod: payload.method, cashAccount: payload.cash, chequeNo: payload.chqNo, chequeDate: payload.chqDate, bankName: payload.bankName,
          notes: payload.notes, description: stored,
          receiptNo: manualRv ? payload.manualNo : undefined,
          advanceAck,
        },
      });
      setSavedNo(res.receiptNo);
      setSavedId(res.id);
      setSavedAfter(balance - payload.amount - payload.discount);
      setOk(`Receipt ${res.receiptNo} saved`);
      gate.afterSuccess();
      if (print) openPrintPreview("receipt", res.id);
      setDescState((s) => loadDefaultDesc(s, res.description || payload.description || s.text));
      setCleanTick((n) => n + 1);
      void queuePostedWhatsApp({
        docType: "receipt",
        id: res.id,
        docNo: res.receiptNo,
        partyName: payload.customerName,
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

  const received = Number(amount) || 0;
  const disc = Number(discount) || 0;
  const allocated = allocationTotal(alloc);
  const open = unallocatedRemainder(allocated, received, nonCash);
  /** Fix 957 / 864: a tick, the discount or the tax kept back changed: the amount follows, or a typed amount pays the documents again. */
  const settle = (lines: AllocLine[], discountNow: number, state: WhtState) => {
    const next = settleVoucher({
      typed, cash: received, was: money(received + nonCash), lines, rooms: new Map(invoices.map((row) => [row.id, row.balance])),
      nonCash: (l) => money(discountNow + whtTotal(heldRows(whtSetup, state, whtDocs, l))),
    });
    setAlloc(next.lines);
    if (next.amount !== null) setAmount(String(next.amount));
  };

  const canSkipNo = !savedId && settings?.allow_voucher_number_skip === true && can("receipts", "add");
  const blocked = !can("receipts", "add") || saving || Boolean(savedId) || gate.hold || documentsBusy || !!documentsError;
  const chequeNow = isChequeMethod(method);
  return (
    <MoneyDocFrame
      newTo="/receipts/new"
      title={savedNo ? `Receipt ${savedNo}` : "New receipt"}
      no={savedNo || manualRv ? "" : nextNo}
      subtitle={customerName || "Customer receipt"}
      totalLabel="Received"
      total={formatCurrency(received)}
      saved={Boolean(savedId)}
      locked={Boolean(savedId)}
      save={<Button type="button" disabled={blocked} data-sjmr-save="" onClick={() => void save()}>{saving ? "Saving…" : savedNo ? "Saved" : "Save receipt"}</Button>}
      actions={
        <>
          {!savedId && can("receipts", "view") ? <Button type="button" variant="secondary" disabled={blocked} onClick={() => void save(true)}>Save & Print</Button> : null}
          {savedId ? (
            <RowActions printKind="receipt" id={savedId} pdfNo={savedNo} pdfName={customerName} disabled={saving} explainUnsaved />
          ) : null}
          {savedId ? <WhatsAppSendButton docType="receipt" screen="receipt" docId={savedId} docNo={savedNo} partyName={customerName} /> : null}
          {savedId ? <WhatsAppSendMeButton docType="receipt" docId={savedId} docNo={savedNo} partyName={customerName} /> : null}
          {cohFeatureOn(settings?.coh_enabled,staff?.role) && savedNo ? (
            cohSent ? (
              <p className="text-sm font-medium text-success">Sent to COH Excel</p>
            ) : (
              <Button type="button" variant="secondary" disabled={cohBusy} onClick={async () => {
                if (cohBusy || cohSent) return;
                setCohBusy(true);
                setErr("");
                try {
                  await sendToCohExcel({
                    kind: "receipt", id: savedId, date, chequeDate: isChequeMethod(method) ? chequeDate : "", chequeNo: isChequeMethod(method) ? chequeNo : "", partyName: customerName, partyId: customerId,
                    voucherNo: savedNo, amount: Number(amount) || 0, discount: nonCash, cashAccount: cash, paymentMethod: method,
                  });
                  setCohSent(true);
                  setOk("Sent to COH Excel.");
                } catch (e) { setErr(e instanceof Error ? e.message : "COH send failed"); }
                finally { setCohBusy(false); }
              }}>{cohBusy ? "Sending…" : "Send to COH Excel"}</Button>
            )
          ) : null}
          <Button variant="secondary" type="button" onClick={() => nav({ href: locationKeepingChild("/receipts") })}>List</Button>
        </>
      }
      alerts={
        <>
          {err && <Alert tone="danger">{err}</Alert>}
          {ok && <Alert tone="success">{ok}</Alert>}
        </>
      }
      partyTitle="Customer"
      party={
        <PartyPick fixed={Boolean(savedId)} chosen={Boolean(customerId)} name={customerName} info={info}>
            <PartySearch
              emptyMode="owing"
              kind="customer"
              value={customerId}
              fallbackLabel={customerName}
              onResolved={(row) => {
                setInfo(partyInfo("customer_code" in row ? row.customer_code : "", partyContactHint(row)));
                if (!("balance" in row)) return;
                setCustomerName((name) => name || row.name);
                setBalance(row.balance);
              }}
              onPick={(id, row) => {
                if (id !== customerId) {
                  setInvoices([]); setDocumentsError(""); setDocumentsBusy(Boolean(id));
                setAlloc([]);
                  setInvoiceId("");
                setWht(NO_WHT);
                  setTyped(false);
                  setAmount("0");
                  linked.current = true;
                }
                setCustomerId(id);
                setCustomerName(row?.name || "");
                setInfo(row ? partyInfo("customer_code" in row ? row.customer_code : "", partyContactHint(row)) : "");
                setBalance(row && "balance" in row ? row.balance : 0);
              }}
            />
        </PartyPick>
      }
      facts={<MoneyFacts partyId={customerId} balance={balance} />}
      balance={customerId ? <p className="text-sm text-muted">Current balance: <span className="tabular-nums font-medium text-fg">{formatCurrency(balance)}</span></p> : null}
      fields={{
        date: <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>,
        manualNo: manualRv ? <Field label="Manual RV No"><Input value={manualNo} onChange={(e) => setManualNo(e.target.value)} placeholder="12345 or Cash" /></Field> : null,
        numberHint: manualRv || (!classic && !canSkipNo) ? null : <NextDocHint kind="receipt" label="Next receipt" docDate={date} allowSkip={canSkipNo} disabled={saving} />,
        amount: <Field label="Amount received"><Input type="number" value={amount} onChange={(e) => {
            setAmount(e.target.value);
            setTyped(isTypedAmount(e.target.value));
          }} /></Field>,
        discount: <Field label="Settlement discount">
            <Input type="number" value={discount} onChange={(e) => {
              setDiscount(e.target.value);
            settle(alloc, Number(e.target.value) || 0, wht);
          }} />
          </Field>,
        withheld: whtSetup.length ? <WithheldFields state={wht} rows={held} onChange={(state) => { setWht(state); settle(alloc, disc, state); }} /> : null,
        method: (
          <Field label="Method">
            <Select value={method} onChange={(e) => { const next = e.target.value; if (moneySelectMethod(next) !== moneySelectMethod(method)) setCash(""); setMethod(next); }}>
              <option value="CASH">Cash</option><option value="PDC">Cheque (PDC)</option><option value="BANK_TRANSFER">Bank transfer</option><option value="CARD">Card</option><option value="OTHER">Other</option>
            </Select>
          </Field>
        ),
        account: (method === "CASH" || method === "BANK_TRANSFER" || isChequeMethod(method)) ? (
          <Field label={`${method === "BANK_TRANSFER" ? "Bank account" : chequeNow ? "PDC account" : "Cash account"}${cashBal == null ? "" : ` · balance ${formatCurrency(cashBal)}`}`}>
            <MoneySelect method={moneySelectMethod(method)} value={cash} onChange={setCash} />
          </Field>
        ) : null,
        accountHint: chequeNow ? "Choose P.D.C Receivable. That account is posted. A cash or bank account is not posted until the cheque is cleared." : null,
        chequeNo: chequeNow ? <Field label="Cheque no"><Input value={chequeNo} onChange={(e) => setChequeNo(e.target.value)} /></Field> : null,
        chequeDate: chequeNow ? <Field label="Cheque date"><Input type="date" value={chequeDate} onChange={(e) => setChequeDate(e.target.value)} /></Field> : null,
      }}
      allocations={documentsBusy ? <p role="status">Loading outstanding documents…</p> : documentsError ?
        <Alert tone="danger">{documentsError} <Button type="button" onClick={() => retry(n => n + 1)}>Retry</Button></Alert> :
        customerId ? (
        <AllocList
          title="Open invoices"
          now="Receive now"
          documentType="invoices"
          docs={invoices.map((i) => ({ id: i.id, no: i.invoiceNo, date: i.date, dueDate: i.dueDate, balance: i.balance }))}
          lines={alloc}
          onChange={(next) => {
            if (typed && !wht.on) setAlloc(next);
            else settle(next, disc, wht);
          }}
          typed={typed}
          received={received}
          discount={nonCash}
        />
      ) : null}
      description={<DefaultDescriptionField state={descState} onTick={(on) => setDescState((s) => setDefaultTick(s, on, defaultPreview))} onType={(text) => setDescState((s) => typeDefaultDesc(s, text))} />}
      descriptionNote={descState.useDefault ? "the default text is used" : description || "blank: the default text is used"}
      notes={<Field label="Notes"><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>}
      rows={[
        ...(disc ? [{ label: "Settlement discount", value: formatCurrency(disc) }] : []),
        ...held.filter((r) => r.amount > 0).map((r) => ({ label: whtText(r), value: formatCurrency(r.amount) })),
        { label: "Against invoices", value: formatCurrency(allocated) },
        { label: "Advance (not on an invoice)", value: formatCurrency(open) },
      ]}
      after={customerId ? { label: "Balance after this receipt", value: formatCurrency(savedId ? savedAfter : balance - received - nonCash) } : null}
    />
  );
}
