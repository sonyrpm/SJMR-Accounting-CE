import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card } from "@/components/ui";
import { einvoiceApplies, einvoiceFile, einvoiceSentState, markEInvoiceSent, providerStatus, unlockEInvoice } from "@/lib/server/ae-einvoice";
import { askHiSecPin } from "@/lib/hi-sec";
import { downloadTextFile } from "@/lib/download-text";
import { checkWithPintlint, pintlintOffer, type PintCheck, type PintOffer } from "@/lib/pintlint-client";
import { normalizeRegime } from "@/lib/tax/meta";
import { useApp } from "@/lib/use-app";
import { EInvoiceProviderBox } from "@/components/einvoice-provider-box";
import { CreditReasonPicker } from "@/components/einvoice-credit-reason";

/** Fix 262: true while this company may use the UAE e-invoice file (UAE tax rules and the company switch on). */
export function useEInvoiceOn(): boolean {
  const { settings } = useApp();
  return normalizeRegime(settings?.tax_regime) === "AE" && settings?.einvoice_enabled === true;
}

/** Builds the file and saves it, or returns the plain reasons it cannot be built. */
export async function makeEInvoiceFile(kind: "invoice" | "credit-note", id: string): Promise<{ ok: true; fileName: string } | { ok: false; problems: string[] }> {
  const r = await einvoiceFile({ data: { kind, id } });
  if (r.problems.length || !r.xml) return { ok: false, problems: r.problems.length ? r.problems : ["The file could not be built."] };
  downloadTextFile(r.fileName, r.xml, "application/xml");
  return { ok: true, fileName: r.fileName };
}

/**
 * Fix 265: the sent mark of a saved tax invoice or credit note. "Mark as sent to provider" locks the document (no edit, no delete;
 * a credit note corrects an invoice). Unlock needs the Hi-Sec PIN and a written reason. Renders nothing while e-invoicing is off.
 */
export function EInvoiceSentBox({ kind, id }: { kind: "invoice" | "credit-note"; id: string }) {
  const on = useEInvoiceOn();
  const { can } = useApp();
  const maySend = can("einvoiceSend", "view"); // Fix 281: one tick in Users
  const mayUnlock = can("einvoiceUnlock", "view");
  const word = kind === "invoice" ? "invoice" : "credit note";
  const [state, setState] = useState<{ sentAt: string; sentBy: string; uuid: string } | null>(null);
  const [step, setStep] = useState<"" | "mark" | "unlock">("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // Fix 273: with a provider connected (its API key saved) the document is sent from SJMR, so the manual "Mark as sent" is not offered
  const [connected, setConnected] = useState(false);
  const load = useCallback(() => {
    einvoiceSentState({ data: { kind, id } }).then(setState).catch(() => setState(null));
    providerStatus().then((p) => setConnected(p.ready === true && !p.filePlan)).catch(() => setConnected(false));
  }, [kind, id]);
  useEffect(() => {
    if (on && id) load();
  }, [on, id, load]);
  useEffect(() => {
    // Fix 271: a Live send through the provider locks the document, so the box reads the mark again
    if (!on || !id) return;
    const again = () => load();
    window.addEventListener("sjmr-einvoice-sent", again);
    return () => window.removeEventListener("sjmr-einvoice-sent", again);
  }, [on, id, load]);
  if (!on || !id) return null;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr("");
    try {
      await fn();
      setStep("");
      setReason("");
      load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The change could not be saved.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="contents text-sm">
      {!state && step === "" && maySend ? (
        <Button type="button" variant="secondary" className="order-1" onClick={() => { setErr(""); setStep("mark"); }}>{connected ? "Mark as sent (sent outside SJMR)" : "Mark as sent to provider"}</Button>
      ) : null}
      {state && step === "" && mayUnlock ? (
        <Button type="button" variant="secondary" className="order-1" onClick={() => { setErr(""); setStep("unlock"); }}>Unlock (marked by mistake)</Button>
      ) : null}
      <div className="order-2 w-full space-y-2 empty:hidden">
        {state ? (
          <Alert tone="success">
            Sent to the e-invoicing provider on {state.sentAt.slice(0, 10)}{state.sentBy ? ` by ${state.sentBy}` : ""}. This {word} is locked: it cannot be edited or deleted.
            {kind === "invoice" ? " Make a credit note to correct it." : ""}
          </Alert>
        ) : null}
        {!state && step === "mark" ? (
          <Alert tone="warn">
            <div>{connected ? "Use this only when this " + word + " was sent outside SJMR (for example uploaded by hand at your provider). A document sent from SJMR is locked by itself when the provider approves it, if that setting is on." : "Use this after you uploaded the e-invoice file at your provider."} From then on this {word} cannot be edited or deleted.</div>
            <div className="mt-2 flex gap-2">
              <Button type="button" disabled={busy} onClick={() => void run(() => markEInvoiceSent({ data: { kind, id } }))}>{busy ? "Saving..." : "Yes, it was sent"}</Button>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setStep("")}>Cancel</Button>
            </div>
          </Alert>
        ) : null}
        {state && step === "unlock" ? (
          <Alert tone="warn">
            <label className="block">
              <span className="font-semibold">Why is it unlocked? (kept in the audit trail)</span>
              <input className="mt-1 w-full rounded border border-border bg-surface px-2 py-1" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
            </label>
            <div className="mt-2 flex gap-2">
              <Button
                type="button"
                disabled={busy || reason.trim().length < 5}
                onClick={() => {
                  void (async () => {
                    const pin = await askHiSecPin(`Unlock the e-invoice mark of this ${word}`);
                    if (!pin) return;
                    await run(() => unlockEInvoice({ data: { kind, id, reason, hiSecPin: pin } }));
                  })();
                }}
              >
                {busy ? "Saving..." : "Unlock with Hi-Sec PIN"}
              </Button>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setStep("")}>Cancel</Button>
            </div>
          </Alert>
        ) : null}
        {err ? <Alert tone="danger">{err}</Alert> : null}
      </div>
    </div>
  );
}

/**
 * Check the saved e-invoice on the main PC or, with consent, through the separately licensed PintLint service.
 */
export function EInvoicePintlint({ kind, id }: { kind: "invoice" | "credit-note"; id: string }) {
  const on = useEInvoiceOn();
  const [offer, setOffer] = useState<PintOffer | null>(null);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [result, setResult] = useState<PintCheck | null>(null);
  useEffect(() => {
    let alive = true;
    if (on && id) void pintlintOffer().then((o) => { if (alive) setOffer(o); });
    return () => { alive = false; };
  }, [on, id]);
  // Community Edition: the PINT AE 1.0.5 check on this PC needs saxon-js, which is not open source, so it is not included.
  if (!on || !id) return null;
  const run = async (type: "pintlint") => {
    setBusy(true);
    setAsk(false);
    setProblems([]);
    setResult(null);
    try {
      const built = await einvoiceFile({ data: { kind, id } });
      if (built.problems.length || !built.xml) {
        setProblems(built.problems.length ? built.problems : ["The e-invoice file could not be built."]);
      } else {
        setResult(await checkWithPintlint(built.xml));
        if (type === "pintlint") void pintlintOffer(true).then(setOffer);
      }
    } catch (e) {
      setProblems([e instanceof Error ? e.message : "The e-invoice file could not be built."]);
    } finally {
      setBusy(false);
    }
  };
  const left = offer && offer.max > 0 ? Math.max(0, offer.max - offer.used) : null;
  const local = false;
  const checkName = "PintLint";
  const olderPintlint = false;
  return (
    <div className="contents text-sm">
      {!ask && offer?.enabled ? (
        <Button type="button" variant="secondary" className="order-1" disabled={busy} onClick={() => setAsk(true)}>
          {busy && !local ? "Checking…" : "Check with PintLint"}
        </Button>
      ) : null}
      <div className="order-2 w-full space-y-2 empty:hidden">
      {ask ? (
        <Alert tone="warn">
          <div>This sends the e-invoice of this {kind === "invoice" ? "invoice" : "credit note"} (customer name, TRN and amounts) to pintlint.com to be checked.</div>
          {left !== null ? <div className="mt-1">Checks left today: {left}.</div> : null}
          <div className="mt-2 flex gap-2">
            <Button type="button" onClick={() => void run("pintlint")}>Yes, check it</Button>
            <Button type="button" variant="secondary" onClick={() => setAsk(false)}>Cancel</Button>
          </div>
        </Alert>
      ) : null}
      {problems.length ? (
        <Alert tone="warn">
          <div className="font-semibold">The e-invoice file is not made, so it was not checked:</div>
          <ul className="list-disc pl-5">{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
        </Alert>
      ) : null}
      {result && !result.ok ? <Alert tone="danger">{result.error}</Alert> : null}
      {result && result.ok ? (
        <>
          <Alert tone={result.valid ? (olderPintlint ? "warn" : "success") : "danger"}>
            {result.valid ? `${checkName} found no errors.` : `${checkName} found validation errors. Fix them and check again.`}
            {!local && result.spec ? ` (${result.spec})` : ""}
          </Alert>
          {result.errors.length ? (
            <ul className="list-disc space-y-1 pl-5">
              {result.errors.map((f, i) => <li key={i}><span className="font-semibold">{f.rule}</span> {f.message}{f.fix ? <span className="text-muted"> Fix: {f.fix}</span> : null}</li>)}
            </ul>
          ) : null}
          {result.warnings.length ? (
            <div>
              <div className="font-semibold">Warnings</div>
              <ul className="list-disc space-y-1 pl-5">
                {result.warnings.map((f, i) => <li key={i}><span className="font-semibold">{f.rule}</span> {f.message}</li>)}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
      </div>
    </div>
  );
}

/**
 * Fix 273: the whole e-invoice area of a saved tax invoice or credit note as ONE panel: a heading, one row of buttons (file,
 * mark / provider actions, check) and the messages under it. Renders nothing while e-invoicing is off.
 */
export function EInvoicePanel({ kind, id }: { kind: "invoice" | "credit-note"; id: string }) {
  const on = useEInvoiceOn();
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [done, setDone] = useState("");
  // Fix 279: a consumer sale (customer without a TRN, B2C) is not e-invoiced: a plain note replaces the buttons
  const [applies, setApplies] = useState<{ applies: boolean; notice: string } | null>(null);
  useEffect(() => {
    if (!on || !id) return;
    let alive = true;
    einvoiceApplies({ data: { kind, id } }).then((a) => { if (alive) setApplies(a); }).catch(() => { if (alive) setApplies({ applies: true, notice: "" }); });
    return () => { alive = false; };
  }, [on, kind, id]);
  if (!on || !id) return null;
  if (!applies) return null;
  if (!applies.applies) {
    return (
      <Card className="space-y-1 text-sm">
        <h2 className="font-semibold">E-invoice</h2>
        <p className="text-muted">{applies.notice}</p>
      </Card>
    );
  }
  return (
    <Card className="space-y-3 text-sm">
      <div>
        <h2 className="font-semibold">E-invoice</h2>
        <p className="text-xs text-muted">{kind === "invoice" ? "UAE e-invoice of this tax invoice." : "UAE e-invoice of this credit note."} Send it from here, or save the file and upload it at your provider.</p>
      </div>
      {kind === "credit-note" ? <CreditReasonPicker id={id} /> : null}
      <div className="flex flex-wrap items-start gap-2">
        <Button
          type="button"
          variant="secondary"
          className="order-1"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setProblems([]);
            setDone("");
            makeEInvoiceFile(kind, id)
              .then((r) => (r.ok ? setDone(`E-invoice file saved: ${r.fileName}. Nothing was sent.`) : setProblems(r.problems)))
              .catch((e) => setProblems([e instanceof Error ? e.message : "The e-invoice file could not be built."]))
              .finally(() => setBusy(false));
          }}
        >
          {busy ? "Building..." : "E-invoice file (XML)"}
        </Button>
        <EInvoiceSentBox kind={kind} id={id} />
        <EInvoicePintlint kind={kind} id={id} />
        <EInvoiceProviderBox kind={kind} id={id} />
        <div className="order-2 w-full space-y-2 empty:hidden">
          {done ? <Alert tone="success">{done}</Alert> : null}
          {problems.length ? (
            <Alert tone="warn">
              <div className="font-semibold">The e-invoice file is not made:</div>
              <ul className="list-disc pl-5">{problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
            </Alert>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

/** Kept for older callers: same as the panel. */
export const EInvoiceButton = EInvoicePanel;
