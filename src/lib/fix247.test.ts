// Header bar (Owner 2026-11-03, design 1): company name in the window title, screen path on the left of the bar, user chip on the right.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { initialsOf, pagePath, windowTitle } from "@/lib/page-path";

const groups = [
  { title: "Dashboard", single: true, items: [{ name: "Dashboard", href: "/" }] },
  { title: "Sales", items: [{ name: "Tax Invoices", href: "/invoices" }, { name: "Receipts", href: "/receipts" }] },
  { title: "Reports", items: [{ name: "Reports & VAT", href: "/reports" }, { name: "Report Detail", href: "/reports/detail" }] },
];

test("the screen path: group then screen, the dashboard reads Overview, a detail page keeps its list, an unknown path shows nothing", () => {
  assert.deepEqual(pagePath(groups, "/"), ["Overview", "Dashboard"]);
  assert.deepEqual(pagePath(groups, "/invoices"), ["Sales", "Tax Invoices"]);
  assert.deepEqual(pagePath(groups, "/invoices/abc-123"), ["Sales", "Tax Invoices"]);
  assert.deepEqual(pagePath(groups, "/reports/detail/x"), ["Reports", "Report Detail"], "the longest matching address wins");
  assert.equal(pagePath(groups, "/invoicesx"), null, "a different word is not a match");
  assert.equal(pagePath(groups, "/nowhere"), null);
});

test("the window title: company first, then the program name; no company = the program name", () => {
  assert.equal(windowTitle("EXAMPLE WATER -TEST", "SJMR Accounting"), "EXAMPLE WATER -TEST - SJMR Accounting");
  assert.equal(windowTitle("  ", "SJMR Accounting"), "SJMR Accounting");
  assert.equal(windowTitle("", ""), "SJMR Accounting");
});

test("initials of the user chip", () => {
  assert.equal(initialsOf("admin"), "AD");
  assert.equal(initialsOf("Sam Jones"), "SJ");
  assert.equal(initialsOf("a b c"), "AC");
  assert.equal(initialsOf(""), "?");
});

test("the shell: no logo or program name in the header bar, path on the left, chip with a sign-out menu, title kept after route changes", () => {
  const shell = fs.readFileSync(new URL("../components/app-shell.tsx", import.meta.url), "utf8");
  const header = shell.slice(shell.indexOf('<header className="no-print sticky top-0 z-30'), shell.indexOf("</header>"));
  assert.doesNotMatch(header, /logoSrc|\{appName\}/, "the old logo and program name are gone from the bar");
  assert.match(header, /pagePath|crumb/);
  assert.match(header, /aria-label="Open screen"/);
  assert.match(header, /<BooksUserButton[\s\S]*role=\{String\(staff\?\.role \|\| ""\)\}/);
  assert.match(shell, /document\.title = wanted/);
  assert.match(shell, /new MutationObserver/);
  assert.match(shell, /role="menuitem"[\s\S]*Sign out/);
  assert.match(shell, /pagePath\(groups\.map\(.*name: navName\(item\).*\), pathname\)/);
});
