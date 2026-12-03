// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {ProtocolFeeVault} from "../src/ProtocolFeeVault.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {Elysium} from "../src/Elysium.sol";

/// The 0.4% protocol fee: inside the creator's tier, independent of creator settings, paid only to the immutable
/// treasury in WHYPE, and conserved alongside the creator side and the streamed holder share (PR #7).
contract ProtocolFeeForkTest is ForkBase {
    address constant WHYPE = Elysium.WHYPE;
    uint16[4] TIERS = [uint16(100), 200, 300, 500];

    function _q(BalanceDelta d, address token) internal pure returns (int128) {
        return WHYPE < token ? d.amount0() : d.amount1();
    }

    function _launchWith(uint16 buyBps, uint16 sellBps, uint16 rewardBps) internal returns (uint256 id, LaunchToken t) {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.buyFeeBps = buyBps;
        p.sellFeeBps = sellBps;
        p.rewardBps = rewardBps;
        return _launch(p);
    }

    // ───────────────────────── split ─────────────────────────

    /// Any tier, any of the four swap modes, any size and holder share: fee = protocol + holders + recipient exactly,
    /// protocol = 0.4% of the gross quote (to the wei), and the creator side carries the holder share.
    /// forge-config: default.fuzz.runs = 128
    function testFuzz_splitIsExactInEveryMode(uint8 tier, uint8 mode, uint256 amount, uint16 rewardBps) public {
        uint16 bps = TIERS[tier % 4];
        rewardBps = uint16(bound(rewardBps, 0, 10_000));
        (uint256 id, LaunchToken t) = _launchWith(bps, bps, rewardBps);
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 60 ether);
        _fundWhype(bob, 1 ether);
        _swap(bob, id, true, -1 ether); // an eligible holder, so the holder share is really streamed
        _swap(alice, id, true, -40 ether); // inventory to sell

        bool buy = mode % 2 == 0;
        bool exactIn = (mode >> 1) % 2 == 0;
        if (buy) amount = exactIn ? bound(amount, 1e9, 10 ether) : bound(amount, 1e18, 50_000_000 ether);
        else amount = exactIn ? bound(amount, 1e18, t.balanceOf(alice)) : bound(amount, 1e9, 5 ether);

        uint256 p0 = hook.pendingProtocol();
        uint256 c0 = hook.pendingFees(pid);
        uint256 h0 = hook.pendingHolderFees(pid);
        BalanceDelta d = _swap(alice, id, buy, exactIn ? -int256(amount) : int256(amount));
        uint256 protocol = hook.pendingProtocol() - p0;
        uint256 creator = hook.pendingFees(pid) - c0;
        uint256 holders = hook.pendingHolderFees(pid) - h0;
        uint256 fee = protocol + creator;

        int128 q = _q(d, address(t));
        uint256 gross = buy ? uint256(uint128(-q)) : uint256(uint128(q)) + fee; // buyer pays gross; seller gets gross - fee
        assertApproxEqAbs(fee, gross * bps / 10_000, 1, "fee is bps of the gross quote");
        assertEq(protocol, fee * 40 / bps, "protocol is 40/bps of the fee");
        assertApproxEqAbs(protocol, gross * 40 / 10_000, 2, "protocol is 0.4% of the gross quote");
        assertLe(protocol, fee);
        assertEq(holders, creator * rewardBps / 10_000, "holder share is a share of the creator side");
        assertEq(protocol + holders + (creator - holders), fee, "nothing lost or created");
        assertEq(pm.balanceOf(address(hook), uint256(uint160(WHYPE))), _fees(pid), "claims back every pending fee");
    }

    /// Two launches that differ only in creator settings pay the protocol exactly the same on identical trades.
    function test_protocolIndependentOfCreatorSettings() public {
        for (uint256 i; i < 4; ++i) {
            FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
            p.buyFeeBps = TIERS[i];
            p.sellFeeBps = TIERS[3 - i];
            p.rewardBps = 0;
            (uint256 a,) = _launch(p);
            p.rewardBps = 10_000;
            p.feeRecipient = makeAddr("other-recipient");
            (uint256 b,) = _launch(p);
            _fundWhype(alice, 2 ether);
            uint256 p0 = hook.pendingProtocol();
            _swap(alice, a, true, -1 ether);
            uint256 pa = hook.pendingProtocol() - p0;
            p0 = hook.pendingProtocol();
            _swap(alice, b, true, -1 ether);
            assertEq(hook.pendingProtocol() - p0, pa, "same trade, same protocol fee");
            assertEq(pa, 0.004 ether, "0.4% of 1 WHYPE at every tier");
        }
    }

    /// The first buy has no eligible holder: its holder share goes to the recipient, never to the treasury.
    function test_refusedHolderShareGoesToTheRecipient() public {
        (uint256 id,) = _launchWith(200, 200, 10_000);
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 1 ether);
        _swap(alice, id, true, -1 ether);
        assertEq(hook.pendingHolderFees(pid), 0, "refused: nobody eligible");
        assertEq(hook.pendingProtocol(), 0.004 ether);
        assertEq(hook.pendingFees(pid), 0.016 ether);
        hook.distribute(pid);
        assertEq(IERC20(WHYPE).balanceOf(feeRecipient), 0.016 ether - 1); // 1 wei stays in the hook
        assertEq(IERC20(WHYPE).balanceOf(address(feeVault)), 0, "distribute never pays the treasury");
    }

    // ───────────────────────── payout ─────────────────────────

    function test_sweep_paysOnlyTheTreasury_anyoneMayCall() public {
        (uint256 id, LaunchToken t) = _launchWith(300, 500, 5_000);
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 10 ether);
        _swap(alice, id, true, -10 ether);
        _swap(alice, id, false, -int256(t.balanceOf(alice) / 2));
        uint256 owed = hook.pendingProtocol();
        uint256 creatorSide = hook.pendingFees(pid);
        assertGt(owed, 0.04 ether);

        vm.expectEmit(address(hook));
        emit FairLaunchHook.ProtocolFeesSwept(owed - 1);
        vm.prank(eve); // a stranger
        assertEq(hook.sweepProtocol(), owed - 1, "all but the 1 wei that keeps the slot warm");
        assertEq(IERC20(WHYPE).balanceOf(address(feeVault)), owed - 1);
        assertEq(IERC20(WHYPE).balanceOf(eve), 0, "the caller gets nothing");
        assertEq(IERC20(WHYPE).balanceOf(address(hook)), 0, "nothing stays in the hook");
        assertEq(hook.pendingProtocol(), 1, "1 wei kept: the next swap writes a warm slot");
        assertEq(hook.pendingFees(pid), creatorSide, "the creator side is untouched");
        assertEq(hook.sweepProtocol(), 0, "nothing owed: a no-op");

        (uint256 toRecipient, uint256 toHolders,) = hook.distribute(pid);
        assertEq(toRecipient + toHolders, creatorSide - 1);
        assertEq(IERC20(WHYPE).balanceOf(address(feeVault)), owed - 1, "distribute pays the treasury nothing");
        assertEq(pm.balanceOf(address(hook), uint256(uint160(WHYPE))), 2, "only the two kept wei, both backed");
    }

    /// Random trading, transfers, distributions, claims and sweeps over two pools: the hook's WHYPE claims always
    /// equal what it owes, and in the end the treasury got exactly the protocol part of every fee.
    /// forge-config: default.fuzz.runs = 48
    function testFuzz_conservedAcrossPoolsAndPayouts(uint256[12] memory ops) public {
        (uint256 idA, LaunchToken a) = _launchWith(200, 300, 5_000);
        (uint256 idB, LaunchToken b) = _launchWith(500, 100, 10_000);
        PoolId[2] memory pid = [factory.getLaunch(idA).poolId, factory.getLaunch(idB).poolId];
        uint256[2] memory id = [idA, idB];
        LaunchToken[2] memory tok = [a, b];
        address[3] memory who = [alice, bob, eve];
        for (uint256 i; i < 3; ++i) _fundWhype(who[i], 30 ether);
        uint256 protocolTotal;
        uint256 swept;
        for (uint256 i; i < ops.length; ++i) {
            uint256 k = ops[i] % 2;
            address u = who[(ops[i] >> 1) % 3];
            uint256 kind = (ops[i] >> 8) % 5;
            vm.warp(vm.getBlockTimestamp() + bound(ops[i] >> 200, 0, 2 hours));
            uint256 p0 = hook.pendingProtocol();
            if (kind == 0) {
                _swap(u, id[k], true, -int256(bound(ops[i] >> 16, 1e15, 3 ether)));
            } else if (kind == 1 && tok[k].balanceOf(u) > 1e18) {
                _swap(u, id[k], false, -int256(bound(ops[i] >> 16, 1e18, tok[k].balanceOf(u))));
            } else if (kind == 2) {
                hook.distribute(pid[k]);
            } else if (kind == 3) {
                vm.prank(u);
                tok[k].claimRewards();
            } else {
                swept += hook.sweepProtocol();
                p0 = hook.pendingProtocol(); // what a sweep leaves (the kept wei) is not a new charge
            }
            if (hook.pendingProtocol() > p0) protocolTotal += hook.pendingProtocol() - p0;
            assertEq(
                pm.balanceOf(address(hook), uint256(uint160(WHYPE))),
                hook.pendingFees(pid[0]) + hook.pendingFees(pid[1]) + hook.pendingProtocol(),
                "claims == owed"
            );
        }
        swept += hook.sweepProtocol();
        assertEq(swept + hook.pendingProtocol(), protocolTotal, "every protocol wei swept or still owed");
        assertLe(hook.pendingProtocol(), 1, "a sweep keeps at most the 1 wei that keeps the slot warm");
        assertEq(IERC20(WHYPE).balanceOf(address(feeVault)), swept);
    }

    // ───────────────────────── protocol fee vault ─────────────────────────

    /// Hook -> vault -> treasury Safe, all permissionless; the vault's totals reconcile with the hook's sweeps.
    function test_vault_forwardsOnlyToTheTreasury_withPublicTotals() public {
        (uint256 id, LaunchToken t) = _launchWith(200, 300, 0);
        _fundWhype(alice, 10 ether);
        _swap(alice, id, true, -10 ether);
        _swap(alice, id, false, -int256(t.balanceOf(alice) / 2));
        uint256 swept = hook.sweepProtocol();
        assertEq(IERC20(WHYPE).balanceOf(address(feeVault)), swept, "the hook pays the vault, never the Safe directly");
        assertEq(feeVault.totalReceived(IERC20(WHYPE)), swept);

        vm.expectEmit(address(feeVault));
        emit ProtocolFeeVault.Forwarded(IERC20(WHYPE), swept, swept);
        vm.prank(eve); // anyone
        assertEq(feeVault.forward(), swept);
        assertEq(IERC20(WHYPE).balanceOf(treasury), swept);
        assertEq(IERC20(WHYPE).balanceOf(eve), 0);
        assertEq(feeVault.totalForwarded(IERC20(WHYPE)), swept);
        assertEq(feeVault.totalReceived(IERC20(WHYPE)), swept);
        assertEq(feeVault.forward(), 0, "nothing held: a no-op");

        // A second round accumulates; a stray token sent by mistake can only reach the treasury too.
        _swap(alice, id, true, -1 ether);
        uint256 swept2 = hook.sweepProtocol();
        feeVault.forward();
        assertEq(feeVault.totalForwarded(IERC20(WHYPE)), swept + swept2);
        assertEq(IERC20(WHYPE).balanceOf(treasury), swept + swept2);
        vm.prank(alice);
        t.transfer(address(feeVault), 1 ether);
        assertEq(feeVault.forwardToken(IERC20(address(t))), 1 ether);
        assertEq(t.balanceOf(treasury), 1 ether);
    }

    function test_vault_constructorAndNoControls() public {
        vm.expectRevert(ProtocolFeeVault.ZeroAddress.selector);
        new ProtocolFeeVault(IERC20(WHYPE), address(0));
        vm.expectRevert(ProtocolFeeVault.ZeroAddress.selector);
        new ProtocolFeeVault(IERC20(makeAddr("no-code")), treasury);
        assertEq(address(feeVault.whype()), WHYPE);
        assertEq(feeVault.treasury(), treasury);
        // Native HYPE is refused (no receive): nothing can arrive that the vault could not forward.
        vm.deal(eve, 1 ether);
        vm.prank(eve);
        (bool ok,) = address(feeVault).call{value: 1 ether}("");
        assertFalse(ok);
    }

    // ───────────────────────── configuration ─────────────────────────

    function test_constructorRejectsBadTreasuryOrQuote() public {
        address f = makeAddr("factory");
        vm.expectRevert(FairLaunchHook.InvalidConfig.selector);
        new FairLaunchHook(pm, f, WHYPE, address(0));
        vm.expectRevert(FairLaunchHook.InvalidConfig.selector);
        new FairLaunchHook(pm, f, WHYPE, address(pm));
        vm.expectRevert(FairLaunchHook.InvalidConfig.selector);
        new FairLaunchHook(pm, f, WHYPE, f);
        vm.expectRevert(FairLaunchHook.InvalidConfig.selector);
        new FairLaunchHook(pm, f, makeAddr("no-code"), treasury);
    }

    /// No owner, no setter: the treasury, the protocol rate and the tiers are fixed at deployment.
    function test_noFeeControls() public view {
        assertEq(hook.protocolVault(), address(feeVault));
        assertEq(feeVault.treasury(), treasury);
        assertEq(hook.whype(), WHYPE);
        assertEq(hook.PROTOCOL_FEE_BPS(), 40);
        assertEq(uint160(address(hook)) & Hooks.ALL_HOOK_MASK, Elysium.HOOK_FLAGS);
    }

    // ───────────────────────── worked example ─────────────────────────

    /// The design's example at the 2% tier, holder share 0%: a 100 WHYPE buy, then a sell. Hook fee and LP fee are
    /// separate; the treasury gets 0.4% of each trade's gross quote; the LP fee reaches the recipient via the locker.
    function test_workedExample_2pctTier() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.buyFeeBps = 200;
        p.sellFeeBps = 200;
        p.rewardBps = 0;
        p.totalSupply = 10_000_000_000 ether;
        p.startTick = -138_200; // ~1e-6 WHYPE per token: ~10,000 WHYPE FDV, so 100 WHYPE moves the price ~2%
        (uint256 id, LaunchToken t) = _launch(p);
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 100 ether);

        // Buy 100 WHYPE: 2 hook fee (0.4 protocol, 1.6 creator), then 1% LP fee on the 98 that reach the pool.
        _swap(alice, id, true, -100 ether);
        assertEq(hook.pendingProtocol(), 0.4 ether);
        assertEq(hook.pendingFees(pid), 1.6 ether);
        uint256 posId = factory.getLaunch(id).positionId;
        factory.locker().collectFees(posId);
        assertApproxEqAbs(IERC20(WHYPE).balanceOf(feeRecipient), 0.98 ether, 1e6, "LP fee: 1% of 98");

        // Sell everything: LP fee in tokens (1% of the tokens sold), hook fee 2% of the pool's WHYPE output.
        uint256 sold = t.balanceOf(alice);
        uint256 tokBefore = t.balanceOf(feeRecipient);
        BalanceDelta d = _swap(alice, id, false, -int256(sold));
        uint256 received = uint256(uint128(_q(d, address(t))));
        uint256 sellFee = hook.pendingProtocol() - 0.4 ether + hook.pendingFees(pid) - 1.6 ether;
        assertEq(sellFee, (received + sellFee) * 200 / 10_000, "2% of the gross output");
        assertApproxEqAbs(hook.pendingProtocol() - 0.4 ether, (received + sellFee) * 40 / 10_000, 1);
        factory.locker().collectFees(posId);
        assertApproxEqAbs(t.balanceOf(feeRecipient) - tokBefore, sold / 100, 1e6, "LP fee: 1% of tokens sold");

        hook.sweepProtocol();
        assertApproxEqAbs(IERC20(WHYPE).balanceOf(address(feeVault)), 0.4 ether + (received + sellFee) * 40 / 10_000, 1);
        // Round trip on the same curve: price impact cancels, so the trader keeps 0.98 x 0.99 of each leg, ~94.13%.
        assertApproxEqRel(received, 94.128804 ether, 0.0001e18);
    }
}
