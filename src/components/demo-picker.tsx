import { useState } from "react";
import { Button } from "@/components/ui";
import { DEMO_PIN, type DemoCompany } from "@/lib/demo-companies";

/**
 * Fix 363: the demo companies as a compact list of names. Picking a name shows its details (what it holds, the sign-in users) and one
 * Create button. Used by the first-start setup screen and by the Companies screen. On a phone the details open below the list.
 */
export function DemoPicker({ demos, created, busy, onCreate, buttonLabel = "Create this demo company" }: {
  demos: DemoCompany[];
  created: (demo: DemoCompany) => boolean;
  busy: string | boolean;
  onCreate: (demo: DemoCompany) => void;
  buttonLabel?: string;
}) {
  const firstFree = demos.find((d) => !created(d)) || demos[0];
  const [picked, setPicked] = useState<string>(firstFree ? firstFree.id : "");
  const demo = demos.find((d) => d.id === picked) || firstFree;
  if (!demo) return <p className="text-sm text-muted">No demo company is available for this country.</p>;
  const exists = created(demo);
  return (
    <div className="grid gap-4 md:grid-cols-[260px_minmax(0,1fr)]" data-demo-picker>
      <div role="listbox" aria-label="Demo companies" className="overflow-hidden rounded-xl border border-border self-start">
        {demos.map((d) => {
          const on = d.id === demo.id;
          return (
            <button
              key={d.id}
              type="button"
              role="option"
              aria-selected={on}
              data-demo-option={d.id}
              onClick={() => setPicked(d.id)}
              className={`flex w-full items-center gap-3 border-b border-border px-3 py-2.5 text-left last:border-b-0 ${on ? "bg-primary/10 shadow-[inset_3px_0_0_var(--color-primary,#1f4fd8)]" : "hover:bg-sunken"}`}
            >
              <span className="rounded-md bg-sunken px-1.5 py-0.5 text-[11px] font-bold">{d.country}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{d.listName}</span>
                <span className="block truncate text-xs text-muted">{d.listNote}</span>
              </span>
              {created(d) ? <span className="rounded-full bg-success/15 px-2 py-0.5 text-[11px] text-success">Created</span> : null}
            </button>
          );
        })}
      </div>
      <div className="space-y-3 rounded-xl border border-border p-4" data-demo={demo.id} data-demo-details>
        <div>
          <h3 className="font-semibold">{demo.listName}</h3>
          <p className="text-xs text-muted">{demo.name} · {demo.taxName}</p>
        </div>
        <div className="flex flex-wrap gap-1.5">{demo.chips.map((c) => <span key={c} className="rounded-full bg-sunken px-2.5 py-0.5 text-xs">{c}</span>)}</div>
        <div className="grid gap-3 lg:grid-cols-2">
          <ul className="list-disc space-y-0.5 rounded-lg bg-sunken px-3 py-2 pl-7 text-xs text-muted">{demo.has.map((line) => <li key={line}>{line}</li>)}</ul>
          <div className="rounded-lg bg-sunken px-3 py-2 text-xs">
            <div className="mb-1 font-medium">Sign in (username / password)</div>
            {demo.users.map((u) => <div key={u.username}><code>{u.username}</code> / <code>{u.password}</code> <span className="text-muted">· {u.role}</span></div>)}
            <div className="mt-1 text-muted">Hi-Sec PIN {DEMO_PIN}</div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" disabled={Boolean(busy) || exists} onClick={() => onCreate(demo)}>{exists ? "Already created" : typeof busy === "string" && busy ? busy : busy ? "Please wait…" : buttonLabel}</Button>
          <span className="text-xs text-muted">Not counted in the company limit.</span>
        </div>
      </div>
    </div>
  );
}
