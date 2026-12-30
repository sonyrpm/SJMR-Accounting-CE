import { useEffect, useState } from "react";
import { Save, ShieldCheck } from "lucide-react";
import { Alert, Button, Card, Input } from "@/components/ui";
import { formatBytes, protectionRequest } from "@/lib/db-manage";
import { formatPcTime, usePcTimeZone } from "@/lib/pc-time";

type Config = { verifyNative?: boolean; lock: boolean; copies: boolean; guard: boolean; copyEveryHours: number; copyKeep: number; copyFolder: string };
type State = { lockAt: string; lockError: string; copyLastOk: boolean | null; copyLastError: string; copyLastAt: string; copyLastFile: string };
type Status = {
  ok?: boolean;
  error?: string;
  config?: Config;
  state?: State;
  windows?: boolean;
  folder?: string;
  copies?: { name: string; size: number; at: string }[];
  copy?: { ok?: boolean; busy?: boolean; error?: string; name?: string };
  diskSafety?: "on" | "unsafe" | "stopped" | "preparing";
  engine?: "worker" | "thread" | null;
  preparing?: { done: number; total: number } | null;
};

/** Books protection (Fix 110): three switches, all ON by default. Shown on the main PC only (the route does not exist elsewhere). */
export function BooksProtectionCard({ admin }: { admin: boolean }) {
  const pcZone = usePcTimeZone();
  const [status, setStatus] = useState<Status | null>(null);
  const [form, setForm] = useState({ copyEveryHours: 6, copyKeep: 4, copyFolder: "" });
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const apply = (row: Status) => {
    setStatus(row);
    if (row.config) setForm({ copyEveryHours: row.config.copyEveryHours, copyKeep: row.config.copyKeep, copyFolder: row.config.copyFolder });
  };

  const call = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const res = await protectionRequest(body);
      const row = (await res.json().catch(() => null)) as Status | null;
      if (!res.ok || !row || row.ok === false) {
        setErr(row?.error || "Books protection could not be changed. Nothing was changed.");
        return;
      }
      apply(row);
      if (body.action === "copy-now") {
        if (row.copy?.ok) setMsg(`Safety copy saved: ${row.copy.name}`);
        else setErr(row.copy?.error || "The safety copy was not made.");
      } else setMsg(done);
    } catch {
      setErr("Books protection could not be changed. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let alive = true;
    void protectionRequest({ action: "status" })
      .then((r) => (r.ok ? r.json() : null))
      .then((row: Status | null) => {
        if (alive && row && row.ok !== false && row.config) apply(row);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // Not the main PC (browser copy, office PC): nothing to show.
  if (!status || !status.config) return null;
  const cfg = status.config;
  const st = status.state;
  const toggle = (key: "lock" | "copies" | "guard", on: boolean) => void call({ action: "settings", [key]: on }, "Saved.");

  return (
    <Card id="protect-books" className="space-y-4">
      <div className="flex items-center gap-2">
        <ShieldCheck className="h-5 w-5 text-primary" />
        <h2 className="font-semibold">Protect your books</h2>
      </div>
      {status.diskSafety === "stopped" ? (
        <p className="text-sm text-danger">STOPPED: disk write failed, restart SJMR</p>
      ) : status.diskSafety === "unsafe" ? (
        <p className="text-sm text-danger">UNSAFE MODE</p>
      ) : status.diskSafety === "preparing" ? (
        <p className="text-sm text-muted">Preparing books for safe saving: {status.preparing?.done ?? 0} of {status.preparing?.total ?? 0}</p>
      ) : status.diskSafety === "on" ? (
        <p className="text-sm text-muted">Disk safety: ON</p>
      ) : null}
      {status.engine === "thread" ? <p className="text-sm text-danger">Books engine: in the main program (old way)</p> : null}
      <p className="text-sm text-muted">Three protections for the books folder on this PC. All are ON by default. Only an administrator can change them.</p>
      {msg ? <Alert tone="success">{msg}</Alert> : null}
      {err ? <Alert tone="danger">{err}</Alert> : null}

      <div className="space-y-1">
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={cfg.lock} disabled={!admin || busy} onChange={(e) => toggle("lock", e.target.checked)} />
          Windows lock on the books folder
        </label>
        <p className="text-xs text-muted">
          Only this Windows user, Administrators and SYSTEM can open the books folder. Other Windows accounts on this PC cannot. Uninstalling SJMR Accounting takes the lock off (the books are still kept). Turn it off if another Windows account must run SJMR Accounting here.
        </p>
        <p className="text-xs text-muted">
          {!status.windows ? "Available on Windows only." : !cfg.lock ? "Lock is off." : st?.lockError ? <span className="text-danger">{st.lockError}</span> : st?.lockAt ? `Locked ${formatPcTime(st.lockAt, pcZone)}.` : "The lock is applied a minute after the program starts."}
        </p>
      </div>

      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={cfg.copies} disabled={!admin || busy} onChange={(e) => toggle("copies", e.target.checked)} />
          Automatic safety copies
        </label>
        <p className="text-xs text-muted">
          While the program runs, a full copy of the open company's books is saved every few hours. Local database copies are reopened. PostgreSQL copies are checked for missing tables. The newest copies are kept (default 4 = one day at every 6 hours).
          Use a folder on another drive so a damaged drive does not take the copies too.
        </p>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" disabled={!admin || busy} checked={!!cfg.verifyNative}
            onChange={e=>void call({action:"settings",verifyNative:e.target.checked},"Saved.")}/>
          Verify PostgreSQL copies before replacing older backups. Reads the saved archive and runs a restore dry run without changing the books. Large copies take longer.
        </label>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">Every (hours)</span>
          <Input type="number" min={1} max={168} aria-label="Hours between safety copies" className="w-20" value={form.copyEveryHours} disabled={!admin || busy} onChange={(e) => setForm((p) => ({ ...p, copyEveryHours: Math.max(1, Math.min(168, Number(e.target.value) || 1)) }))} />
          <span className="text-muted">Keep last</span>
          <Input type="number" min={1} max={100} aria-label="Safety copies to keep" className="w-20" value={form.copyKeep} disabled={!admin || busy} onChange={(e) => setForm((p) => ({ ...p, copyKeep: Math.max(1, Math.min(100, Number(e.target.value) || 1)) }))} />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">Folder</span>
          <Input className="min-w-0 flex-1" placeholder={status.folder || ""} value={form.copyFolder} disabled={!admin || busy} onChange={(e) => setForm((p) => ({ ...p, copyFolder: e.target.value }))} />
        </div>
        <p className="text-xs text-muted">Leave the folder empty to use: {status.folder}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={!admin || busy} onClick={() => void call({ action: "settings", ...form }, "Saved.")}>
            <Save className="h-4 w-4" /> Save
          </Button>
          <Button type="button" variant="secondary" disabled={!admin || busy} onClick={() => void call({ action: "copy-now" }, "")}>
            Make a safety copy now
          </Button>
        </div>
        {st?.copyLastAt ? (
          <p className={`text-xs ${st.copyLastOk === false ? "text-danger" : "text-muted"}`}>
            {st.copyLastOk === false ? `Last safety copy failed (${formatPcTime(st.copyLastAt, pcZone)}): ${st.copyLastError}` : `Last safety copy: ${formatPcTime(st.copyLastAt, pcZone)}${st.copyLastFile ? ` · ${st.copyLastFile}` : ""}`}
          </p>
        ) : null}
        {status.copies && status.copies.length ? (
          <ul className="divide-y divide-border text-xs">
            {status.copies.map((c) => (
              <li key={c.name} className="flex justify-between gap-2 py-1">
                <span className="truncate">{c.name}</span>
                <span className="shrink-0 text-muted">{formatBytes(c.size)} · {formatPcTime(c.at, pcZone)}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div className="space-y-1">
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={cfg.guard} disabled={!admin || busy} onChange={(e) => toggle("guard", e.target.checked)} />
          Missing-books guard
        </label>
        <p className="text-xs text-muted">
          If the books folder disappears (deleted, moved, drive not connected), the program stops and says so instead of silently starting with new empty books. You can then restore the latest safety copy or start new empty books on purpose.
        </p>
      </div>
      {!admin ? <p className="text-xs text-muted">Only an administrator can change these settings.</p> : null}
    </Card>
  );
}
