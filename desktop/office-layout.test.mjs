import assert from "node:assert/strict";
import { BROWSER_SKIP } from "../scripts/browser-available.mjs";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import react from "@vitejs/plugin-react";
import { chromium } from "playwright";
import { createServer } from "vite";

test("actions stay on one line and the office picker opens outside the row", { skip: BROWSER_SKIP }, async () => {
  const rows = fs.readFileSync("src/components/row-actions.tsx", "utf8");
  const menuAt = rows.indexOf("if (asMenu)");
  const menuReturn = rows.indexOf("return (", menuAt);
  const menuBranch = rows.slice(menuAt, rows.indexOf("return (", menuReturn + 8));
  assert.match(menuBranch, /flex-nowrap/);
  assert.match(rows, /inline-flex flex-row flex-nowrap items-center justify-end gap-1/);
  const office = fs.readFileSync("src/components/print-at-office.tsx", "utf8");
  assert.match(office, /createPortal/);
  assert.equal(office.includes("mt-2 grid"), false);
  assert.match(office, /Sent to \$\{res\.printer \|\| display\}/);
  assert.match(office, /addEventListener\("scroll", place, true\)/);
  assert.match(office, /closest\("\.sjmr-list"\)/);
  assert.match(office, /if \(open\) \{\s*setOpen\(false\);/s);
  assert.match(office, /Printing at office…/);
  assert.match(office, /<Alert /);
  const css = fs.readFileSync("src/styles.css", "utf8");
  assert.match(css, /\.sjmr-list \.is-actions \{[^}]*white-space: nowrap;/s);
  const columns = fs.readFileSync("src/components/column-layout.tsx", "utf8");
  assert.match(columns, /Drag a header divider to resize a column, or enter its width in screen points\./);
  assert.match(columns, /label="Width \(pt\)"/);
  assert.equal(columns.includes("The Actions column width is fixed"), false);

  const harness = path.join(process.cwd(), "desktop", "office-layout-harness.tsx");
  fs.writeFileSync(harness, `import { createRoot } from "react-dom/client";
import { PrintAtOfficeButton, resetOfficePrintOffer } from "@/components/print-at-office";
const offer = { enabled: true, buttonText: "Print at office", printers: [{ name: "CanonLAN", displayName: "CanonLAN" }, { name: "HP", displayName: "HP" }], defaultPrinter: "CanonLAN", defaultCopies: 1, maxCopies: 3, allowedKinds: ["invoice"], confirm: true };
resetOfficePrintOffer();
window.fetch = async (url) => {
  if (String(url).includes("remote-print")) return { ok: true, json: async () => ({ client: offer }) };
  return { ok: false, json: async () => null };
};
function App() {
  return <table className="sjmr-list"><tbody><tr id="row"><td id="cell" className="is-actions"><PrintAtOfficeButton kind="invoice" id="1" docNo="2026/86" /></td></tr></tbody></table>;
}
createRoot(document.getElementById("root")).render(<App />);
`);
  const server = await createServer({
    configFile: false,
    root: process.cwd(),
    plugins: [
      react(),
      {
        name: "office-layout-page",
        configureServer(viteServer) {
          viteServer.middlewares.use((req, res, next) => {
            if (req.url === "/__office-layout-test") {
              res.setHeader("content-type", "text/html; charset=utf-8");
              res.end(`<!DOCTYPE html><html><head><script type="module">
import RefreshRuntime from "/@react-refresh";
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshReg$ = () => {};
window.$RefreshSig$ = () => (type) => type;
window.__vite_plugin_react_preamble_installed__ = true;
</script></head><body><div id="root"></div><script type="module" src="/desktop/office-layout-harness.tsx"></script></body></html>`);
              return;
            }
            next();
          });
        },
      },
    ],
    resolve: { alias: { "@": path.join(process.cwd(), "src") } },
    server: { host: "127.0.0.1", port: 0 },
    logLevel: "error",
  });
  let browser;
  try {
    await server.listen();
    const address = server.httpServer.address();
    const port = typeof address === "object" && address ? address.port : 0;
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    page.on("pageerror", (err) => { console.error(String(err)); });
    await page.goto(`http://127.0.0.1:${port}/__office-layout-test`, { waitUntil: "networkidle" });
    await page.waitForSelector("#cell button", { timeout: 15000 });
    const before = await page.$eval("#row", (el) => Math.round(el.getBoundingClientRect().height));
    await page.click("#cell button");
    await page.waitForSelector("[role='dialog']", { timeout: 5000 });
    const after = await page.$eval("#row", (el) => Math.round(el.getBoundingClientRect().height));
    const inside = await page.$eval("#cell", (el) => Boolean(el.querySelector("[role='dialog']")));
    const parent = await page.$eval("[role='dialog']", (el) => el.parentElement && el.parentElement.tagName);
    assert.equal(after, before);
    assert.equal(inside, false);
    assert.equal(parent, "BODY");
  } finally {
    if (browser) await browser.close();
    await server.close();
    fs.rmSync(harness, { force: true });
  }
});
