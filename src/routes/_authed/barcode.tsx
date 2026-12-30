import { ResizableListTable } from "@/components/list-column-resize";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { useConfirmDialog } from "@/components/confirm-dialog";
import {
  defaultBarcodePrefs,
  labelDocument,
  labelInnerHtml,
  labelSize,
  printLabelDocument,
  type BarcodePrefs,
  type PhysicalLabel,
} from "@/lib/barcode-label";
import { encodeCode128 } from "@/lib/code128";
import { nid } from "@/lib/ids";
import { useApp } from "@/lib/use-app";
import { deleteButtonsHidden } from "@/lib/delete-visibility";
import { RowMenu } from "@/components/row-menu";
import {
  getBarcodeDesk,
  logBarcodePrint,
  rememberBarcodeText,
  saveBarcodePrefs,
  searchBarcodeItems,
  verifyBarcodeItem,
} from "@/lib/server/barcode";

export const Route = createFileRoute("/_authed/barcode")({
  component: BarcodePage,
});

type Row = {
  key: string;
  itemId: string;
  name: string;
  code: string;
  copies: number;
  header: string;
  line1: string;
  line2: string;
  line3: string;
  line4: string;
  unitPrice: number;
};

const emptyForm = {
  itemId: "",
  name: "",
  code: "",
  codeLocked: false,
  copies: "",
  header: "",
  line1: "",
  line2: "",
  line3: "",
  line4: "",
  unitPrice: 0,
};

function BarcodePage() {
  const qc = useQueryClient();
  const { can, loading, settings, staff } = useApp();
  const deskQ = useQuery({ queryKey: ["barcode-desk"], queryFn: () => getBarcodeDesk() });
  const prefs = deskQ.data?.prefs || defaultBarcodePrefs();
  const [form, setForm] = useState(emptyForm);
  const [hits, setHits] = useState<Array<{ id: string; code: string; name: string; unitPrice: number }>>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [editKey, setEditKey] = useState("");
  const [err, setErr] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [wide, setWide] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [progress, setProgress] = useState("");
  const cancel = useRef(false);
  const hideDeletes = deleteButtonsHidden(settings, staff?.role);

  const size = labelSize(prefs.size);
  const ready = Boolean(form.itemId && form.code.trim() && Number(form.copies) > 0 && form.codeLocked);
  const preview = useMemo(() => {
    if (!form.code.trim()) return "";
    try {
      encodeCode128(form.code.trim());
    } catch {
      return "";
    }
    const label = buildLabel({
      header: form.header,
      code: form.code.trim(),
      line1: form.line1,
      line2: form.line2,
      line3: form.line3,
      line4: form.line4,
      name: form.name,
      unitPrice: form.unitPrice,
      serial: prefs.fields.serial ? "1 of 1" : "",
    }, prefs, deskQ.data?.companyName || "", deskQ.data?.currency || "AED");
    return labelInnerHtml(label, size);
  }, [form, prefs, size, deskQ.data?.companyName, deskQ.data?.currency]);

  const clearRef = useRef<HTMLDivElement>(null);
  useConfirmDialog(confirmClear, clearRef, {
    onConfirm: () => {
      setRows([]);
      setConfirmClear(false);
      setEditKey("");
    },
    onCancel: () => setConfirmClear(false),
  });

  if (loading) return <p className="text-sm text-muted">Opening…</p>;
  if (!can("barcode", "view")) return <p className="text-sm">You do not have permission for Barcode Generator.</p>;

  async function onName(q: string) {
    setForm((row) => ({ ...row, name: q, itemId: "", code: "", codeLocked: false }));
    if (!q.trim()) {
      setHits([]);
      return;
    }
    setHits(await searchBarcodeItems({ data: { q } }));
  }

  function choose(item: { id: string; code: string; name: string; unitPrice: number }) {
    setForm((row) => ({
      ...row,
      itemId: item.id,
      name: item.name,
      code: item.code,
      codeLocked: Boolean(item.code),
      unitPrice: item.unitPrice,
    }));
    setHits([]);
    setErr(item.code ? "" : "Save an item code in Item Master before printing this label.");
  }

  async function addRow() {
    setErr("");
    if (!ready) return;
    try {
      encodeCode128(form.code.trim());
      await verifyBarcodeItem({ data: { itemId: form.itemId, code: form.code.trim() } });
    } catch (error) {
      setErr(error instanceof Error ? error.message : "This label cannot be printed");
      return;
    }
    const next: Row = {
      key: editKey || nid(),
      itemId: form.itemId,
      name: form.name,
      code: form.code.trim(),
      copies: Math.min(5000, Math.max(1, Math.round(Number(form.copies)))),
      header: form.header.trim(),
      line1: form.line1.trim(),
      line2: form.line2.trim(),
      line3: form.line3.trim(),
      line4: form.line4.trim(),
      unitPrice: form.unitPrice,
    };
    setRows((list) => editKey ? list.map((row) => (row.key === editKey ? next : row)) : [...list, next]);
    setEditKey("");
    setForm(emptyForm);
    for (const field of ["header", "line1", "line2", "line3", "line4"] as const) {
      if (next[field]) void rememberBarcodeText({ data: { field, value: next[field] } }).then(() => qc.invalidateQueries({ queryKey: ["barcode-desk"] }));
    }
  }

  async function printAll() {
    if (!rows.length || progress) return;
    cancel.current = false;
    const total = rows.reduce((sum, row) => sum + row.copies, 0);
    const labels: PhysicalLabel[] = [];
    let done = 0;
    try {
      for (const row of rows) {
        await verifyBarcodeItem({ data: { itemId: row.itemId, code: row.code } });
        for (let copy = 1; copy <= row.copies; copy++) {
          if (cancel.current) {
            setProgress("");
            return;
          }
          labels.push(buildLabel({
            ...row,
            serial: prefs.fields.serial ? `${copy} of ${row.copies}` : "",
          }, prefs, deskQ.data?.companyName || "", deskQ.data?.currency || "AED"));
          done += 1;
          if (done % 20 === 0 || done === total) {
            setProgress(`Generating ${done} of ${total} labels...`);
            await new Promise((resolve) => window.setTimeout(resolve, 0));
          }
        }
      }
      printLabelDocument(labelDocument(labels, prefs.size, prefs.printer));
      void logBarcodePrint({ data: { rows: rows.map((row) => ({ itemId: row.itemId, code: row.code, count: row.copies })) } }).catch(() => undefined);
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not print");
    } finally {
      setProgress("");
    }
  }

  const suggestions = deskQ.data?.presets;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold">Barcode Generator</h1>
          <p className="text-sm text-muted">Prints labels only. Stock and the books are not changed.</p>
        </div>
        <button type="button" className="rounded-md border border-border px-3 py-2 text-sm" onClick={() => setSettingsOpen(true)}>
          Printer: {prefs.printer === "label" ? "Label Printer" : "Regular Printer"} · Size: {size.name}
        </button>
      </div>
      {err ? <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p> : null}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="rounded-xl border border-border bg-surface p-4">
          <h2 className="mb-3 font-medium">Enter item details to add for barcode</h2>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-sm">Item Name*
              <input className="mt-1 h-10 w-full rounded-md border border-border px-2" value={form.name} onChange={(event) => void onName(event.target.value)} />
            </label>
            <label className="text-sm">Item Code*
              <input
                className="mt-1 h-10 w-full rounded-md border border-border px-2"
                value={form.code}
                readOnly={form.codeLocked}
                onChange={(event) => setForm({ ...form, code: event.target.value, codeLocked: false })}
              />
            </label>
            <label className="text-sm">No of Labels*
              <input className="mt-1 h-10 w-full rounded-md border border-border px-2" inputMode="numeric" value={form.copies} onChange={(event) => setForm({ ...form, copies: event.target.value })} />
            </label>
            {(["header", "line1", "line2", "line3", "line4"] as const).map((field) => (
              <label key={field} className="text-sm capitalize">{field === "header" ? "Header" : field.replace("line", "Line ")}
                <input className="mt-1 h-10 w-full rounded-md border border-border px-2" list={`barcode-${field}`} value={form[field]} onChange={(event) => setForm({ ...form, [field]: event.target.value })} />
                <datalist id={`barcode-${field}`}>
                  {(suggestions?.[field] || []).map((value) => <option key={value} value={value} />)}
                </datalist>
              </label>
            ))}
          </div>
          {hits.length > 0 ? (
            <div className="mt-2 max-h-40 overflow-auto rounded-md border border-border">
              {hits.map((item) => (
                <button key={item.id} type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-sunken" onClick={() => choose(item)}>
                  {item.name}{item.code ? ` · ${item.code}` : " · no code"}
                </button>
              ))}
            </div>
          ) : null}
          <button type="button" disabled={!ready} className="mt-4 h-10 rounded-md bg-primary px-4 text-sm text-primary-fg disabled:opacity-40" onClick={() => void addRow()}>
            {editKey ? "Update barcode" : "Add for Barcode"}
          </button>
          {!form.codeLocked && form.itemId ? <p className="mt-2 text-xs text-muted">This code is not saved on the item, so it cannot be printed.</p> : null}
        </div>
        <div className="rounded-xl border border-border bg-white p-4">
          <h2 className="mb-3 text-sm font-medium">Preview</h2>
          <div className="grid place-items-center" dangerouslySetInnerHTML={{ __html: preview || `<div class="text-sm text-slate-400">Select an item</div>` }} />
        </div>
      </div>

      <div className={wide ? "fixed inset-4 z-40 overflow-auto rounded-xl border border-border bg-white p-4" : "rounded-xl border border-border bg-surface p-4"}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-medium">Item List</h2>
          <div className="flex gap-2">
            {!hideDeletes ? (
              <button type="button" className="rounded-md border border-border px-2 py-1 text-sm" onClick={() => rows.length && setConfirmClear(true)}>Clear All</button>
            ) : null}
            <button type="button" className="rounded-md border border-border px-2 py-1 text-sm" onClick={() => setWide((value) => !value)}>{wide ? "Close" : "Full screen"}</button>
          </div>
        </div>
        <ResizableListTable listId="barcode-items" className="w-full text-left text-sm">
          <thead>
            <tr className="text-xs uppercase text-muted">
              {["Item", "Labels", "Header", "Line 1", "Line 2", "Line 3", "Line 4", ""].map((head) => <th key={head} className="px-2 py-2">{head}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className={editKey === row.key ? "bg-sky-50" : "cursor-pointer"} onClick={() => {
                setEditKey(row.key);
                setForm({
                  itemId: row.itemId, name: row.name, code: row.code, codeLocked: true, copies: String(row.copies),
                  header: row.header, line1: row.line1, line2: row.line2, line3: row.line3, line4: row.line4, unitPrice: row.unitPrice,
                });
              }}>
                <td className="px-2 py-2">{row.name}</td>
                <td className="px-2 py-2">{row.copies}</td>
                <td className="px-2 py-2">{row.header}</td>
                <td className="px-2 py-2">{row.line1}</td>
                <td className="px-2 py-2">{row.line2}</td>
                <td className="px-2 py-2">{row.line3}</td>
                <td className="px-2 py-2">{row.line4}</td>
                <td className="px-2 py-2" onClick={(event) => event.stopPropagation()}>
                  <RowMenu
                    label={`Actions for label ${row.name}`}
                    items={hideDeletes ? [] : [{
                      key: "del",
                      label: "Delete",
                      destructive: true,
                      onSelect: () => setRows((list) => list.filter((item) => item.key !== row.key)),
                    }]}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </ResizableListTable>
        <div className="mt-3 flex items-center gap-3">
          <button type="button" disabled={!rows.length || Boolean(progress)} className="h-10 rounded-md bg-primary px-4 text-sm text-primary-fg disabled:opacity-40" onClick={() => void printAll()}>
            Print labels
          </button>
          {progress ? (
            <>
              <span className="text-sm">{progress}</span>
              <button type="button" className="text-sm underline" onClick={() => { cancel.current = true; }}>Cancel</button>
            </>
          ) : null}
        </div>
      </div>

      {confirmClear ? (
        <div ref={clearRef} className="fixed inset-0 z-50 grid place-items-center bg-slate-900/40 p-4" data-sjmr-confirm="">
          <div className="w-full max-w-sm rounded-xl bg-white p-4" role="dialog" aria-modal="true">
            <p>Clear all {rows.length} items from this batch?</p>
            <div className="mt-3 flex gap-2">
              <button type="button" className="rounded-md bg-red-700 px-3 py-2 text-white" data-dialog-confirm="" onClick={() => { setRows([]); setConfirmClear(false); setEditKey(""); }}>Clear</button>
              <button type="button" className="rounded-md border border-border px-3 py-2" data-dialog-cancel="" onClick={() => setConfirmClear(false)}>Cancel</button>
            </div>
          </div>
        </div>
      ) : null}

      {settingsOpen ? (
        <Settings prefs={prefs} onClose={() => setSettingsOpen(false)} onSaved={() => void qc.invalidateQueries({ queryKey: ["barcode-desk"] })} />
      ) : null}
    </div>
  );
}

function buildLabel(
  row: { header?: string; code: string; line1?: string; line2?: string; line3?: string; line4?: string; name?: string; unitPrice?: number; serial?: string },
  prefs: BarcodePrefs,
  company: string,
  currency: string,
): PhysicalLabel {
  return {
    header: row.header,
    code: row.code,
    line1: row.line1,
    line2: row.line2,
    line3: row.line3,
    line4: row.line4,
    itemName: prefs.fields.itemName ? row.name : "",
    companyName: prefs.fields.companyName ? company : "",
    salePrice: prefs.fields.salePrice && row.unitPrice != null ? `${currency} ${Number(row.unitPrice).toFixed(2)}` : "",
    serial: prefs.fields.serial ? row.serial : "",
  };
}

function Settings({ prefs, onClose, onSaved }: { prefs: BarcodePrefs; onClose: () => void; onSaved: () => void }) {
  const [draft, setDraft] = useState(prefs);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/40 p-4" onClick={onClose}>
      <form
        className="w-full max-w-md space-y-4 rounded-xl bg-white p-4"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          void saveBarcodePrefs({ data: draft }).then(() => {
            onSaved();
            onClose();
          });
        }}
      >
        <h2 className="font-semibold">Barcode settings</h2>
        <fieldset>
          <legend className="text-sm">Printer</legend>
          {[["regular", "Regular Printer"], ["label", "Label Printer"]].map(([id, label]) => (
            <label key={id} className="mt-1 flex items-center gap-2 text-sm">
              <input type="radio" name="printer" checked={draft.printer === id} onChange={() => setDraft({ ...draft, printer: id as BarcodePrefs["printer"] })} />
              {label}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend className="text-sm">Size</legend>
          {["65", "48", "24", "12"].map((id) => (
            <label key={id} className="mt-1 flex items-center gap-2 text-sm">
              <input type="radio" name="size" checked={draft.size === id} onChange={() => setDraft({ ...draft, size: id as BarcodePrefs["size"] })} />
              {labelSize(id).name}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend className="text-sm">Additional fields</legend>
          {([
            ["salePrice", "Sale Price"],
            ["companyName", "Company Name"],
            ["itemName", "Item Name"],
            ["discount", "Discount"],
            ["serial", "Serial No."],
          ] as const).map(([key, label]) => (
            <label key={key} className="mt-1 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.fields[key]}
                onChange={(event) => setDraft({ ...draft, fields: { ...draft.fields, [key]: event.target.checked } })}
              />
              {label}
            </label>
          ))}
          <p className="mt-2 text-xs text-slate-500">Discount is not stored on the item, so that box never prints an amount. Serial numbers are for this print only.</p>
        </fieldset>
        <div className="flex gap-2">
          <button className="rounded-md bg-primary px-3 py-2 text-sm text-primary-fg" type="submit">Save</button>
          <button className="rounded-md border border-border px-3 py-2 text-sm" type="button" onClick={onClose}>Close</button>
        </div>
      </form>
    </div>
  );
}
