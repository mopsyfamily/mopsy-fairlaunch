// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {Elysium} from "../src/Elysium.sol";

/// The approved fee configuration. Every fee-bearing trade, the creator's launch buy included, pays MOPSY a fixed 0.4%
/// of the gross quote inside the 1/2/3/5% tier. The rest (the creator side) goes to one destination at 100%, or two
/// with any split, among the creator wallet (feeRecipient), holder rewards (rewardBps) and one recipient wallet
/// (shareRecipient, shareBps). Fixed per launch, exact to the wei, rounding deterministic.
contract FeeDestinationsForkTest is ForkBase {
    address constant WHYPE = Elysium.WHYPE;
    address partner = makeAddr("partner");
    uint16 constant BPS = 10_000;

    /// (rewardBps, shareBps): every allowed shape and its split boundaries.
    function _routes() internal pure returns (uint16[2][14] memory r) {
        r = [
            [uint16(0), 0], // creator wallet 100%
            [uint16(10_000), 0], // holders 100%
            [uint16(0), 10_000], // recipient 100%
            [uint16(1), 0], // creator 99.99% + holders 0.01%
            [uint16(5_000), 0], // creator + holders 50/50
            [uint16(9_999), 0], // creator 0.01% + holders 99.99%
            [uint16(0), 1], // creator + recipient
            [uint16(0), 5_000],
            [uint16(0), 9_999],
            [uint16(1), 9_999], // holders + recipient
            [uint16(5_000), 5_000],
            [uint16(9_999), 1],
            [uint16(3_333), 6_667],
            [uint16(6_667), 3_333]
        ];
    }

    function _launchRoute(uint16 tier, uint16 rewardBps, uint16 shareBps) internal returns (uint256 id, LaunchToken t) {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        (p.buyFeeBps, p.sellFeeBps, p.rewardBps, p.shareBps) = (tier, tier, rewardBps, shareBps);
        p.shareRecipient = shareBps == 0 ? address(0) : partner;
        return _launch(p);
    }

    struct Snap {
        uint256 protocol;
        uint256 fees;
        uint256 holders;
        uint256 share;
    }

    function _snap(PoolId pid) internal view returns (Snap memory s) {
        s = Snap(hook.pendingProtocol(), hook.pendingFees(pid), hook.pendingHolderFees(pid), hook.pendingShareFees(pid));
    }

    /// One trade's split, from the hook's pending buckets: what each destination got, checked against the rule.
    function _checkTrade(PoolId pid, Snap memory a, uint16 tier, uint16 rewardBps, uint16 shareBps) internal view {
        Snap memory b = _snap(pid);
        uint256 protocol = b.protocol - a.protocol;
        uint256 creatorSide = b.fees - a.fees;
        uint256 holders = b.holders - a.holders;
        uint256 share = b.share - a.share;
        uint256 creatorWallet = creatorSide - holders - share;
        uint256 fee = protocol + creatorSide;
        assertGt(fee, 0, "a fee-bearing trade");
        assertEq(protocol, fee * 40 / tier, "0.4% of gross, inside the tier");
        assertEq(holders, creatorSide * rewardBps / BPS, "holders: floor");
        if (rewardBps != 0 && shareBps != 0) {
            assertEq(share, creatorSide - holders, "holders + recipient: the recipient takes the remainder");
            assertEq(creatorWallet, 0, "no third destination");
        } else {
            assertEq(share, creatorSide * shareBps / BPS, "recipient: floor");
        }
        if (rewardBps == BPS) assertEq(holders, creatorSide, "holders 100%");
        if (shareBps == BPS) assertEq(share, creatorSide, "recipient 100%");
        if (rewardBps == 0 && shareBps == 0) assertEq(creatorWallet, creatorSide, "creator wallet 100%");
        assertEq(protocol + holders + share + creatorWallet, fee, "conservation");
    }

    /// Every tier x every route and boundary: each buy and sell splits exactly by the rule; distribute pays each
    /// destination exactly its bucket; the hook stays fully backed.
    function test_everyTierEveryRoute_exactSplitAndPayout() public {
        uint16[4] memory tiers = [uint16(100), 200, 300, 500];
        uint16[2][14] memory routes = _routes();
        _fundWhype(alice, 200 ether);
        _fundWhype(bob, 60 ether);
        uint256 kept; // pending fees of the pools already checked (the wei each keeps after distribute)
        for (uint256 i; i < tiers.length; ++i) {
            for (uint256 j; j < routes.length; ++j) {
                (uint16 r, uint16 s) = (routes[j][0], routes[j][1]);
                (uint256 id, LaunchToken t) = _launchRoute(tiers[i], r, s);
                PoolId pid = factory.getLaunch(id).poolId;
                _swap(bob, id, true, -1 ether); // first buy: nobody eligible, the holder part is refused
                uint256 refused = hook.pendingFees(pid) - hook.pendingHolderFees(pid) - hook.pendingShareFees(pid);
                Snap memory a = _snap(pid);
                _swap(alice, id, true, -3 ether);
                _checkTrade(pid, a, tiers[i], r, s);
                a = _snap(pid);
                _swap(alice, id, false, -int256(t.balanceOf(alice) / 2));
                _checkTrade(pid, a, tiers[i], r, s);
                if (r != 0 && s != 0) {
                    assertEq(
                        hook.pendingFees(pid) - hook.pendingHolderFees(pid) - hook.pendingShareFees(pid),
                        refused,
                        "the creator wallet holds only the refused first-buy part"
                    );
                }

                Snap memory pend = _snap(pid);
                uint256 r0 = IERC20(WHYPE).balanceOf(feeRecipient);
                uint256 p0 = IERC20(WHYPE).balanceOf(partner);
                uint256 t0 = IERC20(WHYPE).balanceOf(address(t));
                (uint256 toR, uint256 toH, uint256 toS) = hook.distribute(pid);
                uint256 creatorPart = pend.fees - pend.holders - pend.share;
                assertEq(toR, creatorPart == 0 ? 0 : creatorPart - 1, "creator wallet: its bucket less the kept wei");
                assertEq(toS, pend.share == 0 ? 0 : pend.share - 1, "recipient: its bucket less the kept wei");
                assertEq(toH, pend.holders, "holders in full");
                assertEq(IERC20(WHYPE).balanceOf(feeRecipient) - r0, toR);
                assertEq(IERC20(WHYPE).balanceOf(partner) - p0, toS);
                assertEq(IERC20(WHYPE).balanceOf(address(t)) - t0, toH);
                if (s == 0) assertEq(toS, 0, "no recipient wallet configured");
                assertEq(
                    pm.balanceOf(address(hook), uint256(uint160(WHYPE))), kept + _fees(pid), "every pool fully backed"
                );
                kept += hook.pendingFees(pid);
            }
        }
    }

    /// Any tier, route, split, mode and size: the rule holds to the wei, including tiny trades where rounding decides
    /// everything.
    /// forge-config: default.fuzz.runs = 256
    function testFuzz_routesConserveExactly(uint8 tierI, uint8 shape, uint16 split, uint8 mode, uint256 amount) public {
        uint16 tier = [uint16(100), 200, 300, 500][tierI % 4];
        split = uint16(bound(split, 0, BPS));
        uint16 r;
        uint16 s;
        shape %= 3;
        if (shape == 0) r = split; // creator + holders (0 = creator only, 100% = holders only)
        if (shape == 1) s = split; // creator + recipient
        if (shape == 2) (r, s) = (split, BPS - split); // holders + recipient (0/100% = one of them)
        (uint256 id, LaunchToken t) = _launchRoute(tier, r, s);
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(bob, 1 ether);
        _swap(bob, id, true, -1 ether);
        _fundWhype(alice, 40 ether);
        _swap(alice, id, true, -20 ether);
        bool buy = mode % 2 == 0;
        bool exactIn = (mode >> 1) % 2 == 0;
        if (buy) amount = exactIn ? bound(amount, 1e4, 10 ether) : bound(amount, 1e18, 20_000_000 ether);
        else amount = exactIn ? bound(amount, 1e18, t.balanceOf(alice)) : bound(amount, 1e4, 5 ether);
        Snap memory a = _snap(pid);
        _swap(alice, id, buy, exactIn ? -int256(amount) : int256(amount));
        _checkTrade(pid, a, tier, r, s);
        assertEq(pm.balanceOf(address(hook), uint256(uint160(WHYPE))), _fees(pid));
    }

    /// The creator's launch buy is fee-bearing like any buy: 0.4% to MOPSY (vault, then the treasury Safe), and the
    /// rest by the launch's route, with the refused holder part recycled to the creator wallet. Nothing burned,
    /// nothing redirected to MOPSY.
    function test_launchBuy_everyRoute_protocolPaidAndRecycled() public {
        uint16[2][14] memory routes = _routes();
        for (uint256 j; j < routes.length; ++j) {
            (uint16 r, uint16 s) = (routes[j][0], routes[j][1]);
            uint256 snap = vm.snapshotState();
            FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
            (p.buyFeeBps, p.rewardBps, p.shareBps) = (200, r, s);
            p.shareRecipient = s == 0 ? address(0) : partner;
            (uint256 id,,) = _launchBuy(p, 1 ether); // fee 0.02 HYPE: 0.004 protocol, 0.016 creator side
            PoolId pid = factory.getLaunch(id).poolId;
            assertEq(hook.pendingProtocol(), 0.004 ether, "0.4% of the launch buy to MOPSY");
            assertEq(hook.pendingFees(pid), 0.016 ether);
            assertEq(hook.pendingHolderFees(pid), 0, "nobody holds yet: refused");
            uint256 holdersCut = uint256(0.016 ether) * r / BPS;
            uint256 share = (r != 0 && s != 0) ? 0.016 ether - holdersCut : uint256(0.016 ether) * s / BPS;
            assertEq(hook.pendingShareFees(pid), share, "the recipient wallet's part as on any buy");
            (uint256 toR,, uint256 toS) = hook.distribute(pid);
            uint256 creatorPart = 0.016 ether - share; // its own part + the refused holder part
            assertEq(toR, creatorPart == 0 ? 0 : creatorPart - 1, "recycled to the creator wallet");
            assertEq(toS, share == 0 ? 0 : share - 1);
            assertEq(hook.sweepProtocol(), 0.004 ether - 1);
            feeVault.forward();
            assertEq(IERC20(WHYPE).balanceOf(treasury), 0.004 ether - 1, "treasury Safe gets the protocol part");
            vm.revertToState(snap);
        }
    }

    /// Validation: never three destinations, never more than 100%, never unallocated, recipient wallet distinct and
    /// real; the configuration is written once (no setter exists) and read back as launched.
    function test_validationAndImmutability() public {
        uint16[2][4] memory bad = [[uint16(5_000), 3_000], [uint16(1), 1], [uint16(9_999), 2], [uint16(5_000), 5_001]];
        for (uint256 i; i < bad.length; ++i) {
            FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
            (p.rewardBps, p.shareBps, p.shareRecipient) = (bad[i][0], bad[i][1], partner);
            vm.prank(creator);
            vm.expectRevert(FairLaunchFactory.BadShares.selector);
            factory.launch(p);
        }
        FairLaunchFactory.LaunchParams memory q = _params(WHYPE);
        (q.rewardBps, q.shareBps, q.shareRecipient) = (0, 10_000, feeRecipient);
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.BadRecipient.selector);
        factory.launch(q); // recipient wallet == creator wallet
        q.shareRecipient = address(0);
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.BadShares.selector);
        factory.launch(q); // a recipient share with no recipient
        q.feeRecipient = address(0);
        (q.shareBps, q.rewardBps) = (0, 10_000);
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.ZeroAddress.selector);
        factory.launch(q); // the creator wallet is always required (LP fees, refused holder parts)

        (uint256 id,) = _launchRoute(300, 4_000, 6_000);
        FairLaunchHook.PoolConfig memory c = hook.getConfig(factory.getLaunch(id).poolId);
        assertEq(c.rewardBps, 4_000);
        assertEq(c.shareBps, 6_000);
        assertEq(c.shareRecipient, partner);
        assertEq(c.feeRecipient, feeRecipient);
    }

    /// A launch with no holder allocation never touches the token's reward path: no reward token, nothing to claim,
    /// payouts are refused, and its trades leave no holder bucket.
    function test_zeroHolderAllocation_noRewardPath() public {
        (uint256 id, LaunchToken t) = _launchRoute(200, 0, 5_000);
        assertEq(address(t.rewardToken()), address(0));
        _fundWhype(alice, 2 ether);
        _swap(alice, id, true, -1 ether);
        _swap(alice, id, true, -1 ether);
        assertEq(hook.pendingHolderFees(factory.getLaunch(id).poolId), 0);
        assertEq(t.claimable(alice), 0);
    }
}
