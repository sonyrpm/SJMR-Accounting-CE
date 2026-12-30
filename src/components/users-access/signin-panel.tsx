import { useEffect, useState } from "react";
import { Alert, Badge, Button, Card } from "@/components/ui";
import { ResizableListTable } from "@/components/list-column-resize";
import { useApp } from "@/lib/use-app";
import { formatPcTime, usePcTimeZone } from "@/lib/pc-time";
import { appLines, saveNetPatch, signOutDevice, splitPc, useNetInfo } from "@/lib/net-info";

/**
 * Fix 765: the sign-in rules and the list of who is signed in (moved here from Network › Users & sign-in; the settings, their saving and the
 * main-PC answers are exactly the same). Fields save when you leave them, switches save at once.
 */
export function SignInPanel() {
  const { staff, can } = useApp();
  const { info, error, loading, reload } = useNetInfo();
  const pcZone = usePcTimeZone();
  const [ok, setOk] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const office = typeof window !== "undefined"
    ? (window as Window & { sjmrOffice?: { isClient?: boolean; role?: string } }).sjmrOffice
    : undefined;
  const isMainPc = Boolean(office && office.isClient !== true && office.role === "main");
  const isAdmin = staff?.role === "ADMIN" || staff?.role === "SUPERADMIN";
  const canEdit = Boolean(isAdmin || (isMainPc && staff && can("network", "edit")));
  const zone = info?.timeZone || pcZone;

  const signoutHours = info?.autoSignout?.hours && info.autoSignout.hours >= 1 ? info.autoSignout.hours : 12;
  const idleMinutes = info?.takeoverIdleMinutes && info.takeoverIdleMinutes >= 2 && info.takeoverIdleMinutes <= 120 ? info.takeoverIdleMinutes : 10;
  const rememberHours = info?.rememberSignIn?.hours && info.rememberSignIn.hours >= 1 && info.rememberSignIn.hours <= 12 ? info.rememberSignIn.hours : 12;
  const [hoursText, setHoursText] = useState(String(signoutHours));
  const [idleText, setIdleText] = useState(String(idleMinutes));
  const [rememberText, setRememberText] = useState(String(rememberHours));
  useEffect(() => setHoursText(String(signoutHours)), [signoutHours]);
  useEffect(() => setIdleText(String(idleMinutes)), [idleMinutes]);
  useEffect(() => setRememberText(String(rememberHours)), [rememberHours]);

  const save = async (patch: Record<string, unknown>) => {
    setErr("");
    setOk("");
    setBusy(true);
    try {
      const j = await saveNetPatch(patch);
      setOk(j.note || "Saved");
      await reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save. Use the Windows program on this PC.");
    } finally {
      setBusy(false);
    }
  };

  const commit = (text: string, current: number, min: number, max: number, key: string, name: string, reset: (v: string) => void) => {
    const n = Number(text);
    if (!Number.isInteger(n) || n < min || n > max) {
      setErr(`${name} must be a whole number from ${min} to ${max}.`);
      reset(String(current));
      return;
    }
    if (n !== current) void save({ [key]: n });
  };

  const forceOut = async (seatId: string) => {
    if (!seatId || !window.confirm("Sign this device out?")) return;
    setErr("");
    setOk("");
    setBusy(true);
    try {
      await signOutDevice(seatId);
      setOk("Signed out");
      await reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not sign that device out");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {ok ? <Alert tone="success">{ok}</Alert> : null}
      {err || error ? <Alert tone="danger">{err || error}</Alert> : null}

      <Card className="space-y-1">
        <h2 className="text-lg font-semibold">Sign-in rules</h2>
        <p className="text-sm text-muted">How people sign in to the program on this PC.</p>
        {isMainPc ? (
          <p className="pt-1 text-sm">Time zone: {zone} (from this PC){" "}
            <button type="button" className="underline" disabled={busy} onClick={() => void save({ detectTimeZone: true })}>Detect again</button>
          </p>
        ) : null}

        <div className="flex items-start gap-3 border-t border-border py-4">
          <input id="si-auto" className="mt-1" type="checkbox" checked={info?.autoSignout?.enabled !== false} disabled={busy} onChange={(e) => void save({ autoSignoutEnabled: e.target.checked })} />
          <div className="flex-1">
            <label htmlFor="si-auto" className="font-medium">Sign out a device that has been closed or offline</label>
            <p className="text-sm text-muted">A window that is closed, asleep or offline for the hours below is signed out. When off, a window stays signed in until it signs out or is signed out here. This applies to staff.</p>
            <label className="mt-2 flex items-center gap-2 text-sm">
              <span>After</span>
              <input type="number" min={1} max={24} step={1} aria-label="Auto sign-out hours" className="w-20 rounded-md border border-border bg-sunken/60 px-2 py-1" value={hoursText} disabled={busy}
                onChange={(e) => setHoursText(e.target.value)}
                onBlur={() => commit(hoursText, signoutHours, 1, 24, "autoSignoutHours", "Auto sign-out hours", setHoursText)} />
              <span>hours (1 to 24)</span>
            </label>
          </div>
        </div>

        <div className="flex items-start gap-3 border-t border-border py-4">
          <input id="si-remember" className="mt-1" type="checkbox" checked={info?.rememberSignIn?.enabled === true} disabled={busy} onChange={(e) => void save({ rememberSignInEnabled: e.target.checked })} />
          <div className="flex-1">
            <label htmlFor="si-remember" className="font-medium">Remember sign-in when switching companies</label>
            <p className="text-sm text-muted">After you sign in to company A and company B once, switching back to either one opens it with no login, for the hours below. Only the window that switches keeps its sign-in, in this PC&apos;s memory. It is lost when the program closes, when you sign out, after the hours, or if that person&apos;s password, role or status changes..</p>
            <label className="mt-2 flex items-center gap-2 text-sm">
              <span>Keep for</span>
              <input type="number" min={1} max={12} step={1} aria-label="Remember sign-in hours" className="w-20 rounded-md border border-border bg-sunken/60 px-2 py-1" value={rememberText} disabled={busy}
                onChange={(e) => setRememberText(e.target.value)}
                onBlur={() => commit(rememberText, rememberHours, 1, 12, "rememberSignInHours", "Remember sign-in hours", setRememberText)} />
              <span>hours (1 to 12)</span>
            </label>
          </div>
        </div>

        <div className="flex items-start gap-3 border-t border-border pt-4">
          <input className="mt-1" type="checkbox" checked={info?.oneLoginPerUser !== false} disabled readOnly aria-label="One sign-in per user" />
          <div className="flex-1">
            <div className="font-medium">One sign-in per user <Badge>Always on</Badge></div>
            <p className="text-sm text-muted">On: a person can be signed in in one window at a time. Signing in again asks before ending an idle session. The active one must sign out first.</p>
            {canEdit ? (
              <label className="mt-2 flex items-center gap-2 text-sm">
                <span>Count a session as idle after</span>
                <input type="number" min={2} max={120} step={1} aria-label="Idle minutes" className="w-20 rounded-md border border-border bg-sunken/60 px-2 py-1" value={idleText} disabled={busy}
                  onChange={(e) => setIdleText(e.target.value)}
                  onBlur={() => commit(idleText, idleMinutes, 2, 120, "takeoverIdleMinutes", "Idle minutes", setIdleText)} />
                <span>minutes (2 to 120)</span>
              </label>
            ) : null}
          </div>
        </div>
      </Card>

      <Card className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Signed in right now</h2>
          <Button type="button" variant="secondary" disabled={loading} onClick={() => void reload(true)}>Refresh</Button>
        </div>
        <p className="text-sm text-muted">Other windows signed in on this PC:</p>
        {info?.online?.length ? (
          <div className="overflow-x-auto">
            <ResizableListTable listId="users-access-online" className="w-full min-w-[640px] text-start text-sm">
              <thead>
                <tr className="text-xs uppercase tracking-wide text-muted">
                  <th className="py-1 pr-2 text-start font-medium">Person</th>
                  <th className="py-1 pr-2 text-start font-medium">Where</th>
                  <th className="py-1 pr-2 text-start font-medium">Signed in</th>
                  <th className="py-1 pr-2 text-start font-medium">Last activity</th>
                  <th className="py-1 pr-2 text-start font-medium">Status</th>
                  {isMainPc ? <th className="py-1 text-start font-medium"> </th> : null}
                </tr>
              </thead>
              <tbody>
                {info.online.map((row) => {
                  const signed = splitPc(row.loginAt, zone);
                  const active = splitPc(row.lastActive, zone);
                  const app = appLines(row.app);
                  const tone = row.status === "Online" ? "success" : row.status === "Idle" ? "warn" : "muted";
                  return (
                    <tr key={row.seatId || `${row.username}-${row.ip}`} className="border-t border-border align-top">
                      <td className="py-2 pr-2 font-medium">{row.name || row.username || "—"}<div className="text-xs font-normal text-muted">{row.username || ""}</div></td>
                      <td className="py-2 pr-2">{row.via || "—"}<div className="text-xs text-muted">{app.name}{app.where ? ` · ${app.where}` : ""}</div><div className="font-mono text-[11px] text-muted">{row.ip || ""}</div></td>
                      <td className="py-2 pr-2">{signed.date} {signed.time}</td>
                      <td className="py-2 pr-2">{active.date} {active.time}</td>
                      <td className="py-2 pr-2"><Badge tone={tone}>{row.status || "Away"}</Badge></td>
                      {isMainPc ? (
                        <td className="py-2">
                          <button type="button" className="text-sm underline hover:text-danger" disabled={busy || !row.seatId} onClick={() => void forceOut(row.seatId || "")}>Sign out</button>
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </ResizableListTable>
          </div>
        ) : (
          <p className="text-sm text-muted">Nobody else is signed in.</p>
        )}
        {!isMainPc ? <p className="text-xs text-muted">An administrator can sign a window out here.</p> : null}
      </Card>

      <details className="rounded-xl border border-border bg-surface p-4">
        <summary className="cursor-pointer font-semibold">Login activity log ({info?.log?.length || 0} entries)</summary>
        <p className="mt-2 text-sm text-muted">Recent sign-ins on this company.</p>
        {info?.log?.length ? (
          <div className="overflow-x-auto">
            <ResizableListTable listId="users-access-log" className="mt-2 w-full min-w-[560px] text-start text-xs">
              <thead>
                <tr className="text-[11px] uppercase tracking-wide text-muted">
                  <th className="py-1 pr-1 text-start font-medium">When</th>
                  <th className="py-1 pr-1 text-start font-medium">User</th>
                  <th className="py-1 pr-1 text-start font-medium">PC</th>
                  <th className="py-1 pr-1 text-start font-medium">Action</th>
                  <th className="py-1 text-start font-medium">Detail</th>
                </tr>
              </thead>
              <tbody>
                {info.log.slice(0, 40).map((row, i) => (
                  <tr key={`${row.at}-${i}`} className="border-t border-border align-top">
                    <td className="py-1 pr-1">{formatPcTime(row.at, zone)}</td>
                    <td className="py-1 pr-1">{row.user || "—"}</td>
                    <td className="py-1 pr-1 font-mono text-[11px]">{row.ip || "—"}</td>
                    <td className="py-1 pr-1">{row.action || "—"}</td>
                    <td className="py-1">{row.file || row.module || (row.loginAt ? `in ${formatPcTime(row.loginAt, zone)}` : "")}</td>
                  </tr>
                ))}
              </tbody>
            </ResizableListTable>
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted">No logins yet.</p>
        )}
      </details>
    </div>
  );
}
