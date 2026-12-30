import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  initBooks,
  closeBooks,
  booksQuery,
  handleBooksRequest,
  rememberLicense,
  recordLogin,
} from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";

// the stock rule refuses a production date earlier than later stock activity, so the tests use today (not a fixed day)
const TODAY = new Date().toLocaleDateString("en-CA");
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let bundle = "";
after(() => {
  if (bundle) fs.rmSync(bundle, { recursive: true, force: true });
});

async function withBooks(fn, regime = "") {
  if (!bundle) {
    const { buildServerFns } = await import(
      pathToFileURL(path.join(repo, "scripts/build-server-fns.mjs")).href
    );
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-manufacturing-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-manufacturing-"));
  const previous = {
    token: process.env.SJMR_HOST_OPEN_TOKEN,
    bundle: process.env.SJMR_SERVER_FNS_DIR,
  };
  const token = crypto.randomUUID();
  process.env.SJMR_HOST_OPEN_TOKEN = token;
  process.env.SJMR_SERVER_FNS_DIR = bundle;
  try {
    await initBooks(root);
    writeMode(root, "all");
    rememberLicense({
      state: "active",
      canPost: true,
      maxClients: 5,
      maxCompanies: 5,
      modules: null,
    });
    await booksQuery(
      "insert into settings(id,company_name) values('company','Synthetic checks') on conflict(id) do nothing",
    );
    if (regime)
      await booksQuery(
        "update settings set tax_regime=$1,country_code=$1,currency='INR',state_code='27' where id='company'",
        [regime],
      );
    await booksQuery(
      "insert into staff_users(id,user_id,username,name,role,permissions,is_active) values('staff','check-admin','check-admin','Check','ADMIN','{}',true)",
    );
    const session = recordLogin(
      { user_id: "check-admin", username: "check-admin", name: "Check", role: "ADMIN" },
      "127.0.0.1",
      "",
    );
    const run = async (name, data, method = "POST") => {
      const body = { name, method, data, userId: "check-admin" };
      const req = {
        method: "POST",
        headers: { "x-sjmr-host-token": token, "x-sjmr-net-session": session },
        socket: { remoteAddress: "127.0.0.1" },
        on(e, f) {
          if (e === "data") f(Buffer.from(JSON.stringify(body)));
          if (e === "end") f();
        },
      };
      const res = {
        statusCode: 0,
        body: "",
        setHeader() {},
        end(s) {
          this.body = String(s || "");
        },
      };
      await handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/fn"), 18765);
      return JSON.parse(res.body || "{}");
    };
    // Prepare these temporary books through the same action path as the application.
    const ready = await run("delivery.listDeliveryNotes", {}, "GET");
    assert.equal(ready.ok, true, JSON.stringify(ready));
    await fn(run, { root, token, session });
  } finally {
    await closeBooks();
    rememberLicense({ state: "none", canPost: false });
    for (const [key, value] of [
      ["SJMR_HOST_OPEN_TOKEN", previous.token],
      ["SJMR_SERVER_FNS_DIR", previous.bundle],
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

import { quotationReference, linkedSourceLine } from "../src/lib/quotation-reference.ts";
const call = async (run, name, data, method = "POST") => {
  const r = await run(name, data, method);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.value;
};
const fails = async (run, name, data, pattern, method = "POST") => {
  const r = await run(name, data, method);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.match(JSON.stringify(r), pattern);
};
async function seed(run, method = "MOVING_AVERAGE") {
  await call(run, "masters.listItems", {}, "GET");
  for (const [code, name, type] of [
    ["3000", "Inventory", "ASSET"],
    ["9004", "Opening stock equity", "EQUITY"],
    ["9000-1", "Opening equity", "EQUITY"],
    ["11046", "Assembly loss", "EXPENSE"],
  ])
    await booksQuery(
      "insert into accounts(id,code,name,type,is_active) values($1,$2,$3,$4,true) on conflict(code) do nothing",
      [crypto.randomUUID(), code, name, type],
    );
  await booksQuery("update settings set stock_valuation_method=$1 where id='company'", [method]);
  const cat = (await booksQuery("select id from inventory_categories limit 1"))[0].id;
  const make = async (name, qty, cost, assembly = false) =>
    (
      await call(run, "masters.saveItem", {
        name,
        category_id: cat,
        unit: assembly ? "SET" : "NOS",
        item_kind: "INVENTORY",
        is_assembly: assembly,
        stock_qty: qty,
        cost_price: cost,
        unit_price: assembly ? 50000 : 2000,
      })
    ).id;
  const membrane = await make("Synthetic membrane", 20, 100),
    vessel = await make("Synthetic vessel", 10, 500),
    machine = await make("Synthetic 40000 RO", 0, 0, true);
  return { membrane, vessel, machine, cat };
}
async function state() {
  return {
    items: await booksQuery("select id,stock_qty,cost_price from items order by id"),
    moves: await booksQuery("select * from stock_movements order by id"),
    ops: await booksQuery("select * from manufacturing_operations order by id"),
    journals: await booksQuery("select * from vouchers order by id"),
  };
}
async function balanced() {
  const r = await booksQuery(
    "select coalesce(sum(debit),0) as dr,coalesce(sum(credit),0) as cr from voucher_lines",
  );
  assert.equal(Number(r[0].dr), Number(r[0].cr));
}
for (const method of ["MOVING_AVERAGE", "FIFO"])
  test(`Manufacturing: ${method} build, shortage rollback, retry, recovered loss, reversals and backup`, () =>
    withBooks(async (run) => {
      const ids = await seed(run, method);
      assert.equal(
        (await call(run, "manufacturing.manufacturingOverview", {}, "GET")).enabled,
        false,
      );
      await fails(
        run,
        "manufacturing.saveManufacturingBOM",
        { itemId: ids.machine, name: "BOM", lines: [] },
        /switched off/,
      );
      await call(run, "manufacturing.setManufacturingEnabled", { enabled: true });
      const bom = await call(run, "manufacturing.saveManufacturingBOM", {
        itemId: ids.machine,
        name: "Reviewed source specification",
        approve: true,
        lines: [
          { itemId: ids.membrane, quantity: 8 },
          { itemId: ids.vessel, quantity: 2 },
        ],
      });
      await fails(
        run,
        "manufacturing.saveManufacturingBOM",
        {
          itemId: ids.machine,
          name: "Duplicate",
          approve: true,
          lines: [
            { itemId: ids.membrane, quantity: 1 },
            { itemId: ids.membrane, quantity: 2 },
          ],
        },
        /unique components/,
      );
      const d = {
        requestId: crypto.randomUUID(),
        kind: "BUILD",
        date: TODAY,
        bomId: bom.id,
        quantity: 1,
      };
      const p = await call(run, "manufacturing.previewManufacturing", d, "GET");
      assert.equal(p.maxBuild, 2);
      assert.equal(p.estimate, 1800);
      const beforeDraft = await booksQuery("select count(*)::int n from stock_movements");
      const draft = await call(run, "manufacturing.saveManufacturingOperation", { draft: d });
      assert.equal(
        (await booksQuery("select count(*)::int n from stock_movements"))[0].n,
        beforeDraft[0].n,
      );
      const postedInput = { ...d, id: draft.id, version: draft.version };
      const built = await call(run, "manufacturing.saveManufacturingOperation", {
        draft: postedInput,
        post: true,
      });
      assert.equal(built.status, "POSTED");
      assert.match(built.number, /^ASB-/);
      const builtState = await state();
      const repeated = await call(run, "manufacturing.saveManufacturingOperation", {
        draft: postedInput,
        post: true,
      });
      assert.equal(repeated.id, built.id);
      assert.deepEqual(await state(), builtState);
      await fails(
        run,
        "manufacturing.saveManufacturingOperation",
        { draft: { ...postedInput, quantity: 2 }, post: true },
        /different values/,
      );
      const stock = Object.fromEntries(
        (await booksQuery("select id,stock_qty from items")).map((i) => [
          i.id,
          Number(i.stock_qty),
        ]),
      );
      assert.equal(stock[ids.machine], 1);
      assert.equal(stock[ids.membrane], 12);
      assert.equal(stock[ids.vessel], 8);
      await fails(
        run,
        "manufacturing.saveManufacturingOperation",
        { draft: { ...d, requestId: crypto.randomUUID(), quantity: 3 }, post: true },
        /Not enough components/,
      );
      assert.deepEqual(await state(), builtState);
      const unbuild = {
        requestId: crypto.randomUUID(),
        kind: "UNBUILD",
        date: d.date,
        bomId: bom.id,
        sourceBuildId: built.id,
        quantity: 1,
        reason: "Recover usable parts",
        recovered: { [ids.membrane]: 6, [ids.vessel]: 2 },
        lossAccount: "11046",
      };
      // Fix 344: the unbuild preview works before a reason is typed (the reason is needed to save)
      const { reason: _noReason, recovered: _noRec, ...unbuildNoReason } = unbuild;
      const previewUnbuild = await call(run, "manufacturing.previewManufacturing", unbuildNoReason, "GET");
      assert.ok(previewUnbuild.lines.length);
      await fails(
        run,
        "manufacturing.saveManufacturingOperation",
        { draft: { ...unbuildNoReason, requestId: crypto.randomUUID() }, post: true },
        /reason for unbuilding/,
      );
      const unbuilt = await call(run, "manufacturing.saveManufacturingOperation", {
        draft: unbuild,
        post: true,
      });
      const op = (
        await booksQuery(
          "select cost,recovered_cost,loss from manufacturing_operations where id=$1",
          [unbuilt.id],
        )
      )[0];
      assert.equal(Number(op.cost), 1800);
      assert.equal(Number(op.recovered_cost), 1600);
      assert.equal(Number(op.loss), 200);
      await balanced();
      await fails(
        run,
        "manufacturing.saveManufacturingOperation",
        { draft: { ...unbuild, requestId: crypto.randomUUID() }, post: true },
        /remaining source build quantity/,
      );
      await fails(
        run,
        "manufacturing.reverseManufacturingOperation",
        { id: built.id, reason: "Wrong build" },
        /dependent unbuild/,
      );
      await call(run, "manufacturing.reverseManufacturingOperation", {
        id: unbuilt.id,
        reason: "Synthetic reversal",
      });
      // Fix 344: a reversal that would leave an item below zero is refused and changes nothing
      await booksQuery("update items set stock_qty=0 where id=$1", [ids.machine]);
      const beforeRefusal = await state();
      await fails(
        run,
        "manufacturing.reverseManufacturingOperation",
        { id: built.id, reason: "Would go negative" },
        /below zero|already issued/i,
      );
      assert.deepEqual(await state(), beforeRefusal);
      await booksQuery("update items set stock_qty=1 where id=$1", [ids.machine]);
      await call(run, "manufacturing.reverseManufacturingOperation", {
        id: built.id,
        reason: "Synthetic original correction",
      });
      const restored = Object.fromEntries(
        (await booksQuery("select id,stock_qty from items")).map((i) => [
          i.id,
          Number(i.stock_qty),
        ]),
      );
      assert.equal(restored[ids.machine], 0);
      assert.equal(restored[ids.membrane], 20);
      assert.equal(restored[ids.vessel], 10);
      await balanced();
      const backup = await call(run, "books-admin.booksExport", {}, "GET");
      assert.equal(backup.tables.manufacturing_boms.length, 1);
      assert.equal(backup.tables.manufacturing_bom_lines.length, 2);
      assert.equal(backup.tables.manufacturing_operations.length, 2);
      assert.equal(backup.tables.manufacturing_operation_lines.length, 4);
      await call(run, "books-admin.booksRestore", { file: backup });
      assert.equal(
        (await booksQuery("select count(*)::int n from manufacturing_operations"))[0].n,
        2,
      );
    }));
test("Manufacturing: default staff restrictions and invalid dates", () =>
  withBooks(async (run) => {
    const ids = await seed(run);
    await call(run, "manufacturing.setManufacturingEnabled", { enabled: true });
    const bom = await call(run, "manufacturing.saveManufacturingBOM", {
      itemId: ids.machine,
      name: "BOM",
      approve: true,
      lines: [{ itemId: ids.membrane, quantity: 8 }],
    });
    await booksQuery(
      "update staff_users set role='VIEWER',permissions='{}' where user_id='check-admin'",
    );
    await fails(run, "manufacturing.manufacturingOverview", {}, /permission/, "GET");
    await fails(
      run,
      "manufacturing.saveManufacturingOperation",
      {
        draft: {
          requestId: crypto.randomUUID(),
          kind: "BUILD",
          date: TODAY,
          bomId: bom.id,
          quantity: 1,
        },
        post: true,
      },
      /permission/,
    );
    await booksQuery("update staff_users set role='ADMIN' where user_id='check-admin'");
    const before = await state();
    await fails(
      run,
      "manufacturing.saveManufacturingOperation",
      {
        draft: {
          requestId: crypto.randomUUID(),
          kind: "BUILD",
          date: "2026-02-30",
          bomId: bom.id,
          quantity: 1,
        },
        post: true,
      },
      /valid operation date/,
    );
    assert.deepEqual(await state(), before);
  }));
test("Quotation source reference retains original date, text and one occurrence", () => {
  const ref = quotationReference("Technical scope", "RO-2026-0002", "2026-11-01");
  assert.equal(ref, "Technical scope\nAgainst quotation RO-2026-0002 dated 01/11/2026");
  assert.equal(quotationReference(ref, "RO-2026-0002", "2026-11-01"), ref);
});

test("Conversion links preserve agreed price, quantity, tax and technical text; incompatible units refuse", () => {
  const original = {
    description: "40000 GPD RO — agreed specification",
    extraDesc: "Existing technical terms",
    unitCode: "SET",
    unitFactor: 1,
    quantity: 1,
    unitPrice: 50000,
    taxRateId: "saved-tax",
    priceIncludesVat: false,
  };
  const item = {
    id: "assembly",
    name: "RO plant",
    sales_description: "RO supply",
    unit: "SET",
    unit_price: 99999,
  };
  const mapped = { ...original, ...linkedSourceLine(original, item) };
  assert.equal(mapped.itemId, "assembly");
  assert.equal(mapped.quantity, 1);
  assert.equal(mapped.unitPrice, 50000);
  assert.equal(mapped.taxRateId, "saved-tax");
  assert.equal(mapped.priceIncludesVat, false);
  assert.match(mapped.extraDesc, /agreed specification/);
  assert.match(mapped.extraDesc, /Existing technical terms/);
  assert.throws(() => linkedSourceLine({ ...original, unitCode: "CTN" }, item), /incompatible/);
});
test("Manufacturing concurrent builds recheck stock and closed periods reject posting without writes", () =>
  withBooks(async (run) => {
    const ids = await seed(run);
    await call(run, "manufacturing.setManufacturingEnabled", { enabled: true });
    const bom = await call(run, "manufacturing.saveManufacturingBOM", {
      itemId: ids.machine,
      name: "Concurrency",
      approve: true,
      lines: [
        { itemId: ids.membrane, quantity: 8 },
        { itemId: ids.vessel, quantity: 2 },
      ],
    });
    const input = () => ({
      draft: {
        requestId: crypto.randomUUID(),
        kind: "BUILD",
        date: TODAY,
        bomId: bom.id,
        quantity: 2,
      },
      post: true,
    });
    const results = await Promise.all([
      run("manufacturing.saveManufacturingOperation", input()),
      run("manufacturing.saveManufacturingOperation", input()),
    ]);
    assert.equal(results.filter((r) => r.ok).length, 1);
    assert.equal(results.filter((r) => !r.ok).length, 1);
    assert.equal(
      Number(
        (await booksQuery("select stock_qty from items where id=$1", [ids.machine]))[0].stock_qty,
      ),
      2,
    );
    const before = await state();
    await booksQuery(
      `insert into year_end_periods(id,start_date,end_date,status,revision,close_id) values('synthetic-closed','${TODAY.slice(0, 4)}-01-01','${TODAY.slice(0, 4)}-12-31','CLOSED',1,'synthetic-close')`,
    );
    await fails(
      run,
      "manufacturing.saveManufacturingOperation",
      { draft: { ...input().draft, quantity: 1 }, post: true },
      /closed/,
    );
    assert.deepEqual(await state(), before);
  }));

test("Assembly quotation converts through proforma to tax invoice with references, stock cost and tax preserved", () =>
  withBooks(async (run) => {
    const ids = await seed(run);
    await call(run, "manufacturing.setManufacturingEnabled", { enabled: true });
    await booksQuery("update settings set quotation_reference_on=true where id='company'"); // Fix 338: the reference text is a Settings switch
    for (const [code, name, type] of [
      ["2000", "Receivables", "ASSET"],
      ["10000", "Sales", "REVENUE"],
      ["6014", "Output tax", "LIABILITY"],
      ["2010", "Input tax", "ASSET"],
      ["12000", "Cost of sales", "EXPENSE"],
    ])
      await booksQuery(
        "insert into accounts(id,code,name,type,is_active) values($1,$2,$3,$4,true) on conflict(code) do nothing",
        [crypto.randomUUID(), code, name, type],
      );
    await booksQuery(
      "insert into customers(id,customer_code,name,address) values('c1','SYNTHETIC-C1','Synthetic customer','Synthetic address')",
    );
    const bom = await call(run, "manufacturing.saveManufacturingBOM", {
      itemId: ids.machine,
      name: "For sale",
      approve: true,
      lines: [
        { itemId: ids.membrane, quantity: 8 },
        { itemId: ids.vessel, quantity: 2 },
      ],
    });
    await call(run, "manufacturing.saveManufacturingOperation", {
      draft: {
        requestId: crypto.randomUUID(),
        kind: "BUILD",
        date: TODAY,
        bomId: bom.id,
        quantity: 1,
      },
      post: true,
    });
    const input = {
      customerId: "c1",
      quotationDate: "2026-11-01",
      items: [
        {
          itemId: ids.machine,
          description: "RO according to specification",
          extraDesc: "Technical terms",
          quantity: 1,
          unitCode: "SET",
          unitPrice: 50000,
        },
      ],
      vatKind: "STANDARD",
    };
    const quote = await call(run, "quotes.saveQuotation", input);
    const pf = await call(run, "quotes.convertQuotation", { id: quote.id });
    const doc = await call(run, "sales.getProforma", { id: pf.id }, "GET");
    assert.match(
      doc.items[0].extraDesc,
      new RegExp("Against quotation " + quote.quotationNo + " dated 01/11/2026"),
    );
    assert.match(doc.items[0].extraDesc, /Technical terms/);
    assert.equal(doc.items[0].unitPrice, 50000);
    assert.equal(doc.items[0].quantity, 1);
    await booksQuery("update settings set einvoice_enabled=true where id='company'");
    await booksQuery("update places_of_supply set is_default=(upper(name)='AJMAN')");
    const invoice = await call(run, "sales.convertProforma", { id: pf.id });
    const inv = await call(run, "sales.getInvoice", { id: invoice.id }, "GET");
    assert.equal(inv.items[0].itemId, ids.machine);
    assert.match(inv.items[0].extraDesc, /01\/11\/2026/);
    assert.equal(inv.items[0].unitPrice, 50000);
    const stock = (await booksQuery("select stock_qty from items where id=$1", [ids.machine]))[0];
    assert.equal(Number(stock.stock_qty), 0);
    const issues = await booksQuery(
      "select cost_amount from stock_movements where item_id=$1 and type='OUT'",
      [ids.machine],
    );
    assert.equal(issues.length, 1);
    assert.equal(Number(issues[0].cost_amount), 1800);
    await balanced();
    const q2 = await call(run, "quotes.saveQuotation", input);
    const pf2 = await call(run, "sales.saveProforma", {
      customerId: "c1",
      quotationId: q2.id,
      proformaDate: TODAY,
      items: input.items,
      vatKind: "STANDARD",
    });
    const second = await call(run, "sales.getProforma", { id: pf2.id }, "GET");
    assert.match(second.items[0].extraDesc, /01\/11\/2026/);
  }));

test("Unbuild cost allocation keeps zero-cost parts at zero and retains all currency minor units", async () => {
  const { allocateMoney } = await import("../src/lib/money.ts");
  assert.deepEqual(allocateMoney(0.01, [1, 1, 0]), [0.01, 0, 0]);
  const shares = allocateMoney(1800, [800, 1000, 0]);
  assert.deepEqual(shares, [800, 1000, 0]);
  assert.equal(
    shares.reduce((a, b) => a + b, 0),
    1800,
  );
  assert.throws(() => allocateMoney(5, [1, -1]), /allocate/);
});
