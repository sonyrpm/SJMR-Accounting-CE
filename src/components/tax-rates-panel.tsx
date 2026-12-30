import { Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { confirmChoice } from "@/components/confirm-dialog";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { RowMenu } from "@/components/row-menu";
import { useApp } from "@/lib/use-app";
import { rowDeleteAllowed } from "@/lib/delete-visibility";
import { deleteTaxRate, listTaxRates, saveTaxRate, type TaxRateRow } from "@/lib/server/tax-rates";
import { TAX_TYPES, validateTaxRate } from "@/lib/tax-rates";

function rateText(rate: number) {
  const n = Math.round(Number(rate) * 100) / 100;
  return Math.abs(n - Math.round(n)) < 0.001 ? String(Math.round(n)) : String(n);
}

export function TaxRatesPanel({ editable, onChanged }: { editable: boolean; onChanged?: () => void }) {
  const { can, settings } = useApp();
  const allowDelete = editable && rowDeleteAllowed(can, settings, "settings");
  const [rows, setRows] = useState<TaxRateRow[]>([]);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<TaxRateRow | null>(null);
  const [name, setName] = useState("");
  const [rate, setRate] = useState("");
  const [type, setType] = useState<(typeof TAX_TYPES)[number]>("Other");
  const [isDefault, setIsDefault] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [modalErr, setModalErr] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const list = await listTaxRates();
    setRows(list);
  };

  useEffect(() => {
    load().catch((e) => setErr(e instanceof Error ? e.message : "Could not load tax rates"));
  }, []);

  const startAdd = () => {
    setEditing(null);
    setName("");
    setRate("");
    setType("Other");
    setIsDefault(false);
    setIsActive(true);
    setModalErr("");
    setOpen(true);
  };

  const startEdit = (row: TaxRateRow) => {
    setEditing(row);
    setName(row.name);
    setRate(rateText(row.rate));
    setType(row.type === "Percentage" ? "Percentage" : "Other");
    setIsDefault(row.isDefault);
    setIsActive(row.isActive);
    setModalErr("");
    setOpen(true);
  };

  const save = async () => {
    const checked = validateTaxRate(
      { name, rate, type },
      rows.map((row) => ({ id: row.id, name: row.name })),
      editing?.id,
    );
    if (!checked.ok) {
      setModalErr(checked.reason);
      return;
    }
    if (editing?.isDefault && !isDefault) {
      setModalErr("Choose another rate as the default first");
      return;
    }
    setBusy(true);
    setModalErr("");
    try {
      await saveTaxRate({
        data: {
          id: editing?.id || "",
          name: checked.value.name,
          rate: checked.value.rate,
          type: checked.value.type,
          isDefault,
          isActive,
        },
      });
      setOpen(false);
      await load();
      if (isDefault || editing?.isDefault) onChanged?.();
    } catch (e) {
      setModalErr(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (row: TaxRateRow) => {
    const ok = await confirmChoice(`Delete ${row.name}?`, {
      title: "Delete tax rate",
      confirmLabel: "Delete",
      cancelLabel: "Cancel",
      danger: true,
    });
    if (!ok) return;
    setErr("");
    try {
      await deleteTaxRate({ data: { id: row.id } });
      await load();
      if (row.isDefault) onChanged?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not delete");
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Tax Rates</h2>
        {editable ? (
          <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-primary text-primary hover:bg-primary/10" aria-label="Add tax rate" onClick={startAdd}>
            <Plus className="h-4 w-4" />
          </button>
        ) : null}
      </div>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      <ul className="divide-y divide-border rounded-md border border-border">
        {rows.map((row) => (
          <li key={row.id} className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-sunken">
            <span className={`min-w-0 flex-1 truncate ${row.isActive ? "" : "text-muted"}`}>
              {row.name}
              {row.isDefault ? <span className="ml-2 text-xs text-primary">Default</span> : null}
              {!row.isActive ? <span className="ml-2 text-xs">Inactive</span> : null}
            </span>
            <span className="w-12 text-right tabular-nums">{rateText(row.rate)}</span>
            {editable ? (
              <RowMenu
                label={`Actions for tax rate ${row.name}`}
                items={[
                  { key: "edit", label: "Edit", onSelect: () => startEdit(row) },
                  allowDelete ? { key: "del", label: "Delete", destructive: true, onSelect: () => void remove(row) } : null,
                ]}
              />
            ) : null}
          </li>
        ))}
        {!rows.length ? <li className="px-3 py-3 text-sm text-muted">No tax rates yet. New documents use the VAT % on the left.</li> : null}
      </ul>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label={editing ? "Edit Tax Rate" : "Add Tax Rate"}>
          <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-xl bg-surface p-5 shadow-xl">
            <div className="mb-4 flex items-start justify-between gap-3">
              <h3 className="text-lg font-semibold">{editing ? "Edit Tax Rate" : "Add Tax Rate"}</h3>
              <button type="button" className="rounded p-1 text-muted hover:bg-sunken" aria-label="Close" onClick={() => setOpen(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            {modalErr ? <Alert tone="danger">{modalErr}</Alert> : null}
            <div className="mt-3 space-y-3">
              <Field label="Tax Name">
                <Input value={name} placeholder="Tax Name" onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label="Rate">
                <Input type="number" min={0} max={100} step="0.01" value={rate} placeholder="Rate" onChange={(e) => setRate(e.target.value)} />
              </Field>
              <Field label="Type">
                <Select value={type} onChange={(e) => setType(e.target.value === "Percentage" ? "Percentage" : "Other")}>
                  {TAX_TYPES.map((item) => <option key={item} value={item}>{item}</option>)}
                </Select>
              </Field>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
                Default for new documents
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
                Active
              </label>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Button type="button" onClick={() => setOpen(false)}>CANCEL</Button>
              <Button type="button" disabled={busy} onClick={() => void save()}>SAVE</Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
