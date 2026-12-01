// Total supply: presets, exact parsing and display. Everything is bigint or digit strings, never a float, so a
// supply of any size converts to the exact on-chain amount.

export const DECIMALS = 18;
const UNIT = 10n ** BigInt(DECIMALS);
// FairLaunchFactory.MIN_SUPPLY = 1e18 and MAX_SUPPLY = 1e33 (in wei), i.e. 1 to 10^15 whole tokens.
export const MIN_SUPPLY_WEI = 10n ** 18n;
export const MAX_SUPPLY_WEI = 10n ** 33n;
export const MAX_SUPPLY_TOKENS = MAX_SUPPLY_WEI / UNIT;

export const SUPPLY_PRESETS = [
  { value: "1b", label: "1B", tokens: "1000000000" },
  { value: "10b", label: "10B", tokens: "10000000000" },
  { value: "100b", label: "100B", tokens: "100000000000" },
] as const;
export type SupplyMode = (typeof SUPPLY_PRESETS)[number]["value"] | "custom";
export const SUPPLY_MODES: readonly SupplyMode[] = [...SUPPLY_PRESETS.map((p) => p.value), "custom"];
export const DEFAULT_SUPPLY_MODE: SupplyMode = "1b";

/** The whole-token supply the user has chosen, as typed (preset digits, or the custom text). */
export const supplyInput = (mode: SupplyMode, custom: string) => SUPPLY_PRESETS.find((p) => p.value === mode)?.tokens ?? custom;

/** Thousands separators people type or paste: commas, spaces (incl. narrow/no-break), underscores, apostrophes. */
const SEPARATORS = /[,\s_'  ]/g;
export const stripSeparators = (s: string) => s.replace(SEPARATORS, "");

/** "1234567.5" → "1,234,567.5". Anything that is not digits (with at most one point) is returned unchanged. */
export function groupDigits(raw: string): string {
  const m = /^(\d*)(\.\d*)?$/.exec(raw);
  if (!m) return raw;
  return m[1].replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (m[2] ?? "");
}

export type SupplyCheck = { ok: true; tokens: bigint; wei: bigint; digits: string } | { ok: false; error: string };

/** Parse a whole-token supply exactly and check it against the factory's limits. */
export function parseSupply(input: string): SupplyCheck {
  const s = stripSeparators(input);
  if (s === "") return { ok: false, error: "Enter a total supply." };
  if (/^\d*\.\d*$/.test(s) && s !== ".") return { ok: false, error: "Whole tokens only, no decimal point. Each token already has 18 decimals." };
  if (!/^\d+$/.test(s)) return { ok: false, error: "Digits only, like 21,000,000." };
  const tokens = BigInt(s);
  const wei = tokens * UNIT;
  if (wei < MIN_SUPPLY_WEI) return { ok: false, error: "At least 1 token." };
  if (wei > MAX_SUPPLY_WEI) return { ok: false, error: `At most ${groupDigits(MAX_SUPPLY_TOKENS.toString())} tokens, the factory's limit.` };
  return { ok: true, tokens, wei, digits: tokens.toString() };
}

/**
 * Re-group an edited custom value and say where the caret goes. The caret keeps its place among the meaningful
 * characters (everything but separators), so typing in the middle of "1,000,000" doesn't jump to the end.
 */
export function regroup(value: string, caret: number): { raw: string; display: string; caret: number } {
  const raw = stripSeparators(value);
  const display = groupDigits(raw);
  let keep = stripSeparators(value.slice(0, caret)).length;
  let at = 0;
  while (keep > 0 && at < display.length) {
    if (display[at] !== ",") keep--;
    at++;
  }
  return { raw, display, caret: at };
}

/** Read a saved draft (current fields, or the single `supply` string of older drafts) back into mode + custom. */
export function restoreSupply(d: { supply?: unknown; supplyMode?: unknown; customSupply?: unknown }): { mode: SupplyMode; custom: string } {
  const custom = typeof d.customSupply === "string" ? stripSeparators(d.customSupply).slice(0, 40) : "";
  if (typeof d.supplyMode === "string" && (SUPPLY_MODES as string[]).includes(d.supplyMode)) return { mode: d.supplyMode as SupplyMode, custom };
  if (typeof d.supply === "string") {
    const legacy = stripSeparators(d.supply).slice(0, 40);
    const preset = SUPPLY_PRESETS.find((p) => p.tokens === legacy);
    return preset ? { mode: preset.value, custom } : { mode: "custom", custom: legacy };
  }
  return { mode: DEFAULT_SUPPLY_MODE, custom };
}
