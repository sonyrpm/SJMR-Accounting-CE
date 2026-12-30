# General country: administrator guide and migration notes

For a company created with the country **General** (any country outside the UAE and India). Fixes 637 to 652 and 954.

## 1. Create the company

1. Companies > New company (or the first-start screen) > Country **General**.
2. Choose the country from the list (or **None**), the currency and its decimals (0, 2 or 3).
3. Choose how tax is charged: No tax, One tax, Tax and levies, Two taxes side by side, or Sales tax, not claimed back (Tax on some goods is set up later, in Settings > Tax). Then type
   the tax name, the name of the tax number and the usual rate. Everything else is set later in Settings > Tax.
4. The country is fixed after the first save. A backup of another General country cannot be restored into this company.

A demo: **SJMR Demo General Ltd** (country None, no tax, USD).

## 2. Tax setup (Settings > Tax)

Pick the pattern nearest to your country, then open the sections that matter. The example invoice beside the form follows every change
(You sell, You buy, Reverse charge; "For your accountant" shows the journal). SJMR has no built-in country rates: a new company starts
with sample figures to change.

| Section | What it holds |
|---|---|
| Basics | Tax on or off, the name of the tax, the name of your tax number, prices before tax or with the tax inside. |
| Rates | The one list of rates. The first is used on new lines. Kinds: Normal, Reduced, Zero-rated, Exempt, Out of scope. |
| More taxes and levies | Up to 6, on every line with a rate above 0% or only on the rates you tick: percent or amount per unit, on the price or on the price and the taxes before it, for sales, purchases or both. |
| Tax on what you buy | Claimed back in full, a part, decided on each bill, or not claimed back (then it is part of the cost). Reverse charge. |
| Advanced | Split of the tax between 2 or 3 offices; the accounts, chosen from the chart by name. An account used for something else is never offered. |

**Review and activate** lists what you changed with old and new values. **Keep for later** keeps the changes without using them. Saved
documents never change. An administrator changes the setup; whoever may edit the tax settings may change the rates.

## 3. Details of a rate

Short code, name printed for customers, use (sales, purchases, both), tax office, the reason printed on the invoice (rates without tax),
valid from / to. For a new percent from a date: give the old rate a last day and add a rate with the same short code and a first day.
Two active versions of one code may not overlap. A document dated outside a rate's dates is refused with the name of the version to use.
A removed rate that saved documents use is only switched off.

**Default codes.** An item, a customer or a vendor can have a **Default tax code** (on its form). A new line takes, in this order: the
code chosen on the line, the customer's / vendor's default, the item's default, the document's code. The line shows where its code came
from. A code changed by hand asks for a short reason (kept on the line). **Explain calculation** under a line shows net, rate, tax, each
extra tax and its base, and the line total.

**Customers who pay no tax.** On the customer form tick **This customer pays no <tax>** and type the certificate number and its last day.
New sales documents of that customer start with the exempt rate; you may still choose another rate. The certificate is printed under the
last line of the invoice. After its last day the usual rate is used again, also at the POS and in repeating invoices.

## 4. Printing

* Twelve layouts (Invoice Design): **Classic**, **Modern**, **Elegant**, **Standard**, **Standard Plus** (a total for each line), **Trade**,
  **Trade Compact**, **Trade Detail**, **Trade Split**, **Corporate**, **Modern Lines** and **Modern Number**. All of them print your own
  tax name, rates, levies and the reason of a line without tax; with tax off they print no tax at all. All usual options work.
* English by default. **Enable Arabic on General documents** in Invoice Design turns the language choice on.
* **Print profile (General company)** in Invoice Design: date format (31/12/2026, 12/31/2026, 2026-12-31, 31 Dec 2026), company
  registration name and number, a one-line legal note, and the currency code beside the Total. The registration number and the legal
  note print in the footer line of every page.
* Every line prints its own percent and, when it has no tax, the reason of its rate. Quotations, proformas, invoices, bills, orders and
  credit / debit notes print one totals row per rate, part and extra tax (for example "VAT 16%", "VAT 8%", "Levy").
* An invoice or credit note keeps the language, tax name, tax number label and title it was **first issued with**; a reprint after the
  setup changes looks the same.
* Not built: Letter paper (A4 only), currency mark placement choices.

## 4a. Tax kept back from a payment (withholding tax, Fix 957)

Settings > Tax > **Tax kept back from a payment**. Up to 3 taxes, each with a name, a usual percent, what the percent is worked out on
(the price before tax, the total with tax, or the tax alone) and who keeps it back: customers from you, you from vendors, or both. It
works also for a company that charges no tax itself.

* The invoice or bill stays in full. On the receipt tick **The customer kept tax back** (on a vendor payment: **We keep tax back from this
  vendor**). The amount follows the ticked invoices; type another amount when the customer kept back something else.
* The invoice is paid in full: cash + settlement discount + tax kept back.
* The certificate number can be typed on the receipt or later in **Reports > Tax > Tax kept back**, also after the year was closed. Adding
  it changes no figure.
* Accounts: 2031-2033 (asset, you claim it from the tax office) and 6031-6033 (liability, you owe it to the tax office); choose others in
  the setup. When you claim it or pay it, make a journal between that account and the bank or the tax account.

| Example: invoice 1,000 + 16% = 1,160, 2% kept back on the price | Debit | Credit |
|---|---|---|
| Cash / bank | 1,140 | |
| 2031 Withholding tax kept back by customers | 20 | |
| 2000 Accounts receivable | | 1,160 |

## 4b. Your tax return (Fix 958)

Settings > Tax > **Tax return**, tick **SJMR prepares the return with our own boxes**. Choose how often you send it (every month up to
every year), the month a period starts in, the days until it is due, and the day the first period starts. Then make the boxes look like
the form of your tax office: a number, a text and what the box shows. **Fill in the usual boxes** gives a start for your taxes.

A box can show the value of sales or purchases (all, by kind, or one rate), the tax on sales, the tax claimed back, one tax on its own,
reverse charge, tax from journals, what is left over from earlier periods, the credit from earlier returns, other boxes added up
(`2 + 3 - 5`, boxes above it), or an amount typed at each return. Choose the box with the amount to pay.

**Reports > Tax > Tax return** lists the periods with their due date and state.

1. Open a finished period and check the boxes. SJMR compares the box to pay with your books and shows a difference.
2. Type the figures into the form of your tax office. **SJMR does not send anything.**
3. Press **I sent this return**, type the date and the reference. When the form holds another amount than your books (for example whole
   numbers), choose the account for the difference and type the reason.
4. **Record the payment** when you pay. When the return was a minus, record the money you got back, or let the next return use the credit
   (add a box "Credit from earlier returns" and take it off in the box to pay).

| Journal of a sent return (sales tax 160, claimed back 64) | Debit | Credit |
|---|---|---|
| 6014 Output tax | 160 | |
| 2010 Input tax | | 64 |
| 6015 Tax payable | | 96 |

* The period is locked after that: a new, changed or deleted document in it asks for the Hi-Sec PIN. The return keeps the figures you
  sent and shows what changed later.
* **Undo** reverses the journal (payments first). It asks for a reason and the Hi-Sec PIN. The journal cannot be changed in General Journal.
* A journal typed by hand that already closed the period stops the return, so the tax is never moved twice.
* Not built: sending the return over the internet, fines and interest (make a journal), tax due only when the customer pays.

## 5. Tax report (Reports > Tax summary and registers)

Summary, output and input by rate (with code and category), by part, **by authority**, the registers, and **Check against the ledger**:

* the output / input tax in the ledger (live journals on every tax account) against the report; the difference is entries that are not
  from a document (for example manual journals);
* **Documents whose journal differs**: each document whose own journal moved the tax accounts by another amount than its own tax.

## 6. Migration notes

| Migration | Adds |
|---|---|
| 0132 | `settings.general_tax` (the setup, JSON) |
| 0133 | `settings.general_arabic`, `purchases.itc_recover_pct` |
| 0134 | tax code fields on `tax_rates` (code, label, category, scope, authority, exempt_reason, valid_from, valid_to) |
| 0135 | `gen_extra_tax` on invoices / purchases / proformas / quotations, `settings.general_tax_draft` |
| 0136 | `default_tax_rate_id` on items / customers / suppliers, `tax_note` on invoice / purchase / proforma / quotation lines, `settings.general_print`, `issue_snapshot` on invoices and credit notes |
| 0170 | `tax_free`, `tax_free_cert`, `tax_free_until` on customers, `tax_free_note` on invoices, `gen_extra_tax` on credit / debit notes (Fix 956) |
| 0171 | `wht_amount`, `wht_lines`, `wht_certs` on receipts and vendor payments (Fix 957); `discount_amount` stays everything settled without cash |

All columns are nullable or have a default; `books-repair` adds them to older books. UAE and India companies do not use them.

**Older General documents.** Documents saved before 0136 have no issue snapshot: they print with today's setup, as before. A snapshot is
written the first time an invoice / credit note is saved or converted on this version.

## 7. Known limits

* Tax kept back is entered on receipts and vendor payments, not on an invoice paid at once and not at the POS.
* Reverse charge with extra taxes is refused.
* A purchase order has no "incl." tick while levies are used on purchases: type its price before tax.
* The tax check may warn on documents with extra taxes (the stored line tax includes them).
* Imports with extra taxes are not tested.
* A credit note with returned lines gives back exactly the tax and levies of those lines. A note with a typed amount, or on an invoice saved before
  Fix 956, takes them in the proportion of the whole invoice.
* The split of a printed invoice by part uses today's parts.
