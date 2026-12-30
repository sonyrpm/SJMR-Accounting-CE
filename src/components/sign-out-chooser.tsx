// Fix 227: pressing Sign out in the software shows the companies instead of throwing every company's sign-in away.
// The administrator's own sign-in is still active here, so a company can be opened with no password. Only the company that is
// left is signed out; every other company keeps the sign-in this window remembers for it (Network > Remember sign-in).
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Alert, Badge, Button } from "@/components/ui";
import { companyStatus, readRemembered, type CompanyStatus } from "@/lib/remember-signin";
import { engineMark, otherUsers, type CompanyList, type CompanyRow } from "@/lib/companies";

export type ChooserRow = { row: CompanyRow; current: boolean; status: CompanyStatus };

/** One card per company: this one (will be signed out), signed in (opens with no login) or login needed. */
export function chooserRows(list: CompanyList, userName: string, now = Date.now()): ChooserRow[] {
  const active = String(list.active || "");
  return (list.companies || []).map((row) => ({
    row,
    current: row.id === active,
    status: companyStatus({
      id: row.id,
      active,
      userName,
      remember: list.remember,
      remembered: readRemembered(row.id, now),
      parked: list.parked?.[row.id],
      now,
    }),
  }));
}

/** Badge colour of a card: red = this company (will be signed out), green = signed in, amber = login needed. */
export function badgeTone(kind: CompanyStatus["kind"], current: boolean): "danger" | "success" | "warn" {
  if (current) return "danger";
  return kind === "remembered" ? "success" : "warn";
}

/** Fix 915: a company switch signs out everybody else; shown on the sign-out window and on the sign-in screen. */
export function OthersWarning({ name, users, onYes, onNo }: { name: string; users: string[]; onYes: () => void; onNo: () => void }) {
  return (
    <Alert tone="warn">
      <p><strong>{users.join(", ")}</strong> {users.length === 1 ? "is" : "are"} signed in now. Opening {name} signs them out, and what they have not saved is lost.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" onClick={onYes}>Switch anyway</Button>
        <Button type="button" variant="secondary" onClick={onNo}>Cancel</Button>
      </div>
    </Alert>
  );
}

export function SignOutChooser({
  currentName,
  userName,
  onCancel,
  onJustSignOut,
  onSignOutAll,
  onOpen,
}: {
  currentName: string;
  userName: string;
  onCancel: () => void;
  onJustSignOut: () => void;
  onSignOutAll: () => void;
  onOpen: (id: string) => Promise<void>;
}) {
  const [rows, setRows] = useState<ChooserRow[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [warn, setWarn] = useState<{ row: CompanyRow; users: string[] } | null>(null);

  const open = (row: CompanyRow) => {
    setWarn(null);
    setError("");
    setBusy(row.id);
    void onOpen(row.id).catch((err) => {
      setError(err instanceof Error ? err.message : "Could not open the company");
      setBusy("");
    });
  };
  /** Fix 915: as on the Companies screen, first who else works in this company now. */
  const ask = (row: CompanyRow) => {
    setError("");
    setBusy(row.id);
    void import("@/lib/companies").then((m) => m.listCompanies()).then((list) => {
      const users = otherUsers(list);
      setBusy("");
      if (users.length) setWarn({ row, users });
      else open(row);
    }).catch(() => open(row));
  };

  useEffect(() => {
    let live = true;
    void import("@/lib/companies")
      .then((m) => m.listCompanies())
      .then((list) => {
        if (live) setRows(chooserRows(list, userName));
      })
      .catch((err) => {
        if (live) setError(err instanceof Error ? err.message : "Could not list the companies");
      });
    return () => {
      live = false;
    };
  }, [userName]);

  // The top bar uses backdrop-blur, which makes it the container of every fixed child: the dialog must live on the page body.
  const dialog = (
    <div className="fixed inset-0 z-[95] grid place-items-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-label="Sign out" data-signout-chooser="">
      <div className="max-h-[90vh] w-full max-w-3xl overflow-auto rounded-xl border border-border bg-surface p-6 shadow-xl">
        <h2 className="font-display text-xl font-semibold">Sign out of {currentName || "this company"}</h2>
        <p className="mt-1 text-sm text-muted">Your other companies stay signed in. Choose where to go next.</p>
        {error ? <div className="mt-3"><Alert tone="danger">{error}</Alert></div> : null}
        {warn ? <div className="mt-3"><OthersWarning name={warn.row.name} users={warn.users} onYes={() => open(warn.row)} onNo={() => setWarn(null)} /></div> : null}
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {(rows || []).map(({ row, current, status }) => (
            <div key={row.id} className={`rounded-xl border p-4 ${current ? "border-danger/60" : "border-border"}`} data-chooser-card={current ? "current" : status.kind}>
              <div className="font-semibold">{row.name}</div>
              <div className="text-xs text-muted">{[row.country, row.demo ? "demo" : ""].filter(Boolean).join(" · ")}</div>
              <div className="mt-2">
                <Badge tone={badgeTone(status.kind, current)}>{current ? "This company: will be signed out" : status.label}</Badge>
                <span className="ml-2" title={engineMark(row).title} data-company-engine={engineMark(row).code}><Badge tone={row.engine === "native" ? "success" : "muted"}>{engineMark(row).code}</Badge></span>
              </div>
              {current ? (
                <p className="mt-1 text-xs text-muted">Next time it will ask for the password</p>
              ) : (
                <div className="mt-2">
                  <Button
                    type="button"
                    variant={status.kind === "remembered" ? "primary" : "secondary"}
                    disabled={Boolean(busy)}
                    onClick={() => ask(row)}
                  >
                    {busy === row.id ? "Opening…" : "Open"}
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={onJustSignOut}>
            Just sign out of {currentName || "this company"} (show its sign-in)
          </Button>
          <div className="flex gap-4 text-sm">
            <button type="button" className="text-primary underline" disabled={Boolean(busy)} onClick={onSignOutAll}>Sign out of ALL companies</button>
            <button type="button" className="text-primary underline" disabled={Boolean(busy)} onClick={onCancel}>Cancel</button>
          </div>
        </div>
      </div>
    </div>
  );
  return typeof document !== "undefined" ? createPortal(dialog, document.body) : dialog;
}
