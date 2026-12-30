import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("Fix 825: Delete post erases the month journal fully through the shared full-delete code", () => {
  const server = read("src/lib/server/petty-cash.ts");
  const undo = server.slice(server.indexOf('name: "petty-cash.undoPettyPost"'), server.indexOf("type ControlRequest"));
  assert.match(undo, /requireHiSec\(sql, context\.userId/);
  assert.match(undo, /requireStaffModule\(sql, context\.userId, "journals", "delete"\)/);
  assert.match(undo, /eraseVouchers\(sql, staff, await withReversals\(sql, \[posted\.id\]\)/, "the PETTY-YYYY-MM journal is erased, not reversed");
  assert.match(undo, /eraseVouchers\(sql, staff, await withReversals\(sql, \[asStr\(voucher\.id\)\]\)/, "the earlier automatic post too");
  assert.doesNotMatch(undo, /reversePostedJournal/);
  assert.match(server, /Use Delete post in Petty cash to change that month\./);
});

test("Fix 825: Petty cash shows Delete post for every posted month, with the full-delete wording", () => {
  const page = read("src/components/petty-cash.tsx");
  assert.match(page, /\{posted && can\("journals", "delete"\) && <Button [^\n]*?setUndoOpen\(true\)\}>Delete post \{posted\.jvNo\}<\/Button>\}/, "in More, on the phone and the PC");
  assert.match(page, /posted\.viaJournal \? \{ month, reason, hiSecPin: pin \} : \{ postId: posted\.id, reason, hiSecPin: pin \}/);
  assert.match(page, /is deleted fully \(no reversal kept\) and the month opens for changes\. Logs keeps a copy/);
  assert.doesNotMatch(page, /Undo post/);
});
