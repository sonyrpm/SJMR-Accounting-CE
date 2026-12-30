import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card, Input } from "@/components/ui";

/** Fix 307: run this PC as a client of another main PC (and back). The books on this PC are never touched. */
export type ModeStatus = {
  mode?: "server" | "client";
  switched?: boolean;
  canSwitchToClient?: boolean;
  canSwitchToServer?: boolean;
  reason?: string;
  ok?: boolean;
  error?: string;
};

type ModeBridge = {
  status: () => Promise<ModeStatus>;
  switchTo: (input: { to?: "server" | "client"; url?: string; hiSecPin?: string }) => Promise<{ ok?: boolean; error?: string; restarting?: boolean }>;
  setSwitch?: (on: boolean) => Promise<ModeStatus>;
};

export function modeBridge(): ModeBridge | null {
  if (typeof window === "undefined") return null;
  const office = (window as Window & { sjmrOffice?: { mode?: ModeBridge } }).sjmrOffice;
  return office && office.mode ? office.mode : null;
}

/** What the card says about the address: nothing typed, or a plain address with a port. */
export function modeAddressProblem(raw: string): string {
  const text = String(raw || "").trim();
  if (!text) return "Enter the address of the main PC, for example http://192.168.1.10:18765";
  if (!/^https?:\/\/[^/\s]+(:\d{1,5})?\/?$/i.test(text)) return "Write the address like http://192.168.1.10:18765 (address and port).";
  return "";
}

/** Network > This PC. Shown only in the desktop program, on a main PC. An administrator with the Hi-Sec PIN switches it. */
export function ClientModeCard() {
  const bridge = modeBridge();
  const [status, setStatus] = useState<ModeStatus | null>(null);
  const [url, setUrl] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    if (!bridge) return;
    try {
      setStatus(await bridge.status());
    } catch {
      setStatus(null);
    }
  }, [bridge]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!bridge || !status || status.canSwitchToClient !== true) return null;

  const go = async () => {
    const problem = modeAddressProblem(url);
    if (problem) {
      setMessage(problem);
      return;
    }
    if (!window.confirm("Run this PC as a client?\n\nThis PC stops being a main PC. Other PCs and phones that connect here lose access. The books on this PC are kept as they are, and you can switch back later.")) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await bridge.switchTo({ to: "client", url: url.trim(), hiSecPin: pin });
      if (!result || result.ok !== true) {
        setMessage((result && result.error) || "Could not switch. Nothing was changed.");
        setBusy(false);
        return;
      }
      setMessage("Switching to client mode. SJMR Accounting restarts…");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Could not switch. Nothing was changed.");
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-3">
      <div>
        <h2 className="font-semibold">Use this PC as an office client PC</h2>
        <p className="text-sm text-muted">
          For a second office PC: it opens the books of the main PC instead of its own. Stops the books service here (and LAN access for other PCs) and connects this PC to the main PC. The books on this PC stay on disk, unchanged. Come back any time from the connection screen or Settings.
        </p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="font-medium">Address of the other main PC</span>
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://192.168.1.10:18765" autoComplete="off" />
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">Hi-Sec PIN</span>
          <Input type="password" value={pin} onChange={(e) => setPin(e.target.value)} autoComplete="off" />
        </label>
      </div>
      {message ? <Alert tone="warn">{message}</Alert> : null}
      <Button type="button" onClick={() => void go()} disabled={busy}>
        {busy ? "Switching…" : "Switch to client mode"}
      </Button>
    </Card>
  );
}

/**
 * Fix 309: on the Settings page of a client window. Shown only on a PC that was switched from a Server installation
 * (it still holds its own books). One press asks, then the program restarts as the main PC.
 */
export function ReturnToMainPc() {
  const bridge = modeBridge();
  const [status, setStatus] = useState<ModeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    if (!bridge) return;
    try {
      setStatus(await bridge.status());
    } catch {
      setStatus(null);
    }
  }, [bridge]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!bridge || !status || status.canSwitchToServer !== true) return null;

  const go = async () => {
    setBusy(true);
    setMessage("");
    try {
      const result = await bridge.switchTo({ to: "server" });
      if (!result || result.ok !== true) {
        setMessage((result && result.error) || "Could not switch. Nothing was changed.");
        setBusy(false);
        return;
      }
      setMessage("Restarting as the main PC...");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Could not switch. Nothing was changed.");
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 border-t border-border pt-3">
      <h3 className="text-sm font-semibold">This PC has its own books</h3>
      <p className="text-sm text-muted">
        This PC was the main PC before it was switched to client mode. Its books are still here, as they were. Entries made on the other main PC are not in them.
      </p>
      {message ? <Alert tone="warn">{message}</Alert> : null}
      <Button type="button" variant="secondary" disabled={busy} onClick={() => void go()}>
        Run this PC as the main PC again
      </Button>
    </div>
  );
}
