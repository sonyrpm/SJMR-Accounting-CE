import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Alert, Button } from "@/components/ui";
import { SettingRow } from "@/components/setting-row";
import { gstPortalStatus, saveGstPortalConfig, testGstPortal, type GstPortalStatus } from "@/lib/server/gst-einvoice";

/**
 * Fix 362: Settings > E-invoicing: the connection to the e-invoice portal through the GSP WhiteBooks.
 * The secrets are typed here once and kept on the main PC only (never in the books, a backup or a window); this screen only learns
 * that they are saved. An administrator, from the main PC's own window.
 */
export function GstPortalRows() {
  const [cfg, setCfg] = useState<GstPortalStatus | null>(null);
  const [problem, setProblem] = useState("");
  const [env, setEnv] = useState<"SANDBOX" | "LIVE">("SANDBOX");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [ip, setIp] = useState("");
  const [sandboxGstin, setSandboxGstin] = useState("");
  const [sandboxBuyerGstin, setSandboxBuyerGstin] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [password, setPassword] = useState("");
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(() => {
    gstPortalStatus()
      .then((s) => {
        setCfg(s);
        setProblem("");
        setEnv(s.environment);
        setEmail(s.email);
        setUsername(s.username);
        setIp(s.ipAddress);
        setSandboxGstin(s.sandboxGstin);
        setSandboxBuyerGstin(s.sandboxBuyerGstin);
      })
      .catch((e) => { setCfg(null); setProblem(e instanceof Error ? e.message : "The portal connection could not be read."); });
  }, []);
  useEffect(() => load(), [load]);
  if (!cfg) return <SettingRow title="E-invoice portal (WhiteBooks)" hint={problem || "Reading..."} />;
  if (!cfg.canConfigure) return null;
  const editable = cfg.mainWindow;
  const run = async (what: "save" | "test" | "remove") => {
    setBusy(what);
    setMessage(null);
    try {
      if (what === "test") {
        const r = await testGstPortal();
        setMessage({ ok: r.ok, text: r.message });
      } else {
        await saveGstPortalConfig({
          data: what === "remove" ? { removeAll: true } : { environment: env, email, username, ipAddress: ip, sandboxGstin, sandboxBuyerGstin, clientId: clientId.trim() || undefined, clientSecret: clientSecret.trim() || undefined, password: password || undefined, confirmLive: env === "LIVE" ? live : undefined },
        });
        setClientId(""); setClientSecret(""); setPassword("");
        load();
        setMessage({ ok: true, text: what === "remove" ? "The credentials were removed from this PC." : "Saved." });
      }
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "It could not be saved." });
    } finally {
      setBusy("");
    }
  };
  const input = "h-9 w-full rounded-md border border-border bg-surface px-2 text-sm";
  const saved = (b: boolean) => (b ? "Saved - type to replace" : "");
  const box = (label: string, hint: string, control: ReactNode) => (
    <label className="block min-w-0">
      <span className="block text-xs font-medium">{label}</span>
      {control}
      {hint ? <span className="mt-0.5 block text-[11px] leading-snug text-muted">{hint}</span> : null}
    </label>
  );
  return (
    <div className="space-y-4 py-3" data-gst-portal-settings>
      <div>
        <div className="text-sm font-medium">E-invoice portal (WhiteBooks)</div>
        <div className="text-xs text-muted">Sends e-invoices to the GST portal through WhiteBooks and saves the IRN and QR. {editable ? "" : "An administrator changes this in Settings › E-invoicing."}</div>
      </div>
      <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        {box("Mode", "", (
          <select className={input} aria-label="Portal mode" disabled={!editable} value={env} onChange={(e) => { setEnv(e.target.value === "LIVE" ? "LIVE" : "SANDBOX"); setLive(false); }}>
            <option value="SANDBOX">Sandbox (testing)</option>
            <option value="LIVE">Live</option>
          </select>
        ))}
        {box("WhiteBooks e-mail", "", (
          <input className={input} aria-label="WhiteBooks e-mail" disabled={!editable} value={email} onChange={(e) => setEmail(e.target.value.slice(0, 200))} />
        ))}
        {box("This PC's public IP", "", (
          <input className={input} aria-label="Public IP address" disabled={!editable} value={ip} onChange={(e) => setIp(e.target.value.replace(/\s/g, "").slice(0, 45))} />
        ))}
        {box("E-invoice API user", "Sandbox: the test user.", (
          <input className={input} aria-label="E-invoice API user" disabled={!editable} value={username} onChange={(e) => setUsername(e.target.value.replace(/\s/g, "").slice(0, 100))} />
        ))}
        {box("E-invoice API password", cfg.passwordSaved ? "Saved on this PC." : "Kept on this PC only.", (
          <input className={input} aria-label="E-invoice API password" type="password" autoComplete="off" disabled={!editable} placeholder={saved(cfg.passwordSaved)} value={password} onChange={(e) => setPassword(e.target.value)} />
        ))}
        <span className="hidden lg:block" />
        {box("Client id", cfg.clientIdSaved ? `Saved (${cfg.clientIdHint}).` : "Developer Hub > E-Invoice APIs.", (
          <input className={`${input} font-mono`} aria-label="Client id" autoComplete="off" disabled={!editable} placeholder={saved(cfg.clientIdSaved)} value={clientId} onChange={(e) => setClientId(e.target.value.trim())} />
        ))}
        {box("Client secret", "Same page.", (
          <input className={`${input} font-mono`} aria-label="Client secret" type="password" autoComplete="off" disabled={!editable} placeholder={saved(cfg.clientSecretSaved)} value={clientSecret} onChange={(e) => setClientSecret(e.target.value.trim())} />
        ))}
      </div>
      {env === "SANDBOX" ? (
        <div className="rounded-md border border-border p-3">
          <div className="text-xs font-semibold">Sandbox test values</div>
          <div className="mb-2 text-[11px] text-muted">Used only in the test file. Buyer: same state as the seller for CGST + SGST, another state for IGST.</div>
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
            {box("Test seller GSTIN", "", (
              <input className={`${input} font-mono`} aria-label="Sandbox test GSTIN" disabled={!editable} value={sandboxGstin} onChange={(e) => setSandboxGstin(e.target.value.replace(/\s/g, "").toUpperCase().slice(0, 15))} />
            ))}
            {box("Test buyer GSTIN", "Optional.", (
              <input className={`${input} font-mono`} aria-label="Sandbox test buyer GSTIN" disabled={!editable} value={sandboxBuyerGstin} onChange={(e) => setSandboxBuyerGstin(e.target.value.replace(/\s/g, "").toUpperCase().slice(0, 15))} />
            ))}
          </div>
        </div>
      ) : null}
      {env === "LIVE" && editable ? (
        <label className="flex items-start gap-2 rounded-md border border-border p-3 text-xs">
          <input type="checkbox" className="mt-0.5" checked={live} onChange={(e) => setLive(e.target.checked)} />
          <span><b>Confirm Live.</b> Live creates real e-invoices (IRN) at the tax portal. An invoice with an IRN cannot be edited or deleted; a credit note corrects it.</span>
        </label>
      ) : null}
      {editable ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" disabled={Boolean(busy) || (env === "LIVE" && !live && env !== cfg.environment)} onClick={() => void run("save")}>{busy === "save" ? "Saving..." : "Save portal settings"}</Button>
          <Button type="button" variant="secondary" disabled={Boolean(busy) || !cfg.ready} onClick={() => void run("test")}>{busy === "test" ? "Testing..." : "Test connection"}</Button>
          {cfg.ready ? <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={() => void run("remove")}>Remove credentials</Button> : null}
          
        </div>
      ) : null}
      {message ? <Alert tone={message.ok ? "success" : "danger"}>{message.text}</Alert> : null}
    </div>
  );
}
