// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {VestingVault} from "../src/VestingVault.sol";
import {Elysium} from "../src/Elysium.sol";

/// The creator's optional launch buy: real HYPE in the same transaction as the launch, priced by the pool like any
/// buy (same curve, same fees), capped at 10% of supply, with 0-100% of the tokens bought locked until a set time.
contract InitialBuyForkTest is ForkBase {
    address constant WHYPE = Elysium.WHYPE;

    function _p(uint16 lockBps, uint32 lockDuration) internal view returns (FairLaunchFactory.LaunchParams memory p) {
        p = _params(WHYPE);
        p.lockBps = lockBps;
        p.lockDuration = lockDuration;
    }

    // ───────────────────────── pricing ─────────────────────────

    /// The launch buy gets exactly what the same buy right after a plain launch would get: no discount, same fees.
    function test_pricedExactlyLikeAnyBuy() public {
        uint256 snap = vm.snapshotState();
        (uint256 idA,, uint256 bought) = _launchBuy(_p(0, 0), 0.5 ether);
        uint256 protocolA = hook.pendingProtocol();
        PoolId pidA = factory.getLaunch(idA).poolId;
        uint256 creatorSideA = hook.pendingFees(pidA);
        vm.revertToState(snap);

        (uint256 idB, LaunchToken tB) = _launch(_p(0, 0));
        _fundWhype(alice, 0.5 ether);
        BalanceDelta d = _swap(alice, idB, true, -0.5 ether);
        d;
        assertEq(bought, tB.balanceOf(alice), "same tokens as an ordinary buy");
        assertEq(protocolA, hook.pendingProtocol(), "same protocol fee");
        assertEq(creatorSideA, hook.pendingFees(factory.getLaunch(idB).poolId), "same creator-side fee");
        // The fee: 2% of 0.5 HYPE, 0.4% of it to the protocol.
        assertEq(protocolA + creatorSideA, 0.01 ether);
        assertEq(protocolA, 0.002 ether);
    }

    // ───────────────────────── zero buy ─────────────────────────

    function test_zeroBuy_launchUnchanged() public {
        (uint256 id, LaunchToken t, uint256 bought) = _launchBuy(_p(0, 0), 0);
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        assertEq(bought, 0);
        assertEq(l.initialBuyQuote, 0);
        assertEq(l.initialBuyTokens, 0);
        assertEq(l.lockedTokens, 0);
        assertEq(t.balanceOf(creator), 0);
        assertEq(factory.vault().scheduleCount(), 0);
        assertEq(hook.pendingProtocol(), 0, "no swap, no fee");
    }

    // ───────────────────────── locks ─────────────────────────

    function test_noLock_allToTheCreator() public {
        (uint256 id, LaunchToken t, uint256 bought) = _launchBuy(_p(0, 0), 0.5 ether);
        assertGt(bought, 0);
        assertEq(t.balanceOf(creator), bought);
        assertEq(factory.getLaunch(id).lockedTokens, 0);
        assertEq(factory.vault().scheduleCount(), 0);
    }

    function test_partialLock_splitExactly_andReleasesOnlyAtExpiry() public {
        uint256 t0 = block.timestamp;
        (uint256 id, LaunchToken t, uint256 bought) = _launchBuy(_p(3_333, 90 days), 0.8 ether);
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        uint256 locked = bought * 3_333 / 10_000;
        assertEq(l.lockedTokens, locked);
        assertEq(l.lockUntil, t0 + 90 days);
        assertEq(t.balanceOf(creator), bought - locked);
        assertEq(t.balanceOf(address(factory.vault())), locked);
        VestingVault vault = factory.vault();
        VestingVault.Schedule memory s = vault.getSchedule(l.lockScheduleId);
        assertEq(s.beneficiary, creator);
        assertEq(s.total, locked);
        assertEq(s.cliff, t0 + 90 days, "plain lock: cliff == end");
        assertEq(s.end, t0 + 90 days);

        // Not a wei before expiry, by anyone.
        vm.warp(t0 + 90 days - 1);
        assertEq(vault.releasable(l.lockScheduleId), 0);
        vm.prank(creator);
        assertEq(vault.release(l.lockScheduleId), 0);
        // Everything at expiry, only to the creator, whoever calls.
        vm.warp(t0 + 90 days);
        vm.prank(eve);
        assertEq(vault.release(l.lockScheduleId), locked);
        assertEq(t.balanceOf(creator), bought);
        assertEq(t.balanceOf(eve), 0);
        assertEq(vault.release(l.lockScheduleId), 0, "nothing twice");
    }

    function test_fullLock_creatorHoldsNothingUntilExpiry() public {
        (uint256 id, LaunchToken t, uint256 bought) = _launchBuy(_p(10_000, 365 days), 0.5 ether);
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        assertEq(l.lockedTokens, bought);
        assertEq(t.balanceOf(creator), 0);
        vm.warp(vm.getBlockTimestamp() + 364 days);
        assertEq(factory.vault().release(l.lockScheduleId), 0);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        factory.vault().release(l.lockScheduleId);
        assertEq(t.balanceOf(creator), bought);
    }

    /// Locked tokens earn no holder rewards while locked (the vault is excluded); unlocked ones do.
    function test_lockedTokensEarnNothing_unlockedEarn() public {
        FairLaunchFactory.LaunchParams memory p = _p(5_000, 30 days);
        p.rewardBps = 10_000;
        (uint256 id, LaunchToken t,) = _launchBuy(p, 0.5 ether);
        _fundWhype(alice, 2 ether);
        _swap(alice, id, true, -1 ether);
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        assertGt(t.claimable(creator), 0, "the unlocked half earns");
        assertEq(t.claimable(address(factory.vault())), 0, "the locked half earns nothing");
    }

    // ───────────────────────── failures leave nothing behind ─────────────────────────

    function test_slippage_revertsWholeLaunch_andKeepsTheHype() public {
        uint256 snap = vm.snapshotState();
        (,, uint256 bought) = _launchBuy(_p(0, 0), 0.5 ether);
        vm.revertToState(snap);
        FairLaunchFactory.LaunchParams memory p = _p(0, 0);
        p.minTokensOut = bought + 1;
        vm.deal(creator, 0.5 ether);
        uint256 next = posm.nextTokenId();
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.Slippage.selector);
        factory.launch{value: 0.5 ether}(p);
        assertEq(creator.balance, 0.5 ether, "HYPE not taken");
        assertEq(factory.launchCount(), 0, "no launch");
        assertEq(posm.nextTokenId(), next, "no position");
        p.minTokensOut = bought; // exactly enough passes
        vm.prank(creator);
        factory.launch{value: 0.5 ether}(p);
    }

    function test_cap_tenPercentOfSupply() public {
        // ~10 HYPE FDV: 10% of supply costs ~1.11 HYPE before fees. 2 HYPE would take more.
        vm.deal(creator, 2 ether);
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.BuyTooLarge.selector);
        factory.launch{value: 2 ether}(_p(0, 0));
        assertEq(factory.launchCount(), 0);
        (,, uint256 bought) = _launchBuy(_p(0, 0), 1 ether);
        assertLe(bought, SUPPLY / 10, "under the cap passes");
        assertGt(bought, SUPPLY / 20);
        assertEq(factory.MAX_INITIAL_BUY_BPS(), 1_000);
    }

    function test_lockRules() public {
        vm.deal(creator, 10 ether);
        FairLaunchFactory.LaunchParams memory p = _p(5_000, 30 days);
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.BadLock.selector);
        factory.launch(p); // a lock with no buy
        p = _p(10_001, 30 days);
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.BadLock.selector);
        factory.launch{value: 0.1 ether}(p);
        p = _p(5_000, 1 days - 1);
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.BadLock.selector);
        factory.launch{value: 0.1 ether}(p);
        p = _p(5_000, 4 * 365 days + 1);
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.BadLock.selector);
        factory.launch{value: 0.1 ether}(p);
        // The bounds themselves are fine.
        _launchBuy(_p(5_000, 1 days), 0.1 ether);
        _launchBuy(_p(5_000, 4 * 365 days), 0.1 ether);
    }

    function test_unlockCallbackOnlyFromThePoolManager() public {
        vm.prank(eve);
        vm.expectRevert(FairLaunchFactory.OnlyPoolManager.selector);
        factory.unlockCallback("");
    }

    // ───────────────────────── supply accounting ─────────────────────────

    /// Every token accounted for: pool + creator + vault + burned dust == supply, for any buy and lock.
    /// forge-config: default.fuzz.runs = 64
    function testFuzz_supplyAccounting(uint256 value, uint16 lockBps, uint32 duration) public {
        value = bound(value, 1e12, 1 ether);
        lockBps = uint16(bound(lockBps, 0, 10_000));
        duration = uint32(bound(duration, 1 days, 4 * 365 days));
        (uint256 id, LaunchToken t, uint256 bought) = _launchBuy(_p(lockBps, lockBps == 0 ? 0 : duration), value);
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        address vault = address(factory.vault());
        assertEq(
            t.balanceOf(address(pm)) + t.balanceOf(creator) + t.balanceOf(vault) + t.balanceOf(factory.DEAD()),
            SUPPLY,
            "every token accounted for"
        );
        assertEq(t.balanceOf(creator) + t.balanceOf(vault), bought);
        assertEq(l.initialBuyTokens, bought);
        assertEq(l.lockedTokens, bought * lockBps / 10_000);
        assertEq(l.initialBuyQuote, value);
        assertEq(t.balanceOf(address(factory)), 0, "the factory keeps nothing");
        assertEq(IERC20(WHYPE).balanceOf(address(factory)), 0);
        assertEq(address(factory).balance, 0);
        assertEq(l.liquidityTokens + l.burnedDust, SUPPLY, "whole supply went to the pool first");
        // Fees: the hook charged its tier on the buy; nothing was credited to holders (nobody eligible yet).
        assertEq(hook.pendingHolderFees(l.poolId), 0);
        assertEq(hook.pendingProtocol(), (value * 200 / 10_000) * 40 / 200);
    }
}
