// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ForkBase} from "./Base.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {FairLaunchHook} from "../src/FairLaunchHook.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {Elysium} from "../src/Elysium.sol";

/// Tries to reach the protocol's claims from inside an unlock it controls.
contract ClaimThief is IUnlockCallback {
    IPoolManager immutable pm;
    FairLaunchHook immutable hook;

    constructor(IPoolManager pm_, FairLaunchHook hook_) {
        pm = pm_;
        hook = hook_;
    }

    function steal() external {
        pm.unlock("");
    }

    function unlockCallback(bytes calldata) external returns (bytes memory) {
        hook.sweepProtocol(); // nested unlock: must revert
        return "";
    }
}

/// Adversarial review of PR #12: who can move the protocol's money, whether donations or nested calls break the
/// accounting, and what a sweep does to the next trader's gas.
contract ProtocolFeeAdversarialTest is ForkBase {
    address constant WHYPE = Elysium.WHYPE;

    function _trade(uint256 id, LaunchToken t) internal {
        _fundWhype(alice, 4 ether);
        _swap(alice, id, true, -4 ether);
        _swap(alice, id, false, -int256(t.balanceOf(alice) / 2));
    }

    /// Only the PoolManager may call unlockCallback, and an outside unlock cannot nest a sweep.
    function test_treasuryAccess_noDirectOrNestedPath() public {
        (uint256 id, LaunchToken t) = _launch(_params(WHYPE));
        _trade(id, t);
        uint256 owed = hook.pendingProtocol();

        vm.prank(eve);
        vm.expectRevert(FairLaunchHook.OnlyPoolManager.selector);
        hook.unlockCallback(abi.encode(Currency.wrap(WHYPE), owed, eve));

        ClaimThief thief = new ClaimThief(pm, hook);
        vm.expectRevert(); // AlreadyUnlocked from the PoolManager
        thief.steal();

        assertEq(hook.pendingProtocol(), owed, "nothing moved");
        assertEq(hook.sweepProtocol(), owed - 1);
        assertEq(IERC20(WHYPE).balanceOf(address(feeVault)), owed - 1);
        assertEq(IERC20(WHYPE).balanceOf(eve), 0);
    }

    /// Claims or WHYPE pushed at the hook can't inflate a payout or block one; they just stay put.
    function test_donationsNeitherInflateNorBlockPayouts() public {
        (uint256 id, LaunchToken t) = _launch(_params(WHYPE));
        PoolId pid = factory.getLaunch(id).poolId;
        _trade(id, t);
        uint256 owedP = hook.pendingProtocol();
        uint256 owedC = hook.pendingFees(pid);

        // Donate raw WHYPE to the hook. (Donated ERC-6909 claims behave the same: every payout burns an exact amount.)
        _fundWhype(eve, 2 ether);
        vm.prank(eve);
        IERC20(WHYPE).transfer(address(hook), 1 ether);

        assertEq(hook.sweepProtocol(), owedP - 1, "sweep pays only what was owed (less the kept wei)");
        (uint256 toR, uint256 toH,) = hook.distribute(pid);
        assertEq(toR + toH, owedC - 1);
        assertEq(IERC20(WHYPE).balanceOf(address(feeVault)), owedP - 1);
        assertEq(IERC20(WHYPE).balanceOf(address(hook)), 1 ether, "the donation stays stranded, no one gains");
    }

    /// Exact-in and exact-out on both sides at every tier: the protocol takes 0.4% of the gross quote, never more than
    /// the fee, and the trader never pays more than the tier.
    /// forge-config: default.fuzz.runs = 256
    function testFuzz_protocolNeverExceedsTierOrRate(uint8 tier, uint8 mode, uint256 amount) public {
        uint16 bps = [uint16(100), 200, 300, 500][tier % 4];
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.buyFeeBps = bps;
        p.sellFeeBps = bps;
        (uint256 id, LaunchToken t) = _launch(p);
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 30 ether);
        _swap(alice, id, true, -20 ether);
        bool buy = mode % 2 == 0;
        bool exactIn = (mode >> 1) % 2 == 0;
        if (buy) amount = exactIn ? bound(amount, 1, 5 ether) : bound(amount, 1, 20_000_000 ether);
        else amount = exactIn ? bound(amount, 1, t.balanceOf(alice)) : bound(amount, 1, 2 ether);
        uint256 p0 = hook.pendingProtocol();
        uint256 c0 = hook.pendingFees(pid);
        uint256 w0 = IERC20(WHYPE).balanceOf(alice);
        _swap(alice, id, buy, exactIn ? -int256(amount) : int256(amount));
        uint256 protocol = hook.pendingProtocol() - p0;
        uint256 fee = protocol + hook.pendingFees(pid) - c0;
        uint256 w1 = IERC20(WHYPE).balanceOf(alice);
        uint256 gross = buy ? w0 - w1 : (w1 - w0) + fee;
        assertLe(protocol, fee);
        assertLe(fee * 10_000, gross * bps + 10_000, "never above the tier (1 wei rounding)");
        assertLe(protocol * 10_000, gross * 40 + 10_000, "never above 0.4% (1 wei rounding)");
        if (gross > 1e6) assertGe(protocol * 10_000 + 3 * 10_000, gross * 40, "never meaningfully below 0.4%");
    }

    /// Review finding A (fixed): a payout used to reset its slot to zero, so the next fee-paying swap paid a fresh
    /// storage write: +17k gas after a sweep, +68k after a sweep and a distribute, over an estimate made before them.
    /// Payouts now keep 1 wei, so a swap costs the same before and after them.
    function test_gas_payoutsDoNotMakeTheNextSwapDearer() public {
        (uint256 id, LaunchToken t) = _launch(_params(WHYPE));
        PoolId pid = factory.getLaunch(id).poolId;
        _trade(id, t);
        _fundWhype(bob, 2 ether);
        PoolSwapTest.TestSettings memory s = PoolSwapTest.TestSettings(false, false);
        PoolKey memory key = _key(id);
        bool zeroForOne = WHYPE < address(t);
        uint160 lim = zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1;
        vm.startPrank(bob);
        IERC20(WHYPE).approve(address(router), type(uint256).max);
        uint256 snap = vm.snapshotState();
        uint256 g = gasleft();
        router.swap(key, SwapParams(zeroForOne, -0.1 ether, lim), s, "");
        uint256 warm = g - gasleft();
        vm.revertToState(snap);
        vm.stopPrank();

        hook.sweepProtocol(); // anyone, e.g. a griefer, right before bob's transaction lands
        vm.startPrank(bob);
        snap = vm.snapshotState();
        g = gasleft();
        router.swap(key, SwapParams(zeroForOne, -0.1 ether, lim), s, "");
        uint256 afterSweep = g - gasleft();
        vm.revertToState(snap);
        vm.stopPrank();

        hook.distribute(pid);
        vm.startPrank(bob);
        g = gasleft();
        router.swap(key, SwapParams(zeroForOne, -0.1 ether, lim), s, "");
        uint256 afterBoth = g - gasleft();
        vm.stopPrank();

        emit log_named_uint("swap gas, pending balances non-zero", warm);
        emit log_named_uint("swap gas, after sweepProtocol", afterSweep);
        emit log_named_uint("swap gas, after sweep + distribute", afterBoth);
        assertLe(afterSweep, warm + 2_000, "a sweep no longer makes the next swap dearer");
        assertLe(afterBoth, warm + 2_000, "nor does a distribute");
    }
}

/// Random trading on two pools by several wallets, with distributions, claims, sweeps and time passing.
contract ProtocolFeeHandler is Test {
    PoolSwapTest router;
    FairLaunchHook hook;
    FairLaunchFactory factory;
    IPoolManager pm;
    PoolKey[2] keys;
    LaunchToken[2] tokens;
    PoolId[2] pids;
    uint16[2] buyBps;
    uint16[2] sellBps;
    address[3] users;
    address constant WHYPE = Elysium.WHYPE;

    uint256 public ghostProtocol; // every protocol wei ever charged
    uint256 public ghostSwept;
    uint256 public ghostTooHigh; // swaps whose protocol part exceeded 0.4% of gross (+1 wei)

    constructor(
        PoolSwapTest r,
        FairLaunchHook h,
        FairLaunchFactory f,
        IPoolManager m,
        PoolKey[2] memory k,
        LaunchToken[2] memory t,
        uint16[2] memory b,
        uint16[2] memory s,
        address[3] memory u
    ) {
        (router, hook, factory, pm, keys, tokens, buyBps, sellBps, users) = (r, h, f, m, k, t, b, s, u);
        for (uint256 i; i < 2; ++i) pids[i] = factory.getLaunch(i).poolId;
    }

    function _q(uint256 k) internal view returns (bool quoteIs0) {
        return Currency.unwrap(keys[k].currency0) == WHYPE;
    }

    function swap(uint256 seed, uint256 amount, bool buy) external {
        uint256 k = seed % 2;
        address u = users[(seed >> 1) % 3];
        bool zeroForOne = buy == _q(k);
        if (buy) {
            amount = bound(amount, 1e12, 2 ether);
        } else {
            uint256 bal = tokens[k].balanceOf(u);
            if (bal < 1e18) return;
            amount = bound(amount, 1e18, bal);
        }
        uint256 p0 = hook.pendingProtocol();
        uint256 w0 = IERC20(WHYPE).balanceOf(u);
        vm.startPrank(u);
        router.swap(
            keys[k],
            SwapParams(
                zeroForOne, -int256(amount), zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            ),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
        vm.stopPrank();
        uint256 protocol = hook.pendingProtocol() - p0;
        ghostProtocol += protocol;
        uint256 bps = buy ? buyBps[k] : sellBps[k];
        // gross: buyer paid; seller received + fee (fee = protocol * bps / 40, within a wei)
        uint256 w1 = IERC20(WHYPE).balanceOf(u);
        uint256 gross = buy ? w0 - w1 : (w1 - w0) + protocol * bps / 40;
        if (protocol * 10_000 > gross * 40 + 10_000) ghostTooHigh++;
    }

    function distribute(uint256 seed) external {
        hook.distribute(pids[seed % 2]);
    }

    function claim(uint256 seed) external {
        vm.prank(users[seed % 3]);
        tokens[(seed >> 2) % 2].claimRewards();
    }

    function sweep() external {
        ghostSwept += hook.sweepProtocol();
    }

    function wait(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 3 hours));
    }
}

contract ProtocolFeeInvariantTest is ForkBase {
    ProtocolFeeHandler h;

    function setUp() public override {
        super.setUp();
        FairLaunchFactory.LaunchParams memory p = _params(Elysium.WHYPE);
        (p.buyFeeBps, p.sellFeeBps, p.rewardBps) = (100, 500, 5_000);
        (, LaunchToken a) = _launch(p);
        (p.buyFeeBps, p.sellFeeBps, p.rewardBps, p.shareBps, p.shareRecipient) =
        (300, 200, 7_000, 3_000, makeAddr("partner"));
        (, LaunchToken b) = _launch(p);
        address[3] memory u = [alice, bob, eve];
        h = new ProtocolFeeHandler(
            router, hook, factory, pm, [_key(0), _key(1)], [a, b], [uint16(100), 300], [uint16(500), 200], u
        );
        for (uint256 i; i < 3; ++i) {
            _fundWhype(u[i], 40 ether);
            vm.startPrank(u[i]);
            IERC20(Elysium.WHYPE).approve(address(router), type(uint256).max);
            a.approve(address(router), type(uint256).max);
            b.approve(address(router), type(uint256).max);
            vm.stopPrank();
        }
        targetContract(address(h));
    }

    /// forge-config: default.invariant.runs = 8
    /// forge-config: default.invariant.depth = 30
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_claimsEqualOwed() public view {
        assertEq(
            pm.balanceOf(address(hook), uint256(uint160(Elysium.WHYPE))),
            hook.pendingFees(factory.getLaunch(0).poolId) + hook.pendingFees(factory.getLaunch(1).poolId)
                + hook.pendingProtocol()
        );
    }

    /// forge-config: default.invariant.runs = 8
    /// forge-config: default.invariant.depth = 30
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_treasuryGetsExactlyTheProtocolPart() public view {
        assertEq(h.ghostProtocol(), h.ghostSwept() + hook.pendingProtocol());
        assertEq(IERC20(Elysium.WHYPE).balanceOf(address(feeVault)), h.ghostSwept());
        assertEq(h.ghostTooHigh(), 0);
    }
}
