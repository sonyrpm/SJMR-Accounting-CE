import { useMemo, useRef, useState } from "react";
import { Alert, Button, FormDialog, Input, Select } from "@/components/ui";
import { askHiSecPin } from "@/lib/hi-sec";
import { applyBulkItems, previewBulkItems, type BulkApplyResult, type BulkPreview } from "@/lib/server/bulk-edit";
import { BULK_MAX_ROWS, normalizeItemSpec, normalizeRowSpec, type ItemBulkSpec, type PriceMode } from "@/lib/bulk-edit";
import { downloadText, toCsv } from "@/lib/utils";
import type { Item } from "@/lib/types";

/**
 * Fix 276: bulk edit of the ticked items. Step 1 chooses what changes, either ONE value for every selected item ("same for all") or a
 * table where every item gets its own value, with a Copy-to-all button on each column. Step 2 shows every row, old value to new value,
 * before anything is saved. The save happens only from step 2.
 */

type Category = { id: string; name: string; prefix?: string };
type Ticks = { hs: boolean; category: boolean; price: boolean; minStock: boolean; active: boolean };
type Cell = { hs?: string; category?: string; price?: string; minStock?: string; active?: string };
type Col = "hs" | "category" | "price" | "minStock" | "active";

export type BulkDone = { result: BulkApplyResult; needsPin: boolean; hsLabel: string; total: number };

export function BulkEditItemsDialog({
  items,
  categories,
  hsLabel,
  role,
  onClose,
  onDone,
}: {
  items: Item[];
  categories: Category[];
  hsLabel: string;
  role?: string | null;
  onClose: () => void;
  onDone: (done: BulkDone) => void;
}) {
  const ids = useMemo(() => items.map((i) => i.id), [items]);
  const [mode, setMode] = useState<"same" | "each">("same");
  const [step, setStep] = useState<"choose" | "review">("choose");
  const [tick, setTick] = useState<Ticks>({ hs: false, category: false, price: false, minStock: false, active: false });
  const [same, setSame] = useState({ hs: "", category: "", priceMode: "increase" as PriceMode, price: "", minStock: "", active: "1" });
  const [cells, setCells] = useState<Record<string, Cell>>({});
  const [copySource, setCopySource] = useState<Cell>({});
  const [preview, setPreview] = useState<BulkPreview | null>(null);
  const [onlyRefused, setOnlyRefused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const working = useRef(false);

  const toggle = (k: keyof Ticks) => setTick((t) => ({ ...t, [k]: !t[k] }));
  const hsAvailable = Boolean(hsLabel);
  const hsName = hsLabel || "HS code";

  // what is sent to the server
  const request = (): { spec?: ItemBulkSpec; rowSpecs?: Record<string, ItemBulkSpec> } | string => {
    if (!Object.values(tick).some(Boolean)) return "Tick at least one field to change.";
    if (mode === "same") {
      const raw: Record<string, unknown> = {};
      if (tick.hs) raw.hs = same.hs;
      if (tick.category) raw.categoryId = same.category;
      if (tick.price) raw.price = { mode: same.priceMode, value: same.price === "" ? NaN : Number(same.price) };
      if (tick.minStock) raw.minStock = same.minStock === "" ? NaN : Number(same.minStock);
      if (tick.active) raw.active = same.active === "1";
      const norm = normalizeItemSpec(raw, { hsAvailable });
      return norm.ok ? { spec: norm.spec } : norm.error;
    }
    const rowSpecs: Record<string, ItemBulkSpec> = {};
    let any = false;
    for (const id of ids) {
      const c = cells[id] || {};
      const raw: Record<string, unknown> = {};
      if (tick.hs && (c.hs || "").trim()) raw.hs = c.hs;
      if (tick.category && c.category) raw.categoryId = c.category;
      if (tick.price && (c.price ?? "") !== "") raw.price = { mode: "set", value: Number(c.price) };
      if (tick.minStock && (c.minStock ?? "") !== "") raw.minStock = Number(c.minStock);
      if (tick.active && c.active) raw.active = c.active === "1";
      const norm = normalizeRowSpec(raw, { hsAvailable });
      rowSpecs[id] = norm.ok ? norm.spec : (raw as ItemBulkSpec);
      if (Object.keys(raw).length) any = true;
    }
    if (!any) return "Enter at least one value in the table.";
    return { rowSpecs };
  };

  const goReview = async () => {
    if (working.current) return;
    setErr("");
    const req = request();
    if (typeof req === "string") {
      setErr(req);
      return;
    }
    working.current = true;
    setBusy(true);
    try {
      const p = await previewBulkItems({ data: { ids, ...req } });
      setPreview(p);
      setStep("review");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The preview could not be made.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const apply = async () => {
    if (working.current || !preview) return;
    const req = request();
    if (typeof req === "string") return;
    setErr("");
    let hiSecPin = "";
    if (preview.needsPin) {
      const pin = await askHiSecPin("Enter the Hi-Sec PIN to apply this bulk edit (selling prices or status change).", role);
      if (!pin) return;
      hiSecPin = pin;
    }
    working.current = true;
    setBusy(true);
    try {
      const result = await applyBulkItems({ data: { ids, ...req, tokens: preview.tokens, hiSecPin } });
      onDone({ result, needsPin: preview.needsPin, hsLabel, total: ids.length });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The bulk edit could not be saved. Nothing was changed.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const setCell = (id: string, key: Col, value: string) => setCells((c) => ({ ...c, [id]: { ...c[id], [key]: value } }));
  const copyAll = (key: Col, value: string) => setCells((c) => Object.fromEntries(ids.map((id) => [id, { ...c[id], [key]: value }])));
  const copyFirst = (key: Col) => {
    const first = cells[ids[0]]?.[key] ?? "";
    copyAll(key, first);
  };
  const focusBelow = (e: React.KeyboardEvent<HTMLElement>, key: Col, index: number) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const next = document.querySelector<HTMLElement>(`[data-bulk-cell="${key}-${index + 1}"]`);
    next?.focus();
  };

  const shownCols: Array<{ key: Col; label: string }> = [
    ...(tick.hs ? [{ key: "hs" as Col, label: hsName }] : []),
    ...(tick.category ? [{ key: "category" as Col, label: "Category" }] : []),
    ...(tick.price ? [{ key: "price" as Col, label: "New selling price" }] : []),
    ...(tick.minStock ? [{ key: "minStock" as Col, label: "Minimum stock" }] : []),
    ...(tick.active ? [{ key: "active" as Col, label: "Status" }] : []),
  ];

  const refusedRows = preview?.rows.filter((r) => r.status === "refused") || [];
  const shownRows = (preview?.rows || []).filter((r) => !onlyRefused || r.status === "refused");
  const downloadRefused = () =>
    downloadText("bulk-edit-refused-items.csv", toCsv(["Code", "Item", "Reason"], refusedRows.map((r) => [r.code, r.name, r.reason])));

  const tooMany = ids.length > BULK_MAX_ROWS;

  const footerChoose = (
    <>
      <span className="mr-auto text-xs text-muted">Nothing is saved yet. Next you see exactly what changes.</span>
      <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
      <Button type="button" disabled={busy || tooMany} onClick={() => void goReview()}>{busy ? "Checking…" : "Review changes →"}</Button>
    </>
  );
  const footerReview = (
    <>
      <Button type="button" variant="secondary" disabled={busy} onClick={() => { setStep("choose"); setErr(""); }}>← Back</Button>
      <span className="mr-auto text-xs text-muted">{preview?.needsPin ? "The Hi-Sec PIN is asked because selling prices or status change." : ""}</span>
      <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
      <Button type="button" disabled={busy || !preview || preview.summary.change === 0} onClick={() => void apply()}>
        {busy ? "Saving…" : `Apply to ${preview?.summary.change ?? 0} item${preview?.summary.change === 1 ? "" : "s"}`}
      </Button>
    </>
  );

  return (
    <FormDialog title={`Bulk edit · ${ids.length} item${ids.length === 1 ? "" : "s"}`} busy={busy} onClose={onClose} footer={step === "choose" ? footerChoose : footerReview}>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {tooMany ? <Alert tone="danger">A bulk edit takes at most {BULK_MAX_ROWS} items at a time. Clear some of the selection.</Alert> : null}

      {step === "choose" ? (
        <div className="space-y-4">
          <p className="rounded-lg bg-sunken px-3 py-2 text-sm text-muted">
            Only the fields you tick are changed. Unit, cost, code, item type and stock quantity are never changed here (they follow the stock history rules).
          </p>
          <div className="inline-flex overflow-hidden rounded-lg border border-border-strong text-sm" role="group" aria-label="How to enter the values">
            <button type="button" className={`px-3 py-1.5 ${mode === "same" ? "bg-primary text-primary-fg" : "bg-surface"}`} aria-pressed={mode === "same"} onClick={() => setMode("same")}>Same value for all selected</button>
            <button type="button" className={`border-l border-border-strong px-3 py-1.5 ${mode === "each" ? "bg-primary text-primary-fg" : "bg-surface"}`} aria-pressed={mode === "each"} onClick={() => setMode("each")}>Enter each item separately</button>
          </div>

          <div className="space-y-1">
            {([
              ...(hsAvailable ? [["hs", hsName, "UAE e-invoice: goods 4 to 10 digits. A service item needs its own service code, so it is refused here."]] : []),
              ["category", "Category (group)", "The item code does not change."],
              ["price", "Selling price", "The cost price is not touched."],
              ["minStock", "Minimum stock", "Reorder warning level."],
              ["active", "Status", "Inactive items are hidden from new documents."],
            ] as Array<[keyof Ticks, string, string]>).map(([key, label, hint]) => (
              <div key={key} className="grid grid-cols-[24px_170px_1fr] items-start gap-3 border-t border-border py-2.5 first:border-t-0">
                <input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--color-primary)]" aria-label={`Change ${label}`} checked={tick[key]} onChange={() => toggle(key)} />
                <div>
                  <div className="font-medium">{label}</div>
                  <div className="text-xs text-muted">{hint}</div>
                </div>
                <div className={tick[key] ? "" : "pointer-events-none opacity-40"}>
                  {mode === "each" ? (
                    <span className="text-xs text-muted">{tick[key] ? "A column for this field is in the table below." : "Tick to add a column."}</span>
                  ) : key === "hs" ? (
                    <Input className="max-w-[14rem]" value={same.hs} onChange={(e) => setSame({ ...same, hs: e.target.value })} placeholder="e.g. 2828 90" aria-label={hsName} />
                  ) : key === "category" ? (
                    <Select className="max-w-[18rem]" value={same.category} onChange={(e) => setSame({ ...same, category: e.target.value })} aria-label="Category">
                      <option value="">Choose a category</option>
                      {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </Select>
                  ) : key === "price" ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Select className="w-40" value={same.priceMode} onChange={(e) => setSame({ ...same, priceMode: e.target.value as PriceMode })} aria-label="How the price changes">
                        <option value="set">Set to</option>
                        <option value="increase">Increase %</option>
                        <option value="decrease">Decrease %</option>
                        <option value="add">Add amount</option>
                      </Select>
                      <Input className="w-28" type="number" step="any" value={same.price} onChange={(e) => setSame({ ...same, price: e.target.value })} aria-label="Price value" />
                      <span className="text-xs text-muted">{same.priceMode === "increase" ? "e.g. 18.00 + 5% = 18.90" : same.priceMode === "decrease" ? "e.g. 18.00 − 5% = 17.10" : same.priceMode === "add" ? "a negative amount lowers the price" : "the same price for every item"}</span>
                    </div>
                  ) : key === "minStock" ? (
                    <Input className="w-28" type="number" min="0" step="any" value={same.minStock} onChange={(e) => setSame({ ...same, minStock: e.target.value })} aria-label="Minimum stock" />
                  ) : (
                    <Select className="w-40" value={same.active} onChange={(e) => setSame({ ...same, active: e.target.value })} aria-label="Status">
                      <option value="1">Active</option>
                      <option value="0">Inactive</option>
                    </Select>
                  )}
                </div>
              </div>
            ))}
          </div>

          {mode === "each" ? (
            shownCols.length ? (
              <div className="space-y-2">
                <p className="text-sm text-muted">
                  Type a value for each item. A blank cell leaves that field as it is. To give every item the same value, type it in the box on top of a column and press <b>Copy to all</b>, or fill the first row and press <b>Copy first row</b>. Press Enter to go to the next row.
                </p>
                <div className="max-h-[22rem] overflow-auto rounded-lg border border-border">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-surface text-left text-xs uppercase text-muted">
                      <tr>
                        <th className="px-2 py-2">Item</th>
                        {shownCols.map((c) => (
                          <th key={c.key} className="min-w-[10rem] px-2 py-2 align-top normal-case">
                            <div className="mb-1 text-xs font-semibold uppercase">{c.label}</div>
                            {c.key === "category" ? (
                              <Select className="h-8 w-full" value={copySource.category || ""} onChange={(e) => setCopySource({ ...copySource, category: e.target.value })} aria-label={`${c.label} for all`}>
                                <option value="">—</option>
                                {categories.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                              </Select>
                            ) : c.key === "active" ? (
                              <Select className="h-8 w-full" value={copySource.active || ""} onChange={(e) => setCopySource({ ...copySource, active: e.target.value })} aria-label={`${c.label} for all`}>
                                <option value="">—</option>
                                <option value="1">Active</option>
                                <option value="0">Inactive</option>
                              </Select>
                            ) : (
                              <Input className="h-8" type={c.key === "hs" ? "text" : "number"} step="any" min={c.key === "hs" ? undefined : "0"} value={copySource[c.key] || ""} onChange={(e) => setCopySource({ ...copySource, [c.key]: e.target.value })} aria-label={`${c.label} for all`} />
                            )}
                            <div className="mt-1 flex gap-1">
                              <Button type="button" variant="secondary" className="px-2 py-0.5 text-xs" onClick={() => copyAll(c.key, copySource[c.key] || "")}>Copy to all</Button>
                              <Button type="button" variant="secondary" className="px-2 py-0.5 text-xs" onClick={() => copyFirst(c.key)}>Copy first row</Button>
                            </div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((item, index) => {
                        const cell = cells[item.id] || {};
                        return (
                          <tr key={item.id} className="border-t border-border">
                            <td className="px-2 py-1.5">
                              <div className="font-medium">{item.name}</div>
                              <div className="text-xs text-muted">{item.code || ""}</div>
                            </td>
                            {shownCols.map((c) => (
                              <td key={c.key} className="px-2 py-1.5">
                                {c.key === "category" ? (
                                  <Select className="h-8 w-full" data-bulk-cell={`${c.key}-${index}`} value={cell.category || ""} onChange={(e) => setCell(item.id, c.key, e.target.value)} onKeyDown={(e) => focusBelow(e, c.key, index)} aria-label={`${c.label} of ${item.name}`}>
                                    <option value="">{item.category_name || "—"} (now)</option>
                                    {categories.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                                  </Select>
                                ) : c.key === "active" ? (
                                  <Select className="h-8 w-full" data-bulk-cell={`${c.key}-${index}`} value={cell.active || ""} onChange={(e) => setCell(item.id, c.key, e.target.value)} onKeyDown={(e) => focusBelow(e, c.key, index)} aria-label={`${c.label} of ${item.name}`}>
                                    <option value="">{item.is_active ? "Active" : "Inactive"} (now)</option>
                                    <option value="1">Active</option>
                                    <option value="0">Inactive</option>
                                  </Select>
                                ) : (
                                  <Input
                                    className="h-8"
                                    data-bulk-cell={`${c.key}-${index}`}
                                    type={c.key === "hs" ? "text" : "number"}
                                    step="any"
                                    min={c.key === "hs" ? undefined : "0"}
                                    value={cell[c.key] ?? ""}
                                    placeholder={c.key === "hs" ? item.hsn_code || "now: —" : c.key === "price" ? String(item.unit_price) : String(item.min_stock)}
                                    onChange={(e) => setCell(item.id, c.key, e.target.value)}
                                    onKeyDown={(e) => focusBelow(e, c.key, index)}
                                    aria-label={`${c.label} of ${item.name}`}
                                  />
                                )}
                              </td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted">Tick a field above to get its column.</p>
            )
          ) : null}
        </div>
      ) : preview ? (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-2 text-sm">
            <div className="rounded-lg border border-border p-3"><div className="text-2xl font-semibold text-success">{preview.summary.change}</div>will be changed</div>
            <div className="rounded-lg border border-border p-3"><div className="text-2xl font-semibold">{preview.summary.same}</div>already have these values</div>
            <div className="rounded-lg border border-border p-3"><div className="text-2xl font-semibold text-danger">{preview.summary.refused}</div>refused (they stay as they are)</div>
          </div>
          {preview.summary.refused ? (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={onlyRefused} onChange={(e) => setOnlyRefused(e.target.checked)} /> Show only refused rows</label>
              <Button type="button" variant="secondary" className="px-2 py-0.5 text-xs" onClick={downloadRefused}>Download the refused rows (CSV)</Button>
            </div>
          ) : null}
          <div className="max-h-[22rem] overflow-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface text-left text-xs uppercase text-muted">
                <tr><th className="px-2 py-2">Item</th><th className="px-2 py-2">What changes</th><th className="px-2 py-2">Result</th></tr>
              </thead>
              <tbody>
                {shownRows.map((r) => (
                  <tr key={r.id} className="border-t border-border align-top">
                    <td className="px-2 py-1.5"><div className="font-medium">{r.name}</div><div className="text-xs text-muted">{r.code}</div></td>
                    <td className="px-2 py-1.5">
                      {r.status === "refused" ? <span className="text-muted">{r.reason}</span> : r.changes.length ? (
                        <ul className="space-y-0.5">
                          {r.changes.map((c) => (
                            <li key={c.field}><span className="text-muted">{c.label}:</span> <span className="text-danger line-through">{c.before}</span> → <span className="font-semibold text-success">{c.after}</span></li>
                          ))}
                        </ul>
                      ) : <span className="text-muted">Already has these values</span>}
                    </td>
                    <td className="px-2 py-1.5">
                      <span className={`rounded px-2 py-0.5 text-xs font-semibold ${r.status === "change" ? "bg-success-bg text-success" : r.status === "refused" ? "bg-danger-bg text-danger" : "bg-sunken text-muted"}`}>
                        {r.status === "change" ? "Will change" : r.status === "refused" ? "Refused" : "No change"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {tick.hs ? <Alert tone="warn">Old invoices keep their numbers. An e-invoice file made again for an old invoice reads the item's {hsName} at that moment, so it would show the new code.</Alert> : null}
        </div>
      ) : null}
    </FormDialog>
  );
}
