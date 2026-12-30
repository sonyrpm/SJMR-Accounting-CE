# Cheque writer integration

Banking → Write & Print replaces both cheque design routes. The old cheque template records and existing payment/PDC printing remain available to their original code paths.

The cheque renderer, preview renderer, amount wording, background validation and native Windows helper come from SJMR Cheque Printer `1ae27425684890d46ffbcfdeec90bb9a17fd21eb`, with the same optional text-formatting extension in both applications. The native C# helper is unchanged. Default PDF bytes and direct-print job data are compared with the original renderer for all 42 layouts and all four feed modes. Preview rasterizes the original PDF at a fixed resolution before fitting it to the screen.

## Impact

- Only bank designs and calibration are stored, in each company's new additive `cheque_writer_settings` table.
- Print/PDF/preview actions do not save a payment, journal, PDC, cheque sequence or printed status.
- Existing module and staff authorization still apply on the books server.
- Tax, balances, stock, company switching and historical transactions are unchanged; backup includes the design table.
- Node.js 24 remains required; no Electron or other runtime upgrade is included.

Blank cheque images are preview guides only. A saved calibration belongs to the bank account's internal ID and layout, so renaming an account code does not lose it. Imported designs are validated before one atomic save; an assigned layout cannot be deleted. A revision check prevents overwriting changes made on another computer.

Windows packaging needs the matching headless helper artifact, produced by the existing manually started installer workflow. Packaging verifies both source and executable hashes before copying it. This implementation has not started an installer build, published a release or sent a physical print job. Physical printer/tray and packaged Windows checks remain necessary before release.
