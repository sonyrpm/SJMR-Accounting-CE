import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";
import * as partyDetails from "../src/lib/party-details.ts";
import * as partyCode from "../src/lib/party-code.ts";
import * as listSearch from "../src/lib/list-search.ts";

const root = path.resolve(import.meta.dirname, "..");
const compile = file => ts.transpileModule(fs.readFileSync(path.join(root, file), "utf8"), {
  fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function page(file, search, allowed, saveImpl) {
  let route, cursor = 0, effects = [], canAdd = allowed;
  const state = [];
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
      return [state[i], value => { state[i] = typeof value === "function" ? value(state[i]) : value; }];
    },
    useRef(initial) {
      const i = cursor++;
      return state[i] ??= { current: initial };
    },
    useEffect(fn) { effects.push(fn); },
    useMemo: (make) => make(),
    useCallback: (fn) => fn,
  };
  const exports = {};
  vm.runInNewContext(compile(file), {
    exports,
    require(name) {
      if (name === "react") return react;
      if (name === "@/lib/server/masters" && saveImpl) return { saveCustomer: saveImpl, saveSupplier: saveImpl };
      if (name === "@/lib/party-details") return partyDetails;
      if (name === "@/lib/server/ledger") return { listAccounts: async () => [], listMoneyAccounts: async () => [] };
      if (name === "react/jsx-runtime") return jsx;
      if (name === "@tanstack/react-router") return {
        Link: "a",
        createFileRoute: () => config => {
          route = { ...config, useSearch: () => config.validateSearch(search) };
          return route;
        },
      };
      if (name === "@tanstack/react-query") return { useQuery: () => ({ data: [], refetch() {} }) };
      if (name === "@/lib/use-app") return { useApp: () => ({ can: (_module, action) => action !== "add" || canAdd, settings: {}, staff: { role: "ADMIN" } }) };
      if (name === "@/lib/tax/party-tax") return { packFeatures: () => ({ taxIdLabel: "TRN" }) };
      if (name === "@/lib/tax/meta") return { normalizeRegime: () => "AE" };
      if (name === "@/lib/party-code") return partyCode;
      if (name === "@/lib/list-search") return listSearch;
      if (name === "@/lib/whatsapp-text") return { whatsappCountry: () => ({ code: "971", local: null, example: "971501234567", placeholder: "97150XXXXXXX" }) };
      if (name === "@/lib/server/places") return { listPlaces: async () => [] };
      if (name === "@/lib/ui-prefs") return { childSearchFlag: value => String(value) === "1" ? "1" : undefined };
      return new Proxy({}, { get: (_target, key) => String(key).toLowerCase() });
    },
  });
  return {
    route,
    allow(value) { canAdd = value; },
    render() {
      cursor = 0; effects = [];
      const tree = route.component();
      for (const effect of effects) effect();
      return tree;
    },
  };
}

for (const file of ["customers", "vendors"]) {
  test(`${file}: repeated Save clicks post once and failed saves restore the controls`, async () => {
    let calls = 0, reject;
    const pending = new Promise((_resolve, r) => { reject = r; });
    const form = page(`src/routes/_authed/${file}.tsx`, { create: "1", name: "New party" }, true, () => { calls++; return pending; });
    form.render();
    const save = nodes(form.render()).find(n => n.type === "button" && text(n) === "Save");
    const first = save.props.onClick(); await save.props.onClick();
    assert.equal(calls, 1);
    let tree = form.render();
    assert.ok(nodes(tree).some(n => n.type === "button" && text(n) === "Saving…" && n.props.disabled));
    reject(Error("Save unavailable")); await first;
    tree = form.render();
    assert.ok(nodes(tree).some(n => n.type === "alert" && /Save unavailable|Save failed|Failed/.test(text(n))));
    assert.ok(nodes(tree).some(n => n.type === "button" && text(n) === "Save" && !n.props.disabled));
  });
}

for (const file of ["customers", "vendors", "inventory"]) {
  test(`${file}: creation pre-fills the typed name and never bypasses Add permission`, () => {
    const opened = page(`src/routes/_authed/${file}.tsx`, { create: "1", name: "New & Sons / دبي", child: "1" }, true);
    opened.render();
    const tree = opened.render();
    assert.ok(nodes(tree).some(n => n.type === "input" && n.props.value === "New & Sons / دبي"));
    assert.equal(opened.route.validateSearch({ child: "1" }).child, "1");
    const denied = page(`src/routes/_authed/${file}.tsx`, { create: "1", name: "Denied" }, false);
    denied.render();
    assert.ok(!nodes(denied.render()).some(n => n.type === "input" && n.props.value === "Denied"));
  });
}

function nodes(value) {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!value || typeof value !== "object") return [];
  return [value, ...nodes(value.props?.children), ...nodes(value.props?.footer)];
}
function text(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(text).join("");
  return text(value?.props?.children || "");
}

for (const [file, title] of [["customers", "New customer"], ["vendors", "New vendor"]]) {
  test(`${file}: quick-action search opens the blank creation dialog and respects Add permission`, () => {
    const rel = `src/routes/_authed/${file}.tsx`;
    const opened = page(rel, { create: "1" }, true);
    opened.render();
    let tree = opened.render();
    assert.ok(nodes(tree).some(n => (n.type === "h2" && text(n) === title || n.type === "formdialog" && n.props.title === title)));
    assert.ok(nodes(tree).filter(n => n.type === "input").every(n => !n.props.value));
    nodes(tree).find(n => n.type === "button" && text(n) === "Cancel").props.onClick();
    tree = opened.render();
    assert.ok(!nodes(tree).some(n => (n.type === "h2" && text(n) === title || n.type === "formdialog" && n.props.title === title)), "closing does not reopen on polling/render");
    for (const query of [{}, { create: "0" }, { create: "yes" }]) {
      const list = page(rel, query, true); list.render();
      assert.ok(!nodes(list.render()).some(n => (n.type === "h2" && text(n) === title || n.type === "formdialog" && n.props.title === title)));
    }
    const denied = page(rel, { create: "1" }, false); denied.render();
    assert.ok(!nodes(denied.render()).some(n => (n.type === "h2" && text(n) === title || n.type === "formdialog" && n.props.title === title)));
    denied.allow(true); denied.render();
    assert.ok(nodes(denied.render()).some(n => (n.type === "h2" && text(n) === title || n.type === "formdialog" && n.props.title === title)), "waits for permissions to load");
  });
}

test("dashboard quick actions target creation, with payment using the existing new-window path", () => {
  const exports = {};
  vm.runInNewContext(compile("src/lib/dashboard-layout.ts"), { exports, require: () => ({ cleanDays: () => 30 }) });
  const byId = Object.fromEntries(exports.QUICK_ACTIONS.map(action => [action.id, action]));
  assert.equal(byId.payment.to, "/vendor-payments/new");
  assert.equal(byId.payment.fresh, true);
  assert.equal(byId.customer.to, "/customers?create=1");
  assert.equal(byId.vendor.to, "/vendors?create=1");
});

test("dashboard backup shortcuts start the backup and do not open the Backup page", () => {
  const src = fs.readFileSync(path.join(root, "src/routes/_authed/index.tsx"), "utf8");
  const start = src.indexOf("const backup = action.id");
  const block = src.slice(start, src.indexOf("return (", start));
  assert.ok(start > 0 && block.length > 0);
  assert.match(src, /startDashboardBackup\(false, settings\?\.backup_folder/);
  assert.doesNotMatch(src, /cloud_backup/, "Community Edition: no Cloud Backup shortcut");
  assert.match(src, /saveBackupToVault\(undefined, pw \|\| undefined, backupFolder, cloud\)/);
  assert.doesNotMatch(block, /href/);
});

