"use strict";
/**
 * Fix 315: secrets sealed with Electron safeStorage through the ASYNC API (encryptStringAsync / decryptStringAsync /
 * isAsyncEncryptionAvailable). The sync calls are deprecated since Electron 45 and go away later.
 * Data sealed earlier with encryptString opens with decryptStringAsync (Electron docs). When the async calls are
 * missing (older Electron) the sync calls are used, and an old value the async call cannot open is tried once
 * with the sync call while it still exists.
 */
function makeSecureText(store) {
  const hasAsync = Boolean(store && typeof store.encryptStringAsync === "function" && typeof store.decryptStringAsync === "function");

  async function available() {
    try {
      if (hasAsync && typeof store.isAsyncEncryptionAvailable === "function") return Boolean(await store.isAsyncEncryptionAvailable());
      return Boolean(store && typeof store.isEncryptionAvailable === "function" && store.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  /** Text -> base64 of the sealed bytes. Throws when the PC cannot seal. */
  async function seal(text) {
    if (!(await available())) throw new Error("Encryption is not available. The secret was not saved.");
    const buf = hasAsync ? await store.encryptStringAsync(String(text)) : store.encryptString(String(text));
    return Buffer.from(buf).toString("base64");
  }

  /** base64 of sealed bytes -> text. Throws when it cannot be opened. */
  async function open(payload) {
    const buf = Buffer.from(String(payload || ""), "base64");
    if (hasAsync) {
      try {
        const out = await store.decryptStringAsync(buf);
        return String(out && typeof out === "object" ? out.result : out);
      } catch (err) {
        if (typeof store.decryptString === "function") return String(store.decryptString(buf));
        throw err;
      }
    }
    if (!(await available())) throw new Error("unavailable");
    return String(store.decryptString(buf));
  }

  return { available, seal, open, usesAsync: hasAsync };
}

module.exports = { makeSecureText };
