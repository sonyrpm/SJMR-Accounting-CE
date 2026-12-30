import { useEffect, useState } from "react";
import { Button, Input, Select } from "@/components/ui";
import { saveItem } from "@/lib/server/masters";
import { listItemCategories } from "@/lib/server/item-catalog";
import { serviceCodeProblem } from "@/lib/einvoice-lines";

/**
 * Fix 341. With e-invoicing on, a hand-typed invoice line (for example one carried over from a proforma) must be an item. Instead of only
 * refusing it, this registers the line as a Service item with its service code in one step; the caller then links the line to the new item.
 */
export function AddServiceItem({ name, unit, price, onCreated, onError }: {
  name: string;
  unit: string;
  price: number;
  onCreated: (itemId: string) => Promise<void> | void;
  onError: (message: string) => void;
}) {
  const [cats, setCats] = useState<Awaited<ReturnType<typeof listItemCategories>>>([]);
  useEffect(() => {
    let alive = true;
    void listItemCategories().then((list) => { if (alive) setCats(list); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState("");
  const [unitText, setUnitText] = useState(unit || "NOS");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const rows = cats.filter((c) => c.isActive);
  useEffect(() => {
    if (!category && rows[0]) setCategory(rows[0].id);
  }, [category, rows]);

  const problem = !code.trim() ? "Enter the service code." : serviceCodeProblem(code);
  async function create() {
    if (problem || !category || !unitText.trim()) return;
    setBusy(true);
    onError("");
    try {
      const saved = (await saveItem({
        data: { name, unit: unitText.trim().toUpperCase(), item_kind: "SERVICE", unit_price: price, cost_price: 0, category_id: category, hsn_code: code.trim() },
      })) as { id: string };
      await onCreated(saved.id);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not add the service item.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Add as service item
      </Button>
    );
  }
  return (
    <div className="grid gap-2 rounded-md border border-border bg-sunken p-3 sm:grid-cols-[1fr_7rem_1fr_auto]" role="group" aria-label={`Add ${name} as a service item`}>
      <label className="space-y-1 text-sm">
        <span className="text-muted">Category</span>
        <Select value={category} onChange={(e) => setCategory(e.target.value)}>
          {rows.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </label>
      <label className="space-y-1 text-sm">
        <span className="text-muted">Unit</span>
        <Input value={unitText} onChange={(e) => setUnitText(e.target.value)} />
      </label>
      <label className="space-y-1 text-sm">
        <span className="text-muted">Service code (e-invoice)</span>
        <Input value={code} maxLength={20} placeholder="for example 9999" onChange={(e) => setCode(e.target.value)} />
      </label>
      <div className="flex items-end gap-2">
        <Button type="button" disabled={busy || Boolean(problem) || !category} onClick={() => void create()}>
          {busy ? "Adding…" : "Add and link"}
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
      {code && problem ? <p className="text-xs text-danger sm:col-span-4">{problem}</p> : null}
    </div>
  );
}
