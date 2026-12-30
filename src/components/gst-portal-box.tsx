import { useCallback, useEffect, useState } from "react";
import { Alert, Button } from "@/components/ui";
import { normalizeRegime } from "@/lib/tax/meta";
import { useApp } from "@/lib/use-app";
import { checkGstEinvoice, gstPortalDocState, gstPortalStatus, sendGstEinvoice, type GstPortalResult, type GstPortalStatus } from "@/lib/server/gst-einvoice";
import type { ProviderDocState } from "@/lib/einvoice-provider";
import { generateEwayBill } from "@/lib/server/gst-einvoice";
import { getGstExtra } from "@/lib/server/gst-extra";
import { EWAY_MODES } from "@/lib/eway-bill";

/**
 * Fix 362: "Send to e-invoice portal" of a saved India tax invoice or credit note. Shown only for an India company that turned the
 * portal on in Settings and whose credentials are saved on the main PC. The IRN, Ack number and QR come back and are saved with the
 * document; the document is then locked (a credit note corrects it).
 */
/** Fix 364: the e-way bill of an invoice that has its IRN: the transport details, then the portal makes it from the IRN. */
function EwayBillPart({ id, maySend }: { id: string; maySend: boolean }) {
  const [no, setNo] = useState("");
  const [date, setDate] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [f, setF] = useState({ distance: "0", mode: "1", vehicleNo: "", vehicleType: "R", transporterId: "", transporterName: "", docNo: "", docDate: "" });
  useEffect(() => {
    getGstExtra({ data: { id } })
      .then((x) => { setNo(x.eWayNo || ""); setDate(x.eWayDate || ""); setF((p) => ({ ...p, vehicleNo: p.vehicleNo || x.vehicleNo || "", docNo: p.docNo || x.lrNo || "" })); })
      .catch(() => undefined);
  }, [id]);
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }));
  const make = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await generateEwayBill({ data: { id, distance: f.distance, mode: f.mode, vehicleNo: f.vehicleNo, vehicleType: f.vehicleType, transporterId: f.transporterId, transporterName: f.transporterName, docNo: f.docNo, docDate: f.docDate } });
      if (r.ok) { setNo(r.ewayNo); setDate(r.ewayDate); setOpen(false); setMsg({ ok: true, text: r.message }); window.dispatchEvent(new Event("sjmr-einvoice-sent")); }
      else setMsg({ ok: false, text: r.error });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "The e-way bill could not be made." });
    } finally {
      setBusy(false);
    }
  };
  const input = "h-9 w-full rounded-md border border-border bg-surface px-2 text-sm";
  return (
    <div className="space-y-2" data-eway-bill>
      {no ? (
        <Alert tone="success"><div className="font-semibold">E-way bill {no}</div>{date ? <div className="text-xs">Made on {date}</div> : null}</Alert>
      ) : maySend ? (
        <Button type="button" variant="secondary" disabled={busy} onClick={() => { setMsg(null); setOpen((v) => !v); }}>Generate e-way bill</Button>
      ) : null}
      {open && !no ? (
        <div className="grid gap-2 rounded-lg border border-border p-3 text-sm sm:grid-cols-2">
          <label className="space-y-1"><span className="text-xs text-muted">Transport mode</span>
            <select className={input} value={f.mode} onChange={(e) => set("mode", e.target.value)}>{Object.entries(EWAY_MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="space-y-1"><span className="text-xs text-muted">Distance (km, 0 = from the PIN codes)</span>
            <input className={input} inputMode="numeric" value={f.distance} onChange={(e) => set("distance", e.target.value.replace(/\D/g, "").slice(0, 4))} /></label>
          {f.mode === "1" ? (
            <>
              <label className="space-y-1"><span className="text-xs text-muted">Vehicle number</span>
                <input className={`${input} font-mono`} placeholder="KL07CD1234" value={f.vehicleNo} onChange={(e) => set("vehicleNo", e.target.value.toUpperCase().slice(0, 20))} /></label>
              <label className="space-y-1"><span className="text-xs text-muted">Vehicle type</span>
                <select className={input} value={f.vehicleType} onChange={(e) => set("vehicleType", e.target.value)}><option value="R">Regular</option><option value="O">Over dimensional cargo</option></select></label>
            </>
          ) : (
            <>
              <label className="space-y-1"><span className="text-xs text-muted">Transport document no.</span>
                <input className={input} value={f.docNo} onChange={(e) => set("docNo", e.target.value.slice(0, 15))} /></label>
              <label className="space-y-1"><span className="text-xs text-muted">Transport document date</span>
                <input className={input} type="date" value={f.docDate} onChange={(e) => set("docDate", e.target.value)} /></label>
            </>
          )}
          <label className="space-y-1"><span className="text-xs text-muted">Transporter GSTIN (if a transporter carries it)</span>
            <input className={`${input} font-mono`} value={f.transporterId} onChange={(e) => set("transporterId", e.target.value.toUpperCase().replace(/\s/g, "").slice(0, 15))} /></label>
          <label className="space-y-1"><span className="text-xs text-muted">Transporter name</span>
            <input className={input} value={f.transporterName} onChange={(e) => set("transporterName", e.target.value.slice(0, 100))} /></label>
          <div className="flex gap-2 sm:col-span-2">
            <Button type="button" disabled={busy} onClick={() => void make()}>{busy ? "Making..." : "Make the e-way bill"}</Button>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </div>
      ) : null}
      {msg ? <Alert tone={msg.ok ? "success" : "danger"}>{msg.text}</Alert> : null}
    </div>
  );
}

export function GstPortalBox({ kind, id }: { kind: "invoice" | "credit-note"; id: string }) {
  const { settings, can } = useApp();
  const on = normalizeRegime(settings?.tax_regime) === "IN" && settings?.gst_einvoice_applicable === true;
  const maySend = can("einvoiceSend", "view");
  const word = kind === "invoice" ? "invoice" : "credit note";
  const [cfg, setCfg] = useState<GstPortalStatus | null>(null);
  const [state, setState] = useState<ProviderDocState | null>(null);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<GstPortalResult | null>(null);
  const [err, setErr] = useState("");
  const [check, setCheck] = useState<{ ok: boolean; problems: string[]; notes: string[] } | null>(null);
  const load = useCallback(() => {
    gstPortalStatus().then(setCfg).catch(() => setCfg(null));
    gstPortalDocState({ data: { kind, id } }).then(setState).catch(() => setState(null));
  }, [kind, id]);
  useEffect(() => {
    if (on && id) load();
  }, [on, id, load]);
  if (!on || !id || !cfg) return null;
  if (!cfg.ready) {
    return cfg.canConfigure ? <p className="w-full text-xs text-muted">To send e-invoices to the portal from SJMR, save the WhiteBooks credentials in Settings › E-invoicing.</p> : null;
  }
  const done = state?.status === "IRN_GENERATED";
  const send = async () => {
    setAsk(false);
    setBusy(true);
    setErr("");
    setResult(null);
    try {
      const r = await sendGstEinvoice({ data: { kind, id } });
      setResult(r);
      load();
      if (r.ok) window.dispatchEvent(new Event("sjmr-einvoice-sent"));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The e-invoice portal could not be reached.");
    } finally {
      setBusy(false);
    }
  };
  const runCheck = async () => {
    setBusy(true);
    setErr("");
    setResult(null);
    setCheck(null);
    try {
      setCheck(await checkGstEinvoice({ data: { kind, id } }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The check could not be made.");
    } finally {
      setBusy(false);
    }
  };
  const envLabel = cfg.environment === "LIVE" ? "Live" : "Sandbox (testing)";
  return (
    <div className="w-full space-y-2 text-sm" data-gst-portal>
      <div className="flex flex-wrap items-center gap-2">
        {maySend && !done ? (
          <Button type="button" disabled={busy} onClick={() => { setResult(null); setErr(""); setAsk(true); }}>
            {busy ? "Sending..." : "Send to e-invoice portal"}
          </Button>
        ) : null}
        {maySend && !done ? <Button type="button" variant="secondary" disabled={busy} onClick={() => void runCheck()}>Check before sending</Button> : null}
        <span className="text-xs text-muted">{cfg.providerLabel} · {envLabel}</span>
      </div>
      {ask ? (
        <Alert tone="warn">
          <div>
            {cfg.environment === "LIVE"
              ? `This creates the real e-invoice (IRN) of this ${word} at the GST e-invoice portal. After that the ${word} cannot be edited or deleted${kind === "invoice" ? "; a credit note corrects it" : ""}. Send it?`
              : `This sends the ${word} to the portal's test system (Sandbox) to make a test IRN. After that the ${word} is locked like a real one. Send it?`}
          </div>
          <div className="mt-2 flex gap-2">
            <Button type="button" onClick={() => void send()}>Yes, send it</Button>
            <Button type="button" variant="secondary" onClick={() => setAsk(false)}>Cancel</Button>
          </div>
        </Alert>
      ) : null}
      {state ? (
        <Alert tone={done ? "success" : state.status === "SJMR_FAILED" ? "danger" : "warn"}>
          <div className="font-semibold">{done ? "IRN generated at the e-invoice portal" : state.status === "SJMR_FAILED" ? "The last send did not complete" : "Sending to the portal..."}{state.env ? ` (${state.env === "LIVE" ? "Live" : "Sandbox"})` : ""}</div>
          {done && state.entryId ? <div className="break-all font-mono text-xs">IRN {state.entryId}</div> : null}
          {state.message ? <div className="text-xs">{state.message}</div> : null}
        </Alert>
      ) : null}
      {done && kind === "invoice" ? <EwayBillPart id={id} maySend={maySend} /> : null}
      {check ? (
        <Alert tone={check.ok ? "success" : "danger"}>
          <div className="font-semibold">{check.ok ? "Checked: nothing was found that the portal would refuse. Nothing was sent." : "Checked: fix these before sending. Nothing was sent."}</div>
          {check.problems.length ? <ul className="mt-1 list-disc ps-5 text-xs">{check.problems.map((x, i) => <li key={i}>{x}</li>)}</ul> : null}
          {check.notes.length ? <ul className="mt-1 list-disc ps-5 text-xs">{check.notes.map((x, i) => <li key={i}>{x}</li>)}</ul> : null}
          <div className="mt-1 text-xs">These are SJMR's own checks. The portal makes its final checks only when you send (the Sandbox is the test).</div>
        </Alert>
      ) : null}
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {result && result.ok ? <Alert tone="success">{result.message}</Alert> : null}
      {result && !result.ok ? (
        <Alert tone="danger">
          <div className="font-semibold">{result.stage === "file" ? "The e-invoice is not ready, so nothing was sent:" : result.error}</div>
          {result.reasons && result.reasons.length ? <ul className="mt-1 list-disc ps-5 text-xs">{result.reasons.map((x, i) => <li key={i}>{x}</li>)}</ul> : null}
        </Alert>
      ) : null}
    </div>
  );
}
