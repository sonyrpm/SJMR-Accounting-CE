import { ResizableListTable } from "@/components/list-column-resize";
import { createFileRoute, Link } from "@tanstack/react-router";
import { balanceText, partyListsOn } from "@/lib/party-lists";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Card, Field, Input, Select, Textarea } from "@/components/ui";
import { nid } from "@/lib/ids";
import { SearchSelect } from "@/components/search-select";
import { RowMenu } from "@/components/row-menu";
import { listAccounts } from "@/lib/server/ledger";
import { listCustomers } from "@/lib/server/masters";
import { listJobs } from "@/lib/server/jobs";
import {
  getAdjustDefaults,
  getInventoryAdjustment,
  listAdjustStock,
  listInventoryAdjustments,
  previewAdjust,
  removeInventoryAdjustment,
  saveInventoryAdjustment,
} from "@/lib/server/inventory-adjust";
import { PURPOSES, FTA_VAT_NOTE, type AdjustMode, type QtyEntry } from "@/lib/inventory-adjust-model";
import { confirmTransactionSave } from "@/lib/confirm-transaction";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { useApp } from "@/lib/use-app";
import { jobWorkOn } from "@/lib/module-flags";
import { formatCurrency } from "@/lib/utils";
import { downloadExcel, printHtml } from "@/lib/report-export";
import { adjustmentListPack } from "@/lib/list-packs";
import { saveReportPdf } from "@/lib/pdf-service";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";
import { activeCurrency } from "@/lib/amount-format";
import { openAppPath } from "@/lib/doc-window";
import { QuickAdjustDialog, type QuickItem } from "@/components/quick-adjust-dialog";

export const Route = createFileRoute("/_authed/inventory-adjustments")({ component: Page });

type StockRow = Awaited<ReturnType<typeof listAdjustStock>>[number];
type Line = {
  itemId: string;
  code: string;
  name: string;
  unit: string;
  onHand: number;
  value: number;
  enteredUnit: string;
  factor: number;
  enteredQty: string;
  targetValue: string;
  receiveCost: string;
  accountCode: string;
};

const TAX = new Set(["FREE_SUPPLY", "WARRANTY", "COMPANY_USE"]);

function emptyLine(row: StockRow): Line {
  return {
    itemId: row.id,
    code: row.code,
    name: row.name,
    unit: row.unit,
    onHand: row.onHand,
    value: row.value,
    enteredUnit: row.unit,
    factor: 1,
    enteredQty: "",
    targetValue: "",
    receiveCost: "",
    accountCode: "",
  };
}

function Page() {
  const { can, settings } = useApp();
  const qc = useQueryClient();
  const [tab, setTab] = useState<"stock" | "form" | "history">("stock");
  const [q, setQ] = useState("");
  const [inactive, setInactive] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [mode, setMode] = useState<AdjustMode>("QUANTITY");
  const [purpose, setPurpose] = useState<(typeof PURPOSES)[number]["id"]>("COMPANY_USE");
  const [qtyEntry, setQtyEntry] = useState<QtyEntry>("ISSUE");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [account, setAccount] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [jobId, setJobId] = useState("");
  const [memo, setMemo] = useState("");
  const [taxDecision, setTaxDecision] = useState("");
  const [taxNote, setTaxNote] = useState("");
  const [taxRef, setTaxRef] = useState("");
  const [zeroCost, setZeroCost] = useState(false);
  const [docId, setDocId] = useState("");
  const [requestId, setRequestId] = useState(() => nid());
  const [err, setErr] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string>("");
  const [mixedAccounts, setMixedAccounts] = useState(false);
  const [applyHeader, setApplyHeader] = useState(true);
  const [quick, setQuick] = useState<QuickItem | null>(null);
  const stock = useQuery({ queryKey: ["adjust-stock", inactive], queryFn: () => listAdjustStock({ data: { includeInactive: inactive } }) });
  const history = useQuery({ queryKey: ["adjust-history"], queryFn: () => listInventoryAdjustments({ data: { q: "" } }) });
  const [listErr, setListErr] = useState("");
  const listBusy = useRef(false);
  async function listOutput(how: "print" | "pdf" | "excel") {
    if (listBusy.current) return;
    listBusy.current = true;
    setListErr("");
    try {
      const pack = adjustmentListPack(history.data || [], {
        currency: activeCurrency(),
        company: { company_name: settings?.company_name || "", address: settings?.address, phone: settings?.phone, email: settings?.email, vat_trn: settings?.vat_trn, logo_url: settings?.logo_url },
      });
      if (how === "excel") { await downloadExcel(pack.file, pack.sheets); return; }
      const blocked = printSizeVerdict(pack.fullHtml) || await heavyJobBlocked();
      if (blocked) throw new Error(blocked);
      if (how === "print") printHtml(pack.title, pack.fullHtml, { onError: setListErr });
      else {
        const result = await saveReportPdf({ filename: `${pack.file}.pdf`, html: pack.fullHtml, module: "Report" });
        if (!result.ok) throw new Error(result.error || "Could not save PDF.");
      }
    } catch (e) {
      setListErr(e instanceof Error ? e.message : "Could not export the list.");
    } finally { listBusy.current = false; }
  }
  const accounts = useQuery({ queryKey: ["accounts", "adjust"], queryFn: () => listAccounts({ data: { q: "" } }) });
  const customers = useQuery({ queryKey: ["customers", "adjust"], queryFn: () => listCustomers({ data: { q: "" } }), enabled: can("customers", "view") });
  const defaults = useQuery({ queryKey: ["adjust-defaults"], queryFn: () => getAdjustDefaults() });
  const jobsOn = jobWorkOn(settings) && can("jobs", "view");
  const jobs = useQuery({ queryKey: ["jobs", "adjust"], queryFn: () => listJobs(), enabled: jobsOn });

  useEffect(() => {
    const item = new URLSearchParams(window.location.search).get("item");
    if (!item || !stock.data) return;
    const row = stock.data.find((entry) => entry.id === item);
    if (!row) return;
    setLines((curr) => (curr.some((line) => line.itemId === row.id) ? curr : [...curr, emptyLine(row)]));
    setTab("form");
  }, [stock.data]);

  useEffect(() => {
    const code = defaults.data?.accounts?.[purpose];
    if (code && !account) setAccount(code);
  }, [purpose, defaults.data, account]);

  const visible = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (stock.data || []).filter((row) => {
      const text = `${row.code} ${row.name} ${row.category} ${row.unit} ${row.secondary}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [stock.data, q]);

  function addRows(rows: StockRow[]) {
    setLines((curr) => {
      const next = [...curr];
      for (const row of rows) {
        if (!row.stock) continue;
        if (!next.some((line) => line.itemId === row.id)) next.push(emptyLine(row));
      }
      return next;
    });
    setTab("form");
    setPreview("");
  }

  function draft() {
    return {
      id: docId || undefined,
      clientRequestId: requestId,
      date,
      mode,
      purpose,
      qtyEntry,
      accountCode: account,
      customerId,
      jobId: jobsOn ? jobId : "",
      memo,
      taxDecision,
      taxNote,
      taxRef,
      acknowledgeZero: zeroCost,
      allowMixedAccounts: mixedAccounts && !applyHeader,
      lines: lines.map((line) => ({
        itemId: line.itemId,
        enteredUnit: line.enteredUnit,
        enteredQty: Number(line.enteredQty || 0),
        snapshotBase: line.onHand,
        targetValue: mode === "QUANTITY" ? null : Number(line.targetValue || 0),
        receiveUnitCost: qtyEntry === "ISSUE" || mode === "VALUE" ? null : Number(line.receiveCost || 0),
        accountCode: applyHeader || !line.accountCode ? account : line.accountCode,
      })),
    };
  }

  async function previewPost() {
    setErr("");
    setBusy(true);
    try {
      const plan = await previewAdjust({ data: draft() });
      const text = plan.lines.map((line) => `${line.code}: qty ${line.beforeQty} → ${line.afterQty}, value ${formatCurrency(line.beforeValue)} → ${formatCurrency(line.afterValue)} (quantity ${formatCurrency(line.qtyCost)}, residual ${formatCurrency(line.residual)})`).join("\n");
      const journal = plan.journal.map((line) => `${line.code} Dr ${line.debit || 0} Cr ${line.credit || 0}`).join("\n");
      setPreview(`${plan.warnings.join("\n")}\n${text}\n${journal}`.trim());
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Preview failed");
    } finally {
      setBusy(false);
    }
  }

  async function save(next: "stay" | "close" | "new") {
    if (busy) return;
    setErr("");
    if (!(await confirmTransactionSave("inventory adjustment"))) return;
    setBusy(true);
    try {
      const saved = await saveInventoryAdjustment({ data: draft() });
      setInfo(`${saved.reference} saved.${saved.warnings.length ? ` ${saved.warnings.join(" ")}` : ""}`);
      setDocId(saved.id);
      if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("sjmr-books-changed"));
      await qc.invalidateQueries({ queryKey: ["adjust-stock"] });
      await qc.invalidateQueries({ queryKey: ["adjust-history"] });
      await qc.invalidateQueries({ queryKey: ["items"] });
      if (next === "new") {
        setLines([]);
        setMemo("");
        setDocId("");
        setMixedAccounts(false);
        setApplyHeader(true);
        setRequestId(nid());
        setPreview("");
        setTab("form");
      } else if (next === "close") {
        setTab("history");
        setPreview("");
        setRequestId(nid());
      } else {
        await openDoc(saved.id);
      }
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Not saved");
    } finally {
      setBusy(false);
    }
  }

  async function openDoc(id: string) {
    const doc = await getInventoryAdjustment({ data: { id } });
    setDocId(doc.id);
    setDate(doc.date);
    setMode(doc.mode as AdjustMode);
    setPurpose(doc.purpose as typeof purpose);
    setQtyEntry((doc.qtyEntry || "ISSUE") as QtyEntry);
    setAccount(doc.accountCode);
    setCustomerId(doc.customerId);
    setJobId(doc.jobId || "");
    setMemo(doc.memo);
    setTaxDecision(doc.taxDecision);
    setTaxNote(doc.taxNote);
    setTaxRef(doc.taxRef);
    setLines(doc.lines.map((line) => ({
      itemId: line.itemId,
      code: line.code,
      name: line.name,
      unit: line.enteredUnit,
      onHand: line.beforeQty,
      value: line.beforeValue,
      enteredUnit: line.enteredUnit,
      factor: line.factor,
      enteredQty: String(line.enteredQty),
      targetValue: String(line.afterValue),
      receiveCost: "",
      accountCode: line.accountCode,
    })));
    const codes = new Set(doc.lines.map((line) => line.accountCode).filter(Boolean));
    const mixed = codes.size > 1;
    setMixedAccounts(mixed);
    setApplyHeader(!mixed);
    setRequestId(nid());
    setTab("form");
    setPreview("Opened saved lines. Preview again before you change quantity or value. The figures above are the posted document, not a new estimate.");
  }

  const accountItems = (accounts.data || []).map((row) => ({ id: row.code, code: row.code, name: row.name }));
  const smartLists = partyListsOn(settings, can("partyLists", "view"));
  const customerItems = (customers.data || []).map((row) => ({ ...row, code: row.customer_code || "" }));
  const jobItems = (jobs.data?.jobs || [])
    .filter((row) => !customerId || row.customerId === customerId)
    .map((row) => ({ id: row.id, code: row.jobNo, name: row.name }));
  const canSave = docId
    ? can("inventory", "edit")
    : mode === "QUANTITY"
      ? can("inventory", "add")
      : can("inventory", "edit");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold">Inventory adjustments</h1>
          <p className="text-sm text-muted">Stock and the general ledger move together, at carrying cost. This does not assemble a machine or raise a sales invoice.</p>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant={tab === "stock" ? "primary" : "secondary"} onClick={() => setTab("stock")}>Stock</Button>
          <Button type="button" variant={tab === "form" ? "primary" : "secondary"} onClick={() => setTab("form")}>Adjustment</Button>
          <Button type="button" variant={tab === "history" ? "primary" : "secondary"} onClick={() => setTab("history")}>History</Button>
        </div>
      </div>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {info ? <Alert tone="success">{info}</Alert> : null}

      {quick ? <QuickAdjustDialog item={quick} onClose={() => setQuick(null)} onSaved={(text) => {
        setQuick(null);
        setInfo(text);
        void qc.invalidateQueries({ queryKey: ["adjust-stock"] });
        void qc.invalidateQueries({ queryKey: ["adjust-history"] });
        void qc.invalidateQueries({ queryKey: ["items"] });
      }} /> : null}
      {tab === "stock" ? (
        <Card className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Input className="max-w-md" value={q} placeholder="Search code, name, category or unit" onChange={(e) => setQ(e.target.value)} />
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} /> Inactive</label>
            <Button type="button" variant="secondary" disabled={!picked.length} onClick={() => addRows((stock.data || []).filter((row) => picked.includes(row.id)))}>Add selected</Button>
            <Button type="button" onClick={() => { setLines([]); setDocId(""); setRequestId(nid()); setTab("form"); }}>New adjustment</Button>
          </div>
          <div className="overflow-x-auto">
            <ResizableListTable listId="inventory-adjustment-items" className="w-full text-sm">
              <thead><tr className="border-b text-left text-muted"><th></th><th>Code</th><th>Name</th><th>Category</th><th>Unit</th><th>On hand</th><th>Cost</th><th>Value</th><th></th></tr></thead>
              <tbody>
                {visible.map((row) => (
                  <tr key={row.id} className="border-b">
                    <td><input type="checkbox" aria-label={`Choose ${row.name}`} disabled={!row.stock} checked={picked.includes(row.id)} onChange={(e) => setPicked((curr) => e.target.checked ? [...curr, row.id] : curr.filter((id) => id !== row.id))} /></td>
                    <td className="font-mono text-xs">{row.code}</td>
                    <td>{row.name}</td>
                    <td>{row.category}</td>
                    <td>{row.unit}{row.secondary ? ` / ${row.secondary} × ${row.factor}` : ""}</td>
                    <td>{row.onHand}</td>
                    <td>{formatCurrency(row.unitCost)}</td>
                    <td>{formatCurrency(row.value)}</td>
                    <td>{row.stock ? <div className="flex gap-1">{can("inventory", "add") ? <Button type="button" onClick={() => setQuick(row)}>Quick adjust</Button> : null}<Button type="button" variant="secondary" onClick={() => addRows([row])}>Adjust</Button></div> : <span className="text-xs text-muted">Not a stock item</span>}</td>
                  </tr>
                ))}
              </tbody>
            </ResizableListTable>
          </div>
        </Card>
      ) : null}

      {tab === "form" ? (
        <Card className="space-y-3">
          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field label="Type">
              <Select value={mode} onChange={(e) => setMode(e.target.value as AdjustMode)}>
                <option value="QUANTITY">Quantity</option>
                <option value="VALUE">Total value</option>
                <option value="BOTH">Quantity and total value</option>
              </Select>
            </Field>
            <Field label="Purpose">
              <Select value={purpose} onChange={(e) => setPurpose(e.target.value as typeof purpose)}>
                {PURPOSES.map((row) => <option key={row.id} value={row.id}>{row.label}</option>)}
              </Select>
            </Field>
            {mode !== "VALUE" ? (
              <Field label="Quantity entry">
                <Select value={qtyEntry} onChange={(e) => setQtyEntry(e.target.value as QtyEntry)}>
                  <option value="ISSUE">Issue / use</option>
                  <option value="RECEIVE">Increase</option>
                  <option value="COUNT">Physical count</option>
                </Select>
              </Field>
            ) : null}
            <Field label="Adjustment account">
              <SearchSelect items={accountItems} value={account} onChange={(code) => {
                setAccount(code);
                setApplyHeader(true);
                setLines((curr) => curr.map((line) => ({ ...line, accountCode: code })));
                setPreview("");
              }} placeholder="Search account" getLabel={(row) => `${row.code} ${row.name}`} getCode={(row) => row.code} />
            </Field>
            {can("customers", "view") ? (
              <Field label="Customer (no receivable)">
                <SearchSelect items={customerItems} value={customerId} onChange={(id) => { setCustomerId(id); setJobId(""); }} placeholder="Optional" getLabel={(row) => row.name} getCode={(row) => row.code} getMeta={smartLists ? (row) => `Balance ${balanceText(row.balance)}` : undefined} />
              </Field>
            ) : null}
            {jobsOn ? (
              <Field label="Job or production reference">
                <SearchSelect items={jobItems} value={jobId} onChange={setJobId} placeholder="Optional" getLabel={(row) => `${row.code} ${row.name}`} getCode={(row) => row.code} />
              </Field>
            ) : null}
          </div>
          {mixedAccounts && !applyHeader ? <Alert tone="danger">This adjustment has more than one line account. Choosing an account applies it to every line. Stock is not reposted when only the account changes.</Alert> : null}
          <Field label="Reason"><Textarea value={memo} onChange={(e) => setMemo(e.target.value)} /></Field>
          {TAX.has(purpose) ? (
            <div className="space-y-2 rounded-md border border-border p-3">
              <p className="text-sm">{FTA_VAT_NOTE}</p>
              <Field label="VAT review">
                <Select value={taxDecision} onChange={(e) => setTaxDecision(e.target.value)}>
                  <option value="">Not reviewed</option>
                  <option value="no_deemed_supply">No deemed supply — explanation required</option>
                  <option value="vat_document_linked">Separate tax document already approved</option>
                </Select>
              </Field>
              <Field label="Review note"><Input value={taxNote} onChange={(e) => setTaxNote(e.target.value)} /></Field>
              <Field label="Tax document reference"><Input value={taxRef} onChange={(e) => setTaxRef(e.target.value)} /></Field>
            </div>
          ) : null}
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={zeroCost} onChange={(e) => setZeroCost(e.target.checked)} /> <span>I confirm a zero carrying cost. No revenue or receivable is created.</span></label>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-muted"><th>Item</th><th>On hand</th><th>Value</th><th>{qtyEntry === "COUNT" ? "Counted qty" : "Quantity"}</th><th>Unit</th>{mode !== "QUANTITY" ? <th>Target value</th> : null}{qtyEntry !== "ISSUE" && mode !== "VALUE" ? <th>Cost / unit</th> : null}<th></th></tr></thead>
              <tbody>
                {lines.map((line) => (
                  <tr key={line.itemId} className="border-b">
                    <td>{line.code} {line.name}</td>
                    <td>{line.onHand} {line.unit}</td>
                    <td>{formatCurrency(line.value)}</td>
                    <td><Input aria-label={`Quantity of ${line.name}`} value={line.enteredQty} onChange={(e) => setLines((curr) => curr.map((row) => row.itemId === line.itemId ? { ...row, enteredQty: e.target.value } : row))} /></td>
                    <td><Input aria-label={`Unit of ${line.name}`} value={line.enteredUnit} onChange={(e) => setLines((curr) => curr.map((row) => row.itemId === line.itemId ? { ...row, enteredUnit: e.target.value } : row))} /></td>
                    {mode !== "QUANTITY" ? <td><Input aria-label={`New value of ${line.name}`} value={line.targetValue} onChange={(e) => setLines((curr) => curr.map((row) => row.itemId === line.itemId ? { ...row, targetValue: e.target.value } : row))} /></td> : null}
                    {qtyEntry !== "ISSUE" && mode !== "VALUE" ? <td><Input aria-label={`Cost per unit of ${line.name}`} className="min-w-[130px] text-right" value={line.receiveCost} onChange={(e) => setLines((curr) => curr.map((row) => row.itemId === line.itemId ? { ...row, receiveCost: e.target.value } : row))} /></td> : null}
                    <td><Button type="button" variant="ghost" onClick={() => setLines((curr) => curr.filter((row) => row.itemId !== line.itemId))}>Remove</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted">Preview figures are estimates until the books accept the save. A count uses the quantity at save time and stops if stock changed. An issue uses the latest quantity.</p>
          {preview ? <pre className="whitespace-pre-wrap rounded-md bg-sunken p-3 text-xs">{preview}</pre> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void previewPost()}>Preview posting</Button>
            <Button type="button" disabled={busy || !canSave} onClick={() => void save("stay")}>{busy ? "Saving…" : "Save"}</Button>
            <Button type="button" disabled={busy || !canSave} onClick={() => void save("new")}>Save & New</Button>
            <Button type="button" disabled={busy || !canSave} onClick={() => void save("close")}>Save & Close</Button>
            {docId ? <Button type="button" variant="secondary" onClick={() => openAppPath(`/print/adjustment/${docId}`, `sjmr-adj-${docId}`, "Adjustment", true)}>Print</Button> : null}
            <Link to="/inventory" className="inline-flex h-11 items-center px-3 text-sm">Back to inventory</Link>
          </div>
        </Card>
      ) : null}

      {tab === "history" ? (
        <Card className="space-y-3">
          {listErr ? <Alert tone="danger">{listErr}</Alert> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={!(history.data || []).length} onClick={() => void listOutput("print")}>Print</Button>
            <Button type="button" variant="secondary" disabled={!(history.data || []).length} onClick={() => void listOutput("pdf")}>PDF</Button>
            <Button type="button" variant="secondary" disabled={!(history.data || []).length} onClick={() => void listOutput("excel")}>Excel</Button>
          </div>
          <ResizableListTable listId="inventory-adjustments" className="w-full text-sm">
            <thead><tr className="border-b text-left text-muted"><th>Reference</th><th>Date</th><th>Purpose</th><th>Account</th><th>Items</th><th>Value</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {(history.data || []).map((row) => (
                <tr key={row.id} className="border-b">
                  <td><button type="button" className="text-primary" onClick={() => void openDoc(row.id)}>{row.reference}</button></td>
                  <td>{row.date}</td>
                  <td>{row.purpose}</td>
                  <td>{row.accountCode}</td>
                  <td>{row.items}</td>
                  <td>{formatCurrency(row.valueChange)}</td>
                  <td>{row.canDelete ? "Latest" : row.deleteReason}</td>
                  <td>
                    <RowMenu label="Actions" items={[
                      { key: "open", label: "Open", onSelect: () => void openDoc(row.id) },
                      { key: "print", label: "Print", onSelect: () => openAppPath(`/print/adjustment/${row.id}`, `sjmr-adj-${row.id}`, row.reference, true) },
                      row.canDelete && can("inventory", "delete") ? { key: "del", label: "Delete", destructive: true, onSelect: async () => {
                        const pin = await confirmHiSecDelete(`Delete ${row.reference}? Stock and the journal for this document are removed if nothing later depends on it.`);
                        if (!pin) return;
                        try {
                          await removeInventoryAdjustment({ data: { id: row.id, hiSecPin: pin } });
                          await history.refetch();
                          await stock.refetch();
                        } catch (ex) {
                          setErr(ex instanceof Error ? ex.message : "Not deleted");
                        }
                      } } : null,
                    ]} />
                  </td>
                </tr>
              ))}
            </tbody>
          </ResizableListTable>
          <p className="text-xs text-muted">Reports → Inventory also has the adjustment register, consumption, free supplies and value changes. Quantities of different items are not added together.</p>
        </Card>
      ) : null}
    </div>
  );
}
