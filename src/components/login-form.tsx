import { useEffect, useState, type FormEvent } from "react";
import { enterBooks } from "@/lib/local-session";
import { DEFAULT_SOFTWARE_ICON, DEFAULT_SOFTWARE_NAME } from "@/lib/brand";
import { BrandFooter, usePublicBranding } from "@/components/brand-footer";
import { Alert, Badge, Button, Field, Input } from "@/components/ui";
import { OthersWarning, badgeTone, chooserRows, type ChooserRow } from "@/components/sign-out-chooser";
import { PendingCompanySetup } from "@/components/pending-company";
import { isSuperAdminUser } from "@/lib/super-admin";
import { DemoOnlyCreate } from "@/components/demo-only-create";

export function LoginForm({
  onEntered,
  companyChanged = "",
}: {
  onEntered?: () => void;
  companyChanged?: string;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [needNewPassword, setNeedNewPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState("");
  const [productName, setProductName] = useState(DEFAULT_SOFTWARE_NAME);
  const [companyName, setCompanyName] = useState("");
  const [mainPc, setMainPc] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [companies, setCompanies] = useState<{ id: string; name: string }[]>([]);
  // Fix 227: the company screen shows one card per company with its sign-in state.
  const [cards, setCards] = useState<ChooserRow[]>([]);
  const [switchUser, setSwitchUser] = useState("");
  const [switchPass, setSwitchPass] = useState("");
  const [switchWarn, setSwitchWarn] = useState<{ id: string; name: string; users: string[] } | null>(null);
  const [changedNote, setChangedNote] = useState("");
  const [pendingSetup, setPendingSetup] = useState(false);
  const [onlyDemo, setOnlyDemo] = useState(false);
  const [dup, setDup] = useState<{
    code: "idle" | "in-use";
    message: string;
    sessions: Array<{ ip: string; via: string; app: string; lastActive: string; status: string }>;
  } | null>(null);
  const branding = usePublicBranding();

  useEffect(() => {
    let live = true;
    void (async () => {
      const { readDesktopMeta } = await import("@/lib/lan-sql");
      const desktop = await readDesktopMeta();
      if (!live) return;
      if (desktop) return;
      void import("@electric-sql/pglite").catch(() => undefined);
      const db = await import("@/lib/local-db");
      const sql = await db.warmupBooks();
      if (!live) return;
      const rows = await sql.query<{ software_name?: string }>("select software_name from settings where id = 'company'");
      const name = String(rows[0]?.software_name || "").trim();
      if (live && name) setProductName(name);
    })().catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const finishEnter = async (desktop: boolean) => {
    setHint("Preparing books…");
    const db = await import("@/lib/local-db");
    await db.warmupBooks();
    await Promise.race([
      db.booksReady().catch(() => undefined),
      new Promise<void>((resolve) => {
        setTimeout(resolve, 8000);
      }),
    ]);
    if (desktop) {
      try {
        // Fix 119: asked through the books action (a staff PC sends no SQL of its own while the main PC runs every action).
        const { getMe } = await import("@/lib/server/masters");
        const me = await getMe();
        const name = String((me.settings as { software_name?: string } | null)?.software_name || "").trim();
        if (name) setProductName(name);
      } catch {
        /* keep the default name */
      }
    }
    if (onEntered) onEntered();
    else enterBooks();
  };

  const beginSignIn = (force: boolean) => {
    setError("");
    setDup(null);
    setPendingSetup(false);
    setBusy(true);
    setHint("Signing in…");
    void (async () => {
      const flow = await import("@/lib/office-sign-in");
      const superAdmin = isSuperAdminUser(username);
      const { staff, desktop } = await flow.signInThenWarm(username, password, force ? { force: true } : undefined);
      setDup(null);
      try {
        if (!superAdmin) {
          localStorage.setItem("sjmr.last-user", username.trim());
          // A staff sign-in never keeps a SuperAdmin session left in this window.
          sessionStorage.removeItem("sjmr.superadmin-session");
        } else {
          localStorage.removeItem("sjmr.last-user");
        }
      } catch {
        /* ignore */
      }
      if (staff.must_change_password) {
        setNeedNewPassword(true);
        setBusy(false);
        setHint("");
        return;
      }
      await finishEnter(desktop);
    })().catch((err) => {
      if (err && typeof err === "object" && (err as { name?: string }).name === "DuplicateSignInError") {
        const row = err as {
          code: "idle" | "in-use";
          message: string;
          sessions?: Array<{ ip: string; via: string; app: string; lastActive: string; status: string }>;
        };
        setDup({ code: row.code, message: row.message, sessions: Array.isArray(row.sessions) ? row.sessions : [] });
        setBusy(false);
        setHint("");
        return;
      }
      void import("@/lib/office-sign-in").then(async (flow) => {
        const message = flow.mapOfficeReachError(err, mainPc ? "server" : "office");
        setError(message);
        const { officeLicense } = await import("@/lib/license-status");
        setPendingSetup(Boolean(officeLicense()) && message.startsWith("A new company is being set up"));
        setBusy(false);
        setHint("");
      });
    });
  };

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setError("");
    setPendingSetup(false);
    if (needNewPassword) {
      if (newPassword.length < 4) {
        setError("Password must be at least 4 characters");
        return;
      }
      if (username.trim().toLowerCase() === "admin" && newPassword === "admin") {
        setError("Choose a password that is not the default");
        return;
      }
      if (newPassword !== confirmPassword) {
        setError("New password and confirmation do not match");
        return;
      }
      setBusy(true);
      void (async () => {
        const auth = await import("@/lib/local-auth");
        await auth.changeOwnPassword(password, newPassword);
        await finishEnter(true);
      })().catch((err) => {
        setError(err instanceof Error ? err.message : "Could not change password");
        setBusy(false);
      });
      return;
    }
    if (!username.trim()) {
      setError("Username is required");
      return;
    }
    if (!password) {
      setError("Password is required");
      return;
    }
    beginSignIn(false);
  };

  useEffect(() => {
    let live = true;
    try {
      if (sessionStorage.getItem("sjmr.forced-signout") === "1") {
        const why = sessionStorage.getItem("sjmr.forced-signout-why") || "";
        sessionStorage.removeItem("sjmr.forced-signout");
        sessionStorage.removeItem("sjmr.forced-signout-why");
        setChangedNote(why || "You were signed out by the administrator.");
      } else if (sessionStorage.getItem("sjmr.company-changed") === "1") {
        sessionStorage.removeItem("sjmr.company-changed");
        setChangedNote("The company was changed. Sign in again.");
      }
    } catch {
      /* ignore */
    }
    void (async () => {
      const { booksStatus } = await import("@/lib/lan-sql");
      const status = await booksStatus();
      if (live && status?.companyName) setCompanyName(status.companyName);
      const { officeLicense } = await import("@/lib/license-status");
      if (live) setMainPc(Boolean(officeLicense()));
    })().catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  // Sign-in screen "Create new company": only while every company on this PC is a demo company (main PC only).
  useEffect(() => {
    if (!mainPc) return;
    let live = true;
    void import("@/lib/companies").then(async (C) => { const list = await C.listCompanies(); if (live) setOnlyDemo(C.onlyDemoCompanies(list)); }).catch(() => undefined);
    return () => { live = false; };
  }, [mainPc, changedNote]);

  const openSwitch = () => {
    setError("");
    setSwitching(true);
    void (async () => {
      const { listCompanies } = await import("@/lib/companies");
      const list = await listCompanies();
      setCompanies((list.companies || []).map((row) => ({ id: row.id, name: row.name })));
      setCards(chooserRows(list, ""));
      const active = (list.companies || []).find((row) => row.id === list.active);
      if (active?.name) setCompanyName(active.name);
    })().catch((err) => {
      setError(err instanceof Error ? err.message : "Could not list companies");
      setSwitching(false);
    });
  };

  const submitSwitch = (target: string, sure = false) => {
    setError("");
    setSwitchWarn(null);
    if (!target) {
      setError("Choose a company");
      return;
    }
    if (!switchUser.trim() || !switchPass) {
      setError("Admin username and password are required");
      return;
    }
    setBusy(true);
    void (async () => {
      const { listCompanies, openCompanyOnServer, otherUsers } = await import("@/lib/companies");
      if (!sure) {
        // Fix 915: who works in the open company on another PC or phone (this PC itself is at the sign-in screen)
        const users = otherUsers(await listCompanies(), "main PC");
        if (users.length) { setSwitchWarn({ id: target, name: companies.find((row) => row.id === target)?.name || "this company", users }); return; }
      }
      await openCompanyOnServer({ id: target, username: switchUser.trim(), password: switchPass });
      const { announceCompanySwitch } = await import("@/lib/remember-signin");
      announceCompanySwitch();
      const chosen = companies.find((row) => row.id === target);
      if (chosen?.name) setCompanyName(chosen.name);
      setChangedNote("The company was changed. Sign in again.");
      setSwitching(false);
      setSwitchPass("");
      // Fix 915: a card that says "Signed in" opens the company without a second sign-in
      const { restoreRememberedSignIn } = await import("@/lib/restore-signin");
      if (await restoreRememberedSignIn()) {
        if (onEntered) onEntered();
        else enterBooks();
      }
    })().catch((err) => {
      setError(err instanceof Error ? err.message : "Could not switch company");
    }).finally(() => setBusy(false));
  };

  const buttonLabel = busy
    ? hint || "Signing in…"
    : needNewPassword
      ? "Save password and continue"
      : "Sign in";

  return (
    <main className="grid min-h-dvh place-items-center bg-bg px-4 py-10">
      <div className={mainPc && switching && !needNewPassword ? "w-full max-w-3xl" : "w-full max-w-md"}>
        <div className="mb-8 text-center">
          <img src={DEFAULT_SOFTWARE_ICON} alt="" className="mx-auto mb-4 h-16 w-16 object-contain" />
          <h1 className="font-display text-3xl font-semibold text-fg">{productName}</h1>
          {companyName ? <p className="mt-2 text-sm font-medium text-fg">{companyName}</p> : null}
          <p className="mt-1 text-sm text-muted">Community edition · Office LAN, up to 5 devices</p>
        </div>
        <div className="rounded-xl border border-border bg-surface p-6 shadow-[0_8px_30px_rgba(20,32,43,0.06)]">
          {(companyChanged || changedNote) ? <div className="mb-3"><Alert tone="warn">{companyChanged || changedNote}</Alert></div> : null}
          {mainPc && !needNewPassword ? (
            <div className="mb-4 space-y-3">
              {switching ? (
                <>
                  <h2 className="font-display text-xl font-semibold">Choose a company</h2>
                  <p className="rounded-lg border border-border bg-sunken p-3 text-sm text-muted">
                    To open another company, enter the administrator user and password of the company that is open now{companyName ? ` (${companyName})` : ""}. It is needed once for this page. A company marked &quot;Signed in&quot; then opens without another sign-in.
                  </p>
                  {error ? <Alert tone="danger">{error}</Alert> : null}
                  {switchWarn ? <OthersWarning name={switchWarn.name} users={switchWarn.users} onYes={() => submitSwitch(switchWarn.id, true)} onNo={() => setSwitchWarn(null)} /> : null}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Admin username">
                      <Input value={switchUser} onChange={(e) => setSwitchUser(e.target.value)} autoComplete="off" />
                    </Field>
                    <Field label="Password">
                      <Input type="password" value={switchPass} onChange={(e) => setSwitchPass(e.target.value)} autoComplete="off" />
                    </Field>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2" data-company-cards="">
                    {cards.map(({ row, current, status }) => (
                      <div key={row.id} className="rounded-xl border border-border p-4" data-chooser-card={current ? "current" : status.kind}>
                        <div className="font-semibold">{row.name}</div>
                        <div className="text-xs text-muted">{[row.country, row.demo ? "demo" : ""].filter(Boolean).join(" · ")}{current ? " · open now" : ""}</div>
                        <div className="mt-2">
                          <Badge tone={current ? "warn" : badgeTone(status.kind, false)}>{current ? "Login needed" : status.label}</Badge>
                        </div>
                        <div className="mt-2">
                          {current ? (
                            <Button type="button" variant="secondary" disabled={busy} onClick={() => setSwitching(false)}>Sign in here</Button>
                          ) : (
                            <Button type="button" variant={status.kind === "remembered" ? "primary" : "secondary"} disabled={busy} onClick={() => submitSwitch(row.id)}>Open</Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <Button type="button" variant="secondary" disabled={busy} onClick={() => setSwitching(false)}>Back to sign in</Button>
                  </div>
                </>
              ) : (
                <div className="flex flex-wrap items-start gap-4">
                  <button type="button" className="text-sm text-primary underline" onClick={openSwitch}>Switch company</button>
                  {onlyDemo ? <DemoOnlyCreate companyName={companyName} onCreated={(name) => { setCompanyName(name); setChangedNote(`${name} was created and is open. Sign in again.`); }} /> : null}
                </div>
              )}
            </div>
          ) : null}
          <form onSubmit={onSubmit} className={mainPc && switching && !needNewPassword ? "hidden" : "space-y-3"} autoComplete="off">
            {needNewPassword ? (
              <>
                <Alert tone="warn">Set a new administrator password before opening the books. The default password cannot stay in use.</Alert>
                <Field label="New password">
                  <Input
                    id="new-password"
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    autoComplete="new-password"
                    autoFocus
                  />
                </Field>
                <Field label="Confirm password">
                  <Input
                    id="confirm-password"
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                  />
                </Field>
              </>
            ) : (
              <>
                <Field label="Username">
                  <Input
                    id="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    autoComplete="off"
                    name="sjmr-user"
                    autoFocus
                  />
                </Field>
                <Field label="Password">
                  <Input
                    id="password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                  />
                </Field>
              </>
            )}
            {dup ? (
              <Alert tone="warn">
                <div>{dup.message}</div>
                <table className="mt-2 w-full text-left text-xs">
                  <thead>
                    <tr>
                      <th className="pr-2 font-medium">IP</th>
                      <th className="pr-2 font-medium">Platform</th>
                      <th className="pr-2 font-medium">Last activity</th>
                      <th className="font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dup.sessions.map((row, index) => (
                      <tr key={`${row.ip}-${index}`}>
                        <td className="pr-2">{row.ip}</td>
                        <td className="pr-2">{row.app}</td>
                        <td className="pr-2">{row.lastActive ? new Date(row.lastActive).toLocaleString() : ""}</td>
                        <td>{row.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {dup.code === "idle" ? (
                  <div className="mt-2 flex gap-2">
                    <Button type="button" disabled={busy} onClick={() => beginSignIn(true)}>Yes, sign out that computer</Button>
                    <Button type="button" variant="secondary" disabled={busy} onClick={() => setDup(null)}>No</Button>
                  </div>
                ) : (
                  <div className="mt-2">
                    <Button type="button" variant="secondary" onClick={() => setDup(null)}>OK</Button>
                  </div>
                )}
              </Alert>
            ) : null}
            {error && <Alert tone={/signed in on the main PC|already signed in on another computer/i.test(error) ? "warn" : "danger"}>{error}</Alert>}
            {pendingSetup ? <PendingCompanySetup name={companyName} /> : null}
            <Button type="submit" className="w-full" disabled={busy}>
              {buttonLabel}
            </Button>
          </form>
        </div>
        <BrandFooter productName={productName} branding={branding} />
      </div>
    </main>
  );
}
