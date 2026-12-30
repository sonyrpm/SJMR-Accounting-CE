import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Fix 259/260: settings layout in ONE column. A section is a heading and a list of rows; a row is the name and one short hint
 * on the left and its control on the right. When the page is narrow the control wraps under the text, so nothing overlaps.
 */
export function SettingsSection({ title, note, children, className }: { title: string; note?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("px-5 py-4", className)}>
      <div className="mb-1 flex flex-wrap items-baseline gap-x-3">
        <h3 className="text-sm font-semibold text-fg">{title}</h3>
        {note ? <span className="text-xs text-muted">{note}</span> : null}
      </div>
      <div className="divide-y divide-border/60">{children}</div>
    </section>
  );
}

export function SettingRow({ title, hint, mark, children, wide }: { title: string; hint?: ReactNode; mark?: ReactNode; children?: ReactNode; wide?: boolean }) {
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3", wide && "flex-col items-stretch")}>
      <div className={cn("min-w-0", !wide && "flex-1 basis-60")}>
        <div className="text-sm font-medium">{title}</div>
        {hint ? <div className="text-xs leading-snug text-muted">{hint}</div> : null}
      </div>
      {mark}
      {children ? <div className={cn("max-w-full shrink-0", wide && "w-full")}>{children}</div> : null}
    </div>
  );
}

export function SwitchControl({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={cn("relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50", on ? "bg-primary" : "bg-border")}
      onClick={() => onChange(!on)}
    >
      <span className={cn("absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all", on ? "left-[22px]" : "left-0.5")} />
    </button>
  );
}

/** Two or three exclusive choices drawn as one bar. */
export function Segmented<T extends string>({ value, options, onChange, name }: { value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void; name: string }) {
  return (
    <div role="radiogroup" aria-label={name} className="inline-flex overflow-hidden rounded-md border border-border text-sm">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={cn("px-3 py-1.5", value === o.value ? "bg-primary text-white" : "bg-surface text-fg hover:bg-sunken")}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
