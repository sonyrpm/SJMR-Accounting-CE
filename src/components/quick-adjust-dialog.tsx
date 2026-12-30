// Fix 445: quick stock adjustment: item, Add or Reduce, quantity, date, note.
// The cost always goes to Cost of Goods Sold (12000), so the P&L stays the same as the periodic report.
import { useState } from "react";
import { Alert, Button, Field, Input, Textarea } from "@/components/ui";
import { nid } from "@/lib/ids";
import { formatCurrency } from "@/lib/utils";
import { saveInventoryAdjustment } from "@/lib/server/inventory-adjust";
import { quickAdjustDraft, QUICK_ADJUST_ACCOUNT, type QuickDirection } from "@/lib/quick-adjust";

export type QuickItem = { id: string; code: string; name: string; unit: string; onHand: number; unitCost: number };

export function QuickAdjustDialog({ item, onClose, onSaved }: { item: QuickItem; onClose: () => void; onSaved: (text: string) => void }) {
  const [direction, setDirection] = useState<QuickDirection>("REDUCE");
  const [qty, setQty] = useState("");
  const [cost, setCost] = useState(item.unitCost ? String(item.unitCost) : "");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [requestId] = useState(() => nid());
  const n = Number(qty || 0);
  const after = direction === "ADD" ? item.onHand + n : item.onHand - n;

  async function save() {
    if (busy) return;
    setErr("");
    setBusy(true);
    try {
      const draft = quickAdjustDraft({ item, direction, qty: n, unitCost: Number(cost || 0), date, note, requestId });
      const saved = await saveInventoryAdjustment({ data: draft });
      if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("sjmr-books-changed"));
      onSaved(`${saved.reference} saved: ${item.name} ${direction === "ADD" ? "+" : "-"}${n} ${item.unit}.`);
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : "Not saved");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-ink/40 p-4" role="dialog" aria-modal="true" aria-label="Quick stock adjustment">
      <div className="w-full max-w-md space-y-3 rounded-lg border border-border bg-bg p-5 shadow-xl">
        <h2 className="text-base font-semibold">Quick stock adjustment</h2>
        <p className="text-sm"><b>{item.code} {item.name}</b><br />In stock: {item.onHand} {item.unit}</p>
        <div className="flex gap-2" role="radiogroup" aria-label="Direction">
          <Button type="button" variant={direction === "ADD" ? "primary" : "secondary"} onClick={() => setDirection("ADD")}>Add stock</Button>
          <Button type="button" variant={direction === "REDUCE" ? "primary" : "secondary"} onClick={() => setDirection("REDUCE")}>Reduce stock</Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={`Quantity (${item.unit})`}><Input aria-label="Quantity" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
          <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          {direction === "ADD" ? <Field label="Cost per unit"><Input aria-label="Cost per unit" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></Field> : null}
        </div>
        <Field label="Details (optional)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <p className="text-xs text-muted">
          {n > 0 ? `Stock after: ${after} ${item.unit}. ` : ""}
          The value goes to {QUICK_ADJUST_ACCOUNT} Cost of Goods Sold{direction === "ADD" && n > 0 && Number(cost) > 0 ? ` (${formatCurrency(n * Number(cost))} less cost)` : ""}. For other accounts use the full Adjustment tab.
        </p>
        {err ? <Alert tone="danger">{err}</Alert> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="button" onClick={() => void save()} disabled={busy || !(n > 0)}>{busy ? "Saving…" : "Save"}</Button>
        </div>
      </div>
    </div>
  );
}
