import { parseGstin } from "@/lib/tax/packs/in/gstin";

/**
 * Fix 364: the transport details an e-way bill needs, checked and turned into the body the e-invoice portal takes
 * (`GENERATE_EWAYBILL`: made from the invoice's IRN). Pure rules, no database and no network.
 */
export type EwayInput = {
  irn: string;
  distance: number | string;
  mode: string;
  vehicleNo?: string;
  vehicleType?: string;
  transporterId?: string;
  transporterName?: string;
  docNo?: string;
  docDate?: string;
};

export const EWAY_MODES: Record<string, string> = { "1": "Road", "2": "Rail", "3": "Air", "4": "Ship" };
const VEHICLE = /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}$/;
const clean = (v: unknown, max: number) => Array.from(String(v ?? "")).filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127).join("").trim().slice(0, max);
const ddmmyyyy = (iso: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso); return m ? `${m[3]}/${m[2]}/${m[1]}` : ""; };

export function ewayBody(raw: EwayInput): { ok: true; body: Record<string, unknown> } | { ok: false; problem: string } {
  const irn = clean(raw.irn, 64).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(irn)) return { ok: false, problem: "The invoice has no IRN yet. Send it to the e-invoice portal first." };
  const mode = clean(raw.mode, 1) || "1";
  if (!EWAY_MODES[mode]) return { ok: false, problem: "Choose the transport mode: Road, Rail, Air or Ship." };
  const distance = Number(raw.distance);
  if (!Number.isInteger(distance) || distance < 0 || distance > 4000) return { ok: false, problem: "The distance is a whole number of kilometres from 0 to 4000. Use 0 to let the portal work it out from the PIN codes." };
  const vehicle = clean(raw.vehicleNo, 20).toUpperCase().replace(/[\s-]/g, "");
  const transId = clean(raw.transporterId, 15).toUpperCase();
  if (transId && !parseGstin(transId).ok) return { ok: false, problem: "The transporter GSTIN is not in the GSTIN format. Leave it empty if you carry the goods yourself." };
  const docNo = clean(raw.docNo, 15);
  const docDate = clean(raw.docDate, 10);
  const body: Record<string, unknown> = { Irn: irn, Distance: distance, TransMode: mode };
  if (mode === "1") {
    if (!vehicle && !transId) return { ok: false, problem: "For road transport give the vehicle number, or the transporter GSTIN." };
    if (vehicle && !VEHICLE.test(vehicle)) return { ok: false, problem: "The vehicle number looks like KL07CD1234 (state letters, number, letters, four digits)." };
    if (vehicle) { body.VehNo = vehicle; body.VehType = raw.vehicleType === "O" ? "O" : "R"; }
  } else {
    if (!docNo || !ddmmyyyy(docDate)) return { ok: false, problem: "For rail, air or ship give the transport document number and its date." };
  }
  if (transId) body.TransId = transId;
  const name = clean(raw.transporterName, 100);
  if (name) body.TransName = name;
  if (docNo) body.TransDocNo = docNo;
  if (ddmmyyyy(docDate)) body.TransDocDt = ddmmyyyy(docDate);
  return { ok: true, body };
}

/** The day of the portal's date text ("2026-11-17 10:15:00" or "17/11/2026 10:15:00") as yyyy-mm-dd. */
export function portalDay(text: string): string {
  const s = String(text || "").trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dm = /^(\d{2})[/-](\d{2})[/-](\d{4})/.exec(s);
  return dm ? `${dm[3]}-${dm[2]}-${dm[1]}` : "";
}
