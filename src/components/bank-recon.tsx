import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AddDialog, BankSheet, ChooseDialog, ImportDialog } from "@/components/bank-recon-dialogs";
import { useIsPhone } from "@/components/phone-list";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { formatAmount } from "@/lib/amount-format";
import { BANK_REASON_MIN, sameAmount } from "@/lib/bank-recon";
import { bankReconPack } from "@/lib/bank-recon-pack";
import { openAppPath } from "@/lib/doc-window";
import { askHiSecPin } from "@/lib/hi-sec";
import { stashJvPrefill } from "@/lib/jv-prefill";
import { saveReportPdf } from "@/lib/pdf-service";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";
import {
  bankReconReport, finishBankRecon, getBankRecon, refuseBankMatch, reopenBankRecon, startBankRecon, tickBank, tickEqualLines, untickBank,
  type BankDoneMonth, type BankEntryView, type BankLineView, type BankReconView, type BankReport,
} from "@/lib/server/bank-recon";
import { pdcDraftJournal } from "@/lib/server/pdc";
import { useApp } from "@/lib/use-app";
import { formatDate, localTodayISO } from "@/lib/utils";

const LAST = "sjmr.bank-recon.account";
const remembered = () => { try { return localStorage.getItem(LAST) || ""; } catch { return ""; } };
const why = (e: unknown) => (e instanceof Error ? e.message : "This could not be saved.");
const DAY = /^\d{4}-\d{2}-\d{2}$/;
type Filter = "all" | "ticked" | "maybe" | "none";
type Dialog = { kind: "import" } | { kind: "finish" } | { kind: "add" | "choose"; line: BankLineView } | { kind: "reopen"; month: BankDoneMonth } | null;

const TAG = "inline-block whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold";
const LOOK = { ticked: "bg-primary/10 text-primary", same: "bg-primary/10 text-primary", maybe: "bg-warn-bg text-warn", none: "bg-danger-bg text-danger" } as const;
/** The end of the month before today: the statement a person usually has in hand. */
const lastMonthEnd = () => { const d = new Date(`${localTodayISO().slice(0, 7)}-01T00:00:00Z`); return new Date(d.getTime() - 86400000).toISOString().slice(0, 10); };
const numberOf = (text: string) => (text.trim() && Number.isFinite(Number(text.replace(/,/g, ""))) ? Number(text.replace(/,/g, "")) : null);
const nameOf = (e: BankEntryView) => [e.no, e.party || e.details, e.chequeNo ? `chq ${e.chequeNo}` : ""].filter(Boolean).join(" · ");

/** Fix 935: one bank account and one statement at a time. The bank's lines on the left, what SJMR has on the right. */
export function BankReconScreen({ wanted }: { wanted: string }) {
  const { settings, staff } = useApp();
  const phone = useIsPhone(), client = useQueryClient();
  const [account, setAccount] = useState(() => wanted || remembered()), [older, setOlder] = useState(false), [filter, setFilter] = useState<Filter>("all");
  const [dialog, setDialog] = useState<Dialog>(null), [msg, setMsg] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const [end, setEnd] = useState(""), [closing, setClosing] = useState(""), [startDate, setStartDate] = useState(""), [startBalance, setStartBalance] = useState(""), [shown, setShown] = useState(200);
  const query = useQuery({ queryKey: ["bank-recon", account, older], queryFn: () => getBankRecon({ data: { account, older, end: lastMonthEnd() } }), placeholderData: (old) => (old?.account?.code === account ? old : undefined) });
  const view = query.data, recon = view?.recon;

  useEffect(() => {
    if (view && !view.account && view.accounts.length && !view.accounts.some((a) => a.code === account)) setAccount(view.accounts[0].code);
  }, [view, account]);
  // the four boxes show what is saved; a new month proposes the end of last month
  const saved = recon ? `${recon.id}|${recon.end}|${recon.closing}|${recon.startDate}|${recon.startBalance}` : view?.account ? `new|${view.account.code}|${view.start.date}|${view.start.balance}` : "";
  const start = view?.start;
  useEffect(() => {
    if (!saved || !start) return;
    setEnd(recon?.end || (start.date && lastMonthEnd() > start.date ? lastMonthEnd() : "")); setClosing(recon ? formatAmount(recon.closing) : "");
    setStartDate(start.date); setStartBalance(formatAmount(start.balance));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the saved values change, never while a box is typed in
  }, [saved]);

  const running = useRef(false);
  async function act(run: () => Promise<unknown>, text: string | ((r: unknown) => string) = "") {
    if (running.current) return;
    running.current = true; setBusy(true); setErr(""); setMsg("");
    try { const r = await run(); setMsg(typeof text === "function" ? text(r) : text); } catch (e) { setErr(why(e)); }
    finally { await client.invalidateQueries({ queryKey: ["bank-recon"] }); running.current = false; setBusy(false); }
  }
  /** The boxes save by themselves when one is left and all are filled. */
  function keepStart() {
    const c = numberOf(closing), s = numberOf(startBalance);
    if (!view?.account || !DAY.test(end) || c === null) return;
    const first = view.start.first;
    if (recon && recon.end === end && sameAmount(recon.closing, c) && (!first || (recon.startDate === startDate && s !== null && sameAmount(recon.startBalance, s)))) return;
    void act(() => startBankRecon({ data: { account, end, closing: c, ...(first && DAY.test(startDate) && s !== null ? { startDate, startBalance: s } : {}) } }));
  }
  const pick = (code: string) => { setAccount(code); setFilter("all"); setMsg(""); setErr(""); setOlder(false); try { localStorage.setItem(LAST, code); } catch { /* storage may be blocked */ } };
  const done = (text: string) => { setDialog(null); setErr(""); setMsg(text); void client.invalidateQueries({ queryKey: ["bank-recon"] }); };

  const entries = useMemo(() => new Map((view?.entries || []).map((e) => [e.id, e])), [view]);
  const groups = useMemo(() => {
    const map = new Map<string, BankEntryView[]>();
    for (const e of view?.entries || []) if (e.groupId) map.set(e.groupId, [...(map.get(e.groupId) || []), e]);
    return map;
  }, [view]);

  const currency = settings?.currency || "AED";
  async function output(how: "print" | "pdf" | "excel", month?: BankDoneMonth) {
    setErr("");
    try {
      let report: BankReport;
      if (month) report = await bankReconReport({ data: { id: month.id } });
      else if (view?.account && recon && view.figures) {
        report = { account: view.account.name, accountCode: view.account.code, end: recon.end, startDate: recon.startDate, startBalance: recon.startBalance, ticked: view.ticked, figures: view.figures, open: view.entries.filter((e) => !e.ticked && !e.old), by: "", at: "" };
      } else return;
      const pack = bankReconPack(report, currency, { company_name: settings?.company_name, address: settings?.address, phone: settings?.phone, email: settings?.email, vat_trn: settings?.vat_trn, logo_url: settings?.logo_url }, Boolean(month));
      if (how === "excel") return void (await downloadExcel(pack.file, pack.sheets));
      const blocked = printSizeVerdict(pack.fullHtml) || (await heavyJobBlocked());
      if (blocked) throw new Error(blocked);
      if (how === "print") return void printHtml(pack.title, pack.fullHtml, { onError: setErr });
      const pdf = await saveReportPdf({ filename: `${pack.file}.pdf`, html: pack.fullHtml, module: "Report" });
      if (!pdf.ok) throw new Error(pdf.error || "The PDF could not be saved.");
    } catch (e) { setErr(why(e)); }
  }
  async function clearCheque(line: BankLineView) {
    if (!line.pdc) return;
    const { kind, id } = line.pdc;
    await act(async () => {
      const draft = await pdcDraftJournal({ data: { kind, id, action: "CLEARED", clearAccount: account } });
      stashJvPrefill({ ...draft, date: line.date });
      await openAppPath("/journals", `sjmr-bank-pdc-${id}`, "Clear cheque", { separate: true });
    }, "The journal is prepared. Post it there; then this line can be ticked.");
  }

  const title = <h1 className="font-display text-2xl font-semibold">Bank reconciliation</h1>;
  if (query.isError && !view) return <div className="space-y-3">{title}<Alert tone="danger">{why(query.error)}</Alert></div>;
  if (!view) return <div className="space-y-3">{title}<p className="text-sm text-muted">Loading…</p></div>;
  if (!view.accounts.length) return <div className="space-y-3">{title}<Alert tone="warn">There is no bank account yet. Add one in Banking › Bank Accounts.</Alert></div>;

  const lines = view.lines, open = lines.filter((l) => l.state !== "ticked"), equal = open.filter((l) => l.state === "same").length;
  const count = { all: lines.length, ticked: lines.length - open.length, maybe: open.filter((l) => l.state === "maybe" || l.state === "same").length, none: open.filter((l) => l.state === "none").length };
  const listed = lines.filter((l) => filter === "all" || (filter === "maybe" ? l.state === "maybe" || l.state === "same" : l.state === filter));
  const books = view.entries.filter((e) => !e.groupId && (!e.old || older || e.ticked));
  const finishable = Boolean(recon) && sameAmount(view.left, 0) && !open.length;
  const proposed = new Set(open.map((l) => l.entryId).filter(Boolean));

  const tick = (l: BankLineView) => (l.state === "ticked" ? act(() => untickBank({ data: { account, groupId: l.groupId } })) : l.entryId ? act(() => tickBank({ data: { account, lineIds: [l.id], entryIds: [l.entryId] } })) : setDialog({ kind: "choose", line: l }));
  const found = (l: BankLineView): { tag: string; text: ReactNode; amount: number | null } => {
    if (l.state === "ticked") {
      const mine = groups.get(l.groupId) || [], sum = mine.reduce((n, e) => n + e.amount, 0);
      return { tag: mine.length > 1 ? `${mine.length} entries` : "Same", text: mine.length > 1 ? mine.map((e) => e.no).join(" + ") : mine[0] ? nameOf(mine[0]) : "", amount: mine.length ? sum : null };
    }
    const e = entries.get(l.entryId);
    if (e) return { tag: l.state === "same" ? "Same" : "Maybe", text: `${nameOf(e)} · ${formatDate(e.date)}`, amount: e.amount };
    return { tag: "Not in SJMR", text: l.pdc ? `Cheque ${l.pdc.chequeNo} of ${l.pdc.party} waits in PDC` : l.hint || "Nothing found", amount: null };
  };
  const actions = (l: BankLineView) => (l.state === "ticked" || l.state === "same" ? null : (
    <>
      {l.state === "maybe" ? <><Button type="button" variant="ghost" className="h-8 min-h-8 px-2.5 text-sm" disabled={busy} onClick={() => void act(() => refuseBankMatch({ data: { account, lineId: l.id, entryId: l.entryId } }))}>No</Button><Button type="button" variant="secondary" className="h-8 min-h-8 px-2.5 text-sm" disabled={busy} onClick={() => void tick(l)}>Yes, same</Button></> : (
        <>
          <Button type="button" variant="ghost" className="h-8 min-h-8 px-2.5 text-sm" disabled={busy} onClick={() => setDialog({ kind: "choose", line: l })}>Choose</Button>
          {l.pdc && view.rights.pdc ? <Button type="button" variant="secondary" className="h-8 min-h-8 px-2.5 text-sm" disabled={busy} onClick={() => void clearCheque(l)}>Clear this cheque</Button> : <Button type="button" variant="secondary" className="h-8 min-h-8 px-2.5 text-sm" disabled={busy} onClick={() => setDialog({ kind: "add", line: l })}>Add</Button>}
        </>
      )}
    </>
  ));
  const chip = (id: Filter, label: string) => (
    <button key={id} type="button" aria-pressed={filter === id} className={`min-h-9 rounded-full border px-3 text-sm ${filter === id ? "border-fg bg-fg text-surface" : "border-border bg-surface"}`} onClick={() => { setFilter(id); setShown(200); }}>{label} {count[id]}</button>
  );
  const box = (checked: boolean, label: string, onChange: () => void) => <input type="checkbox" className="block h-5 w-5 shrink-0 accent-[var(--color-primary)]" aria-label={label} checked={checked} disabled={busy} onChange={onChange} />;
  const leave = { onBlur: keepStart, onKeyDown: (e: { key: string; currentTarget: { blur: () => void } }) => { if (e.key === "Enter") e.currentTarget.blur(); } };

  return (
    <div className="space-y-3" data-bank-recon="">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {title}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" disabled={busy || !view.account} onClick={() => setDialog({ kind: "import" })}>Import statement</Button>
          <Button type="button" variant="secondary" disabled={!recon} onClick={() => void output("print")}>Print</Button>
          <Button type="button" variant="secondary" disabled={!recon} onClick={() => void output("pdf")}>PDF</Button>
          <Button type="button" variant="secondary" disabled={!recon} onClick={() => void output("excel")}>Excel</Button>
          <Button type="button" disabled={busy || !finishable} onClick={() => setDialog({ kind: "finish" })}>Finish</Button>
        </div>
      </div>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {msg ? <Alert tone="success">{msg}</Alert> : null}
      {view.changed.length ? <Alert tone="warn">{view.changed.length === 1 ? "An entry" : `${view.changed.length} entries`} of a finished month {view.changed.length === 1 ? "was" : "were"} changed or deleted after it was finished: {view.changed.slice(0, 3).map((c) => `${formatDate(c.date)} ${formatAmount(c.amount)} (month up to ${formatDate(c.end)})`).join(", ")}. Open that month again to put it right.</Alert> : null}

      <Card className="grid grid-cols-6 items-end gap-3 p-3 md:p-4 lg:grid-cols-[minmax(11rem,1.4fr)_9.5rem_9.5rem_1px_repeat(3,minmax(7rem,1fr))]">
        <Field label="Bank account" className="col-span-6 md:col-span-2 lg:col-span-1"><Select value={account} onChange={(e) => pick(e.target.value)}>{view.accounts.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}</Select></Field>
        <Field label="Statement up to" className="col-span-3 md:col-span-2 lg:col-span-1"><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} {...leave} /></Field>
        <Field label="Closing balance on it" className="col-span-3 md:col-span-2 lg:col-span-1"><Input inputMode="decimal" value={closing} placeholder="0.00" onChange={(e) => setClosing(e.target.value)} {...leave} /></Field>
        <span className="hidden h-11 w-px bg-border lg:block" aria-hidden="true" />
        <Figure label={`Start, ${formatDate(view.start.date)}`} value={view.start.balance} />
        <Figure label="With ticked lines" value={view.start.balance + view.ticked} />
        <Figure label="Left to explain" value={recon ? view.left : null} tone={recon ? (sameAmount(view.left, 0) ? "ok" : "bad") : undefined} />
        {view.start.first ? (
          <div className="col-span-6 grid gap-3 border-t border-border pt-3 sm:grid-cols-[9.5rem_9.5rem_1fr] lg:col-span-7" data-bank-first="">
            <Field label="Start after"><Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} {...leave} /></Field>
            <Field label="Bank balance that day"><Input inputMode="decimal" value={startBalance} onChange={(e) => setStartBalance(e.target.value)} {...leave} /></Field>
            <p className="self-end pb-1 text-xs text-muted">Only the first time. Take the opening balance printed on the statement; SJMR proposes its own balance of that day.</p>
          </div>
        ) : null}
      </Card>

      {!recon ? <p className="text-sm text-muted">Import the statement of the bank, or type its date and closing balance and tick the entries by hand.</p> : (
        <>
          {lines.length ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {chip("all", "All")}{chip("ticked", "Ticked")}{chip("maybe", "Maybe")}{chip("none", "Not in SJMR")}
                {equal ? <Button type="button" variant="secondary" className="h-9 sm:ml-auto" disabled={busy} onClick={() => void act(() => tickEqualLines({ data: { account } }), (r) => `${(r as { ticked: number }).ticked} lines ticked.`)}>Tick {equal} equal {equal === 1 ? "line" : "lines"}</Button> : null}
              </div>
              {phone ? (
                <Card className="divide-y divide-border p-0 md:p-0">
                  {listed.slice(0, shown).map((l) => { const f = found(l); return (
                    <div key={l.id} className="space-y-2 px-3 py-2.5" data-bank-line={l.state}>
                      <div className="flex items-start gap-3">
                        {box(l.state === "ticked", `Tick ${l.text || formatAmount(l.amount)}`, () => void tick(l))}
                        <div className="min-w-0 flex-1"><div className="break-words text-sm font-medium">{l.text || "No text"}</div><div className="text-xs text-muted">{formatDate(l.date)} · {f.text}</div></div>
                        <div className="text-right"><div className="text-sm font-semibold tabular-nums">{formatAmount(l.amount)}</div><span className={`${TAG} ${LOOK[l.state]}`}>{f.tag}</span></div>
                      </div>
                      {actions(l) ? <div className="flex gap-2 [&>button]:h-11 [&>button]:min-h-11 [&>button]:flex-1">{actions(l)}</div> : null}
                    </div>
                  ); })}
                </Card>
              ) : (
                <Card className="overflow-x-auto p-0 md:p-0">
                  <table className="w-full text-sm">
                    <thead className="bg-sunken/60 text-left text-xs text-muted"><tr><th className="w-10 px-3 py-2"><span className="sr-only">Ticked</span></th><th className="px-2 py-2">Date</th><th className="px-2 py-2">Bank statement</th><th className="px-3 py-2 text-right">Amount</th><th className="border-l-2 border-border px-3 py-2">Result</th><th className="px-2 py-2">In SJMR</th><th className="px-2 py-2 text-right">Amount</th><th className="px-3 py-2"><span className="sr-only">Actions</span></th></tr></thead>
                    <tbody>
                      {listed.slice(0, shown).map((l) => { const f = found(l); return (
                        <tr key={l.id} className="border-t border-border align-middle" data-bank-line={l.state}>
                          <td className="px-3 py-1.5">{box(l.state === "ticked", `Tick ${l.text || formatAmount(l.amount)}`, () => void tick(l))}</td>
                          <td className="whitespace-nowrap px-2 tabular-nums">{formatDate(l.date)}</td>
                          <td className="max-w-80 break-words px-2">{l.text}{l.chequeNo ? <span className="text-muted"> · {l.chequeNo}</span> : null}</td>
                          <td className="whitespace-nowrap px-3 text-right tabular-nums">{formatAmount(l.amount)}</td>
                          <td className="border-l-2 border-border px-3"><span className={`${TAG} ${LOOK[l.state]}`}>{f.tag}</span></td>
                          <td className={`px-2 ${f.amount === null ? "text-muted" : ""}`}>{f.text}</td>
                          <td className="whitespace-nowrap px-2 text-right tabular-nums">{f.amount === null ? "" : formatAmount(f.amount)}</td>
                          <td className="whitespace-nowrap px-3 text-right">{actions(l)}</td>
                        </tr>
                      ); })}
                    </tbody>
                  </table>
                </Card>
              )}
              {listed.length > shown ? <Button type="button" variant="secondary" onClick={() => setShown((n) => n + 500)}>Show more ({listed.length - shown})</Button> : null}
              {!listed.length ? <p className="text-sm text-muted">No lines here.</p> : null}
            </>
          ) : null}

          <div className="flex flex-wrap items-baseline justify-between gap-2 pt-1">
            <h2 className="font-semibold">{lines.length ? "In SJMR, not on this statement" : "Tick what is on the statement"}</h2>
            <label className="flex items-center gap-2 text-sm text-muted"><input type="checkbox" checked={older} onChange={(e) => setOlder(e.target.checked)} /> Show older entries</label>
          </div>
          {books.length ? (
            <Card className="divide-y divide-border p-0 md:p-0" data-bank-books="">
              {books.map((e) => (
                <label key={e.id} className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                  {box(e.ticked, `Tick ${e.no}`, () => void act(() => (e.ticked ? untickBank({ data: { account, entryId: e.id } }) : tickBank({ data: { account, entryIds: [e.id] } }))))}
                  <span className="w-20 shrink-0 tabular-nums">{formatDate(e.date)}</span>
                  <span className="min-w-0 flex-1 break-words">{nameOf(e)}{e.party && e.details ? <span className="text-muted"> · {e.details}</span> : null}</span>
                  <span className="hidden text-xs text-muted sm:inline">{e.ticked ? "Ticked by hand" : proposed.has(e.id) ? "See Maybe above" : e.amount < 0 ? (e.chequeNo ? "Cheque not presented yet" : "Not paid out yet") : "Not credited yet"}</span>
                  <span className="whitespace-nowrap tabular-nums">{formatAmount(e.amount)}</span>
                </label>
              ))}
            </Card>
          ) : <p className="text-sm text-muted">Nothing is open.</p>}
          {!finishable ? <p className="text-xs text-muted">{open.length ? `Finish works when every bank line is ticked (${open.length} open) and nothing is left to explain.` : "Finish works when Left to explain is 0.00."}</p> : null}
        </>
      )}

      {view.done.length ? (
        <details className="text-sm" data-bank-done="">
          <summary className="cursor-pointer font-semibold">Finished months ({view.done.length})</summary>
          <Card className="mt-2 divide-y divide-border p-0 md:p-0">
            {view.done.map((m) => (
              <div key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2">
                <span className="font-medium">Up to {formatDate(m.end)}</span><span className="tabular-nums">{formatAmount(m.closing)}</span><span className="text-xs text-muted">{m.by}{m.at ? `, ${formatDate(localTodayISO(new Date(m.at)))}` : ""}</span>
                <span className="ml-auto flex gap-1">
                  <Button type="button" variant="ghost" className="h-9 px-2.5" onClick={() => void output("print", m)}>Print</Button>
                  <Button type="button" variant="ghost" className="h-9 px-2.5" onClick={() => void output("pdf", m)}>PDF</Button>
                  <Button type="button" variant="ghost" className="h-9 px-2.5" onClick={() => void output("excel", m)}>Excel</Button>
                  {m.last ? <Button type="button" variant="ghost" className="h-9 px-2.5" disabled={busy} onClick={() => setDialog({ kind: "reopen", month: m })}>Open again</Button> : null}
                </span>
              </div>
            ))}
          </Card>
        </details>
      ) : null}

      {dialog?.kind === "import" ? <ImportDialog view={view} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog?.kind === "add" ? <AddDialog view={view} line={dialog.line} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog?.kind === "choose" ? <ChooseDialog view={view} line={dialog.line} older={older} onOlder={setOlder} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog?.kind === "finish" && view.figures && recon ? <FinishDialog view={view} busy={busy} onClose={() => setDialog(null)} onGo={() => void act(async () => { await finishBankRecon({ data: { account } }); setDialog(null); }, `Finished up to ${formatDate(recon.end)}.`)} /> : null}
      {dialog?.kind === "reopen" ? <ReopenDialog month={dialog.month} busy={busy} onClose={() => setDialog(null)} onGo={async (reason) => {
        const pin = await askHiSecPin(`Open the month up to ${formatDate(dialog.month.end)} again?`, staff?.role);
        if (pin) await act(async () => { await reopenBankRecon({ data: { id: dialog.month.id, hiSecPin: pin, reason } }); setDialog(null); }, "The month is open again.");
      }} /> : null}
    </div>
  );
}

function Figure({ label, value, tone }: { label: string; value: number | null; tone?: "ok" | "bad" }) {
  return <div className="col-span-2 leading-tight lg:col-span-1" data-figure={label.split(",")[0]}><div className="text-xs text-muted">{label}</div><div className={`text-base font-semibold tabular-nums sm:text-lg ${tone === "ok" ? "text-primary" : tone === "bad" ? "text-danger" : ""}`}>{value === null ? "–" : formatAmount(value)}</div></div>;
}

function FinishDialog({ view, busy, onClose, onGo }: { view: BankReconView; busy: boolean; onClose: () => void; onGo: () => void }) {
  const f = view.figures!, open = view.entries.filter((e) => !e.ticked && !e.old).length;
  const row = (name: string, value: number, strong = false) => <div className={`flex items-center justify-between gap-4 py-1.5 ${strong ? "font-semibold" : ""}`}><dt>{name}</dt><dd className="tabular-nums">{formatAmount(value)}</dd></div>;
  return (
    <BankSheet title={`Finish ${formatDate(view.recon!.end)}`} sub={view.account?.name} onClose={onClose} onConfirm={onGo} confirmLabel="Finish" busy={busy}>
      <dl className="divide-y divide-border/60 text-sm">
        {row("Balance in SJMR", f.book)}{row("Cheques and payments not presented", f.notPresented)}{row("Deposits not credited", -f.notCredited)}
        {sameAmount(f.older, 0) ? null : row(`Difference from before ${formatDate(view.recon!.startDate)}`, f.older)}
        {row("Should be on the statement", f.should, true)}{row("Closing balance on it", f.closing)}{row("Difference", f.difference, true)}
      </dl>
      <p className="text-sm text-muted">{open ? `${open} open ${open === 1 ? "entry comes" : "entries come"} again next month. ` : ""}The last finished month can be opened again with the Hi-Sec PIN and a reason.</p>
    </BankSheet>
  );
}

function ReopenDialog({ month, busy, onClose, onGo }: { month: BankDoneMonth; busy: boolean; onClose: () => void; onGo: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState("");
  return (
    <BankSheet title={`Open ${formatDate(month.end)} again?`} sub="Its ticks can then be changed. The month started after it begins again; its imported lines stay." onClose={onClose} onConfirm={() => void onGo(reason.trim())} confirmLabel="Open again" ready={reason.trim().length >= BANK_REASON_MIN} busy={busy}>
      <Field label="Reason"><Input value={reason} maxLength={300} data-dialog-initial="" onChange={(e) => setReason(e.target.value)} /></Field>
    </BankSheet>
  );
}
