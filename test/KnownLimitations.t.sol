// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import "./Base.t.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";

/// KNOWN LIMITATIONS of the holder-reward design, found in the Phase 8 independent review and kept as tests so an
/// external auditor can reproduce them. These assert the CURRENT behaviour; they are not desired behaviour.
/// Decision pending (docs/REWARDS.md, docs/DEPLOYMENT.md GO/NO-GO): fix with per-block balance checkpoints, or accept,
/// document and cap rewardBps. When the design changes, these tests must flip.
contract KnownLimitationsForkTest is ForkBase {
    address constant WHYPE = Elysium.WHYPE;

    /// External flash liquidity (any holder that lends: a v2/v3 pair, a lending market) is not a PoolManager delta,
    /// so canCredit stays true and the borrower captures most of the holder share of its own fee.
    function test_known_externalFlashLoanRecapturesHolderShare() public {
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
        uint256 eveGain = t.claimable(eve) - eveC0;
        emit log_named_uint("holder share of eve's sell fee", holderShare);
        emit log_named_uint("eve rebate", eveGain);
        emit log_named_uint("alice gain", t.claimable(alice) - aliceC0);
        emit log_named_uint("lender gain", t.claimable(lender) - lenderC0);
        assertGt(eveGain * 100, holderShare * 85, "borrower recaptures >85% of the holder share");
    }

    /// A multi-hop or pay-first route has an open delta when the hook runs: the holder share silently goes to the
    /// fee recipient instead of holders.
    function test_known_openDeltaRoutesHolderShareToRecipient() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.rewardBps = 10_000;
        (uint256 id,) = _launch(p);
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
        emit log_named_uint("fee", hook.pendingFees(pid) - f0);
        emit log_named_uint("holder credit", hook.pendingHolderFees(pid) - h0);
        assertEq(hook.pendingHolderFees(pid), h0, "no holder credit on a pay-first swap");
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
