import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import { booksQuery, booksStatus, booksStatusLight, closeBooks, handleBooksRequest, initBooks, readCompanyRegistry, recordLogin, rememberLicense, writeCompanyRegistry } from "./books-server.mjs";
import { handleSuperAdminSecurityHttp, hashSecret } from "./superadmin-security-store.mjs";

function res() {
  return { statusCode: 0, body: "", setHeader() {}, end(text) { this.body = text; } };
}

function req(headers, ip = "127.0.0.1") {
  return { method: "GET", headers, socket: { remoteAddress: ip }, on() { return this; } };
}

// Execute the real effect callbacks, replacing only the LAN import with an injected service boundary.
function shellEffect(marker, context) {
  const source = ts.createSourceFile("app-shell.tsx", fs.readFileSync(new URL("../src/components/app-shell.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let effect;
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "useEffect" && node.arguments[0]?.getText(source).includes(marker)) effect = node.arguments[0];
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(effect, `effect ${marker}`);
  const transformed = ts.transform(effect, [(ctx) => {
    const replace = (node) => ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
      ? ts.factory.createCallExpression(ts.factory.createIdentifier("loadLan"), undefined, [])
      : ts.visitEachChild(node, replace, ctx);
    return (node) => ts.visitNode(node, replace);
  }]);
  try {
    const code = ts.createPrinter().printNode(ts.EmitHint.Expression, transformed.transformed[0], source);
    return vm.runInNewContext(`(${code})()`, context);
  } finally { transformed.dispose(); }
}

test("a child keeps its company watch, closes on a different company, and skips licence polling", async () => {
  let row = { companyId: "one", booksGeneration: 1 }, generation = 1, tick, listener;
  let closed = 0, replaced = "", removed = false, cleared = false, licenceCalls = 0;
  const context = {
    isChildWindow: () => true,
    loadLan: async () => ({ booksStatus: async () => row }),
    bindCompany: (_id, gen) => { generation = gen; },
    boundGenerationValue: () => generation,
    listenCompanySwitch: (fn) => { listener = fn; return () => { removed = true; }; },
    clearLocalUser: () => assert.fail("a child must close, not clear the main session"),
    readLicenceStatus: async () => { licenceCalls += 1; return {}; },
    setLicence: () => assert.fail("child licence polling is disabled"),
    window: { close: () => { closed += 1; }, location: { replace: (url) => { replaced = url; } }, setInterval: (fn, ms) => { assert.equal(ms, 25000); tick = fn; return 7; }, clearInterval: (id) => { assert.equal(id, 7); cleared = true; } },
  };
  const clean = shellEffect("differentGenerationAnswers", context);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, 0);
  assert.equal(typeof tick, "function");
  assert.equal(typeof listener, "function");
  row = { companyId: "two", booksGeneration: 2 };
  tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, 1);
  assert.equal(replaced, "/login");
  clean();
  assert.equal(cleared, true);
  assert.equal(removed, true);
  assert.equal(shellEffect("void readLicenceStatus()", context), undefined);
  assert.equal(licenceCalls, 0);
});
