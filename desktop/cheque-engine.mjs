import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import {
  SOURCE,
  chequePdf,
  chequePreview,
  directJob,
  loadBackground,
  prepare,
  validateLayouts,
} from "./cheque-core.mjs";
import { arabicFontLoaded, isArabic, setArabicFont } from "./cheque-arabic.mjs";

const engineDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "cheque-engine");
const actions = new Set(["printers", "preview", "pdf", "direct", "dialog", "image", "validate-layouts", "template-printers", "template-print"]);
const withoutBom = (text) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
const FEEDS = ["cheque_only", "a4_center_tray", "a4_left_center_tray", "a4_edge_tray"];

// Cheque drawing and the PDF are plain JavaScript (cheque-core.mjs). Only the Windows printer
// itself (tray, orientation, print dialog) goes through cheque-direct.ps1, which compiles
// ChequeDirectPrinter.cs inside PowerShell. No separate program is shipped.
export function createChequeEngine({
  directory = engineDir,
  launch = spawn,
  platform = process.platform,
  powershell = "powershell.exe",
  tmp = os.tmpdir(),
  fontFile = path.join(directory, "NotoNaskhArabic-Regular.ttf"),
} = {}) {
  let printQueue = Promise.resolve();
  const script = path.join(directory, "cheque-direct.ps1");
  const templateScript = path.join(directory, "template-print.ps1");

  function helper(args, timeoutMs, { template = false } = {}) {
    return new Promise((resolve, reject) => {
      const file = template ? templateScript : script;
      if (!fs.existsSync(file) || !fs.existsSync(path.join(directory, template ? "TemplatePrinter.cs" : "ChequeDirectPrinter.cs")))
        return reject(new Error("The cheque printing files are missing. Update the Accounting program on the main PC."));
      const child = launch(
        powershell,
        ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", file, ...args],
        // Never a console window: it would hide the print dialog, and closing it cancels the print.
        { cwd: directory, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], shell: false },
      );
      let out = "",
        err = "",
        done = false;
      const finish = (error, value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(value);
      };
      const timer = setTimeout(() => {
        child.kill();
        finish(new Error("Print result is unknown. Check the printer before retrying."));
      }, timeoutMs);
      child.stdout.on("data", (chunk) => {
        if (out.length < 1024 * 1024) out += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk) => {
        if (err.length < 64 * 1024) err += chunk.toString("utf8");
      });
      child.on("error", (error) => finish(new Error("Cannot start Windows printing: " + error.message)));
      child.on("close", (code) => finish(null, { code, out: out.trim(), err: err.trim() }));
    });
  }

  async function printers() {
    if (platform !== "win32") return { printers: [], source: SOURCE };
    try {
      const result = await helper(["-Action", "list"], 45000);
      if (result.code !== 0) throw new Error(result.err || `The printing helper ended with code ${result.code}.`);
      const list = JSON.parse(withoutBom(result.out) || "[]");
      return { printers: Array.isArray(list) ? list : [], source: SOURCE };
    } catch (error) {
      return { printers: [], note: `The printers could not be read: ${error.message}`, source: SOURCE };
    }
  }

  // Template Printer: copies of a picture at an exact size. The layout and the PDF are made in the window; only the
  // Windows printer itself goes through template-print.ps1.
  async function templatePrinters() {
    if (platform !== "win32") return { printers: [] };
    try {
      const result = await helper(["-Action", "list"], 45000, { template: true });
      if (result.code !== 0) throw new Error(result.err || `The printing helper ended with code ${result.code}.`);
      const list = JSON.parse(withoutBom(result.out) || "[]");
      return { printers: Array.isArray(list) ? list : [] };
    } catch (error) {
      return { printers: [], note: `The printers could not be read: ${error.message}` };
    }
  }

  async function templatePrint(job) {
    if (platform !== "win32") throw new Error("Direct printing requires the main Windows program.");
    if (!job || typeof job !== "object" || !Array.isArray(job.pages) || !job.pages.length || typeof job.image_base64 !== "string")
      throw new Error("The print job is empty.");
    if (job.image_base64.length > 120 * 1024 * 1024) throw new Error("The picture is too large to print. Use a smaller scan.");
    const file = path.join(tmp, `template_job_${process.pid}_${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify(job), { encoding: "utf8", mode: 0o600 });
    try {
      const result = await helper(["-Action", "print", "-Job", file], job.show_dialog ? 300000 : 120000, { visible: !!job.show_dialog, template: true });
      if (result.code === 0 && result.out.startsWith("PRINTED_OK")) {
        const parts = result.out.split("|");
        return { ok: true, cancelled: false, message: `Sent ${parts[2] || job.pages.length} page(s) to '${parts[1] || job.printer_name}'.` };
      }
      if (result.out === "CANCELLED") return { ok: false, cancelled: true, message: "Print cancelled." };
      throw new Error(result.err || result.out || `The printer exited with code ${result.code}`);
    } finally {
      fs.rmSync(file, { force: true });
    }
  }

  async function print(request, dialog) {
    if (platform !== "win32") throw new Error("Direct printing requires the main Windows program.");
    const { template, data, account } = prepare({ ...request, action: dialog ? "dialog" : "direct" });
    const feed = request.feedMode ?? "cheque_only";
    if (!FEEDS.includes(feed)) throw new Error("Choose a feed mode.");
    const mode = feed === "cheque_only" ? "a4_center_tray" : feed;
    const orientation = account.CCAC_ORIENTATION || "Landscape";
    const job = directJob(template, data, account, mode, orientation);
    const spec = {
      printer_name: account.CCAC_PRINTER_NAME || "",
      tray_name: account.CCAC_PRINTER_TRAY || "Multi-purpose Tray",
      orientation,
      show_dialog: dialog,
      document_name: `Cheque #${data.CCT_CHEQUE_NO ?? ""} - ${data.CCT_PAYEE ?? ""}`,
      lines: job.lines,
      texts: job.texts,
    };
    const file = path.join(tmp, `cheque_job_${process.pid}_${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify(spec), { encoding: "utf8", mode: 0o600 });
    try {
      const result = await helper(["-Action", "print", "-Job", file], dialog ? 180000 : 60000, { visible: dialog });
      if (result.code === 0 && result.out.startsWith("PRINTED_OK")) {
        const parts = result.out.split("|");
        return {
          ok: true,
          message: `Printed directly to '${parts[1] || spec.printer_name}'\nTray: ${parts[2] || spec.tray_name}  |  Orientation: ${parts[3] || spec.orientation}`,
          cancelled: false,
          source: SOURCE,
        };
      }
      if (result.out === "CANCELLED") return { ok: false, message: "CANCELLED", cancelled: true, source: SOURCE };
      return { ok: false, message: result.err || result.out || `Printer exited with code ${result.code}`, cancelled: false, source: SOURCE };
    } finally {
      fs.rmSync(file, { force: true });
    }
  }

  async function run(action, input = {}, caller = {}) {
    if (!actions.has(action)) throw new Error("Unknown cheque engine action.");
    if (["direct", "dialog"].includes(action) && platform !== "win32")
      throw new Error("Direct printing requires the main Windows program.");
    if (action === "dialog" && caller.mainWindow !== true)
      throw new Error("Open the print dialog from the main Windows program.");
    if (action === "template-printers") return templatePrinters();
    if (action === "template-print") {
      if (input.show_dialog === true && caller.mainWindow !== true) throw new Error("Open the print dialog from the main Windows program.");
      return templatePrint(input);
    }
    if (Buffer.byteLength(JSON.stringify(input)) > 24 * 1024 * 1024) throw new Error("Cheque request is too large.");
    // The Arabic font is read the first time Arabic text is drawn (it is embedded in the PDF).
    if (!arabicFontLoaded() && isArabic(JSON.stringify(input.cheque ?? {}))) {
      if (!fs.existsSync(fontFile)) throw new Error("The Arabic font file is missing. Update the Accounting program on the main PC.");
      setArabicFont(fs.readFileSync(fontFile));
    }
    if (action === "printers") return printers();
    if (action === "validate-layouts") return { layouts: validateLayouts(input.layouts) };
    if (action === "image") return loadBackground(input.data);
    if (action === "direct" || action === "dialog") return print(input, action === "dialog");
    const { template, data, account, overflow } = prepare({ ...input, action });
    if (action === "pdf")
      return { pdf: chequePdf(template, data, account).toString("base64"), source: SOURCE };
    const view = chequePreview(template, data, account, input.followGuides ?? true);
    const outside = Object.entries(view.hitRegions)
      .filter(([, [l, t, r, b]]) => l < 0 || t < 0 || r > view.widthMm || b > view.heightMm)
      .map(([key]) => key);
    if (overflow) outside.push("Payee field width");
    return { ...view, words: data.CCT_WORDING, outside, source: SOURCE };
  }

  return {
    execute(action, input, caller) {
      // Unknown actions fail at once, like before (callers rely on the synchronous throw).
      if (!actions.has(action)) throw new Error("Unknown cheque engine action.");
      if (!["direct", "dialog", "template-print"].includes(action)) return Promise.resolve().then(() => run(action, input, caller));
      const next = printQueue.then(() => run(action, input, caller));
      printQueue = next.catch(() => {});
      return next;
    },
  };
}
