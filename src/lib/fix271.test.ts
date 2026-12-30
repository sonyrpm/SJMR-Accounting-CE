import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { LOCAL_FAILED, LOCAL_SENDING, reasonsText, sendAllowed, sendQuestion, statusTone, statusWords, taxStatusWords, type ProviderDocState } from "./einvoice-provider.ts";
import { claimSend, failSend, readProviderState, saveProviderState } from "./server/einvoice-provider-rows.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const st = (status: string, env: "SANDBOX" | "LIVE" = "SANDBOX", at = new Date().toISOString()): ProviderDocState => ({ provider: "aigentrix", env, entryId: "1", status, taxStatus: "", message: "", at });

// ---------------------------------------------------------------- the pure rules

test("statuses are in plain words, with a tone for the screen", () => {
  assert.equal(statusWords(""), "Not sent to the provider");
  assert.match(statusWords("DELIVERED"), /Delivered to the buyer's provider/);
  assert.match(statusWords("DRAFT"), /not sent/);
  assert.equal(statusWords("SOMETHING_NEW"), "Status: SOMETHING_NEW");
  assert.match(taxStatusWords("REPORTING_CONFIRMED"), /report received/);
  assert.equal(taxStatusWords(""), "");
  assert.equal(statusTone("DELIVERED"), "ok");
  assert.equal(statusTone("ACKNOWLEDGED"), "ok");
  assert.equal(statusTone("REJECTED"), "bad");
  assert.equal(statusTone(LOCAL_FAILED), "bad");
  assert.equal(statusTone("DRAFT"), "wait");
  assert.equal(statusTone("SENDING"), "wait");
  assert.equal(statusTone(""), "none");
});

test("a delivered Live e-invoice is never sent twice; Sandbox may be repeated; a send under way blocks both", () => {
  assert.equal(sendAllowed(null, "LIVE").ok, true);
  for (const s of ["", LOCAL_FAILED, "DRAFT", "VALIDATION_FAILED", "REJECTED", "ERROR", "TRANSMISSION_FAILED"]) assert.equal(sendAllowed(st(s, "LIVE"), "LIVE").ok, true, s);
  for (const s of ["SUBMITTED", "PROCESSING", "VALIDATION_PASSED", "SENDING", "DELIVERED", "ACKNOWLEDGED"]) {
    const r = sendAllowed(st(s, "LIVE"), "LIVE");
    assert.equal(r.ok, false, s);
    assert.match((r as { reason: string }).reason, /not sent twice/);
  }
  assert.equal(sendAllowed(st("DELIVERED", "SANDBOX"), "SANDBOX").ok, true, "testing can be repeated");
  assert.equal(sendAllowed(st("DELIVERED", "SANDBOX"), "LIVE").ok, true, "a test send does not count for Live");
  const under = sendAllowed(st(LOCAL_SENDING, "LIVE"), "LIVE");
  assert.equal(under.ok, false);
  assert.match((under as { reason: string }).reason, /already under way/);
  assert.equal(sendAllowed(st(LOCAL_SENDING, "SANDBOX"), "SANDBOX").ok, false);
  const old = new Date(Date.now() - 11 * 60000).toISOString();
  assert.equal(sendAllowed(st(LOCAL_SENDING, "LIVE", old), "LIVE").ok, true, "a lost send may be started again after ten minutes");
});

test("the question before sending says what leaves the PC, and where", () => {
  assert.match(sendQuestion("Aigentrix", "SANDBOX", "invoice", false), /SANDBOX \(testing\).*locked if .Lock the document automatically/);
  assert.match(sendQuestion("Aigentrix", "LIVE", "credit note", false), /LIVE mode.*Peppol.*locked/);
  assert.match(sendQuestion("Aigentrix", "LIVE", "invoice", true), /to be checked.*not delivered|Nothing is delivered/);
  assert.match(sendQuestion("Aigentrix", "SANDBOX", "invoice", false), /customer name, TRN, amounts/);
  assert.equal(reasonsText(["a", "b"]), "- a\n- b");
  assert.match(reasonsText(Array.from({ length: 9 }, (_, i) => `r${i}`), 6), /and 3 more/);
});

// ---------------------------------------------------------------- the state columns, with a real database

async function books() {
  const db = new PGlite();
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) await db.exec(read("migrations/" + name));
  const sql = { query: async <T>(text: string, params: unknown[] = []) => JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows)) as T[] } as unknown as Sql;
  await db.exec(`insert into settings(id, company_name) values ('company', 'Al Noor') on conflict (id) do nothing;
    insert into customers(id,customer_code,name) values ('c1','C1','Noor');
    insert into invoices(id,invoice_no,invoice_date,customer_id,subtotal,discount,vat_amount,total_amount,balance,status,vat_kind,payment_method)
      values ('i1','A-1','2026-10-01','c1',100,0,5,105,105,'ISSUED','STANDARD','CREDIT');
    insert into credit_notes(id,credit_note_no,credit_date,customer_id,invoice_id,amount,vat_amount,reason) values ('n1','CN-1','2026-10-05','c1','i1',10,0.5,'returned');`);
  return { db, sql };
}

test("the provider state is stored on the invoice and the credit note; a send is claimed once", async () => {
  const { db, sql } = await books();
  try {
    assert.equal(await readProviderState(sql, "invoice", "i1"), null);
    assert.equal(await claimSend(sql, "invoice", "i1", "aigentrix", "SANDBOX"), true, "first claim");
    assert.equal(await claimSend(sql, "invoice", "i1", "aigentrix", "SANDBOX"), false, "a double click is refused");
    assert.equal((await readProviderState(sql, "invoice", "i1"))?.status, LOCAL_SENDING);
    await failSend(sql, "invoice", "i1", "Could not reach the provider.");
    const failed = await readProviderState(sql, "invoice", "i1");
    assert.equal(failed?.status, LOCAL_FAILED);
    assert.match(failed?.message || "", /Could not reach/);
    assert.equal(await claimSend(sql, "invoice", "i1", "aigentrix", "LIVE"), true, "after a failure it may be claimed again");
    await saveProviderState(sql, "invoice", "i1", { provider: "aigentrix", env: "LIVE", entryId: "67300", status: "SUBMITTED" });
    const done = await readProviderState(sql, "invoice", "i1");
    assert.deepEqual({ ...done, at: "" }, { provider: "aigentrix", env: "LIVE", entryId: "67300", status: "SUBMITTED", taxStatus: "", message: "", at: "" });
    assert.ok(done?.at);
    await failSend(sql, "invoice", "i1", "late failure");
    assert.equal((await readProviderState(sql, "invoice", "i1"))?.status, "SUBMITTED", "a late failure never overwrites an accepted state");
    await saveProviderState(sql, "invoice", "i1", { provider: "aigentrix", env: "LIVE", entryId: "67300", status: "DELIVERED", taxStatus: "REPORTING_CONFIRMED" });
    assert.equal((await readProviderState(sql, "invoice", "i1"))?.taxStatus, "REPORTING_CONFIRMED");
    // credit notes use the same columns
    assert.equal(await claimSend(sql, "credit-note", "n1", "aigentrix", "SANDBOX"), true);
    await saveProviderState(sql, "credit-note", "n1", { provider: "aigentrix", env: "SANDBOX", entryId: "5", status: "DRAFT", message: "saved, not sent" });
    assert.equal((await readProviderState(sql, "credit-note", "n1"))?.message, "saved, not sent");
    // a claim older than the limit is taken over
    await db.exec("update invoices set einvoice_status = 'SJMR_SENDING', einvoice_status_at = now() - interval '11 minutes' where id = 'i1'");
    assert.equal(await claimSend(sql, "invoice", "i1", "aigentrix", "SANDBOX"), true, "a lost claim is taken over");
  } finally {
    await db.close();
  }
});

// ---------------------------------------------------------------- where it is wired

test("wiring: actions, main-PC hook, switch, packing", () => {
  const manifest = read("desktop/server-fns-manifest.mjs");
  for (const n of ["providerStatus", "providerDocState"]) assert.match(manifest.slice(0, manifest.indexOf("export const WRITE_NAMES")), new RegExp(`ae-einvoice\\.${n}`));
  for (const n of ["saveProviderConfig", "testProvider", "checkWithProvider", "sendToProvider", "refreshProviderStatus"]) assert.match(manifest.slice(manifest.indexOf("export const WRITE_NAMES")), new RegExp(`ae-einvoice\\.${n}`));
  const actions = read("src/lib/server/ae-einvoice.ts");
  // every provider action is UAE only, needs the e-invoicing switch, and a permission
  for (const n of ["providerStatus", "saveProviderConfig", "testProvider", "providerDocState", "checkWithProvider", "sendToProvider", "refreshProviderStatus"]) {
    const at = actions.indexOf(`name: "ae-einvoice.${n}"`);
    assert.ok(at > 0, n);
    const body = actions.slice(at, actions.indexOf("createServerFn(", at + 10) > 0 ? actions.indexOf("createServerFn(", at + 10) : undefined);
    assert.match(body, /requireModule\(/, `${n} checks a permission`);
    assert.match(body, /assertUaeBooks|const on = /, `${n} is UAE only / switch aware`);
  }
  // the key is never returned or sent through a window
  assert.equal(/apiKey/.test(actions.slice(actions.indexOf("export const providerStatus"), actions.indexOf("export const saveProviderConfig"))), false, "status never reads the key");
  const host = read("desktop/server-fns-host.mjs");
  assert.match(host, /einvoiceProvider: \(action, data\) => \{[\s\S]*mainWindow: callerInfo\.localTrusted === true/);
  const server = read("desktop/books-server.mjs");
  assert.match(server, /createEInvoiceProvider\(\{ root: \(\) => dataRoot\(\), companyId: \(\) => openCompanyId\(\), allowed:/);
  assert.match(server, /if \(action === "configure"\) return einvoiceProvider\.configure\(data, caller\)/);
  assert.match(server, /The licence is read-only\. Sending e-invoices is unavailable/);
  for (const f of ["scripts/pack-windows.mjs", "scripts/pack-electron.mjs"]) assert.match(read(f), /einvoice-provider\.mjs/, f);
  assert.match(read("desktop/company-delete.mjs"), /forgetProviderKey\(root, id\)/, "a deleted company loses its provider key");
  const pack = read("scripts/pack-windows.mjs");
  assert.equal((pack.match(/^\s+"einvoice-provider\.mjs",$/gm) || []).length, 1, "the program file list of the Windows pack");
  assert.equal((pack.match(/\["einvoice-provider\.mjs", "einvoice-provider\.mjs"\]/g) || []).length, 1, "the copy list of the Windows pack");
  // screens
  assert.match(read("src/components/einvoice-button.tsx"), /<EInvoiceProviderBox kind=\{kind\} id=\{id\} \/>/);
  assert.match(read("src/components/invoice-form.tsx"), /<EInvoicePanel kind="invoice" id=\{currentId\} \/>/);
  assert.match(read("src/routes/_authed/settings.tsx"), /form\.einvoice_enabled && form\.einvoice_free_plan === false \? <EInvoiceProviderRows\b/);
  // a Live send locks the document the way a marked-as-sent document is locked, a Sandbox send does not
  assert.doesNotMatch(actions, /if \(env === "LIVE" && submitted\) await markSentRow\(/, "Fix 278: sending never locks; Refresh status locks when the provider approves");
  assert.match(actions, /claimSend\(sql, kind, id, cfg\.provider, env, request\)/); // Fix 486: the exact request is saved with the claim
});
