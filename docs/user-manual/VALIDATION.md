# Validation

The Community Edition user manual (`SJMR-Accounting-User-Manual.pdf`) was rebuilt on 31 December 2026 with `build-manuals.mjs` from these HTML chapters, including sections 3.7 Your own tax and 14.4 Office LAN. It has 73 A4 pages and 155 bookmarks. The three demonstration pictures are not in this repository, so the build leaves them out.

The GST guide was built in the same run. The VAT guide was built on 30 December 2026; its text has not changed since.

To rebuild, use the Manuals (PDF) workflow or `node docs/user-manual/build-manuals.mjs .`, then check the page rendering, the contents page numbers and the bookmarks before you publish the PDFs.

The builder's own checks run during the build: no overflowing tables, contents pages that converge, and no country names in the public text.
