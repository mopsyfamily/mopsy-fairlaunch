// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBaseV3} from "./BaseV3.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Actions} from "@uniswap/v4-periphery/src/libraries/Actions.sol";
import {IV4Router} from "@uniswap/v4-periphery/src/interfaces/IV4Router.sol";
import {PathKey} from "@uniswap/v4-periphery/src/libraries/PathKey.sol";
import {IAllowanceTransfer} from "permit2/src/interfaces/IAllowanceTransfer.sol";
import {FairLaunchFactoryV3} from "../../src/FairLaunchFactoryV3.sol";
import {FairLaunchHook} from "../../src/FairLaunchHook.sol";
import {BondingCurveV3} from "../../src/BondingCurveV3.sol";
import {BondingCurveMath as B} from "../../src/BondingCurveMath.sol";
import {ProtocolFeeVault} from "../../src/ProtocolFeeVault.sol";
import {LaunchToken} from "../../src/LaunchToken.sol";
import {VestingVault} from "../../src/VestingVault.sol";
import {TokenLocker} from "../../src/TokenLocker.sol";
import {Elysium} from "../../src/Elysium.sol";

interface IUniversalRouter {
    function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline) external payable;
}

interface IWHYPE {
    function deposit() external payable;
}

/// MOPSY V3 (TOKEN/MOPSY) on an Elysium mainnet fork: wiring, Direct and Bonding launches, fees and revenue in MOPSY,
/// graduation, routing through both hooks with the real Universal Router, social fees and the live TokenLocker.
contract V3ForkTest is ForkBaseV3 {
    using StateLibrary for IPoolManager;
    address constant UR = 0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a;
    uint8 constant V4_SWAP = 0x10;
    IERC20 whype = IERC20(Elysium.WHYPE);

    // ───────────────────────── wiring ─────────────────────────

    function test_wiring_mopsyEverywhere() public view {
        assertEq(factory.quoteAsset(), MOPSY);
        assertEq(hook.whype(), MOPSY, "the V2 hook code, deployed with MOPSY as its quote");
        assertEq(hook.protocolVault(), FEE_VAULT, "protocol share to the shared vault");
        assertEq(bonding.quoteAsset(), MOPSY);
        assertEq(address(social.quote()), MOPSY);
        assertEq(social.windowFloor(), WINDOW_FLOOR);
        assertEq(locker.owner(), OWNER_SAFE);
        assertEq(locker.feeRecipient(), TREASURY_SAFE, "V3 LP fees to the Treasury Safe");
        assertEq(factory.BONDING_START_MCAP(), 10_000_000 ether);
        assertEq(factory.BONDING_SUPPLY(), SUPPLY);
    }

    function test_rejectsAnyOtherQuote() public {
        FairLaunchFactoryV3.LaunchParams memory p = _params();
        p.quote = Elysium.WHYPE;
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactoryV3.QuoteNotAllowed.selector);
        factory.launch(p);
        p.startTick = 0;
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactoryV3.QuoteNotAllowed.selector);
        factory.launchBonding(p);
    }

    function test_nativeValueRejected() public {
        vm.deal(creator, 1 ether);
        vm.prank(creator);
        (bool ok,) = address(factory).call{value: 1 ether}(abi.encodeCall(FairLaunchFactoryV3.launch, (_params())));
        assertFalse(ok, "launch is not payable");
        vm.prank(creator);
        (ok,) = address(bonding).call{value: 1 ether}("");
        assertFalse(ok, "the curve takes no native coin");
    }

    function test_lockNeedsABuy() public {
        FairLaunchFactoryV3.LaunchParams memory p = _params();
        p.lockBps = 5_000;
        p.lockDuration = 30 days;
        vm.prank(creator);
        vm.expectRevert(FairLaunchFactoryV3.BadLock.selector);
        factory.launch(p);
    }

    // ───────────────────────── Direct ─────────────────────────

    function test_direct_creatorBuyInMopsy_locked() public {
        FairLaunchFactoryV3.LaunchParams memory p = _params();
        p.buyAmount = 1_000_000 ether;
        p.lockBps = 5_000;
        p.lockDuration = 30 days;
        p.minTokensOut = 1;
        (uint256 id, LaunchToken t, uint256 bought) = _launch(p);
        FairLaunchFactoryV3.Launch memory l = factory.getLaunch(id);
        assertGt(bought, 0);
        assertLe(bought, SUPPLY * factory.MAX_INITIAL_BUY_BPS() / 10_000);
        assertEq(l.initialBuyQuote, 1_000_000 ether);
        assertEq(t.balanceOf(creator), bought - l.lockedTokens);
        assertEq(t.balanceOf(address(factory.vault())), l.lockedTokens);
        assertEq(mopsy.balanceOf(creator), 0, "the whole buy amount was spent");
        assertEq(mopsy.balanceOf(address(factory)), 0);
        assertEq(IERC721(address(posm)).ownerOf(l.positionId), address(locker));
        // 2% buy fee, in MOPSY, accrued in the hook.
        assertEq(hook.pendingFees(l.poolId) + hook.pendingHolderFees(l.poolId) + hook.pendingProtocol(), 20_000 ether);
    }

    function test_direct_feesAndRevenueStayMopsy() public {
        (uint256 id, LaunchToken t,) = _launch(_params());
        PoolId pid = factory.getLaunch(id).poolId;
        _fund(alice, 5_000_000 ether);
        _swap(alice, id, true, -5_000_000 ether);
        _swap(alice, id, false, -int256(t.balanceOf(alice) / 2));
        assertGt(hook.pendingProtocol(), 0);

        uint256 fr0 = mopsy.balanceOf(feeRecipient);
        (uint256 toRecipient, uint256 toHolders,) = hook.distribute(pid);
        assertEq(mopsy.balanceOf(feeRecipient) - fr0, toRecipient, "creator side paid in MOPSY");
        assertGt(toHolders, 0);
        vm.warp(block.timestamp + t.REWARD_DURATION()); // holder rewards stream over REWARD_DURATION
        assertGt(t.claimable(alice), 0, "holder rewards in MOPSY");
        uint256 a0 = mopsy.balanceOf(alice);
        vm.prank(alice);
        uint256 r = t.claimRewards();
        assertEq(mopsy.balanceOf(alice) - a0, r);

        // Protocol share: hook -> shared vault -> Treasury Safe, MOPSY all the way, no conversion.
        uint256 v0 = mopsy.balanceOf(FEE_VAULT);
        uint256 swept = hook.sweepProtocol();
        assertEq(mopsy.balanceOf(FEE_VAULT) - v0, swept);
        uint256 s0 = mopsy.balanceOf(TREASURY_SAFE);
        ProtocolFeeVault(FEE_VAULT).forwardToken(mopsy);
        assertEq(mopsy.balanceOf(TREASURY_SAFE) - s0, v0 + swept, "everything the vault held in MOPSY reaches the Safe");

        // LP fees of the locked position: MOPSY and the token, to the Treasury Safe.
        s0 = mopsy.balanceOf(TREASURY_SAFE);
        uint256[] memory ids = new uint256[](1);
        ids[0] = factory.getLaunch(id).positionId;
        vm.prank(lpCollector);
        locker.collectFees(ids);
        assertGt(mopsy.balanceOf(TREASURY_SAFE), s0, "LP fees in MOPSY to the Treasury Safe");
        assertGt(t.balanceOf(TREASURY_SAFE), 0);

        assertEq(whype.balanceOf(address(hook)), 0, "no WHYPE anywhere in V3");
        assertEq(whype.balanceOf(address(factory)), 0);
    }

    // ───────────────────────── Bonding ─────────────────────────

    function test_bonding_opensAtTenMillionMopsy() public {
        (, LaunchToken t,) = _launchBonding(_bondingParams());
        BondingCurveV3.Sale memory s = bonding.saleOf(address(t));
        uint256 mcap = Math.mulDiv(s.q, SUPPLY, s.t);
        assertApproxEqRel(mcap, 10_000_000 ether, 1e12, "opening FDV 10M MOPSY");
        assertEq(t.balanceOf(address(bonding)), SUPPLY);
    }

    function test_bonding_buySell_feesInMopsy() public {
        (uint256 id, LaunchToken t,) = _launchBonding(_bondingParams());
        PoolId pid = factory.getLaunch(id).poolId;
        (uint256 qOut,) = bonding.quoteBuy(address(t), 1_000_000 ether);
        uint256 out = _curveBuy(alice, address(t), 1_000_000 ether);
        assertEq(out, qOut);
        assertEq(mopsy.balanceOf(alice), 0);
        uint256 fees = hook.pendingFees(pid) + hook.pendingHolderFees(pid) + hook.pendingProtocol();
        assertEq(fees, 20_000 ether, "2% buy fee charged to the hook in MOPSY");

        uint256 sq = bonding.quoteSell(address(t), out / 2);
        uint256 got = _curveSell(alice, address(t), out / 2);
        assertEq(got, sq);
        assertEq(mopsy.balanceOf(alice), got);
        assertGe(mopsy.balanceOf(address(bonding)), bonding.totalReserves(), "reserves always backed");
    }

    /// Review finding (inherited from V2): a graduation that fails inside the final buy leaves the sale PENDING. The
    /// buy still stands, the curve refuses trades, and anyone can finish it with `graduate`, which opens the locked pool.
    function test_bonding_pendingGraduation_anyoneFinishes() public {
        (uint256 id, LaunchToken t,) = _launchBonding(_bondingParams());
        vm.mockCallRevert(
            address(factory), abi.encodeWithSelector(factory.graduateBonding.selector), abi.encode("forced failure")
        );
        uint256 out = _curveBuy(bob, address(t), 100_000_000 ether);
        assertGt(out, 0, "the buy is kept");
        assertEq(bonding.saleOf(address(t)).state, bonding.PENDING());
        _fund(alice, 1 ether);
        vm.startPrank(alice);
        mopsy.approve(address(bonding), 1 ether);
        vm.expectRevert(BondingCurveV3.NotTrading.selector);
        bonding.buy(address(t), 1 ether, 0, block.timestamp);
        vm.stopPrank();
        vm.clearMockedCalls();

        vm.prank(makeAddr("anyone"));
        bonding.graduate(address(t));
        assertEq(bonding.saleOf(address(t)).state, bonding.GRADUATED());
        assertEq(bonding.totalReserves(), 0);
        assertEq(IERC721(address(posm)).ownerOf(factory.getLaunch(id).positionId), address(locker), "locked pool open");
        vm.expectRevert(BondingCurveV3.NotPending.selector);
        bonding.graduate(address(t));
    }

    function test_bonding_graduation_ratioAndLockedPool() public {
        (uint256 id, LaunchToken t,) = _launchBonding(_bondingParams());
        BondingCurveV3.Sale memory before = bonding.saleOf(address(t));
        (uint256 needOut, uint256 needSpent) = bonding.quoteBuy(address(t), 100_000_000 ether);
        uint256 out = _curveBuy(bob, address(t), 100_000_000 ether);
        assertEq(out, needOut);
        assertEq(out, before.t - before.curve.tGrad, "takes exactly the tokens left");
        assertEq(mopsy.balanceOf(bob), 100_000_000 ether - needSpent, "refund in MOPSY");

        BondingCurveV3.Sale memory s = bonding.saleOf(address(t));
        assertEq(s.state, bonding.GRADUATED());
        assertEq(bonding.totalReserves(), 0);
        (uint256 lpT, uint256 lpQ) = B.graduationLiquidity(s.curve, SUPPLY, s.q);
        // V2 ratio kept: graduation market cap = 50/3 x the start.
        uint256 gradMcap = Math.mulDiv(s.q, SUPPLY, s.t);
        assertApproxEqRel(gradMcap, uint256(10_000_000 ether) * 50 / 3, 1e15, "graduates at ~166.7M MOPSY");
        assertApproxEqRel(s.q - before.curve.q0, 32_800_000 ether, 1e16, "raises ~32.8M MOPSY");
        emit log_named_decimal_uint("raised MOPSY", s.q - before.curve.q0, 18);
        emit log_named_decimal_uint("LP MOPSY", lpQ, 18);
        emit log_named_decimal_uint("LP tokens", lpT, 18);

        FairLaunchFactoryV3.Launch memory l = factory.getLaunch(id);
        assertEq(IERC721(address(posm)).ownerOf(l.positionId), address(locker));
        assertEq(l.liquidityTokens + l.burnedDust, lpT);
        (uint160 sqrtP,,,) = pm.getSlot0(l.poolId);
        uint256 curvePriceX = Math.mulDiv(s.q, 1e36, s.t);
        uint256 poolPriceX = address(t) < MOPSY
            ? Math.mulDiv(uint256(sqrtP) * uint256(sqrtP), 1e36, 1 << 192)
            : Math.mulDiv(1e36, 1 << 192, uint256(sqrtP) * uint256(sqrtP));
        assertApproxEqRel(poolPriceX, curvePriceX, 1e10, "no price jump at graduation");
        assertEq(mopsy.balanceOf(address(factory)), 0);
        assertEq(t.balanceOf(address(factory)), 0);

        // Trading continues in the pool, fees in MOPSY.
        _fund(alice, 100_000 ether);
        _swap(alice, id, true, -100_000 ether);
        assertGt(t.balanceOf(alice), 0);
    }

    function test_bonding_creatorBuy_locked() public {
        FairLaunchFactoryV3.LaunchParams memory p = _bondingParams();
        p.buyAmount = 500_000 ether;
        p.lockBps = 10_000;
        p.lockDuration = 7 days;
        (uint256 id, LaunchToken t, uint256 bought) = _launchBonding(p);
        FairLaunchFactoryV3.Launch memory l = factory.getLaunch(id);
        assertGt(bought, 0);
        assertEq(l.lockedTokens, bought);
        assertEq(t.balanceOf(creator), 0);
        assertEq(t.balanceOf(address(factory.vault())), bought);
        assertEq(mopsy.balanceOf(creator), 0);
        assertEq(mopsy.balanceOf(address(factory)), 0);
        assertEq(mopsy.allowance(address(factory), address(bonding)), 0, "approval fully used");
    }

    // ───────────────────────── routing: WHYPE -> MOPSY -> TOKEN ─────────────────────────

    function _path2(address token) internal view returns (PathKey[] memory path) {
        PoolKey memory k = _mopsyKey();
        path = new PathKey[](2);
        path[0] = PathKey(Currency.wrap(MOPSY), k.fee, k.tickSpacing, k.hooks, "");
        path[1] = PathKey(Currency.wrap(token), factory.LP_FEE(), factory.TICK_SPACING(), hook, "");
    }

    function _execute(address who, address cin, bytes memory actions, bytes[] memory params) internal {
        bytes[] memory inputs = new bytes[](1);
        inputs[0] = abi.encode(actions, params);
        vm.startPrank(who);
        IERC20(cin).approve(Elysium.PERMIT2, type(uint256).max);
        IAllowanceTransfer(Elysium.PERMIT2).approve(cin, UR, type(uint160).max, type(uint48).max);
        IUniversalRouter(UR).execute(abi.encodePacked(V4_SWAP), inputs, block.timestamp);
        vm.stopPrank();
    }

    function _fundWhype(address to, uint256 amount) internal {
        vm.deal(to, amount);
        vm.prank(to);
        IWHYPE(Elysium.WHYPE).deposit{value: amount}();
    }

    function test_route_exactIn_whypeToToken_throughBothHooks() public {
        (uint256 id, LaunchToken t,) = _launch(_params());
        PoolId pid = factory.getLaunch(id).poolId;
        _fundWhype(alice, 1 ether);
        uint256 v2Protocol0 = FairLaunchHook(V2_HOOK).pendingProtocol();

        // Reference: the same two swaps one at a time.
        uint256 snap = vm.snapshotState();
        _executeSingle(alice, 1 ether);
        uint256 mid = mopsy.balanceOf(alice);
        _swap(alice, id, true, -int256(mid));
        uint256 sequential = t.balanceOf(alice);
        vm.revertToState(snap);

        IV4Router.ExactInputParams memory ep =
            IV4Router.ExactInputParams(Currency.wrap(Elysium.WHYPE), _path2(address(t)), new uint256[](0), 1 ether, 1);
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(ep);
        params[1] = abi.encode(Currency.wrap(Elysium.WHYPE), uint256(1 ether));
        params[2] = abi.encode(Currency.wrap(address(t)), uint256(1));
        _execute(
            alice,
            Elysium.WHYPE,
            abi.encodePacked(uint8(Actions.SWAP_EXACT_IN), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE_ALL)),
            params
        );
        assertEq(whype.balanceOf(alice), 0);
        assertEq(mopsy.balanceOf(alice), 0, "nothing stranded mid-route");
        assertEq(t.balanceOf(alice), sequential, "one route = the two swaps one at a time");
        assertGt(FairLaunchHook(V2_HOOK).pendingProtocol(), v2Protocol0, "V2 hook charged its WHYPE fee");
        assertGt(hook.pendingFees(pid) + hook.pendingHolderFees(pid), 0, "V3 hook charged its MOPSY fee");
        assertEq(mopsy.balanceOf(UR), 0);
        assertEq(t.balanceOf(UR), 0);
    }

    function _executeSingle(address who, uint128 amountIn) internal {
        PoolKey memory k = _mopsyKey();
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(IV4Router.ExactInputSingleParams(k, false, amountIn, 0, 0, ""));
        params[1] = abi.encode(k.currency1, uint256(amountIn));
        params[2] = abi.encode(k.currency0, uint256(0));
        _execute(
            who,
            Elysium.WHYPE,
            abi.encodePacked(uint8(Actions.SWAP_EXACT_IN_SINGLE), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE_ALL)),
            params
        );
    }

    function test_route_exactOut_whypeToToken() public {
        (, LaunchToken t,) = _launch(_params());
        _fundWhype(alice, 5 ether);
        uint128 want = 10_000_000 ether;
        IV4Router.ExactOutputParams memory op =
            IV4Router.ExactOutputParams(Currency.wrap(address(t)), _pathOut(), new uint256[](0), want, 5 ether);
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(op);
        params[1] = abi.encode(Currency.wrap(Elysium.WHYPE), uint256(5 ether));
        params[2] = abi.encode(Currency.wrap(address(t)), uint256(want));
        _execute(
            alice,
            Elysium.WHYPE,
            abi.encodePacked(uint8(Actions.SWAP_EXACT_OUT), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE_ALL)),
            params
        );
        assertEq(t.balanceOf(alice), want, "exact output through both hooks");
        assertLt(whype.balanceOf(alice), 5 ether);
        assertEq(mopsy.balanceOf(alice), 0);
    }

    /// Exact-out path, read from the output end: TOKEN <- MOPSY <- WHYPE.
    function _pathOut() internal view returns (PathKey[] memory path) {
        PoolKey memory k = _mopsyKey();
        path = new PathKey[](2);
        path[0] = PathKey(Currency.wrap(Elysium.WHYPE), k.fee, k.tickSpacing, k.hooks, "");
        path[1] = PathKey(Currency.wrap(MOPSY), factory.LP_FEE(), factory.TICK_SPACING(), hook, "");
    }

    function test_route_exactIn_tokenToWhype() public {
        (uint256 id, LaunchToken t,) = _launch(_params());
        _fund(alice, 2_000_000 ether);
        _swap(alice, id, true, -2_000_000 ether);
        uint128 amt = uint128(t.balanceOf(alice));
        PoolKey memory k = _mopsyKey();
        PathKey[] memory path = new PathKey[](2);
        path[0] = PathKey(Currency.wrap(MOPSY), factory.LP_FEE(), factory.TICK_SPACING(), hook, "");
        path[1] = PathKey(Currency.wrap(Elysium.WHYPE), k.fee, k.tickSpacing, k.hooks, "");
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(IV4Router.ExactInputParams(Currency.wrap(address(t)), path, new uint256[](0), amt, 1));
        params[1] = abi.encode(Currency.wrap(address(t)), uint256(amt));
        params[2] = abi.encode(Currency.wrap(Elysium.WHYPE), uint256(1));
        _execute(
            alice,
            address(t),
            abi.encodePacked(uint8(Actions.SWAP_EXACT_IN), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE_ALL)),
            params
        );
        assertEq(t.balanceOf(alice), 0);
        assertGt(whype.balanceOf(alice), 0);
        assertEq(mopsy.balanceOf(alice), 0);
    }

    /// The website's HYPE sell route (web/src/lib/mopsy.ts nativeSellRoute): exact-out TOKEN -> MOPSY -> WHYPE, WHYPE
    /// taken to the router, unwrapped into the router, exactly hypeOut TRANSFERred. WHYPE and HYPE already in the
    /// router must not reach the seller.
    function test_route_hypeSell_ignoresRouterBalances() public {
        (uint256 id, LaunchToken t,) = _launch(_params());
        _fund(alice, 2_000_000 ether);
        _swap(alice, id, true, -2_000_000 ether);
        uint128 maxIn = uint128(t.balanceOf(alice));
        uint128 hypeOut = 0.01 ether;

        _fundWhype(UR, 3 ether); // stranded in the router before the sell
        vm.deal(UR, UR.balance + 2 ether);
        uint256 urWhype0 = whype.balanceOf(UR);
        uint256 urHype0 = UR.balance;

        PoolKey memory k = _mopsyKey();
        PathKey[] memory path = new PathKey[](2); // read from the output end: WHYPE <- MOPSY <- TOKEN
        path[0] = PathKey(Currency.wrap(address(t)), factory.LP_FEE(), factory.TICK_SPACING(), hook, "");
        path[1] = PathKey(Currency.wrap(MOPSY), k.fee, k.tickSpacing, k.hooks, "");
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(
            IV4Router.ExactOutputParams(Currency.wrap(Elysium.WHYPE), path, new uint256[](0), hypeOut, maxIn)
        );
        params[1] = abi.encode(Currency.wrap(address(t)), uint256(maxIn));
        params[2] = abi.encode(Currency.wrap(Elysium.WHYPE), address(2), uint256(hypeOut)); // TAKE to the router
        bytes[] memory inputs = new bytes[](3);
        inputs[0] = abi.encode(
            abi.encodePacked(uint8(Actions.SWAP_EXACT_OUT), uint8(Actions.SETTLE_ALL), uint8(Actions.TAKE)), params
        );
        inputs[1] = abi.encode(address(2), uint256(hypeOut)); // UNWRAP_WETH into the router itself
        inputs[2] = abi.encode(address(0), address(1), uint256(hypeOut)); // TRANSFER exactly hypeOut HYPE to the seller

        uint256 hype0 = alice.balance;
        vm.startPrank(alice);
        t.approve(Elysium.PERMIT2, type(uint256).max);
        IAllowanceTransfer(Elysium.PERMIT2).approve(address(t), UR, type(uint160).max, type(uint48).max);
        IUniversalRouter(UR).execute(abi.encodePacked(V4_SWAP, uint8(0x0c), uint8(0x05)), inputs, block.timestamp);
        vm.stopPrank();

        assertEq(alice.balance - hype0, hypeOut, "the seller gets exactly hypeOut, nothing stranded");
        assertEq(whype.balanceOf(alice), 0);
        assertGt(t.balanceOf(alice), 0, "sold less than the cap");
        assertEq(whype.balanceOf(UR), 0, "stranded WHYPE unwrapped in place");
        assertEq(UR.balance, urHype0 + urWhype0, "everything stranded is still in the router");
        assertEq(mopsy.balanceOf(UR), 0);
    }

    // ───────────────────────── social fees, TokenLocker ─────────────────────────

    function test_social_xAccountPaidInMopsy() public {
        FairLaunchFactoryV3.LaunchParams memory p = _params();
        p.rewardBps = 0;
        p.shareKind = factory.SHARE_X();
        p.shareSocialId = 42;
        p.shareBps = 3_000;
        (uint256 id, LaunchToken t,) = _launch(p);
        PoolId pid = factory.getLaunch(id).poolId;
        _fund(alice, 5_000_000 ether);
        _swap(alice, id, true, -5_000_000 ether);
        (,, uint256 toShare) = hook.distribute(pid);
        assertGt(toShare, 0);
        assertEq(social.claimable(2, 42), toShare);

        (,, uint64 nonce) = social.account(2, 42);
        uint64 deadline = uint64(block.timestamp + 10 minutes);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(attesterKey, social.claimDigest(2, 42, bob, nonce, deadline));
        vm.prank(bob);
        assertEq(social.claim(2, 42, deadline, abi.encodePacked(r, s, v)), toShare);
        assertEq(mopsy.balanceOf(bob), toShare);
        t; // silence
    }

    function test_tokenLocker_locksAV3Token() public {
        (uint256 id, LaunchToken t,) = _launch(_params());
        _fund(alice, 1_000_000 ether);
        _swap(alice, id, true, -1_000_000 ether);
        uint256 amt = t.balanceOf(alice);
        vm.startPrank(alice);
        t.approve(TOKEN_LOCKER, amt);
        (, address lock) = TokenLocker(TOKEN_LOCKER).lockTokens(t, alice, amt, uint40(block.timestamp + 3 days));
        vm.stopPrank();
        assertEq(t.balanceOf(lock), amt);
        vm.warp(block.timestamp + 3 days);
        vm.prank(alice);
        (bool ok,) = lock.call(abi.encodeWithSignature("claim()"));
        assertTrue(ok);
        assertEq(t.balanceOf(alice), amt);
    }
}
