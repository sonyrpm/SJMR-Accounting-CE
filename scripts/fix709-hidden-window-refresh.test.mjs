// Fix 709: a window that cannot be seen marks its lists old on every save but re-reads them only once, when it is shown again.
// A visible window refreshes exactly as before (Fix 694). Run with the same three windows, nine open lists and five save bursts.
import "./test-alias.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { EventEmitter } from "node:events";
import vm from "node:vm";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const { announceBooksChanged } = await import("../src/lib/books-changed.ts");
const { subscribeBooksChanged } = await import("../src/lib/books-changed-client.ts");

const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
globalThis.document = doc;
const setShown = (shown) => {
  doc.visibilityState = shown ? "visible" : "hidden";
  doc.dispatchEvent(new Event("visibilitychange"));
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function scenario(hidden) {
  const reads = { lists: 0, editor: 0 };
  const windows = [];
  for (let w = 0; w < 3; w++) {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: 0, gcTime: Infinity } } });
    const unsubs = [["receipts", "", "date"], ["customers"], ["dashboard-stats", "{}"]].map((key) =>
      new QueryObserver(client, { queryKey: [...key, w], queryFn: async () => { reads.lists += 1; return reads.lists; } }).subscribe(() => {}));
    unsubs.push(new QueryObserver(client, { queryKey: ["invoice", "inv-" + w], queryFn: async () => { reads.editor += 1; return 1; } }).subscribe(() => {}));
    windows.push({ client, unsubs, stop: subscribeBooksChanged(client) });
  }
  await wait(50);
  const startLists = reads.lists;
  if (hidden) setShown(false);
  for (let burst = 0; burst < 5; burst++) {
    announceBooksChanged("sales.saveReceipt");
    announceBooksChanged("sales.saveInvoice");
    await wait(650);
  }
  const whileHidden = reads.lists - startLists;
  const marked = windows.every(({ client }) => client.getQueryCache().findAll().filter((q) => q.queryKey[0] === "customers").every((q) => q.state.isInvalidated || !hidden));
  if (hidden) setShown(true);
  await wait(100);
  const total = reads.lists - startLists;
  for (const win of windows) { win.stop(); win.unsubs.forEach((u) => u()); win.client.clear(); }
  return { whileHidden, total, editor: reads.editor, marked };
}

test("visible windows refresh as before; hidden windows refresh once when shown", async () => {
  const before = await scenario(false);
  const after = await scenario(true);
  console.log("visible (as before):", JSON.stringify(before), "hidden then shown:", JSON.stringify(after));
  assert.equal(before.total, 45, "3 windows x 3 lists x 5 bursts, as Fix 694");
  assert.equal(after.whileHidden, 0, "nothing re-read while no one can see the window");
  assert.ok(after.marked, "but the lists are marked old at once");
  assert.equal(after.total, 9, "every open list re-reads once when shown");
  assert.equal(before.editor, 3);
  assert.equal(after.editor, 3, "documents being edited are never touched");
});

test("wiring", () => {
  const client = read("src/lib/books-changed-client.ts");
  assert.match(client, /Fix 709/);
  assert.match(client, /void client\.invalidateQueries\(\{ predicate, refetchType: "none" \}\);/);
  assert.match(client, /document\.addEventListener\("visibilitychange", listener\)/);
  assert.match(read("src/components/app-shell.tsx"), /useBooksChangedRefresh\(\);/);
});

test("the actual desktop notification defers changes while Chromium still reports visible", async () => {
  let office;
  const ipc = new EventEmitter();
  vm.runInNewContext(read("desktop/preload.cjs"), {
    process: { argv: ["--sjmr-main-window"] }, document: doc,
    require: () => ({ ipcRenderer: ipc, contextBridge: { exposeInMainWorld: (_name, api) => { office = api; } } }),
  });
  const contents = Object.assign(new EventEmitter(), {
    setBackgroundThrottling(value) { assert.equal(value, false); }, setWindowOpenHandler() {}, isDestroyed: () => false,
    send(name, data) { ipc.emit(name, {}, data); },
  });
  let minimized = false;
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, isVisible: () => true, isMinimized: () => minimized, webContents: contents,
  });
  const source = read("desktop/electron-main.cjs");
  vm.runInNewContext(source.slice(source.indexOf("function attachWebGuards"), source.indexOf("function closeDocWindows")) +
    "\nattachWebGuards(win, 'main');", { win, armCloseGuard() {} });
  globalThis.window = Object.assign(new EventTarget(), { sjmrOffice: office });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, gcTime: Infinity } } });
  let reads = 0;
  const unsubscribe = new QueryObserver(client, { queryKey: ["customers"], queryFn: async () => ++reads }).subscribe(() => {});
  const stop = subscribeBooksChanged(client);
  try {
    await wait(50);
    minimized = true;
    win.emit("minimize");
    assert.equal(doc.visibilityState, "visible");
    announceBooksChanged("sales.saveReceipt");
    await wait(600);
    assert.equal(reads, 1);
    assert.equal(client.getQueryState(["customers"]).isInvalidated, true);
    minimized = false;
    win.emit("restore");
    await wait(100);
    assert.equal(reads, 2);
  } finally {
    stop();
    unsubscribe();
    client.clear();
    delete globalThis.window;
  }
});
