import { Link } from "@tanstack/react-router";
import { LongRows } from "@/components/data-list";
import { Fragment, useEffect, useRef, useState } from "react";
import { booksReport, type BooksAnswer, type BooksKind } from "@/lib/server/books-report";
import { formatCurrency, formatDate, localTodayISO } from "@/lib/utils";
import { Button, Card, Field, Input } from "@/components/ui";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { useApp } from "@/lib/use-app";
import { saveReportPdf } from "@/lib/pdf-service";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";
import { bankReconciliation, methodWord } from "@/lib/books-report";
import { booksReportPack } from "@/lib/books-report-pack";

const TITLES: Record<BooksKind, string> = {
  daybook: "Day Book",
  cashbook: "Cash and Bank Book",
  receipts: "Receipts Register",
  payments: "Payments Register",
  bankrec: "Bank Reconciliation Check",
};

/** Fix 759: Day book, Cash and bank book, Receipts register, Payments register, Bank reconciliation check. Read only. */
export function BooksReportPanel({ kind, company, currency }: { kind: BooksKind; company: string; currency: string }) {
  const { settings, can } = useApp();
  const today = localTodayISO();
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [account, setAccount] = useState(kind === "bankrec" ? "" : "all");
  const [sourceType, setSourceType] = useState("");
  const [detail, setDetail] = useState(false);
  const [statement, setStatement] = useState("");
  const [accounts, setAccounts] = useState<Array<{ code: string; name: string }>>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [outputBusy, setOutputBusy] = useState(false);
  const outputLock = useRef(false);
  const [data, setData] = useState<BooksAnswer | null>(null);
  const title = TITLES[kind];
  const stmtNumber = statement.trim() === "" ? null : Number(statement.replace(/,/g, ""));

  useEffect(() => {
    if (kind !== "cashbook" && kind !== "bankrec") return;
    void booksReport({ data: { kind: "cashbook", from: today, to: today, account: "all" } }).then((r) => {
      const list = r.cash?.accounts || [];
      setAccounts(list);
      if (kind === "bankrec" && !account && list[0]) setAccount(list[0].code);
    }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, to fill the account list
  }, [kind]);

  async function run() {
    setBusy(true);
    setErr("");
    try {
      if (from > to) throw new Error("Choose a From date that is not after the To date.");
      const result = await booksReport({ data: { kind, from, to, account, sourceType, detail } });
      setData(result);
      if (result.day) setTypes(result.day.sourceTypes);
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Could not run report");
    } finally {
      setBusy(false);
    }
  }

  async function output(how: "print" | "pdf" | "excel") {
    if (!data || busy || outputLock.current) return;
    outputLock.current = true;
    setOutputBusy(true);
    setErr("");
    try {
      const pack = booksReportPack(data, currency, {
        company_name: settings?.company_name || company,
        address: settings?.address,
        phone: settings?.phone,
        email: settings?.email,
        vat_trn: settings?.vat_trn,
        logo_url: settings?.logo_url,
      }, { detail, statement: stmtNumber != null && Number.isFinite(stmtNumber) ? stmtNumber : null });
      if (how === "excel") { await downloadExcel(pack.file, pack.sheets); return; }
      const blocked = printSizeVerdict(pack.fullHtml) || await heavyJobBlocked();
      if (blocked) throw new Error(blocked);
      if (how === "print") printHtml(pack.title, pack.fullHtml, { onError: setErr });
      else {
        const result = await saveReportPdf({ filename: `${pack.file}.pdf`, html: pack.fullHtml, module: "Report" });
        if (!result.ok) throw new Error(result.error || "Could not save PDF.");
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not export report.");
    } finally { outputLock.current = false; setOutputBusy(false); }
  }

  const select = "h-11 rounded-md border border-border bg-surface px-3 text-sm";
  const th = "text-right";
  const rec = data?.bank ? bankReconciliation(data.bank.book, stmtNumber != null && Number.isFinite(stmtNumber) ? stmtNumber : null) : null;
  return (
    <Card className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-sm text-muted">{company} · {currency} · Read only, from the posted books.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Field label={kind === "bankrec" ? "Movements from" : "From"}><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label={kind === "bankrec" ? "Balance as at" : "To"}><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        {kind === "cashbook" || kind === "bankrec" ? (
          <Field label="Account">
            <select className={select} value={account} onChange={(e) => setAccount(e.target.value)}>
              {kind === "cashbook" ? <option value="all">All cash and bank accounts</option> : null}
              {accounts.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}
            </select>
          </Field>
        ) : null}
        {kind === "daybook" ? (
          <>
            <Field label="Type">
              <select className={select} value={sourceType} onChange={(e) => setSourceType(e.target.value)}>
                <option value="">All vouchers</option>
                {types.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </Field>
            <label className="flex items-center gap-2 self-end pb-3 text-sm"><input type="checkbox" checked={detail} onChange={(e) => setDetail(e.target.checked)} /> With lines</label>
          </>
        ) : null}
        {kind === "bankrec" ? <Field label="Balance on the bank statement"><Input inputMode="decimal" value={statement} onChange={(e) => setStatement(e.target.value)} placeholder="0.00" /></Field> : null}
        <Button type="button" className="self-end" disabled={busy || (kind === "bankrec" && !account)} onClick={() => void run()}>{busy ? "Running…" : "Run"}</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!data || busy || outputBusy} onClick={() => void output("print")}>Print</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!data || busy || outputBusy} onClick={() => void output("pdf")}>PDF</Button>
        <Button type="button" className="self-end" variant="secondary" disabled={!data || busy || outputBusy} onClick={() => void output("excel")}>Excel</Button>
      </div>
      {err ? <p className="text-sm text-danger">{err}</p> : null}
      {kind === "bankrec" && settings?.bank_recon_on === true && can("bankRecon", "view") ? <p className="text-sm text-muted">This is a quick check. The reconciliation statements with their open entries are in <Link to="/bank-reconciliation" search={{ child: undefined }} className="text-primary">Banking › Bank Reconciliation</Link>.</p> : null}

      {data?.day ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted"><tr><th>Date</th><th>No</th><th>Type</th><th>{detail ? "Narration" : "Accounts and narration"}</th>{detail ? <><th className={th}>Debit</th><th className={th}>Credit</th></> : <th className={th}>Amount</th>}</tr></thead>
            <tbody>
              <LongRows rows={data.day.vouchers} colSpan={detail ? 6 : 5}>{(v) => (
                <Fragment key={v.id}>
                  <tr className={`border-t border-border ${detail ? "font-medium" : ""}`}>
                    <td>{formatDate(v.date)}</td><td>{v.entryNo}</td><td>{v.type}</td>
                    <td>{detail ? v.narration : <>{v.narration}{v.accounts ? <span className="block text-xs text-muted">{v.accounts}</span> : null}</>}</td>
                    {detail ? <><td /><td /></> : <td className="text-right tabular-nums">{formatCurrency(v.debit)}</td>}
                  </tr>
                  {detail ? data.day!.lines.filter((l) => l.voucherId === v.id).map((l, i) => (
                    <tr key={`${v.id}-${i}`} className="text-muted"><td /><td /><td /><td className="pl-6">{l.code} {l.name}</td><td className="text-right tabular-nums">{l.debit ? formatCurrency(l.debit) : ""}</td><td className="text-right tabular-nums">{l.credit ? formatCurrency(l.credit) : ""}</td></tr>
                  )) : null}
                </Fragment>
              )}</LongRows>
            </tbody>
            <tfoot><tr className="border-t border-border font-semibold"><td colSpan={4}>Total · {data.day.vouchers.length} vouchers</td><td className="text-right tabular-nums">{formatCurrency(data.day.debit)}</td>{detail ? <td className="text-right tabular-nums">{formatCurrency(data.day.credit)}</td> : null}</tr></tfoot>
          </table>
        </div>
      ) : null}

      {data?.cash ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted"><tr><th>Date</th><th>No</th>{data.cash.account === "all" ? <th>Account</th> : null}<th>Narration</th><th className={th}>Received</th><th className={th}>Paid</th><th className={th}>Balance</th></tr></thead>
            <tbody>
              <tr className="border-t border-border font-medium"><td colSpan={data.cash.account === "all" ? 6 : 5}>Opening balance</td><td className="text-right tabular-nums">{formatCurrency(data.cash.opening)}</td></tr>
              <LongRows rows={data.cash.lines} colSpan={data.cash.account === "all" ? 7 : 6}>{(l, i) => (
                <tr key={i} className="border-t border-border">
                  <td>{formatDate(l.date)}</td><td>{l.entryNo}</td>{data.cash!.account === "all" ? <td>{l.accountName}</td> : null}<td>{l.narration}</td>
                  <td className="text-right tabular-nums">{l.debit ? formatCurrency(l.debit) : ""}</td><td className="text-right tabular-nums">{l.credit ? formatCurrency(l.credit) : ""}</td><td className="text-right tabular-nums">{formatCurrency(l.balance)}</td>
                </tr>
              )}</LongRows>
            </tbody>
            <tfoot><tr className="border-t border-border font-semibold"><td colSpan={data.cash.account === "all" ? 4 : 3}>Total and closing balance</td><td className="text-right tabular-nums">{formatCurrency(data.cash.debit)}</td><td className="text-right tabular-nums">{formatCurrency(data.cash.credit)}</td><td className="text-right tabular-nums">{formatCurrency(data.cash.closing)}</td></tr></tfoot>
          </table>
        </div>
      ) : null}

      {data?.register ? (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase text-muted"><tr><th>Date</th><th>No</th><th>{kind === "receipts" ? "Customer" : "Vendor"}</th><th>Method</th><th>Account</th><th>Cheque</th><th className={th}>Amount</th><th className={th}>Discount</th>{data.register.withheld ? <th className={th}>Tax kept back</th> : null}</tr></thead>
              <tbody>
                <LongRows rows={data.register.rows} colSpan={9}>{(r) => (
                  <tr key={r.id} className="border-t border-border"><td>{formatDate(r.date)}</td><td>{r.no}</td><td>{r.party}</td><td>{methodWord(r.method)}</td><td>{r.account}</td><td>{r.chequeNo}</td><td className="text-right tabular-nums">{formatCurrency(r.amount)}</td><td className="text-right tabular-nums">{r.discount ? formatCurrency(r.discount) : ""}</td>{data.register?.withheld ? <td className="text-right tabular-nums">{r.withheld ? formatCurrency(r.withheld) : ""}</td> : null}</tr>
                )}</LongRows>
              </tbody>
              <tfoot><tr className="border-t border-border font-semibold"><td colSpan={6}>Total · {data.register.rows.length}</td><td className="text-right tabular-nums">{formatCurrency(data.register.amount)}</td><td className="text-right tabular-nums">{formatCurrency(data.register.discount)}</td>{data.register.withheld ? <td className="text-right tabular-nums">{formatCurrency(data.register.withheld)}</td> : null}</tr></tfoot>
            </table>
          </div>
          <div className="flex flex-wrap gap-2">
            {data.register.byMethod.map((m) => <div key={m.method} className="rounded-md border border-border p-2 text-sm"><div className="text-xs text-muted">{methodWord(m.method)} · {m.count}</div><div className="font-semibold tabular-nums">{formatCurrency(m.amount)}</div></div>)}
          </div>
        </>
      ) : null}

      {data?.bank && rec ? (
        <>
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="rounded-md border border-border p-2"><div className="text-xs text-muted">Balance as per books at {formatDate(data.to)}</div><div className="text-lg font-semibold tabular-nums">{formatCurrency(rec.book)}</div></div>
            <div className="rounded-md border border-border p-2"><div className="text-xs text-muted">Balance as per bank statement</div><div className="text-lg font-semibold tabular-nums">{rec.statement == null ? "enter it above" : formatCurrency(rec.statement)}</div></div>
            <div className={`rounded-md border p-2 ${rec.side === "match" ? "border-green-600" : rec.difference == null ? "border-border" : "border-amber-500"}`}><div className="text-xs text-muted">Difference to explain</div><div className="text-lg font-semibold tabular-nums">{rec.difference == null ? "" : formatCurrency(rec.difference)}</div><div className="text-xs">{rec.side === "match" ? "The books agree with the statement." : rec.side === "bank-higher" ? "The bank shows more than the books." : rec.side === "bank-lower" ? "The bank shows less than the books." : ""}</div></div>
          </div>
          <p className="text-xs text-muted">This is a check, not a saved reconciliation. The difference is usually cheques issued and not yet presented, deposits not yet credited by the bank, or bank charges not yet recorded.</p>
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted"><tr><th>Date</th><th>Narration</th><th className={th}>Debit</th><th className={th}>Credit</th><th className={th}>Balance</th></tr></thead>
            <tbody>
              {data.bank.recent.map((l, i) => <tr key={i} className="border-t border-border"><td>{formatDate(l.date)}</td><td>{l.narration || l.type}</td><td className="text-right tabular-nums">{l.debit ? formatCurrency(l.debit) : ""}</td><td className="text-right tabular-nums">{l.credit ? formatCurrency(l.credit) : ""}</td><td className="text-right tabular-nums">{formatCurrency(l.balance)}</td></tr>)}
            </tbody>
          </table>
        </>
      ) : null}
    </Card>
  );
}
