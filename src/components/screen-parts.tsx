import { useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Alert } from "@/components/ui";

/** Fix 936: small parts shared by the screens Price Lists, Repeating Invoices, Payment Reminders and Leave & Gratuity. */
export const why = (e: unknown, fallback = "This could not be saved.") => (e instanceof Error ? e.message : fallback);

/** One save at a time; afterwards the screen reads again and the answer or the reason is shown. */
export function useAct(key: string) {
  const client = useQueryClient(), running = useRef(false);
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState(""), [err, setErr] = useState("");
  async function act<T>(run: () => Promise<T>, text: string | ((r: T) => string) = ""): Promise<T | undefined> {
    if (running.current) return undefined;
    running.current = true; setBusy(true); setErr(""); setMsg("");
    try { const r = await run(); setMsg(typeof text === "function" ? text(r) : text); return r; } catch (e) { setErr(why(e)); return undefined; }
    finally { await client.invalidateQueries({ queryKey: [key] }); running.current = false; setBusy(false); }
  }
  const notes = <>{err ? <Alert tone="danger">{err}</Alert> : null}{msg ? <Alert tone="success">{msg}</Alert> : null}</>;
  /** For a dialog: only the reason of a refused save, not the message of the last one. */
  const errNote = err ? <Alert tone="danger">{err}</Alert> : null;
  return { act, busy, notes, errNote, setErr, setMsg };
}

export function ScreenHead({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0"><h1 className="font-display text-2xl font-semibold">{title}</h1>{note ? <p className="text-sm text-muted">{note}</p> : null}</div>
      {children ? <div className="flex flex-wrap gap-2">{children}</div> : null}
    </div>
  );
}

export function Chips<T extends string>({ value, options, onChange }: { value: T; options: Array<{ id: T; label: string }>; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => <button key={o.id} type="button" aria-pressed={value === o.id} className={`min-h-9 rounded-full border px-3 text-sm ${value === o.id ? "border-fg bg-fg text-surface" : "border-border bg-surface"}`} onClick={() => onChange(o.id)}>{o.label}</button>)}
    </div>
  );
}

const TONE = { ok: "bg-primary/10 text-primary", warn: "bg-warn-bg text-warn", bad: "bg-danger-bg text-danger", quiet: "bg-sunken text-muted" };
export const Tag = ({ tone, children }: { tone: keyof typeof TONE; children: ReactNode }) => <span className={`inline-block whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold ${TONE[tone]}`}>{children}</span>;
/** A small button of a row: compact on the PC, a full finger high on the phone. */
export const ROW_BUTTON = "h-11 px-2.5 text-sm sm:h-8 sm:min-h-8";
export const Figure = ({ label, value, tone }: { label: string; value: ReactNode; tone?: "bad" | "ok" }) => <div className="min-w-24 leading-tight"><div className="text-xs text-muted">{label}</div><div className={`font-semibold tabular-nums ${tone === "bad" ? "text-danger" : tone === "ok" ? "text-primary" : ""}`}>{value}</div></div>;
