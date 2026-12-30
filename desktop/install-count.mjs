// Community Edition: anonymous install count.
//
// What is sent, about once a week while the program runs, and only when the count is on:
//   { "id": a random number made on this PC for the count only, "version": the program version, "edition": "free" }
// Nothing else is sent: no name, company, user, PC name, Windows ID, books data or file. The statistics table does not store
// the IP address. Turn it off in setup (the tick on the last page), with setup /INSTALLCOUNT=0, or in
// Settings > PC & backup > This installation (saved in the data folder). When it is off nothing is sent and the random number is deleted.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * The address that receives the count: the Worker's /v1/ping address, for example
 * "https://sjmr-free-stats.example.workers.dev/v1/ping". Set it before a release. Empty means nothing is ever sent.
 */
export const COUNT_URL = "https://get.sjmrsoft.com/v1/ping";

export const CHOICE_FILE = "install-consent.txt"; // in the install folder; setup writes "on" or "off"
export const DATA_CHOICE_FILE = "install-consent.txt"; // the same name in the data folder; Settings writes it (Program Files is often read-only)
export const STATE_FILE = "install-count-state.json"; // in the data folder; the random number and the last send
export const EVERY_MS = 7 * 24 * 60 * 60 * 1000;
const FIRST_TRY_MS = 60 * 1000;
const CHECK_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10 * 1000;

export function countUrlOk(url) {
  try {
    const u = new URL(String(url || ""));
    return u.protocol === "https:" && !u.username && !u.password;
  } catch {
    return false;
  }
}

function readChoiceFile(file) {
  try {
    const text = fs.readFileSync(file, "utf8").trim().toLowerCase();
    const at = fs.statSync(file).mtimeMs;
    return { on: text === "on", at };
  } catch {
    return null;
  }
}

/**
 * Off until setup or Settings explicitly records consent. Setup writes the install folder and Settings writes the data folder,
 * because a normal user cannot write under Program Files. The newer of the two files wins, so a later setup tick or a later
 * Settings change is the one that counts.
 */
export function readChoice(root, dataRoot = "") {
  const setup = readChoiceFile(path.join(root, CHOICE_FILE));
  const settings = dataRoot ? readChoiceFile(path.join(dataRoot, DATA_CHOICE_FILE)) : null;
  if (setup && settings) return settings.at >= setup.at ? settings.on : setup.on;
  if (settings) return settings.on;
  if (setup) return setup.on;
  return false;
}

export function readState(dataRoot) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dataRoot, STATE_FILE), "utf8"));
    const id = typeof j.id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(j.id) ? j.id : "";
    return { id, lastSent: typeof j.lastSent === "string" ? j.lastSent : "", lastVersion: typeof j.lastVersion === "string" ? j.lastVersion : "" };
  } catch {
    return { id: "", lastSent: "", lastVersion: "" };
  }
}

function writeState(dataRoot, state) {
  const file = path.join(dataRoot, STATE_FILE);
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
  fs.renameSync(`${file}.tmp`, file);
}

/**
 * Turns the count on or off. Saved in the data folder (always writable); the install folder copy is updated too when Windows
 * allows it. Off deletes the random number, so turning it on again starts a new one.
 */
export function writeChoice(root, dataRoot, enabled) {
  const text = enabled ? "on\r\n" : "off\r\n";
  fs.mkdirSync(dataRoot, { recursive: true });
  const file = path.join(dataRoot, DATA_CHOICE_FILE);
  fs.writeFileSync(`${file}.tmp`, text);
  fs.renameSync(`${file}.tmp`, file);
  if (path.resolve(root) !== path.resolve(dataRoot)) {
    try {
      fs.writeFileSync(path.join(root, CHOICE_FILE), text);
    } catch {
      /* Program Files is read-only for this user: the data folder copy is enough */
    }
  }
  if (!enabled) {
    try {
      fs.rmSync(path.join(dataRoot, STATE_FILE), { force: true });
    } catch {
      /* nothing saved yet */
    }
  }
}

/** Due when nothing was sent yet, a week has passed, or the version changed. */
export function dueNow(state, version, now = Date.now()) {
  const last = Date.parse(state.lastSent || "");
  if (!Number.isFinite(last)) return true;
  if (String(version || "") !== state.lastVersion) return true;
  return now - last >= EVERY_MS;
}

/** The whole message. Only these three fields are ever sent. */
export function countBody(id, version) {
  return { id, version: String(version || "").slice(0, 32), edition: "free" };
}

export async function sendInstallCount({ root, dataRoot, version, url = COUNT_URL, fetchImpl = globalThis.fetch, now = Date.now() }) {
  if (!readChoice(root, dataRoot)) return { sent: false, reason: "off" };
  if (!countUrlOk(url)) return { sent: false, reason: "no-address" };
  const state = readState(dataRoot);
  if (!dueNow(state, version, now)) return { sent: false, reason: "not-due" };
  const id = state.id || crypto.randomUUID();
  try {
    // Preserve the ID across timeouts even if the server committed before the connection failed.
    if (!state.id) writeState(dataRoot, { ...state, id });
    const res = await fetchImpl(url, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(countBody(id, version)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res || !res.ok) return { sent: false, reason: "refused" };
  } catch {
    return { sent: false, reason: "offline" };
  }
  // The person may have turned the count off while the message was on its way: keep nothing then.
  if (!readChoice(root, dataRoot)) return { sent: false, reason: "off" };
  writeState(dataRoot, { id, lastSent: new Date(now).toISOString(), lastVersion: String(version || "") });
  return { sent: true, reason: "" };
}

/** First try a minute after start, then a check every day. Never blocks the books service. */
export function startInstallCount({ root, dataRoot, version, url = COUNT_URL }) {
  // Turned off in setup: forget the random number too.
  if (!readChoice(root, dataRoot)) {
    try {
      fs.rmSync(path.join(dataRoot, STATE_FILE), { force: true });
    } catch {
      /* nothing saved */
    }
  }
  if (!countUrlOk(url)) return () => {};
  const run = () => void sendInstallCount({ root, dataRoot, version, url }).catch(() => undefined);
  const first = setTimeout(run, FIRST_TRY_MS);
  const daily = setInterval(run, CHECK_MS);
  first.unref?.();
  daily.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(daily);
  };
}

export function installCountStatus({ root, dataRoot, url = COUNT_URL }) {
  const state = readState(dataRoot);
  return { ok: true, enabled: readChoice(root, dataRoot), configured: countUrlOk(url), lastSent: state.lastSent || "" };
}

async function readSmallBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw new Error("too large");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8") || "{}";
  const body = JSON.parse(text);
  return body && typeof body === "object" && !Array.isArray(body) ? body : {};
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}

/** POST /__desktop/install-count { action: "status" } for a signed-in user, { action: "settings", enabled } for an administrator. */
export async function handleInstallCountRoute(req, res, { method, authorize, root, dataRoot, url = COUNT_URL }) {
  if (method !== "POST") return false;
  let body;
  try {
    body = await readSmallBody(req);
  } catch {
    return sendJson(res, 400, { ok: false, error: "That request could not be read. Nothing was changed." });
  }
  const action = body.action === "settings" ? "settings" : "status";
  const gate = await authorize(req, action === "settings" ? "installcount.settings" : "installcount.status");
  if (!gate.ok) return sendJson(res, gate.status || 401, { ok: false, error: gate.error || "Sign in first." });
  if (action === "settings") {
    if (typeof body.enabled !== "boolean") return sendJson(res, 400, { ok: false, error: "Choose on or off. Nothing was changed." });
    try {
      writeChoice(root, dataRoot, body.enabled);
    } catch {
      return sendJson(res, 200, { ok: false, error: "The install count setting could not be saved. Nothing was changed." });
    }
  }
  return sendJson(res, 200, installCountStatus({ root, dataRoot, url }));
}
