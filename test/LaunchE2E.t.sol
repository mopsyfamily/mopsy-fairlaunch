// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {PermanentLPLocker} from "../src/PermanentLPLocker.sol";
import {VestingVault} from "../src/VestingVault.sol";
import {Elysium} from "../src/Elysium.sol";

contract LaunchE2ETest is ForkBase {
    using StateLibrary for IPoolManager;

    address constant WHYPE = Elysium.WHYPE;

    // ───────────────────────── launch shapes ─────────────────────────

    function test_pureFair_allSupplyInPermanentLP() public {
        (uint256 id, LaunchToken t) = _launch(_params(WHYPE));
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);

        assertTrue(l.pureFair);
        assertEq(l.liquidityBps, 10_000);
        assertEq(l.creator, creator);
        assertEq(t.totalSupply(), SUPPLY, "fixed supply");
        assertEq(l.liquidityTokens + l.burnedDust, SUPPLY, "everything is LP or burned dust");
        assertLt(l.burnedDust, 1e9, "dust only");
        assertEq(t.balanceOf(address(pm)), l.liquidityTokens, "LP tokens sit in the PoolManager");
        assertEq(t.balanceOf(address(factory)), 0);
        assertEq(t.balanceOf(creator), 0, "creator gets nothing in Pure Fair");

        PermanentLPLocker locker = factory.locker();
        assertEq(IERC721(address(posm)).ownerOf(l.positionId), address(locker), "locker owns the position");
        assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity);
        assertEq(locker.lockedLiquidity(l.positionId), l.liquidity);
        assertEq(locker.feeRecipient(l.positionId), feeRecipient);

        (, int24 tick,,) = pm.getSlot0(l.poolId);
        assertEq(tick, l.token < l.quote ? START_TICK : -START_TICK, "opens at the configured price");
        FairLaunchHook.PoolConfig memory c = hook.getConfig(l.poolId);
        assertEq(c.buyFeeBps, 200);
        assertEq(c.sellFeeBps, 300);
        assertEq(c.feeRecipient, feeRecipient);
    }

    function test_flexible_allocationsLockedAndVested() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.allocations = new FairLaunchFactory.Allocation[](2);
        p.allocations[0] = FairLaunchFactory.Allocation(creator, 2_000, 30 days, 180 days); // vest
        p.allocations[1] = FairLaunchFactory.Allocation(treasury, 1_000, 150 days, 0); // lock
        (uint256 id, LaunchToken t) = _launch(p);
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        VestingVault vault = factory.vault();

        assertFalse(l.pureFair);
        assertEq(l.liquidityBps, 7_000);
        assertEq(l.liquidityTokens + l.burnedDust, SUPPLY * 7 / 10);
        assertEq(t.balanceOf(address(vault)), SUPPLY * 3 / 10);
        assertEq(t.balanceOf(creator), 0);

        VestingVault.Schedule memory s = vault.getSchedule(0);
        assertEq(s.beneficiary, creator);
        assertEq(s.total, SUPPLY / 5);
        assertEq(s.cliff, block.timestamp + 30 days);
        assertEq(s.end, block.timestamp + 210 days);

        assertEq(vault.release(0), 0, "nothing before cliff");
        vm.warp(vm.getBlockTimestamp() + 30 days + 90 days);
        vault.release(0); // anyone can trigger, tokens go to beneficiary
        assertEq(t.balanceOf(creator), SUPPLY / 10, "half vested halfway");
        assertEq(vault.release(1), 0, "treasury still locked");
        vm.warp(vm.getBlockTimestamp() + 365 days);
        vault.release(0);
        vault.release(1);
        assertEq(t.balanceOf(creator), SUPPLY / 5);
        assertEq(t.balanceOf(treasury), SUPPLY / 10);
        assertEq(t.balanceOf(address(vault)), 0);
    }

    function test_flexible_minimumHalfLiquidity() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.allocations = new FairLaunchFactory.Allocation[](1);
        p.allocations[0] = FairLaunchFactory.Allocation(creator, 5_000, 1 days, 0);
        (uint256 id,) = _launch(p); // exactly 50% is allowed
        assertEq(factory.getLaunch(id).liquidityBps, 5_000);

        p.allocations[0].bps = 5_001;
        vm.expectRevert(FairLaunchFactory.BadAllocations.selector);
        factory.launch(p);
    }

    // ───────────────────────── trading fees ─────────────────────────

    function test_fees_allFourSwapModes_takenInQuote() public {
        (uint256 id, LaunchToken t) = _launch(_params(WHYPE));
        PoolId pid = factory.getLaunch(id).poolId;
        bool quoteIs0 = WHYPE < address(t);
        _fundWhype(alice, 10 ether);
        _fundWhype(bob, 10 ether);

        // 1. exact-in buy (quote specified): pays exactly 1 WHYPE, 2% of it is the fee.
        BalanceDelta d = _swap(alice, id, true, -1 ether);
        assertEq(_q(d, quoteIs0), -1 ether);
        assertEq(_fees(pid), 0.02 ether);

        // 2. exact-in sell (quote unspecified): 3% of the gross quote output.
        uint256 before = _fees(pid);
        d = _swap(alice, id, false, -int256(t.balanceOf(alice) / 2));
        uint256 fee = _fees(pid) - before;
        uint256 out = uint256(int256(_q(d, quoteIs0)));
        assertEq(fee, (out + fee) * 300 / 10_000);

        // 3. exact-out buy (quote unspecified): 2% of the quote the pool needed, on top.
        before = _fees(pid);
        d = _swap(bob, id, true, 1_000_000 ether);
        fee = _fees(pid) - before;
        uint256 paid = uint256(-int256(_q(d, quoteIs0)));
        assertEq(fee, (paid - fee) * 200 / 9_800); // 2% of the gross paid: net grossed up
        assertEq(t.balanceOf(bob), 1_000_000 ether, "exact output delivered");

        // 4. exact-out sell (quote specified): receives exactly 0.001 WHYPE, fee 3% of it.
        before = _fees(pid);
        d = _swap(bob, id, false, 0.001 ether);
        assertEq(_q(d, quoteIs0), 0.001 ether);
        assertEq(_fees(pid) - before, uint256(0.001 ether) * 300 / 9_700); // 3% of the gross pool output

        // Fees are held as PoolManager claims, 1:1 with what the hook reports.
        assertEq(pm.balanceOf(address(hook), uint256(uint160(WHYPE))), _fees(pid));
        // Every fee: 0.4% of the gross quote to the protocol, the rest to the creator side. 2% buys keep 1/5 of
        // their fee for the protocol, 3% sells 2/15.
    }

    /// forge-config: default.fuzz.runs = 32
    function testFuzz_buyFeeNeverAboveCap(uint256 amount, uint8 tier) public {
        amount = bound(amount, 1e6, 5 ether);
        uint16 buyBps = [uint16(100), 200, 300, 500][tier % 4];
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.buyFeeBps = buyBps;
        (uint256 id,) = _launch(p);
        _fundWhype(alice, amount);
        uint256 before = hook.pendingProtocol();
        _swap(alice, id, true, -int256(amount));
        uint256 fee = hook.pendingFees(factory.getLaunch(id).poolId) + hook.pendingProtocol() - before;
        assertEq(fee, amount * buyBps / 10_000);
        assertLe(fee, amount * 500 / 10_000);
    }

    /// Only the four tiers, on either side; the 5% cap and the tier set are constants.
    function test_feeTiersAreFixed() public {
        uint16[7] memory bad = [uint16(0), 1, 40, 150, 400, 501, 1_000];
        for (uint256 i; i < bad.length; ++i) {
            FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
            p.buyFeeBps = bad[i];
            vm.expectRevert(FairLaunchHook.BadFeeTier.selector);
            factory.launch(p);
            p = _params(WHYPE);
            p.sellFeeBps = bad[i];
            vm.expectRevert(FairLaunchHook.BadFeeTier.selector);
            factory.launch(p);
        }
        uint16[4] memory good = [uint16(100), 200, 300, 500];
        for (uint256 i; i < 4; ++i) {
            assertTrue(hook.isFeeTier(good[i]));
            FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
            p.buyFeeBps = good[i];
            p.sellFeeBps = good[3 - i];
            _launch(p);
        }
        assertEq(hook.MAX_FEE_BPS(), 500);
        assertEq(hook.PROTOCOL_FEE_BPS(), 40);
    }

    // ───────────────────────── distribution & holder rewards ─────────────────────────

    function test_distribute_splitsAndPaysHoldersProRata() public {
        (uint256 id, LaunchToken t) = _launch(_params(WHYPE));
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 3 ether);
        _fundWhype(bob, 1 ether);
        _fundWhype(eve, 1 ether);

        // First buy: no eligible holders yet, so its holder share is refused and goes to the recipient.
        _swap(alice, id, true, -3 ether);
        assertEq(hook.pendingHolderFees(pid), 0);
        // Bob's buy fee is streamed, not credited at once; over the stream it is shared by whoever holds while it
        // runs, pro rata: Alice and Bob (who keeps what he bought).
        _swap(bob, id, true, -1 ether);
        assertEq(t.claimable(alice) + t.claimable(bob), 0, "streamed, nothing credited yet");
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        uint256 a0 = t.claimable(alice);
        uint256 b0 = t.claimable(bob);
        assertApproxEqRel(a0 * t.balanceOf(bob), b0 * t.balanceOf(alice), 1e12, "pro-rata to balance");
        assertApproxEqAbs(a0 + b0, 0.008 ether, 2); // 50% of 1.6% (2% less 0.4% protocol)
        // Eve's buy: shared by Alice, Bob and Eve by balance over its stream.
        _swap(eve, id, true, -1 ether);
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        uint256 da = t.claimable(alice) - a0;
        uint256 db = t.claimable(bob) - b0;
        uint256 de = t.claimable(eve);
        assertApproxEqRel(da * t.balanceOf(eve), de * t.balanceOf(alice), 1e12, "pro-rata to balance");
        assertApproxEqAbs(da + db + de, 0.008 ether, 3);
        assertEq(t.claimable(address(pm)), 0, "pool reserves earn nothing");

        uint256 pending = hook.pendingFees(pid);
        assertEq(pending, 0.08 ether, "creator side of 5 WHYPE of buys at 2%: 1.6%");
        assertEq(hook.pendingHolderFees(pid), 0.016 ether);
        assertEq(hook.pendingProtocol(), 0.02 ether, "0.4% of 5 WHYPE, whatever the holder share");

        // Claim before anyone distributed: the token pulls its share from the hook first.
        uint256 ca = t.claimable(alice);
        vm.prank(alice);
        assertEq(t.claimRewards(), ca);
        assertEq(IERC20(WHYPE).balanceOf(alice), ca);
        assertEq(hook.pendingFees(pid), 1, "claim triggered distribute (1 wei kept to keep the slot warm)");
        assertEq(IERC20(WHYPE).balanceOf(feeRecipient), 0.064 ether - 1, "recipient: 50% + the refused first share");
        assertEq(pm.balanceOf(address(hook), uint256(uint160(WHYPE))), 0.02 ether + 1, "the protocol part + 1 wei");
        assertEq(hook.sweepProtocol(), 0.02 ether - 1);
        assertEq(IERC20(WHYPE).balanceOf(address(feeVault)), 0.02 ether - 1);
        assertEq(pm.balanceOf(address(hook), uint256(uint160(WHYPE))), 2, "only the two kept wei");

        // Earned rewards stay with the holder after transferring tokens away.
        uint256 cb = t.claimable(bob);
        uint256 bobBal = t.balanceOf(bob);
        vm.prank(bob);
        t.transfer(makeAddr("bob2"), bobBal);
        assertEq(t.claimable(bob), cb);
        assertEq(t.claimable(makeAddr("bob2")), 0);
        vm.prank(bob);
        t.claimRewards();
        assertEq(IERC20(WHYPE).balanceOf(bob), cb);
        assertLe(IERC20(WHYPE).balanceOf(alice) + IERC20(WHYPE).balanceOf(bob), 0.02 ether);
        assertLe(IERC20(WHYPE).balanceOf(address(t)) - t.claimable(eve), 3, "only Eve's unclaimed share and dust left");

        // Distribute with nothing pending is a no-op.
        (uint256 r, uint256 h,) = hook.distribute(pid);
        assertEq(r + h, 0);
    }

    function test_rewardsDisabled_allFeesToRecipient() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.rewardBps = 0;
        (uint256 id, LaunchToken t) = _launch(p);
        _fundWhype(alice, 1 ether);
        _swap(alice, id, true, -1 ether);
        (uint256 toRecipient, uint256 toHolders,) = hook.distribute(factory.getLaunch(id).poolId);
        assertEq(toHolders, 0);
        assertEq(IERC20(WHYPE).balanceOf(feeRecipient), toRecipient);
        assertEq(address(t.rewardToken()), address(0));
        vm.prank(alice);
        vm.expectRevert(LaunchToken.RewardsDisabled.selector);
        t.claimRewards();
    }

    // ───────────────────────── permanent LP ─────────────────────────

    function test_lp_feeCollectionKeepsPrincipal() public {
        (uint256 id, LaunchToken t) = _launch(_params(WHYPE));
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        PermanentLPLocker locker = factory.locker();
        _fundWhype(alice, 5 ether);
        _swap(alice, id, true, -5 ether);
        _swap(alice, id, false, -int256(t.balanceOf(alice) / 3));

        uint256 w0 = IERC20(WHYPE).balanceOf(feeRecipient);
        uint256 t0 = t.balanceOf(feeRecipient);
        vm.prank(eve); // anyone may trigger; proceeds go to the fixed recipient
        locker.collectFees(l.positionId);
        uint256 lpFeeQuote = IERC20(WHYPE).balanceOf(feeRecipient) - w0;
        // 1% LP fee on the 4.9 WHYPE that reached the pool (after the 2% hook fee), rounding down.
        assertApproxEqAbs(lpFeeQuote, 4.9 ether / 100, 1e6);
        assertGt(t.balanceOf(feeRecipient), t0, "token-side LP fees from the sell");
        assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity, "principal untouched");
        assertEq(IERC721(address(posm)).ownerOf(l.positionId), address(locker));
        assertEq(IERC20(WHYPE).balanceOf(address(locker)), 0);
    }

    function test_lp_noRemovalTransferOrBypass() public {
        (uint256 id,) = _launch(_params(WHYPE));
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        PermanentLPLocker locker = factory.locker();
        PoolKey memory key = _key(id);
        address[4] memory actors = [creator, owner, feeRecipient, eve];
        for (uint256 i; i < actors.length; ++i) {
            vm.startPrank(actors[i]);
            vm.expectRevert();
            IERC721(address(posm)).transferFrom(address(locker), actors[i], l.positionId);
            bytes[] memory p = new bytes[](2);
            p[0] = abi.encode(l.positionId, uint256(l.liquidity), uint128(0), uint128(0), bytes(""));
            p[1] = abi.encode(key.currency0, key.currency1, actors[i]);
            vm.expectRevert();
            posm.modifyLiquidities(
                abi.encode(abi.encodePacked(uint8(Actions.DECREASE_LIQUIDITY), uint8(Actions.TAKE_PAIR)), p),
                block.timestamp
            );
            vm.stopPrank();
        }
        // The locker exposes no withdraw/transfer/approve entry points at all.
        string[4] memory sigs =
            ["withdraw(uint256)", "transfer(uint256,address)", "approve(address,uint256)", "unlock(uint256)"];
        for (uint256 i; i < sigs.length; ++i) {
            (bool ok,) = address(locker).call(abi.encodeWithSignature(sigs[i], l.positionId, eve));
            assertFalse(ok, sigs[i]);
        }
        // register is factory-only and one-shot.
        vm.prank(eve);
        vm.expectRevert(PermanentLPLocker.OnlyFactory.selector);
        locker.register(l.positionId, eve);
        // Factory owner powers never reach a launched position.
        vm.startPrank(owner);
        factory.setQuoteAsset(WHYPE, false);
        factory.transferOwnership(eve);
        vm.stopPrank();
        vm.warp(vm.getBlockTimestamp() + 3650 days);
        assertEq(IERC721(address(posm)).ownerOf(l.positionId), address(locker));
        assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity);
        assertEq(locker.feeRecipient(l.positionId), feeRecipient);
    }

    // ───────────────────────── validation & atomicity ─────────────────────────

    function test_validation() public {
        FairLaunchFactory.LaunchParams memory p = _params(Elysium.KHYPE);
        p.quote = makeAddr("random");
        vm.expectRevert(FairLaunchFactory.QuoteNotAllowed.selector);
        factory.launch(p);

        p = _params(WHYPE);
        p.startTick = START_TICK + 1;
        vm.expectRevert(FairLaunchFactory.BadTick.selector);
        factory.launch(p);

        p = _params(WHYPE);
        p.feeRecipient = address(0);
        vm.expectRevert(FairLaunchFactory.ZeroAddress.selector);
        factory.launch(p);

        p = _params(WHYPE);
        p.totalSupply = 1e33 + 1;
        vm.expectRevert(FairLaunchFactory.BadSupply.selector);
        factory.launch(p);

        p = _params(WHYPE);
        p.allocations = new FairLaunchFactory.Allocation[](1);
        p.allocations[0] = FairLaunchFactory.Allocation(creator, 1_000, 0, 0); // unlocked allocation
        vm.expectRevert(FairLaunchFactory.BadAllocations.selector);
        factory.launch(p);
        p.allocations[0] = FairLaunchFactory.Allocation(address(factory.vault()), 1_000, 1 days, 0);
        vm.expectRevert(FairLaunchFactory.BadAllocations.selector);
        factory.launch(p);

        p = _params(WHYPE);
        p.rewardBps = 10_001;
        vm.expectRevert(FairLaunchFactory.BadShares.selector);
        factory.launch(p);

        vm.prank(eve);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, eve));
        factory.setQuoteAsset(eve, true);
    }

    function test_atomic_failedLaunchLeavesNothing() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.startTick = 887_200; // passes the spacing check, fails at pool seeding after the token is deployed
        uint256 next = posm.nextTokenId();
        vm.expectRevert(FairLaunchFactory.BadTick.selector);
        factory.launch(p);
        assertEq(factory.launchCount(), 0);
        assertEq(posm.nextTokenId(), next);
    }

    function test_onlyFactoryCanInitializeHookPools() public {
        (uint256 id, LaunchToken t) = _launch(_params(WHYPE));
        PoolKey memory key = _key(id);
        // Same token, different fee tier: not registered, and the caller is not the factory.
        key.fee = 3_000;
        vm.prank(eve);
        vm.expectRevert();
        pm.initialize(key, TickMath.getSqrtPriceAtTick(0));
        // A copycat pool for some other token with our hook.
        PoolKey memory k2 = PoolKey(
            Currency.wrap(WHYPE < address(t) ? WHYPE : address(t)),
            Currency.wrap(WHYPE < address(t) ? address(t) : WHYPE),
            10_000,
            60,
            IHooks(address(hook))
        );
        vm.expectRevert();
        pm.initialize(k2, TickMath.getSqrtPriceAtTick(0));

        FairLaunchHook.PoolConfig memory c;
        vm.prank(eve);
        vm.expectRevert(FairLaunchHook.OnlyFactory.selector);
        hook.register(key, c);
    }

    // ───────────────────────── Kinetiq quote ─────────────────────────

    /// Protocol revenue is WHYPE only, so the hook refuses any other quote even if the factory owner allows it.
    function test_kinetiqQuote_refusedByTheHook() public {
        assertTrue(factory.isQuoteAsset(Elysium.KHYPE), "the factory allows it");
        vm.prank(creator);
        vm.expectRevert(FairLaunchHook.InvalidConfig.selector);
        factory.launch(_params(Elysium.KHYPE));
        assertEq(hook.whype(), Elysium.WHYPE);
    }

    /// Token addresses sort either side of the quote; both pool orientations must price and charge identically.
    function test_bothTokenOrderings() public {
        bool[2] memory seen;
        _fundWhype(alice, 100 ether);
        for (uint256 i; i < 16 && !(seen[0] && seen[1]); ++i) {
            (uint256 id, LaunchToken t) = _launch(_params(WHYPE));
            bool tokenIs0 = address(t) < WHYPE;
            if (seen[tokenIs0 ? 1 : 0]) continue;
            seen[tokenIs0 ? 1 : 0] = true;
            PoolId pid = factory.getLaunch(id).poolId;
            BalanceDelta d = _swap(alice, id, true, -1 ether);
            assertEq(_q(d, !tokenIs0), -1 ether);
            assertEq(hook.pendingFees(pid), 0.016 ether); // 2% less the 0.4% protocol part
            // L = 1e27 * sqrt(1e-8) = 1e23; 0.9702 WHYPE (after 2% hook + 1% LP fee) moves sqrtP 1e-4 -> 1.097e-4: ~88.4M out.
            assertApproxEqRel(t.balanceOf(alice), 88_400_000 ether, 0.01e18);
            uint256 bal = t.balanceOf(alice);
            d = _swap(alice, id, false, -int256(bal));
            assertEq(t.balanceOf(alice), 0);
            assertLt(uint256(int256(_q(d, !tokenIs0))), 1 ether, "round trip loses fees");
        }
        assertTrue(seen[0] && seen[1], "both orderings exercised");
    }

    function _q(BalanceDelta d, bool quoteIs0) private pure returns (int128) {
        return quoteIs0 ? d.amount0() : d.amount1();
    }
}
