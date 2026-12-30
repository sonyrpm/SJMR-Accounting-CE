// Fix 858: credit and debit notes in the compact PC form; Classic and the phone keep the earlier form with the very same fields.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const pages = { cn: read("src/routes/_authed/credit-notes/new.tsx"), cnEdit: read("src/routes/_authed/credit-notes/$id.tsx"), dn: read("src/routes/_authed/debit-notes/index.tsx"), dnEdit: read("src/routes/_authed/debit-notes/$id.tsx") };

test("compact only on the PC, on all four pages, and every field is written once for both forms", () => {
  assert.match(read("src/components/compact-note.tsx"), /return !classic && !phone;/);
  for (const [name, src] of Object.entries(pages)) {
    assert.match(src, /useCompactForm\(\)/, name);
    assert.match(src, /<CompactNote /, name);
    const code = src.slice(src.indexOf("Fix 858: each part"));
    for (const [, field] of code.matchAll(/\n {2}const (\w+Field) = /g)) assert.ok(code.split(new RegExp(`\\b${field}\\b`)).length - 1 >= 3, `${name}: ${field} is in the compact form and in the earlier form`);
  }
});

test("Issue & Print prints only a note that was saved; the earlier buttons issue without printing", () => {
  for (const [src, kind, id] of [[pages.cn, "credit-note", "value.id"], [pages.dn, "debit-note", "r.id"]] as const) {
    const issue = src.slice(src.search(/(async function issue\(|const issue = async \()/));
    assert.ok(issue.indexOf("await save") < issue.indexOf(`if (print) openPrintPreview("${kind}", ${id})`), kind);
    assert.match(src, /data-save-print=""[^\n]*issue\(true\)/);
    assert.match(src, /issue\(\)/);
  }
});

test("a changed return quantity always moves the amount of a debit note with it", () => {
  const change = pages.dn.slice(pages.dn.indexOf("const changeReturn"), pages.dn.indexOf("const billField"));
  assert.match(change, /setBillItems\(next\);[\s\S]*setAmount\(String\(money\(sub \+ vat\)\)\);/);
  assert.match(pages.dn, /compact \? \{ debitDate: date \} : \{\}/, "only the compact form has a date box; the earlier form keeps today's date");
});
