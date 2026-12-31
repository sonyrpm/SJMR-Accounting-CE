# SJMR Accounting Community

**Open-source accounting for one main Windows PC and up to 5 office devices** · [GPL-3.0-only](LICENSE) · [User manual](docs/PDF%20Manuals/SJMR-Accounting-User-Manual.pdf) · [Privacy](PRIVACY.md)

Create invoices, receive payments, track stock and reconcile accounts offline. Keep your books on your own PC. No activation or subscription is required.

![Community edition dashboard with sample sales, balances and recent invoices](docs/images/dashboard.png)

## Download

**[Download for Windows at sjmrsoft.com/community](https://sjmrsoft.com/community)**. Windows 10 or 11, 64-bit. Free, no account and no activation.

The page shows the version, date, size and SHA-256 of the setup file, and links to the exact source code it was built from.

The setup file is not signed with a paid certificate, so Windows may show **Windows protected your PC** (SmartScreen). Run `Get-FileHash -Algorithm SHA256 .\NAME.exe` in PowerShell with the real file name and compare the whole result with the page. When it matches, choose **More info → Run anyway**. If it does not match, delete the file.

## What is included

| Area | Features |
| --- | --- |
| Sales and purchases | Invoices, quotations, supplier bills, receipts and payments |
| Accounts | Journals, expenses, petty cash, fixed assets, year-end and reports |
| Operations | Inventory, payroll and local backup and restore |
| Regional support | UAE VAT, India GST, or your own tax for any other country: rates, levies, withholding tax and a tax return with your own boxes |

See the [full edition comparison](FREE-EDITION.md) for restrictions. One main PC holds the books; up to 5 other office PCs or phones (the Android app included) use them over the office LAN, and a main PC keeps up to 5 companies. To share the books, turn on **Settings › PC & backup › Network & internet › LAN**; the page then shows the address for the other devices, for example `http://192.168.1.20:18765`. For access from outside the office, install Tailscale yourself on the main PC and the client devices. A built-in VPN, WhatsApp, cloud backup and bill scanning are outside its scope.

## Windows install and update

See [desktop/README.txt](desktop/README.txt).

- For a fresh install, run the verified setup file and select a local folder.
- For updates, back up your books first. Run the newer setup into the **same** folder. `books\pgdata` is kept.
- Uninstall keeps books by default. The option to delete all data is permanent.
- Create an administrator password (8 or more characters) and confirm a Hi-Sec PIN (4 to 10 digits). To replace a forgotten PIN, go to Users & access → Sign-in & PIN → Forgot Hi-Sec PIN? and verify your administrator password.

<details>
<summary>View the Community edition sign-in screen</summary>

![Local sign-in screen](docs/images/sign-in.png)

</details>

## Optional install statistics

If you opt in, the app sends a short report after first launch, after updates and about weekly while running. It holds only:

- a random install number, made on this PC for the count only,
- the program version,
- the word `free`.

No name, company, user, PC name, Windows ID, books data or file is sent. The count is off by default. See [privacy details](PRIVACY.md). Enable it during setup or in **Settings › PC & backup › This installation**. When it is off nothing is sent and the random number is deleted. The code is in [desktop/install-count.mjs](desktop/install-count.mjs).

## Optional free registration

After the first sign-in the program asks an administrator once whether to register: name, e-mail, country if you like, and a box for news that starts empty. **Skip** and it never asks again; SJMR works fully without it. We write only about important security fixes, and about new versions if you ticked the box. Change or delete the registration in **Settings › PC & backup › This installation**. Nothing from the books is sent, and it is not joined to the statistics above. The code is in [desktop/free-register.mjs](desktop/free-register.mjs).

The code is free under the GPL. The name SJMR and the logo are not: a changed copy that you share needs its own name and logo. See [TRADEMARK.md](TRADEMARK.md).

See [security reporting](SECURITY.md), [Noto font licensing](NOTO-OFL.txt) and [third-party licences](THIRD-PARTY-NOTICES.md).

## Development

For people who want to change the code. To use the program, take the Windows setup above.

Read the [architecture guide](ARCHITECTURE.md) and [contribution guide](CONTRIBUTING.md). Use fictional data in a separate browser profile.

```bash
npm ci
npm run dev
```

The command prints a local address: open it in a browser on the same PC. First startup prepares a local browser database. Sign in with `admin` / `admin`; the first opening can take a minute or two. This preview is separate from the installed program: it has its own address and its own sample database, and never opens your Windows books.

## Build from source

Requirements: Node.js 26.15.1 (see `.node-version`).

```bash
npm ci
npx tsc --noEmit
npm test
npm run build
npm run pack:windows
```

`npm run pack:windows` writes one dated installer, `SJMR-Accounting-Setup-YYYY-MM-DD_HH-mm.exe`, with the PostgreSQL package built from the official PostgreSQL download. Do not commit the installer or company books.

Without a Linux PC: in GitHub Actions of your fork, choose **Community Windows installer → Run workflow → main**. It builds the setup, installs and starts it on Windows, and keeps it in the run summary for 14 days (artifact **SJMR-Community-Setup**). It publishes nothing.

## Copyright and licence

Copyright © 2026 [sonyrpm](https://github.com/sonyrpm). Licensed under the GNU General Public License, version 3 only: see [COPYRIGHT.md](COPYRIGHT.md) and [LICENSE](LICENSE). The program comes without any warranty. The name SJMR and the logo have their [own rules](TRADEMARK.md). Contributors agree to [CLA.md](CLA.md).
