import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button } from "@/components/ui";
import { normalizeRegime } from "@/lib/tax/meta";
import { publishDocSaved } from "@/lib/doc-refresh-client";
import { useApp } from "@/lib/use-app";
import { checkWithProvider, providerDocState, providerStatus, refreshProviderStatus, sendToProvider, type ProviderResult, type ProviderStatus } from "@/lib/server/ae-einvoice";
import { LOCAL_FAILED, LOCAL_SENDING, azdanSendOpen, isAzdanProvider, providerApproved, reasonsText, refreshOffered, sendQuestion, statusTone, statusWords, taxStatusWords, type ProviderDocState } from "@/lib/einvoice-provider";

/**
 * Fix 271: "Check with provider", "Send to provider" and "Refresh status" of a saved tax invoice or credit note, with the last state
 * at the provider. Shown only while e-invoicing is on and the provider key is saved (the main PC holds it). Sandbox = the test
 * network, nothing is locked. Live = delivered through Peppol; after the provider accepts, the document is locked (Fix 265).
 */
export function EInvoiceProviderBox({ kind, id }: { kind: "invoice" | "credit-note"; id: string }) {
  const { settings, can } = useApp();
  const maySend = can("einvoiceSend", "view"); // Fix 281: one tick in Users
  const on = normalizeRegime(settings?.tax_regime) === "AE" && settings?.einvoice_enabled === true; // same rule as useEInvoiceOn (not imported: einvoice-button imports this box)
  const word = kind === "invoice" ? "invoice" : "credit note";
  const [cfg, setCfg] = useState<ProviderStatus | null>(null);
  const [state, setState] = useState<ProviderDocState | null>(null);
  const [ask, setAsk] = useState<"" | "check" | "send">("");
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState<ProviderResult | null>(null);
  const [err, setErr] = useState("");
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);
  const load = useCallback(() => {
    providerStatus().then(setCfg).catch(() => setCfg(null));
    providerDocState({ data: { kind, id } }).then(setState).catch(() => setState(null));
  }, [kind, id]);
  useEffect(() => {
    if (on && id) load();
  }, [on, id, load]);
  if (!on || !id || !cfg || cfg.filePlan) return null; // Fix 275: a plan without API = only the e-invoice file
  if (cfg.providerAllowed === false) {
    return cfg.canConfigure ? <p className="order-2 w-full text-xs text-muted">The e-invoicing provider chosen here is not available. Choose another provider in Settings › E-invoicing.</p> : null;
  }
  if (!cfg.ready) {
    return cfg.canConfigure ? <p className="order-2 w-full text-xs text-muted">To send e-invoices from SJMR, save your provider's API key in Settings › E-invoicing.</p> : null;
  }
  const notifyStatusChanged = () => {
    window.dispatchEvent(new Event("sjmr-einvoice-sent"));
    publishDocSaved({ company: settings?.company_name || "", kind, id });
  };
  const run = async (what: "check" | "send" | "refresh") => {
    setAsk("");
    setBusy(what);
    setErr("");
    setResult(null);
    try {
      const r = what === "check" ? await checkWithProvider({ data: { kind, id } }) : what === "send" ? await sendToProvider({ data: { kind, id } }) : await refreshProviderStatus({ data: { kind, id } });
      setResult(r);
      load();
      if (what !== "check") notifyStatusChanged();
      if (what === "send" && r.ok) {
        // Fix 273: the provider needs a little time; the status is read again by itself after 8 and after 40 seconds (stops once delivered)
        timers.current.forEach((t) => window.clearTimeout(t));
        timers.current = [8000, 40000].map((ms) =>
          window.setTimeout(() => {
            void (async () => {
              try {
                const now = await providerDocState({ data: { kind, id } });
                if (!now || providerApproved(now)) return;
                await refreshProviderStatus({ data: { kind, id } });
                load();
                notifyStatusChanged();
              } catch {
                /* the Refresh status button is still there */
              }
            })();
          }, ms),
        );
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The provider could not be reached.");
      if (what !== "check") notifyStatusChanged();
      load(); // Fix 486: a send that broke off is now "sending": read it, so the status check shows without reopening the page
    } finally {
      setBusy("");
    }
  };
  const tone = state ? providerApproved(state) ? "ok" : statusTone(state.status) : "none";
  const envLabel = cfg.environment === "LIVE" ? "Live" : "Sandbox (testing)";
  return (
    <div className="contents text-sm">
      {maySend ? (
        <>
          <Button type="button" variant="secondary" className="order-1" disabled={Boolean(busy)} onClick={() => { setResult(null); setErr(""); setAsk("check"); }}>
            {busy === "check" ? "Checking..." : "Check with provider"}
          </Button>
          {cfg.provider !== "wafeq_live" ? <Button type="button" className="order-1" disabled={Boolean(busy) || (cfg.provider === "wafeq" && Boolean(state && (state.provider !== "wafeq" || state.status !== LOCAL_FAILED))) || (isAzdanProvider(cfg.provider) && !azdanSendOpen(state, cfg.environment))} onClick={() => { setResult(null); setErr(""); setAsk("send"); }}>
            {busy === "send" ? "Sending..." : "Send to provider"}
          </Button> : null}
        </>
      ) : null}
      {refreshOffered(state) ? ( // Fix 486: also while "sending" (a timed-out or crashed send is found by its saved key)
        <Button type="button" variant={state?.status === LOCAL_SENDING ? "primary" : "secondary"} className="order-1" disabled={Boolean(busy)} onClick={() => void run("refresh")}>
          {busy === "refresh" ? "Checking..." : isAzdanProvider(cfg.provider) ? "Check submission status" : "Refresh status"}
        </Button>
      ) : null}
      <span className="order-1 self-center text-xs text-muted">{cfg.providerLabel} · {cfg.provider === "wafeq_live" ? "Validation only" : envLabel}</span>
      <div className="order-2 w-full space-y-2 empty:hidden">
        {ask ? (
          <Alert tone="warn">
            <div>{sendQuestion(cfg.providerLabel, cfg.environment, word, ask === "check", cfg.provider === "aigentrix")}</div>
            <div className="mt-2 flex gap-2">
              <Button type="button" onClick={() => void run(ask)}>{ask === "check" ? "Yes, check it" : "Yes, send it"}</Button>
              <Button type="button" variant="secondary" onClick={() => setAsk("")}>Cancel</Button>
            </div>
          </Alert>
        ) : null}
        {state ? (
          <Alert tone={tone === "ok" ? "success" : tone === "bad" ? "danger" : "warn"}>
            <div className="font-semibold">{statusWords(state.status)}{state.env ? ` (${state.env === "LIVE" ? "Live" : "Sandbox"})` : ""}</div>
            {taxStatusWords(state.taxStatus) ? <div>{taxStatusWords(state.taxStatus)}</div> : null}
            {state.message && !(result && !result.ok && result.stage === "provider" && result.error === state.message) ? <div>{state.message}</div> : null}
            {state.env === "SANDBOX" && cfg.environment === "LIVE" && cfg.provider !== "wafeq_live" ? <div>This was a test. The real e-invoice is not sent yet.</div> : null}
            <div className="text-xs opacity-80">{state.at ? `Read ${state.at.slice(0, 16).replace("T", " ")}` : ""}{state.entryId ? ` · provider entry ${state.entryId}` : ""}</div>
          </Alert>
        ) : null}
        {err ? <Alert tone="danger">{err}</Alert> : null}
        {result && result.ok ? <Alert tone="success">{result.message}</Alert> : null}
        {result && !result.ok ? (
          <Alert tone="danger">
            <div className="font-semibold">{result.stage === "file" ? "The e-invoice file is not ready, so nothing was sent:" : result.error}</div>
            {result.reasons.length ? <pre className="mt-1 whitespace-pre-wrap font-sans text-xs">{reasonsText(result.reasons)}</pre> : null}
          </Alert>
        ) : null}
      </div>
    </div>
  );
}
