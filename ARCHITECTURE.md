# SJMR Accounting Community architecture

SJMR Accounting Community is a local-first accounting application. One main Windows PC runs the books service and owns the active company database. The desktop window works on those books through that service, which is the one place that authorizes a transaction, allocates its document number and posts its accounting effects.

This document describes the Community edition (December 2026: Electron 45.8.2, Node 26.15.1, PostgreSQL 18.7). Check the version pins in [the Windows packer](scripts/pack-windows.mjs), [.node-version](.node-version) and [the PostgreSQL package](desktop/native-binaries.mjs) before relying on these numbers. What the Community edition includes is listed in [FREE-EDITION.md](FREE-EDITION.md). The final section proposes a direction for future changes.

## Runtime

```mermaid
flowchart TD
    Desktop["Electron accounting window"] --> Host["This PC · books service"]
    Desktop --> Bridge["Preload bridge and Electron main process"]
    Bridge --> OS["Windows printing, files and device services"]
    Host --> Helpers["Helper processes: PDF browser, cheque printing"]
    Host --> Actions["Registered accounting actions"]
    Actions --> Domain["Posting, stock and tax logic"]
    Domain --> Engine["Active company books engine"]
    Engine --> Embedded["PGlite by default"]
    Engine --> Native["PostgreSQL for companies moved to it"]
    Actions --> Provider["E-invoicing provider adapters (UAE, India)"]
    Provider --> External["Configured sandbox or live provider"]
```

The Community edition has a fixed licence: every accounting module is on, with no activation and no licence server. The books service listens only on the main PC until an administrator turns on **Settings → PC & backup → Network & internet → LAN**; then up to 5 other office PCs and phones use the same books through it, over plain http inside the office network. [LAN address rule](desktop/lan-bind.mjs) · [Books service](desktop/books-server.mjs) The one message the program sends by itself is the anonymous install count: a random install number, the version and `free`, about once a week, only if the person opts in in setup or Settings. [Install count](desktop/install-count.mjs). The free registration is sent only when an administrator fills it in and presses Register. [Free registration](desktop/free-register.mjs)

| Boundary | Responsibility | Implementation |
| --- | --- | --- |
| User interface | Capture intent, preview values, show validation and report the saved result. | [Routes](src/routes), [components](src/components) |
| Desktop shell | Own the Electron lifecycle and expose specific native operations through the preload bridge. | [Main process](desktop/electron-main.cjs), [preload](desktop/preload.cjs) |
| Books host | Resolve company and session context, apply request gates, coordinate saves and dispatch registered actions. | [Books server](desktop/books-server.mjs), [server gate](desktop/server-gate.mjs), [action host](desktop/server-fns-host.mjs), [manifest](desktop/server-fns-manifest.mjs) |
| Application logic | Coordinate a use case such as saving an invoice, receiving money or making a bill from a supplier invoice. | [Sales](src/lib/server/sales.ts), [purchases](src/lib/server/purchases.ts), [supplier inbox](src/lib/server/einvoice-inbox.ts) |
| Financial rules | Own double entry, money and tax arithmetic, and stock costing (moving average by default, FIFO when the company chooses it). | [Journals](src/lib/journal.ts), [money](src/lib/money.ts), [VAT](src/lib/vat.ts), [stock](src/lib/stock.ts) |
| Persistence and integrations | Select the company's storage backend and isolate provider protocols and country-specific tax rules. | [Engine boundary](desktop/books-engine-interface.mjs), [UAE providers](desktop/einvoice-provider.mjs), [India GST portal](desktop/gst-einvoice.mjs), [tax packs](src/lib/tax/packs) |
| Countries | Three tax packs: UAE (`ae`, VAT), India (`in`, GST with CGST / SGST / IGST) and General (`gen`, any other country: tax on or off, tax name, rate parts, extra taxes, tax codes, reverse charge and input recovery chosen per company). The country and its pack are fixed when the company is created; a backup of another country is refused. | [Tax packs](src/lib/tax/packs), [General setup](src/lib/general-tax-setup.ts), [General tax actions](src/lib/server/general-tax.ts), [Backup country check](src/lib/tax/backup-country.ts) |
| Helper processes | Run work that must not block the books: PDF browser, cheque and template printing. | [PDF](desktop/print-office.mjs), [cheques](desktop/cheque-engine.mjs) |
| Edition rules | The fixed Free licence and the modules it turns on; the window and the books service check the same rule. | [Free licence](desktop/license-core.mjs), [window rule](src/lib/module-flags.ts), [books rule](desktop/licence-modules.mjs) |
| Company security | Administrators manage the Hi-Sec PIN in Users & access. | [PIN verification](src/lib/company-pin.ts) |

## Where an action runs

The switch file `books/server-functions.json` decides who runs the registered actions. A missing file means `all`: the books service runs every reading and writing action, and raw SQL from the window stays closed. `on` runs only reading actions there; `off` (or a damaged file) runs them in the window. [Action host](desktop/server-fns-host.mjs) · [Manifest](desktop/server-fns-manifest.mjs)

## A tax invoice from entry to reporting

1. The operator selects the customer, items and payment terms. A displayed automatic number is a preview. The save operation assigns the authoritative number.
2. The host authorizes the action for the active books. Sales coordinates the document save using the existing save and numbering helpers. A paid-now invoice also creates its linked receipt using the receipt voucher series. A paid-now purchase bill uses the payment voucher series. [Document save helpers](src/lib/server/helpers.ts)
3. Save the document and its applicable journal, stock and party effects within the accounting transaction. An error before commit must roll back the related writes. If the commit outcome is uncertain, establish whether the document exists before retrying. Duplicate vouchers and stock movements are material accounting errors.
4. E-invoice submission, buyer delivery and tax reporting have distinct outcomes. A successful local save establishes the accounting document. A provider transaction reference identifies the external submission. Use it to check subsequent status, and preserve the same provider idempotency key when retrying the same submission. [UAE e-invoicing](src/lib/server/ae-einvoice.ts)
5. For an inbound supplier invoice, the operator reviews it before creating a purchase bill. Match the supplier and supplier invoice number to prevent a second bill from the same invoice. Supplier credits follow the debit-note workflow.

## Financial integrity

| Invariant | How to verify it |
| --- | --- |
| Each posted journal has equal debits and credits. | Post through the shared journal routine. Reject an imbalance and verify the trial balance after posting and reversal. |
| Posted corrections retain the original audit trail. | Exercise the edit or reversal through its normal action. Check the original entry, the correcting entries, the document link and the filed-period rules. |
| Stock quantity, valuation and the inventory control account agree. | Compare the item stock ledger, dated stock valuation and inventory GL at the **same closing date**. A balanced trial balance alone cannot detect a posting to the wrong account. |
| Party balances agree with receivables and payables. | Follow a sale or purchase through its receipt or payment and reversal. Reconcile open documents to the party subledger and control account. |
| Reports consistently reflect tax and currency rounding. | Reconcile document lines, posted tax and return totals using the shared arithmetic and applicable country pack. Keep report views read-only. |

## Company isolation, authorization and recovery

Each company has separate books, stored in PGlite by default or in PostgreSQL. The PostgreSQL package ships with setup, built from the official PostgreSQL download. One company is active at a time. Each window sends the company it is bound to, and the host refuses a request for another company (409 `company-changed`); remembered sign-ins are kept per company and only for a limited time. [Company binding](src/lib/company-binding.ts) · [Sign-in memory](desktop/sign-in-memory.mjs) Use the existing company-switch queue and company-aware data access. Company-specific browser state must include the company identity. A backup or restore must identify its company and use the appropriate engine format. Exercise recovery by opening the restored books and comparing the trial balance, open receivables and payables, and dated stock valuation. [Engine boundary](desktop/books-engine-interface.mjs) · [Backup codec](desktop/backup-codec.mjs) (an open key without a password, or a key made from the company's own backup password) · [Native backup](desktop/native-backup.mjs)

The host enforces permissions for named operations. A hidden button is only a presentation choice. Staff users have their role permissions; deletes and data removal ask for the Hi-Sec PIN. There is no Developer (SuperAdmin) sign-in. Keep privileged SQL inside the existing maintenance boundary. Keep provider credentials on this PC and out of renderer state, company exports and logs. [Request gates](desktop/server-gate.mjs) · [Hi-Sec PIN](src/lib/server/hi-sec.ts)

The books service protects the books with timed safety copies that are opened and checked before they are kept, a guard that refuses to start when the books folder has gone or is damaged (with restore or repair choices), and disk flushes before a save is reported as stored. A company that the program version cannot open because of an old schema leftover is listed with a Repair choice in Check books. [Books protection](desktop/books-protection.mjs) · [Rescue and repair](desktop/books-rescue.mjs) · [Disk flush](desktop/books-flush.mjs) · [Schema repair](desktop/schema-heal.mjs)

Updates are installed by running a newer setup into the same folder; the books are kept. There is no automatic update service.

Evolve stored data with additive migrations and support opening older books. A new table also needs classification and backup coverage. Verify upgrade and restore against an older snapshot as well as a newly created company. [Migrations](migrations) · [Books repair](src/lib/books-repair.ts) · [Data classification](src/lib/data-class.ts)

## Direction for future development

Keep one main PC that owns the books and organize new work around accounting operations. Sales, purchases, stock and journals often need one atomic commit. Keeping them together preserves that boundary. The main opportunities are clearer ownership inside the application and smaller modules that can be tested independently.

| When changing | Design direction | Evidence to require |
| --- | --- | --- |
| Books server or Electron main process | Extract one responsibility at a time behind its existing entry point. Keep session resolution, native device work and accounting operations separately testable. | Exercise the real request from authorized and unauthorized users. |
| Sales and purchases | Keep orchestration in the document action. Move reusable calculations into their existing domain owners and retain one transaction owner for all posting effects. | Verify successful save, failed save, retry and reversal against document, voucher, journal and stock records. |
| Provider or country support | Keep transport and provider status mapping in the adapter, jurisdiction rules in the tax pack and the accounting outcome in the books. | Check validation, delivery, reporting, duplicate events and retries independently. Record which scenarios the provider sandbox actually supports. |

For release verification, start with the affected behavior tests, then run the registered regression suite. Changes to packaging, native dependencies or desktop lifecycle also need a Windows installer smoke run. [Test commands](package.json)
