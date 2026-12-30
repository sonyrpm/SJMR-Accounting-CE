import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { ewayBody, portalDay } from "./eway-bill.ts";

const IRN = "c".repeat(64);
const base = { irn: IRN, distance: 120, mode: "1", vehicleNo: "kl 07-cd 1234" };

test("Fix 364: the e-way bill body: road needs a vehicle or a transporter, the vehicle number is cleaned, the distance is checked", () => {
  const ok = ewayBody(base);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.body, { Irn: IRN, Distance: 120, TransMode: "1", VehNo: "KL07CD1234", VehType: "R" });
  assert.equal(ewayBody({ ...base, vehicleNo: "" }).ok, false, "road without vehicle or transporter");
  const byTransporter = ewayBody({ ...base, vehicleNo: "", transporterId: "27AAPFU0939F1ZV", transporterName: "Fast Freight" });
  assert.equal(byTransporter.ok, true);
  if (byTransporter.ok) assert.deepEqual(byTransporter.body, { Irn: IRN, Distance: 120, TransMode: "1", TransId: "27AAPFU0939F1ZV", TransName: "Fast Freight" });
  assert.equal(ewayBody({ ...base, vehicleNo: "HELLO" }).ok, false);
  assert.equal(ewayBody({ ...base, transporterId: "BADGSTIN" }).ok, false);
  assert.equal(ewayBody({ ...base, distance: 4001 }).ok, false);
  assert.equal(ewayBody({ ...base, distance: -1 }).ok, false);
  assert.equal(ewayBody({ ...base, distance: "12.5" }).ok, false);
  assert.equal(ewayBody({ ...base, distance: 0 }).ok, true, "0 = the portal works it out");
  assert.equal(ewayBody({ ...base, irn: "short" }).ok, false);
  assert.equal(ewayBody({ ...base, mode: "9" }).ok, false);
});

test("Fix 364: rail, air and ship need the transport document and its date", () => {
  assert.equal(ewayBody({ irn: IRN, distance: 900, mode: "2" }).ok, false);
  const ok = ewayBody({ irn: IRN, distance: 900, mode: "2", docNo: "RR-77", docDate: "2026-11-10" });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.body, { Irn: IRN, Distance: 900, TransMode: "2", TransDocNo: "RR-77", TransDocDt: "10/11/2026" });
});

test("Fix 364: the portal's date text becomes a day", () => {
  assert.equal(portalDay("2026-11-17 10:30:00"), "2026-11-17");
  assert.equal(portalDay("17/11/2026 10:30:00"), "2026-11-17");
  assert.equal(portalDay("nonsense"), "");
});

test("Fix 364: wiring (button after the IRN, action in the manifest, connector method, dev map)", () => {
  const r = (f: string) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");
  assert.match(r("src/components/gst-portal-box.tsx"), /done && kind === "invoice" \? <EwayBillPart/);
  assert.match(r("desktop/server-fns-manifest.mjs"), /gst-einvoice\.generateEwayBill/);
  assert.match(r("desktop/gst-einvoice.mjs"), /GENERATE_EWAYBILL/);
  assert.match(r("desktop/books-server.mjs"), /action === "ewayBill"/);
});
