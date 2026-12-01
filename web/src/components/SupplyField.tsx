"use client";

import { useLayoutEffect, useRef } from "react";
import { Field, Segmented } from "@/components/ui";
import { SUPPLY_PRESETS, groupDigits, parseSupply, regroup, supplyInput, type SupplyMode } from "@/lib/supply";

const OPTIONS = [...SUPPLY_PRESETS, { value: "custom", label: "Custom" }] as const;

/** Step 01 total supply: 1B / 10B / 100B presets, or a custom whole-token amount kept while presets are tried. */
export function SupplyField({
  mode,
  custom,
  onMode,
  onCustom,
  error,
}: {
  mode: SupplyMode;
  custom: string;
  onMode: (m: SupplyMode) => void;
  onCustom: (raw: string) => void;
  error?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  const focusCustom = useRef(false);

  // After a re-render: focus the custom input when it was just chosen, and put the caret back where the user was
  // typing (re-grouping "1000000" to "1,000,000" would otherwise throw it to the end).
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    if (focusCustom.current) {
      focusCustom.current = false;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    } else if (caret.current !== null && document.activeElement === el) {
      el.setSelectionRange(caret.current, caret.current);
    }
    caret.current = null;
  });

  const check = parseSupply(supplyInput(mode, custom));
  return (
    <div className="grid gap-3">
      <span className="label">Total supply</span>
      {/* Wrapped so the pill sizes to its options instead of stretching across the grid. */}
      <div>
        <Segmented
          label="Total supply"
          touch
          value={mode}
          options={OPTIONS}
          onChange={(m) => {
            focusCustom.current = m === "custom";
            onMode(m);
          }}
        />
      </div>
      {mode === "custom" && (
        <Field label="Custom supply" error={error}>
          <input
            ref={input}
            className="field num"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!!error}
            aria-describedby={error ? undefined : "supply-exact"}
            placeholder="21,000,000"
            maxLength={40}
            value={groupDigits(custom)}
            onChange={(e) => {
              const r = regroup(e.target.value, e.target.selectionStart ?? e.target.value.length);
              caret.current = r.caret;
              onCustom(r.raw);
            }}
          />
        </Field>
      )}
      {!(mode === "custom" && error) && (
        <p id="supply-exact" className="text-[12.5px] text-text-3" aria-live="polite">
          {check.ok ? `${groupDigits(check.digits)} tokens` : "Whole tokens"}, 18 decimals. Minted once, never again.
        </p>
      )}
    </div>
  );
}
