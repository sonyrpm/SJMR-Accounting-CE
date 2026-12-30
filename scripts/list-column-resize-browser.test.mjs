import assert from "node:assert/strict";
import { BROWSER_SKIP } from "./browser-available.mjs";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { rolldown } from "rolldown";
import { chromium } from "playwright";

const root = path.resolve(import.meta.dirname, "..");
const fixture = path.join(root, "list-resize-fixture.tsx");
const appStub = "\0list-resize-app";
const entry = `
  import { createRoot } from "react-dom/client";
  import { DataList, SortTh } from "./src/components/data-list.tsx";
  import { MasterList } from "./src/components/master-list.tsx";
  import { ResizableListTable } from "./src/components/list-column-resize.tsx";

  const rows = [{ id: "001", name: "Sample company", amount: "280.00" }];
  const columns = [
    { key: "name", label: "Name", flex: true, lock: true, minPt: 75,
      sorts: [{key: "name", label: "Name"}], sort: (row) => row.name, render: (row) => row.name },
    { key: "amount", label: "Amount", align: "right", render: (row) => row.amount },
    { key: "actions", label: "Actions", lock: true, render: () => "Open" },
  ];
  const legacy = <div><ResizableListTable className="w-full" listId="journals">
    <colgroup><col style={{width:"30%"}} /><col /></colgroup>
    <thead><tr>
      <SortTh label="Document" col="id" sortKey="" sortDir="asc" onSort={sort} />
      <th>Note</th>
    </tr></thead>
    <tbody><tr><td>J-001</td><td>Adjustment</td></tr></tbody>
  </ResizableListTable></div>;
  function sort() { window.sorts = (window.sorts || 0) + 1; }
  const app = createRoot(document.querySelector("main"));
  window.mount = (screen) => app.render(screen === "journals" ? legacy : screen === "customers" ? (
    <MasterList listId={screen} rows={rows} columns={columns} searchOf={(row) => row.name}
      placeholder="Search" selection={{selected: new Set(), onChange: () => {}}} />
  ) : <DataList listId={screen} rows={rows} columns={columns} sortKey="" sortDir="asc" onSort={sort} />);
  window.mount("invoices");
`;

test("list dividers show a resize arrow, resize desktop columns and save by screen", { skip: BROWSER_SKIP }, async () => {
  const bundle = await rolldown({
    input: "fixture",
    cwd: root,
    platform: "browser",
    transform: { jsx: "react-jsx", define: { "process.env.NODE_ENV": '"test"' } },
    plugins: [{
      name: "list-resize-fixture",
      resolveId(id) {
        if (id === "fixture") return fixture;
        if (id === "@/lib/use-app") return appStub;
        if (id.startsWith("@/")) return this.resolve(path.join(root, "src", id.slice(2)));
      },
      load(id) {
        if (id === fixture) return entry;
        if (id === appStub) return 'export const useApp = () => ({ staff: { user_id:"staff" }, settings: { company_name:"Sample" } });';
      },
    }],
  });
  const output = await bundle.generate({ format: "iife" });
  await bundle.close();
  const css = fs.readFileSync(path.join(root, "src/styles.css"), "utf8");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.route("http://lists.test/", (route) => route.fulfill({
      contentType: "text/html",
      body: `<style>${css}
        :root{--color-primary:#0e7c7b;--color-border:#888;--color-surface:white}
        *{box-sizing:border-box}button{border:0}main{width:760px}.w-full{width:100%}
        .text-right{text-align:right}
      </style><main></main>`,
    }));
    async function open() {
      await page.goto("http://lists.test/");
      await page.addScriptTag({ content: output.output[0].code });
    }
    async function mount(screen) {
      await page.evaluate((id) => window.mount(id), screen);
    }
    const amount = page.getByRole("button", { name: "Resize Amount column" });
    const name = page.getByRole("button", { name: "Resize Name column" });
    const document = page.getByRole("button", { name: "Resize Document column" });
    const width = (grip) => grip.evaluate((node) => node.closest("th").getBoundingClientRect().width);

    async function drag(grip, delta) {
      await grip.hover();
      assert.equal(await grip.evaluate((node) => getComputedStyle(node).cursor), "col-resize");
      assert.equal(await grip.locator("svg").evaluate((node) => getComputedStyle(node).opacity), "1");
      assert.equal(await grip.evaluate((node) => getComputedStyle(node, "::before").borderInlineEndWidth), "2px");
      const rect = await grip.boundingBox();
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      await page.mouse.down();
      await page.mouse.move(x + delta, y, { steps: 5 });
      await page.locator(".sjmr-column-guide").waitFor();
      await page.mouse.up();
      await page.locator(".sjmr-column-guide").waitFor({ state: "detached" });
    }

    await open();
    assert.equal(await amount.locator("svg").evaluate((node) => getComputedStyle(node).opacity), "0");
    const initialAmount = await width(amount);
    await drag(amount, 42);
    await page.waitForFunction((start) => document.querySelectorAll("th")[1].getBoundingClientRect().width >= start + 40, initialAmount);
    const resizedAmount = await width(amount);
    assert.equal(await page.evaluate(() => window.sorts || 0), 0);
    await mount("purchases");
    await page.waitForFunction(() => !document.querySelector("table").hasAttribute("data-manual-columns"));
    assert.equal(await width(amount), initialAmount);
    await drag(name, -52);
    await page.waitForFunction(() => document.querySelector("table").hasAttribute("data-manual-columns"));

    await open();
    await page.waitForFunction(() => document.querySelector("table")?.hasAttribute("data-manual-columns"));
    assert.equal(await width(amount), resizedAmount);
    await page.getByRole("button", { name: "Columns", exact: true }).click();
    await page.getByRole("button", { name: "Reset to default" }).click();
    assert.equal(await width(amount), initialAmount);

    await mount("customers");
    const checkbox = page.getByRole("checkbox", { name: "Select every row in this list" });
    const checkboxCell = checkbox.locator("..");
    const selectionWidth = (await checkboxCell.boundingBox()).width;
    const oldName = await width(name);
    await drag(name, -46);
    assert.ok(await width(name) < oldName - 43);
    assert.ok(Math.abs((await checkboxCell.boundingBox()).width - selectionWidth) < 2);

    await mount("journals");
    const oldDocument = await width(document);
    await drag(document, 70);
    const storedDocument = await width(document);
    assert.ok(storedDocument >= oldDocument + 68);
    await open();
    await mount("journals");
    await page.waitForFunction(() => document.querySelector("table")?.hasAttribute("data-manual-columns"));
    assert.equal(await width(document), storedDocument);
    await document.focus();
    await page.keyboard.press("ArrowLeft");
    assert.ok(await width(document) < storedDocument);
  } finally {
    await browser.close();
  }
});
