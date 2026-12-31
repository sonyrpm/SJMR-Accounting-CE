# SJMR Accounting Community Edition

SJMR Accounting Community is the open source edition of SJMR Accounting for a small office.

## Included
- Accounting core: vouchers, invoices, bills, receipts, payments, journals, inventory, payroll, fixed assets, year-end and reports
- UAE VAT and India GST tax engine, returns and print layouts
- Any other country with your own tax: names and rates, levies, reverse charge, customers who pay no tax, tax kept back from payments (withholding tax), a tax return with your own boxes, and twelve invoice layouts
- Bank reconciliation: import the bank statement, match, add what is missing, finish the month
- Credit limits, price lists, repeating invoices, payment reminders, leave and gratuity (each with its own switch)
- Customers and vendors from an Excel or CSV file, with a check before saving and an undo
- Report exports to Excel
- Users, roles, permissions and company security
- Local backup and restore, with your own backup password if you want one. A backup of the Community edition can also be restored in the paid edition; a backup of the paid edition does not open here. You can choose a folder of your own cloud program (for example Google Drive for desktop) as the backup folder
- No licence or activation needed
- Office LAN: one main PC holds the books; up to 5 other office PCs or phones (browser, client PC, the SJMR Android app, or an iPhone / iPad through Safari) at the same time
- Up to 5 companies on the main PC
- Access from outside the office through Tailscale, which you install yourself on the main PC and on each client PC or phone (SJMR does not set it up)
- Both databases: the built-in one and PostgreSQL (its package comes with setup, built from the official PostgreSQL download)

## Not included (paid edition only)
- More than 5 client devices or 5 companies
- Built-in VPN (Tailscale integration with invite codes), Windows shared folders and remote printing
- COH Excel
- WhatsApp, e-mail sending, bill scanning, cloud backup and feedback sending (payment reminders are included: you copy the message and send it yourself)
- The PINT AE e-invoice check on this PC (it needs saxon-js, which is not open source). Making and sending e-invoices is included: you use your own account at a provider, see [PRIVACY.md](PRIVACY.md#e-invoicing-connections).
- Data migration from other accounting programs, database tools, licence activation and developer access
- Automatic program updates

## Optional install statistics
With consent the program sends a random install number, the program version and the word `free` about once a week, so installs can be counted. It is off by default. Enable it on the last setup page or in Settings › PC & backup › This installation. See [desktop/install-count.mjs](desktop/install-count.mjs).

## Optional free registration
An administrator is asked once, after the first sign-in, and can skip it for good: name, e-mail, country, and news yes or no. Change or delete it in Settings › PC & backup › This installation. See [PRIVACY.md](PRIVACY.md) and [desktop/free-register.mjs](desktop/free-register.mjs).

## Starting sign-in
Choose your administrator password and Hi-Sec PIN during setup. Sign in as `admin`. To replace a forgotten PIN, use Users & access → Sign-in & PIN → Forgot Hi-Sec PIN? and enter your own administrator password.

## Licence
Copyright © 2026 sonyrpm (https://github.com/sonyrpm). GPL-3.0-only. See [COPYRIGHT.md](COPYRIGHT.md) and [LICENSE](LICENSE). The name SJMR and the logo are not part of it: see [TRADEMARK.md](TRADEMARK.md).
