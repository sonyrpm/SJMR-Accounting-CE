import { bankDoneTo } from "@/lib/server/bank-recon";
import { ResizableListTable } from "@/components/list-column-resize";
import { exportReportPdf } from "@/lib/report-pdf";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { accountLedger, depreciateFixedAsset, listAccounts, previewAssetReclass, saveAccount, saveFixedAsset } from "@/lib/server/ledger";
import { maskAccountNo, nextAccountCode } from "@/lib/account-kind";
import { isCategoryParentCode, isRollupParent, nextChildCode } from "@/lib/fixed-asset-tree";
import { money, num } from "@/lib/money";
import { nid } from "@/lib/ids";
import { formatCurrency, formatDate } from "@/lib/utils";
import { useApp } from "@/lib/use-app";
import { printHtml } from "@/lib/report-export";
import { reportDocumentHtml, type ReportColumn, type ReportDocument } from "@/lib/statement-layout";
import { resolveColumns } from "@/lib/report-design";
import { LEDGER_PAGE_SIZE, ledgerSigned } from "@/lib/ledger-page";

export const Route = createFileRoute("/_authed/cash-assets/$kind")({ component: Page });

const MENUS = {
  bank: { title: "Bank Accounts", kinds: ["bank"], add: "bank" },
  cash: { title: "Cash", kinds: ["cash"], add: "cash" },
  loan: { title: "Loan Accounts", kinds: ["loan-payable", "loan-receivable"], add: "loan-payable" },
  asset: { title: "Fixed Assets", kinds: ["fixed-asset", "accum-dep"], add: "fixed-asset" },
} as const;

type LedgerLine = {
  date: string;
  no: string;
  narration: string;
  debit: number;
  credit: number;
  balance: number;
};

type LedgerPart = {
  from: string;
  to: string;
  opening: number;
  openingRaw?: number;
  closing: number;
  account: { code: string; name: string; type: string };
  lines: LedgerLine[];
};

function mergeLedgers(parts: LedgerPart[]) {
  const first = parts[0];
  const openingRaw = parts.reduce((sum, part) => sum + (part.openingRaw ?? part.opening), 0);
  const tagged = parts.flatMap((part) => part.lines.map((line, index) => ({
    ...line,
    index,
    delta: ledgerSigned(part.account.type, line.debit, line.credit),
    narration: parts.length > 1 ? `${part.account.code} ${line.narration}`.trim() : line.narration,
  })));
  tagged.sort((a, b) => a.date.localeCompare(b.date) || a.index - b.index);
  let run = openingRaw;
  const lines = tagged.map((line) => {
    run += line.delta;
    return { date: line.date, no: line.no, narration: line.narration, debit: line.debit, credit: line.credit, balance: money(run) };
  });
  return {
    from: first?.from || "",
    to: first?.to || "",
    opening: money(openingRaw),
    closing: money(run),
    lines,
    combined: parts.length > 1,
  };
}

/** Fix 703: what the movements table shows. A single account comes one page at a time from the server; a combined rollup is still read whole. */
type LedgerView = ReturnType<typeof mergeLedgers> & { debit: number; credit: number; page: number; pages: number; count: number; pageOpening: number };

type LedgerPageAnswer = LedgerPart & { pageOpening: number; page: number; pages: number; count: number; periodDebit: number; periodCredit: number };

function wholeView(merged: ReturnType<typeof mergeLedgers>): LedgerView {
  return {
    ...merged,
    debit: money(merged.lines.reduce((sum, line) => sum + line.debit, 0)),
    credit: money(merged.lines.reduce((sum, line) => sum + line.credit, 0)),
    page: 1,
    pages: 1,
    count: merged.lines.length,
    pageOpening: merged.opening,
  };
}

function pageView(answer: LedgerPageAnswer): LedgerView {
  return {
    from: answer.from,
    to: answer.to,
    opening: answer.opening,
    closing: answer.closing,
    lines: answer.lines.map((line) => ({ date: line.date, no: line.no, narration: line.narration, debit: line.debit, credit: line.credit, balance: line.balance })),
    combined: false,
    debit: answer.periodDebit,
    credit: answer.periodCredit,
    page: answer.page,
    pages: answer.pages,
    count: answer.count,
    pageOpening: answer.pageOpening,
  };
}

function Page() {
  const { kind } = Route.useParams();
  const menu = MENUS[kind as keyof typeof MENUS];
  const { can, settings } = useApp();
  // Fix 935: up to which day each bank account is reconciled
  const reconciled = useQuery({ queryKey: ["bank-recon", "done-to"], enabled: kind === "bank" && settings?.bank_recon_on === true, queryFn: () => bankDoneTo() }).data;
  const client = useQueryClient();
  const list = useQuery({ queryKey: ["coa"], queryFn: () => listAccounts({ data: { q: "" } }) });
  const [selected, setSelected] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [loanAsset, setLoanAsset] = useState(false);
  const [bankName, setBankName] = useState("");
  const [bankNo, setBankNo] = useState("");
  const [bankIban, setBankIban] = useState("");
  const [bankSwift, setBankSwift] = useState("");
  const [assetRef, setAssetRef] = useState("");
  const [faQty, setFaQty] = useState("");
  const [faRate, setFaRate] = useState("");
  const [faAsof, setFaAsof] = useState("");
  const [faResidual, setFaResidual] = useState("");
  const [parentId, setParentId] = useState("");
  const [manualCode, setManualCode] = useState(false);
  const [depOpen, setDepOpen] = useState(false);
  const [depDate, setDepDate] = useState("");
  const [depAmt, setDepAmt] = useState("");
  const [depRequest, setDepRequest] = useState("");
  const [depErr, setDepErr] = useState("");
  const [depBusy, setDepBusy] = useState(false);
  const [err, setErr] = useState("");
  const rows = useMemo(() => list.data || [], [list.data]);
  const shown = useMemo(() => {
    if (!menu) return [];
    return rows.filter((row) => menu.kinds.includes(row.accountKind as never) && (showInactive || row.isActive));
  }, [rows, menu, showInactive]);
  const unclassified = useMemo(() => {
    if (!menu) return [];
    const group = kind === "asset" ? "asset.fixed" : kind === "loan" ? "liability.long" : "asset.current.cash";
    return rows.filter((row) => !row.accountKind && row.reportGroup === group && row.code !== "1000" && row.code !== "4000" && row.code !== "1005" && row.code !== "1007");
  }, [rows, menu, kind]);
  const assetParents = useMemo(() => {
    if (kind !== "asset") return [];
    return shown.filter((row) => row.accountKind === "fixed-asset" && !row.parentId && (isCategoryParentCode(row.code) || shown.some((child) => child.parentId === row.id)));
  }, [shown, kind]);
  const assetChildren = (id: string) => shown.filter((row) => row.parentId === id);
  const assetNbv = (row: { accountKind: string; balance: number; nbv?: number }) => row.accountKind === "fixed-asset" ? money(row.nbv ?? row.balance) : row.balance;
  const unassignedAssets = useMemo(() => {
    if (kind !== "asset") return [];
    const parentIds = new Set(assetParents.map((row) => row.id));
    return shown.filter((row) => row.accountKind === "fixed-asset" && !row.parentId && !parentIds.has(row.id));
  }, [shown, kind, assetParents]);
  const current = shown.find((row) => row.code === selected) || shown[0];
  const childCount = current ? shown.filter((row) => row.parentId === current.id).length : 0;
  const rollup = Boolean(current && current.accountKind === "fixed-asset" && isRollupParent(current.code, childCount));
  const rollupValue = rollup && current ? money(current.balance + shown.filter((row) => row.parentId === current.id).reduce((sum, row) => sum + assetNbv(row), 0)) : 0;
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [includeKids, setIncludeKids] = useState(false);
  const today = new Date().toISOString().slice(0, 10);
  const periodError = fromDate && toDate && fromDate > toDate ? "From must be on or before To." : "";
  const childCodes = current ? shown.filter((row) => row.parentId === current.id).map((row) => row.code) : [];
  const combinedView = Boolean(includeKids && rollup && childCodes.length);
  // Fix 703: a single account's movements come one page (100 lines) at a time; totals and closing come from the server for the whole period.
  const pageKey = `${current?.code || ""}|${fromDate}|${toDate}`;
  const [pageAt, setPageAt] = useState({ key: "", page: 1 });
  const ledgerPage = pageAt.key === pageKey ? pageAt.page : 1;
  const goToPage = (page: number) => setPageAt({ key: pageKey, page });
  const [printing, setPrinting] = useState(false);
  const ledger = useQuery({
    queryKey: ["cash-ledger", current?.code || "", fromDate, toDate, combinedView ? childCodes.join(",") : "", combinedView ? 0 : ledgerPage],
    queryFn: async (): Promise<LedgerView> => {
      if (!combinedView) {
        const answer = await accountLedger({ data: { code: current?.code || "", from: fromDate || undefined, to: toDate || undefined, page: ledgerPage } });
        return pageView(answer as unknown as LedgerPageAnswer);
      }
      const own = await accountLedger({ data: { code: current?.code || "", from: fromDate || undefined, to: toDate || undefined } });
      const kids = await Promise.all(childCodes.map((code) => accountLedger({ data: { code, from: fromDate || undefined, to: toDate || undefined } })));
      return wholeView(mergeLedgers([own, ...kids]));
    },
    enabled: Boolean(current?.code) && !periodError,
  });

  if (!menu) return <Alert tone="danger">That list is not available.</Alert>;

  async function printAccount(pdf: boolean) {
    if (!ledger.data || !current || ledger.isFetching || periodError || printing) return;
    let data: ReturnType<typeof mergeLedgers> = ledger.data;
    if (!ledger.data.combined) {
      // Fix 703: the screen holds one page; print and PDF read the whole period, exactly as before.
      setPrinting(true);
      try {
        const own = await accountLedger({ data: { code: current.code, from: fromDate || undefined, to: toDate || undefined } });
        data = { ...own, combined: false };
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Could not load this ledger.");
        return;
      } finally {
        setPrinting(false);
      }
    }
    const fromLabel = fromDate || data.from;
    const toLabel = toDate || data.to || today;
    const typeLabel = kind === "bank" ? "Bank" : kind === "cash" ? "Cash" : kind === "loan" ? "Loan" : "Fixed Asset";
    const debit = money(data.lines.reduce((sum, line) => sum + line.debit, 0));
    const credit = money(data.lines.reduce((sum, line) => sum + line.credit, 0));
    // Fix 742: the common report platform; the columns come from Settings > Report design ("Cash, bank and loan account statement").
    const cols = resolveColumns("cash-bank-statement");
    const labelKey = cols.find((c) => !c.numeric)?.id ?? cols[0]?.id ?? "narration";
    const columns: ReportColumn[] = cols.map((c) => ({ key: c.id, label: c.label, numeric: c.numeric, width: c.width, align: c.align, fmt: c.fmt }));
    const currency = String(settings?.currency || "");
    const doc: ReportDocument = {
      title: `${typeLabel} account statement`,
      basis: data.combined ? "Including sub-accounts, each once." : "",
      reportKey: "cash-bank-statement",
      company: {
        company_name: settings?.company_name,
        address: settings?.address,
        phone: settings?.phone,
        email: settings?.email,
        vat_trn: settings?.vat_trn,
        logo_url: settings?.logo_url,
        currency: currency || undefined,
      },
      currency: currency || undefined,
      from: fromLabel,
      to: toLabel,
      identity: [{ label: "Account", value: `${current.code} ${current.name}` }, { label: "Type", value: typeLabel }],
      columns,
      rows: [
        { [labelKey]: "Opening balance", balance: data.opening, moneyRole: "total", rowKind: "open" },
        ...data.lines.map((line) => ({ date: line.date, no: line.no, narration: line.narration, debit: line.debit || "", credit: line.credit || "", balance: line.balance })),
        ...(data.lines.length ? [] : [{ [labelKey]: "No movements in this period.", rowKind: "muted" }]),
      ],
      totals: { [labelKey]: "Period total and closing balance", debit, credit, balance: data.closing },
      tiles: [
        { label: "Opening balance", value: data.opening, money: true },
        { label: "Total debit", value: debit, money: true },
        { label: "Total credit", value: credit, money: true },
        { label: "Closing balance", value: data.closing, money: true },
      ],
    };
    const title = `${typeLabel} ${current.code} ${fromLabel} to ${toLabel}`;
    const html = reportDocumentHtml(doc);
    if (pdf) exportReportPdf(title, html, { onError: setErr });
    else printHtml(title, html, { onError: setErr });
  }

  function blankAsset() {
    const year = new Date().getFullYear();
    setAssetRef("");
    setFaQty("");
    setFaRate("");
    setFaAsof(`${year}-01-01`);
    setFaResidual("");
    setParentId("");
    setManualCode(false);
  }

  function startAdd() {
    const addKind = kind === "loan" ? (loanAsset ? "loan-receivable" : "loan-payable") : menu.add;
    setEditId("");
    setName("");
    setBankName("");
    setBankNo("");
    setBankIban("");
    setBankSwift("");
    blankAsset();
    setCode(kind === "asset" ? "" : nextAccountCode(addKind, rows.map((row) => row.code)));
    setErr("");
    setOpen(true);
  }

  function startEdit(row: (typeof rows)[number]) {
    setEditId(row.id);
    setCode(row.code);
    setName(row.name);
    setLoanAsset(row.accountKind === "loan-receivable");
    setBankName(row.bankName || "");
    setBankNo(row.bankNo || "");
    setBankIban(row.bankIban || "");
    setBankSwift(row.bankSwift || "");
    setAssetRef(row.assetRef || "");
    setFaQty(row.faQty ? String(row.faQty) : "");
    setFaRate(row.faRate ? String(row.faRate) : "");
    setFaAsof(row.faAsof || "");
    setFaResidual(row.faResidual ? String(row.faResidual) : "");
    setParentId(row.parentId || "");
    setManualCode(false);
    setErr("");
    setOpen(true);
  }

  async function save() {
    const addKind = kind === "loan" ? (loanAsset ? "loan-receivable" : "loan-payable") : menu.add;
    const editing = rows.find((row) => row.id === editId);
    const fixed = kind === "asset" && (!editId || editing?.accountKind === "fixed-asset");
    try {
      if (fixed) {
        await saveFixedAsset({
          data: {
            id: editId || undefined,
            code,
            name,
            assetRef,
            qty: num(faQty),
            rate: num(faRate),
            asOf: faAsof,
            parentId,
            manualCode,
            residual: num(faResidual),
          },
        });
      } else {
        await saveAccount({
          data: {
            id: editId || undefined,
            code,
            name,
            type: addKind === "loan-payable" ? "LIABILITY" : "ASSET",
            accountKind: editId ? (editing?.accountKind || addKind) : addKind,
            bankName,
            bankNo,
            bankIban,
            bankSwift,
          },
        });
      }
      setOpen(false);
      await client.invalidateQueries({ queryKey: ["coa"] });
      await client.invalidateQueries({ queryKey: ["cash-ledger"] });
    } catch (error) {
      setErr(error instanceof Error ? error.message : "The account was not saved.");
    }
  }

  async function depreciate() {
    if (!current) return;
    setDepBusy(true);
    setDepErr("");
    try {
      await depreciateFixedAsset({ data: { id: current.id, date: depDate, amount: num(depAmt), requestId: depRequest } });
      setDepOpen(false);
      setDepAmt("");
      await client.invalidateQueries({ queryKey: ["coa"] });
      await client.invalidateQueries({ queryKey: ["cash-ledger"] });
    } catch (error) {
      setDepErr(error instanceof Error ? error.message : "Depreciation was not posted.");
    } finally {
      setDepBusy(false);
    }
  }

  async function classify(row: (typeof rows)[number]) {
    const addKind = kind === "loan" ? "loan-payable" : menu.add;
    await saveAccount({
      data: { id: row.id, code: row.code, name: row.name, type: row.type, accountKind: addKind, reportGroup: row.reportGroup },
    });
    await client.invalidateQueries({ queryKey: ["coa"] });
  }

  const editing = rows.find((row) => row.id === editId);
  const fixedForm = kind === "asset" && (!editId || editing?.accountKind === "fixed-asset");
  const editingRollup = Boolean(editing && isRollupParent(editing.code, rows.filter((row) => row.parentId === editing.id).length));
  const openingLocked = Boolean(editing?.used) || editingRollup || (!editId && !parentId);
  const openingPreview = money(num(faQty) * num(faRate));
  const depBase = current?.accountKind === "fixed-asset" ? money(current.nbv ?? current.balance) : (current?.balance || 0);
  const depNew = money(depBase - num(depAmt));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold">{menu.title}</h1>
          <p className="text-sm text-muted">These are the same chart accounts. Balances come from the ledger. Cheques stay in Accounting.</p>
        </div>
        {can("accounts", "add") ? <Button type="button" onClick={startAdd}>Add</Button> : null}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={showInactive} onChange={(event) => setShowInactive(event.target.checked)} />
        Show inactive accounts
      </label>
      {unclassified.length ? (
        <Card className="space-y-2">
          <h2 className="font-semibold">Needs a class</h2>
          <p className="text-sm text-muted">These accounts stay on the chart. They are not listed here until you classify them. Nothing already posted is moved.</p>
          {unclassified.map((row) => (
            <div key={row.id} className="flex items-center justify-between gap-3 text-sm">
              <span>{row.code} {row.name}</span>
              {can("accounts", "edit") ? <Button type="button" variant="secondary" onClick={() => void classify(row)}>Use in {menu.title}</Button> : null}
            </div>
          ))}
        </Card>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
        <Card className="space-y-1 p-2">
          {kind === "asset" ? (
            <>
              {assetParents.map((parent) => (
                <div key={parent.id}>
                  <button type="button" className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm ${current?.id === parent.id ? "bg-sunken" : ""}`} onClick={() => setSelected(parent.code)}>
                    <span>{parent.name}<span className="block text-xs text-muted">{parent.code} · parent</span></span>
                    <span className="tabular-nums">{formatCurrency(money(parent.balance + assetChildren(parent.id).reduce((sum, row) => sum + assetNbv(row), 0)))}</span>
                  </button>
                  {assetChildren(parent.id).map((row) => (
                    <button key={row.id} type="button" className={`flex w-full items-center justify-between rounded-md py-2 pr-3 text-left text-sm ${current?.id === row.id ? "bg-sunken" : ""}`} style={{ paddingLeft: 28 }} onClick={() => setSelected(row.code)}>
                      <span>{row.name}<span className="block text-xs text-muted">{row.code}</span></span>
                      <span className="tabular-nums">{formatCurrency(assetNbv(row))}</span>
                    </button>
                  ))}
                </div>
              ))}
              {unassignedAssets.length ? <p className="px-3 pt-2 text-xs font-semibold uppercase text-muted">Unassigned fixed assets</p> : null}
              {unassignedAssets.map((row) => (
                <button key={row.id} type="button" className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm ${current?.id === row.id ? "bg-sunken" : ""}`} onClick={() => setSelected(row.code)}>
                  <span>{row.name}<span className="block text-xs text-muted">{row.code} · not guessed</span></span>
                  <span className="tabular-nums">{formatCurrency(row.balance)}</span>
                </button>
              ))}
              {shown.filter((row) => row.accountKind === "accum-dep").map((row) => (
                <button key={row.id} type="button" className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm ${current?.id === row.id ? "bg-sunken" : ""}`} onClick={() => setSelected(row.code)}>
                  <span>{row.name}<span className="block text-xs text-muted">{row.code} · {rows.find((owner) => owner.contraAccountId === row.id) ? `linked to ${rows.find((owner) => owner.contraAccountId === row.id)?.code}` : "unallocated accumulated depreciation"}{row.balance > 0.009 ? " · debit balance, review" : ""}</span></span>
                  <span className="tabular-nums">{formatCurrency(row.balance)}</span>
                </button>
              ))}
            </>
          ) : shown.map((row) => (
            <button
              key={row.id}
              type="button"
              className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm ${current?.id === row.id ? "bg-sunken" : ""}`}
              onClick={() => setSelected(row.code)}
            >
              <span>
                {row.name}
                {!row.isActive ? <span className="ml-2 text-xs text-muted">Inactive</span> : null}
                <span className="block text-xs text-muted">{row.code}{row.accountKind === "accum-dep" ? " · accumulated depreciation" : ""}{row.accountKind === "loan-receivable" ? " · receivable" : ""}{reconciled?.[row.code] ? ` · Reconciled up to ${formatDate(reconciled[row.code])}` : ""}</span>
              </span>
              <span className="tabular-nums">{formatCurrency(row.balance)}</span>
            </button>
          ))}
          {!shown.length ? <p className="px-3 py-4 text-sm text-muted">No accounts in this list yet.</p> : null}
        </Card>
        <Card className="space-y-3">
          {current ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold">{current.name}</h2>
                  <p className="text-sm text-muted">{current.code}{current.assetRef ? ` · asset code ${current.assetRef}` : ""}{current.accountKind === "fixed-asset" ? ` · cost ${formatCurrency(current.balance)} · accumulated ${formatCurrency(current.accumulated || 0)} · net book value ${formatCurrency(current.nbv ?? current.balance)}` : ` · balance ${formatCurrency(current.balance)}`}</p>
                  {current.accountKind === "fixed-asset" && !current.contraAccountId && current.faQty * current.faRate - current.balance > 0.02 ? <p className="text-sm text-muted">This cost ledger is below the recorded opening. Old depreciation may still sit on the cost account. It was not reclassified.</p> : null}
                  {current.accountKind === "accum-dep" && current.balance > 0.009 ? <p className="text-sm text-muted">This contra account has a debit balance. It is shown as posted and was not hidden.</p> : null}
                  {rollup ? <p className="text-sm text-muted">Own ledger {formatCurrency(current.balance)} · with assets under it {formatCurrency(rollupValue)}. The balance sheet counts each account once.</p> : null}
                  {rollup && Math.abs(current.balance) > 0.009 ? <p className="text-sm text-muted">Unallocated legacy balance {formatCurrency(current.balance)} stays on this account. It is not split across the assets under it.</p> : null}
                  {current.accountKind === "fixed-asset" && current.faQty ? (
                    <p className="text-sm text-muted">Quantity {current.faQty}{current.faRate ? ` · opening ${formatCurrency(money(current.faQty * current.faRate))}` : ""}{current.faAsof ? ` as of ${current.faAsof}` : ""}</p>
                  ) : null}
                  {current.accountKind === "bank" ? (
                    <p className="text-sm text-muted">
                      {current.bankName || "Bank"} {current.bankNo ? `· ${maskAccountNo(current.bankNo)}` : ""} {current.bankSwift ? `· ${current.bankSwift}` : ""} {current.bankIban ? `· ${maskAccountNo(current.bankIban)}` : ""}
                    </p>
                  ) : null}
                </div>
                {can("accounts", "edit") ? (
                  <div className="flex gap-2">
                    {current.accountKind === "fixed-asset" && !rollup ? (
                      <>
                      <Button
                        type="button"
                        onClick={() => {
                          setDepDate(new Date().toISOString().slice(0, 10));
                          setDepAmt("");
                          setDepRequest(nid());
                          setDepErr("");
                          setDepOpen(true);
                        }}
                      >
                        Depreciate
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          void previewAssetReclass().then((row) => {
                            setDepErr("");
                            window.alert(`Eligible old depreciation lines: ${row.eligible}. Already reclassified: ${row.already}. Unresolved: ${row.unresolved.length}. Nothing was posted.`);
                          }).catch((error: unknown) => setDepErr(error instanceof Error ? error.message : "The preview was not ready."));
                        }}
                      >
                        Preview old depreciation
                      </Button>
                      </>
                    ) : null}
                    <Button type="button" variant="secondary" onClick={() => startEdit(current)}>Edit</Button>
                  </div>
                ) : null}
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="From">
                  <Input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} />
                </Field>
                <Field label="To">
                  <Input type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} />
                </Field>
                {can("accounts", "view") ? (
                  <div className="flex items-end gap-2">
                    <Button type="button" variant="secondary" disabled={!ledger.data || ledger.isFetching || printing || Boolean(periodError)} onClick={() => void printAccount(false)}>Print</Button>
                    <Button type="button" variant="secondary" disabled={!ledger.data || ledger.isFetching || printing || Boolean(periodError)} onClick={() => void printAccount(true)}>PDF</Button>
                  </div>
                ) : null}
              </div>
              <p className="text-xs text-muted">
                {periodError || `Showing ${fromDate || ledger.data?.from || "the start of the books"} to ${toDate || ledger.data?.to || today}. A blank From is the full history. To defaults to today.`}
                {ledger.data?.combined ? " Subaccounts are included once. The parent rollup is not added on top of them." : rollup ? " This is this account’s own ledger." : ""}
              </p>
              {rollup ? (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={includeKids} onChange={(event) => setIncludeKids(event.target.checked)} />
                  Include subaccounts
                </label>
              ) : null}
              {ledger.isError ? <Alert tone="danger">{ledger.error instanceof Error ? ledger.error.message : "Could not load this ledger."}</Alert> : null}
              {ledger.isFetching ? <p className="text-sm text-muted">Loading ledger…</p> : null}
              {!ledger.isFetching && ledger.data ? (
              <div className="overflow-x-auto">
                <ResizableListTable listId="cash-assets-movements" className="w-full text-sm">
                  <thead className="text-left text-xs uppercase text-muted">
                    <tr><th>Date</th><th>Ref</th><th>Narration</th><th className="text-right">Dr</th><th className="text-right">Cr</th><th className="text-right">Balance</th></tr>
                  </thead>
                  <tbody>
                    <tr className="border-t border-border">
                      <td colSpan={3}>Opening balance</td>
                      <td />
                      <td />
                      <td className="text-right tabular-nums">{formatCurrency(ledger.data.opening)}</td>
                    </tr>
                    {ledger.data.page > 1 ? (
                      <tr className="border-t border-border text-muted">
                        <td colSpan={3}>Brought forward from earlier pages</td>
                        <td />
                        <td />
                        <td className="text-right tabular-nums">{formatCurrency(ledger.data.pageOpening)}</td>
                      </tr>
                    ) : null}
                    {ledger.data.lines.map((line, index) => (
                      <tr key={`${line.date}-${line.no}-${index}`} className="border-t border-border">
                        <td>{line.date}</td>
                        <td>{line.no}</td>
                        <td className="whitespace-normal">{line.narration}</td>
                        <td className="text-right tabular-nums">{line.debit ? formatCurrency(line.debit) : ""}</td>
                        <td className="text-right tabular-nums">{line.credit ? formatCurrency(line.credit) : ""}</td>
                        <td className="text-right tabular-nums">{formatCurrency(line.balance)}</td>
                      </tr>
                    ))}
                    {!ledger.data.lines.length ? <tr><td colSpan={6} className="border-t border-border py-4 text-muted">No movements in this period.</td></tr> : null}
                    <tr className="border-t border-border font-semibold">
                      <td colSpan={3}>Closing balance</td>
                      <td className="text-right tabular-nums">{formatCurrency(ledger.data.debit)}</td>
                      <td className="text-right tabular-nums">{formatCurrency(ledger.data.credit)}</td>
                      <td className="text-right tabular-nums">{formatCurrency(ledger.data.closing)}</td>
                    </tr>
                  </tbody>
                </ResizableListTable>
                {ledger.data.pages > 1 ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-muted">
                      Lines {(ledger.data.page - 1) * LEDGER_PAGE_SIZE + 1}–{Math.min(ledger.data.page * LEDGER_PAGE_SIZE, ledger.data.count)} of {ledger.data.count} · page {ledger.data.page} of {ledger.data.pages}. Totals and closing are for the whole period.
                    </span>
                    <Button type="button" variant="secondary" disabled={ledger.data.page <= 1} onClick={() => goToPage(1)}>First</Button>
                    <Button type="button" variant="secondary" disabled={ledger.data.page <= 1} onClick={() => goToPage(ledger.data!.page - 1)}>Previous</Button>
                    <Button type="button" variant="secondary" disabled={ledger.data.page >= ledger.data.pages} onClick={() => goToPage(ledger.data!.page + 1)}>Next</Button>
                    <Button type="button" variant="secondary" disabled={ledger.data.page >= ledger.data.pages} onClick={() => goToPage(ledger.data!.pages)}>Last</Button>
                  </div>
                ) : null}
              </div>
              ) : null}
              <Link to="/accounts" className="text-sm text-primary">Open in Chart of Accounts</Link>
            </>
          ) : <p className="text-sm text-muted">Select an account.</p>}
        </Card>
      </div>
      {open ? (
        <Card className="space-y-3">
          <h2 className="font-semibold">{fixedForm ? (editId ? "Edit fixed asset" : "New fixed asset") : editId ? "Edit account" : `New ${menu.title.slice(0, -1)}`}</h2>
          {err ? <Alert tone="danger">{err}</Alert> : null}
          {fixedForm ? (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Fixed asset name">
                  <Input value={name} onChange={(event) => setName(event.target.value)} />
                </Field>
                <Field label="Asset code">
                  <Input value={assetRef} onChange={(event) => setAssetRef(event.target.value)} placeholder="Optional" />
                </Field>
                <Field label="Parent fixed-asset account" className="sm:col-span-2">
                  <Select
                    value={parentId}
                    disabled={Boolean(editId && rows.find((row) => row.id === editId)?.used && Boolean(rows.find((row) => row.id === editId)?.parentId))}
                    onChange={(event) => {
                      const next = event.target.value;
                      setParentId(next);
                      const parent = rows.find((row) => row.id === next);
                      if (parent && !manualCode && !editId) setCode(nextChildCode(parent.code, rows.map((row) => row.code)));
                    }}
                  >
                    <option value="">Choose parent</option>
                    {rows.filter((row) => row.accountKind === "fixed-asset" && row.isActive && !row.parentId && row.code !== "4004" && (isCategoryParentCode(row.code) || rows.some((child) => child.parentId === row.id))).map((row) => (
                      <option key={row.id} value={row.id}>{row.code} {row.name}</option>
                    ))}
                  </Select>
                </Field>
              </div>
              <div>
                <h3 className="mb-2 text-sm font-semibold">Asset details</h3>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Opening quantity">
                    <Input type="number" min="0" step="1" value={faQty} disabled={openingLocked} onChange={(event) => setFaQty(event.target.value)} />
                  </Field>
                  <Field label="At price/unit">
                    <Input type="number" min="0" step="0.01" value={faRate} disabled={openingLocked} onChange={(event) => setFaRate(event.target.value)} />
                  </Field>
                  <Field label="As of date">
                    <Input type="date" value={faAsof} disabled={openingLocked} onChange={(event) => setFaAsof(event.target.value)} />
                  </Field>
                  <Field label="Residual value">
                    <Input type="number" min="0" step="0.01" value={faResidual} onChange={(event) => setFaResidual(event.target.value)} placeholder="0" />
                  </Field>
                </div>
              </div>
              <p className="text-sm">
                Opening value: <span className="font-semibold text-primary">{formatCurrency(openingPreview)}</span>
                <span className="mt-1 block text-muted">
                  Ledger code {code || "—"}.
                  {editingRollup
                    ? " A parent account does not take a new opening. Enter each asset on its own ledger."
                    : " Saving a value on an individual asset posts one journal: debit that asset, credit Opening Balance Equity. It is not posted again."}
                </span>
              </p>
              {can("accounts", "edit") && !editId ? (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={manualCode} onChange={(event) => setManualCode(event.target.checked)} />
                  Choose the ledger code under this parent
                </label>
              ) : null}
              {manualCode && !editId ? (
                <Field label="Ledger code">
                  <Input value={code} onChange={(event) => setCode(event.target.value)} placeholder="4001-001" />
                </Field>
              ) : null}
            </div>
          ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name"><Input value={name} onChange={(event) => setName(event.target.value)} /></Field>
            <Field label="Code"><Input value={code} onChange={(event) => setCode(event.target.value)} disabled={Boolean(editId && rows.find((row) => row.id === editId)?.used)} /></Field>
            {kind === "loan" && !editId ? (
              <label className="flex items-center gap-2 text-sm sm:col-span-2">
                <input type="checkbox" checked={loanAsset} onChange={(event) => { setLoanAsset(event.target.checked); setCode(nextAccountCode(event.target.checked ? "loan-receivable" : "loan-payable", rows.map((row) => row.code))); }} />
                This loan is money owed to us (asset). Leave it off for a loan we must repay.
              </label>
            ) : null}
            {kind === "bank" ? (
              <>
                <Field label="Bank name"><Input value={bankName} onChange={(event) => setBankName(event.target.value)} /></Field>
                <Field label="Account number"><Input value={bankNo} onChange={(event) => setBankNo(event.target.value)} /></Field>
                <Field label="IBAN"><Input value={bankIban} onChange={(event) => setBankIban(event.target.value)} /></Field>
                <Field label="SWIFT"><Input value={bankSwift} onChange={(event) => setBankSwift(event.target.value)} /></Field>
              </>
            ) : null}
          </div>
          )}
          <div className="flex gap-2">
            <Button type="button" onClick={() => void save()}>Save</Button>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </Card>
      ) : null}
      {depOpen && current ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-ink/50 p-4" role="dialog" aria-modal="true" aria-labelledby="depreciate-title">
          <Card className="w-full max-w-md space-y-3">
            <div className="flex items-start justify-between gap-3">
              <h2 id="depreciate-title" className="text-lg font-semibold">Depreciate</h2>
              <button type="button" className="rounded-md px-2 py-1 text-muted" onClick={() => setDepOpen(false)} aria-label="Close">×</button>
            </div>
            <div>
              <div className="font-medium">{current.name}</div>
              <p className="text-sm text-muted">Cost {formatCurrency(current.balance)}. Accumulated depreciation {formatCurrency(current.accumulated || 0)}. Net book value {formatCurrency(current.nbv ?? current.balance)}. Residual {formatCurrency(current.faResidual || 0)}. Available {formatCurrency(current.available || 0)}.</p>
            </div>
            {depErr ? <Alert tone="danger">{depErr}</Alert> : null}
            <Field label="Date">
              <Input type="date" value={depDate} onChange={(event) => setDepDate(event.target.value)} />
            </Field>
            <Field label="Depreciate by">
              <Input type="number" min="0" step="0.01" value={depAmt} onChange={(event) => setDepAmt(event.target.value)} placeholder="AED" />
            </Field>
              <p className="text-sm">New net book value: <span className="font-semibold text-primary">{formatCurrency(depNew)}</span></p>
            <p className="text-xs text-muted">Saving debits depreciation expense and credits this asset's accumulated depreciation account. The cost ledger stays the same. VAT is not added. The same save is not posted twice.</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setDepOpen(false)}>Cancel</Button>
              <Button type="button" disabled={depBusy} onClick={() => void depreciate()}>{depBusy ? "Saving…" : "Save"}</Button>
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
