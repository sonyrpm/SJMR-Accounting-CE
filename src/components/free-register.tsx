import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { UserRoundCheck } from "lucide-react";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { confirmChoice, useConfirmDialog } from "@/components/confirm-dialog";
import { freeRegisterRequest } from "@/lib/db-manage";
import { isChildWindow } from "@/lib/ui-prefs";
import { isClientOfMainPc } from "@/lib/server-fn-client";
import { useApp } from "@/lib/use-app";
import { countryNameOf, WORLD_COUNTRIES } from "@/lib/world-countries";

/** Community Edition (Fix 11): the optional registration. desktop/free-register.mjs says exactly what is sent and when. */
type Fields = { name: string; email: string; country: string; news: boolean };
type Status = { ok: boolean; offered?: boolean; ask?: boolean; person?: (Fields & { at: string }) | null; error?: string; again?: boolean };
type Mode = "first" | "settings" | "change";

const EMPTY: Fields = { name: "", email: "", country: "", news: false };
const PRIVACY = "https://github.com/sonyrpm/SJMR-Accounting-CE/blob/main/PRIVACY.md#free-registration";
const COUNTRIES = [...WORLD_COUNTRIES].sort((a, b) => a[1].localeCompare(b[1]));
const good = (d: Fields) => d.name.trim().length > 1 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(d.email.trim());
/** A hyphen that never breaks: "e-mail" stays on one line on a phone. */
const MAIL = "e\u2011mail";

async function request(body: Record<string, unknown>): Promise<Status> {
  try {
    const row = (await (await freeRegisterRequest(body)).json()) as Status;
    return typeof row?.ok === "boolean" ? row : { ok: false, error: "The program did not answer. Try again." };
  } catch {
    return { ok: false, error: "The program did not answer. Try again." };
  }
}

let open: { mode: Mode; start: Fields } | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const fn of listeners) fn(); };
const show = (mode: Mode, start: Fields = EMPTY) => { open = { mode, start }; emit(); };

/** Mounted once in the app. Asks an administrator on the main PC one time; Settings opens the same window. */
export function FreeRegisterDialog() {
  const { staff } = useApp();
  const [, setTick] = useState(0);
  const [draft, setDraft] = useState<Fields>(EMPTY);
  const [state, setState] = useState<{ busy?: boolean; done?: boolean; again?: boolean; error?: string }>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const admin = ["ADMIN", "SUPERADMIN"].includes(String(staff?.role || "").toUpperCase());

  useEffect(() => {
    const on = () => { setDraft(open?.start ?? EMPTY); setState({}); setTick((n) => n + 1); };
    listeners.add(on);
    return () => { listeners.delete(on); };
  }, []);
  useEffect(() => {
    if (!admin || isChildWindow()) return;
    let live = true;
    const timer = setTimeout(() => void (async () => {
      if (await isClientOfMainPc()) return;
      const row = await request({ action: "status" });
      if (live && row.ok && row.ask && !open) show("first");
    })(), 1200);
    return () => { live = false; clearTimeout(timer); };
  }, [admin]);

  const mode = open?.mode;
  const close = () => {
    if (state.busy) return;
    if (mode === "first" && !state.done) void request({ action: "skip" });
    open = null;
    emit();
  };
  const send = async () => {
    if (state.busy || !good(draft)) return;
    setState({ busy: true });
    const row = await request({ action: "register", ...draft });
    if (row.ok) { if (mode === "change") { open = null; emit(); } else setState({ done: true }); changed(row); } else setState({ error: row.error || "The registration was not sent. Try again.", again: row.again });
  };
  const done = state.done === true;
  useConfirmDialog(Boolean(open), rootRef, { onConfirm: () => (done ? close() : void send()), onCancel: close, confirmEnabled: done || (good(draft) && !state.busy), cancelAllowed: !state.busy });
  if (!open) return null;
  const set = (part: Partial<Fields>) => setDraft({ ...draft, ...part });
  return (
    <div ref={rootRef} className="fixed inset-0 z-[90] flex items-end justify-center bg-ink/50 sm:items-center sm:p-4">
      <Card role="dialog" aria-modal="true" aria-labelledby="free-reg-title" className="max-h-[92dvh] w-full overflow-y-auto rounded-b-none pb-[max(1rem,env(safe-area-inset-bottom))] sm:max-w-md sm:rounded-b-xl">
        <h2 id="free-reg-title" className="text-lg font-semibold">{done ? "Thank you, you are registered" : mode === "change" ? "Change your registration" : "Register your free copy"}</h2>
        {done ? (
          <p className="mt-1 text-sm text-muted">We write to {draft.email.trim()} only about important security fixes{draft.news ? ", new versions and features" : ""}. To change or delete it: Settings, This installation.</p>
        ) : (
          <>
            {mode === "change" ? <div className="mb-4" /> : <p className="mb-4 mt-1 text-sm text-muted">Optional: SJMR works fully without it. We use your {MAIL} to tell you about important security fixes.</p>}
            <div className="space-y-3">
              <Field label="Your name"><Input value={draft.name} maxLength={80} autoComplete="name" data-dialog-initial="" onChange={(e) => set({ name: e.target.value })} /></Field>
              <Field label="E-mail"><Input type="email" value={draft.email} maxLength={120} autoComplete="email" onChange={(e) => set({ email: e.target.value })} /></Field>
              <Field label="Country (optional)">
                <Select value={draft.country} onChange={(e) => set({ country: e.target.value })}>
                  <option value="">Choose a country</option>
                  {COUNTRIES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                </Select>
              </Field>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5" checked={draft.news} onChange={(e) => set({ news: e.target.checked })} />
                <span>Also send me news about new versions and features</span>
              </label>
              <p className="text-xs text-muted">
                Only these fields and the program version are sent to SJMR. Nothing from your books, and it is not joined to the install statistics. You can
                delete it at any time in Settings. <a className="text-primary underline" href={PRIVACY} target="_blank" rel="noreferrer">Privacy</a>
              </p>
            </div>
            {state.error ? <div className="mt-3"><Alert tone="warn">{state.error}</Alert></div> : null}
          </>
        )}
        <div className="mt-5 flex justify-end gap-2 max-sm:flex-col-reverse max-sm:[&>button]:h-12 max-sm:[&>button]:w-full">
          {done ? <Button type="button" variant="primary" onClick={close}>{mode === "first" ? "Start using SJMR" : "Close"}</Button> : (
            <>
              <Button type="button" variant="secondary" disabled={state.busy} onClick={close}>{mode === "first" ? "Skip" : "Cancel"}</Button>
              <Button type="button" variant="primary" disabled={!good(draft) || state.busy} onClick={() => void send()}>{state.busy ? "Sending…" : state.again ? "Try again" : mode === "change" ? "Save" : "Register"}</Button>
            </>
          )}
        </div>
      </Card>
    </div>
  );
}

const watchers = new Set<(row: Status) => void>();
const changed = (row: Status) => { for (const fn of watchers) fn(row); };
const day = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); };

/** Settings > PC & backup > This installation, for an administrator. */
export function FreeRegisterCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const take = useCallback((row: Status) => { if (row.ok) { setStatus(row); setSaid(null); } }, []);
  useEffect(() => {
    watchers.add(take);
    void request({ action: "status" }).then(take);
    return () => { watchers.delete(take); };
  }, [take]);
  if (!status?.offered) return null;
  const person = status.person;
  const remove = async () => {
    if (!(await confirmChoice("Your name, e-mail and country are deleted at SJMR and on this PC. The program works as before.", { title: "Delete your registration?", confirmLabel: "Delete", cancelLabel: "Keep", danger: true, safeDefault: true }))) return;
    setBusy(true);
    const row = await request({ action: "forget" });
    setBusy(false);
    take(row);
    setSaid(row.ok ? { tone: "success", text: "Your registration was deleted." } : { tone: "danger", text: row.error || "It was not deleted. Try again." });
  };
  const rows: [string, ReactNode][] = person ? [["Name", person.name], ["E-mail", person.email], ["Country", countryNameOf(person.country) || "Not given"], ["News", person.news ? "New versions and features" : "No"]] : [];
  return (
    <Card id="free-register" className="space-y-3">
      <div className="flex items-center gap-2"><UserRoundCheck className="h-5 w-5 text-primary" /><h2 className="font-semibold">Free registration</h2></div>
      {said ? <Alert tone={said.tone}>{said.text}</Alert> : null}
      {person ? (
        <>
          <p className="text-sm text-muted">Registered{day(person.at) ? ` on ${day(person.at)}` : ""}. We write only about important security fixes{person.news ? " and what you chose below" : ""}.</p>
          <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
            {rows.map(([name, value]) => <div key={name} className="contents"><dt className="text-muted">{name}</dt><dd className="break-words">{value}</dd></div>)}
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => show("change", { name: person.name, email: person.email, country: person.country, news: person.news })}>Change</Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void remove()}>{busy ? "Deleting…" : "Delete my registration"}</Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-muted">Optional. SJMR works fully without it. With your {MAIL} we can tell you about important security fixes.</p>
          <Button type="button" variant="primary" onClick={() => show("settings")}>Register for free</Button>
        </>
      )}
    </Card>
  );
}
