import assert from "node:assert/strict";
import { cleanPrefix, formatItemCode, nextSequence, chooseItemSequence, salesDisplayName, clipSalesName } from "./item-catalog.ts";

assert.equal(formatItemCode("el", 1), "EL-0001");
assert.equal(formatItemCode("PM", 3), "PM-0003");
assert.equal(nextSequence("CH", ["CH-0001", "EL-0009", "CH-0002"]), 3);
assert.equal(nextSequence("EL", []), 1);
assert.equal(chooseItemSequence("CH", ["CH-0001", "CH-0003"], 9), 4);
assert.equal(chooseItemSequence("CH", ["CH-0001"], 9), 2);
assert.equal(chooseItemSequence("CH", [], 9), 9);
assert.equal(chooseItemSequence("EL", ["CH-0004"], 3), 3);
assert.equal(cleanPrefix("el-extra"), "ELEX");
assert.equal(salesDisplayName("Acid", ""), "Acid");
assert.equal(salesDisplayName("Acid", "Sulfuric Acid"), "Sulfuric Acid");
assert.equal(clipSalesName("x".repeat(75)).ok, true);
assert.equal(clipSalesName("x".repeat(76)).ok, false);
