// Tests that open a real browser (Playwright Chromium) need the browser on this computer. Where it is not installed
// (for example a sandbox with no download), those tests are skipped with this reason instead of failing. On GitHub and on
// a developer PC with `npx playwright install chromium` they run as usual. Nothing else is skipped.
/** @type {string | false} */
let reason = false;
try {
  const { chromium } = await import("playwright");
  try {
    const browser = await chromium.launch({ headless: true, timeout: 20000 });
    await browser.close();
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    reason = /Executable doesn't exist|playwright install|ENOENT/i.test(text) ? "Chromium is not installed here (npx playwright install chromium)" : false;
  }
} catch {
  reason = "Playwright is not installed";
}

/** false when a browser can be opened, otherwise the reason the browser tests are skipped. */
export const BROWSER_SKIP = reason;
