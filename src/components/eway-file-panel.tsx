import { useEffect, useState } from "react";
import { ewayFile } from "@/lib/server/gst-returns";
import { getGstExtra } from "@/lib/server/gst-extra";
import { downloadTextFile } from "@/lib/download-text";
import { EWAY_MODES } from "@/lib/eway-bill";
import { Alert, Button } from "@/components/ui";

/**
 * Fix 366: make the e-way bill file for manual upload on the e-way bill portal (no IRN needed).
 * The same transport details as the portal form; nothing is sent and nothing is saved.
 */
export function EwayFilePanel({ id, onClose }: { id: string; onClose: () => void }) {
  const [f, setF] = useState({ distance: "0", mode: "1", vehicleNo: "", vehicleType: "R", transporterId: "", transporterName: "", docNo: "", docDate: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; list?: string[] } | null>(null);
  useEffect(() => {
    getGstExtra({ data: { id } })
      .then((x) => setF((p) => ({ ...p, vehicleNo: p.vehicleNo || x.vehicleNo || "", docNo: p.docNo || x.lrNo || "" })))
      .catch(() => undefined);
  }, [id]);
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }));
  const make = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await ewayFile({ data: { id, ...f } });
      if (r.problems.length) setMsg({ ok: false, text: "The e-way bill file was not made:", list: r.problems });
      else {
        downloadTextFile(r.fileName, r.json);
        setMsg({ ok: true, text: "E-way bill JSON saved. On the e-way bill portal open Generate in bulk and upload this file.", list: r.warnings });
      }
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "The e-way bill file could not be made." });
    } finally {
      setBusy(false);
    }
  };
  const input = "h-9 w-full rounded-md border border-border bg-surface px-2 text-sm";
  return (
    <div className="space-y-2 rounded-lg border border-border p-3 text-sm" data-eway-file>
      <div className="font-semibold">E-way bill file (manual upload)</div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1"><span className="text-xs text-muted">Transport mode</span>
          <select className={input} value={f.mode} onChange={(e) => set("mode", e.target.value)}>{Object.entries(EWAY_MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="space-y-1"><span className="text-xs text-muted">Distance (km, 0 = from the PIN codes)</span>
          <input className={input} inputMode="numeric" value={f.distance} onChange={(e) => set("distance", e.target.value.replace(/\D/g, "").slice(0, 4))} /></label>
        {f.mode === "1" ? (
          <>
            <label className="space-y-1"><span className="text-xs text-muted">Vehicle number (may be left empty)</span>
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
        <label className="space-y-1"><span className="text-xs text-muted">Transporter GSTIN</span>
          <input className={`${input} font-mono`} value={f.transporterId} onChange={(e) => set("transporterId", e.target.value.toUpperCase().replace(/\s/g, "").slice(0, 15))} /></label>
        <label className="space-y-1"><span className="text-xs text-muted">Transporter name</span>
          <input className={input} value={f.transporterName} onChange={(e) => set("transporterName", e.target.value.slice(0, 100))} /></label>
      </div>
      <div className="flex gap-2">
        <Button type="button" disabled={busy} onClick={() => void make()}>{busy ? "Making..." : "Download the JSON file"}</Button>
        <Button type="button" variant="secondary" onClick={onClose}>Close</Button>
      </div>
      {msg ? (
        <Alert tone={msg.ok ? "success" : "danger"}>
          <div>{msg.text}</div>
          {msg.list && msg.list.length ? <ul className="mt-1 list-disc ps-5 text-xs">{msg.list.map((x, i) => <li key={i}>{x}</li>)}</ul> : null}
        </Alert>
      ) : null}
    </div>
  );
}
