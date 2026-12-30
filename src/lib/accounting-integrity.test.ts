import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { verifyPassword } from "./password.ts";
import { appendChequeToDescription, cohReceiptDescription, cohRowDescription, isPdcCashAccount, isChequeMethod, requireChequeDetails } from "./cheque-desc.ts";
import { formatChequeNumeric, renderedCheque, spellChequeAmount, adcbChequeTemplate, emptyChequeTemplate, crossingKind, crossingLines, wrapChequeWords, chequeWordTokens, chequePageCss, chequeFeed, STANDARD_CROSSING_MM, shrinkChequeWordsSize, crossingStampMm, buildChequePdfHtml, chequePdfFileName, stripPageAtRules, stripPrintMediaRules, chequePrintLeafCss, chequePageSizeMm, chequePrintMedia, mmFromPageUnit, mmToPageUnit, mergeChequeTemplates, sampleChequeDetail, SAMPLE_CHEQUE, uniqueCrossingOptions, canonicalCrossing } from "./cheque-print.ts";
import { formatChequeRef, formatExcelDate, formatJvLabel, formatVoucherNo, isCashVoucherNo, isManualNumbering, voucherNoInputValue } from "./voucher-no.ts";
import { canUseSuperAdminOnHost, isLoopbackHost, isPrivateOfficeHost } from "./super-admin-host.ts";
import { canonicalizeDocKind, docRefHref, docRefPath, docWindowKey, guessDocKind, isLinkableDocNo, missingDocMessage, reportDrillPath } from "./doc-ref.ts";
import { partyStatementAmounts, periodStatement } from "./party-statement.ts";
import { normalizeWhatsAppNumber, renderWhatsAppTemplate, unsupportedWhatsAppVars } from "./whatsapp-text.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

function read(rel: string) {
  return readFileSync(join(ROOT, rel), "utf8");
}

describe("audit priority 1 — accounting integrity", () => {
  const journal = read("src/lib/journal.ts");
  const stock = read("src/lib/stock.ts");
  const sales = read("src/lib/server/sales.ts");
  const ledger = read("src/lib/server/ledger.ts");
  const auth = read("src/lib/ensure-auth.ts");
  const login = read("src/components/login-form.tsx");
  const desktop = read("desktop/books-server.mjs");

  it("does not invent chart-of-accounts codes when posting", () => {
    assert.match(journal, /Account code \$\{code\} does not exist/);
    assert.doesNotMatch(journal, /Account \$\{code\}/);
  });

  it("keeps posted journals and posts a reversal instead of deleting them", () => {
    assert.match(journal, /export async function reversePostedJournal/);
    assert.match(journal, /voucherType: "REVERSAL"/);
    assert.match(journal, /reversalOf: voucherId/);
    assert.match(journal, /update vouchers set reversed_by/);
    assert.match(ledger, /reversePostedJournal/);
    assert.doesNotMatch(ledger, /delete from vouchers where id/);
  });

  it("routes every module reversal through reversePostedJournal", () => {
    const payroll = read("src/lib/server/payroll.ts");
    const purchases = read("src/lib/server/purchases.ts");
    assert.match(sales, /reverseJournalBySource/);
    assert.match(purchases, /reverseJournalBySource/);
    assert.match(ledger, /reversePostedJournal/);
    assert.match(payroll, /reversePostedJournal/);
    assert.match(payroll, /reverseJournalBySource/);
    assert.doesNotMatch(payroll, /PayrollRunReversal/);
    assert.doesNotMatch(payroll, /PAYROLL_REV/);
  });

  it("takes stock in one update and blocks negative stock on invoice save including edits", () => {
    assert.match(stock, /stock_qty = stock_qty - \$1/);
    assert.match(stock, /stock_qty >= \$1/);
    assert.match(stock, /returning cost_price/);
    assert.match(sales, /blockNegative: Boolean\(opts\?\.blockNegative\)/);
    assert.match(sales, /blockNegative: settingsStock\.negative_stock_block/);
  });

  it("does not write the predictable plain$admin password", () => {
    assert.doesNotMatch(auth, /plain\$admin/);
    assert.match(auth, /hashPassword\("admin"\)/);
    assert.match(auth, /must_change_password/);
    assert.match(login, /needNewPassword/);
    assert.match(login, /Choose a password that is not the default/);
    assert.match(desktop, /hashPasswordNode/);
    assert.match(desktop, /__desktop\/change-password/);
  });

  it("still verifies a legacy plain hash so existing books can sign in once", async () => {
    assert.equal(await verifyPassword("admin", "plain$admin"), true);
    assert.equal(await verifyPassword("wrong", "plain$admin"), false);
  });

  it("maps VAT receivable and round-off both directions", () => {
    assert.match(journal, /get VAT_INPUT\(\) \{\s+return taxAccount\("tax\.input\.VAT"\);/);
    assert.match(read("src/lib/tax/packs/ae/meta.ts"), /input: "2010"/);
    assert.match(journal, /ROUND_OFF: "11046"/);
    const coa = read("src/lib/coa.ts");
    assert.match(coa, /code: "2010"/);
    assert.match(coa, /VAT \(Receivable\)/);
    assert.match(coa, /code: "12002"/);
    assert.match(coa, /Purchase Returns/);
    assert.match(coa, /code: "9007"/);
  });

  it("gives Manual Journals a JV-0001 number without replacing the global entry_no sequence", () => {
    const helpers = read("src/lib/server/helpers.ts");
    const repair = read("src/lib/books-repair.ts");
    const settingsUi = read("src/routes/_authed/settings.tsx");
    const journalsUi = read("src/routes/_authed/journals.tsx");
    const printHost = read("src/components/print-preview-host.tsx");
    const printPage = read("src/routes/print.$kind.$id.tsx");
    const printDoc = read("src/lib/print-doc.ts");
    const mig = read("migrations/0019_manual_jv.sql");
    assert.match(mig, /jv_prefix text not null default 'JV-'/);
    assert.match(mig, /next_jv_no integer not null default 1/);
    assert.match(mig, /vouchers add column if not exists jv_no/);
    assert.match(mig, /vouchers_jv_no_live_uidx/);
    assert.match(helpers, /export async function allocateJvNo/);
    assert.match(helpers, /jv_prefix/);
    assert.match(helpers, /next_jv_no/);
    assert.match(helpers, /from vouchers where coalesce\(jv_no, ''\) = \$1/);
    assert.match(helpers, /greatest\(next_jv_no/);
    assert.doesNotMatch(helpers, /next_jv_no = next_jv_no - /);
    assert.match(repair, /backfillManualJvNumbers/);
    assert.match(repair, /jv_prefix text not null default 'JV-'/);
    assert.match(settingsUi, /JV Format/);
    assert.match(settingsUi, /jv_prefix/);
    assert.match(ledger, /allocateJvNo/);
    assert.match(ledger, /sourceId: chainId/);
    assert.match(ledger, /sameText\(row.narration, next.narration\)/);
    assert.match(ledger, /A line cannot have both debit and credit/);
    assert.match(ledger, /Debit and credit cannot be negative/);
    assert.match(ledger, /action: "DELETE_JOURNAL"/);
    assert.match(ledger, /JV number is not reused/);
    assert.match(ledger, /no: asStr\(r.jv_no \|\| r.ref_no/);
    assert.doesNotMatch(ledger, /delete from vouchers where id/);
    assert.match(journalsUi, /Number assigned on post/);
    assert.match(journalsUi, /formatJvLabel/);
    assert.doesNotMatch(journalsUi, /JV \$\{detail\.data\.jvNo\}/);
    assert.equal(formatJvLabel("JV-0002"), "JV-0002");
    assert.equal(formatJvLabel("JV JV-0002"), "JV-0002");
    assert.equal(formatJvLabel("JV JV-1001"), "JV-1001");
    assert.equal(formatJvLabel("", 12), "Entry 12");
    assert.match(journalsUi, /openPrintPreview\("journal"/);
    assert.match(read("src/components/journal-lines.tsx"), /Line narration/);
    assert.match(journalsUi, /Reference No/);
    assert.match(printDoc, /export function isJournalKind/);
    assert.match(printHost, /JournalPrintSheet/);
    assert.match(printPage, /JournalPrintSheet/);
    assert.match(sales, /kind === "journal"/);
    assert.match(journal, /export async function postJournalEntry/);
    assert.match(journal, /next_voucher_no/);
    const jvPrint = read("src/components/journal-print.tsx");
    assert.match(jvPrint, /MANUAL JOURNAL VOUCHER/);
    assert.match(jvPrint, /data-print-ready/);
    assert.match(jvPrint, />Acc-ID</);
    assert.match(jvPrint, />Particulars</);
    assert.match(jvPrint, />Line Naration</);
    assert.match(jvPrint, />Debit</);
    assert.match(jvPrint, />Credit</);
    assert.match(jvPrint, /Total Debit = Total Credit/);
    assert.match(jvPrint, /export function planJournalPages/);
    assert.match(jvPrint, /cannot be printed/);
    assert.doesNotMatch(jvPrint, />Account</);
    assert.doesNotMatch(jvPrint, /doc\.narration \|\| line\.narration/);
    const ready = read("src/lib/ensure-auth.ts");
    assert.match(ready, /BOOKS_READY_VERSION = 24/);
  });

  it("merges CHEQUE into PDC as a label only and tracks holding accounts 1005/6003", () => {
    const pdc = read("src/lib/server/pdc.ts");
    const repair = read("src/lib/books-repair.ts");
    const mig = read("migrations/0020_pdc.sql");
    const vat = read("src/lib/vat.ts");
    const journal = read("src/lib/journal.ts");
    const dash = read("src/routes/_authed/index.tsx");
    const shell = read("src/components/app-shell.tsx");
    const recNew = read("src/routes/_authed/receipts/new.tsx");
    const recEdit = read("src/routes/_authed/receipts/$id.tsx");
    const payNew = read("src/routes/_authed/vendor-payments/new.tsx");
    const journalsUi = read("src/routes/_authed/journals.tsx");
    assert.match(mig, /pdc_status/);
    assert.match(mig, /payment_method = 'PDC'/);
    assert.doesNotMatch(mig, /delete from vouchers/);
    assert.doesNotMatch(mig, /reversePostedJournal/);
    assert.match(repair, /relabelChequeMethodAsPdc/);
    assert.match(repair, /payment_method = 'PDC'/);
    assert.doesNotMatch(repair, /relabelChequeMethodAsPdc[\s\S]*reversePostedJournal/);
    assert.match(vat, /s === "CHEQUE" \|\| s === "PDC"/);
    assert.match(journal, /if \(m === "CHEQUE"\)/);
    assert.match(journal, /const fallback = side === "out" \? AC.PDC_PAY : AC.PDC_RECV/);
    assert.match(journal, /choosePdcPostingCode\(side, cashAccount, rows\)/);
    assert.match(journal, /PDC_RECV: "1005"/);
    assert.match(journal, /PDC_PAY: "6003"/);
    assert.match(pdc, /AC.PDC_RECV/);
    assert.match(pdc, /AC.PDC_PAY/);
    assert.match(pdc, /requirePdcAdd\(sql, context.userId\)/);
    assert.match(pdc, /requireModule\(sql, userId, "journals", "add"\)/);
    assert.doesNotMatch(pdc, /postJournalEntry/);
    assert.match(dash, /PDC Summary/);
    assert.match(dash, /PDC Receivable \(Next 5 to clear\)/);
    assert.match(dash, /PDC Payable \(Next 5 to clear\)/);
    assert.doesNotMatch(dash, /Top debtors/);
    assert.match(shell, /PDC Management/);
    assert.doesNotMatch(recNew, /<option>CHEQUE<\/option>|value="CHEQUE"/);
    assert.doesNotMatch(recEdit, /<option>CHEQUE<\/option>|value="CHEQUE"/);
    assert.doesNotMatch(payNew, /<option>CHEQUE<\/option>|value="CHEQUE"/);
    assert.match(recNew, /<option value="PDC">Cheque \(PDC\)<\/option>/);
    // since 3d4d043 the journals screen sends the cheque with the journal and the server moves the status in the same transaction
    assert.match(journalsUi, /pdc: pdc \|\| undefined/);
    assert.doesNotMatch(journalsUi, /markPdcStatus\(/);
    assert.match(journalsUi, /takeJvPrefill/);
    assert.match(journalsUi, /pdcRef.current = null/);
    const sales = read("src/lib/server/sales.ts");
    const purchases = read("src/lib/server/purchases.ts");
    const invoiceForm = read("src/components/invoice-form.tsx");
    assert.match(sales, /assertPdcEditable/);
    assert.match(sales, /stampNewPdc/);
    assert.match(purchases, /assertPdcEditable/);
    assert.match(purchases, /stampNewPdc/);
    assert.match(invoiceForm, /option value="CHEQUE"/);
    assert.match(pdc, /pdcDraftJournal/);
    assert.match(pdc, /CLEARED/);
    assert.match(pdc, /BOUNCED/);
  });

  it("prints PDC payable cheques from templates without posting a journal", () => {
    const cheque = read("src/lib/server/cheque-print.ts");
    const mig = read("migrations/0021_cheque_print.sql");
    const repair = read("src/lib/books-repair.ts");
    const pdcUi = read("src/routes/_authed/pdc.tsx");
    const payNew = read("src/routes/_authed/vendor-payments/new.tsx");
    const payEdit = read("src/routes/_authed/vendor-payments/$id.tsx");
    const recNew = read("src/routes/_authed/receipts/new.tsx");
    const host = read("src/components/cheque-print.tsx");
    const shell = read("src/components/app-shell.tsx");
    assert.match(mig, /cheque_templates/);
    assert.match(mig, /cheque_printed_at/);
    assert.doesNotMatch(mig, /delete from vouchers/);
    assert.doesNotMatch(mig, /reversePostedJournal/);
    assert.match(repair, /ensureChequePrintSchema/);
    assert.doesNotMatch(cheque, /postJournalEntry/);
    assert.doesNotMatch(cheque, /reversePostedJournal/);
    assert.match(cheque, /update vendor_payments set cheque_printed_at = now\(\)/);
    assert.match(cheque, /requireModule\(sql, userId, "vendorPayments", "add"\)/);
    assert.match(cheque, /Print Cheque is only for PDC payments/);
    assert.match(cheque, /printer_paper=\$30/);
    assert.match(cheque, /page_unit=\$31/);
    assert.match(cheque, /print_start_side=\$32/);
    assert.match(pdcUi, /openChequePrint\(\{ paymentId: r\.id \}\)/);
    assert.match(payNew, /PrintChequeButton/);
    assert.match(payEdit, /PrintChequeButton/);
    assert.doesNotMatch(recNew, /PrintChequeButton/);
    assert.match(host, /Mark this cheque as printed/);
    assert.match(host, /does not post a journal/);
    assert.match(host, /cheque-crossing-diag/);
    assert.match(shell, /Write & Print/);
    assert.match(shell, /ChequePrintHost/);
    assert.match(repair, /A\/C Payee Only/);
    assert.match(repair, /adcbChequeFields/);
    const lib = read("src/lib/cheque-print.ts");
    assert.match(lib, /"A\/C Payee Only"/);
    assert.equal(spellChequeAmount(120, "UK"), "One Hundred And Twenty Only");
    assert.equal(spellChequeAmount(120, "US"), "One Hundred Twenty Only");
    assert.equal(
      spellChequeAmount(443434, "UK"),
      "Four Hundred And Forty Three Thousand Four Hundred And Thirty Four Only",
    );
    assert.equal(formatChequeNumeric(3434.44, false), "3,434.44");
    assert.equal(formatChequeNumeric(3434, true), "3,434");
    assert.equal(formatChequeNumeric(443434, false), "443,434.00");
    assert.equal(crossingKind("A/C Payee Only"), "diagonal");
    assert.equal(crossingKind("Cross A/C Payee"), "diagonal");
    assert.equal(crossingKind("Cross A/C Payee + Or Bearer"), "diagonal");
    assert.equal(crossingKind("No Crossing"), "none");
    assert.equal(crossingKind("Cross Only"), "lines");
    assert.deepEqual(crossingLines("A/C Payee Only"), ["A/C PAYEE ONLY"]);
    assert.deepEqual(crossingLines("Cross A/C Payee + Or Bearer"), ["A/C PAYEE", "OR BEARER"]);
    assert.deepEqual(crossingLines("Cross A/C Payee + Not Negotiable + Or Bearer"), ["A/C PAYEE", "NOT NEGOTIABLE", "OR BEARER"]);
    assert.deepEqual(crossingLines("Cross A/C Payee + Not Negotiable"), ["A/C PAYEE", "NOT NEGOTIABLE"]);
    assert.deepEqual(crossingLines("Cross A/C Payee"), ["A/C PAYEE"]);
    assert.deepEqual(crossingLines("Cross Only"), []);
    assert.ok(crossingLines("Cross A/C Payee + Or Bearer").every((line) => !/\bCROSS\b/.test(line)));
    assert.equal(uniqueCrossingOptions().length, 7);
    assert.equal(new Set(uniqueCrossingOptions()).size, 7);
    assert.equal(canonicalCrossing("Cross A/C Payee or Bearer"), "Cross A/C Payee + Or Bearer");
    assert.equal(canonicalCrossing("Cross A/C Payee + Or Bearer"), "Cross A/C Payee + Or Bearer");
    assert.equal(canonicalCrossing("Cross A/C Payee + Not Negotiable + Or Bearer"), "Cross A/C Payee + Not Negotiable + Or Bearer");
    assert.ok(!uniqueCrossingOptions().includes("CROSS ONLY"));
    assert.equal(emptyChequeTemplate().printStartSide, "amount");
    assert.equal(adcbChequeTemplate().orientation, "portrait");
    const adcbDrawn = renderedCheque(adcbChequeTemplate(), {
      date: "2026-09-21",
      payee: "fdffdfdf fdfdfdfdf",
      amount: 443434,
      memo: "",
    });
    assert.equal(adcbDrawn.date, "21/09/2026");
    assert.equal(adcbDrawn.payee, "**fdffdfdf fdfdfdfdf**");
    assert.equal(adcbDrawn.amount, "**443,434.00**");
    assert.equal(adcbDrawn.words, "**Four Hundred And Forty Three Thousand Four Hundred And Thirty Four Only**");
    assert.equal(adcbDrawn.wordLines.join(" "), adcbDrawn.words);
    assert.ok(adcbDrawn.wordLines.every((line) => chequeWordTokens(line).join(" ") === line));
    assert.doesNotMatch(adcbDrawn.words, /ThousandFour/);
    const longWords = spellChequeAmount(3210434.5, "UK");
    assert.match(longWords, /Three Million Two Hundred And Ten Thousand/);
    assert.match(longWords, /Fifty Fils Only/);
    const wrapped = wrapChequeWords(`**${longWords}**`, 108, 12);
    assert.ok(wrapped.length >= 2 && wrapped.length <= 4);
    assert.equal(wrapped.join(" "), `**${longWords}**`);
    assert.ok(wrapped.every((line) => !/\s{2,}/.test(line)));
    const shortWrap = wrapChequeWords(spellChequeAmount(3434.44, "UK"), 160, 12);
    assert.equal(shortWrap.length, 1);
    const million = spellChequeAmount(1234567, "UK");
    assert.equal(million, "One Million Two Hundred And Thirty Four Thousand Five Hundred And Sixty Seven Only");
    const millionWrap = wrapChequeWords(`**${million}**`, 108, 12);
    assert.ok(millionWrap.length >= 2 && millionWrap.length <= 3);
    assert.equal(millionWrap.join(" "), `**${million}**`);
    const shrunk = shrinkChequeWordsSize(`**${million}**`, 108, 12);
    assert.ok(shrunk <= 12);
    assert.equal(adcbChequeTemplate().fields.crossing.w, 48);
    assert.equal(adcbChequeTemplate().fields.crossing.x, -13);
    assert.equal(adcbChequeTemplate().fields.crossing.y, 16);
    assert.equal(adcbChequeTemplate().fields.crossing.size, 9.5);
    assert.equal(adcbChequeTemplate().fields.date.x, 131);
    assert.equal(adcbChequeTemplate().fields.date.y, 12);
    assert.equal(adcbChequeTemplate().fields.payee.x, 20);
    assert.equal(adcbChequeTemplate().fields.payee.y, 30);
    assert.equal(adcbChequeTemplate().fields.amount.x, 109);
    assert.equal(adcbChequeTemplate().fields.amount.w, 58);
    assert.equal(adcbChequeTemplate().fields.words.x, 12);
    assert.equal(adcbChequeTemplate().fields.words.y, 37);
    assert.equal(emptyChequeTemplate().fields.crossing.w, 48);
    assert.equal(emptyChequeTemplate().pageWidthMm, 200);
    assert.equal(emptyChequeTemplate().pageHeightMm, 110);
    assert.equal(emptyChequeTemplate().shiftRightMm, 17);
    assert.equal(emptyChequeTemplate().shiftDownMm, 10);
    assert.equal(emptyChequeTemplate().widthExtendMm, 0);
    assert.equal(emptyChequeTemplate().paperSource, "Multi-Purpose Tray");
    assert.equal(emptyChequeTemplate().wordsLineHeight, 2.2);
    assert.equal(emptyChequeTemplate().wordsFit, "wrap");
    assert.equal(adcbChequeTemplate().printerPaper, "leaf");
    assert.equal(crossingStampMm({ w: 72, size: 12 }).w, STANDARD_CROSSING_MM);
    assert.equal(crossingStampMm({ w: 72, size: 12 }).size, 7.5);
    assert.equal(crossingStampMm({ w: 32, size: 7.5 }).w, 32);
    const shrinkTpl = { ...adcbChequeTemplate(), wordsFit: "shrink" as const };
    const shrinkDrawn = renderedCheque(shrinkTpl, { date: "2026-09-21", payee: "x", amount: 1234567, memo: "" });
    assert.equal(shrinkDrawn.wordLines.length, 1);
    assert.ok(shrinkDrawn.wordsSize < 17);
    assert.equal(chequeFeed(adcbChequeTemplate()), "portrait");
    assert.match(chequePageCss(adcbChequeTemplate()), /size: 110mm 200mm/);
    assert.doesNotMatch(chequePageCss(adcbChequeTemplate()), /landscape|portrait/);
    assert.match(chequePageCss({ ...adcbChequeTemplate(), printerPaper: "a4-portrait" }), /size: 110mm 200mm/);
    assert.doesNotMatch(chequePageCss({ ...adcbChequeTemplate(), printerPaper: "a4-portrait" }), /210mm 297mm/);
    assert.match(chequePageCss({ ...adcbChequeTemplate(), pageWidthMm: 267, pageHeightMm: 100 }), /size: 100mm 267mm/);
    assert.match(chequePageCss({ ...adcbChequeTemplate(), pageWidthMm: 200, pageHeightMm: 100 }), /size: 100mm 200mm/);
    const extendedTpl = { ...adcbChequeTemplate(), pageWidthMm: 190, pageHeightMm: 85, widthExtendMm: 12 };
    const extended = chequePageSizeMm(extendedTpl);
    assert.equal(extended.w, 190);
    assert.equal(extended.h, 85);
    const extendedMedia = chequePrintMedia(extendedTpl);
    assert.equal(extendedMedia.widthMm, 85);
    assert.equal(extendedMedia.heightMm, 190);
    assert.equal(extendedMedia.rotateDeg, 270);
    const media = chequePrintMedia(adcbChequeTemplate());
    assert.equal(media.widthMm, 110);
    assert.equal(media.heightMm, 200);
    assert.equal(media.widthMicrons, 110000);
    assert.equal(media.heightMicrons, 200000);
    assert.equal(media.rotateDeg, 270);
    assert.equal(media.printStartSide, "amount");
    assert.equal(chequePrintMedia({ ...adcbChequeTemplate(), printStartSide: "crossing" }).rotateDeg, 90);
    assert.equal(media.leafWidthMm, 200);
    assert.equal(media.leafHeightMm, 110);
    const landMedia = chequePrintMedia({ ...adcbChequeTemplate(), feedOrientation: "landscape", orientation: "landscape" });
    assert.equal(landMedia.widthMm, 200);
    assert.equal(landMedia.heightMm, 110);
    assert.equal(landMedia.rotateDeg, 180);
    assert.equal(
      chequePrintMedia({ ...adcbChequeTemplate(), feedOrientation: "landscape", orientation: "landscape", printStartSide: "crossing" }).rotateDeg,
      0,
    );
    assert.match(chequePageCss({ ...adcbChequeTemplate(), feedOrientation: "landscape", orientation: "landscape" }), /size: 200mm 110mm/);
    assert.equal(mmFromPageUnit(7.480315, "in").toFixed(1), "190.0");
    assert.equal(mmToPageUnit(190, "in"), 7.48);
    assert.equal(emptyChequeTemplate().pageUnit, "mm");
    assert.match(chequePageCss({ ...adcbChequeTemplate(), printerPaper: "a4-landscape" }), /size: 110mm 200mm/);
    assert.doesNotMatch(chequePageCss({ ...adcbChequeTemplate(), printerPaper: "a4-landscape" }), /297mm 210mm/);
    const chequePdf = buildChequePdfHtml({
      widthMm: 190,
      heightMm: 85,
      title: "Cheque",
      leafHtml: "<div class=\"cheque-leaf\">leaf</div>",
      css: "@page { size: A4 portrait; margin: 0; } @media print { body * { visibility: hidden } .invoice-a4 { visibility: visible } } body { color: #000; }",
    });
    assert.match(chequePdf, /@page \{ size: 190mm 85mm; margin: 0; \}/);
    assert.doesNotMatch(chequePdf, /A4 portrait/);
    assert.match(chequePdf, /body class="sjmr-cheque-print"/);
    assert.match(chequePdf, /visibility:visible!important/);
    assert.doesNotMatch(chequePdf, /body \* \{ visibility: hidden \}/);
    const portraitPdf = buildChequePdfHtml({
      widthMm: 100,
      heightMm: 267,
      leafWidthMm: 267,
      leafHeightMm: 100,
      rotateDeg: 90,
      title: "Cheque",
      leafHtml: "<div class=\"cheque-leaf\">leaf</div>",
      css: "",
    });
    assert.match(portraitPdf, /@page \{ size: 100mm 267mm; margin: 0; \}/);
    assert.match(portraitPdf, /rotate\(90deg\)/);
    assert.match(portraitPdf, /cheque-print-page/);
    assert.equal(stripPageAtRules("@page { size: A4 portrait; } .x{}"), " .x{}");
    const strippedPrint = stripPrintMediaRules("@media print { body * { visibility: hidden } .x{color:red} } .keep{color:#000}");
    assert.doesNotMatch(strippedPrint, /visibility:\s*hidden/);
    assert.match(strippedPrint, /\.keep\{color:#000\}/);
    assert.match(chequePrintLeafCss(267, 100), /size: 267mm 100mm/);
    assert.match(chequePrintLeafCss(100, 267, { widthMm: 267, heightMm: 100, rotateDeg: 90 }), /rotate\(90deg\)/);
    assert.match(host, /width:\$\{pxW\}px;height:\$\{pxH\}px/);
    assert.match(host, /sjmr-cheque-print-host/);
    assert.doesNotMatch(host, /left:-\$\{pxW/);
    assert.doesNotMatch(host, /window\.print\(\)/);
    assert.equal(chequePdfFileName("Vendor LLC", "2026-09-22", "PV-0001"), "Cheque-PV-0001.pdf");
    const desktopRun = read("desktop/run.mjs");
    const printOffice = read("desktop/print-office.mjs");
    assert.match(desktopRun, /pageWidthMm/);
    assert.match(desktopRun, /pageHeightMm/);
    assert.match(printOffice, /pdfOpts\.width = `\$\{pageMm\.w\}mm`/);
    assert.match(printOffice, /pdfOpts\.scale = 1/);
    assert.match(desktopRun, /pdfMatchesChequeSize/);
    assert.match(desktopRun, /Cheque printing will not use A4/);
    assert.match(desktopRun, /never use Edge CLI for cheque custom size/);
    assert.match(desktopRun, /cheque-leaf,\.cheque-leaf\*\{visibility:visible!important/);
    assert.match(printOffice, /querySelector\("\.cheque-leaf"\)/);
    assert.match(desktopRun, /htmlFileToPdf/);
    assert.match(desktopRun, /\/__desktop\/print-cheque/);
    assert.match(desktopRun, /\/__desktop\/printers/);
    assert.match(desktopRun, /htmlToChequePng/);
    assert.match(desktopRun, /printChequePng/);
    assert.match(desktopRun, /print-cheque\.ps1/);
    assert.match(desktopRun, /StandardPrintController|printChequePng/);
    const printPs1 = read("desktop/print-cheque.ps1");
    assert.match(printPs1, /RawKind = 256/);
    assert.match(printPs1, /StandardPrintController/);
    assert.match(printPs1, /GraphicsUnit\]::Millimeter/);
    assert.match(printPs1, /SJMR Cheque/);
    assert.doesNotMatch(printPs1, /A4/);
    const packWin = read("scripts/pack-windows.mjs");
    assert.match(packWin, /print-cheque\.ps1/);
    const electronMain = read("desktop/electron-main.cjs");
    assert.match(electronMain, /sjmr-print-cheque/);
    assert.match(electronMain, /sjmr-list-printers/);
    assert.match(electronMain, /capturePage/);
    assert.match(electronMain, /runChequeGdiPrint/);
    assert.match(electronMain, /print-cheque\.ps1/);
    assert.match(electronMain, /loadFile/);
    assert.match(electronMain, /opts.html/);
    assert.match(electronMain, /paintWhenInitiallyHidden/);
    assert.match(electronMain, /showInactive/);
    assert.match(electronMain, /Cheque leaf had no print content/);
    assert.match(electronMain, /feed-adjusted job/);
    assert.doesNotMatch(electronMain, /silent: false/);
    const preload = read("desktop/preload.cjs");
    assert.match(preload, /printCheque/);
    assert.match(preload, /listPrinters/);
    assert.match(host, /Save PDF/);
    assert.match(host, /buildChequePdfHtml/);
    assert.match(host, /pageWidthMm: jobMedia.widthMm/);
    assert.match(host, /exact cheque paper|Print job/);
    assert.match(host, /template paper size/);
    assert.match(host, /office\?\.printCheque/);
    assert.match(host, /sjmr-cheque-print-frame/);
    assert.match(host, /\/__desktop\/print-cheque/);
    assert.match(host, /printerName/);
    assert.match(host, /rotateDeg: jobMedia.rotateDeg/);
    assert.match(host, /browser paper list is not used/);
    assert.doesNotMatch(host, /cheque-printer-sheet/);
    assert.equal(adcbDrawn.kind, "diagonal");
    assert.deepEqual(adcbDrawn.lines, ["A/C PAYEE ONLY"]);
    assert.equal(adcbDrawn.memo, "");
    assert.match(repair, /feed_orientation/);
    assert.match(repair, /paper_source/);
    assert.match(repair, /words_wrap_mm/);
    assert.match(repair, /printer_paper/);
    assert.match(repair, /'portrait','A\/C Payee Only'/);
    assert.match(host, /Cheque Feed/);
    assert.match(host, /cheque-word/);
    assert.match(host, /cheque-crossing-text/);
    assert.match(host, /cheque-crossing-blank/);
    assert.match(host, /Amount \/ Signature side first/);
    assert.match(host, /chequePageCss/);
    assert.match(read("src/routes/_authed/cheque-templates.tsx"), /component: ChequeWriter/);
    assert.match(read("src/lib/cheque-print.ts"), /200 × 100 mm — PDC leaf/);
    const templatesUi = read("src/components/cheque-writer.tsx");
    for (const label of ["Width (mm)", "Height (mm)", "Font (pt)", "Scale (%)", "Words line length", "Line spacing (mm)", "Paper tray", "Feed mode", "Cheque PDF preview", "Long payee"]) {
      assert.ok(templatesUi.includes(label), `Write & Print includes ${label}`);
    }
    assert.match(templatesUi, /renderChequeWriter/);
    assert.match(templatesUi, /Save all layout settings/);
    assert.match(templatesUi, /Create new layout/);
    assert.match(templatesUi, /Import bank layouts JSON/);
    assert.match(templatesUi, /Photo is never included in PDFs or printer jobs/);
    const css = read("src/styles.css");
    assert.match(css, /body\.sjmr-cheque-print \.cheque-print-board/);
    assert.match(css, /transform-origin: left center/);
    assert.match(css, /rotate\(-40deg\)/);
    const pdfService = read("src/lib/pdf-service.ts");
    assert.doesNotMatch(pdfService, /pageWidthMm/);
    assert.match(repair, /standardCrossingField/);
    const mig25 = read("migrations/0025_cheque_words_fit.sql");
    assert.match(mig25, /words_fit/);
    assert.match(mig25, /words_line_height/);
    assert.doesNotMatch(mig25, /delete from vouchers/);
    const mig24 = read("migrations/0024_cheque_calibrate.sql");
    assert.match(mig24, /feed_orientation/);
    assert.match(mig24, /paper_source/);
    assert.match(mig24, /words_wrap_mm/);
    assert.doesNotMatch(mig24, /delete from vouchers/);
    const mig26 = read("migrations/0026_cheque_printer_paper.sql");
    assert.match(mig26, /printer_paper/);
    assert.doesNotMatch(mig26, /delete from vouchers/);
    const mig27 = read("migrations/0027_cheque_page_unit.sql");
    assert.match(mig27, /page_unit/);
    assert.doesNotMatch(mig27, /delete from vouchers/);
    const mig28 = read("migrations/0028_cheque_print_start.sql");
    assert.match(mig28, /print_start_side/);
    assert.doesNotMatch(mig28, /delete from vouchers/);
    assert.match(repair, /cheque_layout_rev/);
    assert.match(repair, /page_width_mm = 200/);
    assert.match(repair, /page_unit/);
    assert.match(repair, /print_start_side/);
    assert.match(host, /SAMPLE_CHEQUE/);
    assert.match(host, /mergeChequeTemplates/);
    assert.match(host, /sampleChequeDetail|job.sample/);
    assert.match(host, /data-cheque-sample/);
    assert.match(host, /emptyChequeTemplate/);
    assert.match(host, /cheque-preview-fit/);
    assert.match(cheque, /settings", "view"/);
    assert.match(cheque, /Test Vendor LLC/);
    const sampleJob = sampleChequeDetail(emptyChequeTemplate());
    assert.equal(sampleJob.sample, true);
    assert.equal(sampleJob.template?.id, "preview");
    assert.equal(sampleJob.values?.payee, "Test Vendor LLC");
    assert.equal(sampleJob.values?.amount, 3434.44);
    const mergedPreview = mergeChequeTemplates([], { ...emptyChequeTemplate(), id: "" });
    assert.equal(mergedPreview[0].id, "preview");
    assert.equal(SAMPLE_CHEQUE.payee, "Test Vendor LLC");
    assert.match(css, /cheque-preview-fit/);
    assert.doesNotMatch(host, />SAMPLE</);
    const ready = read("src/lib/ensure-auth.ts");
    assert.match(ready, /BOOKS_READY_VERSION = 24/);
  });

  it("adds standalone cheque printing and manual PDC drafts without silent journal posts", () => {
    const pdc = read("src/lib/server/pdc.ts");
    const pdcUi = read("src/routes/_authed/pdc.tsx");
    const printUi = read("src/routes/_authed/print-cheque.tsx");
    const host = read("src/components/cheque-print.tsx");
    const lib = read("src/lib/cheque-print.ts");
    const prefill = read("src/lib/jv-prefill.ts");
    const mig = read("migrations/0022_pdc_manual.sql");
    const repair = read("src/lib/books-repair.ts");
    const shell = read("src/components/app-shell.tsx");
    assert.match(mig, /pdc_offset_code/);
    assert.match(mig, /pdc_open_jv_id/);
    assert.doesNotMatch(mig, /delete from vouchers/);
    assert.doesNotMatch(mig, /reversePostedJournal/);
    assert.match(repair, /pdc_offset_code/);
    assert.match(repair, /pdc_open_jv_id/);
    assert.doesNotMatch(pdc, /postJournalEntry/);
    assert.match(pdc, /createManualPdc/);
    assert.match(pdc, /pdcOpenDraftJournal/);
    assert.match(pdc, /discardDraftPdc/);
    assert.match(pdc, /return "DRAFT"/);
    assert.match(pdc, /'DRAFT'/);
    assert.match(pdc, /status: "PENDING"/);
    assert.match(pdc, /requirePdcAdd\(sql, context.userId\)/);
    assert.match(pdc, /requireModule\(sql, userId, "journals", "add"\)/);
    assert.match(pdc, /AC.PDC_RECV/);
    assert.match(pdc, /AC.PDC_PAY/);
    assert.match(pdc, /view === "unposted"/);
    assert.match(prefill, /status: "PENDING" \| "CLEARED"/);
    assert.match(pdcUi, /Add Cheque/);
    assert.match(pdcUi, /createManualPdc/);
    assert.match(pdcUi, /Unposted \(manual\)/);
    assert.match(pdcUi, /can\("pdc", "add"\)/);
    assert.match(printUi, /<ChequeWriter paymentId=\{paymentId\} \/>/);
    assert.match(printUi, /component: Page/);
    assert.match(read("src/components/cheque-writer.tsx"), /Printing does not save a payment, journal or post-dated cheque/);
    assert.match(read("src/routes/_authed/cheque-templates.tsx"), /component: ChequeWriter/);
    assert.doesNotMatch(printUi, />Print Cheque<\/Button>/);
    assert.match(lib, /standalone\?: boolean/);
    assert.match(host, /job.standalone/);
    assert.match(host, /no accounting entry and no PDC record/);
    assert.match(shell, /Write & Print/);
    assert.match(shell, /href: "\/print-cheque"/);
  });

  it("lets normal users delete only the last unlocked sales invoice; SuperAdmin any unlocked", () => {
    assert.match(sales, /isSuperAdminId\(staff.user_id\)/);
    assert.match(sales, /Only the last invoice can be deleted/);
    assert.match(sales, /Delete receipts allocated to this invoice first/);
    assert.match(sales, /Delete credit notes for this invoice first/);
    assert.match(sales, /reverseJournalBySource/);
    assert.match(sales, /reverseStockRef/);
    assert.match(sales, /lockedByTransaction/);
    assert.match(sales, /isLastInvoice/);
    const invoicesUi = read("src/routes/_authed/invoices/index.tsx");
    assert.match(invoicesUi, /lockedByTransaction/);
    assert.match(invoicesUi, /isLastInvoice/);
    assert.match(invoicesUi, /isSuperAdminId/);
    assert.match(invoicesUi, /superAdmin \|\| i.isLastInvoice/);
  });

  it("PDF button saves to PDF_SJMR and opens in the default viewer without a download dialog", () => {
    const pdf = read("src/lib/pdf-service.ts");
    assert.match(pdf, /open: opts.open !== false/);
    assert.doesNotMatch(pdf, /triggerBrowserDownload/);
    assert.doesNotMatch(pdf, /a.download/);
    const run = read("desktop/run.mjs");
    assert.match(run, /openPdfWithDefaultViewer/);
    assert.match(run, /body.open === true/);
    assert.match(read("desktop/pdf-delivery.mjs"), /xdg-open/);
    assert.match(run, /defaultOpenCommand/);
    assert.doesNotMatch(run, /pdf: pdfB64/);
    const rows = read("src/components/row-actions.tsx");
    assert.match(rows, /open: true/);
  });

  it("appends cheque details into receipt description", () => {
    assert.match(sales, /appendChequeToDescription/);
    assert.match(sales, /requireChequeDetails/);
    assert.match(sales, /description/);
    const purchases = read("src/lib/server/purchases.ts");
    assert.match(purchases, /appendChequeToDescription/);
    assert.match(purchases, /requireChequeDetails/);
    assert.equal(appendChequeToDescription("Receipt RV-1 — Acme", "123", "2026-09-21"), "Receipt RV-1 — Acme - Chq123 - 2026-09-21");
    assert.equal(cohRowDescription("Acme", "RV-00001", "55", "2026-09-21"), "Acme-RV-00001-Chq55-2026-09-21");
    assert.equal(cohRowDescription("Acme", "RV-00001", "", ""), "Acme-RV-00001");
    assert.equal(cohReceiptDescription("ALI AL KATBI -AL BAHYA", "RV-82", ["INV-1051", "INV-1044"]), "ALI AL KATBI -AL BAHYA:RV-82(INV-1051, INV-1044)");
    assert.equal(cohReceiptDescription("ALI AL KATBI -AL BAHYA", "RV-82", ["INV-1044"]), "ALI AL KATBI -AL BAHYA:RV-82(INV-1044)");
    assert.equal(cohReceiptDescription("ALI AL KATBI -AL BAHYA", "RV-82", []), "ALI AL KATBI -AL BAHYA:RV-82");
    assert.equal(isPdcCashAccount("PDCR"), true);
    assert.equal(isChequeMethod("CASH"), false);
    assert.equal(isChequeMethod("CHEQUE"), true);
    assert.equal(isChequeMethod("PDC"), true);
    assert.equal(requireChequeDetails("CASH", "", ""), "");
    assert.match(requireChequeDetails("CHEQUE", "", ""), /Cheque Number/);
    assert.match(requireChequeDetails("PDC", "", ""), /Cheque Number/);
  });

  it("does not reverse a receipt, invoice or journal when nothing accounting-related changed", () => {
    assert.match(sales, /noAccountingChange/);
    assert.match(sales, /return \{ id: editId, receiptNo/);
    assert.match(ledger, /noAccountingChange/);
    assert.match(ledger, /LIVE_VOUCHER_SQL/);
    assert.match(sales, /withDocSave/);
    assert.match(ledger, /withDocSave/);
  });

  it("counts only the current journal in ledger, trial balance and statements", () => {
    assert.match(journal, /export const LIVE_VOUCHER_SQL/);
    assert.match(journal, /linkSourceJournal/);
    assert.match(journal, /update \$\{table\} set journal_id/);
    assert.match(ledger, /LIVE_VOUCHER_SQL/);
    assert.match(ledger, /live: !reversed && !isReversal/);
    assert.match(ledger, /manualPartyLines/);
    assert.match(ledger, /v\.source_type in \('Manual', 'vyb migration', 'QuickBooks'\)/);
    assert.match(ledger, /partyStatementAmounts\(side/);
    assert.equal(ledger.split("manualPartyLines(sql").length - 1, 3);
    assert.deepEqual(partyStatementAmounts("customer", 0, 2000), { debit: 0, credit: 2000 });
    assert.deepEqual(partyStatementAmounts("customer", 2000, 0), { debit: 2000, credit: 0 });
    assert.equal(partyStatementAmounts("customer", 50, 50), null);
    assert.deepEqual(partyStatementAmounts("supplier", 2000, 0), { debit: 0, credit: 2000 });
    assert.deepEqual(partyStatementAmounts("supplier", 0, 1000), { debit: 1000, credit: 0 });
    assert.equal(canonicalizeDocKind("Manual Journal"), "Journal");
    assert.equal(canonicalizeDocKind("manual journal"), "Journal");
    const stmt = periodStatement(
      [
        { no: "INV-0001", date: "2026-09-01", debit: 10000, credit: 0, kind: "Invoice" },
        { no: "JV-0001", date: "2026-09-05", debit: 0, credit: 2000, kind: "Manual Journal" },
        { no: "JV-0002", date: "2026-10-01", debit: 0, credit: 500, kind: "Manual Journal" },
      ],
      "2026-09-01",
      "2026-09-30",
    );
    assert.equal(stmt.opening, 0);
    assert.equal(stmt.closing, 8000);
    assert.equal(stmt.lines.length, 2);
    assert.equal(stmt.lines[1].no, "JV-0001");
    assert.equal(stmt.lines[1].balance, 8000);
    const later = periodStatement(
      [
        { no: "INV-0001", date: "2026-09-01", debit: 10000, credit: 0, kind: "Invoice" },
        { no: "JV-0001", date: "2026-09-05", debit: 0, credit: 2000, kind: "Manual Journal" },
      ],
      "2026-09-06",
      "2026-09-30",
    );
    assert.equal(later.opening, 8000);
    assert.equal(later.lines.length, 0);
    assert.equal(later.closing, 8000);
  });

  it("keeps a journal chain for audit: original, reversal, replacement", () => {
    const staff = read("src/lib/staff.ts");
    const masters = read("src/lib/server/masters.ts");
    const logs = read("src/routes/_authed/logs.tsx");
    assert.match(journal, /async function stampJournalMeta/);
    assert.match(journal, /kind = "REPLACEMENT"/);
    assert.match(journal, /status = 'REVERSED'/);
    assert.match(journal, /replacement_of/);
    assert.match(staff, /old_data, new_data/);
    assert.match(masters, /chains/);
    assert.match(masters, /account_code in \('2000','5000'/);
    assert.match(logs, /Audit Trail Detail Report/);
    assert.match(logs, /Journal chain/);
    assert.doesNotMatch(logs, /type="button"[^>]*>Edit/);
    assert.doesNotMatch(logs, /Current version/);
  });

  it("serializes a double Save so the second click cannot reverse again", () => {
    const helpers = read("src/lib/server/helpers.ts");
    const purchases = read("src/lib/server/purchases.ts");
    const payroll = read("src/lib/server/payroll.ts");
    assert.match(helpers, /export async function withDocSave/);
    assert.match(helpers, /return asDate\(a\) === asDate\(b\)/);
    assert.match(helpers, /fingerprint === fingerprint/);
    assert.match(helpers, /replay !== false/);
    assert.match(sales, /replay: false/);
    assert.match(helpers, /Quantity must be greater than zero/);
    assert.match(purchases, /money\(total - paid - deb\)/);
    assert.doesNotMatch(purchases, /Math\.max\(0, total - paid - deb\)/);
    assert.match(purchases, /withDocSave/);
    assert.match(payroll, /withDocSave/);
    assert.match(payroll, /payroll-post/);
  });

  it("opens a transaction before SAVEPOINT so the first Sign in can post journals", () => {
    const appDb = read("src/lib/app-db.ts");
    assert.match(appDb, /export async function beginSavepoint/);
    assert.match(journal, /beginSavepoint\(sql, "sp_voucher_no"\)/);
  });

  it("keeps invoice total amounts on a fixed right edge so large figures grow left", () => {
    const css = read("src/styles.css");
    const pdfCss = read("src/lib/pdf-service.ts");
    assert.match(css, /tfoot \.inv-totals-row \{[\s\S]{0,80}justify-content: flex-end/);
    assert.match(css, /tfoot \.inv-amt \{[\s\S]{0,80}width: auto/);
    assert.match(css, /margin-inline-start: auto/);
    assert.doesNotMatch(css, /tfoot \.inv-totals-row \{[\s\S]{0,80}space-between/);
    assert.match(pdfCss, /tfoot \.inv-totals-row \{[\s\S]{0,80}justify-content: flex-end/);
    assert.doesNotMatch(pdfCss, /tfoot \.inv-totals-row \{[\s\S]{0,80}space-between/);
  });

  it("numbers receipts and payments from Document Numbering Auto/Manual settings", () => {
    const helpers = read("src/lib/server/helpers.ts");
    const purchases = read("src/lib/server/purchases.ts");
    const settingsUi = read("src/routes/_authed/settings.tsx");
    const receiptNew = read("src/routes/_authed/receipts/new.tsx");
    const receiptEdit = read("src/routes/_authed/receipts/$id.tsx");
    const payNew = read("src/routes/_authed/vendor-payments/new.tsx");
    const payEdit = read("src/routes/_authed/vendor-payments/$id.tsx");
    assert.equal(formatVoucherNo("12345", "RV-", 5), "RV-12345");
    assert.equal(formatVoucherNo("1", "RV-", 5), "RV-00001");
    assert.equal(formatVoucherNo("Cash", "RV-", 5), "Cash");
    assert.equal(formatVoucherNo("cash", "PV/", 4), "Cash");
    assert.equal(formatVoucherNo("RV-12345", "RV-", 5), "RV-12345");
    assert.equal(voucherNoInputValue("RV-12345", "RV-"), "12345");
    assert.equal(isCashVoucherNo("Cash"), true);
    assert.equal(isManualNumbering("manual"), true);
    assert.equal(isManualNumbering("auto"), false);
    assert.equal(formatExcelDate("2026-01-12"), "12/01/2026");
    assert.equal(formatChequeRef("RV-12345", "000123", "2026-01-12"), "RV-12345 (Chq000123, 12/01/2026)");
    assert.equal(formatChequeRef("Cash", "000123", "2026-01-12"), "Cash (Chq000123, 12/01/2026)");
    assert.match(sales, /prefixField: "receipt_prefix"/);
    assert.match(sales, /isManualNumbering\(settings.receipt_numbering\)/);
    assert.match(sales, /Receipt number is required/);
    assert.match(sales, /insertManualVoucherNo/);
    assert.match(purchases, /isManualNumbering\(settings.vendor_payment_numbering\)/);
    assert.match(purchases, /Payment number is required/);
    assert.match(purchases, /insertManualVoucherNo/);
    assert.match(helpers, /insertManualVoucherNo/);
    assert.match(helpers, /already used/);
    assert.match(settingsUi, /Receipt voucher prefix/);
    assert.match(settingsUi, /Receipt voucher numbering/);
    assert.match(settingsUi, /Payment voucher numbering/);
    assert.match(receiptNew, /Manual RV No/);
    assert.match(receiptNew, /manualRv/);
    assert.doesNotMatch(receiptNew, /Manual RV No[\s\S]*Auto numbering/);
    assert.match(receiptEdit, /Manual RV No/);
    assert.match(payNew, /Manual PV No/);
    assert.match(payEdit, /Manual PV No/);
    assert.match(journal, /formatChequeRef\(rec.receiptNo/);
    assert.match(journal, /formatChequeRef\(pay.paymentNo/);
    assert.match(ledger, /nullif\(btrim\(supplier_inv_no\), ''\) is null then 'Not recorded'/);
    assert.doesNotMatch(ledger, /coalesce\(nullif\(btrim\(supplier_inv_no\), ''\), purchase_no\)/);
  });

  it("keeps the PDC payment choice and clears the old COH mark on edit", () => {
    const receiptNew = read("src/routes/_authed/receipts/new.tsx");
    const payNew = read("src/routes/_authed/vendor-payments/new.tsx");
    const payEdit = read("src/routes/_authed/vendor-payments/$id.tsx");
    assert.match(sales, /coh_exported_at=null/);
    assert.match(read("src/lib/server/purchases.ts"), /coh_exported_at=null/);
    assert.match(receiptNew, /<option value="PDC">Cheque \(PDC\)<\/option>/);
    assert.match(payNew, /<option value="PDC">Cheque \(PDC\)<\/option>/);
    assert.match(payEdit, /<option value="PDC">Cheque \(PDC\)<\/option>/);
    assert.doesNotMatch(receiptNew, /<option>CHEQUE<\/option>|value="CHEQUE"/);
    assert.doesNotMatch(payNew, /<option>CHEQUE<\/option>|value="CHEQUE"/);
    assert.doesNotMatch(payEdit, /<option>CHEQUE<\/option>|value="CHEQUE"/);
  });

  it("makes report document numbers clickable without changing Excel or PDF export", () => {
    const reports = read("src/routes/_authed/reports.tsx");
    const logs = read("src/routes/_authed/logs.tsx");
    const pdc = read("src/routes/_authed/pdc.tsx");
    const link = read("src/components/doc-ref-link.tsx");
    const journals = read("src/routes/_authed/journals.tsx");
    const invoiceEdit = read("src/routes/_authed/invoices/$id.tsx");
    assert.equal(canonicalizeDocKind("Invoice"), "Invoice");
    assert.equal(canonicalizeDocKind("Credit Note"), "CreditNote");
    assert.equal(canonicalizeDocKind("Payment"), "VendorPayment");
    assert.equal(guessDocKind("2026/0004"), "Invoice");
    assert.equal(guessDocKind("JV-0001"), "Journal");
    assert.equal(guessDocKind("REC-0001"), "Receipt");
    assert.equal(guessDocKind("PAY-0001"), "VendorPayment");
    assert.equal(guessDocKind("RV-123"), "Receipt");
    assert.equal(docRefHref({ kind: "Invoice", id: "abc" })?.to, "/invoices/$id");
    assert.equal(docRefHref({ kind: "Journal", id: "j1" })?.to, "/journals");
    assert.equal(docRefHref({ kind: "Receipt", id: "r1" })?.to, "/receipts/$id");
    assert.equal(docRefHref({ kind: "VendorPayment", id: "p1" })?.to, "/vendor-payments/$id");
    assert.equal(docRefPath({ kind: "Invoice", to: "/invoices/$id", id: "abc" }), "/invoices/abc");
    assert.equal(docRefPath({ kind: "Journal", to: "/journals", id: "j1" }), "/journals?open=j1");
    assert.equal(docWindowKey("Invoice", "abc"), "sjmr_Invoice-abc");
    assert.match(reportDrillPath({ tab: "ledger", code: "4100", from: "2026-01-01", to: "2026-09-30" }), /tab=ledger/);
    assert.match(reportDrillPath({ tab: "cust", customer: "c1" }), /customer=c1/);
    assert.equal(isLinkableDocNo("Manual JV"), false);
    assert.match(missingDocMessage("Invoice", "2026/0004"), /deleted/);
    assert.match(link, /export function DocRefLink/);
    assert.match(link, /export function ReportDrill/);
    assert.match(link, /openAppPath|onDocWindowClick/);
    assert.doesNotMatch(link, /useNavigate/);
    assert.match(reports, /DocRefLink/);
    assert.match(reports, /ReportDrill/);
    assert.match(reports, /kind="Invoice"/);
    assert.match(reports, /kind="Purchase"/);
    assert.match(reports, /General account summary/);
    assert.match(reports, /Income & expense/);
    assert.match(reports, /Payroll summary/);
    assert.match(read("src/components/save-warn-dialog.tsx"), /pointerEvents = "none"/);
    assert.match(read("src/components/save-warn-dialog.tsx"), /onClick=\{\(event\)/);
    assert.doesNotMatch(read("src/components/save-warn-dialog.tsx"), /onMouseDown/);
    assert.match(reports, /i\.no,/);
    assert.doesNotMatch(reports, /href=.*i\.no/);
    assert.match(read("src/lib/doc-window.ts"), /window\.open/);
    assert.match(read("desktop/electron-main.cjs"), /sjmr-open-window/);
    assert.match(read("desktop/electron-main.cjs"), /contextIsolation: true/);
    assert.match(read("desktop/electron-main.cjs"), /nodeIntegration: false/);
    assert.match(read("desktop/preload.cjs"), /openWindow/);
    assert.match(logs, /DocRefLink kind=\{r\.entityType\}/);
    assert.match(pdc, /DocRefLink kind=\{kind === "receivable" \? "Receipt"/);
    assert.match(journals, /validateSearch/);
    assert.match(journals, /search\.open/);
    assert.match(journals, /missingDocMessage\("Journal"\)/);
    assert.match(invoiceEdit, /DocMissingNotice/);
    assert.match(ledger, /sourceId: r.source_id/);
    assert.match(ledger, /voucherId: r.id/);
    assert.match(ledger, /select id, invoice_no as no/);
  });
});

describe("price memory, modules and allocations", () => {
  it("lists delivery notes, PDC and cheque printing in the permission matrix", () => {
    const perms = read("src/lib/permissions.ts");
    assert.match(perms, /deliveryNotes/);
    assert.match(perms, /Delivery Notes/);
    assert.match(perms, /PDC Management/);
    assert.match(perms, /Cheque Printing/);
    assert.match(read("src/components/app-shell.tsx"), /module: "deliveryNotes"/);
    assert.match(read("src/components/app-shell.tsx"), /module: "pdc"/);
    assert.match(read("src/components/app-shell.tsx"), /module: "chequePrint"/);
    assert.match(read("src/lib/module-flags.ts"), /return moduleInLicence\(key\)/);
    assert.match(read("src/routes/_authed/settings.tsx"), /price_memory_enabled/);
    assert.match(read("src/lib/allocations.ts"), /exceeds amount received/);
    assert.match(read("src/lib/server/sales.ts"), /receipt_allocations/);
    assert.match(read("src/lib/server/purchases.ts"), /vendor_payment_allocations/);
    assert.match(read("migrations/0029_price_memory_modules.sql"), /price_memory_enabled/);
    assert.doesNotMatch(read("src/lib/server/price-memory.ts"), /writeAudit/);
  });
});

describe("whatsapp stays outside accounting", () => {
  it("normalizes numbers without doubling the country code", () => {
    assert.deepEqual(normalizeWhatsAppNumber("0501234567"), { ok: true, digits: "971501234567" });
    assert.deepEqual(normalizeWhatsAppNumber("+971 50 123 4567"), { ok: true, digits: "971501234567" });
    const doubled = normalizeWhatsAppNumber("971971501234567");
    assert.equal(doubled.ok, false);
    const short = normalizeWhatsAppNumber("123");
    assert.equal(short.ok, false);
  });

  it("rejects unknown template fields and fills known ones", () => {
    assert.deepEqual(unsupportedWhatsAppVars("Hello {{customer_name}} {{not_a_field}}"), ["not_a_field"]);
    assert.deepEqual(unsupportedWhatsAppVars("Invoice {{invoice_number}}"), []);
    assert.equal(renderWhatsAppTemplate("Dear {{customer_name}}", { customer_name: "ABC" }), "Dear ABC");
  });

  it("does not import the send layer into posting code", () => {
    const sales = read("src/lib/server/sales.ts");
    const purchases = read("src/lib/server/purchases.ts");
    const journal = read("src/lib/journal.ts");
    assert.doesNotMatch(sales, /whatsapp/);
    assert.doesNotMatch(purchases, /whatsapp/);
    assert.doesNotMatch(journal, /whatsapp/);
    assert.match(read("migrations/0030_whatsapp.sql"), /create table if not exists whatsapp_messages/);
    assert.doesNotMatch(read("src/lib/local-backup.ts"), /whatsapp-session/);
  });

});
