import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listDashboardReminders, saveDashboardReminder, finishDashboardReminder, removeDashboardReminder, saveDashboardReminderPrefs, clearCompletedDashboardReminders } from "@/lib/server/dashboard-tasks";
import { DEFAULT_REMINDER_PREFS, groupReminders, compactReminderTime, reminderCountdown, wallTime, type ReminderRow, type ReminderPrefs, type RepeatReminder } from "@/lib/dashboard-reminders";
import { enableReminderSound, playReminderSound } from "@/lib/dashboard-alert-sound";
import { nid } from "@/lib/ids";
import { Alert, Button, Card, Field, FormDialog, Input, Textarea } from "@/components/ui";

type ReminderDraft = { id: string; version?: number; title: string; note: string; anchorWall: string; timeZone: string; repeat: RepeatReminder };
function fresh(): ReminderDraft {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return { id: nid(), title: "", note: "", anchorWall: wallTime(Date.now() + 3600000, timeZone), timeZone, repeat: "none" };
}

export function ReminderPreferences({ prefs, onSave, busy }: { prefs: ReminderPrefs; onSave: (prefs: ReminderPrefs) => void; busy: boolean }) {
  const [draft, setDraft] = useState(prefs);
  const [sound, setSound] = useState("");
  return <div className="space-y-3">
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={draft.popup} onChange={e => setDraft({ ...draft, popup: e.target.checked })} />Popup alerts</label>
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={draft.sound} onChange={e => setDraft({ ...draft, sound: e.target.checked })} />Sound alerts</label>
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={draft.showFinished} onChange={e => setDraft({ ...draft, showFinished: e.target.checked })} />Show completed reminders group</label>
    <Field label="Upcoming window (days, 1–365)"><Input type="number" min={1} max={365} value={draft.upcomingDays} onChange={e => setDraft({ ...draft, upcomingDays: Number(e.target.value) })} /></Field>
    <p className="text-xs text-muted">Due &amp; Upcoming includes overdue reminders and the next {draft.upcomingDays || 7} days. Later one-time and recurring reminders stay in separate groups. This setting does not change alerts.</p>
    <Field label="Visible rows (3–12)"><Input type="number" min={3} max={12} value={draft.rows} onChange={e => setDraft({ ...draft, rows: Number(e.target.value) })} /></Field>
    <p className="text-xs text-muted">Alerts work while SJMR is open and signed in. Overdue reminders appear when you reopen it. Allow sound with the button below; a browser can block sound before your first click. Due dates use each reminder’s saved time zone.</p>
    {sound && <p className="text-xs" role="status">{sound}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" disabled={busy} onClick={() => onSave(draft)}>Save reminder settings</Button>
      <Button type="button" variant="secondary" onClick={() => { void enableReminderSound().then(ok => { setSound(ok ? "Sound enabled." : "Sound is blocked or unavailable in this browser."); if (ok) void playReminderSound(); }); }}>Enable / test sound</Button>
    </div>
  </div>;
}

export function DashboardReminderSettings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["dashboard-reminders"], queryFn: () => listDashboardReminders() });
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  if (q.isError) return <Alert tone="danger">{q.error instanceof Error ? q.error.message : "Could not load reminder settings."}</Alert>;
  if (!q.data) return <p className="text-sm text-muted">Loading reminder settings…</p>;
  return <Card className="space-y-3"><h2 className="font-semibold">Reminder alerts</h2>{error && <Alert tone="danger">{error}</Alert>}{message && <p role="status" className="text-sm text-primary">{message}</p>}
    <ReminderPreferences prefs={q.data.prefs} busy={busy} onSave={prefs => { setBusy(true); setError(""); setMessage(""); void saveDashboardReminderPrefs({ data: prefs }).then(() => { setMessage("Reminder settings saved."); return qc.invalidateQueries({ queryKey: ["dashboard-reminders"] }); }).catch(e => setError(e instanceof Error ? e.message : "Settings were not saved.")).finally(() => setBusy(false)); }} />
  </Card>;
}

export function DashboardReminders({ title = "Reminders" }: { title?: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["dashboard-reminders"], queryFn: () => listDashboardReminders(), refetchInterval: 30000 });
  const [now, setNow] = useState(Date.now()), [draft, setDraft] = useState<ReminderDraft | null>(null);
  const [clearOpen, setClearOpen] = useState(false), [hiSecPin, setHiSecPin] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false), [removeAsk, setRemoveAsk] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 15000); return () => window.clearInterval(timer); }, []);
  const prefs = q.data?.prefs || DEFAULT_REMINDER_PREFS;
  const offset = q.data ? Date.parse(q.data.now) - q.dataUpdatedAt : 0;
  const groups = groupReminders(q.data?.reminders || [], prefs.upcomingDays, now + offset);
  const refresh = async () => { await qc.invalidateQueries({ queryKey: ["dashboard-reminders"] }); };
  const run = async (work: () => Promise<unknown>, success?: string) => {
    setBusy(true); setError(""); setMessage("");
    try { await work(); await refresh(); if (success) setMessage(success); return true; }
    catch (e) { setError(e instanceof Error ? e.message : "The reminder could not be saved."); return false; }
    finally { setBusy(false); }
  };
  const finish = (r: ReminderRow) => { void run(async () => { const result = await finishDashboardReminder({ data: { id: r.id, dueAt: r.dueAt, version: r.version } }); setMessage(result.next ? `Finished. Next: ${wallTime(result.next, r.timeZone).replace("T", " ")}` : "Reminder finished."); }); };
  function renderRows(rows: ReminderRow[]) {
    return <div className="overflow-auto overscroll-contain" style={{ maxHeight: `${prefs.rows * 2.5}rem` }}>{rows.map(r => <div key={r.id} className="flex h-10 min-w-[25rem] items-center gap-2 border-t border-border py-2 text-xs">
      <input type="checkbox" className="shrink-0" aria-label={`Finish ${r.title}`} checked={false} disabled={busy} onChange={() => finish(r)} />
      <button type="button" className="min-w-0 flex-1 truncate text-left font-medium hover:text-primary" title={`${r.title}${r.note ? " · " + r.note : ""}`} onClick={() => { setDraft({ ...r }); setError(""); setRemoveAsk(false); }}>{r.title}</button>
      <span className="shrink-0 whitespace-nowrap text-muted" title={`${wallTime(r.dueAt, r.timeZone).replace("T", " ")} · ${r.timeZone}`}>{compactReminderTime(r.dueAt, r.timeZone)}</span>
      <span className="w-12 shrink-0 text-center text-muted">{r.repeat === "none" ? "Once" : r.repeat[0].toUpperCase() + r.repeat.slice(1)}</span>
      <span className={`shrink-0 whitespace-nowrap font-semibold tabular-nums ${Date.parse(r.dueAt) <= now + offset ? "text-danger" : "text-primary"}`}>{reminderCountdown(r.dueAt, now + offset)}</span>
    </div>)}</div>;
  }
  return <Card className="h-full min-w-0 space-y-3">
    <div className="flex items-center justify-between gap-2"><h2 className="text-sm font-semibold">{title}</h2><div className="flex gap-2">
      <button type="button" className="text-xs font-semibold text-primary" onClick={() => { setDraft(fresh()); setError(""); setRemoveAsk(false); }}>+ Add reminder</button>
      <button type="button" aria-label="Reminder settings" className="text-xs text-muted" onClick={() => { setSettingsOpen(true); setError(""); }}>Settings</button>
    </div></div>
    {(error || q.isError) && <Alert tone="danger">{error || (q.error instanceof Error ? q.error.message : "Could not load reminders.")}<button type="button" className="ml-2 underline" onClick={() => { void q.refetch(); }}>Retry</button></Alert>}
    {message && <p role="status" className="text-xs text-primary">{message}</p>}
    {!q.data && !q.isError && <p className="text-sm text-muted">Loading reminders…</p>}
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs"><h3 className="font-semibold">Due &amp; Upcoming <span className="text-muted">({groups.upcoming.length})</span></h3><span className="text-muted">Next {prefs.upcomingDays} days</span></div>
      {q.data && !groups.upcoming.length && <p className="py-3 text-center text-xs text-muted">Nothing due in the next {prefs.upcomingDays} days.</p>}
      {renderRows(groups.upcoming)}
      <details className="border-t border-border pt-2"><summary className="cursor-pointer text-xs font-medium">Later · One-time ({groups.later.length})</summary>{groups.later.length ? renderRows(groups.later) : <p className="py-2 text-xs text-muted">No later one-time reminders.</p>}</details>
      <details className="border-t border-border pt-2"><summary className="cursor-pointer text-xs font-medium">Recurring · Later ({groups.recurring.length})</summary>{groups.recurring.length ? renderRows(groups.recurring) : <p className="py-2 text-xs text-muted">Upcoming repeats appear in Due &amp; Upcoming.</p>}</details>
      {prefs.showFinished && <details className="border-t border-border pt-2"><summary className="cursor-pointer text-xs font-medium">Completed ({q.data?.historyCount || 0})</summary>
        <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted"><span>Latest 30 completions</span><button type="button" className="shrink-0 font-medium text-danger" disabled={busy || !q.data?.historyCount} onClick={() => { setClearOpen(true); setHiSecPin(""); setError(""); }}>Clear completed</button></div>
        <div className="overflow-auto overscroll-contain" style={{ maxHeight: `${prefs.rows * 2.5}rem` }}>{q.data?.history.map(r => <div key={r.id} className="flex h-10 min-w-[24rem] items-center gap-2 border-t border-border py-2 text-xs text-muted"><input type="checkbox" checked readOnly aria-label={`Completed: ${r.title}`} /><span className="min-w-0 flex-1 truncate" title={r.title}>{r.title}</span><span className="shrink-0 whitespace-nowrap" title={new Date(r.completedAt).toLocaleString()}>Finished {compactReminderTime(r.completedAt, Intl.DateTimeFormat().resolvedOptions().timeZone)}</span></div>)}</div>
        {!q.data?.historyCount && <p className="py-2 text-xs text-muted">No completed reminders.</p>}
      </details>}
    </div>
    {clearOpen && <FormDialog title="Clear completed reminders" busy={busy} onClose={() => { setClearOpen(false); setHiSecPin(""); setError(""); }} footer={<><Button type="submit" variant="danger" form="clear-completed-reminders" disabled={busy}>Clear completed</Button><Button type="button" variant="secondary" disabled={busy} onClick={() => { setClearOpen(false); setHiSecPin(""); setError(""); }}>Cancel</Button></>}>
      <form id="clear-completed-reminders" className="space-y-3" onSubmit={e => { e.preventDefault(); const pin = hiSecPin; setHiSecPin(""); void run(() => clearCompletedDashboardReminders({ data: { hiSecPin: pin } }), "Completed reminder history cleared.").then(ok => { if (ok) setClearOpen(false); }); }}>
        <p className="text-sm text-muted">Permanently clear all {q.data?.historyCount || 0} of your completion records in this company, including older records. Active reminders and future repeats are kept. This cannot be undone.</p>
        {error && <Alert tone="danger">{error}</Alert>}<Field label="Hi-Sec password"><Input type="password" autoComplete="off" value={hiSecPin} onChange={e => setHiSecPin(e.target.value)} /></Field>
      </form>
    </FormDialog>}
    {(draft || settingsOpen) && <div className="no-print fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-4"><div role="dialog" aria-modal="true" aria-label={settingsOpen ? "Reminder settings" : "Reminder"} className="max-h-[90dvh] w-full max-w-md space-y-3 overflow-y-auto rounded-xl border border-border bg-surface p-5 shadow-xl">
      <div className="flex justify-between gap-3"><h2 className="font-semibold">{settingsOpen ? "Reminder settings" : draft?.version ? "Edit reminder" : "Add reminder"}</h2><button type="button" disabled={busy} className="text-sm text-muted" onClick={() => { setDraft(null); setSettingsOpen(false); }}>Close</button></div>
      {error && <Alert tone="danger">{error}</Alert>}
      {settingsOpen ? <ReminderPreferences prefs={prefs} busy={busy} onSave={value => { void run(() => saveDashboardReminderPrefs({ data: value }), "Reminder settings saved.").then(ok => { if (ok) setSettingsOpen(false); }); }} /> : draft && <form className="space-y-3" onSubmit={e => { e.preventDefault(); void run(() => saveDashboardReminder({ data: draft }), "Reminder saved.").then(ok => { if (ok) setDraft(null); }); }}>
        <Field label="Reminder"><Input autoFocus maxLength={160} required value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} /></Field>
        <Field label="Date and time"><Input type="datetime-local" required value={draft.anchorWall} onChange={e => setDraft({ ...draft, anchorWall: e.target.value })} /></Field>
        <Field label="Time zone"><Input required value={draft.timeZone} onChange={e => setDraft({ ...draft, timeZone: e.target.value })} /></Field>
        <Field label="Repeat"><select className="h-11 w-full rounded border border-border bg-surface px-3 text-sm" value={draft.repeat} onChange={e => setDraft({ ...draft, repeat: e.target.value as RepeatReminder })}><option value="none">Does not repeat</option><option value="daily">Daily</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option></select></Field>
        <Field label="Notes"><Textarea maxLength={1000} value={draft.note} onChange={e => setDraft({ ...draft, note: e.target.value })} /></Field>
        <p className="text-xs text-muted">Monthly and yearly reminders keep their original day where possible. Finishing an overdue repeating reminder schedules its next future occurrence.</p>
        <div className="flex gap-2"><Button type="submit" disabled={busy}>Save reminder</Button>{draft.version && <Button type="button" variant="secondary" disabled={busy} onClick={() => setRemoveAsk(true)}>Remove</Button>}</div>
        {removeAsk && <div className="rounded border border-border p-3 text-sm"><p>Remove this reminder and stop future alerts?</p><Button className="mt-2" type="button" disabled={busy} onClick={() => { void run(() => removeDashboardReminder({ data: { id: draft.id, version: draft.version! } }), "Reminder removed.").then(ok => { if (ok) setDraft(null); }); }}>Yes, remove</Button></div>}
      </form>}
    </div></div>}
  </Card>;
}
