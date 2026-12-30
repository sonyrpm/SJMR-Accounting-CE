import { isModuleEnabled } from "@/lib/module-flags";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Download, HardDrive, Save } from "lucide-react";
import { Alert, Button, Card, Input } from "@/components/ui";
import { useApp } from "@/lib/use-app";
import {
  formatBytes,
  downloadVaultBackup,
  listVaultBackups,
  passwordForBackup,
  peekRestorePassword,
  readSchedule,
  saveBackupToVault,
  startAutoBackupLoop,
  writeSchedule,
  restoreFromUpload,
  restoreAfterConfirm,
  cloudRequest,
  type BackupSchedule,
  type VaultEntry,
} from "@/lib/db-manage";
import { runOperation, type OpHandle, type OpMeta } from "@/lib/db-operation";

const BACKUP_STEPS = ["Reading the books", "Saving the backup"];
const RESTORE_STEPS = ["Safety copy of the current books", "Restoring the books", "Finishing"];
import { recordCloudLog } from "@/lib/server/cloud-log";
import { askHiSecPin } from "@/lib/hi-sec";
import { verifyHiSecPin } from "@/lib/server/hi-sec";
import { formatPcTime, usePcTimeZone } from "@/lib/pc-time";
import { BackupFolderCard } from "@/components/backup-folder-card";
import { BackupPasswordCard } from "@/components/backup-password-card";
import { BooksProtectionCard } from "@/components/books-protection-card";

export const Route = createFileRoute("/_authed/backup")({ component: Page });

function Page() {
  const { can, loading, settings, staff } = useApp();
  const pcZone = usePcTimeZone();
  const [backups, setBackups] = useState<VaultEntry[]>([]), [listed, setListed] = useState(false);
  const [schedule, setSchedule] = useState<BackupSchedule>(readSchedule);
  const [companyId, setCompanyId] = useState("");
  const [ok, setOk] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [cloud, setCloud] = useState<{ configured?: boolean; status?: string; email?: string; auto?: boolean; retention?: number; phase?: string; lastError?: string; lastOkAt?: string; logs?: { localId?: string; fileId?: string; size?: number; status?: string; error?: string; uploadedAt?: string }[] }>({});
  const logged = useRef(new Set<string>());
  const admin = staff?.role === "ADMIN" || staff?.role === "SUPERADMIN";

  const load = async () => {
    setBackups(await listVaultBackups());
    setListed(true);
    let id: string;
    try {
      const { booksStatus } = await import("@/lib/lan-sql");
      id = String((await booksStatus())?.companyId || "");
    } catch {
      id = "";
    }
    setCompanyId(id);
    setSchedule(readSchedule(id));
  };

  useEffect(() => {
    void load().catch((e) => setErr(e instanceof Error ? e.message : "Could not list backups"));
    startAutoBackupLoop();
    const pull = () => {
      void cloudRequest({ action: "status" })
        .then((r) => (r.ok ? r.json() : null))
        .then((row) => {
          if (!row) return;
          setCloud(row);
          const last = Array.isArray(row.logs) ? row.logs[0] : null;
          if (last?.localId && (last.status === "success" || last.status === "failed")) {
            const key = `${last.localId}|${last.status}|${last.fileId || ""}|${last.error || ""}`;
            if (!logged.current.has(key)) {
              logged.current.add(key);
              void (async () => {
                // The log is kept only for a backup that is in this window's vault (the check the action made before it moved to the main PC).
                const { listVaultBackups } = await import("@/lib/db-manage");
                if (!(await listVaultBackups()).some((row) => row.id === String(last.localId))) return;
                await recordCloudLog({ data: { localId: String(last.localId), fileId: String(last.fileId || ""), size: Number(last.size || 0), status: String(last.status), error: String(last.error || "") } });
              })().catch(() => undefined);
            }
          }
        })
        .catch(() => undefined);
    };
    pull();
    const timer = window.setInterval(pull, 4000);
    const jump = () => {
      const id = window.location.hash.replace("#", "");
      if (!id) return;
      document.getElementById(id)?.scrollIntoView({ block: "start" });
    };
    jump();
    window.addEventListener("hashchange", jump);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("hashchange", jump);
    };
  }, []);

  if (loading) {
    return <p className="text-sm text-muted">Opening backup…</p>;
  }
  if (!can("backup", "view")) {
    return (
      <div className="mx-auto max-w-2xl">
        <Alert tone="warn">You do not have permission to open Backup.</Alert>
      </div>
    );
  }

  // Backup and restore lock the window and show the status bar (Fix 142). `startNow` = false when a PIN is asked first: the lambda starts the lock itself.
  const run = async (label: string, fn: (op: OpHandle) => Promise<unknown>, meta: OpMeta & { startNow?: boolean } = { title: "Saving backup", startNow: true }) => {
    setErr("");
    setOk("");
    setBusy(label || "Saving backup");
    try {
      const result = await runOperation({ ...meta, startNow: meta.startNow ?? true }, fn);
      if (result === false) return;
      await load();
      setOk(typeof result === "string" && result ? result : label);
    } catch (e) {
      setErr(e instanceof Error ? e.message : label);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex items-center gap-2">
        <HardDrive className="h-5 w-5 text-primary" />
        <h1 className="font-display text-2xl font-semibold">Backup</h1>
      </div>
      <p className="text-sm text-muted">
        Copies of your company books. Any SJMR copy can open a backup, unless you set your own backup password below. Older plain backups still restore.
      </p>
      {ok && <Alert tone="success">{ok}</Alert>}
      {err && <Alert tone="danger">{err}</Alert>}

      <Card id="local-backup" className="space-y-3">
        <h2 className="font-semibold">Create backup</h2>
        <p className="text-sm text-muted">
          {settings?.backup_password_on ? "This backup will be locked with your backup password." : "This backup opens without a password."}
        </p>
        <Button
          type="button"
          disabled={Boolean(busy) || !can("backup", "add")}
          onClick={() => {
            const pw = peekRestorePassword().trim();
            void run("", async (op) => {
              op.step(0);
              const row = await saveBackupToVault(undefined, pw || undefined, settings?.backup_folder);
              const times = row.timing ? ` Time: ${row.timing}.` : "";
              if (row.folderError && row.vaultSaved) return `Saved in the backup list. The folder copy failed: ${row.folderError}${times}`;
              if (row.folderPath) return `Backup saved to ${row.folderPath}${settings?.backup_password_on ? " (locked with your password)" : ""}.${times}`;
              return `Backup saved in the backup list${settings?.backup_password_on ? " (locked with your password)" : ""}.`;
            }, { title: "Saving backup", steps: BACKUP_STEPS, startNow: true });
          }}
        >
          <Download className="h-4 w-4" /> Backup now
        </Button>
      </Card>

      <BackupPasswordCard admin={admin} />

      <BackupFolderCard />

      <Card className="space-y-3">
        <h2 className="font-semibold">Restore Database</h2>
        <p className="text-sm text-muted">Restore a .sjmr.bak or JSON backup.</p>
        <Button
          type="button"
          variant="secondary"
          disabled={Boolean(busy) || !can("backup", "edit")}
          onClick={() => {
            const input = document.createElement("input");
            input.type = "file";
            input.accept = ".json,.bak,.sjmr.bak";
            input.onchange = () => {
              const f = input.files?.[0];
              if (!f) return;
              void run("Books restored.", async (op) => {
                const password = await passwordForBackup(f);
                if (password === null) return false;
                const pin = await askHiSecPin("Restoring the database replaces all current books. Enter the Hi-Sec PIN.");
                if (!pin) return false;
                await verifyHiSecPin({ data: { pin } });
                op.start();
                op.step(0);
                const restored = await restoreAfterConfirm((opts) => restoreFromUpload(f, password, opts));
                if (!restored) return false;
              }, { title: "Restoring books from backup", steps: RESTORE_STEPS, startNow: false });
            };
            input.click();
          }}
        >
          Restore from file
        </Button>
      </Card>

      <Card className="space-y-3">
        <h2 className="font-semibold">Scheduled auto-backup</h2>
        <p className="text-sm text-muted">
          While the app is running, a backup is created automatically every N hours, with your backup password when one is set.
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={schedule.enabled}
            onChange={(e) => setSchedule((p) => ({ ...p, enabled: e.target.checked }))}
          />
          Enable auto-backup
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted">Every (hours)</span>
          <Input
            type="number"
            min={1}
            aria-label="Hours between automatic backups"
            className="w-24"
            value={schedule.hours}
            onChange={(e) => setSchedule((p) => ({ ...p, hours: Math.max(1, Number(e.target.value) || 1) }))}
          />
        </div>
        <Button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => {
            writeSchedule({ ...schedule, lastAt: schedule.lastAt }, companyId);
            startAutoBackupLoop();
            setOk("Schedule saved.");
          }}
        >
          <Save className="h-4 w-4" /> Save schedule
        </Button>
        {schedule.lastAt ? <p className="text-xs text-muted">Last auto-backup: {formatPcTime(schedule.lastAt, pcZone)}</p> : null}
      </Card>

      <BooksProtectionCard admin={admin} />

      <Card className="space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">Available backups</h2>
        {backups.length === 0 ? (
          <p className="text-sm text-muted">{listed ? "No backups yet. Click Backup now to create one." : "Reading the list…"}</p>
        ) : (
          <ul className="divide-y divide-border">
            {backups.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <HardDrive className="h-4 w-4 text-muted" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{b.name}</div>
                  <div className="text-xs text-muted">
                    {formatBytes(b.sizeBytes)} · {formatPcTime(b.createdAt, pcZone)}
                  </div>
                </div>
                <Button type="button" variant="ghost" className="min-h-9 px-2 text-xs" onClick={() => void downloadVaultBackup(b.id).catch((e) => setErr(e instanceof Error ? e.message : "The backup could not be read."))}>
                  Download
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {busy ? <p className="text-xs text-muted">{busy}</p> : null}
    </div>
  );
}
