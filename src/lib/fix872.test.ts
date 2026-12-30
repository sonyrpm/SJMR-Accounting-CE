import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { beginWait, getWaitNote, PLAIN, subscribeWaitNote, waitWhenSlow, withWait } from "./wait-note.ts";
import { resetRequestHealth, trackRequest } from "./request-health.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("Fix 872: the wait note shows named work before plain waiting and always goes away", async () => {
  let changes = 0;
  const off = subscribeWaitNote(() => { changes += 1; });
  assert.equal(getWaitNote(), null);
  const plain = beginWait(), pdf = beginWait("Making the PDF…"), later = beginWait();
  assert.equal(getWaitNote()?.text, "Making the PDF…");
  pdf.change("Preparing 2 of 3…");
  assert.equal(getWaitNote()?.text, "Preparing 2 of 3…");
  pdf.end(); pdf.end(); pdf.change("too late");
  assert.equal(getWaitNote()?.text, PLAIN);
  plain.end(); later.end();
  assert.equal(getWaitNote(), null); assert.ok(changes >= 6); off();
  assert.equal(await withWait("Saving…", async () => getWaitNote()?.text), "Saving…");
  await assert.rejects(withWait("Saving…", async () => { throw new Error("no paper"); }), /no paper/);
  assert.equal(getWaitNote(), null);
});

test("Fix 872: a quick request shows nothing, a slow one shows Please wait until it is answered", async () => {
  const quick = waitWhenSlow(30); quick(); await wait(50);
  assert.equal(getWaitNote(), null);
  const slow = waitWhenSlow(10); await wait(40);
  assert.equal(getWaitNote()?.text, PLAIN);
  slow(); assert.equal(getWaitNote(), null);
  const done = trackRequest(); await wait(1700);
  assert.equal(getWaitNote()?.text, PLAIN);
  done(false); done(true); assert.equal(getWaitNote(), null);
  resetRequestHealth();
});

test("Fix 872: wiring", () => {
  const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
  assert.match(read("src/components/app-shell.tsx"), /<WaitNote \/>/);
  assert.equal(read("src/lib/db-manage.ts").split("withWait(AUTO_BACKUP_NOTE").length - 1, 2);
  assert.match(read("src/lib/report-export.ts"), /withWait\("Making the Excel file…"/);
  assert.equal(read("src/lib/pdf-service.ts").split("withWait(").length - 1, 4);
});
