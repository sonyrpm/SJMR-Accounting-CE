// The main PC runs the books actions itself (Fix 117). The window used to run every action in the browser and send SQL
// statement by statement; with this on, the window sends the action name and its input, the main PC runs the same code next
// to the database and sends back only the result.
//
//   - mode is kept in books/server-functions.json: "off", "on" (the reading actions) or "all" (reading and writing actions);
//     OFF when the file is missing: nothing changes until it is turned on
//   - which actions run here is the list in server-fns-manifest.mjs (everything else keeps running in the window)
//   - the code is the bundle built from src/lib/server (scripts/build-server-fns.mjs), loaded once
//   - each call gets its own short books connection (a session id of its own), so saves of two users never share a transaction
//
// This file has no import from books-server.mjs: the books server hands in what it owns (runSql, licence, logging).
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { SERVER_SIDE_BY_MODE, SERVER_SIDE_NAMES, WRITE_NAMES } from "./server-fns-manifest.mjs";
import { SAVE_REQUEST_ID, NO_REQUEST_ROW, saveRequestError, docIdOf } from "./save-requests.mjs";

export const SWITCH_FILE = "server-functions.json";
export const BUNDLE_DIR = "server-fns";
export const BUNDLE_FILE = "server-fns.mjs";

export function switchPath(root) {
  return path.join(root, "books", SWITCH_FILE);
}

export const MODES = ["off", "on", "all"];

/**
 * "all" (the main PC runs every listed action) when there is no switch file: that is the default since Fix 119. A file that says "off" or
 * "on" is obeyed; a damaged file counts as off (the old way, nothing closed).
 */
export function readMode(root) {
  let text;
  try {
    text = fs.readFileSync(switchPath(root), "utf8");
  } catch (err) {
    return err && err.code === "ENOENT" ? "all" : "off";
  }
  try {
    const parsed = JSON.parse(text);
    return parsed && (parsed.mode === "on" || parsed.mode === "all") ? parsed.mode : "off";
  } catch {
    return "off";
  }
}

export function writeMode(root, mode) {
  const file = switchPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ mode: MODES.includes(mode) ? mode : "off" }) + "\n");
  return readMode(root);
}

/** The first folder that holds the built bundle (the program folder first). */
export function findBundle(dirs) {
  for (const dir of dirs) {
    if (!dir) continue;
    const file = path.join(dir, BUNDLE_DIR, BUNDLE_FILE);
    if (fs.existsSync(file)) return file;
  }
  return "";
}

/** Rows as the window always saw them: plain JSON (dates as text), and the same refusal for a value JSON cannot hold. */
export function plainRows(rows) {
  return JSON.parse(JSON.stringify(rows ?? []));
}

/** `sql` object for one call: tagged template and `.query`, flagged as the main PC's own books. */
export function makeRequestSql({ session, scope, query }) {
  const sql = (strings, ...values) => {
    let text = strings[0];
    for (let i = 0; i < values.length; i += 1) text += `$${i + 1}${strings[i + 1]}`;
    return query(text, values);
  };
  sql.query = (text, params = []) => query(text, params);
  sql.lanBooks = true;
  sql.__scope = scope;
  sql.__session = session;
  return sql;
}

/** Actions after which the books of the open company are not what the main PC had learned about them. */
const RESETS_SCOPE = new Set(["books-admin.booksRestore", "books-sync.syncPull"]);

export function createFnHost(deps) {
  const als = new AsyncLocalStorage();
  let scope = {};
  let loaded = null;
  let loadedFile = "";
  let counter = 0;

  globalThis.__sjmrRequestSql = () => als.getStore()?.sql;
  globalThis.__sjmrFnHost = () => als.getStore()?.host;
  globalThis.__sjmrRequestUser = () => als.getStore()?.userId;
  // true when the request came from this PC's own window (loopback + host token); undefined outside a main-PC call
  globalThis.__sjmrRequestFromMainWindow = () => { const store = als.getStore(); return store ? store.trusted === true : undefined; };

  function bundleFile() {
    if (deps.bundleFile) return deps.bundleFile();
    // SJMR_SERVER_FNS_DIR: a folder that holds server-fns/ (tests and the sandbox). When it is set it is the ONLY place looked
    // at: falling back to the program folders could load an older bundle left in a source checkout (a gitignored server-fns/
    // from an earlier pack), and its registered actions then shadow the current ones for the rest of the process.
    const forced = process.env.SJMR_SERVER_FNS_DIR || "";
    if (forced) return findBundle([forced]);
    return findBundle(deps.programDirs ? deps.programDirs() : []);
  }

  /** The bundle, loaded once: its module and a name -> method table. */
  async function load() {
    const file = bundleFile();
    if (!file) throw Object.assign(new Error("This program build does not include the main PC books actions."), { code: "no-bundle" });
    if (!loaded || loadedFile !== file) {
      loadedFile = file;
      loaded = import(pathToFileURL(file).href)
        .then((mod) => ({ mod, byName: new Map(mod.listServerFns().map((f) => [f.name, f.method])) }))
        .catch((err) => {
          loaded = null;
          throw Object.assign(new Error("The main PC books actions could not be loaded."), { code: "bundle-failed", cause: err });
        });
    }
    return loaded;
  }

  function mode() {
    return readMode(deps.root());
  }

  /** What the windows ask first: is the main PC running actions, and which ones. */
  async function status() {
    const current = mode();
    if (current === "off") return { mode: "off", names: [] };
    try {
      const { byName } = await load();
      return { mode: current, names: SERVER_SIDE_BY_MODE[current].filter((n) => byName.has(n)) };
    } catch (err) {
      console.error("[server-fns] not available:", err instanceof Error ? err.message : err);
      return { mode: "off", names: [] };
    }
  }

  /**
   * True when staff windows may not send raw SQL: the main PC runs every action (mode "all") and its bundle really loads. When the switch
   * is off, or the bundle is missing or broken, nothing is closed and the windows work the old way.
   */
  let closedCache = { at: 0, value: false };
  async function closesRawSql() {
    const now = Date.now();
    if (now - closedCache.at < 2000) return closedCache.value;
    // Only close raw SQL when the bundle runs every listed action; a partial bundle would leave windows with nowhere to run the rest.
    const current = await status();
    const value = mode() === "all" && current.mode === "all" && SERVER_SIDE_BY_MODE.all.every((n) => current.names.includes(n));
    closedCache = { at: Date.now(), value };
    return value;
  }

  /** Forget what was learned about the open company (company switch, restore, clear). */
  function resetScope() {
    scope = {};
  }

  /**
   * Fix 915: which open books a request was made for. The route takes it at the company check; the action then runs only while those same
   * books are open. An action that waited (an e-invoice provider, a download) while another company was opened stops here: its next step
   * would otherwise go into the other company.
   */
  const scopeNow = () => scope;
  const companyLeft = () => Object.assign(new Error("The company was changed, or its books were replaced, while this was still running. It was stopped so that nothing goes into the other company. Open the company again and look at the document before you repeat it."), { code: "company-changed", status: 409 });

  /** One books connection for a call: the licence read-only check on every statement, secret columns left out for staff, staff writes logged. */
  function connection(session, callerInfo, track) {
    return async (text, params) => {
      // Plan v3 section 7: the save_requests row is written inside the same transaction as the save, right before its COMMIT.
      if (track?.saveRequest && track.inTx && !track.saveRequest.recorded && /^\s*(commit|end)\b/i.test(text)) {
        await recordSaveRequest(session, track.saveRequest, "pending", null, true);
      }
      const review = deps.reviewLicenseSql({ canPost: deps.currentLicense().canPost, text });
      if (!review.ok) throw new Error(review.error);
      const rows = deps.stripRows(await deps.runSql(session, text, params), callerInfo);
      if (!callerInfo.localTrusted && deps.sqlWriteKind(text)) deps.logWrite(callerInfo, text);
      if (track) {
        if (/^\s*(begin|start\s+transaction)\b/i.test(text)) track.inTx = true;
        else if (/^\s*(commit|end|rollback)\b(?!\s+to\b)/i.test(text)) track.inTx = false;
      }
      return plainRows(rows);
    };
  }

  /**
   * The open company's books are made ready (tables, columns, chart of accounts, repairs) once, before its first action. The window
   * used to do this when it opened the books. A failure is logged and tried again later; the action goes on.
   */
  let readyFor = null;
  let readyPromise = null;
  let readyFailedAt = 0;
  function ensureReady(mod) {
    if (readyFor === scope && readyPromise) return readyPromise;
    if (readyFor === scope && Date.now() - readyFailedAt < 30_000) return Promise.resolve();
    const mine = scope;
    readyFor = mine;
    const job = (async () => {
      counter += 1;
      const session = `fn-ready-${process.pid}-${counter}`;
      const ask = connection(session, { localTrusted: true, role: "SUPERADMIN" });
      const sql = makeRequestSql({ session, scope: mine, query: (text, params) => { if (mine !== scope) throw companyLeft(); return ask(text, params); } });
      if (typeof mod.setLicensedModules === "function") mod.setLicensedModules(deps.currentLicense().modules ?? null);
      if (typeof mod.setLicenceModuleOff === "function") mod.setLicenceModuleOff(deps.currentLicense().moduleOff ?? []);
      if (typeof mod.setLicenceModuleOn === "function") mod.setLicenceModuleOn(deps.currentLicense().moduleOn ?? []);
      const readyStarted = Date.now();
      await als.run({ sql, host: {}, userId: "" }, () => mod.runRegisteredFn("books-admin.booksReady", undefined, ""));
      console.log(`[startup] books prepared ${Date.now() - readyStarted}ms`);
      // Plan v3 section 7: request rows older than 30 days are pruned when the books are prepared.
      // Fix 385: rows of the polls that no longer keep one (written before this fix) are dropped as well.
      await deps.runSql(session, "delete from save_requests where created_at < now() - interval '30 days' or kind in ('dashboard-tasks.pollDashboardAlerts', 'whatsapp.whatsappDeliveryPlan')", []).catch((err) => {
        console.error("[save-requests] prune failed:", err instanceof Error ? err.message : err);
      });
    })().catch((err) => {
      console.error("[server-fns] the books could not be made ready:", err instanceof Error ? err.message : err);
      readyFailedAt = Date.now();
      readyPromise = null;
    });
    readyPromise = job;
    return job;
  }

  /** Insert the request row. A duplicate key means the same request was saved meanwhile: the save is refused (its transaction rolls back). */
  async function recordSaveRequest(session, request, state, result, atomic) {
    try {
      await deps.runSql(session, "insert into save_requests (request_id, session_id, user_id, kind, doc_id, state, atomic, result) values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)", [
        request.id, session, request.userId, request.kind, docIdOf(result), state, atomic, result === null ? null : JSON.stringify(result),
      ]);
      request.recorded = true;
    } catch (err) {
      if (err && err.code === "23505") throw saveRequestError("save-already-done");
      throw err;
    }
  }

  /** What an earlier attempt with this request id left: replay its result, or say why it cannot be replayed. */
  async function priorSaveRequest(session, request) {
    const rows = await deps.runSql(session, "select user_id, kind, state, result::text as result from save_requests where request_id = $1", [request.id]);
    const row = rows && rows[0];
    if (!row) return null;
    if (row.user_id !== request.userId || row.kind !== request.kind) throw saveRequestError("request-id-reused");
    if (row.state === "done" && row.result != null) return { replay: JSON.parse(row.result) };
    throw saveRequestError(row.state === "partial" ? "save-partial" : "save-already-done");
  }

  async function run({ name, method, data, userId, caller, req, requestId, internal = false, inboundCompanyCurrent, forScope }) {
    let books = forScope || scope;
    const sameBooks = () => books === scope;
    const stay = () => { if (!sameBooks()) throw companyLeft(); };
    const current = mode();
    const wafeqInboundJob = internal && name === "einvoice-inbox.fetchWafeqNotification" && typeof inboundCompanyCurrent === "function";
    // Internal actions have fixed callers and are never available through the window route.
    if (internal && !wafeqInboundJob && name !== "books-sync.syncExportForPeer") throw Object.assign(new Error("Unknown books action"), { code: "unknown-fn", status: 404 });
    if (current === "off" && !internal) throw Object.assign(new Error("The main PC is not running this action."), { code: "off", status: 503 });
    if (!internal && !SERVER_SIDE_BY_MODE[current].includes(name)) {
      // listed but not switched on yet (a writing action while only the reading actions run here): the window runs it, as before
      if (SERVER_SIDE_NAMES.includes(name)) throw Object.assign(new Error("The main PC is not running this action."), { code: "off", status: 503 });
      throw Object.assign(new Error("Unknown books action"), { code: "unknown-fn", status: 404 });
    }
    const { mod, byName } = await load();
    const known = byName.get(name);
    if (!known || (method && String(method).toUpperCase() !== known)) {
      throw Object.assign(new Error("Unknown books action"), { code: "unknown-fn", status: 404 });
    }
    const inboundScope = wafeqInboundJob ? scope : null;
    const checkInboundCompany = () => {
      if (wafeqInboundJob && (inboundScope !== scope || !inboundCompanyCurrent())) {
        throw new Error("The receiving company changed. The notification stays queued.");
      }
    };
    checkInboundCompany();
    stay();
    await ensureReady(mod);
    checkInboundCompany();
    stay();
    counter += 1;
    const session = `fn-${process.pid}-${counter}-${randomBytes(4).toString("hex")}`;
    const callerInfo = caller || {};
    const track = { inTx: false };
    const closingScope = name.startsWith("year-end.") ? scope : null;
    const requestQuery = connection(session, callerInfo, track);
    const sql = makeRequestSql({ session, scope, query: (text, params) => {
      if (closingScope && closingScope !== scope) throw new Error("The company changed. Refresh Year-End Closing before continuing.");
      checkInboundCompany();
      stay();
      return requestQuery(text, params);
    } });
    const host = {
      wafeqInboundJob,
      chequeEngine: (action, data) => {
        if (!deps.chequeEngine) throw new Error("Cheque printing is unavailable. Update the main PC.");
        return deps.chequeEngine(action, data, { mainWindow: callerInfo.localTrusted === true });
      },
      billScanning: (action, data) => {
        if (!deps.billScanning) throw new Error("Bill scanning is unavailable. Update the main PC.");
        return deps.billScanning(action, data, { mainWindow: callerInfo.localTrusted === true });
      },
      // Fix 386: pull a company from another PC: keys, address and network calls stay in the main PC's server
      booksSync: (action, data) => {
        if (!deps.booksSync) throw new Error("Pull is unavailable. Update the main PC.");
        return deps.booksSync(action, data, { mainWindow: callerInfo.localTrusted === true });
      },
      // Fix 271: the e-invoicing provider connection of the main PC (key stays here)
      einvoiceProvider: (action, data) => {
        checkInboundCompany();
        if (!deps.einvoiceProvider) throw new Error("The e-invoicing connection is unavailable. Update the main PC.");
        return deps.einvoiceProvider(action, data, { mainWindow: callerInfo.localTrusted === true });
      },
      // Fix 362: the India GST e-invoice portal connection of the main PC (credentials stay here)
      gstEinvoice: (action, data) => {
        if (!deps.gstEinvoice) throw new Error("The e-invoice portal connection is unavailable. Update the main PC.");
        return deps.gstEinvoice(action, data, { mainWindow: callerInfo.localTrusted === true });
      },
      yearEndBackup: async (file) => {
        if (closingScope && closingScope !== scope) throw new Error("The company changed. No year was closed.");
        if (!deps.yearEndBackup) throw new Error("Verified year-end backup is unavailable.");
        return deps.yearEndBackup(file);
      },
      profile: () => ({ name: callerInfo.name || "", email: "" }),
      hiSecStatus: () => deps.hiSecStatus(callerInfo),
      hiSecVerify: (pin) => deps.hiSecVerify(callerInfo, pin, session),
      hiSecLicenceSet: (current, pin) => deps.hiSecLicenceSet(callerInfo, current, pin),
      pettyReceipt: async (action, value, expectedName) => deps.pettyReceipt(action, value, expectedName),
      roPictures: async (action, body) => { if (!deps.roPictures) throw new Error("RO picture storage is unavailable"); return deps.roPictures(action, body); },
      // the WhatsApp link of the main PC, called with the request of the window that asked (same checks for the same caller)
      whatsApp: async (action, body) => {
        const hook = globalThis.__sjmrWhatsApp;
        if (typeof hook !== "function" || !req) return null;
        return hook(req, action, body);
      },
    };
    // Fix 915: the keys and settings behind these belong to the open company too (an e-invoice of one company never leaves with the key of another)
    for (const [key, fn] of Object.entries(host)) if (typeof fn === "function") host[key] = (...args) => { stay(); return fn(...args); };
    if (typeof mod.setLicensedModules === "function") mod.setLicensedModules(deps.currentLicense().modules ?? null);
    if (typeof mod.setLicenceModuleOff === "function") mod.setLicenceModuleOff(deps.currentLicense().moduleOff ?? []);
    if (typeof mod.setLicenceModuleOn === "function") mod.setLicenceModuleOn(deps.currentLicense().moduleOn ?? []);
    // Plan v3 section 7 (Phase 2b): a writing action may carry the request id made when the user pressed Save. A retry with the same id
    // (lost answer, double click, Android reconnect) gets the stored result instead of a second document.
    let request = null;
    if (requestId !== undefined && requestId !== null && requestId !== "") {
      if (typeof requestId !== "string" || !SAVE_REQUEST_ID.test(requestId)) throw saveRequestError("request-id-invalid");
      if (WRITE_NAMES.includes(name) && !RESETS_SCOPE.has(name) && !NO_REQUEST_ROW.has(name)) {
        request = { id: requestId, userId: String(userId || ""), kind: name, recorded: false };
        const prior = await priorSaveRequest(session, request);
        stay();
        if (prior) return prior.replay;
        track.saveRequest = request;
      }
    }
    try {
      const value = await als.run({ sql, host, userId, trusted: callerInfo.localTrusted === true }, () => mod.runRegisteredFn(name, data, userId));
      // The books of the company were replaced or emptied: what was learned about them is dropped, and they are made ready again.
      if (RESETS_SCOPE.has(name) && sameBooks()) { resetScope(); books = scope; }
      if (deps.afterWrite && WRITE_NAMES.includes(name)) deps.afterWrite(name, req);
      if (request && sameBooks()) {
        if (request.recorded) {
          await deps.runSql(session, "update save_requests set state = 'done', doc_id = $2, result = $3::jsonb where request_id = $1", [request.id, docIdOf(value), JSON.stringify(value ?? null)]).catch((err) => {
            console.error("[save-requests] result not stored:", err instanceof Error ? err.message : err);
          });
        } else if (!track.inTx) {
          // The action saved without a transaction of its own (autocommit statements): the row follows the save, so it is not atomic.
          await recordSaveRequest(session, request, "done", value ?? null, false).catch((err) => {
            console.error("[save-requests] request not recorded:", err instanceof Error ? err.message : err);
          });
        }
      }
      return value;
    } catch (err) {
      // A transaction of this request committed, then the action failed: a retry must not run the rest again blindly.
      if (request?.recorded && !track.inTx && sameBooks()) {
        await deps.runSql(session, "update save_requests set state = 'partial', result = $2::jsonb where request_id = $1 and state = 'pending'", [request.id, JSON.stringify({ error: err instanceof Error ? err.message : String(err) })]).catch(() => undefined);
      }
      throw err;
    } finally {
      // A save that ended with its transaction still open must not hold the books for the 30 second limit.
      if (track.inTx && sameBooks()) await deps.runSql(session, "rollback", []).catch(() => undefined);
    }
  }

  /** For the Developer page: switch state and whether this build can run actions at all. */
  async function info() {
    const found = Boolean(bundleFile());
    let available = 0;
    let active = 0;
    const current = mode();
    if (found) {
      try {
        const { byName } = await load();
        available = SERVER_SIDE_NAMES.filter((n) => byName.has(n)).length;
        active = SERVER_SIDE_BY_MODE[current].filter((n) => byName.has(n)).length;
      } catch {
        available = 0;
        active = 0;
      }
    }
    return { mode: current, bundle: found, available, active, listed: SERVER_SIDE_NAMES.length, reads: SERVER_SIDE_BY_MODE.on.length };
  }

  function setMode(next) {
    closedCache = { at: 0, value: false };
    return writeMode(deps.root(), next);
  }

  async function restoreEmptyCompany(file, expect) {
    const { mod } = await load();
    if (typeof mod.restoreBooksTables !== "function") throw new Error("Update the main PC before restoring this backup.");
    const session = `restore-new-${process.pid}-${++counter}`;
    const sql = { query: connection(session, { localTrusted: true, role: "SUPERADMIN" }) };
    try { await mod.restoreBooksTables(sql, file, { expect }); }
    finally { await deps.runSql(session, "rollback", []).catch(() => undefined); }
  }

  return { status, run, restoreEmptyCompany, resetScope, scopeNow, mode, info, setMode, closesRawSql };
}

