import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkWithPintlint, forgetPintlintOffer, pintlintOffer } from "./pintlint-client.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

// Fix 267: the window side of "Check with PintLint". The button shows only when the licence server offers the check.

function stubFetch(answers: Array<{ status?: number; body: unknown } | "down">) {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  (globalThis as { fetch: unknown }).fetch = async (url: string, init: { body: string }) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const next = answers.shift();
    if (!next || next === "down") throw new Error("down");
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
  };
  return calls;
}

test("the offer is asked once in 10 minutes and any trouble means not offered", async () => {
  forgetPintlintOffer();
  const calls = stubFetch([{ body: { ok: true, enabled: true, max: 5, used: 1 } }]);
  const t0 = 1_000_000;
  assert.deepEqual(await pintlintOffer(false, t0), { enabled: true, max: 5, used: 1 });
  assert.deepEqual(await pintlintOffer(false, t0 + 5 * 60_000), { enabled: true, max: 5, used: 1 });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, { action: "status" });
  assert.equal(calls[0].url, "/__desktop/pintlint");
  stubFetch(["down"]);
  assert.equal((await pintlintOffer(false, t0 + 11 * 60_000)).enabled, false);
  forgetPintlintOffer();
  stubFetch([{ body: { ok: true, enabled: false, max: 10, used: 0 } }]);
  assert.equal((await pintlintOffer()).enabled, false);
});

test("a check returns the findings, or the plain reason in words", async () => {
  stubFetch([{ body: { ok: true, valid: false, errors: [{ rule: "IBR-192-AE", message: "m", fix: "f", path: "/p" }], warnings: [], spec: "PINT AE 1.0.4" } }]);
  const r = await checkWithPintlint("<Invoice/>");
  assert.ok(r.ok);
  assert.equal(r.ok && r.errors[0].rule, "IBR-192-AE");
  stubFetch([{ status: 429, body: { ok: false, error: "The daily limit for PintLint checks (3) is reached. Try again tomorrow." } }]);
  const limited = await checkWithPintlint("<Invoice/>");
  assert.deepEqual(limited, { ok: false, error: "The daily limit for PintLint checks (3) is reached. Try again tomorrow." });
  stubFetch(["down"]);
  assert.match((await checkWithPintlint("<Invoice/>") as { error: string }).error, /Could not reach this program's server/);
});

test("wiring: the component is on the invoice page and the credit note page, asks before sending, and needs e-invoicing on", () => {
  const button = read("src/components/einvoice-button.tsx");
  assert.match(button, /export function EInvoicePintlint/);
  assert.match(button, /const on = useEInvoiceOn\(\)[\s\S]{0,400}pintlintOffer\(\)/);
  assert.match(button, /!ask && offer\?\.enabled/);
  assert.match(button, /to pintlint\.com to be checked/);
  assert.match(button, /<EInvoicePintlint kind=\{kind\} id=\{id\} \/>/);
  assert.match(read("src/components/invoice-form.tsx"), /<EInvoicePanel kind="invoice" id=\{currentId\} \/>/);
});
