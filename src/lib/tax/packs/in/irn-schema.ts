/**
 * Independent check of an e-invoice JSON against the portal's published rules (IRP schema 1.1): field names, types,
 * lengths, patterns and the arithmetic the portal re-computes (item, document, one rupee tolerance).
 * It does not use the builder's own helpers, so a mistake in the builder cannot hide itself here.
 * Pure. Returns plain sentences; empty = nothing the portal's schema check would refuse.
 */
type Rec = Record<string, unknown>;
const GSTIN = /^[0-9]{2}[0-9A-Z]{13}$/;
const DATE = /^(0[1-9]|[12][0-9]|3[01])\/(0[1-9]|1[0-2])\/(19|20)[0-9]{2}$/;
const DOCNO = /^[A-Za-z1-9][A-Za-z0-9/-]{0,15}$/;
const TOL = 1;

const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const decimals = (n: number) => { const s = String(n); const i = s.indexOf("."); return i < 0 ? 0 : s.length - i - 1; };

function party(p: unknown, where: string, out: string[], withPos: boolean) {
  const o = (p && typeof p === "object" ? p : {}) as Rec;
  if (!isStr(o.Gstin) || !GSTIN.test(o.Gstin)) out.push(`${where}: GSTIN must be 15 letters / digits.`);
  if (!isStr(o.LglNm) || o.LglNm.length < 3 || o.LglNm.length > 100) out.push(`${where}: legal name must be 3 to 100 characters.`);
  if (!isStr(o.Addr1) || o.Addr1.length < 1 || o.Addr1.length > 100) out.push(`${where}: address line 1 must be 1 to 100 characters.`);
  if (!isStr(o.Loc) || o.Loc.length < 3 || o.Loc.length > 50) out.push(`${where}: city / location must be 3 to 50 characters.`);
  if (!isNum(o.Pin) || !Number.isInteger(o.Pin) || o.Pin < 100000 || o.Pin > 999999) out.push(`${where}: PIN code must be a 6-digit number.`);
  if (!isStr(o.Stcd) || !/^[0-9]{2}$/.test(o.Stcd)) out.push(`${where}: state code must be 2 digits.`);
  if (withPos && (!isStr(o.Pos) || !/^[0-9]{2}$/.test(o.Pos))) out.push(`${where}: place of supply must be 2 digits.`);
}

export function irpSchemaProblems(file: unknown): string[] {
  const out: string[] = [];
  const f = (file && typeof file === "object" ? file : {}) as Rec;
  if (f.Version !== "1.1") out.push('Version must be "1.1".');
  const t = (f.TranDtls || {}) as Rec;
  if (t.TaxSch !== "GST") out.push('Tax scheme must be "GST".');
  if (!["B2B", "SEZWP", "SEZWOP", "EXPWP", "EXPWOP", "DEXP"].includes(String(t.SupTyp))) out.push("Supply type is not one the portal knows.");
  if (t.RegRev !== "Y" && t.RegRev !== "N") out.push("Reverse charge must be Y or N.");
  if (t.IgstOnIntra !== "Y" && t.IgstOnIntra !== "N") out.push("IGST on intra must be Y or N.");
  const d = (f.DocDtls || {}) as Rec;
  if (!["INV", "CRN", "DBN"].includes(String(d.Typ))) out.push("Document type must be INV, CRN or DBN.");
  if (!isStr(d.No) || !DOCNO.test(d.No)) out.push("Document number: 1 to 16 letters, digits, / or -, not starting with 0, / or -.");
  if (!isStr(d.Dt) || !DATE.test(d.Dt)) out.push("Document date must be dd/mm/yyyy.");
  party(f.SellerDtls, "Seller", out, false);
  party(f.BuyerDtls, "Buyer", out, true);
  const items = Array.isArray(f.ItemList) ? (f.ItemList as Rec[]) : [];
  if (!items.length || items.length > 1000) out.push("The item list must hold 1 to 1000 items.");
  let ass = 0, cg = 0, sg = 0, ig = 0, ces = 0;
  items.forEach((it, i) => {
    const n = `Item ${i + 1}`;
    if (!isStr(it.SlNo) || it.SlNo.length < 1 || it.SlNo.length > 6) out.push(`${n}: serial number must be 1 to 6 characters.`);
    if (!isStr(it.PrdDesc) || it.PrdDesc.length < 3 || it.PrdDesc.length > 300) out.push(`${n}: description must be 3 to 300 characters.`);
    if (it.IsServc !== "Y" && it.IsServc !== "N") out.push(`${n}: service flag must be Y or N.`);
    if (!isStr(it.HsnCd) || !/^[0-9]{4,8}$/.test(it.HsnCd)) out.push(`${n}: HSN / SAC must be 4 to 8 digits.`);
    if (!isStr(it.Unit) || it.Unit.length < 3 || it.Unit.length > 8) out.push(`${n}: unit code must be 3 to 8 characters.`);
    for (const k of ["Qty", "UnitPrice", "TotAmt", "Discount", "AssAmt", "GstRt", "IgstAmt", "CgstAmt", "SgstAmt", "CesRt", "CesAmt", "TotItemVal"]) {
      const v = it[k];
      if (!isNum(v) || v < 0) out.push(`${n}: ${k} must be a number, not below zero.`);
      else if (k === "Qty" || k === "UnitPrice" || k === "GstRt") { if (decimals(v) > 3) out.push(`${n}: ${k} may have at most 3 decimals.`); }
      else if (decimals(v) > 2) out.push(`${n}: ${k} may have at most 2 decimals.`);
    }
    const num = (k: string) => (isNum(it[k]) ? (it[k] as number) : 0);
    if (num("GstRt") > 999.999) out.push(`${n}: GST rate is too large.`);
    if (Math.abs(num("Qty") * num("UnitPrice") - num("TotAmt")) > TOL) out.push(`${n}: quantity x unit price does not equal the gross amount (the portal allows ${TOL} rupee).`);
    if (Math.abs(num("TotAmt") - num("Discount") - num("AssAmt")) > TOL) out.push(`${n}: gross amount - discount does not equal the taxable value.`);
    const rate = num("GstRt");
    if (num("IgstAmt") > 0 && (num("CgstAmt") > 0 || num("SgstAmt") > 0)) out.push(`${n}: IGST and CGST / SGST on one item.`);
    const taxExpected = (num("AssAmt") * rate) / 100;
    if (Math.abs(num("IgstAmt") + num("CgstAmt") + num("SgstAmt") - taxExpected) > TOL * 2) out.push(`${n}: the tax amounts do not match the rate ${rate}% of the taxable value.`);
    if (Math.abs(num("AssAmt") + num("IgstAmt") + num("CgstAmt") + num("SgstAmt") + num("CesAmt") - num("TotItemVal")) > TOL) out.push(`${n}: item total does not equal taxable value + taxes.`);
    ass += num("AssAmt"); cg += num("CgstAmt"); sg += num("SgstAmt"); ig += num("IgstAmt"); ces += num("CesAmt");
  });
  const v = (f.ValDtls || {}) as Rec;
  const val = (k: string) => (isNum(v[k]) ? (v[k] as number) : NaN);
  for (const k of ["AssVal", "CgstVal", "SgstVal", "IgstVal", "TotInvVal"]) if (!isNum(v[k])) out.push(`Totals: ${k} must be a number.`);
  if (Math.abs(val("AssVal") - ass) > TOL) out.push("Totals: taxable value does not equal the sum of the items.");
  if (Math.abs(val("CgstVal") - cg) > TOL || Math.abs(val("SgstVal") - sg) > TOL || Math.abs(val("IgstVal") - ig) > TOL) out.push("Totals: CGST / SGST / IGST do not equal the sums of the items.");
  const rnd = isNum(v.RndOffAmt) ? (v.RndOffAmt as number) : 0;
  if (rnd < -99.99 || rnd > 99.99) out.push("Totals: round-off must be between -99.99 and 99.99.");
  const other = (isNum(v.OthChrg) ? v.OthChrg : 0) as number;
  const disc = (isNum(v.Discount) ? v.Discount : 0) as number;
  if (Math.abs(val("AssVal") + val("CgstVal") + val("SgstVal") + val("IgstVal") + (isNum(v.CesVal) ? v.CesVal : ces) + other - disc + rnd - val("TotInvVal")) > TOL) out.push("Totals: invoice value does not equal taxable value + taxes + round-off.");
  if (d.Typ !== "INV") {
    const ref = (((f.RefDtls || {}) as Rec).PrecDocDtls || []) as Rec[];
    if (!ref.length || !isStr(ref[0].InvNo) || !isStr(ref[0].InvDt) || !DATE.test(String(ref[0].InvDt))) out.push("A credit or debit note must name the invoice it refers to (number and dd/mm/yyyy date).");
  }
  // keys the schema does not know are refused by the portal
  const allowedTop = new Set(["Version", "TranDtls", "DocDtls", "SellerDtls", "BuyerDtls", "DispDtls", "ShipDtls", "ItemList", "ValDtls", "PayDtls", "RefDtls", "AddlDocDtls", "ExpDtls", "EwbDtls"]);
  for (const k of Object.keys(f)) if (!allowedTop.has(k)) out.push(`Unknown field "${k}" in the file.`);
  return out;
}
