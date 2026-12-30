// Fix 436: Invoice Design tools. Every tool has its own switch; with the master switch off nothing here is shown
// except the master switch itself, and the design screen works exactly as before.
import { useRef, useState } from "react";
import { Copy, Download, Redo2, RotateCcw, Trash2, Undo2, Upload } from "lucide-react";
import { Button, Card, Input } from "@/components/ui";
import type { DesignPreset, DesignTools } from "@/lib/design-tools";
import { PRESET_LIMIT, PRESET_NAME_MAX } from "@/lib/design-tools";

function Switch({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className={`flex items-start gap-2 text-sm ${disabled ? "opacity-60" : ""}`}>
      <input type="checkbox" role="switch" className="mt-0.5" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="font-medium">{label}</span>
        {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
      </span>
    </label>
  );
}

/** The master switch and the three tool switches. Saved for the company at once. */
export function DesignToolsSwitches({ tools, onChange, disabled }: { tools: DesignTools; onChange: (next: DesignTools) => void; disabled?: boolean }) {
  return (
    <Card className="space-y-2" data-design-tools>
      <Switch
        checked={tools.on}
        disabled={disabled}
        onChange={(v) => onChange({ ...tools, on: v })}
        label="Advanced design tools"
        hint="Off = the design screen as before. Each tool below has its own switch."
      />
      {tools.on ? (
        <div className="grid gap-2 border-t border-border pt-2 sm:grid-cols-3 xl:grid-cols-1">
          <Switch
            checked={tools.home}
            disabled={disabled}
            onChange={(v) => onChange({ ...tools, home: v })}
            label="One design home"
            hint="Discount, auto-download PDF and Total row are saved with Save design; the Place of Supply tick also turns it on under Tax."
          />
          <Switch checked={tools.undo} disabled={disabled} onChange={(v) => onChange({ ...tools, undo: v })} label="Undo and reset" hint="Undo / Redo your changes and reset one tab." />
          <Switch checked={tools.presets} disabled={disabled} onChange={(v) => onChange({ ...tools, presets: v })} label="Saved designs" hint="Keep named designs, apply, copy, export and import them." />
        </div>
      ) : null}
    </Card>
  );
}

export function UndoBar({ canUndo, canRedo, onUndo, onRedo, onReset, tabLabel }: { canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void; onReset: () => void; tabLabel: string }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-surface p-1.5" data-design-undo>
      <Button type="button" variant="secondary" className="h-8 min-h-8 px-2.5 text-xs" disabled={!canUndo} onClick={onUndo} title="Undo (Ctrl+Z)">
        <Undo2 className="h-3.5 w-3.5" /> Undo
      </Button>
      <Button type="button" variant="secondary" className="h-8 min-h-8 px-2.5 text-xs" disabled={!canRedo} onClick={onRedo} title="Redo (Ctrl+Y)">
        <Redo2 className="h-3.5 w-3.5" /> Redo
      </Button>
      <Button type="button" variant="secondary" className="ms-auto h-8 min-h-8 px-2.5 text-xs" onClick={onReset}>
        <RotateCcw className="h-3.5 w-3.5" /> Reset {tabLabel} tab
      </Button>
    </div>
  );
}

export function PresetsCard({
  presets,
  layoutLabel,
  currentLayout,
  busy,
  onSaveCurrent,
  onApply,
  onCopy,
  onRename,
  onDelete,
  onExport,
  onImport,
}: {
  presets: DesignPreset[];
  layoutLabel: (id: string) => string;
  currentLayout: string;
  busy: boolean;
  onSaveCurrent: (name: string) => void;
  onApply: (p: DesignPreset) => void;
  onCopy: (p: DesignPreset) => void;
  onRename: (p: DesignPreset, name: string) => void;
  onDelete: (p: DesignPreset) => void;
  onExport: () => void;
  onImport: (text: string) => void;
}) {
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const full = presets.length >= PRESET_LIMIT;
  return (
    <Card className="space-y-3" data-design-presets>
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Saved designs</h2>
        <span className="text-xs text-muted">
          {presets.length} of {PRESET_LIMIT}
        </span>
      </div>
      <p className="text-xs text-muted">A saved design keeps every design value of a layout (not the pictures). Apply puts it on the screen and saves it for that layout, like any change you make here.</p>
      <div className="flex gap-2">
        <Input value={name} maxLength={PRESET_NAME_MAX} placeholder={`Name, e.g. ${layoutLabel(currentLayout)} blue`} onChange={(e) => setName(e.target.value)} aria-label="Name of the saved design" />
        <Button
          type="button"
          disabled={busy || full || !name.trim()}
          onClick={() => {
            onSaveCurrent(name);
            setName("");
          }}
        >
          Save current
        </Button>
      </div>
      {renaming ? (
        <div className="flex gap-2" data-design-rename>
          <Input value={renaming.name} maxLength={PRESET_NAME_MAX} autoFocus aria-label="New name of the saved design" onChange={(e) => setRenaming({ ...renaming, name: e.target.value })} />
          <Button
            type="button"
            disabled={busy || !renaming.name.trim()}
            onClick={() => {
              const target = presets.find((x) => x.id === renaming.id);
              if (target) onRename(target, renaming.name);
              setRenaming(null);
            }}
          >
            Save name
          </Button>
          <Button type="button" variant="secondary" onClick={() => setRenaming(null)}>
            Cancel
          </Button>
        </div>
      ) : null}
      {presets.length ? (
        <ul className="divide-y divide-border rounded-md border border-border">
          {presets.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{p.name}</span>
                <span className="block text-xs text-muted">
                  {layoutLabel(p.layout)} · {new Date(p.savedAt).toLocaleDateString("en-GB")}
                </span>
              </span>
              <Button type="button" variant="secondary" className="h-7 min-h-7 px-2 text-xs" disabled={busy} onClick={() => onApply(p)}>
                Apply
              </Button>
              <Button type="button" variant="secondary" className="h-7 min-h-7 px-2 text-xs" disabled={busy || full} onClick={() => onCopy(p)} aria-label={`Copy ${p.name}`}>
                <Copy className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                variant="secondary"
                className="h-7 min-h-7 px-2 text-xs"
                disabled={busy}
                onClick={() => setRenaming({ id: p.id, name: p.name })}
              >
                Rename
              </Button>
              <Button type="button" variant="danger" className="h-7 min-h-7 px-2 text-xs" disabled={busy} onClick={() => onDelete(p)} aria-label={`Delete ${p.name}`}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No saved designs yet.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" className="h-8 min-h-8 px-3 text-xs" disabled={!presets.length} onClick={onExport}>
          <Download className="h-3.5 w-3.5" /> Export all
        </Button>
        <Button type="button" variant="secondary" className="h-8 min-h-8 px-3 text-xs" disabled={busy || full} onClick={() => fileRef.current?.click()}>
          <Upload className="h-3.5 w-3.5" /> Import file
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            void file.text().then(onImport);
          }}
        />
      </div>
    </Card>
  );
}
