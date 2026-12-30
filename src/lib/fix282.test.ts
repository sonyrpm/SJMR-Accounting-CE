// Fix 282: bulk edit of customers and vendors. Pure rules: what a row becomes, what is refused, what Undo may put back; plus the wiring.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  canUndoParty,
  describePartySpec,
  normalizePartyRowSpec,
  normalizePartySpec,
  partySpecFields,
  partySpecNeedsPin,
  partyToken,
  planParties,
  type BulkPartyRow,
  type PartyCtx,
} from "./bulk-edit-parties.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const row = (o: Partial<BulkPartyRow> = {}): BulkPartyRow => ({ id: "c1", code: "C001", name: "Alpha", taxId: "", placeId: "", placeName: "", city: "", active: true, whatsappEnabled: false, whatsappAuto: false, ...o });
const ctx = (problem = ""): PartyCtx => ({
  side: "customer",
  places: new Map([["p1", { name: "Ajman", code: "AJM" }], ["p2", { name: "Dubai", code: "DXB" }]]),
  placeProblem: (r) => (r.taxId === "clash" ? problem || "state differs" : ""),
});

test("a spec holds only ticked fields; empty and wrong values are refused with a plain reason", () => {
  assert.deepEqual(normalizePartySpec({ placeId: " p1 ", city: " Ajman " }, "customer"), { ok: true, spec: { placeId: "p1", city: "Ajman" } });
  for (const [raw, words] of [[{}, /at least one field/], [null, /at least one field/], [{ placeId: "" }, /place of supply/], [{ city: " " }, /Enter the city/], [{ city: "x".repeat(81) }, /too long/], [{ active: 1 }, /Active or Inactive/], [{ whatsappAuto: "on" }, /On or Off/]] as const) {
    const r = normalizePartySpec(raw, "customer");
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, words);
  }
  const v = normalizePartySpec({ whatsappEnabled: true }, "supplier");
  assert.equal(v.ok, false);
  if (!v.ok) assert.match(v.error, /customers only/);
  assert.deepEqual(normalizePartyRowSpec({}, "customer"), { ok: true, spec: {} }, "one party of a per-row entry may stay empty");
  // a tax number, a name, a code or a balance can never be part of a spec
  const extra = normalizePartySpec({ city: "A", trn: "1", name: "X", balance: 0, customer_code: "Z" }, "customer");
  assert.deepEqual(extra, { ok: true, spec: { city: "A" } });
});

test("plan: change, same and refused rows; only changed columns are written and remembered", () => {
  const rows = [row(), row({ id: "c2", placeId: "p1", placeName: "Ajman", city: "Ajman" }), row({ id: "c3", taxId: "clash" })];
  const plans = planParties(rows, { placeId: "p1", city: "Ajman" }, ctx());
  assert.deepEqual(plans.map((p) => p.status), ["change", "same", "refused"]);
  assert.deepEqual(plans[0].after, { place_of_supply_id: "p1", city: "Ajman" });
  assert.deepEqual(plans[0].before, { place_of_supply_id: "", city: "" });
  assert.deepEqual(plans[0].changes.map((c) => [c.label, c.before, c.after]), [["Place of supply", "—", "Ajman"], ["City", "—", "Ajman"]]);
  assert.match(plans[2].reason, /state differs/);
  assert.deepEqual(plans[2].after, {}, "a refused row writes nothing, not even its good fields");
  const gone = planParties([row()], { placeId: "nope" }, ctx());
  assert.equal(gone[0].status, "refused");
  const status = planParties([row(), row({ id: "c2", active: false })], { active: false, whatsappEnabled: true }, ctx());
  assert.deepEqual(status[0].after, { is_active: false, whatsapp_enabled: true });
  assert.deepEqual(status[1].after, { whatsapp_enabled: true });
  // each one its own values
  const own = planParties([row(), row({ id: "c2" }), row({ id: "c3" })], (r) => (r.id === "c1" ? { city: "A" } : r.id === "c2" ? {} : { error: "bad entry" }), ctx());
  assert.deepEqual(own.map((p) => p.status), ["change", "same", "refused"]);
  assert.equal(own[2].reason, "bad entry");
});

test("the Hi-Sec PIN is asked only for the status; describe, fields, token", () => {
  assert.equal(partySpecNeedsPin({ city: "A", placeId: "p1", whatsappEnabled: true }), false);
  assert.equal(partySpecNeedsPin({ active: true }), true);
  assert.equal(partySpecNeedsPin({ perRow: true, fields: ["city", "place"] }), false);
  assert.equal(partySpecNeedsPin({ perRow: true, fields: ["city", "active"] }), true);
  assert.equal(partySpecNeedsPin(null), false);
  assert.equal(describePartySpec({ placeId: "p1", city: "Ajman", active: false }, "customer", "Ajman"), "Customers: place of supply Ajman, city Ajman, set Inactive");
  assert.equal(describePartySpec({ perRow: true, fields: ["city", "place"] }, "supplier"), "Vendors: each one its own: city, place of supply");
  assert.deepEqual(partySpecFields([{ city: "A" }, { placeId: "p1", active: true }]).sort(), ["active", "city", "place"]);
  assert.equal(partyToken(row()), partyToken(row()));
  assert.notEqual(partyToken(row()), partyToken(row({ city: "B" })));
  assert.notEqual(partyToken(row()), partyToken(row({ taxId: "100" })), "a changed tax number also makes the preview stale (the state rule reads it)");
  assert.equal(partyToken(row()), partyToken(row({ name: "Other" })));
});

test("undo puts the old values back only where the row still has what the bulk edit wrote", () => {
  const wrote = { place_of_supply_id: "p1", city: "Ajman" };
  assert.deepEqual(canUndoParty(row({ placeId: "p1", city: "Ajman" }), wrote), { ok: true });
  const city = canUndoParty(row({ placeId: "p1", city: "Dubai" }), wrote);
  assert.equal(city.ok, false);
  if (!city.ok) assert.match(city.reason, /city was changed again/);
  assert.equal(canUndoParty(row({ placeId: "p2", city: "Ajman" }), wrote).ok, false);
  assert.equal(canUndoParty(row({ active: true }), { is_active: false }).ok, false);
  assert.equal(canUndoParty(row({ whatsappEnabled: false }), { whatsapp_enabled: true }).ok, false);
});

test("wiring: actions on the main PC, permissions, screens", () => {
  const manifest = read("desktop/server-fns-manifest.mjs");
  for (const n of ["previewBulkParties", "applyBulkParties", "undoBulkPartyRun"]) assert.match(manifest, new RegExp(`"bulk-edit-parties\\.${n}"`));
  const server = read("src/lib/server/bulk-edit-parties.ts");
  assert.equal((server.match(/requireModule\(sql, context\.userId, (TABLE\[side\]|t)\.module, "edit"\)/g) || []).length, 3, "every action asks for the edit permission of that list");
  assert.equal((server.match(/requireTick\(staff, "bulkEdit", NO_TICK\)/g) || []).length, 3, "and for the Bulk edit tick");
  assert.equal((server.match(/await withTx\(sql, async \(\) => \{/g) || []).length, 2, "apply and undo save in one transaction");
  assert.doesNotMatch(server, /set[^\n]*\b(balance|trn|name|customer_code|supplier_code)\s*=/, "the tax number, name, code and balance are never written");
  for (const page of ["customers", "vendors"]) {
    const src = read(`src/routes/_authed/${page}.tsx`);
    assert.match(src, /<PartyBulkTools/, page);
    assert.match(src, /can\("bulkEdit", "view"\)/, page);
  }
  assert.match(read("src/components/bulk-edit-parties.tsx"), /Copy to all/);
  assert.match(read("src/lib/server/bulk-edit.ts"), /That bulk edit is not an items bulk edit/);
});
