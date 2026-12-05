// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {ForkBase, IWHYPE} from "./Base.t.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {BondingCurve} from "../src/BondingCurve.sol";
import {BondingCurveMath as B} from "../src/BondingCurveMath.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {Elysium} from "../src/Elysium.sol";

/// Shared setup for bonding launches on the Elysium fork: a fresh reference start market cap of 50 WHYPE.
abstract contract BondingBase is ForkBase {
    using StateLibrary for IPoolManager;

    uint256 constant REF = 50 ether;
    IERC20 whype = IERC20(Elysium.WHYPE);
    BondingCurve bonding;

    function setUp() public virtual override {
        super.setUp();
        bonding = factory.bonding();
        vm.prank(owner);
        factory.setRefStartMcap(REF);
    }

    function _bondingParams() internal view returns (FairLaunchFactory.LaunchParams memory p) {
        p = _params(Elysium.WHYPE);
        p.startTick = 0;
    }

    function _launchBonding(FairLaunchFactory.LaunchParams memory p) internal returns (uint256 id, address token) {
        // The creator accepts exactly the reference it saw (a constant: a view call here would take a pending expectRevert).
        vm.prank(creator);
        (id, token,) = factory.launchBonding(p, REF, REF);
    }

    function _buy(address who, address token, uint256 hype) internal returns (uint256 out) {
        vm.deal(who, who.balance + hype);
        vm.prank(who);
        out = bonding.buy{value: hype}(token, 0, 0, block.timestamp);
    }

    function _sell(address who, address token, uint256 amount, bool unwrap) internal returns (uint256 out) {
        vm.startPrank(who);
        IERC20(token).approve(address(bonding), amount);
        out = bonding.sell(token, amount, 0, block.timestamp, unwrap);
        vm.stopPrank();
    }

    function _hookClaims() internal view returns (uint256) {
        return pm.balanceOf(address(hook), uint256(uint160(Elysium.WHYPE)));
    }

    /// The bonding contract's books for one launch match its balances and the curve.
    function _assertBooks(address token) internal view {
        BondingCurve.Sale memory s = bonding.saleOf(token);
        if (s.state == bonding.GRADUATED()) return;
        assertEq(IERC20(token).balanceOf(address(bonding)), s.supply - (s.curve.t0 - s.t), "tokens held = unsold");
        assertGe(whype.balanceOf(address(bonding)), bonding.totalReserves(), "WHYPE covers every reserve");
        assertGe(s.t, s.curve.tGrad, "never past graduation");
    }
}

contract BondingLaunchForkTest is BondingBase {
    using StateLibrary for IPoolManager;

    function test_launchBonding_putsTheWholeSupplyOnTheCurve() public {
        (uint256 id, address token) = _launchBonding(_bondingParams());
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        assertTrue(l.bonding);
        assertFalse(l.pureFair);
        assertEq(l.positionId, 0, "no pool position before graduation");
        assertEq(IERC20(token).balanceOf(address(bonding)), SUPPLY);
        assertEq(IERC20(token).balanceOf(address(factory)), 0);
        BondingCurve.Sale memory s = bonding.saleOf(token);
        B.Curve memory c = B.init(SUPPLY, REF);
        assertEq(s.curve.q0, c.q0);
        assertEq(s.curve.t0, c.t0);
        assertEq(s.curve.tGrad, c.tGrad);
        assertEq(s.state, bonding.TRADING());
        assertEq(PoolId.unwrap(hook.poolOf(token)), PoolId.unwrap(l.poolId), "fees registered with the hook");
        // The curve holds the unsold supply: excluded from holder rewards.
        assertTrue(LaunchToken(token).isExcluded(address(bonding)));
    }

    function test_launchBonding_refusals() public {
        FairLaunchFactory.LaunchParams memory p = _bondingParams();
        p.totalSupply = SUPPLY - 1;
        vm.expectRevert(FairLaunchFactory.BadSupply.selector);
        _launchBonding(p);
        p = _bondingParams();
        p.startTick = 200;
        vm.expectRevert(FairLaunchFactory.BadTick.selector);
        _launchBonding(p);
        p = _bondingParams();
        p.quote = Elysium.quoteAssets()[1] == Elysium.WHYPE ? Elysium.quoteAssets()[0] : Elysium.quoteAssets()[1];
        vm.expectRevert(FairLaunchFactory.QuoteNotAllowed.selector);
        _launchBonding(p);
        // A stale reference stops bonding launches; Direct launches are unaffected.
        vm.warp(block.timestamp + factory.REF_MAX_AGE() + 1);
        vm.expectRevert(FairLaunchFactory.StaleRef.selector);
        _launchBonding(_bondingParams());
        _launch(_params(Elysium.WHYPE));
    }

    function test_refStartMcap_ownerOnlyAndBounded() public {
        skip(factory.REF_COOLDOWN()); // so only onlyOwner can refuse eve
        vm.prank(eve);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, eve));
        factory.setRefStartMcap(REF);
        vm.startPrank(owner);
        vm.expectRevert(FairLaunchFactory.BadRef.selector);
        factory.setRefStartMcap(1e16 - 1);
        vm.expectRevert(FairLaunchFactory.BadRef.selector);
        factory.setRefStartMcap(1e24 + 1);
        // At most 2x per update.
        vm.expectRevert(FairLaunchFactory.BadRef.selector);
        factory.setRefStartMcap(REF * 2 + 1);
        vm.expectRevert(FairLaunchFactory.BadRef.selector);
        factory.setRefStartMcap(REF / 2 - 1);
        skip(factory.REF_COOLDOWN());
        factory.setRefStartMcap(REF * 2);
        skip(factory.REF_COOLDOWN());
        factory.setRefStartMcap(REF);
        skip(factory.REF_COOLDOWN());
        factory.setRefStartMcap(REF / 2);
        vm.stopPrank();
        assertEq(factory.refStartMcap(), REF / 2);
    }

    function test_noRefSet_refuses() public {
        // A factory whose owner never set the reference (fresh deployment) refuses bonding launches.
        vm.store(address(factory), bytes32(_refSlot()), 0);
        vm.expectRevert(FairLaunchFactory.StaleRef.selector);
        _launchBonding(_bondingParams());
    }

    function _refSlot() internal view returns (uint256 slot) {
        // Find refStartMcap's slot by its value.
        for (slot = 0; slot < 20; ++slot) {
            if (uint256(vm.load(address(factory), bytes32(slot))) == REF) return slot;
        }
        revert("slot not found");
    }

    function test_buyNative_feeToHook_tokensToBuyer() public {
        (uint256 id, address token) = _launchBonding(_bondingParams());
        PoolId pid = factory.getLaunch(id).poolId;
        (uint256 quoted, uint256 spent) = bonding.quoteBuy(token, 1 ether);
        uint256 fees0 = _fees(pid);
        uint256 claims0 = _hookClaims();
        uint256 out = _buy(alice, token, 1 ether);
        assertEq(out, quoted);
        assertEq(spent, 1 ether);
        assertEq(IERC20(token).balanceOf(alice), out);
        uint256 fee = 1 ether * 200 / 10_000;
        assertEq(_fees(pid) - fees0, fee, "the buy fee is booked by the hook");
        assertEq(_hookClaims() - claims0, fee, "and held as its WHYPE claims");
        assertEq(bonding.totalReserves(), 1 ether - fee, "reserves hold only what moved the curve");
        assertEq(whype.balanceOf(address(bonding)), bonding.totalReserves(), "no fee stays in the curve");
        (uint256 q0,,) = _curve(token);
        assertEq(bonding.saleOf(token).q - q0, 1 ether - fee);
        _assertBooks(token);
    }

    function test_buyWithWhype_andSellBothWays() public {
        (uint256 id, address token) = _launchBonding(_bondingParams());
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(bob, 2 ether);
        vm.startPrank(bob);
        whype.approve(address(bonding), 2 ether);
        uint256 out = bonding.buy(token, 2 ether, 0, block.timestamp);
        vm.stopPrank();
        assertEq(whype.balanceOf(bob), 0);

        uint256 quoted = bonding.quoteSell(token, out / 2);
        uint256 fees0 = _fees(pid);
        uint256 got = _sell(bob, token, out / 2, false);
        assertEq(got, quoted);
        assertEq(whype.balanceOf(bob), got, "paid in WHYPE");
        uint256 gross = got * 10_000 / (10_000 - 300);
        assertApproxEqAbs(_fees(pid) - fees0, gross - got, 1, "sell fee to the hook");

        uint256 hype0 = bob.balance;
        uint256 got2 = _sell(bob, token, out - out / 2, true);
        assertEq(bob.balance - hype0, got2, "paid in native HYPE");
        assertEq(IERC20(token).balanceOf(bob), 0);
        assertLt(got + got2, 2 ether, "a round trip never profits");
        _assertBooks(token);
    }

    function test_slippageAndDeadline() public {
        (, address token) = _launchBonding(_bondingParams());
        (uint256 quoted,) = bonding.quoteBuy(token, 1 ether);
        vm.deal(alice, 3 ether);
        vm.startPrank(alice);
        vm.expectRevert(BondingCurve.Slippage.selector);
        bonding.buy{value: 1 ether}(token, 0, quoted + 1, block.timestamp);
        vm.expectRevert(BondingCurve.Expired.selector);
        bonding.buy{value: 1 ether}(token, 0, 0, block.timestamp - 1);
        vm.expectRevert(BondingCurve.BadValue.selector);
        bonding.buy{value: 1 ether}(token, 2 ether, 0, block.timestamp);
        uint256 out = bonding.buy{value: 1 ether}(token, 0, quoted, block.timestamp);
        IERC20(token).approve(address(bonding), out);
        uint256 q = bonding.quoteSell(token, out);
        vm.expectRevert(BondingCurve.Slippage.selector);
        bonding.sell(token, out, q + 1, block.timestamp, false);
        vm.expectRevert(BondingCurve.Expired.selector);
        bonding.sell(token, out, 0, block.timestamp - 1, false);
        vm.stopPrank();
        // Nothing to sell back that was never bought; unknown tokens don't trade.
        vm.prank(eve);
        vm.expectRevert(B.SellTooLarge.selector);
        bonding.sell(token, 2 * SUPPLY, 0, block.timestamp, false);
        vm.deal(eve, 1 ether);
        vm.prank(eve);
        vm.expectRevert(BondingCurve.NotTrading.selector);
        bonding.buy{value: 1 ether}(address(0xBEEF), 0, 0, block.timestamp);
    }

    function test_onlyFactoryOpens_onlyBondingCharges_onlyBondingGraduates() public {
        vm.expectRevert(BondingCurve.OnlyFactory.selector);
        bonding.open(address(1), 0, PoolId.wrap(0), SUPPLY, REF, 200, 200);
        vm.expectRevert(FairLaunchHook.OnlyBonding.selector);
        hook.chargeCurveFee(PoolId.wrap(0), 1, true);
        vm.expectRevert(FairLaunchFactory.OnlyBonding.selector);
        factory.graduateBonding(0, 1, 1);
        vm.expectRevert(BondingCurve.OnlySelf.selector);
        bonding.graduateFrom(address(1));
        vm.expectRevert(BondingCurve.NotPending.selector);
        bonding.graduate(address(1));
    }

    function test_graduation_atomic_lockedAtTheCurvePrice() public {
        (uint256 id, address token) = _launchBonding(_bondingParams());
        _buy(alice, token, 10 ether);
        BondingCurve.Sale memory before = bonding.saleOf(token);
        (uint256 needOut, uint256 needSpent) = bonding.quoteBuy(token, 1_000 ether);
        uint256 hype0 = bob.balance + 1_000 ether;
        uint256 out = _buy(bob, token, 1_000 ether);
        assertEq(out, needOut);
        assertEq(out, before.t - before.curve.tGrad, "takes exactly the tokens left");
        assertEq(hype0 - bob.balance, needSpent, "refunded everything it didn't need");

        BondingCurve.Sale memory s = bonding.saleOf(token);
        assertEq(s.state, bonding.GRADUATED());
        assertEq(bonding.totalReserves(), 0, "every reserve moved to the pool");
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        (uint256 lpT, uint256 lpQ) = B.graduationLiquidity(s.curve, SUPPLY, s.q);
        assertEq(l.liquidityTokens + l.burnedDust, lpT, "every pool token accounted for");
        assertLt(l.burnedDust, 1e12, "dust only");
        assertGt(l.positionId, 0);
        assertEq(
            IERC721(address(posm)).ownerOf(l.positionId), address(locker), "position owned by the permanent locker"
        );
        assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity);
        assertEq(IERC20(token).balanceOf(address(bonding)), 0);
        assertEq(IERC20(token).balanceOf(address(factory)), 0);
        assertEq(whype.balanceOf(address(factory)), 0);
        // Opens at the curve's last price (quote per token).
        (uint160 sqrtP,,,) = pm.getSlot0(l.poolId);
        uint256 curvePriceX = Math.mulDiv(s.q, 1e36, s.t);
        uint256 poolPriceX = token < Elysium.WHYPE
            ? Math.mulDiv(uint256(sqrtP) * uint256(sqrtP), 1e36, 1 << 192)
            : Math.mulDiv(1e36, 1 << 192, uint256(sqrtP) * uint256(sqrtP));
        assertApproxEqRel(poolPriceX, curvePriceX, 1e10, "no price jump at graduation");
        assertApproxEqRel(Math.mulDiv(lpQ, 1e36, lpT), curvePriceX, 1e10);

        // The curve is closed; trading continues in the pool with the same fees.
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        vm.expectRevert(BondingCurve.NotTrading.selector);
        bonding.buy{value: 1 ether}(token, 0, 0, block.timestamp);
        _fundWhype(carol(), 1 ether);
        uint256 f0 = _fees(l.poolId);
        _swap(carol(), id, true, -1 ether);
        assertGt(IERC20(token).balanceOf(carol()), 0);
        assertEq(_fees(l.poolId) - f0, 1 ether * 200 / 10_000, "pool buys pay the same tier to the hook");
        // And holders can sell into the pool.
        _swap(alice, id, false, -int256(IERC20(token).balanceOf(alice) / 2));
    }

    function carol() internal returns (address) {
        return makeAddr("carol");
    }

    /// If graduation fails inside the buy, the buy still settles and anyone can graduate afterwards.
    function test_graduationFallback_pendingThenPermissionless() public {
        (uint256 id, address token) = _launchBonding(_bondingParams());
        vm.mockCallRevert(
            address(factory), abi.encodeWithSelector(FairLaunchFactory.graduateBonding.selector), "forced"
        );
        uint256 out = _buy(bob, token, 1_000 ether);
        assertGt(out, 0);
        assertEq(bonding.saleOf(token).state, bonding.PENDING());
        assertEq(IERC20(token).balanceOf(bob), out, "the buy settled");
        // Nobody can trade the curve while it waits; nothing is lost.
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        vm.expectRevert(BondingCurve.NotTrading.selector);
        bonding.buy{value: 1 ether}(token, 0, 0, block.timestamp);
        _assertBooks(token);
        vm.clearMockedCalls();
        vm.prank(eve); // anyone
        bonding.graduate(token);
        assertEq(bonding.saleOf(token).state, bonding.GRADUATED());
        assertGt(factory.getLaunch(id).positionId, 0);
        vm.expectRevert(BondingCurve.NotPending.selector);
        bonding.graduate(token);
    }

    /// The graduating buy with any gas limit: it reverts whole, or settles with the launch graduated or pending, and a
    /// pending launch always graduates afterwards. Also measures the graduating buy against the block gas limit.
    function test_graduatingBuy_anyGas_neverStuck() public {
        (, address token) = _launchBonding(_bondingParams());
        vm.deal(bob, 2_000 ether);
        uint256 g = gasleft();
        uint256 snap = vm.snapshotState();
        vm.prank(bob);
        bonding.buy{value: 1_000 ether}(token, 0, 0, block.timestamp);
        uint256 full = g - gasleft();
        // With --isolate the buy runs as its own transaction (cold storage): the figure a real graduating buy pays.
        emit log_named_uint("graduating buy gas (last call)", vm.lastCallGas().gasTotalUsed);
        emit log_named_uint("graduating buy gas (warm fork)", full);
        emit log_named_uint("block gas limit", block.gaslimit);
        assertLt(full, block.gaslimit, "fits a block");
        assertLt(full, 3_000_000);
        assertEq(bonding.saleOf(token).state, bonding.GRADUATED());

        uint256 pendings;
        for (uint256 gasLimit = 150_000; gasLimit < full + 200_000; gasLimit += 25_000) {
            vm.revertToState(snap);
            snap = vm.snapshotState();
            vm.prank(bob);
            try bonding.buy{value: 1_000 ether, gas: gasLimit}(token, 0, 0, block.timestamp) {
                uint8 state = bonding.saleOf(token).state;
                assertTrue(
                    state == bonding.GRADUATED() || state == bonding.PENDING(), "settled buy leaves no stuck curve"
                );
                if (state == bonding.PENDING()) {
                    ++pendings;
                    bonding.graduate(token);
                    assertEq(bonding.saleOf(token).state, bonding.GRADUATED());
                }
            } catch {
                assertEq(bonding.saleOf(token).state, bonding.TRADING(), "a failed buy changes nothing");
            }
        }
        emit log_named_uint("gas limits that left graduation pending", pendings);
    }

    // ───────────── owner repricing: update cooldown + creator start-market-cap bounds ─────────────

    function test_refCooldown_boundaries() public {
        uint256 cd = factory.REF_COOLDOWN();
        assertEq(cd, 24 hours);
        vm.startPrank(owner);
        // Same block, then one second short of the cooldown: refused.
        vm.expectRevert(FairLaunchFactory.RefCooldown.selector);
        factory.setRefStartMcap(REF);
        skip(cd - 1);
        vm.expectRevert(FairLaunchFactory.RefCooldown.selector);
        factory.setRefStartMcap(REF * 2);
        // Exactly at the cooldown: allowed, and the cooldown restarts from this update.
        skip(1);
        factory.setRefStartMcap(REF * 2);
        assertEq(factory.refUpdatedAt(), block.timestamp);
        vm.expectRevert(FairLaunchFactory.RefCooldown.selector);
        factory.setRefStartMcap(REF);
        // A refused update changes nothing.
        assertEq(factory.refStartMcap(), REF * 2);
        // Refreshing to the same value is an update too: it keeps the reference fresh, once per cooldown.
        skip(cd);
        factory.setRefStartMcap(REF * 2);
        vm.stopPrank();
    }

    /// The attack: chained 2x updates in one block to push the start market cap to the floor. Only the first lands.
    function test_refUpdates_sameBlockChain_refused() public {
        skip(factory.REF_COOLDOWN());
        vm.startPrank(owner);
        factory.setRefStartMcap(REF / 2);
        for (uint256 i; i < 5; ++i) {
            vm.expectRevert(FairLaunchFactory.RefCooldown.selector);
            factory.setRefStartMcap(REF / (4 << i));
        }
        vm.stopPrank();
        assertEq(factory.refStartMcap(), REF / 2);
        // The fastest possible descent is one halving per day: 1e24 to the 1e16 floor takes 27 days, not one block.
    }

    function test_firstRefSet_hasNoCooldown() public {
        vm.store(address(factory), bytes32(_refSlot()), 0); // a fresh factory: never set
        vm.prank(owner);
        factory.setRefStartMcap(REF / 4); // not bound by the 2x rule or the cooldown either: there is no previous value
        assertEq(factory.refStartMcap(), REF / 4);
    }

    /// The reference must stay fresh (7 days) yet can only move once a day: both hold together.
    function test_refreshWithinMaxAge_isAlwaysPossible() public {
        vm.startPrank(owner);
        for (uint256 i; i < 4; ++i) {
            skip(factory.REF_MAX_AGE());
            factory.setRefStartMcap(REF);
        }
        vm.stopPrank();
        _launchBonding(_bondingParams());
        skip(factory.REF_MAX_AGE() + 1);
        vm.expectRevert(FairLaunchFactory.StaleRef.selector);
        _launchBonding(_bondingParams());
    }

    function test_creatorBounds_enforced() public {
        FairLaunchFactory.LaunchParams memory p = _bondingParams();
        uint256 n = factory.launchCount();
        vm.startPrank(creator);
        vm.expectRevert(FairLaunchFactory.RefOutOfBounds.selector);
        factory.launchBonding(p, REF + 1, REF * 2); // reference below the creator's minimum
        vm.expectRevert(FairLaunchFactory.RefOutOfBounds.selector);
        factory.launchBonding(p, REF / 2, REF - 1); // above the maximum
        vm.expectRevert(FairLaunchFactory.RefOutOfBounds.selector);
        factory.launchBonding(p, REF + 1, REF - 1); // an empty range accepts nothing
        vm.expectRevert(FairLaunchFactory.RefOutOfBounds.selector);
        factory.launchBonding(p, 0, 0);
        assertEq(factory.launchCount(), n); // nothing launched
        // Inclusive at both ends, and a wider range is the creator's choice.
        factory.launchBonding(p, REF, REF);
        factory.launchBonding(p, REF, type(uint256).max);
        factory.launchBonding(p, 0, REF);
        vm.stopPrank();
        assertEq(factory.launchCount(), n + 3);
    }

    /// A stale reference is refused even when the creator's bounds accept its value.
    function test_creatorBounds_doNotOverrideStaleness() public {
        skip(factory.REF_MAX_AGE() + 1);
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.StaleRef.selector);
        factory.launchBonding(_bondingParams(), 0, type(uint256).max);
    }

    /// The front-run: the creator signs at the reference it saw; the owner reprices first. The launch reverts whole,
    /// the creator's launch buy included, so no token opens at the new price.
    function test_frontRun_ownerReprice_revertsTheLaunch() public {
        skip(factory.REF_COOLDOWN());
        FairLaunchFactory.LaunchParams memory p = _bondingParams();
        uint256 n = factory.launchCount();
        vm.deal(creator, 10 ether);
        uint256 hype0 = creator.balance;
        // Front-run: the owner halves the reference (the most one update can do).
        vm.prank(owner);
        factory.setRefStartMcap(REF / 2);
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.RefOutOfBounds.selector);
        factory.launchBonding{value: 1 ether}(p, REF, REF);
        assertEq(factory.launchCount(), n);
        assertEq(creator.balance, hype0);
        // A creator who signed at the halved value is protected the same way when the owner raises it again.
        skip(factory.REF_COOLDOWN());
        vm.prank(owner);
        factory.setRefStartMcap(REF);
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.RefOutOfBounds.selector);
        factory.launchBonding{value: 1 ether}(p, REF / 2, REF / 2);
        assertEq(factory.launchCount(), n);
        // Signed at the current reference, it launches, and the curve opens exactly there.
        vm.prank(creator);
        (, address token,) = factory.launchBonding{value: 1 ether}(p, REF, REF);
        assertEq(bonding.saleOf(token).curve.q0, B.init(SUPPLY, REF).q0);
        _assertBooks(token);
    }

    function testFuzz_creatorBounds(uint256 lo, uint256 hi) public {
        FairLaunchFactory.LaunchParams memory p = _bondingParams();
        bool ok = lo <= REF && REF <= hi;
        vm.prank(creator);
        if (!ok) vm.expectRevert(FairLaunchFactory.RefOutOfBounds.selector);
        factory.launchBonding(p, lo, hi);
    }

    /// Graduation rounding, end to end: at any start market cap the factory accepts, after any buy and sell, the
    /// graduating buy opens and locks the pool. Nothing is left pending. (The pure fuzz in GraduationRounding.t.sol
    /// covers the mint arithmetic over 20,000 cases; this runs the real contracts.)
    /// forge-config: default.fuzz.runs = 24
    function testFuzz_graduation_anyStartMcap_neverStuck(uint256 startMcap, uint256 pre, uint256 back) public {
        startMcap = bound(startMcap, factory.MIN_REF_START_MCAP(), factory.MAX_REF_START_MCAP());
        vm.store(address(factory), bytes32(_refSlot()), bytes32(startMcap));
        vm.prank(creator);
        (uint256 id, address token,) = factory.launchBonding(_bondingParams(), startMcap, startMcap);
        B.Curve memory c = B.init(SUPPLY, startMcap);
        uint256 need = Math.mulDiv(c.q0, c.t0, c.tGrad, Math.Rounding.Ceil) - c.q0; // quote to reach graduation
        // Some trading first, which only ever rounds the reserves up.
        uint256 got = _buy(alice, token, bound(pre, 1e9, need / 2));
        back = bound(back, 0, got);
        if (back != 0) _sell(alice, token, back, true);
        _buy(bob, token, need * 2); // fees included, the rest refunded
        assertEq(bonding.saleOf(token).state, bonding.GRADUATED());
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        assertGt(l.positionId, 0);
        assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity);
        assertEq(bonding.totalReserves(), 0);
        assertEq(whype.balanceOf(address(factory)), 0);
    }

    /// Tokens and WHYPE anyone sends the factory before graduation can't block it, on the graduating buy or on a later
    /// permissionless graduate: extra tokens are burned with the dust, extra WHYPE goes to the protocol vault, and the
    /// pool gets what the curve put in.
    /// forge-config: default.fuzz.runs = 16
    function testFuzz_donationsToTheFactory_neverBlockGraduation(uint256 tokens, uint256 wh, bool pending) public {
        (uint256 id, address token) = _launchBonding(_bondingParams());
        uint256 got = _buy(alice, token, 50 ether);
        tokens = bound(tokens, 0, got);
        wh = bound(wh, 0, 10_000 ether);
        vm.deal(alice, wh);
        vm.startPrank(alice);
        IERC20(token).transfer(address(factory), tokens);
        IWHYPE(address(whype)).deposit{value: wh}();
        whype.transfer(address(factory), wh);
        vm.stopPrank();
        uint256 vault0 = whype.balanceOf(address(feeVault));

        if (pending) {
            vm.mockCallRevert(
                address(factory), abi.encodeWithSelector(FairLaunchFactory.graduateBonding.selector), "forced"
            );
        }
        _buy(bob, token, 2_000 ether);
        if (pending) {
            assertEq(bonding.saleOf(token).state, bonding.PENDING());
            vm.clearMockedCalls();
            vm.prank(eve);
            bonding.graduate(token);
        }
        assertEq(bonding.saleOf(token).state, bonding.GRADUATED());
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity);
        assertEq(bonding.totalReserves(), 0);
        assertEq(whype.balanceOf(address(factory)), 0, "factory keeps no WHYPE");
        assertEq(IERC20(token).balanceOf(address(factory)), 0, "factory keeps no tokens");
        assertGe(l.burnedDust, tokens, "donated tokens are burned");
        assertGe(whype.balanceOf(address(feeVault)) - vault0, wh, "donated WHYPE goes to the vault");
    }

    /// The donations that froze graduation before balances were measured: more tokens than the mint leaves, more WHYPE
    /// than it takes.
    function test_donationsToTheFactory_extremes() public {
        testFuzz_donationsToTheFactory_neverBlockGraduation(type(uint256).max, 0, false);
        testFuzz_donationsToTheFactory_neverBlockGraduation(0, type(uint256).max, true);
    }

    /// Two curves side by side, with donations to the factory: one graduating takes only its own reserve, and the other
    /// keeps trading both ways and graduates in turn. Both positions end in the permanent locker.
    function test_twoCurves_isolated_bothLocked() public {
        (uint256 idA, address a) = _launchBonding(_bondingParams());
        (uint256 idB, address b) = _launchBonding(_bondingParams());
        _buy(alice, a, 10 ether);
        uint256 r0 = bonding.totalReserves();
        uint256 gotB = _buy(alice, b, 30 ether);
        uint256 reserveB = bonding.totalReserves() - r0;
        vm.prank(alice);
        IERC20(b).transfer(address(factory), gotB / 10);
        _fundWhype(eve, 5 ether);
        vm.prank(eve);
        whype.transfer(address(factory), 5 ether);
        BondingCurve.Sale memory b0 = bonding.saleOf(b);

        _buy(bob, a, 2_000 ether);
        assertEq(bonding.saleOf(a).state, bonding.GRADUATED());
        BondingCurve.Sale memory b1 = bonding.saleOf(b);
        assertEq(b1.state, bonding.TRADING());
        assertEq(b1.q, b0.q, "B's curve untouched");
        assertEq(b1.t, b0.t, "B's curve untouched");
        assertEq(bonding.totalReserves(), reserveB, "only B's reserve is left");
        _assertBooks(b);
        _sell(alice, b, gotB / 2, true);
        _assertBooks(b);
        _buy(bob, b, 2_000 ether);
        assertEq(bonding.saleOf(b).state, bonding.GRADUATED());
        assertEq(bonding.totalReserves(), 0);
        uint256[2] memory ids = [idA, idB];
        for (uint256 i; i < 2; ++i) {
            FairLaunchFactory.Launch memory l = factory.getLaunch(ids[i]);
            assertEq(IERC721(address(posm)).ownerOf(l.positionId), address(locker), "locked forever");
            assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity);
        }
    }

    /// A dust donation on the pending path.
    function test_donationsToTheFactory_oneWeiWhype_pending() public {
        testFuzz_donationsToTheFactory_neverBlockGraduation(0, 1, true);
    }

    /// The creator's launch buy goes through the curve, with the same 10% cap and lock as Direct.
    function test_creatorBuy_throughTheCurve_cappedAndLocked() public {
        FairLaunchFactory.LaunchParams memory p = _bondingParams();
        p.lockBps = 5_000;
        p.lockDuration = 30 days;
        vm.deal(creator, 100 ether);
        vm.prank(creator);
        (uint256 id, address token, uint256 bought) = factory.launchBonding{value: 1 ether}(p, REF, REF);
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        assertEq(l.initialBuyTokens, bought);
        assertEq(l.lockedTokens, bought / 2);
        assertEq(IERC20(token).balanceOf(creator), bought - bought / 2);
        assertEq(IERC20(token).balanceOf(address(factory.vault())), bought / 2);
        _assertBooks(token);
        // Over 10% of supply: refused whole.
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.BuyTooLarge.selector);
        factory.launchBonding{value: 20 ether}(_bondingParams(), REF, REF);
    }

    /// A GitHub recipient on a bonding launch: its share of curve fees is booked exactly as for pool fees.
    function test_githubShare_onCurveFees() public {
        FairLaunchFactory.LaunchParams memory p = _bondingParams();
        p.rewardBps = 0;
        p.shareKind = 1;
        p.shareSocialId = 12345;
        p.shareBps = 10_000;
        (uint256 id, address token) = _launchBonding(p);
        PoolId pid = factory.getLaunch(id).poolId;
        _buy(alice, token, 5 ether);
        uint256 fee = 5 ether * 200 / 10_000;
        uint256 protocol = fee * 40 / 200;
        assertEq(hook.pendingShareFees(pid), fee - protocol, "all of the creator side to the GitHub account");
    }

    /// Direct launches are untouched by Dual Launch.
    function test_directLaunch_unchanged() public {
        (uint256 id,) = _launch(_params(Elysium.WHYPE));
        FairLaunchFactory.Launch memory l = factory.getLaunch(id);
        assertFalse(l.bonding);
        assertTrue(l.pureFair);
        assertGt(l.positionId, 0);
        assertEq(IERC721(address(posm)).ownerOf(l.positionId), address(locker));
    }

    function _curve(address token) internal view returns (uint256 q0, uint256 t0, uint256 tGrad) {
        BondingCurve.Sale memory s = bonding.saleOf(token);
        return (s.curve.q0, s.curve.t0, s.curve.tGrad);
    }

    function testFuzz_buyThenSell_neverProfits_feesBooked(uint256 pre, uint256 amount) public {
        (uint256 id, address token) = _launchBonding(_bondingParams());
        PoolId pid = factory.getLaunch(id).poolId;
        pre = bound(pre, 0, 80 ether);
        if (pre != 0) _buy(bob, token, pre);
        amount = bound(amount, 1e9, 60 ether);
        if (bonding.saleOf(token).state != bonding.TRADING()) return;
        uint256 f0 = _fees(pid);
        uint256 out = _buy(alice, token, amount);
        if (bonding.saleOf(token).state != bonding.TRADING()) return;
        uint256 back = _sell(alice, token, out, true);
        assertLe(back, amount, "never profits");
        assertGe(_fees(pid) - f0, amount * 200 / 10_000, "at least the buy fee was booked");
        _assertBooks(token);
    }
}

/// Random buys and sells, native and WHYPE, from several traders on one bonding launch, through graduation.
contract BondingHandler is Test {
    BondingCurve public immutable bonding;
    address public immutable token;
    IERC20 immutable whype;
    address[3] traders = [address(0xA11CE), address(0xB0B), address(0xCA401)];
    uint256 public calls;

    constructor(BondingCurve b, address t) {
        bonding = b;
        token = t;
        whype = IERC20(b.whype());
    }

    function buy(uint256 who, uint256 amount, bool native) external {
        if (bonding.saleOf(token).state != bonding.TRADING()) return;
        address a = traders[who % 3];
        amount = bound(amount, 1e12, 8 ether);
        vm.deal(a, amount);
        vm.startPrank(a);
        if (native) {
            bonding.buy{value: amount}(token, 0, 0, block.timestamp);
        } else {
            IWHYPE(address(whype)).deposit{value: amount}();
            whype.approve(address(bonding), amount);
            bonding.buy(token, amount, 0, block.timestamp);
        }
        vm.stopPrank();
        calls++;
    }

    function sell(uint256 who, uint256 amount, bool unwrap) external {
        if (bonding.saleOf(token).state != bonding.TRADING()) return;
        address a = traders[who % 3];
        uint256 bal = IERC20(token).balanceOf(a);
        if (bal == 0) return;
        amount = bound(amount, 1, bal);
        vm.startPrank(a);
        IERC20(token).approve(address(bonding), amount);
        bonding.sell(token, amount, 0, block.timestamp, unwrap);
        vm.stopPrank();
        calls++;
    }
}

contract BondingInvariantForkTest is BondingBase {
    BondingHandler handler;
    address token;
    uint256 k0;

    function setUp() public override {
        super.setUp();
        (, token) = _launchBonding(_bondingParams());
        handler = new BondingHandler(bonding, token);
        BondingCurve.Sale memory s = bonding.saleOf(token);
        k0 = s.q * s.t;
        targetContract(address(handler));
    }

    function afterInvariant() public view {
        assertGe(handler.calls(), 10, "the run traded");
    }

    /// forge-config: default.invariant.runs = 24
    /// forge-config: default.invariant.depth = 40
    function invariant_reservesSeparateAndSolvent() public view {
        BondingCurve.Sale memory s = bonding.saleOf(token);
        if (s.state == bonding.GRADUATED()) {
            assertEq(bonding.totalReserves(), 0);
            assertEq(IERC20(token).balanceOf(address(bonding)), 0);
            return;
        }
        assertEq(s.state, bonding.TRADING(), "never pending without a forced failure");
        assertEq(bonding.totalReserves(), s.q - s.curve.q0, "reserves = real quote on the curve");
        assertEq(whype.balanceOf(address(bonding)), bonding.totalReserves(), "fees never stay with the reserves");
        assertGe(s.q * s.t, k0, "q*t never falls");
        _assertBooks(token);
    }
}
