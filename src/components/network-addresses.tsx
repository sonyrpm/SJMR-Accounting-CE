import { useState } from "react";
import { Button, Card } from "@/components/ui";
import { ANDROID_HELP, CLIENT_PC_HELP, LAN_HELP, copyAddress, networkAddressRows } from "@/lib/network-addresses";

/** Network > LAN: the addresses client PCs and phones open, and the LAN switch (administrator on the main PC). */
export function NetworkAddresses({
  lanEnabled,
  lanUrls,
  isMainPc,
  canSwitch,
  host,
  busy,
  onSetLan,
}: {
  lanEnabled: boolean;
  lanUrls: string[];
  isMainPc: boolean;
  canSwitch: boolean;
  host: string;
  busy: boolean;
  onSetLan: (enabled: boolean) => void;
}) {
  const [copied, setCopied] = useState("");
  const [copyError, setCopyError] = useState("");
  const rows = networkAddressRows({ lanEnabled, lanUrls });

  return (
    <Card className="space-y-3">
      <h2 className="font-semibold">Office LAN</h2>
      <p className="text-sm text-fg">
        {isMainPc ? "Main PC (books server)" : `Connected to the main PC at ${host || "the office address"}`}
        {" · "}
        <span className={lanEnabled ? "font-medium text-success" : "font-medium text-muted"}>LAN {lanEnabled ? "on" : "off"}</span>
      </p>
      {lanEnabled ? (
        rows.length ? (
          rows.map((row) => (
            <div key={row.id} className="space-y-1">
              <p className="text-sm text-muted">{row.label}</p>
              <div className="flex flex-wrap items-center gap-2">
                <code className="rounded-md border border-border bg-sunken/60 px-3 py-2 font-mono text-sm">{row.url}</code>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setCopyError("");
                    void copyAddress(row.url)
                      .then(() => setCopied(row.id))
                      .catch(() => setCopyError("Could not copy that address. Select it and copy it by hand."));
                  }}
                >
                  {copied === row.id ? "Copied" : "Copy"}
                </Button>
              </div>
            </div>
          ))
        ) : (
          <p className="text-sm text-muted">No network address found. Connect this PC to the office network, then open this page again.</p>
        )
      ) : (
        <p className="text-sm text-muted">
          LAN is off: SJMR Accounting answers on this PC only. Turn it on to let up to 5 office PCs or phones use these books at the same time.
        </p>
      )}
      {copyError ? <p role="alert" className="text-sm text-danger">{copyError}</p> : null}
      {isMainPc ? (
        <div className="space-y-1">
          <Button type="button" variant={lanEnabled ? "secondary" : "primary"} disabled={busy || !canSwitch} onClick={() => onSetLan(!lanEnabled)}>
            {lanEnabled ? "Turn LAN off" : "Turn LAN on"}
          </Button>
          <p className="text-xs text-muted">
            {canSwitch ? "Restart SJMR Accounting on this PC after the change." : "Only an administrator can turn the LAN on or off."}
          </p>
        </div>
      ) : (
        <p className="text-xs text-muted">The LAN is turned on or off on the main PC.</p>
      )}
      {lanEnabled ? (
        <div className="space-y-1 border-t border-border pt-3 text-sm text-muted">
          <p>{CLIENT_PC_HELP}</p>
          <p>{ANDROID_HELP}</p>
          <p className="text-xs">{LAN_HELP}</p>
          <p className="text-xs">The office link is plain HTTP: anyone on the same network could read it. Use it only on a network you trust.</p>
        </div>
      ) : null}
    </Card>
  );
}
