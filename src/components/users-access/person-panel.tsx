import { useMemo, useState } from "react";
import { Alert, Badge, Button, Card, Field, Input } from "@/components/ui";
import { useApp } from "@/lib/use-app";
import { isModuleEnabled } from "@/lib/module-flags";
import { createStaffUser } from "@/lib/server/books-admin";
import { listStaff, updateStaff } from "@/lib/server/masters";
import { clearUserSignature } from "@/lib/server/user-signature";
import {
  ACCESS_GROUPS,
  LEVELS,
  POWERS,
  ROLES,
  diffFromRole,
  fineTuneModules,
  groupState,
  levelLabel,
  powerOn,
  setGroupLevel,
  setPower,
  summarize,
  type Level,
  type StaffRow,
} from "@/lib/access-levels";
import { defaultsForRole, parsePermissions, stringifyPermissions, withTaxSettings, type PermissionsMap } from "@/lib/permissions";
import { PermGrid } from "@/components/users-access/perm-grid";

/**
 * Fix 765: add or edit one person. Four steps on one page (who, role, what they can do, special powers) with a live "can / cannot" summary.
 * Saving is exactly what the old screen did: createStaffUser for a new person, then updateStaff with the role, the permission map and the name.
 */
export function PersonPanel({
  row,
  signedInOn,
  onSignOut,
  onClose,
  onSaved,
}: {
  row: StaffRow | null;
  /** Where this person is signed in right now (from the main PC), if known. */
  signedInOn?: string;
  onSignOut?: () => void;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { staff, settings, refresh } = useApp();
  const editing = Boolean(row);
  const isSelf = Boolean(row && staff && (staff.id === row.id || (staff.username && staff.username === row.username)));
  const [name, setName] = useState(row?.name || "");
  const [username, setUsername] = useState(row?.username || "");
  const [password, setPassword] = useState("");
  const [active, setActive] = useState(row ? row.is_active : true);
  const [role, setRole] = useState<string>(row?.role || "VIEWER");
  const [perms, setPerms] = useState<PermissionsMap>(() => {
    if (!row) return defaultsForRole("VIEWER");
    const saved = parsePermissions(row.permissions);
    return withTaxSettings(saved.invoices ? saved : defaultsForRole(row.role));
  });
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const diff = useMemo(() => diffFromRole(perms, role), [perms, role]);
  const summary = useMemo(() => summarize(perms, role), [perms, role]);
  const base = useMemo(() => defaultsForRole(role), [role]);
  const baseState = (id: string) => groupState(base, ACCESS_GROUPS.find((g) => g.id === id)!);
  const fine = useMemo(
    () => fineTuneModules().filter((m) => staff?.role === "SUPERADMIN" || isModuleEnabled(settings?.module_flags, m.key)),
    [staff?.role, settings?.module_flags],
  );

  const pickRole = (next: string) => {
    if (next === role) return;
    if (diff.count > 0 && !window.confirm("Changing the role resets this person's access to the new role's starting point. Continue?")) return;
    setRole(next);
    setPerms(defaultsForRole(next));
  };

  const save = async () => {
    setErr("");
    if (!name.trim()) return setErr("Enter the person's name.");
    if (!editing && (!username.trim() || !password)) return setErr("Enter a username and a password.");
    setBusy(true);
    try {
      if (row) {
        await updateStaff({ data: { id: row.id, role, permissions: stringifyPermissions(perms), name, password: password || undefined, is_active: active } });
        await refresh();
        onSaved(`${name} was saved.`);
      } else {
        await createStaffUser({ data: { name, username, password, role } });
        const created = (await listStaff()).find((u) => (u.username || "").toLowerCase() === username.trim().toLowerCase());
        if (created) await updateStaff({ data: { id: created.id, role, permissions: stringifyPermissions(perms), name, is_active: active } });
        await refresh();
        onSaved(`${name} was added.`);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save this person");
    } finally {
      setBusy(false);
    }
  };

  const roleChip = ROLES.find((r) => r.id === role)?.label || role;
  const firstName = name.trim().split(/\s+/)[0] || "This person";

  return (
    <div className="space-y-5">
      <div>
        <button type="button" className="text-sm font-semibold text-primary" onClick={onClose}>‹ People</button>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-2xl font-semibold">{editing ? `Edit ${row?.name}` : "Add a person"}</h2>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="button" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : editing ? "Save person" : "Add person"}</Button>
          </div>
        </div>
      </div>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {note ? <Alert tone="success">{note}</Alert> : null}

      <div className="flex flex-wrap items-start gap-5">
        <div className="min-w-0 flex-[1_1_640px] space-y-5">
          <Card className="space-y-3">
            <Step n={1}>Who is this?</Step>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Full name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
              <Field label={editing ? "Username (cannot change)" : "Username"}><Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" disabled={editing} /></Field>
              <Field label={editing ? "New password (leave empty to keep it)" : "Password"}><Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></Field>
              <div>
                <span className="mb-1 block text-sm font-medium">Status</span>
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input type="checkbox" checked={active} disabled={isSelf} onChange={(e) => setActive(e.target.checked)} />
                  <span>Can sign in{isSelf ? " (you cannot switch yourself off)" : ""}</span>
                </label>
              </div>
            </div>
          </Card>

          <Card className="space-y-3">
            <Step n={2}>Which role fits best?</Step>
            <p className="text-sm text-muted">A role is only a starting point. You can fine-tune below.</p>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" role="radiogroup" aria-label="Role">
              {ROLES.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  role="radio"
                  aria-checked={role === r.id}
                  onClick={() => pickRole(r.id)}
                  className={`rounded-xl border-2 p-3 text-left ${role === r.id ? "border-primary bg-primary/5" : "border-border bg-surface"}`}
                >
                  <div className="flex items-center justify-between font-semibold">{r.label}{role === r.id ? <span className="text-xs text-primary">Selected</span> : null}</div>
                  <div className="mt-1 text-xs text-muted">{r.blurb}</div>
                </button>
              ))}
            </div>
          </Card>

          <Card className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Step n={3}>What can this person do?</Step>
              {diff.count > 0 ? (
                <div className="flex items-center gap-3 text-sm">
                  <Badge tone="warn">{diff.count} {diff.count === 1 ? "change" : "changes"} from {roleChip}</Badge>
                  <button type="button" className="font-semibold text-primary" onClick={() => setPerms(defaultsForRole(role))}>Reset to role</button>
                </div>
              ) : <span className="text-sm text-muted">Same as the {roleChip} role</span>}
            </div>
            <p className="pb-2 text-sm text-muted">Pick a level for each area. <b>View only</b> can look. <b>Can work</b> can also add and change. <b>Full</b> can also delete (a delete still asks the PIN).</p>
            {ACCESS_GROUPS.map((g) => {
              const st = groupState(perms, g);
              const was = baseState(g.id);
              const changed = diff.areas.includes(g.label);
              return (
                <div key={g.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-3">
                  <div className="min-w-0 flex-[1_1_220px]">
                    <div className="font-medium">{g.label}{changed ? <span className="ml-2"><Badge tone="warn">was {levelLabel(was.level)}</Badge></span> : null}</div>
                    <div className="text-xs text-muted">{g.hint}</div>
                    {st.exceptions.length ? <div className="text-xs text-warn">Differs: {st.exceptions.map((e) => `${e.label}: ${levelLabel(e.level)}`).join("; ")}</div> : null}
                  </div>
                  <div className="inline-flex overflow-hidden rounded-lg border border-border" role="radiogroup" aria-label={g.label}>
                    {LEVELS.map((l) => (
                      <button
                        key={l.id}
                        type="button"
                        role="radio"
                        aria-checked={st.level === l.id}
                        title={l.hint}
                        onClick={() => setPerms(setGroupLevel(perms, g, l.id as Level))}
                        className={`border-l border-border px-3 py-2 text-sm first:border-l-0 ${st.level === l.id ? "bg-primary font-semibold text-white" : "bg-surface text-fg hover:bg-sunken"}`}
                      >
                        {l.label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
            <details className="border-t border-border pt-3">
              <summary className="cursor-pointer text-sm font-semibold text-primary">Fine-tune each screen (add, edit, delete one by one)</summary>
              <div className="mt-3"><PermGrid value={perms} onChange={setPerms} modules={fine} /></div>
            </details>
          </Card>

          <Card className="space-y-1">
            <Step n={4}>Special powers</Step>
            <p className="pb-2 text-sm text-muted">Extra actions that are off unless you switch them on. The PIN badge means the Hi-Sec PIN is asked every time.</p>
            {POWERS.map((p) => (
              <label key={p.key} className="flex items-start gap-3 border-t border-border py-3">
                <input type="checkbox" className="mt-1" checked={powerOn(perms, role, p.key)} onChange={(e) => setPerms(setPower(perms, p.key, e.target.checked))} />
                <span className="flex-1">
                  <span className="font-medium">{p.label}</span>{p.pin ? <span className="ml-2"><Badge tone="warn">PIN</Badge></span> : null}
                  <span className="block text-sm text-muted">{p.hint}</span>
                </span>
              </label>
            ))}
          </Card>
        </div>

        <aside className="min-w-[280px] max-w-[420px] flex-[1_1_320px] space-y-4 lg:sticky lg:top-4">
          <Card className="space-y-3 border-primary/40">
            <div className="text-xs font-bold tracking-wide text-primary">IN SHORT · LIVE SUMMARY</div>
            <h3 className="text-lg font-semibold">{firstName} can…</h3>
            <ul className="list-disc space-y-1 pl-5 text-sm">{summary.can.length ? summary.can.map((l) => <li key={l}>{l}</li>) : <li>Nothing yet</li>}</ul>
            <h3 className="text-lg font-semibold">{firstName} cannot…</h3>
            <ul className="list-disc space-y-1 pl-5 text-sm">{summary.cannot.length ? summary.cannot.map((l) => <li key={l}>{l}</li>) : <li>Nothing is held back</li>}</ul>
          </Card>
          {editing ? (
            <Card className="space-y-2">
              <h3 className="font-semibold">Other things about {firstName}</h3>
              <div className="flex justify-between text-sm"><span className="text-muted">Signed in now</span><b>{signedInOn || "No"}</b></div>
              <div className="flex flex-wrap gap-2 pt-1">
                {signedInOn && onSignOut ? <Button type="button" variant="secondary" onClick={onSignOut}>Sign out now</Button> : null}
                {settings?.user_signatures === true && row ? (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={async () => {
                      setErr("");
                      setNote("");
                      try {
                        await clearUserSignature({ data: { userId: row.id } });
                        setNote("This person's signature was cleared. Their documents use the company signature until they add a new one.");
                      } catch (e) {
                        setErr(e instanceof Error ? e.message : "Could not clear the signature");
                      }
                    }}
                  >
                    Clear signature
                  </Button>
                ) : null}
              </div>
            </Card>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

function Step({ n, children }: { n: number; children: string }) {
  return (
    <div className="flex items-center gap-2 text-base font-semibold">
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-sm font-bold text-white">{n}</span>
      {children}
    </div>
  );
}

