# PDF manuals

The editable sources live in `../user-manual/`. The three PDFs are built from them; build them again after a change (Actions > Manuals (PDF), or the command below).

| Document | Purpose |
|---|---|
| [General user manual](SJMR-Accounting-User-Manual.pdf) | Common features, setup, database options, daily accounting, backup and printing, plus VAT and GST procedures. |
| [VAT Guide](SJMR-Accounting-VAT-Guide.pdf) | VAT setup, documents, VAT 201 review, submission records, payments and period safeguards. |
| [GST Guide](SJMR-Accounting-GST-Guide.pdf) | GST setup, component tax, credit/debit notes, input credit, e-invoice files and prepared return exports. |

Rebuild using `node docs/user-manual/build-manuals.mjs .`. Update authoritative HTML/Markdown sources and PDFs in the same delivery. See `../user-manual/README.md` for dependencies and verification.
