// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {Elysium} from "../src/Elysium.sol";

/// The recipient wallet: one immutable address per launch, shareBps of the creator side (after the 0.4% protocol
/// part). With the creator wallet it splits any way; with holder rewards the two make exactly 100% and the recipient
/// takes the rounding remainder. Every route and boundary is in FeeDestinations.t.sol.
contract RevenueShareForkTest is ForkBase {
    address constant WHYPE = Elysium.WHYPE;
    address partner = makeAddr("partner");

    function _launchShare(uint16 bps, uint16 rewardBps, uint16 shareBps) internal returns (uint256 id, LaunchToken t) {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.buyFeeBps = bps;
        p.sellFeeBps = bps;
        p.rewardBps = rewardBps;
        p.shareBps = shareBps;
        p.shareRecipient = shareBps == 0 ? address(0) : partner;
        return _launch(p);
    }

    /// Every tier, mode, size and recipient-wallet split, alone with the creator wallet (rewardBps 0) or with holders
    /// (rewardBps = 100% - shareBps): protocol + holders + share + creator wallet == fee exactly.
    /// forge-config: default.fuzz.runs = 192
    function testFuzz_exactConservation(uint8 tier, uint8 mode, uint256 amount, uint16 rewardBps, uint16 shareBps)
        public
    {
        uint16 bps = [uint16(100), 200, 300, 500][tier % 4];
        shareBps = uint16(bound(shareBps, 1, 10_000));
        rewardBps = rewardBps % 2 == 0 ? 0 : 10_000 - shareBps;
        (uint256 id, LaunchToken t) = _launchShare(bps, rewardBps, shareBps);
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 40 ether);
        _fundWhype(bob, 1 ether);
        _swap(bob, id, true, -1 ether); // an eligible holder
        _swap(alice, id, true, -20 ether);
        bool buy = mode % 2 == 0;
        bool exactIn = (mode >> 1) % 2 == 0;
        if (buy) amount = exactIn ? bound(amount, 1e9, 10 ether) : bound(amount, 1e18, 20_000_000 ether);
        else amount = exactIn ? bound(amount, 1e18, t.balanceOf(alice)) : bound(amount, 1e9, 5 ether);

        uint256 p0 = hook.pendingProtocol();
        uint256 f0 = hook.pendingFees(pid);
        uint256 h0 = hook.pendingHolderFees(pid);
        uint256 s0 = hook.pendingShareFees(pid);
        _swap(alice, id, buy, exactIn ? -int256(amount) : int256(amount));
        uint256 protocol = hook.pendingProtocol() - p0;
        uint256 creator = hook.pendingFees(pid) - f0;
        uint256 holders = hook.pendingHolderFees(pid) - h0;
        uint256 share = hook.pendingShareFees(pid) - s0;
        uint256 recipient = creator - holders - share;
        if (rewardBps == 0) {
            assertEq(share, creator * shareBps / 10_000, "share is exactly shareBps of the creator side");
        } else {
            assertEq(share, creator - creator * rewardBps / 10_000, "with holders: the exact remainder");
        }
        if (rewardBps != 0) assertEq(recipient, 0, "holders + recipient: nothing for the creator wallet");
        assertEq(holders, creator * rewardBps / 10_000, "holder share unchanged by the recipient wallet");
        assertEq(protocol + holders + share + recipient, protocol + creator, "every wei accounted for");
        assertEq(protocol, (protocol + creator) * 40 / bps, "protocol independent of the share");
        assertEq(pm.balanceOf(address(hook), uint256(uint160(WHYPE))), _fees(pid));
    }

    /// A stranger's distribute pays every part exactly (less the 1 wei kept per paid bucket). Holders 60%, recipient
    /// 40%; the creator wallet holds only bob's refused holder part (the first buy, before anyone held).
    function test_distributePaysEachPartWithoutTheCreator() public {
        (uint256 id, LaunchToken t) = _launchShare(300, 6_000, 4_000);
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 10 ether);
        _fundWhype(bob, 1 ether);
        _swap(bob, id, true, -1 ether);
        _swap(alice, id, true, -5 ether);
        _swap(alice, id, false, -int256(t.balanceOf(alice) / 2));
        uint256 f = hook.pendingFees(pid);
        uint256 h = hook.pendingHolderFees(pid);
        uint256 s = hook.pendingShareFees(pid);

        vm.prank(eve);
        (uint256 toR, uint256 toH, uint256 toS) = hook.distribute(pid);
        assertEq(toS, s - 1);
        assertEq(toH, h, "holders in full");
        assertEq(toR, f - h - s - 1);
        assertEq(IERC20(WHYPE).balanceOf(partner), s - 1);
        assertEq(IERC20(WHYPE).balanceOf(feeRecipient), f - h - s - 1);
        assertEq(hook.pendingShareFees(pid), 1);
        assertEq(hook.pendingFees(pid), 2, "the two kept wei");
        assertEq(pm.balanceOf(address(hook), uint256(uint160(WHYPE))), _fees(pid), "still fully backed");
    }

    /// The first buy has no eligible holder: its holder part goes to the creator wallet, never to the recipient.
    function test_refusedHolderShareGoesToTheFeeRecipientOnly() public {
        (uint256 id,) = _launchShare(200, 8_000, 2_000);
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 1 ether);
        _swap(alice, id, true, -1 ether); // fee 0.02, creator side 0.016
        assertEq(hook.pendingHolderFees(pid), 0);
        assertEq(hook.pendingShareFees(pid), 0.0032 ether, "20% of 0.016, refusal or not");
        (uint256 toR,, uint256 toS) = hook.distribute(pid);
        assertEq(toS, 0.0032 ether - 1);
        assertEq(toR, 0.0128 ether - 1, "creator wallet: the refused 80%");
    }

    function test_validation() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.shareBps = 1_000; // no recipient
        vm.expectRevert(FairLaunchFactory.BadShares.selector);
        factory.launch(p);
        p = _params(WHYPE);
        p.shareRecipient = partner; // no share
        vm.expectRevert(FairLaunchFactory.BadShares.selector);
        factory.launch(p);
        p = _params(WHYPE);
        p.rewardBps = 6_000;
        p.shareBps = 4_001;
        p.shareRecipient = partner;
        vm.expectRevert(FairLaunchFactory.BadShares.selector);
        factory.launch(p);
        p.shareBps = 3_999; // three destinations: holders 60%, recipient 39.99%, creator 0.01%
        vm.expectRevert(FairLaunchFactory.BadShares.selector);
        factory.launch(p);
        p.shareRecipient = feeRecipient; // the recipient wallet must differ from the creator wallet
        p.shareBps = 4_000;
        vm.expectRevert(FairLaunchFactory.BadRecipient.selector);
        factory.launch(p);
        address[5] memory infra =
            [address(pm), address(hook), address(factory.locker()), address(factory.vault()), factory.DEAD()];
        for (uint256 i; i < infra.length; ++i) {
            p = _params(WHYPE);
            p.shareBps = 1_000;
            p.shareRecipient = infra[i];
            vm.expectRevert(FairLaunchFactory.BadRecipient.selector);
            factory.launch(p);
        }
        // 100% split exactly is fine: holders 60%, share 40%, the fee recipient keeps only refused holder parts.
        p = _params(WHYPE);
        p.rewardBps = 6_000;
        p.shareBps = 4_000;
        p.shareRecipient = partner;
        (uint256 id,) = _launch(p);
        FairLaunchHook.PoolConfig memory c = hook.getConfig(factory.getLaunch(id).poolId);
        assertEq(c.shareRecipient, partner);
        assertEq(c.shareBps, 4_000);
        assertEq(factory.getLaunch(id).shareRecipient, partner);
    }
}
