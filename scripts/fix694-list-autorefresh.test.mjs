// Fix 694: lists refresh automatically after saving. Every successful saving action announces "the books changed" from the one place all
// actions pass through (local-fn.ts); every open window (this one and the child windows forms open in) marks its loaded lists, balances,
// ledgers and dashboard figures as old and re-reads the ones on screen, once per burst of saves. Open document editors keep their own copy.
import "./test-alias.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

const root = path.resolve(import.meta.dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const { isBooksWrite, shouldRefreshQuery, createRefreshScheduler, announceBooksChanged, listenBooksChanged, BOOKS_CHANGED } = await import("../src/lib/books-changed.ts");
const { subscribeBooksChanged } = await import("../src/lib/books-changed-client.ts");

function fakeTimers() {
  let t = 0;
  let next = 1;
  const pending = new Map();
  return {
    timers: { now: () => t, set: (fn, ms) => { const id = next++; pending.set(id, { at: t + ms, fn }); return id; }, clear: (id) => { pending.delete(id); } },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        t = due[1].at;
        due[1].fn();
      }
      t = end;
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

test("every saving action of the voucher, invoice and bill groups is covered, not only the ones listed above", () => {
  const groups = ["sales", "purchases", "quotes", "ledger", "payroll", "pdc", "pos"];
  const names = [];
  for (const group of groups) {
    const src = read("src/lib/server/" + group + ".ts");
    for (const m of src.matchAll(/createServerFn\(\{([^}]*)\}\)/g)) {
      if (!/method:\s*"POST"/.test(m[1])) continue;
      const n = /name:\s*"([^"]+)"/.exec(m[1]);
      if (n) names.push(n[1]);
    }
  }
  assert.ok(names.length > 40, "found " + names.length);
  const missed = names.filter((n) => !isBooksWrite(n, "POST"));
  assert.deepEqual(missed, [], "POST actions in the document groups that would not refresh the lists");
});

test("only open document editors and screen settings are left alone", () => {
  for (const key of [["invoices", "", "date", "desc", "all"], ["receipts"], ["vp", "", "date", "desc", ""], ["customers"], ["vendors"], ["coa"], ["cash-ledger", "1000"], ["dashboard-stats", "{}"],
    ["unpaid-sales", 1], ["journals"], ["items"], ["credit-notes"], ["debit-notes"], ["pdc"], ["emp-payments"], ["advances"], ["purchases"], ["customer-history"]])
    assert.equal(shouldRefreshQuery(key), true, JSON.stringify(key));
  for (const key of [["invoice", "a"], ["receipt", "a"], ["vp", "pay-1"], ["journal", "a"], ["credit-note", "a"], ["me"], ["print", "invoice", "a"], ["dashboard-layout"], [], [42]])
    assert.equal(shouldRefreshQuery(key), false, JSON.stringify(key));
});

test("a burst of saves gives one refresh, and a long burst still refreshes now and then", () => {
  const { timers, advance } = fakeTimers();
  let runs = 0;
  const s = createRefreshScheduler(() => { runs += 1; }, { delay: 400, maxWait: 2500, timers });
  for (let i = 0; i < 5; i += 1) { s.signal(); advance(100); }
  assert.equal(runs, 0);
  assert.equal(s.pending(), true);
  advance(400);
  assert.equal(runs, 1);
  assert.equal(s.pending(), false);
  // a save every 300 ms for 10 s (a POS shift): never quiet for 400 ms, but refreshed at least every 2.5 s
  runs = 0;
  for (let i = 0; i < 34; i += 1) { s.signal(); advance(300); }
  advance(400);
  assert.ok(runs >= 3 && runs <= 6, "runs " + runs);
  s.signal();
  s.cancel();
  advance(5000);
  assert.equal(s.pending(), false);
});

test("the announcement reaches this window and other windows, and a read-only action says nothing", async () => {
  let heard = 0;
  const stop = listenBooksChanged(() => { heard += 1; });
  announceBooksChanged("sales.saveReceipt");
  for (let i = 0; i < 250 && heard < 1; i += 1) await flush(); // a busy computer delivers the message later
  assert.ok(heard >= 1, "BroadcastChannel reaches a second window");
  const before = heard;
  announceBooksChanged("masters.previewMastersImport");
  announceBooksChanged("sales.getInvoice", "GET");
  await flush();
  assert.equal(heard, before);
  stop();
  announceBooksChanged("sales.saveReceipt");
  await flush();
  assert.equal(heard, before, "stopped listeners hear nothing");
  assert.equal(BOOKS_CHANGED, "sjmr-books-changed");
});

test("after a save, an open list re-reads, an unopened list is marked old, and an open editor is not touched", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: 0, gcTime: Infinity } } });
  const calls = { receipts: 0, customers: 0, dashboard: 0, invoice: 0, closed: 0 };
  const watch = (key, name) => new QueryObserver(client, { queryKey: key, queryFn: async () => { calls[name] += 1; return calls[name]; } }).subscribe(() => {});
  const unsubs = [
    watch(["receipts", "", "date", "desc", "all"], "receipts"),
    watch(["customers"], "customers"),
    watch(["dashboard-stats", "{}"], "dashboard"),
    watch(["invoice", "inv-1"], "invoice"),
  ];
  await client.prefetchQuery({ queryKey: ["vendors"], queryFn: async () => { calls.closed += 1; return 1; } });
  await flush();
  assert.deepEqual(calls, { receipts: 1, customers: 1, dashboard: 1, invoice: 1, closed: 1 });
  const stop = subscribeBooksChanged(client);
  announceBooksChanged("sales.saveReceipt");
  announceBooksChanged("sales.saveReceipt");
  announceBooksChanged("purchases.saveVendorPayment");
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.equal(calls.receipts, 2, "open voucher list reads again once");
  assert.equal(calls.customers, 2, "customer list with balances reads again");
  assert.equal(calls.dashboard, 2, "dashboard figures read again");
  assert.equal(calls.invoice, 1, "the document being edited keeps its own copy");
  assert.equal(calls.closed, 1, "a list that is not open is not read in the background");
  assert.equal(client.getQueryState(["vendors"])?.isInvalidated, true, "but it reads again the next time it is opened");
  stop();
  announceBooksChanged("sales.saveReceipt");
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(calls.receipts, 2, "no refresh after the screen is closed");
  unsubs.forEach((u) => u());
  client.clear();
});

test("the one central place and the windows are wired", () => {
  const local = read("src/lib/local-fn.ts");
  const calls = local.match(/announceBooksChanged\(info\.name, info\.method\)/g) || [];
  assert.equal(calls.length, 2, "both the main-PC path and this-window path announce");
  assert.match(local, /import \{ announceBooksChanged \} from "@\/lib\/books-changed"/);
  assert.match(read("src/components/app-shell.tsx"), /useBooksChangedRefresh\(\);/);
  assert.match(read("src/components/next-doc-hint.tsx"), /useBooksChangedTick\(\)/);
});
