# Contributing to SJMR Accounting Community

Use fictional records and a fresh local data directory. Never attach books, backups, invoices, credentials or customer information to a public issue.

1. Check [the scope of the Community edition](FREE-EDITION.md). It must run locally without activation or a network connection. Statistics require explicit consent.
2. Use the Node version in `.node-version`, run `npm ci`, then follow the [development instructions](README.md#development).
3. Reproduce the issue with a small test. Keep changes focused. Add desktop and TypeScript tests to the explicit test list in package.json. Run `npm run check:test-list`.
4. Run `npm run typecheck`, the relevant tests, `npm test` and `npm run build`. Describe failures or skipped checks. For Windows changes, specify which installation and upgrade paths you tested.
5. Submit a pull request with the problem, expected outcome, test results and any migration or data impact. Include screenshots with fictional data for visual changes.

Keep posted journals balanced and preserve their history. Show that retries do not duplicate transactions. For schema changes, exercise migration and restore with disposable copies. Keep tax logic country-specific where appropriate.

## How a change gets in

1. For anything bigger than a small repair, open an issue first and wait for an answer, so that no work is lost.
2. Make a fork, change it there, and send a pull request to `main`. Nobody except the owner can write to this repository.
3. GitHub runs the checks (lint, types, build and all tests) on the pull request. A first-time contributor's run waits until the owner allows it. The owner reads and tests the change, asks questions, and decides. A pull request may be changed, or closed without being used. Only the owner merges.
4. An accepted change comes to users with the next official release. Your own fork stays yours to use under the GPL, with its own name (see [TRADEMARK.md](TRADEMARK.md)).

## Agreement

Every contributor agrees to [CLA.md](CLA.md) once, by ticking the line in the pull request form. In short: you keep the copyright of your work, it stays free under GPL-3.0-only in this edition, and the owner may also use it in the paid edition. Without this agreement a pull request cannot be merged.

Contribute only material you can give under that agreement and distribute under GPL-3.0-only. Identify third-party assets and include their applicable permissions and notices. Use the [private security contact](SECURITY.md) for security concerns.
