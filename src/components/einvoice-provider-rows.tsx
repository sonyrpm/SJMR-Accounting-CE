import { useCallback, useEffect, useState } from "react";
import { Alert, Button } from "@/components/ui";
import { SettingRow } from "@/components/setting-row";
import { providerStatus, saveProviderConfig, testProvider, type ProviderStatus } from "@/lib/server/ae-einvoice";
import { oneProviderWarning } from "@/lib/einvoice-provider";

/**
 * Fix 271: Settings > E-invoicing (UAE): the connection to the customer's own e-invoicing provider. The API key is typed
 * here once and kept on the main PC only (never in the books, a backup or a window); this screen only learns that a key is saved
 * and its last four characters. It can be changed from the main PC's own window by an administrator.
 */
export function EInvoiceProviderRows({ onReceiveEnabled, receiveProvider = "" }: { onReceiveEnabled?: (provider: string) => void; receiveProvider?: string } = {}) {
  const [cfg, setCfg] = useState<ProviderStatus | null>(null);
  const [problem, setProblem] = useState("");
  const [env, setEnv] = useState<"SANDBOX" | "LIVE">("SANDBOX");
  const [providerCompanyId, setProviderCompanyId] = useState("");
  const [provider, setProvider] = useState("aigentrix");
  const [taxpayerId, setTaxpayerId] = useState("");
  const [sandboxBuyerPeppolId, setSandboxBuyerPeppolId] = useState("");
  const [liveTaxpayerId, setLiveTaxpayerId] = useState("");
  const [liveBuyerPeppolId, setLiveBuyerPeppolId] = useState("");
  const [liveGrantId, setLiveGrantId] = useState("");
  const [grantId, setGrantId] = useState("");
  const [senderPeppolId, setSenderPeppolId] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(() => {
    providerStatus()
      .then((s) => {
        setCfg(s);
        setProblem("");
        setEnv(s.environment === "LIVE" ? "LIVE" : "SANDBOX");
        setProviderCompanyId(s.providerCompanyId || "");
        // Fix 286: only the providers this licence allows are offered; a saved provider that was switched off falls back to the first allowed one
        const allowedNow = s.allowedProviders && s.allowedProviders.length ? s.allowedProviders : ["aigentrix", "azdan", "azdan_dev"];
        setProvider(allowedNow.includes(s.provider) ? s.provider : allowedNow[0]);
        setTaxpayerId(s.taxpayerId || "");
        setGrantId(s.grantId || "");
        setLiveTaxpayerId(s.liveTaxpayerId || "");
        setLiveBuyerPeppolId(s.liveBuyerPeppolId || "");
        setLiveGrantId(s.liveGrantId || "");
        setSandboxBuyerPeppolId(s.sandboxBuyerPeppolId || "");
        setSenderPeppolId(s.senderPeppolId || "");
      })
      .catch((e) => {
        setCfg(null);
        setProblem(e instanceof Error ? e.message : "The provider connection could not be read.");
      });
  }, []);
  useEffect(() => load(), [load]);
  if (!cfg) {
    return <SettingRow title="E-invoicing provider" hint={problem ? `${problem} If you just turned e-invoicing on, save the settings first.` : "Reading..."} />;
  }
  if (!cfg.canConfigure) return null;
  const editable = cfg.mainWindow;
  const allowedList = cfg.allowedProviders && cfg.allowedProviders.length ? cfg.allowedProviders : cfg.allowedProviders ? [] : ["aigentrix", "azdan", "azdan_dev"];
  if (!allowedList.length) return <SettingRow title="E-invoicing provider" hint="No e-invoicing provider is available for this company." />;
  const run = async (what: "save" | "remove" | "test") => {
    setBusy(what);
    setMessage(null);
    try {
      if (what === "test") {
        const r = await testProvider();
        setMessage({ ok: r.ok, text: r.ok ? "Connection verified." : r.message });
      } else {
        const saved = await saveProviderConfig({
          data: what === "remove" ? { removeKey: true } : { provider, environment: env, ...(provider === "wafeq" ? { taxpayerId, grantId, sandboxBuyerPeppolId } : provider === "wafeq_live" ? { liveTaxpayerId, liveGrantId, liveBuyerPeppolId } : { providerCompanyId }), ...(provider.startsWith("azdan") ? { senderPeppolId } : {}), apiKey: apiKey.trim() || undefined, confirmLive: env === "LIVE" ? live : undefined },
        });
        setApiKey("");
        setCfg({ ...cfg, ...saved });
        if (saved.receivingEnabled) onReceiveEnabled?.(saved.provider);
        setMessage({ ok: true, text: what === "remove" ? "The API key was removed from this PC." : saved.receivingEnabled ? "Saved. Supplier receiving is enabled." : "Saved." });
      }
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "It could not be saved." });
    } finally {
      setBusy("");
    }
  };
  const senderHint = provider === "azdan_dev"
    ? "Enter the assigned test sender’s Peppol ID. Check and Send use it for routing in the test XML. Use a test company and sample data."
    : "Enter the sender’s registered Peppol ID, or leave this blank to use the ID on the invoice.";
  // Fix 630: one accredited provider for sending and receiving (guidelines 6.1)
  const oneProvider = cfg.keySaved ? oneProviderWarning(cfg.provider, receiveProvider) : "";
  return (
    <>
      {oneProvider ? <Alert tone="warn">{oneProvider}</Alert> : null}
      <SettingRow title="Sales e-invoice provider" hint={editable ? "Choose the connection for sending invoices and credit notes." : "An administrator manages this connection in Settings › E-invoicing."}>
        <select className="h-9 rounded-md border border-border bg-surface px-2 text-sm" aria-label="E-invoicing provider" disabled={!editable} value={provider} onChange={(e) => { setProvider(e.target.value); setApiKey(""); if (e.target.value.startsWith("azdan") && cfg.azdanSenders) setSenderPeppolId(cfg.azdanSenders[e.target.value] || ""); if (["azdan_dev", "wafeq"].includes(e.target.value)) { setEnv("SANDBOX"); setLive(false); } else if (e.target.value === "wafeq_live") { setEnv("LIVE"); setLive(false); } }}>
          {allowedList.includes("aigentrix") ? <option value="aigentrix">Aigentrix (TronStride)</option> : null}
          {allowedList.includes("azdan") ? <option value="azdan">AZDAN</option> : null}
          {allowedList.includes("wafeq_live") ? <option value="wafeq_live">Wafeq Live</option> : null}
          {allowedList.includes("wafeq") ? <option value="wafeq">Wafeq Sandbox</option> : null}
          {allowedList.includes("azdan_dev") ? <option value="azdan_dev">AZDAN test server (peppol-dev)</option> : null}
        </select>
      </SettingRow>
      <SettingRow title="Provider mode" hint={provider === "wafeq_live" ? "Validation uses the production connection." : "Sandbox simulates delivery and tax reporting. Live sends to the buyer and reports to the tax authority. Automatic locking follows the setting above."}>
        <select className="h-9 rounded-md border border-border bg-surface px-2 text-sm" aria-label="Provider mode" disabled={!editable} value={env} onChange={(e) => { setEnv(e.target.value === "LIVE" ? "LIVE" : "SANDBOX"); setLive(false); }}>
          {provider !== "wafeq_live" ? <option value="SANDBOX">Sandbox (testing)</option> : null}
          {provider !== "azdan_dev" && provider !== "wafeq" ? <option value="LIVE">Live</option> : null}
        </select>
      </SettingRow>
      {env === "LIVE" && editable ? (
        <SettingRow title="Confirm Live" hint={provider === "wafeq_live" ? "This production connection supports sales document validation and supplier receipt." : "Live sends real e-invoices. A delivered e-invoice cannot be edited or deleted; a credit note corrects it."}>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> I understand
          </label>
        </SettingRow>
      ) : null}
      {provider === "wafeq_live" ? <>
        <SettingRow title="Live taxpayer ID" hint="Enter the connected taxpayer ID for this company.">
          <input className="h-9 w-48 rounded-md border border-border bg-surface px-2 text-sm" aria-label="Live taxpayer ID" disabled={!editable} value={liveTaxpayerId} onChange={event => setLiveTaxpayerId(event.target.value)} />
        </SettingRow>
        <SettingRow title="Live grant ID" hint="Enter the grant ID that authorizes access to the Live taxpayer.">
          <input className="h-9 w-48 rounded-md border border-border bg-surface px-2 text-sm" aria-label="Live grant ID" disabled={!editable} value={liveGrantId} onChange={event => setLiveGrantId(event.target.value)} />
        </SettingRow>
        <SettingRow title="Live buyer Peppol ID" hint="Enter the connected buyer’s Peppol ID to receive supplier invoices.">
          <input className="h-9 w-48 rounded-md border border-border bg-surface px-2 font-mono text-sm" aria-label="Live buyer Peppol ID" disabled={!editable} value={liveBuyerPeppolId} placeholder="0235:1234567890" onChange={event => setLiveBuyerPeppolId(event.target.value)} />
        </SettingRow>
      </> : provider === "wafeq" ? <>
        <SettingRow title="Sandbox taxpayer ID" hint="Enter the taxpayer ID for this company’s test account."><input aria-label="Sandbox taxpayer ID" disabled={!editable} value={taxpayerId} onChange={e => setTaxpayerId(e.target.value)} /></SettingRow>
        <SettingRow title="Sandbox grant ID" hint="Enter the grant ID that authorizes access to this taxpayer."><input aria-label="Sandbox grant ID" disabled={!editable} value={grantId} onChange={e => setGrantId(e.target.value)} /></SettingRow>
        <SettingRow title="Sandbox buyer Peppol ID" hint="For receiving supplier invoices, enter the connected buyer’s Peppol ID.">
          <input className="h-9 w-48 rounded-md border border-border bg-surface px-2 font-mono text-sm" aria-label="Sandbox buyer Peppol ID" disabled={!editable} value={sandboxBuyerPeppolId} placeholder="0235:1234567890" onChange={e => setSandboxBuyerPeppolId(e.target.value)} />
        </SettingRow>
      </> : provider.startsWith("azdan") ? (
        <SettingRow title="Sender Peppol ID" hint={senderHint}>
          <input className="h-9 w-48 rounded-md border border-border bg-surface px-2 font-mono text-sm" aria-label="Sender Peppol ID" disabled={!editable} placeholder="0235:1234567890" value={senderPeppolId} onChange={(e) => setSenderPeppolId(e.target.value.replace(/\s/g, "").slice(0, 70))} />
        </SettingRow>
      ) : (
        <SettingRow title="Provider company id" hint="The number of your company at the provider (Settings > Company at the provider). Leave empty if the provider did not give one.">
          <input className="h-9 w-28 rounded-md border border-border bg-surface px-2 text-sm" aria-label="Provider company id" inputMode="numeric" disabled={!editable} value={providerCompanyId} onChange={(e) => setProviderCompanyId(e.target.value.replace(/\D/g, "").slice(0, 12))} />
        </SettingRow>
      )}
      <SettingRow title="API key" hint={cfg.provider === provider && cfg.keySaved ? `A key is saved on this PC (${cfg.keyHint}). Type a new one to replace it. It is never shown again and never stored in the books or a backup.` : "Paste the API key from the provider's API Key page. It is kept on this PC only, never in the books or a backup."}>
        <input className="h-9 w-64 rounded-md border border-border bg-surface px-2 font-mono text-sm" aria-label="API key" type="password" autoComplete="off" disabled={!editable} placeholder={cfg.provider === provider && cfg.keySaved ? "Saved - type to replace" : "Paste the key"} value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
      </SettingRow>
      {editable ? (
        <SettingRow title="Provider connection" hint="Test connection asks the provider whether the key is accepted (nothing is sent).">
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={Boolean(busy) || (env === "LIVE" && !live && (provider === "wafeq_live" || env !== cfg.environment))} onClick={() => void run("save")}>{busy === "save" ? "Saving..." : "Save provider settings"}</Button>
            <Button type="button" variant="secondary" disabled={Boolean(busy) || cfg.provider !== provider || !cfg.keySaved} onClick={() => void run("test")}>{busy === "test" ? "Testing..." : "Test connection"}</Button>
            {cfg.provider === provider && cfg.keySaved ? <Button type="button" variant="secondary" disabled={Boolean(busy)} onClick={() => void run("remove")}>Remove key</Button> : null}
          </div>
        </SettingRow>
      ) : null}
      {message ? <div className="px-0 py-2"><Alert tone={message.ok ? "success" : "danger"}>{message.text}</Alert></div> : null}
    </>
  );
}
