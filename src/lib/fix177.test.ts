import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { companyStatus, forgetAllRemembered, readRemembered, saveRemembered, timeLeftLabel, type Remembered } from "./remember-signin.ts";
import { restoreRememberedSignIn } from "./restore-signin.ts";
import { netSessionId } from "./local-auth.ts";
import { clearLocalUser, peekLocalUser } from "./local-session.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const HOUR = 3600000;
const user = { id: "u1", displayName: "Ada", primaryEmail: null, profileImageUrl: null, isDevFallback: false };

function entry(until: number): Remembered {
  return { user, net: "x".repeat(24), until, savedAt: 0 };
}

test("status: the open company, a remembered company, a company that needs login", () => {
  const now = 1_000_000;
  const open = companyStatus({ id: "A", active: "A", userName: "Ada", remember: { enabled: true, hours: 12 }, remembered: null, parked: undefined, now });
  assert.equal(open.kind, "open");
  assert.match(open.detail, /Signed in as Ada/);

  const parked = { until: new Date(now + 8 * HOUR + 10 * 60000).toISOString(), users: ["Ada"] };
  const back = companyStatus({ id: "B", active: "A", userName: "Ada", remember: { enabled: true, hours: 12 }, remembered: entry(now + 9 * HOUR), parked, now });
  assert.equal(back.kind, "remembered");
  assert.match(back.label, /8 h 10 min left/);
  assert.match(back.detail, /Opens as Ada with no login/);

  // the earlier end wins
  const near = companyStatus({ id: "B", active: "A", userName: "", remember: { enabled: true }, remembered: entry(now + 2 * HOUR), parked, now });
  assert.match(near.label, /2 h left/);

  // not remembered by this window, not parked by the main PC, expired, or the feature is off: login needed
  assert.equal(companyStatus({ id: "B", active: "A", userName: "", remember: { enabled: true }, remembered: null, parked, now }).kind, "login");
  assert.equal(companyStatus({ id: "B", active: "A", userName: "", remember: { enabled: true }, remembered: entry(now + HOUR), parked: undefined, now }).kind, "login");
  assert.equal(companyStatus({ id: "B", active: "A", userName: "", remember: { enabled: true }, remembered: entry(now - 1), parked, now }).kind, "login");
  assert.equal(companyStatus({ id: "B", active: "A", userName: "", remember: { enabled: false }, remembered: entry(now + HOUR), parked, now }).kind, "login");
  assert.equal(companyStatus({ id: "B", active: "A", userName: "", remember: { enabled: true }, remembered: entry(now + HOUR), parked: { until: new Date(now - 1).toISOString() }, now }).kind, "login");
});

test("time left wording", () => {
  assert.equal(timeLeftLabel(0), "expired");
  assert.equal(timeLeftLabel(30_000), "less than a minute left");
  assert.equal(timeLeftLabel(45 * 60000), "45 min left");
  assert.equal(timeLeftLabel(3 * HOUR), "3 h left");
  assert.equal(timeLeftLabel(3 * HOUR + 5 * 60000), "3 h 5 min left");
});

test("wiring: switch saves the sign-in, closes child windows, login restores it, sign out forgets it", () => {
  const companies = read("../routes/_authed/companies.tsx");
  assert.match(companies, /saveRemembered\(leaving, peekLocalUser\(\), netSessionId\(\)/);
  assert.match(companies, /announceCompanySwitch\(\)/);
  // the announcement comes after the main PC accepted the switch, so a refused switch never closes a child window
  assert.ok(companies.indexOf("await openCompanyOnServer({ id, username") < companies.indexOf("announceCompanySwitch();"));
  assert.match(companies, /data-company-status=/);
  assert.match(companies, /Forget sign-in/);
  // the warning for other signed-in users comes before the switch and offers Cancel
  assert.match(companies, /Other users are signed in/);
  assert.match(companies, /onClick=\{\(\) => askOpen\(row\)\}/);
  assert.match(companies, /Switch anyway/);

  const login = read("../routes/login.tsx");
  assert.match(login, /restoreRememberedSignIn\(\)/);
  assert.match(login, /companyChanged === COMPANY_CHANGED_TEXT/);

  const restore = read("./restore-signin.ts");
  assert.match(restore, /\/__desktop\/heartbeat/);
  assert.match(restore, /body\.ok !== true \|\| body\.signedOut/);
  assert.match(restore, /if \(body\.companyChanged\)/);

  const shell = read("../components/app-shell.tsx");
  assert.match(shell, /forgetAllRemembered\(\)/);
  assert.match(shell, /listenCompanySwitch\(/);
  // the poll every 25 seconds stays as the fallback
  assert.match(shell, /window\.setInterval\(tick, 25000\)/);

  // Fix 765: the "Remember sign-in" setting moved from Network to Users & access > Sign-in & PIN
  const network = read("../components/users-access/signin-panel.tsx");
  assert.match(network, /Remember sign-in when switching companies/);
  assert.match(network, /rememberSignInEnabled/);
});

function fakeBrowser() {
  const make = () => {
    const data = new Map<string, string>();
    return {
      get length() { return data.size; },
      key: (i: number) => [...data.keys()][i] ?? null,
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, String(v)),
      removeItem: (k: string) => void data.delete(k),
    };
  };
  const g = globalThis as Record<string, unknown>;
  g.window = { sessionStorage: make(), localStorage: make(), dispatchEvent: () => true, location: { search: "", pathname: "/login" } };
  g.sessionStorage = (g.window as { sessionStorage: unknown }).sessionStorage;
  g.localStorage = (g.window as { localStorage: unknown }).localStorage;
  g.document = { cookie: "" };
  clearLocalUser(); // the module keeps the last user in memory too
  (g.window as { sessionStorage: { removeItem(k: string): void } }).sessionStorage.removeItem("sjmr.signed-out");
}

test("restore: a remembered sign-in comes back only when the main PC confirms it, and only once", async () => {
  fakeBrowser();
  const net = "n".repeat(24);
  const ada = { id: "ada-1", displayName: "Ada", primaryEmail: null, profileImageUrl: null, isDevFallback: false };
  const alive = { companyId: async () => "main", heartbeat: async () => ({ ok: true, companyChanged: false, httpOk: true }) };

  // nothing remembered
  assert.equal(await restoreRememberedSignIn(alive), false);
  assert.equal(peekLocalUser(), null);

  // remembered for the company that is open, main PC says alive: signed in with the same network sign-in
  assert.ok(saveRemembered("main", ada, net, 6));
  assert.equal(await restoreRememberedSignIn(alive), true);
  assert.equal(peekLocalUser()?.id, "ada-1");
  assert.equal(netSessionId(), net);
  assert.equal(readRemembered("main"), null, "used once");
  assert.equal(await restoreRememberedSignIn(alive), false);

  // remembered for another company only: not used for this one
  fakeBrowser();
  saveRemembered("shop", ada, net, 6);
  assert.equal(await restoreRememberedSignIn(alive), false);
  assert.ok(readRemembered("shop"), "the other company's entry stays");

  // the main PC says signed out, company changed, or the call fails: login form, and the entry is dropped
  for (const answer of [{ signedOut: true }, { ok: true, companyChanged: true }, { ok: false }, { ok: true, httpOk: false }]) {
    fakeBrowser();
    saveRemembered("main", ada, net, 6);
    const deps = { companyId: async () => "main", heartbeat: async () => answer };
    assert.equal(await restoreRememberedSignIn(deps), false, JSON.stringify(answer));
    assert.equal(peekLocalUser(), null);
    assert.equal(netSessionId(), "");
    assert.equal(readRemembered("main"), null);
  }
  fakeBrowser();
  saveRemembered("main", ada, net, 6);
  assert.equal(await restoreRememberedSignIn({ companyId: async () => "main", heartbeat: async () => { throw new Error("offline"); } }), false);
  assert.equal(peekLocalUser(), null);

  // expired in this window
  fakeBrowser();
  saveRemembered("main", ada, net, 1, Date.now() - 2 * HOUR);
  assert.equal(await restoreRememberedSignIn(alive), false);

  // sign out forgets every company
  fakeBrowser();
  saveRemembered("main", ada, net, 6);
  saveRemembered("shop", ada, net, 6);
  forgetAllRemembered();
  assert.equal(readRemembered("main"), null);
  assert.equal(readRemembered("shop"), null);

  // a bad network id is never stored back
  fakeBrowser();
  saveRemembered("main", ada, "short", 6);
  assert.equal(await restoreRememberedSignIn(alive), false);
});
