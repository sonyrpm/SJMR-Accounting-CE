import { Columns3 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Field, Input } from "@/components/ui";
import { useApp } from "@/lib/use-app";
import {
  clampPt,
  defaultPrefs,
  flexMinPt,
  isActionColumn,
  mergePrefs,
  ptToPx,
  PT_TO_PX,
  type ColLayout,
  type ColPref,
} from "@/lib/list-columns";

export function useListColumns(screen: string, columns: ColLayout[], enabled = true) {
  const { settings, staff } = useApp();
  const storageKey = `sjmr-cols:v1:${settings?.company_name || "company"}:${staff?.user_id || "local"}:${screen}`;
  const signature = columns.map((col) => `${col.key}:${col.pt || 0}:${col.hidden ? 1 : 0}:${col.lock ? 1 : 0}`).join("|");
  const [prefs, setPrefs] = useState<ColPref[]>(() => defaultPrefs(columns));
  const [manual, setManual] = useState(false);
  const manualKey = `${storageKey}:manual`;
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setManual(false);
      setPrefs(defaultPrefs(columns));
      return;
    }
    try {
      const raw = localStorage.getItem(storageKey);
      const dragged = localStorage.getItem(manualKey) === "1";
      setPrefs(mergePrefs(columns, raw ? JSON.parse(raw) : null, dragged));
      setManual(dragged);
    } catch {
      setManual(false);
      setPrefs(defaultPrefs(columns));
    }
    // signature covers the column contract; the array itself is rebuilt by the screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, storageKey, manualKey, signature]);

  const visible = useMemo(() => new Set(prefs.filter((pref) => pref.visible).map((pref) => pref.key)), [prefs]);

  // Fix 859: the room the row's buttons need (three dots, and the office printer button when it is on). A width set by the user wins when it is larger.
  const [actionPx, setActionPx] = useState(0);
  const actionRef = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    const read = () => setActionPx((cur) => Math.max(cur, node.offsetWidth + 20));
    read();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(read);
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  const colPx = (col: ColLayout, pref?: ColPref) => {
    const px = ptToPx(pref?.pt ?? col.pt ?? (col.flex ? 220 : 100));
    if (isActionColumn(col.key)) return Math.max(px, manual ? 0 : actionPx);
    return col.flex && !manual ? ptToPx(flexMinPt(col, pref?.pt)) : px;
  };

  function save(next: ColPref[], fixed = manual) {
    const safe = next.map((pref) => {
      const col = columns.find((item) => item.key === pref.key);
      if (!col) return pref;
      return { ...pref, visible: col.lock ? true : pref.visible, pt: clampPt(col, pref.pt) };
    });
    const shown = safe.filter((pref) => pref.visible);
    if (!shown.length) return;
    setPrefs(safe);
    setManual(fixed);
    if (!enabled) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(safe));
      if (fixed) localStorage.setItem(manualKey, "1");
      else localStorage.removeItem(manualKey);
    } catch {
      /* private mode */
    }
  }

  function patch(key: string, change: Partial<ColPref>) {
    save(prefs.map((pref) => (pref.key === key ? { ...pref, ...change } : pref)));
  }

  function resize(key: string, width: number, shownKeys: string[], original: number[]) {
    const measured = new Map(shownKeys.map((shownKey, i) => [shownKey, original[i]]));
    save(prefs.map((pref) => {
      const px = pref.key === key ? width : manual ? undefined : measured.get(pref.key);
      return px ? { ...pref, pt: px / PT_TO_PX } : pref;
    }), true);
  }

  return {
    prefs,
    manual,
    actionRef,
    resize,
    open,
    setOpen,
    isVisible: (key: string, lock?: boolean) => (lock ? true : visible.has(key)),
    patch,
    reset: () => save(defaultPrefs(columns), false),
    widthPx: (key: string) => {
      const col = columns.find((item) => item.key === key);
      const pref = prefs.find((item) => item.key === key);
      if (!col) return undefined;
      return colPx(col, pref);
    },
    minTablePx: columns.reduce((sum, col) => {
      if (!visible.has(col.key) && !col.lock) return sum;
      const pref = prefs.find((item) => item.key === col.key);
      return sum + colPx(col, pref);
    }, 0),
  };
}

export function ColumnPicker({
  columns,
  layout,
}: {
  columns: ColLayout[];
  layout: ReturnType<typeof useListColumns>;
}) {
  const popRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!layout.open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popRef.current?.contains(target) || btnRef.current?.contains(target)) return;
      layout.setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      layout.setOpen(false);
      btnRef.current?.querySelector("button")?.focus();
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [layout.open, layout]);
  return (
    <div className="relative">
      <span ref={btnRef} className="inline-flex">
        <Button type="button" variant="secondary" className="sjmr-columns-button" aria-expanded={layout.open} aria-haspopup="dialog" onClick={() => layout.setOpen((open) => !open)}><Columns3 className="h-4 w-4" aria-hidden="true" />Columns</Button>
      </span>
      {layout.open ? (
        <div ref={popRef} data-col-popover="" role="dialog" aria-label="Column settings" className="absolute right-0 z-20 mt-2 max-h-[70vh] w-[22rem] max-w-[90vw] space-y-3 overflow-y-auto rounded-xl border border-border bg-surface p-3 shadow-lg">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Columns</h2>
            <button type="button" className="text-xs text-primary" onClick={layout.reset}>Reset to default</button>
          </div>
          <p className="text-xs text-muted">Drag a header divider to resize a column, or enter its width in screen points.</p>
          {columns.map((col) => {
            const pref = layout.prefs.find((item) => item.key === col.key);
            const action = isActionColumn(col.key);
            return (
              <div key={col.key} className="grid grid-cols-[1fr_6.5rem] items-end gap-2">
                {action ? (
                  <span className="pb-2 text-sm">{col.label || "Actions"}</span>
                ) : (
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={Boolean(pref?.visible)}
                      disabled={Boolean(col.lock)}
                      onChange={(event) => layout.patch(col.key, { visible: event.target.checked })}
                    />
                    {col.label}
                  </label>
                )}
                <Field label="Width (pt)">
                  <Input
                    type="number"
                    value={pref?.pt ?? col.pt ?? 100}
                    onChange={(event) => layout.patch(col.key, { pt: Number(event.target.value) })}
                  />
                </Field>
              </div>
            );
          })}
          <p className="text-xs text-muted">{layout.manual ? "Dragged widths are saved for this list." : "The name column uses leftover space down to its minimum, then the list scrolls."}</p>
        </div>
      ) : null}
    </div>
  );
}
