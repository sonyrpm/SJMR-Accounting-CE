// Collapsible groups for the Write & Print screen. Open / closed is remembered on this PC.
import { useEffect, useState, type ReactNode } from "react";

const KEY = "sjmr.cw-groups";
// What was chosen in this session also works when the browser refuses to keep it (private window, blocked site data).
const memory: Record<string, boolean> = {};
function readOpen(): Record<string, boolean> {
  let stored: Record<string, boolean> = {};
  try {
    const value = JSON.parse(window.localStorage.getItem(KEY) || "{}");
    if (value && typeof value === "object") stored = value;
  } catch {
    // Nothing saved, or storage is blocked.
  }
  return { ...stored, ...memory };
}
function saveOpen(id: string, open: boolean) {
  memory[id] = open;
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ ...readOpen(), [id]: open }));
  } catch {
    // The choice is only a convenience.
  }
}

/** A titled block that opens and closes. The content stays mounted, so values typed inside are never lost. */
export function Group({
  id,
  title,
  summary,
  defaultOpen = true,
  locked = false,
  children,
}: {
  id: string;
  title: string;
  summary?: string;
  defaultOpen?: boolean;
  /** True: everything inside is read only (a disabled fieldset) and the title says Locked. */
  locked?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => {
    const saved = typeof window === "undefined" ? {} : readOpen();
    return Object.hasOwn(saved, id) ? saved[id] === true : defaultOpen;
  });
  const toggle = () =>
    setOpen((old) => {
      saveOpen(id, !old);
      return !old;
    });
  return (
    <section className="rounded-xl border border-border bg-surface min-w-0" data-group={id}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`group-${id}`}
        onClick={toggle}
        className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left hover:bg-sunken"
      >
        <span
          aria-hidden
          className={`inline-block text-xs text-muted transition-transform ${open ? "rotate-90" : ""}`}
        >
          ▶
        </span>
        <span className="text-sm font-semibold">{title}</span>
        {(summary || locked) && (
          <span className="ml-auto truncate text-xs font-normal text-muted">
            {locked ? `Locked${summary ? ` · ${summary}` : ""}` : summary}
          </span>
        )}
      </button>
      <div id={`group-${id}`} hidden={!open} className="space-y-3 border-t border-border px-3 py-3">
        {locked ? (
          <fieldset disabled className="m-0 min-w-0 space-y-3 border-0 p-0">
            {children}
          </fieldset>
        ) : (
          children
        )}
      </div>
    </section>
  );
}

/** Opens or closes every group at once. */
export function GroupsBar({ ids, onChange }: { ids: string[]; onChange: () => void }) {
  const set = (open: boolean) => {
    for (const id of ids) saveOpen(id, open);
    onChange();
  };
  return (
    <div className="flex gap-2 text-xs">
      <button type="button" className="text-primary underline" onClick={() => set(true)}>
        Open all
      </button>
      <button type="button" className="text-primary underline" onClick={() => set(false)}>
        Close all
      </button>
    </div>
  );
}

/** True when the window is wide enough for the settings and the preview to sit side by side. */
export function useWide(query = "(min-width: 1024px)") {
  const [wide, setWide] = useState(() =>
    typeof window === "undefined" ? true : window.matchMedia(query).matches,
  );
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setWide(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return wide;
}

/** The two screens of Write & Print. */
export function TabBar<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <div role="tablist" className="inline-flex rounded-lg border border-border bg-sunken p-0.5">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={`rounded-md px-4 py-1.5 text-sm font-medium ${value === t.id ? "bg-surface text-primary shadow-sm" : "text-muted hover:text-fg"}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
