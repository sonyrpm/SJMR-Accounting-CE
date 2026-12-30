import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Alert, Badge, Card } from "@/components/ui";
import { useApp } from "@/lib/use-app";
import { saveSettings } from "@/lib/server/masters";
import { EXPORT_SCREENS, parseFlagMap } from "@/lib/module-flags";

/**
 * Fix 765: every company switch that gives people extra powers or takes them away, in one place, each saying who it affects.
 * The two an Administrator controls are saved at once (same fields as before: smart_party_lists, user_signatures). The others belong to the
 * software provider / Developer and are shown read-only, so an Administrator can see how the company is set up.
 */
function Row({ title, who, children, control, locked, last }: { title: string; who: string; children: ReactNode; control: ReactNode; locked?: boolean; last?: boolean }) {
  return (
    <div className={`flex items-start gap-3 py-4 ${last ? "" : "border-b border-border"}`}>
      <div className="pt-0.5">{control}</div>
      <div className="flex-1">
        <div className="font-medium">
          {title} <Badge tone="primary">{who}</Badge> {locked ? <Badge>Locked</Badge> : null}
        </div>
        <div className="mt-0.5 text-sm text-muted">{children}</div>
      </div>
    </div>
  );
}

export function SwitchesTab() {
  const { settings, staff, refresh } = useApp();
  const isSuper = staff?.role === "SUPERADMIN";
  const isAdmin = staff?.role === "ADMIN" || isSuper;
  const [busy, setBusy] = useState("");
  // the switch shows the new value at once; the settings reload then confirms it (a refused save puts it back)
  const [over, setOver] = useState<Record<string, boolean>>({});
  const [ok, setOk] = useState("");
  const [err, setErr] = useState("");
  const s = (settings || {}) as Record<string, unknown>;

  const smart = over.smart_party_lists ?? s.smart_party_lists !== false;
  const signatures = over.user_signatures ?? s.user_signatures === true;
  const lockedEdit = s.admin_locked_edit_enabled === true;
  const journals = s.admin_journal_edit_enabled !== false;
  const hideDelete = s.hide_delete_buttons === true;
  const whatsapp = s.wa_user_enabled !== false;
  const excel = parseFlagMap(s.export_admin_flags as string | null | undefined);
  const excelOn = EXPORT_SCREENS.filter((m) => excel[m.key] === true).length;

  const save = async (key: string, value: boolean, label: string) => {
    setErr("");
    setOk("");
    setBusy(key);
    setOver((o) => ({ ...o, [key]: value }));
    try {
      await saveSettings({ data: { [key]: value } });
      await refresh();
      setOk(`${label}: ${value ? "on" : "off"}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save");
    } finally {
      setOver((o) => {
        const { [key]: _gone, ...rest } = o;
        return rest;
      });
      setBusy("");
    }
  };

  const box = (key: string, on: boolean, label: string, enabled: boolean) => (
    <input type="checkbox" aria-label={label} checked={on} disabled={!enabled || busy === key} onChange={(e) => void save(key, e.target.checked, label)} />
  );
  const locked = (on: boolean, label: string) => <input type="checkbox" aria-label={label} checked={on} disabled readOnly />;

  return (
    <div className="space-y-5">
      <p className="max-w-3xl text-sm text-muted">
        Company switches give a group of people extra powers or take them away. Each switch says <b className="text-fg">who it affects</b>. The two you control save at once.
      </p>
      {ok ? <Alert tone="success">{ok}</Alert> : null}
      {err ? <Alert tone="danger">{err}</Alert> : null}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="self-start">
          <h2 className="text-lg font-semibold">Switches you control</h2>
          <p className="text-sm text-muted">{isAdmin ? "You are an Administrator, so you can change these." : "Only an Administrator can change these."}</p>
          <Row title="Smart name lists" who="All users" control={box("smart_party_lists", smart, "Smart name lists", isAdmin)}>
            A new invoice shows customers that already have invoices, latest first. Receipts show only people with a balance. The balance sits beside the name. Each person can also be switched off under People › Special powers; both must be on.
          </Row>
          <Row title="Own signature on documents" who="All users" control={box("user_signatures", signatures, "Own signature on documents", isAdmin)}>
            Each person adds a personal signature from &ldquo;My signature&rdquo; at the top. A document prints the signature of the person who created it; without one it prints the company signature. Receipts and payment vouchers are stricter: made by someone with no personal signature, they print no signature picture, only the Authorized signature line.
          </Row>
          <Row title="Dashboard cards by role" who="By role" control={<span className="inline-block w-[13px]" />} last>
            Choose which role sees each card and panel on the dashboard. The Administrator and the Main PC always see everything.{" "}
            <Link to="/dashboard-settings" className="font-medium text-primary">Open Dashboard settings ›</Link>
          </Row>
        </Card>

      </div>
    </div>
  );
}
