import assert from "node:assert/strict";
import test from "node:test";
import { accountCodeAllowed, knownAccountKind, matchMoneyAccount, nextAccountCode } from "./account-kind.ts";

test("known cash and bank codes keep their class", () => {
  assert.equal(knownAccountKind("1002", "ASSET"), "cash");
  assert.equal(knownAccountKind("1001", "ASSET"), "bank");
  assert.equal(knownAccountKind("7000", "LIABILITY"), "loan-payable");
  assert.equal(knownAccountKind("7000", "ASSET"), "");
  assert.equal(knownAccountKind("4004", "ASSET"), "accum-dep");
});

test("deleted tails are reused and interior gaps are not filled", () => {
  assert.equal(nextAccountCode("bank", ["1008", "1010"]), "1011");
  assert.equal(nextAccountCode("bank", ["1008"]), "1009");
  assert.equal(nextAccountCode("bank", []), "1008");
  assert.equal(nextAccountCode("bank", ["1000", "1001"]), "1008");
  assert.equal(nextAccountCode("bank", ["1008", "1009"]), "1010");
  assert.equal(nextAccountCode("fixed-asset", ["4005"]), "4006");
  assert.equal(nextAccountCode("accum-dep", []), "4100");
  assert.equal(nextAccountCode("accum-dep", ["4100", "4004"]), "4101");
  assert.equal(accountCodeAllowed("cash", "1002", []), false);
  assert.equal(accountCodeAllowed("cash", "1011", ["1012"]), true);
});

test("money account match is exact and does not guess", () => {
  const accounts = [
    { code: "1001", name: "ADCB (UNB)", kind: "bank", active: true },
    { code: "1002", name: "Cash Account-1", kind: "cash", active: true },
  ];
  const byCode = matchMoneyAccount("1002", accounts, "cash");
  const byName = matchMoneyAccount("Cash Account-1", accounts, "cash");
  const byBank = matchMoneyAccount("ADCB", accounts, "bank");
  const empty = matchMoneyAccount("", accounts, "cash");
  assert.equal("code" in byCode ? byCode.code : "", "1002");
  assert.equal("code" in byName ? byName.code : "", "1002");
  assert.match("error" in byBank ? byBank.error : "", /not an active bank/);
  assert.match("error" in empty ? empty.error : "", /Choose a cash/);
});
