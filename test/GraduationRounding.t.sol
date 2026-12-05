// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {Pool} from "@uniswap/v4-core/src/libraries/Pool.sol";
import {LiquidityAmounts} from "@uniswap/v4-periphery/src/libraries/LiquidityAmounts.sol";
import {BondingCurveMath as B} from "../src/BondingCurveMath.sol";

/// Can a graduation get stuck on rounding? FairLaunchFactory.graduateBonding mints with exactly (a0, a1) as the
/// position's maximums and settles from exactly those balances. If Uniswap's rounded-up deposit for the liquidity it
/// computes ever exceeded a0 or a1, every attempt to graduate that launch would revert and it would stay PENDING.
/// This replays graduateBonding's arithmetic with v4's own libraries over the whole range the factory accepts.
contract GraduationRoundingTest is Test {
    uint256 constant SUPPLY = 1e27; // FairLaunchFactory.BONDING_SUPPLY
    int24 constant TICK_SPACING = 200; // FairLaunchFactory.TICK_SPACING

    /// The ends of the range, both token orders, with no drift and with the most.
    function test_graduationMint_atTheExtremes() public pure {
        uint256[3] memory caps = [uint256(1e16), 50 ether, 1e24];
        for (uint256 i; i < 3; ++i) {
            testFuzz_graduationMint_neverNeedsMoreThanItHas(caps[i], 0, true);
            testFuzz_graduationMint_neverNeedsMoreThanItHas(caps[i], 0, false);
            testFuzz_graduationMint_neverNeedsMoreThanItHas(caps[i], type(uint256).max, true);
            testFuzz_graduationMint_neverNeedsMoreThanItHas(caps[i], type(uint256).max, false);
        }
    }

    /// startMcap: anything setRefStartMcap accepts. drift: the reserve's upward rounding drift before the graduating
    /// buy (each trade rounds q·t up by at most a few wei; up to 1% here, far beyond any real path). tokenIs0: the
    /// token's address order against WHYPE.
    /// forge-config: default.fuzz.runs = 20000
    function testFuzz_graduationMint_neverNeedsMoreThanItHas(uint256 startMcap, uint256 drift, bool tokenIs0)
        public
        pure
    {
        startMcap = bound(startMcap, 1e16, 1e24); // MIN_REF_START_MCAP .. MAX_REF_START_MCAP
        B.Curve memory c = B.init(SUPPLY, startMcap);
        // The graduating buy sets q = ⌈q·t / tGrad⌉, with q·t ≥ q0·t0 (rounding only ever grows it).
        uint256 qMin = Math.mulDiv(c.q0, c.t0, c.tGrad, Math.Rounding.Ceil);
        uint256 q = qMin + bound(drift, 0, qMin / 100);
        (uint256 tokens, uint256 quote) = B.graduationLiquidity(c, SUPPLY, q);
        (uint256 a0, uint256 a1) = tokenIs0 ? (tokens, quote) : (quote, tokens);

        // graduateBonding, line for line.
        uint160 sqrtP = uint160(Math.sqrt(Math.mulDiv(a1, 1 << 192, a0)));
        int24 maxUsable = TickMath.MAX_TICK / TICK_SPACING * TICK_SPACING;
        uint160 sqrtLo = TickMath.getSqrtPriceAtTick(-maxUsable);
        uint160 sqrtHi = TickMath.getSqrtPriceAtTick(maxUsable);
        uint128 liquidity = LiquidityAmounts.getLiquidityForAmounts(sqrtP, sqrtLo, sqrtHi, a0, a1);

        // The pool accepts the price and the position.
        assertGe(sqrtP, TickMath.MIN_SQRT_PRICE, "price below the pool's range");
        assertLt(sqrtP, TickMath.MAX_SQRT_PRICE, "price above the pool's range");
        assertGt(sqrtP, sqrtLo, "price outside the full-range position");
        assertLt(sqrtP, sqrtHi, "price outside the full-range position");
        assertGt(liquidity, 0, "no liquidity");
        assertLe(liquidity, Pool.tickSpacingToMaxLiquidityPerTick(TICK_SPACING), "over the per-tick liquidity cap");

        // Pool.modifyLiquidity with the price inside the range: what PositionManager must pay, rounded up.
        uint256 need0 = SqrtPriceMath.getAmount0Delta(sqrtP, sqrtHi, liquidity, true);
        uint256 need1 = SqrtPriceMath.getAmount1Delta(sqrtLo, sqrtP, liquidity, true);
        assertLe(need0, a0, "mint needs more currency0 than graduation has");
        assertLe(need1, a1, "mint needs more currency1 than graduation has");
        // And the leftover is dust: the pool gets essentially everything.
        uint256 tokenLeft = tokenIs0 ? a0 - need0 : a1 - need1;
        uint256 quoteLeft = tokenIs0 ? a1 - need1 : a0 - need0;
        assertLe(tokenLeft, tokens / 1e9 + 1e12, "token leftover is not dust");
        assertLe(quoteLeft, quote / 1e9 + 1e6, "quote leftover is not dust");
    }
}
