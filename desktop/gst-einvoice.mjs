/**
 * Fix 362: India GST e-invoice through a GST Suvidha Provider (GSP), first provider WhiteBooks. The program builds the e-invoice
 * (IRP schema 1.1, see src/lib/tax/packs/in/irn.ts); this module sends it, with the company's own credentials, and brings back the
 * IRN, Ack number, Ack date and the signed QR code.
 *
 * Secrets (client id, client secret, the GST portal e-invoice password) live only here, on the main PC, in
 * `books/gst-einvoice.json`, encrypted with the same key file as the other provider keys. They are never in the books database, a
 * backup, a log or an answer to a window (a window learns only that they are saved and the last four characters of the client id).
 * Every failure is returned in plain words and never carries a secret. The settings change only from the main PC's own window.
 */
import path from "node:path";
import { forgetProviderKey, readJsonFile, sealText, unsealText, writeJsonFile } from "./einvoice-provider.mjs";

export const GSP = {
  whitebooks: { label: "WhiteBooks (GSP)", SANDBOX: "https://apisandbox.whitebooks.in", LIVE: "https://api.whitebooks.in" },
};
export const GSP_ENVIRONMENTS = ["SANDBOX", "LIVE"];
const TIMEOUT_MS = 60_000;
const TOKEN_LIFE_MS = 5 * 60 * 60 * 1000; // the portal token lives six hours; asked again after five
const fileOf = (root) => path.join(root, "books", "gst-einvoice.json");

/** Removes the saved settings of one company (company deleted). Never throws. */
export function forgetGstEinvoice(root, companyId) {
  try {
    const all = readJsonFile(fileOf(root));
    if (!all.companies || typeof all.companies !== "object" || !(String(companyId) in all.companies)) return false;
    delete all.companies[String(companyId)];
    writeJsonFile(fileOf(root), all);
    return true;
  } catch {
    return false;
  }
}
export { forgetProviderKey };

const text = (v) => (v === undefined || v === null ? "" : String(v));
export const validEmail = (v) => /^[^\s@]{1,64}@[^\s@]{1,200}\.[^\s@]{2,}$/.test(text(v).trim());
export const validIp = (v) => /^(\d{1,3}\.){3}\d{1,3}$/.test(text(v).trim()) || /^[0-9a-fA-F:]{3,45}$/.test(text(v).trim());
const validCred = (v) => /^[\x21-\x7e]{4,200}$/.test(text(v));

/** The first object anywhere in the answer that carries a 64-character IRN. */
export function findIrnObject(body, depth = 0) {
  if (!body || typeof body !== "object" || depth > 6) return null;
  const irn = text(body.Irn || body.irn);
  if (/^[0-9a-fA-F]{64}$/.test(irn)) return body;
  for (const v of Array.isArray(body) ? body : Object.values(body)) {
    const hit = findIrnObject(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}
/** The first object anywhere in the answer that looks like a GSTIN record (Gstin plus a name or a status). */
export function findGstinObject(body, depth = 0) {
  if (!body || typeof body !== "object" || depth > 6) return null;
  const g = text(body.Gstin || body.gstin || body.GSTIN);
  if (/^[0-9A-Z]{15}$/.test(g.toUpperCase()) && (body.LegalName || body.TradeName || body.Status || body.tradeName || body.legalName || body.status)) return body;
  for (const v of Array.isArray(body) ? body : Object.values(body)) {
    const hit = findGstinObject(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}
/** What the portal says about one GSTIN, or null. Status ACT = active; a cancelled / suspended one is never usable on an invoice. */
export function gstinDetailsOf(body) {
  const o = findGstinObject(body);
  if (!o) return null;
  const pick = (...names) => { for (const n of names) if (o[n] !== undefined && o[n] !== null && text(o[n]).trim()) return text(o[n]).trim(); return ""; };
  const status = pick("Status", "status").toUpperCase();
  const block = pick("BlkStatus", "blkStatus").toUpperCase();
  const address = [pick("AddrBno", "addrBno"), pick("AddrFlno", "addrFlno"), pick("AddrBnm", "addrBnm"), pick("AddrSt", "addrSt")].filter(Boolean).join(", ");
  return {
    gstin: pick("Gstin", "gstin", "GSTIN").toUpperCase(),
    legalName: pick("LegalName", "legalName"),
    tradeName: pick("TradeName", "tradeName"),
    status,
    active: status === "ACT",
    // B = blocked from e-invoicing by the portal (U = unblocked)
    blocked: block === "B",
    taxpayerType: pick("TxpType", "txpType"),
    stateCode: pick("StateCode", "stateCode").padStart(2, "0").slice(-2),
    address,
    city: pick("AddrLoc", "addrLoc"),
    pin: pick("AddrPncd", "addrPncd"),
    registered: pick("DtReg", "dtReg"),
    cancelled: pick("DtDReg", "dtDReg"),
  };
}
/** The acknowledgement of a generated e-invoice, or null. Ack date keeps the portal's own text. */
export function ackOf(body) {
  const o = findIrnObject(body);
  if (!o) return null;
  return {
    irn: text(o.Irn || o.irn).toLowerCase(),
    ackNo: text(o.AckNo ?? o.ackNo),
    ackDate: text(o.AckDt ?? o.ackDt ?? o.AckDate),
    signedQr: text(o.SignedQRCode ?? o.signedQRCode ?? o.SignedQr),
    status: text(o.Status ?? o.status),
  };
}
/** The e-way bill in an answer: its number, date and validity (the portal's own date text is kept). */
export function ewbOf(body, depth = 0) {
  if (!body || typeof body !== "object" || depth > 6) return null;
  const no = text(body.EwbNo ?? body.ewbNo ?? body.EwayBillNo);
  if (/^\d{12}$/.test(no)) return { ewbNo: no, ewbDate: text(body.EwbDt ?? body.ewbDt ?? body.EwayBillDate), validTill: text(body.EwbValidTill ?? body.ewbValidTill ?? body.ValidUpto) };
  for (const v of Array.isArray(body) ? body : Object.values(body)) {
    const hit = ewbOf(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}
/** The plain-words reason of a refused call, and its portal code when there is one. */
export function failureOf(httpStatus, body) {
  const b = body && typeof body === "object" ? body : {};
  const err = b.error && typeof b.error === "object" ? b.error : {};
  const details = Array.isArray(b.data?.ErrorDetails) ? b.data.ErrorDetails : Array.isArray(b.ErrorDetails) ? b.ErrorDetails : [];
  const first = details[0] || {};
  const code = text(err.error_cd || err.error_code || err.code || first.ErrorCode || b.error_cd || "");
  const message = text(err.message || first.ErrorMessage || b.status_desc || b.message || (typeof b.error === "string" ? b.error : ""));
  if (httpStatus === 401 || httpStatus === 403) return { code, message: `WhiteBooks did not accept the credentials${message ? `: ${message.slice(0, 200)}` : ""}. Check the client id, client secret, user name, password and that this PC's IP address is allowed.` };
  if (httpStatus === 429) return { code, message: "WhiteBooks says there were too many requests. Wait a few minutes and try again." };
  if (httpStatus >= 500) return { code, message: "WhiteBooks or the e-invoice portal is not answering. Wait a few minutes and try again. Nothing was changed." };
  return { code, message: message ? `${code ? `${code}: ` : ""}${message.slice(0, 400)}` : `The e-invoice portal did not accept the request (code ${httpStatus || "none"}).` };
}
const isSuccess = (body) => {
  const b = body && typeof body === "object" ? body : {};
  const st = text(b.status_cd ?? b.Status ?? b.status);
  return st === "1" || st.toLowerCase() === "sucess" || st.toLowerCase() === "success";
};
const looksLikeBadToken = (f) => ["1005", "1004", "1003", "1002"].includes(f.code) || /token|session|unauthori/i.test(f.message);
/** dd/mm/yyyy for the portal from yyyy-mm-dd. */
const portalDate = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(text(iso)); return m ? `${m[3]}/${m[2]}/${m[1]}` : text(iso); };

export function createGstEinvoice({ root, companyId, fetchImpl = (...args) => fetch(...args), base = "" }) {
  const cid = () => String(companyId() || "company");
  const tokens = new Map(); // company -> { token, at, gstin }
  const entry = () => {
    const all = readJsonFile(fileOf(root()));
    const mine = all.companies && typeof all.companies === "object" ? all.companies[cid()] : null;
    return mine && typeof mine === "object" ? mine : {};
  };
  const save = (next) => {
    const all = readJsonFile(fileOf(root()));
    const companies = all.companies && typeof all.companies === "object" ? all.companies : {};
    companies[cid()] = next;
    writeJsonFile(fileOf(root()), { ...all, companies });
  };
  const baseOf = (cfg) => String(base || GSP.whitebooks[GSP_ENVIRONMENTS.includes(cfg.environment) ? cfg.environment : "SANDBOX"]).replace(/\/+$/, "");
  const secret = (cfg, name) => { try { return cfg.sealed && cfg.sealed[name] ? unsealText(root(), cfg.sealed[name]) : ""; } catch { return ""; } };

  function status() {
    const cfg = entry();
    const have = (n) => Boolean(cfg.sealed && cfg.sealed[n]);
    return {
      provider: "whitebooks",
      providerLabel: GSP.whitebooks.label,
      environment: GSP_ENVIRONMENTS.includes(cfg.environment) ? cfg.environment : "SANDBOX",
      email: text(cfg.email),
      username: text(cfg.username),
      ipAddress: text(cfg.ipAddress),
      sandboxGstin: text(cfg.sandboxGstin),
      sandboxBuyerGstin: text(cfg.sandboxBuyerGstin),
      clientIdSaved: have("clientId"), clientSecretSaved: have("clientSecret"), passwordSaved: have("password"),
      clientIdHint: cfg.hints?.clientId ? `...${cfg.hints.clientId}` : "",
      ready: have("clientId") && have("clientSecret") && have("password") && Boolean(cfg.username) && Boolean(cfg.email) && Boolean(cfg.ipAddress),
    };
  }

  /** Settings. Only from the main PC's own window. A secret left empty keeps the saved one; removeAll deletes them. */
  function configure(data, { mainWindow = false } = {}) {
    if (!mainWindow) throw new Error("Set the e-invoice portal connection in SJMR on the main PC.");
    const input = data && typeof data === "object" ? data : {};
    const cfg = { ...entry() };
    if (input.removeAll === true) {
      delete cfg.sealed; delete cfg.hints;
      tokens.delete(cid());
      cfg.savedAt = new Date().toISOString();
      save(cfg);
      return status();
    }
    if (input.environment !== undefined) {
      if (!GSP_ENVIRONMENTS.includes(input.environment)) throw new Error("Choose Sandbox (testing) or Live.");
      if (input.environment === "LIVE" && input.confirmLive !== true) throw new Error("Live creates real e-invoices (IRN) at the tax portal. Confirm Live first.");
      cfg.environment = input.environment;
    }
    if (input.email !== undefined) {
      const email = text(input.email).trim();
      if (email && !validEmail(email)) throw new Error("The e-mail is the one you registered with WhiteBooks, for example name@company.com.");
      cfg.email = email;
    }
    if (input.username !== undefined) {
      const u = text(input.username).trim();
      if (u && !/^[\x21-\x7e]{2,100}$/.test(u)) throw new Error("The user name is the e-invoice API user of the GST portal, with no spaces.");
      cfg.username = u;
    }
    if (input.ipAddress !== undefined) {
      const ip = text(input.ipAddress).trim();
      if (ip && !validIp(ip)) throw new Error("The IP address is the public address of this PC's internet connection, for example 203.0.113.10.");
      cfg.ipAddress = ip;
    }
    if (input.sandboxGstin !== undefined) {
      const g = text(input.sandboxGstin).trim().toUpperCase();
      if (g && !/^[0-9]{2}[0-9A-Z]{13}$/.test(g)) throw new Error("The sandbox test GSTIN is the 15-character test GSTIN WhiteBooks gives you, for example 29AAGCB1286Q000.");
      cfg.sandboxGstin = g;
    }
    if (input.sandboxBuyerGstin !== undefined) {
      const g = text(input.sandboxBuyerGstin).trim().toUpperCase();
      if (g && !/^[0-9]{2}[0-9A-Z]{13}$/.test(g)) throw new Error("The sandbox test buyer GSTIN is a 15-character GSTIN the test portal knows (WhiteBooks lists test GSTINs for buyers).");
      cfg.sandboxBuyerGstin = g;
    }
    const sealed = { ...(cfg.sealed && typeof cfg.sealed === "object" ? cfg.sealed : {}) };
    const hints = { ...(cfg.hints && typeof cfg.hints === "object" ? cfg.hints : {}) };
    for (const [field, label] of [["clientId", "client id"], ["clientSecret", "client secret"], ["password", "password"]]) {
      const v = input[field];
      if (v === undefined || v === "") continue;
      if (!validCred(v)) throw new Error(`That does not look like a ${label}. Copy it exactly, with no spaces.`);
      sealed[field] = sealText(root(), text(v));
      if (field === "clientId") hints.clientId = text(v).slice(-4);
    }
    cfg.sealed = sealed;
    cfg.hints = hints;
    tokens.delete(cid());
    cfg.savedAt = new Date().toISOString();
    save(cfg);
    return status();
  }

  function creds() {
    const cfg = entry();
    const s = status();
    if (!s.ready) throw new Error("The e-invoice portal connection is not complete. An administrator fills it in under Settings, E-invoicing, on the main PC.");
    const secrets = { clientId: secret(cfg, "clientId"), clientSecret: secret(cfg, "clientSecret"), password: secret(cfg, "password") };
    if (!secrets.clientId || !secrets.clientSecret || !secrets.password) throw new Error("The saved credentials could not be read. Save them again in Settings.");
    return { cfg, ...secrets };
  }
  const clean = (message, c) => {
    let out = text(message);
    for (const v of [c.clientId, c.clientSecret, c.password]) if (v && v.length >= 4) out = out.split(v).join("***");
    return out;
  };

  async function http(c, method, pathAndQuery, headers, body) {
    let res;
    try {
      res = await fetchImpl(`${baseOf(c.cfg)}${pathAndQuery}`, { method, headers: { Accept: "application/json", ...headers, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      const name = err && err.name;
      throw Object.assign(new Error(name === "TimeoutError" || name === "AbortError" ? "WhiteBooks did not answer in time." : "WhiteBooks could not be reached. Check the internet connection of the main PC."), { networkLost: true });
    }
    const raw = await res.text().catch(() => "");
    const parsed = (() => { try { return raw ? JSON.parse(raw) : null; } catch { return null; } })();
    return { status: res.status, body: parsed };
  }
  const baseHeaders = (c, gstin) => ({ username: c.cfg.username, ip_address: c.cfg.ipAddress, client_id: c.clientId, client_secret: c.clientSecret, gstin });
  const emailQ = (c) => `email=${encodeURIComponent(c.cfg.email)}`;

  async function authenticate(c, gstin, force = false) {
    const have = tokens.get(cid());
    if (!force && have && have.gstin === gstin && Date.now() - have.at < TOKEN_LIFE_MS) return have.token;
    const r = await http(c, "GET", `/einvoice/authenticate?${emailQ(c)}`, { ...baseHeaders(c, gstin), password: c.password });
    const data = r.body && typeof r.body === "object" ? r.body : {};
    const token = text(data.data?.AuthToken || data.data?.authToken || data.AuthToken || data.authtoken);
    if (r.status >= 400 || !token) {
      const f = failureOf(r.status, r.body);
      throw new Error(clean(token === "" && r.status < 400 ? `The e-invoice portal did not give a sign-in token${f.message ? `: ${f.message}` : "."}` : f.message, c));
    }
    tokens.set(cid(), { token, at: Date.now(), gstin });
    return token;
  }

  /** Signs in only (nothing is created). */
  async function test(gstin) {
    const c = creds();
    const g = text(gstin).trim().toUpperCase();
    if (!/^[0-9A-Z]{15}$/.test(g)) return { ok: false, error: "Enter the company GSTIN in Settings, Company first." };
    try {
      await authenticate(c, g, true);
      return { ok: true, message: `WhiteBooks accepted the credentials (${c.cfg.environment === "LIVE" ? "Live" : "Sandbox"}).` };
    } catch (err) {
      return { ok: false, error: clean(err.message, c) };
    }
  }

  async function withToken(c, gstin, call) {
    let token = await authenticate(c, gstin);
    let r = await call(token);
    if (r.status >= 400 || (!isSuccess(r.body) && !findIrnObject(r.body))) {
      const f = failureOf(r.status, r.body);
      if (looksLikeBadToken(f)) { token = await authenticate(c, gstin, true); r = await call(token); }
    }
    return r;
  }

  /** Creates the IRN of one e-invoice (the IRP JSON object). A document the portal already holds is read back, not created twice. */
  async function generate(doc, gstin) {
    const c = creds();
    const g = text(gstin).trim().toUpperCase();
    try {
      const r = await withToken(c, g, (token) => http(c, "POST", `/einvoice/type/GENERATE/version/V1_03?${emailQ(c)}`, { ...baseHeaders(c, g), "auth-token": token }, doc));
      const ack = ackOf(r.body);
      if (r.status < 400 && ack && isSuccess(r.body)) return { ok: true, ...ack };
      const f = failureOf(r.status, r.body);
      if (ack && (f.code === "2150" || /duplicate/i.test(f.message))) return { ok: true, duplicate: true, ...ack };
      if (f.code === "2150" || /duplicate/i.test(f.message)) {
        const found = await findByDoc({ docType: doc?.DocDtls?.Typ || "INV", number: doc?.DocDtls?.No, date: doc?.DocDtls?.Dt }, g).catch(() => null);
        if (found && found.ok) return { ...found, duplicate: true };
      }
      return { ok: false, code: f.code, error: clean(f.message, c) };
    } catch (err) {
      return { ok: false, networkLost: err.networkLost === true, error: clean(err.message, c) };
    }
  }

  /** Reads the e-invoice of a document number back from the portal. */
  async function findByDoc({ docType, number, date }, gstin) {
    const c = creds();
    const g = text(gstin).trim().toUpperCase();
    try {
      const r = await withToken(c, g, (token) => http(c, "GET", `/einvoice/type/GETIRNBYDOCDETAILS/version/V1_03?param1=${encodeURIComponent(text(docType) || "INV")}&${emailQ(c)}`, { ...baseHeaders(c, g), "auth-token": token, docnum: text(number), docdate: /^\d{2}\/\d{2}\/\d{4}$/.test(text(date)) ? text(date) : portalDate(date) }));
      const ack = ackOf(r.body);
      if (r.status < 400 && ack) return { ok: true, ...ack };
      return { ok: false, error: clean(failureOf(r.status, r.body).message, c) };
    } catch (err) {
      return { ok: false, error: clean(err.message, c) };
    }
  }

  /** Looks one GSTIN up on the e-invoice portal (Fix 367). Nothing is created. */
  async function gstinDetails(gstin, ownGstin) {
    const c = creds();
    const g = text(ownGstin).trim().toUpperCase();
    const look = text(gstin).trim().toUpperCase();
    if (!/^[0-9A-Z]{15}$/.test(look)) return { ok: false, error: "The GSTIN to check must be 15 letters and digits." };
    try {
      const r = await withToken(c, g, (token) => http(c, "GET", `/einvoice/type/GSTNDETAILS/version/V1_03?param1=${encodeURIComponent(look)}&${emailQ(c)}`, { ...baseHeaders(c, g), "auth-token": token }));
      const found = r.status < 400 ? gstinDetailsOf(r.body) : null;
      if (found) return { ok: true, ...found };
      return { ok: false, notFound: r.status < 500, error: clean(failureOf(r.status, r.body).message, c) };
    } catch (err) {
      return { ok: false, networkLost: err.networkLost === true, error: clean(err.message, c) };
    }
  }

  /** The e-way bill of an invoice that already has its IRN (Fix 364). A bill the portal already holds for this IRN is read back. */
  async function ewayBill(input, gstin) {
    const c = creds();
    const g = text(gstin).trim().toUpperCase();
    const body = input && typeof input === "object" ? input : {};
    const irn = text(body.Irn).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(irn)) return { ok: false, error: "The invoice has no IRN yet. Send it to the e-invoice portal first." };
    try {
      const r = await withToken(c, g, (token) => http(c, "POST", `/einvoice/type/GENERATE_EWAYBILL/version/V1_03?${emailQ(c)}`, { ...baseHeaders(c, g), "auth-token": token }, body));
      const found = ewbOf(r.body);
      if (r.status < 400 && found && isSuccess(r.body)) return { ok: true, ...found };
      const f = failureOf(r.status, r.body);
      if (found && /already|duplicate/i.test(f.message)) return { ok: true, duplicate: true, ...found };
      if (/already|duplicate/i.test(f.message)) {
        const back = await findEwayByIrn(irn, g).catch(() => null);
        if (back && back.ok) return { ...back, duplicate: true };
      }
      return { ok: false, code: f.code, error: clean(f.message, c) };
    } catch (err) {
      return { ok: false, networkLost: err.networkLost === true, error: clean(err.message, c) };
    }
  }
  async function findEwayByIrn(irn, gstin) {
    const c = creds();
    const g = text(gstin).trim().toUpperCase();
    try {
      const r = await withToken(c, g, (token) => http(c, "GET", `/einvoice/type/GETEWAYBILLIRN/version/V1_03?param1=${encodeURIComponent(irn)}&supplier_gstn=${encodeURIComponent(g)}&${emailQ(c)}`, { ...baseHeaders(c, g), "auth-token": token }));
      const found = ewbOf(r.body);
      if (r.status < 400 && found) return { ok: true, ...found };
      return { ok: false, error: clean(failureOf(r.status, r.body).message, c) };
    } catch (err) {
      return { ok: false, error: clean(err.message, c) };
    }
  }

  return { status, configure, test, generate, findByDoc, ewayBill, findEwayByIrn, gstinDetails };
}
