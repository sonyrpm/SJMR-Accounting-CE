import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { onlyDemoCompanies } from "./books-server.mjs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("only demo companies: true only when every company is a demo", () => {
  assert.equal(onlyDemoCompanies(null), false);
  assert.equal(onlyDemoCompanies({ companies: [] }), false);
  assert.equal(onlyDemoCompanies({ companies: [{ id: "a", demo: true }] }), true);
  assert.equal(onlyDemoCompanies({ companies: [{ id: "a", demo: true }, { id: "b", demo: true }] }), true);
  assert.equal(onlyDemoCompanies({ companies: [{ id: "a", demo: true }, { id: "b" }] }), false);
});

test("server: a create from the sign-in screen (admin password, no session) is refused once a real company exists", () => {
  const s = read("desktop/books-server.mjs");
  const gate = s.slice(s.indexOf("async function gateCompanyChange"), s.indexOf("export function onlyDemoCompanies"));
  assert.match(gate, /viaPassword = true;[\s\S]*loginStaff/);
  assert.match(gate, /return \{ ok: true, username: username \|\| "superadmin", viaPassword \}/);
  const route = s.slice(s.indexOf('url.pathname === "/__desktop/companies/open" || url.pathname === "/__desktop/companies/create"'));
  assert.match(route.slice(0, 900), /gate\.viaPassword && url\.pathname === "\/__desktop\/companies\/create" && !onlyDemoCompanies\(readCompanyRegistry\(rootDir\)\)[\s\S]*403/);
});

test("sign-in screen: the button shows only on the main PC while all companies are demos, and uses the normal create flow", () => {
  const f = read("src/components/login-form.tsx");
  assert.match(f, /if \(!mainPc\) return;[\s\S]*setOnlyDemo\(C\.onlyDemoCompanies\(list\)\)/);
  assert.match(f, /\{onlyDemo \? <DemoOnlyCreate /);
  const c = read("src/components/demo-only-create.tsx");
  assert.match(c, /companyRequest\("\/__desktop\/companies\/create", \{ name: name\.trim\(\), country, username: user\.trim\(\), password: pass \}\)/);
  assert.match(c, /finishNewCompany\(/);
  assert.match(c, /abortNewCompany\(\)/);
  const lib = read("src/lib/companies.ts");
  assert.match(lib, /export function onlyDemoCompanies[\s\S]*rows\.length > 0 && rows\.every\(\(row\) => row\.demo === true\)/);
});
