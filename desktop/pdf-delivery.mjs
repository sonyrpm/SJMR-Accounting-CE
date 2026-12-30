import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function hostTokenMatches(expected, presented) {
  const left = Buffer.from(String(expected || ""));
  const right = Buffer.from(String(presented || ""));
  if (!left.length || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Closing the books needs the host token as well as a loopback connection. */
export function shutdownAllowed({ loopback, hostTrusted }) {
  return Boolean(loopback) && Boolean(hostTrusted);
}

/** Server viewer only for the installation that holds the host token. Loopback is not enough. */
export function decidePdfDelivery({ openRequested, openPdfOnServer, hostTrusted }) {
  const openOnServer = Boolean(hostTrusted) && (openRequested === true || openPdfOnServer === true);
  return { openOnServer, includePath: Boolean(hostTrusted) };
}

const WHATSAPP_INVOICE_REF = /^wa-invoice:([0-9a-f-]{36})$/;

function whatsappInvoiceFolder(dataRoot, companyId) {
  const company = String(companyId || "");
  if (!company) return "";
  return path.join(dataRoot, "books", "whatsapp-invoices", createHash("sha256").update(company).digest("hex"));
}

/** A queued copy keeps the PDF of that save even if a later edit replaces the ordinary archive. */
export function saveWhatsAppInvoiceAttachment(dataRoot, companyId, bytes) {
  const folder = whatsappInvoiceFolder(dataRoot, companyId);
  if (!folder) throw new Error("No company is open for the WhatsApp invoice copy.");
  const id = randomUUID();
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, id + ".pdf"), bytes, { flag: "wx", mode: 0o600 });
  return "wa-invoice:" + id;
}

export function resolveWhatsAppInvoiceAttachment(dataRoot, companyId, reference) {
  const match = WHATSAPP_INVOICE_REF.exec(String(reference || ""));
  const folder = whatsappInvoiceFolder(dataRoot, companyId);
  if (!match || !folder) return "";
  const file = path.join(folder, match[1] + ".pdf");
  try {
    return fs.lstatSync(file).isFile() ? file : "";
  } catch {
    return "";
  }
}

/** A module name becomes a folder name: no path characters, no "..", never empty (Fix 93). */
export function safePdfModule(name) {
  const clean = String(name || "")
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "")
    .replace(/^[\s.]+|[\s.]+$/g, "")
    .slice(0, 60);
  return clean || "Invoice";
}

/** A company name becomes a folder name: same rules as a module name, with its own fallback when the name is empty. */
export function safePdfFolderName(name, fallback) {
  const clean = safePdfModule(name === undefined || String(name).trim() === "" ? fallback : name);
  return clean;
}

function inside(child, root) {
  const c = path.resolve(child);
  const r = path.resolve(root);
  if (c === r) return true;
  const prefix = r.endsWith(path.sep) ? r : r + path.sep;
  return process.platform === "win32" ? c.toLowerCase().startsWith(prefix.toLowerCase()) : c.startsWith(prefix);
}

/**
 * Where a saved PDF goes. The folder is the one the Administrator chose in Settings (read from the books by the server),
 * never a path sent by the browser. A relative setting stays inside the data folder, and the module folder stays inside
 * the PDF_SJMR folder, so a request cannot reach another folder or a network share of its own choosing.
 */
export function pdfSaveFolder({ dataRoot, configured, moduleName, companyName }) {
  const root = String(configured || "").trim();
  let parent;
  if (root && path.isAbsolute(root)) parent = root;
  else if (root) {
    parent = path.resolve(dataRoot, root);
    if (!inside(parent, dataRoot)) return { ok: false, error: "The PDF folder in Settings is not inside the program data folder. Choose a full folder path in Settings." };
  } else parent = path.join(dataRoot, "PDF_SJMR");
  const base = path.basename(parent).toLowerCase() === "pdf_sjmr" ? parent : path.join(parent, "PDF_SJMR");
  // Fix 167: every company has its own folder inside PDF_SJMR (PDF_SJMR / <company name> / <module>), so two companies never share PDFs.
  const folder = path.join(base, safePdfFolderName(companyName, "Company"), safePdfModule(moduleName));
  if (!inside(folder, base)) return { ok: false, error: "That PDF folder is not allowed." };
  return { ok: true, base, folder };
}

/** The file name inside the module folder: no path characters, no leading dots. */
export function safePdfFileName(name) {
  // eslint-disable-next-line no-control-regex
  const safe = String(name || "document.pdf").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/^[\s.]+/, "");
  const stem = safe || "document.pdf";
  return stem.toLowerCase().endsWith(".pdf") ? stem : `${stem.replace(/\.(html|htm)$/i, "")}.pdf`;
}

/**
 * Command that hands a file or web address to the system's default program, without a shell.
 * `cmd /c start` reads & | ^ ( ) in a file name as commands; rundll32 and open/xdg-open do not.
 * Only an absolute file path or an http(s) address is accepted.
 */
export function defaultOpenCommand(target, platform = process.platform) {
  const text = String(target ?? "");
  if (!text || /[\0\r\n]/.test(text)) return null;
  const isWeb = /^https?:\/\/[^\s]+$/i.test(text);
  const isFile = path.isAbsolute(text) || path.win32.isAbsolute(text);
  if (!isWeb && !isFile) return null;
  if (platform === "win32") return { command: "rundll32.exe", args: ["url.dll,FileProtocolHandler", text] };
  if (platform === "darwin") return { command: "open", args: [text] };
  return { command: "xdg-open", args: [text] };
}

/** The signed-in user's Downloads folder. A path from the screen is never used. */
export function downloadsFolder(home, platform = process.platform) {
  const root = String(home || "").trim();
  if (!root || /[\0\r\n]/.test(root)) return "";
  const absolute = platform === "win32" ? path.win32.isAbsolute(root) : path.isAbsolute(root);
  if (!absolute) return "";
  return platform === "win32" ? path.win32.join(root, "Downloads") : path.join(root, "Downloads");
}

/** Open a folder in the system file window. On Windows, Explorer is used. A path from the screen is never accepted. */
export function openFolderCommand(target, platform = process.platform) {
  const text = String(target ?? "");
  if (!text || /[\0\r\n]/.test(text)) return null;
  const absolute = platform === "win32" ? path.win32.isAbsolute(text) : path.isAbsolute(text);
  if (!absolute) return null;
  if (platform === "win32") return { command: "explorer.exe", args: [text] };
  return defaultOpenCommand(text, platform);
}

/** The Downloads line from the Windows folder list. The screen never sends this path. */
export function downloadsDirFromReg(text) {
  const line = String(text || "").split(/\r?\n/).find((row) => row.includes("374DE290-123F-4565-9164-39C4925E467B"));
  if (!line) return "";
  const raw = line.replace(/^.*REG_\w+\s+/, "").trim();
  if (!raw || /[\0\r\n]/.test(raw) || !path.win32.isAbsolute(raw)) return "";
  return raw;
}

/** A file name that stays inside Downloads. If that name is taken, the next number is used. */
export function uniqueDownloadFile(dir, name, taken) {
  const folder = String(dir || "");
  const paths = /^[A-Za-z]:[\\/]/.test(folder) || folder.startsWith("\\\\") ? path.win32 : path;
  const safe = String(name || "download").replace(/.*[\\/]/, "").replace(/[^\w.\- ()]+/g, "").slice(0, 80) || "download";
  const dot = safe.lastIndexOf(".");
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : "";
  const has = typeof taken === "function" ? taken : () => false;
  let file = paths.join(folder, safe);
  for (let n = 2; has(file) && n < 100; n += 1) file = paths.join(folder, `${stem}-${n}${ext}`);
  const resolved = paths.resolve(file);
  const root = paths.resolve(folder);
  if (resolved !== root && !resolved.startsWith(root + paths.sep)) return "";
  return resolved;
}
export function downloadsOpenCommand(platform = process.platform) {
  if (platform === "win32") return { command: "explorer.exe", args: ["shell:Downloads"] };
  return null;
}
