// Fix 315: secrets through Electron safeStorage ASYNC API (deprecated sync calls go away after Electron 45).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { makeSecureText } = require("./secure-text.cjs");

const enc = (t) => Buffer.from(`enc:${t}`);
const dec = (b) => Buffer.from(b).toString("utf8").replace(/^enc:/, "");

test("new Electron: async calls only, sync calls never used", async () => {
  const used = [];
  const store = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (t) => { used.push("encA"); return enc(t); },
    decryptStringAsync: async (b) => { used.push("decA"); return { shouldReEncrypt: false, result: dec(b) }; },
    isEncryptionAvailable: () => { used.push("sync"); return true; },
    encryptString: (t) => { used.push("sync"); return enc(t); },
    decryptString: (b) => { used.push("sync"); return dec(b); },
  };
  const s = makeSecureText(store);
  assert.equal(s.usesAsync, true);
  const sealed = await s.seal("secret-1");
  assert.equal(await s.open(sealed), "secret-1");
  assert.deepEqual(used, ["encA", "decA"]);
});

test("async open that fails falls back to the sync call once (old value)", async () => {
  const store = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (t) => enc(t),
    decryptStringAsync: async () => { throw new Error("bad"); },
    decryptString: (b) => dec(b),
  };
  assert.equal(await makeSecureText(store).open(enc("old").toString("base64")), "old");
});

test("no encryption on this PC: seal refuses with the plain message", async () => {
  const s = makeSecureText({ isAsyncEncryptionAvailable: async () => false, encryptStringAsync: async () => Buffer.alloc(0), decryptStringAsync: async () => ({ result: "" }) });
  await assert.rejects(() => s.seal("x"), /Encryption is not available/);
});

test("older Electron without async calls still works", async () => {
  const s = makeSecureText({ isEncryptionAvailable: () => true, encryptString: enc, decryptString: dec });
  assert.equal(s.usesAsync, false);
  assert.equal(await s.open(await s.seal("y")), "y");
});

test("electron-main no longer calls the deprecated sync safeStorage methods", () => {
  const main = readFileSync(new URL("./electron-main.cjs", import.meta.url), "utf8");
  assert.doesNotMatch(main, /safeStorage\.(encryptString|decryptString|isEncryptionAvailable)\(/);
  assert.match(main, /makeSecureText\(safeStorage\)/);
  for (const f of ["../scripts/pack-windows.mjs", "../scripts/pack-electron.mjs"]) {
    assert.match(readFileSync(new URL(f, import.meta.url), "utf8"), /secure-text\.cjs/);
  }
});
