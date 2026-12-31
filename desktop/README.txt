SJMR Accounting Community Edition — Windows 10 / 11
Offline PC installer
==========================================================

This program runs on THIS PC with no internet after install.
Invoices, stock, journals, payroll, users and invoice designs stay on this computer.

Install
-------
1. Download the setup file from  https://sjmrsoft.com/community
   (SJMR-Accounting-Community-Setup-<date>.exe) and compare its SHA-256
   with the one on that page.
2. Double-click the setup file.
   Windows may show "Windows protected your PC", because the file is
   not signed with a paid certificate. Compare the SHA-256 first, then
   choose  More info → Run anyway.
3. Choose the install folder (or keep the suggested folder).
4. Finish. Desktop, Start menu and taskbar shortcuts are created
   with the SJ hex icon.
5. Set your administrator password and Hi-Sec PIN during setup.
   Sign in as admin with your chosen password.
   Forgot the PIN? In Users & access > Sign-in & PIN, select
   Forgot Hi-Sec PIN?
   Verify your administrator password to replace it.

The books database lives in the install folder:
    <install folder>\books\pgdata

Optional install statistics
-----------------------
With your consent, about once a week the program sends a random install number, the
program version and the word "free", so installs can be
counted. No name, company, user or books data is sent.
Off by default. To enable, tick it on the last setup page or use Settings >
PC & backup > This installation.

Updating
--------
Run the newer setup file and choose the SAME folder.
Existing books are kept. The installer never deletes books\pgdata.

If you pick a different folder than last time, the installer warns
you. A different folder starts empty books. The old invoices stay
in the previous folder and will not open.

Closing the program
-------------------
Close SJMR Accounting with the window X or File → Exit.
That saves the invoices and journals, then stops the books.

Do not end SJMR Accounting or "Node.js" from Task Manager.
That skips the save and can leave invoices and balances empty
the next time you open the program. Customers and the chart of
accounts may still be there.

Only one SJMR Accounting can hold the books on this PC.
Opening it again brings back the same window. A second copy
(an unzipped folder or a second install)
is refused so two engines cannot write invoices at once.

Uninstall
---------
Windows Settings → Apps → SJMR Accounting → Uninstall
(or Apps & Features on Windows 10)

The program and shortcuts are removed. The books\pgdata folder is
kept, so you can reinstall to the same folder and continue with the
same invoices. Only if you tick "Also remove my databases, books, ..."
and confirm it, everything is deleted for good.

If the window says the books could not start
----------------------------------------------
Close any SJMR Accounting window already open and use that one.
If none is open, look at books-startup.log in the install folder.
That log is only the startup error. It is not the company books.
Your books folder, security file and settings are not deleted.
Run the setup file again into the SAME folder to replace
the program files. Do not choose a different folder.

Keep your backup files until the program opens again.

Start without the shortcut
--------------------------
In the install folder, double-click  Start.bat

Backup
------
In the app: Settings > PC & backup > Backup > Backup now.
Any SJMR copy can open a backup file. Set your own backup password on
the same page before you keep backups outside this PC.

Included
--------
- Invoices with UAE VAT, India GST or your own tax, proformas, credit notes, debit notes
- Cash / credit / bank posting, COGS and average or FIFO stock cost
- Employees, timesheets, advances, payroll, salary payments
- Invoice designer (layouts, Arabic labels, dirham mark, bank details)
- Reports: sales & purchase by invoice, tax returns, customer & supplier
  statements — print, PDF and Excel
- Choose your own password and Hi-Sec PIN at setup

Requirements
------------
Windows 10 or 11 (64-bit)

SJMR Accounting Community runs in its own desktop window. One main PC holds the books;
up to 5 other office PCs or phones can use them over the office LAN (Settings >
PC & backup > Network & internet > LAN). The page shows the address, for example
http://192.168.1.20:18765
The office LAN connection is not encrypted (plain http). Turn it on only in a
network you trust.

The books database lives in this program’s folder on this PC.
It does not use Google, the cloud, or another computer.

Source and licence
------------------
GPL-3.0-only. See LICENSE, NOTO-OFL.txt and PRIVACY.md.
Find the matching source under the commit shown in About at
https://github.com/sonyrpm/SJMR-Accounting-CE
