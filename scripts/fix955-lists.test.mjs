// Fix 955: a PC list drew the phone cards as well, hidden, one for every row (1,200 customers = 1,200 cards with their menus).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { rolldown } from "rolldown";
import { BROWSER_SKIP } from "./browser-available.mjs";

test("the phone cards are drawn on a phone only, and follow the width of the window", { skip: BROWSER_SKIP, timeout: 90_000 }, async (t) => {
  const folder = mkdtempSync(path.join(tmpdir(), "sjmr-fix955-lists-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const entry = path.join(folder, "entry.tsx");
  writeFileSync(entry, `import { createRoot } from "react-dom/client";
import { PhoneCards } from "@/components/phone-list";
const rows = Array.from({ length: 40 }, (_, i) => ({ id: String(i) }));
createRoot(document.getElementById("root")).render(<PhoneCards rows={rows} today="2026-12-30" empty="No records yet." spec={{ title: (r) => "Row " + r.id, amount: () => "1.00", party: () => "Party" }} />);`);
  const require = createRequire(import.meta.url);
  const bundle = await rolldown({
    input: entry,
    platform: "browser",
    transform: { jsx: "react-jsx" },
    resolve: { alias: { "@": path.resolve("src") } },
    plugins: [{ name: "react-from-app", resolveId(id) { if (/^(react|react-dom)(\/|$)/.test(id)) return require.resolve(id); } }],
  });
  const code = (await bundle.generate({ format: "iife" })).output[0].code;
  await bundle.close();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  await page.setContent('<main id="root"></main>');
  await page.addScriptTag({ content: code });
  const cards = page.locator("[data-phone-card]");
  await page.waitForTimeout(200);
  assert.equal(await cards.count(), 0);
  await page.setViewportSize({ width: 390, height: 900 });
  await cards.nth(39).waitFor();
  await page.setViewportSize({ width: 1366, height: 900 });
  await cards.first().waitFor({ state: "detached" });
});
