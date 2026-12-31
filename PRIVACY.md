# SJMR Accounting Community privacy

## Optional installation statistics

The official Windows build works fully offline, without registration and without statistics. Both below are optional. Reporting is off by default. Select the checkbox on the final setup screen or use Settings → PC & backup → This installation → Optional install statistics. For unattended setup, use `/INSTALLCOUNT=1` only with permission. Use `/INSTALLCOUNT=0` to decline. If used, put the NSIS installation directory argument last.

With consent, the app contacts https://get.sjmrsoft.com/v1/ping over HTTPS about a minute after launch if a report is due. It checks daily while running. The first report, a version change, or seven days since the previous successful report makes a report due. Failed attempts can retry. The app sends a random installation ID, the version and the edition. No books, files, user names, hardware identifiers, or contact details are included.

SJMR uses the pseudonymous ID to count reporting installations and measure version adoption. The statistics database records the ID, version, first and most recent report times. It stores no IP address. Cloudflare processes IP addresses for delivery and abuse prevention. Infrastructure logs may have their own retention periods.

Turning reporting off stops future reports and removes the ID locally. It cannot recall reports already sent. Inactive IDs are scheduled for deletion after 365 days without reports. Daily totals are preserved. Turning reporting back on creates a new ID. Changing this setting has no effect on access to the app.

## Free registration

After the first sign-in, an administrator on the main PC is asked once whether to register the free copy. Skip means the question does not come back. Nothing is sent before Register is pressed. The same form is in Settings → PC & backup → This installation → Free registration.

Register sends to https://get.sjmrsoft.com/v1/free/register over HTTPS: your name, your e-mail address, your country if you choose one, whether you want news, the program version, and a private key made on this PC for the registration only. Nothing from your books is sent. The key is not the random ID of the installation statistics, so the two cannot be joined.

SJMR uses the e-mail address to tell you about important security fixes. It sends news about new versions and features only if you ticked that box. SJMR does not sell or share the list. The server stores your name, e-mail address, country, news choice, program version, the dates of registration and last change, and a fingerprint of the key. It does not store your internet address with the registration. To stop misuse it counts new registrations per connection: a shortened fingerprint of the internet address and a number for the day, deleted after about 35 days.

The registration is kept until you delete it. Change it or delete it in the same place in Settings: deleting removes it at SJMR and on this PC. If the PC is gone, write to info@sjmrsoft.com from the registered address and it is deleted for you. The main PC keeps your fields and the key in `free-registration.json` in the data folder; they are not part of the books or a backup of a company.

## E-invoicing connections

E-invoicing is off until an administrator turns it on. Making an e-invoice file on your PC sends nothing. If you also want the program to send e-invoices, you choose a provider, open your own account with it and enter your own key or sign-in on the main PC. The program can connect to:

| Provider | Address | What it is for |
|---|---|---|
| AZDAN, and the AZDAN test server | `peppol.azdanapps.com`, `peppol-dev.azdanapps.com` | Peppol e-invoices |
| Wafeq Sandbox, Wafeq Live | `api.wafeq.com` | Peppol e-invoices |
| Aigentrix (TronStride) | `app.aigentrix.ai` | Peppol e-invoices |
| WhiteBooks | `api.whitebooks.in`, `apisandbox.whitebooks.in` | GST e-invoices, e-way bills and GSTIN checks |

When you check or send a document, your main PC sends its e-invoice data straight to the provider you chose: the names, addresses and tax numbers of your company and your customer, the items, the amounts, the tax and, if you entered one, your bank account number. Sending in live mode also passes the data on to your customer and the tax authority. The program then asks the provider for the status. If you turn on receiving, it also fetches your supplier e-invoices from the provider. A GSTIN check sends only the tax number and your account details.

Nothing of this goes through SJMR, and SJMR does not receive a copy. Your key is stored encrypted on the main PC. It is not in the books and not in a backup, and the screen shows at most its last characters. The provider handles the data under its own terms and privacy policy, so read them before you connect. To stop, turn e-invoicing off and remove the key in Settings → Company → E-invoicing. Data that a provider already received stays with that provider.

These companies are independent. A connection in the program does not mean that they made, checked or recommend SJMR.

## Distribution

The setup file is on our own download address, get.sjmrsoft.com. We count how many times it is downloaded, not who downloads it. See the [SJMR website privacy policy](https://sjmrsoft.com/privacy) for website use. Contact info@sjmrsoft.com for privacy questions. Do not send books or passwords.
