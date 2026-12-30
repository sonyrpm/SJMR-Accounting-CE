import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";

function form(mode, { historyError = false } = {}) {
  const workspace = { today: "2026-10-15", defaultAuthority: "6015", canPost: true, canManage: true, settlements: [], payments: [], adjustments: [], authorities: [{ id: "fta", code: "6015", name: "Federal Tax Authority - Payable" }], funds: [{ id: "cash", code: "1002", name: "Cash" }], balances: [{ code: "6015", amount: 84.63 }] };
  const history = { rows: [{ id: "legacy", entryNo: 209, date: "2026-02-01", authority: 84.63, source: "Manual", linked: "", isClosing: true }], token: "old" };
  const preview = { report: { a5: 1630.88, a6: 1152.52, a7: 478.36, company: {} }, outputGl: 1211.45, inputGl: 817.72, warnings: ["VAT201 does not reconcile with the period ledger"], blockers: [], lines: [], snapshot: "preview" };
  let cursor = 0, pending = [], changed = false;
  const hooks = [], calls = [], queries = [];
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = typeof initial === "function" ? initial() : initial;
      return [hooks[i], value => { const next = typeof value === "function" ? value(hooks[i]) : value; if (!Object.is(next, hooks[i])) { hooks[i] = next; changed = true; } }];
    },
    useEffect(fn, deps) {
      const i = cursor++, old = hooks[i]; hooks[i] = deps;
      if (!old || !deps || deps.some((d, j) => !Object.is(d, old[j]))) pending.push(fn);
    },
  };
  const exports = {};
  const source = fs.readFileSync(path.resolve(import.meta.dirname, "../src/components/vat-submission-actions.tsx"), "utf8") + "\nexport { TaxReturnForm };";
  const code = ts.transpileModule(source, { fileName: "vat.tsx", compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInNewContext(code, { exports, Number, Math, console, require(name) {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return jsx;
    if (name === "@tanstack/react-query") return {
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
      useQuery(config) {
        queries.push(config);
        const key = config.queryKey[0];
        return { data: key === "tax-return-workspace" ? workspace : key === "tax-return-preview" ? preview : historyError ? undefined : history, isError: key === "tax-return-history" && historyError, isPending: false, isFetching: false, refetch: async () => {}, error: Error("History unavailable") };
      },
    };
    if (name === "@/lib/server/tax-settlement") return new Proxy({}, { get: (_t, method) => async data => { calls.push({ method, data: data?.data }); return { id: "posted", journalId: "journal" }; } });
    if (name === "@/lib/utils") return { formatCurrency: n => String(n), formatDate: n => String(n) };
    if (name === "@/lib/ids") return { nid: () => "request-test-123" };
    if (name === "@/lib/tax/uae-only") return { uaeReportCurrency: () => "AED" };
    return new Proxy({}, { get: (_t, key) => String(key).toLowerCase() });
  } });
  return { calls, queries, render() {
    let tree;
    for (let i = 0; i < 10; i++) {
      cursor = 0; pending = []; changed = false;
      tree = exports.TaxReturnForm({ mode, from: "2026-02-01", to: "2026-04-30", close() {} });
      for (const fn of pending) fn();
      if (!changed) return tree;
    }
    throw Error("Component did not settle");
  } };
}
function nodes(value) {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!value || typeof value !== "object") return [];
  return [value, ...nodes(value.props?.children)];
}
function text(value) {
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(text).join("");
  return text(value?.props?.children || "");
}
const select = (tree, label) => nodes(tree).find(n => n.type === "select" && n.props["aria-label"] === label);
const input = (tree, label) => nodes(nodes(tree).find(n => n.type === "field" && n.props.label === label)).find(n => n.type === "input");

test("historical Entry 209 appears in the payment selector and posts directly without a return record or review checkbox", async () => {
  const f = form("payment"); let tree = f.render();
  assert.ok(nodes(select(tree, "Submitted return")).some(n => n.type === "option" && text(n).includes("Historical entry 209")));
  select(tree, "Submitted return").props.onChange({ target: { value: "history:legacy" } });
  select(tree, "Pay from cash / bank account").props.onChange({ target: { value: "1002" } });
  input(tree, "EmaraTax payment / bank transfer reference").props.onChange({ target: { value: "BANK-84.63" } });
  input(tree, "Payment / journal date").props.onChange({ target: { value: "2026-02-15" } });
  tree = f.render();
  assert.equal(nodes(tree).find(n => n.type === "button" && n.props.type === "submit").props.disabled, false);
  assert.ok(!nodes(tree).some(n => n.type === "input" && n.props.type === "checkbox"));
  nodes(tree).find(n => n.type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(resolve => setTimeout(resolve, 0));
  const call = f.calls[0]; assert.equal(call.method, "postTaxReturnPayment");
  assert.equal(call.data.settlementId, ""); assert.equal(call.data.historicalJournalId, "legacy");
  assert.equal(call.data.amount, 84.63); assert.equal(call.data.date, "2026-02-15"); assert.equal(call.data.accountCode, "1002");
});

test("failed optional history lookup does not disable a direct payment", () => {
  const f = form("payment", { historyError: true }); let tree = f.render();
  select(tree, "Pay from cash / bank account").props.onChange({ target: { value: "1002" } });
  tree = f.render();
  assert.equal(nodes(tree).find(n => n.type === "button" && n.props.type === "submit").props.disabled, false);
});

test("submission warnings do not disable Post journal and historical review is not requested on open", async () => {
  const f = form("submission"); const tree = f.render();
  assert.equal(nodes(tree).find(n => n.type === "button" && n.props.type === "submit").props.disabled, false);
  assert.ok(!nodes(tree).some(n => n.type === "input" && n.props.type === "checkbox"));
  assert.ok(f.queries.filter(q => q.queryKey[0] === "tax-return-history").every(q => !q.enabled));
  nodes(tree).find(n => n.type === "form").props.onSubmit({ preventDefault() {} });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(f.calls[0].method, "postTaxReturnSubmission"); assert.equal(f.calls[0].data.confirmed, true);
});
