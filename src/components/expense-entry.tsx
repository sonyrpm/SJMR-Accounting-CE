import { BillScanButton } from "@/components/bill-scan";
import { uniqueScanMatch } from "@/lib/bill-scan";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Maximize2, Minimize2, Plus, Trash2, X } from "lucide-react";
import { Alert, Button, Field, FormDialog, Input } from "@/components/ui";
import { CalculatorAmount } from "@/components/calculator-amount";
import { useIsPhone } from "@/components/phone-list";
import { AccountField, PhoneAccountPicker } from "@/components/petty-phone";
import { AmountPad, LineAmount, LineCard } from "@/components/phone-lines";
import { expenseCheck, lineState } from "@/lib/phone-lines";
import { PettyCash } from "@/components/petty-cash";
import { docWindowKey } from "@/lib/doc-ref";
import { SearchSelect } from "@/components/search-select";
import { useJobChoices } from "@/components/job-picker";
import { jobStatusLocks } from "@/lib/job-settings";
import { NextDocHint } from "@/components/next-doc-hint";
import { useApp } from "@/lib/use-app";
import { getExpenseEntry, saveExpenseDefault, saveExpense, saveExpenseGroup, deleteExpenseGroup, deleteExpense, eraseReversedVoucher } from "@/lib/server/expense-entry";
import { cohSendError } from "@/lib/coh-send-alerts";
import { applyExpenseGroup, expensePayments, expenseTotal, type ExpenseDraftLine, type ExpenseGroup, type ExpensePayment } from "@/lib/expense-entry";
import { nid } from "@/lib/ids";
import { money, moneyDecimals } from "@/lib/money";
import { formatCurrency } from "@/lib/utils";
import { askDiscard, useDraftGuard } from "@/lib/unsaved";
import { closeCurrentSurface, openAppPath } from "@/lib/doc-window";
import { isChildWindow } from "@/lib/ui-prefs";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { rowDeleteAllowed } from "@/lib/delete-visibility";
import { sendToCohExcel } from "@/lib/coh-excel";
import { cohFeatureOn } from "../../desktop/coh-access.mjs";

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const blank = (): ExpenseDraftLine => ({ id: nid(), code: "", amount: 0, narration: "", included: true, groupId: "" });
const message = (e: unknown) => e instanceof Error ? e.message : "Could not complete this action. Please try again.";

const EXPENSE_WINDOW_WIDTH = "sjmr.expense-entry.window-width";

export function ExpenseEntry() {
  const { can, settings, staff } = useApp();
  const canPetty = can("pettyCash", "view"), [tab, setTab] = useState<"expenses" | "petty">("expenses");
  /** Fix 812: the phone dashboard's Petty cash button opens /expense-entry?tab=petty. */
  useEffect(() => { if (new URLSearchParams(window.location.search).get("tab") === "petty") setTab("petty"); }, []);
  const qc = useQueryClient(), jobs = useJobChoices();
  const data = useQuery({ queryKey: ["expense-entry"], queryFn: () => getExpenseEntry(), retry: false });
  const expenses = data.data?.expenses || [], cash = data.data?.cash || [], groups = data.data?.groups || [];
  // Fix 811: the user's recent expense accounts show first in an empty account box; typing still searches every account.
  const accountItems = expenses.map(a => ({ ...a, id: a.code }));
  const recentItems = (data.data?.recent || []).map(code => accountItems.find(a => a.id === code)).filter((a): a is typeof accountItems[number] => Boolean(a));
  const recentProps = recentItems.length ? { emptyItems: recentItems, emptyNote: "Recent accounts · type to search all" } : {};
  const savedList = data.data?.saved || [], reversedList = data.data?.reversed || [];
  type SavedExpense = (typeof savedList)[number];
  // Fix 817: a saved expense opened again in the form (its save reference), and the row whose COH send or delete is running.
  const [editingSaved, setEditingSaved] = useState<{ requestId: string; jvNo: string } | null>(null);
  // Fix 820: an expense sent to COH Excel is deleted by an administrator after correcting the COH Excel row (reason + tick + Hi-Sec PIN).
  const cohAdmin = ["ADMIN", "SUPERADMIN"].includes(String(staff?.role));
  const [cohFix, setCohFix] = useState<{ label: string; run: (reason: string) => Promise<void> } | null>(null), [cohReason, setCohReason] = useState(""), [cohDone, setCohDone] = useState(false);
  const askCohFix = (label: string, run: (reason: string) => Promise<void>) => { setCohReason(""); setCohDone(false); setCohFix({ label, run }); };
  const [rowBusy, setRowBusy] = useState(""), [rowNote, setRowNote] = useState<{ id: string; ok: boolean; text: string } | null>(null);
  const [savedSearch, setSavedSearch] = useState("");
  const [billNote, setBillNote] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [date, setDate] = useState(today), [refNo, setRefNo] = useState(""), [note, setNote] = useState("");
  const [lines, setLines] = useState<ExpenseDraftLine[]>([]), [payments, setPayments] = useState<ExpensePayment[]>([]);
  const [requestId, setRequestId] = useState(nid), [epoch, setEpoch] = useState(0);
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false), saving = useRef(false);
  const [maximized, setMaximized] = useState(false), [details, setDetails] = useState("");
  const panelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    let savedWidth = "";
    try {
      const value = localStorage.getItem(EXPENSE_WINDOW_WIDTH);
      if (value && /^\d+(?:\.\d+)?px$/.test(value) && parseFloat(value) > 0) {
        savedWidth = value;
        panel.style.width = value;
      }
    } catch {
      // A blocked storage setting still allows resizing in this window.
    }

    // Chromium's resize handle sets an inline width. Viewport changes and maximize
    // affect the computed size only, so they must not overwrite the saved width.
    const observer = new MutationObserver(() => {
      const width = panel.style.width;
      if (!width || width === savedWidth || !width.endsWith("px") || parseFloat(width) <= 0) return;
      savedWidth = width;
      try {
        localStorage.setItem(EXPENSE_WINDOW_WIDTH, width);
      } catch {
        // Keep the current width if storage is unavailable.
      }
    });
    observer.observe(panel, { attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, []);
  const [review, setReview] = useState(false), [saved, setSaved] = useState<{ id: string; jvNo: string; payments: ExpensePayment[] } | null>(null);
  const [sentPayments, setSentPayments] = useState<string[]>([]);
  const [sendingAccount, setSendingAccount] = useState("");
  const [manage, setManage] = useState(false), [editing, setEditing] = useState<ExpenseGroup | null>(null), [groupErr, setGroupErr] = useState("");
  const [groupBusy, setGroupBusy] = useState(false);
  const [defaultBusy, setDefaultBusy] = useState(false);
  /** Fix 821: on the phone the lines are cards; the account opens the full-screen picker and the amount opens the amount pad. */
  const phone = useIsPhone(), [picking, setPicking] = useState(""), [padFor, setPadFor] = useState("");
  const padLine = lines.find(l => l.id === padFor), padNext = padLine ? lines[lines.indexOf(padLine) + 1]?.id || "" : "";
  const amountText = (n: number) => (Number.isFinite(n) ? n : 0).toLocaleString("en-US", { minimumFractionDigits: moneyDecimals(), maximumFractionDigits: moneyDecimals() });
  const included = lines.filter(l => l.included), total = expenseTotal(lines);
  const paymentDraft = payments.length ? payments : [{ code: data.data?.defaultCashAccount || cash[0]?.code || "", amount: 0 }];
  const paid = expensePayments(paymentDraft, total), paidTotal = expenseTotal(paid), difference = money(total - paidTotal);
  useDraftGuard("expense-entry", JSON.stringify({ date, refNo, note, lines, payments }), saved ? -1 : epoch);
  useDraftGuard("expense-group", JSON.stringify(editing), editing ? 0 : -1);
  const currency = settings?.currency || "AED", fmt = (n: number) => formatCurrency(n, currency);
  const ledgerName = (code: string) => [...expenses, ...cash].find(a => a.code === code)?.name || code;
  const patch = (id: string, values: Partial<ExpenseDraftLine>) => setLines(ls => ls.map(l => l.id === id ? { ...l, ...values } : l));
  const valid = included.length > 0 && included.length <= 100 && included.every(l => expenses.some(a => a.code === l.code) && Number.isFinite(l.amount) && money(l.amount) > 0)
    && paid.length > 0 && paid.every(p => cash.some(a => a.code === p.code) && Number.isFinite(p.amount) && p.amount > 0)
    && new Set(paid.map(p => p.code)).size === paid.length && !included.some(l => paid.some(p => p.code === l.code)) && difference === 0 && /^\d{4}-\d{2}-\d{2}$/.test(date);
  /** Fix 821: on the phone the footer says why Review & save is off. */
  const expenseState = expenseCheck(lines, code => expenses.some(a => a.code === code), true);
  const expenseReason = expenseState.kind === "none" ? "Tick at least one expense" : expenseState.kind === "account" ? `Expense ${expenseState.line} needs an account` : expenseState.kind === "amount" ? `Expense ${expenseState.line} needs an amount` : "Check the date and the Paid from accounts";
  async function rememberDefault(code: string) {
    if (defaultBusy) return;
    setDefaultBusy(true); setErr("");
    if (!payments.length) setPayments(paid.map(p => ({ ...p })));
    try { await saveExpenseDefault({ data: { code } }); await data.refetch(); }
    catch (e) { setErr(message(e)); }
    finally { setDefaultBusy(false); }
  }
  async function navigate(path: string) { try { setErr(await openAppPath(path, docWindowKey("Expense", path), "SJMR Accounting")); } catch (e) { setErr(message(e)); } }
  /** Fix 801: Close closes the form. In its own window it asks about unsaved lines first; in the main window closeCurrentSurface asks and goes back to where the person came from (it used to open the Journals form). */
  async function close() {
    if (busy) return;
    const child = isChildWindow();
    if (child && !(await askDiscard("close"))) return;
    await closeCurrentSurface(child);
  }
  async function reset() {
    if (!await askDiscard("close")) return;
    setDate(today()); setRefNo(""); setNote(""); setLines([]); setPayments([]); setRequestId(nid()); setSaved(null); setSentPayments([]); setErr(""); setEditingSaved(null); setEpoch(e => e + 1);
  }
  /** Fix 817: Edit puts a saved expense back in the form; Save changes it through General Journal edit. */
  async function editSaved(v: SavedExpense) {
    if (busy || rowBusy || !await askDiscard("close")) return;
    setDate(v.draft.date || v.date); setRefNo(v.draft.refNo); setNote(v.draft.narration);
    setLines(v.draft.items.map(l => ({ ...l, narration: l.narration || "", id: nid(), included: true, groupId: "" })));
    setPayments(v.payments.map(p => ({ code: p.code, amount: p.amount })));
    setRequestId(v.requestId); setSaved(null); setSentPayments([]); setErr(""); setRowNote(null); setEditingSaved({ requestId: v.requestId, jvNo: v.jvNo }); setEpoch(e => e + 1);
    panelRef.current?.scrollTo?.({ top: 0 });
  }
  /** Fix 817: Delete asks the Hi-Sec PIN and deletes the expense fully (no reversal). The audit log keeps its lines. */
  async function deleteSaved(v: SavedExpense, correction?: string) {
    if (busy || rowBusy) return;
    try {
      const pin = await confirmHiSecDelete(`Delete expense ${v.jvNo} (${fmt(v.total)}) fully? It is removed from the books with no reversal. The audit log keeps a copy and the voucher number is not used again.`);
      if (pin === null) return;
      setRowBusy(v.requestId); setRowNote(null); setCohFix(null);
      await deleteExpense({ data: { id: v.requestId, hiSecPin: pin, ...(correction ? { excelCorrected: true, reason: correction } : {}) } });
      if (editingSaved?.requestId === v.requestId) { setLines([]); setPayments([]); setRequestId(nid()); setEditingSaved(null); setEpoch(e => e + 1); }
      await qc.invalidateQueries({ queryKey: ["journals"] }); await data.refetch();
      setRowNote({ id: "", ok: true, text: `Expense ${v.jvNo} was deleted.` });
    } catch (e) { setRowNote({ id: v.requestId, ok: false, text: message(e) }); }
    finally { setRowBusy(""); }
  }
  /** Fix 817: deletes fully a voucher reversed earlier (for example deleted in General Journal) together with its reversal. */
  async function eraseReversed(v: (typeof reversedList)[number], correction?: string) {
    if (busy || rowBusy) return;
    try {
      const pin = await confirmHiSecDelete(`Delete ${v.jvNo} and its reversal ${v.reversalJvNo} fully? Both are removed from the books. The audit log keeps a copy.`);
      if (pin === null) return;
      setRowBusy(v.id); setRowNote(null); setCohFix(null);
      await eraseReversedVoucher({ data: { id: v.id, hiSecPin: pin, ...(correction ? { excelCorrected: true, reason: correction } : {}) } });
      await qc.invalidateQueries({ queryKey: ["journals"] }); await data.refetch();
      setRowNote({ id: "", ok: true, text: `${v.jvNo} and ${v.reversalJvNo} were deleted.` });
    } catch (e) { setRowNote({ id: v.id, ok: false, text: message(e) }); }
    finally { setRowBusy(""); }
  }
  /** Fix 817: Send one paid-from account of a saved expense to COH Excel (the same send as after saving). */
  async function sendSaved(v: SavedExpense, payment: SavedExpense["payments"][number]) {
    if (busy || rowBusy || payment.sentAt) return;
    setRowBusy(v.requestId + ":" + payment.code); setRowNote(null);
    try {
      await sendToCohExcel({
        kind: "expense", id: v.requestId, voucherNo: v.jvNo, date: v.date, reference: v.draft.refNo,
        amount: payment.amount, cashAccount: payment.code, discount: 0, partyName: "Expense entry",
        partyId: "", paymentMethod: "", chequeNo: "", chequeDate: "",
      });
      await data.refetch();
      setRowNote({ id: v.requestId, ok: true, text: "Sent to COH Excel." });
    } catch (e) { setRowNote({ id: v.requestId, ok: false, text: cohSendError(message(e)).replace("tap Retry failed", "press Send to COH again") }); }
    finally { setRowBusy(""); }
  }
  async function post() {
    if (saving.current || !valid || saved) return;
    saving.current = true; setBusy(true); setErr("");
    try {
      const result = await saveExpense({ data: { requestId, date, refNo, narration: note, items: included.map(({ code, amount, narration, jobId, payee, receiptNo }) => ({ code, amount, narration, jobId, payee, receiptNo })), payments: paid, ...(editingSaved ? { edit: true } : {}) } });
      if (!result.id || !result.jvNo) throw new Error("The server did not return a voucher number. Check General Journal before retrying.");
      setSaved({ id: result.id, jvNo: result.jvNo, payments: paid }); setReview(false); setEditingSaved(null);
      await qc.invalidateQueries({ queryKey: ["journals"] });
      void data.refetch();
    } catch (e) { setErr(message(e)); setReview(false); }
    finally { saving.current = false; setBusy(false); }
  }
  async function sendExpense(payment: ExpensePayment) {
    if (!saved || saving.current || sentPayments.includes(payment.code)) return;
    saving.current = true; setBusy(true); setSendingAccount(payment.code); setErr("");
    try {
      await sendToCohExcel({
        kind: "expense", id: requestId, voucherNo: saved.jvNo, date, reference: refNo,
        amount: payment.amount, cashAccount: payment.code, discount: 0, partyName: "Expense entry",
        partyId: "", paymentMethod: "", chequeNo: "", chequeDate: "",
      });
      setSentPayments(accounts => [...accounts, payment.code]);
    } catch (e) { setErr(message(e)); }
    finally { saving.current = false; setSendingAccount(""); setBusy(false); }
  }
  function editGroup(g?: ExpenseGroup) { setGroupErr(""); setEditing(g ? { ...g, items: g.items.map(l => ({ ...l })) } : { id: "", name: "", rememberAmounts: false, items: [{ code: "", amount: 0, narration: "" }] }); }
  async function closeGroup() { if (!groupBusy && await askDiscard("close")) setEditing(null); }
  async function storeGroup() {
    if (!editing || groupBusy) return;
    setGroupBusy(true); setGroupErr("");
    try { await saveExpenseGroup({ data: { ...editing, id: editing.id || undefined } }); await data.refetch(); setEditing(null); }
    catch (e) { setGroupErr(message(e)); }
    finally { setGroupBusy(false); }
  }
  async function removeGroup(g: ExpenseGroup) {
    if (groupBusy) return;
    try {
      const pin = await confirmHiSecDelete(`Delete expense group “${g.name}”? Posted expenses will stay.`); if (pin === null) return;
      setGroupBusy(true); setGroupErr(""); await deleteExpenseGroup({ data: { id: g.id, hiSecPin: pin } }); await data.refetch();
    } catch (e) { setGroupErr(message(e)); } finally { setGroupBusy(false); }
  }
  /** Fix 811: a line with a tax invoice opens a new Purchase Bill (existing tax workflow, paid in cash from the first Paid from account). The line is unchecked so it is not counted twice. */
  async function makeBill(line: ExpenseDraftLine) {
    setBillNote(null);
    const amount = money(line.amount), cashCode = paid[0]?.code || "";
    if (!Number.isFinite(amount) || amount <= 0) return;
    const query = new URLSearchParams({ expenseGross: String(amount), date, cash: cashCode, desc: (line.narration || ledgerName(line.code) || "Expense").slice(0, 500) });
    if (line.receiptNo) query.set("bill", line.receiptNo.slice(0, 100));
    try {
      const problem = await openAppPath(`/purchases/new?${query.toString()}`, docWindowKey("Purchase", `expense-${line.id}`), "Purchase Bills", { separate: true });
      if (problem) throw new Error(problem);
      patch(line.id, { included: false });
      setBillNote({ tone: "success", text: "Purchase bill opened. This line is unchecked so it is not counted twice. Delete it after you save the bill." });
    } catch (e) { setBillNote({ tone: "danger", text: message(e) }); }
  }
  const detail = lines.find(l => l.id === details);
  return <div ref={panelRef} className={`sjmr-expense-window ${maximized ? "is-maximized" : ""}`}>
    <header className="sjmr-expense-title"><div><h1>Expense Entry</h1><p>Record everyday expenses in one voucher</p></div><div className="flex gap-1"><Button variant="ghost" aria-label={maximized ? "Restore expense window" : "Maximize expense window"} onClick={() => setMaximized(v => !v)}>{maximized ? <Minimize2 size={18} /> : <Maximize2 size={18} />}</Button><Button variant="ghost" aria-label="Close expense entry" disabled={busy} onClick={() => void close()}><X size={18} /></Button></div></header>
    {canPetty && <div className="flex border-b border-border px-5" role="tablist" aria-label="Expense Entry sections">
      <button type="button" role="tab" aria-selected={tab === "expenses"} className={`px-4 py-3 text-sm ${tab === "expenses" ? "border-b-2 border-primary font-semibold text-primary" : "text-muted"}`} onClick={() => setTab("expenses")}>Expenses</button>
      <button type="button" role="tab" aria-selected={tab === "petty"} className={`px-4 py-3 text-sm ${tab === "petty" ? "border-b-2 border-primary font-semibold text-primary" : "text-muted"}`} onClick={() => setTab("petty")}>Petty cash</button>
    </div>}
    {tab === "petty" && canPetty ? <div className="sjmr-expense-body"><PettyCash onOpenGroups={() => setTab("expenses")} /></div> : <>
    <div className="sjmr-expense-body">
      {err && <Alert tone="danger">{err}</Alert>}{data.error && <Alert tone="danger">{message(data.error)} <Button variant="secondary" onClick={() => void data.refetch()}>Retry</Button></Alert>}
      {saved ? <div className="space-y-4">
        <Alert tone="success">Expense saved · {saved.jvNo}</Alert>
        {can("journals", "add") && cohFeatureOn(settings?.coh_enabled, staff?.role) &&
          <div className="space-y-2">
            {saved.payments.map(payment => <div key={payment.code} className="flex flex-wrap items-center gap-2">
              <span>{ledgerName(payment.code)} · {fmt(payment.amount)}</span>
              {sentPayments.includes(payment.code) ? <span className="text-sm text-success" role="status">Sent to COH Excel</span> :
                <Button variant="secondary" disabled={busy} onClick={() => void sendExpense(payment)}>
                  {sendingAccount === payment.code ? "Sending…" : "Send to COH Excel"}
                </Button>}
            </div>)}
          </div>}
        <p>You can print, edit or delete this voucher from General Journal using your existing permissions.</p>
        <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={() => void reset()}>New expense</Button><Button variant="secondary" disabled={busy} onClick={() => void navigate(`/journals?open=${encodeURIComponent(saved.id)}`)}>Open saved voucher</Button></div>
      </div> : <fieldset disabled={busy || data.isPending || !!data.error || !can("journals", "add")} className="min-w-0 space-y-5">
        {editingSaved && <Alert tone="warn">Editing {editingSaved.jvNo}. Save changes the same voucher. <Button variant="ghost" onClick={() => void reset()}>Cancel edit</Button></Alert>}
        <div className="sjmr-expense-meta"><Field label="Date"><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></Field><Field label="Reference · optional"><Input value={refNo} maxLength={150} placeholder="Receipt / payment reference" onChange={e => setRefNo(e.target.value)} /></Field><div><span className="text-xs text-muted">Voucher number</span><NextDocHint kind="journal" /></div></div>
        <section><div className="sjmr-expense-heading"><div><h2>Expense groups</h2><p>Choose a group to add its items. Your entered amounts stay.</p></div><Button variant="ghost" onClick={() => { setGroupErr(""); setManage(true); }}>Manage groups</Button></div><div className="sjmr-expense-groups">{groups.map(g => <Button key={g.id} variant="secondary" disabled={lines.some(l => l.groupId === g.id)} onClick={() => setLines(ls => applyExpenseGroup(ls, g, nid))}><span>{g.name}</span><span className="text-xs text-muted">{g.items.length} items{lines.some(l => l.groupId === g.id) ? " · added" : ""}</span></Button>)}{!groups.length && <p className="text-sm text-muted">Save your regular expense items as a group to reuse them here.</p>}</div></section>
        <BillScanButton target="expense" disabled={busy || !can("journals", "add") || lines.length >= 100} onApply={draft => {
          const match = draft.lines.length === 1 ? uniqueScanMatch(expenses, draft.lines[0].description) : undefined;
          const amount = Number(draft.total);
          if (!Number.isFinite(amount) || amount <= 0) throw new Error("Review the receipt total before filling the entry.");
          if (!lines.length && draft.date) setDate(draft.date);
          setLines(ls => [...ls, { ...blank(), code: match?.code || "", amount: money(amount), narration: draft.lines.map(l => l.description).join("; ").slice(0, 500) || "Scanned expense receipt", payee: draft.vendor.slice(0, 150), receiptNo: draft.reference.slice(0, 100) }]);
          if (!refNo && draft.reference) setRefNo(draft.reference.slice(0, 150));
        }} />
        <section><div className="sjmr-expense-heading"><h2>Expenses</h2><div className="flex flex-wrap items-center gap-2"><span className="text-sm text-muted">{included.length} included</span><Button variant="ghost" disabled={!lines.length || lines.every(l => l.included)} onClick={() => setLines(ls => ls.map(l => ({ ...l, included: true })))}>Check all</Button><Button variant="ghost" disabled={!included.length} onClick={() => setLines(ls => ls.map(l => ({ ...l, included: false })))}>Check none</Button></div></div>{phone ? <div className="space-y-2" data-expense-cards="">{lines.map((l, i) => { const st = lineState(l); return <LineCard key={l.id} data-expense-line="" muted={!l.included}
          lead={<input type="checkbox" aria-label={`Include expense ${i + 1}`} checked={l.included} onChange={e => patch(l.id, { included: e.target.checked })} className="m-0.5 h-6 w-6 shrink-0" />}
          account={<AccountField value={l.code} accounts={expenses} placeholder="Choose expense or account" onOpen={() => setPicking(l.id)} />}
          remove={<Button variant="ghost" className="w-11 px-0" aria-label={`Remove expense ${i + 1}`} onClick={() => setLines(ls => ls.filter(row => row.id !== l.id))}><Trash2 size={18} /></Button>}
          description={<input aria-label={`Description ${i + 1}`} value={l.narration} maxLength={500} placeholder="Description · optional" onChange={e => patch(l.id, { narration: e.target.value })} className="h-12 w-full border-0 border-b border-border bg-transparent px-0.5 text-sm text-muted" />}
          amount={<LineAmount label={`Expense amount ${i + 1}`} amount={l.amount} state={st} num={amountText} onOpen={() => setPadFor(l.id)} />}
          note={l.included && st === "noAccount" ? <span className="text-danger">Choose an account for this expense</span> : undefined}
          extra={<div className="flex items-center justify-between gap-2 pl-9 text-[13px]"><Button variant="ghost" className="min-h-9 px-0 text-primary" aria-label={`Receipt details ${i + 1}`} onClick={() => setDetails(l.id)}>Receipt details{l.jobId || l.payee || l.receiptNo ? " •" : ""}</Button><span className="truncate text-muted">{l.payee ? `Paid to: ${l.payee}` : ""}</span></div>} />; })}
          {!lines.length && <div className="sjmr-expense-empty">Choose a group above, or add your first expense.</div>}</div>
        : <div className="sjmr-expense-table-scroll"><table className="sjmr-expense-table"><thead><tr><th aria-label="Include" /><th>Expense / account</th><th>Description · optional</th><th className="text-right">Amount ({currency})</th><th>Details</th><th /></tr></thead><tbody>{lines.map((l, i) => <tr key={l.id} data-expense-line className={!l.included ? "opacity-50" : ""}><td><input type="checkbox" aria-label={`Include expense ${i + 1}`} checked={l.included} onChange={e => patch(l.id, { included: e.target.checked })} /></td><td><SearchSelect items={accountItems} {...recentProps} value={l.code} getLabel={a => `${a.code} · ${a.name}`} getCode={a => a.code} placeholder="Choose expense or account" onChange={code => patch(l.id, { code })} /></td><td><Input aria-label={`Description ${i + 1}`} value={l.narration} maxLength={500} placeholder="Optional" onChange={e => patch(l.id, { narration: e.target.value })} /></td><td><CalculatorAmount label={`Expense amount ${i + 1}`} value={l.amount} onChange={amount => patch(l.id, { amount })} /></td><td><Button variant="ghost" aria-label={`Receipt details ${i + 1}`} onClick={() => setDetails(l.id)}>Receipt{l.jobId || l.payee || l.receiptNo ? " •" : ""}</Button></td><td><Button variant="ghost" aria-label={`Remove expense ${i + 1}`} onClick={() => setLines(ls => ls.filter(row => row.id !== l.id))}><Trash2 size={16} /></Button></td></tr>)}</tbody></table>{!lines.length && <div className="sjmr-expense-empty">Choose a group above, or add your first expense.</div>}</div>}<div className="flex flex-wrap gap-2 mt-3"><Button variant="secondary" disabled={lines.length >= 100} onClick={() => setLines(ls => [...ls, blank()])}><Plus size={16} />Add expense</Button><Button variant="ghost" disabled={!included.length || included.some(l => !Number.isFinite(l.amount))} onClick={() => { setGroupErr(""); setEditing({ id: "", name: "", rememberAmounts: false, items: included.map(({ code, amount, narration }) => ({ code, amount, narration })) }); }}>Save lines as group</Button></div></section>
        <section><div className="sjmr-expense-heading"><div><h2>Paid from</h2><p>The last account automatically covers the remaining amount.</p></div></div><div className="sjmr-expense-payments">{paid.map((p, i) => <div className="sjmr-expense-payment" key={i}><div><Field label={`Payment account ${i + 1}`}><SearchSelect items={cash.map(a => ({ ...a, id: a.code }))} value={p.code} getLabel={a => `${a.code} · ${a.name}`} getCode={a => a.code} placeholder="Choose cash / bank" onChange={code => setPayments(paid.map((row, j) => j === i ? { ...row, code } : row))} /></Field><label className="mt-2 flex items-center gap-2 text-xs text-muted"><input type="checkbox" aria-label={`Use payment account ${i + 1} as default`} disabled={defaultBusy || !p.code} checked={Boolean(p.code) && data.data?.defaultCashAccount === p.code} onChange={e => void rememberDefault(e.target.checked ? p.code : "")} />Use as default{defaultBusy ? " · saving…" : ""}</label></div><Field label={i === paid.length - 1 ? "Remaining · automatic" : `Amount (${currency})`}>{i === paid.length - 1 ? <Input aria-label={`Payment amount ${i + 1}`} className="text-right" type="number" step="any" min="0" readOnly value={p.amount} /> : <CalculatorAmount label={`Payment amount ${i + 1}`} value={p.amount} onChange={amount => setPayments(paid.map((row, j) => j === i ? { ...row, amount } : row))} />}</Field>{paid.length > 1 && <Button variant="ghost" aria-label={`Remove payment ${i + 1}`} onClick={() => setPayments(paid.filter((_, j) => j !== i))}><Trash2 size={16} /></Button>}</div>)}</div><Button variant="ghost" className="mt-2" disabled={paid.length >= cash.length} onClick={() => setPayments([...paid, { code: cash.find(a => !paid.some(p => p.code === a.code))?.code || "", amount: 0 }])}><Plus size={16} />Split payment</Button></section>
        <details><summary className="cursor-pointer text-sm text-muted">Add a note · optional</summary><Input aria-label="Voucher note" className="mt-2" value={note} maxLength={500} placeholder="Note for this voucher" onChange={e => setNote(e.target.value)} /></details>
        <p className="text-xs text-muted">For a tax invoice or recoverable tax, use <button type="button" className="underline" onClick={() => void navigate("/purchases")}>Purchase Bills</button> with the existing tax workflow.</p>
      </fieldset>}
      {!can("journals", "add") && !saved && <p className="text-sm text-muted">Your role can view this screen. Ask your administrator for General Journal add permission to enter expenses.</p>}
      {savedList.length > 0 && <details className="mt-5 rounded-lg border border-border p-3" data-expense-saved=""><summary className="cursor-pointer text-sm font-semibold">Saved expenses · latest {savedList.length}</summary>
        <Input type="search" aria-label="Search saved expenses" className="my-2" placeholder="Search voucher, date or note" value={savedSearch} onChange={e => setSavedSearch(e.target.value)} />
        <div className="space-y-1 text-sm">{savedList.filter(v => !savedSearch.trim() || `${v.jvNo} ${v.date} ${v.narration} ${v.total}`.toLowerCase().includes(savedSearch.trim().toLowerCase())).map(v => <div key={v.id} className="flex flex-wrap items-center gap-2 border-t border-border py-1">
          <span className="whitespace-nowrap">{v.date}</span><b>{v.jvNo}</b><span className="min-w-0 flex-1 truncate text-muted">{v.narration}</span><span className="whitespace-nowrap tabular-nums">{fmt(v.total)}</span>
          <Button variant="ghost" aria-label={`Open ${v.jvNo}`} onClick={() => void navigate(`/journals?open=${encodeURIComponent(v.id)}`)}>Open</Button>
          {can("journals", "edit") && <Button variant="ghost" aria-label={`Edit ${v.jvNo}`} disabled={busy || !!rowBusy || v.payments.some(p => p.sentAt)} title={v.payments.some(p => p.sentAt) ? "Sent to COH Excel: correct the COH Excel first" : "Edit this expense"} onClick={() => void editSaved(v)}>Edit</Button>}
          {rowDeleteAllowed(can, settings, "journals", true, staff?.role) && <Button variant="ghost" aria-label={`Delete ${v.jvNo}`} disabled={busy || !!rowBusy || (v.payments.some(p => p.sentAt) && !cohAdmin)} title={v.payments.some(p => p.sentAt) ? (cohAdmin ? "Sent to COH Excel: delete after correcting the COH Excel row" : "Sent to COH Excel: an administrator can delete it after correcting the COH Excel row") : "Delete this expense"} onClick={() => v.payments.some(p => p.sentAt) ? askCohFix(`${v.date} · ${v.jvNo} · ${fmt(v.total)}`, reason => deleteSaved(v, reason)) : void deleteSaved(v)}>{rowBusy === v.requestId ? "Deleting…" : <Trash2 size={15} />}</Button>}
          {cohFeatureOn(settings?.coh_enabled, staff?.role) && <div className="flex basis-full flex-wrap items-center gap-2 pl-1 text-xs" data-expense-coh="">{v.payments.map(p => p.sentAt
            ? <span key={p.code} className="text-success" title={`Sent ${p.sentAt}`}>COH ✓ {p.name} · {fmt(p.amount)}</span>
            : <span key={p.code} className="flex items-center gap-1"><span className="text-warn">Not sent · {p.name} · {fmt(p.amount)}</span>{can("journals", "add") && <Button variant="secondary" aria-label={`Send ${v.jvNo} ${p.name} to COH Excel`} disabled={busy || !!rowBusy} onClick={() => void sendSaved(v, p)}>{rowBusy === v.requestId + ":" + p.code ? "Sending…" : "Send to COH"}</Button>}</span>)}</div>}
          {rowNote?.id === v.requestId && <p role="status" className={`basis-full rounded-md px-2 py-1 text-xs ${rowNote.ok ? "bg-success-bg text-success" : "bg-danger-bg text-danger"}`}>{rowNote.text}</p>}</div>)}</div>
        {rowNote && !rowNote.id && <p role="status" className="mt-2 text-xs text-success">{rowNote.text}</p>}
      </details>}
      {reversedList.length > 0 && rowDeleteAllowed(can, settings, "journals", true, staff?.role) && <details className="mt-3 rounded-lg border border-border p-3" data-expense-reversed=""><summary className="cursor-pointer text-sm font-semibold">Reversed earlier · {reversedList.length}</summary>
        <p className="my-2 text-xs text-muted">Expense Entry and Petty cash vouchers that were reversed before. Delete fully removes the voucher and its reversal from the books.</p>
        <div className="space-y-1 text-sm">{reversedList.map(v => <div key={v.id} className="flex flex-wrap items-center gap-2 border-t border-border py-1">
          <span className="whitespace-nowrap">{v.date}</span><b>{v.jvNo}</b><span className="text-xs text-muted">+ {v.reversalJvNo} · {v.source}</span><span className="min-w-0 flex-1 truncate text-muted">{v.narration}</span><span className="whitespace-nowrap tabular-nums">{fmt(v.total)}</span>
          <Button variant="ghost" aria-label={`Delete ${v.jvNo} fully`} disabled={busy || !!rowBusy || (v.cohSent && !cohAdmin)} title={v.cohSent ? "Sent to COH Excel: an administrator deletes it after correcting the COH Excel row" : "Delete fully"} onClick={() => v.cohSent ? askCohFix(`${v.date} · ${v.jvNo} + ${v.reversalJvNo} · ${fmt(v.total)}`, reason => eraseReversed(v, reason)) : void eraseReversed(v)}>{rowBusy === v.id ? "Deleting…" : "Delete fully"}</Button>
          {rowNote?.id === v.id && <p role="status" className="basis-full rounded-md bg-danger-bg px-2 py-1 text-xs text-danger">{rowNote.text}</p>}</div>)}</div>
      </details>}
    </div>
    {!saved && <footer className="sjmr-expense-footer">{phone && !valid && <p className="w-full text-center text-sm font-semibold text-warn" data-expense-reason="">{expenseReason}</p>}<div><span className="text-xs text-muted">Total expenses</span><strong>{fmt(total)}</strong></div><div className={difference === 0 && total > 0 ? "text-success" : "text-muted"}><span className="text-xs">{difference === 0 ? "Payment matched" : "Payment difference"}</span><strong>{fmt(difference)}</strong></div><Button disabled={!valid || busy || !can("journals", "add") || !!data.error || defaultBusy} onClick={() => { setErr(""); setReview(true); }}>Review &amp; save</Button></footer>}
    </>}
    {cohFix && <FormDialog title="Delete expense sent to COH Excel?" busy={!!rowBusy} onClose={() => setCohFix(null)}
      footer={<><Button variant="secondary" disabled={!!rowBusy} onClick={() => setCohFix(null)}>Cancel</Button>
        <Button disabled={!!rowBusy || !cohDone || cohReason.trim().length < 3} onClick={() => void cohFix.run(cohReason.trim())}>Delete fully</Button></>}>
      <div className="space-y-3" data-expense-coh-fix="">
        <p className="font-semibold">{cohFix.label}</p>
        <p>This expense was sent to COH Excel. SJMR cannot change the Excel row. Open the COH workbook on the main PC and delete or correct the matching row first. Then this deletes the voucher fully; Logs keeps a copy with your reason.</p>
        <Field label="Reason for deletion"><Input value={cohReason} maxLength={300} onChange={e => setCohReason(e.target.value)} /></Field>
        <label className="flex gap-2"><input type="checkbox" checked={cohDone} onChange={e => setCohDone(e.target.checked)} />I corrected the matching row in COH Excel.</label>
      </div>
    </FormDialog>}
    {phone && picking && <PhoneAccountPicker accounts={expenses} expenses={[]} recent={recentItems} groups={[]} value={lines.find(l => l.id === picking)?.code || ""} onPick={code => { const l = lines.find(x => x.id === picking); patch(picking, { code }); setPicking(""); if (l && !(l.amount > 0)) setPadFor(l.id); }} onClose={() => setPicking("")} />}
    {phone && padLine && <AmountPad key={padLine.id} title={ledgerName(padLine.code) || `expense ${lines.indexOf(padLine) + 1}`} subtitle={[padLine.narration, `Expense ${lines.indexOf(padLine) + 1} of ${lines.length}`].filter(Boolean).join(" · ")} amount={padLine.amount} num={amountText}
      onDone={amount => { patch(padLine.id, amount > 0 ? { amount, included: true } : { amount }); setPadFor(""); }}
      onNext={padNext ? amount => { patch(padLine.id, amount > 0 ? { amount, included: true } : { amount }); setPadFor(padNext); } : undefined}
      onClose={() => setPadFor("")} />}
    {detail && <FormDialog title="Receipt details" onClose={() => { setDetails(""); setBillNote(null); }} footer={<Button onClick={() => { setDetails(""); setBillNote(null); }}>Done</Button>}><div className="space-y-3"><Field label="Paid to · optional"><Input value={detail.payee || ""} maxLength={150} onChange={e => patch(detail.id, { payee: e.target.value })} /></Field><Field label="Receipt number · optional"><Input value={detail.receiptNo || ""} maxLength={100} onChange={e => patch(detail.id, { receiptNo: e.target.value })} /></Field>{jobs.enabled && <Field label="Job · optional"><SearchSelect items={jobs.jobs.filter(j => !jobStatusLocks(j.status) || j.id === detail.jobId)} value={detail.jobId || ""} disabled={!jobs.loaded} getLabel={j => `${j.jobNo} · ${j.name}${jobStatusLocks(j.status) ? " (closed)" : ""}`} getCode={j => j.jobNo} placeholder="No job · search job" onChange={jobId => patch(detail.id, { jobId })} /></Field>}{jobs.error && <Alert tone="danger">{jobs.error}</Alert>}<p className="text-sm text-muted">Tax invoices and receipt attachments use the existing Purchase Bills workflow.</p>{can("purchases", "add") && <Button variant="secondary" disabled={busy || !detail.included || !Number.isFinite(detail.amount) || money(detail.amount) <= 0} onClick={() => void makeBill(detail)}>Has tax invoice? Make purchase bill</Button>}{billNote && <Alert tone={billNote.tone}>{billNote.text}</Alert>}</div></FormDialog>}
    {review && <FormDialog title="Review expense voucher" busy={busy} onClose={() => setReview(false)} footer={<><Button variant="secondary" disabled={busy} onClick={() => setReview(false)}>Back</Button><Button disabled={busy || !valid} onClick={() => void post()}>{busy ? "Saving…" : "Save expense"}</Button></>}><div className="space-y-4"><p>{date}{refNo ? ` · ${refNo}` : ""}</p><h3 className="font-semibold">Expenses</h3>{included.map(l => <div className="flex justify-between gap-3" key={l.id}><span>{ledgerName(l.code)}{l.narration && <small className="block text-muted">{l.narration}</small>}</span><span className="whitespace-nowrap">{fmt(l.amount)}</span></div>)}<h3 className="font-semibold">Paid from</h3>{paid.map(p => <div className="flex justify-between gap-3" key={p.code}><span>{ledgerName(p.code)}</span><span className="whitespace-nowrap">{fmt(p.amount)}</span></div>)}<div className="flex justify-between border-t border-border pt-3 font-semibold"><span>Total</span><span>{fmt(total)}</span></div>{note && <p>{note}</p>}<p className="text-xs text-muted">This saves one balanced journal voucher. No tax claim is created.</p></div></FormDialog>}
    {manage && !editing && <FormDialog title="Expense groups" busy={groupBusy} onClose={() => setManage(false)} footer={<><Button variant="secondary" onClick={() => setManage(false)}>Done</Button>{can("journals", "add") && <Button onClick={() => editGroup()}>New group</Button>}</>}><div className="space-y-3">{groupErr && <Alert tone="danger">{groupErr}</Alert>}{groups.map(g => <div className="flex items-center gap-2 border-b border-border pb-3" key={g.id}><div className="flex-1"><strong>{g.name}</strong><p className="text-xs text-muted">{g.items.length} items{g.rememberAmounts ? " · fixed amounts" : ""}</p></div>{can("journals", "edit") && <Button variant="secondary" onClick={() => editGroup(g)}>Edit</Button>}{rowDeleteAllowed(can, settings, "journals", true, staff?.role) && <Button variant="ghost" aria-label={`Delete ${g.name}`} onClick={() => void removeGroup(g)}><Trash2 size={16} /></Button>}</div>)}{!groups.length && <p>Create a group for expenses you enter regularly.</p>}</div></FormDialog>}
    {editing && <FormDialog title={editing.id ? "Edit expense group" : "New expense group"} busy={groupBusy} onClose={() => void closeGroup()} footer={<><Button variant="secondary" disabled={groupBusy} onClick={() => void closeGroup()}>Cancel</Button><Button disabled={groupBusy || !editing.name.trim() || !editing.items.length || editing.items.some(l => !l.code)} onClick={() => void storeGroup()}>{groupBusy ? "Saving…" : "Save group"}</Button></>}><div className="space-y-3">{groupErr && <Alert tone="danger">{groupErr}</Alert>}<Field label="Group name"><Input value={editing.name} maxLength={100} onChange={e => setEditing({ ...editing, name: e.target.value })} /></Field><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={editing.rememberAmounts} onChange={e => setEditing({ ...editing, rememberAmounts: e.target.checked })} />Remember fixed amounts</label>{editing.items.map((l, i) => <Fragment key={i}><div className="grid grid-cols-[1fr_auto] items-end gap-2"><Field label={`Group ledger ${i + 1}`}><SearchSelect items={accountItems} {...recentProps} value={l.code} getLabel={a => `${a.code} · ${a.name}`} getCode={a => a.code} placeholder="Choose expense or account" onChange={code => setEditing({ ...editing, items: editing.items.map((r, j) => j === i ? { ...r, code } : r) })} /></Field><Button variant="ghost" aria-label={`Remove group line ${i + 1}`} onClick={() => setEditing({ ...editing, items: editing.items.filter((_, j) => j !== i) })}><Trash2 size={16} /></Button></div><div className="grid grid-cols-2 gap-2"><Input aria-label={`Group description ${i + 1}`} placeholder="Description · optional" value={l.narration} maxLength={500} onChange={e => setEditing({ ...editing, items: editing.items.map((r, j) => j === i ? { ...r, narration: e.target.value } : r) })} />{editing.rememberAmounts ? <CalculatorAmount label={`Group amount ${i + 1}`} value={l.amount || 0} onChange={amount => setEditing({ ...editing, items: editing.items.map((r, j) => j === i ? { ...r, amount } : r) })} /> : <Input aria-label={`Group amount ${i + 1}`} disabled placeholder="Fixed amount" value="" />}</div></Fragment>)}<Button variant="secondary" disabled={editing.items.length >= 100} onClick={() => setEditing({ ...editing, items: [...editing.items, { code: "", amount: 0, narration: "" }] })}>Add group item</Button></div></FormDialog>}
  </div>;
}
