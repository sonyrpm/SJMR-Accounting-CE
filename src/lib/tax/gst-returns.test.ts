import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildIrnJson, irnDate, irnProblems, irnUnit, type IrnInput } from "./packs/in/irn.ts";
import { buildGstr1, buildGstr3b, buildItcRows, noteLinesFromInvoice, type GstLine, type GstPurchaseDoc, type GstSaleDoc } from "./packs/in/gstr.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const SELLER = { gstin: "27AAPFU0939F1ZV", name: "G India Trading Private Limited", address: "12 Link Road", city: "Mumbai", pin: "400001", stateCode: "27" };
const BUYER = { gstin: "29AAACH7409R1ZX", name: "Bengaluru Buyer", address: "5 MG Road", city: "Bengaluru", pin: "560001", stateCode: "29", placeOfSupply: "29" };
const item = (over: Partial<IrnInput["items"][number]> = {}): IrnInput["items"][number] => ({
  description: "Basmati rice", isService: false, hsn: "100630", qty: 2, unit: "KG", unitPrice: 100, gross: 200, discount: 0, taxable: 200, ratePct: 18, igst: 36, cgst: 0, sgst: 0, ...over,
});
const input = (over: Partial<IrnInput> = {}): IrnInput => ({ docType: "INV", number: "2026/0002", date: "2026-10-11", reverseCharge: false, seller: SELLER, buyer: BUYER, items: [item()], roundOff: 0, ...over });

test("e-invoice: a valid inter-state invoice becomes the IRP 1.1 JSON", () => {
  assert.deepEqual(irnProblems(input()), []);
  const f = buildIrnJson(input()) as Record<string, any>;
  assert.equal(f.Version, "1.1");
  assert.deepEqual(f.TranDtls, { TaxSch: "GST", SupTyp: "B2B", RegRev: "N", IgstOnIntra: "N" });
  assert.deepEqual(f.DocDtls, { Typ: "INV", No: "2026/0002", Dt: "11/10/2026" });
  assert.equal(f.SellerDtls.Gstin, "27AAPFU0939F1ZV");
  assert.equal(f.SellerDtls.Pin, 400001);
  assert.equal(f.BuyerDtls.Pos, "29");
  const it = f.ItemList[0];
  assert.deepEqual([it.SlNo, it.HsnCd, it.Unit, it.Qty, it.UnitPrice, it.TotAmt, it.AssAmt, it.GstRt, it.IgstAmt, it.CgstAmt, it.SgstAmt, it.TotItemVal], ["1", "100630", "KGS", 2, 100, 200, 200, 18, 36, 0, 0, 236]);
  assert.deepEqual(f.ValDtls, { AssVal: 200, CgstVal: 0, SgstVal: 0, IgstVal: 36, CesVal: 0, Discount: 0, OthChrg: 0, RndOffAmt: 0, TotInvVal: 236 });
  assert.equal(f.RefDtls, undefined);
});

test("e-invoice: intra-state splits CGST / SGST, the round-off and a credit note's reference are carried", () => {
  const f = buildIrnJson(input({
    docType: "CRN", number: "CN-7", roundOff: -0.4, preceding: { number: "2026/0001", date: "2026-10-01" },
    buyer: { ...BUYER, gstin: "27AAACH7409R1Z1", stateCode: "27", placeOfSupply: "27" }, items: [item({ igst: 0, cgst: 18, sgst: 18 })],
  })) as Record<string, any>;
  assert.equal(f.DocDtls.Typ, "CRN");
  assert.deepEqual(f.ValDtls, { AssVal: 200, CgstVal: 18, SgstVal: 18, IgstVal: 0, CesVal: 0, Discount: 0, OthChrg: 0, RndOffAmt: -0.4, TotInvVal: 235.6 });
  assert.deepEqual(f.RefDtls, { PrecDocDtls: [{ InvNo: "2026/0001", InvDt: "01/10/2026" }] });
});

test("e-invoice: everything the portal would refuse is listed in plain words", () => {
  const bad = irnProblems(input({
    number: "0-bad number",
    seller: { ...SELLER, gstin: "27AAPFU0939F1ZW", pin: "12", city: "" },
    buyer: { ...BUYER, gstin: "", address: "", placeOfSupply: "99x" },
    items: [item({ hsn: "12", qty: 0, igst: 36, cgst: 10 })],
  }));
  const text = bad.join("\n");
  assert.match(text, /Company GSTIN: .*check character/);
  assert.match(text, /Company city must be at least 3 characters/);
  assert.match(text, /Company PIN code must be 6 digits/);
  assert.match(text, /no GSTIN: an e-invoice is only for a sale to a registered business/);
  assert.match(text, /Buyer address is empty/);
  assert.match(text, /place of supply of the document is not a GST state/);
  assert.match(text, /Document number/);
  assert.match(text, /HSN \/ SAC is missing/);
  assert.match(text, /quantity must be more than zero/);
  assert.match(text, /IGST and CGST \/ SGST on the same item/);
  assert.throws(() => buildIrnJson(input({ items: [] })), /no items/);
  assert.match(irnProblems(input({ docType: "CRN" })).join(" "), /needs the invoice it refers to/);
  assert.match(irnProblems(input({ buyer: { ...BUYER, stateCode: "27", placeOfSupply: "27" } })).join(" "), /IGST charged but the place of supply is the company's own State/);
  assert.match(irnProblems(input({ items: [item({ igst: 0, cgst: 18, sgst: 18 })] })).join(" "), /CGST \/ SGST charged on a supply to another State/);
  assert.equal(irnUnit("Kg"), "KGS");
  assert.equal(irnUnit("nos"), "NOS");
  assert.equal(irnUnit("drum"), "OTH");
  assert.equal(irnDate("2026-01-05"), "05/01/2026");
});

const L = (over: Partial<GstLine> = {}): GstLine => ({ hsn: "100630", description: "Rice", unit: "KG", qty: 2, ratePct: 18, taxable: 200, igst: 0, cgst: 18, sgst: 18, ...over });
const doc = (over: Partial<GstSaleDoc> = {}): GstSaleDoc => ({
  kind: "INV", number: "I1", date: "2026-10-05", value: 236, buyerGstin: "29AAACH7409R1ZX", buyerName: "B", placeOfSupply: "27", reverseCharge: false, taxKind: "STANDARD", lines: [L()], ...over,
});

test("GSTR-1: B2B, B2CL, B2CS, notes, HSN and nil sections", () => {
  const docs: GstSaleDoc[] = [
    doc({ number: "I1" }),
    doc({ number: "I2", placeOfSupply: "29", lines: [L({ igst: 36, cgst: 0, sgst: 0 })] }),
    doc({ number: "I3", buyerGstin: "", value: 118, lines: [L({ taxable: 100, cgst: 9, sgst: 9 })] }),
    doc({ number: "I4", buyerGstin: "", value: 118, lines: [L({ taxable: 100, cgst: 9, sgst: 9 })] }),
    doc({ number: "I5", buyerGstin: "", placeOfSupply: "29", value: 236000, lines: [L({ taxable: 200000, igst: 36000, cgst: 0, sgst: 0 })] }),
    doc({ number: "I6", buyerGstin: "", placeOfSupply: "29", value: 118, lines: [L({ taxable: 100, igst: 18, cgst: 0, sgst: 0 })] }),
    doc({ number: "I7", taxKind: "EXEMPT", value: 50, lines: [L({ hsn: "1001", ratePct: 0, taxable: 50, cgst: 0, sgst: 0, igst: 0 })] }),
    doc({ number: "I8", taxKind: "ZERO", value: 10, lines: [L({ ratePct: 0, taxable: 10, cgst: 0, sgst: 0 })] }),
    doc({ kind: "CRN", number: "C1", value: 118, lines: [L({ taxable: 100, cgst: 9, sgst: 9 })], preceding: { number: "I1", date: "2026-10-05", value: 236 } }),
    doc({ kind: "CRN", number: "C2", buyerGstin: "", value: 59, lines: [L({ taxable: 50, cgst: 4.5, sgst: 4.5 })], preceding: { number: "I3", date: "2026-10-05", value: 118 } }),
  ];
  const g = buildGstr1({ gstin: "27AAPFU0939F1ZV", stateCode: "27", from: "2026-10-01", to: "2026-10-31", docs, cancelledInvoices: 1 });
  assert.equal(g.b2b.length, 1);
  assert.equal(g.b2b[0].ctin, "29AAACH7409R1ZX");
  assert.deepEqual(g.b2b[0].inv.map((i) => [i.inum, i.idt, i.val, i.pos]), [["I1", "05-10-2026", 236, "27"], ["I2", "05-10-2026", 236, "29"]]);
  assert.deepEqual(g.b2b[0].inv[0].itms, [{ num: 1, itm_det: { rt: 18, txval: 200, iamt: 0, camt: 18, samt: 18, csamt: 0 } }]);
  assert.deepEqual(g.b2cl.map((x) => [x.pos, x.inv.map((i) => i.inum)]), [["29", ["I5"]]]);
  // B2CS: I3 + I4 intra (200 taxable, minus the 50 note C2), I6 inter
  const intra = g.b2cs.find((x) => x.sply_ty === "INTRA")!;
  assert.deepEqual([intra.pos, intra.rt, intra.txval, intra.camt, intra.samt], ["27", 18, 150, 13.5, 13.5]);
  const inter = g.b2cs.find((x) => x.sply_ty === "INTER")!;
  assert.deepEqual([inter.pos, inter.txval, inter.iamt], ["29", 100, 18]);
  assert.equal(g.cdnr[0].nt[0].ntty, "C");
  assert.equal(g.cdnr[0].nt[0].val, 118);
  assert.deepEqual(g.cdnur, []);
  assert.deepEqual(g.nil, [{ sply_ty: "INTRAB2B", expt_amt: 50, nil_amt: 0, ngsup_amt: 0 }]);
  assert.equal(g.docs.total, 8);
  assert.equal(g.docs.cancelled, 1);
  assert.equal(g.docs.from, "I1");
  assert.equal(g.docs.to, "I8");
  assert.match(g.warnings.join(" "), /1 zero-rated document/);
  // HSN: rice at 18% = I1 + I2 + I3 + I4 + I5 + I6 minus the notes; the exempt line has its own row
  const rice = g.hsn.find((h) => h.hsn_sc === "100630")!;
  assert.equal(rice.txval, 200 + 200 + 100 + 100 + 200000 + 100 - 100 - 50);
  assert.equal(rice.uqc, "KGS");
  assert.ok(g.hsn.some((h) => h.hsn_sc === "1001" && h.txval === 50));
});

test("GSTR-1: a note on a large inter-state sale to an unregistered buyer goes to CDNUR", () => {
  const g = buildGstr1({
    gstin: "27AAPFU0939F1ZV", stateCode: "27", from: "2026-10-01", to: "2026-10-31",
    docs: [doc({ kind: "CRN", number: "C9", buyerGstin: "", placeOfSupply: "29", value: 118, lines: [L({ taxable: 100, igst: 18, cgst: 0, sgst: 0 })], preceding: { number: "I5", date: "2026-10-05", value: 236000 } })],
  });
  assert.equal(g.cdnur.length, 1);
  assert.equal(g.cdnur[0].typ, "B2CL");
  assert.deepEqual(g.b2cs, []);
});

test("GSTR-3B and the input credit list", () => {
  const sales: GstSaleDoc[] = [
    doc({ number: "I1" }),
    doc({ number: "I3", buyerGstin: "", placeOfSupply: "29", value: 118, lines: [L({ taxable: 100, igst: 18, cgst: 0, sgst: 0 })] }),
    doc({ number: "I7", taxKind: "EXEMPT", lines: [L({ ratePct: 0, taxable: 50, cgst: 0, sgst: 0 })] }),
    doc({ number: "I8", taxKind: "ZERO", lines: [L({ ratePct: 0, taxable: 10, cgst: 0, sgst: 0 })] }),
    doc({ kind: "CRN", number: "C1", lines: [L({ taxable: 100, cgst: 9, sgst: 9 })] }),
  ];
  const p = (over: Partial<GstPurchaseDoc> = {}): GstPurchaseDoc => ({ kind: "BILL", number: "B1", date: "2026-10-03", supplierGstin: "29AAACH7409R1ZX", supplierName: "S", supplierState: "29", taxKind: "STANDARD", taxable: 1000, igst: 180, cgst: 0, sgst: 0, value: 1180, recoverable: true, ...over });
  const purchases: GstPurchaseDoc[] = [
    p(),
    p({ number: "B2", supplierState: "27", igst: 0, cgst: 90, sgst: 90 }),
    p({ number: "B3", taxKind: "REVERSE", taxable: 500, igst: 90, value: 500 }),
    p({ number: "B4", taxKind: "EXEMPT", taxable: 300, igst: 0, value: 300 }),
    p({ number: "B5", recoverable: false, taxable: 100, igst: 18, value: 118 }),
    p({ kind: "DBN", number: "D1", taxable: 100, igst: 18, value: 118 }),
  ];
  const t = buildGstr3b({ stateCode: "27", from: "2026-10-01", to: "2026-10-31", sales, purchases });
  assert.deepEqual([t.outward.txval, t.outward.iamt, t.outward.camt, t.outward.samt], [200, 18, 9, 9]); // I1 + I3 - C1
  assert.equal(t.nilExempt.txval, 50);
  assert.equal(t.zeroRated.txval, 10);
  assert.deepEqual(t.unregistered, [{ pos: "29", txval: 100, iamt: 18 }]);
  assert.deepEqual([t.reverse.txval, t.reverse.iamt], [500, 90]);
  // B5 is blocked credit: it is in 4(A) with the rest and taken off again in 4(D), so the net credit is only what can be claimed
  assert.deepEqual([t.itc.rcm.iamt, t.itc.other.iamt, t.itc.other.camt, t.itc.other.samt], [90, 180 + 18 - 18, 90, 90]);
  assert.equal(t.itc.reversed.iamt, 0);
  assert.equal(t.itc.ineligible.iamt, 18);
  assert.equal(t.itc.net.iamt, 90 + 180 - 18);
  assert.deepEqual(t.inwardExempt, { inter: 300, intra: 0 });
  assert.deepEqual(t.payable, { igst: 18 + 90, cgst: 9, sgst: 9 });
  assert.match(t.warnings.join(" "), /debit notes reduce the input credit/);
  const itc = buildItcRows(purchases);
  assert.equal(itc.length, 5);
  assert.equal(itc.find((x) => x.number === "B3")!.eligible, "Reverse charge");
  assert.equal(itc.find((x) => x.number === "B5")!.eligible, "No (blocked)");
  assert.equal(itc.find((x) => x.number === "D1")!.total, -18);
});

test("a note without lines takes its lines from the invoice: sums are exact", () => {
  const inv = [L({ taxable: 100, cgst: 9, sgst: 9 }), L({ hsn: "998313", ratePct: 5, taxable: 300, cgst: 7.5, sgst: 7.5 })];
  const out = noteLinesFromInvoice(inv, 50, 8.25);
  assert.equal(out.reduce((a, l) => a + l.taxable, 0), 50);
  assert.equal(Math.round(out.reduce((a, l) => a + l.cgst + l.sgst + l.igst, 0) * 100) / 100, 8.25);
  assert.deepEqual(out.map((l) => [l.hsn, l.ratePct]), [["100630", 18], ["998313", 5]]);
  assert.deepEqual(noteLinesFromInvoice([], 50, 9), []);
});

test("wiring: the screen, the invoice menu and the server functions use these builders", () => {
  const server = read("src/lib/server/gst-returns.ts");
  assert.ok(server.includes("buildGstr1(") && server.includes("buildGstr3b(") && server.includes("buildIrnJson(input)"));
  assert.ok(server.includes('const NOT_INDIA'));
  assert.ok(read("src/components/invoice-form.tsx").includes('irnFile({ data: { kind: "invoice", id: currentId } })'));
  assert.ok(read("src/components/app-shell.tsx").includes('href: "/gst-returns"'));
  assert.match(read("migrations/0067_party_city_pincode.sql"), /settings add column if not exists city text;[\s\S]*customers add column if not exists pincode text;/);
  assert.ok(read("src/lib/books-repair.ts").includes("customers add column if not exists pincode text"));
});
