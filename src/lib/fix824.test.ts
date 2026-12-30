import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { activeReportDesign } from "./report-design.ts";
import { pettyCashPack } from "./list-packs.ts";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const company = { company_name: "Test Co" };
const row = { date: "2026-12-03", description: "Taxi to the site office and back again", calc: "120+45+10+12.50+7.25+3", expense: "Travel", received: 0, paid: 197.75, balance: 152.25 };
const sheet = (rows: Array<typeof row & { time?: string }>) => ({ personName: "Omar K", month: "2026-12", monthLabel: "December 2026", carried: 350, received: 0, paid: 197.75, closing: 152.25, rows });
const pack = (rows: Array<typeof row & { time?: string }>, withCalc = true) => pettyCashPack(sheet(rows), { withCalc, currency: "AED", company, design: activeReportDesign() });
// Fix 841: the expense summary table below the transactions has its own headings; read only the transactions table.
const headers = (html: string) => [...html.split('<h2 class="pc-sumhead">')[0].matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1].trim());

test("Fix 824: the statement is titled clearly and names the person with the month", () => {
  const html = pack([row]).fullHtml;
  assert.match(html, /Petty cash statement/);
  assert.match(html, /Omar K · December 2026/);
});

test("Fix 824: each column gets a fitted width, and the table keeps them", () => {
  const html = pack([row]).fullHtml;
  assert.match(html, /\.pc-report table\.pc-sum\{table-layout:fixed\}/);
  const widths = [...html.matchAll(/<th[^>]*style="width:([\d.]+)%"/g)].map((m) => Number(m[1]));
  assert.ok(widths.length >= 6, `widths on the columns, got ${widths.length}`);
  assert.ok(Math.abs(widths.reduce((a, b) => a + b, 0) - 100) < 1, "they add up to the whole page width");
});

test("Fix 833: keep all eight statement columns even for months with blank times and calculations", () => {
  const expected = ["Date", "Time", "Description", "Calculation", "Expense", "Received", "Paid", "Balance"];
  for (const rows of [[], [{ ...row, calc: "" }], [{ ...row, time: "09:15" }]]) {
    const report = pack(rows);
    for (const html of [report.html, report.fullHtml]) assert.deepEqual(headers(html).slice(-8), expected);
  }
  assert.ok(pack([{ ...row, time: "09:15" }]).fullHtml.includes("09:15"));
  assert.deepEqual(headers(pack([row], false).fullHtml).slice(-7), expected.filter(h => h !== "Calculation"));
});

test("Fix 824: long sums wrap inside their column, the month total prints once, brought forward spans the text columns", () => {
  const html = pack([row]).fullHtml;
  assert.match(html, /overflow-wrap:anywhere/);
  assert.match(html, /\.pc-report table tfoot\{display:table-row-group;break-inside:avoid\}/);
  assert.match(html, /Balance brought forward/);
  assert.match(html, /<tr class="open"><td colspan="5">Balance brought forward/);
  assert.equal(html.split("Total for December 2026").length, 2);
  assert.match(html, /<dt>Status<\/dt><dd>Not posted<\/dd>/);
});

test("Fix 824: the signature box uses the report font and names the cash holder; times reach the print", () => {
  const petty = read("src/components/petty-cash.tsx");
  assert.match(petty, /<section class="sjmr-rp" style="break-inside:avoid[^`]*Cash balance acknowledgement/);
  assert.match(petty, /`Cash holder · \$\{htmlText\(person\.name\)\}`/);
  assert.match(petty, /rows: data\.rows\.map\(\(r\) => \(\{ date: r\.date, time: r\.time,/);
});

test("Fix 833: split payment lists saved amounts and escaped notes without adding payments", () => {
  const source = sheet([row]);
  const split = [{ name: "Travel", note: "A & B", amount: 120 }, { name: "Meals <staff>", amount: 77.75 }];
  for (const withCalc of [false, true]) {
    const report = pettyCashPack({ ...source, rows: [{ ...row, calc: "197.75", expense: "Split (2)", split }] }, { withCalc, currency: "AED", company });
    for (const html of [report.fullHtml, report.html]) {
      assert.equal(html.split('class="pc-payment"').length, 2);
      assert.equal(html.split('class="pc-item"').length, 3);
      assert.doesNotMatch(html, />Travel</);
      assert.match(html, /A &amp; B.*120\.00.*Meals &lt;staff&gt;.*77\.75/);
      assert.ok(html.includes(`<tr class="pc-breakdown"><td colspan="${withCalc ? 5 : 4}">`));
      assert.match(html, /class="pc-breakdown">.*<\/div><\/td>(?:<td><\/td>){3}<\/tr>/);
      assert.equal(html.split('class="pc-breakdown"')[1].split("</tr>")[0].includes("197.75"), false);
    }
    assert.deepEqual(report.sheets, pack([{ ...row, calc: "197.75", expense: "Split (2)" }], withCalc).sheets);
  }
});

test("Fix 833: reordered money columns stay empty beneath split payments", () => {
  const source = sheet([row]);
  const split = [{ name: "Fuel", amount: 120 }, { name: "Meals", amount: 77.75 }];
  const report = (ids: string[]) => pettyCashPack({ ...source, rows: [{ ...row, expense: "Split (2)", split }] }, {
    withCalc: true, currency: "AED", company,
    design: { ...activeReportDesign(), reports: { "petty-cash": ids.map(id => ({ id, show: true })) } },
  });
  const reordered = report(["date", "paid", "description", "expense", "received", "balance"]);
  for (const html of [reordered.html, reordered.fullHtml]) {
    const detail = html.split('class="pc-breakdown">')[1].split("</tr>")[0];
    assert.ok(detail.startsWith('<td></td><td></td><td colspan="2">'));
    assert.ok(detail.endsWith("</td><td></td><td></td>"));
    assert.match(detail, /Fuel.*120\.00.*Meals.*77\.75/);
  }
  const hidden = report(["date", "description", "received", "paid", "balance"]);
  assert.doesNotMatch(hidden.fullHtml, /class="pc-breakdown"|Fuel|Meals/);
});

test("Fix 835: compact statements and blank descriptions keep the calculation out of amount fields", () => {
  const entry = {...row, description:"", calc:"100+97.75", split:[{name:"Fuel",note:"Site van",amount:100},{name:"Parking",amount:97.75}]};
  const make = (compact:boolean, description="") => pettyCashPack({...sheet([row]),range:{from:"2026-12-02",to:"2027-01-05"},rows:[{...entry,description}]},{compact,withCalc:true,currency:"AED",company});
  const full = make(false), compact = make(true);
  for (const pack of [full,compact]) {
    assert.match(pack.fullHtml, /<td colspan="2" class="">100\+97.75<\/td>/);
    assert.match(pack.fullHtml, /Closing balance on 05\/01\/2027/);
    assert.match(pack.fullHtml, /Opening balance on 02\/12\/2026/);
    assert.doesNotMatch(pack.fullHtml,/Not posted|carried forward to/);
  }
  assert.match(full.fullHtml,/Site van.*Parking/);
  assert.doesNotMatch(full.fullHtml,/>Fuel</);
  assert.doesNotMatch(compact.fullHtml,/class="pc-breakdown"|Site van/);
  assert.match(compact.fullHtml,/class="pc-main pc-compact"/);
  assert.deepEqual(full.sheets,compact.sheets);
  assert.match(make(false,"Delivery").fullHtml,/>Delivery<\/td><td class="">100\+97.75/);
});
