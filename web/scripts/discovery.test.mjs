// node --test scripts/discovery.test.mjs   (Node 24 loads the .ts module directly)
import { test } from "node:test";
import assert from "node:assert/strict";
import { hiddenFromDiscovery, isHiddenFromDiscovery, isOfficial } from "../src/lib/discovery.ts";

const TIDE = "0x896F6351482b63c566e252bddae846A49DAbC03C";
const QAD = "0x9e4a395653EA274B83A8b438Cc0aa222B0aC55F7";

test("the two QA launches are hidden on Elysium mainnet, in any letter case", () => {
  assert.deepEqual(hiddenFromDiscovery(99901).length, 2);
  for (const t of [TIDE, QAD, TIDE.toLowerCase(), QAD.toUpperCase().replace("0X", "0x")]) assert.equal(isHiddenFromDiscovery(99901, t), true);
});

test("only the exact addresses on the exact chain are hidden", () => {
  assert.equal(isHiddenFromDiscovery(1, TIDE), false); // another chain
  assert.equal(isHiddenFromDiscovery(99901, "0x896F6351482b63c566e252bddae846A49DAbC03D"), false); // one digit off
  assert.equal(isHiddenFromDiscovery(99901, "0x1111111111111111111111111111111111111111"), false); // a future launch
  assert.deepEqual(hiddenFromDiscovery(31337), []);
});

test("only MOPSY's own token is official: exact address, exact chain, never hidden", () => {
  const MOPSY = "0xaFe6A9a6a55Bc0E8712d77414892422cB16DAC0F";
  assert.equal(isOfficial(99901, MOPSY), true);
  assert.equal(isOfficial(99901, MOPSY.toLowerCase()), true);
  assert.equal(isOfficial(99901, "0xaFe6A9a6a55Bc0E8712d77414892422cB16DAC0E"), false); // one digit off
  assert.equal(isOfficial(1, MOPSY), false); // another chain
  for (const t of [TIDE, QAD]) assert.equal(isOfficial(99901, t), false);
  assert.equal(isHiddenFromDiscovery(99901, MOPSY), false);
});
