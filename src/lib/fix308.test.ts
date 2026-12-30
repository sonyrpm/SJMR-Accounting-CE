import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { ASK_POLL_MS, askProblem, waitingLine } from "./ask-activation.ts";

const read = (file: string) => fs.readFileSync(new URL(file, import.meta.url), "utf8");

test("the request needs a name and an e-mail address, a company is optional, the phone must look like a phone", () => {
  assert.match(askProblem({ name: "", email: "a@b.co" }), /Type your name/);
  assert.match(askProblem({ name: "A", email: "a@b.co" }), /Type your name/);
  assert.match(askProblem({ name: "Ali", email: "" }), /e-mail/);
  assert.match(askProblem({ name: "Ali", email: "ali.example.com" }), /name@example\.com/);
  assert.match(askProblem({ name: "Ali", email: "ali@example" }), /name@example\.com/);
  assert.equal(askProblem({ name: "Ali", email: "ali@example.com" }), "");
  assert.equal(askProblem({ name: "Ali", email: "ali@example.com", company: "Ali Trading LLC", phone: "+971 50 123 4567" }), "");
  assert.match(askProblem({ name: "Ali", email: "ali@example.com", phone: "call me" }), /digits/);
  assert.match(askProblem({ name: "x".repeat(81), email: "ali@example.com" }), /too long/);
});

test("waiting words and the polling pace", () => {
  assert.match(waitingLine("pending"), /Waiting for your provider/);
  assert.match(waitingLine("approved"), /Activating/);
  assert.equal(waitingLine("rejected"), "");
  assert.ok(ASK_POLL_MS >= 3000 && ASK_POLL_MS <= 15000);
});
