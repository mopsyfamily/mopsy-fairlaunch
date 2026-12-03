// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {Elysium} from "../src/Elysium.sol";

/// Final review (PR #7 through #16): how the creator's launch buy interacts with fee routing, revenue share, holder
/// rewards, keeper payouts, LP custody and trading at the edges of the price range.
contract FinalReviewForkTest is ForkBase {
    address constant WHYPE = Elysium.WHYPE;
    address partner = makeAddr("partner");

    /// The launch buy's fee is split like any buy's: 0.4% protocol, then holders 70% (refused: nobody holds yet, so it
    /// goes to the creator wallet) and the recipient wallet 30%. Every wei accounted for.
    function test_launchBuyFee_routedLikeAnyBuy_withShareAndRewards() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        (p.buyFeeBps, p.rewardBps, p.shareBps, p.shareRecipient) = (200, 7_000, 3_000, partner);
        (uint256 id,,) = _launchBuy(p, 1 ether);
        PoolId pid = factory.getLaunch(id).poolId;
        assertEq(hook.pendingProtocol(), 0.004 ether, "0.4% of 1 HYPE");
        assertEq(hook.pendingFees(pid), 0.016 ether, "creator side 1.6%");
        assertEq(hook.pendingHolderFees(pid), 0, "nobody eligible during the launch: refused");
        assertEq(hook.pendingShareFees(pid), 0.0048 ether, "30% of the creator side");
        (uint256 toR, uint256 toH, uint256 toS) = hook.distribute(pid);
        assertEq(toS, 0.0048 ether - 1);
        assertEq(toH, 0);
        assertEq(toR, 0.0112 ether - 1, "creator wallet: the refused 70%");
        assertEq(IERC20(WHYPE).balanceOf(partner), 0.0048 ether - 1);
        assertEq(pm.balanceOf(address(hook), uint256(uint160(WHYPE))), _fees(pid), "fully backed");
    }

    /// The LP position is untouched by the launch buy: same liquidity, still in the locker; its 1% LP fee on the buy
    /// is collectable to the protocol's LP Recipient Wallet without touching principal.
    function test_launchBuy_leavesLpPrincipalLocked() public {
        (uint256 id,,) = _launchBuy(_params(WHYPE), 1 ether);
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        assertEq(IERC721(address(posm)).ownerOf(l.positionId), address(locker));
        assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity);
        uint256 r0 = IERC20(WHYPE).balanceOf(lpRecipient);
        uint256 c0 = IERC20(WHYPE).balanceOf(feeRecipient);
        _collect(l.positionId);
        // 1% of what reached the pool after the 2% hook fee: 0.0098 HYPE (v4 rounds fees down by at most a wei).
        assertApproxEqAbs(IERC20(WHYPE).balanceOf(lpRecipient) - r0, 0.0098 ether, 2);
        assertEq(IERC20(WHYPE).balanceOf(feeRecipient), c0, "the creator gets no LP fee");
        assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity, "principal unchanged");
    }

    /// Trading keeps working around the launch buy and at extreme prices: a whale pushes the price far up and sells
    /// everything back; the creator sells its unlocked tokens at once; nothing gets stuck.
    function test_tradingContinuity_afterLaunchBuy_andAtExtremes() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.lockBps = 5_000;
        p.lockDuration = 30 days;
        (uint256 id, LaunchToken t, uint256 bought) = _launchBuy(p, 1 ether);
        // The creator can sell the unlocked half immediately.
        _fundWhype(creator, 0);
        _swap(creator, id, false, -int256(bought / 2));
        assertEq(t.balanceOf(creator), 0);
        // A whale buys ~85% of the remaining pool (~100x the price), then sells it all back.
        _fundWhype(alice, 500 ether);
        _swap(alice, id, true, -300 ether);
        uint256 whale = t.balanceOf(alice);
        assertGt(whale, SUPPLY * 8 / 10);
        _swap(alice, id, false, -int256(whale));
        assertEq(t.balanceOf(alice), 0);
        // And anyone can still buy and sell.
        _fundWhype(bob, 1 ether);
        _swap(bob, id, true, -1 ether);
        assertGt(t.balanceOf(bob), 0);
        _swap(bob, id, false, -int256(t.balanceOf(bob)));
        // The lock is untouched by all of it.
        assertEq(t.balanceOf(address(factory.vault())), factory.getLaunch(id).lockedTokens);
    }

    /// Both token orderings (token below or above WHYPE) price the launch buy the same way.
    function test_launchBuy_bothTokenOrderings() public {
        uint256[2] memory out;
        bool[2] memory seen;
        for (uint256 i; i < 24 && !(seen[0] && seen[1]); ++i) {
            uint256 snap = vm.snapshotState();
            (, LaunchToken t, uint256 bought) = _launchBuy(_params(WHYPE), 0.5 ether);
            uint256 k = address(t) < WHYPE ? 0 : 1;
            vm.revertToState(snap);
            if (!seen[k]) (seen[k], out[k]) = (true, bought);
            _launch(_params(WHYPE)); // advance the factory's nonce, so the next token lands elsewhere
        }
        assertTrue(seen[0] && seen[1], "both orderings exercised");
        assertApproxEqRel(out[0], out[1], 1e12, "same tokens either way (liquidity rounding only)");
    }

    /// The keeper path after a launch buy: the creator's unlocked tokens earn from later trades and are pushed to it;
    /// the locked tokens in the vault earn nothing and are never paid.
    function test_payoutsAfterLaunchBuy_creatorPaid_vaultNever() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        (p.rewardBps, p.lockBps, p.lockDuration) = (10_000, 5_000, 30 days);
        (uint256 id, LaunchToken t,) = _launchBuy(p, 0.5 ether);
        _fundWhype(alice, 2 ether);
        _swap(alice, id, true, -2 ether);
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        address[] memory list = new address[](2);
        (list[0], list[1]) = (creator, address(factory.vault()));
        uint256 owed = t.claimable(creator);
        assertGt(owed, 0);
        assertEq(t.payout(list, 0), owed);
        assertEq(IERC20(WHYPE).balanceOf(creator), owed);
        assertEq(IERC20(WHYPE).balanceOf(address(factory.vault())), 0);
    }

    /// Nothing can be stranded in the factory: it refuses plain HYPE, and after launches with and without a buy it
    /// holds no HYPE, WHYPE or launch tokens.
    function test_factoryHoldsNothing() public {
        vm.deal(eve, 1 ether);
        vm.prank(eve);
        (bool ok,) = address(factory).call{value: 1 ether}("");
        assertFalse(ok, "no receive: plain HYPE is refused");
        (, LaunchToken a,) = _launchBuy(_params(WHYPE), 0.7 ether);
        (, LaunchToken b) = _launch(_params(WHYPE));
        assertEq(address(factory).balance, 0);
        assertEq(IERC20(WHYPE).balanceOf(address(factory)), 0);
        assertEq(a.balanceOf(address(factory)), 0);
        assertEq(b.balanceOf(address(factory)), 0);
    }

    /// Price-range edges: at the cheapest opening price even a tiny buy exceeds the 10% cap and reverts cleanly; near
    /// the top of the range a buy either fills or reverts by its own rules, and the launch without a buy works.
    function test_priceRangeEdges() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.startTick = -887_000; // cheapest usable opening price
        vm.deal(creator, 1 ether);
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.BuyTooLarge.selector);
        factory.launch{value: 1e15}(p);
        _launch(p); // no buy: fine
        // Near the top: ~1e26 HYPE per token (an FDV of ~1e35 HYPE) is past what a uint128 position can hold, so the
        // launch itself reverts atomically, buy or no buy (pre-existing bound, far beyond any real valuation).
        p.startTick = 600_000;
        vm.prank(creator);
        vm.expectRevert();
        factory.launch(p);
        // Still extreme but representable (~1e13 HYPE per token): the buy fills and stays under the cap.
        p.startTick = 300_000;
        (,, uint256 bought) = _launchBuy(p, 1 ether);
        assertGt(bought, 0);
        assertLt(bought, SUPPLY / 10);
    }

    /// Review F-2 (fixed): tokens sent to the token contract by mistake are excluded, so they earn nothing and never
    /// dilute real holders (before the fix they earned a share of every stream that nobody could ever use).
    function test_tokensSentToTokenContract_earnNothing() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.rewardBps = 10_000;
        (uint256 id, LaunchToken t) = _launch(p);
        assertTrue(t.isExcluded(address(t)));
        _fundWhype(alice, 2 ether);
        _swap(alice, id, true, -1 ether);
        uint256 half = t.balanceOf(alice) / 2;
        vm.prank(alice);
        t.transfer(address(t), half);
        assertEq(t.eligibleSupply(), t.balanceOf(alice), "only alice is eligible");
        _fundWhype(bob, 1 ether);
        _swap(bob, id, true, -1 ether);
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        assertEq(t.claimable(address(t)), 0, "the token address earns nothing");
        assertGt(t.claimable(alice), 0);
    }
}
