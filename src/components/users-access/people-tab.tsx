import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Badge, Button } from "@/components/ui";
import { useApp } from "@/lib/use-app";
import { listStaff } from "@/lib/server/masters";
import { formatPcTime, usePcTimeZone } from "@/lib/pc-time";
import { signOutDevice, useNetInfo, type OnlineUser } from "@/lib/net-info";
import {
  diffFromRole,
  filterPeople,
  initials,
  peopleCounts,
  powerOn,
  roleLabel,
  type PeopleFilter,
  type StaffRow,
} from "@/lib/access-levels";
import { parsePermissions, defaultsForRole } from "@/lib/permissions";
import { PersonPanel } from "@/components/users-access/person-panel";

const ROLE_TONE: Record<string, "primary" | "success" | "warn" | "muted"> = { ADMIN: "primary", ACCOUNTANT: "success", SALES: "warn", VIEWER: "muted" };

function permsOf(row: StaffRow) {
  const saved = parsePermissions(row.permissions);
  return saved.invoices ? saved : defaultsForRole(row.role);
}

/**
 * Fix 765: the people list. Everyone who can sign in, their role, whether they differ from it ("Custom"), who can delete (with the PIN) and
 * where they are signed in. A person opens in the editor (PersonPanel) on the same page.
 */
export function PeopleTab() {
  const { can, staff } = useApp();
  const isAdmin = staff?.role === "ADMIN" || staff?.role === "SUPERADMIN";
  const canEdit = isAdmin && can("users", "edit");
  const list = useQuery({ queryKey: ["staff"], queryFn: () => listStaff() });
  const { info, reload } = useNetInfo(20000);
  const zone = usePcTimeZone();
  const [mode, setMode] = useState<"list" | "new" | string>("list");
  const [filter, setFilter] = useState<PeopleFilter>("all");
  const [q, setQ] = useState("");
  const [ok, setOk] = useState("");
  const [err, setErr] = useState("");

  const rows = useMemo<StaffRow[]>(() => (list.data || []) as StaffRow[], [list.data]);
  const counts = useMemo(() => peopleCounts(rows), [rows]);
  const shown = useMemo(() => filterPeople(rows, filter, q), [rows, filter, q]);
  const diffs = useMemo(() => new Map(rows.map((r) => [r.id, diffFromRole(permsOf(r), r.role)])), [rows]);
  const online = useMemo(() => {
    const byUser = new Map<string, OnlineUser>();
    for (const o of info?.online || []) {
      const key = String(o.username || "").toLowerCase();
      if (key && !byUser.has(key)) byUser.set(key, o);
    }
    return byUser;
  }, [info?.online]);
  const lastLogin = useMemo(() => {
    const out = new Map<string, string>();
    for (const l of info?.log || []) {
      const key = String(l.user || "").toLowerCase();
      if (key && l.at && !out.has(key)) out.set(key, l.at);
    }
    return out;
  }, [info?.log]);

  const where = (o?: OnlineUser) => (o ? `${o.via || "Signed in"}${o.ip ? ` · ${o.ip}` : ""}` : "");
  const lastText = (r: StaffRow) => {
    const o = online.get((r.username || "").toLowerCase());
    if (o) return `Now · ${where(o)}`;
    const at = lastLogin.get((r.username || "").toLowerCase());
    return at ? formatPcTime(at, info?.timeZone || zone) : "—";
  };

  const editRow = mode !== "list" && mode !== "new" ? rows.find((r) => r.id === mode) || null : null;
  if (mode === "new" || (mode !== "list" && editRow)) {
    const o = editRow ? online.get((editRow.username || "").toLowerCase()) : undefined;
    return (
      <PersonPanel
        key={mode}
        row={mode === "new" ? null : editRow}
        signedInOn={o ? where(o) : undefined}
        onSignOut={o?.seatId ? () => {
          if (!window.confirm("Sign this device out?")) return;
          void signOutDevice(o.seatId || "").then(() => { setOk("Signed out"); return reload(); }).catch((e) => setErr(e instanceof Error ? e.message : "Could not sign that device out"));
        } : undefined}
        onClose={() => setMode("list")}
        onSaved={(message) => {
          setOk(message);
          setErr("");
          setMode("list");
          void list.refetch();
        }}
      />
    );
  }

  const chips: { id: PeopleFilter; label: string; n: number }[] = [
    { id: "all", label: "All", n: counts.all },
    { id: "ADMIN", label: "Administrators", n: counts.ADMIN },
    { id: "ACCOUNTANT", label: "Accountants", n: counts.ACCOUNTANT },
    { id: "SALES", label: "Sales", n: counts.SALES },
    { id: "VIEWER", label: "Viewers", n: counts.VIEWER },
    { id: "off", label: "Switched off", n: counts.off },
  ];
  const canDelete = rows.filter((r) => powerOn(permsOf(r), r.role, "hiSec") || r.role === "ADMIN").length;
  const custom = rows.filter((r) => (diffs.get(r.id)?.count || 0) > 0).length;
  const signedIn = rows.filter((r) => online.has((r.username || "").toLowerCase())).length;

  return (
    <div className="space-y-5">
      {ok ? <Alert tone="success">{ok}</Alert> : null}
      {err ? <Alert tone="danger">{err}</Alert> : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid flex-1 grid-cols-2 gap-3 lg:grid-cols-4">
          <Tile n={counts.all} label="People who can sign in" />
          <Tile n={info ? signedIn : "—"} label="Signed in right now" tone="text-success" />
          <Tile n={canDelete} label="Can delete records (PIN)" />
          <Tile n={custom} label="Have custom access" tone="text-warn" />
        </div>
        {canEdit ? <Button type="button" onClick={() => setMode("new")}>+ Add person</Button> : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label="Search by name or username"
          placeholder="Search by name or username"
          className="min-h-11 w-full max-w-sm rounded-lg border border-border bg-surface px-3 text-sm"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {chips.map((c) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={filter === c.id}
            onClick={() => setFilter(c.id)}
            className={`rounded-full border px-3 py-1.5 text-sm ${filter === c.id ? "border-primary bg-primary font-semibold text-white" : "border-border bg-surface text-fg"}`}
          >
            {c.label} {c.n}
          </button>
        ))}
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-surface">
        <div className="hidden grid-cols-[minmax(200px,2fr)_130px_minmax(130px,1.3fr)_110px_minmax(150px,1.5fr)_70px] gap-3 bg-sunken/60 px-5 py-3 text-xs font-semibold uppercase tracking-wide text-muted md:grid">
          <div>Person</div><div>Role</div><div>Access</div><div>Delete records</div><div>Last signed in</div><div />
        </div>
        {shown.length === 0 ? <p className="p-5 text-sm text-muted">{list.isPending ? "Loading…" : "Nobody matches."}</p> : null}
        {shown.map((r) => {
          const d = diffs.get(r.id)?.count || 0;
          const del = r.role === "ADMIN" || powerOn(permsOf(r), r.role, "hiSec");
          const on = online.has((r.username || "").toLowerCase());
          return (
            <div key={r.id} className={`grid grid-cols-1 items-center gap-2 border-t border-border px-5 py-3 md:grid-cols-[minmax(200px,2fr)_130px_minmax(130px,1.3fr)_110px_minmax(150px,1.5fr)_70px] md:gap-3 ${r.is_active ? "" : "opacity-70"}`}>
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-bold text-primary" aria-hidden="true">{initials(r.name)}</div>
                <div className="min-w-0"><div className="truncate font-semibold">{r.name}</div><div className="truncate text-sm text-muted">{r.username || r.email || "—"}</div></div>
              </div>
              <div><Badge tone={ROLE_TONE[r.role] || "muted"}>{roleLabel(r.role)}</Badge></div>
              <div className="text-sm">{d > 0 ? <><Badge tone="warn">Custom</Badge> <span className="text-muted">{d} {d === 1 ? "change" : "changes"}</span></> : <span className="text-muted">Role default</span>}</div>
              <div className="text-sm">{del ? "With PIN" : <span className="text-muted">No</span>}</div>
              <div className="text-sm">{r.is_active ? <>{on ? <span className="mr-1 text-success" aria-hidden="true">●</span> : null}{lastText(r)}</> : <Badge>Switched off</Badge>}</div>
              <div className="md:text-right">{canEdit ? <button type="button" className="text-sm font-semibold text-primary" aria-label={`Edit ${r.name}`} onClick={() => setMode(r.id)}>Edit</button> : null}</div>
            </div>
          );
        })}
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <p className="rounded-xl bg-primary/10 p-4 text-sm">A person who is switched off keeps their history; they just cannot sign in.</p>
        <p className="rounded-xl border border-border bg-surface p-4 text-sm"><b>Who may open this area:</b> Administrators can change it. Accountants can look at it but not change it. Sales and Viewers do not see it.</p>
      </div>
      {!isAdmin ? <p className="text-sm text-muted">Only the administrator can add or edit people.</p> : null}
    </div>
  );
}

function Tile({ n, label, tone }: { n: number | string; label: string; tone?: string }) {
  return (
    <div className="rounded-xl border border-border bg-surface px-5 py-4">
      <div className={`text-3xl font-bold ${tone || ""}`}>{n}</div>
      <div className="text-sm text-muted">{label}</div>
    </div>
  );
}
