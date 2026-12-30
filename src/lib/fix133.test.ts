import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_PINS, effectivePins, groupOfPath, MAX_PINS, normalizePins, pinsKey, readPins, searchNav, togglePin, writePins } from "./nav-menu.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const shell = readFileSync(join(ROOT, "src/components/app-shell.tsx"), "utf8");

const GROUPS = [
  { title: "Dashboard", items: [{ name: "Dashboard", href: "/" }] },
  { title: "Sales", items: [{ name: "Tax Invoices", href: "/invoices" }, { name: "Receipts", href: "/receipts" }] },
  { title: "Banking", items: [{ name: "Bank Accounts", href: "/cash-assets/bank" }, { name: "Cash", href: "/cash-assets/cash" }] },
  { title: "Accounting", items: [{ name: "Fixed Assets", href: "/cash-assets/asset" }, { name: "Chart of Accounts", href: "/accounts" }] },
  { title: "Payroll", items: [{ name: "Payroll Runs", href: "/payroll" }, { name: "Salary Payments", href: "/employee-payments" }] },
];

test("pins: only allowed screens, no repeats, at most six, defaults until the user saves their own", () => {
  const allowed = new Set(["/invoices", "/receipts", "/customers", "/purchases", "/pdc", "/jobs", "/accounts", "/journals"]);
  assert.deepEqual(normalizePins(["/invoices", "/invoices", "/gone", "/pdc", 5, null], allowed), ["/invoices", "/pdc"]);
  assert.equal(normalizePins(["/invoices", "/receipts", "/customers", "/purchases", "/pdc", "/jobs", "/accounts"], allowed).length, MAX_PINS);
  assert.deepEqual(effectivePins(null, allowed), DEFAULT_PINS);
  assert.deepEqual(effectivePins([], allowed), [], "an empty saved row stays empty (the user removed everything)");
  assert.deepEqual(effectivePins(null, new Set(["/invoices"])), ["/invoices"], "a screen the user may not open is not pinned");
  assert.equal(normalizePins("nope", allowed).length, 0);
});

test("toggle: pin, unpin, and the seventh pin is refused without changing the row", () => {
  let pins: string[] = [];
  for (const h of ["/a", "/b", "/c", "/d", "/e", "/f"]) pins = togglePin(pins, h).pins;
  assert.equal(pins.length, MAX_PINS);
  const seventh = togglePin(pins, "/g");
  assert.equal(seventh.refused, true);
  assert.deepEqual(seventh.pins, pins);
  const un = togglePin(pins, "/c");
  assert.equal(un.refused, false);
  assert.deepEqual(un.pins, ["/a", "/b", "/d", "/e", "/f"]);
});

test("storage: saved per user, damaged or blocked storage never throws", () => {
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  assert.equal(readPins(store, pinsKey("u1")), null);
  writePins(store, pinsKey("u1"), ["/invoices"]);
  assert.deepEqual(readPins(store, pinsKey("u1")), ["/invoices"]);
  assert.equal(readPins(store, pinsKey("u2")), null, "another user has their own row");
  mem.set(pinsKey("bad"), "{not json");
  assert.equal(readPins(store, pinsKey("bad")), null);
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.equal(readPins(broken, "k"), null);
  assert.doesNotThrow(() => writePins(broken, "k", ["/a"]));
});

test("search: every word must match, names that start with the text come first, group names count", () => {
  const items = GROUPS.flatMap((g) => g.items.map((i) => ({ ...i, group: g.title })));
  assert.deepEqual(searchNav(items, "pay").map((x) => x.name), ["Payroll Runs", "Salary Payments"]);
  assert.deepEqual(searchNav(items, "bank").map((x) => x.name), ["Bank Accounts", "Cash"], "name match first, then the rest of the Banking group");
  assert.deepEqual(searchNav(items, "fixed asset").map((x) => x.name), ["Fixed Assets"]);
  assert.deepEqual(searchNav([{ href: "/receipts/new", name: "New receipt", group: "Sales" }], "collect payment").map(item => item.href), ["/receipts/new"]);
  assert.deepEqual(searchNav(items, "  "), []);
  assert.deepEqual(searchNav(items, "zzzz"), []);
});

test("the group of the open screen: the longest address wins (/cash-assets/asset is Accounting, /cash-assets/bank is Banking)", () => {
  assert.equal(groupOfPath(GROUPS, "/invoices/123"), "Sales");
  assert.equal(groupOfPath(GROUPS, "/cash-assets/bank"), "Banking");
  assert.equal(groupOfPath(GROUPS, "/cash-assets/asset"), "Accounting");
  assert.equal(groupOfPath(GROUPS, "/"), "Dashboard");
  assert.equal(groupOfPath(GROUPS, "/unknown"), undefined);
});

const BEFORE = ["/", "/accounts", "/advances", "/backup", "/barcode", "/cash-assets/asset", "/cash-assets/bank", "/cash-assets/cash", "/cash-assets/loan", "/cheque-templates", "/companies", "/credit-notes", "/customers", "/debit-notes", "/delivery-notes", "/employee-payments", "/employees", "/business-health", "/gst-returns", "/inventory", "/inventory-adjustments", "/invoice-design", "/invoices", "/jobs", "/journals", "/logs", "/payroll", "/pdc", "/pos", "/print-cheque", "/proformas", "/purchase-orders", "/purchases", "/quotations", "/receipts", "/reports", "/settings", "/shortcuts", "/timesheets", "/users", "/vendor-payments", "/vendors", "/year-end"];

test("the regrouped menu preserves existing screens and includes dedicated Expense Entry", () => {
  const now = [...new Set([...shell.matchAll(/href: "([^"]+)"/g)].map((m) => m[1]))].sort();
  assert.deepEqual(now, [...BEFORE.filter(href => href !== "/cheque-templates"), "/expense-entry", "/e-invoicing", "/manufacturing", "/supplier-einvoices", "/network", "/bank-reconciliation", "/price-lists", "/repeat-invoices", "/payment-reminders", "/staff-benefits"].sort());
});

test("wiring: the shell draws the new menu for desktop and phone, with Ctrl+K only on the desktop menu, and permissions still filter every screen", () => {
  assert.match(shell, /<NavMenu groups=\{visibleGroups\} canCreateReceipt=\{can\("receipts", "add"\)\} pathname=\{inSettings \? "\/settings" : pathname\} label=\{navName\} userId=\{staff\?\.user_id \|\| staff\?\.id\} hotkey \/>/);
  assert.match(shell, /<NavMenu groups=\{visibleGroups\}[^>]*onNavigate=\{\(\) => setOpen\(false\)\}/);
  assert.match(shell, /items: g\.items\.filter\(showItem\)/);
  for (const title of ["Sales", "Purchases", "Parties", "Inventory", "Banking", "Accounting", "Payroll", "Reports", "Administration"]) {
    assert.match(shell, new RegExp(`title: "${title.replace("&", "\\&")}"`));
  }
  assert.doesNotMatch(shell, /title: "Developer"/);
  const menu = readFileSync(join(ROOT, "src/components/nav-menu.tsx"), "utf8");
  assert.match(menu, /Ctrl K/);
  assert.match(menu, /aria-expanded/);
});
