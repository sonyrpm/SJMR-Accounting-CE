import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";

export const GUARDED_DESKTOP_PATHS = [
  "/__desktop/save-pdf",
  "/__desktop/ro-files",
  "/__desktop/pdf-warm",
  "/__desktop/save-invoice",
  "/__desktop/printers",
  "/__desktop/print-cheque",
  "/__desktop/remote-print",
  "/__desktop/print-office",
  "/__desktop/whatsapp",
  "/__desktop/coh-append",
  "/__desktop/pick-folder",
  "/__desktop/pick-file",
];

export const REMOTE_KINDS = [
  "invoice",
  "proforma",
  "quotation",
  "delivery-note",
  "credit-note",
  "debit-note",
  "receipt",
  "payment",
  "purchase-order",
  "purchase",
  "journal",
  "statement",
];

export const REMOTE_ROLES = ["ADMIN", "ACCOUNTANT", "SALES", "VIEWER"];
const ALWAYS_ROLES = ["ADMIN"];
const PAPERS = ["A4", "A5", "Letter"];
const SCALES = ["actual", "fit"];
const COLORS = ["colour", "bw"];
const DUPLEXES = ["off", "long", "short"];
const MAX_HTML = 5 * 1024 * 1024;
const HISTORY_KEEP = 500;
const HISTORY_SHOW = 100;

export function printActorName(user, fallback = "") {
  if (String(user?.role || "").toUpperCase() === "SUPERADMIN") return "Main PC";
  const name = String(user?.username || "");
  return name || fallback;
}

export function requireNetUser(_req, { loopback = false, live = null, superAdmin = false } = {}) {
  if (loopback && superAdmin) {
    return { ok: true, username: "superadmin", role: "SUPERADMIN" };
  }
  if (loopback) {
    return { ok: true, username: String(live?.username || ""), role: String(live?.role || "") };
  }
  if (!live || (!live.username && !live.role)) {
    return { ok: false, status: 401, error: "Sign in first." };
  }
  return { ok: true, username: String(live.username || ""), role: String(live.role || "") };
}

const WHATSAPP_SEND_ROLES = ["ADMIN", "ACCOUNTANT", "SALES", "SUPERADMIN"];
const WHATSAPP_SETUP_ROLES = ["ADMIN", "SUPERADMIN"];

/**
 * Fix 56 — who may use the main PC's WhatsApp link.
 * Main PC window: everything (unchanged). Office PCs / VPN: status for any signed-in user,
 * send for Admin / Accountant / Sales, connect / disconnect / logout for Admin only.
 */
export function whatsAppActionAllowed({ loopback = false, role = "", action = "status" } = {}) {
  if (loopback) return true;
  const who = String(role || "").toUpperCase();
  const act = String(action || "status");
  if (act === "status" || act === "inbox" || act === "inbox-download" || act === "inbox-fetch" || act === "inbox-delete" || act === "inbox-clear" || act === "inbox-open" || act === "inbox-on") return Boolean(who);
  if (act === "send") return WHATSAPP_SEND_ROLES.includes(who);
  return WHATSAPP_SETUP_ROLES.includes(who);
}

/** Message center: Administrator and SuperAdmin always. Another user only when the Users tick is on. */
export function messageCenterAllowed({ role = "", permissions = "" } = {}) {
  const who = String(role || "").toUpperCase();
  if (who === "ADMIN" || who === "SUPERADMIN") return true;
  let map;
  try {
    map = typeof permissions === "object" && permissions ? permissions : JSON.parse(String(permissions || "{}"));
  } catch {
    map = {};
  }
  return Boolean(map.whatsappInbox && map.whatsappInbox.view);
}
export function whatsAppUserSwitchAllowed({ loopback = false, role = "", enabled = true, action = "status" } = {}) {
  if (loopback || enabled !== false) return true;
  const who = String(role || "").toUpperCase();
  if (who === "ADMIN" || who === "SUPERADMIN") return true;
  return String(action || "status") !== "send";
}

/** From another PC, only a PDF that SJMR saved (inside a PDF_SJMR folder) can be attached. */
export function whatsAppPdfAllowed(pdfPath, { loopback = false } = {}) {
  const raw = String(pdfPath || "").trim();
  if (!raw || loopback) return true;
  if (!path.isAbsolute(raw)) return false;
  const resolved = path.resolve(raw);
  if (!resolved.toLowerCase().endsWith(".pdf")) return false;
  const parts = resolved.split(/[\\/]+/).map((p) => p.toLowerCase());
  return parts.slice(0, -1).includes("pdf_sjmr");
}

/** COH Excel: only the .xlsx file saved in Settings can be written (never a path sent by the caller). */
export function cohAppendPathAllowed(requested, saved) {
  const a = String(requested || "").trim();
  const b = String(saved || "").trim();
  if (!a || !b || !path.isAbsolute(a) || !/\.xlsx$/i.test(a)) return false;
  const norm = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  return norm(a) === norm(b);
}

export function guardDesktopRequest(pathname, access) {
  if (!GUARDED_DESKTOP_PATHS.includes(pathname)) return { ok: true, skip: true };
  return requireNetUser(null, access);
}

export function defaultRemotePrint() {
  return {
    enabled: false,
    buttonText: "Print at office",
    printers: [],
    defaultPrinter: "",
    defaultCopies: 1,
    maxCopies: 5,
    allowedKinds: ["invoice", "delivery-note", "receipt", "statement"],
    allowedRoles: ["ADMIN"],
    perMinute: 10,
    maxPages: 50,
    hoursMode: "any",
    hoursFrom: "08:00",
    hoursTo: "20:00",
    footer: false,
    confirm: true,
  };
}

function printZoom(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 90 || n > 115) return 104;
  return n;
}

function printOffset(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < -10 || n > 10) return 0;
  return Math.round(n * 10) / 10;
}

function clockText(value, fallback) {
  const text = String(value || "").trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text) ? text : fallback;
}

function whole(value, min, max, _fallback) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return { ok: false };
  return { ok: true, value: n };
}

function roleAllowed(role, allowed) {
  const name = String(role || "").toUpperCase();
  if (ALWAYS_ROLES.includes(name)) return true;
  return (allowed || []).map((item) => String(item).toUpperCase()).includes(name);
}

export function normalizeRemotePrint(raw) {
  const base = defaultRemotePrint();
  const src = raw && typeof raw === "object" ? raw : {};
  const printers = Array.isArray(src.printers) ? src.printers.slice(0, 10).map((row) => ({
    name: String(row?.name || "").trim(),
    displayName: String(row?.displayName || row?.name || "").trim(),
    paper: PAPERS.includes(row?.paper) ? row.paper : "A4",
    color: COLORS.includes(row?.color) ? row.color : "colour",
    duplex: DUPLEXES.includes(row?.duplex) ? row.duplex : "off",
    tray: String(row?.tray || "Auto").trim() || "Auto",
    scale: SCALES.includes(row?.scale) ? row.scale : "actual",
    zoom: printZoom(row?.zoom),
    offsetX: printOffset(row?.offsetX),
    offsetY: printOffset(row?.offsetY),
  })).filter((row) => row.name) : [];
  const kinds = Array.isArray(src.allowedKinds) ? src.allowedKinds.map(String).filter((kind) => REMOTE_KINDS.includes(kind)) : base.allowedKinds;
  const roles = new Set(ALWAYS_ROLES);
  for (const role of Array.isArray(src.allowedRoles) ? src.allowedRoles : base.allowedRoles) {
    const name = String(role || "").toUpperCase();
    if (REMOTE_ROLES.includes(name)) roles.add(name);
  }
  const copies = whole(src.defaultCopies ?? base.defaultCopies, 1, 20, 1);
  const maxCopies = whole(src.maxCopies ?? base.maxCopies, 1, 20, 5);
  const perMinute = whole(src.perMinute ?? base.perMinute, 1, 60, 10);
  const maxPages = whole(src.maxPages ?? base.maxPages, 1, 200, 50);
  return {
    enabled: src.enabled === true,
    buttonText: String(src.buttonText || base.buttonText).trim().slice(0, 30) || base.buttonText,
    printers,
    defaultPrinter: String(src.defaultPrinter || "").trim(),
    defaultCopies: copies.ok ? copies.value : base.defaultCopies,
    maxCopies: maxCopies.ok ? maxCopies.value : base.maxCopies,
    allowedKinds: kinds.length ? kinds : base.allowedKinds,
    allowedRoles: [...roles],
    perMinute: perMinute.ok ? perMinute.value : base.perMinute,
    maxPages: maxPages.ok ? maxPages.value : base.maxPages,
    hoursMode: src.hoursMode === "range" ? "range" : "any",
    hoursFrom: clockText(src.hoursFrom, "08:00"),
    hoursTo: clockText(src.hoursTo, "20:00"),
    footer: src.footer === true,
    confirm: src.confirm !== false,
  };
}

function settingsPath(root) {
  return path.join(root, "remote-print.json");
}

function logPath(root) {
  return path.join(root, "remote-print-log.json");
}

export function createRemotePrint(root) {
  const rates = new Map();

  function read() {
    try {
      return normalizeRemotePrint(JSON.parse(fs.readFileSync(settingsPath(root), "utf8")));
    } catch {
      return defaultRemotePrint();
    }
  }

  function write(settings) {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(settingsPath(root), JSON.stringify(settings, null, 2));
    return settings;
  }

  function clientView(user) {
    const settings = read();
    if (String(user?.role || "").toUpperCase() === "SUPERADMIN") {
      return {
        enabled: settings.printers.length > 0,
        buttonText: settings.buttonText || "Print at office",
        printers: settings.printers.map((row) => ({ name: row.name, displayName: row.displayName || row.name })),
        defaultPrinter: settings.defaultPrinter,
        defaultCopies: settings.defaultCopies,
        maxCopies: 20,
        allowedKinds: REMOTE_KINDS.slice(),
        confirm: settings.confirm !== false,
      };
    }
    const allowed = settings.enabled && roleAllowed(user?.role, settings.allowedRoles);
    return {
      enabled: allowed,
      buttonText: settings.buttonText || "Print at office",
      printers: settings.printers.map((row) => ({ name: row.name, displayName: row.displayName || row.name })),
      defaultPrinter: settings.defaultPrinter,
      defaultCopies: settings.defaultCopies,
      maxCopies: settings.maxCopies,
      allowedKinds: settings.allowedKinds,
      confirm: settings.confirm !== false,
    };
  }

  function canEdit(actor) {
    if (actor?.loopback) return true;
    const role = String(actor?.role || "").toUpperCase();
    return role === "ADMIN" || role === "SUPERADMIN";
  }

  function save(body, installed, actor) {
    if (!canEdit(actor)) return { ok: false, status: 403, error: "Not allowed." };
    const named = Array.isArray(body?.printers) ? body.printers.filter((row) => String(row?.name || "").trim()) : [];
    if (named.length > 10) return { ok: false, status: 400, error: "At most 10 printers." };
    const next = normalizeRemotePrint(body);
    const known = new Map((installed || []).map((row) => [String(row.name || ""), row]));
    if (next.printers.length > 10) return { ok: false, status: 400, error: "At most 10 printers." };
    for (const row of next.printers) {
      const found = known.get(row.name);
      if (!found) return { ok: false, status: 400, error: `Printer not found on the main PC: ${row.name}` };
      if (!row.displayName) row.displayName = row.name;
      if (row.displayName.length > 40) return { ok: false, status: 400, error: "Display name is too long." };
      if (!found.duplex) row.duplex = "off";
      const trays = new Set(["Auto", ...(found.trays || []).map(String)]);
      if (!trays.has(row.tray)) row.tray = "Auto";
    }
    if (next.defaultPrinter && !next.printers.some((row) => row.name === next.defaultPrinter)) {
      return { ok: false, status: 400, error: "The default printer must be one of the ticked printers." };
    }
    if (!next.defaultPrinter && next.printers.length) next.defaultPrinter = next.printers[0].name;
    if (next.defaultCopies > next.maxCopies) return { ok: false, status: 400, error: "Default copies cannot be above the maximum." };
    const copies = whole(body?.defaultCopies ?? next.defaultCopies, 1, 20);
    const maxCopies = whole(body?.maxCopies ?? next.maxCopies, 1, 20);
    const perMinute = whole(body?.perMinute ?? next.perMinute, 1, 60);
    const maxPages = whole(body?.maxPages ?? next.maxPages, 1, 200);
    if (body && Object.prototype.hasOwnProperty.call(body, "defaultCopies") && !copies.ok) return { ok: false, status: 400, error: "Default copies must be from 1 to 20." };
    if (body && Object.prototype.hasOwnProperty.call(body, "maxCopies") && !maxCopies.ok) return { ok: false, status: 400, error: "Max copies must be from 1 to 20." };
    if (body && Object.prototype.hasOwnProperty.call(body, "perMinute") && !perMinute.ok) return { ok: false, status: 400, error: "Prints per minute must be from 1 to 60." };
    if (body && Object.prototype.hasOwnProperty.call(body, "maxPages") && !maxPages.ok) return { ok: false, status: 400, error: "Max pages must be from 1 to 200." };
    const text = String(body?.buttonText ?? next.buttonText);
    if (text.trim().length > 30) return { ok: false, status: 400, error: "Button text can be at most 30 characters." };
    write(next);
    return { ok: true, status: 200, settings: next };
  }

  function localClock(now, timeZone) {
    let zone = String(timeZone || "").trim() || "UTC";
    try {
      Intl.DateTimeFormat("en-GB", { timeZone: zone }).format(now);
    } catch {
      zone = "UTC";
    }
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).formatToParts(now);
    const pick = (type) => parts.find((part) => part.type === type)?.value || "00";
    const hour = pick("hour") === "24" ? "00" : pick("hour");
    return `${hour}:${pick("minute")}`;
  }

  function insideHours(settings, now, timeZone) {
    if (settings.hoursMode !== "range") return true;
    const clock = localClock(now, timeZone);
    const from = settings.hoursFrom;
    const to = settings.hoursTo;
    if (from <= to) return clock >= from && clock <= to;
    return clock >= from || clock <= to;
  }

  function takeSlot(username, now, limit) {
    const key = String(username || "user").toLowerCase();
    const list = (rates.get(key) || []).filter((at) => now - at < 60000);
    if (list.length >= limit) {
      rates.set(key, list);
      return false;
    }
    list.push(now);
    rates.set(key, list);
    return true;
  }

  function decide(user, body, { now = Date.now(), timeZone = "UTC", pages = null } = {}) {
    const settings = read();
    const superAdmin = String(user?.role || "").toUpperCase() === "SUPERADMIN";
    if (!superAdmin && !settings.enabled) return { ok: false, status: 403, error: "Remote print is off." };
    if (!superAdmin && !roleAllowed(user?.role, settings.allowedRoles)) return { ok: false, status: 403, error: "Remote print is not allowed for your role." };
    if (!superAdmin && !insideHours(settings, now, timeZone)) {
      return { ok: false, status: 403, error: `Remote print is allowed ${settings.hoursFrom}–${settings.hoursTo}.` };
    }
    const test = body?.test === true;
    const kind = String(body?.kind || "");
    if (!superAdmin && !test && !settings.allowedKinds.includes(kind)) return { ok: false, status: 403, error: "Remote print is not allowed for this document." };
    const asked = String(body?.printer || "").trim() || settings.defaultPrinter;
    const printer = settings.printers.find((row) => row.name === asked);
    if (!printer) return { ok: false, status: 400, error: asked ? `Printer not found on the main PC: ${asked}` : "Choose a printer." };
    let copies = body?.copies == null || body.copies === "" ? settings.defaultCopies : Number(body.copies);
    if (!Number.isInteger(copies) || copies < 1) return { ok: false, status: 400, error: "Copies must be at least 1." };
    if (!superAdmin && copies > settings.maxCopies) {
      return { ok: false, status: 400, error: `Copies must be from 1 to ${settings.maxCopies}.` };
    }
    const html = String(body?.html || "");
    if (!test && Buffer.byteLength(html, "utf8") > MAX_HTML) return { ok: false, status: 400, error: "The document is too large to print." };
    if (!superAdmin && !takeSlot(user?.username || user?.role || "user", now, settings.perMinute)) {
      return { ok: false, status: 429, error: "Too many prints, wait a minute." };
    }
    if (!superAdmin && pages != null && pages > settings.maxPages) return { ok: false, status: 400, error: "This document has too many pages." };
    return { ok: true, settings, printer, copies, test, kind, docNo: String(body?.docNo || "") };
  }

  function readLog() {
    try {
      const raw = JSON.parse(fs.readFileSync(logPath(root), "utf8"));
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  function appendLog(entry) {
    const list = readLog();
    const row = { at: new Date().toISOString(), ...entry };
    if (row.error != null && String(row.error) !== "") row.error = cleanPrintError(row.error);
    list.unshift(row);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(logPath(root), JSON.stringify(list.slice(0, HISTORY_KEEP), null, 2));
    return list.slice(0, HISTORY_KEEP);
  }

  function history() {
    return readLog().slice(0, HISTORY_SHOW);
  }

  return { read, write, clientView, canEdit, save, decide, appendLog, history, readLog };
}

export function testPrintLine(displayName, pcName, when) {
  return `SJMR test print – ${displayName} – ${pcName} – ${when}`;
}

export function cleanPrintError(value, stage) {
  let text = String(value || "")
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/\[2m/g, "")
    .replace(/\[22m/g, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
  const code = ["load-timeout", "no-pages", "screenshot", "printer"].includes(stage) ? stage : "";
  if (code && !/\[(load-timeout|no-pages|screenshot|printer)\]/.test(text)) {
    text = `${text || "Could not prepare the pages for printing."} [${code}]`;
  }
  return text.slice(0, 200);
}

const PAGE_CSS_W = 794;
const PAGE_CSS_H = 1123;
/** 450 dpi. Image px / (Dpi/96) is the printed size. */
export const DEVICE_SCALE = 4.6875;
const SUPER_PAGE_CAP = 200;

function pngPaeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function pngUnfilter(filter, row, prev, bpp) {
  if (!filter) return;
  for (let i = 0; i < row.length; i += 1) {
    const left = i >= bpp ? row[i - bpp] : 0;
    const up = prev[i] || 0;
    const ul = i >= bpp ? prev[i - bpp] || 0 : 0;
    if (filter === 1) row[i] = (row[i] + left) & 255;
    else if (filter === 2) row[i] = (row[i] + up) & 255;
    else if (filter === 3) row[i] = (row[i] + ((left + up) >> 1)) & 255;
    else if (filter === 4) row[i] = (row[i] + pngPaeth(left, up, ul)) & 255;
  }
}

function readPng(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error("png");
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idat = [];
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) throw new Error("png");
      colorType = data[9];
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    offset += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels || colorType === 3 || !width || !height) throw new Error("png");
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rows = [];
  let prev = Buffer.alloc(stride);
  let p = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[p];
    p += 1;
    const row = Buffer.from(raw.subarray(p, p + stride));
    p += stride;
    pngUnfilter(filter, row, prev, channels);
    rows.push(row);
    prev = row;
  }
  return { width, height, colorType, channels, rows };
}

function isCgnatHost(host) {
  const parts = String(host || "").split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  return nums[0] === 100 && nums[1] >= 64 && nums[1] <= 127;
}

function printHostNames(hostHeader, magicDns) {
  const names = new Set();
  const add = (value) => {
    const host = String(value || "").trim().toLowerCase().replace(/^\[|\]$/g, "").split(":")[0];
    if (host) names.add(host);
  };
  add(hostHeader);
  for (const name of [].concat(magicDns || [])) add(name);
  add(os.hostname());
  try {
    for (const list of Object.values(os.networkInterfaces() || {})) {
      for (const row of list || []) add(row && row.address);
    }
  } catch {
    // Keep explicit local names; failed discovery must not allow external assets.
  }
  return names;
}

export function rewritePrintRequest(raw, { booksPort, hostHeader, magicDns } = {}) {
  let parsed;
  try { parsed = new URL(String(raw || "")); } catch { return { kind: "skip" }; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { kind: "skip" };
  const host = parsed.hostname.toLowerCase();
  const local = host === "localhost" || host === "127.0.0.1" || isCgnatHost(host) || printHostNames(hostHeader, magicDns).has(host);
  if (!local) return { kind: "external", host: parsed.hostname };
  parsed.hostname = "127.0.0.1";
  if (booksPort) parsed.port = String(booksPort);
  return { kind: "local", url: parsed.toString() };
}

export function pointAssetBase(html, booksPort) {
  const source = String(html || "");
  if (!booksPort) return source;
  const base = `<base href="http://127.0.0.1:${booksPort}/">`;
  if (/<base\b/i.test(source)) return source.replace(/<base\b[^>]*>/i, base);
  if (/<head\b[^>]*>/i.test(source)) return source.replace(/<head\b[^>]*>/i, (tag) => `${tag}${base}`);
  return `<head>${base}</head>${source}`;
}

export function classifyPrintRequest(raw, { booksPort, hostHeader, magicDns, pageFile } = {}) {
  const value = String(raw || "");
  if (value.startsWith("data:")) return { action: "continue" };
  if (value.startsWith("file:")) {
    let same;
    try {
      same = Boolean(pageFile) && path.resolve(fileURLToPath(value)) === path.resolve(pageFile);
    } catch {
      same = false;
    }
    return same ? { action: "continue" } : { action: "abort", host: "file" };
  }
  const decision = rewritePrintRequest(value, { booksPort, hostHeader, magicDns });
  if (decision.kind === "local") return { action: "rewrite", url: decision.url };
  if (decision.kind === "external") return { action: "abort", host: decision.host || "" };
  return { action: "abort", host: "" };
}

export function logBlockedPrintHosts(failedHosts) {
  const names = [...new Set((failedHosts || []).map((host) => String(host || "").trim()).filter(Boolean))];
  if (!names.length) return;
  console.error(`print assets failed: ${names.join(" ")}`);
}

export async function armPrintPage(page, opts, failedHosts) {
  await page.route("**/*", async (route) => {
    const decision = classifyPrintRequest(route.request().url(), opts);
    if (decision.action === "rewrite") {
      await route.continue({ url: decision.url });
      return;
    }
    if (decision.action === "continue") {
      await route.continue();
      return;
    }
    if (decision.host) failedHosts.push(decision.host);
    await route.abort().catch(() => {});
  });
}

export function pngHasRgb(buf, r, g, b, slack = 0) {
  const image = readPng(buf);
  for (const row of image.rows) {
    for (let i = 0; i < row.length; i += image.channels) {
      if (Math.abs(row[i] - r) <= slack && Math.abs(row[i + 1] - g) <= slack && Math.abs(row[i + 2] - b) <= slack) return true;
    }
  }
  return false;
}

function stampRemoteFooter(html, line) {
  const safe = String(line || "")
    .replace(/&/g, "\u0026amp;")
    .replace(/</g, "\u0026lt;")
    .replace(/>/g, "\u0026gt;");
  if (!safe) return String(html || "");
  const source = String(html || "");
  if (!/invoice-a4/i.test(source)) return source;
  const block = `<div class="sjmr-remote-footer" style="position:absolute;left:0;right:0;bottom:4mm;text-align:center;font-size:9px;">${safe}</div>`;
  return source.replace(/(<[^>]*class="[^"]*invoice-a4[^"]*"[^>]*>)/gi, `$1${block}`);
}

/**
 * Fix 946: the print browser never asks Windows for a network proxy. With "Automatically detect settings" on (the Windows default) or a
 * proxy script that does not answer, a new Edge held back even the requests to this PC (127.0.0.1) until the look-up gave up: the PDF
 * "sometimes took more than 10 seconds". The page only loads files of this PC; every other address is refused (armPrintPage).
 */
export const PRINT_BROWSER_ARGS = ["--no-proxy-server"];

async function launchPrintBrowser() {
  const { chromium } = await import("playwright");
  const launchOpts = { headless: true, args: [...PRINT_BROWSER_ARGS] };
  if (process.platform === "win32") {
    for (const channel of ["msedge", "chrome"]) {
      try {
        return await chromium.launch({ ...launchOpts, channel });
      } catch { /* not on this PC: the next one */ }
    }
  }
  return chromium.launch(launchOpts);
}

function pageCap(maxPages, superAdmin) {
  if (superAdmin) return SUPER_PAGE_CAP;
  const limit = Number(maxPages);
  if (!Number.isFinite(limit) || limit <= 0) return Infinity;
  return limit;
}

function tooManyPages(planned, maxPages, superAdmin) {
  return planned > pageCap(maxPages, superAdmin);
}

async function pageBox(page) {
  return page.evaluate(() => {
    const height = Math.max(
      document.body ? document.body.scrollHeight : 0,
      document.documentElement ? document.documentElement.scrollHeight : 0,
    );
    const text = document.body ? String(document.body.innerText || "").replace(/\s+/g, " ").trim() : "";
    return { height, text };
  });
}

async function fallbackPageShots(page, dir, limit) {
  const { height } = await pageBox(page);
  const files = [];
  let top = 0;
  while (top < height && files.length < limit) {
    const sliceH = Math.min(PAGE_CSS_H, height - top);
    if (sliceH <= 0) break;
    const file = path.join(dir, `page-${files.length + 1}.png`);
    await page.screenshot({
      path: file,
      type: "png",
      timeout: 20000,
      animations: "disabled",
      fullPage: true,
      clip: { x: 0, y: top, width: PAGE_CSS_W, height: sliceH },
    });
    files.push(file);
    top += PAGE_CSS_H;
  }
  return files;
}

function failureStage(raw) {
  if (/screenshot/i.test(raw)) return "screenshot";
  if (/timeout/i.test(raw)) return "load-timeout";
  return "screenshot";
}

export async function htmlToPagePngs(html, { footer, maxPages, superAdmin, booksPort, hostHeader, magicDns } = {}) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const dir = path.join(os.tmpdir(), `sjmr-print-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  const htmlPath = path.join(dir, "page.html");
  fs.writeFileSync(htmlPath, pointAssetBase(stampRemoteFooter(html, footer), booksPort), "utf8");
  let browser;
  const files = [];
  const failedHosts = [];
  const routeOpts = { booksPort, hostHeader, magicDns, pageFile: htmlPath };
  try {
    browser = await launchPrintBrowser();
    const context = await browser.newContext({
      javaScriptEnabled: false,
      viewport: { width: PAGE_CSS_W, height: PAGE_CSS_H },
      deviceScaleFactor: DEVICE_SCALE,
    });
    const page = await context.newPage();
    await armPrintPage(page, routeOpts, failedHosts);
    await page.emulateMedia({ media: "print" });
    await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "networkidle", timeout: 20000 });
    const pages = page.locator(".invoice-a4:visible");
    const count = await pages.count();
    if (count > 0 && tooManyPages(count, maxPages, superAdmin)) {
      await browser.close();
      browser = null;
      logBlockedPrintHosts(failedHosts);
      return { ok: false, files: [], dir, error: "This document has too many pages." };
    }
    for (let i = 0; i < count; i += 1) {
      const file = path.join(dir, `page-${i + 1}.png`);
      await pages.nth(i).screenshot({ path: file, type: "png", timeout: 15000, animations: "disabled" });
      files.push(file);
    }
    if (!files.length) {
      const box = await pageBox(page);
      if (box.height < 20 || !box.text) {
        await browser.close();
        browser = null;
        logBlockedPrintHosts(failedHosts);
        return { ok: false, files: [], dir, error: cleanPrintError("Could not prepare the pages for printing.", "no-pages") };
      }
      const planned = Math.max(1, Math.ceil(box.height / PAGE_CSS_H));
      if (tooManyPages(planned, maxPages, superAdmin)) {
        await browser.close();
        browser = null;
        logBlockedPrintHosts(failedHosts);
        return { ok: false, files: [], dir, error: "This document has too many pages." };
      }
      const extra = await fallbackPageShots(page, dir, pageCap(maxPages, superAdmin));
      files.push(...extra);
    }
    await browser.close();
    browser = null;
    logBlockedPrintHosts(failedHosts);
    return {
      ok: files.length > 0,
      files,
      dir,
      error: files.length ? "" : cleanPrintError("Could not prepare the pages for printing.", "no-pages"),
    };
  } catch (err) {
    const raw = String(err && err.message || err);
    console.error(raw);
    logBlockedPrintHosts(failedHosts);
    try { if (browser) await browser.close(); } catch { /* ignore */ }
    return { ok: false, files: [], dir, error: cleanPrintError("Could not prepare the pages for printing.", failureStage(raw)) };
  }
}

/**
 * Fix 167: one PDF browser kept ready for a few minutes instead of a new one for every PDF. Starting the browser is the slowest part of a
 * PDF (Edge on Windows takes 1 to 3 seconds). Each PDF still gets its own empty browser context, so nothing is shared between documents.
 * The browser closes itself after PDF_BROWSER_IDLE_MS without work, and a browser that died is replaced at the next PDF.
 */
export const PDF_BROWSER_IDLE_MS = 15 * 60 * 1000; // Fix 946: was 3 minutes, so nearly every invoice waited for a new Edge
let pdfBrowser = null;
let pdfBrowserLaunch = null;
let pdfBrowserJobs = 0;
let pdfBrowserTimer = null;

function armPdfBrowserIdle() {
  if (pdfBrowserTimer) clearTimeout(pdfBrowserTimer);
  pdfBrowserTimer = setTimeout(() => {
    pdfBrowserTimer = null;
    if (pdfBrowserJobs > 0) return armPdfBrowserIdle();
    void closePdfBrowser();
  }, PDF_BROWSER_IDLE_MS);
  if (typeof pdfBrowserTimer.unref === "function") pdfBrowserTimer.unref();
}

export async function getPdfBrowser() {
  if (pdfBrowser && pdfBrowser.isConnected()) {
    armPdfBrowserIdle();
    return pdfBrowser;
  }
  pdfBrowser = null;
  if (!pdfBrowserLaunch) {
    pdfBrowserLaunch = launchPrintBrowser()
      .then((b) => {
        pdfBrowser = b;
        b.on("disconnected", () => {
          if (pdfBrowser === b) pdfBrowser = null;
        });
        return b;
      })
      .finally(() => {
        pdfBrowserLaunch = null;
      });
  }
  const b = await pdfBrowserLaunch;
  armPdfBrowserIdle();
  return b;
}

export async function closePdfBrowser() {
  const b = pdfBrowser;
  pdfBrowser = null;
  if (pdfBrowserTimer) {
    clearTimeout(pdfBrowserTimer);
    pdfBrowserTimer = null;
  }
  try {
    if (b) await b.close();
  } catch {
    /* already gone */
  }
}

/**
 * Starts the PDF browser in the background (the window asks for this when a PDF is about to be made). Never throws.
 * Fix 946: a new browser also makes one empty PDF, so the first real one does not wait for the page and print parts of Edge to load.
 * `soon` = a document form was opened, nothing is asked for yet: not started when the PC is short of memory, and only once nobody has
 * asked the main PC anything for a moment (Fix 955: started at once, it held back the new form and the next click on the menu).
 */
let practised = null;
let soonWaiting = null;
export async function warmPdfBrowser({ soon = false, freeBytes = os.freemem(), quietMs = () => Infinity } = {}) {
  if (soon && !pdfBrowser) {
    if (freeBytes < 400 * 1024 * 1024) return false;
    const asked = Date.now(); // the form that asks is itself still opening
    soonWaiting ||= quietMoment(() => Math.min(quietMs(), Date.now() - asked), 3_000, 2 * 60_000).finally(() => { soonWaiting = null; });
    if (!(await soonWaiting)) return false;
  }
  let context;
  try {
    const browser = await getPdfBrowser();
    if (practised === browser) return true;
    practised = browser;
    context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.pdf({ format: "A4" });
    return true;
  } catch {
    return false;
  } finally {
    try { if (context) await context.close(); } catch { /* the browser is gone */ }
  }
}

/** True once `quietMs()` has reached `need`; false when that did not happen within `limit` (nothing is forced: the PDF itself starts the browser). */
async function quietMoment(quietMs, need, limit) {
  const until = Date.now() + limit;
  for (;;) {
    const left = need - quietMs();
    if (left <= 0) return true;
    if (Date.now() + left > until) return false;
    await new Promise((resolve) => setTimeout(resolve, left));
  }
}

/** Fix 955: loading the PDF library stops the main program for a moment. Done once, when nobody works, and not while a form is opening. */
export async function preparePdfLibrary(quietMs) {
  try {
    if (!(await quietMoment(quietMs, 10_000, 60 * 60_000))) return false;
    await import("playwright");
    return true;
  } catch {
    return false;
  }
}

/** Waits until the page has no request in flight (checked twice, 40 ms apart), then until its fonts are ready. */
async function pageSettled(page, pending, timeoutMs) {
  const until = Date.now() + timeoutMs;
  let quiet = 0;
  while (Date.now() < until && quiet < 2) {
    if (pending.size === 0) quiet += 1;
    else quiet = 0;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  await page.evaluate(() => (document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true));
}

async function pdfOnce(htmlPath, destPdf, { pageMm, booksPort, hostHeader, magicDns, times = {} }) {
  const failedHosts = [];
  let last = Date.now();
  const step = (name) => { times[name] = Date.now() - last; last = Date.now(); };
  pdfBrowserJobs += 1;
  let context;
  try {
    const browser = await getPdfBrowser();
    step("browser");
    context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    const pending = new Set();
    page.on("request", (r) => pending.add(r));
    page.on("requestfinished", (r) => pending.delete(r));
    page.on("requestfailed", (r) => pending.delete(r));
    await armPrintPage(page, { booksPort, hostHeader, magicDns, pageFile: htmlPath }, failedHosts);
    await page.emulateMedia({ media: "print" });
    await page.goto(pathToFileURL(htmlPath).href, { waitUntil: "load", timeout: 20000 });
    await pageSettled(page, pending, 20000);
    step("page");
    if (pageMm && pageMm.w > 0 && pageMm.h > 0) {
      const ink = await page.evaluate(() => {
        const el = document.querySelector(".cheque-leaf");
        return el ? String(el.innerText || "").replace(/\s+/g, " ").trim() : "";
      });
      if (!ink) return false;
    }
    const pdfOpts = {
      path: destPdf,
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: false,
      margin: { top: "0", right: "0", bottom: "0", left: "0" },
    };
    if (pageMm && pageMm.w > 0 && pageMm.h > 0) {
      pdfOpts.width = `${pageMm.w}mm`;
      pdfOpts.height = `${pageMm.h}mm`;
      pdfOpts.scale = 1;
    } else {
      pdfOpts.format = "A4";
    }
    await page.pdf(pdfOpts);
    step("print");
    return fs.existsSync(destPdf) && fs.statSync(destPdf).size > 1500;
  } finally {
    pdfBrowserJobs -= 1;
    logBlockedPrintHosts(failedHosts);
    try { if (context) await context.close(); } catch { /* the browser is gone */ }
  }
}

/** Fix 946: one line for the program log when a PDF was slow, so the slow part can be seen. No name, number or file. */
export const SLOW_PDF_MS = 3000;
export function slowPdfLine(moduleName, windowMs, serverMs, times = {}) {
  const inWindow = Number.isFinite(Number(windowMs)) && Number(windowMs) > 0 ? Math.min(600_000, Math.round(Number(windowMs))) : 0;
  if (inWindow + serverMs < SLOW_PDF_MS) return "";
  const parts = ["browser", "page", "print"].filter((k) => Number.isFinite(times[k])).map((k) => `${k} ${times[k]}`);
  return `[pdf] slow ${moduleName}: ${inWindow + serverMs} ms (window ${inWindow}, main PC ${serverMs}${parts.length ? `: ${parts.join(", ")}` : ""})`;
}

export async function htmlFileToPdf(htmlPath, destPdf, { pageMm, booksPort, hostHeader, magicDns, times } = {}) {
  const raw = fs.readFileSync(htmlPath, "utf8");
  fs.writeFileSync(htmlPath, pointAssetBase(raw, booksPort), "utf8");
  const opts = { pageMm, booksPort, hostHeader, magicDns, times };
  const wasKept = Boolean(pdfBrowser && pdfBrowser.isConnected());
  try {
    return await pdfOnce(htmlPath, destPdf, opts);
  } catch {
    await closePdfBrowser();
    // Only a browser that was kept from an earlier PDF can have died or hung meanwhile: then try once more with a new one (what every PDF
    // did before). A browser started for this PDF that failed is not tried again.
    if (!wasKept) return false;
    try {
      return await pdfOnce(htmlPath, destPdf, opts);
    } catch {
      await closePdfBrowser();
      return false;
    }
  }
}
