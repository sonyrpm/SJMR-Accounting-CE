import assert from "node:assert/strict";
import { BROWSER_SKIP } from "./browser-available.mjs";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { paginatePrintItems } from "../src/lib/print-paginate.ts";
import {
  INVOICE_COL_LABELS,
  invoiceTableCols,
  parsePrintOpts,
  samplePrintDoc,
} from "../src/lib/invoice-theme.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GOLDEN = join(ROOT, "tests", "golden");

function designCtx(over = {}) {
  return {
    itemFontPt: 11,
    totalsFontPt: 12,
    halfPage: false,
    boxed: true,
    showLogo: true,
    showBank: true,
    showTerms: true,
    repeatHeader: true,
    voucher: false,
    hideMoney: false,
    topMm: 0,
    expandTable: true,
    ...over,
  };
}

function pdfPageCount(buf) {
  const text = Buffer.from(buf).toString("latin1");
  const counts = [...text.matchAll(/\/Type\s*\/Pages[\s\S]{0,80}?\/Count\s+(\d+)/g)].map((m) => Number(m[1]));
  if (counts.length) return Math.max(...counts);
  return (text.match(/\/Type\s*\/Page(?!s)/g) || []).length;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- kept for the golden-image checks
function pngSize(buf) {
  if (buf.length < 24 || buf.toString("ascii", 1, 4) !== "PNG") return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test("golden reference invoice files exist", () => {
  const pdf = join(GOLDEN, "SJMR-Accounting-Reference-Invoice.pdf");
  const longPdf = join(GOLDEN, "SJMR-Accounting-Reference-Invoice-2026-0004.pdf");
  assert.ok(existsSync(pdf), "short reference PDF missing");
  assert.ok(existsSync(longPdf), "2026/0004 reference PDF missing");
  assert.match(readFileSync(pdf, "utf8").slice(0, 8), /%PDF/);
  assert.match(readFileSync(longPdf, "utf8").slice(0, 8), /%PDF/);
  assert.equal(pdfPageCount(readFileSync(longPdf)), 2, "golden 2026/0004 must be 2 pages");
});

test("sample 2026/0004 long invoice stays a two-page locked layout", () => {
  const doc = samplePrintDoc("long");
  assert.equal(doc.no, "2026/0004");
  const pages = paginatePrintItems(doc.items, designCtx());
  assert.equal(pages.length, 2, `locked long invoice must be 2 pages, got ${pages.length}`);
  assert.equal(pages[0].isLast, false);
  assert.equal(pages[pages.length - 1].isLast, true);
  assert.ok((pages[pages.length - 1].fillMm || 0) >= 0);
});

test("sample short invoice stays one page with leftover fill", () => {
  const doc = samplePrintDoc("short");
  const pages = paginatePrintItems(doc.items, designCtx());
  assert.equal(pages.length, 1);
  assert.ok(pages[0].fillMm > 10);
});

test("generated 2026/0004 invoice is rendered before it is compared", { skip: BROWSER_SKIP }, async () => {
  const out = mkdtempSync(join(tmpdir(), "sjmr-invoice-"));
  try {
    const { renderDisposableInvoice } = await import("./print-fill-qa.mjs");
    const generatedPath = await renderDisposableInvoice(out, 14, "2026/0004");
    const generated = readFileSync(generatedPath);
    const golden = readFileSync(join(GOLDEN, "SJMR-Accounting-Reference-Invoice-2026-0004.pdf"));
    assert.equal(generatedPath.startsWith(out), true);
    assert.match(generated.subarray(0, 5).toString("latin1"), /^%PDF/);
    assert.equal(pdfPageCount(generated), 2);
    assert.equal(pdfPageCount(generated), pdfPageCount(golden));
    const qa = readFileSync(join(ROOT, "scripts/print-fill-qa.mjs"), "utf8");
    assert.doesNotMatch(qa, /copyFileSync\(\s*join\(GOLDEN/);
    assert.doesNotMatch(qa, /artifacts\/SJMR-Accounting-Reference-Invoice/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("Standard Plus and Corporate layouts stay distinct from Standard", () => {
  const theme = readFileSync(join(ROOT, "src/lib/invoice-theme.ts"), "utf8");
  const sheet = readFileSync(join(ROOT, "src/components/print-sheet.tsx"), "utf8");
  const css = readFileSync(join(ROOT, "src/styles.css"), "utf8");
  assert.match(theme, /id: "tally2"/);
  assert.match(theme, /id: "zoho"/);
  assert.match(theme, /Corporate/);
  assert.match(theme, /Part No/);
  assert.match(theme, /Total Amount/);
  assert.match(sheet, /layout === "tally2"/);
  assert.match(sheet, /layout === "zoho"/);
  assert.match(sheet, /INVOICE_COL_LABELS/);
  assert.match(css, /layout-zoho/);
  assert.match(css, /layout-tally2/);
  assert.match(sheet, /sales_discount_enable/);
  assert.match(sheet, /layout !== "zoho"/);
  assert.match(sheet, /Amount Total Words/);
  assert.match(sheet, /Customer :/);
  assert.match(css, /zoho-name-a/);
});

test("Corporate stacks meta without TRN, drops on-this-account, enlarges invoice number", () => {
  const sheet = readFileSync(join(ROOT, "src/components/print-sheet.tsx"), "utf8");
  const css = readFileSync(join(ROOT, "src/styles.css"), "utf8");
  assert.doesNotMatch(sheet, /on this account/);
  assert.doesNotMatch(sheet, /على هذا الحساب/);
  const zohoMetaStart = sheet.indexOf('className="invoice-refs zoho-meta"');
  const tallyRefsStart = sheet.indexOf('<dl className="invoice-refs">');
  assert.ok(zohoMetaStart > 0 && tallyRefsStart > zohoMetaStart);
  const zohoMeta = sheet.slice(zohoMetaStart, tallyRefsStart);
  assert.doesNotMatch(zohoMeta, /en="TRN"/);
  assert.match(zohoMeta, /Invoice Date/);
  assert.match(zohoMeta, /Due Date/);
  assert.match(zohoMeta, /en="Source"/);
  assert.match(zohoMeta, /Customer Code/);
  assert.match(sheet, /zoho-inv-no/);
  assert.match(sheet, /Invoice: <strong>\{doc\.no\}<\/strong>/);
  const zohoInv = css.match(/layout-zoho \.zoho-inv-no \{[\s\S]*?\}/);
  assert.ok(zohoInv, "Corporate invoice number style missing");
  assert.match(zohoInv[0], /font-weight:\s*700/);
  const pt = zohoInv[0].match(/font-size:\s*([\d.]+)pt/);
  assert.ok(pt && Number(pt[1]) >= 11, "Corporate invoice number must be at least 11pt");
  assert.match(css, /layout-zoho \.zoho-meta/);
  assert.match(css, /layout-zoho \.zoho-meta \{\s*[\s\S]*?grid-template-columns:\s*1fr;/);
  assert.match(css, /--zoho-meta-fs:\s*7pt/);
  assert.match(css, /layout-zoho \.zoho-meta dd \{[\s\S]*?font-size:\s*8pt/);
  const zohoMetaCss = css.slice(css.indexOf(".invoice-a4.layout-zoho .zoho-meta {"));
  const zohoMetaBlock = zohoMetaCss.slice(0, zohoMetaCss.indexOf(".invoice-a4.layout-zoho .invoice-refs dt"));
  assert.match(zohoMetaBlock, /display:\s*flex/);
  assert.match(zohoMetaBlock, /justify-content:\s*space-between/);
  assert.doesNotMatch(zohoMetaBlock, /border-bottom:\s*1px/);
  assert.match(css, /layout-zoho \.invoice-head \{[\s\S]*?border-bottom:\s*0/);
  assert.match(css, /layout-zoho \.invoice-bill \{[\s\S]*?border-inline-end:\s*0/);
  assert.match(css, /\.invoice-head \{[\s\S]*?border-bottom:var\(--inv-line, 1px\) solid var\(--inv-accent\)/);
  assert.match(css, /\.invoice-refs>div:nth-child\(odd\)/);
  const tallyRefs = sheet.slice(tallyRefsStart, tallyRefsStart + 1200);
  assert.match(tallyRefs, /Invoice No/);
  assert.doesNotMatch(tallyRefs, /zoho-meta/);
  assert.doesNotMatch(tallyRefs, /Customer Code/);
});

test("default Standard column set matches 2026/0004 (no Part No, no Total Amount)", () => {
  const opts = parsePrintOpts("{}");
  assert.deepEqual(invoiceTableCols("tally", opts), ["sn", "desc", "qty", "unitPrice", "amount", "vat"]);
  assert.ok(!invoiceTableCols("tally2", opts).includes("partNo"));
  assert.ok(invoiceTableCols("tally2", opts).includes("totalAmount"));
  assert.ok(invoiceTableCols("zoho", opts).includes("partNo"));
  assert.ok(!invoiceTableCols("zoho", opts).includes("totalAmount"));
});

test("column hide removes the column instead of leaving a gap, and labels are canonical", () => {
  const hidden = parsePrintOpts(JSON.stringify({ colQty: false, colUnitPrice: false, colTotalAmount: true, colPartNo: true }));
  const cols = invoiceTableCols("tally", hidden);
  assert.deepEqual(cols, ["sn", "partNo", "desc", "amount", "vat", "totalAmount"]);
  assert.equal(INVOICE_COL_LABELS.unitPrice.en, "Rate");
  assert.equal(INVOICE_COL_LABELS.unitPrice.ar, "السعر");
  assert.equal(INVOICE_COL_LABELS.vat.en, "VAT 5%");
  assert.equal(INVOICE_COL_LABELS.partNo.en, "Part No.");
  assert.equal(INVOICE_COL_LABELS.totalAmount.en, "GROSS");
});

test("Unit and VAT % stay hidden until the design flags are on", () => {
  const off = parsePrintOpts("{}");
  for (const layout of ["tally", "tally2", "zoho"]) {
    const cols = invoiceTableCols(layout, off);
    assert.ok(!cols.includes("unit"));
    assert.ok(!cols.includes("vatPct"));
  }
  const on = parsePrintOpts(JSON.stringify({ colUnit: true, colVatPct: true }));
  assert.deepEqual(invoiceTableCols("tally", on), ["sn", "desc", "qty", "unit", "unitPrice", "amount", "vatPct", "vat"]);
  assert.deepEqual(invoiceTableCols("tally2", on), ["sn", "desc", "qty", "unit", "unitPrice", "amount", "vatPct", "vat", "totalAmount"]);
  assert.deepEqual(invoiceTableCols("zoho", on), ["sn", "partNo", "desc", "qty", "unit", "unitPrice", "vatPct", "vat", "amount"]);
  const voucher = invoiceTableCols("tally", on, { voucher: true });
  assert.ok(!voucher.includes("unit"));
  assert.ok(!voucher.includes("vatPct"));
  assert.deepEqual(invoiceTableCols("tally", on, { deliveryNote: true }), ["sn", "desc", "qty"]);
});

test("Invoice Design exposes Invoice Fields and Columns and Standard total row", () => {
  const design = readFileSync(join(ROOT, "src/routes/_authed/invoice-design.tsx"), "utf8");
  const sheet = readFileSync(join(ROOT, "src/components/print-sheet.tsx"), "utf8");
  assert.match(design, /Invoice Fields and Columns/);
  assert.match(design, /colPartNo/);
  assert.match(design, /colUnit/);
  assert.match(design, /colVatPct/);
  assert.match(design, /sales_discount_enable/);
  assert.match(design, /Show Total Row \(Standard \/ Standard Plus\)/);
  assert.match(sheet, /layout === "tally" \|\| layout === "tally2"/);
  assert.match(sheet, /invoice-col-total/);
  assert.match(sheet, /invoice-a4-fill/);
});

test("proforma, quotation, and credit-note share invoice table fill and design settings", () => {
  const sheet = readFileSync(join(ROOT, "src/components/print-sheet.tsx"), "utf8");
  const design = readFileSync(join(ROOT, "src/routes/_authed/invoice-design.tsx"), "utf8");
  assert.match(
    sheet,
    /expandTable:\s*Boolean\(opts\.expandTable\)\s*&&\s*\(kind === "invoice" \|\|[\s\S]*?kind === "delivery-note"\)\s*&&\s*!halfPage/,
  );
  assert.doesNotMatch(sheet, /expandTable: Boolean\(opts\.expandTable\) && kind === "invoice" && !halfPage/);
  assert.match(sheet, /en="Quotation No"/);
  assert.match(design, /Proformas, Quotations, Credit Notes, and Delivery Notes/);
  assert.match(design, /Expand item table down to the signature line/);
  assert.doesNotMatch(design, /Tax invoices only/);
  assert.doesNotMatch(design, /Other documents stay compact/);
  const short = samplePrintDoc("short");
  const long = samplePrintDoc("long");
  const shortPages = paginatePrintItems(short.items, designCtx());
  const longPages = paginatePrintItems(long.items, designCtx());
  const compact = paginatePrintItems(short.items, designCtx({ expandTable: false }));
  assert.equal(shortPages.length, 1);
  assert.ok(shortPages[0].fillMm > 10, "few-item proforma/quotation/credit-note must fill down to signatures");
  assert.equal(compact[0].fillMm, 0);
  assert.ok(longPages.length >= 2, `long document must paginate, got ${longPages.length}`);
  assert.equal(longPages[0].isLast, false);
  assert.equal(longPages[longPages.length - 1].isLast, true);
  const receipt = paginatePrintItems(short.items, designCtx({ halfPage: true, voucher: true }));
  assert.equal(receipt.length, 1);
  assert.equal(receipt[0].fillMm, 0);
});

test("delivery note uses invoice design fill, only # / Description / Qty, and source invoice number", () => {
  const sheet = readFileSync(join(ROOT, "src/components/print-sheet.tsx"), "utf8");
  const printDoc = readFileSync(join(ROOT, "src/lib/print-doc.ts"), "utf8");
  const theme = readFileSync(join(ROOT, "src/lib/invoice-theme.ts"), "utf8");
  const sales = readFileSync(join(ROOT, "src/lib/server/sales.ts"), "utf8");
  assert.match(theme, /deliveryNote\?: boolean/);
  assert.match(theme, /if \(mode\?\.deliveryNote\) \{[\s\S]*?return sn \? \["sn", "desc", "qty"\] : \["desc", "qty"\]/);
  const opts = parsePrintOpts(JSON.stringify({ colAmount: true, colVat: true, colUnitPrice: true, colPartNo: true, colTotalAmount: true }));
  assert.deepEqual(invoiceTableCols("tally", opts, { deliveryNote: true }), ["sn", "desc", "qty"]);
  assert.deepEqual(invoiceTableCols("zoho", opts, { deliveryNote: true }), ["sn", "desc", "qty"]);
  assert.deepEqual(invoiceTableCols("tally2", opts, { deliveryNote: true }), ["sn", "desc", "qty"]);
  assert.match(sheet, /deliveryNote: kind === "delivery-note"/);
  assert.match(sheet, /en="Invoice Number"/);
  assert.match(sheet, /showColTotal: kind === "delivery-note"/);
  assert.match(sheet, /c === "desc" && kind === "delivery-note"/);
  assert.match(sheet, /c === "qty" \? \(layout === "zoho" \? Number\(sumQty\)\.toFixed\(2\) : sumQty\)/);
  assert.doesNotMatch(sheet, /kind === "receipt" \|\| kind === "payment" \|\| hideMoney/);
  assert.match(printDoc, /invoiceNo: String\(doc\.invoiceNo \|\| ""\)/);
  assert.doesNotMatch(printDoc, /doNo: String\(doc\.invoiceNo \|\| ""\)/);
  assert.match(sales, /i\.invoice_no, i\.po_no/);
  const short = samplePrintDoc("short");
  const filled = paginatePrintItems(short.items, designCtx({ hideMoney: true }));
  assert.equal(filled.length, 1);
  assert.ok(filled[0].fillMm > 10, "short delivery note must fill down to signatures");
});

test("Corporate renders compact independent totals and bounded numbers; Trade enlarges only contact text", { skip: BROWSER_SKIP }, async t => {
  const { rolldown } = await import("rolldown");
  const { chromium } = await import("playwright");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { pathToFileURL } = await import("node:url");
  const dir = mkdtempSync(join(ROOT, ".zoho-render-"));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const bundle = await rolldown({plugins:[{name:"raw-css",resolveId(source,importer){if(source.endsWith(".css")||source.endsWith(".css?raw"))return join(dirname(importer),source);},load(id){if(id.endsWith(".css"))return {code:"",moduleType:"js"};if(id.endsWith(".css?raw"))return {code:`export default ${JSON.stringify(readFileSync(id.slice(0,-4),"utf8"))}`,moduleType:"js"};}}],input:join(ROOT,"src/components/print-sheet.tsx"),platform:"node",resolve:{alias:{"@":join(ROOT,"src")}},external:["react","react/jsx-runtime"],logLevel:"silent"});
  const output = join(dir,"sheet.mjs");
  await bundle.write({file:output,format:"esm"});await bundle.close();
  const { PrintSheet, printSheetCtx } = await import(pathToFileURL(output).href);
  const settings = {company_name:"EXAMPLE WATER TREATMENT TRADING LLC",address:"New Industrial Area, Ajman",currency:"AED",tax_regime:"AE_VAT",invoice_design:"zoho",invoice_lang:"both",invoice_text_size:"small",invoice_header_override:true,invoice_print_opts:JSON.stringify({expandTable:false,words:true,terms:true,notes:true,showSubtotal:false,showTaxable:true,showVatTotal:true,signCustomer:true,signCompany:true,colPartNo:false,colVatPct:false,colQty:true,colUnit:false,colUnitPrice:true,colAmount:true,colVat:true,colTotalAmount:false}),bank_details:"Bank Name: ADCB\nName: EXAMPLE WATER TREATMENT TRADING LLC\nA/C No: 123456789\nIBAN No: AE210030001234567890001"};
  const doc = {...samplePrintDoc(),no:"INV/2026/12345",date:"2026-10-17",poNo:"",doNo:"",customerCode:"CA105",subtotal:3000,discount:0,vatAmount:150,totalAmount:3150,items:Array.from({length:10},(_,i)=>({description:`Maintenance RO Machine ${i+1}`,quantity:1,unit:"NOS",unitPrice:300,amount:300,vatAmount:15,vatRate:5}))};
  const render = (s=settings,d=doc,kind="invoice") => renderToStaticMarkup(createElement(PrintSheet,{kind,settings:s,doc:d}));
  const html = render();
  assert.ok(html.includes("zoho-footer-gap"));
  assert.equal((html.match(/zoho-foot-totals/g)||[]).length,1);
  assert.ok(!html.includes("Payment Communication"));
  assert.ok(!html.includes('en="Source"'));
  assert.ok(!html.includes(">Source<"));
  assert.ok(render(settings,{...doc,poNo:"PO-123"}).includes("PO-123"));
  assert.ok(!render(settings,{...doc,poNo:"PO-123"},"delivery-note").includes("zoho-footer-gap"));
  const browser = await chromium.launch({headless:true});t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1100,height:1600}});
  const css = readFileSync(join(ROOT,"src/styles.css"),"utf8").replace(/@import "tailwindcss";/," ").replace("@theme {",":root {");
  const load = async (s=settings,d=doc) => {await page.setContent(`<style>${css}</style>${render(s,d)}`);await page.evaluate(()=>document.fonts.ready);};
  for (const media of ["screen","print"]) {
    await page.emulateMedia({media});await load();
    const geometry = await page.evaluate(()=>{
      const article=document.querySelector(".invoice-a4"),title=document.querySelector(".zoho-inv-no"),cell=document.querySelector(".zoho-foot-totals"),rows=[...cell.querySelectorAll(".inv-totals-row")],gap=document.querySelector(".zoho-footer-gap div"),left=document.querySelector(".zoho-foot-left"),head=[...document.querySelectorAll("thead th")].find(e=>e.textContent.includes("Description")),dates=[...document.querySelectorAll(".zoho-date-value")];
      const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,height:r.height};};
      return {article:rect(article),title:rect(title),titleOverflow:title.scrollWidth>title.clientWidth,gap:rect(gap).height,left:rect(left),rows:rows.map(rect),leftBorder:getComputedStyle(left).borderBottomWidth,headAlign:head.style.textAlign,headContentLeft:rect(head.querySelector(".inv-bi-en")).left-rect(head).left,dates:dates.map(e=>getComputedStyle(e).fontSize),labelWeight:getComputedStyle(rows[0].querySelector(".inv-totals-label")).fontWeight,arWeight:getComputedStyle(rows[0].querySelector(".invoice-ar")).fontWeight,bodyRows:document.querySelectorAll("tbody tr:not(.invoice-col-total)").length,foot:rect(document.querySelector(".invoice-a4-foot"))};
    });
    assert.equal(geometry.bodyRows,10);
    assert.ok(Math.abs(geometry.gap-16*96/25.4)<1,JSON.stringify(geometry));
    assert.ok(geometry.rows.every(r=>r.height<40),JSON.stringify(geometry.rows));
    assert.ok(geometry.rows[0].top-geometry.left.top<5);
    assert.equal(geometry.leftBorder,"0px");
    assert.equal(geometry.headAlign,"start");
    assert.ok(geometry.headContentLeft<10,"Description text starts at its cell edge");
    assert.ok(geometry.dates.every(size=>Math.abs(parseFloat(size)-12)<.1));
    assert.equal(geometry.labelWeight,geometry.arWeight);
    assert.ok(!geometry.titleOverflow);
    assert.ok(geometry.title.right<=geometry.article.right-20);
    assert.ok(geometry.foot.bottom<=geometry.article.bottom+1);
    // Numeric cell contents have an actual gap even when Qty includes its unit.
    const spacing=await page.evaluate(()=>{const cells=[...document.querySelector("tbody tr").children];const bounds=i=>{const r=document.createRange();r.selectNodeContents(cells[i]);return r.getBoundingClientRect();};const q=bounds(2),rate=bounds(3);return rate.left-q.right;});
    assert.ok(spacing>3,`Qty/Rate gap ${spacing}`);
    await load(settings,{...doc,no:"INV/2026/12345/"+"1234567890".repeat(8)});
    assert.ok(await page.evaluate(()=>{const e=document.querySelector(".zoho-inv-no");return e.scrollWidth<=e.clientWidth+1;}),"long unbroken invoice numbers wrap inside their block");
  }
  const cols = async () => page.locator("colgroup col").evaluateAll(es=>es.map(e=>({name:e.className,width:e.getBoundingClientRect().width})));
  // hand-set widths apply only while "Widen number columns" (Fix 311/313, default on) is unticked
  const handOpts = {...JSON.parse(settings.invoice_print_opts),fitNumbers:false};
  await load({...settings,invoice_print_opts:JSON.stringify(handOpts)});const defaults=await cols();
  const custom = {...settings,invoice_print_opts:JSON.stringify({...handOpts,headerWidths:{qty:18,desc:26,unitPrice:16}})};
  await load(custom);const changed=await cols();
  assert.ok(changed.find(c=>c.name==="col-qty").width>defaults.find(c=>c.name==="col-qty").width);
  // Long documents retain every item once, with a last-page-only gap/totals band.
  const long={...doc,items:Array.from({length:45},(_,i)=>({...doc.items[0],description:`Unique item ${i+1}`}))};
  const longHtml=render(settings,long);
  for(let i=1;i<=45;i++)assert.equal((longHtml.match(new RegExp(`>Unique item ${i}<`,"g"))||[]).length,1);
  assert.equal((longHtml.match(/class="zoho-footer-gap"/g)||[]).length,1);
  assert.equal((longHtml.match(/zoho-foot-totals/g)||[]).length,1);
  await load(settings,long);
  const pages=await page.locator(".invoice-a4").evaluateAll(es=>es.map(e=>({bottom:e.getBoundingClientRect().bottom,foot:e.querySelector(".invoice-a4-foot")?.getBoundingClientRect().bottom||0})));
  assert.ok(pages.every(p=>p.foot<=p.bottom+1),JSON.stringify(pages));
  assert.ok(printSheetCtx("invoice",settings,doc).footMm.last>=16);
  // Trade: only contact text grows by 1 pt; its original line boxes and columns stay the same.
  for(const media of ["screen","print"]) for(const design of ["newcw","newcw2","newcw3","newcw4"]) {
    await page.emulateMedia({media});
    const cw={...settings,invoice_design:design,phone:"050 000 0001, 050 000 0002",email:"info@example.test",website:"www.example.test",vat_trn:"100000000000003",invoice_print_opts:JSON.stringify({...JSON.parse(settings.invoice_print_opts),phone:true,email:true,trn:true,showWebsite:true})};
    await load(cw);
    const measure=()=>page.evaluate(()=>{const rect=e=>{const r=e.getBoundingClientRect();return {width:r.width,height:r.height,top:r.top}};const contact=[...document.querySelectorAll(".invoice-head .invoice-brand-meta")];return {header:rect(document.querySelector(".invoice-head")),columns:rect(document.querySelector(".invoice-brand > div")),company:rect(document.querySelector(".invoice-company")),meta:contact.map(e=>({font:parseFloat(getComputedStyle(e).fontSize),line:parseFloat(getComputedStyle(e).lineHeight)})),trn:parseFloat(getComputedStyle(document.querySelector(".invoice-head .invoice-trn")).fontSize)};});
    const enlarged=await measure();
    await page.addStyleTag({content:".invoice-a4.layout-newcw .invoice-brand-meta { font-size:var(--inv-fs-meta) !important;line-height:1.45; }"});
    const original=await measure();
    assert.equal(enlarged.meta.length,4);
    for(let i=0;i<4;i++) {
      assert.ok(Math.abs(enlarged.meta[i].font-original.meta[i].font-96/72)<.05);
      assert.ok(Math.abs(enlarged.meta[i].line-original.meta[i].line)<.05);
    }
    // Width and position are exact; a height may differ by one pixel because the browser rounds line boxes to the installed font
    // (the same page measured 106.72 here and 107.72 on the machine the numbers were first taken on).
    const sameBox=(a,b,what)=>{
      assert.equal(a.width,b.width,`${design} ${media} ${what} width`);
      assert.equal(a.top,b.top,`${design} ${media} ${what} top`);
      assert.ok(Math.abs(a.height-b.height)<=1.01,`${design} ${media} ${what} height ${a.height} vs ${b.height}`);
    };
    sameBox(enlarged.header,original.header,"header");
    sameBox(enlarged.columns,original.columns,"columns");
    sameBox(enlarged.company,original.company,"company");
    assert.equal(enlarged.trn,original.trn);
  }
});
