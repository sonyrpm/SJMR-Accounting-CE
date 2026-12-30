import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { finishDashboardReminder, pollDashboardAlerts, type DashboardAlert } from "@/lib/server/dashboard-tasks";
import { enableReminderSound, playReminderSound } from "@/lib/dashboard-alert-sound";
import { Button } from "@/components/ui";
import { androidWorkspaceActive, watchAndroidResume } from "@/lib/query";

export function DashboardAlerts({ enabled }: { enabled: boolean }) {
  const qc = useQueryClient();
  const [alerts, setAlerts] = useState<DashboardAlert[]>([]);
  const [error, setError] = useState("");
  const [soundBlocked, setSoundBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!enabled) { setAlerts([]); return; }
    let live = true, inFlight = false, failures = 0;
    const activate = () => { void enableReminderSound(); };
    window.addEventListener("pointerdown", activate);
    window.addEventListener("keydown", activate);
    const poll = async () => {
      if (inFlight || !live || !androidWorkspaceActive()) return;
      inFlight = true;
      try {
        const result = await pollDashboardAlerts();
        if (!live) return;
        failures = 0;
        setError("");
        if (result.alerts.length) {
          if (result.prefs.popup) setAlerts(old => [...old, ...result.alerts.filter(r => !old.some(x => x.key === r.key))]);
          if (result.prefs.sound) setSoundBlocked(!(await playReminderSound()));
        }
      } catch (e) {
        // One missed poll (main PC busy or restarting) is not worth a banner; show it only after two in a row.
        failures += 1;
        if (live && androidWorkspaceActive() && failures >= 2) setError(e instanceof Error ? e.message : "Reminder alerts could not be checked.");
      }
      finally { inFlight = false; }
    };
    const stopResume = watchAndroidResume(() => poll());
    void poll();
    const timer = window.setInterval(() => { void poll(); }, 20000);
    return () => { live = false; stopResume(); window.clearInterval(timer); window.removeEventListener("pointerdown", activate); window.removeEventListener("keydown", activate); };
  }, [enabled]);
  if (!enabled) return null;
  const first = alerts[0];
  return <>
    {error && <div className="no-print fixed bottom-2 right-2 z-50 max-w-xs rounded border border-border bg-surface p-2 text-xs text-danger" role="status">Reminders: {error}</div>}
    {soundBlocked && !first && <button type="button" className="no-print fixed bottom-2 right-2 z-50 rounded border border-border bg-surface p-2 text-xs" onClick={() => { void enableReminderSound().then(ok => { setSoundBlocked(!ok); if (ok) void playReminderSound(); }); }}>Enable reminder sound</button>}
    {first && <div className="no-print fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4">
      <div role="dialog" aria-modal="true" aria-label="Reminder due" className="w-full max-w-md rounded-xl border border-border bg-surface p-5 shadow-xl">
        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-danger">{first.vatPeriod ? "VAT filing reminder" : "Reminder due"} · {alerts.length}</p>
        <h2 className="break-words text-xl font-semibold">{first.title}</h2>
        <p className="mt-2 whitespace-pre-wrap break-words text-sm text-muted">{first.detail}</p>
        {soundBlocked && <Button type="button" variant="secondary" className="mt-3" onClick={() => { void enableReminderSound().then(ok => { setSoundBlocked(!ok); if (ok) void playReminderSound(); }); }}>Enable sound</Button>}
        <p className="mt-3 text-xs text-muted">{first.vatPeriod ? "File in EmaraTax, then mark the period submitted on the dashboard." : "Dismiss keeps this reminder unfinished. Recurring reminders advance when finished."}</p>
        <div className="mt-4 flex flex-wrap gap-2">
          {first.reminder && <Button type="button" disabled={busy} onClick={() => {
            const r = first.reminder!; setBusy(true);
            void finishDashboardReminder({ data: { id: r.id, dueAt: r.dueAt, version: r.version } }).then(() => {
              setAlerts(old => old.slice(1)); void qc.invalidateQueries({ queryKey: ["dashboard-reminders"] });
            }).catch(e => setError(e instanceof Error ? e.message : "Could not finish reminder.")).finally(() => setBusy(false));
          }}>Finished</Button>}
          {first.vatPeriod && <a href="/"><Button type="button" variant="secondary" onClick={() => setAlerts(old => old.slice(1))}>Open dashboard</Button></a>}
          <Button type="button" variant="secondary" disabled={busy} onClick={() => setAlerts(old => old.slice(1))}>Dismiss</Button>
        </div>
      </div>
    </div>}
  </>;
}
