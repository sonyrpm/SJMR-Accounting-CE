// Community edition: Network screen. Office LAN (books on the main PC, up to 5 client PCs or phones), this PC's role, and a
// note on Tailscale for access from outside the office. No built-in VPN, shared folders or printer relay (paid edition).
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Wifi } from "lucide-react";
import { Alert, Card } from "@/components/ui";
import { useApp } from "@/lib/use-app";
import { NetworkAddresses } from "@/components/network-addresses";
import { ClientModeCard } from "@/components/client-mode-card";
import { SpeedTestCard } from "@/components/speed-test-card";
import { netSessionId } from "@/lib/local-auth";
import { COMMUNITY_MAX_CLIENTS, WAN_HELP } from "@/lib/network-addresses";
import type { NetInfo } from "@/lib/net-info";

export const Route = createFileRoute("/_authed/network")({ component: Page });

type NetTab = "lan" | "pc" | "users" | "speed";

type Office = { isClient?: boolean; role?: string; mode?: unknown };

function officeBridge(): Office | undefined {
  return typeof window !== "undefined" ? (window as Window & { sjmrOffice?: Office }).sjmrOffice : undefined;
}

function Page() {
  const { staff, can } = useApp();
  const [info, setInfo] = useState<NetInfo | null>(null);
  const [ok, setOk] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<NetTab>("lan");
  const office = officeBridge();
  const isMainPc = Boolean(office && office.isClient !== true && office.role === "main");
  const isAdmin = staff?.role === "ADMIN" || staff?.role === "SUPERADMIN";

  const load = async () => {
    const sid = netSessionId();
    const r = await fetch("/__desktop/network", { cache: "no-store", headers: sid ? { "x-sjmr-net-session": sid } : {} });
    if (!r.ok) {
      const lan = await fetch("/__desktop/lan", { cache: "no-store" });
      if (!lan.ok) throw new Error("Start SJMR Accounting on the main PC.");
      setInfo((await lan.json()) as NetInfo);
      return;
    }
    setInfo((await r.json()) as NetInfo);
  };

  useEffect(() => {
    void load().catch((e) => setErr(e instanceof Error ? e.message : "Could not read the network settings."));
    const t = window.setInterval(() => void load().catch(() => undefined), 15000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get("tab");
    setTab(raw === "pc" || raw === "users" || raw === "speed" ? raw : "lan");
  }, []);

  const save = async (patch: Record<string, unknown>) => {
    setErr("");
    setOk("");
    setBusy(true);
    try {
      const sid = netSessionId();
      const r = await fetch("/__desktop/lan-toggle", {
        method: "POST",
        headers: { "content-type": "application/json", ...(sid ? { "x-sjmr-net-session": sid } : {}) },
        body: JSON.stringify(patch),
      });
      const j = (await r.json()) as NetInfo;
      if (!r.ok) throw new Error(j.error || "Could not save.");
      setOk(j.note || "Saved.");
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save. Use SJMR Accounting on the main PC.");
    } finally {
      setBusy(false);
    }
  };

  const selectTab = (id: NetTab) => {
    const url = new URL(window.location.href);
    url.searchParams.set("tab", id);
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
    setTab(id);
  };

  if (staff && !isAdmin && !can("network", "view")) {
    return (
      <div className="mx-auto max-w-2xl">
        <Alert tone="warn">Only the administrator can see the office network settings.</Alert>
      </div>
    );
  }

  const lanEnabled = info?.enabled === true;
  const tabs: [NetTab, string][] = [
    ["lan", "LAN"],
    ...(isMainPc ? ([["pc", "This PC"]] as [NetTab, string][]) : []),
    ["users", "Users & sign-in"],
    ["speed", "Speed test"],
  ];

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex items-center gap-2">
        <Wifi className="h-5 w-5 text-primary" />
        <h1 className="font-display text-2xl font-semibold">Network &amp; internet</h1>
      </div>
      <p className="text-sm text-muted">
        The books stay on the main PC. Up to {COMMUNITY_MAX_CLIENTS} other office PCs or phones can use them at the same time over the office
        network. PDFs are created on the main PC and downloaded to the device that asked for them.
      </p>
      {ok && <Alert tone="success">{ok}</Alert>}
      {err && <Alert tone="danger">{err}</Alert>}
      <div className="flex flex-wrap gap-2 border-b border-border" role="tablist">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`tab-${id}`}
            aria-selected={tab === id}
            className={`min-h-11 px-3 text-sm ${tab === id ? "border-b-2 border-primary font-semibold" : "text-muted"}`}
            onClick={() => selectTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "lan" ? (
        <>
          <NetworkAddresses
            lanEnabled={lanEnabled}
            lanUrls={lanEnabled ? info?.urls || [] : []}
            isMainPc={isMainPc}
            canSwitch={isAdmin}
            host={typeof window !== "undefined" ? window.location.hostname : ""}
            busy={busy}
            onSetLan={(enabled) => void save({ enabled })}
          />
          <Card className="space-y-2">
            <h2 className="font-semibold">Connected devices</h2>
            <p className="text-sm">
              Client PCs and phones signed in now: <b>{info?.seatsUsed ?? 0}</b> of {info?.maxClients || COMMUNITY_MAX_CLIENTS}. The main PC does not count.
            </p>
            <p className="text-sm text-muted">A sixth device is refused until another one signs out. Up to 5 companies can be kept on the main PC.</p>
            <Link to="/users" search={{ tab: "signin" }} className="inline-flex min-h-11 items-center rounded-md border border-border bg-surface px-3 text-sm font-medium hover:bg-sunken">
              See who is signed in
            </Link>
          </Card>
          <Card className="space-y-2">
            <h2 className="font-semibold">Access from outside the office (WAN)</h2>
            <p className="text-sm text-muted">{WAN_HELP}</p>
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
              <li>Main PC: install Tailscale, sign in, and leave it running (it starts with Windows).</li>
              <li>Client PC: install Tailscale and SJMR Accounting, sign in to the same Tailscale account, then use the main PC's Tailscale address.</li>
              <li>Phone: install the Tailscale app and the SJMR Accounting app, turn Tailscale on, then enter the main PC's Tailscale address.</li>
              <li>iPhone or iPad: in the office or with Tailscale on, open the address of the main PC in Safari, tap Share, then Add to Home Screen.</li>
            </ul>
            <p className="text-xs text-muted">The main PC's Tailscale address appears in the list above while Tailscale runs on it. The built-in VPN with invite codes is part of the paid edition.</p>
          </Card>
          <Card className="space-y-3">
            <h2 className="font-semibold">PDF on the network</h2>
            <p className="text-sm text-muted">PDFs are always created and stored on the main PC (PDF_SJMR folder). Office PCs and phones get the file.</p>
            <label className="check-row">
              <input
                type="checkbox"
                checked={Boolean(info?.openPdfOnServer)}
                disabled={busy || !isMainPc || !isAdmin}
                onChange={(e) => void save({ openPdfOnServer: e.target.checked })}
              />
              <span className="grow-field">Also open the PDF on the main PC after save</span>
            </label>
            {!isMainPc ? <p className="text-xs text-muted">Change this option on the main PC.</p> : null}
          </Card>
        </>
      ) : null}

      {tab === "pc" && isMainPc ? (
        <>
          <ClientModeCard />
          <Card className="space-y-1">
            <h2 className="font-semibold">Second office PC?</h2>
            <p className="text-sm text-muted">
              Install SJMR Accounting on the other PC as usual, open it, then on that PC choose Network › This PC › Use this PC as an office client PC
              and enter this main PC's address from the LAN tab. A browser on the other PC works too, without installing anything.
            </p>
          </Card>
        </>
      ) : null}

      {tab === "users" ? (
        <Card className="space-y-2">
          <h2 className="font-semibold">Sign-in rules are in Users &amp; access</h2>
          <p className="text-sm text-muted">Auto sign-out, remember sign-in, one sign-in per person, who is signed in right now and the login log are with the people and roles.</p>
          <Link to="/users" search={{ tab: "signin" }} className="inline-flex min-h-11 items-center rounded-md border border-border bg-surface px-3 text-sm font-medium hover:bg-sunken">
            Open Users &amp; access › Sign-in &amp; PIN
          </Link>
        </Card>
      ) : null}

      {tab === "speed" ? <SpeedTestCard /> : null}
    </div>
  );
}
