# Third-party notices

SJMR Accounting Community Edition is Copyright © 2026 sonyrpm (https://github.com/sonyrpm) and licensed under GPL-3.0-only (see LICENSE). It includes or downloads the following third-party software. Each keeps its own licence.

## Bundled in the installer or downloaded by setup
- **PostgreSQL**: PostgreSQL License. Setup brings its package, made from the official Windows build of EnterpriseDB (pinned SHA-256, see desktop/native-binaries.mjs). Its own licence files are inside the package.
- **Microsoft Visual C++ Redistributable**: Microsoft licence terms. Downloaded from Microsoft with a pinned SHA-256.
- **Electron** and **Node.js**: MIT. Node.js also contains other open-source parts, see LICENSE-Node.txt in the program folder. Electron also bundles Chromium (BSD-3-Clause and other open-source licences, see the Electron licence notice in the app folder).
- **Noto Sans and Noto Naskh Arabic fonts**: SIL Open Font License 1.1 (NOTO-OFL.txt).

## npm runtime dependencies (direct)
| Package | Version | Licence |
|---|---|---|
| @electric-sql/pglite | 0.5.17 | Apache-2.0 |
| @noble/ciphers | 2.5.0 | MIT |
| @noble/hashes | 2.5.1 | MIT |
| @radix-ui/react-dialog | 1.3.8 | MIT |
| @tailwindcss/vite | 4.3.5 | MIT |
| @tanstack/react-query | 5.109.0 | MIT |
| @tanstack/react-router | 1.172.1 | MIT |
| @tanstack/react-start | 1.170.3 | MIT |
| clsx | 2.1.1 | MIT |
| docx | 9.16.2 | MIT |
| exceljs | 4.4.0 | MIT |
| lucide-react | 0.510.0 | ISC |
| pg | 8.23.1 | MIT |
| qrcode | 1.5.4 | MIT |
| react | 19.3.1 | MIT |
| react-dom | 19.3.1 | MIT |
| tailwind-merge | 3.7.3 | MIT |
| tailwindcss | 4.3.5 | MIT |

Transitive dependencies and 21 development dependencies are listed with their licences in package-lock.json. The full licence texts of every package inside the program are in `THIRD-PARTY-LICENSES.txt` in the program folder. Setup makes that file from the installed packages; from the source, run `node scripts/third-party-licences.mjs`.
