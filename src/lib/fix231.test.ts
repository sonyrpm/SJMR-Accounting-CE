import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import test from "node:test";
import { BRAND_CHANGE_HINT, checkBrandImage, checkBrandImages, PLACEHOLDER_LOGO, PLACEHOLDER_SIGNATURE, PLACEHOLDER_STAMP } from "./company-brand.ts";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const PNG = "data:image/png;base64,iVBORw0KGgo=";

test("nothing given keeps the placeholders; a given picture is the only one set", () => {
  const none = checkBrandImages({});
  assert.ok(none.ok && Object.keys(none.set).length === 0);
  const some = checkBrandImages({ logoUrl: PNG, stampUrl: "  " });
  assert.ok(some.ok);
  assert.deepEqual(some.ok && some.set, { logo_url: PNG });
});

test("only image data of a sane size is accepted", () => {
  assert.equal(checkBrandImage("https://example.com/x.png", "The company logo").ok, false);
  assert.equal(checkBrandImage("data:text/html;base64,AAAA", "The company logo").ok, false);
  assert.equal(checkBrandImage("javascript:alert(1)", "The company logo").ok, false);
  assert.equal(checkBrandImage(`data:image/png;base64,${"A".repeat(1_600_000)}`, "The company logo").ok, false);
  const bad = checkBrandImages({ signatureUrl: "x" });
  assert.ok(!bad.ok && /signature/i.test(bad.error));
});

test("a new company starts with the neutral pictures, not the old brand", () => {
  const auth = read("src/lib/ensure-auth.ts");
  assert.match(auth, /\$2, '\/logo-placeholder\.png', '\/stamp-placeholder\.png', '\/signature-placeholder\.png'/);
  assert.doesNotMatch(auth, /'\/logo\.png'/);
  for (const f of [PLACEHOLDER_LOGO, PLACEHOLDER_STAMP, PLACEHOLDER_SIGNATURE]) assert.ok(existsSync(new URL(`../../public${f}`, import.meta.url)), f);
  for (const f of ["public/demo/sjmr-demo-uae.json", "public/demo/sjmr-demo-india.json"]) {
    const demo = read(f);
    assert.match(demo, /"logo_url":"\/logo-placeholder\.png"/);
    assert.doesNotMatch(demo, /"(logo|stamp|signature)_url":"\/(logo|stamp|signature)\.png"/);
  }
});

test("both creation forms ask for the pictures and the save writes only given ones", () => {
  const companies = read("src/lib/companies.ts");
  assert.match(companies, /checkBrandImages\(profile\)/);
  assert.match(companies, /Object\.entries\(brand\.set\)/);
  assert.match(read("src/routes/_authed/companies.tsx"), /<NewCompanyBrand /);
  assert.match(read("src/components/first-company-setup.tsx"), /<NewCompanyBrand /);
  assert.match(read("src/components/new-company-brand.tsx"), /ImageUpload label="Company logo"[\s\S]*ImageUpload label="Company stamp"[\s\S]*ImageUpload label="Authorized signature"/);
  assert.match(read("src/components/demo-hint.tsx"), /BRAND_CHANGE_HINT/);
  assert.match(BRAND_CHANGE_HINT, /Settings > Company profile/);
});
