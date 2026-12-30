import { useState } from "react";
import { Alert, Button, Card, Field, Input } from "@/components/ui";
import { ScopeLabel } from "@/components/scope-card";
import { confirmChoice } from "@/components/confirm-dialog";
import { askHiSecPin } from "@/lib/hi-sec";
import { setBackupPassword } from "@/lib/server/backup-settings";
import { useApp } from "@/lib/use-app";
import { OWN_PASSWORD_MIN } from "../../desktop/backup-codec.mjs";

/** CE Fix 16: the company's own backup password (off until an administrator sets one). */
export function BackupPasswordCard({ admin }: { admin: boolean }) {
  const { settings, can, refresh, staff } = useApp();
  const on = settings?.backup_password_on === true;
  const [open, setOpen] = useState(false);
  const [first, setFirst] = useState(""), [second, setSecond] = useState("");
  const [busy, setBusy] = useState(false), [err, setErr] = useState(""), [ok, setOk] = useState("");
  const mayChange = admin && can("backup", "edit");

  const save = async (password: string) => {
    setErr(""); setOk("");
    if (password && password.trim().length < OWN_PASSWORD_MIN) { setErr(`Use at least ${OWN_PASSWORD_MIN} characters.`); return; }
    if (password && password !== second) { setErr("The two passwords are not the same."); return; }
    if (!password && !(await confirmChoice("New backups will open without a password again. Backups you already have keep their password.", { title: "Turn off the backup password?", confirmLabel: "Turn off", cancelLabel: "Keep it", danger: true }))) return;
    const pin = await askHiSecPin(password ? "Setting the backup password needs the Hi-Sec PIN." : "Turning off the backup password needs the Hi-Sec PIN.", staff?.role);
    if (!pin) return;
    setBusy(true);
    try {
      await setBackupPassword({ data: { password, pin } });
      await refresh();
      setOpen(false); setFirst(""); setSecond("");
      setOk(password ? "Saved. Every new backup of this company now needs this password." : "The backup password is off.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The backup password could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card id="backup-password" tabIndex={-1} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Backup password</h2><ScopeLabel scope="company" /></div>
      <p className="text-sm">{on ? "On. New backups open only with your password." : "Off. Anyone who gets a backup file can open it with SJMR."}</p>
      <p className="text-sm text-muted">Set your own password before you keep backups on a USB stick, in an e-mail or in a cloud folder. Automatic backups use it too. Write it down in a safe place: nobody, also not SJMR, can open a backup without it. Safety copies stay on this PC and do not use it.</p>
      {ok ? <Alert tone="success">{ok}</Alert> : null}
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {!mayChange ? <p className="text-xs text-muted">Only the administrator can change it.</p> : open ? (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!first) { setErr("Type a password."); return; } void save(first); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="New backup password"><Input type="password" autoComplete="new-password" maxLength={200} value={first} disabled={busy} onChange={(e) => setFirst(e.target.value)} /></Field>
            <Field label="Type it again"><Input type="password" autoComplete="new-password" maxLength={200} value={second} disabled={busy} onChange={(e) => setSecond(e.target.value)} /></Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save password"}</Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => { setOpen(false); setFirst(""); setSecond(""); setErr(""); }}>Cancel</Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" disabled={busy} onClick={() => { setOk(""); setErr(""); setOpen(true); }}>{on ? "Change password" : "Set a password"}</Button>
          {on ? <Button type="button" variant="ghost" disabled={busy} onClick={() => void save("")}>Turn off</Button> : null}
        </div>
      )}
    </Card>
  );
}
