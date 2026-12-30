import { Badge, Card } from "@/components/ui";
import { LEVELS, ROLES, levelLabel, roleStart, type GroupState, type Level } from "@/lib/access-levels";

const TONE: Record<Level, "success" | "primary" | "muted" | "warn"> = { full: "success", work: "primary", view: "muted", none: "warn" };

function LevelBadge({ state }: { state: GroupState }) {
  return (
    <div className="[&>span]:whitespace-nowrap">
      <Badge tone={TONE[state.level]}>{levelLabel(state.level)}</Badge>
      {state.exceptions.length ? (
        <div className="mt-1 text-xs text-muted">
          except {state.exceptions.map((e) => `${e.label}: ${levelLabel(e.level)}`).join("; ")}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Fix 765: what each role starts with. Read from the program's own defaults (`defaultsForRole`), never typed by hand, so the table cannot drift from
 * what a new person really gets. Single screens that differ from the area's level are named under it.
 */
export function RolesTab() {
  const starts = ROLES.map((r) => ({ role: r, start: roleStart(r.id) }));
  const areas = starts[0].start.groups.map((g) => g.group);
  const powers = starts[0].start.powers.map((p) => p.power);
  return (
    <div className="space-y-5">
      <p className="max-w-3xl text-sm text-muted">
        A role is a <b className="text-fg">starting point</b> you pick when you add a person. It fills in the access levels below. You can then change any area for that person; the People list shows them as &ldquo;Custom&rdquo;.
      </p>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {ROLES.map((r) => (
          <Card key={r.id}>
            <Badge tone="primary">{r.label}</Badge>
            <p className="mt-2 text-sm text-muted">{r.blurb}</p>
          </Card>
        ))}
      </div>
      <Card className="overflow-x-auto p-0 md:p-0">
        <table className="w-full min-w-[820px] text-sm">
          <thead>
            <tr className="bg-sunken/60 text-left text-xs uppercase tracking-wide text-muted">
              <th className="px-5 py-3">Area</th>
              {ROLES.map((r) => <th key={r.id} className="px-3 py-3">{r.label}</th>)}
            </tr>
          </thead>
          <tbody>
            <tr><td colSpan={5} className="border-t border-border bg-sunken/40 px-5 py-2 text-xs font-semibold">What each role can open and do</td></tr>
            {areas.map((g, i) => (
              <tr key={g.id} className="border-t border-border align-top">
                <td className="px-5 py-3"><div className="font-medium">{g.label}</div><div className="text-xs text-muted">{g.hint}</div></td>
                {starts.map(({ role, start }) => <td key={role.id} className="px-3 py-3"><LevelBadge state={start.groups[i].state} /></td>)}
              </tr>
            ))}
            <tr><td colSpan={5} className="border-t border-border bg-sunken/40 px-5 py-2 text-xs font-semibold">Special powers each role starts with</td></tr>
            {powers.map((p, i) => (
              <tr key={p.key} className="border-t border-border">
                <td className="px-5 py-3 font-medium">{p.label}{p.pin ? <span className="ml-2"><Badge tone="warn">PIN</Badge></span> : null}</td>
                {starts.map(({ role, start }) => (
                  <td key={role.id} className="px-3 py-3">{start.powers[i].on ? <span className="font-semibold text-success">✓ Yes</span> : <span className="text-muted">No</span>}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <p className="max-w-3xl text-xs text-muted">
        Levels: {LEVELS.map((l) => `${l.label} – ${l.hint}`).join(" ")} This table is read only. Roles are fixed starting points that come with the program, so changing one never silently changes people who are already saved. The owner (Main PC) account is not a role and always has every power.
      </p>
    </div>
  );
}
