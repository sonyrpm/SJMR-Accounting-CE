import { ensureFeatureTables } from "../../desktop/feature-schema.mjs";
import type { Sql } from "@/lib/db";
import { nid } from "@/lib/ids";
import { money } from "@/lib/money";
import { asNum } from "@/lib/app-db";
import {
  postCreditNoteJournal,
  postDebitNoteJournal,
  postInvoiceJournal,
  postJournalEntry,
  postPurchaseJournal,
  postReceiptJournal,
  postVendorPaymentJournal,
  AC,
  itemCogs,
} from "@/lib/journal";
import { maybeRepairBooks, ensureLedgerSchema, ensureKeyboardShortcutsSchema } from "@/lib/books-repair";
import { returnFromInvoice, returnToVendor } from "@/lib/stock";
import { ensurePayrollAccounts, ensurePayrollSchema, seedPayrollDemo } from "@/lib/payroll-schema";
import { ensureChartAccounts, repairMispostedAssetJournal } from "@/lib/chart-migrate";
import { repairImportedStockLinks } from "@/lib/cwv-stock-link";
import { freeStuckProformas } from "@/lib/proforma-free";
import { isLanSql } from "@/lib/lan-sql";
import { writeDefaultCountryOnce } from "@/lib/tax/profile";
import {
  BOOKS_READY_VERSION,
  ensureAuthReady,
  ensureLocalAdmin,
  applyNewCompanyDefaults,
  markBooksReady,
  peekBooksReadyVersion,
  schemaStampMatches,
  writeSchemaStamp,
  seedCoa,
} from "@/lib/ensure-auth";

function isoShift(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

const g = globalThis as typeof globalThis & {
  __awBooksReadyJob__?: Promise<void>;
};

export async function ensureSeeded(sql: Sql, opts?: { empty?: boolean }): Promise<void> {
  const { brandNew } = await ensureAuthReady(sql, opts);
  await ensureBooksReady(sql, { empty: opts?.empty, brandNew });
}

export async function ensureBooksReady(
  sql: Sql,
  opts?: { empty?: boolean; brandNew?: boolean },
): Promise<void> {
  g.__awBooksReadyJob__ ??= (async () => {
    try {
      await runBooksReady(sql, opts);
    } catch (err) {
      g.__awBooksReadyJob__ = undefined;
      throw err;
    }
  })();
  return g.__awBooksReadyJob__;
}

export async function runBooksReady(sql: Sql, opts?: { empty?: boolean; brandNew?: boolean }) {
  // Fix 165: same program build already prepared these books (a restore brings back the stamp of its own build, so it prepares again).
  if (!opts?.brandNew && (await schemaStampMatches(sql))) return;
  await ensurePayrollSchema(sql);
  await ensureLedgerSchema(sql);
  await ensureFeatureTables(sql);
  await ensureKeyboardShortcutsSchema(sql);
  await maybeRepairBooks(sql);
  await ensureChartAccounts(sql);
  await repairMispostedAssetJournal(sql);
  // Fix 318: stock lines of the vyb import linked to their invoice / bill; lines left over after a re-save undone.
  const fixed = await repairImportedStockLinks(sql);
  if (fixed.undone || fixed.left) console.warn("[books] imported stock lines:", JSON.stringify(fixed));
  // Fix 856: proformas left CONVERTED by an invoice that was deleted before Fix 855. A problem here never stops the books from opening.
  try {
    const freed = await freeStuckProformas(sql);
    if (freed.length) console.warn("[books] proformas free again:", freed.join(", "));
  } catch (err) {
    console.warn("[books] stuck proformas not checked:", err instanceof Error ? err.message : err);
  }
  if (opts?.brandNew) {
    await applyNewCompanyDefaults(sql);
    await writeDefaultCountryOnce(sql);
  }

  const ver = await peekBooksReadyVersion(sql);
  const needDemo = Boolean(opts?.brandNew) && !opts?.empty && !isLanSql(sql);
  if (ver >= BOOKS_READY_VERSION && !needDemo) {
    await markBooksReady(sql);
    await writeSchemaStamp(sql);
    return;
  }

  const coaCount = await sql.query<{ n: number }>("select count(*)::int as n from accounts");
  if (Number(coaCount[0]?.n || 0) === 0) await seedCoa(sql);

  if (isLanSql(sql)) {
    const staffRows = await sql.query<{ n: number }>("select count(*)::int as n from staff_users");
    if (Number(staffRows[0]?.n || 0) === 0) await ensureLocalAdmin(sql, { desktopMain: true });
    else await ensureLocalAdmin(sql);
  } else await ensureLocalAdmin(sql);
  await ensurePayrollAccounts(sql);
  try {
    await sql.query(`update accounts set name = 'Sales Discount' where code = '11016'`);
  } catch {
    /* ignore */
  }

  if (needDemo) {
    const existing = await sql.query<{ n: number }>("select count(*)::int as n from customers");
    if (asNum(existing[0]?.n) === 0) await seedDemoCompany(sql);
  }

  await ensureArabicMasters(sql);
  if (needDemo) await seedPayrollDemo(sql);
  await markBooksReady(sql);
  await writeSchemaStamp(sql);
}

async function seedDemoCompany(sql: Sql) {
  const year = new Date().getFullYear();

  const customers = [
    {
      id: "cust-sample-harbour",
      code: "A101",
      name: "Sample Harbour Hotel",
      phone: "06 745 1100",
      address: "Corniche Road, Ajman",
      trn: "100112233400003",
    },
    {
      id: "cust-sharjah-farms",
      code: "S220",
      name: "Sharjah Green Farms",
      phone: "06 531 4400",
      address: "Al Dhaid Road, Sharjah",
      trn: "100223344500003",
    },
    {
      id: "cust-gulf-ro",
      code: "G044",
      name: "Gulf RO Services LLC",
      phone: "050 000 8890",
      address: "Industrial Area 2, Ajman",
      trn: "100334455600003",
    },
    {
      id: "cust-alnoor",
      code: "N018",
      name: "Al Noor Villa Compound",
      phone: "050 000 2211",
      address: "Al Nuaimiya, Ajman",
      trn: null,
    },
    {
      id: "cust-desert-cool",
      code: "D077",
      name: "Desert Cool Trading",
      phone: "04 266 9012",
      address: "Al Quoz, Dubai",
      trn: "100445566700003",
    },
  ];
  for (const c of customers) {
    await sql.query(
      `insert into customers (id, customer_code, name, phone1, address, trn, balance, is_active)
       values ($1,$2,$3,$4,$5,$6,0,true)`,
      [c.id, c.code, c.name, c.phone, c.address, c.trn],
    );
  }

  const items = [
    { id: "item-4040", code: "MEM-4040", name: "RO Membrane 4040", price: 480, cost: 310, stock: 24, unit: "NOS" },
    { id: "item-sed20", code: "FIL-20S", name: '20" Sediment Filter', price: 28, cost: 12, stock: 180, unit: "NOS" },
    { id: "item-pump", code: "PMP-15", name: "High Pressure Pump 1.5HP", price: 1250, cost: 820, stock: 8, unit: "NOS" },
    { id: "item-uv", code: "UV-16", name: "UV Sterilizer 16W", price: 210, cost: 125, stock: 16, unit: "NOS" },
    { id: "item-carbon", code: "FIL-CAR", name: "Carbon Filter Cartridge", price: 35, cost: 14, stock: 140, unit: "NOS" },
    { id: "item-svc", code: "SVC-RO", name: "RO Plant Service Visit", price: 350, cost: 0, stock: 0, unit: "JOB", svc: true },
  ];
  for (const it of items) {
    await sql.query(
      `insert into items (id, code, name, sales_description, unit_price, cost_price, unit, stock_qty, is_service, item_type, is_active)
       values ($1,$2,$3,$3,$4,$5,$6,$7,$8,'BOTH',true)`,
      [it.id, it.code, it.name, it.price, it.cost, it.unit, it.stock, Boolean(it.svc)],
    );
  }
  await sql.query(
    `insert into items (id, code, name, sales_description, purchase_description, unit_price, cost_price, unit, stock_qty, is_service, item_type, item_kind, expense_account, is_active)
     values ('item-tools', 'TLS-FIT', 'Tools & Fittings', 'Tools & Fittings', 'Tools & Fittings', 0, 0, 'NOS', 0, true, 'PURCHASE', 'EXPENSE', '12001', true)
     on conflict (id) do nothing`,
  );

  const vendors = [
    { id: "ven-membranes", code: "V-01", name: "Clear Membranes Trading", phone: "04 330 4411", trn: "100556677800003" },
    { id: "ven-pumpw", code: "V-02", name: "Pump World LLC", phone: "06 742 1188", trn: "100667788900003" },
    { id: "ven-filter", code: "V-03", name: "Filter House Trading", phone: "06 744 2200", trn: null },
  ];
  for (const v of vendors) {
    await sql.query(
      `insert into suppliers (id, supplier_code, name, phone, trn, balance, is_active)
       values ($1,$2,$3,$4,$5,0,true)`,
      [v.id, v.code, v.name, v.phone, v.trn],
    );
  }

  await postJournalEntry(sql, {
    date: isoShift(-40),
    voucherType: "JOURNAL",
    refNo: "OB-001",
    narration: "Opening capital & bank",
    sourceType: "Opening",
    sourceId: "opening",
    lines: [
      { code: AC.BANK, debit: 85000, narration: "Opening ADCB" },
      { code: AC.CASH, debit: 12000, narration: "Opening cash" },
      { code: AC.CAPITAL, credit: 97000, narration: "Opening capital" },
    ],
  });

  const openingStock = money(items.filter((it) => !it.svc).reduce((s, it) => s + it.stock * it.cost, 0));
  if (openingStock > 0.005) {
    await postJournalEntry(sql, {
      date: "2026-01-01",
      voucherType: "JOURNAL",
      refNo: "OB-STK",
      narration: "Opening inventory at cost",
      sourceType: "OpeningStock",
      sourceId: "opening-stock",
      lines: [
        { code: AC.INVENTORY, debit: openingStock, narration: "Opening stock" },
        { code: "9004", credit: openingStock, narration: "Opening balance equity" },
      ],
    });
  }

  type InvSeed = {
    id: string;
    no: string;
    date: string;
    customerId: string;
    customerName: string;
    lines: Array<{ itemId: string; desc: string; extra?: string; qty: number; price: number }>;
  };

  const invSeeds: InvSeed[] = [
    {
      id: "inv-demo-1",
      no: `${year}/0001`,
      date: isoShift(-18),
      customerId: "cust-sample-harbour",
      customerName: "Sample Harbour Hotel",
      lines: [
        { itemId: "item-4040", desc: "RO Membrane 4040", extra: "Filmtec compatible", qty: 8, price: 480 },
        { itemId: "item-sed20", desc: '20" Sediment Filter', extra: "5 micron", qty: 40, price: 28 },
      ],
    },
    {
      id: "inv-demo-2",
      no: `${year}/0002`,
      date: isoShift(-9),
      customerId: "cust-sharjah-farms",
      customerName: "Sharjah Green Farms",
      lines: [
        { itemId: "item-pump", desc: "High Pressure Pump 1.5HP", extra: "Grundfos type", qty: 2, price: 1250 },
        { itemId: "item-uv", desc: "UV Sterilizer 16W", qty: 4, price: 210 },
      ],
    },
    {
      id: "inv-demo-3",
      no: `${year}/0003`,
      date: isoShift(0),
      customerId: "cust-gulf-ro",
      customerName: "Gulf RO Services LLC",
      lines: [
        { itemId: "item-svc", desc: "RO Plant Service Visit", extra: "Quarterly AMC", qty: 1, price: 350 },
        { itemId: "item-carbon", desc: "Carbon Filter Cartridge", qty: 24, price: 35 },
      ],
    },
    {
      id: "inv-demo-4",
      no: `${year}/0004`,
      date: isoShift(0),
      customerId: "cust-alnoor",
      customerName: "Al Noor Villa Compound",
      lines: [
        { itemId: "item-4040", desc: "RO Membrane 4040", qty: 2, price: 480 },
        { itemId: "item-sed20", desc: '20" Sediment Filter', qty: 12, price: 28 },
      ],
    },
  ];

  for (const inv of invSeeds) {
    const prepared = inv.lines.map((l, i) => {
      const amount = money(l.qty * l.price);
      const vat = money(amount * 0.05);
      return { ...l, amount, vat, sort: i };
    });
    const subtotal = money(prepared.reduce((s, l) => s + l.amount, 0));
    const vatAmount = money(prepared.reduce((s, l) => s + l.vat, 0));
    const total = money(subtotal + vatAmount);
    await sql.query(
      `insert into invoices (
        id, invoice_no, invoice_date, customer_id, terms, subtotal, discount,
        vat_amount, total_amount, paid_amount, balance, status
      ) values ($1,$2,$3,$4,'AS AGREED',$5,0,$6,$7,0,$7,'ISSUED')`,
      [inv.id, inv.no, inv.date, inv.customerId, subtotal, vatAmount, total],
    );
    for (const l of prepared) {
      await sql.query(
        `insert into invoice_items
          (id, invoice_id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, sort_order)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [nid(), inv.id, l.itemId, l.desc, l.extra || null, l.qty, l.price, l.amount, l.vat, l.sort],
      );
      if (l.itemId && l.qty > 0) {
        await sql.query("update items set stock_qty = stock_qty - $1 where id = $2 and is_service = false", [
          l.qty,
          l.itemId,
        ]);
        await sql.query(
          `insert into stock_movements (id, item_id, type, quantity, reference, remarks, move_date, unit_cost)
           values ($1,$2,'OUT',$3,$4,'Tax invoice',$5,$6)`,
          [nid(), l.itemId, l.qty, inv.no, inv.date, items.find((it) => it.id === l.itemId)?.cost || 0],
        );
      }
    }
    await sql.query("update customers set balance = balance + $1 where id = $2", [total, inv.customerId]);
    const cogs = await itemCogs(
      sql,
      inv.lines.map((l) => ({ itemId: l.itemId, quantity: l.qty })),
    );
    await postInvoiceJournal(sql, {
      id: inv.id,
      invoiceNo: inv.no,
      invoiceDate: inv.date,
      subtotal,
      discount: 0,
      vatAmount,
      totalAmount: total,
      customerName: inv.customerName,
      cogs,
    });
  }

  const rec1Total = 2500;
  await sql.query(
    `insert into receipts
      (id, receipt_no, receipt_date, customer_id, invoice_id, amount, discount_amount,
       payment_method, cash_account, prev_balance)
     values ('rec-demo-1','RV-00001',$1,'cust-sample-harbour','inv-demo-1',$2,0,'BANK_TRANSFER','ADCB',0)`,
    [isoShift(-10), rec1Total],
  );
  await sql.query("update customers set balance = balance - $1 where id = 'cust-sample-harbour'", [rec1Total]);
  await sql.query(
    `update invoices set paid_amount = paid_amount + $1, balance = balance - $1, status = 'PARTIALLY_PAID'
     where id = 'inv-demo-1'`,
    [rec1Total],
  );
  await postReceiptJournal(sql, {
    id: "rec-demo-1",
    receiptNo: "RV-00001",
    receiptDate: isoShift(-10),
    amount: rec1Total,
    paymentMethod: "BANK_TRANSFER",
    cashAccount: "ADCB",
    customerName: "Sample Harbour Hotel",
  });

  await sql.query(
    `insert into receipts
      (id, receipt_no, receipt_date, customer_id, invoice_id, amount, discount_amount, payment_method, cash_account, prev_balance)
     values ('rec-demo-2','RV-00002',$1,'cust-sharjah-farms','inv-demo-2',1500,0,'CASH','Cash Account-1',0)`,
    [isoShift(0)],
  );
  await sql.query("update customers set balance = balance - 1500 where id = 'cust-sharjah-farms'");
  await sql.query(
    `update invoices set paid_amount = paid_amount + 1500, balance = greatest(0, balance - 1500),
       status = case when balance - 1500 <= 0.001 then 'PAID' else 'PARTIALLY_PAID' end
     where id = 'inv-demo-2'`,
  );
  await postReceiptJournal(sql, {
    id: "rec-demo-2",
    receiptNo: "RV-00002",
    receiptDate: isoShift(0),
    amount: 1500,
    paymentMethod: "CASH",
    cashAccount: "Cash Account-1",
    customerName: "Sharjah Green Farms",
  });

  await sql.query(
    `insert into proformas (
      id, proforma_no, proforma_date, customer_id, terms, subtotal, discount, vat_amount,
      total_amount, paid_amount, balance, status
    ) values (
      'pro-demo-1','PRO/0001',$1,'cust-desert-cool','50% ADVANCE',4000,0,200,4200,0,4200,'ISSUED'
    )`,
    [isoShift(-3)],
  );
  await sql.query(
    `insert into proforma_items (id, proforma_id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, sort_order)
     values ($1,'pro-demo-1','item-pump','High Pressure Pump 1.5HP','With control panel',2,1250,2500,125,0)`,
    [nid()],
  );
  await sql.query(
    `insert into proforma_items (id, proforma_id, item_id, description, quantity, unit_price, amount, vat_amount, sort_order)
     values ($1,'pro-demo-1','item-4040','RO Membrane 4040',3,480,1440,72,1)`,
    [nid()],
  );

  await sql.query(
    `insert into purchase_orders (
      id, po_no, po_date, supplier_id, subtotal, discount, vat_amount, total_amount, status, notes
    ) values (
      'po-demo-1','PO/0001',$1,'ven-membranes',6200,0,310,6510,'SENT','Membranes Q3 stock'
    )`,
    [isoShift(-12)],
  );
  await sql.query(
    `insert into purchase_order_items (id, po_id, item_id, description, quantity, unit_price, amount, vat_amount, sort_order)
     values ($1,'po-demo-1','item-4040','RO Membrane 4040',20,310,6200,310,0)`,
    [nid()],
  );

  const pSub = 2480;
  const pVat = money(pSub * 0.05);
  const pTot = money(pSub + pVat);
  await sql.query(
    `insert into purchases (
      id, purchase_no, purchase_date, supplier_id, supplier_inv_no, purchase_order_id,
      subtotal, discount, vat_amount, total_amount, paid_amount, balance, status
    ) values (
      'pur-demo-1','PUR/0001',$1,'ven-filter','FH-8891',null,$2,0,$3,$4,0,$4,'ISSUED'
    )`,
    [isoShift(-6), pSub, pVat, pTot],
  );
  await sql.query(
    `insert into purchase_items (id, purchase_id, item_id, description, extra_desc, quantity, unit_price, amount, vat_amount, sort_order)
     values ($1,'pur-demo-1','item-sed20','20" Sediment Filter','Bulk carton',80,12,960,48,0)`,
    [nid()],
  );
  await sql.query(
    `insert into purchase_items (id, purchase_id, item_id, description, quantity, unit_price, amount, vat_amount, sort_order)
     values ($1,'pur-demo-1','item-carbon','Carbon Filter Cartridge',80,19,1520,76,1)`,
    [nid()],
  );
  await sql.query("update suppliers set balance = balance + $1 where id = 'ven-filter'", [pTot]);
  await sql.query("update items set stock_qty = stock_qty + 80 where id = 'item-sed20'");
  await sql.query("update items set stock_qty = stock_qty + 80 where id = 'item-carbon'");
  await sql.query(
    `insert into stock_movements (id, item_id, type, quantity, reference, remarks, move_date, unit_cost)
     values ($1,'item-sed20','IN',80,'PUR/0001','Purchase',$2,12)`,
    [nid(), isoShift(-6)],
  );
  await sql.query(
    `insert into stock_movements (id, item_id, type, quantity, reference, remarks, move_date, unit_cost)
     values ($1,'item-carbon','IN',80,'PUR/0001','Purchase',$2,19)`,
    [nid(), isoShift(-6)],
  );
  await postPurchaseJournal(sql, {
    id: "pur-demo-1",
    purchaseNo: "PUR/0001",
    purchaseDate: isoShift(-6),
    subtotal: pSub,
    vatAmount: pVat,
    totalAmount: pTot,
    supplierName: "Filter House Trading",
    chargeType: "STOCK",
  });

  await sql.query(
    `insert into vendor_payments
      (id, payment_no, payment_date, supplier_id, purchase_id, amount, discount_amount, payment_method, cash_account)
     values ('vp-demo-1','PV-0001',$1,'ven-filter','pur-demo-1',1000,0,'CASH','Cash Account-1')`,
    [isoShift(-2)],
  );
  await sql.query("update suppliers set balance = balance - 1000 where id = 'ven-filter'");
  await sql.query(
    `update purchases set paid_amount = 1000, balance = $1, status = 'PARTIALLY_PAID' where id = 'pur-demo-1'`,
    [money(pTot - 1000)],
  );
  await postVendorPaymentJournal(sql, {
    id: "vp-demo-1",
    paymentNo: "PV-0001",
    paymentDate: isoShift(-2),
    amount: 1000,
    paymentMethod: "CASH",
    cashAccount: "Cash Account-1",
    supplierName: "Filter House Trading",
  });

  const cnAmt = 147;
  const cnVat = 7;
  await sql.query(
    `insert into credit_notes (id, credit_note_no, credit_date, customer_id, invoice_id, amount, vat_amount, reason)
     values ('cn-demo-1','CN/0001',$1,'cust-alnoor','inv-demo-4',$2,$3,'Damaged sediment filters returned')`,
    [isoShift(-1), cnAmt, cnVat],
  );
  await sql.query("update customers set balance = balance - $1 where id = 'cust-alnoor'", [cnAmt]);
  const cnCogs = await returnFromInvoice(sql, "inv-demo-4", money(cnAmt - cnVat), "CN/0001", isoShift(-1));
  await postCreditNoteJournal(sql, {
    id: "cn-demo-1",
    creditNoteNo: "CN/0001",
    creditDate: isoShift(-1),
    amount: cnAmt,
    vatAmount: cnVat,
    customerName: "Al Noor Villa Compound",
    cogs: cnCogs,
  });
  try {
    await sql.query(
      `update invoices set credit_amount = coalesce(credit_amount,0) + $1,
         balance = greatest(0, balance - $1),
         status = case when balance - $1 <= 0.001 then 'PAID' else 'PARTIALLY_PAID' end
       where id = 'inv-demo-4'`,
      [cnAmt],
    );
  } catch {
    await sql.query(`update invoices set balance = greatest(0, balance - $1) where id = 'inv-demo-4'`, [cnAmt]);
  }

  const dnAmt = 52.5;
  const dnVat = money((dnAmt * 5) / 105);
  try {
    await sql.query(
      `insert into debit_notes (id, debit_note_no, debit_date, supplier_id, purchase_id, amount, vat_amount, reason, charge_type)
       values ('dn-demo-1','DN/0001',$1,'ven-filter','pur-demo-1',$2,$3,'Damaged sediment filters returned to vendor','STOCK')`,
      [isoShift(0), dnAmt, dnVat],
    );
    await sql.query("update suppliers set balance = balance - $1 where id = 'ven-filter'", [dnAmt]);
    await returnToVendor(sql, "pur-demo-1", money(dnAmt - dnVat), "DN/0001", isoShift(0));
    await postDebitNoteJournal(sql, {
      id: "dn-demo-1",
      debitNoteNo: "DN/0001",
      debitDate: isoShift(0),
      amount: dnAmt,
      vatAmount: dnVat,
      supplierName: "Filter House Trading",
      chargeType: "STOCK",
    });
    try {
      await sql.query(
        `update purchases set debit_amount = coalesce(debit_amount,0) + $1,
           balance = greatest(0, balance - $1),
           status = case when balance - $1 <= 0.001 then 'PAID' else 'PARTIALLY_PAID' end
         where id = 'pur-demo-1'`,
        [dnAmt],
      );
    } catch {
      await sql.query("update purchases set balance = greatest(0, balance - $1) where id = 'pur-demo-1'", [dnAmt]);
    }
  } catch (err) {
    console.error("seed debit note", err);
  }

  await sql.query(
    "update settings set next_invoice_no = 5, next_proforma_no = 2, next_receipt_no = 3, next_credit_note_no = 2, next_purchase_no = 2, next_purchase_order_no = 2, next_vendor_payment_no = 2, next_debit_note_no = 2 where id = 'company'",
  );
}

async function ensureArabicMasters(sql: Sql) {
  const customers: Array<[string, string]> = [
    ["cust-sample-harbour", "فندق عجمان بيرل"],
    ["cust-sharjah-farms", "مزارع الشارقة الخضراء"],
    ["cust-gulf-ro", "خدمات الخليج للتناضح العكسي ذ.م.م"],
    ["cust-alnoor", "مجمع فيلات النور"],
    ["cust-desert-cool", "صحراء كول للتجارة"],
  ];
  for (const [id, ar] of customers) {
    await sql.query(
      `update customers set name_ar = $1 where id = $2 and (name_ar is null or name_ar = '')`,
      [ar, id],
    );
  }
  const items: Array<[string, string]> = [
    ["item-4040", "غشاء تناضح عكسي 4040"],
    ["item-sed20", "فلتر رواسب 20 بوصة"],
    ["item-pump", "مضخة ضغط عالي 1.5 حصان"],
    ["item-uv", "معقم أشعة فوق بنفسجية 16 واط"],
    ["item-carbon", "خرطوشة فلتر كربون"],
    ["item-svc", "زيارة صيانة محطة تناضح عكسي"],
  ];
  for (const [id, ar] of items) {
    await sql.query(
      `update items set name_ar = $1 where id = $2 and (name_ar is null or name_ar = '')`,
      [ar, id],
    );
  }
}

