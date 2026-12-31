import { useEffect, useState } from "react";
import { SaveMark, useAutoSave } from "@/components/auto-save";
import { ScopeLabel } from "@/components/scope-card";
import { Button, Card, Field, Input } from "@/components/ui";
import { BACKUP_COPY_EVENT, backupFolderCopy, type BackupFolderCopy } from "@/lib/db-manage";
import { savingFolderProblem } from "@/lib/folder-check";
import { settingsSaveBase } from "@/lib/settings-save";
import { formatPcTime, usePcTimeZone } from "@/lib/pc-time";
import { saveSettings } from "@/lib/server/masters";
import { useApp } from "@/lib/use-app";

/** Fix 928: the backup folder stands with the other backup settings (it was a page of its own in Settings). Same setting, same right. */
export function BackupFolderCard() {
  const { settings, can, refresh } = useApp();
  const canEdit = can("settings", "edit");
  const [desktop, setDesktop] = useState(false);
  const [err, setErr] = useState("");
  const [copy, setCopy] = useState<BackupFolderCopy | null>(null);
  const pcZone = usePcTimeZone();
  const { saver, change, area } = useAutoSave("backup-folder", {
    send: async (_keys, values, base) => {
      const folder = String(values.backup_folder ?? "").trim();
      const problem = desktop ? await savingFolderProblem("backup", folder) : "";
      if (problem) throw new Error(problem);
      await saveSettings({ data: { backup_folder: folder, _base: { ...settingsSaveBase(saver.kept, { backup_folder: folder }), ...base } } });
      await refresh();
      return { backup_folder: folder };
    },
  });
  useEffect(() => {
    if (settings) saver.load({ backup_folder: settings.backup_folder ?? "" });
  }, [settings, saver]);
  useEffect(() => {
    void fetch("/sjmr-desktop.json").then((r) => (r.ok ? r.json() : null)).then((d) => setDesktop(Boolean(d?.installed))).catch(() => undefined);
  }, []);
  const savedFolder = settings?.backup_folder ?? "";
  useEffect(() => {
    let live = true;
    const read = () => void backupFolderCopy().then((row) => { if (live) setCopy(row); }).catch(() => undefined);
    read();
    window.addEventListener(BACKUP_COPY_EVENT, read);
    return () => { live = false; window.removeEventListener(BACKUP_COPY_EVENT, read); };
  }, [savedFolder]);
  const pick = async () => {
    setErr("");
    try {
      const r = await fetch("/__desktop/pick-folder", { method: "POST" });
      const j = (await r.json()) as { path?: string; error?: string };
      if (!r.ok && j?.error) setErr(j.error);
      if (j?.path) change({ backup_folder: j.path }, { typing: false, keep: true });
    } catch {
      setErr("Could not open folder picker");
    }
  };
  return (
    <Card id="backup-folder" tabIndex={-1} className="space-y-3" {...area}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Backup folder</h2><ScopeLabel scope="company" /></div>
      <Field label="Where the main PC saves the backups of this company" mark={<SaveMark saver={saver} at="backup_folder" />}>
        <div className="flex gap-2">
          <Input value={String(saver.values.backup_folder ?? "")} disabled={!canEdit} onChange={(e) => change({ backup_folder: e.target.value })} placeholder="Empty = Backups folder next to the program" />
          {desktop && canEdit ? <Button type="button" variant="secondary" onClick={() => void pick()}>Browse</Button> : null}
        </div>
      </Field>
      {copy ? (
        <p data-folder-copy={copy.ok ? "ok" : "failed"} className={`text-sm ${copy.ok ? "text-muted" : "text-danger"}`}>
          {copy.ok
            ? `Last backup saved in this folder: ${formatPcTime(copy.at, pcZone)}.`
            : `The last backup (${formatPcTime(copy.at, pcZone)}) was not saved in this folder. ${copy.error}${copy.lastOkAt ? ` Last one in this folder: ${formatPcTime(copy.lastOkAt, pcZone)}.` : ""}`}
        </p>
      ) : null}
      {err ? <p role="alert" className="text-sm text-danger">{err}</p> : null}
      <details className="text-sm" data-cloud-folder-help>
        <summary className="cursor-pointer font-medium">Keep the backups in Google Drive, OneDrive or Dropbox</summary>
        <div className="mt-2 space-y-2 text-muted">
          <ol className="list-decimal space-y-1 pl-5">
            <li>Install the free PC program of your cloud service on the main PC (for Google: Google Drive for desktop) and sign in there with your own account.</li>
            <li>{settings?.backup_password_on ? "Your backup password is on. Good: new backups open only with it." : <><b>Set a backup password first</b> (the card above). Without it, anyone who gets a backup file can open it.</>}</li>
            <li>Choose a folder inside your cloud folder here, for example G:\My Drive\SJMR Backups.</li>
            <li>Press Backup now, then look for the file on the website of your cloud service.</li>
          </ol>
          <p>SJMR only saves the file in that folder. The cloud program uploads it, so it must be running. Old files stay there until you delete them.</p>
          <p><b>Never put the program, the live books or the safety copies in a cloud folder.</b> Syncing open books can damage them, and safety copies have no password.</p>
        </div>
      </details>
      {canEdit ? null : <p className="text-xs text-muted">Only a user who may edit Settings can change the folder.</p>}
    </Card>
  );
}
