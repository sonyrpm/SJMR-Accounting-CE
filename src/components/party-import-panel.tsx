import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { Alert, Badge, Button, Card, Field, Input, Select } from "@/components/ui";
import { useApp } from "@/lib/use-app";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { autoMatchColumns, type ImportField, type PartySide, type RowCheck, type RowStatus } from "@/lib/party-import";
import { buildPartyTemplate, templateFileName } from "@/lib/party-import-template";
import { buildPartyReport, guessHeaderRow, readPartyWorkbook, recordsFrom, saveBytes, statusText, type SheetRows } from "@/lib/party-import-file";
import { checkPartyImport, partyImportHistory, partyImportSetup, runPartyImport, undoPartyImport } from "@/lib/server/party-import";

/**
 * Fix 829, moved in Fix 928: Customers › Import and Vendors › Import. Customers and suppliers are imported separately, in four steps:
 * file, match columns, check (Same / Different for close matches), result with report and Undo. Administrators only.
 */

type Setup = Awaited<ReturnType<typeof partyImportSetup>>;
type Checked = Awaited<ReturnType<typeof checkPartyImport>>;
type Done = Awaited<ReturnType<typeof runPartyImport>>;
type History = Awaited<ReturnType<typeof partyImportHistory>>;
type Step = "file" | "match" | "check" | "done";
type Filter = "all" | RowStatus;

const SHOW = 150;
const TONE: Record<RowStatus, "muted" | "success" | "warn" | "danger" | "primary"> = {
  new: "success", fill: "primary", skip: "muted", confirm: "warn", problem: "danger", repeated: "muted",
};
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "confirm", label: "Check" },
  { id: "new", label: "New" },
  { id: "fill", label: "Fill" },
  { id: "skip", label: "In books" },
  { id: "repeated", label: "Repeated" },
  { id: "problem", label: "Problems" },
];

export function PartyImportPanel({ side }: { side: PartySide }) {
  const { staff } = useApp();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [history, setHistory] = useState<History>([]);
  const [step, setStep] = useState<Step>("file");
  const [fileName, setFileName] = useState("");
  const [sheets, setSheets] = useState<SheetRows[]>([]);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [headerRow, setHeaderRow] = useState(1);
  const [mapping, setMapping] = useState<Record<string, ImportField | "">>({});
  const [checked, setChecked] = useState<Checked | null>(null);
  const [decisions, setDecisions] = useState<Record<number, "same" | "new">>({});
  const [filter, setFilter] = useState<Filter>("all");
  const [shown, setShown] = useState(SHOW);
  const [openingDate, setOpeningDate] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const allowed = staff?.role === "ADMIN" || staff?.role === "SUPERADMIN";
  const noun = side === "customer" ? "customers" : "suppliers";

  const loadHistory = async (s: PartySide) => setHistory(await partyImportHistory({ data: { side: s } }));
  useEffect(() => {
    if (!allowed) return;
    let live = true;
    setSetup(null);
    resetFile();
    partyImportSetup({ data: { side } })
      .then((r) => { if (live) setSetup(r); })
      .catch((e) => { if (live) setErr(e instanceof Error ? e.message : String(e)); });
    partyImportHistory({ data: { side } }).then((h) => { if (live) setHistory(h); }).catch(() => {});
    return () => { live = false; };
  }, [side, allowed]);

  const fieldOpts = useMemo(() => ({ withPlace: Boolean(setup?.fields.some((f) => f.key === "place")), placeLabel: setup?.placeLabel, taxIdLabel: setup?.taxIdLabel }), [setup]);
  const table = useMemo(() => (sheets[sheetIndex] ? recordsFrom(sheets[sheetIndex].rows, headerRow) : null), [sheets, sheetIndex, headerRow]);

  useEffect(() => {
    if (table) setMapping(autoMatchColumns(table.headers, side, fieldOpts));
  }, [table, side, fieldOpts]);

  function resetFile() {
    setStep("file"); setFileName(""); setSheets([]); setSheetIndex(0); setHeaderRow(1); setMapping({});
    setChecked(null); setDecisions({}); setFilter("all"); setShown(SHOW); setOpeningDate(""); setDone(null); setErr(""); setMsg("");
    if (fileRef.current) fileRef.current.value = "";
  }

  async function run<T>(label: string, work: () => Promise<T>): Promise<T | undefined> {
    setBusy(label); setErr(""); setMsg("");
    try {
      return await work();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      return undefined;
    } finally {
      setBusy("");
    }
  }

  async function downloadTemplate() {
    if (!setup) return;
    await run("template", async () => saveBytes(templateFileName(side), await buildPartyTemplate(side, setup.fields, setup.places)));
  }

  async function chooseFile(f: File | undefined) {
    if (!f) return;
    await run("file", async () => {
      const read = await readPartyWorkbook(f);
      const known = setup?.fields.map((x) => x.label) || [];
      const best = Math.max(0, read.findIndex((s) => s.name.toLowerCase().includes(side === "customer" ? "custom" : "suppl")));
      setSheets(read);
      setSheetIndex(best);
      setHeaderRow(guessHeaderRow(read[best].rows, known));
      setFileName(f.name);
      setStep("match");
    });
  }

  const usedFields = Object.values(mapping).filter(Boolean);
  const doubled = usedFields.find((f, i) => usedFields.indexOf(f) !== i);
  const hasName = usedFields.includes("name");

  async function check() {
    if (!table) return;
    const r = await run("check", () => checkPartyImport({ data: { side, rows: table.records, mapping, rowNumbers: table.fileRows } }));
    if (!r) return;
    setChecked(r); setDecisions({}); setFilter(r.counts.confirm ? "confirm" : "all"); setShown(SHOW); setStep("check");
  }

  const waiting = checked ? checked.rows.filter((r) => r.status === "confirm" && !decisions[r.row]).length : 0;
  const willOpen = checked ? checked.rows.some((r) => r.clean?.openingBalance && (r.status === "new" || (r.status === "confirm" && decisions[r.row] === "new"))) : false;
  const visible = checked ? checked.rows.filter((r) => filter === "all" || r.status === filter) : [];

  function decideAll(choice: "same" | "new") {
    if (!checked) return;
    const next = { ...decisions };
    for (const r of checked.rows) if (r.status === "confirm" && !next[r.row]) next[r.row] = choice;
    setDecisions(next);
  }

  async function importNow() {
    if (!table || !checked || waiting) return;
    const r = await run("import", () => runPartyImport({ data: { side, rows: table.records, mapping, rowNumbers: table.fileRows, decisions, fileName, openingDate } }));
    if (!r) return;
    setDone(r); setStep("done");
    void loadHistory(side).catch(() => {});
  }

  async function checkReport() {
    if (!checked) return;
    await run("report", async () => {
      const lines = checked.rows.map((r) => ({ fileRow: r.row, name: r.name, status: statusText(r.status), detail: r.reason, match: r.match ? `${r.match.code} ${r.match.name}` : "" }));
      saveBytes(`${noun}-import-check.xlsx`, await buildPartyReport(side, lines));
    });
  }

  async function doneReport() {
    if (!done) return;
    await run("report", async () => {
      const lines = done.rows.map((r) => ({ fileRow: r.row, name: r.name, status: resultWord(r.result), detail: r.result }));
      saveBytes(`${noun}-import-result.xlsx`, await buildPartyReport(side, lines));
    });
  }

  async function damagedReport() {
    if (!setup?.damaged.length) return;
    await run("report", async () => {
      const lines = setup.damaged.map((d, i) => ({ fileRow: i + 1, name: d.name, status: "Damaged number", match: d.code, detail: d.damaged }));
      saveBytes(`${noun}-damaged-numbers.xlsx`, await buildPartyReport(side, lines));
    });
  }

  async function undo(id: string, label: string) {
    const pin = await confirmHiSecDelete(`Undo the import ${label}? Its new ${noun} are deleted, the fields it filled are emptied and its opening balance journal is reversed.`, staff?.role);
    if (!pin) return;
    const r = await run("undo", () => undoPartyImport({ data: { id, hiSecPin: pin } }));
    if (!r) return;
    setMsg(`Import undone: ${r.deleted} deleted, ${r.emptied} filled fields emptied${r.reversed ? ", opening balance journal reversed" : ""}.`);
    if (done?.batchId === id) resetFile();
    await loadHistory(side).catch(() => {});
  }

  if (!allowed) {
    return (
      <Card id="party-import" className="space-y-2">
        <h2 className="font-semibold">Party import</h2>
        <p className="text-sm text-muted">Only an administrator can import customers or suppliers.</p>
      </Card>
    );
  }

  return (
    <Card id={`party-import-${side}`} className="space-y-4">
      <div className="space-y-1">
        <h1 className="font-display text-2xl font-semibold">{side === "customer" ? "Import customers" : "Import vendors"}</h1>
        <p className="text-sm text-muted">
          From Excel or CSV. Parties already in the books are not added again; only their empty details are filled.
          Close spellings wait for your Same or Different.
        </p>
      </div>

      <ol className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-label="Steps">
        {(["file", "match", "check", "done"] as Step[]).map((s, i) => (
          <li key={s} className={step === s ? "font-semibold text-fg" : ""}>{i + 1}. {{ file: "File", match: "Match columns", check: "Check", done: "Result" }[s]}</li>
        ))}
      </ol>

      {err ? <Alert tone="danger">{err}</Alert> : null}
      {msg ? <Alert tone="success">{msg}</Alert> : null}

      {step === "file" ? (
        <div className="space-y-3">
          <p className="text-sm text-muted">
            {setup ? `${setup.parties} ${noun} in the books now.` : "Loading…"} Use the template, or any Excel or CSV file with a Name column.
          </p>
          {setup?.damaged.length ? (
            <Alert tone="warn">
              {setup.damaged.length} {noun} have a {setup.taxIdLabel || "tax number"} or phone that Excel damaged earlier (like 100000000000000).
              Import a file with their full numbers and each damaged one is replaced; the Check step shows every replacement before saving.{" "}
              <button type="button" className="font-semibold underline" disabled={Boolean(busy)} onClick={() => void damagedReport()}>Download the list</button>
            </Alert>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={!setup || Boolean(busy)} onClick={() => void downloadTemplate()}>
              <Download className="h-4 w-4" /> Excel template
            </Button>
            <Button type="button" disabled={!setup || Boolean(busy)} onClick={() => fileRef.current?.click()}>
              <Upload className="h-4 w-4" /> {busy === "file" ? "Reading…" : "Choose file"}
            </Button>
            <input ref={fileRef} type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => void chooseFile(e.target.files?.[0])} />
          </div>
        </div>
      ) : null}

      {step === "match" && table ? (
        <div className="space-y-3">
          <p className="text-sm"><strong>{fileName}</strong> · {table.records.length} rows</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {sheets.length > 1 ? (
              <Field label="Sheet">
                <Select value={sheetIndex} onChange={(e) => { const i = Number(e.target.value); setSheetIndex(i); setHeaderRow(guessHeaderRow(sheets[i].rows, setup?.fields.map((f) => f.label) || [])); }}>
                  {sheets.map((s, i) => <option key={s.name} value={i}>{s.name}</option>)}
                </Select>
              </Field>
            ) : null}
            <Field label="Heading row">
              <Select value={headerRow} onChange={(e) => setHeaderRow(Number(e.target.value))}>
                {Array.from({ length: Math.min(10, Math.max(1, sheets[sheetIndex]?.rows.length || 1)) }, (_, i) => <option key={i} value={i + 1}>Row {i + 1}</option>)}
              </Select>
            </Field>
          </div>
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[320px] text-sm">
              <thead className="bg-sunken text-left text-xs text-muted">
                <tr><th className="px-3 py-2">Column in file</th><th className="px-3 py-2">First value</th><th className="px-3 py-2">SJMR field</th></tr>
              </thead>
              <tbody>
                {table.headers.map((h) => (
                  <tr key={h} className="border-t border-border">
                    <td className="px-3 py-2 font-medium">{h}</td>
                    <td className="max-w-[12rem] truncate px-3 py-2 text-muted">{table.records.find((r) => r[h])?.[h] || ""}</td>
                    <td className="px-3 py-2">
                      <Select aria-label={`SJMR field for ${h}`} value={mapping[h] || ""} onChange={(e) => setMapping({ ...mapping, [h]: e.target.value as ImportField | "" })}>
                        <option value="">Leave out</option>
                        {setup?.fields.map((f) => <option key={f.key} value={f.key}>{f.label}{f.required ? " *" : ""}</option>)}
                      </Select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!hasName ? <Alert tone="warn">Match one column to Name.</Alert> : null}
          {doubled ? <Alert tone="warn">Two columns are matched to the same field. Match each field once.</Alert> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={resetFile}>Back</Button>
            <Button type="button" disabled={!hasName || Boolean(doubled) || Boolean(busy) || !table.records.length} onClick={() => void check()}>
              {busy === "check" ? "Checking…" : `Check ${table.records.length} rows`}
            </Button>
          </div>
        </div>
      ) : null}

      {step === "check" && checked ? (
        <div className="space-y-3">
          <p className="text-sm">
            Nothing is saved yet. <strong>{checked.counts.new}</strong> new, <strong>{checked.counts.fill}</strong> to fill, <strong>{checked.counts.skip}</strong> already in the books,{" "}
            <strong>{checked.counts.confirm}</strong> to check, <strong>{checked.counts.repeated}</strong> repeated, <strong>{checked.counts.problem}</strong> with problems.
          </p>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Show rows">
            {FILTERS.map((f) => {
              const n = f.id === "all" ? checked.rows.length : checked.counts[f.id];
              if (f.id !== "all" && !n) return null;
              return (
                <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => { setFilter(f.id); setShown(SHOW); }}
                  className={`min-h-9 rounded-full border px-3 text-xs font-medium ${filter === f.id ? "border-primary bg-primary/10 text-primary" : "border-border bg-surface text-fg"}`}>
                  {f.label} {n}
                </button>
              );
            })}
          </div>
          {checked.counts.confirm ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted">{waiting ? `${waiting} rows still need Same or Different.` : "Every row to check is answered."}</span>
              {waiting ? (
                <>
                  <Button type="button" variant="secondary" onClick={() => decideAll("same")}>All left: Same</Button>
                  <Button type="button" variant="secondary" onClick={() => decideAll("new")}>All left: Different</Button>
                </>
              ) : null}
            </div>
          ) : null}
          <ul className="space-y-2">
            {visible.slice(0, shown).map((r) => <CheckRow key={r.row} r={r} side={side} choice={decisions[r.row]} onChoose={(c) => setDecisions({ ...decisions, [r.row]: c })} />)}
          </ul>
          {visible.length > shown ? <Button type="button" variant="ghost" onClick={() => setShown(shown + SHOW)}>Show {Math.min(SHOW, visible.length - shown)} more</Button> : null}
          {willOpen ? (
            <Field label="Opening balance date (blank = first day of the books)" className="max-w-xs">
              <Input type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} />
            </Field>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={() => setStep("match")}>Back</Button>
            <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={() => void checkReport()}><Download className="h-4 w-4" /> Check report</Button>
            <Button type="button" disabled={Boolean(busy) || waiting > 0 || !(checked.counts.new + checked.counts.fill + checked.counts.confirm)} onClick={() => void importNow()}>
              {busy === "import" ? "Importing…" : "Import"}
            </Button>
          </div>
        </div>
      ) : null}

      {step === "done" && done ? (
        <div className="space-y-3">
          <Alert tone="success">
            {done.created} {noun} added, {done.filled} filled, {done.skipped} already in the books, {done.repeated} repeated{done.waiting ? `, ${done.waiting} with problems not imported` : ""}.
            {done.journalNo ? ` Opening balances of ${done.openingBalances} ${noun} posted in journal ${done.journalNo} dated ${done.openingDate}.` : ""}
          </Alert>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={() => void doneReport()}><Download className="h-4 w-4" /> Result report</Button>
            {done.batchId ? <Button type="button" variant="danger" disabled={Boolean(busy)} onClick={() => void undo(done.batchId, fileName || "just made")}>Undo this import</Button> : null}
            <Button type="button" disabled={Boolean(busy)} onClick={resetFile}>Import another file</Button>
          </div>
        </div>
      ) : null}

      {history.length ? (
        <div className="space-y-2 border-t border-border pt-3">
          <h3 className="text-sm font-semibold">Earlier imports</h3>
          <ul className="space-y-2">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">{h.fileName || "Import"}</span>
                  <span className="text-muted"> · {h.at.slice(0, 16)}{h.by ? ` · ${h.by}` : ""} · {h.counts.created || 0} added, {h.counts.filled || 0} filled{h.counts.openingBalances ? `, ${h.counts.openingBalances} opening balances` : ""}</span>
                </span>
                {h.undoneAt ? <Badge>Undone</Badge> : <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={() => void undo(h.id, h.fileName || h.at.slice(0, 16))}>Undo</Button>}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}

function resultWord(result: string): string {
  if (result.startsWith("Added")) return "Added";
  if (result.startsWith("Filled")) return "Filled";
  if (result.startsWith("Already")) return "Already in the books";
  if (result.startsWith("Repeated")) return "Repeated in the file";
  return "Not imported";
}

function CheckRow({ r, side, choice, onChoose }: { r: RowCheck; side: PartySide; choice?: "same" | "new"; onChoose: (c: "same" | "new") => void }) {
  const label = side === "customer" ? "customer" : "supplier";
  return (
    <li className="rounded-lg border border-border px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted">Row {r.row}</span>
        <span className="font-medium">{r.name || "(no name)"}</span>
        <Badge tone={TONE[r.status]}>{statusText(r.status)}</Badge>
      </div>
      <p className="mt-1 text-muted">{r.reason}</p>
      {r.status === "confirm" ? (
        <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label={`Row ${r.row}`}>
          <Button type="button" variant={choice === "same" ? "primary" : "secondary"} aria-pressed={choice === "same"} onClick={() => onChoose("same")}>
            {r.fileRow ? `Same as row ${r.fileRow}` : `Same ${label}`}
          </Button>
          <Button type="button" variant={choice === "new" ? "primary" : "secondary"} aria-pressed={choice === "new"} onClick={() => onChoose("new")}>
            Different: add new
          </Button>
        </div>
      ) : null}
    </li>
  );
}
