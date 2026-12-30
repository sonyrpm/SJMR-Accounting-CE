// Community Edition: optional registration of a person (Fix 11).
//
// SJMR works fully without it. Nothing is sent until an administrator writes a name and an e-mail and presses Register. Then only these
// fields go to SJMR over HTTPS: name, e-mail, country, "news" yes or no, the program version, and a private key made on this PC for the
// registration. The key is not the random number of the install count, so the two cannot be joined. The server keeps only a fingerprint
// of the key: with it this PC, and nobody else, can change or delete the registration. Nothing from the books is read or sent.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** The SJMR server. Empty in a changed copy of the program = the registration is not offered. */
export const REGISTER_URL = "https://get.sjmrsoft.com/v1/free/";
export const REGISTER_FILE = "free-registration.json"; // in the data folder of the main PC
const TIMEOUT_MS = 10 * 1000;

const line = (value) => (typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ").replace(/\s+/g, " ").trim() : "");
export const versionOf = (version) => String(version || "").match(/^\d{1,5}(\.\d{1,5}){1,3}/)?.[0] || "0.0";

/** The four fields, cleaned; or the words that say what is wrong. The server checks the same again. */
export function readFields(body) {
  const name = line(body.name), email = line(body.email), country = line(body.country), news = body.news === true;
  if (name.length < 2 || name.length > 80) return "Write your name (2 to 80 letters).";
  if (email.length > 120 || !/^[^\s@<>"',;:()]+@[^\s@<>"',;:()]+\.[^\s@<>"',;:()]{2,}$/.test(email)) return "Write a correct e-mail address.";
  if (!/^([A-Z]{2})?$/.test(country)) return "Choose a country from the list.";
  return { name, email, country, news };
}

/** { asked, key, person }: asked = the question was answered on this PC; person = registered with these fields. */
export function readRegistration(dataRoot) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dataRoot, REGISTER_FILE), "utf8"));
    const fields = j.person ? readFields(j.person) : null;
    return {
      asked: j.asked === true,
      key: /^[a-f0-9]{64}$/.test(j.key) ? j.key : "",
      person: fields && typeof fields === "object" ? { ...fields, at: typeof j.person.at === "string" ? j.person.at : "" } : null,
    };
  } catch {
    return { asked: false, key: "", person: null };
  }
}

function save(dataRoot, state) {
  const file = path.join(dataRoot, REGISTER_FILE);
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

const NO_INTERNET = "No internet connection, so nothing was sent. Try again, or register later in Settings.";
const NO_ANSWER = "The SJMR server did not answer. Try again, or later in Settings.";

async function post(action, body, { url, fetchImpl }) {
  let res;
  try {
    res = await fetchImpl(url + action, { method: "POST", redirect: "error", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    return { ok: false, again: true, error: e?.name === "TimeoutError" ? NO_ANSWER : NO_INTERNET };
  }
  if (res.ok) return { ok: true };
  const said = await res.json().catch(() => null);
  return [400, 429].includes(res.status) && typeof said?.error === "string" ? { ok: false, again: res.status === 429, error: line(said.error).slice(0, 200) } : { ok: false, again: true, error: NO_ANSWER };
}

/** What a window may see: never the key. */
export function registrationStatus(dataRoot, url = REGISTER_URL) {
  const state = readRegistration(dataRoot);
  return { ok: true, offered: Boolean(url), ask: Boolean(url) && !state.asked && !state.person, person: state.person };
}

/** Register, or change the fields: the same key, so a message sent twice stays one registration. */
export async function register({ dataRoot, version, body, url = REGISTER_URL, fetchImpl = globalThis.fetch, now = Date.now() }) {
  if (!url) return { ok: false, error: "This copy of the program has no registration." };
  const fields = readFields(body);
  if (typeof fields === "string") return { ok: false, error: fields };
  const before = readRegistration(dataRoot);
  const key = before.key || crypto.randomBytes(32).toString("hex");
  if (!before.key) save(dataRoot, { ...before, key }); // kept before sending: a lost answer is repeated with the same key
  const sent = await post("register", { key, ...fields, version: versionOf(version) }, { url, fetchImpl });
  if (!sent.ok) return sent;
  save(dataRoot, { asked: true, key, person: { ...fields, at: before.person?.at || new Date(now).toISOString() } });
  return registrationStatus(dataRoot, url);
}

/** Delete at SJMR first; only then forget it here. */
export async function forget({ dataRoot, url = REGISTER_URL, fetchImpl = globalThis.fetch }) {
  const { key } = readRegistration(dataRoot);
  if (key && url) {
    const sent = await post("forget", { key }, { url, fetchImpl });
    if (!sent.ok) return { ...sent, error: sent.error === NO_INTERNET ? "No internet connection, so your registration was not deleted. Try again." : sent.error };
  }
  save(dataRoot, { asked: true });
  return registrationStatus(dataRoot, url);
}

/** Skip: the question never comes back. A try whose answer was lost may have arrived, so it is taken back quietly. */
export async function skip({ dataRoot, url = REGISTER_URL, fetchImpl = globalThis.fetch }) {
  const state = readRegistration(dataRoot);
  if (!state.person) {
    save(dataRoot, { ...state, asked: true });
    if (state.key && url) void post("forget", { key: state.key }, { url, fetchImpl }).then((sent) => {
      const now = readRegistration(dataRoot);
      if (sent.ok && !now.person && now.key === state.key) save(dataRoot, { asked: true });
    }).catch(() => undefined);
  }
  return registrationStatus(dataRoot, url);
}

/** POST /__desktop/free-register { action: "status" | "register" | "skip" | "forget" }, for an administrator. */
export async function handleFreeRegisterRoute(req, res, { method, authorize, dataRoot, version, url = REGISTER_URL, fetchImpl = globalThis.fetch }) {
  if (method !== "POST") return false;
  const reply = (status, body) => {
    res.statusCode = status;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify(body));
  };
  const gate = await authorize(req, "freeregister.manage");
  if (!gate.ok) return reply(gate.status || 401, { ok: false, error: gate.error || "Sign in first." });
  let body;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 4096) throw new Error("too large");
      chunks.push(chunk);
    }
    body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("not an object");
  } catch {
    return reply(400, { ok: false, error: "That request could not be read. Nothing was sent." });
  }
  const opt = { dataRoot, version, url, fetchImpl, body };
  try {
    if (body.action === "register") return reply(200, await register(opt));
    if (body.action === "forget") return reply(200, await forget(opt));
    if (body.action === "skip") return reply(200, await skip(opt));
    return reply(200, registrationStatus(dataRoot, url));
  } catch {
    return reply(200, { ok: false, error: "The registration could not be saved on this PC. Try again." });
  }
}
