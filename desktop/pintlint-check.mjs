/**
 * Check an e-invoice with PintLint (Fix 267). The window sends the e-invoice XML of one document to this PC (the main PC); this adds
 * the licence identity and hands it to the licence server, which holds the PintLint key and decides whether the check is allowed
 * (Off by default, a daily number per licence). No key lives here, the XML is not stored and not written to any log.
 */
const XML_MAX = 300000;

/** `api` = licence server address, `licence()` = this PC's { installId, licenseId } or null. Never throws; answers in plain words. */
export function createPintlintChecker({ api, licence, fetchImpl = fetch, timeoutMs = 60000 }) {
  const base = String(api || "").replace(/\/+$/, "");
  const identity = () => {
    try {
      return typeof licence === "function" ? licence() : null;
    } catch {
      return null;
    }
  };
  async function post(body, ms) {
    let res;
    try {
      res = await fetchImpl(`${base}/v1/pintlint/check`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
    } catch {
      return { status: 0, reply: {} };
    }
    let reply;
    try {
      reply = await res.json();
    } catch {
      reply = {};
    }
    return { status: res.status, reply: reply && typeof reply === "object" ? reply : {} };
  }
  /** Is the check offered to this installation? Nothing is counted and nothing is sent to PintLint. */
  async function available() {
    const id = identity();
    if (!id) return { ok: true, enabled: false };
    const { status, reply } = await post({ installId: id.installId, licenseId: id.licenseId, probe: true }, 15000);
    if (status === 200 && reply.ok === true) return { ok: true, enabled: reply.enabled === true, max: Number(reply.max) || 0, used: Number(reply.used) || 0 };
    return { ok: true, enabled: false };
  }
  /** Checks one file. { ok: true, valid, errors, warnings, spec } or { ok: false, error }. */
  async function check(xml) {
    const text = typeof xml === "string" ? xml.trim() : "";
    if (!text) return { ok: false, error: "There is no e-invoice file to check." };
    if (text.length > XML_MAX) return { ok: false, error: "The e-invoice file is too large to check." };
    const id = identity();
    if (!id) return { ok: false, error: "Checking needs an activated licence on this installation." };
    const { status, reply } = await post({ installId: id.installId, licenseId: id.licenseId, xml: text }, timeoutMs);
    if (status === 0) return { ok: false, error: "Could not reach the licence server. Check the internet connection and try again." };
    if (status === 200 && reply.ok === true) {
      const list = (v) => (Array.isArray(v) ? v : []);
      return { ok: true, valid: reply.valid === true, errors: list(reply.errors), warnings: list(reply.warnings), spec: typeof reply.spec === "string" ? reply.spec : "" };
    }
    if (typeof reply.error === "string" && reply.error) return { ok: false, error: reply.error };
    if (status === 403 || status === 404) return { ok: false, error: "This installation's licence is not active, so the check was not done." };
    return { ok: false, error: "The check could not be done. Try again later." };
  }
  return { available, check };
}
