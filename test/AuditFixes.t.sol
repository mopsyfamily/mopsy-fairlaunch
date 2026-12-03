// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {VestingVault} from "../src/VestingVault.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

/// M-01 attacker: inside one unlock, borrows most of the PoolManager's launch-token reserves (excluded from rewards,
/// so they become eligible in its hands), buys (paying the hook fee), repays, settles. Found by an independent review.
contract FlashHolder is IUnlockCallback {
    IPoolManager immutable pm;
    PoolKey key;
    address token;
    address quote;

    constructor(IPoolManager p) {
        pm = p;
    }

    function run(PoolKey memory k, address t, address q, uint256 flash, int256 amt) external {
        key = k;
        token = t;
        quote = q;
        pm.unlock(abi.encode(flash, amt));
    }

    function claim() external returns (uint256) {
        return LaunchToken(token).claimRewards();
    }

    function unlockCallback(bytes calldata d) external returns (bytes memory) {
        (uint256 flash, int256 amt) = abi.decode(d, (uint256, int256));
        if (flash != 0) pm.take(Currency.wrap(token), address(this), flash);
        bool zfo = Currency.unwrap(key.currency0) == quote; // buy: quote in
        BalanceDelta bd =
            pm.swap(key, SwapParams(zfo, amt, zfo ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1), "");
        if (flash != 0) {
            pm.sync(Currency.wrap(token));
            IERC20(token).transfer(address(pm), flash);
            pm.settle();
        }
        int128 dq = zfo ? bd.amount0() : bd.amount1();
        int128 dt = zfo ? bd.amount1() : bd.amount0();
        pm.sync(Currency.wrap(quote));
        IERC20(quote).transfer(address(pm), uint128(-dq));
        pm.settle();
        pm.take(Currency.wrap(token), address(this), uint128(dt));
        return "";
    }
}

/// Takes tokens the vault releases straight into the PoolManager: sync, permissionless release, settle, take.
contract VaultSkimmer is IUnlockCallback {
    IPoolManager immutable pm;
    VestingVault immutable vault;

    constructor(IPoolManager pm_, VestingVault vault_) {
        pm = pm_;
        vault = vault_;
    }

    function run(address token, uint256 sid) external {
        pm.unlock(abi.encode(token, sid));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        (address token, uint256 sid) = abi.decode(data, (address, uint256));
        pm.sync(Currency.wrap(token));
        uint256 got = vault.release(sid);
        pm.settle();
        pm.take(Currency.wrap(token), address(this), got);
        return "";
    }
}

/// Regression tests for the 2026-11-30 focused audit.
contract AuditFixesForkTest is ForkBase {
    address constant WHYPE = 0xbA876237B0F021A6c6D852d6c26E107997cC5E81;

    function _infrastructure() internal view returns (address[8] memory a) {
        a = [
            address(pm),
            address(posm),
            address(factory.permit2()),
            address(hook),
            address(factory.locker()),
            address(factory.vault()),
            address(factory),
            factory.DEAD()
        ];
    }

    /// L-01: an allocation to the PoolManager was released (permissionless) inside an attacker's unlock and
    /// credited to the attacker by sync/settle. Every infrastructure address is now refused as a beneficiary.
    function test_L01_allocationToInfrastructureRefused() public {
        address[8] memory infra = _infrastructure();
        for (uint256 i; i < infra.length; ++i) {
            FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
            p.allocations = new FairLaunchFactory.Allocation[](1);
            p.allocations[0] = FairLaunchFactory.Allocation(infra[i], 1_000, 1 days, 0);
            vm.prank(creator);
            vm.expectRevert(FairLaunchFactory.BadAllocations.selector);
            factory.launch(p);
        }
    }

    /// L-01: fees sent to infrastructure are stranded (or skimmable from the PoolManager). Refused as recipient.
    function test_L01_feeRecipientInfrastructureRefused() public {
        address[8] memory infra = _infrastructure();
        for (uint256 i; i < infra.length; ++i) {
            FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
            p.feeRecipient = infra[i];
            vm.prank(creator);
            vm.expectRevert(FairLaunchFactory.BadRecipient.selector);
            factory.launch(p);
        }
    }

    /// The original exploit path, now closed at launch time.
    function test_L01_poolManagerSkimPathClosed() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.allocations = new FairLaunchFactory.Allocation[](1);
        p.allocations[0] = FairLaunchFactory.Allocation(address(pm), 1_000, 1 days, 0);
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactory.BadAllocations.selector);
        factory.launch(p);
        // An ordinary beneficiary is unaffected, and the skim cannot divert its release.
        p.allocations[0] = FairLaunchFactory.Allocation(treasury, 1_000, 1 days, 0);
        (, LaunchToken t) = _launch(p);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        VaultSkimmer s = new VaultSkimmer(pm, factory.vault());
        vm.prank(eve);
        vm.expectRevert(); // release goes to the treasury, so settle credits nothing and take underflows
        s.run(address(t), 0);
        factory.vault().release(0);
        assertEq(IERC20(address(t)).balanceOf(treasury), SUPPLY / 10);
    }

    /// M-01: before the fix the attacker got back 90.5% of the hook fee it paid (all of it was holder share).
    /// Now no holder credit is given while a PoolManager delta is open: the share goes to the fee recipient,
    /// existing holders' accrued rewards are untouched and the attacker gets nothing back.
    function test_M01_flashBorrowedReservesEarnNoRebate() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.rewardBps = 10_000;
        p.buyFeeBps = 500;
        (uint256 id, LaunchToken t) = _launch(p);
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 2 ether);
        _swap(alice, id, true, -1 ether);
        _swap(alice, id, true, -0.5 ether); // alice holds now, so this fee is streamed to her
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        uint256 aliceBefore = t.claimable(alice);
        assertGt(aliceBefore, 0, "ordinary swaps still credit holders");

        // The same 100 WHYPE buy, once plain and once wrapped in a borrow of 90% of the pool's tokens. The buyer then
        // holds what it bought, so it earns its time-weighted share of the stream either way; the borrow must add
        // nothing. (Streaming, the fix for the Phase 8 finding, replaced the open-delta guard: the holder share is
        // credited on every route, and a zero-time balance earns none of it.)
        uint256 snap = vm.snapshotState();
        (uint256 plainGain, uint256 plainAlice,) = _m01Trade(id, t, 0);
        vm.revertToState(snap);
        uint256 flash = t.balanceOf(address(pm)) * 9 / 10;
        (uint256 flashGain, uint256 flashAlice, uint256 fee) = _m01Trade(id, t, flash);
        assertEq(fee, 4.6 ether, "5% hook fee charged in full: 4.6% creator side here, 0.4% protocol");
        assertApproxEqAbs(flashGain, plainGain, 10, "the borrow adds nothing to the buyer's rewards");
        assertApproxEqAbs(flashAlice, plainAlice, 10, "existing holders lose nothing to the borrow");
        assertGt(flashAlice, aliceBefore, "existing holders keep earning from the new fee");
        PoolId pid2 = pid;
        uint256 f0 = hook.pendingFees(pid2);
        uint256 h0 = hook.pendingHolderFees(pid2);
        uint256 r0 = IERC20(WHYPE).balanceOf(feeRecipient);
        hook.distribute(pid2);
        assertEq(
            IERC20(WHYPE).balanceOf(feeRecipient) - r0, f0 - h0 - 1, "recipient gets only its own part (1 wei kept)"
        );
    }

    /// A 100 WHYPE buy by a fresh contract, optionally borrowing `flash` tokens from the PoolManager around it; then
    /// the stream runs out. Returns what the buyer and alice can claim, and the fee charged.
    function _m01Trade(uint256 id, LaunchToken t, uint256 flash)
        internal
        returns (uint256 buyer, uint256 aliceNow, uint256 fee)
    {
        PoolId pid = factory.getLaunch(id).poolId;
        FlashHolder fh = new FlashHolder(pm);
        _fundWhype(address(fh), 100 ether);
        uint256 f0 = hook.pendingFees(pid);
        uint256 h0 = hook.pendingHolderFees(pid);
        fh.run(_key(id), address(t), WHYPE, flash, -100 ether);
        fee = hook.pendingFees(pid) - f0;
        assertEq(hook.pendingHolderFees(pid) - h0, fee, "holder share goes to the stream");
        vm.warp(vm.getBlockTimestamp() + t.REWARD_DURATION());
        buyer = t.claimable(address(fh));
        aliceNow = t.claimable(alice);
    }

    /// L-02: exact-output swaps were charged bps of the net amount (4.76% at a 5% fee). Every mode now pays bps of
    /// the trader's gross quote amount.
    function test_L02_exactOutPaysTheFullRate() public {
        FairLaunchFactory.LaunchParams memory p = _params(WHYPE);
        p.buyFeeBps = 500;
        p.sellFeeBps = 500;
        (uint256 id, LaunchToken t) = _launch(p);
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 100 ether);

        uint256 f0 = _fees(pid);
        uint256 q0 = IERC20(WHYPE).balanceOf(alice);
        _swap(alice, id, true, int256(1_000_000 ether)); // exact-out buy
        uint256 paid = q0 - IERC20(WHYPE).balanceOf(alice);
        uint256 fee = _fees(pid) - f0;
        assertApproxEqAbs(fee * 10_000, paid * 500, 10_000, "exact-out buy: 5% of what the trader paid");

        f0 = _fees(pid);
        _swap(alice, id, false, int256(0.001 ether)); // exact-out sell: receives exactly 0.001
        fee = _fees(pid) - f0;
        assertApproxEqAbs(fee * 10_000, (0.001 ether + fee) * 500, 10_000, "exact-out sell: 5% of the gross output");
        t;
    }
}
