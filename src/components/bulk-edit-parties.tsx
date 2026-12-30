import { useMemo, useRef, useState } from "react";
import { Alert, Button, FormDialog, Input, Select } from "@/components/ui";
import { askHiSecPin } from "@/lib/hi-sec";
import { applyBulkParties, previewBulkParties, type PartyBulkPreview } from "@/lib/server/bulk-edit-parties";
import { BULK_MAX_ROWS } from "@/lib/bulk-edit";
import { normalizePartyRowSpec, normalizePartySpec, type PartyBulkSpec, type PartySide } from "@/lib/bulk-edit-parties";
import { downloadText, toCsv } from "@/lib/utils";
import type { BulkDone } from "@/components/bulk-edit-items";

/**
 * Fix 282: bulk edit of the ticked customers or vendors. Same two ways as the items: one value for everybody, or a table where each
 * one gets its own value (Copy to all / Copy first row on every column). Nothing is saved before the review step.
 */

export type BulkParty = { id: string; code: string; name: string; placeId: string; placeName: string; city: string; active: boolean; whatsappEnabled?: boolean; whatsappAuto?: boolean };
type Place = { id: string; name: string };
type Col = "place" | "city" | "active" | "whatsappEnabled" | "whatsappAuto";
type Cell = Partial<Record<Col, string>>;

export function BulkEditPartiesDialog({
  side,
  parties,
  places,
  role,
  onClose,
  onDone,
}: {
  side: PartySide;
  parties: BulkParty[];
  places: Place[];
  role?: string | null;
  onClose: () => void;
  onDone: (done: BulkDone) => void;
}) {
  const ids = useMemo(() => parties.map((p) => p.id), [parties]);
  const noun = side === "customer" ? "customer" : "vendor";
  const cols: Array<{ key: Col; label: string; hint: string }> = [
    { key: "place", label: "Place of supply", hint: "Emirate or state used for tax. India: it must match the party's GSTIN, otherwise that row is refused." },
    { key: "city", label: "City", hint: "The city of the address." },
    { key: "active", label: "Status", hint: "Inactive rows are hidden from new documents." },
    // Community Edition: WhatsApp is part of the paid edition, so its two customer fields are not offered here.
  ];
  const [mode, setMode] = useState<"same" | "each">("same");
  const [step, setStep] = useState<"choose" | "review">("choose");
  const [tick, setTick] = useState<Partial<Record<Col, boolean>>>({});
  const [same, setSame] = useState<Cell>({ active: "1", whatsappEnabled: "1", whatsappAuto: "1" });
  const [cells, setCells] = useState<Record<string, Cell>>({});
  const [top, setTop] = useState<Cell>({});
  const [preview, setPreview] = useState<PartyBulkPreview | null>(null);
  const [onlyRefused, setOnlyRefused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const working = useRef(false);

  const specFrom = (c: Cell, needAll: boolean): Record<string, unknown> => {
    const raw: Record<string, unknown> = {};
    if (tick.place && (needAll || c.place)) raw.placeId = c.place || "";
    if (tick.city && (needAll || (c.city || "").trim())) raw.city = c.city || "";
    if (tick.active && (needAll || c.active)) raw.active = c.active === "1";
    if (tick.whatsappEnabled && (needAll || c.whatsappEnabled)) raw.whatsappEnabled = c.whatsappEnabled === "1";
    if (tick.whatsappAuto && (needAll || c.whatsappAuto)) raw.whatsappAuto = c.whatsappAuto === "1";
    return raw;
  };
  const request = (): { spec?: PartyBulkSpec; rowSpecs?: Record<string, PartyBulkSpec> } | string => {
    if (!Object.values(tick).some(Boolean)) return "Tick at least one field to change.";
    if (mode === "same") {
      const norm = normalizePartySpec(specFrom(same, true), side);
      return norm.ok ? { spec: norm.spec } : norm.error;
    }
    const rowSpecs: Record<string, PartyBulkSpec> = {};
    let any = false;
    for (const id of ids) {
      const raw = specFrom(cells[id] || {}, false);
      const norm = normalizePartyRowSpec(raw, side);
      rowSpecs[id] = norm.ok ? norm.spec : (raw as PartyBulkSpec);
      if (Object.keys(raw).length) any = true;
    }
    return any ? { rowSpecs } : "Enter at least one value in the table.";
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
      setPreview(await previewBulkParties({ data: { side, ids, ...req } }));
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
      const pin = await askHiSecPin("Enter the Hi-Sec PIN to apply this bulk edit (the status changes).", role);
      if (!pin) return;
      hiSecPin = pin;
    }
    working.current = true;
    setBusy(true);
    try {
      const result = await applyBulkParties({ data: { side, ids, ...req, tokens: preview.tokens, hiSecPin } });
      onDone({ result, needsPin: preview.needsPin, hsLabel: "", total: ids.length });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The bulk edit could not be saved. Nothing was changed.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  const setCell = (id: string, key: Col, value: string) => setCells((c) => ({ ...c, [id]: { ...c[id], [key]: value } }));
  const copyAll = (key: Col, value: string) => setCells((c) => Object.fromEntries(ids.map((id) => [id, { ...c[id], [key]: value }])));
  const focusBelow = (e: React.KeyboardEvent<HTMLElement>, key: Col, index: number) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    document.querySelector<HTMLElement>(`[data-bulk-cell="${key}-${index + 1}"]`)?.focus();
  };
  const shownCols = cols.filter((c) => tick[c.key]);
  const now = (p: BulkParty, key: Col) =>
    key === "place" ? p.placeName || "—" : key === "city" ? p.city || "—" : key === "active" ? (p.active ? "Active" : "Inactive") : (key === "whatsappEnabled" ? p.whatsappEnabled : p.whatsappAuto) ? "On" : "Off";

  // one control for a field: used for "same for all", for the box on top of a column and for a row
  const control = (key: Col, value: string, onChange: (v: string) => void, label: string, extra: Record<string, unknown> = {}, nowText = "") =>
    key === "place" ? (
      <Select className="h-8 w-full" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} {...extra}>
        <option value="">{nowText === "—" ? "—" : nowText ? `${nowText} (now)` : "Choose"}</option>
        {places.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </Select>
    ) : key === "city" ? (
      <Input className="h-8" value={value} placeholder={nowText} onChange={(e) => onChange(e.target.value)} aria-label={label} {...extra} />
    ) : (
      <Select className="h-8 w-full" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} {...extra}>
        {nowText ? <option value="">{nowText === "—" ? "—" : `${nowText} (now)`}</option> : null}
        <option value="1">{key === "active" ? "Active" : "On"}</option>
        <option value="0">{key === "active" ? "Inactive" : "Off"}</option>
      </Select>
    );

  const refusedRows = preview?.rows.filter((r) => r.status === "refused") || [];
  const shownRows = (preview?.rows || []).filter((r) => !onlyRefused || r.status === "refused");
  const tooMany = ids.length > BULK_MAX_ROWS;

  return (
    <FormDialog
      title={`Bulk edit · ${ids.length} ${noun}${ids.length === 1 ? "" : "s"}`}
      busy={busy}
      onClose={onClose}
      footer={step === "choose" ? (
        <>
          <span className="mr-auto text-xs text-muted">Nothing is saved yet. Next you see exactly what changes.</span>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={busy || tooMany} onClick={() => void goReview()}>{busy ? "Checking…" : "Review changes →"}</Button>
        </>
      ) : (
        <>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => { setStep("choose"); setErr(""); }}>← Back</Button>
          <span className="mr-auto text-xs text-muted">{preview?.needsPin ? "The Hi-Sec PIN is asked because the status changes." : ""}</span>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={busy || !preview || preview.summary.change === 0} onClick={() => void apply()}>
            {busy ? "Saving…" : `Apply to ${preview?.summary.change ?? 0} ${noun}${preview?.summary.change === 1 ? "" : "s"}`}
          </Button>
        </>
      )}
    >
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {tooMany ? <Alert tone="danger">A bulk edit takes at most {BULK_MAX_ROWS} rows at a time. Clear some of the selection.</Alert> : null}
      {step === "choose" ? (
        <div className="space-y-4">
          <p className="rounded-lg bg-sunken px-3 py-2 text-sm text-muted">Only the fields you tick are changed. The tax number, code, name and balance are never changed here.</p>
          <div className="inline-flex overflow-hidden rounded-lg border border-border-strong text-sm" role="group" aria-label="How to enter the values">
            <button type="button" className={`px-3 py-1.5 ${mode === "same" ? "bg-primary text-primary-fg" : "bg-surface"}`} aria-pressed={mode === "same"} onClick={() => setMode("same")}>Same value for all selected</button>
            <button type="button" className={`border-l border-border-strong px-3 py-1.5 ${mode === "each" ? "bg-primary text-primary-fg" : "bg-surface"}`} aria-pressed={mode === "each"} onClick={() => setMode("each")}>Enter each one separately</button>
          </div>
          <div className="space-y-1">
            {cols.map((c) => (
              <div key={c.key} className="grid grid-cols-[24px_190px_1fr] items-start gap-3 border-t border-border py-2.5 first:border-t-0">
                <input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--color-primary)]" aria-label={`Change ${c.label}`} checked={Boolean(tick[c.key])} onChange={() => setTick((t) => ({ ...t, [c.key]: !t[c.key] }))} />
                <div><div className="font-medium">{c.label}</div><div className="text-xs text-muted">{c.hint}</div></div>
                <div className={tick[c.key] ? "max-w-[18rem]" : "pointer-events-none max-w-[18rem] opacity-40"}>
                  {mode === "each" ? <span className="text-xs text-muted">{tick[c.key] ? "A column for this field is in the table below." : "Tick to add a column."}</span> : control(c.key, same[c.key] || "", (v) => setSame({ ...same, [c.key]: v }), c.label)}
                </div>
              </div>
            ))}
          </div>
          {mode === "each" ? (
            shownCols.length ? (
              <div className="space-y-2">
                <p className="text-sm text-muted">Choose or type a value for each row. A blank cell leaves that field as it is. To give everybody the same value, set it in the box on top of a column and press <b>Copy to all</b>, or fill the first row and press <b>Copy first row</b>.</p>
                <div className="max-h-[22rem] overflow-auto rounded-lg border border-border">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-surface text-left text-xs uppercase text-muted">
                      <tr>
                        <th className="px-2 py-2">{side === "customer" ? "Customer" : "Vendor"}</th>
                        {shownCols.map((c) => (
                          <th key={c.key} className="min-w-[10rem] px-2 py-2 align-top normal-case">
                            <div className="mb-1 text-xs font-semibold uppercase">{c.label}</div>
                            {control(c.key, top[c.key] || "", (v) => setTop({ ...top, [c.key]: v }), `${c.label} for all`, {}, c.key === "city" ? "" : "—")}
                            <div className="mt-1 flex gap-1">
                              <Button type="button" variant="secondary" className="px-2 py-0.5 text-xs" onClick={() => copyAll(c.key, top[c.key] || "")}>Copy to all</Button>
                              <Button type="button" variant="secondary" className="px-2 py-0.5 text-xs" onClick={() => copyAll(c.key, cells[ids[0]]?.[c.key] || "")}>Copy first row</Button>
                            </div>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {parties.map((p, index) => (
                        <tr key={p.id} className="border-t border-border">
                          <td className="px-2 py-1.5"><div className="font-medium">{p.name}</div><div className="text-xs text-muted">{p.code}</div></td>
                          {shownCols.map((c) => (
                            <td key={c.key} className="px-2 py-1.5">
                              {control(c.key, cells[p.id]?.[c.key] || "", (v) => setCell(p.id, c.key, v), `${c.label} of ${p.name}`, { "data-bulk-cell": `${c.key}-${index}`, onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => focusBelow(e, c.key, index) }, now(p, c.key))}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : <p className="text-sm text-muted">Tick a field above to get its column.</p>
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
              <Button type="button" variant="secondary" className="px-2 py-0.5 text-xs" onClick={() => downloadText(`bulk-edit-refused-${noun}s.csv`, toCsv(["Code", "Name", "Reason"], refusedRows.map((r) => [r.code, r.name, r.reason])))}>Download the refused rows (CSV)</Button>
            </div>
          ) : null}
          <div className="max-h-[22rem] overflow-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface text-left text-xs uppercase text-muted"><tr><th className="px-2 py-2">{side === "customer" ? "Customer" : "Vendor"}</th><th className="px-2 py-2">What changes</th><th className="px-2 py-2">Result</th></tr></thead>
              <tbody>
                {shownRows.map((r) => (
                  <tr key={r.id} className="border-t border-border align-top">
                    <td className="px-2 py-1.5"><div className="font-medium">{r.name}</div><div className="text-xs text-muted">{r.code}</div></td>
                    <td className="px-2 py-1.5">
                      {r.status === "refused" ? <span className="text-muted">{r.reason}</span> : r.changes.length ? (
                        <ul className="space-y-0.5">{r.changes.map((c) => <li key={c.field}><span className="text-muted">{c.label}:</span> <span className="text-danger line-through">{c.before}</span> → <span className="font-semibold text-success">{c.after}</span></li>)}</ul>
                      ) : <span className="text-muted">Already has these values</span>}
                    </td>
                    <td className="px-2 py-1.5"><span className={`rounded px-2 py-0.5 text-xs font-semibold ${r.status === "change" ? "bg-success-bg text-success" : r.status === "refused" ? "bg-danger-bg text-danger" : "bg-sunken text-muted"}`}>{r.status === "change" ? "Will change" : r.status === "refused" ? "Refused" : "No change"}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </FormDialog>
  );
}
