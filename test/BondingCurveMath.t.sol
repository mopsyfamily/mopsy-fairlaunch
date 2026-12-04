// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {BondingCurveMath as B} from "../src/BondingCurveMath.sol";

/// Calls the library through external functions so reverts can be expected.
contract CurveHarness {
    function init(uint256 s, uint256 m) external pure returns (B.Curve memory) {
        return B.init(s, m);
    }

    function buy(B.Curve memory c, uint256 q, uint256 t, uint256 i) external pure returns (uint256, uint256) {
        return B.buy(c, q, t, i);
    }

    function sell(B.Curve memory c, uint256 q, uint256 t, uint256 i) external pure returns (uint256) {
        return B.sell(c, q, t, i);
    }
}

/// Random buys and sells against one curve, with the real balances a curve contract would hold.
contract CurveHandler is Test {
    B.Curve public c;
    uint256 public immutable supply;
    uint256 public q;
    uint256 public t;
    uint256 public quoteHeld; // real quote paid in minus paid out
    uint256 public tokensOut; // tokens the curve has sold, net of sells
    uint256 public calls;

    constructor(uint256 s, uint256 m) {
        supply = s;
        c = B.init(s, m);
        (q, t) = (c.q0, c.t0);
    }

    function buy(uint256 amount) external {
        if (t <= c.tGrad) return;
        amount = bound(amount, 1, c.q0 / 50); // ≈ 150 buys to graduate, so runs exercise long sequences
        (uint256 out, uint256 used) = B.buy(c, q, t, amount);
        (q, t) = (q + used, t - out);
        quoteHeld += used;
        tokensOut += out;
        calls++;
    }

    function sell(uint256 amount) external {
        if (t <= c.tGrad || tokensOut == 0) return;
        amount = bound(amount, 1, tokensOut);
        uint256 out = B.sell(c, q, t, amount);
        (q, t) = (q - out, t + amount);
        quoteHeld -= out;
        tokensOut -= amount;
        calls++;
    }
}

contract BondingCurveMathTest is Test {
    CurveHarness h = new CurveHarness();
    uint256 constant S = 1e27; // 1,000,000,000 tokens

    /// The vector web/scripts/bonding.test.mjs checks too: both implementations agree to the wei.
    function test_vector_matchesTheAppsQuotes() public pure {
        B.Curve memory c = B.init(S, 50e18);
        assertEq(c.q0, 53191489361702127659);
        assertEq(c.t0, 1063829787234042553191489361);
        assertEq(c.tGrad, 260584015189699797681509964);
        (uint256 out, uint256 used) = B.buy(c, c.q0, c.t0, 7e18);
        assertEq(out, 123718628490632732415461436);
        assertEq(used, 7e18);
        uint256 q = c.q0 + used;
        uint256 t = c.t0 - out;
        assertEq(B.sell(c, q, t, out / 2), 3716081816475886657);
        (uint256 gOut, uint256 gUsed) = B.buy(c, q, t, 1e24);
        assertEq(gOut, 679527143553710023094517961);
        assertEq(gUsed, 156961856629714370405);
        (uint256 lpT, uint256 lpQ) = B.graduationLiquidity(c, S, q + gUsed);
        assertEq(lpT, 196754227955657244490020603);
        assertEq(lpQ, 163961856629714370405);
    }

    /// The closed forms, for any supply and start market cap in range: start and graduation market caps in the 3:50
    /// ratio, ≈ 80.3% sold on the curve, and the pool's opening amounts at the curve's final price.
    function testFuzz_init_closedForms(uint256 supply, uint256 startMcap) public pure {
        supply = bound(supply, 1e24, 1e33);
        startMcap = bound(startMcap, 1e18, 1e27);
        B.Curve memory c = B.init(supply, startMcap);
        // Start market cap: price q0/t0 times supply.
        assertApproxEqRel(Math.mulDiv(c.q0, supply, c.t0), startMcap, 1e9);
        // Graduation: reserves where the price is 50/3 of the start.
        // Graduation price / start price = (qGrad/tGrad)/(q0/t0) = (t0/tGrad)², since qGrad·tGrad ≈ q0·t0.
        uint256 r = Math.mulDiv(c.t0, 1e18, c.tGrad);
        assertApproxEqRel(Math.mulDiv(r, r, 1e18), 1e18 * uint256(50) / 3, 1e9);
        // (50/47)·(1 − √(3/50)) = 0.80324577… of supply sold before graduation, the rest left for the pool.
        uint256 sold = c.t0 - c.tGrad;
        assertApproxEqRel(sold * 1e18 / supply, 803245772044342776, 1e9);
        assertGt(supply - sold, 0);
    }

    /// Driving any curve to graduation in one buy: the pool opens at the curve's final price, the tokens add up to the
    /// supply, and the real quote equals what was paid.
    function testFuzz_graduation_opensAtTheCurvePrice(uint256 supply, uint256 startMcap, uint256 firstBuy) public pure {
        supply = bound(supply, 1e24, 1e33);
        startMcap = bound(startMcap, 1e18, 1e27);
        B.Curve memory c = B.init(supply, startMcap);
        firstBuy = bound(firstBuy, 1, c.q0);
        (uint256 o1, uint256 u1) = B.buy(c, c.q0, c.t0, firstBuy);
        uint256 q = c.q0 + u1;
        uint256 t = c.t0 - o1;
        (uint256 o2, uint256 u2) = B.buy(c, q, t, type(uint128).max);
        q += u2;
        t -= o2;
        assertEq(t, c.tGrad, "stops exactly at graduation");
        assertLt(u2, type(uint128).max, "the graduating buy uses only what it needs");
        (uint256 lpT, uint256 lpQ) = B.graduationLiquidity(c, supply, q);
        assertEq(o1 + o2 + lpT, supply, "every token accounted for");
        assertEq(lpQ, u1 + u2, "all quote raised goes to the pool");
        // Opening price lpQ/lpT vs the curve's final price q/t.
        assertApproxEqRel(lpQ * 1e36 / lpT, q * 1e36 / t, 1e9);
        vm.assertTrue(q * t >= c.q0 * c.t0, "q*t never falls");
    }

    /// Reserves somewhere along the curve, after a first buy of up to ~2/3 of the way to graduation.
    function _midCurve(B.Curve memory c, uint256 pre) internal pure returns (uint256 q, uint256 t) {
        (q, t) = (c.q0, c.t0);
        pre = bound(pre, 0, c.q0 * 2);
        if (pre == 0) return (q, t);
        (uint256 o, uint256 u) = B.buy(c, q, t, pre);
        return (q + u, t - o);
    }

    /// From any point on the curve, a buy then selling the same tokens back never returns more quote than was paid.
    function testFuzz_roundTrip_neverProfits(uint256 startMcap, uint256 pre, uint256 amount) public pure {
        startMcap = bound(startMcap, 1e18, 1e27);
        B.Curve memory c = B.init(S, startMcap);
        (uint256 q, uint256 t) = _midCurve(c, pre);
        amount = bound(amount, 1, c.q0);
        (uint256 out, uint256 used) = B.buy(c, q, t, amount);
        if (out == 0 || t - out <= c.tGrad) return; // graduated: no sells on the curve after that
        assertLe(B.sell(c, q + used, t - out, out), used);
    }

    /// From any point on the curve, splitting a buy in two never gets more tokens than one buy of the same total.
    function testFuzz_splitBuy_noAdvantage(uint256 startMcap, uint256 pre, uint256 a, uint256 b) public pure {
        startMcap = bound(startMcap, 1e18, 1e27);
        B.Curve memory c = B.init(S, startMcap);
        (uint256 q, uint256 t) = _midCurve(c, pre);
        a = bound(a, 1, c.q0 / 2);
        b = bound(b, 1, c.q0 / 2);
        (uint256 oa, uint256 ua) = B.buy(c, q, t, a);
        if (t - oa <= c.tGrad) return;
        (uint256 ob,) = B.buy(c, q + ua, t - oa, b);
        (uint256 oab,) = B.buy(c, q, t, a + b);
        assertLe(oa + ob, oab);
    }

    function test_reverts() public {
        vm.expectRevert(B.BadParams.selector);
        h.init(0, 1e18);
        vm.expectRevert(B.BadParams.selector);
        h.init(S, 0);
        vm.expectRevert(B.BadParams.selector); // born graduated: nothing to sell
        h.init(1, 1);
        vm.expectRevert(B.BadParams.selector); // below the minimum start market cap (rounding would move graduation)
        h.init(S, 1e12 - 1);
        vm.expectRevert(B.BadParams.selector); // below one whole token
        h.init(1e18 - 1, 50e18);
        B.Curve memory c = h.init(S, 50e18);
        vm.expectRevert(B.ZeroAmount.selector);
        h.buy(c, c.q0, c.t0, 0);
        vm.expectRevert(B.SellTooLarge.selector); // nothing sold yet
        h.sell(c, c.q0, c.t0, 1);
        vm.expectRevert(B.Graduated.selector);
        h.buy(c, c.q0 * 5, c.tGrad, 1);
        vm.expectRevert(B.Graduated.selector);
        h.sell(c, c.q0 * 5, c.tGrad, 1);
    }
}

/// Invariants over random sequences of buys and sells: the curve stays solvent, accounts for every token, never
/// passes graduation, and q·t never falls.
contract BondingCurveInvariantTest is Test {
    CurveHandler handler;
    uint256 k0;

    function setUp() public {
        handler = new CurveHandler(1e27, 50e18);
        (uint256 q0, uint256 t0,) = handler.c();
        k0 = q0 * t0;
        targetContract(address(handler));
    }

    /// Each run really trades: most calls change the curve, so the invariants are checked over long sequences.
    function afterInvariant() public view {
        assertGe(handler.calls(), 100, "too few live calls: the run did not exercise the curve");
    }

    function invariant_solventAndAccounted() public view {
        (uint256 q0, uint256 t0, uint256 tGrad) = handler.c();
        assertEq(handler.q() - q0, handler.quoteHeld(), "real quote = q - q0");
        assertEq(t0 - handler.t(), handler.tokensOut(), "tokens sold = t0 - t");
        assertGe(handler.t(), tGrad, "never past graduation");
        assertGe(handler.q() * handler.t(), k0, "q*t never falls");
        assertLe(handler.tokensOut(), handler.supply(), "never sells more than the supply");
    }
}
