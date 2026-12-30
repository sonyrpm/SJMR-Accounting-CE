// The program's own error file (Owner 2026-11-04): errors are written to sjmr-errors.log in the data folder (next to books-startup.log; the program
// folder unless setup chose another data folder). When a person sends feedback the program attaches the newest part of this file, so the developer
// sees what went wrong on that PC. The file holds error messages only, with secrets, e-mail addresses and the values inside database messages
// hidden. It is trimmed when it grows past 512 KB. Writing never throws and never blocks anything.
import fs from "node:fs";
import path from "node:path";

export const ERROR_LOG = "sjmr-errors.log";
export const ERROR_LOG_ATTACHMENT = "sjmr-error-log.txt";
const MAX_BYTES = 512 * 1024;
const KEEP_BYTES = 256 * 1024;
const ATTACH_BYTES = 200 * 1024;
const MAX_DETAIL_LINES = 8;
const KEEP_SENT_FILES = 5;

export const errorLogPath = (dataRoot) => path.join(String(dataRoot || ""), ERROR_LOG);

/** Hides what must not leave the PC: passwords, tokens, keys, e-mail addresses, the values of "Key (column)=(value)", long hex strings. */
export function redact(text) {
  return String(text ?? "")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/g, "Bearer [hidden]")
    .replace(/(password|passwd|pwd|secret|token|authorization|api[_-]?key|\bpin\b|cookie|session[_-]?id|signing[_-]?key)(["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;)\]}]+)/gi, "$1$2[hidden]")
    .replace(/Key \(([^)]*)\)=\(([^)]*)\)/g, "Key ($1)=([hidden])")
    .replace(/[^\s@<>()"']+@[^\s@<>()"']+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, "[hidden]")
    .replace(/\b[A-Za-z0-9_-]{48,}\b/g, "[hidden]");
}

const oneLine = (v, max) => redact(v).replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Adds one entry. Does nothing (and never throws) when the folder is not writable. */
export function appendErrorLog(dataRoot, source, message, detail = "") {
  try {
    if (!dataRoot) return;
    const file = errorLogPath(dataRoot);
    try {
      if (fs.statSync(file).size > MAX_BYTES) {
        const buf = fs.readFileSync(file);
        fs.writeFileSync(file, buf.subarray(buf.length - KEEP_BYTES));
      }
    } catch { /* no file yet */ }
    const lines = [`${new Date().toISOString()} [${oneLine(source || "app", 60)}] ${oneLine(message || "error", 400)}`];
    const extra = redact(detail).split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean).slice(0, MAX_DETAIL_LINES);
    for (const l of extra) lines.push(`    ${l.slice(0, 300)}`);
    fs.appendFileSync(file, `${lines.join("\n")}\n`);
  } catch { /* an error file that cannot be written must never become another error */ }
}

/** The newest part of the file: { text, bytes, entries }. Empty when there is no file. */
export function readErrorLogTail(dataRoot, maxBytes = ATTACH_BYTES) {
  try {
    const file = errorLogPath(dataRoot);
    const size = fs.statSync(file).size;
    const len = Math.min(size, maxBytes);
    const fd = fs.openSync(file, "r");
    let text = "";
    try {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      text = buf.toString("utf8");
    } finally { fs.closeSync(fd); }
    if (size > len) text = text.slice(text.indexOf("\n") + 1); // do not start in the middle of a line
    const entries = (text.match(/^\d{4}-\d\d-\d\dT[\d:.]+Z \[/gm) || []).length;
    return { text, bytes: Buffer.byteLength(text), entries, fileSize: size };
  } catch { return { text: "", bytes: 0, entries: 0, fileSize: 0 }; }
}

/**
 * The file that goes with a feedback message: a few facts about this program, then the newest errors. null when nothing was recorded.
 * { name, data (base64), bytes, entries }
 */
export function errorLogAttachment({ dataRoot, context = {}, now = () => new Date() } = {}) {
  const tail = readErrorLogTail(dataRoot);
  if (!tail.entries) return null;
  const c = context && typeof context === "object" ? context : {};
  const head = [
    "SJMR Accounting - error file sent with a feedback message",
    `Sent: ${now().toISOString()}`,
    `Version: ${oneLine(c.version, 60)}   Build: ${oneLine(c.build, 60)}`,
    `Company: ${oneLine(c.company, 120)}`,
    `Screen: ${oneLine(c.page, 120)}   Role: ${oneLine(c.role, 40)}`,
    "Contains error messages only. Passwords, tokens, e-mail addresses and the values inside database messages are hidden.",
    "",
  ].join("\n");
  const body = Buffer.from(`${head}${tail.text}`, "utf8");
  return { name: ERROR_LOG_ATTACHMENT, data: body.toString("base64"), bytes: body.length, entries: tail.entries, sizeAtRead: tail.fileSize };
}

/**
 * After the file was sent with a feedback message (Owner 2026-11-04): it is renamed to sjmr-errors-sent-<time>.log and a new, empty file starts, so
 * the next message carries only newer errors. An error written between reading and renaming is not lost: it goes into the new file. Only the
 * newest 5 sent files are kept. Never throws. Returns the new name or null.
 */
export function rotateErrorLog(dataRoot, { sizeAtRead = 0, now = () => new Date() } = {}) {
  try {
    const file = errorLogPath(dataRoot);
    if (!fs.existsSync(file)) return null;
    const stamp = now().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "").replace("T", "-");
    let name = `sjmr-errors-sent-${stamp}.log`;
    for (let n = 2; fs.existsSync(path.join(dataRoot, name)); n++) name = `sjmr-errors-sent-${stamp}-${n}.log`;
    const archive = path.join(dataRoot, name);
    fs.renameSync(file, archive);
    try {
      const buf = fs.readFileSync(archive);
      if (sizeAtRead > 0 && buf.length > sizeAtRead) fs.writeFileSync(file, buf.subarray(sizeAtRead));
    } catch { /* the new file simply starts empty */ }
    const sent = fs.readdirSync(dataRoot).filter((n) => /^sjmr-errors-sent-.*\.log$/.test(n)).sort();
    for (const old of sent.slice(0, Math.max(0, sent.length - KEEP_SENT_FILES))) { try { fs.rmSync(path.join(dataRoot, old), { force: true }); } catch { /* keep it */ } }
    return name;
  } catch { return null; }
}
