/**
 * Fix 271: the connection from the main PC to the customer's own e-invoicing provider (Model A: the customer appoints an accredited
 * provider and gets an API key). One provider is built: Aigentrix (TronStride FZC), which takes a ready PINT AE (UBL) XML file.
 *
 * The key lives only here, on the main PC: in `books/einvoice-provider.json` (the books folder is locked to the program's user),
 * encrypted with a key file beside it, never in the books database, never in a backup, never sent back to a window (a window only
 * learns that a key is saved and its last four characters). The settings can only be changed from the main PC's own window.
 * Every call answers in plain words and never carries the key in its text. Nothing is written to any log.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const PROVIDERS = {
  aigentrix: { label: "Aigentrix (TronStride)", base: "https://app.aigentrix.ai" },
  // Fix 284: AZDAN (own Peppol access point). Sandbox = its test network, Live = the production network (the request says which).
  azdan: { label: "AZDAN", base: "https://peppol.azdanapps.com" },
  // Fix 285: AZDAN's own test server (a separate account, keys and network: nothing sent there can reach production)
  azdan_dev: { label: "AZDAN test server", base: "https://peppol-dev.azdanapps.com" },
  wafeq: { label: "Wafeq Sandbox", base: "https://api.wafeq.com/ae/v1" },
  wafeq_live: { label: "Wafeq Live", base: "https://api.wafeq.com/ae/v1" },
};
/** Fix 286: the licence module that lets a licence use each provider (the licence admin unticks the ones a customer must not see). */
export const PROVIDER_MODULE = { wafeq_live: "einvWafeqLive", wafeq: "einvWafeqSandbox", aigentrix: "einvAigentrix", azdan: "einvAzdan", azdan_dev: "einvAzdanDev" };
const NOT_ALLOWED = "This e-invoicing provider is switched off for your licence. Choose another provider in Settings, E-invoicing, or ask for it to be switched on.";
/** Both AZDAN servers speak the same API. */
export const isAzdan = (provider) => provider === "azdan" || provider === "azdan_dev";
const isWafeq = provider => provider === "wafeq" || provider === "wafeq_live";
const WAFEQ_LIVE_VALIDATION = "This Wafeq Live connection supports validation. Use Check with provider.";
export const ENVIRONMENTS = ["SANDBOX", "LIVE"];
const API = "/external/api/v1";
const XML_MAX = 2_500_000;
const TIMEOUT_MS = 60_000;

const keyFileOf = (root) => path.join(root, "books", ".einvoice-provider-key");
const fileOf = (root) => path.join(root, "books", "einvoice-provider.json");

function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    if (error && error.code === "ENOENT") return {};
    throw new Error("The e-invoicing provider settings could not be read. Ask the administrator.", { cause: error });
  }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* not every file system has modes */ }
}
function aesKey(root) {
  const file = keyFileOf(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32), { mode: 0o600 });
  const raw = fs.readFileSync(file);
  return raw.length >= 32 ? raw.subarray(0, 32) : crypto.createHash("sha256").update(raw).digest();
}
function seal(root, text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", aesKey(root), iv);
  const enc = Buffer.concat([cipher.update(String(text), "utf8"), cipher.final()]);
  return `aes:${Buffer.concat([iv, cipher.getAuthTag(), enc]).toString("base64")}`;
}
function unseal(root, payload) {
  const raw = String(payload || "");
  if (!raw.startsWith("aes:")) return "";
  const buf = Buffer.from(raw.slice(4), "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", aesKey(root), buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
}

/** Removes the saved provider settings and key of one company (called when the company is deleted). Never throws. */
export function forgetProviderKey(root, companyId) {
  try {
    const all = readJson(fileOf(root));
    if (!all.companies || typeof all.companies !== "object" || !(String(companyId) in all.companies)) return false;
    delete all.companies[String(companyId)];
    writeJson(fileOf(root), all);
    return true;
  } catch {
    return false;
  }
}

/** A key as the provider shows it: letters, digits and a few separators, 8 to 200 characters, no spaces. */
export function keyProblem(value) {
  const key = String(value ?? "");
  if (!key) return "Paste the API key from the provider.";
  if (key.length < 8 || key.length > 200 || !/^[A-Za-z0-9_.:-]+$/.test(key)) return "That does not look like an API key. Copy the whole key from the provider's API Key page, with no spaces.";
  return "";
}

/** The plain-words text of a failed call. Never contains the key. */
export function providerHttpError(status, body) {
  const fromBody = body && typeof body === "object" ? String(body.errorKey || body.error || body.message || "") : "";
  if (status === 401) return "The provider did not accept the API key (wrong, expired or revoked). Make a new key at the provider and save it in Settings, E-invoicing.";
  if (status === 403) return "The provider refused this request for this key or company. Check the provider company id and that the key has write access.";
  if (status === 404) return "The provider did not find this address or entry. Check the provider company id, or that the document was sent from SJMR.";
  if (status === 400 || status === 422) return `The provider did not accept the request${fromBody ? `: ${fromBody.slice(0, 200)}` : "."}`;
  if (status === 429) return "The provider says there were too many requests. Wait a few minutes and try again.";
  if (status >= 500) return "The provider is not working right now. Nothing was lost. Try again later.";
  return "The provider answered in a way SJMR does not understand. Try again later.";
}

function textOf(item) {
  if (item === null || item === undefined) return "";
  if (typeof item === "string") return item.trim();
  if (typeof item === "object") {
    const rule = String(item.rule || item.ruleId || item.id || item.code || "").trim();
    const message = String(item.message || item.text || item.description || item.error || "").trim();
    return [rule, message].filter(Boolean).join(": ");
  }
  return String(item);
}
/** The reasons a file was refused, as a short list of text lines. */
export function refusalReasons(body) {
  const out = [];
  for (const field of ["errors", "schematronErrorDetails", "schematronErrors", "xsdErrors"]) {
    const list = body && Array.isArray(body[field]) ? body[field] : [];
    for (const item of list) {
      const line = textOf(item);
      if (line && !out.includes(line)) out.push(line.slice(0, 400));
    }
  }
  return out.slice(0, 30);
}


// ------------------------------------------------------------------ Fix 284: AZDAN
const AZDAN_API = "/api/v1/integrations/peppol"; // Fix 468: the address of AZDAN's API reference
/** AZDAN's status words in the words SJMR already shows (see einvoice-provider.ts). */
export const AZDAN_STATUS = { queued: "SUBMITTED", sending: "SENDING", delivered: "DELIVERED", failed: "FAILED", quarantined: "QUARANTINED", received: "RECEIVED", reported_to_fta: "REPORTED_TO_FTA" };
export const azdanStatus = (raw) => {
  const key = String(raw ?? "").trim().toLowerCase();
  return AZDAN_STATUS[key] || (key ? key.toUpperCase().slice(0, 40) : "");
};
const AZDAN_CODES = {
  INVALID_UAE_TIN: "The company or buyer TIN is not a valid UAE TIN (the first 10 digits of the 15-digit TRN).",
  SENDER_ENDPOINT_MISMATCH: "The seller's Peppol ID in the file does not match the sender saved in Settings.",
  RECEIVER_ENDPOINT_MISMATCH: "The buyer's Peppol ID in the file does not match the buyer's Peppol participant.",
  BUYER_TAX_IDENTIFIER_REQUIRED: "The buyer needs a tax registration number (TRN) on this document.",
  UNIT_CODE_REQUIRED: "A line has no unit code.",
  SELLER_TIN_MISMATCH: "The seller TIN does not match the company registered at AZDAN.",
  SENDER_NOT_OWNED: "The sender is not a participant of your AZDAN account. Connect the company with EmaraTax in the AZDAN console first.",
  UNSUPPORTED_CUSTOMIZATION: "AZDAN only takes the PINT AE format.",
  VALIDATOR_UNAVAILABLE: "AZDAN's checker is not available right now. Nothing was lost. Try again in a few minutes.",
  AP_CORE_REJECTED: "The Peppol access point refused the document.",
  // Fix 468: answers named in AZDAN's API reference
  PINT_VALIDATION_ENGINE_ERROR: "AZDAN's checker did not run. Your document is not at fault. Try again in a moment.",
  VALIDATOR_UPSTREAM_ERROR: "AZDAN's checker did not run. Your document is not at fault. Try again in a moment.",
  UPSTREAM: "AZDAN could not reach the Peppol network, so the document was not sent. Press Send again (it is not sent twice).",
  PLAN_LIMIT_REACHED: "Your AZDAN plan has no production documents left. Renew or upgrade the plan in the AZDAN console.",
  QUOTA_EXHAUSTED: "Your AZDAN plan has no production documents left. Renew or upgrade the plan in the AZDAN console.",
  TRIAL_EXPIRED: "Your AZDAN trial has ended. Choose a plan in the AZDAN console.",
  SUBSCRIPTION_EXPIRED: "Your AZDAN subscription has ended. Renew it in the AZDAN console.",
  SUBSCRIPTION_INACTIVE: "Your AZDAN subscription is not active. Check it in the AZDAN console.",
  TENANT_SUSPENDED: "Your AZDAN account is suspended. Contact AZDAN.",
  API_KEY_CREATOR_NOT_ADMIN: "This AZDAN API key was made by a user who is not an administrator. Make the key with an administrator account.",
  QUERY_TIMEOUT: "AZDAN's search took too long. Try again with a shorter date range.",
  INVOICE_PDF_BUSY: "AZDAN's PDF maker is busy. Try again in a moment.",
  INVOICE_PDF_UNAVAILABLE: "AZDAN's PDF maker is not available right now. Try again in a moment.",
  INVOICE_PDF_UNREADABLE: "AZDAN could not read this e-invoice to make a PDF. The e-invoice data itself is used for the bill.",
  DUPLICATE_DOCUMENT: "AZDAN already has a document with this number from this sender. It was not sent again.",
};
const AP_REASONS = {
  RECEIVER_NOT_REGISTERED: "The buyer is not registered on the Peppol network, so the document was not sent. Check the buyer's Peppol ID (0235: and their 10-digit TIN) with the buyer.",
};
/** The plain-words text of an AZDAN error answer ({ error: { code, message, details[] } }). Never contains the key. */
export function azdanFailure(status, body) {
  const err = body && typeof body === "object" && body.error && typeof body.error === "object" ? body.error : {};
  const code = String(err.code || "");
  const reasons = [];
  const details = [...(Array.isArray(err.details) ? err.details : []), ...(Array.isArray(err.issues) ? err.issues : [])];
  // Fix 468: AP_CORE_REJECTED carries one object in details (reason, transactionId, the access point's own words)
  const one = err.details && typeof err.details === "object" && !Array.isArray(err.details) ? err.details : null;
  if (one) {
    for (const v of [one.sendingError, one.as4ErrorDescription, one.as4ErrorDetail]) if (typeof v === "string" && v.trim() && !details.includes(v)) details.push(v.trim());
  }
  for (const d of details) {
    const line = textOf(d);
    if (line && !reasons.includes(line)) reasons.push(line.slice(0, 400));
  }
  let text = (one && AP_REASONS[String(one.reason || "")]) || AZDAN_CODES[code] || "";
  if (!text && code === "FORBIDDEN") text = "This AZDAN API key may not do this. In the AZDAN console, API access, give the application 'Send invoices and tax credits', 'Read documents and their status' and 'Download document files'.";
  if (!text) {
    if (status === 401) text = "AZDAN did not accept the API key (wrong, expired or revoked). Make a new key in the AZDAN console and save it in Settings, E-invoicing.";
    else if (status === 403) text = "AZDAN refused this key: it may lack the submit or read scope, or the sender is not yours. Check the key's scopes in the AZDAN console.";
    else if (status === 404) text = "AZDAN did not find this transaction.";
    else if (status === 429) {
      const wait = Number(err.retryAfterSeconds);
      text = `AZDAN says there were too many requests. Wait ${Number.isFinite(wait) && wait > 0 ? `${Math.ceil(wait)} seconds` : "a minute"} and try again.`;
    }
    else if (status >= 500) text = "AZDAN is not working right now. Nothing was lost. Try again later.";
    else if (status === 400 || status === 422) text = `AZDAN did not accept the document${err.message ? `: ${String(err.message).slice(0, 200)}` : "."}`;
    else text = "AZDAN answered in a way SJMR does not understand. Try again later.";
  }
  const transactionId = one && one.transactionId ? String(one.transactionId) : "";
  return { error: text, reasons, code, transactionId };
}
/** The seller / buyer Peppol IDs and the document type read from the e-invoice XML itself (the file is what AZDAN checks against). */
export function azdanEnvelopeFrom(xml) {
  const text = String(xml || "");
  const root = /<(?:\w+:)?(Invoice|CreditNote)[\s>]/.exec(text);
  const party = (tag) => {
    const block = new RegExp(`<cac:${tag}>[\\s\\S]*?</cac:${tag}>`).exec(text)?.[0] || "";
    const m = /<cbc:EndpointID[^>]*schemeID="(\d{4})"[^>]*>\s*([^<\s]+)\s*</.exec(block);
    return m ? `${m[1]}:${m[2]}` : "";
  };
  const uuid = /<cbc:UUID>\s*([^<\s]+)\s*</.exec(text)?.[1] || "";
  return {
    documentType: root ? (root[1] === "CreditNote" ? "creditNote" : "invoice") : "",
    senderPeppolId: party("AccountingSupplierParty"),
    receiverPeppolId: party("AccountingCustomerParty"),
    uuid,
  };
}
/** Fix 486 retry key, kept only to recognise requests saved before Fix 628 (it does not say test or production). */
const azdanLegacyKey = (uuid, xml) => `sjmr-${uuid || "doc"}-${crypto.createHash("sha256").update(String(xml)).digest("hex").slice(0, 12)}`.slice(0, 120);
/** Fix 628: the retry key names the mode, so a Live send never reuses the key of a Sandbox test of the same file. */
const azdanKey = (uuid, xml, env) => `sjmr-${env === "LIVE" ? "prod" : "test"}-${uuid || "doc"}-${crypto.createHash("sha256").update(String(xml)).digest("hex").slice(0, 12)}`.slice(0, 120);
/** AZDAN's word for SJMR's mode. */
export const azdanEnvWord = (env) => (env === "LIVE" ? "production" : "test");

/**
 * `root()` = the program's data folder, `companyId()` = the open company, `fetchImpl` = fetch (a test passes its own).
 * `base` replaces the provider address (tests only). `allowed(provider)` = may this licence use that provider (Fix 286, default all).
 */
export function createEInvoiceProvider({ root, companyId, fetchImpl = fetch, base = "", allowed = () => true }) {
  const cid = () => String(companyId() || "company");
  const entry = () => {
    const all = readJson(fileOf(root()));
    const mine = all.companies && typeof all.companies === "object" ? all.companies[cid()] : null;
    return mine && typeof mine === "object" ? mine : {};
  };
  const save = (next) => {
    const all = readJson(fileOf(root()));
    const companies = all.companies && typeof all.companies === "object" ? all.companies : {};
    companies[cid()] = next;
    writeJson(fileOf(root()), { ...all, companies });
  };
  // one API key per provider (a key of one provider is never sent to another); the first version kept a single `key` = Aigentrix
  const keyOf = (cfg, provider) => {
    const own = cfg.keys && typeof cfg.keys === "object" ? cfg.keys[provider] : null;
    if (own && own.key) return own;
    return provider === "aigentrix" && cfg.key ? { key: cfg.key, keyHint: cfg.keyHint } : null;
  };
  const providerOf = (cfg) => (PROVIDERS[cfg.provider] ? cfg.provider : "aigentrix");
  const baseOf = (cfg) => String(base || PROVIDERS[providerOf(cfg)].base).replace(/\/+$/, "");

  function inboundConnection(provider, registeredIds) {
    const companies = readJson(fileOf(root())).companies || {};
    const live = provider === "wafeq_live";
    const field = live ? "liveTaxpayerId" : "taxpayerId";
    const company = cid();
    const cfg = companies[company] || {};
    const taxpayerId = cfg[field];
    const grantId = live ? cfg.liveGrantId : cfg.grantId;
    const buyerPeppolId = live ? cfg.liveBuyerPeppolId : cfg.sandboxBuyerPeppolId;
    if (!taxpayerId || !grantId || !buyerPeppolId || !keyOf(cfg, provider)) return null;
    if (registeredIds.some(id => id !== company && companies[id]?.[field] === taxpayerId && keyOf(companies[id], provider))) return null;
    return { mode: live ? "live" : "sandbox", taxpayerId, grantId, buyerPeppolId };
  }

  function status() {
    const cfg = entry();
    const provider = providerOf(cfg);
    const allowedProviders = Object.keys(PROVIDERS).filter((p) => allowed(p));
    const mayUse = allowedProviders.includes(provider);
    return {
      taxpayerId: cfg.taxpayerId || "",
      grantId: cfg.grantId || "",
      liveTaxpayerId: cfg.liveTaxpayerId || "",
      liveGrantId: cfg.liveGrantId || "",
      liveBuyerPeppolId: cfg.liveBuyerPeppolId || "",
      sandboxBuyerPeppolId: cfg.sandboxBuyerPeppolId || "",
      allowedProviders,
      providerAllowed: mayUse,
      provider,
      providerLabel: PROVIDERS[provider].label,
      environment: ENVIRONMENTS.includes(cfg.environment) ? cfg.environment : "SANDBOX",
      providerCompanyId: String(cfg.providerCompanyId || ""),
      senderPeppolId: String(cfg.senderPeppolId || ""),
      keySaved: Boolean(keyOf(cfg, provider)),
      keyHint: keyOf(cfg, provider)?.keyHint ? `...${keyOf(cfg, provider).keyHint}` : "",
      ready: mayUse && Boolean(keyOf(cfg, provider)),
      // Fix 628: the sender saved for each AZDAN server, so switching servers shows that server's own sender
      azdanSenders: Object.fromEntries(["azdan", "azdan_dev"].map((p) => [p, String((p === provider ? cfg.senderPeppolId : cfg.connections?.[p]?.senderPeppolId) || "")])),
    };
  }

  /** Settings. Only from the main PC's own window. A key left out keeps the saved one; removeKey deletes it. */
  function configure(data, { mainWindow = false } = {}) {
    if (!mainWindow) throw new Error("Set the e-invoicing provider and its API key in SJMR on the main PC.");
    const input = data && typeof data === "object" ? data : {};
    const cfg = { ...entry() };
    const previous = providerOf(cfg);
    if (isAzdan(previous)) cfg.connections = { ...cfg.connections, [previous]: { environment: cfg.environment, senderPeppolId: cfg.senderPeppolId } };
    if (input.provider !== undefined) {
      if (!PROVIDERS[input.provider]) throw new Error("Choose a provider from the list.");
      if (!allowed(input.provider)) throw new Error(NOT_ALLOWED);
      cfg.provider = input.provider;
      // Fix 628: each AZDAN server keeps its own sender and mode; a switch brings back the saved ones unless new ones are given
      const own = input.provider !== previous && isAzdan(input.provider) ? cfg.connections?.[input.provider] : null;
      if (own) {
        if (input.senderPeppolId === undefined) cfg.senderPeppolId = String(own.senderPeppolId || "");
        if (input.environment === undefined && ENVIRONMENTS.includes(own.environment)) cfg.environment = own.environment;
      }
    }
    if (input.environment !== undefined) {
      if (!ENVIRONMENTS.includes(input.environment)) throw new Error("Choose Sandbox (testing) or Live.");
      if (input.environment === "LIVE" && providerOf({ ...cfg, ...(input.provider !== undefined ? { provider: input.provider } : {}) }) === "azdan_dev") throw new Error("The AZDAN test server only has a test network. Use the AZDAN production server for Live.");
      if (input.environment === "LIVE" && input.confirmLive !== true) throw new Error("Live sends real e-invoices to the tax authority network. Confirm Live first.");
      cfg.environment = input.environment;
    }
    if (input.providerCompanyId !== undefined) {
      const id = String(input.providerCompanyId ?? "").trim();
      if (id && !/^\d{1,12}$/.test(id)) throw new Error("The provider company id is a number, for example 12. Leave it empty if the provider did not give one.");
      cfg.providerCompanyId = id;
    }
    if (input.senderPeppolId !== undefined) {
      const sender = String(input.senderPeppolId ?? "").trim();
      if (sender && !/^\d{4}:[A-Za-z0-9._-]{1,60}$/.test(sender)) throw new Error("The sender Peppol ID looks like 0235:1234567890 (the scheme, a colon, then your 10-digit TIN). Leave it empty to use the one in the e-invoice file.");
      cfg.senderPeppolId = sender;
    }
    const nowProvider = providerOf(cfg);
    // Fix 628: the AZDAN test server has a test network only, so its mode is always Sandbox (also when Live was saved before)
    if (nowProvider === "azdan_dev") cfg.environment = "SANDBOX";
    if (nowProvider === "wafeq_live") {
      if (input.provider !== undefined && (input.environment !== "LIVE" || input.confirmLive !== true)) {
        throw new Error("Confirm the Live connection before saving.");
      }
      cfg.environment = "LIVE";
      for (const field of ["liveTaxpayerId", "liveGrantId"]) {
        const id = String(input[field] ?? cfg[field] ?? "").trim();
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error("Enter the Live taxpayer ID and grant ID.");
        cfg[field] = id;
      }
      if (input.liveBuyerPeppolId !== undefined) {
        const receiver = String(input.liveBuyerPeppolId).trim();
        if (receiver && !/^0235:[0-9]{10}$/.test(receiver)) throw new Error("Enter the Live buyer Peppol ID as 0235: followed by its ten-digit TIN.");
        cfg.liveBuyerPeppolId = receiver;
      }
      if (typeof input.apiKey === "string" && input.apiKey.trim().startsWith("pk_test_")) {
        throw new Error("Use a Live API key for this connection.");
      }
    }
    if (nowProvider === "wafeq") {
      if (input.environment === "LIVE") throw new Error("Wafeq requires Sandbox mode.");
      cfg.environment = "SANDBOX";
      for (const field of ["taxpayerId", "grantId"]) {
        const id = String(input[field] ?? cfg[field] ?? "").trim();
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error("Enter the Sandbox taxpayer ID and grant ID.");
        cfg[field] = id;
      }
      if (input.sandboxBuyerPeppolId !== undefined) {
        const receiver = String(input.sandboxBuyerPeppolId).trim();
        if (receiver && !/^0235:[0-9]{10}$/.test(receiver)) throw new Error("Enter the Sandbox buyer Peppol ID as 0235: followed by its ten-digit TIN.");
        cfg.sandboxBuyerPeppolId = receiver;
      }
      if (input.apiKey && !/^pk_test_[A-Za-z0-9_-]+$/.test(input.apiKey.trim())) throw new Error("Enter a Wafeq Sandbox API key.");
    }
    const keys = { ...(cfg.keys && typeof cfg.keys === "object" ? cfg.keys : {}) };
    if (cfg.key && !keys.aigentrix) keys.aigentrix = { key: cfg.key, keyHint: cfg.keyHint };
    delete cfg.key;
    delete cfg.keyHint;
    cfg.keys = keys;
    if (input.removeKey === true) {
      delete keys[nowProvider];
    } else if (input.apiKey !== undefined && input.apiKey !== "") {
      const key = String(input.apiKey).trim();
      const bad = keyProblem(key);
      if (bad) throw new Error(bad);
      keys[nowProvider] = { key: seal(root(), key), keyHint: key.slice(-4) };
    }
    if (isAzdan(nowProvider)) {
      cfg.connections = { ...cfg.connections, [nowProvider]: { environment: cfg.environment, senderPeppolId: cfg.senderPeppolId } };
    }
    cfg.savedAt = new Date().toISOString();
    save(cfg);
    return status();
  }

  function receivingConfig(provider) {
    const cfg = entry();
    if (!provider || provider === providerOf(cfg)) return cfg;
    if (isWafeq(provider)) return { ...cfg, provider, environment: provider === "wafeq_live" ? "LIVE" : "SANDBOX" };
    if (!isAzdan(provider)) throw new Error("Choose a provider that supports supplier invoices.");
    const connection = cfg.connections?.[provider];
    if (!connection) throw new Error("Save connection settings for the selected purchase provider on the main PC first.");
    return { ...cfg, ...connection, provider };
  }

  function keyOrThrow(cfg = entry()) {
    const saved = keyOf(cfg, providerOf(cfg));
    if (!saved) throw new Error("No API key is saved for this company. Save the provider's API key in Settings, E-invoicing (on the main PC).");
    try {
      return { key: unseal(root(), saved.key), cfg };
    } catch {
      throw new Error("The saved API key could not be read. Save the API key again in Settings.");
    }
  }

  async function call(method, pathAndQuery, { body = null, contentType = "application/json", extraHeaders = null, connection = undefined } = {}) {
    const { key, cfg } = keyOrThrow(connection);
    if (!allowed(providerOf(cfg))) return { ok: false, status: 0, body: null, error: NOT_ALLOWED };
    const azdan = isAzdan(providerOf(cfg));
    const wafeq = isWafeq(providerOf(cfg));
    const liveWafeq = providerOf(cfg) === "wafeq_live";
    if (liveWafeq && (cfg.environment !== "LIVE" || !cfg.liveTaxpayerId || !cfg.liveGrantId || key.startsWith("pk_test_"))) throw new Error("Use the API key from the Live connection.");
    if (liveWafeq && !(method === "GET" && pathAndQuery === "/invoices") && !(method === "POST" && ["/invoices/validate", "/credit-notes/validate"].includes(pathAndQuery))) {
      throw new Error(WAFEQ_LIVE_VALIDATION);
    }
    if (providerOf(cfg) === "wafeq" && (!key.startsWith("pk_test_") || cfg.environment !== "SANDBOX")) throw new Error("Wafeq requires a Sandbox connection.");
    const taxpayerId = liveWafeq ? cfg.liveTaxpayerId : cfg.taxpayerId;
    const grantId = liveWafeq ? cfg.liveGrantId : cfg.grantId;
    const headers = wafeq ? { Authorization: `Api-Key ${key}`, "x-ae-taxpayer-id": taxpayerId, "x-ae-grant-id": grantId, Accept: "application/json" } : azdan ? { Authorization: `Bearer ${key}`, Accept: "application/json" } : { "X-API-KEY": key, Accept: "application/json" };
    if (body !== null) headers["Content-Type"] = contentType;
    if (extraHeaders) Object.assign(headers, extraHeaders);
    let res;
    try {
      res = await fetchImpl(`${baseOf(cfg)}${azdan || wafeq ? "" : API}${pathAndQuery}`, { method, headers, body, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      return { ok: false, status: 0, error: "Could not reach the provider. Check the internet connection and try again. Nothing was lost.", body: null };
    }
    let parsed;
    try { parsed = await res.json(); } catch { parsed = null; }
    if (res.ok) return { ok: true, status: res.status, body: parsed, error: "" };
    if (azdan) {
      const f = azdanFailure(res.status, parsed);
      return { ok: false, status: res.status, body: parsed, error: f.error, reasons: f.reasons, code: f.code, transactionId: f.transactionId };
    }
    return { ok: false, status: res.status, body: parsed, error: providerHttpError(res.status, parsed) };
  }

  /** Is the key accepted? Reads the companies of the key (nothing is changed or sent). */
  async function test() {
    if (isWafeq(providerOf(entry()))) {
      const result = await call("GET", "/invoices");
      return result.ok ? { ok: true, message: "Wafeq accepted the connection." } : result;
    }
    if (isAzdan(providerOf(entry()))) {
      // a read of the newest transaction: proves the key and its read scope (nothing is changed or sent)
      const r = await call("GET", `${AZDAN_API}/transactions?limit=1&sort=createdAt:desc`);
      // Fix 628: a key without the read permission can send, but SJMR could never read the status (and never lock the document)
      if (r.status === 403) return { ok: false, error: "AZDAN accepted the key, but it may not read document status, which SJMR needs after every send. In the AZDAN console, API access, give the application 'Read documents and their status' (or 'Full ERP integration')." };
      if (!r.ok) return { ok: false, error: r.error };
      return { ok: true, message: "AZDAN accepted the API key." };
    }
    const r = await call("GET", "/companies?page=0&perPage=5&sortBy=createdAt&orderBy=desc");
    if (!r.ok) return { ok: false, error: r.error };
    const list = Array.isArray(r.body) ? r.body : Array.isArray(r.body?.content) ? r.body.content : Array.isArray(r.body?.companies) ? r.body.companies : [];
    return { ok: true, companies: list.length, message: "The provider accepted the API key." };
  }

  /**
   * One e-invoice XML file. `submit` false = check it with the provider only (a draft is kept at the provider, nothing is sent);
   * true = check and send. A file the provider refuses is never saved there (saveOnValidationFailure=false).
   */
  function prepareSubmission(xml) {
    const text = String(xml || "");
    if (!text.trim() || text.length > XML_MAX) throw new Error("The e-invoice file is missing or too large.");
    const cfg = entry();
    if (providerOf(cfg) === "wafeq_live") throw new Error(WAFEQ_LIVE_VALIDATION);
    if (providerOf(cfg) === "wafeq") {
      const key = crypto.createHash("sha256").update(JSON.stringify([cfg.taxpayerId, text])).digest("hex");
      return { key, provider: "wafeq", environment: "SANDBOX" };
    }
    const environment = ENVIRONMENTS.includes(cfg.environment) ? cfg.environment : "SANDBOX";
    if (!isAzdan(providerOf(cfg))) return { key: "", provider: providerOf(cfg), environment };
    const uuid = azdanEnvelopeFrom(text).uuid;
    return { key: azdanKey(uuid, text, environment), legacyKey: azdanLegacyKey(uuid, text), provider: providerOf(cfg), environment };
  }

  async function submitXml(xml, { submit = false, key = "", expectedProvider = "", expectedEnvironment = "" } = {}) {
    const text = typeof xml === "string" ? xml : "";
    if (!text.trim()) return { ok: false, error: "There is no e-invoice file to send." };
    if (text.length > XML_MAX) return { ok: false, error: "The e-invoice file is too large for the provider." };
    const cfg = entry();
    const env = ENVIRONMENTS.includes(cfg.environment) ? cfg.environment : "SANDBOX";
    if (expectedProvider && (providerOf(cfg) !== expectedProvider || env !== expectedEnvironment)) throw new Error("The provider or environment changed after this submission was saved. Nothing was sent. Restore the original settings and check its status.");
    if (isWafeq(providerOf(cfg))) {
      if (submit && providerOf(cfg) === "wafeq_live") return { ok: false, definitive: true, error: WAFEQ_LIVE_VALIDATION };
      const doc = JSON.parse(text);
      const path = doc.credit_note_number ? "/credit-notes" : "/invoices";
      if (submit && key !== prepareSubmission(text).key) throw new Error("The Wafeq taxpayer or saved request changed.");
      const checked = await call("POST", path + "/validate", { body: text });
      if (!checked.ok || checked.body?.valid !== true) return { ok: false, definitive: true, error: checked.error || "Wafeq validation failed.", reasons: Array.isArray(checked.body?.errors) ? checked.body.errors.map(e => String(e?.message || e?.code || "Validation error")) : [] };
      if (!submit) return { ok: true, warnings: checked.body.route === "reporting_only" ? ["Reporting only. Wafeq will not deliver this invoice to the buyer."] : [] };
      if (providerOf(entry()) !== "wafeq" || key !== prepareSubmission(text).key) throw new Error("Wafeq settings changed during validation. Check the saved request.");
      const result = await call("POST", path, { body: text, extraHeaders: { "Idempotency-Key": key, Prefer: "respond-async" } });
      const answer = result.body;
      if (result.status === 409 && [answer?.code, answer?.error].includes("idempotency_unconfirmed")) {
        return { ok: false, error: "Wafeq could not confirm this request. Reconcile the invoice number and issue date in the Sandbox portal before any new submission." };
      }
      if (!result.ok || !answer?.document_id || !["queued", "reporting_only", "delivered", "failed"].includes(answer.status)) return { ok: false, error: result.error || "Wafeq did not confirm acceptance.", definitive: result.status === 422 };
      return { ok: true, submitted: true, entryId: String(answer.document_id), entryStatus: String(answer.status).toUpperCase() };
    }
    if (isAzdan(providerOf(cfg))) {
      // Fix 486: the books pass the key saved before the POST; it must be the key of this very file (no key = the file's own key, as before)
      const prepared = prepareSubmission(text);
      // Fix 628: a request saved before Fix 628 keeps its own (older) key, so a retry stays the same transaction
      if (submit && key && key !== prepared.key && key !== prepared.legacyKey) throw new Error("The saved AZDAN retry key does not match the saved e-invoice file. Nothing was sent.");
      return submitAzdan(text, cfg, env, submit, (submit && key) || prepared.key);
    }
    const query = new URLSearchParams({ saveOnValidationFailure: "false", submit: submit ? "true" : "false", environment: env });
    if (cfg.providerCompanyId) query.set("companyId", String(cfg.providerCompanyId));
    const r = await call("POST", `/eInvoiceEntry/peppol/create-from-xml?${query.toString()}`, { body: text, contentType: "application/xml" });
    if (r.status === 0 && submit) {
      // the connection broke while sending: the provider may have received it, so say so (a second send could repeat it)
      return { ok: false, error: "The connection to the provider broke while sending. The provider may have received the e-invoice. Press Refresh status or check it at the provider before sending again." };
    }
    if (!r.ok) return { ok: false, error: r.error };
    const body = r.body && typeof r.body === "object" ? r.body : {};
    // the provider already holds a document with this number (seen in a sandbox test): only drafts and refused or failed
    // entries may be overwritten, anything else is blocked. Not an error of the file: the document is already there.
    if (body.duplicateDocumentId === true) {
      const existing = String(body.existingEntryStatus || "");
      return { ok: false, duplicate: true, existingStatus: existing, documentId: String(body.documentId || ""), environment: env, reasons: [], error: `The provider already has a document with this number${existing ? ` (status ${existing})` : ""}. It was not sent again.` };
    }
    const reasons = refusalReasons(body);
    if (!reasons.length && (body.valid === false || body.saved === false)) {
      // no rule was named: pass on the provider's own words
      for (const field of ["parseError", "summary"]) {
        const line = typeof body[field] === "string" ? body[field].trim() : "";
        if (line && !reasons.includes(line)) reasons.push(line.slice(0, 400));
      }
    }
    const checksPassed = body.xsdValid === true && body.schematronValid === true;
    const accepted = body.success !== false && body.valid !== false && body.xsdValid !== false && body.schematronValid !== false && reasons.length === 0 && (body.valid === true || body.success === true || checksPassed);
    if (!accepted) {
      return { ok: false, refused: true, error: reasons.length ? "The provider checked the file and did not accept it." : "The provider did not accept the file.", reasons, environment: env };
    }
    // the answer of the real validate-only call names the entry `entryId` / `entryStatus`; a provider note shows `id` / `status`: both are read
    const idRaw = body.entryId ?? body.id;
    const entryId = idRaw !== undefined && idRaw !== null ? String(idRaw) : "";
    return {
      ok: true,
      environment: env,
      entryId,
      entryStatus: String(body.entryStatus || body.status || ""),
      documentId: String(body.documentId || ""),
      transmissionId: String(body.transmissionId || ""),
      submitted: submit && (body.submitTriggered === true || Boolean(body.transmissionId) || ["SUBMITTED", "PROCESSING", "VALIDATION_PASSED", "SENDING", "DELIVERED", "ACKNOWLEDGED"].includes(String(body.entryStatus || body.status || ""))),
    };
  }


  /** Fix 284: AZDAN. Check = POST /validate (a dry run: nothing is stored or sent). Send = POST /invoices with an Idempotency-Key. */
  async function submitAzdan(text, cfg, env, submit, idemKey) {
    const e = azdanEnvelopeFrom(text);
    // Fix 486: `definitive: true` = AZDAN recorded nothing that blocks a corrected file (refused before or by AZDAN); anything else is unsure
    if (!e.documentType || !e.senderPeppolId || !e.receiverPeppolId) return { ok: false, definitive: true, error: "AZDAN needs the seller's and the buyer's Peppol ID in the e-invoice file. Check the TIN of the company and of the buyer." };
    const sender = String(cfg.senderPeppolId || "") || e.senderPeppolId;
    if (cfg.senderPeppolId && cfg.senderPeppolId !== e.senderPeppolId) return { ok: false, definitive: true, error: `The sender saved in Settings (${cfg.senderPeppolId}) is not the seller's Peppol ID in the file (${e.senderPeppolId}). Correct one of them.` };
    const envelope = { inputType: "xml", environment: env === "LIVE" ? "production" : "test", documentType: e.documentType, senderPeppolId: sender, receiverPeppolId: e.receiverPeppolId, xml: text };
    const want = azdanEnvWord(env);
    const r = await call("POST", `${AZDAN_API}/${submit ? "invoices" : "validate"}`, {
      body: JSON.stringify(envelope),
      extraHeaders: submit ? { "Idempotency-Key": idemKey } : null,
    });
    if (submit && (r.status === 0 || r.status === 502)) {
      // Fix 468: the answer was lost (or the network step failed): ask AZDAN with the same key whether a transaction was recorded
      const found = await azdanByKey(idemKey);
      if (found && found.entryId && found.environment && found.environment !== want) return { ok: false, error: otherModeText(found.environment) };
      if (found && found.entryId && r.status === 0) {
        return { ok: true, environment: env, entryId: found.entryId, entryStatus: found.status || "SUBMITTED", documentId: "", transmissionId: found.messageId || "", submitted: true };
      }
      if (r.status === 0) {
        return found === null
          ? { ok: false, error: "The connection to AZDAN broke while sending. AZDAN may have received the e-invoice. Press Refresh status before sending again." }
          : { ok: false, error: "The connection to AZDAN broke and AZDAN recorded nothing. Nothing was sent. Press Send again." };
      }
      return { ok: false, refused: false, error: r.error, reasons: r.reasons || [], environment: env, entryId: found?.entryId || "" };
    }
    if (!r.ok) {
      if (submit && r.status === 409 && r.code === "DUPLICATE_DOCUMENT") {
        // Fix 468: this number was already sent by this sender (also from AZDAN's own screen): take over that transaction
        const first = Array.isArray(r.body?.error?.details) ? r.body.error.details[0] || {} : {};
        // Fix 628: take over the earlier transaction only when it is in this same mode (a test transaction never stands for a Live send)
        const earlier = first.existingTransactionId ? await azdanTransactionEnv(String(first.existingTransactionId)) : "";
        if (earlier && earlier !== want) return { ok: false, definitive: true, error: `AZDAN says this document number was already used in ${earlier} mode, so it did not take it in ${want} mode. Nothing was sent. Ask AZDAN to check transaction ${String(first.existingTransactionId)}.` };
        return { ok: false, duplicate: true, existingStatus: azdanStatus(first.existingStatus) || "SUBMITTED", entryId: String(first.existingTransactionId || ""), documentId: "", environment: env, reasons: [], error: r.error };
      }
      const refused = r.status === 400 || r.status === 422;
      // Fix 486: per the AZDAN reference 400/403/409/503 record nothing and a 422 records only a FAILED transaction (a later send of a
      // corrected file is not a duplicate); 401/413/429 are refused before anything is stored. 5xx other than 503 stays unsure.
      const definitive = (r.status >= 400 && r.status < 500) || r.status === 503;
      return { ok: false, refused, definitive, error: r.error, reasons: r.reasons || [], environment: env, entryId: r.transactionId || "" };
    }
    const body = r.body && typeof r.body === "object" ? r.body : {};
    if (body.valid === false) {
      const f = azdanFailure(400, body);
      return { ok: false, refused: true, definitive: true, error: f.error, reasons: f.reasons, environment: env };
    }
    const warnings = Array.isArray(body.warnings) ? body.warnings.map(textOf).filter(Boolean).slice(0, 20) : [];
    if (!submit) return { ok: true, environment: env, entryId: "", entryStatus: "", submitted: false, warnings };
    const entryId = body.transactionId !== undefined && body.transactionId !== null ? String(body.transactionId) : "";
    const status = azdanStatus(body.status) || "SUBMITTED";
    if (body.idempotent === true && body.environment && String(body.environment) !== want) {
      // Fix 628: AZDAN returned an earlier transaction of the other mode: it is not this send
      return { ok: false, error: otherModeText(String(body.environment)) };
    }
    if (body.idempotent === true) {
      // the same file was sent before: AZDAN returned the earlier transaction and sent nothing new
      return { ok: false, duplicate: true, existingStatus: status, entryId, documentId: "", environment: env, reasons: [], error: `AZDAN already has this document (status ${status}). It was not sent again.` };
    }
    return { ok: true, environment: env, entryId, entryStatus: status, documentId: "", transmissionId: String(body.as4MessageId || ""), submitted: true, warnings };
  }

  /** Fix 468: the transaction a submit with this Idempotency-Key recorded. null = could not ask; { entryId: "" } = none recorded. */
  async function azdanByKey(idemKey) {
    const r = await call("GET", `${AZDAN_API}/transactions/by-idempotency/${encodeURIComponent(idemKey)}`);
    if (r.ok) {
      const b = r.body && typeof r.body === "object" ? r.body : {};
      const t = b.transaction && typeof b.transaction === "object" ? b.transaction : b;
      if (!t.transactionId) return null; // malformed 200 is not proof that no transaction exists
      if (t.idempotencyKey && t.idempotencyKey !== idemKey) return null;
      return { entryId: String(t.transactionId), status: azdanStatus(t.status), messageId: String(t.as4MessageId || ""), environment: String(t.environment || "") };
    }
    if (r.status === 404) return { entryId: "", status: "", messageId: "" };
    return null;
  }

  /** Fix 628: the mode (test / production) of an AZDAN transaction, or "" when it cannot be read. */
  async function azdanTransactionEnv(id) {
    if (!/^[A-Za-z0-9_.-]{4,120}$/.test(id)) return "";
    const r = await call("GET", `${AZDAN_API}/transactions/${encodeURIComponent(id)}`);
    if (!r.ok || !r.body || typeof r.body !== "object") return "";
    const tx = r.body.transaction && typeof r.body.transaction === "object" ? r.body.transaction : r.body;
    return String(tx.environment || r.body.environment || "");
  }
  const otherModeText = (found) => `AZDAN answered with a transaction of ${found} mode, not of the mode set in Settings. SJMR did not take it as this send and nothing is locked. Press Check submission status, or ask AZDAN.`;

  /** The provider's status of one entry (delivery status and tax authority reporting status). */
  async function entryStatus(entryId, kind) {
    const id = String(entryId ?? "").trim();
    if (providerOf(entry()) === "wafeq") {
      if (!/^[A-Za-z0-9_-]+$/.test(id)) return { ok: false, error: "Missing Wafeq document ID." };
      // Fix 907: Wafeq reads every document type here, credit notes too; /credit-notes/{id} does not exist
      const r = await call("GET", `/invoices/${id}`);
      if (r.status === 404) return { ok: false, status: 404, error: `Wafeq does not know this ${kind === "credit-note" ? "credit note" : "invoice"} for the business connected now. If it was sent with another connection (another TIN), choose that connection in Settings to read its status.` };
      if (!r.ok) return r;
      if (!r.body?.delivery_status) return { ok: false, error: "Wafeq returned no delivery status." };
      return { ok: true, entryId: id, status: String(r.body.delivery_status).toUpperCase(), taxStatus: String(r.body.tdd_status || "").toUpperCase() };
    }
    if (isAzdan(providerOf(entry()))) return azdanEntryStatus(id);
    if (!/^\d{1,18}$/.test(id)) return { ok: false, error: "This document has no provider entry yet. Send it first." };
    const r = await call("GET", `/eInvoiceEntry/${id}`);
    if (!r.ok) return { ok: false, error: r.error };
    const body = r.body && typeof r.body === "object" ? r.body : {};
    return { ok: true, entryId: id, status: String(body.status || body.entryStatus || ""), taxStatus: String(body.taxStatus || ""), environment: String(body.environment || "") };
  }


  /** Fix 284: AZDAN status of one transaction (+ the tax authority report status of its Tax Data Document, best effort). */
  async function azdanEntryStatus(id) {
    if (!/^[A-Za-z0-9_.-]{4,80}$/.test(id)) return { ok: false, error: "This document has no AZDAN transaction yet. Send it first." };
    const r = await call("GET", `${AZDAN_API}/transactions/${encodeURIComponent(id)}`);
    if (!r.ok) {
      if (r.status === 404) return { ok: false, error: "AZDAN has no such transaction in this account. Check that Settings uses the same AZDAN server and mode (Sandbox or Live) as when it was sent." };
      return { ok: false, error: r.error };
    }
    const body = r.body && typeof r.body === "object" ? r.body : {};
    // Fix 468: the detail answer is { transaction: {...}, ap: {...}, documents: {...} }; a list item is the transaction itself
    const tx = body.transaction && typeof body.transaction === "object" ? body.transaction : body;
    const ap = body.ap && typeof body.ap === "object" ? body.ap : {};
    const raw = typeof tx.status === "string" ? tx.status : (tx.status && typeof tx.status === "object" ? tx.status.transaction : "") || body.transactionStatus || "";
    const status = azdanStatus(raw);
    if (!status) return { ok: false, error: "AZDAN answered without a status. Try again later." };
    let taxStatus = "";
    if (status === "DELIVERED" || status === "REPORTED_TO_FTA") {
      const t = await call("GET", `${AZDAN_API}/transactions/${encodeURIComponent(id)}/tdd`);
      if (t.ok && t.body && typeof t.body === "object") taxStatus = String(t.body.tdd?.status || t.body.status || "").toUpperCase().slice(0, 60);
      else if (t.status === 404) taxStatus = "NOT_MADE";
    }
    const notes = [];
    if (status === "FAILED") {
      const why = String(tx.failureReason || (tx.status && typeof tx.status === "object" ? tx.status.failureReason : "") || body.failureReason || "").trim();
      if (why) notes.push(why);
      const apErr = ap.errorDetails && typeof ap.errorDetails === "object" ? textOf(ap.errorDetails) : String(ap.errorDetails || "");
      if (apErr) notes.push(apErr);
    }
    if (ap.mlsErrorMessage || ap.mlsErrorCode) notes.push(`The buyer's side refused it: ${String(ap.mlsErrorMessage || ap.mlsErrorCode)}`);
    else if (String(ap.mlsStatus || "") === "received_ap") notes.push("The buyer's access point received it.");
    return { ok: true, entryId: id, status, taxStatus, environment: String(tx.environment || body.environment || ""), message: notes.join(" ").slice(0, 300), tddFile: Boolean(body.documents?.tddXml?.available) };
  }

  /**
   * Finds the provider's entry of a document. Aigentrix: by its number (one entry per document number), `from` / `to` are yyyy-MM-dd.
   * AZDAN (Fix 486): only by the saved retry key (`key` + the saved `xml`), else the key of `xml`, else `messageId`; never by number.
   * `notFound: true` only when AZDAN answered 404 for the key; an unavailable or malformed answer is not proof of absence.
   */
  async function findEntry(documentId, opts = {}) {
    const { from, to } = opts || {};
    const number = String(documentId ?? "").trim();
    const current = entry();
    const currentEnv = ENVIRONMENTS.includes(current.environment) ? current.environment : "SANDBOX"; // Fix 486: an unset mode is Sandbox, as in submitXml
    if (opts.expectedProvider && (providerOf(current) !== opts.expectedProvider || currentEnv !== opts.expectedEnvironment)) return { ok: false, error: "The provider or environment changed. Restore the saved settings before checking this submission." };
    if (isAzdan(providerOf(entry()))) {
      // Fix 468: AZDAN's list carries no document number and its search does not look at numbers: find the transaction by the
      // Idempotency-Key of the same file (SJMR always sends the same key for the same file), else by the saved network message id.
      const xml = typeof opts?.xml === "string" ? opts.xml : "";
      const key = String(opts?.key || "");
      const prepared = xml ? prepareSubmission(xml) : null;
      if (key && (!prepared || (key !== prepared.key && key !== prepared.legacyKey))) return { ok: false, error: "The saved retry key and e-invoice file do not match. Nothing was sent." };
      // Fix 628: no saved key = an attempt from before Fix 486, made with the older key form; the new form is tried after it
      const keys = key ? [key] : prepared ? [prepared.legacyKey, prepared.key] : [];
      for (const [i, lookupKey] of keys.entries()) {
        const byKey = await azdanByKey(lookupKey);
        if (!key && i < keys.length - 1 && byKey && !byKey.entryId) continue;
        if (byKey?.entryId) {
          if (opts.expectedEnvironment && byKey.environment && byKey.environment !== (opts.expectedEnvironment === "LIVE" ? "production" : "test")) return { ok: false, error: "AZDAN returned a transaction in a different environment. Check its account settings." };
          return { ok: true, entryId: byKey.entryId, status: byKey.status, taxStatus: "" };
        }
        if (byKey && !byKey.entryId) return { ok: false, notFound: true, error: "AZDAN has no transaction for this retry key." };
        return { ok: false, error: "AZDAN could not confirm this submission. Check again when the connection works; do not send again." };
      }
      const messageId = String(opts?.messageId || "");
      if (messageId) {
        const m = await call("GET", `${AZDAN_API}/transactions/by-message/${encodeURIComponent(messageId)}`);
        if (m.ok && m.body?.transactionId) return { ok: true, entryId: String(m.body.transactionId), status: azdanStatus(m.body.status), taxStatus: "" };
      }
      return { ok: false, error: "This earlier AZDAN submission has no saved retry key. Check the transaction in AZDAN manually; invoice-number search cannot prove its status." };
    }
    // Aigentrix keeps one entry per document number and is found by it (AZDAN above never is)
    if (!number || number.length > 80) return { ok: false, error: "This document has no number to look up at the provider." };
    const day = (v, fallback) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : fallback);
    const today = new Date();
    const query = new URLSearchParams({
      startDate: day(from, new Date(today.getTime() - 400 * 86400000).toISOString().slice(0, 10)),
      endDate: day(to, new Date(today.getTime() + 86400000).toISOString().slice(0, 10)),
      page: "0", perPage: "20", sortBy: "createdAt", orderBy: "desc", type: "OUTBOUND", searchString: number,
    });
    const cfg = entry();
    if (cfg.providerCompanyId) query.set("companyId", String(cfg.providerCompanyId));
    query.set("environment", ENVIRONMENTS.includes(cfg.environment) ? cfg.environment : "SANDBOX");
    const r = await call("GET", `/eInvoiceEntry?${query.toString()}`);
    if (!r.ok) return { ok: false, error: r.error };
    const list = Array.isArray(r.body) ? r.body : Array.isArray(r.body?.content) ? r.body.content : [];
    const hit = list.find((row) => row && typeof row === "object" && String(row.documentId ?? row.invoiceNumber ?? "").trim() === number);
    if (!hit) return { ok: false, notFound: true, error: "The provider has no document with this number." };
    const idRaw = hit.id ?? hit.entryId;
    return { ok: true, entryId: idRaw !== undefined && idRaw !== null ? String(idRaw) : "", status: String(hit.status || hit.entryStatus || ""), taxStatus: String(hit.taxStatus || "") };
  }

  /**
   * Fix 468: supplier e-invoices received at AZDAN for this company. `since` (ISO time) limits to newer ones; `cursor` continues a list.
   * Answers the list items as AZDAN gives them (no invoice data: that comes from the XML file).
   */
  async function inboxList({ receiverPeppolId = "", since = "", cursor = "", provider = "" } = {}) {
    const cfg = receivingConfig(provider);
    if (!isAzdan(providerOf(cfg))) return { ok: false, error: "Receiving supplier e-invoices works with AZDAN only. Choose AZDAN in Settings, E-invoicing." };
    if (!allowed(providerOf(cfg))) return { ok: false, error: NOT_ALLOWED };
    const env = ENVIRONMENTS.includes(cfg.environment) ? cfg.environment : "SANDBOX";
    const receiver = String(cfg.senderPeppolId || receiverPeppolId || "");
    if (!/^\d{4}:[A-Za-z0-9._-]{1,60}$/.test(receiver)) return { ok: false, error: "SJMR does not know this company's Peppol ID. Enter it as Sender Peppol ID in Settings, E-invoicing (0235: and the 10-digit TIN)." };
    const q = new URLSearchParams({ direction: "inbound", receiverPeppolId: receiver, environment: env === "LIVE" ? "production" : "test", limit: "50", sort: "createdAt:asc" });
    if (since && Number.isFinite(Date.parse(since))) q.set("dateFrom", new Date(Date.parse(since)).toISOString());
    if (cursor) q.set("cursor", String(cursor).slice(0, 2000));
    const r = await call("GET", `${AZDAN_API}/transactions?${q.toString()}`, { connection: cfg });
    if (!r.ok) return { ok: false, error: r.error };
    const items = (Array.isArray(r.body?.items) ? r.body.items : Array.isArray(r.body?.transactions) ? r.body.transactions : [])
      .filter((t) => t && typeof t === "object" && t.transactionId)
      .map((t) => ({
        transactionId: String(t.transactionId).slice(0, 120),
        status: String(t.status || ""),
        documentType: String(t.documentType || ""),
        senderPeppolId: String(t.sender?.participantId || "").slice(0, 80),
        senderName: String(t.sender?.name || "").slice(0, 200),
        createdAt: String(t.createdAt || ""),
        environment: String(t.environment || ""),
        xml: Boolean(t.documents?.invoiceXml?.available),
        sbd: Boolean(t.documents?.sbdXml?.available),
        pdf: Boolean(t.documents?.invoicePdf?.available),
      }));
    const page = r.body?.pagination || {};
    return { ok: true, provider: providerOf(cfg), environment: env, items, nextCursor: page.hasNext && page.nextCursor ? String(page.nextCursor) : "" };
  }

  /**
   * Fix 468: one file of a transaction (invoice-xml, sbd-xml, invoice-pdf, tdd-xml). AZDAN answers the file or a 302 to a signed
   * link: the link is followed WITHOUT the API key, must be HTTPS, and is never stored or logged. Text files come back as text,
   * the PDF as base64.
   */
  async function downloadWafeqInvoice(id, provider, notification) {
    if (!/^inv_[A-Za-z0-9_-]{1,120}$/.test(id)) return { ok: false, error: "Enter the document ID from the received document event." };
    if (!allowed(provider)) return { ok: false, error: NOT_ALLOWED };
    const { key, cfg } = keyOrThrow(receivingConfig(provider));
    const live = provider === "wafeq_live";
    const mode = live ? "Live" : "Sandbox";
    const taxpayerId = live ? cfg.liveTaxpayerId : cfg.taxpayerId;
    const grantId = live ? cfg.liveGrantId : cfg.grantId;
    if (key.startsWith("pk_test_") === live || cfg.environment !== (live ? "LIVE" : "SANDBOX") || !taxpayerId || !grantId) {
      return { ok: false, error: `Save a ${mode} API key, taxpayer ID and grant ID for the buyer on the main PC.` };
    }
    const receiverPeppolId = String((live ? cfg.liveBuyerPeppolId : cfg.sandboxBuyerPeppolId) || "");
    if (!/^0235:[0-9]{10}$/.test(receiverPeppolId)) return { ok: false, error: `Save the ${mode} buyer Peppol ID in e-invoicing settings first.` };
    if (notification && (notification.taxpayerId !== taxpayerId || notification.buyerPeppolId !== receiverPeppolId ||
        !Array.isArray(notification.grantIds) || !notification.grantIds.includes(grantId))) return { ok: false, error: "The buyer connection changed. Check its taxpayer, buyer and grant." };
    const url = `${baseOf(cfg)}/invoices/${id}/xml`;
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    try {
      const initial = await fetchImpl(url, {
        method: "GET",
        headers: { Authorization: `Api-Key ${key}`, "x-ae-taxpayer-id": taxpayerId, "x-ae-grant-id": grantId, Accept: "application/xml" },
        redirect: "manual",
        signal,
      });
      let response = initial;
      if (initial.status === 302) {
        const link = initial.headers.get("location");
        const target = link ? new URL(link, url) : null;
        if (!target || target.protocol !== "https:" || target.username || target.password) return { ok: false, error: "The provider returned an invalid invoice download link." };
        // A signed storage URL carries its own authorization. Keep the API key and grant on the API request.
        response = await fetchImpl(target.href, { method: "GET", redirect: "error", signal });
      }
      if (live && initial.status === 402) {
        return { ok: false, error: "The provider is holding this document. Check the Live account’s document credit balance." };
      }
      if (response.status !== 200) {
        const error = response.status === 403 ? "The buyer's grant needs invoices:read and inbound:read." : providerHttpError(response.status, null);
        return { ok: false, error };
      }
      if (Number(response.headers.get("content-length") || 0) > 5_000_000) return { ok: false, error: "The invoice XML is too large to download." };
      const reader = response.body?.getReader();
      if (!reader) return { ok: false, error: "The invoice XML was empty." };
      const chunks = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 5_000_000) {
          await reader.cancel();
          return { ok: false, error: "The invoice XML is too large to download." };
        }
        chunks.push(value);
      }
      return { ok: true, text: Buffer.concat(chunks, size).toString("utf8"), receiverPeppolId };
    } catch {
      return { ok: false, error: "Could not download the invoice XML. Try again using the same document ID." };
    }
  }

  async function downloadFile(transactionId, file, { lang = "en", provider = "", notification } = {}) {
    if (isWafeq(provider)) {
      return file === "invoice-xml"
        ? downloadWafeqInvoice(String(transactionId || ""), provider, notification)
        : { ok: false, error: "Only the original invoice XML is available for this connection." };
    }
    const id = String(transactionId || "");
    if (!/^[A-Za-z0-9_.-]{4,120}$/.test(id)) return { ok: false, error: "This document has no AZDAN transaction." };
    const FILES = { "invoice-xml": 5_000_000, "sbd-xml": 6_000_000, "tdd-xml": 5_000_000, "invoice-pdf": 15_000_000 };
    if (!(file in FILES)) return { ok: false, error: "Unknown file." };
    const { key, cfg } = keyOrThrow(receivingConfig(provider));
    if (!isAzdan(providerOf(cfg))) return { ok: false, error: "Files come from AZDAN only." };
    if (!allowed(providerOf(cfg))) return { ok: false, error: NOT_ALLOWED };
    const query = file === "invoice-pdf" ? `?lang=${lang === "ar" ? "ar" : "en"}` : "";
    const url = `${baseOf(cfg)}${AZDAN_API}/transactions/${encodeURIComponent(id)}/files/${file}${query}`;
    let res;
    try {
      res = await fetchImpl(url, { method: "GET", headers: { Authorization: `Bearer ${key}`, Accept: "*/*" }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.status >= 300 && res.status < 400) {
        const link = String(res.headers.get("location") || "");
        let target;
        try { target = new URL(link, url); } catch { target = null; }
        if (!target || target.protocol !== "https:") return { ok: false, error: "AZDAN gave a download link SJMR does not trust. Nothing was downloaded." };
        // the signed link works without the key: never send the key to the storage address
        res = await fetchImpl(target.toString(), { method: "GET", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
      }
    } catch {
      return { ok: false, error: "Could not reach AZDAN to download the file. Try again later." };
    }
    if (!res.ok) {
      let parsed;
      try { parsed = await res.json(); } catch { parsed = null; }
      const details = parsed?.error?.details && typeof parsed.error.details === "object" && !Array.isArray(parsed.error.details) ? parsed.error.details : {};
      if (res.status === 404 && details.expected === true) return { ok: false, missing: true, reason: String(details.reason || ""), error: file === "invoice-pdf" ? "AZDAN has no PDF for this document." : "AZDAN has no such file for this document." };
      if (res.status === 404) return { ok: false, missing: true, error: "AZDAN has no such document in this account (check Sandbox or Live in Settings)." };
      return { ok: false, error: azdanFailure(res.status, parsed).error };
    }
    const declared = Number(res.headers.get("content-length") || 0);
    if (declared > FILES[file]) return { ok: false, error: "The file is too large to download." };
    // Fix 628: read in pieces and stop at the limit (an answer without a size is never read whole into memory)
    const chunks = [];
    let size = 0;
    const reader = res.body?.getReader?.();
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > FILES[file]) {
          await reader.cancel().catch(() => {});
          return { ok: false, error: "The file is too large to download." };
        }
        chunks.push(Buffer.from(value));
      }
    } else {
      const whole = Buffer.from(await res.arrayBuffer());
      size = whole.length;
      if (size > FILES[file]) return { ok: false, error: "The file is too large to download." };
      chunks.push(whole);
    }
    const buf = Buffer.concat(chunks, size);
    if (file === "invoice-pdf") {
      if (buf.subarray(0, 5).toString("latin1") !== "%PDF-") return { ok: false, error: "AZDAN did not send a PDF." };
      return { ok: true, contentType: "application/pdf", base64: buf.toString("base64") };
    }
    return { ok: true, contentType: "application/xml", text: buf.toString("utf8") };
  }

  return { status, configure, test, prepareSubmission, submitXml, entryStatus, findEntry, inboxList, downloadFile, inboundConnection };
}

export { seal as sealText, unseal as unsealText, readJson as readJsonFile, writeJson as writeJsonFile };
