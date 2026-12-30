import { useEffect, useState } from "react";
import { BarChart3 } from "lucide-react";
import { Alert, Card } from "@/components/ui";
import { installCountRequest } from "@/lib/db-manage";
import { formatPcTime, usePcTimeZone } from "@/lib/pc-time";

type Status = { ok?: boolean; error?: string; enabled?: boolean; configured?: boolean; lastSent?: string };

/** Community Edition: the anonymous install count. Off by default; an administrator can turn it off. Shown on this PC only. */
export function InstallCountCard({ admin }: { admin: boolean }) {
  const pcZone = usePcTimeZone();
  const [status, setStatus] = useState<Status | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void installCountRequest({ action: "status" })
      .then((r) => (r.ok ? r.json() : null))
      .then((row: Status | null) => {
        if (alive && row && row.ok !== false && typeof row.enabled === "boolean") setStatus(row);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  if (!status) return null;

  const change = async (enabled: boolean) => {
    setBusy(true);
    setErr("");
    setMsg("");
    try {
      const res = await installCountRequest({ action: "settings", enabled });
      const row = (await res.json().catch(() => null)) as Status | null;
      if (!res.ok || !row || row.ok === false) {
        setErr(row?.error || "The install count setting could not be saved. Nothing was changed.");
        return;
      }
      setStatus(row);
      setMsg(enabled ? "The install count is on." : "The install count is off. Nothing will be sent, and the random install number was deleted.");
    } catch {
      setErr("The install count setting could not be saved. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card id="install-count" className="space-y-3">
      <div className="flex items-center gap-2">
        <BarChart3 className="h-5 w-5 text-primary" />
        <h2 className="font-semibold">Optional install statistics</h2>
      </div>
      <p className="text-sm text-muted">
        With your permission, the app reports after the first launch, after version changes and about weekly while running. It holds only a random
        install number made on this PC for the count, the program version and the word &ldquo;free&rdquo;. No name, company, user, PC name, books data or file is
        sent. Off by default. Turn it off to stop reporting and delete the local ID. Inactive IDs expire on the server after 365 days.
      </p>
      {msg ? <Alert tone="success">{msg}</Alert> : null}
      {err ? <Alert tone="danger">{err}</Alert> : null}
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={Boolean(status.enabled)} disabled={!admin || busy} onChange={(e) => void change(e.target.checked)} />
        Share optional install statistics
      </label>
      <p className="text-xs text-muted">
        {!admin
          ? "Only an administrator can change this."
          : !status.configured
          ? "This build has no count address, so nothing is sent."
          : status.lastSent
          ? `Last sent ${formatPcTime(status.lastSent, pcZone)}.`
          : status.enabled
          ? "Not sent yet. The first message goes about a minute after the program starts."
          : "Off."}
      </p>
    </Card>
  );
}
