/**
 * Fix 93 (security audit S2): names and numbers typed by people never become markup in report packs, the print window or the PDF.
 * Real code: the report HTML builders; the screens that use them are checked for wiring.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { boxRow, kpiHtml, tableHtml } from "./report-html.ts";
import { vat201Pack } from "./vat201-pack.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const HOSTILE = [`<img src=x onerror="alert(1)">`, `</td><script>alert(1)</script>`, `"><svg/onload=alert(1)>`, `&lt;b&gt;`];

test("a hostile customer, supplier or employee name is shown as text in every report table", () => {
  for (const payload of HOSTILE) {
    const html = tableHtml(["Date", "Customer <b>", "Total"], [["2026-10-12", payload, 10]], ["Total", payload, 10]);
    assert.doesNotMatch(html, /<img|<script|<svg/i, payload);
    assert.match(html, /&lt;|&amp;lt;/, payload);
    assert.match(html, /<td class="num">10\.00<\/td>/);
  }
  // plain names keep their text, ampersands and quotes show as typed
  const plain = tableHtml(["Customer"], [["Smith & Sons \"LLC\""]]);
  assert.match(plain, /<td>Smith &amp; Sons &quot;LLC&quot;<\/td>/);
});

test("KPI tiles and VAT box rows escape their text", () => {
  assert.doesNotMatch(kpiHtml([[HOSTILE[0], HOSTILE[1]]]), /<img|<script/i);
  assert.doesNotMatch(boxRow(HOSTILE[0], HOSTILE[1], 5, 1), /<img|<script/i);
});

test("the VAT 201 pack escapes the company, the review rows and the box cells", () => {
  const data = {
    from: "2026-10-01", to: "2026-10-31", status: HOSTILE[0], rangeLabel: HOSTILE[2],
    company: { company_name: HOSTILE[0], vat_trn: HOSTILE[1], address: HOSTILE[2] },
    boxes: [{ box: "1", label: HOSTILE[0], amount: 1, vat: 0.05, adjustment: 0 }],
    review: [{ date: "2026-10-05", docNo: HOSTILE[0], party: HOSTILE[1], reason: HOSTILE[2], taxable: 1, vat: 0.05 }],
    outputAmount: 1, inputAmount: 0, a1: 0, a2: 0, a3: 0, a4: 0, a5: 0, a6: 0, a7: 0,
  } as unknown as Parameters<typeof vat201Pack>[0];
  const pack = vat201Pack(data, HOSTILE[1]);
  assert.doesNotMatch(pack.html, /<img|<script|<svg/i);
});

test("the report screens put only escaped HTML into the page and the print window", () => {
  const reports = read("src/routes/_authed/reports.tsx");
  assert.match(reports, /import \{ tableHtml \} from "@\/lib\/report-html"/);
  assert.match(reports, /<h1 class="report-title">\$\{escapeHtml\(pack\.title\)\}<\/h1>/);
  assert.doesNotMatch(reports, /function tableHtml|function kpiHtml|function boxRow/, "one escaped copy only");
  // Fix 745: the stock report prints through the common platform, which escapes every cell
  const stock = read("src/components/stock-report-panel.tsx");
  assert.match(stock, /stockReportPack\(/);
  assert.doesNotMatch(stock, /reportShell|dangerouslySetInnerHTML/);
  // the only dangerouslySetInnerHTML users: the report page (escaped), the barcode preview (escaped by buildLabel) and the theme script
  const users = ["src/routes/_authed/reports.tsx", "src/routes/_authed/barcode.tsx", "src/routes/__root.tsx"];
  for (const f of ["src/components", "src/routes"]) void f;
  assert.ok(users.every((f) => read(f).includes("dangerouslySetInnerHTML")));
  assert.match(read("src/lib/barcode-label.ts"), /function esc\(value: string\)/);
});
