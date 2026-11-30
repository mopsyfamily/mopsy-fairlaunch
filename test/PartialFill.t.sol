// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {Elysium} from "../src/Elysium.sol";

/// Fees are charged only on executed amounts. Quote specified (exact-in buy, exact-out sell): full fill or revert.
/// Quote unspecified (exact-in sell, exact-out buy): partial fills allowed, fee from the executed delta.
contract PartialFillForkTest is ForkBase {
    using StateLibrary for IPoolManager;

    uint256 id;
    LaunchToken t;
    PoolId pid;
    bool quoteIs0;

    function setUp() public override {
        super.setUp();
        (id, t) = _launch(_params(Elysium.WHYPE));
        pid = factory.getLaunch(id).poolId;
        quoteIs0 = Elysium.WHYPE < address(t);
        _fundWhype(alice, 50 ether);
        _swap(alice, id, true, -5 ether); // gives the pool quote reserves and alice tokens to sell
    }

    function _q(BalanceDelta d) internal view returns (int256) {
        return quoteIs0 ? d.amount0() : d.amount1();
    }

    function _t(BalanceDelta d) internal view returns (int256) {
        return quoteIs0 ? d.amount1() : d.amount0();
    }

    /// Price limit `bps` basis points of sqrtPrice away from the current price, in the swap direction.
    function _limit(bool buy, uint256 bps) internal view returns (uint160) {
        (uint160 sqrtP,,,) = pm.getSlot0(pid);
        bool zeroForOne = buy == quoteIs0;
        uint256 l = zeroForOne ? uint256(sqrtP) * (10_000 - bps) / 10_000 : uint256(sqrtP) * (10_000 + bps) / 10_000;
        if (l <= TickMath.MIN_SQRT_PRICE) return TickMath.MIN_SQRT_PRICE + 1;
        if (l >= TickMath.MAX_SQRT_PRICE) return TickMath.MAX_SQRT_PRICE - 1;
        return uint160(l);
    }

    function test_exactInBuy_partialReverts() public {
        uint160 lim = _limit(true, 10);
        vm.expectRevert(_partialFillErr());
        this.swapExt(alice, id, true, -10 ether, lim); // 0.1% price move cannot absorb 10 WHYPE
    }

    function test_exactOutSell_beyondReservesReverts() public {
        uint160 lim = _limit(false, 9_999);
        vm.expectRevert(_partialFillErr());
        this.swapExt(alice, id, false, 20 ether, lim); // pool holds < 5 WHYPE
    }

    function test_exactOutSell_partialByLimitReverts() public {
        uint160 lim = _limit(false, 10);
        vm.expectRevert(_partialFillErr());
        this.swapExt(alice, id, false, 1 ether, lim);
    }

    function test_exactInSell_partialChargesExecutedOnly() public {
        uint256 bal = t.balanceOf(alice);
        uint256 f0 = hook.pendingFees(pid);
        BalanceDelta d = _swapAt(alice, id, false, -int256(bal), _limit(false, 10));
        uint256 fee = hook.pendingFees(pid) - f0;
        uint256 sold = uint256(-_t(d));
        uint256 out = uint256(_q(d));
        assertLt(sold, bal, "partial fill");
        assertGt(sold, 0);
        assertEq(fee, (out + fee) * 300 / 10_000, "3% of executed gross quote, not of the requested size");
    }

    function test_exactOutBuy_partialChargesExecutedOnly() public {
        uint256 f0 = hook.pendingFees(pid);
        BalanceDelta d = _swapAt(alice, id, true, 500_000_000 ether, _limit(true, 10));
        uint256 fee = hook.pendingFees(pid) - f0;
        uint256 got = uint256(_t(d));
        uint256 paid = uint256(-_q(d));
        assertLt(got, 500_000_000 ether, "partial fill");
        assertGt(got, 0);
        assertEq(fee, (paid - fee) * 200 / 9_800, "2% of the gross executed quote");
    }

    /// Any mode, size and price limit: either the swap reverts with PartialFill (quote-specified modes only),
    /// or the fee equals exactly bps of the executed quote amount.
    /// forge-config: default.fuzz.runs = 256
    function testFuzz_feeOnExecutedOnly(uint8 mode, uint256 amount, uint256 limitBps) public {
        bool buy = mode % 2 == 0;
        bool exactIn = (mode >> 1) % 2 == 0;
        bool quoteSpecified = buy == exactIn;
        limitBps = bound(limitBps, 1, 9_999);
        if (buy) amount = exactIn ? bound(amount, 1e9, 40 ether) : bound(amount, 1e18, 900_000_000 ether);
        else amount = exactIn ? bound(amount, 1e18, t.balanceOf(alice)) : bound(amount, 1e9, 10 ether);
        int256 spec = exactIn ? -int256(amount) : int256(amount);
        uint256 bps = buy ? 200 : 300;
        uint256 f0 = hook.pendingFees(pid);

        uint160 lim = _limit(buy, limitBps);
        try this.swapExt(alice, id, buy, spec, lim) returns (BalanceDelta d) {
            uint256 fee = hook.pendingFees(pid) - f0;
            uint256 q = _q(d) < 0 ? uint256(-_q(d)) : uint256(_q(d));
            if (quoteSpecified) {
                assertEq(q, amount, "full fill of the specified quote");
                assertEq(fee, exactIn ? amount * bps / 10_000 : amount * bps / (10_000 - bps));
            } else if (buy) {
                assertEq(fee, (q - fee) * bps / (10_000 - bps)); // caller paid executed + fee; fee is bps of that gross
            } else {
                assertEq(fee, (q + fee) * bps / 10_000); // caller got executed - fee
            }
            assertLe(fee, (q + fee) * 500 / 10_000, "never above the 5% cap");
        } catch (bytes memory err) {
            assertEq(hook.pendingFees(pid), f0, "a rejected swap charges nothing");
            // The trader could not pay (exact-output swaps can cost more than the wallet holds): not a fee question.
            if (bytes4(err) == IERC20Errors.ERC20InsufficientBalance.selector) return;
            assertTrue(quoteSpecified, "only quote-specified swaps may be rejected by the hook");
            assertEq(err, _partialFillErr());
        }
    }
}
