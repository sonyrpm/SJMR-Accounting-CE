import assert from "node:assert/strict";
import { BROWSER_SKIP } from "../scripts/browser-available.mjs";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { createRemotePrint, guardDesktopRequest, normalizeRemotePrint, requireNetUser, testPrintLine, htmlToPagePngs, htmlFileToPdf, classifyPrintRequest, cleanPrintError, pngHasRgb, closePdfBrowser } from "./print-office.mjs";

after(() => closePdfBrowser());

const GUARDED = [
  "/__desktop/save-pdf",
  "/__desktop/save-invoice",
  "/__desktop/printers",
  "/__desktop/print-cheque",
  "/__desktop/remote-print",
  "/__desktop/print-office",
];

test("desktop print paths reject a request with no session", () => {
  for (const pathname of GUARDED) {
    const blocked = guardDesktopRequest(pathname, { loopback: false, live: null });
    assert.equal(blocked.ok, false, pathname);
    assert.equal(blocked.status, 401);
    assert.equal(blocked.error, "Sign in first.");
    const local = guardDesktopRequest(pathname, { loopback: true, live: null });
    assert.equal(local.ok, true, pathname);
    assert.equal(local.skip, undefined);
    const signed = guardDesktopRequest(pathname, { loopback: false, live: { username: "sam", role: "ADMIN" } });
    assert.equal(signed.ok, true, pathname);
    assert.equal(signed.username, "sam");
  }
  const other = guardDesktopRequest("/__desktop/shutdown", { loopback: false, live: null });
  assert.equal(other.skip, true);
});

function office() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-print-"));
  return {
    root,
    api: createRemotePrint(root),
    installed: [
      { name: "HP", duplex: true, trays: ["Tray 1"] },
      { name: "Brother", duplex: false, trays: [] },
    ],
  };
}

function turnedOn(api, installed, extra = {}) {
  const saved = api.save({
    enabled: true,
    buttonText: "Print at office",
    printers: [{ name: "HP", displayName: "Accounts HP", paper: "A4", color: "colour", duplex: "long", tray: "Tray 1" }],
    defaultPrinter: "HP",
    defaultCopies: 1,
    maxCopies: 5,
    allowedKinds: ["invoice", "delivery-note", "receipt", "statement"],
    allowedRoles: ["ADMIN", "SUPERADMIN"],
    perMinute: 10,
    maxPages: 50,
    hoursMode: "any",
    hoursFrom: "08:00",
    hoursTo: "20:00",
    footer: false,
    confirm: true,
    ...extra,
  }, installed, { loopback: true });
  assert.equal(saved.ok, true, saved.error);
  return saved;
}

test("each remote print refusal names the reason", () => {
  const { api, installed } = office();
  const admin = { username: "sam", role: "ADMIN" };
  const body = { kind: "invoice", docNo: "INV-1", html: "<div class=\"invoice-a4\"></div>", printer: "HP", copies: 1 };
  assert.equal(api.decide(admin, body).error, "Remote print is off.");

  turnedOn(api, installed);
  assert.equal(api.decide({ username: "sam", role: "SALES" }, body).error, "Remote print is not allowed for your role.");

  const ranged = api.save({ ...api.read(), hoursMode: "range", hoursFrom: "08:00", hoursTo: "20:00" }, installed, { loopback: true });
  assert.equal(ranged.ok, true, ranged.error);
  const night = api.decide(admin, body, { now: Date.parse("2026-01-15T21:30:00Z"), timeZone: "UTC" });
  assert.equal(night.error, "Remote print is allowed 08:00\u201320:00.");

  const open = api.save({ ...api.read(), hoursMode: "any" }, installed, { loopback: true });
  assert.equal(open.ok, true, open.error);
  assert.equal(api.decide(admin, { ...body, kind: "journal" }).error, "Remote print is not allowed for this document.");
  assert.equal(api.decide(admin, { ...body, printer: "Other" }).error, "Printer not found on the main PC: Other");
  assert.equal(api.decide(admin, { ...body, copies: 6 }).error, "Copies must be from 1 to 5.");
  assert.equal(api.decide(admin, { ...body, html: "x".repeat(5 * 1024 * 1024 + 1) }).error, "The document is too large to print.");
  assert.equal(api.decide({ username: "pages", role: "ADMIN" }, body, { pages: 51 }).error, "This document has too many pages.");

  const now = Date.parse("2026-01-15T12:00:00Z");
  for (let i = 0; i < 10; i += 1) {
    const ok = api.decide({ username: "rate", role: "ADMIN" }, body, { now });
    assert.equal(ok.ok, true, ok.error);
  }
  const blocked = api.decide({ username: "rate", role: "ADMIN" }, body, { now });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.error, "Too many prints, wait a minute.");

  const fallback = api.decide({ username: "empty", role: "SUPERADMIN" }, { ...body, printer: "" });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.printer.name, "HP");
  assert.equal(fallback.copies, 1);
});

test("superadmin remote print ignores the limits and is not a listed role", () => {
  const { api, installed } = office();
  const saved = api.save({
    enabled: false,
    printers: [{ name: "HP", displayName: "Accounts HP" }],
    defaultPrinter: "HP",
    maxCopies: 1,
    allowedKinds: ["invoice"],
    allowedRoles: ["SALES"],
    perMinute: 1,
    maxPages: 1,
    hoursMode: "range",
    hoursFrom: "08:00",
    hoursTo: "09:00",
  }, installed, { loopback: true });
  assert.equal(saved.ok, true, saved.error);
  const user = { username: "superadmin", role: "SUPERADMIN" };
  const body = { kind: "journal", docNo: "J-1", html: "<p>ok</p>", printer: "HP", copies: 20 };
  const now = Date.parse("2026-01-15T21:30:00Z");
  for (let i = 0; i < 3; i += 1) {
    const result = api.decide(user, body, { now, timeZone: "UTC", pages: 5 });
    assert.equal(result.ok, true, result.error);
  }
  const huge = api.decide(user, { ...body, html: "x".repeat(5 * 1024 * 1024 + 1) }, { now, timeZone: "UTC", pages: 5 });
  assert.equal(huge.ok, false);
  const missing = api.decide(user, { ...body, printer: "Gone" }, { now, timeZone: "UTC" });
  assert.match(String(missing.error), /Printer not found/);
  const view = api.clientView(user);
  assert.equal(view.enabled, true);
  assert.equal(view.maxCopies, 20);
  assert.equal(view.allowedKinds.includes("journal"), true);
  const cleaned = normalizeRemotePrint({ allowedRoles: ["SUPERADMIN", "SALES"] });
  assert.equal(cleaned.allowedRoles.includes("SUPERADMIN"), false);
  assert.equal(cleaned.allowedRoles.includes("ADMIN"), true);
  assert.equal(cleaned.allowedRoles.includes("SALES"), true);
  const gate = requireNetUser(null, { loopback: true, live: null, superAdmin: true });
  assert.equal(gate.ok, true);
  assert.equal(gate.role, "SUPERADMIN");
  assert.equal(gate.username, "superadmin");
  const run = fs.readFileSync("desktop/run.mjs", "utf8");
  const fn = run.slice(run.indexOf("function requireNetUser"), run.indexOf("function printVia"));
  assert.match(fn, /superAdminSessionProof/);
  assert.match(run, /user\.role === "SUPERADMIN"/);
});

test("remote print settings refuse a non-admin and a bad printer", () => {
  const { api, installed } = office();
  const denied = api.save({ enabled: true }, installed, { loopback: false, role: "SALES" });
  assert.equal(denied.status, 403);
  assert.equal(denied.error, "Not allowed.");

  const admin = api.save({ enabled: true, printers: [], defaultPrinter: "" }, installed, { loopback: false, role: "ADMIN" });
  assert.equal(admin.ok, true, admin.error);

  const unknown = api.save({
    enabled: true,
    printers: [{ name: "Missing", displayName: "Missing" }],
    defaultPrinter: "Missing",
  }, installed, { loopback: true });
  assert.equal(unknown.error, "Printer not found on the main PC: Missing");

  const unticked = api.save({
    enabled: true,
    printers: [{ name: "HP", displayName: "Accounts HP" }],
    defaultPrinter: "Brother",
  }, installed, { loopback: true });
  assert.equal(unticked.error, "The default printer must be one of the ticked printers.");

  const saved = turnedOn(api, installed);
  assert.equal(saved.settings.printers[0].duplex, "long");
  const view = api.clientView({ username: "sam", role: "ADMIN" });
  assert.equal(view.enabled, true);
  assert.equal(view.buttonText, "Print at office");
  assert.deepEqual(Object.keys(view.printers[0]).sort(), ["displayName", "name"]);
  assert.equal(view.allowedRoles, undefined);
  assert.equal(api.clientView({ username: "v", role: "VIEWER" }).enabled, false);
  assert.equal(api.canEdit({ loopback: false, role: "ACCOUNTANT" }), false);
  assert.equal(api.canEdit({ loopback: true, role: "" }), true);
});

test("remote print history keeps the newest 500", () => {
  const { api } = office();
  for (let i = 0; i < 501; i += 1) api.appendLog({ user: "sam", n: i, ok: true });
  const log = api.readLog();
  assert.equal(log.length, 500);
  assert.equal(log[0].n, 500);
  assert.equal(log[499].n, 1);
  assert.equal(api.history().length, 100);
});

test("printer scale, zoom and offsets stay in range", () => {
  const kept = normalizeRemotePrint({
    printers: [{ name: "HP", scale: "fit", zoom: 110, offsetX: -2.5, offsetY: 4 }],
  });
  assert.equal(kept.printers[0].scale, "fit");
  assert.equal(kept.printers[0].zoom, 110);
  assert.equal(kept.printers[0].offsetX, -2.5);
  assert.equal(kept.printers[0].offsetY, 4);
  const fallback = normalizeRemotePrint({
    printers: [{ name: "HP", scale: "huge", zoom: 200, offsetX: 40, offsetY: -11 }],
  });
  assert.equal(fallback.printers[0].scale, "actual");
  assert.equal(fallback.printers[0].zoom, 104);
  assert.equal(fallback.printers[0].offsetX, 0);
  assert.equal(fallback.printers[0].offsetY, 0);
});

test("phone print uses visible pages only and stores a clean error", { skip: BROWSER_SKIP }, async () => {
  const hidden = `<!DOCTYPE html><html><head><style>.hid{display:none}</style></head><body>
    <div class="invoice-a4 hid" style="width:794px;height:400px">hidden</div>
    <div class="invoice-a4" style="width:794px;height:400px">one</div>
    <div class="invoice-a4" style="width:794px;height:400px">two</div>
  </body></html>`;
  const first = await htmlToPagePngs(hidden);
  try {
    assert.equal(first.ok, true, first.error);
    assert.equal(first.files.length, 2);
    for (const file of first.files) assert.equal(fs.readFileSync(file).subarray(0, 4).toString("hex"), "89504e47");
  } finally {
    fs.rmSync(first.dir, { recursive: true, force: true });
  }
  const printOnly = `<!DOCTYPE html><html><head><style>
    @media screen { .invoice-a4 { display:none } }
    @media print { .invoice-a4 { display:block; width:794px; height:200px } }
  </style></head><body><div class="invoice-a4">print page</div></body></html>`;
  const second = await htmlToPagePngs(printOnly);
  try {
    assert.equal(second.ok, true, second.error);
    assert.equal(second.files.length, 1);
  } finally {
    fs.rmSync(second.dir, { recursive: true, force: true });
  }
  const plain = await htmlToPagePngs("<!DOCTYPE html><html><body><p>No invoice page</p></body></html>");
  try {
    assert.equal(plain.ok, true, plain.error);
    assert.ok(plain.files.length >= 1);
  } finally {
    fs.rmSync(plain.dir, { recursive: true, force: true });
  }
  const { api } = office();
  const dirty = "fail \u001b[2mhidden\u001b[22m\nsecond line " + "x".repeat(400);
  api.appendLog({ user: "sam", ok: false, error: dirty });
  const row = api.readLog()[0];
  assert.equal(row.error.includes("\u001b"), false);
  assert.equal(row.error.includes("[2m"), false);
  assert.equal(row.error.includes("[22m"), false);
  assert.equal(row.error.includes("\n"), false);
  assert.equal(row.error.length <= 200, true);
  assert.match(row.error, /^fail hidden second line /);
  assert.equal(cleanPrintError(dirty), row.error);
  const src = fs.readFileSync("desktop/print-office.mjs", "utf8");
  assert.match(src, /emulateMedia\(\{ media: "print" \}\)/);
  assert.match(src, /\.invoice-a4:visible/);
  assert.match(src, /Could not prepare the pages for printing\./);
  assert.match(src, /fullPage: true/);
  const tall = `<!DOCTYPE html><html><head><style>
    @page { margin: 0; }
    html, body { margin: 0; padding: 0; }
  </style></head><body>
    <div style="width:794px;height:1123px;background:#ff0000">TOP</div>
    <div style="width:794px;height:377px;background:#00aa00">END</div>
  </body></html>`;
  const sliced = await htmlToPagePngs(tall);
  try {
    assert.equal(sliced.ok, true, sliced.error);
    assert.equal(sliced.files.length, 2);
    const hash = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    assert.notEqual(hash(sliced.files[0]), hash(sliced.files[1]));
  } finally {
    fs.rmSync(sliced.dir, { recursive: true, force: true });
  }
  const limited = await htmlToPagePngs(tall, { maxPages: 1 });
  try {
    assert.equal(limited.ok, false);
    assert.equal(limited.error, "This document has too many pages.");
    assert.equal(limited.files.length, 0);
  } finally {
    fs.rmSync(limited.dir, { recursive: true, force: true });
  }
  const boss = await htmlToPagePngs(tall, { maxPages: 1, superAdmin: true });
  try {
    assert.equal(boss.ok, true, boss.error);
    assert.equal(boss.files.length, 2);
  } finally {
    fs.rmSync(boss.dir, { recursive: true, force: true });
  }
});

test("a Tailscale print loads its assets from this PC and names the failed step", { skip: BROWSER_SKIP }, async () => {
  const server = http.createServer((req, res) => {
    if (String(req.url || "").startsWith("/style.css")) {
      res.setHeader("content-type", "text/css");
      res.end(".invoice-a4{background:#ff00aa !important;display:block;width:794px;height:220px}");
      return;
    }
    if (String(req.url || "").startsWith("/hang")) return;
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const styled = `<!DOCTYPE html><html><head><link rel="stylesheet" href="http://100.64.0.10:${port}/style.css"></head><body><div class="invoice-a4">styled</div></body></html>`;
  const first = await htmlToPagePngs(styled, { booksPort: port, hostHeader: `100.64.0.10:${port}` });
  try {
    assert.equal(first.ok, true, first.error);
    assert.equal(first.files.length, 1);
    assert.equal(pngHasRgb(fs.readFileSync(first.files[0]), 255, 0, 170, 12), true);
  } finally {
    fs.rmSync(first.dir, { recursive: true, force: true });
  }
  const started = Date.now();
  const external = `<!DOCTYPE html><html><body><div class="invoice-a4" style="width:794px;height:200px">ok</div><img src="http://203.0.113.10/missing.png?x=1" alt=""></body></html>`;
  const second = await htmlToPagePngs(external, { booksPort: port });
  try {
    assert.equal(second.ok, true, second.error);
    assert.equal(second.files.length, 1);
    assert.ok(Date.now() - started < 12000);
  } finally {
    fs.rmSync(second.dir, { recursive: true, force: true });
  }
  const hung = `<!DOCTYPE html><html><head><link rel="stylesheet" href="http://100.64.0.10:${port}/hang.css"></head><body><div class="invoice-a4" style="width:794px;height:200px">wait</div></body></html>`;
  const third = await htmlToPagePngs(hung, { booksPort: port, hostHeader: `100.64.0.10:${port}` });
  try {
    assert.equal(third.ok, false);
    assert.match(third.error, /\[load-timeout\]/);
    const { api } = office();
    api.appendLog({ user: "sam", ok: false, error: third.error });
    assert.match(api.history()[0].error, /Could not prepare the pages for printing\. \[load-timeout\]/);
  } finally {
    fs.rmSync(third.dir, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
  const pdf = fs.readFileSync("src/lib/pdf-service.ts", "utf8");
  assert.match(pdf, /<base href="\$\{bareOrigin\}\/">/);
  assert.equal(pdf.includes("relativeAsset"), false);
  assert.equal(pdf.includes('<base href="/">'), false);
  const run = fs.readFileSync("desktop/run.mjs", "utf8");
  assert.match(run, /htmlFileToPdf/);
  const printer = fs.readFileSync("desktop/print-office.mjs", "utf8");
  assert.match(printer, /javaScriptEnabled: false/);
  assert.equal(printer.includes("route.fetch"), false);
  const fallback = printer.slice(printer.indexOf("async function fallbackPageShots"), printer.indexOf("function failureStage"));
  assert.match(fallback, /fullPage:\s*true[\s\S]{0,120}clip:/);
});

test("save pdf keeps an absolute base and loads Tailscale styles on this PC", { skip: BROWSER_SKIP }, async () => {
  const server = http.createServer((req, res) => {
    res.setHeader("content-type", "text/css");
    res.end(".invoice-a4{background:#ff00aa !important;display:block;width:794px;height:220px}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-save-pdf-"));
  const htmlPath = path.join(dir, "page.html");
  const pdfPath = path.join(dir, "page.pdf");
  fs.writeFileSync(htmlPath, `<!DOCTYPE html><html><head><base href="http://100.64.0.10:${port}/"><link rel="stylesheet" href="http://100.64.0.10:${port}/style.css"></head><body><div class="invoice-a4">styled</div></body></html>`);
  try {
    const made = await htmlFileToPdf(htmlPath, pdfPath, { booksPort: port, hostHeader: `100.64.0.10:${port}` });
    assert.equal(made, true);
    const saved = fs.readFileSync(htmlPath, "utf8");
    assert.match(saved, new RegExp(`<base href="http://127\\.0\\.0\\.1:${port}/">`));
    const painted = await htmlToPagePngs(fs.readFileSync(htmlPath, "utf8"), { booksPort: port, hostHeader: `100.64.0.10:${port}` });
    try {
      assert.equal(painted.ok, true, painted.error);
      assert.equal(pngHasRgb(fs.readFileSync(painted.files[0]), 255, 0, 170, 12), true);
    } finally {
      fs.rmSync(painted.dir, { recursive: true, force: true });
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("printed html cannot run scripts, fetch the internet, or read local files", { skip: BROWSER_SKIP }, async () => {
  assert.equal(classifyPrintRequest("file:///etc/hosts", { pageFile: "/tmp/sjmr-page.html" }).action, "abort");
  assert.equal(classifyPrintRequest("data:image/gif;base64,AAAA", {}).action, "continue");
  assert.equal(classifyPrintRequest("http://example.invalid/x.png", {}).action, "abort");
  const scripted = `<!DOCTYPE html><html><body>
    <div class="invoice-a4" id="box" style="width:794px;height:180px;background:#00aa00">safe</div>
    <script>document.getElementById("box").style.background="#ff0000"</script>
  </body></html>`;
  const first = await htmlToPagePngs(scripted);
  try {
    assert.equal(first.ok, true, first.error);
    const png = fs.readFileSync(first.files[0]);
    assert.equal(pngHasRgb(png, 0, 170, 0, 12), true);
    assert.equal(pngHasRgb(png, 255, 0, 0, 8), false);
  } finally {
    fs.rmSync(first.dir, { recursive: true, force: true });
  }
  const started = Date.now();
  const external = `<!DOCTYPE html><html><body><div class="invoice-a4" style="width:794px;height:180px;background:#00aa00">ok</div><img src="http://example.invalid/x.png" alt=""></body></html>`;
  const second = await htmlToPagePngs(external);
  try {
    assert.equal(second.ok, true, second.error);
    assert.ok(Date.now() - started < 8000);
  } finally {
    fs.rmSync(second.dir, { recursive: true, force: true });
  }
  const framed = `<!DOCTYPE html><html><body><div class="invoice-a4" style="width:794px;height:180px;background:#00aa00">page</div><iframe src="file:///etc/hosts"></iframe></body></html>`;
  const third = await htmlToPagePngs(framed);
  try {
    assert.equal(third.ok, true, third.error);
    assert.equal(pngHasRgb(fs.readFileSync(third.files[0]), 0, 170, 0, 12), true);
  } finally {
    fs.rmSync(third.dir, { recursive: true, force: true });
  }
});

test("a long document is one shot per page and an empty page is refused", { skip: BROWSER_SKIP, timeout: 180000 }, async () => {
  const blocks = Array.from({ length: 60 }, () => `<div style="width:794px;height:1123px;background:#2244aa">page</div>`).join("");
  const longDoc = `<!DOCTYPE html><html><head><style>html,body{margin:0}</style></head><body>${blocks}</body></html>`;
  const many = await htmlToPagePngs(longDoc, { maxPages: 100 });
  try {
    assert.equal(many.ok, true, many.error);
    assert.equal(many.files.length, 60);
  } finally {
    fs.rmSync(many.dir, { recursive: true, force: true });
  }
  const sheets = Array.from({ length: 250 }, (_, i) => `<div class="invoice-a4" style="width:794px;height:40px">${i}</div>`).join("");
  const huge = `<!DOCTYPE html><html><body>${sheets}</body></html>`;
  const boss = await htmlToPagePngs(huge, { superAdmin: true });
  try {
    assert.equal(boss.ok, false);
    assert.equal(boss.error, "This document has too many pages.");
  } finally {
    fs.rmSync(boss.dir, { recursive: true, force: true });
  }
  const empty = await htmlToPagePngs("<!DOCTYPE html><html><body></body></html>");
  try {
    assert.equal(empty.ok, false);
    assert.match(empty.error, /\[no-pages\]/);
  } finally {
    fs.rmSync(empty.dir, { recursive: true, force: true });
  }
});

