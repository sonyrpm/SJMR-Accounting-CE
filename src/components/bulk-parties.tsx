import { useEffect, useMemo, useState } from "react";
import { Button, Select } from "@/components/ui";
import { listPlaces, type PlaceRow } from "@/lib/server/places";
import { BulkEditPartiesDialog, type BulkParty } from "@/components/bulk-edit-parties";
import { BulkBar, BulkHistoryDialog, BulkResultBar } from "@/components/bulk-select";
import type { BulkDone } from "@/components/bulk-edit-items";
import type { PartySide } from "@/lib/bulk-edit-parties";

/**
 * Fix 282: everything a customers / vendors list needs for a bulk edit: quick select (parties have no groups), the selection bar,
 * the dialog, the result bar with Undo and the history. The list itself only keeps the ticked ids.
 */

export type PartyListRow = { id: string; code: string; name: string; trn?: string | null; place_of_supply_id?: string | null; city?: string | null; is_active?: boolean | null; whatsapp_enabled?: boolean | null; whatsapp_auto?: boolean | null };

export function PartyBulkTools({
  side,
  rows,
  selected,
  onSelected,
  onlySelected,
  onOnlySelected,
  role,
  taxIdLabel,
  onChanged,
}: {
  side: PartySide;
  rows: PartyListRow[];
  selected: Set<string>;
  onSelected: (next: Set<string>) => void;
  onlySelected: boolean;
  onOnlySelected: (on: boolean) => void;
  role?: string | null;
  taxIdLabel: string;
  onChanged: () => void;
}) {
  const [places, setPlaces] = useState<PlaceRow[]>([]);
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState(false);
  const [done, setDone] = useState<BulkDone | null>(null);
  useEffect(() => {
    void listPlaces().then(setPlaces).catch(() => setPlaces([]));
  }, []);
  const placeName = useMemo(() => new Map(places.map((p) => [p.id, p.name])), [places]);
  const chosen: BulkParty[] = rows
    .filter((r) => selected.has(r.id))
    .map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      placeId: r.place_of_supply_id || "",
      placeName: placeName.get(r.place_of_supply_id || "") || "",
      city: r.city || "",
      active: r.is_active !== false,
      whatsappEnabled: r.whatsapp_enabled === true,
      whatsappAuto: r.whatsapp_auto === true,
    }));
  const add = (pick: (r: PartyListRow) => boolean) => {
    const next = new Set(selected);
    for (const r of rows) if (pick(r)) next.add(r.id);
    onSelected(next);
  };
  const quick = (value: string) => {
    if (value === "all") add(() => true);
    else if (value === "active") add((r) => r.is_active !== false);
    else if (value === "inactive") add((r) => r.is_active === false);
    else if (value === "no-tax") add((r) => !String(r.trn || "").trim());
    else if (value === "no-place") add((r) => !r.place_of_supply_id);
    else if (value.startsWith("place:")) add((r) => r.place_of_supply_id === value.slice(6));
  };
  const usedPlaces = places.filter((p) => rows.some((r) => r.place_of_supply_id === p.id));
  const noun = side === "customer" ? "customer" : "vendor";
  return (
    <>
      {done ? <BulkResultBar kind="parties" done={done} role={role} onUndone={onChanged} onDismiss={() => setDone(null)} /> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Select className="h-9 w-64" value="" onChange={(e) => quick(e.target.value)} aria-label={`Quick select ${noun}s`}>
          <option value="">Quick select…</option>
          <option value="all">All {rows.length} {noun}s</option>
          <option value="active">Active only</option>
          <option value="inactive">Inactive only</option>
          <option value="no-tax">Missing {taxIdLabel}</option>
          <option value="no-place">No place of supply</option>
          {usedPlaces.map((p) => <option key={p.id} value={`place:${p.id}`}>Place: {p.name}</option>)}
        </Select>
        <Button type="button" variant="secondary" onClick={() => setHistory(true)}>Bulk edit history</Button>
      </div>
      <BulkBar
        count={chosen.length}
        total={rows.length}
        chips={[]}
        noun={noun}
        onlySelected={onlySelected}
        onOnlySelected={onOnlySelected}
        onClear={() => { onSelected(new Set()); onOnlySelected(false); }}
        onEdit={() => setOpen(true)}
      />
      {open ? (
        <BulkEditPartiesDialog
          side={side}
          parties={chosen}
          places={places.filter((p) => p.isActive !== false).map((p) => ({ id: p.id, name: p.name }))}
          role={role}
          onClose={() => setOpen(false)}
          onDone={(d) => { setOpen(false); setDone(d); onChanged(); }}
        />
      ) : null}
      {history ? <BulkHistoryDialog role={role} onClose={() => setHistory(false)} onChanged={onChanged} /> : null}
    </>
  );
}
