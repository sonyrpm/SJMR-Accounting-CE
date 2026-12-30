/**
 * Fix 650: the default tax code of an item, a customer or a vendor (General companies only). A new line takes, in this order: the
 * code chosen by hand, the customer's / vendor's default, the item's default, the document's code. Saved at once (its own action);
 * a record that is not saved yet shows a note instead.
 */
import { useEffect, useState } from "react";
import { Field, Select } from "@/components/ui";
import { getTaxDefault, listTaxRates, setTaxDefault, type TaxRateRow } from "@/lib/server/tax-rates";
import { activeRegime } from "@/lib/tax/meta";

export function TaxDefaultField({ kind, id, className }: { kind: "item" | "customer" | "supplier"; id?: string | null; className?: string }) {
  const general = activeRegime() === "GEN";
  const [rates, setRates] = useState<TaxRateRow[]>([]);
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!general) return;
    void listTaxRates().then((r) => setRates(r.filter((x) => x.isActive))).catch(() => setRates([]));
  }, [general]);
  useEffect(() => {
    if (!general || !id) return;
    void getTaxDefault({ data: { kind, id } }).then((r) => setValue(r.taxRateId || "")).catch(() => setValue(""));
  }, [general, kind, id]);
  if (!general) return null;
  const side = kind === "customer" ? "sales" : kind === "supplier" ? "purchases" : "";
  const choices = rates.filter((r) => !side || r.scope === "both" || r.scope === side);
  return (
    <Field label="Default tax code" className={className}>
      {id ? (
        <Select
          aria-label="Default tax code"
          value={value}
          onChange={(e) => {
            const next = e.target.value;
            setNote("");
            void setTaxDefault({ data: { kind, id, taxRateId: next } })
              .then(() => { setValue(next); setNote("Saved."); })
              .catch((err) => setNote(err instanceof Error ? err.message : "Could not save."));
          }}
        >
          <option value="">None (use the document's code)</option>
          {choices.map((r) => <option key={r.id} value={r.id}>{r.code && r.code !== r.name ? `${r.code} · ` : ""}{r.name}</option>)}
        </Select>
      ) : (
        <p className="text-xs text-muted">Save first, then choose a default tax code.</p>
      )}
      {note ? <p className="text-xs text-muted">{note}</p> : null}
    </Field>
  );
}
