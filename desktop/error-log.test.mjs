// Owner 2026-11-04: the program keeps an error file (sjmr-errors.log) in its data folder and sends it with the customer's feedback.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { appendErrorLog, errorLogAttachment, errorLogPath, readErrorLogTail, redact, rotateErrorLog, ERROR_LOG, ERROR_LOG_ATTACHMENT } from "./error-log.mjs";
import { createFeedbackSender } from "./feedback-send.mjs";
import { handleFeedbackRoute } from "./server-gate.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-errlog-"));
const goodBody = (extra = {}) => ({ kind: "problem", rating: 0, message: "It stopped when I saved an invoice", replyName: "", replyTo: "", files: [], context: { company: "Test Co", version: "2026.11.04", build: "abc", page: "/invoices", role: "ADMIN" }, ...extra });

test("redaction hides secrets, e-mail addresses and database values but keeps the useful words", () => {
  const t = redact('login failed password=abc123 token: "xyz789" Authorization: Bearer abcdefghijklmnop for owner@example.com; duplicate key value violates unique constraint "x_pkey" Key (customer_name)=(ACME Trading LLC) already exists; id ' + "a".repeat(40) + " pin=1234");
  assert.doesNotMatch(t, /abc123|xyz789|abcdefghijklmnop|owner@example|ACME Trading|aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|1234/);
  assert.match(t, /login failed password=\[hidden\]/); assert.match(t, /\[email\]/); assert.match(t, /Key \(customer_name\)=\(\[hidden\]\) already exists/); assert.match(t, /violates unique constraint "x_pkey"/);
});

test("the file: one entry per error with its detail lines, trimmed past 512 KB, never throws, nothing when the folder is missing", () => {
  const root = tmp();
  try {
    appendErrorLog(root, "request POST /__desktop/fn", "relation \"items\" does not exist", "Error: relation items does not exist\n    at run (file.mjs:1:1)\n    at next (file.mjs:2:2)");
    appendErrorLog(root, "window: invoices", "Could not save\nsecond line");
    const text = fs.readFileSync(errorLogPath(root), "utf8");
    assert.match(text, /^\d{4}-\d\d-\d\dT[\d:.]+Z \[request POST \/__desktop\/fn\] relation "items" does not exist\n {4}Error: relation items does not exist\n {8}at run/m);
    assert.match(text, /\[window: invoices\] Could not save second line/);
    assert.equal(readErrorLogTail(root).entries, 2);
    // trimming keeps the newest part
    fs.writeFileSync(errorLogPath(root), `${"old line\n".repeat(80000)}`);
    appendErrorLog(root, "app", "the newest error");
    assert.ok(fs.statSync(errorLogPath(root)).size < 300 * 1024);
    assert.match(fs.readFileSync(errorLogPath(root), "utf8"), /the newest error\n$/);
    // never throws
    appendErrorLog("", "app", "x"); appendErrorLog(path.join(root, "no", "such", "folder"), "app", "x"); appendErrorLog(undefined, undefined, undefined);
    assert.equal(ERROR_LOG, "sjmr-errors.log");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("the attachment: header with version / build / screen, the newest errors, nothing when no error was recorded", () => {
  const root = tmp();
  try {
    assert.equal(errorLogAttachment({ dataRoot: root, context: {} }), null, "no file: nothing to attach");
    appendErrorLog(root, "request", "first");
    const att = errorLogAttachment({ dataRoot: root, context: { version: "2026.11.04", build: "b539b0c", company: "Test Co", page: "/invoices", role: "ADMIN" }, now: () => new Date("2026-11-04T10:00:00Z") });
    assert.equal(att.name, ERROR_LOG_ATTACHMENT); assert.equal(att.entries, 1);
    const text = Buffer.from(att.data, "base64").toString("utf8");
    assert.match(text, /^SJMR Accounting - error file sent with a feedback message\nSent: 2026-11-04T10:00:00.000Z\nVersion: 2026.11.04 {3}Build: b539b0c\nCompany: Test Co\nScreen: \/invoices {3}Role: ADMIN/);
    assert.match(text, /\[request\] first/); assert.match(text, /Passwords, tokens, e-mail addresses/);
    // a big file sends only the newest 200 KB, from the start of a line
    fs.writeFileSync(errorLogPath(root), `${"2026-11-01T00:00:00.000Z [x] filler filler filler filler filler filler filler\n".repeat(8000)}`);
    appendErrorLog(root, "request", "the last one");
    const big = errorLogAttachment({ dataRoot: root, context: {} });
    assert.ok(big.bytes < 215 * 1024);
    assert.match(Buffer.from(big.data, "base64").toString("utf8"), /\[request\] the last one/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("the route answers 'what will be sent' for a signed-in user without sending anything", async () => {
  const root = tmp();
  try {
    appendErrorLog(root, "request", "boom");
    const call = async (body, authorized = true) => {
      const req = { method: "POST", headers: {}, on(ev, fn) { if (ev === "data") fn(Buffer.from(JSON.stringify(body))); if (ev === "end") fn(); }, [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)); } };
      const res = { statusCode: 0, body: "", setHeader() {}, end(t) { this.body = String(t || ""); } };
      let feedbackCalls = 0;
      await handleFeedbackRoute(req, res, { method: "POST", feedback: async () => { feedbackCalls++; return { ok: true }; }, authorize: async () => (authorized ? { ok: true } : { ok: false, status: 401, error: "Sign in first." }), errorLogPreview: async () => readErrorLogTail(root) });
      return { status: res.statusCode, json: JSON.parse(res.body || "{}"), feedbackCalls };
    };
    const p = await call({ action: "error-log-preview" });
    assert.equal(p.status, 200); assert.equal(p.json.ok, true); assert.equal(p.json.entries, 1); assert.match(p.json.text, /\[request\] boom/); assert.equal(p.feedbackCalls, 0, "nothing was sent");
    assert.equal((await call({ action: "error-log-preview" }, false)).status, 401);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("after the file was sent it is renamed and a new one starts; an error written meanwhile is kept; only the newest 5 sent files stay", async () => {
  const root = tmp();
  try {
    appendErrorLog(root, "request", "first error");
    appendErrorLog(root, "request", "second error");
    const att = errorLogAttachment({ dataRoot: root, context: {} });
    appendErrorLog(root, "request", "written while the message was on its way");
    const name = rotateErrorLog(root, { sizeAtRead: att.sizeAtRead, now: () => new Date("2026-11-04T10:15:30Z") });
    assert.equal(name, "sjmr-errors-sent-20261104-101530.log");
    const archived = fs.readFileSync(path.join(root, name), "utf8");
    assert.match(archived, /first error/); assert.match(archived, /second error/); assert.match(archived, /written while the message was on its way/, "the sent file keeps everything it had");
    const fresh = fs.readFileSync(errorLogPath(root), "utf8");
    assert.doesNotMatch(fresh, /first error|second error/, "the new file does not repeat what was sent");
    assert.match(fresh, /written while the message was on its way/, "an error that was not in the sent text is not lost");
    // nothing new since: the next message has nothing to attach
    rotateErrorLog(root, { sizeAtRead: fs.statSync(errorLogPath(root)).size, now: () => new Date("2026-11-04T10:15:31Z") });
    assert.equal(errorLogAttachment({ dataRoot: root, context: {} }), null);
    assert.equal(rotateErrorLog(root), null, "no file, nothing to rename");
    // retention: the newest five sent files
    for (let i = 0; i < 7; i++) { appendErrorLog(root, "request", `error ${i}`); rotateErrorLog(root, { sizeAtRead: fs.statSync(errorLogPath(root)).size, now: () => new Date(Date.UTC(2026, 10, 5, 8, i, 0)) }); }
    const kept = fs.readdirSync(root).filter((n) => /^sjmr-errors-sent-/.test(n)).sort();
    assert.equal(kept.length, 5);
    assert.equal(kept.at(-1), "sjmr-errors-sent-20261105-080600.log");
    // two sends in the same second never overwrite each other
    appendErrorLog(root, "request", "again"); const a = rotateErrorLog(root, { sizeAtRead: fs.statSync(errorLogPath(root)).size, now: () => new Date("2026-11-06T00:00:00Z") });
    appendErrorLog(root, "request", "again 2"); const b = rotateErrorLog(root, { sizeAtRead: fs.statSync(errorLogPath(root)).size, now: () => new Date("2026-11-06T00:00:00Z") });
    assert.notEqual(a, b);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
