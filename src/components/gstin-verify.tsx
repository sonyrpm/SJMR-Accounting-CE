import { useState } from "react";
import { verifyGstin, type GstinCheck } from "@/lib/server/gst-einvoice";
import { normalizeRegime } from "@/lib/tax/meta";
import { useApp } from "@/lib/use-app";
import { Alert, Button } from "@/components/ui";

/**
 * Fix 367: "Verify GSTIN" under the GSTIN box of a customer or vendor (India, e-invoice portal on).
 * Asks the GST e-invoice portal (through WhiteBooks) whether the GSTIN exists and is active, and shows its name and address.
 * Nothing is saved by the lookup; "Fill empty fields" only fills boxes that are empty.
 */
export type GstinFill = { name: string; address: string; city: string; pin: string };

export function GstinVerify({ gstin, party, onFill }: { gstin: string; party: "customer" | "vendor"; onFill: (fill: GstinFill) => void }) {
  const { settings } = useApp();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<GstinCheck | null>(null);
  const [err, setErr] = useState("");
  const on = normalizeRegime(settings?.tax_regime) === "IN" && settings?.gst_einvoice_applicable === true;
  if (!on) return null;
  const run = async () => {
    setBusy(true);
    setErr("");
    setResult(null);
    try {
      setResult(await verifyGstin({ data: { gstin, party } }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "The GSTIN could not be checked.");
    } finally {
      setBusy(false);
    }
  };
  const good = result && result.ok ? result : null;
  return (
    <div className="space-y-2 text-sm sm:col-span-2" data-gstin-verify>
      <Button type="button" variant="secondary" disabled={busy || !gstin.trim()} onClick={() => void run()}>{busy ? "Checking..." : "Verify GSTIN"}</Button>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {result && !result.ok ? <Alert tone="danger">{result.error}</Alert> : null}
      {good ? (
        <Alert tone={good.active && !good.blocked ? "success" : "warn"}>
          <div className="font-semibold">{good.verdict}</div>
          <div className="mt-1 text-xs">
            {good.legalName ? <div>Legal name: {good.legalName}</div> : null}
            {good.tradeName && good.tradeName !== good.legalName ? <div>Trade name: {good.tradeName}</div> : null}
            {good.address || good.city || good.pin ? <div>Address: {[good.address, good.city, good.pin].filter(Boolean).join(", ")}</div> : null}
            {good.stateCode ? <div>State code: {good.stateCode}</div> : null}
            {good.taxpayerType ? <div>Taxpayer type: {good.taxpayerType}</div> : null}
            {good.sandbox ? <div className="mt-1">This answer is from the test portal (Sandbox).</div> : null}
          </div>
          <Button type="button" variant="secondary" className="mt-2" onClick={() => onFill({ name: good.tradeName || good.legalName, address: good.address, city: good.city, pin: good.pin })}>Fill empty fields</Button>
        </Alert>
      ) : null}
    </div>
  );
}
