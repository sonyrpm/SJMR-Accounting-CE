import assert from "node:assert/strict";
import { bumpPartyCode, getNextCode, partyLetter } from "./party-code.ts";

assert.equal(partyLetter("  Sample Harbour"), "S");
assert.equal(partyLetter("123 sweet"), "S");
assert.equal(partyLetter("الشارقة"), "X");
assert.equal(partyLetter(""), "X");

assert.equal(getNextCode("Ajman Trading", "V", []), "VA001");
assert.equal(getNextCode("Ajman Two", "V", ["VA001", "VA002", "VS009"]), "VA003");
assert.equal(getNextCode("Sweet Water", "C", ["VA001", "CS001"]), "CS002");
assert.equal(getNextCode("beta pumps", "V", ["vb999"]), "VB1000");
assert.equal(getNextCode("Beta", "V", ["VB12", "VB003"]), "VB004");
assert.equal(getNextCode("  ", "C", ["CX001"]), "CX002");
assert.equal(bumpPartyCode("VA009"), "VA010");
assert.equal(bumpPartyCode("CS999"), "CS1000");
