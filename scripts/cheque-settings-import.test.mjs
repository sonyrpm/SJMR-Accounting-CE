import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
test("a payment's Print Cheque opens the Write & Print screen filled from the payment, not the old print window", () => {
  const host = fs.readFileSync(
    path.join(import.meta.dirname, "../src/components/cheque-print.tsx"),
    "utf8",
  );
  assert.match(
    host,
    /router\.navigate\(\{ to: "\/print-cheque", search: \{ paymentId: d\.paymentId \} \}\)/,
  );
  const route = fs.readFileSync(
    path.join(import.meta.dirname, "../src/routes/_authed/print-cheque.tsx"),
    "utf8",
  );
  assert.match(route, /paymentId/);
});
