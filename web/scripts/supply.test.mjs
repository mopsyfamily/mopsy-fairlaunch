// node --test scripts/supply.test.mjs   (Node 24 loads the .ts module directly)
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseUnits } from "viem";
import {
  DEFAULT_SUPPLY_MODE,
  MAX_SUPPLY_TOKENS,
  MAX_SUPPLY_WEI,
  MIN_SUPPLY_WEI,
  SUPPLY_PRESETS,
  groupDigits,
  parseSupply,
  regroup,
  restoreSupply,
  supplyInput,
} from "../src/lib/supply.ts";

const wei = (s) => parseSupply(s).wei;
const err = (s) => parseSupply(s).error;

test("presets set the exact supply, default 1B", () => {
  assert.equal(DEFAULT_SUPPLY_MODE, "1b");
  assert.equal(supplyInput("1b", "777"), "1000000000");
  assert.equal(supplyInput("10b", "777"), "10000000000");
  assert.equal(supplyInput("100b", "777"), "100000000000");
  assert.equal(supplyInput("custom", "777"), "777", "custom value kept while presets were chosen");
  for (const p of SUPPLY_PRESETS) assert.equal(wei(p.tokens), BigInt(p.tokens) * 10n ** 18n);
});

test("limits match FairLaunchFactory (1e18 to 1e33 wei)", () => {
  assert.equal(MIN_SUPPLY_WEI, 10n ** 18n);
  assert.equal(MAX_SUPPLY_WEI, 10n ** 33n);
  assert.equal(MAX_SUPPLY_TOKENS, 10n ** 15n);
  assert.equal(wei("1"), 10n ** 18n);
  assert.equal(wei("1,000,000,000,000,000"), 10n ** 33n);
  assert.match(err("1,000,000,000,000,001"), /At most 1,000,000,000,000,000 tokens/);
  assert.match(err("0"), /At least 1/);
  assert.match(err("000"), /At least 1/);
});

test("exact integer parsing: no floating-point drift", () => {
  // 2^53 + 1 cannot be represented as a JS number; past 1e15 it is rejected anyway, but within range every digit counts.
  assert.equal(wei("999,999,999,999,999"), 999_999_999_999_999n * 10n ** 18n);
  assert.equal(wei("123456789012345"), parseUnits("123456789012345", 18));
  assert.equal(wei("0000042"), 42n * 10n ** 18n, "leading zeros");
  assert.equal(parseSupply("0000042").digits, "42");
  assert.match(err("9007199254740993"), /At most/, "beyond Number precision still compared exactly");
  assert.match(err("99999999999999999999999999999999999"), /At most/);
});

test("separators accepted, everything else refused", () => {
  assert.equal(wei("21 000 000"), 21_000_000n * 10n ** 18n);
  assert.equal(wei("21_000_000"), 21_000_000n * 10n ** 18n);
  assert.equal(wei("21'000'000"), 21_000_000n * 10n ** 18n);
  assert.equal(wei("21 000 000"), 21_000_000n * 10n ** 18n);
  assert.match(err(""), /Enter a total supply/);
  assert.match(err("  "), /Enter a total supply/);
  assert.match(err("1.5"), /Whole tokens only/);
  assert.match(err("1000."), /Whole tokens only/);
  for (const bad of ["1e9", "-5", "+5", "0x10", "1B", "١٢٣", ".", "1.2.3", "Infinity", "NaN"]) assert.match(err(bad), /Digits only/, bad);
});

test("display grouping is string-based", () => {
  assert.equal(groupDigits(""), "");
  assert.equal(groupDigits("1"), "1");
  assert.equal(groupDigits("1000"), "1,000");
  assert.equal(groupDigits("1000000000000000"), "1,000,000,000,000,000");
  assert.equal(groupDigits("1234567.50"), "1,234,567.50");
  assert.equal(groupDigits("12ab"), "12ab", "junk shown as typed so the error makes sense");
});

test("re-grouping keeps the caret among the digits", () => {
  // Typing "5" after "1,000" -> "1,0005|,000": caret stays after the 5.
  assert.deepEqual(regroup("1,0005,000", 6), { raw: "10005000", display: "10,005,000", caret: 6 });
  // Backspacing a digit in "1,000,000": "1,00|,000" -> "100,|000", caret still after the 3rd digit.
  assert.deepEqual(regroup("1,00,000", 4), { raw: "100000", display: "100,000", caret: 3 });
  assert.deepEqual(regroup("", 0), { raw: "", display: "", caret: 0 });
  assert.deepEqual(regroup("1234", 4), { raw: "1234", display: "1,234", caret: 5 });
  assert.deepEqual(regroup("1234", 0), { raw: "1234", display: "1,234", caret: 0 });
});

test("drafts restore, including older drafts with a single supply string", () => {
  assert.deepEqual(restoreSupply({ supplyMode: "10b", customSupply: "21000000" }), { mode: "10b", custom: "21000000" });
  assert.deepEqual(restoreSupply({ supplyMode: "custom", customSupply: "21,000,000" }), { mode: "custom", custom: "21000000" });
  assert.deepEqual(restoreSupply({ supply: "100000000000" }), { mode: "100b", custom: "" });
  assert.deepEqual(restoreSupply({ supply: "21000000" }), { mode: "custom", custom: "21000000" });
  assert.deepEqual(restoreSupply({}), { mode: "1b", custom: "" });
  assert.deepEqual(restoreSupply({ supplyMode: "bogus", customSupply: 5 }), { mode: "1b", custom: "" });
  assert.equal(restoreSupply({ supplyMode: "custom", customSupply: "9".repeat(500) }).custom.length, 40, "bounded");
});
