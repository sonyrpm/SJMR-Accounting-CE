import { isIsoDate } from "@/lib/fixed-asset-math";
import { BillScanButton } from "@/components/bill-scan";
import { uniqueScanMatch } from "@/lib/bill-scan";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { askDiscard, useDraftGuard } from "@/lib/unsaved";
import { Camera, MoreVertical, Pencil, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { PettyReports, type SelectedSheet } from "./petty-reports";
import { Alert, Button, Field, FormDialog, Input, Select } from "@/components/ui";
import { CalculatorAmount } from "@/components/calculator-amount";
import { SearchSelect } from "@/components/search-select";
import { useIsPhone } from "@/components/phone-list";
import { useApp } from "@/lib/use-app";
import { askHiSecPin } from "@/lib/hi-sec";
import { deletePettyBill } from "@/lib/server/purchases";
import { cohFeatureOn } from "../../desktop/coh-access.mjs";
import { sendToCohExcel } from "@/lib/coh-excel";
import {PettyWorkspace,BillPicker,prepareReceipt} from "./petty-workspace";
import { PettyControls } from "./petty-cash-controls";
import { PettyBills } from "./petty-quick-bill";
import { AccountField, EntryActions, PettyDayCards, PhoneAccountPicker } from "./petty-phone";
import { AmountPad, LineAmount, LineCard, LineNumber } from "./phone-lines";
import { lineState, splitCheck } from "@/lib/phone-lines";
import { belowZeroSince, cohUnsent, cohUnsentText, dayLabel, quickStart } from "@/lib/petty-phone";
import { cohSendError } from "@/lib/coh-send-alerts";
import { pettyReceipt, pettyControl, createPettyAccount, deletePettyEntry, getPettyCash, getPettySheet, previewPettyPost, savePettyAccount, savePettyEntry, savePettyPerson, undoPettyPost, pettyReview } from "@/lib/server/petty-cash";
import { cleanCalc, combinedCalc, expenseSummary, monthEnd, monthLabel, type PettyDateRange, type PettyLine } from "@/lib/petty-cash";
import { pettyCashPack, pettyExpensePack } from "@/lib/list-packs";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { saveReportPdf } from "@/lib/pdf-service";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";
import { activeCurrency } from "@/lib/amount-format";
import { money, moneyDecimals } from "@/lib/money";
import { nid } from "@/lib/ids";
import { stashJvPrefill } from "@/lib/jv-prefill";
import { openAppPath } from "@/lib/doc-window";
import { docWindowKey } from "@/lib/doc-ref";

const pad = (n: number) => String(n).padStart(2, "0");
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const message = (e: unknown) => e instanceof Error ? e.message : "Could not complete this action. Please try again.";
/** Fix 824: text put into the printed statement (a person's name) is escaped. */
const htmlText = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (n: number) => (Number.isFinite(n) ? n : 0).toLocaleString("en-US", { minimumFractionDigits: moneyDecimals(), maximumFractionDigits: moneyDecimals() });
const dmy = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : iso);
const CALC_KEY = "sjmr.petty-calc";
const COH_KEY = "sjmr.petty-coh";
function readCohOn(): boolean { try { return window.localStorage.getItem(COH_KEY) === "on"; } catch { return false; } }
function writeCohOn(on: boolean) { try { window.localStorage.setItem(COH_KEY, on ? "on" : "off"); } catch { /* browser storage may be blocked */ } }
function readCalcOn(): boolean { try { return window.localStorage.getItem(CALC_KEY) !== "off"; } catch { return true; } }
// Fix 841: two statement choices kept on this PC: the expense summary (on until switched off) and an "Approved by" signature line (off).
const SUMMARY_KEY = "sjmr.petty-summary", APPROVED_KEY = "sjmr.petty-approved";
function readFlag(key: string, fallback: boolean): boolean { try { const v = window.localStorage.getItem(key); return v === null ? fallback : v === "on"; } catch { return fallback; } }
function saveFlag(key: string, on: boolean) { try { window.localStorage.setItem(key, on ? "on" : "off"); } catch { /* storage blocked */ } }
function writeCalcOn(on: boolean) { try { window.localStorage.setItem(CALC_KEY, on ? "on" : "off"); } catch { /* browser storage may be blocked */ } }

type Draft = { revision?:string;excluded?:string;confirmed?:boolean;linkId?:string; receipt?:string; purchaseBill?: boolean; billNumber?: string; id: string; date: string; time: string; kind: "RECEIVED" | "PAID" | "RETURNED"; description: string; amount: number; calc: string; expense: string; from: string; personId: string; lines: PettyLine[] };
const blankDraft = (date: string, expense = "", from = ""): Draft => ({ id: nid(), date, time: nowHM(), kind: "PAID", description: "", amount: 0, calc: "", expense, from, personId: "", lines: [] });
const nowHM = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const startDate = (month: string) => (today().slice(0, 7) === month ? today() : `${month}-01`);

export function PettyCash({ onOpenGroups }: { onOpenGroups: () => void }) {
  const { can, staff, settings } = useApp();
  const qc = useQueryClient(), phone = useIsPhone();
  const [personId, setPersonId] = useState(""), [month, setMonth] = useState(today().slice(0, 7));
  const [draft, setDraft] = useState<Draft>(() => blankDraft(today())), [err, setErr] = useState(""), [ok, setOk] = useState(""), [busy, setBusy] = useState(false);
  const [withCalc, setWithCalc] = useState(readCalcOn), [alsoCoh, setAlsoCoh] = useState(readCohOn), [personDialog, setPersonDialog] = useState<null | { id: string; name: string; opening: string; openingDate: string; openingVoucher?: string; active: boolean }>(null);
  const [split, setSplit] = useState<null | PettyLine[]>(null), [postOpen, setPostOpen] = useState(false), [undoOpen, setUndoOpen] = useState(false), [entryOpen, setEntryOpen] = useState(false);
  const [confirmId, setConfirmId] = useState(""), lastExpense = useRef(""), lastFrom = useRef(""), saving = useRef(false), tableBox = useRef<HTMLDivElement>(null);
  const overview = useQuery({ queryKey: ["petty-cash"], queryFn: () => getPettyCash(), retry: false });
  const features=overview.data?.features||{};
  const [photos,setPhotos]=useState(false);
  const [file,setFile]=useState("");
  const people = useMemo(() => overview.data?.people || [], [overview.data]), expenses = useMemo(() => overview.data?.expenses || [], [overview.data]), groups = overview.data?.groups || [];
  const spendAccounts = overview.data?.spendAccounts ?? expenses;
  useEffect(() => { if (!personId && people.length) setPersonId((people.find((p) => p.active) || people[0]).id); }, [people, personId]);
  const sheet = useQuery({ queryKey: ["petty-sheet", personId, month], queryFn: () => getPettySheet({ data: { personId, month } }), enabled: !!personId, retry: false });
  const person = people.find((p) => p.id === personId);
  const data = sheet.data, posted = data?.posted || null, locked = !!posted;
  const [search, setSearch] = useState(""), [type, setType] = useState(""), [summary, setSummary] = useState(false);
  const [returnToReview, setReturnToReview] = useState(false);
  const [postRange, setPostRange] = useState<PettyDateRange>();
  const [compact,setCompact]=useState(false);
  const [withSummary,setWithSummary]=useState(()=>readFlag(SUMMARY_KEY,true)), [approvedBy,setApprovedBy]=useState(()=>readFlag(APPROVED_KEY,false));
  const [reportsOpen, setReportsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  /** Fix 812: phone only. More holds the admin tools; a tap on an entry opens its actions. */
  const [moreOpen, setMoreOpen] = useState(false), [findOpen, setFindOpen] = useState(false), [actionRow, setActionRow] = useState<RowT | null>(null);
  // Fix 844: a typed entry counts as unsaved work: leaving the page (menu, link, Android Back) asks first instead of losing it.
  const [entryEpoch, setEntryEpoch] = useState(0);
  useEffect(() => { if (entryOpen) setEntryEpoch((e) => e + 1); }, [entryOpen]);
  useDraftGuard("petty-entry", entryOpen ? JSON.stringify([draft.kind, draft.amount, draft.calc, draft.description, draft.lines, draft.expense, draft.from, draft.receipt || ""]) : "", entryOpen ? entryEpoch : -1);
  // Fix 814: on the phone the COH send result is shown under the entry's card, not at the top of the page.
  const [cohRow, setCohRow] = useState<{ id: string; busy: boolean; ok: boolean; text: string } | null>(null);
  useEffect(()=>setPhotos(false),[month,personId]);
  const [highlight,setHighlight]=useState("");
  useEffect(()=>{if(highlight&&data?.rows.some(r=>r.id===highlight)){
    const el=Array.from(document.querySelectorAll<HTMLElement>("[data-petty-row],[data-petty-card]")).find(el=>el.dataset.pettyRow===highlight||el.dataset.pettyCard===highlight);
    el?.scrollIntoView({block:"center"});el?.animate([{backgroundColor:"#b8ded9"},{backgroundColor:"transparent"}],{duration:2400});setHighlight("");
  }},[highlight,data]);
  const term = search.trim().toLowerCase();
  const visible = (data?.rows || []).filter(r => (!type || r.kind === type) &&
    [r.description, r.expenseLabel, r.calcText, dmy(r.date), String(r.amount)].join(" ").toLowerCase().includes(term));
  const canPost = can("journals", "add") || !!features.approval;
  const cohOn = cohFeatureOn(settings?.coh_enabled, staff?.role);
  const cashChoices = overview.data?.cash || [], petty = overview.data?.pettyAccount || null;
  const fromChoices = cashChoices.filter((a) => a.code !== petty?.code);
  const defaultFrom = fromChoices.some((a) => a.code === overview.data?.defaultCashAccount) ? overview.data?.defaultCashAccount || "" : fromChoices[0]?.code || "";
  const bySpend = useMemo(() => expenseSummary(data?.rows || [], (c) => spendAccounts.find((e) => e.code === c)?.name || c), [data, spendAccounts]);
  const allBalance = useMemo(() => money(people.filter((p) => p.active).reduce((s, p) => s + p.balance, 0)), [people]);
  /** Offer the accounts used most recently on this sheet. */
  const recent = useMemo(() => {
    const seen: string[] = [];
    for (const r of [...(data?.rows || [])].reverse()) if (r.kind === "PAID") for (const l of r.lines) if (l.code && !seen.includes(l.code)) seen.push(l.code);
    if (lastExpense.current && !seen.includes(lastExpense.current)) seen.unshift(lastExpense.current);
    return seen.slice(0, 5).map((code) => spendAccounts.find((e) => e.code === code)).filter((e): e is { code: string; name: string } => !!e);
  }, [data, spendAccounts]);

  /** The newest entry is the last row: after every load the list is scrolled down to it (Fix 789). */
  useEffect(() => { const el = tableBox.current; if (el) el.scrollTop = el.scrollHeight; }, [data]);

  function resetDraft(keepDate?: string) { setDraft(blankDraft(keepDate || startDate(month), lastExpense.current, lastFrom.current || defaultFrom)); setEntryEpoch((e) => e + 1); }
  useEffect(() => { setDraft((d) => (!(d.amount > 0) && !d.description ? blankDraft(startDate(month), lastExpense.current, lastFrom.current || defaultFrom) : d)); }, [month]); // eslint-disable-line react-hooks/exhaustive-deps -- only a month change restarts an empty draft
  async function refresh() { await Promise.all([qc.invalidateQueries({queryKey:["petty-review"]}),qc.invalidateQueries({queryKey:["petty-post"]}),qc.invalidateQueries({ queryKey: ["petty-cash"] }), qc.invalidateQueries({ queryKey: ["petty-sheet"] })]); }

  /** The box can hold half a sum ("10+") while typing: that stays NaN here so the box is not cleared under the typing hand (Fix 788). */
  function setAmount(a: number) {
    setDraft((d) => ({ ...d,linkId:"",confirmed:false, amount: a, lines: d.kind === "PAID" && Number.isFinite(a) && d.lines.length && money(d.lines.reduce((s, l) => s + l.amount, 0)) === money(a) ? d.lines : [], calc: Number.isFinite(a) && a > 0 ? d.calc : "" }));
  }
  const total = Number.isFinite(draft.amount) ? draft.amount : 0;
  const draftLines = (d: Draft): PettyLine[] => d.kind !== "PAID" ? [] : d.lines.length ? d.lines : [{ code: d.expense, amount: d.amount, calc: d.calc }];
  const usesExpenseAccounts = draft.kind === "PAID" && draftLines(draft).every(line => expenses.some(a => a.code === line.code));
  const target = draft.personId || personId;
  /** Says in plain words why Save is not possible yet. */
  const missing = !target ? "Choose a person." : !(total > 0) ? "Enter the amount." : !/^\d{4}-\d{2}-\d{2}$/.test(draft.date) ? "Enter the date."
    : draft.kind !== "PAID" ? (!petty ? "Choose the Petty cash account first." : !(draft.from || defaultFrom) ? "Choose the account the money comes from." : "")
      : draftLines(draft).some(line => !spendAccounts.some(account => account.code === line.code)) ? "Choose the posting account."
        : draft.purchaseBill && !usesExpenseAccounts ? "Choose expense accounts before linking a purchase bill." : "";
  const ready = !!data && !locked && !missing && Number.isFinite(draft.amount);
  const editing = !!data?.rows.some((r) => r.id === draft.id);

  async function sendCoh(e: { id: string; date: string; amount: number; account: string; personName: string }) {
    await sendToCohExcel({ kind: "petty", id: e.id, date: e.date, chequeDate: "", chequeNo: "", partyName: `Petty cash - ${e.personName}`, partyId: "", voucherNo: "", amount: e.amount, discount: 0, cashAccount: e.account, paymentMethod: "CASH" });
  }
  async function sendRow(r: RowT) {
    if (!person || busy) return;
    setBusy(true); setErr(""); setOk("");
    if (phone) setCohRow({ id: r.id, busy: true, ok: false, text: "" });
    try {
      await sendCoh({ id: r.id, date: r.date, amount: r.amount, account: r.fromAccount, personName: person.name });
      if (phone) setCohRow({ id: r.id, busy: false, ok: true, text: "Sent to COH Excel." }); else setOk("Sent to COH Excel.");
      await refresh();
    }
    catch (x) { if (phone) setCohRow({ id: r.id, busy: false, ok: false, text: cohSendError(message(x)).replace("tap Retry failed", "tap Send to COH Excel again") }); else setErr(message(x)); } finally { setBusy(false); }
  }
  function cohRowAction(row: RowT) {
    if (!cohOn || row.kind === "PAID" || row.postId || !row.voucherId || !row.fromAccount) return null;
    if (phone) {
      const said = cohRow?.id === row.id && !cohRow.busy && cohRow.text ? <p role="status" className={`mt-1 rounded-lg px-3 py-2 text-sm ${cohRow.ok ? "bg-success-bg text-success" : "bg-danger-bg text-danger"}`} data-petty-coh-result="">{cohRow.text}</p> : null;
      if (row.cohSentAt) return said;
      return <><button type="button" className="mt-1 min-h-11 w-full rounded-lg border border-warn/40 px-3 text-sm font-semibold text-primary disabled:opacity-50" aria-label={`Send entry of ${row.date} to COH Excel`} disabled={busy} onClick={() => void sendRow(row)}>{cohRow?.id === row.id && cohRow.busy ? "Sending…" : "Send to COH Excel"}</button>{said}</>;
    }
    if (row.cohSentAt) return <span className="mr-1 text-xs text-muted" title="Sent to COH Excel">COH ✓</span>;
    return <Button variant="ghost" aria-label={`Send entry of ${row.date} to COH Excel`} disabled={busy} onClick={() => void sendRow(row)}>COH</Button>;
  }
  async function makeAccount() {
    setBusy(true); setErr(""); setOk("");
    try { const r = await createPettyAccount({ data: { name: "Petty Cash" } }); setOk(`Account ${r.code} · ${r.name} was created and chosen.`); await refresh(); } catch (e) { setErr(message(e)); } finally { setBusy(false); }
  }
  /** Fix 810: the Petty cash account boxes are searchable; a pick saves at once (same call as the old list box). */
  async function choosePetty(code: string) {
    if (!code || busy || code === petty?.code) return;
    setBusy(true); setErr("");
    try { await savePettyAccount({ data: { code } }); await refresh(); } catch (x) { setErr(message(x)); } finally { setBusy(false); }
  }
  /** Fix 802: deletes the purchase bill of an expense together with its payment. The Hi-Sec PIN is asked once; the expense goes back to the monthly journal. */
  async function deleteBill(r: { id: string; billNumber?: string }) {
    setErr(""); setOk("");
    const pin = await askHiSecPin(`Delete purchase bill ${r.billNumber || ""} and its payment. The expense stays on the sheet and goes back to the monthly journal.`.replace("  ", " "), staff?.role);
    if (pin === null) return;
    setBusy(true);
    try { await deletePettyBill({ data: { entryId: r.id, hiSecPin: pin } }); setOk("The purchase bill and its payment were deleted. The expense is back in the monthly journal."); await refresh(); }
    catch (e) { setErr(message(e)); } finally { setBusy(false); }
  }
  /** Fix 802: a row made from a purchase bill opens that bill in its own window. */
  async function openBill(id: string) {
    setErr("");
    try { const problem = await openAppPath(`/purchases/${id}`, docWindowKey("Purchase", id), "Purchase bill", { separate: true }); if (problem) setErr(problem); }
    catch (e) { setErr(message(e)); }
  }
  const previous = data?.rows.find(r => r.id === draft.id);
  const recipient = people.find(p => p.id === target);
  const before = (recipient?.balance ?? 0) - (previous && target === personId ? previous.received - previous.paid : 0);
  const after = money(before + (draft.kind === "RECEIVED" ? total : -total));
  function newEntry() {
    resetDraft();
    setErr(""); setOk(""); setEntryOpen(true);
  }
  /** Fix 812: the phone's Spent and Received buttons open the same entry box with the type already chosen.
   *  Fix 813: their names say "new entry", so they differ from the Spent / Received filter above the cards. */
  function phoneEntry(kind: Draft["kind"]) {
    newEntry();
    setDraft((d) => ({ ...d, kind }));
  }
  /** Fix 812: same copy as the Duplicate tool, from a tap on an entry on the phone. */
  function copyRow(row: RowT) {
    newEntry();
    setDraft({ ...blankDraft(startDate(month), row.lines[0]?.code), description: row.description, amount: row.amount, lines: row.lines.length > 1 ? row.lines : [] });
  }
  /** Fix 844: Cancel, the X and the Android Back key ask before a typed entry is thrown away. */
  async function closeEntryAsk() { if (await askDiscard("close")) closeEntry(); }
  // Fix 844: the Android app asks the page first when Back is pressed (window.__sjmrBack): an open box closes, the page stays.
  useEffect(() => {
    if (!phone) return;
    const w = window as unknown as { __sjmrBack?: () => boolean };
    const handler = () => {
      if (split) { setSplit(null); return true; }
      if (actionRow) { setActionRow(null); return true; }
      if (entryOpen) { void closeEntryAsk(); return true; }
      if (exportOpen) { setExportOpen(false); return true; }
      if (moreOpen) { setMoreOpen(false); return true; }
      return false;
    };
    w.__sjmrBack = handler;
    return () => { if (w.__sjmrBack === handler) delete w.__sjmrBack; };
  });
  // Fix 844: when the app comes back to the front, the sheet is read again once (entries made on the PC meanwhile show up).
  const resumeRef = useRef({ entryOpen, refresh });
  resumeRef.current = { entryOpen, refresh };
  useEffect(() => {
    if (!phone || typeof window === "undefined") return;
    let timer = 0;
    const resume = () => {
      window.clearTimeout(timer);
      // a short wait lets Wi-Fi / VPN come back after the screen turns on; an entry being typed is never touched
      timer = window.setTimeout(() => { if (document.visibilityState !== "hidden" && (window as Window & { __sjmrAndroidForeground?: boolean }).__sjmrAndroidForeground !== false && !resumeRef.current.entryOpen) void resumeRef.current.refresh(); }, 2000);
    };
    window.addEventListener("sjmr:android-resume", resume);
    return () => { window.clearTimeout(timer); window.removeEventListener("sjmr:android-resume", resume); };
  }, [phone]);
  // Fix 844: the ledger check on the phone's main screen (on the PC it sits at the top of the tools).
  const phoneReview = useQuery({ queryKey: ["petty-review", month, personId, today()], enabled: phone && !!personId && !!features.check, retry: false,
    queryFn: () => pettyReview({ data: { month, personId, today: today() } }) });
  const phoneDiff = phone && features.check ? phoneReview.data?.check?.difference : undefined;
  function closeEntry() {
    setEntryOpen(false);
    setPostOpen(returnToReview);
    setReturnToReview(false);
    resetDraft();
  }
  async function save(again = false, createBill = false) {
    if (saving.current || !ready || !target) return;
    // Fix 819: changing money given or returned deletes its old journal fully, so the Hi-Sec PIN is asked first.
    let hiSecPin: string | undefined;
    if (data?.rows.find((r) => r.id === draft.id)?.voucherId) {
      const pin = await askHiSecPin("Save the change: the old journal of this entry is deleted fully and a new one is posted.", staff?.role);
      if (pin === null) return;
      hiSecPin = pin;
    }
    saving.current = true; setBusy(true); setErr(""); setOk("");
    try {
      const saved = await savePettyEntry({ data: { ...(hiSecPin !== undefined ? { hiSecPin } : {}), id: draft.id, personId: target,revision:draft.revision,confirmed:draft.confirmed,excluded:draft.excluded,linkId:draft.kind==="PAID"&&draft.purchaseBill?draft.linkId:undefined, createBill, receipt:draft.receipt, purchaseBill: draft.kind === "PAID" && !!draft.purchaseBill, billNumber: draft.billNumber, date: draft.date, time: draft.time, kind: draft.kind, description: draft.description, amount: draft.amount, calc: draft.calc, from: draft.kind !== "PAID" ? draft.from || defaultFrom : "", lines: draftLines(draft) } });
      if (draft.kind === "PAID" && draft.expense) lastExpense.current = draft.expense;
      if (draft.kind !== "PAID" && draft.from) lastFrom.current = draft.from;
      setOk("Saved.");
      if (draft.kind !== "PAID" && alsoCoh && cohOn) {
        try { await sendCoh({ id: saved.id, date: draft.date, amount: draft.amount, account: draft.from || defaultFrom, personName: people.find((p) => p.id === target)?.name || "" }); setOk("Saved and sent to COH Excel."); }
        catch (x) { if (phone) setCohRow({ id: saved.id, busy: false, ok: false, text: `Saved, but not sent to COH Excel: ${cohSendError(message(x)).replace("tap Retry failed", "tap Send to COH Excel again")}` }); else setErr(`Saved, but it was not sent to COH Excel: ${message(x)} You can send it later with the COH button on the row.`); }
      }
      setPersonId(target);
      setMonth(draft.date.slice(0, 7));
      setSearch(""); setType(""); setSummary(false);
      setEntryOpen(again);
      resetDraft(draft.date);
      await refresh();
      if (createBill) {
        setReturnToReview(false);
        const params = new URLSearchParams({ pettyEntry: saved.id, person: target, month: draft.date.slice(0, 7) });
        const problem = await openAppPath(`/purchases/new?${params}`, `petty-bill-${saved.id}`, "Purchase bill", { separate: true });
        if (problem) setErr(`Expense saved. ${problem} Reopen the expense to retry.`);
        return;
      }
      if (returnToReview) {
        setPostOpen(true);
        setReturnToReview(false);
      }
    } catch (e) { setErr(message(e)); } finally { saving.current = false; setBusy(false); }
  }
  function edit(r: Pick<RowT, "revision"|"excluded"|"id" | "date" | "time" | "kind" | "description" | "amount" | "calc" | "lines" | "fromAccount" | "purchaseBill" | "billNumber">) {
    setErr(""); setOk("");
    setDraft({ revision:r.revision,excluded:r.excluded,purchaseBill: r.purchaseBill, billNumber: r.billNumber, id: r.id, date: r.date, time: r.time, kind: r.kind, description: r.description, amount: r.amount, calc: r.calc, expense: r.lines[0]?.code || "", from: r.fromAccount, personId: "", lines: r.lines.length > 1 ? r.lines : [] });
    setEntryOpen(true);

  }
  const [exported, setExported] = useState<RowT | null>(null);
  const [corrected, setCorrected] = useState(false);
  const [reason, setReason] = useState("");
  const [deleteError, setDeleteError] = useState("");
  function exportedAction(row: RowT) {
    if (!row.cohSentAt || row.kind === "PAID" || !row.voucherId || row.postId || row.purchaseId || locked ||
        !["ADMIN", "SUPERADMIN"].includes(String(staff?.role)) || !can("journals","add")) return null;
    return <Button variant="ghost" className="text-danger" disabled={busy} aria-label={`Delete exported ${row.kind === "RETURNED" ? "cash return" : "handover"} of ${row.date}`}
      onClick={() => { setReason(""); setCorrected(false); setDeleteError(""); setExported(row); }}>
      <Trash2 size={15} /> Delete
    </Button>;
  }
  async function removeExported() {
    if (!exported || !corrected || busy) return;
    setBusy(true); setDeleteError(""); setOk(""); setErr("");
    try {
      const pin = await askHiSecPin("Delete the exported entry and its journal fully.", staff?.role);
      if (pin === null) return;
      await deletePettyEntry({data:{id:exported.id, revision:exported.revision, excelCorrected:true, reason, hiSecPin:pin}});
      setExported(null);
      if (draft.id === exported.id) resetDraft();
      setOk("Entry and its journal deleted.");
      await refresh();
    } catch (e) { setDeleteError(message(e)); } finally { setBusy(false); }
  }
  async function remove(id: string) {
    setConfirmId(""); setErr("");
    const row = data?.rows.find(r => r.id === id);
    // Fix 818: money given or returned has a journal; it is deleted fully with the entry, so the Hi-Sec PIN is asked first.
    let hiSecPin: string | undefined;
    if (row?.voucherId) {
      const pin = await askHiSecPin("Delete this entry and its journal fully (no reversal is kept).", staff?.role);
      if (pin === null) return;
      hiSecPin = pin;
    }
    setBusy(true);
    try { await deletePettyEntry({ data: { id, revision: row?.revision, ...(hiSecPin !== undefined ? { hiSecPin } : {}) } }); await refresh(); if (draft.id === id) resetDraft(); } catch (e) { setErr(message(e)); } finally { setBusy(false); }
  }
  async function viewReceipt(id:string){
    try {setFile(await pettyReceipt({data:{id}}))} catch {setErr("Receipt unavailable. Check this company’s petty-receipts folder.")}
  }
  async function output(how: "print" | "pdf" | "excel", report: "sheet" | "expense" = "sheet", selected?: SelectedSheet, range?: PettyDateRange) {
    const data = selected ?? sheet.data;
    if (!data || busy) return;
    const {person,month,posted} = data;
    const period = range ? dmy(range.from)+" – "+dmy(range.to) : monthLabel(month);
    setErr("");
    try {
      const company = { company_name: settings?.company_name || "", address: settings?.address, phone: settings?.phone, email: settings?.email, vat_trn: settings?.vat_trn, logo_url: settings?.logo_url };
      const pack = report === "expense" ? pettyExpensePack({ personName: person.name, month, monthLabel: monthLabel(month), received: data.received, paid: data.paid, closing: data.closing, posted: posted?.jvNo, rows: bySpend.rows }, { currency: activeCurrency(), company }) : pettyCashPack({
        personName: person.name, month, range, monthLabel: period, carried: data.carried, received: data.received, paid: data.paid, closing: data.closing,
        posted: posted?.jvNo, rows: data.rows.map((r) => ({ date: r.date, time: r.time, description: r.description, calc: r.calcText, expense: r.expenseLabel, received: r.received, paid: r.paid, balance: r.balance,
          kind: r.kind, source: r.kind === "PAID" ? undefined : r.expenseLabel.replace(/^(From |Returned to )/, ""), bill: r.purchaseBill ? r.billNumber || undefined : undefined,
          lines: r.kind === "PAID" && !r.excluded && !r.postId?.startsWith("transfer-") ? r.lines.map(line => ({ name: spendAccounts.find(a => a.code === line.code)?.name || line.code, amount: line.amount })) : undefined,
          split: r.kind === "PAID" && !r.excluded && !r.purchaseBill && !r.postId?.startsWith("transfer-") && r.lines.length > 1
            ? r.lines.map(line => ({ name: spendAccounts.find(a => a.code === line.code)?.name || line.code, note: line.note, amount: line.amount, calc: cleanCalc(line.calc) || undefined }))
            : undefined })),
      }, { withCalc, compact: compact && how!=="excel", summary: withSummary, currency: activeCurrency(), company });
      if (how === "excel") { await downloadExcel(pack.file, pack.sheets); return; }
      if(features.signed&&report==="sheet"){
        pack.fullHtml=pack.fullHtml.replace(/<\/head>/i,"<style>@page{size:A4 portrait}</style></head>").replace(/<\/body>/i,`<section class="sjmr-rp" style="break-inside:avoid;margin-top:8mm"><table style="table-layout:fixed"><tr><th colspan="${approvedBy?4:3}" style="text-align:left">Cash balance acknowledgement</th></tr><tr><td colspan="${approvedBy?4:3}">I have reviewed this statement and confirm the closing balance of <b>${htmlText(activeCurrency())} ${num(data.closing)}</b>.</td></tr><tr>${[`Cash holder · ${htmlText(person.name)}`,"Reviewed by",...(approvedBy?["Approved by"]:[]),"Date"].map(t=>'<td style="height:16mm;vertical-align:bottom;color:#374151">'+t+'</td>').join("")}</tr></table></section></body>`);
      }
      if(!selected && photos && features.receipts && report==="sheet"){
        const attached=data.rows.filter(row=>row.receiptFile&&!row.receiptFile.endsWith(".pdf"));
        const images:string[]=attached.length?JSON.parse(await pettyReceipt({data:{id:"",ids:attached.map(r=>r.id)}})):[];
        for(const [index,row] of attached.entries()){
          const image=images[index];
          if(!/^data:image\/(jpeg|png);base64,[a-zA-Z0-9+/=]+$/.test(image)) throw new Error("Invalid image.");
          pack.fullHtml=pack.fullHtml.replace(/<\/head>/i,"<style>@page{size:A4 portrait}</style></head>").replace(/<\/body>/i,`<section style="break-before:page"><p>${dmy(row.date)} · ${num(row.amount)}</p><img style="max-width:100%;max-height:230mm" src="${image}"></section></body>`);
          if(printSizeVerdict(pack.fullHtml)) throw new Error("Report too large. Print receipts separately.");
        }
      }
      const blocked = printSizeVerdict(pack.fullHtml) || await heavyJobBlocked();
      if (blocked) throw new Error(blocked);
      if (how === "print") printHtml(selected ? `Petty cash · ${person.name} · ${period}` : pack.title, pack.fullHtml, { onError: setErr });
      else {
        const result = await saveReportPdf({ filename: `${pack.file}.pdf`, html: pack.fullHtml, module: "Report" });
        if (!result.ok) throw new Error(result.error || "Could not save PDF.");
      }
    } catch (e) { if (selected) throw e; setErr(message(e)); }
  }
  async function undo(reason: string) {
    if (!posted) return;
    const pin = await askHiSecPin(`Delete post ${posted.jvNo}: the journal is deleted fully (no reversal kept) and the month opens again.`, staff?.role);
    if (pin === null) return;
    setBusy(true); setErr("");
    try { await undoPettyPost({ data: posted.viaJournal ? { month, reason, hiSecPin: pin } : { postId: posted.id, reason, hiSecPin: pin } }); setUndoOpen(false); setOk(`${posted.jvNo} was deleted. ${monthLabel(month)} is open for changes.`); await refresh(); } catch (e) { setErr(message(e)); } finally { setBusy(false); }
  }

  const cohUnsentCount = phone ? (data?.rows || []).filter((r) => cohUnsent(r, cohOn)).length : 0;
  const cohTick = cohOn && draft.kind !== "PAID" ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={alsoCoh} onChange={(e) => { setAlsoCoh(e.target.checked); writeCohOn(e.target.checked); }} />Also send to COH Excel</label> : null;
  const form = <EntryForm returns={!!features.returns} expenses={expenses} draft={draft} setDraft={setDraft} setAmount={setAmount} accounts={spendAccounts} usesExpenseAccounts={usesExpenseAccounts} recent={recent} people={people.filter((p) => p.active)} fromChoices={fromChoices} defaultFrom={defaultFrom} personId={personId} cohBox={cohTick} disabled={busy || locked} groups={locked ? [] : groups}
    onGroup={(lines) => setSplit(lines)} onOpenGroups={onOpenGroups} onSplit={() => setSplit(draft.lines.length ? draft.lines : draft.expense && total ? [{ code: draft.expense, amount: total, calc: draft.calc }] : [])}
    canExclude={!!features.exclude && can("journals", "add") && draft.kind === "PAID"} />;

  /** A Quick expense button: opens the Split by expense of its group (on the phone, the Spent form directly when no amounts are needed per account). */
  const quickExpense = (groupId: string) => {
    const group = groups.find(item => item.id === groupId);
    if (!group || busy) return;
    newEntry();
    // Fix 813: on the phone a quick button opens the Spent form directly when the group needs no amounts typed per account.
    const direct = phone ? quickStart(group) : null;
    if (direct) { setDraft({ ...blankDraft(startDate(month), direct.expense), description: direct.description, amount: direct.amount, lines: direct.lines, calc: direct.lines.length ? combinedCalc(direct.lines) : "" }); return; }
    setDraft(blankDraft(startDate(month)));
    setSplit(group.items.map(item => ({ code: item.code, amount: group.rememberAmounts ? item.amount : 0, calc: "", ...(item.narration?.trim() ? { note: item.narration.trim() } : {}) })));
  };
  /** Fix 823: on the phone the Quick expense buttons sit on the main Petty cash screen, not in the 3-dot menu. */
  const quickGroups = features.quick && !locked ? groups.filter((g) => features.quickExpenseGroupIds?.includes(g.id)) : [];
  /** Fix 812: the sheet tools. On the phone they sit in More, so the sheet opens first. */
  const tools = <>
      <PettyControls key={personId+month} features={features} expenseGroups={groups} expenses={expenses} person={person} month={month} today={today()} locked={locked} closing={data?.closing} refresh={refresh} num={num}/>
      <PettyBills features={features} people={people} month={month} today={today()} personId={personId} expenses={expenses} locked={locked} petty={petty} num={num} saved={(id,text)=>{setPersonId(id);setOk(text);void refresh()}}/>
      {person&&data&&<PettyWorkspace key={personId+"-"+month} month={month} personId={personId} today={today()} features={features} people={people} accounts={spendAccounts} expenseGroups={groups} num={num} rows={data.rows} locked={locked} refresh={refresh}
        jump={(id,m,rowId)=>{setPersonId(id);setMonth(m);setType("");setSearch("");setSummary(false);resetDraft();setHighlight(rowId)}}
        fill={amount=>{newEntry();setDraft({...blankDraft(today().startsWith(month)?today():month+"-01","",defaultFrom),kind:"RECEIVED",amount,description:"Replenish petty cash"})}}
        quick={quickExpense} hideQuick={phone}
        copy={row=>{newEntry();setDraft({...blankDraft(startDate(month),row.lines[0]?.code),description:row.description,amount:row.amount,lines:row.lines.length>1?row.lines:[]})}}/>}
  </>;

  return <div className="grid gap-4 md:grid-cols-[230px_minmax(0,1fr)]" data-petty-cash="">
    {!phone && <aside className="self-start space-y-2 rounded-xl border border-border bg-surface p-3">
      <div className="text-xs font-semibold tracking-wide text-muted">PEOPLE</div>
      {overview.isPending && <p className="text-sm text-muted">Loading…</p>}
      {overview.error && <Alert tone="danger">{message(overview.error)} <Button variant="secondary" onClick={() => void overview.refetch()}>Retry</Button></Alert>}
      {people.map((p) => <button key={p.id} type="button" onClick={() => { setPersonId(p.id); setSearch(""); setType(""); resetDraft(); setErr(""); setOk(""); }} className={`w-full rounded-lg border px-3 py-2 text-left ${p.id === personId ? "border-2 border-primary bg-sunken" : "border-border"} ${p.active ? "" : "opacity-60"}`} aria-pressed={p.id === personId}>
        <div className="text-sm font-semibold">{p.name}{p.active ? "" : " · inactive"}</div>
        <div className="flex justify-between text-sm"><span className="text-muted">Balance</span><span className={`font-semibold tabular-nums ${p.balance < 0 ? "text-danger" : ""}`}>{num(p.balance)}</span></div>
      </button>)}
      {!people.length && !overview.isPending && <p className="text-sm text-muted">Add the first person to start a petty cash sheet.</p>}
      <Button variant="secondary" className="w-full" onClick={() => setPersonDialog({ id: "", name: "", opening: "", openingDate: "", active: true })}><Plus size={16} />Add person</Button>
      <div className="flex justify-between border-t border-border pt-2 text-sm"><span className="text-muted">Active total · {activeCurrency()}</span><span className="font-semibold tabular-nums">{num(allBalance)}</span></div>
    </aside>}
    <section className={`min-w-0 space-y-4 rounded-xl border border-border bg-surface p-4 ${phone ? "pb-28" : ""}`}>
      {phone && <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" data-petty-people="">
        {people.map((p) => <button key={p.id} type="button" aria-pressed={p.id === personId} onClick={() => { setPersonId(p.id); setSearch(""); setType(""); resetDraft(); setErr(""); setOk(""); }}
          className={`flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm ${p.id === personId ? "border-2 border-primary bg-sunken font-semibold text-primary" : "border border-border"} ${p.active ? "" : "opacity-60"}`}>
          {p.name}<span className={`tabular-nums ${p.balance < 0 ? "text-danger" : ""}`}>{num(p.balance)}</span></button>)}
        <button type="button" className="min-h-11 shrink-0 rounded-full border border-dashed border-border px-3 text-sm" onClick={() => setPersonDialog({ id: "", name: "", opening: "", openingDate: "", active: true })}>+ Add person</button>
      </div>}
      {phone && person && <div className="flex items-center gap-2" data-petty-phone-head="">
        <Input type="month" aria-label="Month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className="min-h-11 flex-1" />
        <Button variant="secondary" aria-label="Refresh" disabled={sheet.isFetching} onClick={() => void refresh()} data-petty-refresh=""><RefreshCw size={18} className={sheet.isFetching ? "animate-spin" : ""} /></Button>
        <Button variant="secondary" aria-label="Find entries" aria-pressed={findOpen} onClick={() => setFindOpen(!findOpen)}><Search size={18} /></Button>
        <Button variant="secondary" aria-label="More petty cash tools" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}><MoreVertical size={18} /></Button>
      </div>}
      {phone && moreOpen && <section className="space-y-3 rounded-xl border-2 border-primary/40 p-3" data-petty-more="" aria-label="More petty cash tools">
        <div className="flex items-center justify-between gap-2"><h3 className="font-semibold">More</h3><Button variant="secondary" onClick={() => setMoreOpen(false)}>Close</Button></div>
        <div className="grid gap-2">
          {person && <Button variant="secondary" className="justify-start" disabled={!data} onClick={() => setExportOpen(true)}>Export or print</Button>}
          {person && <Button variant="secondary" className="justify-start" onClick={() => setPersonDialog({ id: person.id, name: person.name, opening: String(person.opening), openingDate: person.openingDate, openingVoucher: person.openingVoucher, active: person.active })}>Edit {person.name}</Button>}
          {data && <Button variant="secondary" className="justify-start" aria-pressed={summary} onClick={() => { setSummary(!summary); setMoreOpen(false); }}>{summary ? "Show entries" : "Totals by account"}</Button>}
          {data && !posted && canPost && <Button variant="secondary" className="justify-start" disabled={busy || !petty} onClick={() => { setPostRange(undefined); setPostOpen(true); }}>Review month · All people</Button>}
          {posted && can("journals", "delete") && <Button variant="secondary" className="justify-start text-danger" disabled={busy} onClick={() => setUndoOpen(true)}>Delete post {posted.jvNo}</Button>}
          {petty && <label className="grid gap-1 text-xs text-muted">Petty cash account
            <span className="text-fg"><SearchSelect items={cashChoices.map((a) => ({ ...a, id: a.code }))} value={petty.code} disabled={busy} getLabel={(a) => `${a.code} · ${a.name}`} getCode={(a) => a.code} placeholder="Petty cash account" onChange={(code) => void choosePetty(code)} /></span></label>}
          {data && !posted && <p className="text-xs text-muted">Transfers post immediately. Expenses post when you save the journal.</p>}
        </div>

        {tools}
      </section>}
      {!phone && tools}
      {file&&<FormDialog title="Receipt" busy={false} onClose={()=>setFile("")} footer={<Button variant="secondary" onClick={()=>setFile("")}>Close</Button>}>
        {file.startsWith("data:image/")&&<img src={file} alt="Expense receipt" className="max-w-full"/>}
        <a className="underline" href={file} download={"receipt."+(file.startsWith("data:application/pdf")?"pdf":file.startsWith("data:image/png")?"png":"jpg")}>Download receipt</a>
      </FormDialog>}
      {features.receipts&&data?.rows.some(r=>r.receiptFile)&&<details><summary className="cursor-pointer text-sm">Receipt files</summary>{data.rows.filter(r=>r.receiptFile).map(r=><button key={r.id} className="block py-2 text-sm underline" onClick={()=>void viewReceipt(r.id)}>{dmy(r.date)} · {r.description||r.expenseLabel} · {num(r.amount)}</button>)}</details>}
      {err && <Alert tone="danger">{err}</Alert>}{ok && !err && <Alert tone="success">{ok}</Alert>}
      {!person ? <p className="text-sm text-muted">Choose or add a person.</p> : <>
        {!phone && <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-semibold">{person.name}</h2>
            <Button variant="ghost" aria-label={`Edit ${person.name}`} onClick={() => setPersonDialog({ id: person.id, name: person.name, opening: String(person.opening), openingDate: person.openingDate, openingVoucher: person.openingVoucher, active: person.active })}><Pencil size={15} /></Button>
            {data && <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">{locked ? "Locked" : "Open"}</span>}
            <Input type="month" aria-label="Month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className="w-44" /></div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" disabled={busy} onClick={()=>setReportsOpen(true)}>Reports</Button>
            <Button variant="secondary" disabled={!data} onClick={() => setExportOpen(true)}>Export</Button>
            {!phone && !locked && <Button disabled={!data || busy || !person.active} onClick={newEntry}><Plus size={16}/>New entry</Button>}
          </div>
        </div>}
        {sheet.error && <Alert tone="danger">{message(sheet.error)}</Alert>}
        {reportsOpen && <PettyReports people={people} accounts={spendAccounts} personId={person.id} month={month} today={today()}
          features={features} num={num} date={dmy} close={()=>setReportsOpen(false)} fail={setErr}
          compact={compact} setCompact={setCompact} preview={(source,range)=>output("print","sheet",source,range)} />}
        {exportOpen && <FormDialog title={`Export · ${person.name} · ${monthLabel(month)}`} busy={busy} onClose={() => setExportOpen(false)}
          footer={<Button variant="secondary" onClick={() => setExportOpen(false)}>Done</Button>}>
          <div className="space-y-5">
            <label className="flex gap-2"><input type="checkbox" checked={compact} onChange={e=>setCompact(e.target.checked)}/>Compact statement · One row per entry, no split details. Long text may be shortened.</label>
            <label className="flex gap-2"><input type="checkbox" checked={withSummary} onChange={e=>{setWithSummary(e.target.checked);saveFlag(SUMMARY_KEY,e.target.checked)}}/>Expense summary · Money paid by expense, under the transactions (full sheet print and PDF).</label>
            {features.signed&&<label className="flex gap-2"><input type="checkbox" checked={approvedBy} onChange={e=>{setApprovedBy(e.target.checked);saveFlag(APPROVED_KEY,e.target.checked)}}/>Approved by · Add a signature line for the approver.</label>}
            {features.receipts&&<label className="flex gap-2"><input type="checkbox" checked={photos} onChange={e=>setPhotos(e.target.checked)}/>Include photos on full sheet print and PDF. Download PDF receipts separately.</label>}
            {(["sheet", "expense"] as const).map(report => <div key={report} className="space-y-2">
              <b>{report === "sheet" ? "Full monthly sheet" : "By expense"}</b>
              <div className="flex flex-wrap gap-2">{(["print", "pdf", "excel"] as const).map((how, i) => {
                const label = ["Print", "PDF", "Excel"][i];
                return <Button key={how} variant="secondary" disabled={busy || (report === "expense" && !bySpend.rows.length)}
                  aria-label={report === "expense" ? label + " by expense" : label} onClick={() => { setExportOpen(false); void output(how, report); }}>{label}</Button>;
              })}</div>
            </div>)}
            <label className="flex items-center gap-2"><input type="checkbox" checked={withCalc} onChange={e => { setWithCalc(e.target.checked); writeCalcOn(e.target.checked); }}/>Calculation in print / Excel</label>
          </div>
        </FormDialog>}
        {data && phone && <div className="space-y-1 rounded-2xl bg-primary p-4 text-primary-fg" data-petty-tiles="">
          <div className="flex items-center justify-between gap-2 text-sm"><span>Cash with {person.name}</span><span className="rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold text-primary">{posted ? `Posted ${posted.jvNo}` : "Open"}</span></div>
          <div className="text-3xl font-bold tabular-nums">{activeCurrency()} {num(data.closing)}</div>
          {data.closing < 0 && (() => {
            // Fix 844: say since when the cash is below zero (spent before it was received).
            const since = belowZeroSince(data.carried, data.rows);
            return <div className="text-sm font-semibold" data-petty-below-zero="">{since && since !== "before" ? `Below zero since ${dayLabel(since.date)}${since.time ? `, ${since.time}` : ""}` : "Below zero since before this month"}</div>;
          })()}
          <div className="grid grid-cols-3 gap-2 pt-1 text-xs"><div>Opening<b className="block text-sm tabular-nums">{num(data.carried)}</b></div><div>Received<b className="block text-sm tabular-nums">+{num(data.received)}</b></div><div>{data.rows.some(r=>r.kind==="RETURNED")?"Cash out":"Spent"}<b className="block text-sm tabular-nums">−{num(data.paid)}</b></div></div>
        </div>}
        {phoneDiff !== undefined && phoneDiff !== 0 && <p role="status" className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger" data-petty-ledger="diff">
          <b>The Petty cash account differs from the sheets by {num(phoneDiff)}.</b> Open More, then “Reconcile all people”, to see why.</p>}
        {data && phone && quickGroups.length > 0 && <div className="flex items-center gap-2 overflow-x-auto pb-1" role="group" aria-label="Quick expense" data-petty-quick-main="">
          <b className="shrink-0 text-sm">Quick expense</b>{quickGroups.map((g) => <Button key={g.id} variant="secondary" className="shrink-0 rounded-full" disabled={busy} onClick={() => quickExpense(g.id)}>{g.name}</Button>)}</div>}
        {data && !phone && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-petty-tiles="">
          <Tile label="Opening" value={num(data.carried)} /><Tile label="Received" value={num(data.received)} /><Tile label={data.rows.some(r=>r.kind==="RETURNED")?"Cash out":"Spent"} value={num(data.paid)} />
          <Tile label={`Balance · ${activeCurrency()}`} value={num(data.closing)} strong neg={data.closing < 0} /></div>}
        {phone ? <>
          {summary ? <Button variant="secondary" className="w-full" onClick={() => setSummary(false)}>Back to entries</Button>
            : <div role="group" aria-label="Show entries" className="flex rounded-full bg-sunken p-1">{([["", "All"], ["PAID", "Spent"], ["RECEIVED", "Received"], ...(features.returns ? [["RETURNED", "Returned"]] : [])] as const).map(([k, label]) =>
              <button key={k} type="button" aria-pressed={type === k} onClick={() => setType(k)} className={`min-h-11 flex-1 rounded-full text-sm ${type === k ? "bg-surface font-semibold text-fg shadow-sm" : "text-muted"}`}>{label}</button>)}</div>}
          {findOpen && !summary && <Input type="search" aria-label="Search entries" className="min-h-11" placeholder="Search entries" autoFocus value={search} onChange={e => setSearch(e.target.value)}/>}
        </> : <div className="flex flex-wrap items-center gap-2">
          <Button variant={summary ? "ghost" : "secondary"} aria-pressed={!summary} onClick={() => setSummary(false)}>Transactions</Button>
          <Button variant={summary ? "secondary" : "ghost"} aria-pressed={summary} onClick={() => setSummary(true)}>By account</Button>
          {!summary && <><Input type="search" aria-label="Search entries" className="max-w-52 sm:ml-auto" placeholder="Search entries" value={search} onChange={e => setSearch(e.target.value)}/>
          <select aria-label="Entry type" className="rounded-lg border border-border bg-surface px-3 py-2 text-sm" value={type} onChange={e => setType(e.target.value)}>
            <option value="">All types</option><option value="PAID">Money spent</option><option value="RECEIVED">Money received</option>{features.returns&&<option value="RETURNED">Money returned</option>}
          </select></>}
        </div>}
        {summary && <div className="space-y-3 rounded-lg border border-border py-3" data-petty-by-expense="">
          <div className="px-3 text-sm font-semibold">{monthLabel(month)} · {num(bySpend.total)}</div>
          <div className="space-y-1 px-3 pb-3 text-sm">{bySpend.rows.map((x) => <div key={x.code} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3">
            <div className="min-w-0"><div className="truncate">{x.name}</div><div className="h-1.5 rounded bg-sunken"><div className="h-1.5 rounded bg-primary" style={{ width: `${Math.max(2, x.share)}%` }} /></div></div>
            <span className="text-xs text-muted tabular-nums">{x.entries}x · {x.share.toFixed(1)}%</span><span className="w-28 text-right font-semibold tabular-nums">{num(x.amount)}</span></div>)}</div>
        </div>}
        {!petty ? <div className="space-y-2 rounded-lg border-2 border-primary/50 bg-sunken p-4" role="status" data-petty-setup="">
          <div className="font-semibold">First, choose where the petty cash is kept</div>
          <p className="text-sm text-muted">Money you hand to people moves from your cash or bank account into one ledger account called Petty cash. Make that account now, or choose one you already have.</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={busy} onClick={() => void makeAccount()}>Create "Petty Cash" account</Button>
            {cashChoices.length > 0 && <><span className="text-sm text-muted">or choose</span><label className="min-w-56"><span className="sr-only">Petty cash account</span><SearchSelect items={cashChoices.map((a) => ({ ...a, id: a.code }))} value="" disabled={busy} getLabel={(a) => `${a.code} · ${a.name}`} getCode={(a) => a.code} placeholder="Existing account…" onChange={(code) => void choosePetty(code)} /></label></>}
          </div></div> : null}
        {!summary && <>{(term || type) && <p className="text-xs text-muted">{visible.length} matches · Balances and exports cover the full sheet.</p>}
        {phone ? <>{data && !(data.rows || []).length && <p className="rounded-xl border border-dashed border-border p-4 text-center text-sm text-muted">No entries in {monthLabel(month)} yet. Tap Spent or Received to start.</p>}
          {cohUnsentCount > 0 && <p role="status" className="rounded-lg border border-warn/30 bg-warn-bg px-3 py-2 text-sm text-warn" data-petty-coh-unsent-count="">{cohUnsentText(cohUnsentCount)}</p>}
          <PettyDayCards rows={visible} carried={data?.carried || 0} locked={locked} num={num} onOpen={setActionRow} cohPending={(r) => cohUnsent(r, cohOn)} below={(r) => <>{cohRowAction(r)}{exportedAction(r)}{r.purchaseId && <div className="mt-1 flex gap-2"><button type="button" className="min-h-11 flex-1 rounded-lg border border-border px-3 text-sm font-semibold text-primary" onClick={() => void openBill(r.purchaseId as string)}>Open purchase bill{r.billNumber ? ` ${r.billNumber}` : ""}</button>{can("purchases", "delete") && !locked && !r.postId && <button type="button" className="min-h-11 rounded-lg border border-border px-3 text-sm text-danger" aria-label={`Delete purchase bill ${r.billNumber || ""}`.trim()} onClick={() => void deleteBill(r)}>Delete bill</button>}</div>}</>} /></> : <div ref={tableBox} className="max-h-[60vh] overflow-auto rounded-lg border border-border" data-petty-table="">
          <table className="w-full min-w-[980px] border-collapse text-sm">
            <thead className="sticky top-0 z-10"><tr className="bg-sunken text-left text-xs text-muted">
              <th className="w-[105px] p-2">Date</th><th className="min-w-[150px] p-2">Description</th><th className="min-w-[200px] p-2">Account</th><th className="w-[150px] p-2">Calculation</th>
              <th className="w-[105px] p-2 text-right">Received</th><th className="w-[105px] p-2 text-right">Paid</th><th className="w-[110px] p-2 text-right">Balance</th><th className="w-[150px] p-2" /></tr></thead>
            <tbody>
              <tr className="border-t border-border"><td className="p-2" /><td className="p-2 font-semibold" colSpan={5}>Balance brought forward</td><td className="p-2 text-right font-semibold tabular-nums">{num(data?.carried || 0)}</td><td /></tr>
              {visible.map((r) => <tr key={r.id} className={`border-t border-border even:bg-sunken/40 ${draft.id === r.id ? "outline outline-2 outline-primary" : ""}`} data-petty-row={r.id}>
                <td className="p-2 whitespace-nowrap">{dmy(r.date)}{r.time ? <span className="block text-xs text-muted">{r.time}</span> : null}</td><td className="p-2 break-words">{r.description || (r.kind === "RECEIVED" ? "Cash received" : r.kind==="RETURNED"?"Cash returned":"Expense")}</td><td className="p-2 text-xs text-muted">{r.expenseLabel}</td><td className="p-2 text-xs text-muted break-all">{r.calcText}</td>
                <td className="p-2 text-right tabular-nums">{r.received ? num(r.received) : ""}</td><td className="p-2 text-right tabular-nums">{r.paid ? num(r.paid) : ""}</td>
                <td className={`p-2 text-right tabular-nums ${r.balance < 0 ? "text-danger" : ""}`}>{num(r.balance)}</td>
                <td className="p-1"><div className="flex items-center justify-end gap-1 whitespace-nowrap">{r.kind === "PAID" && r.postId && <span className="text-xs text-muted" title={r.jvNo || "Expense posted"}>Posted {r.jvNo}</span>}{r.purchaseId && <Button variant="ghost" aria-label={`Open purchase bill ${r.billNumber || ""}`.trim()} title="Open the purchase bill" onClick={() => void openBill(r.purchaseId as string)}>Open bill</Button>}{r.purchaseId && !locked && !r.postId && can("purchases", "delete") && <Button variant="ghost" aria-label={`Delete purchase bill ${r.billNumber || ""}`.trim()} title="Delete the purchase bill and its payment" disabled={busy} onClick={() => void deleteBill(r)}><Trash2 size={14} /></Button>}{cohRowAction(r)}{exportedAction(r)}{!locked && !r.purchaseId && !r.postId && !r.cohSentAt && (confirmId === r.id
                  ? <><Button variant="ghost" aria-label="Confirm delete" onClick={() => void remove(r.id)}>Yes</Button><Button variant="ghost" onClick={() => setConfirmId("")}>No</Button></>
                  : <><Button variant="ghost" aria-label={`Edit entry of ${r.date}`} onClick={() => edit(r)}><Pencil size={14} /></Button><Button variant="ghost" aria-label={`Delete entry of ${r.date}`} onClick={() => setConfirmId(r.id)}><Trash2 size={14} /></Button></>)}</div></td>
              </tr>)}
              {!(data?.rows || []).length && <tr className="border-t border-border"><td className="p-4 text-center text-muted" colSpan={8}>No entries in {monthLabel(month)} yet. Choose New entry to start.</td></tr>}
            </tbody>
          </table></div>}</>}
        {(!phone || posted) && <div className={`flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm ${posted ? "border-border bg-sunken" : "border-border"}`} role="status">
          {posted ? <><b>Posted {posted.jvNo}</b><span>{`${monthLabel(month)} is locked. Delete the post to change it.`}</span>{!phone && can("journals", "delete") && <Button variant="secondary" className="text-danger" disabled={busy} onClick={() => setUndoOpen(true)}>Delete post</Button>}</>
            : data && <><span className="text-xs text-muted">Transfers post immediately. Expenses post when you save the journal.</span>
              {canPost && <Button variant="secondary" className="ml-auto" disabled={busy || !petty} onClick={() => { setPostRange(undefined); setPostOpen(true); }}>Review month · All people</Button>}</>}
          {petty && !phone && <label className="flex basis-full items-center gap-2 text-xs text-muted">Petty cash account
            <span className="min-w-56 text-fg"><SearchSelect items={cashChoices.map((a) => ({ ...a, id: a.code }))} value={petty.code} disabled={busy} getLabel={(a) => `${a.code} · ${a.name}`} getCode={(a) => a.code} placeholder="Petty cash account" onChange={(code) => void choosePetty(code)} /></span></label>}
        </div>}
        {phone && !locked && person.active && <div className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-30 flex gap-2 border-t border-border bg-surface p-2" data-petty-actionbar="">
          <Button className="min-h-12 flex-1 text-base" aria-label="Spent, new entry" disabled={busy || !data} onClick={() => phoneEntry("PAID")}><span aria-hidden="true">−</span>Spent</Button>
          <Button variant="secondary" className="min-h-12 flex-1 text-base" aria-label="Received, new entry" disabled={busy || !data} onClick={() => phoneEntry("RECEIVED")}><span aria-hidden="true">+</span>Received</Button>
          {features.mobile && features.receipts && <label className="grid min-h-12 w-12 shrink-0 cursor-pointer place-items-center rounded-md border border-border-strong" aria-label="Photograph receipt">
            <Camera size={22} aria-hidden="true" />
            <input type="file" className="sr-only" capture="environment" accept="image/jpeg,image/png" disabled={!data||busy}
              onChange={async e=>{
                const photo=e.target.files?.[0]; e.target.value="";
                if(!photo)return;
                newEntry();setBusy(true);
                try{const receipt=await prepareReceipt(photo,!!features.compress);setDraft(d=>({...d,receipt}));}
                catch(error){setErr(message(error));}finally{setBusy(false);}
              }}/>
          </label>}
        </div>}
      </>}
    </section>
    {entryOpen && <FormDialog title={`${editing ? "Edit entry" : "New entry"} · ${recipient?.name || ""}`} busy={busy} onClose={() => void closeEntryAsk()}
      footer={<>{!phone && <p className="mr-auto min-w-0 text-sm" data-petty-savebar="">{missing ? <b className="text-warn" data-petty-why="">{missing}</b> : <>{draft.kind === "PAID" ? "Spent" : draft.kind === "RECEIVED" ? "Received" : "Returned"} <b className="tabular-nums">{num(total)}</b>{draft.kind === "PAID" ? (draft.lines.length > 1 ? ` on ${draft.lines.length} expenses` : spendAccounts.find((a) => a.code === draft.expense) ? ` on ${spendAccounts.find((a) => a.code === draft.expense)?.name}` : "") : ""} · balance after: <b className={`tabular-nums ${after < 0 ? "text-danger" : "text-primary"}`}>{num(after)}</b>{after < 0 && <span className="block text-danger">This would leave a negative cash balance.</span>}</>}</p>}
        {phone && <p className="w-full text-center text-sm" data-petty-savebar="">{missing ? <b>{missing}</b> : <>Balance after saving: <b className={after < 0 ? "text-danger" : "text-primary"}>{activeCurrency()} {num(after)}</b>{after < 0 ? <span className="block text-danger">This would leave a negative cash balance.</span> : null}</>}</p>}
        <Button variant="ghost" disabled={busy} onClick={() => void closeEntryAsk()}>Cancel</Button>
        {!editing && <Button variant="secondary" className={phone ? "min-h-12 flex-1" : ""} disabled={!ready || busy} onClick={() => void save(true)}>Save &amp; add another</Button>}
        <Button className={phone ? "min-h-12 flex-1" : ""} disabled={!ready || busy} onClick={() => void save()}>{editing ? "Update entry" : "Save entry"}</Button></>}>
      <div data-petty-entry="" className="space-y-3" onKeyDown={e => { if (e.ctrlKey && e.key === "Enter" && !split) { e.preventDefault(); void save(); } }}>
        {err && <Alert tone="danger">{err}</Alert>}{ok && !err && <Alert tone="success">{ok}</Alert>}
        {locked && <Alert tone="danger">This month is locked.</Alert>}
        {features.scan && !editing && draft.kind==="PAID" && can("journals","add") &&
          <BillScanButton target="expense" disabled={busy||!!draft.amount||!!draft.description||!!draft.lines.length} onApply={scan=>{
            const amount=Number(scan.total);
            if(!Number.isFinite(amount)||amount<=0)throw new Error("Review the receipt total.");
            if(!scan.date.startsWith(month+"-"))throw new Error("Choose the receipt month on the sheet first.");
            const codes=new Set(scan.lines.map(l=>uniqueScanMatch(expenses,l.description)?.code));
            const expense=codes.size===1 ? [...codes][0]||"" : "";
            const description=[scan.vendor,scan.reference,...scan.lines.map(l=>l.description)].filter(Boolean).join(" · ").slice(0,500);
            setDraft(d=>({...d,expense,description,date:scan.date,amount:money(amount),calc:""}));
            setOk((expense?"Review the suggested expense account.":"Choose an expense account.")+
              (Number(scan.tax)>0?" Use Create purchase bill to record recoverable tax.":" Review the total before saving."));
          }}/>}
        {draft.receipt && <p className="text-sm text-primary">Receipt attached to draft</p>}
        {form}
        {features.duplicates&&err.includes("duplicate")&&<label className="flex gap-2 text-sm"><input type="checkbox" checked={!!draft.confirmed} onChange={e=>setDraft({...draft,confirmed:e.target.checked})}/>I checked this is a separate payment</label>}
        {features.link&&draft.purchaseBill&&usesExpenseAccounts&&can("purchases","view")&&<BillPicker month={month} personId={personId} amount={total} value={draft.linkId||""} onChange={(id,bill)=>setDraft({...draft,linkId:id,billNumber:bill})}/>}
        {features.receipts&&draft.kind==="PAID"&&<Field label={previous?.receiptFile?"Replace receipt":"Attach receipt · JPEG, PNG or PDF up to 3 MB"}>
          <input type="file" accept="image/jpeg,image/png,application/pdf" disabled={busy} onChange={e=>{
            const selected=e.target.files?.[0];
            if(!selected)return;
            setBusy(true);
            void prepareReceipt(selected,!!features.compress).then(receipt=>setDraft(d=>({...d,receipt}))).catch(e=>setErr(message(e))).finally(()=>setBusy(false));
          }}/>
        </Field>}
        {usesExpenseAccounts && draft.purchaseBill && !draft.linkId && can("purchases", "add") && <div className="space-y-2">
          <p className="text-xs">For recoverable tax, enter supplier tax details and tax-inclusive lines in Purchases. New expenses stay in the month until the paid bill is saved.</p>
          <Button variant="secondary" disabled={busy || !ready || !petty} onClick={() => void save(false, true)}>Create purchase bill</Button>
          <p className="text-xs text-muted">{petty
            ? `Saves this expense and opens a new bill paid from ${petty.code} · ${petty.name}. Check the amount and tax before saving.`
            : "Choose a Petty cash account first."}</p>
        </div>}
      </div>
    </FormDialog>}
    {actionRow && <EntryActions row={actionRow} lineName={(code) => spendAccounts.find((a) => a.code === code)?.name || code} locked={locked} busy={busy} num={num} canCopy={!locked && !!person?.active} onClose={() => setActionRow(null)}
      onEdit={(r) => { setActionRow(null); edit(r); }} onCopy={(r) => { setActionRow(null); copyRow(r); }} onDelete={(r) => { setActionRow(null); void remove(r.id); }}
      onOpenBill={(id) => void openBill(id)} onDeleteBill={can("purchases", "delete") ? (r) => { setActionRow(null); void deleteBill(r); } : undefined} />}
    {personDialog && <PersonDialog canPostOpening={!!features.opening} value={personDialog} busy={busy} onClose={() => setPersonDialog(null)} onSave={async (v) => {
      setBusy(true); setErr("");
      try { const r = await savePettyPerson({ data: { id: v.id || undefined, name: v.name, opening: v.opening === "" ? 0 : Number(v.opening), openingDate: v.openingDate, active: v.active } }); setPersonDialog(null); setPersonId(r.id); await refresh(); }
      catch (e) { setErr(message(e)); } finally { setBusy(false); }
    }} />}
    {exported && <FormDialog title={exported.kind === "RETURNED" ? "Delete exported cash return?" : "Delete exported handover?"} busy={busy} onClose={() => setExported(null)}
      footer={<><Button variant="secondary" disabled={busy} onClick={() => setExported(null)}>Cancel</Button>
        <Button disabled={busy || !corrected || reason.trim().length < 3} onClick={() => void removeExported()}>Delete fully</Button></>}>
      <p className="font-semibold">{person?.name} · {dmy(exported.date)} · {activeCurrency()} {num(exported.amount)}</p>
      <p>{exported.jvNo} · {exported.expenseLabel} · {exported.description}</p>
      <p className="my-3">This removes the entry from the person's sheet and deletes its journal fully (no reversal is kept). SJMR cannot change the exported Excel row. Correct the matching row in COH Excel first.</p>
      <Field label="Reason for deletion"><Input value={reason} maxLength={300} onChange={e => setReason(e.target.value)} /></Field>
      <label className="mt-3 flex gap-2"><input type="checkbox" checked={corrected} onChange={e => setCorrected(e.target.checked)} />I corrected the matching row in COH Excel.</label>
      {deleteError && <Alert tone="danger">{deleteError}</Alert>}
    </FormDialog>}
    {split && <SplitDialog total={draft.kind === "PAID" ? total : 0} initial={split} accounts={spendAccounts} groups={groups} onClose={() => setSplit(null)} onDone={(lines, sum) => {
      setDraft((d) => ({ ...d, kind: "PAID", amount: sum, lines, expense: lines[0]?.code || d.expense, calc: combinedCalc(lines) })); setSplit(null);
    }} />}
    {postOpen && person && <PostDialog personId={person.id} month={month} range={postRange} setRange={setPostRange} onOpenBill={(id) => void openBill(id)} onEdit={row => {
      setPostOpen(false);
      setReturnToReview(true);
      setPersonId(row.personId);
      edit(row);
    }} onClose={() => setPostOpen(false)} onDone={() => { setPostOpen(false); setOk("The journal is ready in Journals. Review it there and post it."); }} />}
    {undoOpen && posted && <UndoDialog jvNo={posted.jvNo} busy={busy} onClose={() => setUndoOpen(false)} onUndo={(reason) => void undo(reason)} />}
  </div>;
}

type ExpenseChoice = { code: string; name: string };
type RowT = {revision?:string;excluded?:string; purchaseId?:string; purchaseBill?: boolean; billNumber?: string; time: string; fromAccount: string; voucherId: string; jvNo: string; cohSentAt: string; id: string; date: string; kind: "RECEIVED" | "PAID" | "RETURNED"; description: string; amount: number; calc: string; calcText: string; expenseLabel: string; lines: PettyLine[]; postId: string; received: number; paid: number; balance: number };

function Tile({ label, value, strong, neg }: { label: string; value: string; strong?: boolean; neg?: boolean }) {
  return <div className={`rounded-lg border px-3 py-2 ${strong ? "border-primary/50 bg-sunken" : "border-border"}`}><div className="text-xs text-muted">{label}</div><div className={`tabular-nums ${strong ? "text-xl font-bold" : "text-base font-semibold"} ${neg ? "text-danger" : ""}`}>{value}</div></div>;
}

/** The entry form (Fix 788): one Amount box, with the Received / Paid switch above it. Shared by the desktop drawer and phone dialog. */
function EntryForm({ returns, expenses, draft, setDraft, setAmount, accounts, usesExpenseAccounts, recent, people, fromChoices, defaultFrom, personId, cohBox, disabled, groups, onGroup, onOpenGroups, onSplit, canExclude }: {
  returns:boolean; expenses: ExpenseChoice[]; draft: Draft; setDraft: (f: (d: Draft) => Draft) => void; setAmount: (a: number) => void; accounts: ExpenseChoice[]; usesExpenseAccounts: boolean; recent: ExpenseChoice[]; people: Array<{ id: string; name: string }>; fromChoices: ExpenseChoice[]; defaultFrom: string; personId: string; cohBox: React.ReactNode; disabled: boolean;
  groups: Array<{ id: string; name: string; rememberAmounts: boolean; items: Array<{ code: string; amount: number; narration?: string }> }>; onGroup: (lines: PettyLine[]) => void; onOpenGroups: () => void; onSplit: () => void; canExclude: boolean;
}) {
  const box = useRef<HTMLDivElement>(null), phone = useIsPhone();
  const split = draft.lines.length > 1;
  const received = draft.kind !== "PAID";
  const choosingAccount = !draft.expense && draft.lines.length === 0;
  const [picking, setPicking] = useState(false), [elsewhere, setElsewhere] = useState(!!draft.excluded);
  const groupLines = (g: (typeof groups)[number]) => g.items.map((i) => ({ code: i.code, amount: g.rememberAmounts ? i.amount : 0, calc: "", ...(i.narration?.trim() ? { note: i.narration.trim() } : {}) }));
  const billBox = !received && (choosingAccount || usesExpenseAccounts || draft.purchaseBill) && <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
      <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={!!draft.purchaseBill}
        onChange={e => setDraft(d => ({ ...d,linkId:"", purchaseBill: e.target.checked }))}/>
        Entered as a purchase bill (not in the monthly journal)</label>
      {draft.purchaseBill && <>
        <Field label="Bill number (optional)"><Input aria-label="Bill number" maxLength={100} value={draft.billNumber || ""}
          onChange={e => setDraft(d => ({ ...d, billNumber: e.target.value }))}/></Field>
        <p className="text-xs text-muted">Pay the bill from the Petty cash account in Purchases. This entire entry reduces the person’s balance, including all split lines.</p>
      </>}
    </div>;
  /** Fix 812: the phone form is short: type, amount, what for, account, date. Time, purchase bill and groups fold under More options. */
  if (phone) {
    const chip = (on: boolean) => `min-h-11 shrink-0 rounded-full px-3.5 text-sm ${on ? "border-2 border-primary bg-sunken font-semibold text-primary" : "border border-border"}`;
    const kinds: Array<[Draft["kind"], string]> = [["PAID", "Spent"], ["RECEIVED", "Received"], ...(returns ? [["RETURNED", "Returned"] as [Draft["kind"], string]] : [])];
    return <div ref={box} className="space-y-4 sjmr-petty-stack" data-petty-phone-form="">
      <div role="group" aria-label="Entry type" className="flex rounded-full bg-sunken p-1">{kinds.map(([kind, title]) => <button key={kind} type="button" disabled={disabled} aria-pressed={draft.kind === kind} data-petty-kind={kind}
        className={`min-h-11 flex-1 rounded-full text-sm ${draft.kind === kind ? "bg-surface font-semibold text-fg shadow-sm" : "text-muted"}`}
        onClick={() => setDraft((d) => (d.kind === kind ? d : { ...d, kind, personId: "", lines: [] }))}>{title}</button>)}</div>
      <Field label="Amount · type sums like 10+20">
        {draft.calc && <div className="pb-1 text-sm tabular-nums text-muted" data-petty-calc-line="">{draft.calc}</div>}
        <CalculatorAmount large preview numeric label="Amount" value={draft.amount} onChange={setAmount} onExpression={(x) => setDraft((d) => ({ ...d, calc: x }))} onNext={() => box.current?.querySelector<HTMLInputElement>('input[aria-label="Description"]')?.focus()} />
      </Field>
      <Field label="What for?"><Input aria-label="Description" className="min-h-12 text-base" value={draft.description} maxLength={300} placeholder="Optional" onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))} disabled={disabled} /></Field>
      {received ? <div className="space-y-3">
        <Field label={draft.kind==="RETURNED"?"Return to cash or bank":"Money from (cash or bank account)"}><SearchSelect items={fromChoices.map((a) => ({ ...a, id: a.code }))} value={draft.from || defaultFrom} getLabel={(a) => `${a.code} · ${a.name}`} getCode={(a) => a.code} placeholder={draft.kind==="RETURNED"?"Return to":"Money from (cash or bank)"} onChange={(code) => setDraft((d) => ({ ...d, from: code }))} /></Field>
        {draft.kind==="RECEIVED"&&<Field label="Employee (to find it later)"><SearchSelect items={people.map((a) => ({ ...a, id: a.id }))} value={draft.personId || personId} getLabel={(a) => a.name} getCode={(a) => a.name} placeholder="Employee" onChange={(id) => setDraft((d) => ({ ...d, personId: id }))} /></Field>}
        {cohBox}
      </div> : <Field label="Account">
        {split ? <Button variant="secondary" className="w-full justify-between" onClick={onSplit}>Split into {draft.lines.length} expenses<span className="text-muted">Change ›</span></Button>
          : <div className="space-y-2">
            <AccountField value={draft.expense} accounts={accounts} placeholder="Choose the account" disabled={disabled} onOpen={() => setPicking(true)} />
            {recent.some((e) => e.code !== draft.expense) && <div className="flex gap-2 overflow-x-auto">{recent.filter((e) => e.code !== draft.expense).slice(0, 3).map((e) => <button key={e.code} type="button" disabled={disabled} className={chip(false)} onClick={() => setDraft((d) => ({ ...d, expense: e.code }))}>{e.name}</button>)}</div>}
            <div className="flex flex-wrap gap-1"><Button variant="ghost" className="text-primary" disabled={disabled} onClick={onSplit}>Split across accounts</Button>{groups.length > 0 && <Button variant="ghost" className="text-primary" disabled={disabled} onClick={() => setPicking(true)}>Use a group</Button>}</div>
          </div>}
      </Field>}
      <Field label="Date"><div className="flex items-center gap-2">
        <button type="button" disabled={disabled} aria-pressed={draft.date === daysAgo(0)} className={chip(draft.date === daysAgo(0))} onClick={() => setDraft((d) => ({ ...d, date: daysAgo(0) }))}>Today</button>
        <button type="button" disabled={disabled} aria-pressed={draft.date === daysAgo(1)} className={chip(draft.date === daysAgo(1))} onClick={() => setDraft((d) => ({ ...d, date: daysAgo(1) }))}>Yesterday</button>
        <Input type="date" aria-label="Date" className="min-h-11 min-w-0 flex-1" value={draft.date} onChange={(e) => setDraft((d) => ({ ...d, date: e.target.value }))} disabled={disabled} />
      </div></Field>
      <details className="rounded-xl border border-border px-3" data-petty-more-options="">
        <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-2"><span><span className="block text-sm font-semibold">More options</span><span className="block text-xs text-muted">Time {draft.time || "—"}{received ? "" : ", purchase bill, groups"}</span></span><span aria-hidden="true" className="text-muted">›</span></summary>
        <div className="space-y-3 pb-3">
          <div className="flex items-center gap-2"><Input type="time" aria-label="Time" value={draft.time} onChange={(e) => setDraft((d) => ({ ...d, time: e.target.value }))} disabled={disabled} className="min-h-11 w-36" />
            <Button variant="secondary" disabled={disabled} onClick={() => setDraft((d) => ({ ...d, time: nowHM() }))}>Now</Button></div>
          {billBox}
          {!received && <Button variant="ghost" className="text-primary" onClick={onOpenGroups}>Manage groups</Button>}
        </div>
      </details>
      {picking && <PhoneAccountPicker accounts={accounts} expenses={expenses} recent={recent} groups={groups} value={draft.expense}
        onPick={(code) => { setDraft((d) => ({ ...d, expense: code })); setPicking(false); }}
        onGroup={(id) => { const g = groups.find((x) => x.id === id); setPicking(false); if (g) onGroup(groupLines(g)); }} onClose={() => setPicking(false)} />}
    </div>;
  }
  /** Fix 822: PC New entry. 1 account, 2 what and how much (the amount is the tinted box, the typed sum under it), 3 when, 4 how it is recorded. */
  const recordAs: "normal" | "bill" | "else" = draft.purchaseBill ? "bill" : elsewhere || !!draft.excluded ? "else" : "normal";
  const billOption = !received && (choosingAccount || usesExpenseAccounts || draft.purchaseBill);
  const step = (n: number, title: string) => <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-muted"><span className="grid h-5 w-5 place-items-center rounded-full bg-primary text-[11px] text-primary-fg">{n}</span>{title}</div>;
  const option = (value: typeof recordAs, title: string, note: string, extra?: React.ReactNode) => <label className={`flex items-start gap-2 rounded-lg border p-2.5 text-sm ${recordAs === value ? "border-2 border-primary bg-primary/5" : "border-border"}`} data-petty-record={value}>
    <input type="radio" name="petty-record" className="mt-0.5 h-4 w-4" checked={recordAs === value} disabled={disabled} onChange={() => {
      setElsewhere(value === "else");
      setDraft((d) => ({ ...d, purchaseBill: value === "bill", linkId: value === "bill" ? d.linkId : "", excluded: value === "else" ? d.excluded : "" }));
    }} />
    <span className="min-w-0 flex-1"><span className={recordAs === value ? "font-semibold" : ""}>{title}</span>{recordAs === value && <span className="block text-xs text-muted">{note}</span>}{recordAs === value && extra}</span>
  </label>;
  return <div ref={box} className="space-y-4 sjmr-petty-stack">
    <div role="group" aria-label="Entry type" className="flex rounded-full bg-sunken p-1">{([["PAID", "Money spent"], ["RECEIVED", "Money received"], ...(returns ? [["RETURNED", "Money returned"]] : [])] as Array<["PAID" | "RECEIVED" | "RETURNED", string]>).map(([kind, title]) => <button key={kind} type="button" disabled={disabled} aria-pressed={draft.kind === kind} data-petty-kind={kind}
      className={`min-h-10 flex-1 rounded-full text-sm ${draft.kind === kind ? "bg-surface font-semibold text-fg shadow-sm" : "text-muted"}`}
      onClick={() => setDraft((d) => (d.kind === kind ? d : { ...d, kind, personId: "", lines: [] }))}>{title}</button>)}</div>
    <div className="space-y-2">{step(1, received ? (draft.kind === "RETURNED" ? "Returned to" : "Money from") : split ? "Expense accounts · split" : "Expense account")}
      {received ? <div className="space-y-3">
        <Field label={draft.kind==="RETURNED"?"Return to cash or bank":"Money from (cash or bank account)"}><SearchSelect items={fromChoices.map((a) => ({ ...a, id: a.code }))} value={draft.from || defaultFrom} getLabel={(a) => `${a.code} · ${a.name}`} getCode={(a) => a.code} placeholder={draft.kind==="RETURNED"?"Return to":"Money from (cash or bank)"} onChange={(code) => setDraft((d) => ({ ...d, from: code }))} /></Field>
        {draft.kind==="RECEIVED"&&<Field label="Employee (to find it later)"><SearchSelect items={people.map((a) => ({ ...a, id: a.id }))} value={draft.personId || personId} getLabel={(a) => a.name} getCode={(a) => a.name} placeholder="Employee" onChange={(id) => setDraft((d) => ({ ...d, personId: id }))} /></Field>}
      </div> : split ? <div className="overflow-hidden rounded-lg border border-border" data-petty-split-summary="">
        <div className="flex items-center justify-between gap-2 bg-sunken px-3 py-2"><b className="text-sm">Split into {draft.lines.length} expenses</b><Button variant="secondary" className="min-h-9" disabled={disabled} onClick={onSplit}>Change split</Button></div>
        {draft.lines.map((l, i) => <div key={i} className="flex justify-between gap-3 border-t border-border px-3 py-1.5 text-sm"><span className="min-w-0 truncate">{accounts.find((a) => a.code === l.code)?.name || l.code} <span className="text-xs text-muted">{l.code}{l.note ? ` · ${l.note}` : ""}</span></span><b className="tabular-nums">{num(l.amount)}</b></div>)}
        <div className="flex justify-between border-t border-border-strong px-3 py-1.5 text-sm font-bold"><span>Total</span><span className="tabular-nums">{num(money(draft.lines.reduce((t, l) => t + l.amount, 0)))}</span></div>
      </div> : <div className="space-y-2">
        <Field label="Posting account"><SearchSelect items={accounts.map((a) => ({ ...a, id: a.code }))} value={draft.expense} getLabel={(a) => `${a.code} · ${a.name}`} getCode={(a) => a.code} placeholder="Choose the account" onChange={(code) => setDraft((d) => ({ ...d, expense: code }))} /></Field>
        {recent.length > 0 && <div className="flex flex-wrap items-center gap-1 text-xs"><span className="text-muted">Recent:</span>{recent.map((e) => <button key={e.code} type="button" disabled={disabled} className={`rounded-full border px-2.5 py-1 ${draft.expense === e.code ? "border-primary bg-primary/10 font-semibold" : "border-border"}`} onClick={() => setDraft((d) => ({ ...d, expense: e.code }))}>{e.name}</button>)}</div>}
        <div className="flex flex-wrap items-center gap-2 text-sm"><Button variant="secondary" className="min-h-9" disabled={disabled} onClick={onSplit}>Split across accounts</Button>
          {groups.length > 0 && <span className="text-muted">Use a group:</span>}{groups.map((g) => <Button key={g.id} variant="secondary" className="min-h-9" disabled={disabled} onClick={() => onGroup(groupLines(g))}>{g.name} · {g.items.length}</Button>)}
          <button type="button" className="text-primary underline" onClick={onOpenGroups}>Manage groups</button></div>
      </div>}
    </div>
    <div className="space-y-2">{step(2, "What and how much")}
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-48 flex-1"><Field label="What was it for? · optional"><Input aria-label="Description" value={draft.description} maxLength={300} placeholder="Optional" onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))} disabled={disabled} className="min-h-12" /></Field></div>
        <div className="w-56" data-petty-amount=""><Field label="Amount · sums like 10+20">
          <div className={split ? "[&_input]:bg-sunken" : "[&_input]:border-2 [&_input]:border-primary [&_input]:bg-primary/10 [&_input]:text-xl [&_input]:font-bold"}>
            <CalculatorAmount large preview label="Amount" value={draft.amount} onChange={setAmount} onExpression={(x) => setDraft((d) => ({ ...d, calc: x }))} onNext={() => box.current?.querySelector<HTMLInputElement>('input[aria-label="Description"]')?.focus()} />
          </div></Field>
          {split ? <span className="block text-right text-xs text-muted">The total of the split</span> : draft.calc && <span className="block text-right text-xs tabular-nums text-muted" data-petty-calc-line="">{draft.calc.replace(/\*/g, "×").replace(/\//g, "÷")} · the sum is kept</span>}</div>
      </div>
    </div>
    <div className="space-y-2">{step(3, "When")}
      <div className="flex flex-wrap items-center gap-2">
        <Input type="date" aria-label="Date" className="w-40" value={draft.date} onChange={(e) => setDraft((d) => ({ ...d, date: e.target.value }))} disabled={disabled} />
        <button type="button" className="rounded-full border border-border px-3 py-1 text-xs" disabled={disabled} onClick={() => setDraft((d) => ({ ...d, date: daysAgo(0) }))}>Today</button>
        <button type="button" className="rounded-full border border-border px-3 py-1 text-xs" disabled={disabled} onClick={() => setDraft((d) => ({ ...d, date: daysAgo(1) }))}>Yesterday</button>
        <span className="flex-1" />
        <Input type="time" aria-label="Time" value={draft.time} onChange={(e) => setDraft((d) => ({ ...d, time: e.target.value }))} disabled={disabled} className="w-32" />
        <button type="button" className="rounded-full border border-border px-3 py-1 text-xs" disabled={disabled} onClick={() => setDraft((d) => ({ ...d, time: nowHM() }))}>Now</button>
      </div>
    </div>
    {!received && (billOption || canExclude) && <div className="space-y-2" role="radiogroup" aria-label="How it is recorded">{step(4, "How it is recorded")}
      {option("normal", "In this month's petty cash journal", "Normal. Posted with the month's expenses.")}
      {billOption && option("bill", "Entered as a purchase bill (not in the monthly journal)", "Pay the bill from the Petty cash account in Purchases. The whole entry, all split lines too, reduces the person's balance.",
        <Input aria-label="Bill number" placeholder="Bill number · optional" maxLength={100} value={draft.billNumber || ""} onChange={e => setDraft(d => ({ ...d, billNumber: e.target.value }))} className="mt-1 max-w-64" />)}
      {canExclude && option("else", "Already posted elsewhere (not in the monthly journal)", "Type the journal or voucher reference. Left blank, the entry stays in the monthly journal.",
        <Input aria-label="Already posted reference" placeholder="Journal or voucher reference" maxLength={200} value={draft.excluded || ""} onChange={e => setDraft(d => ({ ...d, excluded: e.target.value }))} className="mt-1 max-w-64" />)}
    </div>}
    {cohBox}
    <p className="text-xs text-muted" data-petty-hint="">Ctrl+Enter saves this entry.</p>
  </div>;
}

/** Fix 842: what the opening balance means for the books: a note only, waiting to be posted, or posted. */
export function openingNote(v: { opening: string; openingVoucher?: string }, canPost: boolean): string {
  if (v.openingVoucher) return "Opening already posted. The balance and date are locked.";
  if (!(Number(v.opening) > 0)) return "No opening balance.";
  return canPost
    ? "Not in the books yet: set the opening date, then post it from that month (Post opening). Saving the person does not post a journal."
    : "Note only: this opening balance is not in the books, so the Petty cash account will differ from the sheets by this amount. An administrator can turn on \u201cPost opening balances\u201d in Options to post it.";
}

function PersonDialog({ value, busy, onClose, onSave, canPostOpening = false }: { canPostOpening?: boolean; value: { id: string; name: string; opening: string; openingDate: string; openingVoucher?: string; active: boolean }; busy: boolean; onClose: () => void; onSave: (v: { id: string; name: string; opening: string; openingDate: string; openingVoucher?: string; active: boolean }) => void }) {
  const [v, setV] = useState(value);
  return <FormDialog title={v.id ? "Edit person" : "Add person"} busy={busy} onClose={onClose} footer={<><Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={busy || !v.name.trim()} onClick={() => onSave(v)}>{v.id ? "Save" : "Create"}</Button></>}>
    <div className="space-y-3">
      <p className="text-sm text-muted">A petty cash sheet is notes only. Nothing is created in the company chart of accounts.</p>
      <Field label="Name"><Input value={v.name} maxLength={80} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
      <Field label="Opening balance"><Input disabled={!!v.openingVoucher} inputMode="decimal" value={v.opening} placeholder="0.00" onChange={(e) => setV({ ...v, opening: e.target.value })} /></Field>
      <Field label="Opening date"><Input type="date" disabled={!!v.openingVoucher} value={v.openingDate} onChange={e => setV({ ...v, openingDate: e.target.value })} /></Field>
      <p className="text-xs text-muted" data-petty-opening="">{openingNote(v, canPostOpening)}</p>
      {v.id && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />Active</label>}
    </div>
  </FormDialog>;
}

function SplitDialog({ total, initial, accounts, groups, onClose, onDone }: {
  total: number; initial: PettyLine[]; accounts: ExpenseChoice[]; groups: Array<{ id: string; name: string; rememberAmounts: boolean; items: Array<{ code: string; amount: number; narration?: string }> }>; onClose: () => void; onDone: (lines: PettyLine[], total: number) => void;
}) {
  const phone = useIsPhone();
  const [lines, setLines] = useState<Array<PettyLine & { key: string }>>(() => (initial.length ? initial : [{ code: "", amount: 0, calc: "" }, { code: "", amount: 0, calc: "" }]).map((l) => ({ ...l, key: nid() })));
  /** Fix 821: on the phone, with no amount typed first, a receipt total can be typed to check the lines against. The PC keeps `total`. */
  const [checkText, setCheckText] = useState("");
  const check = Number(checkText) > 0 ? money(Number(checkText)) : 0, aim = total || check;
  /** Fix 788: a line with 0 (or an empty box) is simply left out, so a group can be added and only the expenses really spent are kept. */
  const filled = lines.filter((l) => Number.isNaN(l.amount) || l.amount > 0);
  const sum = money(filled.reduce((s, l) => s + (Number.isFinite(l.amount) ? l.amount : 0), 0));
  const good = filled.length > 0 && filled.every((l) => !!l.code && Number.isFinite(l.amount) && l.amount > 0) && (aim === 0 || sum === money(aim));
  const left = money(aim - sum);
  const patch = (key: string, p: Partial<PettyLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const restFor = (key: string) => money(aim - filled.filter((l) => l.key !== key).reduce((s, l) => s + (Number.isFinite(l.amount) ? l.amount : 0), 0));
  const emptyCount = lines.length - filled.length;
  const [picking, setPicking] = useState("");
  const [pad, setPad] = useState(""), [lastKey, setLastKey] = useState("");
  const finish = () => onDone(filled.map(({ code, amount, calc, note }) => (note?.trim() ? { code, amount, calc, note: note.trim() } : { code, amount, calc })), sum);
  const addGroup = (g: (typeof groups)[number]) => {
    const added = g.items.map((i) => ({ code: i.code, amount: g.rememberAmounts ? i.amount : 0, calc: "", ...(i.narration?.trim() ? { note: i.narration.trim() } : {}), key: nid() }));
    setUnusedKeys((u) => new Set([...u, ...added.filter((l) => l.code && l.amount === 0).map((l) => l.key)]));
    setLines((ls) => [...ls.filter((l) => l.code || l.amount), ...added]);
  };
  const state = splitCheck(lines, aim);
  const reason = state.kind === "ok" ? `${state.count} ${state.count === 1 ? "expense adds" : "expenses add"} up to ${num(state.sum)}` : state.kind === "none" ? "Give at least one line an amount" : state.kind === "account" ? `Line ${state.line} needs an account` : state.kind === "short" ? `${num(state.amount)} still to split. Put it on a line to finish.` : `${num(state.amount)} more than the amount paid`;
  /** Fix 822: on the PC, lines that were at 0.00 when they came in (from a group) sit under Not used yet; they do not jump while you type. */
  const [unusedKeys, setUnusedKeys] = useState<Set<string>>(() => new Set(lines.filter((l) => l.code && l.amount === 0).map((l) => l.key)));
  const topBar = (big: boolean) => <div className={`space-y-2 rounded-xl border border-border bg-surface p-3 ${big ? "" : "sticky top-0 z-10 -mx-1"}`} data-split-progress="">
    {aim > 0 ? <div className={big ? "grid grid-cols-[repeat(3,minmax(0,1fr))_2fr] items-center gap-4" : "space-y-2"}>
      <div className="grid grid-cols-3 gap-2 [grid-column:span_3]"><div><div className="text-xs text-muted">Amount paid</div><b className={`${big ? "text-xl" : "text-lg"} tabular-nums`}>{num(aim)}</b></div>
        <div><div className="text-xs text-muted">Lines total</div><b className={`${big ? "text-xl" : "text-lg"} tabular-nums`}>{num(sum)}</b></div>
        <div className={big ? "" : "text-right"}><div className="text-xs text-muted">Left to split</div><b className={`${big ? "text-xl" : "text-lg"} tabular-nums ${left === 0 ? "text-success" : "text-warn"}`}>{num(left)}</b></div></div>
      <div className="h-1.5 rounded bg-sunken"><div className="h-1.5 rounded bg-primary" style={{ width: `${Math.min(100, Math.max(0, (sum / aim) * 100))}%` }} /></div>
    </div> : <div className="flex items-end justify-between gap-2"><div><div className="text-xs text-muted">Lines total</div><b className="text-2xl tabular-nums">{num(sum)}</b></div><span className="max-w-44 text-right text-sm text-muted">This becomes the amount paid</span></div>}
    {total === 0 && <label className="flex items-center gap-2 text-sm"><span className="flex-1">Have a receipt total? Type it to check</span>
      <Input inputMode="decimal" aria-label="Receipt total to check" placeholder="Amount paid" className="w-32 text-right" value={checkText} maxLength={20} onChange={(e) => setCheckText(e.target.value.replace(/[^\d.]/g, ""))} /></label>}
  </div>;
  if (phone) {
    /** Fix 821: phone Split by expense. Lines with an amount (or still needing an account) are cards; group lines left at 0.00 fold into Not used yet. */
    const name = (code: string) => accounts.find((a) => a.code === code)?.name || "";
    const used = lines.map((l, i) => ({ l, i })).filter(({ l }) => lineState(l) !== "unused");
    const unused = lines.map((l, i) => ({ l, i })).filter(({ l }) => lineState(l) === "unused");
    const padLine = lines.find((l) => l.key === pad);
    const nextKey = (key: string) => { const at = lines.findIndex((l) => l.key === key); return lines[at + 1]?.key || ""; };
    return <FormDialog title={total ? `Split ${num(total)} by expense` : "Split by expense"} onClose={onClose} footer={<>
      <p className={`w-full text-center text-sm font-semibold ${state.kind === "ok" ? "text-success" : state.kind === "account" ? "text-danger" : "text-warn"}`} data-split-reason="">{reason}</p>
      <Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!good} onClick={finish}>{good ? `Done · ${num(sum)}` : "Done"}</Button></>}>
      <div className="space-y-3" data-petty-split="">
        {topBar(false)}
        {groups.length > 0 && <div className="flex flex-wrap items-center gap-2 text-sm"><span className="text-muted">Add a group:</span>{groups.map((g) => <Button key={g.id} variant="secondary" onClick={() => addGroup(g)}>{g.name}</Button>)}</div>}
        {used.length > 0 && <div className="px-1 text-[13px] font-semibold text-muted">Used · {used.length} {used.length === 1 ? "line" : "lines"}</div>}
        {used.map(({ l, i }) => { const st = lineState(l); return <LineCard key={l.key} data-split-line="" muted={false}
          lead={<LineNumber n={i + 1} on={st === "filled"} />}
          account={<AccountField value={l.code} accounts={accounts} placeholder="Choose an account" onOpen={() => setPicking(l.key)} />}
          remove={<Button variant="ghost" className="w-11 px-0" aria-label={`Remove line ${i + 1}`} disabled={lines.length < 2} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}><Trash2 size={18} /></Button>}
          description={<input aria-label={`Split description ${i + 1}`} value={l.note || ""} maxLength={200} placeholder="Description · optional" onChange={(e) => patch(l.key, { note: e.target.value })} className="h-12 w-full border-0 border-b border-border bg-transparent px-0.5 text-sm text-muted" />}
          amount={<LineAmount label={`Split amount ${i + 1}`} amount={l.amount} state={st} num={num} onOpen={() => setPad(l.key)} />}
          note={st === "noAccount" ? <span className="text-danger">This line needs an account before Done</span> : undefined}
          extra={l.key === lastKey && aim > 0 && left !== 0 && restFor(l.key) > 0 ? <Button variant="secondary" className="ml-9 w-[calc(100%-2.25rem)] border-dashed" onClick={() => patch(l.key, { amount: restFor(l.key), calc: "" })}>Put the {num(left)} left on this line</Button> : undefined} />; })}
        {unused.length > 0 && <div className="space-y-2" data-split-unused="">
          <div className="flex items-center justify-between px-1"><span className="text-[13px] font-semibold text-muted">Not used yet · {unused.length}</span><span className="text-xs text-muted">Left out when you save</span></div>
          {unused.map(({ l, i }) => <div key={l.key} className="flex min-h-13 items-center gap-2 rounded-xl border border-border bg-surface pl-3 pr-1">
            <span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-medium">{name(l.code)}</span>{l.note && <span className="block truncate text-xs text-muted">{l.note}</span>}</span>
            <span className="text-xs tabular-nums text-muted">{l.code}</span>
            <Button variant="secondary" className="min-h-10 border-primary text-primary" aria-label={`Add an amount for ${name(l.code) || `line ${i + 1}`}`} onClick={() => setPad(l.key)}>+ Amount</Button>
          </div>)}
        </div>}
        {picking && <PhoneAccountPicker accounts={accounts} expenses={[]} recent={[]} groups={[]} value={lines.find((l) => l.key === picking)?.code || ""} onPick={(code) => { const l = lines.find((x) => x.key === picking); patch(picking, { code }); setPicking(""); if (l && !(l.amount > 0)) setPad(l.key); }} onClose={() => setPicking("")} />}
        {padLine && <AmountPad key={padLine.key} title={name(padLine.code) || `line ${lines.indexOf(padLine) + 1}`} subtitle={[padLine.note, `Line ${lines.indexOf(padLine) + 1} of ${lines.length}`].filter(Boolean).join(" · ")} amount={padLine.amount} calc={padLine.calc} num={num}
          rest={aim > 0 ? restFor(padLine.key) : undefined}
          onDone={(amount, calc) => { patch(padLine.key, { amount, calc }); setLastKey(padLine.key); setPad(""); }}
          onNext={nextKey(padLine.key) ? (amount, calc) => { patch(padLine.key, { amount, calc }); setLastKey(padLine.key); setPad(nextKey(padLine.key)); } : undefined}
          onClose={() => setPad("")} />}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" className="min-h-12 flex-1 border-dashed" disabled={lines.length >= 30} onClick={() => setLines((ls) => [...ls, { code: "", amount: 0, calc: "", key: nid() }])}><Plus size={15} />Add another line</Button>
          {emptyCount > 0 && lines.length > emptyCount && <Button variant="ghost" onClick={() => setLines((ls) => ls.filter((l) => Number.isNaN(l.amount) || l.amount > 0))}>Remove the {emptyCount} empty {emptyCount === 1 ? "line" : "lines"}</Button>}
        </div>
      </div>
    </FormDialog>;
  }
  /** Fix 822: PC Split by expense. One row per line (number, account, description, amount), the paid / lines / left bar on top, 0.00 group lines under Not used yet. */
  const cols = "grid grid-cols-[2rem_minmax(0,1.1fr)_minmax(0,1fr)_10.5rem_4rem_2.5rem] items-center gap-2 px-2";
  const pcRow = (l: (typeof lines)[number], i: number) => {
    const st = lineState(l), on = st === "filled" || st === "noAccount";
    return <div key={l.key} className={`${cols} py-1.5 ${on ? "" : "opacity-80"}`} data-split-line="">
      <LineNumber n={i + 1} on={st === "filled"} />
      <SearchSelect items={accounts.map((a) => ({ ...a, id: a.code }))} value={l.code} getLabel={(a) => `${a.code} · ${a.name}`} getCode={(a) => a.code} placeholder="Account" onChange={(code) => patch(l.key, { code })} />
      <Input aria-label={`Split description ${i + 1}`} value={l.note || ""} maxLength={200} placeholder="Description · optional" onChange={(e) => patch(l.key, { note: e.target.value })} />
      <div className={on ? "[&_input]:border-2 [&_input]:border-primary [&_input]:bg-primary/10 [&_input]:font-bold" : "[&_input]:border-2 [&_input]:border-dashed [&_input]:border-border-strong"}
        onBlur={() => { if (l.amount > 0 && unusedKeys.has(l.key)) setUnusedKeys((u) => { const next = new Set(u); next.delete(l.key); return next; }); }}>
        <CalculatorAmount label={`Split amount ${i + 1}`} value={l.amount} onChange={(a) => patch(l.key, { amount: a })} onExpression={(x) => patch(l.key, { calc: x })} /></div>
      {aim > 0 ? <Button variant="secondary" className="min-h-9 px-2" aria-label={`Put the rest in line ${i + 1}`} title="Put what is left of the amount here" disabled={!(restFor(l.key) > 0)} onClick={() => patch(l.key, { amount: restFor(l.key), calc: "" })}>Rest</Button> : <span />}
      <Button variant="ghost" className="px-0" aria-label={`Remove line ${i + 1}`} disabled={lines.length < 2} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}><Trash2 size={15} /></Button>
    </div>;
  };
  const rowsUsed = lines.map((l, i) => ({ l, i })).filter(({ l }) => !unusedKeys.has(l.key));
  const rowsUnused = lines.map((l, i) => ({ l, i })).filter(({ l }) => unusedKeys.has(l.key));
  return <FormDialog title={total ? `Split ${num(total)} by expense` : "Split by expense"} onClose={onClose} footer={<>
    <p className={`mr-auto text-sm font-semibold ${state.kind === "ok" ? "text-success" : state.kind === "account" ? "text-danger" : "text-warn"}`} data-split-reason="">{reason}</p>
    <Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!good} onClick={finish}>{good ? `Done · ${num(sum)}` : "Done"}</Button></>}>
    <div className="space-y-3" data-petty-split="">
      {topBar(true)}
      {groups.length > 0 && <div className="flex flex-wrap items-center gap-2 text-sm"><span className="text-muted">Add a group:</span>{groups.map((g) => <Button key={g.id} variant="secondary" onClick={() => addGroup(g)}>{g.name}</Button>)}</div>}
      {/* Fix 823: Enter calculates, a second Enter moves down to the next amount (data-calc-rows); a line given an amount leaves Not used yet when you move on. */}
      <div className="overflow-hidden rounded-lg border border-border bg-surface" data-calc-rows="">
        <div className={`${cols} bg-sunken py-2 text-xs font-semibold text-muted`}><span>#</span><span>Account</span><span>Description · optional</span><span className="text-right">Amount</span><span /><span /></div>
        {rowsUsed.map(({ l, i }) => pcRow(l, i))}
        {rowsUnused.length > 0 && <div className="flex flex-wrap justify-between gap-2 border-y border-border bg-sunken px-3 py-1.5 text-xs" data-split-unused=""><b className="text-muted">Not used yet · {rowsUnused.filter(({ l }) => !(l.amount > 0)).length}</b><span className="text-muted">Lines left at 0.00 are left out when you save. Type an amount to use one.</span></div>}
        {rowsUnused.map(({ l, i }) => pcRow(l, i))}
        <div className="border-t border-border px-3 py-2"><Button variant="secondary" className="border-dashed" disabled={lines.length >= 30} onClick={() => setLines((ls) => [...ls, { code: "", amount: 0, calc: "", key: nid() }])}><Plus size={15} />Add line</Button>
          {emptyCount > 0 && lines.length > emptyCount && <Button variant="ghost" onClick={() => setLines((ls) => ls.filter((l) => Number.isNaN(l.amount) || l.amount > 0))}>Remove the {emptyCount} empty {emptyCount === 1 ? "line" : "lines"}</Button>}</div>
      </div>
    </div>
  </FormDialog>;
}

/** Fix 789: nothing is posted from here. The month's expenses are handed to the Journals screen, filled in; the person checks and saves the journal there. */
function PostDialog({ personId, month, range, setRange, onEdit, onOpenBill, onClose, onDone }: {
  personId: string;
  month: string;
  range?: PettyDateRange;
  setRange: (range?: PettyDateRange) => void;
  onOpenBill: (id: string) => void;
  onEdit: (row: Awaited<ReturnType<typeof previewPettyPost>>["spending"][number]) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const validRange = !range || (isIsoDate(range.from) && isIsoDate(range.to) && range.from <= range.to);
  const preview = useQuery({
    queryKey: ["petty-post", month, range?.from, range?.to],
    queryFn: () => previewPettyPost({ data: { month, range } }),
    enabled: validRange, retry: false, gcTime: 0,
  });
  const [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const p = validRange && !preview.isFetching ? preview.data : undefined;
  const {staff,can}=useApp();
  async function approve(){
    if(!p?.signature||busy)return;
    setBusy(true);setErr("");
    try{
      const pin=await askHiSecPin("Approve these expenses for posting by another user.",staff?.role);
      if(pin===null)return;
      await pettyControl({data:{action:"approve",month,personId,range,reason:p.signature,pin}});
      await preview.refetch();
    }catch(e){setErr(message(e))}finally{setBusy(false)}
  }
  async function open() {
    if (!p || !p.pettyAccount || (range && !p.refNo) || busy) return;
    setBusy(true); setErr("");
    try {
      const period = range ? `${dmy(range.from)} to ${dmy(range.to)}` : monthLabel(month);
      const narration = `Petty cash expenses ${period}`;
      stashJvPrefill({ date: p.date, refNo: p.refNo ?? `PETTY-${month}`, narration, lines: [...p.rows.map((r) => ({ code: r.code, debit: r.total, credit: 0, narration: "Petty cash expenses" })), { code: p.pettyAccount.code, debit: 0, credit: p.total, narration: "Petty cash expenses" }] });
      const problem = await openAppPath("/journals", docWindowKey("Journal", `petty-${month}-${Date.now()}`), "Journals", { separate: true }); // a new window each time: an already open one would not read the prefill
      if (problem) throw new Error(problem);
      onDone();
    } catch (e) { setErr(message(e)); } finally { setBusy(false); }
  }
  const bad = !p || p.problems.length > 0 || !p.pettyAccount || (range && !p.refNo);
  return <FormDialog title={range ? "Review date range · All people" : `Review ${monthLabel(month)} · All people`} busy={busy} onClose={onClose} footer={<><Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={!can("journals","add") || busy || bad || (!!p?.signature&&!p.approved)} onClick={() => void open()}>{busy ? "Opening…" : "Open in Journals"}</Button></>}>
    <div className="space-y-3">
      <Field label="Posting period">
        <Select value={range ? "range" : "month"} onChange={e => {
          setErr("");
          setRange(e.target.value === "range" ? { from: month + "-01", to: monthEnd(month) } : undefined);
        }}>
          <option value="month">Whole month</option>
          <option value="range">Date range</option>
        </Select>
      </Field>
      {range && <div className="grid gap-3 sm:grid-cols-2">
        <Field label="From"><Input type="date" value={range.from} onChange={e => setRange({ ...range, from: e.target.value })} /></Field>
        <Field label="To"><Input type="date" value={range.to} onChange={e => setRange({ ...range, to: e.target.value })} /></Field>
      </div>}
      {!validRange && <p className="text-sm text-muted">Choose a From date on or before the To date.</p>}
      {p?.signature&&(p.approved?<p>Approved by {p.approved} · Another user must post</p>:!can("pettyApprove","view")?<p>Waiting for manager approval.</p>:<Button disabled={busy||bad} onClick={()=>void approve()}>Approve expenses</Button>)}
      {validRange && preview.isFetching && <p className="text-sm text-muted">Loading…</p>}{preview.error && <Alert tone="danger">{message(preview.error)}</Alert>}{err && <Alert tone="danger">{err}</Alert>}
      {p && <>
        {range && !p.refNo && <Alert tone="danger">Reload this form after the program update to post by date range.</Alert>}
        {p.problems.map((x) => <Alert key={x} tone="danger">{x}</Alert>)}
        <div className="grid gap-2 sm:grid-cols-3">
          <Tile label="Total spent" value={num(money(p.total + p.excluded))}/>
          <Tile label="Purchase bills excluded" value={num(p.excluded)}/>
          <Tile label={range ? "Date-range journal" : "Monthly journal"} value={num(p.total)} strong/>
        </div>
        <details className="rounded-lg border border-border p-3 text-sm">
          <summary className="cursor-pointer font-semibold">Review and edit expenses ({p.spending.length})</summary>
          {p.spending.map(row => <div key={row.id} className="flex items-center gap-2 border-t border-border py-2">
            <div className="min-w-0 flex-1 break-words">{row.personName} · {dmy(row.date)} · {row.expense}
              <div className="text-xs text-muted">{row.description}</div>
              {row.excluded&&<b>Excluded · {row.excluded}</b>}
              {row.purchaseBill && <b className="text-primary">Excluded · Purchase bill {row.billNumber}</b>}
            </div>
            <span className="tabular-nums">{num(row.amount)}</span>
            {row.purchaseId && <Button variant="ghost" onClick={() => onOpenBill(row.purchaseId as string)}>Open bill</Button>}
            <Button variant="secondary" disabled={busy || !!row.purchaseId || !!p.posted} onClick={() => onEdit(row)}>Edit</Button>
          </div>)}
        </details>
        <div className="overflow-auto rounded-lg border border-border"><table className="w-full min-w-[480px] text-sm">
          <thead><tr className="bg-sunken text-left text-xs text-muted"><th className="p-2">Account</th>{p.people.map((x) => <th key={x.id} className="p-2 text-right">{x.name}</th>)}<th className="p-2 text-right">Total</th></tr></thead>
          <tbody>{p.rows.map((r) => <tr key={r.code} className="border-t border-border"><td className="p-2">{r.name}</td>{p.people.map((x) => <td key={x.id} className="p-2 text-right tabular-nums">{num(r.perPerson[x.id] || 0)}</td>)}<td className="p-2 text-right font-semibold tabular-nums">{num(r.total)}</td></tr>)}
            <tr className="border-t border-border bg-sunken font-semibold"><td className="p-2">Total</td>{p.people.map((x) => <td key={x.id} className="p-2 text-right tabular-nums">{num(x.total)}</td>)}<td className="p-2 text-right tabular-nums">{num(p.total)}</td></tr></tbody></table></div>
        {p.total > 0 && <p className="text-sm">The journal is dated <b>{dmy(p.date)}</b>: a debit to each account above and one credit ({num(p.total)}) to <b>{p.pettyAccount ? `${p.pettyAccount.code} · ${p.pettyAccount.name}` : "the Petty cash account (not chosen yet)"}</b>.</p>}
        <p className="text-sm text-muted">{range
          ? "Posting this journal locks only the unposted expenses it includes. Other transactions remain available."
          : `Posting this journal locks ${monthLabel(month)} for everyone.`}</p>
      </>}
    </div>
  </FormDialog>;
}

function UndoDialog({ jvNo, busy, onClose, onUndo }: { jvNo: string; busy: boolean; onClose: () => void; onUndo: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return <FormDialog title={`Delete post ${jvNo}`} busy={busy} onClose={onClose} footer={<><Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button><Button variant="danger" disabled={busy || reason.trim().length < 5} onClick={() => onUndo(reason.trim())}>Delete post</Button></>}>
    {/* Fix 825: the month journal is deleted fully, not reversed */}
    <div className="space-y-3" data-petty-delete-post=""><p className="text-sm text-muted">Journal {jvNo} is deleted fully (no reversal kept) and the month opens for changes. Logs keeps a copy and the JV number is not used again. This asks the Hi-Sec PIN.</p>
      <Field label="Reason"><Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></Field></div>
  </FormDialog>;
}
