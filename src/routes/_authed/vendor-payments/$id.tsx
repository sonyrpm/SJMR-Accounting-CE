import { BankMark } from "@/components/bank-mark";
import { cohFeatureOn } from "../../../../desktop/coh-access.mjs";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { deleteVendorPayment, getVendorPayment, saveVendorPayment, supplierPurchases, updatePaymentAllocations } from "@/lib/server/purchases";
import { LinkAllocations } from "@/components/link-allocations";
import { partyAdvanceWarning } from "@/lib/party-overpay";
import { confirmChoice } from "@/components/confirm-dialog";
import { supplierBillLabel } from "@/lib/supplier-bill";
import { nid } from "@/lib/ids";
import { useAuthoritativeQuery, storeCommittedDetail } from "@/lib/doc-refresh-client";
import { DOC_CHANGED_ELSEWHERE, draftKeepsLocalEdit, saveNotice } from "@/lib/doc-refresh";
import { useApp } from "@/lib/use-app";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { MoneyDocFrame, MoneyFacts, PartyPick, partyInfo, useAccountBalance } from "@/components/money-doc-frame";
import { MoneySelect } from "@/components/money-accounts";
import { RowActions } from "@/components/row-actions";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { formatCurrency } from "@/lib/utils";
import { sendToCohExcel, storedVoucherDescription } from "@/lib/coh-excel";
import { DefaultDescriptionField } from "@/components/default-description-field";
import { descriptionToSave, followDefault, previewDefaultDescription, setDefaultTick, startDefaultDesc, typeDefaultDesc } from "@/lib/voucher-default-text";
import { moneySelectMethod } from "@/lib/money-options";
import { isChequeMethod } from "@/lib/cheque-desc";
import { parseDocLayouts } from "@/lib/doc-layouts";
import { PrintChequeButton } from "@/components/cheque-print";
import { isManualNumbering } from "@/lib/voucher-no";
import { appendWhatsAppNote, queuePostedWhatsApp } from "@/lib/whatsapp-client";
import { DocMissingNotice } from "@/components/doc-ref-link";
import { allocationTotal, unallocatedRemainder } from "@/lib/allocations";
import { bypassNextNavigationGuard, useDraftGuard } from "@/lib/unsaved";
import { confirmTransactionSave } from "@/lib/confirm-transaction";
import { locationKeepingChild } from "@/lib/ui-prefs";
import { voucherFieldError } from "@/lib/voucher-checks";
import { WithheldFields } from "@/components/withheld-fields";
import { NO_WHT, heldKinds, heldPayload, heldRows, heldStateOf, plainDiscount, whtKinds, whtText, whtTotal, type WhtDoc, type WhtLine, type WhtState } from "@/lib/withholding";
import { activeRegime, generalTax } from "@/lib/tax/meta";
import { money } from "@/lib/money";

export const Route = createFileRoute("/_authed/vendor-payments/$id")({ component: Page });

/** Fix 957: the taxes of the saved voucher first, then the others of the tax setup. */
const whtOffered = (saved: WhtLine[]) => heldKinds(activeRegime() === "GEN" ? whtKinds(generalTax().withholding, "purchases") : [], saved);

function Page() {
  const { id } = Route.useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { settings, can, staff } = useApp();
  const q = useAuthoritativeQuery(id, ["vp", id], () => getVendorPayment({ data: { id } }));
  const manualPv = isManualNumbering(settings?.vendor_payment_numbering);
  const d = q.data;
  const [amount, setAmount] = useState("");
  const [discount, setDiscount] = useState("");
  const [wht, setWht] = useState<WhtState>(NO_WHT); // Fix 957: tax kept back
  const [date, setDate] = useState("");
  const [method, setMethod] = useState("CASH");
  const [cash, setCash] = useState("");
  const cashBal = useAccountBalance(cash);
  const [chequeNo, setChequeNo] = useState("");
  const [chequeDate, setChequeDate] = useState("");
  const [notes, setNotes] = useState("");
  // Fix 715: an existing voucher keeps its saved text; the box starts unticked and a blank saved description stays blank
  const [descState, setDescState] = useState(() => startDefaultDesc(false));
  const description = descState.text;
  const [manualNo, setManualNo] = useState("");
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [saving, setSaving] = useState(false);
  const [cohBusy, setCohBusy] = useState(false);
  const [cohSent, setCohSent] = useState(false);
  const savingRef = useRef(false);
  const acceptServer = useRef(false);
  const baseline = useRef("");
  const draftRef = useRef("");
  draftRef.current = JSON.stringify({ amount, discount, wht, date, method, cash, chequeNo, chequeDate, notes, description, manualNo });
  const [epoch, setEpoch] = useState(-1);
  const [linkError, setLinkError] = useState("");
  const [linkLoading, setLinkLoading] = useState(true);
  const [linkAttempt, retryLinks] = useState(0);
  const [linkDocs, setLinkDocs] = useState<Array<{ id: string; no: string; date: string; dueDate?: string; balance: number } & WhtDoc>>([]);
  const draftSnap = draftRef.current;
  const descriptionDesign = parseDocLayouts(settings?.invoice_doc_layouts).vouchers?.payment;
  const defaultPreview = d ? previewDefaultDescription({
    kind: "payment", design: descriptionDesign, party: d.supplierName, no: d.paymentNo, method, date, amount: Number(amount) || 0, currency: settings?.currency,
    partyBalanceAfter: d.supplierBalance,
    documents: (d.allocations || []).flatMap((line) => {
      const doc = linkDocs.find((row) => row.id === line.id);
      return doc ? [{ documentNo: doc.no, remainingBalance: doc.balance }] : [];
    }),
    chequeNo: isChequeMethod(method) ? chequeNo : "", chequeDate: isChequeMethod(method) ? chequeDate : "",
  }) : "";
  useEffect(() => { setDescState((s) => followDefault(s, defaultPreview)); }, [defaultPreview]);
  useDraftGuard(`payment-${id}`, draftSnap, epoch);
  useEffect(() => {
    if (!d?.supplierId) return;
    let cancel = false;
    setLinkDocs([]); setLinkLoading(true); setLinkError("");
    supplierPurchases({ data: { supplierId: d.supplierId, allocationIds: (d.allocations || []).map(line => line.id) } }).then((rows) => {
      if (!cancel) setLinkDocs(rows.map((row) => ({ id: row.id, no: supplierBillLabel(row.supplierInvNo), date: row.date, dueDate: row.dueDate, balance: row.balance, net: row.net, tax: row.tax, total: row.total })));
    }).catch(() => { if (!cancel) setLinkError("Could not load the documents for this voucher."); })
      .finally(() => { if (!cancel) setLinkLoading(false); });
    return () => { cancel = true; };
  }, [d?.supplierId, d?.allocations, linkAttempt]);
  useEffect(() => {
    if (!d) return;
    const next = JSON.stringify({
      amount: String(d.amount),
      discount: String(plainDiscount(d.discountAmount, d.whtAmount)),
      wht: heldStateOf(whtOffered(d.withheld), d.withheld),
      date: d.paymentDate,
      method: d.paymentMethod,
      cash: d.cashAccount || "",
      notes: d.notes,
      chequeNo: d.chequeNo || "",
      chequeDate: d.chequeDate || "",
      description: d.description || "",
      manualNo: d.paymentNo,
    });
    const keep = !acceptServer.current && draftKeepsLocalEdit({ baseline: baseline.current, current: draftRef.current, saving: false });
    acceptServer.current = false;
    if (keep) {
      setOk(DOC_CHANGED_ELSEWHERE);
      return;
    }
    setAmount(String(d.amount));
    setDiscount(String(plainDiscount(d.discountAmount, d.whtAmount)));
    setWht(heldStateOf(whtOffered(d.withheld), d.withheld));
    setDate(d.paymentDate);
    setMethod(d.paymentMethod);
    setCash(d.cashAccount || "");
    setNotes(d.notes);
    setChequeNo(d.chequeNo || "");
    setChequeDate(d.chequeDate || "");
    setDescState(startDefaultDesc(false, d.description || ""));
    setManualNo(d.paymentNo);
    setCohSent(Boolean(d.cohExportedAt));
    baseline.current = next;
    setEpoch((n) => n + 1);
  }, [d]);
  if (q.isError && !q.data) {
    return (
      <DocMissingNotice
        kind="VendorPayment"
        message={q.error instanceof Error ? q.error.message : ""}
        backTo="/vendor-payments"
        backLabel="Payments"
      />
    );
  }
  if (!q.editorReady || !d) return <div className="text-muted">Loading payment…</div>;
  const paid = Number(amount) || 0;
  const disc = Number(discount) || 0;
  const whtSetup = whtOffered(d.withheld);
  const held = heldRows(whtSetup, wht, new Map(linkDocs.map((row) => [row.id, row])), d.allocations || []);
  const nonCash = money(disc + whtTotal(held));
  const allocated = allocationTotal(d.allocations || []);
  const openAmt = unallocatedRemainder(allocated, paid, nonCash);
  const chequeNow = isChequeMethod(method);
  return (
    <MoneyDocFrame
      newTo="/vendor-payments/new"
      title={`Payment ${d.paymentNo}`}
      subtitle="Edit payment"
      totalLabel="Paid"
      total={formatCurrency(paid)}
      saved
      save={
          <Button type="button" data-sjmr-save="" disabled={!can("vendorPayments", "edit") || saving} onClick={async () => {
            if (savingRef.current) return;
            setErr("");
            const chqNo = isChequeMethod(method) ? chequeNo : "";
            const chqDate = isChequeMethod(method) ? chequeDate : "";
            // Fix 715: a blank description is filled with the default (design on: left blank, the print builds it, Fix 695)
            const editDescription = descriptionToSave(descState) || (descriptionDesign?.useDefaultDescription === true ? "" : defaultPreview);
            const fieldErr = voucherFieldError({
              party: "vendor",
              partyId: d.supplierId,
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
            let advanceAck = 0;
            const warning = partyAdvanceWarning({
              side: "supplier",
              partyName: d.supplierName,
              currentDue: d.supplierBalance || 0,
              cash: Number(amount) || 0,
              discount: nonCash,
              withheld: whtTotal(held),
              previousEffect: Number(d.amount || 0) + Number(d.discountAmount || 0),
              currency: settings?.currency || "AED",
            });
            if (warning) {
              const yes = await confirmChoice(warning.message, { title: "Supplier advance", confirmLabel: "Yes — Post", cancelLabel: "No — Return to Form" });
              if (!yes) return;
              advanceAck = warning.advance;
            } else {
              const confirmed = await confirmTransactionSave("payment");
              if (!confirmed) return;
            }
            savingRef.current = true;
            setSaving(true);
            try {
              await saveVendorPayment({
                data: {
                  id: d.id, paymentNo: manualPv ? manualNo : d.paymentNo, originalPaymentNo: d.paymentNo, supplierId: d.supplierId, purchaseId: d.purchaseId,
                  amount: Number(amount) || 0, discountAmount: nonCash, withheld: heldPayload(held), paymentDate: date,
                  paymentMethod: method, cashAccount: cash, notes, chequeNo: chqNo, chequeDate: chqDate,
                  description: editDescription ? storedVoucherDescription(editDescription, chqNo, chqDate) : "",
                  advanceAck,
                },
              });
              acceptServer.current = true;
              const refreshed = await storeCommittedDetail(qc, {
                company: settings?.company_name || "",
                kind: "vendor-payment",
                id: d.id,
                load: () => getVendorPayment({ data: { id: d.id } }),
              });
              setOk(saveNotice("Payment updated.", !refreshed));
              void queuePostedWhatsApp({
                docType: "payment",
                id: d.id,
                docNo: d.paymentNo,
                partyName: d.supplierName,
                event: "edited",
              }).then((extra) => {
                if (extra) setOk((prev) => appendWhatsAppNote(prev, extra));
              });
            } catch (e) {
              setErr(e instanceof Error ? e.message : "Failed");
            } finally {
              savingRef.current = false;
              setSaving(false);
            }
          }}>{saving ? "Saving…" : "Save"}</Button>
      }
      actions={
        <>
          <PrintChequeButton paymentId={d.id} method={method || d.paymentMethod} className="inline-flex min-h-9 items-center rounded-md border border-border bg-surface px-2.5 text-xs font-semibold text-fg hover:bg-sunken" />
          {cohFeatureOn(settings?.coh_enabled,staff?.role) && (cohSent ? (
            <p className="text-sm font-medium text-success self-center">Sent to COH Excel</p>
          ) : (
            <Button type="button" variant="secondary" disabled={cohBusy} onClick={async () => {
              if (cohBusy || cohSent) return;
              setCohBusy(true);
              setErr("");
              try {
                await sendToCohExcel({
                  kind: "payment", id: d.id, date, chequeDate: isChequeMethod(method) ? chequeDate : "", chequeNo: isChequeMethod(method) ? chequeNo : "", partyName: d.supplierName, partyId: d.supplierId,
                  voucherNo: d.paymentNo, amount: Number(amount) || 0, discount: nonCash, cashAccount: cash, paymentMethod: method,
                });
                setCohSent(true);
                await q.refetch();
                setOk("Sent to COH Excel.");
              } catch (e) { setErr(e instanceof Error ? e.message : "COH send failed"); }
              finally { setCohBusy(false); }
            }}>{cohBusy ? "Sending…" : "Send to COH Excel"}</Button>
          ))}
          <RowActions
            bindShortcuts
            printKind="payment"
            id={d.id}
            pdfNo={d.paymentNo}
            pdfName={d.supplierName}
            disabled={saving}
            explainUnsaved
            canEdit={false}
            canDelete={can("vendorPayments", "delete")}
            onDelete={async () => {
              const pin = await confirmHiSecDelete(`Delete ${d.paymentNo}?`);
              if (!pin) return;
              await deleteVendorPayment({ data: { id: d.id, hiSecPin: pin } });
              bypassNextNavigationGuard();
              nav({ href: locationKeepingChild("/vendor-payments") });
            }}
          />
        </>
      }
      alerts={
        <>
          {err && <Alert tone="danger">{err}</Alert>}
          {ok && <Alert tone="success">{ok}</Alert>}
          <BankMark kind="payment" id={d.id} />
          {isChequeMethod(method || d.paymentMethod) && d.chequePrintedAt ? (
            <Alert tone="success">Cheque leaf marked printed. PDC status is separate — clear or bounce still needs a Manual JV.</Alert>
          ) : null}
        </>
      }
      partyTitle="Vendor"
      party={<PartyPick fixed name={d.supplierName} info={partyInfo(d.supplierCode, d.supplierInvNo || "")} />}
      facts={<MoneyFacts partyId={d.supplierId} vendor balance={d.supplierBalance || 0} />}
      fields={{
        date: <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>,
        manualNo: manualPv ? <Field label="Manual PV No"><Input value={manualNo} onChange={(e) => setManualNo(e.target.value)} placeholder="12345 or Cash" /></Field> : null,
        amount: <Field label="Amount paid"><Input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>,
        discount: <Field label="Discount received"><Input type="number" value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>,
        withheld: whtSetup.length ? <WithheldFields vendor state={wht} rows={held} onChange={setWht} /> : null,
        method: (
          <Field label="Method">
            <Select value={method} onChange={(e) => setMethod(e.target.value)}>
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
      description={<DefaultDescriptionField state={descState} onTick={(on) => setDescState((s) => setDefaultTick(s, on, defaultPreview))} onType={(text) => setDescState((s) => typeDefaultDesc(s, text))} />}
      descriptionNote={descState.useDefault ? "the default text is used" : description || "blank: the default text is used"}
      notes={<Field label="Notes"><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>}
      links={linkLoading ? <p role="status">Loading documents…</p> : linkError ?
            <Alert tone="danger">{linkError} <Button type="button" onClick={() => retryLinks(n => n + 1)}>Retry</Button></Alert> :
          <LinkAllocations
            title="Link / Allocate to Purchase Bills"
            party={`${d.supplierCode} ${d.supplierName}`}
            docNo={d.paymentNo}
            date={d.paymentDate}
            amount={Number(d.amount) || 0}
            discount={Number(d.discountAmount) || 0}
            saved={d.allocations || []}
            docs={linkDocs}
            onSave={async (lines, reconcile) => {
              await updatePaymentAllocations({ data: { paymentId: d.id, allocations: lines, reconcile, operationId: nid() } });
              acceptServer.current = true;
              await q.refetch();
              setOk("Links saved. The payment amount and journal were not changed.");
            }}
          />}
      rows={[
        ...(disc ? [{ label: "Discount received", value: formatCurrency(disc) }] : []),
        ...held.filter((r) => r.amount > 0).map((r) => ({ label: whtText(r), value: formatCurrency(r.amount) })),
        { label: "Against bills", value: formatCurrency(allocated) },
        { label: "Advance (not on a bill)", value: formatCurrency(openAmt) },
      ]}
      after={{ label: "Balance after this payment", value: formatCurrency((d.supplierBalance || 0) + Number(d.amount || 0) + Number(d.discountAmount || 0) - paid - nonCash) }}
    />
  );
}
