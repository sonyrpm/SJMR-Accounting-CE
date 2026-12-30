import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { confirmChoice, useConfirmDialog } from "@/components/confirm-dialog";
import { SearchSelect } from "@/components/search-select";
import { Segmented } from "@/components/setting-row";
import { formatAmount } from "@/lib/amount-format";
import { formatDate } from "@/lib/utils";
import { money } from "@/lib/money";
import { sameAmount } from "@/lib/bank-recon";
import { bankFileRows, columnsReady, findColumns, findHeading, readStatement, type BankColumns, type BankField } from "@/lib/bank-statement-file";
import { activeRegime, taxNameOf } from "@/lib/tax/meta";
import { packFeatures } from "@/lib/tax/party-tax";
import { addFromBank, bankAddOptions, importBankLines, startBankRecon, tickBank, removeBankLines, type BankAdd, type BankAddOptions, type BankLineView, type BankReconView } from "@/lib/server/bank-recon";
import { listCustomers, listSuppliers } from "@/lib/server/masters";
import { customerInvoices } from "@/lib/server/sales";
import { supplierPurchases } from "@/lib/server/purchases";

const taxWord = () => (activeRegime() === "GEN" ? taxNameOf() : packFeatures("").partyState ? "GST" : "VAT");
const why = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** A window in the middle of the screen; on a phone a sheet from the bottom with wide buttons. */
export function BankSheet({ title, sub, wide, onClose, onConfirm, confirmLabel, ready = true, busy = false, extra, children }: {
  title: string; sub?: ReactNode; wide?: boolean; onClose: () => void; onConfirm?: () => void; confirmLabel?: string; ready?: boolean; busy?: boolean; extra?: ReactNode; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useConfirmDialog(true, ref, { onConfirm: () => onConfirm?.(), onCancel: onClose, confirmEnabled: Boolean(onConfirm) && ready && !busy, cancelAllowed: !busy });
  return (
    <div ref={ref} className="fixed inset-0 z-40 flex items-end justify-center bg-ink/50 sm:items-center sm:p-4" data-bank-dialog="">
      <Card role="dialog" aria-modal="true" aria-label={title} className={`max-h-[92dvh] w-full overflow-y-auto rounded-b-none pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-b-xl ${wide ? "sm:max-w-3xl" : "sm:max-w-lg"}`}>
        <h2 className="font-semibold">{title}</h2>
        {sub ? <p className="text-sm text-muted">{sub}</p> : null}
        <div className="mt-3 space-y-3">{children}</div>
        <div className="mt-4 flex flex-wrap justify-end gap-2 max-sm:flex-col-reverse max-sm:[&>button]:h-12 max-sm:[&>button]:w-full">
          {extra}
          <Button type="button" variant="secondary" data-dialog-cancel="" disabled={busy} onClick={onClose}>{onConfirm ? "Cancel" : "Close"}</Button>
          {onConfirm ? <Button type="button" data-dialog-confirm="" disabled={!ready || busy} onClick={onConfirm}>{busy ? "Please wait…" : confirmLabel}</Button> : null}
        </div>
      </Card>
    </div>
  );
}

const FIELDS: Array<[BankField, string]> = [["date", "Date"], ["text", "Text"], ["cheque", "Cheque no"], ["out", "Money out"], ["in", "Money in"], ["amount", "Amount"], ["side", "Dr / Cr"], ["balance", "Balance"]];

export function ImportDialog({ view, onClose, onDone }: { view: BankReconView; onClose: () => void; onDone: (text: string) => void }) {
  const [rows, setRows] = useState<string[][]>([]), [heading, setHeading] = useState(-1), [columns, setColumns] = useState<BankColumns>({});
  const [name, setName] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const [end, setEnd] = useState(""), [closing, setClosing] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const read = useMemo(() => (heading >= 0 && columnsReady(columns) ? readStatement(rows, heading, columns) : null), [rows, heading, columns]);
  const newest = read?.last || "", balance = read?.closing ?? null;
  useEffect(() => {
    if (newest) setEnd(newest);
    if (balance !== null) setClosing(formatAmount(balance));
  }, [newest, balance]);

  async function choose(file: File | undefined) {
    if (!file) return;
    setErr(""); setBusy(true);
    try {
      const all = await bankFileRows(file), at = findHeading(all);
      const head = at >= 0 ? all[at] : all.find((r) => r.filter(Boolean).length > 2) || [];
      const line = at >= 0 ? at : all.indexOf(head);
      if (line < 0) throw new Error("No table was found in this file. Use Excel or CSV.");
      let found = findColumns(head);
      // the columns the person chose for this bank account the last time, when the file has the same headings
      const kept = (view.columns?.names || {}) as Partial<Record<BankField, string>>, names = Object.entries(kept) as Array<[BankField, string]>;
      if (names.length && names.every(([, h]) => head.includes(h))) found = Object.fromEntries(names.map(([f, h]) => [f, head.indexOf(h)]));
      setRows(all); setHeading(line); setColumns(found); setName(file.name);
    } catch (e) {
      setRows([]); setHeading(-1); setName(""); setErr(why(e, "This file could not be read."));
    } finally { setBusy(false); if (picker.current) picker.current.value = ""; }
  }
  const setColumn = (i: number, field: string) => setColumns((c) => {
    const next = Object.fromEntries(Object.entries(c).filter(([f, at]) => at !== i && f !== field)) as BankColumns;
    if (field) next[field as BankField] = i;
    return next;
  });

  async function go() {
    if (!read?.lines.length || !view.account) return;
    setBusy(true); setErr("");
    try {
      const head = rows[heading], first = read.lines[0];
      const start = view.start.first && !view.recon && first.balance !== null ? { startDate: dayBefore(first.date), startBalance: money(first.balance - first.amount) } : {};
      await startBankRecon({ data: { account: view.account.code, end, closing: Number(closing.replace(/,/g, "")), ...start } });
      const r = await importBankLines({ data: { account: view.account.code, lines: read.lines, fileName: name, columns: { names: Object.fromEntries(Object.entries(columns).map(([f, i]) => [f, head[i as number]])) } } });
      onDone([`${r.added} lines imported`, r.ticked ? `${r.ticked} ticked` : "", r.here ? `${r.here} were already here` : "", r.finished ? `${r.finished} are from before this month` : ""].filter(Boolean).join(", ") + ".");
    } catch (e) { setErr(why(e, "The statement could not be imported.")); } finally { setBusy(false); }
  }

  const head = heading >= 0 ? rows[heading] : [], used = head.map((_, i) => i).filter((i) => head[i] || Object.values(columns).includes(i));
  const numeric = closing.trim() !== "" && Number.isFinite(Number(closing.replace(/,/g, "")));
  return (
    <BankSheet wide title="Import statement" sub={name ? `${name}${read ? ` · ${read.lines.length} lines, ${formatDate(read.first)} to ${formatDate(read.last)}` : ""}` : view.account?.name} onClose={onClose}
      onConfirm={() => void go()} confirmLabel={`Import ${read?.lines.length || ""} lines`} ready={Boolean(read?.lines.length && end && numeric)} busy={busy}>
      <input ref={picker} type="file" className="sr-only" aria-label="Statement file" accept=".xlsx,.xls,.csv,.txt" onChange={(e) => void choose(e.target.files?.[0])} />
      <Button type="button" variant="secondary" disabled={busy} {...(name ? {} : { "data-dialog-initial": "" })} onClick={() => picker.current?.click()}>{name ? "Choose another file" : "Choose the file"}</Button>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {!name ? <p className="text-sm text-muted">The Excel or CSV file from your bank. The file is not sent anywhere.</p> : (
        <>
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-xs">
              <thead><tr className="bg-sunken/60 text-left">{used.map((i) => <th key={i} className="whitespace-nowrap px-2 py-1.5 font-medium">{head[i] || `Column ${i + 1}`}
                <Select className="mt-1 block h-8 min-w-28 px-1 text-xs" aria-label={`Column ${head[i] || i + 1} is`} value={FIELDS.find(([f]) => columns[f] === i)?.[0] || ""} onChange={(e) => setColumn(i, e.target.value)}>
                  <option value="">Not used</option>{FIELDS.map(([f, label]) => <option key={f} value={f}>{label}</option>)}
                </Select></th>)}</tr></thead>
              <tbody>{rows.slice(heading + 1).filter((r) => r.some(Boolean)).slice(0, 4).map((r, n) => <tr key={n} className="border-t border-border">{used.map((i) => <td key={i} className="max-w-56 truncate px-2 py-1">{r[i]}</td>)}</tr>)}</tbody>
            </table>
          </div>
          {!columnsReady(columns) ? <Alert tone="warn">Choose which column is the date and which one the amount.</Alert> : null}
          {read?.problems.length ? <Alert tone="warn">{read.problems.length} {read.problems.length === 1 ? "row was" : "rows were"} not understood: {read.problems.slice(0, 3).map((p) => `row ${p.row} (${p.why})`).join(", ")}{read.problems.length > 3 ? " …" : ""}</Alert> : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Statement up to"><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
            <Field label="Closing balance on it"><Input inputMode="decimal" value={closing} onChange={(e) => setClosing(e.target.value)} /></Field>
          </div>
          <p className="text-xs text-muted">SJMR found the columns by itself; you can change them. They are remembered for this bank account.</p>
        </>
      )}
    </BankSheet>
  );
}
const dayBefore = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

/** Several entries for one bank line, or one entry for several bank lines: both sides must be equal. */
export function ChooseDialog({ view, line, onClose, onDone, onOlder, older }: { view: BankReconView; line: BankLineView; onClose: () => void; onDone: (text: string) => void; onOlder: (on: boolean) => void; older: boolean }) {
  const [picked, setPicked] = useState<string[]>([]), [lines, setLines] = useState<string[]>([line.id]), [q, setQ] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false), [more, setMore] = useState(false);
  const open = view.entries.filter((e) => !e.ticked), others = view.lines.filter((l) => l.state !== "ticked" && l.id !== line.id);
  const bank = money(view.lines.filter((l) => lines.includes(l.id)).reduce((n, l) => n + l.amount, 0)), books = money(open.filter((e) => picked.includes(e.id)).reduce((n, e) => n + e.amount, 0));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const list = open.filter((e) => { const t = `${e.no} ${e.party} ${e.details} ${e.chequeNo} ${e.amount} ${formatDate(e.date)}`.toLowerCase(); return words.every((w) => t.includes(w)); })
    .sort((a, b) => Number(picked.includes(b.id)) - Number(picked.includes(a.id)) || Number(Math.sign(b.amount) === Math.sign(line.amount)) - Number(Math.sign(a.amount) === Math.sign(line.amount)) || Math.abs(a.amount - line.amount) - Math.abs(b.amount - line.amount)).slice(0, 100);
  const flip = (set: typeof setPicked, id: string) => set((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  async function act(run: () => Promise<unknown>, text: string) {
    setBusy(true); setErr("");
    try { await run(); onDone(text); } catch (e) { setErr(why(e, "This could not be saved.")); setBusy(false); }
  }
  const account = view.account?.code || "";
  return (
    <BankSheet wide title="Which entries belong to this bank line?" sub={`${formatDate(line.date)} · ${line.text || "No text"} · ${formatAmount(line.amount)}`} onClose={onClose} busy={busy}
      onConfirm={() => void act(() => tickBank({ data: { account, lineIds: lines, entryIds: picked } }), "Ticked.")} confirmLabel="Tick" ready={picked.length > 0 && sameAmount(bank, books)}
      extra={<Button type="button" variant="ghost" className="sm:mr-auto" disabled={busy} onClick={async () => { if (await confirmChoice("This bank line is taken off the list. The books are not changed.", { title: "Remove this bank line?", confirmLabel: "Remove", cancelLabel: "Keep it", danger: true })) await act(() => removeBankLines({ data: { account, lineIds: [line.id] } }), "Bank line removed."); }}>Remove this bank line</Button>}>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      <Input aria-label="Search entries" placeholder="Search number, name, cheque or amount" value={q} onChange={(e) => setQ(e.target.value)} data-dialog-initial="" />
      <div className="max-h-[42dvh] divide-y divide-border/60 overflow-y-auto rounded-lg border border-border">
        {list.map((e) => (
          <label key={e.id} className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-sunken/50">
            <input type="checkbox" className="h-4 w-4" checked={picked.includes(e.id)} onChange={() => flip(setPicked, e.id)} />
            <span className="w-20 shrink-0 tabular-nums text-muted">{formatDate(e.date)}</span>
            <span className="min-w-0 flex-1 truncate">{e.no} · {[e.party, e.details].filter(Boolean).join(" · ")}</span>
            <span className="tabular-nums">{formatAmount(e.amount)}</span>
          </label>
        ))}
        {!list.length ? <p className="px-3 py-3 text-sm text-muted">Nothing found.</p> : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" checked={older} onChange={(e) => onOlder(e.target.checked)} /> Also entries from before {formatDate(view.start.date)}</label>
        <span className={`font-semibold tabular-nums ${picked.length && !sameAmount(bank, books) ? "text-danger" : ""}`} aria-live="polite" data-choose-sum="">Chosen {formatAmount(books)} of {formatAmount(bank)}</span>
      </div>
      {others.length ? (
        <div>
          <button type="button" className="text-sm font-medium text-primary" aria-expanded={more} onClick={() => setMore((v) => !v)}>{more ? "▾" : "▸"} Several bank lines are one entry</button>
          {more ? <div className="mt-2 max-h-[24dvh] divide-y divide-border/60 overflow-y-auto rounded-lg border border-border">{others.map((l) => (
            <label key={l.id} className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={lines.includes(l.id)} onChange={() => flip(setLines, l.id)} /><span className="w-20 shrink-0 text-muted">{formatDate(l.date)}</span><span className="min-w-0 flex-1 truncate">{l.text}</span><span className="tabular-nums">{formatAmount(l.amount)}</span></label>
          ))}</div> : null}
        </div>
      ) : null}
    </BankSheet>
  );
}

type Party = { id: string; name: string; code: string; balance: number };
type OpenDoc = { id: string; no: string; date: string; balance: number };

/** Makes the entry that is missing in SJMR for one bank line. */
export function AddDialog({ view, line, onClose, onDone }: { view: BankReconView; line: BankLineView; onClose: () => void; onDone: (text: string) => void }) {
  const into = line.amount > 0, amount = Math.abs(line.amount), account = view.account?.code || "", can = view.rights;
  const kinds = (into ? [["receipt", "Receipt", can.receipt], ["income", "Other income", can.expense], ["transfer", "Transfer", can.expense]] : [["expense", "Expense", can.expense || can.bill], ["payment", "Payment", can.payment], ["transfer", "Transfer", can.expense]]) as Array<[BankAdd["kind"], string, boolean]>;
  const allowed = kinds.filter(([, , on]) => on);
  const [kind, setKind] = useState<BankAdd["kind"]>(allowed[0]?.[0] || "expense");
  const [opts, setOpts] = useState<BankAddOptions | null>(null), [parties, setParties] = useState<Party[]>([]), [docs, setDocs] = useState<OpenDoc[]>([]);
  const [code, setCode] = useState(""), [party, setParty] = useState(""), [doc, setDoc] = useState(""), [note, setNote] = useState(line.text), [remember, setRemember] = useState(false);
  const [withTax, setWithTax] = useState(!into && !can.expense && can.bill), [billNo, setBillNo] = useState(""), [item, setItem] = useState(""), [rate, setRate] = useState(""), [net, setNet] = useState("");
  const [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const side = kind === "receipt" ? "customer" : kind === "payment" || (kind === "expense" && withTax) ? "supplier" : "";
  const word = taxWord();

  useEffect(() => {
    let live = true;
    bankAddOptions({ data: { account, lineId: line.id } }).then((o) => {
      if (!live) return;
      setOpts(o);
      setRate(o.rates[0]?.id || "");
      const s = o.suggestion as (Partial<BankAdd> & { tax?: { supplierId?: string; itemId?: string; rateId?: string } }) | null;
      if (!s?.kind || !allowed.some(([k]) => k === s.kind)) return;
      setKind(s.kind); setRemember(true); setCode(s.code || ""); setParty(s.tax?.supplierId || s.customerId || s.supplierId || "");
      if (s.tax && can.bill) { setWithTax(true); setItem(s.tax.itemId || ""); setRate(s.tax.rateId || o.rates[0]?.id || ""); }
    }).catch((e) => { if (live) setErr(why(e, "The lists could not be loaded.")); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the suggestion is read once for this line
  }, [account, line.id]);
  useEffect(() => {
    if (!side) return;
    let live = true;
    const read: Promise<Party[]> = side === "customer"
      ? listCustomers().then((l) => l.filter((c) => c.is_active !== false).map((c) => ({ id: c.id, name: c.name, code: c.customer_code || "", balance: Number(c.balance) || 0 })))
      : listSuppliers().then((l) => l.filter((c) => c.is_active !== false).map((c) => ({ id: c.id, name: c.name, code: c.supplier_code || "", balance: Number(c.balance) || 0 })));
    read.then((l) => { if (live) setParties(l); }).catch((e) => { if (live) { setParties([]); setErr(why(e, "The names could not be loaded.")); } });
    return () => { live = false; };
  }, [side]);
  useEffect(() => {
    setDoc("");
    if (!party || (kind !== "receipt" && kind !== "payment")) { setDocs([]); return; }
    let live = true;
    const read: Promise<OpenDoc[]> = kind === "receipt"
      ? customerInvoices({ data: { customerId: party, allocationIds: [] } }).then((l) => l.map((i) => ({ id: i.id, no: i.invoiceNo, date: i.date, balance: i.balance })))
      : supplierPurchases({ data: { supplierId: party, allocationIds: [] } }).then((l) => l.map((i) => ({ id: i.id, no: i.supplierInvNo || i.purchaseNo, date: i.date, balance: i.balance })));
    read.then((l) => { if (!live) return; const fit = l.filter((d) => d.balance >= amount - 0.004); setDocs(fit); const same = fit.filter((d) => sameAmount(d.balance, amount)); if (same.length === 1) setDoc(same[0].id); }).catch(() => { if (live) setDocs([]); });
    return () => { live = false; };
  }, [party, kind, amount]);
  const pct = opts?.rates.find((r) => r.id === rate)?.rate || 0;
  useEffect(() => { if (withTax && pct) setNet(String(money((amount * 100) / (100 + pct)))); }, [withTax, pct, amount]);

  const taxed = kind === "expense" && withTax, netValue = Number(net);
  const ready = Boolean(opts) && (side === "" ? Boolean(code) : Boolean(party)) && (!taxed || (Boolean(billNo.trim() && item && rate) && netValue > 0 && netValue <= amount));
  async function go(advanceOk = false): Promise<void> {
    setBusy(true); setErr("");
    try {
      const r = await addFromBank({ data: {
        account, lineId: line.id, kind, note, remember, advanceOk,
        ...(side === "" ? { code } : {}), ...(kind === "receipt" ? { customerId: party, invoiceId: doc } : {}), ...(kind === "payment" ? { supplierId: party, purchaseId: doc } : {}),
        ...(taxed ? { tax: { supplierId: party, billNo: billNo.trim(), itemId: item, rateId: rate, net: money(netValue) } } : {}),
      } });
      onDone(`Saved ${r.no} and ticked.`);
    } catch (e) {
      const text = why(e, "This could not be saved.");
      setBusy(false);
      if (!advanceOk && /Do you want to continue\?$/.test(text)) { if (await confirmChoice(text, { title: "More than is due", confirmLabel: "Continue", cancelLabel: "Go back" })) await go(true); return; }
      setErr(text);
    }
  }
  const choices = kind === "transfer" ? opts?.money : kind === "income" ? opts?.incomes : opts?.expenses;
  const change = (k: BankAdd["kind"]) => { setKind(k); setCode(""); setParty(""); setErr(""); };
  return (
    <BankSheet title="Add to SJMR" sub={`${formatDate(line.date)} · ${line.text || "No text"} · ${formatAmount(line.amount)}`} onClose={onClose} onConfirm={() => void go()} confirmLabel="Save and tick" ready={ready} busy={busy}>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {!allowed.length ? <Alert tone="warn">You do not have the right to add {into ? "receipts or journals" : "payments or journals"}.</Alert> : (
        <>
          <Segmented name="What is it" value={kind} options={allowed.map(([value, label]) => ({ value, label }))} onChange={change} />
          {kind === "expense" && can.bill && (!opts || opts.rates.length > 0) ? <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 h-4 w-4" checked={withTax} disabled={!can.expense} onChange={(e) => { setWithTax(e.target.checked); setCode(""); setParty(""); }} /><span>With {word}<span className="block text-xs text-muted">Saves a purchase bill that is paid at once, so the {word} return counts it.</span></span></label> : null}
          {side === "" ? (
            <Field label={kind === "transfer" ? (into ? "Came from" : "Went to") : "Account"}><SearchSelect items={(choices || []).map((a) => ({ id: a.code, code: a.code, name: a.name }))} value={code} onChange={setCode} getLabel={(a) => a.name} getCode={(a) => a.code} placeholder={kind === "transfer" ? "Cash or bank account" : "Search the account"} /></Field>
          ) : (
            <Field label={side === "customer" ? "Customer" : taxed ? "Vendor (the bank)" : "Vendor"}><SearchSelect items={parties} value={party} onChange={setParty} getLabel={(p) => p.name} getCode={(p) => p.code} getMeta={(p) => (taxed ? "" : formatAmount(p.balance))} placeholder="Search the name" /></Field>
          )}
          {(kind === "receipt" || kind === "payment") && party ? <Field label={kind === "receipt" ? "For invoice" : "For bill"}><Select value={doc} onChange={(e) => setDoc(e.target.value)}><option value="">On account, no {kind === "receipt" ? "invoice" : "bill"}</option>{docs.map((d) => <option key={d.id} value={d.id}>{d.no} · {formatDate(d.date)} · {formatAmount(d.balance)}</option>)}</Select></Field> : null}
          {taxed ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Tax invoice number"><Input value={billNo} maxLength={60} onChange={(e) => setBillNo(e.target.value)} /></Field>
              <Field label="Service item"><Select value={item} onChange={(e) => setItem(e.target.value)}><option value="">Choose</option>{opts?.services.map((s) => <option key={s.id} value={s.id}>{s.name}{s.account ? ` · ${s.account}` : ""}</option>)}</Select></Field>
              <Field label="Tax rate"><Select value={rate} onChange={(e) => setRate(e.target.value)}>{opts?.rates.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
              <Field label={`Before ${word}`}><Input inputMode="decimal" value={net} onChange={(e) => setNet(e.target.value)} /></Field>
              <p className="text-xs text-muted sm:col-span-2" aria-live="polite">{word} {formatAmount(money(amount - (Number.isFinite(netValue) ? netValue : 0)))}, total {formatAmount(amount)}. The expense goes to the account of the service item.</p>
            </div>
          ) : null}
          <Field label="Description"><Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} /></Field>
          {line.text ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Next time suggest this for “{line.text.slice(0, 40)}”</label> : null}
        </>
      )}
    </BankSheet>
  );
}
