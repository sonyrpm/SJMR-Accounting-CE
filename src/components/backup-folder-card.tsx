import { useEffect, useState } from "react";
import { SaveMark, useAutoSave } from "@/components/auto-save";
import { ScopeLabel } from "@/components/scope-card";
import { Button, Card, Field, Input } from "@/components/ui";
import { savingFolderProblem } from "@/lib/folder-check";
import { settingsSaveBase } from "@/lib/settings-save";
import { saveSettings } from "@/lib/server/masters";
import { useApp } from "@/lib/use-app";

/** Fix 928: the backup folder stands with the other backup settings (it was a page of its own in Settings). Same setting, same right. */
export function BackupFolderCard() {
  const { settings, can, refresh } = useApp();
  const canEdit = can("settings", "edit");
  const [desktop, setDesktop] = useState(false);
  const [err, setErr] = useState("");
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
      {err ? <p role="alert" className="text-sm text-danger">{err}</p> : null}
      {canEdit ? null : <p className="text-xs text-muted">Only a user who may edit Settings can change the folder.</p>}
    </Card>
  );
}
