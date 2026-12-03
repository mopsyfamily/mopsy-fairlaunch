// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import "./Base.t.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";

/// Regression tests for the Phase 8 review findings, fixed by streaming each fee's holder share over
/// LaunchToken.REWARD_DURATION. Before the fix, a trader who borrowed tokens outside the PoolManager won back ~90% of
/// the holder share of their own fee, and pay-first or multi-hop routes sent the holder share to the fee recipient.
contract StreamedRewardsForkTest is ForkBase {
    address constant WHYPE = Elysium.WHYPE;

    /// External flash liquidity (a v2/v3 pair, a lending market): borrowing for the length of a trade earns
    /// nothing from the stream; the holder share goes to the holders who actually hold.
    function test_externalFlashLoanCapturesNothing() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.rewardBps = 10_000;
        p.sellFeeBps = 500;
        (uint256 id, LaunchToken t) = _launch(p);
        PoolId pid = factory.getLaunch(id).poolId;
        address lender = makeAddr("lender"); // stands in for a v3 pool / lending market holding the token
        _fundWhype(alice, 10 ether);
        _fundWhype(lender, 100 ether);
        _fundWhype(eve, 10 ether);
        _swap(alice, id, true, -1 ether);
        _swap(lender, id, true, -50 ether);
        _swap(eve, id, true, -5 ether);
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION()); // earlier streams paid out: clean baselines

        uint256 eveC0 = t.claimable(eve);
        uint256 aliceC0 = t.claimable(alice);
        uint256 lenderC0 = t.claimable(lender);
        uint256 h0 = hook.pendingHolderFees(pid);
        uint256 borrowed = t.balanceOf(lender);
        // flash: borrow, sell own tokens, repay (all one tx in reality)
        vm.prank(lender);
        t.transfer(eve, borrowed);
        uint256 own = t.balanceOf(eve) - borrowed;
        emit log_named_uint("eve honest share bps", own * 10_000 / (t.eligibleSupply()));
        _swap(eve, id, false, -int256(own));
        vm.prank(eve);
        t.transfer(lender, borrowed);

        uint256 holderShare = hook.pendingHolderFees(pid) - h0;
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        uint256 eveGain = t.claimable(eve) - eveC0;
        uint256 aliceGain = t.claimable(alice) - aliceC0;
        uint256 lenderGain = t.claimable(lender) - lenderC0;
        emit log_named_uint("holder share of eve's sell fee", holderShare);
        emit log_named_uint("eve rebate", eveGain);
        emit log_named_uint("alice gain", aliceGain);
        emit log_named_uint("lender gain", lenderGain);
        assertGt(holderShare, 0, "the sell paid a holder share");
        assertEq(eveGain, 0, "the borrower recaptures nothing");
        assertApproxEqAbs(aliceGain + lenderGain, holderShare, 10, "the real holders receive all of it");
        assertGt(lenderGain, aliceGain, "pro rata: the lender holds more than alice");
    }

    /// A multi-hop or pay-first route has an open delta when the hook runs. Holders are credited anyway.
    function test_payFirstRouteCreditsHolders() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.rewardBps = 10_000;
        (uint256 id, LaunchToken t) = _launch(p);
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 10 ether);
        _swap(alice, id, true, -1 ether);
        _fundWhype(bob, 10 ether);
        vm.prank(bob);
        IERC20(WHYPE).approve(address(router), type(uint256).max);
        uint256 h0 = hook.pendingHolderFees(pid);
        uint256 f0 = hook.pendingFees(pid);
        // settleUsingBurn=false, takeClaims=false; PoolSwapTest settles after the swap, so emulate pay-first with a
        // swap that runs while another delta is open: an exact-in buy inside the same unlock as a prior tiny swap.
        PayFirst pf = new PayFirst(pm);
        _fundWhype(address(pf), 2 ether);
        pf.run(_key(id), WHYPE, 1 ether, factory.getLaunch(id).quote < factory.getLaunch(id).token);
        uint256 fee = hook.pendingFees(pid) - f0;
        uint256 credit = hook.pendingHolderFees(pid) - h0;
        emit log_named_uint("fee", fee);
        emit log_named_uint("holder credit", credit);
        assertGt(fee, 0);
        assertEq(credit, fee, "the whole holder share is credited on a pay-first swap");
        uint256 a0 = t.claimable(alice);
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        assertGt(t.claimable(alice), a0, "and reaches the holder");
    }

    /// F-01 through the real hook and PoolManager: every holder sells, the stream sits paused for longer than it had
    /// left, then a newcomer buys. The buy must not hand the newcomer the paused remainder at once; it streams to
    /// them only for time actually held.
    function test_F01_buyAfterLongPauseCapturesNothingInstantly() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.rewardBps = 10_000;
        p.buyFeeBps = 500;
        p.sellFeeBps = 500;
        (uint256 id, LaunchToken t) = _launch(p);
        _fundWhype(alice, 10 ether);
        _fundWhype(bob, 10 ether);
        _fundWhype(eve, 10 ether);
        _swap(alice, id, true, -2 ether);
        _swap(bob, id, true, -2 ether); // bob's fee streams to alice
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION() / 3);
        _swap(alice, id, false, -int256(t.balanceOf(alice)));
        _swap(bob, id, false, -int256(t.balanceOf(bob))); // its fee streams to nobody: eligible supply is now 0
        assertEq(t.eligibleSupply(), 0, "everyone out");
        uint256 aliceC = t.claimable(alice);
        uint256 bobC = t.claimable(bob);
        vm.warp(vm.getBlockTimestamp() + 2 * t.REWARD_DURATION()); // paused past the stream's end

        _swap(eve, id, true, -1 ether);
        uint256 remaining = t.periodFinish() - t.lastAccrual();
        uint256 remainder = remaining * t.rewardRateMag() / 2 ** 128;
        emit log_named_uint("paused remainder (wei)", remainder);
        assertGt(remainder, 0, "a remainder was paused");
        assertEq(t.lastAccrual(), vm.getBlockTimestamp(), "restarted now, not back-dated");
        assertEq(t.claimable(eve), 0, "nothing for zero time held");
        vm.prank(eve);
        assertEq(t.claimRewards(), 0);
        assertEq(t.claimable(alice), aliceC, "earlier holders unchanged");
        assertEq(t.claimable(bob), bobC);

        vm.warp(vm.getBlockTimestamp() + remaining);
        assertApproxEqAbs(t.claimable(eve), remainder, 10, "held through it: the whole remainder");
    }
}

contract PayFirst {
    IPoolManager pm;
    PoolKey key;
    address quote;
    uint256 amt;
    bool quoteIs0;

    constructor(IPoolManager pm_) {
        pm = pm_;
    }

    function run(PoolKey memory k, address q, uint256 a, bool q0) external {
        key = k;
        quote = q;
        amt = a;
        quoteIs0 = q0;
        pm.unlock("");
    }

    function unlockCallback(bytes calldata) external returns (bytes memory) {
        // pay first (as some routers do), then swap: positive delta is open when the hook runs
        pm.sync(Currency.wrap(quote));
        IERC20(quote).transfer(address(pm), amt);
        pm.settle();
        BalanceDelta d = pm.swap(
            key,
            SwapParams(quoteIs0, -int256(amt), quoteIs0 ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1),
            ""
        );
        int128 out = quoteIs0 ? d.amount1() : d.amount0();
        pm.take(quoteIs0 ? key.currency1 : key.currency0, address(this), uint128(out));
        return "";
    }
}
