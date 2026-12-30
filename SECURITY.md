# Reporting security concerns

Report it privately: use **Security → Report a vulnerability** on the GitHub page when it is offered there, or write to info@sjmrsoft.com. Do not open a public issue. Include the version, affected feature, impact and steps using fictional records. Leave credentials, company files, backups and personal data out of reports. Ask for a secure transfer method if sensitive evidence is essential.

Download official installers from https://github.com/sonyrpm/SJMR-Accounting-CE/releases and check the published SHA-256. Restrict access to the Windows account and books folder. Choose a unique administrator password and Hi-Sec PIN during setup. Keep independent backups.

With **Settings → Network & internet → LAN** on, the other PCs and phones talk to the main PC over plain http. Everybody in the same network could read that traffic, passwords included. Turn it on only in a network you trust, never on public Wi-Fi, and use Tailscale or another VPN for access from outside.

A backup file opens in any SJMR copy unless the company has its own backup password (Settings → PC & backup → Backup). Set one before a backup leaves the PC. The key for backups without a password stands in the source code, so it shows damage or changes but keeps nobody out.
