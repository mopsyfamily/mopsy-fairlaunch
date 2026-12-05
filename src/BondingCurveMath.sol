// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @title BondingCurveMath (MOPSY Dual Launch, bonding mode)
/// @notice Constant-product curve on virtual reserves: price (quote per token) = q / t. Every rounding goes against
/// the trader, so q·t never decreases and the curve can't be drained by rounding.
///
/// The curve is fixed by the token supply S and the start market cap M0 (price × S, in quote units). USD enters only
/// off chain, where M0 is priced; on chain the targets are a ratio, m = graduation / start market cap = 50,000 / 3,000.
/// With virtual reserves (q0, t0) and k = q0·t0:
///   graduation price = m·p0  <=>  qGrad = q0·√m, tGrad = t0/√m;
///   at graduation the real quote raised R = qGrad − q0 and the tokens left L are paired at the curve's final price,
///   R / L = qGrad / tGrad, which with S = sold + L gives the closed forms  t0 = S·m/(m−1),  q0 = M0·m/(m−1).
/// So the Uniswap v4 pool opens at exactly the curve's last price, with ≈ 80.3% of supply sold on the curve and
/// ≈ 19.7% paired with all the quote raised (docs/DUAL-LAUNCH.md).
library BondingCurveMath {
    uint256 internal constant MULT_NUM = 50; // graduation market cap / start market cap = 50 / 3
    uint256 internal constant MULT_DEN = 3;
    /// Below these, rounding moves the graduation point (⌊√⌋ of a tiny q0) or the curve has nothing to sell.
    uint256 internal constant MIN_SUPPLY = 1e18;
    uint256 internal constant MIN_START_MCAP = 1e12;

    error BadParams();
    error ZeroAmount();
    error Graduated();
    error SellTooLarge();

    /// The curve's fixed points. q and t are virtual reserves; the contract really holds S tokens and q − q0 quote.
    struct Curve {
        uint256 q0; // virtual quote reserve at launch
        uint256 t0; // virtual token reserve at launch (> S)
        uint256 tGrad; // token reserve at which the curve graduates (the last token the curve sells)
    }

    /// The curve for supply `supply` and start market cap `startMcap` (quote units for the whole supply).
    function init(uint256 supply, uint256 startMcap) internal pure returns (Curve memory c) {
        if (supply < MIN_SUPPLY || startMcap < MIN_START_MCAP) revert BadParams();
        c.t0 = Math.mulDiv(supply, MULT_NUM, MULT_NUM - MULT_DEN);
        c.q0 = Math.mulDiv(startMcap, MULT_NUM, MULT_NUM - MULT_DEN);
        // qGrad = ⌊q0·√m⌋ = ⌊√(q0²·m)⌋; tGrad = ⌈q0·t0 / qGrad⌉ (rounded up: the curve sells no more than it should).
        uint256 qGrad = Math.sqrt(Math.mulDiv(c.q0, c.q0 * MULT_NUM, MULT_DEN));
        c.tGrad = Math.mulDiv(c.q0, c.t0, qGrad, Math.Rounding.Ceil);
        // The tokens sold before graduation must leave some for the pool.
        if (c.tGrad == 0 || c.t0 <= c.tGrad || c.t0 - c.tGrad >= supply) revert BadParams();
    }

    /// A buy of `quoteIn` at reserves (q, t). Returns the tokens out and the quote actually used. The curve never
    /// passes graduation: the buy that reaches it takes exactly the tokens left and uses only the quote that costs,
    /// so `used` < `quoteIn` only then (the caller refunds the rest, then graduates).
    function buy(Curve memory c, uint256 q, uint256 t, uint256 quoteIn)
        internal
        pure
        returns (uint256 out, uint256 used)
    {
        if (quoteIn == 0) revert ZeroAmount();
        if (t <= c.tGrad) revert Graduated();
        uint256 tAfter = Math.mulDiv(q, t, q + quoteIn, Math.Rounding.Ceil);
        if (tAfter > c.tGrad) return (t - tAfter, quoteIn);
        // ⌈q·t / tGrad⌉ ≤ q + quoteIn here, so used ≤ quoteIn.
        used = Math.mulDiv(q, t, c.tGrad, Math.Rounding.Ceil) - q;
        out = t - c.tGrad;
    }

    /// A sell of `tokensIn` at reserves (q, t): the quote out. At most the tokens the curve has sold can come back,
    /// which keeps q ≥ q0, so the real quote q − q0 never goes negative.
    function sell(Curve memory c, uint256 q, uint256 t, uint256 tokensIn) internal pure returns (uint256 quoteOut) {
        if (tokensIn == 0) revert ZeroAmount();
        if (t <= c.tGrad) revert Graduated();
        if (t + tokensIn > c.t0) revert SellTooLarge();
        quoteOut = q - Math.mulDiv(q, t, t + tokensIn, Math.Rounding.Ceil);
    }

    /// At graduation (t == tGrad, reserves q): the tokens and quote that open the Uniswap v4 pool. Their ratio is the
    /// curve's final price q / tGrad up to rounding; the caller mints a full-range position and burns any dust.
    function graduationLiquidity(Curve memory c, uint256 supply, uint256 q)
        internal
        pure
        returns (uint256 lpTokens, uint256 lpQuote)
    {
        lpTokens = supply - (c.t0 - c.tGrad);
        lpQuote = q - c.q0;
    }
}
