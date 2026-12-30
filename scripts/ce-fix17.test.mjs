// CE Fix 17: clean-up before the first public release.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), "utf8");
function* files(dir) {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (e.isDirectory()) yield* files(`${dir}/${e.name}`);
    else yield `${dir}/${e.name}`;
  }
}

test("the code of the website template is gone; the sign-in marker and the user type stay", () => {
  assert.deepEqual(readdirSync(join(ROOT, "src/lib/auth")).sort(), ["middleware.ts", "use-current-user.ts"]);
  for (const p of ["src/lib/app-data", "src/lib/multiplayer", "src/lib/og", "src/routes/api", "migrations/auth", "scripts/migrate.mjs", "scripts/preview.mjs"]) assert.equal(existsSync(join(ROOT, p)), false, p);
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.scripts.build, "node scripts/with-app-env.mjs vite build", "a build never touches a database");
  assert.match(read("vite.config.ts"), /host: "127\.0\.0\.1",\n {4}port: 8080/);
});

test("every direct package is used by the program, its build or its tests", () => {
  const pkg = JSON.parse(read("package.json"));
  let all = read("vite.config.ts") + read("eslint.config.mjs") + read(".prettierrc") + JSON.stringify(pkg.scripts);
  for (const dir of ["src", "desktop", "scripts"]) for (const f of files(dir)) if (/\.(ts|tsx|mjs|cjs|css)$/.test(f) && !f.endsWith("ce-fix17.test.mjs")) all += read(f);
  // types and tools that no file names: they are read by TypeScript, or by the package beside them
  const quiet = ["@types/node", "@types/pg", "@types/react", "@types/react-dom", "react-dom", "prettier", "typescript"];
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) if (!quiet.includes(name)) assert.ok(all.includes(name), name);
});

test("every answer of the books service carries the browser protection headers", () => {
  const run = read("desktop/run.mjs");
  assert.match(run, /http\.createServer\(async \(req, res\) => \{\n\s+securityHeaders\(res\);/, "before anything can answer");
  const body = run.slice(run.indexOf("function securityHeaders(res) {"), run.indexOf("function listen(port)"));
  const sent = {};
  new Function("res", `${body}\nsecurityHeaders(res);`)({ setHeader: (k, v) => { sent[k] = v; } });
  assert.deepEqual(sent, {
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "x-frame-options": "SAMEORIGIN",
    "content-security-policy": "frame-ancestors 'self'; base-uri 'self'",
  });
});

test("pull requests are checked with read-only rights, no secrets, and not on a push", () => {
  const yml = read(".github/workflows/checks.yml");
  assert.match(yml, /on:\n {2}pull_request:\n {4}branches: \[main\]\n {2}workflow_dispatch:\n\npermissions:\n {2}contents: read\n/);
  assert.doesNotMatch(yml, /\n {2}push:|pull_request_target|secrets\.|write/);
  for (const step of ["npm run lint", "npm run typecheck", "npm run build", "check:test-list", "test-part-slice.mjs"]) assert.ok(yml.includes(step), step);
  const parts = JSON.parse(read("package.json")).scripts["test:parts"].split(" && ").length;
  for (let p = 1; p <= parts; p += 1) assert.match(yml, new RegExp(`part: ${p}, slice: 1`), `test part ${p}`);
});

test("the documents say what the program does: office LAN, unsigned setup, one name", () => {
  assert.doesNotMatch(read("ARCHITECTURE.md"), /no client PCs|both listen only on this PC|for one Windows PC/);
  for (const p of ["README.md", "desktop/README.txt", "desktop/START-HERE.txt"]) assert.match(read(p), /More info → Run anyway/, p);
  // one official place for the setup file; no workflow publishes anything
  for (const p of ["README.md", "SECURITY.md", "desktop/README.txt", "desktop/START-HERE.txt"]) { assert.match(read(p), /sjmrsoft\.com\/community/, p); assert.doesNotMatch(read(p), /Releases page|\/releases/, p); }
  const workflow = read(".github/workflows/windows-installer.yml");
  assert.match(workflow, /\non:\n {2}workflow_dispatch:\n\npermissions:\n {2}contents: read\n/);
  assert.doesNotMatch(workflow, /\n {2}push:|contents: write|pages: write|gh release/);
  assert.doesNotMatch(read("desktop/START-HERE.txt"), /Password:\s+admin|Client \(Office PC\) — connect/);
  assert.match(read("SECURITY.md"), /plain http/);
  assert.ok(read("README.md").includes(`Node.js ${read(".node-version").trim()}`));
  assert.doesNotMatch(read("scripts/pack-windows.mjs"), /Not in this edition: office LAN/);
  for (const dir of ["src", "desktop"]) for (const f of files(dir)) if (/\.(ts|tsx|mjs|cjs|txt|nsi)$/.test(f)) assert.doesNotMatch(read(f), /Free edition/, f);
  assert.deepEqual(readdirSync(join(ROOT, "docs/PDF Manuals")).filter((f) => f.endsWith(".pdf")).sort(), ["SJMR-Accounting-GST-Guide.pdf", "SJMR-Accounting-User-Manual.pdf", "SJMR-Accounting-VAT-Guide.pdf"]);
  assert.match(read("docs/user-manual/finalize-pdf.py"), /"\/Author": "sonyrpm"/);
});

test("boxes without a visible label have a name for screen readers", () => {
  for (const [file, names] of [
    ["src/components/invoice-form.tsx", ["Quantity"]],
    ["src/components/purchase-form.tsx", ["Quantity", "Rate", "Discount"]],
    ["src/components/line-unit.tsx", ["Unit"]],
    ["src/components/books-protection-card.tsx", ["Hours between safety copies", "Safety copies to keep"]],
    ["src/routes/_authed/backup.tsx", ["Hours between automatic backups"]],
    ["src/routes/_authed/pos.tsx", ["Bill date", "Funding account"]],
  ]) for (const name of names) assert.ok(read(file).includes(`aria-label="${name}"`), `${file}: ${name}`);
});

test("Dependabot sends one small pull request a month and starts no checks", () => {
  const bot = read(".github/dependabot.yml"), yml = read(".github/workflows/checks.yml");
  assert.equal(bot.match(/interval: monthly/g).length, 2);
  assert.equal(bot.match(/open-pull-requests-limit: 1\n/g).length, 2);
  assert.equal(bot.match(/groups:/g).length, 2);
  assert.equal(bot.match(/version-update:semver-major/g).length, 2);
  const jobs = yml.match(/^ {2}(code|tests):$/gm).length;
  assert.equal(yml.split("github.event.pull_request.user.login != 'dependabot[bot]'").length - 1, jobs);
});
