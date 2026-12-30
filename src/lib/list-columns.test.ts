import assert from "node:assert/strict";
import test from "node:test";
import { clampPt, defaultPrefs, hiddenMatchTerms, mergePrefs, ptToPx, rowMatchesQuery } from "./list-columns.ts";

const cols = [
  { key: "code", label: "Code", pt: 64, minPt: 48, maxPt: 120 },
  { key: "name", label: "Name", pt: 220, minPt: 140, maxPt: 480, flex: true, lock: true },
  { key: "email", label: "Email", pt: 140, hidden: true },
];

test("a point is four thirds of a css pixel and widths stay inside the column limits", () => {
  assert.equal(ptToPx(12), 16);
  assert.equal(clampPt(cols[0], 10), 48);
  assert.equal(clampPt(cols[0], 400), 120);
});

test("saved columns survive a reload and a new column uses its default", () => {
  const merged = mergePrefs(cols, [
    { key: "email", visible: true, pt: 100 },
    { key: "name", visible: false, pt: 300 },
    { key: "gone", visible: true, pt: 40 },
  ]);
  assert.equal(merged.find((row) => row.key === "name")?.visible, true);
  assert.equal(merged.find((row) => row.key === "email")?.visible, true);
  assert.equal(merged.find((row) => row.key === "code")?.visible, true);
  assert.equal(merged.find((row) => row.key === "gone"), undefined);
});

test("fresh compact columns default to 100 pt and a split date does not inherit a hidden number", () => {
  const split = [
    { key: "invoice", label: "Invoice", pt: 110, minPt: 72, maxPt: 240, lock: true, migrateFrom: "doc" },
    { key: "date", label: "Date", pt: 100, minPt: 72, maxPt: 240 },
    { key: "qty", label: "Qty" },
  ];
  const fresh = defaultPrefs(split);
  assert.equal(fresh.find((row) => row.key === "invoice")?.pt, 110);
  assert.equal(fresh.find((row) => row.key === "date")?.pt, 100);
  assert.equal(fresh.find((row) => row.key === "qty")?.pt, 100);
  const merged = mergePrefs(split, [
    { key: "doc", visible: false, pt: 140 },
  ]);
  assert.equal(merged.find((row) => row.key === "invoice")?.visible, true);
  assert.equal(merged.find((row) => row.key === "invoice")?.pt, 140);
  assert.equal(merged.find((row) => row.key === "date")?.visible, true);
  assert.equal(merged.find((row) => row.key === "date")?.pt, 100);
});

test("every search word must match and a hidden column can be the only match", () => {
  assert.equal(rowMatchesQuery("Hyundai A44824 cars", "a44824 cars"), true);
  assert.equal(rowMatchesQuery("Hyundai cars", "a44824"), false);
  assert.deepEqual(hiddenMatchTerms("falaj info@example.com", "AL FALAJ info@example.com", "AL FALAJ"), ["info@example.com"]);
});

test("actions width stays when it is set and an old layout uses the default", () => {
  const actions = { key: "actions", label: "Actions", pt: 120, minPt: 60, maxPt: 320, lock: true };
  assert.equal(clampPt(actions, 200), 200);
  assert.equal(clampPt(actions, 60), 60);
  assert.equal(clampPt(actions, 320), 320);
  assert.equal(clampPt(actions, 10), 42);
  assert.equal(clampPt(actions, 900), 320);
  const merged = mergePrefs(
    [
      { key: "name", label: "Name", pt: 220, minPt: 140, flex: true, lock: true },
      actions,
    ],
    [{ key: "name", visible: true, pt: 180 }],
  );
  assert.equal(merged.find((row) => row.key === "actions")?.pt, 42);
  assert.equal(merged.find((row) => row.key === "actions")?.visible, true);
  assert.equal(merged.find((row) => row.key === "name")?.pt, 180);
});

test("an actions column cannot keep a width outside 42 to 320", () => {
  const wide = { key: "actions", label: "Actions", pt: 280, minPt: 180, maxPt: 720, lock: true };
  assert.equal(clampPt(wide, 280), 280);
  assert.ok(clampPt(wide, 900) <= 320);
  assert.equal(clampPt(wide, 30), 42);
  assert.equal(clampPt(wide, Number.NaN), 42);
  assert.equal(defaultPrefs([wide])[0]?.pt, 42);
});
