import assert from "node:assert/strict";
import { BROWSER_SKIP } from "./browser-available.mjs";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";

test("About, warning and confirmation panels retain their own width and stay inside small screens", { skip: BROWSER_SKIP, timeout: 30000 }, async () => {
  const css = fs.readFileSync(path.resolve(import.meta.dirname, "../src/styles.css"), "utf8");
  const guard = css.slice(css.indexOf("/* Dialog viewport safety"));
  const browser = await chromium.launch({ headless: true });
  try {
    for (const size of [{ width: 1366, height: 768 }, { width: 800, height: 450 }, { width: 390, height: 600 }]) {
      const page = await browser.newPage({ viewport: size });
      for (const content of ["About SJMR Accounting", "Discard unsaved changes and close?", "Check before saving"]) {
        await page.setContent(`<style>*{box-sizing:border-box}body{margin:0}.fixed{position:fixed}.inset-0{inset:0}.grid{display:grid}.place-items-center{place-items:center}.w-full{width:100%}.max-w-md{max-width:28rem}.panel{padding:16px;background:white}.actions{display:flex;justify-content:flex-end;gap:8px}${guard}</style><div class="fixed inset-0 grid place-items-center bg-ink/40 p-4"><div role="dialog" class="panel w-full max-w-md"><h2>${content}</h2><p>Details for this dialog.</p><div class="actions"><button>Cancel</button><button>Close</button></div></div></div>`);
        const box = await page.locator('[role="dialog"]').boundingBox();
        assert.ok(box.width <= 448 && box.width <= size.width - 24, `${content} width ${box.width}`);
        assert.ok(box.x >= 12 && box.x + box.width <= size.width - 12);
        assert.ok(box.height < 240, "Short messages must not acquire an unnecessary fixed height");
      }
      // A long panel still scrolls after removing only the overriding width rule.
      await page.locator('[role="dialog"] p').evaluate(el => { el.style.height = "1800px"; });
      const metrics = await page.locator('[role="dialog"]').evaluate(el => ({ height: el.clientHeight, scroll: el.scrollHeight, overflow: getComputedStyle(el).overflowY }));
      assert.ok(metrics.height <= size.height - 24 && metrics.scroll > metrics.height);
      assert.equal(metrics.overflow, "auto");
      await page.close();
    }
  } finally { await browser.close(); }
});
