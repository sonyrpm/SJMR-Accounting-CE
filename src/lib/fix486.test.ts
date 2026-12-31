// Fix 486: AZDAN submission recovery. The status check is offered while "sending",
// recovery asks AZDAN only by the saved ORIGINAL key (never by invoice number), a 404 retry reuses the saved XML and key, an unsure
// answer blocks Send, a refused send can be corrected, and a pending submission locks edit/delete only while e-invoicing is on.
// The end-to-end run (real books server, fake AZDAN behind the host hook) is desktop/fix486.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { azdanSendOpen, LOCAL_FAILED, LOCAL_NOT_FOUND, LOCAL_SENDING, refreshOffered, sendAllowed, type ProviderDocState } from "./einvoice-provider.ts";
import { claimSend, markSubmissionNotFound, readProviderState, readSubmission } from "./server/einvoice-provider-rows.ts";
import { assertEInvoiceNotSent } from "./server/einvoice-lock.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const { createEInvoiceProvider }: any = await import(/* @vite-ignore */ String("../../desktop/einvoice-provider.mjs"));
const st = (status: string, env: "SANDBOX" | "LIVE" = "LIVE", entryId = ""): ProviderDocState => ({ provider: "azdan", env, entryId, status, taxStatus: "", message: "", at: new Date().toISOString() });

// ---------------------------------------------------------------- the screen and the send rule

test("the status check is offered in every saved state, including 'sending'", () => {
  assert.equal(refreshOffered(null), false);
  for (const s of [LOCAL_SENDING, LOCAL_FAILED, LOCAL_NOT_FOUND, "SUBMITTED", "DELIVERED", "FAILED"]) assert.equal(refreshOffered(st(s)), true, s);
  const box = read("src/components/einvoice-provider-box.tsx");
  assert.match(box, /\{refreshOffered\(state\) \? \(/);
  assert.doesNotMatch(box, /state\.status !== "SJMR_SENDING"/, "no longer hidden while sending");
  assert.match(box, /isAzdanProvider\(cfg\.provider\) && !azdanSendOpen\(state, cfg\.environment\)/, "Send follows the same rule as the server");
  assert.match(box, /setErr\(e instanceof Error \? e\.message : "The provider could not be reached\."\);\n\s+if \(what !== "check"\) notifyStatusChanged\(\);\n\s+load\(\);/, "a broken-off send re-reads the state, so the check appears at once");
});

test("AZDAN Send: open when never sent, 404 for the key, refused / failed, or Sandbox to Live; closed while the outcome is unknown", () => {
  assert.equal(azdanSendOpen(null, "LIVE"), true);
  assert.equal(azdanSendOpen(st(LOCAL_NOT_FOUND), "LIVE"), true);
  for (const s of [LOCAL_FAILED, "FAILED", "REJECTED", "VALIDATION_FAILED", "ERROR", "TRANSMISSION_FAILED"]) assert.equal(azdanSendOpen(st(s), "LIVE"), true, s);
  for (const s of [LOCAL_SENDING, "SUBMITTED", "SENDING", "DELIVERED", "REPORTED_TO_FTA", "QUARANTINED"]) assert.equal(azdanSendOpen(st(s), "LIVE"), false, s);
  const old = { ...st(LOCAL_SENDING), at: new Date(Date.now() - 60 * 60000).toISOString() };
  assert.equal(azdanSendOpen(old, "LIVE"), false, "an old 'sending' is not taken as lost for AZDAN: check first");
  assert.equal(sendAllowed(old, "LIVE").ok, true, "(the generic rule would have allowed it)");
  assert.equal(azdanSendOpen(st("DELIVERED", "SANDBOX", "txn_s"), "LIVE"), true, "a Sandbox test moving to Live");
  assert.equal(azdanSendOpen(st(LOCAL_SENDING, "SANDBOX", "txn_s"), "LIVE"), false);
});

test("wiring: the request is claimed before the POST; AZDAN is asked by the saved key only, never the number", () => {
  const actions = read("src/lib/server/ae-einvoice.ts");
  const claim = actions.indexOf("await claimSend(sql, kind, id, cfg.provider, env, request)");
  const submit = actions.indexOf('providerHost()("submit", { xml, key, submit: true');
  assert.ok(claim > 0 && submit > claim, "claimed (with the request) before the file leaves");
  assert.match(actions, /findEntry", \{ documentId: "", xml: request\.xml, key: request\.key/);
  assert.match(actions, /findAtProvider\(azdan \? "" : request\.number, \{ xml, key \}\)/);
  assert.match(actions, /\(r as \{ definitive\?: boolean \}\)\.definitive === true\) await failSend/);
  const mig = read("migrations/0124_einvoice_submission_recovery.sql");
  const repair = read("src/lib/books-repair.ts");
  for (const t of ["invoices", "credit_notes"]) for (const c of ["einvoice_request_no", "einvoice_request_xml", "einvoice_request_key", "einvoice_request_uuid"]) {
    assert.match(mig, new RegExp(`alter table ${t} add column if not exists ${c} text`));
    assert.match(repair, new RegExp(`alter table ${t} add column if not exists ${c} text`));
  }
  assert.match(read("desktop/books-server.mjs"), /submitXml\(data\?\.xml, \{ submit: data\?\.submit === true, key: data\?\.key,/);
});

// ---------------------------------------------------------------- the rows, with a real database (all migrations, 0124 included)

async function books() {
  const db = new PGlite();
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) await db.exec(read("migrations/" + name));
  const sql = { query: async <T>(text: string, params: unknown[] = []) => JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows)) as T[] } as unknown as Sql;
  await db.exec(`insert into settings(id, company_name) values ('company', 'Al Noor') on conflict (id) do nothing;
    insert into customers(id,customer_code,name) values ('c1','C1','Noor');
    insert into invoices(id,invoice_no,invoice_date,customer_id,subtotal,discount,vat_amount,total_amount,balance,status,vat_kind,payment_method)
      values ('i1','FZ-INV/2026/0050','2026-10-01','c1',100,0,5,105,105,'ISSUED','STANDARD','CREDIT');`);
  return { db, sql };
}
const req = (key = "sjmr-u1-aaaaaaaaaaaa", xml = "<Invoice>1</Invoice>") => ({ number: "FZ-INV/2026/0050", xml, key, uuid: "u1" });

test("claim: the request is stored atomically; an unknown outcome is never claimed again; a 404 only with the same key", async () => {
  const { db, sql } = await books();
  try {
    assert.equal(await claimSend(sql, "invoice", "i1", "azdan", "LIVE", { ...req(), number: "OTHER-1" }), false, "the number must be the document's");
    assert.equal(await claimSend(sql, "invoice", "i1", "azdan", "LIVE", req()), true);
    const saved = await readSubmission(sql, "invoice", "i1");
    assert.deepEqual(saved, { number: "FZ-INV/2026/0050", xml: "<Invoice>1</Invoice>", key: "sjmr-u1-aaaaaaaaaaaa", uuid: "u1", provider: "azdan", env: "LIVE" });
    assert.equal(await claimSend(sql, "invoice", "i1", "azdan", "LIVE", req()), false, "a second window / double click");
    await db.exec("update invoices set einvoice_status_at = now() - interval '2 hours' where id = 'i1'");
    assert.equal(await claimSend(sql, "invoice", "i1", "azdan", "LIVE", req()), false, "an old AZDAN 'sending' is not taken over");
    await markSubmissionNotFound(sql, "invoice", "i1", "sjmr-u1-aaaaaaaaaaaa");
    assert.equal((await readProviderState(sql, "invoice", "i1"))?.status, LOCAL_NOT_FOUND);
    assert.equal(await claimSend(sql, "invoice", "i1", "azdan", "LIVE", req("sjmr-u1-bbbbbbbbbbbb", "<Invoice>2</Invoice>")), false, "a 404 retry needs the same key");
    assert.equal(await claimSend(sql, "invoice", "i1", "azdan", "LIVE", req()), true, "same key after a 404");
    // a refusal (nothing recorded): a corrected file may be claimed with its own key, and a later 404 check does not undo the refusal
    await db.exec(`update invoices set einvoice_status = '${LOCAL_FAILED}' where id = 'i1'`);
    await markSubmissionNotFound(sql, "invoice", "i1", "sjmr-u1-aaaaaaaaaaaa");
    assert.equal((await readProviderState(sql, "invoice", "i1"))?.status, LOCAL_FAILED);
    assert.equal(await claimSend(sql, "invoice", "i1", "azdan", "LIVE", req("sjmr-u1-cccccccccccc", "<Invoice>3</Invoice>")), true);
    assert.equal((await readSubmission(sql, "invoice", "i1"))?.key, "sjmr-u1-cccccccccccc");
  } finally {
    await db.close();
  }
});

test("claim without a request (India IRP, Aigentrix tests) keeps the Fix 271 behaviour", async () => {
  const { db, sql } = await books();
  try {
    assert.equal(await claimSend(sql, "invoice", "i1", "whitebooks", "SANDBOX"), true);
    assert.equal(await claimSend(sql, "invoice", "i1", "whitebooks", "SANDBOX"), false);
    await db.exec("update invoices set einvoice_status_at = now() - interval '11 minutes' where id = 'i1'");
    assert.equal(await claimSend(sql, "invoice", "i1", "whitebooks", "SANDBOX"), true, "a lost claim is taken over");
    assert.equal(await readSubmission(sql, "invoice", "i1"), null, "nothing saved for these callers");
  } finally {
    await db.close();
  }
});

test("a pending AZDAN submission locks edit/delete only while e-invoicing is on (Owner 2026-11-26: switch-off bypass kept)", async () => {
  const { db, sql } = await books();
  try {
    await db.exec("update settings set einvoice_enabled = true where id = 'company'");
    await claimSend(sql, "invoice", "i1", "azdan", "LIVE", req());
    for (const s of [LOCAL_SENDING, LOCAL_NOT_FOUND, "SUBMITTED", "SENDING"]) {
      await db.exec(`update invoices set einvoice_status = '${s}' where id = 'i1'`);
      await assert.rejects(() => assertEInvoiceNotSent(sql, "invoice", "i1"), /AZDAN submission/, s);
    }
    await db.exec(`update invoices set einvoice_status = '${LOCAL_FAILED}' where id = 'i1'`);
    await assertEInvoiceNotSent(sql, "invoice", "i1"); // refused: correctable
    await db.exec(`update invoices set einvoice_status = '${LOCAL_SENDING}' where id = 'i1'`);
    await db.exec("update settings set einvoice_enabled = false where id = 'company'");
    await assertEInvoiceNotSent(sql, "invoice", "i1"); // switched off: not locked
  } finally {
    await db.close();
  }
});

// ---------------------------------------------------------------- the main PC's AZDAN connector (fake network)

const XML = `<?xml version="1.0"?><Invoice xmlns:cac="a" xmlns:cbc="b"><cbc:ID>FZ-INV/2026/0050</cbc:ID><cbc:UUID>u-486</cbc:UUID><cac:AccountingSupplierParty><cac:Party><cbc:EndpointID schemeID="0235">1000000000</cbc:EndpointID></cac:Party></cac:AccountingSupplierParty><cac:AccountingCustomerParty><cac:Party><cbc:EndpointID schemeID="0235">1098765432</cbc:EndpointID></cac:Party></cac:AccountingCustomerParty></Invoice>`;
function box() {
  const root = mkdtempSync(path.join(tmpdir(), "sjmr-486-"));
  const calls: Array<{ url: string; init: { method?: string; headers?: Record<string, string> } }> = [];
  let answer: (url: string) => { status: number; body?: unknown } | Error = () => ({ status: 200, body: {} });
  const fetchImpl = async (url: string, init: { headers?: Record<string, string> }) => {
    calls.push({ url: String(url), init });
    const a = answer(String(url));
    if (a instanceof Error) throw a;
    return { ok: a.status >= 200 && a.status < 300, status: a.status, headers: { get: () => null }, json: async () => a.body, arrayBuffer: async () => new ArrayBuffer(0) };
  };
  const api = createEInvoiceProvider({ root: () => root, companyId: () => "co1", fetchImpl });
  api.configure({ provider: "azdan", apiKey: "azd_test_FakeKeyForTests0123456789abcdefgh", senderPeppolId: "0235:1000000000" }, { mainWindow: true });
  return { api, calls, setAnswer: (f: typeof answer) => { answer = f; }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("the POST carries the saved key; a changed file cannot use it; refusals are definitive, lost answers are not", async () => {
  const b = box();
  try {
    const key = b.api.prepareSubmission(XML).key;
    b.setAnswer(() => ({ status: 202, body: { transactionId: "txn_1", status: "queued" } }));
    await b.api.submitXml(XML, { submit: true, key });
    assert.equal(b.calls[0].init.headers?.["Idempotency-Key"], key);
    await assert.rejects(() => b.api.submitXml(XML.replace("0050", "0051"), { submit: true, key }), /does not match/);
    for (const [status, definitive] of [[400, true], [403, true], [422, true], [503, true], [502, false], [500, false]] as const) {
      b.setAnswer((url) => (url.includes("/by-idempotency/") ? { status: 503, body: {} } : { status, body: { error: { code: "X", message: "m" } } }));
      const r = await b.api.submitXml(XML, { submit: true, key });
      assert.equal(r.ok, false, String(status));
      assert.equal(r.definitive === true, definitive, String(status));
    }
    b.setAnswer(() => new Error("socket hang up"));
    const lostAnswer = await b.api.submitXml(XML, { submit: true, key });
    assert.equal(lostAnswer.ok, false);
    assert.notEqual(lostAnswer.definitive, true, "a broken connection is never taken as a refusal");
  } finally { b.cleanup(); }
});

test("recovery asks AZDAN only by the original key: 404 = notFound, failure = unsure, the number is never sent", async () => {
  const b = box();
  try {
    const key = b.api.prepareSubmission(XML).key;
    b.setAnswer(() => ({ status: 404, body: { error: { code: "NOT_FOUND" } } }));
    const none = await b.api.findEntry("", { xml: XML, key, expectedProvider: "azdan", expectedEnvironment: "SANDBOX" });
    assert.equal(none.notFound, true, JSON.stringify(none));
    assert.deepEqual(b.calls.map((c) => new URL(c.url).pathname), [`/api/v1/integrations/peppol/transactions/by-idempotency/${key}`]);
    b.setAnswer(() => ({ status: 503, body: {} }));
    const unsure = await b.api.findEntry("", { xml: XML, key });
    assert.equal(unsure.ok, false);
    assert.notEqual(unsure.notFound, true);
    b.calls.length = 0;
    const byNumber = await b.api.findEntry("FZ-INV/2026/0050", {});
    assert.equal(byNumber.ok, false);
    assert.notEqual(byNumber.notFound, true);
    assert.equal(b.calls.length, 0, "nothing asked by number");
  } finally { b.cleanup(); }
});
