// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ForkBase} from "./Base.t.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPoint128} from "@uniswap/v4-core/src/libraries/FixedPoint128.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";
import {PositionInfo, PositionInfoLibrary} from "@uniswap/v4-periphery/src/libraries/PositionInfoLibrary.sol";
import {FairLaunchFactory} from "../src/FairLaunchFactory.sol";
import {ProtocolLPLocker} from "../src/ProtocolLPLocker.sol";
import {LaunchToken} from "../src/LaunchToken.sol";
import {Elysium} from "../src/Elysium.sol";

/// v2 Phase 1: the LP fees of every MOPSY-owned position belong to the protocol. Only the Admin Wallet (collector)
/// can collect; everything goes to the Recipient Wallet; the Owner Safe can only rotate those two; principal never
/// moves; third-party liquidity is not restricted.
contract ProtocolLPLockerTest is ForkBase {
    using StateLibrary for IPoolManager;
    using PositionInfoLibrary for PositionInfo;

    address constant WHYPE = Elysium.WHYPE;

    function _tradedLaunch() internal returns (uint256 id, FairLaunchFactory.Launch memory l, LaunchToken t) {
        (id, t) = _launch(_params(WHYPE));
        l = factory.getLaunch(id);
        _fundWhype(alice, 5 ether);
        _swap(alice, id, true, -5 ether);
        _swap(alice, id, false, -int256(t.balanceOf(alice) / 2));
    }

    /// What a zero-liquidity decrease pays at this block: v4's own formula (and the web preview's).
    function _owed(FairLaunchFactory.Launch memory l) internal view returns (uint256 f0, uint256 f1) {
        (, PositionInfo info) = posm.getPoolAndPositionInfo(l.positionId);
        (int24 lo, int24 hi) = (info.tickLower(), info.tickUpper());
        (uint128 liq, uint256 last0, uint256 last1) =
            pm.getPositionInfo(l.poolId, address(posm), lo, hi, bytes32(l.positionId));
        (uint256 now0, uint256 now1) = pm.getFeeGrowthInside(l.poolId, lo, hi);
        unchecked {
            f0 = FullMath.mulDiv(now0 - last0, liq, FixedPoint128.Q128);
            f1 = FullMath.mulDiv(now1 - last1, liq, FixedPoint128.Q128);
        }
    }

    function _ids(uint256 a) internal pure returns (uint256[] memory ids) {
        ids = new uint256[](1);
        ids[0] = a;
    }

    function test_rolesAtDeployment() public view {
        assertEq(locker.owner(), owner);
        assertEq(locker.collector(), lpCollector);
        assertEq(locker.feeRecipient(), lpRecipient);
        assertEq(locker.factory(), address(factory));
        assertEq(address(locker.positionManager()), address(posm));
    }

    function test_onlyTheCollectorCanCollect() public {
        (, FairLaunchFactory.Launch memory launched,) = _tradedLaunch();
        address[5] memory others = [creator, owner, lpRecipient, eve, address(factory)];
        for (uint256 i; i < others.length; ++i) {
            vm.prank(others[i]);
            vm.expectRevert(ProtocolLPLocker.OnlyCollector.selector);
            locker.collectFees(_ids(launched.positionId));
        }
        vm.prank(lpCollector);
        vm.expectRevert(ProtocolLPLocker.NoPositions.selector);
        locker.collectFees(new uint256[](0));
    }

    /// The recipient gets exactly what v4 owes, in both currencies; the caller, the creator and the locker get nothing.
    function test_recipientGetsExactFees_callerAndCreatorNothing() public {
        (, FairLaunchFactory.Launch memory l, LaunchToken t) = _tradedLaunch();
        (uint256 f0, uint256 f1) = _owed(l);
        assertGt(f0, 0);
        assertGt(f1, 0);
        bool tokenIs0 = l.token < l.quote;
        (uint256 wantQuote, uint256 wantToken) = tokenIs0 ? (f1, f0) : (f0, f1);
        uint256 creatorW = IERC20(WHYPE).balanceOf(feeRecipient);
        uint256 creatorT = t.balanceOf(feeRecipient);

        vm.expectEmit(address(locker));
        emit ProtocolLPLocker.FeesCollected(l.positionId, lpRecipient, lpCollector);
        _collect(l.positionId);

        assertEq(IERC20(WHYPE).balanceOf(lpRecipient), wantQuote, "exact quote-side LP fee");
        assertEq(t.balanceOf(lpRecipient), wantToken, "exact token-side LP fee");
        assertEq(IERC20(WHYPE).balanceOf(lpCollector), 0, "the caller receives nothing");
        assertEq(t.balanceOf(lpCollector), 0);
        assertEq(IERC20(WHYPE).balanceOf(feeRecipient), creatorW, "the creator receives no LP fee");
        assertEq(t.balanceOf(feeRecipient), creatorT);
        assertEq(IERC20(WHYPE).balanceOf(address(locker)), 0, "locker never holds proceeds");
        assertEq(t.balanceOf(address(locker)), 0);
        assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity, "principal unchanged");
        (f0, f1) = _owed(l);
        assertEq(f0 + f1, 0, "nothing left to collect");
        // A second collection right away pays nothing and does not revert.
        _collect(l.positionId);
        assertEq(IERC20(WHYPE).balanceOf(lpRecipient), wantQuote);
    }

    /// Several launches in one call; a duplicate id in the batch does not pay twice.
    function test_batchCollect() public {
        (, FairLaunchFactory.Launch memory la,) = _tradedLaunch();
        (uint256 b,) = _launch(_params(WHYPE));
        FairLaunchFactory.Launch memory lb = factory.getLaunch(b);
        _fundWhype(bob, 3 ether);
        _swap(bob, b, true, -3 ether);
        (uint256 a0, uint256 a1) = _owed(la);
        (uint256 b0, uint256 b1) = _owed(lb);
        bool aTok0 = la.token < la.quote;
        bool bTok0 = lb.token < lb.quote;
        uint256 wantW = (aTok0 ? a1 : a0) + (bTok0 ? b1 : b0);
        uint256[] memory ids = new uint256[](3);
        (ids[0], ids[1], ids[2]) = (la.positionId, lb.positionId, la.positionId);
        vm.prank(lpCollector);
        locker.collectFees(ids);
        assertEq(IERC20(WHYPE).balanceOf(lpRecipient), wantW, "both launches, once each");
        assertEq(posm.getPositionLiquidity(la.positionId), la.liquidity);
        assertEq(posm.getPositionLiquidity(lb.positionId), lb.liquidity);
    }

    function test_unknownPositionRejected() public {
        (, FairLaunchFactory.Launch memory l,) = _tradedLaunch();
        uint256[] memory ids = new uint256[](2);
        (ids[0], ids[1]) = (l.positionId, l.positionId - 1); // a position MOPSY does not hold
        vm.prank(lpCollector);
        vm.expectRevert(ProtocolLPLocker.UnknownPosition.selector);
        locker.collectFees(ids);
    }

    function test_ownerRotatesRoles_only() public {
        (, FairLaunchFactory.Launch memory l,) = _tradedLaunch();
        address newCollector = makeAddr("newCollector");
        address newRecipient = makeAddr("newRecipient");
        address[4] memory notOwner = [lpCollector, lpRecipient, creator, eve];
        for (uint256 i; i < notOwner.length; ++i) {
            vm.startPrank(notOwner[i]);
            vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, notOwner[i]));
            locker.setCollector(newCollector);
            vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, notOwner[i]));
            locker.setFeeRecipient(newRecipient);
            vm.stopPrank();
        }
        vm.startPrank(owner);
        vm.expectEmit(address(locker));
        emit ProtocolLPLocker.CollectorSet(lpCollector, newCollector);
        locker.setCollector(newCollector);
        vm.expectEmit(address(locker));
        emit ProtocolLPLocker.FeeRecipientSet(lpRecipient, newRecipient);
        locker.setFeeRecipient(newRecipient);
        vm.stopPrank();

        vm.prank(lpCollector);
        vm.expectRevert(ProtocolLPLocker.OnlyCollector.selector);
        locker.collectFees(_ids(l.positionId));
        vm.prank(newCollector);
        locker.collectFees(_ids(l.positionId));
        assertGt(IERC20(WHYPE).balanceOf(newRecipient), 0, "fees follow the rotated recipient");
        assertEq(IERC20(WHYPE).balanceOf(lpRecipient), 0);
    }

    function test_badRoleAddressesRejected() public {
        address[5] memory bad = [address(0), address(locker), address(factory), address(posm), address(pm)];
        vm.startPrank(owner);
        for (uint256 i; i < bad.length; ++i) {
            vm.expectRevert(ProtocolLPLocker.BadAddress.selector);
            locker.setCollector(bad[i]);
            vm.expectRevert(ProtocolLPLocker.BadAddress.selector);
            locker.setFeeRecipient(bad[i]);
        }
        vm.expectRevert(ProtocolLPLocker.RenounceDisabled.selector);
        locker.renounceOwnership();
        vm.stopPrank();
    }

    function test_ownershipIsTwoStep() public {
        vm.prank(owner);
        locker.transferOwnership(eve);
        assertEq(locker.owner(), owner, "nothing changes until accepted");
        vm.prank(makeAddr("attacker"));
        vm.expectRevert();
        locker.acceptOwnership();
        vm.prank(eve);
        locker.acceptOwnership();
        assertEq(locker.owner(), eve);
    }

    /// Neither the Admin Wallet, the Recipient Wallet nor the Owner Safe can move principal or the NFT.
    function test_rolesCannotTouchPrincipal() public {
        (uint256 id, FairLaunchFactory.Launch memory l,) = _tradedLaunch();
        PoolKey memory key = _key(id);
        string[5] memory sigs = [
            "withdraw(uint256)",
            "transfer(uint256,address)",
            "approve(address,uint256)",
            "unlock(uint256)",
            "execute(address,bytes)"
        ];
        address[3] memory roles = [lpCollector, lpRecipient, owner];
        for (uint256 r; r < roles.length; ++r) {
            vm.startPrank(roles[r]);
            for (uint256 i; i < sigs.length; ++i) {
                (bool ok,) = address(locker).call(abi.encodeWithSignature(sigs[i], l.positionId, roles[r]));
                assertFalse(ok, sigs[i]);
            }
            vm.expectRevert();
            IERC721(address(posm)).transferFrom(address(locker), roles[r], l.positionId);
            bytes[] memory p = new bytes[](2);
            p[0] = abi.encode(l.positionId, uint256(l.liquidity), uint128(0), uint128(0), bytes(""));
            p[1] = abi.encode(key.currency0, key.currency1, roles[r]);
            vm.expectRevert();
            posm.modifyLiquidities(abi.encode(abi.encodePacked(uint8(0x01), uint8(0x11)), p), block.timestamp);
            vm.stopPrank();
        }
        assertEq(IERC721(address(posm)).ownerOf(l.positionId), address(locker));
        assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity);
    }

    /// External LPs may still add liquidity to a MOPSY pool and earn on their own position; the protocol collection
    /// never touches it.
    function test_externalLiquidityStillEarnsItsOwnFees() public {
        (uint256 id, FairLaunchFactory.Launch memory l, LaunchToken t) = _tradedLaunch();
        PoolKey memory key = _key(id);
        PoolModifyLiquidityTest lpRouter = new PoolModifyLiquidityTest(pm);
        (, int24 tick,,) = pm.getSlot0(l.poolId);
        int24 sp = key.tickSpacing;
        int24 lo = (tick / sp - 20) * sp;
        int24 hi = (tick / sp + 20) * sp;
        _fundWhype(bob, 50 ether);
        _swap(bob, id, true, -10 ether); // bob holds launch tokens too
        vm.startPrank(bob);
        IERC20(WHYPE).approve(address(lpRouter), type(uint256).max);
        t.approve(address(lpRouter), type(uint256).max);
        lpRouter.modifyLiquidity(key, ModifyLiquidityParams(lo, hi, 1e18, bytes32("bob")), "");
        vm.stopPrank();
        (uint128 bobLiq,,) = pm.getPositionInfo(l.poolId, address(lpRouter), lo, hi, bytes32("bob"));
        assertEq(bobLiq, 1e18, "third-party liquidity accepted");

        _fundWhype(alice, 5 ether);
        _swap(alice, id, true, -1 ether);
        _collect(l.positionId);

        uint256 w0 = IERC20(WHYPE).balanceOf(bob);
        vm.prank(bob);
        lpRouter.modifyLiquidity(key, ModifyLiquidityParams(lo, hi, -1e18, bytes32("bob")), "");
        assertGt(IERC20(WHYPE).balanceOf(bob), w0, "bob withdrew his own liquidity plus fees");
        assertEq(posm.getPositionLiquidity(l.positionId), l.liquidity, "MOPSY's position unchanged");
    }
}
