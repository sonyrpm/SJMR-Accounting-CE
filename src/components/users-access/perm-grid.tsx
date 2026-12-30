import { ResizableListTable } from "@/components/list-column-resize";
import type { ActionKey, ModuleKey, PermissionsMap } from "@/lib/permissions";

const ACTIONS: ActionKey[] = ["view", "add", "edit", "delete"];

/** The screen-by-screen grid (View / Add / Edit / Delete ticks). Moved from the old Users screen unchanged; it now sits under "Fine-tune each screen". */
export function PermGrid({
  value,
  onChange,
  modules,
}: {
  value: PermissionsMap;
  onChange: (next: PermissionsMap) => void;
  modules: { key: ModuleKey; label: string }[];
}) {
  const setCell = (mod: ModuleKey, act: ActionKey, on: boolean) => {
    const row = { view: false, add: false, edit: false, delete: false, ...(value[mod] || {}) };
    row[act] = on;
    if (act !== "view" && on) row.view = true;
    onChange({ ...value, [mod]: row });
  };
  const setRowAll = (mod: ModuleKey, on: boolean) => {
    onChange({
      ...value,
      [mod]: on ? { view: true, add: true, edit: true, delete: true } : { view: false, add: false, edit: false, delete: false },
    });
  };
  const setCol = (act: ActionKey, on: boolean) => {
    const next = { ...value };
    for (const m of modules) {
      const row = { view: false, add: false, edit: false, delete: false, ...(next[m.key] || {}) };
      row[act] = on;
      if (on && act !== "view") row.view = true;
      next[m.key] = row;
    }
    onChange(next);
  };
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <ResizableListTable listId="user-activity" className="w-full text-sm">
        <thead className="bg-sunken text-left text-xs uppercase text-muted">
          <tr>
            <th className="px-3 py-2">Screen</th>
            {ACTIONS.map((a) => (
              <th key={a} className="px-2 py-2 text-center capitalize">
                <button type="button" className="underline-offset-2 hover:underline" onClick={() => setCol(a, true)}>
                  All {a}
                </button>
                <span className="mx-1 text-subtle">/</span>
                <button type="button" className="underline-offset-2 hover:underline" onClick={() => setCol(a, false)}>
                  None
                </button>
              </th>
            ))}
            <th className="px-2 py-2 text-center">All</th>
          </tr>
        </thead>
        <tbody>
          {modules.map((m) => {
            const row = value[m.key] || { view: false, add: false, edit: false, delete: false };
            const allOn = ACTIONS.every((a) => row[a]);
            return (
              <tr key={m.key} className="border-t border-border">
                <td className="px-3 py-2">{m.label}</td>
                {ACTIONS.map((a) => (
                  <td key={a} className="px-2 py-2 text-center">
                    <input type="checkbox" aria-label={`${m.label}: ${a}`} checked={Boolean(row[a])} onChange={(e) => setCell(m.key, a, e.target.checked)} />
                  </td>
                ))}
                <td className="px-2 py-2 text-center">
                  <input type="checkbox" aria-label={`${m.label}: everything`} checked={allOn} onChange={(e) => setRowAll(m.key, e.target.checked)} title="Tick the whole screen" />
                </td>
              </tr>
            );
          })}
        </tbody>
      </ResizableListTable>
    </div>
  );
}
