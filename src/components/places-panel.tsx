import { useEffect, useState } from "react";
import { confirmChoice } from "@/components/confirm-dialog";
import { deletePlace, listPlaces, savePlace, setDefaultPlace, type PlaceRow } from "@/lib/server/places";
import { validatePlace } from "@/lib/places";
import { Button, Field, Input, Select } from "@/components/ui";
import { RowMenu } from "@/components/row-menu";
import { useApp } from "@/lib/use-app";
import { rowDeleteAllowed } from "@/lib/delete-visibility";

export function PlacesPanel({ editable }: { editable: boolean }) {
  const { can, settings } = useApp();
  const allowDelete = editable && rowDeleteAllowed(can, settings, "settings");
  const [rows, setRows] = useState<PlaceRow[]>([]);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<PlaceRow | null>(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [active, setActive] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const list = await listPlaces();
    setRows(list);
  };
  useEffect(() => {
    void load().catch((e) => setErr(e instanceof Error ? e.message : "Could not load places"));
  }, []);

  const start = (row?: PlaceRow) => {
    setErr("");
    setEditing(row || null);
    setName(row?.name || "");
    setCode(row?.code || "");
    setActive(row ? row.isActive : true);
    setOpen(true);
  };

  const save = async () => {
    const checked = validatePlace({ name, code }, rows, editing?.id);
    if (!checked.ok) {
      setErr(checked.reason);
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await savePlace({ data: { id: editing?.id, name: checked.value.name, code: checked.value.code, isActive: active } });
      setOpen(false);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (row: PlaceRow) => {
    const ok = await confirmChoice(`Delete ${row.name}?`, {
      title: "Delete place",
      confirmLabel: "Delete",
      cancelLabel: "Cancel",
      danger: true,
    });
    if (!ok) return;
    setErr("");
    try {
      await deletePlace({ data: { id: row.id } });
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not delete");
    }
  };

  const markDefault = async (id: string) => {
    setErr("");
    try {
      await setDefaultPlace({ data: { id } });
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not update the default");
    }
  };
  const defaultId = rows.find((row) => row.isDefault && row.isActive)?.id || "";

  return (
    <div className="space-y-3" id="place-of-supply">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Place of Supply</h2>
        {editable ? (
          <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-primary text-primary hover:bg-primary/10" aria-label="Add place of supply" onClick={() => start()}>
            +
          </button>
        ) : null}
      </div>
      <Field label="Default Place of Supply">
        <Select value={defaultId} disabled={!editable} onChange={(e) => void markDefault(e.target.value)}>
          <option value="">None</option>
          {rows.filter((row) => row.isActive || row.id === defaultId).map((row) => (
            <option key={row.id} value={row.id}>{row.name}</option>
          ))}
        </Select>
      </Field>
      <p className="text-xs text-muted">None means no company default. It is not an emirate and is not saved on an invoice.</p>
      {err ? <p className="text-sm text-danger">{err}</p> : null}
      <ul className="divide-y divide-border rounded-md border border-border">
        {rows.map((row) => (
          <li key={row.id} className={`flex items-center gap-2 px-3 py-2 text-sm ${row.isActive ? "" : "text-muted"}`}>
            <span className="min-w-0 flex-1 truncate">
              {row.name}{row.isActive ? "" : " · Inactive"}
              {row.isDefault ? <span className="ms-2 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] text-primary">Default</span> : null}
            </span>
            <span className="w-12 shrink-0 text-muted">{row.code}</span>
            {editable ? (
              <RowMenu
                label={`Actions for place ${row.name}`}
                items={[
                  row.isDefault
                    ? { key: "clear", label: "Clear default", onSelect: () => void markDefault("") }
                    : row.isActive
                      ? { key: "def", label: "Set as default", onSelect: () => void markDefault(row.id) }
                      : null,
                  { key: "edit", label: "Edit", onSelect: () => start(row) },
                  allowDelete ? { key: "del", label: "Delete", destructive: true, onSelect: () => void remove(row) } : null,
                ]}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-xl bg-surface p-5 shadow-xl">
            <div className="mb-3 flex items-start justify-between">
              <h3 className="font-semibold">{editing ? "Edit Place of Supply" : "Add Place of Supply"}</h3>
              <button type="button" aria-label="Close" onClick={() => setOpen(false)}>✕</button>
            </div>
            <div className="space-y-3">
              <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
              <Field label="Code"><Input value={code} onChange={(e) => setCode(e.target.value)} /></Field>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
                Active
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="button" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
