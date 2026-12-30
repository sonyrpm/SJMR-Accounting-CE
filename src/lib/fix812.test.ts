import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { dayGroups, dayLabel, lockReason, quickButtonAllowed, quickStart } from "./petty-phone.ts";
import { clampDashboard, QUICK_ACTIONS, QUICK_LIMIT, SYSTEM_DASHBOARD, visibleQuick } from "./dashboard-layout.ts";
// Fix 812: phone (Android app) Petty cash screen and phone dashboard buttons. The rules are called here.
const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("Fix 812: entries are shown by day, newest first, with each day's net", () => {
  const rows = [
    { id: "a", date: "2026-12-07", kind: "PAID", amount: 60 },
    { id: "b", date: "2026-12-09", kind: "RECEIVED", amount: 500 },
    { id: "c", date: "2026-12-14", kind: "PAID", amount: 10.1 },
    { id: "d", date: "2026-12-14", kind: "PAID", amount: 20.15 },
  ];
  const days = dayGroups(rows);
  assert.deepEqual(days.map((d) => d.date), ["2026-12-14", "2026-12-09", "2026-12-07"]);
  assert.deepEqual(days[0].rows.map((r) => r.id), ["d", "c"], "newest entry of a day first");
  assert.equal(days[0].net, -30.25, "no float noise in the day total");
  assert.equal(days[1].net, 500);
  assert.equal(dayLabel("2026-12-14"), "Mon 14 Dec");
  assert.equal(dayLabel("not a date"), "not a date");
});

test("Fix 812: a locked entry says why, with the same rules as the PC Edit and Delete buttons", () => {
  assert.equal(lockReason({}, false), "", "a free entry can be edited and deleted");
  assert.equal(lockReason({}, true), "This month is posted and locked.");
  assert.equal(lockReason({ postId: "p1", jvNo: "JV-118" }, false), "Posted in JV-118. Undo the post to change it.");
  assert.equal(lockReason({ purchaseId: "pb1", billNumber: "1234" }, false), "Paid by purchase bill 1234. Open the bill to change it.");
  assert.equal(lockReason({ cohSentAt: "2026-12-18" }, false), "Sent to COH Excel.");
});

test("Fix 812 wiring: phone-only screen parts, the PC table stays, and ?tab=petty opens the Petty cash tab", () => {
  const screen = read("src/components/petty-cash.tsx");
  assert.match(screen, /data-petty-actionbar/);
  assert.match(screen, /phoneEntry\("PAID"\)/);
  assert.match(screen, /phoneEntry\("RECEIVED"\)/);
  assert.doesNotMatch(screen, /fixed bottom-20 right-4/, "the round + button is replaced by the Spent / Received bar");
  assert.match(screen, /\{!phone && tools\}/, "the PC keeps the tools above the sheet");
  assert.match(screen, /data-petty-table/, "the PC table is unchanged");
  assert.match(read("src/routes/_authed/expense-entry.tsx"), /s\.tab === "petty"/);
  assert.match(read("src/components/expense-entry.tsx"), /get\("tab"\) === "petty"\) setTab\("petty"\)/);
});

test("Fix 813: the phone's Spent and Received buttons are named apart from the Spent / Received filter", () => {
  const screen = read("src/components/petty-cash.tsx");
  assert.match(screen, /aria-label="Spent, new entry"[^>]*onClick=\{\(\) => phoneEntry\("PAID"\)\}/);
  assert.match(screen, /aria-label="Received, new entry"[^>]*onClick=\{\(\) => phoneEntry\("RECEIVED"\)\}/);
});

test("Fix 813: a Quick expense button on the phone opens the Spent form directly when no amounts per account are needed", () => {
  assert.deepEqual(quickStart({ rememberAmounts: true, items: [{ code: "9202", amount: 25, narration: " Diesel " }] }), { expense: "9202", amount: 25, description: "Diesel", lines: [] });
  assert.deepEqual(quickStart({ rememberAmounts: false, items: [{ code: "9202", amount: 25 }] }), { expense: "9202", amount: 0, description: "", lines: [] }, "a group that keeps no amounts leaves the amount to type");
  const two = quickStart({ rememberAmounts: true, items: [{ code: "9201", amount: 10.1 }, { code: "9202", amount: 20.15, narration: "Wash" }] });
  assert.equal(two?.amount, 30.25);
  assert.deepEqual(two?.lines, [{ code: "9201", amount: 10.1, calc: "" }, { code: "9202", amount: 20.15, calc: "", note: "Wash" }]);
  assert.equal(quickStart({ rememberAmounts: false, items: [{ code: "9201", amount: 0 }, { code: "9202", amount: 0 }] }), null, "several accounts without amounts still ask them in Split by expense");
  assert.equal(quickStart({ rememberAmounts: true, items: [{ code: "9201", amount: 5 }, { code: "9202", amount: 0 }] }), null);
  assert.equal(quickStart({ rememberAmounts: true, items: [] }), null);
  assert.match(read("src/components/petty-cash.tsx"), /const direct = phone \? quickStart\(group\) : null;/, "the PC keeps Split by expense");
});

test("Fix 813: Petty cash and Expense entry are ordinary dashboard quick buttons, up to 8 show, and only users who may open them see them", () => {
  assert.deepEqual(QUICK_ACTIONS.filter((a) => a.id === "petty_cash" || a.id === "expense_entry").map((a) => [a.id, a.label, a.to]),
    [["petty_cash", "Petty cash", "/expense-entry?tab=petty"], ["expense_entry", "Expense entry", "/expense-entry"]]);
  assert.equal(QUICK_LIMIT, 8);
  const old = clampDashboard({ version: 1, quickActions: ["new_invoice", "receipt", "purchase", "payment", "customer", "vendor"].map((id) => ({ id, visible: true })), widgets: [] });
  assert.deepEqual(visibleQuick(old).map((a) => a.id), ["new_invoice", "receipt", "purchase", "payment", "customer", "vendor", "petty_cash", "expense_entry"], "saved layouts get the two new ticks on, 8 in all");
  const off = clampDashboard({ ...old, quickActions: old.quickActions.map((a) => a.id === "petty_cash" ? { ...a, visible: false } : a) });
  assert.equal(off.quickActions.find((a) => a.id === "petty_cash")?.visible, false, "a tick turned off stays off");
  const many = clampDashboard({ ...SYSTEM_DASHBOARD, quickActions: SYSTEM_DASHBOARD.quickActions.map((a) => ({ ...a, visible: true })) });
  assert.equal(many.quickActions.filter((a) => a.visible).length, 8, "extra ticks above 8 are turned off");
  assert.equal(quickButtonAllowed("petty_cash", { expenseEntry: true, pettyCash: true }), true);
  assert.equal(quickButtonAllowed("petty_cash", { expenseEntry: true, pettyCash: false }), false);
  assert.equal(quickButtonAllowed("expense_entry", { expenseEntry: false, pettyCash: true }), false);
  assert.equal(quickButtonAllowed("new_invoice", { expenseEntry: false, pettyCash: false }), true, "other buttons keep their own rules");
  const dash = read("src/routes/_authed/index.tsx");
  assert.match(dash, /quickButtonAllowed\(action\.id, \{ expenseEntry: expenseOk, pettyCash: can\("pettyCash", "view"\) \}\)/);
  assert.match(dash, /const QUICK_BUTTON = "h-9 min-h-9 gap-1 px-2\.5 text-xs";/);
  assert.doesNotMatch(dash, /data-phone-quick/, "no separate big phone buttons");
  assert.match(read("src/routes/_authed/dashboard-settings.tsx"), /Up to \{QUICK_LIMIT\}\./);
});

test("Fix 816: every dashboard quick button has the same height", () => {
  const dash = read("src/routes/_authed/index.tsx");
  assert.match(dash, /const QUICK_BUTTON = "h-9 min-h-9 [^"]*";/, "a fixed height, not only a minimum");
  assert.match(dash, /className="flex flex-wrap items-center gap-1\.5" data-quick-bar=""/, "buttons are not stretched to the row height");
  const bar = dash.slice(dash.indexOf("data-quick-bar"), dash.indexOf("</Button>\n            </span>"));
  const buttons = bar.match(/<Button[^>]*>/g) ?? [];
  assert.equal(buttons.length, 3, "backup, link and refresh buttons");
  for (const b of buttons.slice(0, 2)) assert.match(b, /className=\{QUICK_BUTTON\}/, b);
  assert.match(bar, /className="h-9 min-h-9 w-9 px-0"/, "refresh button matches the quick buttons");
  assert.match(bar, /<a key=\{action\.id\} className="inline-flex"/);
});
