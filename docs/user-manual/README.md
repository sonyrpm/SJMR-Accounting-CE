# SJMR Accounting Community manuals

Edition: 20 December 2026, rewritten for the Community Edition (no licence, local books). Office LAN for up to 5 client PCs or phones is described in chapter 14.4. Paid edition features (built-in VPN, WhatsApp, bill scanning, COH Excel, cloud backup, remote printing, licence activation, feedback sending and automatic updates) are not described.

The editable sources are the HTML chapters in this folder, together with `manual.css`. Update these before regenerating the PDFs. The General manual includes common features and both tax workflows; the focused guides contain the applicable tax procedures and point to General for common chapters.

| Document | Editable sources | Output |
|---|---|---|
| General user manual | `front.html`, `ch01`–`ch15`, tax chapters, `appx.html` | `SJMR-Accounting-User-Manual.pdf` |
| VAT Guide | `guide-front.html`, `p2-uae.html` | `SJMR-Accounting-VAT-Guide.pdf` |
| GST Guide | `guide-front.html`, `p3-india.html` | `SJMR-Accounting-GST-Guide.pdf` |

The tax chapter filenames are internal identifiers. Their public headings and the PDF contents use tax labels.

## Rebuild

On GitHub: Actions > Manuals (PDF) > Run workflow. It builds the three PDFs and uploads them as an artifact; copy them into `docs/PDF Manuals`.

On a PC:

```sh
npx playwright install chromium
node docs/user-manual/build-manuals.mjs .
```

Requires the Node packages, Chromium for Playwright, Python 3 with pypdf, and Poppler (`pdftotext`). Set `SJMR_MANUAL_CHROME` to use an installed Chromium instead. No application build, database or network service is needed. The builder resolves the contents page numbers and rejects country names in the public text before and after rendering. Pictures come from `website/` when that folder is present and otherwise from `public/`; a screenshot that is not present is left out.

## Checked against the Community Edition

- Up to 5 companies with either database. Active staff per company: 6 with Standard (PGlite), 50 with PostgreSQL. These are software ceilings, not a simultaneous-user benchmark.
- No licence screen: the first start goes to the database choice and the first company. The PostgreSQL package comes with setup.
- Create an administrator password (8 or more characters) and confirm a Hi-Sec PIN (4 to 10 digits). To replace a forgotten PIN, go to Users & access → Sign-in & PIN → Forgot Hi-Sec PIN? and verify your administrator password.
- Updates are installed by running a newer setup into the same folder.
