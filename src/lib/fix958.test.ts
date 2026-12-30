// Fix 958: the tax return of a General company: periods, boxes, setup messages, journal and the books check, without a database.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { notInPayBox, returnJournal, returnPack, returnSourceValue, returnSums, sentStatus, type ReturnAccount, type ReturnInput } from "./general-return.ts";
import { buildGeneralTaxReport, type GenLine, type GenRegisterRow } from "./general-tax-report.ts";
import { applyPattern, formChanges, formOfDraft, formPayload, formProblems, formSummaries, newReturn, returnBoxes, draftTextOf, generalDraftOf, newRate, sameSetup, type TaxForm } from "./general-tax-form.ts";
import { checkGeneralTax, parseGeneralTax } from "./tax/packs/gen/profile.ts";
import { boxValues, calcTerms, payBoxGaps, periodOf, returnPeriods, sourceText, sourcesOf, type GeneralReturn } from "./tax/packs/gen/tax-return.ts";
import { setMoneyDecimals } from "./money.ts";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const cents = (n: number) => Math.round(n * 100) / 100;
const R = (patch: Partial<GeneralReturn> = {}): GeneralReturn => ({
  months: 3, startMonth: 1, dueDays: 30, since: "", whole: false, payBox: "3", account: "6015",
  boxes: [{ no: "1", text: "Tax on sales", src: "out" }, { no: "2", text: "Claimed", src: "in" }, { no: "3", text: "To pay", src: "calc", calc: "1 - 2" }], ...patch,
});

test("Fix 958: periods follow the chosen length and first month, over a year end and in a leap year", () => {
  assert.deepEqual(periodOf(R(), "2026-12-30"), { from: "2026-10-01", to: "2026-12-31", due: "2027-01-30" });
  assert.deepEqual(periodOf(R({ startMonth: 2 }), "2027-01-15"), { from: "2026-11-01", to: "2027-01-31", due: "2027-03-02" });
  assert.deepEqual(periodOf(R({ months: 1, dueDays: 0 }), "2028-02-10"), { from: "2028-02-01", to: "2028-02-29", due: "2028-02-29" });
  assert.deepEqual(periodOf(R({ months: 12, startMonth: 7 }), "2026-06-30"), { from: "2025-07-01", to: "2026-06-30", due: "2026-07-30" });
  const list = returnPeriods(R({ months: 2 }), "2026-06-20", "2026-12-30");
  assert.deepEqual(list.map((p) => p.from), ["2026-11-01", "2026-09-01", "2026-07-01", "2026-05-01"]);
  for (let i = 1; i < list.length; i += 1) assert.ok(list[i].to < list[i - 1].from, "no gap and no overlap");
  assert.equal(returnPeriods(R({ months: 1 }), "1990-01-01", "2026-12-30").length, 60);
  assert.equal(returnPeriods(R(), "2030-01-01", "2026-12-30").length, 1, "a first day in the future shows the period of today");
});

test("Fix 958: a box adds up boxes above it; whole numbers are added as whole numbers", () => {
  assert.deepEqual(calcTerms("2 + 3 − 5a"), [{ no: "2", sign: 1 }, { no: "3", sign: 1 }, { no: "5a", sign: -1 }]);
  for (const bad of ["", "2 *3", "+", "2 +", "2 + - 3", "(2)"]) assert.equal(calcTerms(bad), null, bad);
  const value = (s: string) => ({ out: 10.5, in: 3.4 })[s] ?? 0;
  assert.deepEqual(boxValues(R(), value, {}, cents).map((b) => b.value), [10.5, 3.4, 7.1]);
  assert.deepEqual(boxValues(R({ whole: true }), value, {}, cents).map((b) => b.value), [11, 3, 8], "11 - 3, as on the form");
  assert.deepEqual(boxValues(R({ whole: true }), (s) => -value(s), {}, cents).map((b) => b.value), [-11, -3, -8]);
  const typed = R({ boxes: [{ no: "1", text: "", src: "typed" }, ...R().boxes.slice(1)] });
  assert.equal(boxValues(typed, value, { 1: 20 }, cents)[2].value, 16.6);
  assert.deepEqual([...sourcesOf(R().boxes, "3")], ["out", "in"]);
});

const form = (patch: Partial<TaxForm["setup"]> = {}): TaxForm => ({
  setup: { ...generalDraftOf(JSON.stringify({ taxOn: true, taxName: "VAT", taxIdLabel: "TIN", countryName: "Kenya", countryCode: "KE" })), ...patch },
  rates: [newRate({ id: "a", name: "Standard", pct: "16" }), newRate({ id: "z", name: "Zero-rated", pct: "0", category: "zero" }), newRate({ id: "e", name: "Exempt", pct: "0", category: "exempt" })],
});

test("Fix 958: the usual boxes hold every tax of every pattern", () => {
  const extra = (name: string) => ({ name, kind: "percent" as const, value: "2.5", compound: false, scope: "both" as const, output: "", input: "", rates: null });
  const cases: Array<[Partial<TaxForm["setup"]>, string]> = [
    [{}, "2 - 6"], [{ inputRecovery: "no" }, "2"], [{ reverseCharge: true }, "2 + 5 - 7 - 8"],
    [{ extras: [extra("Health"), extra("School")] }, "2 + 3 + 4 - 8 - 9 - 10"],
    [{ parts: [{ name: "State", sharePct: "50", output: "", input: "" }, { name: "Federal", sharePct: "50", output: "", input: "" }] }, "2 - 6"],
  ];
  for (const [patch, calc] of cases) {
    const f = form(patch);
    const r = newReturn(f, "2026-12-30");
    assert.equal(r.since, "2026-07-01", "the period before today's");
    assert.equal(r.boxes.at(-1)!.calc, calc);
    f.setup.taxReturn = r;
    assert.deepEqual(formProblems(f), []);
    const checked = checkGeneralTax(formPayload(f, f.rates));
    assert.ok(checked.ok, JSON.stringify(checked));
    const claims = f.setup.inputRecovery !== "no", rc = f.setup.reverseCharge;
    const outputs = f.setup.extras.length ? ["6014", "6021", "6022"] : ["6014"], inputs = f.setup.extras.length ? ["2010", "2021", "2022"] : ["2010"];
    assert.deepEqual(payBoxGaps(r, { reverseCharge: rc, claims, outputs, inputs }), []);
    assert.deepEqual(payBoxGaps({ ...r, payBox: "2" }, { reverseCharge: rc, claims, outputs, inputs }).length > 0, claims || outputs.length > 1);
  }
  assert.deepEqual(payBoxGaps(R({ boxes: R().boxes.map((b) => (b.src === "calc" ? { ...b, calc: "1 + 2" } : b)) }), { reverseCharge: true, claims: true, outputs: ["6014"], inputs: ["2010"] }), ["the tax you claim back", "the reverse charge"]);
});

test("Fix 958: the setup screen: messages at the box, summary, changes, draft and saved setup", () => {
  const f = form();
  assert.equal(formSummaries(f).ret, "Not used");
  f.setup.taxReturn = R({ boxes: [{ no: "1", text: "", src: "out" }, { no: "1", text: "x", src: "nonsense" }, { no: "3", text: "To pay", src: "calc", calc: "1 - 9" }], payBox: "8", dueDays: -1, since: "2026-02-30", account: "6014" });
  assert.deepEqual(formProblems(f).map((p) => p.path).sort(), ["taxReturn.account", "taxReturn.boxes.0.text", "taxReturn.boxes.1.no", "taxReturn.boxes.1.src", "taxReturn.boxes.2.calc", "taxReturn.dueDays", "taxReturn.payBox", "taxReturn.since"]);
  const g = form({ taxReturn: R() });
  assert.equal(formSummaries(g).ret, "Every 3 months, 3 boxes");
  assert.deepEqual(formChanges(form(), g), ["Tax return: every 3 months, 3 boxes"]);
  assert.deepEqual(formChanges(g, form({ taxReturn: R({ months: 1, boxes: [{ ...R().boxes[0], text: "Output" }, ...R().boxes.slice(1)] }) })), ["Tax return is sent: Every 3 months → Every month", "Box 1: 1 Tax on sales (Tax on sales) → 1 Output (Tax on sales)"]);
  assert.deepEqual(formChanges(g, form()), ["Tax return: not used any more"]);
  assert.deepEqual(formOfDraft(draftTextOf(g), form()).setup.taxReturn, R());
  assert.deepEqual(parseGeneralTax(JSON.stringify({ taxOn: true, taxReturn: R() })).taxReturn, R());
  assert.equal(parseGeneralTax({ taxOn: true, taxReturn: { boxes: "x" } }).taxReturn, null, "a damaged one is not used");
  assert.equal(parseGeneralTax({ taxOn: false }).taxReturn, null, "companies from before");
  assert.ok(!sameSetup({ taxOn: true, taxReturn: R() }, { taxOn: true, taxReturn: R({ dueDays: 5 }) }), "only an administrator changes it");
  assert.ok(applyPattern(g, "levies", true).setup.taxReturn, "a pattern keeps the return");
  assert.equal(returnBoxes(g).payBox, "7");
  assert.equal(sourceText("outacc:6021", [{ code: "6021", what: "output Health" }]), "Tax on sales: Health");
});

const doc = (patch: Partial<GenRegisterRow>): GenRegisterRow => ({ kind: "invoice", id: "i1", date: "2026-10-01", no: "1", party: "A", taxNo: "", taxable: 0, tax: 0, total: 0, vatKind: "", recoverable: true, ...patch });
const gl = (docId: string, ratePct: number, amount: number, tax: number, category: string, code: string): GenLine => ({ docId, ratePct, amount, tax, category, code });
const acc = (code: string, side: "output" | "input", moved: number, earlier = 0): ReturnAccount => ({ code, name: code, side, moved, earlier });
const input = (sales: GenRegisterRow[], purchases: GenRegisterRow[], saleLines: GenLine[], purchaseLines: GenLine[], rest: Partial<ReturnInput> = {}): ReturnInput => ({
  report: buildGeneralTaxReport({ taxName: "VAT", from: "", to: "", sales, purchases, saleLines, purchaseLines, parts: [] }), saleLines, purchaseLines, noteLines: [], linked: {}, accounts: [], credit: 0, ...rest,
});

test("Fix 958: every source: notes are taken off at the rate of what came back, extra taxes stay apart, bills and reverse charge", () => {
  const saleLines = [gl("i1", 16, 100, 16, "standard", "S"), gl("i1", 8, 100, 8, "reduced", "D"), gl("i1", 0, 50, 0, "exempt", "E"), gl("old", 16, 300, 48, "standard", "S")];
  const sales = [
    doc({ taxable: 250, tax: 29, extras: [{ name: "Levy", base: 200, amount: 5 }] }),
    doc({ kind: "credit-note", id: "n1", linkId: "i1", taxable: 50, tax: 5.15 }), // the reduced goods, with their part of the levy
    doc({ kind: "credit-note", id: "n2", linkId: "old", taxable: 30, tax: 4.8 }), // of an invoice of an earlier period
  ];
  const purchaseLines = [gl("b1", 16, 400, 64, "standard", "S"), gl("b2", 0, 70, 0, "zero", "Z"), gl("b3", 16, 100, 16, "standard", "S")];
  const purchases = [
    doc({ kind: "purchase", id: "b1", taxable: 400, tax: 64, notRecovered: 24 }), doc({ kind: "purchase", id: "b2", taxable: 70 }),
    doc({ kind: "purchase", id: "b3", taxable: 100, tax: 16, vatKind: "REVERSE", notRecovered: 6 }), doc({ kind: "debit-note", id: "d1", linkId: "b1", taxable: 100, tax: 16, notRecovered: 6 }),
  ];
  const v = returnSourceValue(input(sales, purchases, saleLines, purchaseLines, {
    noteLines: [gl("n1", 8, 50, 4.15, "reduced", "D")], linked: { i1: { tax: 29, extras: 5 }, old: { tax: 48, extras: 0 }, b1: { tax: 64, extras: 0 } },
    accounts: [acc("6014", "output", 39.2, 3), acc("6021", "output", 4.11), acc("2010", "input", 45, 1)], credit: 12,
  }));
  assert.deepEqual(["sales", "sales-tax", "sales-std", "sales-red", "sales-zero", "sales-exempt"].map(v), [170, 120, 70, 50, 0, 50]);
  assert.deepEqual(["buy", "buy-tax", "buy-zero"].map(v), [370, 300, 70]);
  assert.deepEqual(["out", "in", "lost", "rc-value", "rc-out", "rc-in"].map(v), [19.05, 30, 24, 100, 16, 10]);
  assert.deepEqual(["sales@s", "out@S", "out@D", "buy@S", "in@S", "sales@none"].map(v), [70, 11.2, 3.74, 300, 30, 0]);
  assert.deepEqual(["outacc:6021", "inacc:2010", "outacc:9", "other-out", "other-in", "earlier", "credit", "typed"].map(v), [4.11, 45, 0, 8.26, 5, 2, 12, 0]);
});

test("Fix 958: the journal empties the accounts and balances, also with a minus, a difference and what is left from before", () => {
  const list = [acc("6014", "output", 160, 10), acc("6021", "output", -4), acc("2010", "input", 200), acc("2021", "input", 0)];
  const s = returnSums(R(), list, 30);
  assert.deepEqual([s.output, s.input, s.booked, s.expected], [156, 200, -44, -44], "a credit no box shows is not taken off");
  const lines = returnJournal(s, { code: "6015", name: "" }, 0.4, { code: "11046", name: "" });
  assert.deepEqual(lines.map((l) => [l.code, l.debit, l.credit]), [["6014", 160, 0], ["6021", 0, 4], ["2010", 0, 200], ["11046", 0.4, 0], ["6015", 43.6, 0]]);
  assert.equal(cents(lines.reduce((n, l) => n + l.debit - l.credit, 0)), 0);
  assert.deepEqual(notInPayBox(R(), s.clear), []);
  assert.deepEqual(notInPayBox(R({ boxes: [{ no: "1", text: "", src: "outacc:6014" }, ...R().boxes.slice(1)] }), s.clear).map((a) => a.code), ["6021"], "a levy no box shows is named");
  const both = R({ boxes: [{ no: "1", text: "", src: "earlier" }, { no: "2", text: "", src: "credit" }, { no: "3", text: "", src: "calc", calc: "1 - 2" }] });
  assert.deepEqual([returnSums(both, list, 30).booked, returnSums(both, list, 30).expected], [-34, -64]);
  assert.deepEqual(returnJournal(returnSums(R(), [], 0), { code: "6015", name: "" }, 0), []);
  setMoneyDecimals(3);
  try {
    const k = returnSums(R(), [acc("6014", "output", 1.005), acc("2010", "input", 0.002)], 0);
    assert.deepEqual(returnJournal(k, { code: "6015", name: "" }, 0).map((l) => l.debit - l.credit), [1.005, -0.002, -1.003]);
  } finally { setMoneyDecimals(2); }
});

test("Fix 958: where a sent return stands", () => {
  assert.deepEqual(sentStatus(100, 0, 100), { status: "To pay", due: 100 });
  assert.deepEqual(sentStatus(100, 40, 60), { status: "Partly paid", due: 60 });
  assert.deepEqual(sentStatus(100, 100, 0), { status: "Paid", due: 0 });
  assert.deepEqual(sentStatus(100, 0, 30), { status: "To pay", due: 30 }, "70 was a credit from before");
  assert.deepEqual(sentStatus(-50, 0, -50), { status: "To get back", due: -50 });
  assert.deepEqual(sentStatus(-50, -20, -30), { status: "To get back", due: -30 });
  assert.deepEqual(sentStatus(-50, 0, 40), { status: "Settled", due: 0 }, "used in a later return");
  assert.deepEqual(sentStatus(0, 0, 5), { status: "Nothing to pay", due: 0 });
});

test("Fix 958: print, PDF and Excel, and the wiring", () => {
  const pack = returnPack({ from: "2026-10-01", to: "2026-12-31", taxName: "VAT", boxes: boxValues(R(), () => 10, {}, cents), payBox: "3", whole: false, notes: ["Marked as sent, reference <R1>."], state: "Sent" }, "KES", { company_name: "A & B" });
  assert.match(pack.fullHtml, /Tax on sales/);
  assert.ok(!pack.fullHtml.includes("<R1>"), "a reference is text, not markup");
  assert.equal(pack.sheets[0].rows.length >= 3, true);
  const feature = read("desktop/feature-schema.mjs");
  for (const t of [read("migrations/0172_general_tax_return.sql"), feature]) assert.match(t, /tax_return_payments add column if not exists is_refund boolean/);
  const manifest = read("desktop/server-fns-manifest.mjs");
  for (const n of ["listGeneralReturns", "getGeneralReturn", "sendGeneralReturn", "payGeneralReturn", "undoGeneralReturn"]) assert.ok(manifest.includes(`"general-return.${n}"`), n);
  assert.match(read("src/routes/_authed/reports.tsx"), /tab === "gen-return" && taxMode === "gen"/);
  // the PIN of an open save is read on the connection of that save (a second one waited for it until the save was stopped)
  assert.match(read("desktop/server-fns-host.mjs"), /deps\.hiSecVerify\(callerInfo, pin, session\)/);
  assert.match(read("desktop/books-server.mjs"), /runSql\(session, "select hi_sec_pin/);
});
